"""flag book index sections

Revision ID: c4477e64576f
Revises: d899f505ea02
Create Date: 2026-12-28 09:32:46.025599

A back-of-book index is kept out of retrieval for answers (#442). The flag is set at
ingestion; this marks the sections already in the library, from their text. A plain
ALTER, never batch mode: rebuilding `sections` would cascade into its child rows (I-69).
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c4477e64576f"
down_revision: str | Sequence[str] | None = "d899f505ea02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _has_column(table: str, column: str) -> bool:
    return any(c["name"] == column for c in sa.inspect(op.get_bind()).get_columns(table))


def upgrade() -> None:
    # db_init's legacy bridge builds pre-Alembic databases from the live models.
    if not _has_column("sections", "is_book_index"):
        op.add_column(
            "sections",
            sa.Column("is_book_index", sa.Boolean(), server_default="0", nullable=False),
        )
    from app.services.book_index import is_book_index  # noqa: PLC0415 -- pure text check

    bind = op.get_bind()
    flagged = [
        sid
        for sid, body in bind.execute(sa.text("SELECT id, body FROM sections"))
        if is_book_index(body or "")
    ]
    if flagged:
        bind.execute(
            sa.text("UPDATE sections SET is_book_index = 1 WHERE id IN :ids").bindparams(
                sa.bindparam("ids", expanding=True)
            ),
            {"ids": flagged},
        )


def downgrade() -> None:
    if _has_column("sections", "is_book_index"):
        op.execute("ALTER TABLE sections DROP COLUMN is_book_index")
