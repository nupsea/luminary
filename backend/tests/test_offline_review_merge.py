"""A review made offline merges with the desktop's: the card ends where every review, in the
order they were made, takes it, and none is lost (#458).

The phone sends a review with the time it was made. One the card's log has moved past is placed
at that time and the log replayed. The test the issue names: a card reviewed on both devices
equals a card that took the same reviews, at the same times, one after another.
"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text, update

from app.db_init import init_database
from app.main import app
from app.models import CardStateEventModel, FlashcardModel, ReviewEventModel, StudySessionModel
from tests.factories import make_card, make_document
from tests.test_drop_content_type_migration import _migrate

DOC = "doc-merge"
BEFORE_TRIGGER = "c4477e64576f"
START = datetime.now(UTC).replace(tzinfo=None) - timedelta(days=3)


@pytest.fixture(autouse=True)
def no_fuzz(monkeypatch):
    """Fuzz draws at random, and a merge replays without it; the cards compared share no draw."""
    from fsrs.scheduler import Scheduler  # noqa: PLC0415

    monkeypatch.setattr(Scheduler, "_get_fuzzed_interval", lambda self, *, interval: interval)


@pytest.fixture
async def client(memory_db):
    async with memory_db.factory() as session:
        session.add(make_document(id=DOC))
        await session.commit()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c


async def _card(memory_db) -> str:
    """A new card made three days ago, so reviews since then fall inside its life."""
    card = make_card(document_id=DOC, fsrs_state="new", due_date=START)
    async with memory_db.factory() as session:
        session.add(card)
        await session.commit()
        await session.execute(
            update(CardStateEventModel)
            .where(CardStateEventModel.flashcard_id == card.id)
            .values(at=START)
        )
        await session.commit()
    return card.id


async def _review(client, card_id: str, rating: str, at: datetime | None = None, **extra):
    body = {"rating": rating, **extra}
    if at is not None:
        body["reviewed_at"] = at.replace(tzinfo=UTC).isoformat()
    resp = await client.post(f"/flashcards/{card_id}/review", json=body)
    assert resp.status_code == 200, resp.text
    return resp


async def _schedule(memory_db, card_id: str) -> tuple:
    async with memory_db.factory() as session:
        c = await session.get(FlashcardModel, card_id)
        return (
            c.fsrs_state,
            c.fsrs_step,
            round(c.fsrs_stability, 9),
            round(c.fsrs_difficulty, 9),
            c.due_date,
            c.last_review,
            c.reps,
            c.lapses,
        )


async def _log(memory_db, card_id: str) -> list[CardStateEventModel]:
    async with memory_db.factory() as session:
        rows = await session.execute(
            select(CardStateEventModel)
            .where(CardStateEventModel.flashcard_id == card_id)
            .order_by(CardStateEventModel.id)
        )
        return list(rows.scalars())


def _ago(hours: float) -> datetime:
    return datetime.now(UTC).replace(tzinfo=None) - timedelta(hours=hours)


async def test_a_phone_review_the_desktop_moved_past_equals_both_in_the_order_made(
    client, memory_db
):
    t1, t2, t3 = _ago(50), _ago(26), _ago(2)
    # The order things happened: the phone at t1 and t3, offline; the desktop at t2.
    in_order = await _card(memory_db)
    for rating, at in (("good", t1), ("again", t2), ("good", t3)):
        await _review(client, in_order, rating, at)

    # The order they arrived: the desktop's first, then the phone's when it came back online.
    merged = await _card(memory_db)
    await _review(client, merged, "again", t2)
    await _review(client, merged, "good", t1)
    await _review(client, merged, "good", t3)

    assert await _schedule(memory_db, merged) == await _schedule(memory_db, in_order)
    reviews = [e for e in await _log(memory_db, merged) if e.kind == "review"]
    assert sorted((e.at, e.rating) for e in reviews) == [(t1, "good"), (t2, "again"), (t3, "good")]


async def test_a_merge_is_logged_as_a_merge_never_as_a_change_that_is_not_a_review(
    client, memory_db
):
    card_id = await _card(memory_db)
    await _review(client, card_id, "good", _ago(5))
    await _review(client, card_id, "hard", _ago(10))
    kinds = [e.kind for e in await _log(memory_db, card_id)]
    # A `state` row would read as a reset, and every later merge would start from it.
    assert kinds == ["created", "review", "review", "merge"]
    last = (await _log(memory_db, card_id))[-1]
    card = await _schedule(memory_db, card_id)
    assert (last.state, last.due_date, last.reps, last.lapses) == (
        card[0],
        card[4],
        card[6],
        card[7],
    )


async def test_a_review_arriving_in_order_is_not_replayed(client, memory_db):
    card_id = await _card(memory_db)
    await _review(client, card_id, "good", _ago(5))
    await _review(client, card_id, "good", _ago(1))
    assert [e.kind for e in await _log(memory_db, card_id)] == ["created", "review", "review"]


async def test_a_time_ahead_of_the_server_counts_as_now_and_one_before_the_card_as_its_start(
    client, memory_db
):
    card_id = await _card(memory_db)
    before = datetime.now(UTC).replace(tzinfo=None)
    await _review(client, card_id, "good", datetime.now(UTC) + timedelta(days=2))
    after = datetime.now(UTC).replace(tzinfo=None)
    assert before <= (await _schedule(memory_db, card_id))[5] <= after

    await _review(client, card_id, "good", START - timedelta(days=30))
    reviews = [e for e in await _log(memory_db, card_id) if e.kind == "review"]
    assert min(e.at for e in reviews) == START


async def test_an_offline_review_counts_on_the_day_it_was_made(client, memory_db):
    card_id = await _card(memory_db)
    async with memory_db.factory() as session:
        study = StudySessionModel(id=str(uuid.uuid4()), mode="phone")
        session.add(study)
        await session.commit()
    made = _ago(30)
    await _review(client, card_id, "good", made, session_id=study.id)
    async with memory_db.factory() as session:
        events = (await session.execute(select(ReviewEventModel))).scalars().all()
    assert [(e.flashcard_id, e.reviewed_at) for e in events] == [(card_id, made)]


async def test_a_retried_review_is_answered_not_done_twice(client, memory_db):
    card_id = await _card(memory_db)
    body = {"rating": "good", "reviewed_at": _ago(3).replace(tzinfo=UTC).isoformat()}
    headers = {"Idempotency-Key": "phone-review-1"}
    first = await client.post(f"/flashcards/{card_id}/review", json=body, headers=headers)
    again = await client.post(f"/flashcards/{card_id}/review", json=body, headers=headers)
    assert first.status_code == again.status_code == 200
    assert first.json() == again.json()
    assert [e.kind for e in await _log(memory_db, card_id)] == ["created", "review"]


async def test_the_upgrade_moves_the_trigger_and_the_models_build_the_same_one(memory_db):
    async def trigger_sql() -> str:
        async with memory_db.engine.begin() as conn:
            row = await conn.execute(
                text("SELECT sql FROM sqlite_master WHERE name = 'card_state_changed'")
            )
            return " ".join(row.scalar_one().split())

    await init_database(memory_db.engine)
    built = await trigger_sql()
    await _migrate(memory_db.engine, BEFORE_TRIGGER)
    assert "NEW.reps IS OLD.reps" not in await trigger_sql()
    await init_database(memory_db.engine)
    upgraded = await trigger_sql()
    assert "NEW.last_review IS OLD.last_review AND NEW.reps IS OLD.reps" in upgraded
    assert upgraded.replace("IF NOT EXISTS ", "") == built.replace("IF NOT EXISTS ", "")
