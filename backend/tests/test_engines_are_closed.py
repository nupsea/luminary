"""Every engine is closed, never just dropped (#476).

Collecting an engine closes nothing: each pooled aiosqlite connection keeps its worker
thread, and its handle on the database file, until it is closed. The tests dropped the
default engine after each test and the app never disposed it at shutdown, so one xdist
worker held 15 to 25 of these threads by the end of a run, and on Windows a SQLite call
on a new library's database sat out the 120 s timeout behind them.

The app's own engine is now disposed at shutdown, after the enrichment poll has finished
the query it was in: cancelled mid-query, its connection was closed by a task the
shutting-down loop never ran.
"""

import threading
import time

from fastapi.testclient import TestClient

import app.database as db_module
from app.main import app


def _sqlite_threads() -> int:
    return sum(1 for t in threading.enumerate() if "_connection_worker_thread" in t.name)


def _settled(expected: int, timeout: float = 2.0) -> int:
    # A closed connection's thread ends just after its stop is served.
    deadline = time.monotonic() + timeout
    while _sqlite_threads() > expected and time.monotonic() < deadline:
        time.sleep(0.02)
    return _sqlite_threads()


async def test_dispose_engines_closes_every_pooled_connection(tmp_path):
    before = _sqlite_threads()
    saved = db_module._engine, db_module._session_factory
    engine = db_module.make_engine(f"sqlite+aiosqlite:///{tmp_path / 'closed.db'}")
    db_module._engine = engine
    try:
        async with engine.connect() as first, engine.connect() as second:
            await first.exec_driver_sql("select 1")
            await second.exec_driver_sql("select 1")
        assert _sqlite_threads() == before + 2

        await db_module.dispose_engines()

        assert db_module._engine is None
        assert _settled(before) == before
    finally:
        db_module._engine, db_module._session_factory = saved


def test_the_app_closes_its_engine_when_it_shuts_down():
    before = _sqlite_threads()
    with TestClient(app) as client:
        assert client.get("/notes").status_code == 200
    assert _settled(before) == before
