"""A chapter pretest (#628): a few questions before reading, never a review (I-91)."""

import random
from datetime import UTC, datetime

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select

from app.main import app
from app.models import CardStateEventModel, FlashcardModel, ReviewEventModel, StudyArmModel
from app.services import chapter_pretest
from tests.factories import make_card, make_chunk, make_document, make_section


class _Draws(random.Random):
    """Draws `arm` wherever the service picks an arm; samples like any Random."""

    def __init__(self, arm: str) -> None:
        super().__init__(0)
        self.arm = arm

    def choice(self, seq):  # type: ignore[no-untyped-def,override]
        return self.arm if self.arm in seq else super().choice(seq)


SCHEDULE = ("fsrs_state", "due_date", "fsrs_stability", "fsrs_difficulty", "reps", "last_review")


@pytest.fixture
async def book(memory_db):
    async with memory_db.factory() as session:
        session.add(make_document(id="doc", title="DDIA", format="pdf", file_path="/x"))
        session.add(make_section(id="s1", document_id="doc", heading="Logs"))
        session.add(make_chunk(id="c1", document_id="doc", section_id="s1", text="A log."))
        now = datetime.now(UTC)
        for i in range(5):
            session.add(
                make_card(
                    id=f"card{i}",
                    document_id="doc",
                    chunk_id="c1",
                    question=f"Question {i}?",
                    source_excerpt="A log.",
                    fsrs_state="held",
                    grounding="verified",
                    created_at=now,
                    chapter_id="s1",
                )
            )
        await session.commit()
    return memory_db


async def _schedules(db) -> dict[str, tuple]:
    async with db.factory() as session:
        cards = (await session.execute(select(FlashcardModel))).scalars().all()
        return {c.id: tuple(getattr(c, f) for f in SCHEDULE) for c in cards}


async def _count(db, model) -> int:
    async with db.factory() as session:
        return (await session.execute(select(func.count()).select_from(model))).scalar_one()


async def test_the_on_arm_asks_three_unpractised_questions_and_moves_no_schedule(book):
    before = await _schedules(book)
    events_before = await _count(book, CardStateEventModel)
    async with book.factory() as session:
        got = await chapter_pretest.pretest_for_chapter("doc", "s1", session, _Draws("on"))
    assert got.arm == "on"
    assert len(got.cards) == chapter_pretest.QUESTIONS == 3
    assert len({c.id for c in got.cards}) == 3
    # I-91: a pretest is never a review.
    assert await _schedules(book) == before
    assert await _count(book, ReviewEventModel) == 0
    assert await _count(book, CardStateEventModel) == events_before


async def test_the_off_arm_asks_nothing_and_both_arms_are_kept(book):
    async with book.factory() as session:
        off = await chapter_pretest.pretest_for_chapter("doc", "s1", session, _Draws("off"))
        again = await chapter_pretest.pretest_for_chapter("doc", "s1", session, _Draws("on"))
        arms = (await session.execute(select(StudyArmModel))).scalars().all()
    assert (off.arm, off.cards) == ("off", [])
    assert (again.arm, again.cards) == ("off", [])  # drawn once, kept
    assert [(a.feature, a.section_id, a.unit_id, a.arm) for a in arms] == [
        ("pretest", "s1", "s1", "off")
    ]


@pytest.mark.parametrize(
    "change",
    [
        {"fsrs_state": "new"},  # already practised
        {"grounding": "unsupported"},  # its quote is not in its passage
        {"factuality": "unsupported"},  # the judge refused it
    ],
)
async def test_a_chapter_with_nothing_askable_takes_no_arm(book, change):
    async with book.factory() as session:
        for card in (await session.execute(select(FlashcardModel))).scalars():
            for field, value in change.items():
                setattr(card, field, value)
        await session.commit()
        got = await chapter_pretest.pretest_for_chapter("doc", "s1", session, _Draws("on"))
    assert (got.arm, got.cards) == (None, [])
    assert await _count(book, StudyArmModel) == 0


@pytest.mark.parametrize("arm", ["on", "off"])
async def test_the_wire(book, monkeypatch, arm):
    monkeypatch.setattr(random, "SystemRandom", lambda: _Draws(arm))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as client:
        got = await client.post("/sections/doc/chapters/s1/pretest")
        missing = await client.post("/sections/doc/chapters/nope/pretest")
    assert got.status_code == 200, got.text
    body = got.json()
    assert body["arm"] == arm
    assert len(body["cards"]) == (3 if arm == "on" else 0)
    assert all(c["fsrs_state"] == "held" for c in body["cards"])
    assert all(c["section_id"] == "s1" for c in body["cards"])  # "Show in text" has a place
    assert missing.status_code == 404
