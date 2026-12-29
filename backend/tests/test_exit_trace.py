"""The worker-exit trace (#476, #211) records a kill with its target and the stack that sent it."""

import asyncio
import contextlib
import os
import subprocess
import sys
import threading

import exit_trace


def test_a_kill_is_recorded_with_its_target_and_caller(tmp_path):
    undo = exit_trace.install(tmp_path)
    try:
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
        child.kill()
        child.wait()
    finally:
        undo()

    (log,) = tmp_path.glob("*.log")
    text = log.read_text()
    assert text.startswith(f"START pid={os.getpid()} ")
    # POSIX kills through os.kill; Windows through TerminateProcess. Either names the child.
    assert f"target={child.pid}" in text
    assert "test_a_kill_is_recorded_with_its_target_and_caller" in text


def test_undo_restores_what_was_wrapped_and_no_folder_installs_nothing(tmp_path, monkeypatch):
    kill, popen_init, log = os.kill, subprocess.Popen.__init__, exit_trace._log
    exit_trace.install(tmp_path)()
    # The session's trace, when CI turned it on, keeps writing to its own log.
    assert (os.kill, subprocess.Popen.__init__, exit_trace._log) == (kill, popen_init, log)

    monkeypatch.delenv("LUMINARY_EXIT_TRACE", raising=False)
    exit_trace.install_from_env()
    assert os.kill is kill


def test_an_ending_names_each_unfinished_task_and_where_it_waits(tmp_path):
    """The stuck task behind a teardown that never ends, read from the thread ending it."""
    loop = asyncio.new_event_loop()
    started = threading.Event()

    async def waits_for_a_result_nobody_sets():
        started.set()
        await loop.create_future()

    task = loop.create_task(waits_for_a_result_nobody_sets(), name="stuck-ingest")

    def serve():
        with contextlib.suppress(asyncio.CancelledError):
            loop.run_until_complete(task)

    runner = threading.Thread(target=serve, daemon=True)
    runner.start()
    started.wait(5)
    undo = exit_trace.install(tmp_path)
    try:
        exit_trace.record("os._exit", "status=1", ends_this_process=True)
    finally:
        undo()
        loop.call_soon_threadsafe(task.cancel)
        runner.join(5)
        loop.close()

    (log,) = tmp_path.glob("*.log")
    text = log.read_text()
    assert "-- task stuck-ingest cancelling=0 awaiting=<Future pending" in text
    assert "await loop.create_future()" in text
