"""Who ends a Windows xdist worker (#476, #211). On only when LUMINARY_EXIT_TRACE names a folder.

A worker dies mid-ingest with status 1 and no output: no timeout notice (timeout_notice.py),
no "Event loop is closed" since #691, no faulthandler dump. On Windows, status 1 is what
`Popen.kill()` and `Popen.terminate()` give (`TerminateProcess(handle, 1)`), what `taskkill
/F` gives, what pytest-timeout's `os._exit(1)` gives, and what a native library's `exit(1)`
gives. This records, in `<folder>/<pid>.log` and fsynced before the call goes through, every
Python-level way to end a process:

- `os._exit`, `os.abort`, `signal.raise_signal`: this process ends, so every thread's stack;
- `os.kill`, which on Windows is `TerminateProcess` with the signal number as the status;
- `_winapi.TerminateProcess`, under `Popen.kill`/`terminate`, with the target's pid;
- a subprocess that runs `taskkill`, whose `/T` also ends the target's children.

Each process writes its pid, its parent's (a venv's `python.exe` is a launcher, so a worker is
two processes) and its xdist worker id first, and "python exit" from `atexit` when Python ends
normally. A dead worker whose log has neither an ending of its own nor a kill aimed at its pid in
another log was ended by native code, which is where to look next.
"""

from __future__ import annotations

import atexit
import os
import signal
import subprocess
import sys
import threading
import time
import traceback
from collections.abc import Callable
from pathlib import Path

_lock = threading.Lock()
_log: Path | None = None


def _write(text: str) -> None:
    if _log is None:
        return
    with _lock, open(_log, "a", encoding="utf-8") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())


def _stacks(all_threads: bool) -> str:
    me = threading.get_ident()
    names = {t.ident: t.name for t in threading.enumerate()}
    out = []
    for ident, frame in sys._current_frames().items():  # noqa: SLF001
        if all_threads or ident == me:
            out.append(f"  -- thread {names.get(ident, ident)}\n")
            out.extend("    " + line for line in traceback.format_stack(frame))
    return "".join(out)


def record(event: str, detail: str, *, ends_this_process: bool) -> None:
    test = os.environ.get("PYTEST_CURRENT_TEST", "-")
    head = f"EVENT {time.strftime('%H:%M:%S')} {event} {detail} pid={os.getpid()} test={test}\n"
    _write(head + _stacks(all_threads=ends_this_process))


def _target_pid(handle: object) -> object:
    try:
        import ctypes  # noqa: PLC0415

        return ctypes.windll.kernel32.GetProcessId(int(handle))  # type: ignore[attr-defined]
    except Exception:  # noqa: BLE001 - a record without the pid beats none
        return "?"


def install(folder: Path) -> Callable[[], None]:
    """Trace into *folder* until the returned callable restores what was wrapped."""
    global _log
    folder.mkdir(parents=True, exist_ok=True)
    previous, _log = _log, folder / f"{os.getpid()}.log"
    worker = os.environ.get("PYTEST_XDIST_WORKER", "controller")
    _write(f"START pid={os.getpid()} parent={os.getppid()} worker={worker}\n")
    restore: list[Callable[[], None]] = []

    def wrap(owner: object, name: str, before: Callable[..., None]) -> None:
        original = getattr(owner, name)

        def traced(*args, **kwargs):
            before(*args, **kwargs)
            return original(*args, **kwargs)

        setattr(owner, name, traced)
        restore.append(lambda: setattr(owner, name, original))

    wrap(os, "_exit", lambda code=0: record("os._exit", f"status={code}", ends_this_process=True))
    wrap(os, "abort", lambda: record("os.abort", "", ends_this_process=True))
    wrap(
        signal,
        "raise_signal",
        lambda sig: record("raise_signal", f"signal={sig}", ends_this_process=True),
    )
    wrap(
        os,
        "kill",
        lambda pid, sig: record(
            "os.kill", f"target={pid} signal={sig}", ends_this_process=pid == os.getpid()
        ),
    )
    if sys.platform == "win32":
        import _winapi  # noqa: PLC0415

        def _terminate(handle, code):
            target = _target_pid(handle)
            record(
                "TerminateProcess",
                f"target={target} status={code}",
                ends_this_process=target == os.getpid(),
            )

        wrap(_winapi, "TerminateProcess", _terminate)

    original_popen_init = subprocess.Popen.__init__

    def popen_init(self, args, *rest, **kwargs):
        words = [args] if isinstance(args, (str, bytes, os.PathLike)) else list(args)
        if any("taskkill" in os.fsdecode(w).lower() for w in words if w is not None):
            record("taskkill", " ".join(map(os.fsdecode, words)), ends_this_process=False)
        original_popen_init(self, args, *rest, **kwargs)

    subprocess.Popen.__init__ = popen_init  # type: ignore[method-assign]
    restore.append(lambda: setattr(subprocess.Popen, "__init__", original_popen_init))

    def ended() -> None:
        _write(f"python exit pid={os.getpid()}\n")

    atexit.register(ended)
    restore.append(lambda: atexit.unregister(ended))

    def undo() -> None:
        global _log
        for step in reversed(restore):
            step()
        _log = previous  # a test's own trace hands back the session's

    return undo


def install_from_env() -> None:
    folder = os.environ.get("LUMINARY_EXIT_TRACE", "").strip()
    if folder:
        install(Path(folder))
