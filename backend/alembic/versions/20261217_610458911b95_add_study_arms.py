"""add study arms

Revision ID: 610458911b95
Revises: 9f257ad0a1b1
Create Date: 2026-12-17 20:56:53.353533

The random arm each section is put in for a study feature, so the feature's effect on
delayed retention can be compared within one learner (#627).
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "610458911b95"
down_revision: str | Sequence[str] | None = "9f257ad0a1b1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # db_init's legacy bridge builds pre-Alembic databases from the live models.
    if sa.inspect(op.get_bind()).has_table("study_arms"):
        return
    op.create_table(
        "study_arms",
        sa.Column("feature", sa.String(length=32), nullable=False),
        sa.Column("section_id", sa.String(), nullable=False),
        sa.Column("unit_id", sa.String(), nullable=False),
        sa.Column("document_id", sa.String(), nullable=False),
        sa.Column("arm", sa.String(length=3), nullable=False),
        sa.Column("assigned_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("arm IN ('on', 'off')", name="ck_study_arms_arm"),
        sa.ForeignKeyConstraint(["document_id"], ["documents.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("feature", "section_id"),
    )
    op.create_index("ix_study_arms_document", "study_arms", ["document_id"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_study_arms_document", table_name="study_arms")
    op.drop_table("study_arms")
