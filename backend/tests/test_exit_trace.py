"""The worker-exit trace (#476, #211) records a kill with its target and the stack that sent it."""

import os
import subprocess
import sys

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
