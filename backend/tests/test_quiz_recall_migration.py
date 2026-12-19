"""The recall migration rebuilds `quizzes` and `quiz_items` and keeps what hangs off them.

With foreign keys on, dropping either table deletes its options, questions and attempts (I-69).
"""

import sqlite3

import pytest

from app.database import make_engine
from app.db_init import _alembic_config, init_database

BEFORE = "610458911b95"
_CHILDREN = ("quiz_options", "quiz_questions", "quiz_attempts")


def _sql(db, statements: list[str]) -> list:
    c = sqlite3.connect(db)
    c.execute("PRAGMA foreign_keys=ON")
    try:
        out = [c.execute(s).fetchall() for s in statements]
        c.commit()
        return out
    finally:
        c.close()


def _count(db, table: str) -> int:
    return _sql(db, [f"SELECT count(*) FROM {table}"])[0][0][0]


async def _to(db, revision: str | None) -> None:
    engine = make_engine(f"sqlite+aiosqlite:///{db}")
    try:
        await init_database(engine)
        if revision:
            async with engine.begin() as conn:

                def _down(sync_conn) -> None:
                    from alembic import command  # noqa: PLC0415

                    command.downgrade(_alembic_config(sync_conn), revision)

                await conn.run_sync(_down)
    finally:
        await engine.dispose()


_QUIZ_ROWS = [
    "INSERT INTO documents (id, title, format, word_count, page_count, file_path, stage, tags, "
    "created_at, last_accessed_at) VALUES ('d', 'd', 'md', 0, 0, 'x', 'complete', '[]', "
    "'2026-12-01', '2026-12-01')",
    "INSERT INTO quizzes VALUES ('q', 'd', 'document', 'd', 'medium', 'practice', 1, 'single', "
    "'complete', NULL, NULL, NULL, '2026-12-01', NULL)",
    "INSERT INTO quiz_items VALUES ('i', 'd', NULL, 'single', 'medium', 'Why?', '[]', NULL, NULL, "
    "'model', 'unchecked', '2026-12-01')",
    "INSERT INTO quiz_options VALUES ('o', 'i', 0, 'Because.', 1, '', NULL, NULL, NULL)",
    "INSERT INTO quiz_questions VALUES ('q', 0, 'i', '[\"o\"]')",
    "INSERT INTO quiz_attempts (id, quiz_id, position, item_id, selected_option_ids, outcome, "
    "score, answered_at) VALUES ('a', 'q', 0, 'i', '[\"o\"]', 'correct', 1.0, '2026-12-01')",
]

_RECALL_ITEM = (
    "INSERT INTO quiz_items VALUES ('r', 'd', NULL, 'recall', NULL, 'What?', '[]', NULL, NULL, "
    "'model', 'unchecked', '2026-12-01')"
)


async def test_the_upgrade_keeps_every_answer_and_admits_a_recall_item(tmp_path):
    db = tmp_path / "lib.db"
    await _to(db, BEFORE)
    _sql(db, _QUIZ_ROWS)
    with pytest.raises(sqlite3.IntegrityError):
        _sql(db, [_RECALL_ITEM])

    await _to(db, None)

    assert {t: _count(db, t) for t in _CHILDREN} == dict.fromkeys(_CHILDREN, 1)
    _sql(db, [_RECALL_ITEM, "UPDATE quiz_attempts SET answer_text = 'mine', grading = '{}'"])
    assert _count(db, "quiz_items") == 2
    # The rebuilt table still refuses a kind it does not know.
    with pytest.raises(sqlite3.IntegrityError):
        _sql(db, [_RECALL_ITEM.replace("'r'", "'x'").replace("'recall'", "'essay'")])
    # And still cascades: the foreign keys were carried over with the DDL.
    _sql(db, ["DELETE FROM quiz_items WHERE id = 'i'"])
    assert {t: _count(db, t) for t in _CHILDREN} == dict.fromkeys(_CHILDREN, 0)


async def test_the_downgrade_keeps_answers_and_refuses_over_a_recall_item(tmp_path):
    db = tmp_path / "lib.db"
    await _to(db, None)
    _sql(db, _QUIZ_ROWS)
    await _to(db, BEFORE)
    assert {t: _count(db, t) for t in _CHILDREN} == dict.fromkeys(_CHILDREN, 1)

    await _to(db, None)
    _sql(db, [_RECALL_ITEM])
    with pytest.raises(RuntimeError, match="recall quiz items"):
        await _to(db, BEFORE)
