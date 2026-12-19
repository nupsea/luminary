"""Delayed retention and the within-learner comparison (#627, `docs/pedagogy-plan.md` P1)."""

import random
import uuid
from datetime import datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select

from app.exceptions import NotFound
from app.main import app
from app.models import (
    ChunkModel,
    DocumentModel,
    FlashcardModel,
    ReviewEventModel,
    SectionModel,
    StudyArmModel,
    StudySessionModel,
)
from app.repos.retention_repo import CardReview, RetentionRepo, SectionArm
from app.services import retention
from app.services.retention import (
    MIN_PER_ARM,
    CardOutcome,
    _Tally,
    aa_check,
    compare,
    delayed_outcomes,
    difference_interval,
)

T0 = datetime(2026, 12, 1, 9, 0)
EPOCH = datetime(2026, 1, 1)


def review(card: str, hours: float, rating: str = "good", section: str = "s1") -> CardReview:
    return CardReview(card, section, T0 + timedelta(hours=hours), rating)


def outcomes(section_rates: dict[str, tuple[int, int]]) -> list[CardOutcome]:
    """`recalled` of `cards` per section, all introduced at T0."""
    made = []
    for section, (recalled, cards) in section_rates.items():
        for i in range(cards):
            made.append(CardOutcome(f"{section}-{i}", section, T0, i < recalled))
    return made


def arms(on: list[str], off: list[str], at: datetime = EPOCH) -> list[SectionArm]:
    """Each section drawn as its own unit."""
    return [SectionArm(s, s, "on", at) for s in on] + [SectionArm(s, s, "off", at) for s in off]


# ---------------------------------------------------------------------------- the measure


def test_a_card_counts_at_its_first_review_a_day_after_it_was_first_seen():
    reviews = [
        review("a", 0),
        review("a", 2, "again"),  # same day: still the session's memory
        review("a", 26, "good"),  # the delayed review
        review("a", 60, "again"),  # later ones do not change it
        review("b", 0),
        review("b", 23.9, "again"),
    ]
    got = delayed_outcomes(reviews)
    assert got == [CardOutcome("a", "s1", T0, True)]


def test_a_forgotten_card_is_one_rated_again_at_the_delayed_review():
    got = delayed_outcomes([review("a", 0), review("a", 24, "again")])
    assert got == [CardOutcome("a", "s1", T0, False)]


def test_hard_is_recalled():
    assert delayed_outcomes([review("a", 0), review("a", 30, "hard")])[0].recalled


# ------------------------------------------------------------ the floor and its brackets


def _one_card_per_unit(recalled: int, cards: int) -> _Tally:
    return _Tally([(1, 1)] * recalled + [(0, 1)] * (cards - recalled))


def test_the_floor_is_where_a_thirty_point_gap_becomes_visible():
    small = difference_interval(_one_card_per_unit(9, 10), _one_card_per_unit(6, 10))
    floor = difference_interval(
        _one_card_per_unit(27, MIN_PER_ARM), _one_card_per_unit(18, MIN_PER_ARM)
    )
    assert small == pytest.approx((-0.12, 0.72), abs=0.01)
    assert small[0] < 0  # 0.9 against 0.6 on ten cards each: indistinguishable from nothing
    assert floor == pytest.approx((0.08, 0.52), abs=0.01)
    assert floor[0] > 0  # the same rates on thirty each: a difference


def test_one_unit_per_arm_is_not_enough_however_many_cards():
    got = compare("pretest", outcomes({"s1": (40, 40), "s2": (0, 40)}), arms(["s1"], ["s2"]))
    assert got.verdict == "not_enough_data"
    assert got.on.rate is None


def test_a_chapter_drawn_as_one_is_one_unit_however_many_sections_it_has():
    on = _sections("a", 40, 1, 1)
    off = _sections("b", 40, 0, 1)
    chapters = [SectionArm(s, "chapter-a", "on", EPOCH) for s in on] + [
        SectionArm(s, "chapter-b", "off", EPOCH) for s in off
    ]
    got = compare("pretest", outcomes(on | off), chapters)
    assert got.verdict == "not_enough_data"  # one chapter against one: no variance to read
    assert "40 cards from 1 units on" in got.basis


def test_below_the_floor_the_rate_is_absent_never_zero():
    got = compare("pretest", outcomes({"s1": (0, 5), "s2": (0, 5)}), arms(["s1"], ["s2"]))
    assert got.verdict == "not_enough_data"
    assert got.on.rate is None and got.off.rate is None and got.difference is None
    assert got.on.cards == 5 and got.on.recalled == 0
    assert "30 cards from 2 units" in got.basis


# --------------------------------------------------------------- the comparison can fail


def _sections(prefix: str, n: int, recalled: int, cards: int) -> dict[str, tuple[int, int]]:
    return {f"{prefix}{i}": (recalled, cards) for i in range(n)}


def test_a_planted_difference_is_detected():
    on = _sections("on", 20, 9, 10)  # 90%
    off = _sections("off", 20, 6, 10)  # 60%
    got = compare("pretest", outcomes(on | off), arms(list(on), list(off)))
    assert got.verdict == "on_better"
    assert got.difference == pytest.approx(0.3)
    assert got.low is not None and got.low > 0


def test_a_planted_harm_reads_as_off_better():
    on = _sections("on", 20, 6, 10)
    off = _sections("off", 20, 9, 10)
    got = compare("pretest", outcomes(on | off), arms(list(on), list(off)))
    assert got.verdict == "off_better"


def test_equal_arms_read_no_difference():
    on = _sections("on", 20, 8, 10)
    off = _sections("off", 20, 8, 10)
    got = compare("pretest", outcomes(on | off), arms(list(on), list(off)))
    assert got.verdict == "no_difference"
    assert got.low is not None and got.low < 0 < got.high


def test_only_cards_first_seen_after_the_arm_was_drawn_count():
    on = _sections("on", 4, 10, 10)
    off = _sections("off", 4, 0, 10)
    later = T0 + timedelta(days=1)  # assigned after every card was introduced
    got = compare("pretest", outcomes(on | off), arms(list(on), list(off), at=later))
    assert got.on.cards == 0 and got.off.cards == 0


def test_a_section_with_no_arm_is_not_counted():
    got = compare("pretest", outcomes({"s1": (5, 5)}), [])
    assert got.on.cards == 0 and got.off.cards == 0


# ----------------------------------------------------------------------- the A/A check


def test_random_splits_of_a_library_with_no_effect_rarely_read_a_difference():
    rng = random.Random(7)
    library = [
        CardOutcome(f"c{i}", f"s{i % 120}", T0, rng.random() < 0.8) for i in range(480)
    ]
    check = aa_check(library)
    assert check.splits == check.compared == 100 and check.expected == 5
    assert check.reading_a_difference <= 12


def test_a_library_too_small_to_compare_is_not_a_clean_check():
    check = aa_check(outcomes({"s1": (3, 5), "s2": (2, 5)}))
    assert check.splits == 100 and check.compared == 0
    assert check.reading_a_difference == 0 and check.expected == 0


def _clustered_library() -> list[CardOutcome]:
    """Whole sections remembered or forgotten together, as hard and easy chapters are."""
    rng = random.Random(3)
    library = []
    for s in range(40):
        recalled = rng.random() < 0.5
        library += [CardOutcome(f"s{s}-{i}", f"s{s}", T0, recalled) for i in range(20)]
    return library


def test_sections_remembered_together_do_not_read_as_an_effect():
    check = aa_check(_clustered_library())
    assert check.reading_a_difference <= 12


def test_the_aa_check_catches_a_harness_that_treats_cards_as_independent(monkeypatch):
    """The check can fail: an interval that ignores sections finds effects in random splits."""

    def per_card(on: _Tally, off: _Tally) -> tuple[float, float]:
        return difference_interval(
            _one_card_per_unit(on.recalled, on.cards),
            _one_card_per_unit(off.recalled, off.cards),
        )

    monkeypatch.setattr(retention, "difference_interval", per_card)
    assert aa_check(_clustered_library()).reading_a_difference > 20


# ---------------------------------------------------------------------- the database


async def _library(factory, *, quiz_review: bool = False) -> None:
    async with factory() as s:
        s.add(DocumentModel(id="d1", title="Book", format="txt", file_path="/x"))
        s.add(SectionModel(id="s1", document_id="d1", heading="One", level=1, section_order=0))
        s.add(ChunkModel(id="k1", document_id="d1", section_id="s1", text="t", chunk_index=0))
        s.add(ChunkModel(id="k0", document_id="d1", section_id=None, text="t", chunk_index=1))
        for card, chunk in (("c1", "k1"), ("c2", "k0")):
            s.add(
                FlashcardModel(
                    id=card,
                    document_id="d1",
                    chunk_id=chunk,
                    question="q",
                    answer="a",
                    source_excerpt="e",
                )
            )
        s.add(StudySessionModel(id="study", document_id="d1", mode="flashcard"))
        s.add(StudySessionModel(id="quiz", document_id="d1", mode="quiz"))
        events = [("study", "c1", 0, "good"), ("study", "c2", 0, "good")]
        events.append(("quiz" if quiz_review else "study", "c1", 30, "again"))
        events.append(("gone", "c1", 50, "good"))  # its session was purged (I-52)
        for session_id, card, hours, rating in events:
            s.add(
                ReviewEventModel(
                    id=str(uuid.uuid4()),
                    session_id=session_id,
                    flashcard_id=card,
                    rating=rating,
                    is_correct=rating != "again",
                    reviewed_at=T0 + timedelta(hours=hours),
                )
            )
        await s.commit()


async def test_a_quiz_miss_is_not_a_recall_and_a_card_without_a_section_is_left_out(memory_db):
    await _library(memory_db.factory, quiz_review=True)
    async with memory_db.factory() as s:
        got = await RetentionRepo(s).recall_reviews()
    assert [(r.card_id, r.rating) for r in got] == [("c1", "good"), ("c1", "good")]
    assert delayed_outcomes(got) == [CardOutcome("c1", "s1", T0, True)]


async def test_a_study_review_counts(memory_db):
    await _library(memory_db.factory)
    async with memory_db.factory() as s:
        got = delayed_outcomes(await RetentionRepo(s).recall_reviews())
    assert got == [CardOutcome("c1", "s1", T0, False)]


async def test_an_arm_is_drawn_once_and_kept(memory_db):
    await _library(memory_db.factory)
    async with memory_db.factory() as s:
        first = await retention.assign_arm(s, "pretest", "d1", "s1", ["s1"], random.Random(0))
        await s.commit()
        for seed in range(10):
            again = await retention.assign_arm(
                s, "pretest", "d1", "s1", ["s1"], random.Random(seed)
            )
            assert again == first
        await s.commit()
        rows = (await s.execute(select(StudyArmModel))).scalars().all()
    assert len(rows) == 1 and rows[0].arm == first


async def test_every_section_of_a_chapter_takes_the_chapter_arm(memory_db):
    await _library(memory_db.factory)
    async with memory_db.factory() as s:
        arm = await retention.assign_arm(s, "pretest", "d1", "ch1", ["s1", "s2"])
        later = await retention.assign_arm(s, "pretest", "d1", "ch1", ["s1", "s2", "s3"])
        await s.commit()
        rows = (await s.execute(select(StudyArmModel))).scalars().all()
    assert later == arm
    assert {(r.section_id, r.unit_id, r.arm) for r in rows} == {
        ("s1", "ch1", arm),
        ("s2", "ch1", arm),
        ("s3", "ch1", arm),
    }


async def test_a_re_detected_chapter_keeps_the_arm_its_sections_were_counted_in(memory_db):
    await _library(memory_db.factory)
    async with memory_db.factory() as s:
        first = await retention.assign_arm(s, "pretest", "d1", "ch1", ["s1", "s2"])
        other = "off" if first == "on" else "on"
        # Every seed that would draw the other arm for the new unit id.
        seeds = [n for n in range(20) if random.Random(n).choice(retention.ARMS) == other]
        for seed in seeds[:3]:
            got = await retention.assign_arm(
                s, "pretest", "d1", "ch1-redetected", ["s1", "s2"], random.Random(seed)
            )
            assert got == first
        await s.commit()
        rows = (await s.execute(select(StudyArmModel))).scalars().all()
    assert {r.arm for r in rows} == {first}


async def test_an_unknown_feature_stores_nothing(memory_db):
    await _library(memory_db.factory)
    async with memory_db.factory() as s:
        with pytest.raises(NotFound):
            await retention.assign_arm(s, "telepathy", "d1", "s1", ["s1"])


async def test_deleting_the_document_deletes_its_arms(memory_db):
    await _library(memory_db.factory)
    async with memory_db.factory() as s:
        await retention.assign_arm(s, "pretest", "d1", "s1", ["s1"])
        await s.commit()
        await s.execute(delete(DocumentModel).where(DocumentModel.id == "d1"))
        await s.commit()
        assert (await s.execute(select(StudyArmModel))).first() is None


async def test_a_section_arm_is_filed_under_the_sections_own_document(memory_db):
    await _library(memory_db.factory)
    async with memory_db.factory() as s:
        arm = await retention.assign_section_arm(s, "attempt_first", "s1", random.Random(0))
        rows = (await s.execute(select(StudyArmModel))).scalars().all()
    assert [(r.feature, r.section_id, r.unit_id, r.document_id, r.arm) for r in rows] == [
        ("attempt_first", "s1", "s1", "d1", arm)
    ]


async def test_a_section_that_does_not_exist_takes_no_arm(memory_db):
    await _library(memory_db.factory)
    async with memory_db.factory() as s:
        with pytest.raises(NotFound):
            await retention.assign_section_arm(s, "attempt_first", "nowhere")
        assert (await s.execute(select(StudyArmModel))).first() is None


# -------------------------------------------------------------------------- the wire


async def test_the_section_arm_on_the_wire(memory_db):
    await _library(memory_db.factory)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as c:
        first = await c.post("/study/retention/attempt_first/sections/s1/arm")
        again = await c.post("/study/retention/attempt_first/sections/s1/arm")
        missing = await c.post("/study/retention/attempt_first/sections/nowhere/arm")
        unknown = await c.post("/study/retention/telepathy/sections/s1/arm")
    assert first.status_code == 200, first.text
    assert first.json()["arm"] in ("on", "off") and again.json() == first.json()
    assert (missing.status_code, unknown.status_code) == (404, 404)


async def test_the_report_and_the_check_answer(memory_db):
    await _library(memory_db.factory)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as c:
        report = await c.get("/study/retention/pretest")
        check = await c.get("/study/retention/check")
        unknown = await c.get("/study/retention/telepathy")
    assert report.status_code == 200, report.text
    body = report.json()
    assert body["verdict"] == "not_enough_data"
    assert body["on"]["rate"] is None and body["difference"] is None
    assert check.status_code == 200, check.text
    assert check.json()["splits"] == 100 and check.json()["compared"] == 0
    assert unknown.status_code == 404
