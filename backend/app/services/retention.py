"""Delayed, unassisted retention, and a within-learner comparison of a study feature (#627).

The only evidence a study feature may quote (`docs/pedagogy-plan.md`): of the cards a section's
arm could have affected, how many were recalled at their first review a day or more after the
learner first saw them, with the feature on against off. Sections are put in an arm at random,
once, so the comparison needs no cohort.
"""

from __future__ import annotations

import functools
import math
import random
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from app.exceptions import NotFound
from app.repos.retention_repo import CardReview, RetentionRepo, SectionArm

# One per 0.22.0 study feature (#628-#630). A name outside this set stores and reports nothing.
FEATURES = ("pretest", "attempt_first", "free_recall")
ARMS = ("on", "off")

# Recall within a day is still the learning session's memory; the research this follows measures
# retention on a later day (`docs/pedagogy-plan.md`).
DELAY = timedelta(hours=24)

# Below 30 per arm even a 30-point gap is invisible: 9/10 against 6/10, one card per section,
# gives a difference interval of (-0.12, 0.72), while 27/30 against 18/30 gives (0.08, 0.52).
# `test_retention.py` holds both.
MIN_PER_ARM = 30
# Cards of one unit (a section, or a chapter drawn as one) rise and fall together, so units are
# the unit of variance, and one unit has none.
MIN_UNITS_PER_ARM = 2

AA_SPLITS = 100


@dataclass(frozen=True)
class CardOutcome:
    card_id: str
    section_id: str
    introduced_at: datetime
    recalled: bool


@dataclass(frozen=True)
class ArmResult:
    arm: str
    cards: int
    recalled: int
    rate: float | None
    low: float | None
    high: float | None


@dataclass(frozen=True)
class Comparison:
    feature: str
    on: ArmResult
    off: ArmResult
    difference: float | None
    low: float | None
    high: float | None
    verdict: str  # not_enough_data | no_difference | on_better | off_better
    basis: str


@dataclass(frozen=True)
class AACheck:
    splits: int
    # Splits with enough data in both arms to compare; the rest say nothing either way.
    compared: int
    reading_a_difference: int
    expected: int
    example: Comparison


def _naive_utc(at: datetime) -> datetime:
    return at.astimezone(UTC).replace(tzinfo=None) if at.tzinfo else at


def delayed_outcomes(reviews: Iterable[CardReview]) -> list[CardOutcome]:
    """Each card's first review at least DELAY after its first, as recalled or not.

    `reviews` must be oldest first. A card with no such review yet is left out, never counted
    as forgotten.
    """
    first: dict[str, CardReview] = {}
    done: dict[str, CardOutcome] = {}
    for review in reviews:
        intro = first.setdefault(review.card_id, review)
        if review.card_id in done:
            continue
        at, start = _naive_utc(review.reviewed_at), _naive_utc(intro.reviewed_at)
        if at - start >= DELAY:
            done[review.card_id] = CardOutcome(
                review.card_id, intro.section_id, start, review.rating != "again"
            )
    return list(done.values())


@dataclass(frozen=True)
class _Tally:
    """An arm as (recalled, cards) per unit its arm was drawn for."""

    units: list[tuple[int, int]]

    @property
    def cards(self) -> int:
        return sum(m for _, m in self.units)

    @property
    def recalled(self) -> int:
        return sum(y for y, _ in self.units)

    def rate_and_variance(self) -> tuple[float, float]:
        """The pooled rate and its cluster-robust variance, units as clusters.

        Never below a card's own coin-flip variance: units that happen to agree exactly
        would otherwise read as certainty. That floor uses (k+1)/(n+2), so an arm at 100%
        still has width.
        """
        n, k = self.cards, len(self.units)
        p = self.recalled / n
        spread = sum((y - p * m) ** 2 for y, m in self.units)
        smoothed = (self.recalled + 1) / (n + 2)
        return p, max(k / (k - 1) * spread / n**2, smoothed * (1 - smoothed) / n)


@functools.cache
def _t95(df: int) -> float:
    from scipy.stats import t

    return float(t.ppf(0.975, df))


def difference_interval(on: _Tally, off: _Tally) -> tuple[float, float]:
    """The 95% interval of the on rate less the off rate, t on the units' degrees of freedom."""
    p1, v1 = on.rate_and_variance()
    p2, v2 = off.rate_and_variance()
    half = _t95(len(on.units) + len(off.units) - 2) * math.sqrt(v1 + v2)
    return p1 - p2 - half, p1 - p2 + half


def _enough(tally: _Tally) -> bool:
    return tally.cards >= MIN_PER_ARM and len(tally.units) >= MIN_UNITS_PER_ARM


def _arm(arm: str, tally: _Tally) -> ArmResult:
    if not _enough(tally):
        return ArmResult(arm, tally.cards, tally.recalled, None, None, None)
    p, v = tally.rate_and_variance()
    half = _t95(len(tally.units) - 1) * math.sqrt(v)
    return ArmResult(arm, tally.cards, tally.recalled, p, max(0.0, p - half), min(1.0, p + half))


def _tally_by_unit(
    outcomes: Iterable[CardOutcome], arms: Iterable[SectionArm]
) -> dict[str, _Tally]:
    """Each arm's cards per unit, counting only cards first seen after their arm was drawn."""
    arm_of = {a.section_id: a for a in arms}
    per_unit: dict[str, dict[str, list[int]]] = {"on": {}, "off": {}}
    for outcome in outcomes:
        arm = arm_of.get(outcome.section_id)
        if arm is None or outcome.introduced_at < _naive_utc(arm.assigned_at):
            continue
        y_m = per_unit[arm.arm].setdefault(arm.unit_id, [0, 0])
        y_m[0] += outcome.recalled
        y_m[1] += 1
    return {name: _Tally([(y, m) for y, m in units.values()]) for name, units in per_unit.items()}


def compare(
    feature: str, outcomes: Iterable[CardOutcome], arms: Iterable[SectionArm]
) -> Comparison:
    """On against off; a chapter drawn as one is one cluster."""
    tallies = _tally_by_unit(outcomes, arms)
    on, off = _arm("on", tallies["on"]), _arm("off", tallies["off"])
    counted = (
        f"{on.cards} cards from {len(tallies['on'].units)} units on, "
        f"{off.cards} from {len(tallies['off'].units)} off"
    )
    if on.rate is None or off.rate is None:
        return Comparison(
            feature,
            on,
            off,
            None,
            None,
            None,
            "not_enough_data",
            f"{counted}; each arm needs {MIN_PER_ARM} cards from {MIN_UNITS_PER_ARM} units "
            "before a difference means anything.",
        )
    low, high = difference_interval(tallies["on"], tallies["off"])
    verdict = "on_better" if low > 0 else "off_better" if high < 0 else "no_difference"
    return Comparison(
        feature,
        on,
        off,
        on.rate - off.rate,
        low,
        high,
        verdict,
        f"{counted}, each card recalled or not at its first review {DELAY.days} day or more "
        "after it was first seen. The units the arms were drawn for, not cards, are the unit "
        "of the interval.",
    )


def aa_check(outcomes: list[CardOutcome], splits: int = AA_SPLITS) -> AACheck:
    """Split the sections at random with nothing applied, `splits` times.

    A harness that reads a difference in far more than 5 of 100 such splits is finding one where
    none can exist, and every comparison it reports is suspect.
    """
    sections = sorted({o.section_id for o in outcomes})
    epoch = datetime.min
    results = []
    for seed in range(splits):
        rng = random.Random(seed)  # noqa: S311 -- a split, not a secret
        arms = [SectionArm(s, s, rng.choice(ARMS), epoch) for s in sections]
        results.append(compare("aa", outcomes, arms))
    compared = [r for r in results if r.verdict != "not_enough_data"]
    reading = sum(r.verdict != "no_difference" for r in compared)
    # A library too small to compare must not read as "0 of 100": that is no evidence at all.
    return AACheck(splits, len(compared), reading, round(len(compared) * 0.05), results[0])


def _check_feature(feature: str) -> None:
    if feature not in FEATURES:
        raise NotFound(f"No study feature named {feature!r}; known: {', '.join(FEATURES)}.")


async def assign_arm(
    session: AsyncSession,
    feature: str,
    document_id: str,
    unit_id: str,
    section_ids: list[str],
    rng: random.Random | None = None,
) -> str:
    """The unit's arm for `feature`, drawn at random the first time and kept after.

    `unit_id` is what the feature applies to (a chapter's id, or a section's own); every one of
    `section_ids` is filed under it. The caller commits.
    """
    _check_feature(feature)
    repo = RetentionRepo(session)
    arm = await repo.unit_arm(feature, unit_id)
    if arm is None:
        # A re-detected chapter gets a new unit id while its sections keep their stored arm;
        # a fresh draw would act on one arm while the comparison counts them in the other.
        stored = await repo.section_arms(feature, section_ids)
        if stored:
            arm = max(ARMS, key=stored.count)
    if arm is None:
        arm = (rng or random.SystemRandom()).choice(ARMS)
    await repo.store_arm(
        feature, document_id, unit_id, section_ids, arm, datetime.now(UTC).replace(tzinfo=None)
    )
    return arm


async def assign_section_arm(
    session: AsyncSession, feature: str, section_id: str, rng: random.Random | None = None
) -> str:
    """The arm of a feature that applies section by section; the section is its own unit."""
    _check_feature(feature)
    document_id = await RetentionRepo(session).section_document(section_id)
    if document_id is None:
        raise NotFound(f"No section {section_id}")
    arm = await assign_arm(session, feature, document_id, section_id, [section_id], rng)
    await session.commit()
    return arm


async def retention_report(session: AsyncSession, feature: str) -> Comparison:
    _check_feature(feature)
    repo = RetentionRepo(session)
    return compare(feature, delayed_outcomes(await repo.recall_reviews()), await repo.arms(feature))


async def aa_report(session: AsyncSession) -> AACheck:
    return aa_check(delayed_outcomes(await RetentionRepo(session).recall_reviews()))
