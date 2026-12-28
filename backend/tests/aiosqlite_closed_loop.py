"""aiosqlite's worker thread outlives a closed event loop instead of dying.

Each aiosqlite connection runs its SQLite calls on its own thread and hands every
result back with `future.get_loop().call_soon_threadsafe(...)`. pytest-asyncio and
`TestClient` give each test its own loop, and when that loop closes while a call
is still on the thread, the hand-back raises `RuntimeError: Event loop is closed`.
aiosqlite's `except` branch then tries the same hand-back for the error, raises
again, and the thread ends with its queue undrained. The connection's close, which
SQLAlchemy queues later, is never run, so the SQLite handle stays open for the rest
of the worker process.

Measured on master (ce92a369), with every call that finished after its loop closed
recorded: 26 thread deaths in one green run of the suite on macOS, 17 in one green
run on the Windows job, where they surface as the "Event loop is closed" lines
that precede most worker deaths in #476 and #211. Two sources:

- an app background task (the enrichment worker's poll, note clustering) still
  waiting on a query when its test's loop is torn down;
- `aiosqlite.Connection.__del__` on a leaked connection, whose `stop()` binds its
  future to whatever `asyncio.get_event_loop()` returns, which by then is an
  earlier test's closed loop.

Nobody is waiting on a closed loop's future, so the only correct thing left is to
drop that one hand-back and keep serving the queue. That is all this changes.
"""

from collections.abc import Callable
from typing import Any

import aiosqlite.core as _core


def _hand_back(future: Any, setter: Callable[[Any, Any], None], value: Any) -> None:
    try:
        future.get_loop().call_soon_threadsafe(setter, future, value)
    except RuntimeError:
        # The loop is closed: its waiter is gone with it.
        pass


def _connection_worker_thread(tx: Any) -> None:
    while True:
        future, function = tx.get()
        try:
            result = function()
        except BaseException as e:  # noqa: BLE001 - aiosqlite hands every error back
            if future:
                _hand_back(future, _core.set_exception, e)
            continue
        if future:
            _hand_back(future, _core.set_result, result)
        if result is _core._STOP_RUNNING_SENTINEL:
            break


def install() -> None:
    """`Connection.__init__` reads the module global, so new connections use this."""
    _core._connection_worker_thread = _connection_worker_thread
