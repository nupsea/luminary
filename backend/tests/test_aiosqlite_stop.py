"""A force close during a graceful close lets the graceful close finish (#476).

SQLAlchemy's `terminate()` runs `await conn.close()` in a shielded task and, when it
is cancelled, `conn.stop()`. Before the fix the graceful close then waited forever
on a stop queued behind the thread's end, and the loop's teardown held until
pytest-timeout ended the worker.
"""

import asyncio

import aiosqlite
import pytest

import app.database  # noqa: F401 - installs the fix, as the app does


@pytest.mark.parametrize("cancelled", [False, True], ids=["not_cancelled", "cancelled"])
async def test_a_force_close_during_a_graceful_close_lets_it_finish(cancelled):
    conn = await aiosqlite.connect(":memory:")
    graceful = asyncio.ensure_future(conn.close())
    await asyncio.sleep(0)  # the graceful close has queued its close on the thread
    conn.stop()  # the force close
    if cancelled:
        graceful.cancel()  # teardown's one cancel, taken while the close is queued

    done, _ = await asyncio.wait({graceful}, timeout=5)

    if not done:  # free the loop for teardown, then fail
        graceful.cancel()
        await asyncio.wait({graceful}, timeout=1)
    assert done, "the graceful close never finished"
    conn._thread.join(timeout=5)
    assert not conn._thread.is_alive()
    assert conn._connection is None


async def test_a_plain_close_still_closes_and_ends_the_thread():
    conn = await aiosqlite.connect(":memory:")
    assert await conn.execute_fetchall("select 1") == [(1,)]

    await conn.close()

    conn._thread.join(timeout=5)
    assert not conn._thread.is_alive()
    assert conn._connection is None
