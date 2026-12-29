"""card state trigger skips merged reviews

A review made offline and merged into the card's past (#458) can leave `last_review` as it
was, so the update trigger took the replay for a change that is not a review and logged it
as `state`. Only the scheduler writes `reps` too, so the trigger now also requires it unchanged.

Revision ID: 0d6b7d994aa3
Revises: c4477e64576f
Create Date: 2026-12-29 19:23:54.771379

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0d6b7d994aa3"
down_revision: str | Sequence[str] | None = "c4477e64576f"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Spelled out, not imported: a revision is a record of what it did then.
_COLUMNS = (
    "flashcard_id, kind, state, step, stability, difficulty, due_date, last_review, reps, lapses"
)
_SNAPSHOT = (
    "NEW.fsrs_state, NEW.fsrs_step, NEW.fsrs_stability, NEW.fsrs_difficulty, "
    "NEW.due_date, NEW.last_review, NEW.reps, NEW.lapses"
)


def _trigger(when: str) -> str:
    insert = f"INSERT INTO card_state_events ({_COLUMNS}) VALUES (NEW.id, 'state', {_SNAPSHOT})"  # noqa: S608 -- constants, never input
    return (
        "CREATE TRIGGER card_state_changed "
        "AFTER UPDATE OF fsrs_state, fsrs_step, fsrs_stability, fsrs_difficulty, due_date "
        f"ON flashcards WHEN {when} BEGIN {insert}; END"
    )


def upgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS card_state_changed")
    op.execute(_trigger("NEW.last_review IS OLD.last_review AND NEW.reps IS OLD.reps"))


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS card_state_changed")
    op.execute(_trigger("NEW.last_review IS OLD.last_review"))
