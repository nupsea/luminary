"""quiz recall items

Revision ID: d899f505ea02
Revises: 610458911b95
Create Date: 2026-12-18

A `recall` item kind with no level, and a recall answer's text and grading on the attempt.

SQLite cannot alter a CHECK constraint, so `quizzes` and `quiz_items` are rebuilt from their own
stored DDL. Dropping a table with foreign keys on deletes every row that cascades from it (I-69),
so the three tables hanging off them are copied aside first and put back after.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import sqlite

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d899f505ea02"
down_revision: str | Sequence[str] | None = "610458911b95"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CHILDREN = ("quiz_options", "quiz_questions", "quiz_attempts")

_QUIZZES = [
    (
        "question_kinds IN ('single', 'multi', 'mixed')",
        "question_kinds IN ('single', 'multi', 'mixed', 'recall')",
    )
]
_ITEMS = [
    ("kind IN ('single', 'multi')", "kind IN ('single', 'multi', 'recall')"),
    ("difficulty VARCHAR NOT NULL,", "difficulty VARCHAR,"),
]


def _scalar(sql: str, **params: str) -> object:
    return op.get_bind().execute(sa.text(sql), params).scalar()


def _rebuilt_ddl(table: str, changes: list[tuple[str, str]]) -> str | None:
    """The table's stored DDL with *changes* applied; None when they already are."""
    ddl = str(_scalar("SELECT sql FROM sqlite_master WHERE type='table' AND name=:t", t=table))
    new = ddl
    for old, replacement in changes:
        if replacement in new:
            continue
        if old not in new:
            raise RuntimeError(f"{table}: expected {old!r} in its DDL")
        new = new.replace(old, replacement)
    return None if new == ddl else new


def _rebuild(table: str, changes: list[tuple[str, str]]) -> None:
    ddl = _rebuilt_ddl(table, changes)
    if ddl is None:
        return
    # SQLite stores the name quoted once a table has been renamed.
    heads = (f"CREATE TABLE {table} (", f'CREATE TABLE "{table}" (')
    head = next((h for h in heads if ddl.startswith(h)), None)
    if head is None:
        raise RuntimeError(f"{table}: unexpected DDL header {ddl[:40]!r}")
    index_sql = (
        "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=:t AND sql IS NOT NULL"
    )
    indexes = op.get_bind().execute(sa.text(index_sql), {"t": table}).scalars().all()
    op.execute(ddl.replace(head, f"CREATE TABLE _new_{table} (", 1))
    op.execute(f"INSERT INTO _new_{table} SELECT * FROM {table}")
    op.execute(f"DROP TABLE {table}")
    op.execute(f"ALTER TABLE _new_{table} RENAME TO {table}")
    for index in indexes:
        op.execute(index)


def _rebuild_keeping_children(quizzes: list, items: list) -> None:
    for child in _CHILDREN:
        op.execute(f"CREATE TABLE _keep_{child} AS SELECT * FROM {child}")
    _rebuild("quizzes", quizzes)
    _rebuild("quiz_items", items)
    for child in _CHILDREN:
        op.execute(f"DELETE FROM {child}")
        op.execute(f"INSERT INTO {child} SELECT * FROM _keep_{child}")
        op.execute(f"DROP TABLE _keep_{child}")


def _columns(table: str) -> set[str]:
    return {c["name"] for c in sa.inspect(op.get_bind()).get_columns(table)}


def upgrade() -> None:
    _rebuild_keeping_children(_QUIZZES, _ITEMS)
    # db_init's legacy bridge builds pre-Alembic databases from the live models.
    existing = _columns("quiz_attempts")
    with op.batch_alter_table("quiz_attempts", schema=None, recreate="never") as batch_op:
        if "answer_text" not in existing:
            batch_op.add_column(sa.Column("answer_text", sa.Text(), nullable=True))
        if "grading" not in existing:
            batch_op.add_column(sa.Column("grading", sqlite.JSON(), nullable=True))


def downgrade() -> None:
    recall = _scalar("SELECT count(*) FROM quiz_items WHERE kind = 'recall'")
    if recall:
        raise RuntimeError(f"{recall} recall quiz items would violate the old schema")
    op.execute("ALTER TABLE quiz_attempts DROP COLUMN grading")
    op.execute("ALTER TABLE quiz_attempts DROP COLUMN answer_text")
    _rebuild_keeping_children(
        [(new, old) for old, new in _QUIZZES], [(new, old) for old, new in _ITEMS]
    )
