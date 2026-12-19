"""A few of a chapter's questions before it is read (#628).

Answering before reading improves later learning even when the answer is wrong (the pretesting
effect, `docs/pedagogy-plan.md`). A pretest is never a review: it releases no held card,
writes no review event and moves no schedule (I-91), so a chapter's cards are first seen, for
the retention comparison, when the chapter is practised.

Whether a chapter gets one is drawn at random once per chapter (`retention.assign_arm`), so
`GET /study/retention/pretest` can say whether it helps this learner.
"""

from __future__ import annotations

import random
from dataclasses import dataclass, field

from sqlalchemy.ext.asyncio import AsyncSession

from app.exceptions import NotFound
from app.models import FlashcardModel
from app.repos.study_repo import StudyRepo
from app.services import retention
from app.services.chapter_cards import chapter_with_cards
from app.services.flashcard_factuality import FACTUALITY_UNSUPPORTED
from app.services.flashcard_parsers import GROUNDING_VERIFIED
from app.types import CARD_HELD

FEATURE = "pretest"
# Short enough to sit in front of a chapter without delaying it; the plan asks for three to five.
QUESTIONS = 3


@dataclass(frozen=True)
class Pretest:
    arm: str | None  # None: the chapter has no unpractised, verified card to ask
    cards: list[FlashcardModel]
    # Each card's section, for "Show in text".
    section_of: dict[str, str | None] = field(default_factory=dict)


def _askable(card: FlashcardModel) -> bool:
    """Unpractised, its quote found in its passage, and not refused by the factuality judge."""
    return (
        card.fsrs_state == CARD_HELD
        and card.grounding == GROUNDING_VERIFIED
        and card.factuality != FACTUALITY_UNSUPPORTED
    )


async def pretest_for_chapter(
    document_id: str,
    chapter_id: str,
    session: AsyncSession,
    rng: random.Random | None = None,
) -> Pretest:
    """The chapter's arm and, in the on arm, the questions to ask.

    A chapter with no askable card is left out of the comparison: it could never get a pretest,
    so counting it as "off" would compare it with chapters that could.
    """
    chapter, cards = await chapter_with_cards(document_id, chapter_id, session)
    if chapter is None:
        raise NotFound(f"No chapter {chapter_id} in document {document_id}")
    askable = [c for c in cards if _askable(c)]
    if not askable:
        return Pretest(None, [])
    arm = await retention.assign_arm(
        session, FEATURE, document_id, chapter.id, chapter.section_ids, rng
    )
    await session.commit()
    if arm != "on":
        return Pretest(arm, [])
    return await _questions(askable, session, rng or random.SystemRandom())


async def _questions(
    askable: list[FlashcardModel], session: AsyncSession, rng: random.Random
) -> Pretest:
    cards = rng.sample(askable, min(QUESTIONS, len(askable)))
    sections = await StudyRepo(session).chunk_section_id_map([c.chunk_id or "" for c in cards])
    return Pretest("on", cards, {c.id: sections.get(c.chunk_id or "") for c in cards})
