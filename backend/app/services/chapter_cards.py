"""Writing a chapter's cards, and the ingestion job that writes a document's first chapters (#231).

Ingestion writes only the first INGEST_CHAPTERS chapters, so a book is practisable when the
reader starts it without hours of generation up front; `chapter_backfill` writes the rest as
the reader moves through it. Cards are stored in fsrs_state 'held' with no due date, so they
add nothing to the review queue until their chapter is practised. Every written chapter is
recorded, so an interrupted job resumes and no chapter is written twice.
"""

from __future__ import annotations

import asyncio
import logging
import random
import uuid
import weakref
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_session_factory
from app.exceptions import NotFound
from app.models import FlashcardModel
from app.repos.document_repo import DocumentRepo
from app.repos.flashcard_repo import FlashcardRepo
from app.repos.graph_entity_repo import GraphEntityRepo
from app.services import llm_output_stats
from app.services.chapters import Chapter, chapters_for_document, stored_home
from app.services.embedder import get_embedding_service
from app.services.flashcard_chapter import Book, ChapterCard, Passage, write_chapter_cards
from app.services.flashcard_factuality import (
    FACTUALITY_UNCHECKED,
    FACTUALITY_UNSUPPORTED,
    check_answer,
    effective_generation_model,
    factuality_model,
    is_self_judging,
)
from app.services.flashcard_parsers import grounding_state
from app.services.flashcard_prompts import _infer_genre
from app.services.llm_admission import ahead
from app.types import CARD_HELD

logger = logging.getLogger(__name__)

# Names the document's own entity graph holds may appear in a question though its window
# does not show them ("the Time Traveller" in a chapter that only says "I").
KNOWN_NAMES = 40
# A reader opening a new book reaches the end of chapter 1 first; the second is written ahead
# so the prompt at that chapter's end has cards even if the backfill has not run yet.
INGEST_CHAPTERS = 2

# Chapters being written in this process. The ingestion job and the backfill both write, and
# the run table refuses a second copy only at commit, after minutes of model time.
_writing: set[tuple[str, str]] = set()


# One chapter at a time across every writer: they share one model slot, so a second writer
# only halves the speed of the chapter a reader is waiting on. Keyed by loop, as in
# enrichment_concurrency.
_locks: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = (
    weakref.WeakKeyDictionary()
)


def _one_writer() -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    return _locks.setdefault(loop, asyncio.Lock())


def being_written(document_id: str) -> set[str]:
    return {chapter_id for doc, chapter_id in _writing if doc == document_id}


async def written_chapters(
    document_id: str, chapters: list[Chapter], session: AsyncSession
) -> set[str]:
    """Ids of the current chapters whose cards were written, however detection placed them then."""
    stored = await FlashcardRepo(session).chapters_written(document_id)
    return set(stored_home(chapters, stored).values())


def writing_any() -> bool:
    return bool(_writing)


async def book_for(document_id: str, session: AsyncSession) -> Book:
    doc = await DocumentRepo(session).get_or_404(document_id)
    entities = await GraphEntityRepo(session).entities_for_document(document_id)
    top = sorted(entities, key=lambda e: e.mention_count or 0, reverse=True)[:KNOWN_NAMES]
    return Book(
        title=doc.title,
        genre=_infer_genre(doc),
        known_names=" ".join(e.name for e in top),
        people=tuple(e.name for e in entities if e.type == "PERSON" and len(e.name.split()) > 1),
    )


async def _screened(cards: list[ChapterCard], llm) -> list[tuple[ChapterCard, str]]:  # type: ignore[no-untyped-def]
    """Each card with its factuality verdict; one the separate judge finds unsupported by its
    window is dropped, as `generate()` drops it. Measured on 50 chapter cards: every card it
    refused was wrong, but it found 1 of about 4 wrong ones, so it is a floor, not a guarantee.
    Without a separate judge every card stays `unchecked`."""
    checker = factuality_model()
    if not checker or is_self_judging(checker, effective_generation_model()):
        return [(card, FACTUALITY_UNCHECKED) for card in cards]
    kept = []
    for card in cards:
        verdict = await check_answer(
            card.question, card.answer, card.window.text, checker=checker, llm=llm
        )
        llm_output_stats.record_factuality(verdict)
        if verdict == FACTUALITY_UNSUPPORTED:
            logger.info("chapter_cards: dropped an unsupported card: %r", card.question[:80])
            continue
        kept.append((card, verdict))
    return kept


def _card_row(
    document_id: str, chapter: Chapter, card: ChapterCard, now: datetime, factuality: str
):
    window = card.window
    return FlashcardModel(
        id=str(uuid.uuid4()),
        document_id=document_id,
        chunk_id=window.chunk_ids[0],
        question=card.question,
        answer=card.answer,
        source_excerpt=card.source_excerpt,
        fsrs_state=CARD_HELD,
        due_date=None,
        created_at=now,
        section_heading=chapter.title[:300],
        chapter_id=chapter.id,
        grounding=grounding_state(card.source_excerpt, " ".join(window.units)),
        factuality=factuality,
        source_chunk_ids=list(window.chunk_ids),
    )


async def write_chapter(
    document_id: str, book: Book, chapter: Chapter, session: AsyncSession
) -> int | None:
    """The number of cards written, or None when this process is already writing the chapter."""
    key = (document_id, chapter.id)
    if key in _writing:
        return None
    _writing.add(key)
    try:
        async with _one_writer():
            return await _write_chapter(document_id, book, chapter, session)
    finally:
        _writing.discard(key)


async def _write_chapter(
    document_id: str, book: Book, chapter: Chapter, session: AsyncSession
) -> int:
    from app.services.flashcard import get_llm_service  # noqa: PLC0415

    rows = await DocumentRepo(session).chunks_with_headings(chapter.section_ids)
    passages = [Passage(chunk.id, chunk.text, heading) for chunk, heading in rows]
    llm = get_llm_service()
    written = await write_chapter_cards(
        llm,
        None,  # background routing picks the on-device model
        get_embedding_service().encode,
        book=book,
        passages=passages,
        document_id=document_id,
    )
    cards = await _screened(written, llm)
    now = datetime.now(UTC)
    for card, factuality in cards:
        row = _card_row(document_id, chapter, card, now, factuality)
        session.add(row)
        await FlashcardRepo(session).sync_fts(row)
    await FlashcardRepo(session).record_chapter_written(document_id, chapter.id, len(cards))
    await session.commit()
    logger.info(
        "chapter_cards: doc=%s chapter %d %r chars=%d cards=%d",
        document_id,
        chapter.order + 1,
        chapter.title[:60],
        chapter.chars,
        len(cards),
    )
    return len(cards)


async def chapter_cards_handler(document_id: str, job_id: str) -> None:
    """Enrichment handler for job_type='chapter_cards': the document's first chapters."""
    async with get_session_factory()() as session:
        book = await book_for(document_id, session)
        chapters = await chapters_for_document(document_id, book.title, session)
        # The reader offers these at the end of chapter one: paced like all unattended work, but
        # ahead of it, since reading a chapter takes longer than writing its cards at half speed.
        with ahead():
            for chapter in chapters[:INGEST_CHAPTERS]:
                # Read per chapter: the backfill may have written one while this job wrote another.
                if chapter.id not in await written_chapters(document_id, chapters, session):
                    await write_chapter(document_id, book, chapter, session)


@dataclass(frozen=True)
class ChapterOverview:
    chapter: Chapter
    cards: int
    held: int
    due: int
    mature: int


async def chapter_overview(
    document_id: str, session: AsyncSession
) -> tuple[bool, list[ChapterOverview]]:
    """(whether the reader offers practice at each chapter's end, the chapters with counts)."""
    doc = await DocumentRepo(session).get_or_404(document_id)
    chapters = await chapters_for_document(document_id, doc.title, session)
    stored = await FlashcardRepo(session).chapter_counts(document_id)
    counts: dict[str, list[int]] = {}
    for stored_id, home in stored_home(chapters, set(stored)).items():
        total = counts.setdefault(home, [0, 0, 0, 0])
        for k, n in enumerate(stored[stored_id]):
            total[k] += n
    return not doc.chapter_prompt_off, [
        ChapterOverview(c, *counts.get(c.id, (0, 0, 0, 0))) for c in chapters
    ]


def draw(
    cards: list[FlashcardModel], count: int | None, rng: random.Random
) -> list[FlashcardModel]:
    """*count* of a chapter's cards at random, the ones never practised before the rest."""
    held = [c for c in cards if c.fsrs_state == CARD_HELD]
    seen = [c for c in cards if c.fsrs_state != CARD_HELD]
    rng.shuffle(held)
    rng.shuffle(seen)
    drawn = (held + seen)[: count or len(cards)]
    rng.shuffle(drawn)
    return drawn


async def chapter_with_cards(
    document_id: str, chapter_id: str, session: AsyncSession
) -> tuple[Chapter | None, list[FlashcardModel]]:
    """The chapter as detected now (None for an id it no longer has), and its cards under
    every id they were stored by."""
    repo = FlashcardRepo(session)
    doc = await DocumentRepo(session).get_or_404(document_id)
    chapters = await chapters_for_document(document_id, doc.title, session)
    chapter = next((c for c in chapters if c.id == chapter_id), None)
    stored = await repo.chapter_counts(document_id)
    ids = [i for i, home in stored_home(chapters, set(stored)).items() if home == chapter_id]
    return chapter, await repo.list_for_chapter(document_id, ids or [chapter_id])


async def practise_chapter(
    document_id: str,
    chapter_id: str,
    count: int | None,
    session: AsyncSession,
    rng: random.Random | None = None,
) -> list[FlashcardModel]:
    """*count* of the chapter's cards (all when None), the held ones drawn now in review.

    Only drawn cards are admitted: the rest stay held, so the chapter still shows them as new
    and the next practice draws them first.
    """
    _, cards = await chapter_with_cards(document_id, chapter_id, session)
    if not cards:
        raise NotFound(f"No cards for chapter {chapter_id}")
    drawn = draw(cards, count, rng or random.Random())  # noqa: S311
    repo = FlashcardRepo(session)
    await repo.release_held([c.id for c in drawn])
    for card in drawn:
        await session.refresh(card)
    return drawn
