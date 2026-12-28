"""A connection whose test loop closed mid-call still closes when asked (#476, #211)."""

import asyncio
import threading

import aiosqlite


def test_a_call_finishing_after_its_loop_closed_leaves_the_thread_serving(tmp_path):
    loop = asyncio.new_event_loop()
    db = loop.run_until_complete(aiosqlite.connect(tmp_path / "t.db"))
    gate = threading.Event()

    # A call still on the connection's thread when the loop is torn down, as an
    # app background task's query is at the end of a test.
    pending = loop.create_task(db._execute(gate.wait))
    loop.run_until_complete(asyncio.sleep(0.05))
    pending.cancel()
    loop.run_until_complete(asyncio.gather(pending, return_exceptions=True))
    loop.close()

    gate.set()
    db._thread.join(timeout=0.5)
    assert db._thread.is_alive(), "the thread died handing a result to a closed loop"

    # SQLAlchemy's later close of a leaked connection: it still runs.
    db.stop()
    db._thread.join(timeout=5)
    assert not db._thread.is_alive()
    assert db._connection is None, "the SQLite handle was left open"
