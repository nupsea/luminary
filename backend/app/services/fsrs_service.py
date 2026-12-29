"""FSRS spaced-repetition scheduling service.

Uses fsrs v6 (Scheduler) to update card stability, difficulty, due date,
and state after each review. Tracks reps and lapses manually since fsrs v6
Card no longer exposes those fields.

A review made offline (a phone, #458) arrives with the time it was made. One later than
everything in the card's log is scheduled as any review is. One that the log has moved past
(the desktop reviewed the card meanwhile) is placed at its time and the card's log is replayed,
so the card ends where the reviews, in the order they happened, take it, and none is lost.
"""

import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Literal, cast

from sqlalchemy.ext.asyncio import AsyncSession

from app.exceptions import NotFound
from app.models import CardStateEventModel, FlashcardModel
from app.repos.deck_stats_repo import DeckStatsRepo
from app.repos.flashcard_repo import FlashcardRepo
from app.repos.study_repo import StudyRepo
from app.services.misconceptions import resolve_on_review

if TYPE_CHECKING:
    from fsrs import Card, Scheduler

logger = logging.getLogger(__name__)

Rating = Literal["again", "hard", "good", "easy"]

RATING_MAP: dict[str, int] = {
    "again": 1,  # Rating.Again
    "hard": 2,  # Rating.Hard
    "good": 3,  # Rating.Good
    "easy": 4,  # Rating.Easy
}

# fsrs v6 State enum values: Learning=1, Review=2, Relearning=3
_STATE_INT_TO_STR: dict[int, str] = {
    1: "learning",
    2: "review",
    3: "relearning",
}

_STATE_STR_TO_INT: dict[str, int] = {
    "new": 1,
    "learning": 1,
    "review": 2,
    "relearning": 3,
}


@dataclass(frozen=True)
class Schedule:
    """A card's schedule: as the card holds it, or as a row of its log recorded it."""

    state: str | None
    step: int | None
    stability: float | None
    difficulty: float | None
    due: datetime | None
    last_review: datetime | None
    reps: int
    lapses: int

    @classmethod
    def of_card(cls, card: FlashcardModel) -> "Schedule":
        return cls(
            card.fsrs_state,
            card.fsrs_step,
            card.fsrs_stability,
            card.fsrs_difficulty,
            card.due_date,
            card.last_review,
            card.reps or 0,
            card.lapses or 0,
        )

    def write_to(self, card: FlashcardModel) -> None:
        card.fsrs_state = self.state or "learning"
        card.fsrs_step = self.step
        card.fsrs_stability = self.stability or 0.0
        card.fsrs_difficulty = self.difficulty or 0.0
        card.due_date = self.due
        card.last_review = self.last_review
        card.reps = self.reps
        card.lapses = self.lapses

    @classmethod
    def of_row(cls, row: CardStateEventModel) -> "Schedule":
        return cls(
            row.state,
            row.step,
            row.stability,
            row.difficulty,
            row.due_date,
            row.last_review,
            row.reps or 0,
            row.lapses or 0,
        )


def review_time(reviewed_at: datetime | None) -> datetime:
    """When a review counts as made, in naive UTC as SQLite keeps it: now, or the time a device
    reviewed offline (#458). A naive time is taken as UTC; one ahead of this clock as now."""
    now = datetime.now(UTC).replace(tzinfo=None)
    if reviewed_at is None:
        return now
    at = reviewed_at.astimezone(UTC).replace(tzinfo=None) if reviewed_at.tzinfo else reviewed_at
    return min(at, now)


def _fsrs_card(card_id: str, before: Schedule, at: datetime) -> "Card":
    from fsrs import Card  # noqa: PLC0415

    # Rebuilt at step 0, Good never reached the last learning step (#533). Only a review
    # card has no step; every other state is rebuilt as Learning or Relearning.
    step = None if before.state == "review" else (before.step or 0)
    last = before.last_review
    return Card.from_dict(
        {
            "card_id": abs(hash(card_id)) % (10**12),
            "state": _STATE_STR_TO_INT.get(before.state or "new", 1),
            "step": step,
            "stability": before.stability or None,
            "difficulty": before.difficulty or None,
            "due": (before.due or at).replace(tzinfo=UTC).isoformat(),
            "last_review": last.replace(tzinfo=UTC).isoformat() if last else None,
        }
    )


def review(
    card_id: str, before: Schedule, rating: Rating, at: datetime, scheduler: "Scheduler"
) -> Schedule:
    """The schedule *rating* at *at* (naive UTC) gives a card that stood at *before*."""
    from fsrs import Rating as FsrsRating  # noqa: PLC0415

    card = _fsrs_card(card_id, before, at)
    after, _ = scheduler.review_card(card, FsrsRating(RATING_MAP[rating]), at.replace(tzinfo=UTC))
    state = after.state.value if hasattr(after.state, "value") else int(after.state)
    return Schedule(
        state=_STATE_INT_TO_STR.get(state, "learning"),
        step=after.step,
        stability=after.stability or 0.0,
        difficulty=after.difficulty or 0.0,
        due=after.due.replace(tzinfo=None),
        last_review=at,
        reps=before.reps + 1,
        lapses=before.lapses + (rating == "again"),
    )


def replay(
    card_id: str, log: list[CardStateEventModel], rating: Rating, at: datetime
) -> tuple[Schedule, Schedule]:
    """The card's log with a review of *rating* at *at* placed in it, replayed in time order.

    A row that is not a review (created, baseline, a release or an archive) sets the schedule
    to what it recorded; a review is scheduled again from the schedule before it, by its rating
    and time. `merge` rows record what an earlier replay gave and are not replayed. Fuzz is off,
    so a replay gives the same schedule however often it runs. Returns the schedule at the end
    and the one the placed review gave.
    """
    from fsrs import Scheduler  # noqa: PLC0415

    scheduler = Scheduler(enable_fuzzing=False)
    rows = [row for row in log if row.kind != "merge"]
    # A review cannot come before the card: a phone's clock that far behind is put right.
    at = max(at, rows[0].at)
    placed = next((i for i, row in enumerate(rows) if row.at > at), len(rows))

    def then(now: Schedule, row: CardStateEventModel) -> Schedule:
        if row.kind != "review":
            return Schedule.of_row(row)
        return review(card_id, now, cast(Rating, row.rating), row.at, scheduler)

    # rows[0] is the card's created or baseline row, and at least it comes before the review.
    now = Schedule.of_row(rows[0])
    for row in rows[1:placed]:
        now = then(now, row)
    own = now = review(card_id, now, rating, at, scheduler)
    for row in rows[placed:]:
        now = then(now, row)
    return now, own


def _log_row(
    card_id: str,
    kind: str,
    schedule: Schedule,
    rating: Rating | None,
    device_id: str | None,
    client_seq: int | None,
    at: datetime,
) -> CardStateEventModel:
    return CardStateEventModel(
        flashcard_id=card_id,
        kind=kind,
        rating=rating,
        state=schedule.state,
        step=schedule.step,
        stability=schedule.stability,
        difficulty=schedule.difficulty,
        due_date=schedule.due,
        last_review=schedule.last_review,
        reps=schedule.reps,
        lapses=schedule.lapses,
        device_id=device_id,
        client_seq=client_seq,
        at=at,
    )


class FSRSService:
    """Schedules flashcard reviews using the FSRS algorithm."""

    async def schedule(
        self,
        card_id: str,
        rating: Rating,
        session: AsyncSession,
        *,
        device_id: str | None = None,
        client_seq: int | None = None,
        reviewed_at: datetime | None = None,
    ) -> FlashcardModel:
        """Apply an FSRS review, log what the scheduler produced (#453), and commit both with
        whatever the caller added to *session* (its `review_events` row) in one transaction.

        *reviewed_at* is when a device made the review offline (#458); a time ahead of the
        server's clock is taken as now.
        """
        from fsrs import Scheduler  # noqa: PLC0415

        repo = FlashcardRepo(session)
        db_card = await repo.find(card_id)
        if db_card is None:
            raise NotFound(f"Flashcard {card_id} not found")

        now = datetime.now(UTC).replace(tzinfo=None)
        at = review_time(reviewed_at)
        log = await repo.state_log(card_id) if reviewed_at is not None else []
        merged = bool(log) and any(row.at > at for row in log)
        if merged:
            after, own = replay(card_id, log, rating, at)
            at = own.last_review or at
        else:
            after = own = review(card_id, Schedule.of_card(db_card), rating, at, Scheduler())

        after.write_to(db_card)
        session.add(_log_row(card_id, "review", own, rating, device_id, client_seq, at))
        if merged:
            session.add(_log_row(card_id, "merge", after, None, device_id, client_seq, now))

        # successful recall closes any open misconceptions recorded for this card
        # (docs/recommender-spec.md); rides the same commit as the review itself
        await resolve_on_review(session, card_id, rating)

        await session.commit()
        await session.refresh(db_card)
        logger.info(
            "Flashcard reviewed",
            extra={
                "card_id": card_id,
                "rating": rating,
                "new_state": db_card.fsrs_state,
                "merged": merged,
            },
        )
        return db_card

    async def get_struggling_cards(
        self,
        session: AsyncSession,
        document_id: str | None = None,
        again_threshold: int = 3,
        days: int = 14,
    ) -> list[dict]:
        """Return flashcards with >= again_threshold 'again' ratings in the last N days.

        Each result dict contains flashcard_id, question, again_count, source_section_id.
        source_section_id is None for cards without an associated chunk/section.
        """
        cutoff = datetime.now(UTC) - timedelta(days=days)

        # Step 1: count 'again' events per flashcard within the window
        counts = await StudyRepo(session).again_counts_since(cutoff, again_threshold)

        if not counts:
            return []

        # Step 2: fetch flashcard details + section_id via chunk join
        card_rows = await DeckStatsRepo(session).with_section_ids(
            card_ids=list(counts), document_id=document_id or None
        )
        results: list[dict] = []
        for card, section_id in card_rows:
            results.append(
                {
                    "flashcard_id": card.id,
                    "document_id": card.document_id,
                    "question": card.question,
                    "again_count": counts[card.id],
                    "source_section_id": section_id,
                }
            )

        results.sort(key=lambda r: r["again_count"], reverse=True)
        logger.debug(
            "get_struggling_cards: document_id=%s threshold=%d days=%d found=%d",
            document_id,
            again_threshold,
            days,
            len(results),
        )
        return results


_fsrs_service: FSRSService | None = None


def get_fsrs_service() -> FSRSService:
    global _fsrs_service  # noqa: PLW0603
    if _fsrs_service is None:
        _fsrs_service = FSRSService()
    return _fsrs_service
