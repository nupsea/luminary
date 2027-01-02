"""The steps every flashcard generator shares: call, gate, screen, backfill, store."""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable, Sequence
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import ChunkModel, FlashcardModel
from app.repos.flashcard_repo import FlashcardRepo
from app.services import llm_output_stats
from app.services.enrichment_concurrency import get_enrichment_llm_semaphore
from app.services.flashcard_factuality import (
    FACTUALITY_UNCHECKED,
    FACTUALITY_UNSUPPORTED,
    check_answer,
    effective_generation_model,
    factuality_model,
    is_self_judging,
)
from app.services.flashcard_grounding import contiguous_runs, run_containing
from app.services.flashcard_parsers import (
    GROUNDING_UNCHECKED,
    card_field,
    card_rejection,
    grounding_state,
    strip_source_ref,
)

logger = logging.getLogger(__name__)


def _get_llm_service():
    """Indirect through ``app.services.flashcard`` so test patches on
    ``app.services.flashcard.get_llm_service`` are honored when callers
    invoke through these module-level generators.
    """
    from app.services import flashcard as _flashcard  # noqa: PLC0415

    return _flashcard.get_llm_service()


def _generation_model() -> str | None:
    """See `flashcard._get_generation_model`: resolved, not read from config."""
    from app.services.model_router import resolve  # noqa: PLC0415

    choice = resolve("generation")
    # None when nothing overrides: LLMService then routes it itself, which is
    # what supplies the API key the Settings UI stores and what keeps the
    # offline reroute available. Returning a concrete id here pins the model and
    # loses both -- in cloud mode with the key only in Settings, every
    # generation would fail authentication while chat kept working.
    return choice.model if choice.explicit else None


def _card_chunk_ids(
    chunks: Sequence[ChunkModel], passage_chunk_ids: list[str], excerpt: str
) -> list[str]:
    """The chunks THIS card was written from, not the whole batch's.

    One call is given several windows sampled from across the document and asked
    for N cards. Recording the whole sampled list against every card made each
    card claim material it never used: measured on a real library, a recorded
    passage was 6.5 chunks against the 3.7 the card was written from, so 38% of
    the text a teach-back graded against came from elsewhere in the batch -- and
    completeness was scored against all of it.

    The card's own quote picks its window out. The generation gate has already
    checked that quote is verbatim in the prompt, so this is a lookup, not a
    judgment. An ambiguous or absent match keeps the full list -- claiming too
    much is the safe direction for every reader of this column, since a passage
    that is too wide can only make a grounding check more permissive.
    """
    if len(passage_chunk_ids) < 2 or not excerpt:
        return passage_chunk_ids
    recorded = set(passage_chunk_ids)
    run = run_containing(contiguous_runs([c for c in chunks if c.id in recorded]), excerpt)
    return passage_chunk_ids if run is None else [c.id for c in run]


# Extra LLM passes to backfill cards lost to the quality gate / parse failures,
# so a request for N cards returns N rather than silently fewer.
_MAX_GENERATION_RETRIES = 2


def _avoid_suffix(avoid: list[str]) -> str:
    """Prompt fragment steering a retry pass away from questions already kept."""
    if not avoid:
        return ""
    listed = "; ".join(q[:120] for q in avoid[:20])
    return f"\nDo NOT repeat or paraphrase these already-written questions: {listed}\n"


def _gate_cards(parsed: list, source_text: str | None = None) -> list[dict]:
    """Normalize parsed LLM items to {question, answer, source_excerpt, ...} and
    drop any that fail the quality gate. Extra fields (bloom_level,
    flashcard_type) pass through untouched for the caller to persist.

    *source_text* is the passage the cards were generated from. Passing it turns
    on the grounding rules -- the card must quote that text and may not invent
    figures. Generators that build cards from concepts or gaps have no single
    passage to quote and pass nothing."""
    kept: list[dict] = []
    for item in parsed:
        if not isinstance(item, dict):
            continue
        q = card_field(item, "question", "front", "q", "term", "prompt")
        a = strip_source_ref(card_field(item, "answer", "back", "a", "definition", "response"))
        excerpt = card_field(item, "source_excerpt", "source", "excerpt")
        verdict = card_rejection(q, a, excerpt, source_text)
        llm_output_stats.record_card_gate(verdict[0] if verdict else None)
        if verdict:
            logger.info("flashcard: dropped low-quality card (%s): %r", verdict[1], q[:80])
            continue
        # The gate already decided this; persisting it is what lets a reviewer ask
        # later which cards proved their source, instead of the answer being lost
        # the moment the request returns.
        kept.append(
            {
                **item,
                "question": q,
                "answer": a,
                "source_excerpt": excerpt,
                "grounding": grounding_state(excerpt, source_text),
            }
        )
    return kept


async def _screen_factuality(cards: list[dict], source_text: str | None) -> list[dict]:
    """Drop cards whose answer does not follow from the passage they were written from.

    Runs only when a checker is configured. It is a second model on a runtime that
    serves one at a time (I-27/I-31), so the checks are batched after generation
    rather than interleaved with it: one model switch per batch instead of one per
    card. Cost is stated in `docs/eval-coverage.md`.

    A card the checker could not judge is kept and recorded `unverifiable`. Failing
    closed would let an unreachable checker silently empty the deck, which is a
    worse failure than an honestly-labelled card -- and the label is on the wire,
    so the reviewer can see it.
    """
    checker = factuality_model()
    if not checker or not source_text or not cards:
        return cards
    if is_self_judging(checker, effective_generation_model()):
        # A model asked whether its own card follows from a passage agrees with
        # itself. Refusing is the only honest option; passing everything is not.
        logger.error(
            "flashcard: factuality checker %s is also the generation model; "
            "skipping the check rather than letting a model grade its own cards",
            checker,
        )
        return cards

    llm = _get_llm_service()
    semaphore = get_enrichment_llm_semaphore()

    async def _one(card: dict) -> str:
        async with semaphore:
            return await check_answer(
                card.get("question", ""),
                card.get("answer", ""),
                source_text,
                checker=checker,
                llm=llm,
            )

    verdicts = await asyncio.gather(*[_one(c) for c in cards])
    kept: list[dict] = []
    for card, verdict in zip(cards, verdicts, strict=True):
        llm_output_stats.record_factuality(verdict)
        if verdict == FACTUALITY_UNSUPPORTED:
            logger.info(
                "flashcard: dropped card whose answer is not in the passage: %r",
                card.get("question", "")[:80],
            )
            continue
        kept.append({**card, "factuality": verdict})
    return kept


async def _collect_with_backfill(
    count: int,
    generate_batch: Callable[[int, list[str]], Awaitable[list[dict]]],
) -> list[dict]:
    """Run `generate_batch(want, avoid)` until `count` gate-passing cards are
    collected or a pass stops making progress. Each retry is told which
    questions are already accepted so it adds new cards instead of repeats.
    Returns at most `count` cards."""
    candidates: list[dict] = []
    seen: set[str] = set()
    attempts = 0
    while len(candidates) < count and attempts <= _MAX_GENERATION_RETRIES:
        batch = await generate_batch(count - len(candidates), [c["question"] for c in candidates])
        attempts += 1
        added = 0
        for c in batch:
            key = c["question"].lower()
            if key in seen:
                # The model was told which questions it had already produced and
                # produced one of them again. Dropping it silently hid exactly the
                # structural weakness a small model shows first: `cards_generated`
                # absorbed the repeat and nothing reported it.
                llm_output_stats.record_duplicate_question()
                continue
            seen.add(key)
            candidates.append(c)
            added += 1
        if added == 0 and attempts > 1:
            break
    if len(candidates) < count:
        logger.info(
            "flashcard: %d/%d usable cards after %d attempt(s) (model=%s)",
            len(candidates),
            count,
            attempts,
            _generation_model() or "default",
        )
    # Retry-to-backfill is where a weaker model shows up as call count rather
    # than as quality: N cards are delivered either way, and only `attempts`
    # differs. Counted here so the difference is a number.
    delivered = min(len(candidates), count)
    llm_output_stats.record_generation(requested=count, delivered=delivered, attempts=attempts)
    return candidates[:count]


def item_text(item: dict, field: str) -> str:
    return str(item.get(field, "")).strip()


def new_card(now: datetime, **fields: Any) -> FlashcardModel:
    """An unreviewed card due at once; the scheduler's zero state is the model's default.

    *now* is the batch's, so cards written together sort together.
    """
    return FlashcardModel(id=str(uuid.uuid4()), due_date=now, created_at=now, **fields)


def card_from_item(now: datetime, item: dict, **fields: Any) -> FlashcardModel:
    """A card from one gated item, carrying the verdicts the gate and the screen gave it."""
    return new_card(
        now,
        question=item_text(item, "question"),
        answer=item_text(item, "answer"),
        source_excerpt=item_text(item, "source_excerpt"),
        grounding=item.get("grounding", GROUNDING_UNCHECKED),
        factuality=item.get("factuality", FACTUALITY_UNCHECKED),
        **fields,
    )


async def add_cards(cards: Sequence[FlashcardModel], session: AsyncSession) -> None:
    """Add cards with their search rows, which must commit in the same transaction."""
    for card in cards:
        session.add(card)
        await FlashcardRepo(session).sync_fts(card)


async def save_cards(cards: list[FlashcardModel], session: AsyncSession) -> list[FlashcardModel]:
    await add_cards(cards, session)
    if cards:
        await session.commit()
        for card in cards:
            await session.refresh(card)
    return cards
