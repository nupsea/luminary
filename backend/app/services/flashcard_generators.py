"""Standalone flashcard generators (one async function per source).

Each function is a complete generation pipeline: fetch source content,
call the LLM with the appropriate prompt, parse, persist, and return the
created FlashcardModel rows. ``FlashcardService`` thin-delegates to these
so callers see no API change.
"""

from __future__ import annotations

import asyncio
import dataclasses
import hashlib
import json
import logging
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from datetime import UTC, datetime
from typing import Any, Literal

from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.models import (
    ChunkModel,
    FlashcardModel,
)
from app.repos.collection_repo import CollectionRepo
from app.repos.document_repo import DocumentRepo
from app.repos.flashcard_repo import FlashcardRepo
from app.repos.note_repo import NoteRepo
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
from app.services.flashcard_grounding import contiguous_runs, home_chunk, run_containing
from app.services.flashcard_parsers import (
    GROUNDING_UNCHECKED,
    REJECT_NOT_A_QUESTION,
    REJECT_UNGROUNDED,
    _build_cloze_question,
    _parse_cloze_llm_response,
    _parse_cloze_text,
    _parse_concept_extract,
    _parse_llm_response,
    card_field,
    card_rejection,
    grounding_state,
    strip_source_ref,
)
from app.services.flashcard_prompts import (
    _BOOK_CONTENT_GUIDELINE,
    _DIFFICULTY_GUIDELINES,
    CLOZE_SYSTEM,
    CLOZE_USER_TMPL,
    DEPTH_TO_BLOOM,
    FLASHCARD_UNITS_SYSTEM,
    GRAPH_FLASHCARD_SYSTEM,
    GRAPH_FLASHCARD_USER_TMPL,
    NOTES_CARD_FROM_CONCEPTS_SYSTEM,
    NOTES_CARD_FROM_CONCEPTS_TMPL,
    NOTES_CONCEPT_EXTRACT_TMPL,
    TECH_FLASHCARD_SYSTEM,
    TECH_FLASHCARD_USER_TMPL,
    _build_genre_system_prompt,
    _infer_genre,
    bloom_from,
    flashcard_units_user_tmpl,
    flashcard_user_tmpl,
    notes_concept_extract_system,
)
from app.services.flashcard_units import (
    MIN_ANSWER_COVERAGE,
    bare_passage,
    best_unit,
    choose_units,
    listed_sentence,
    names_not_in,
    split_speeches,
    unit_quote,
)
from app.services.llm import LLMAPIConnectionError, LLMServiceUnavailableError
from app.telemetry import trace_chain
from app.types import MEDIA_FORMATS, DocumentProfile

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


def _passage_text(chunks: Sequence[ChunkModel], passage_chunk_ids: list[str]) -> str:
    by_id = {c.id: c.text or "" for c in chunks}
    return bare_passage([by_id[cid] for cid in passage_chunk_ids if cid in by_id])


async def generate_technical(
    document_id: str,
    scope: Literal["full", "section"],
    section_heading: str | None,
    count: int,
    session: AsyncSession,
    model: str | None = None,
) -> list[FlashcardModel]:
    """Generate Bloom's-taxonomy-typed flashcards for tech_book/tech_article documents.

    Uses TECH_FLASHCARD_SYSTEM exclusively. Stores flashcard_type and bloom_level
    on every generated card.
    """
    from app.services.flashcard import _build_text, _fetch_chunks  # noqa: PLC0415

    llm = _get_llm_service()

    chunks = await _fetch_chunks(document_id, scope, section_heading, session)
    if not chunks:
        return []

    has_code = any(c.has_code for c in chunks)
    admonition_type: str | None = None
    if scope == "section" and section_heading:
        sec = await DocumentRepo(session).first_section_headed(document_id, section_heading)
        if sec:
            admonition_type = sec.admonition_type

    combined_text, first_chunk_id, passage_chunk_ids = _build_text(chunks)
    if not combined_text:
        return []

    async def _batch(want: int, avoid: list[str]) -> list[dict]:
        prompt = TECH_FLASHCARD_USER_TMPL.format(
            count=want,
            section_heading=section_heading or "(none)",
            has_code=str(has_code),
            admonition_type=admonition_type or "(none)",
            text=combined_text,
        ) + _avoid_suffix(avoid)
        raw = await llm.generate(
            prompt,
            system=TECH_FLASHCARD_SYSTEM,
            model=model or _generation_model(),
            stream=False,
        )
        return await _screen_factuality(
            _gate_cards(
                _parse_llm_response(raw, document_id, expect="array"),
                source_text=combined_text,
            ),
            combined_text,
        )

    await session.commit()  # Release read locks to prevent WAL deadlocks during LLM call

    with trace_chain(
        "flashcard.generate_technical",
        input_value=f"doc={document_id} scope={scope} count={count}",
    ) as span:
        span.set_attribute("flashcard.document_id", document_id)
        span.set_attribute("flashcard.scope", scope)
        span.set_attribute("flashcard.requested_count", count)
        span.set_attribute("flashcard.mode", "technical")

        cards_data = await _collect_with_backfill(count, _batch)
        span.set_attribute("flashcard.generated_count", len(cards_data))

    now = datetime.now(UTC)
    flashcards: list[FlashcardModel] = []
    for item in cards_data:
        question = str(item.get("question", "")).strip()
        answer = str(item.get("answer", "")).strip()
        source_excerpt = str(item.get("source_excerpt", "")).strip()
        flashcard_type = str(item.get("flashcard_type", "definition")).strip()
        # Derived from the card's own type or depth word, not asked for as a
        # number: the prompt no longer names a taxonomy (I-28), and the level a
        # type maps to is a decision this codebase owns rather than the model.
        bloom_level: int | None = bloom_from(item)
        card_chunk_ids = _card_chunk_ids(chunks, passage_chunk_ids, source_excerpt)
        home = home_chunk(chunks, card_chunk_ids, source_excerpt)
        card = FlashcardModel(
            id=str(uuid.uuid4()),
            document_id=document_id,
            chunk_id=getattr(home, "id", first_chunk_id),
            question=question,
            answer=answer,
            source_excerpt=source_excerpt,
            difficulty="medium",
            fsrs_state="new",
            fsrs_stability=0.0,
            fsrs_difficulty=0.0,
            due_date=now,
            reps=0,
            lapses=0,
            created_at=now,
            flashcard_type=flashcard_type,
            bloom_level=bloom_level,
            grounding=item.get("grounding", GROUNDING_UNCHECKED),
            factuality=item.get("factuality", FACTUALITY_UNCHECKED),
            source_chunk_ids=card_chunk_ids,
        )
        session.add(card)
        await FlashcardRepo(session).sync_fts(card)
        flashcards.append(card)

    if flashcards:
        await session.commit()
        for card in flashcards:
            await session.refresh(card)

    return flashcards


async def generate_cloze(
    section_id: str,
    count: int,
    session: AsyncSession,
) -> list[FlashcardModel]:
    """Generate cloze deletion flashcards for a section.

    Prompts the LLM to produce {{term}} fill-in-the-blank sentences.
    Validates that each card has at least one blank. Retries once if the
    first response contains zero valid cards. Cards whose cloze_text has
    no {{}} markers are skipped.

    question = cloze_text with {{term}} replaced by [____] (for list views)
    answer = comma-separated terms from the blanks
    cloze_text = raw {{term}} text for frontend rendering
    """
    from app.services.flashcard import _build_text  # noqa: PLC0415

    llm = _get_llm_service()

    chunks = await DocumentRepo(session).chunks_in_section(section_id)
    if not chunks:
        return []

    document_id = chunks[0].document_id
    first_chunk_id = chunks[0].id

    combined_text, _, passage_chunk_ids = _build_text(chunks)
    if not combined_text:
        return []

    prompt = CLOZE_USER_TMPL.format(count=count, text=combined_text)

    await session.commit()  # Release read locks to prevent WAL deadlocks during LLM call

    with trace_chain(
        "flashcard.generate_cloze",
        input_value=f"section={section_id} count={count}",
    ) as span:
        span.set_attribute("flashcard.section_id", section_id)
        span.set_attribute("flashcard.requested_count", count)
        span.set_attribute("flashcard.mode", "cloze")

        raw = await llm.generate(
            prompt,
            system=CLOZE_SYSTEM,
            model=_generation_model(),
            stream=False,
        )
        items = _parse_cloze_llm_response(raw)

        if not items:
            logger.warning(
                "generate_cloze: no valid cards on first attempt for section=%s, retrying",
                section_id,
            )
            raw2 = await llm.generate(
                prompt,
                system=CLOZE_SYSTEM,
                model=_generation_model(),
                stream=False,
            )
            items = _parse_cloze_llm_response(raw2)

        span.set_attribute("flashcard.generated_count", len(items))

    now = datetime.now(UTC)
    flashcards: list[FlashcardModel] = []
    for item in items:
        cloze_text = str(item.get("cloze_text", "")).strip()
        source_excerpt = str(item.get("source_excerpt", "")).strip()
        blanks = _parse_cloze_text(cloze_text)
        if not blanks:
            continue
        question = _build_cloze_question(cloze_text)
        answer = ", ".join(blanks)
        card = FlashcardModel(
            id=str(uuid.uuid4()),
            document_id=document_id,
            chunk_id=first_chunk_id,
            source="document",
            deck="default",
            question=question,
            answer=answer,
            source_excerpt=source_excerpt,
            difficulty="medium",
            is_user_edited=False,
            fsrs_state="new",
            fsrs_stability=0.0,
            fsrs_difficulty=0.0,
            due_date=now,
            reps=0,
            lapses=0,
            created_at=now,
            flashcard_type="cloze",
            bloom_level=None,
            cloze_text=cloze_text,
            # A cloze IS its passage, so the sentence stands in for a quote when the
            # model gave none -- a cloze whose sentence is not in the section was
            # written from memory, and that is checkable without a judge.
            grounding=grounding_state(
                source_excerpt or _build_cloze_question(cloze_text).replace("[____]", ""),
                combined_text,
            ),
            source_chunk_ids=_card_chunk_ids(chunks, passage_chunk_ids, source_excerpt),
        )
        session.add(card)
        await FlashcardRepo(session).sync_fts(card)
        flashcards.append(card)

    if flashcards:
        await session.commit()
        for card in flashcards:
            await session.refresh(card)

    return flashcards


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


def _passage_not_yet_used(
    all_chunks: list[ChunkModel],
    preferred: list[ChunkModel],
    already_used: set[str],
) -> list[ChunkModel]:
    """The chunks a regeneration reads: the ones the current deck was not written from.

    Preference order is the classifier's choice first, then the rest of the
    document, in reading order -- so successive regenerations sweep forward
    through the document instead of re-reading its opening. When every chunk has
    been used the preferred set is returned unchanged: a document whose material
    is exhausted must still produce a deck, and the near-duplicate filter is what
    stops the repeats reaching the user.
    """
    fresh = [c for c in preferred if c.id not in already_used]
    if fresh:
        return fresh
    rest = [c for c in all_chunks if c.id not in already_used]
    if not rest:
        return preferred

    used_indices = [
        c.chunk_index for c in all_chunks if c.id in already_used and c.chunk_index is not None
    ]
    if used_indices:
        max_used = max(used_indices)
        forward = [c for c in rest if c.chunk_index is not None and c.chunk_index > max_used]
        backward = [c for c in rest if c.chunk_index is not None and c.chunk_index <= max_used]
        sweep = forward + backward
    else:
        sweep = rest

    from app.services.flashcard import _classify_chunk  # noqa: PLC0415

    content_sweep = [
        c for c in sweep if len(c.text.strip()) >= 80 and _classify_chunk(c.text) != "transition"
    ]
    candidates = content_sweep if content_sweep else sweep

    preferred_size = sum(len(c.text) for c in preferred)
    budget = preferred_size
    # When preferred was narrow (fewer than 2 chunks or <1500 chars), give the
    # replacement enough room to find substantive facts.
    if len(preferred) < 2 and budget < 1500:
        budget = max(budget, 2000)

    capped: list[ChunkModel] = []
    size = 0
    for chunk in candidates:
        if capped and size + len(chunk.text) > budget:
            break
        capped.append(chunk)
        size += len(chunk.text)
    return capped if capped else candidates[:1]


async def _drop_near_duplicates(
    cards: list[dict], session: AsyncSession, *, note_id: str | None
) -> tuple[list[dict], int]:
    """Reject candidates that repeat a card the same note already has.

    A note is one short text, so a replacement cannot be steered onto unread
    material the way a document's can (`_passage_not_yet_used`). Rejection is
    what makes it different instead, and it is the same cosine test `generate`
    applies to document cards (`_is_near_duplicate`) -- reused rather than
    invented, and measured on real note questions before being relied on here.
    The two cases that bracket its question bar: "In what ways is BM25 an
    improvement over TF-IDF?" against a deck holding "How does BM25 improve upon
    TF-IDF?" scores 0.9828 and must go, while "When is a cross-encoder too slow
    to use as a first-stage retriever?" is new to that same deck at 0.8248 and
    must stay. Scoped to the
    one note: a card about a different note is not a duplicate of this one.

    Returns (kept, dropped). Embedding failure keeps everything: a duplicate that
    reaches the user is a worse outcome than none, but an empty deck is worse
    than both.
    """
    if not note_id or not cards:
        return cards, 0

    from app.services.embedder import get_embedding_service  # noqa: PLC0415
    from app.services.flashcard import (  # noqa: PLC0415
        _fetch_existing_embeddings,
        _is_near_duplicate,
        _repeats_this_call,
    )

    # An empty deck is not a reason to skip the test. Returning early here left
    # the FIRST batch on a note unchecked against ITSELF, so the one run with
    # nothing to compare against was the one run that could deliver the same
    # question twice.
    _existing, deck_q = await _fetch_existing_embeddings("default", session, note_id=note_id)
    try:
        embedder = get_embedding_service()
        q_vecs, a_vecs = await _encode_card_texts(embedder, cards)
    except Exception:
        logger.warning("Embedding dedup: candidate encode failed; keeping all", exc_info=True)
        return cards, 0

    kept: list[dict] = []
    call_q = call_a = None
    for i, card in enumerate(cards):
        if _is_lexical_duplicate(card, kept):
            logger.info(
                "flashcard.generate_from_notes: skipping lexical duplicate: %r",
                str(card.get("question", ""))[:80],
            )
            continue
        if (deck_q is not None and _is_near_duplicate(q_vecs[i], deck_q)) or (
            call_q is not None and _repeats_this_call(q_vecs[i], a_vecs[i], call_q, call_a)
        ):
            logger.info(
                "flashcard.generate_from_notes: skipping near-duplicate question: %r",
                str(card.get("question", ""))[:80],
            )
            continue
        call_q, call_a = _extend_pool(call_q, call_a, q_vecs[i : i + 1], a_vecs[i : i + 1])
        kept.append(card)
    return kept, len(cards) - len(kept)


_QUESTION_STOP_WORDS = frozenset(
    {
        "what",
        "why",
        "how",
        "when",
        "where",
        "which",
        "who",
        "whom",
        "whose",
        "does",
        "did",
        "are",
        "the",
        "and",
        "that",
        "this",
        "these",
        "those",
        "for",
        "with",
        "from",
        "their",
        "its",
        "can",
        "could",
        "would",
        "might",
        "may",
        "will",
        "should",
        "one",
        "two",
        "three",
        "between",
        "such",
        "than",
        "more",
        "most",
        "also",
        "into",
        "over",
        "after",
        "before",
        "about",
        "been",
        "have",
        "has",
        "had",
        "they",
        "them",
        "some",
        "lead",
        "other",
    }
)


def _stem(word: str) -> str:
    """Lightweight suffix stripping for token overlap."""
    w = word.lower()
    for suffix in ("ing", "tion", "tions", "ies", "ed", "es", "s", "ly", "ment"):
        if w.endswith(suffix) and len(w) - len(suffix) >= 3:
            return w[: -len(suffix)]
    return w


def _is_lexical_duplicate(card: dict, kept_cards: Sequence[dict]) -> bool:
    """Return True if candidate card duplicates any card already kept in this call."""
    import re

    q1_raw = re.sub(r"[^\w\s]", "", str(card.get("question", "")).lower()).split()
    tokens1 = {w for w in q1_raw if len(w) > 2}
    content_tokens1 = {w for w in tokens1 if w not in _QUESTION_STOP_WORDS}
    content_stems1 = {_stem(w) for w in content_tokens1}
    exc1 = str(card.get("source_excerpt", "")).strip().lower()
    exc1_tokens = {w for w in re.sub(r"[^\w\s]", "", exc1).split() if len(w) > 2}

    for other in kept_cards:
        q2_raw = re.sub(r"[^\w\s]", "", str(other.get("question", "")).lower()).split()
        tokens2 = {w for w in q2_raw if len(w) > 2}
        content_tokens2 = {w for w in tokens2 if w not in _QUESTION_STOP_WORDS}
        content_stems2 = {_stem(w) for w in content_tokens2}

        exc2 = str(other.get("source_excerpt", "")).strip().lower()
        if exc1 and exc2 and len(exc1) >= 15 and len(exc2) >= 15:
            min_len = min(len(exc1), len(exc2))
            exc2_tokens = {w for w in re.sub(r"[^\w\s]", "", exc2).split() if len(w) > 2}
            same_excerpt = (
                exc1 == exc2
                or (min_len >= 25 and (exc1 in exc2 or exc2 in exc1))
                or (
                    len(exc1_tokens) >= 5
                    and len(exc2_tokens) >= 5
                    and (len(exc1_tokens & exc2_tokens) / len(exc1_tokens | exc2_tokens)) >= 0.70
                )
            )
            if same_excerpt and content_stems1 and content_stems2:
                s_inter = len(content_stems1 & content_stems2)
                s_union = len(content_stems1 | content_stems2)
                if s_inter >= 2 or (s_union > 0 and (s_inter / s_union) >= 0.25):
                    return True

        if tokens1 and tokens2:
            intersection = len(tokens1 & tokens2)
            union = len(tokens1 | tokens2)
            if union > 0 and (intersection / union) >= 0.60:
                return True

        if len(content_tokens1) >= 3 and len(content_tokens2) >= 3:
            c_inter = len(content_tokens1 & content_tokens2)
            c_union = len(content_tokens1 | content_tokens2)
            if c_union > 0 and (c_inter / c_union) >= 0.50:
                return True

        if len(content_stems1) >= 3 and len(content_stems2) >= 3:
            s_inter = len(content_stems1 & content_stems2)
            s_union = len(content_stems1 | content_stems2)
            if s_inter >= 4 or (s_union > 0 and (s_inter / s_union) >= 0.45):
                return True

    return False


async def _encode_card_texts(embedder: Any, cards: list[dict]) -> tuple[Any, Any]:
    """Embed candidate questions and answers, in two batches."""
    import numpy as np  # noqa: PLC0415

    questions = [str(c.get("question", "")).strip() for c in cards]
    answers = [str(c.get("answer", "")).strip() for c in cards]
    q_vecs = np.array(await asyncio.to_thread(embedder.encode, questions))
    a_vecs = np.array(await asyncio.to_thread(embedder.encode, answers))
    return q_vecs, a_vecs


def _extend_pool(pool_q: Any, pool_a: Any, q_row: Any, a_row: Any) -> tuple[Any, Any]:
    """Add an accepted candidate to this call's pool, which the next one is compared against."""
    import numpy as np  # noqa: PLC0415

    if pool_q is None:
        return q_row, a_row
    return np.vstack([pool_q, q_row]), np.vstack([pool_a, a_row])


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


async def _generate_concept_cards(
    llm,
    domain: str,
    concepts: list,
    combined_text: str,
    difficulty: str,
    parse_ctx: str,
    count: int,
) -> list[dict]:
    """Concept-grounded card generation with quality-gate backfill. Shared by
    the note-tag and collection-per-note paths. Parameters (not loop variables)
    are captured by the inner batch closure, so it is safe to call in a loop."""

    async def _batch(_want: int, avoid: list[str]) -> list[dict]:
        prompt = NOTES_CARD_FROM_CONCEPTS_TMPL.format(
            domain=domain,
            difficulty=difficulty,
            difficulty_guidelines=_DIFFICULTY_GUIDELINES.get(difficulty, ""),
            concepts_json=json.dumps(concepts, ensure_ascii=False),
            text=combined_text,
        ) + _avoid_suffix(avoid)
        raw = await llm.generate(
            prompt,
            system=NOTES_CARD_FROM_CONCEPTS_SYSTEM,
            model=_generation_model(),
            stream=False,
        )
        return await _screen_factuality(
            _gate_cards(
                _parse_llm_response(raw, parse_ctx, expect="array"),
                source_text=combined_text,
            ),
            combined_text,
        )

    # cards are grounded one-per-concept, so the achievable count is bounded by
    # how many concepts were extracted -- never retry past that
    return await _collect_with_backfill(min(count, len(concepts)), _batch)


async def _unit_cards(
    llm: Any,
    text: str,
    want: int,
    used: set[str],
    model: str | None,
    document_id: str,
    names_text: str,
) -> list[dict]:
    """One call phrasing a card for each of *want* sentences code chose from *text*.

    A card quotes the sentence that carries its answer, so the quote is verbatim by construction
    and the gate's verbatim rule cannot fail here; the coverage floor is the check that can.
    Sentences in *used* were asked about by an earlier batch and are skipped.
    """
    speeches = split_speeches(text)
    units = [unit for unit, _speaker in speeches]
    speaker = dict(speeches)
    chosen = choose_units(units, want, skip=used)
    if not chosen:
        return []
    used.update(chosen)
    listed = (f"{n}. {listed_sentence(u, speaker[u])}" for n, u in enumerate(chosen, 1))
    prompt = flashcard_units_user_tmpl().format(text=text, sentences="\n".join(listed))
    raw = await llm.generate(
        prompt,
        system=FLASHCARD_UNITS_SYSTEM,
        model=model,
        stream=False,
        response_format={"type": "json_object"},
    )
    cards: list[dict] = []
    for item in _parse_llm_response(raw, document_id, expect="object"):
        if not isinstance(item, dict):
            continue
        question = card_field(item, "question", "front", "q")
        answer = card_field(item, "answer", "back", "a")
        unit, coverage = best_unit(answer, units)
        if not question.rstrip(" \"'\u201d\u2019)]").endswith("?"):
            llm_output_stats.record_card_gate(REJECT_NOT_A_QUESTION)
            logger.info("flashcard: dropped unit card, not a question: %r", question[:80])
            continue
        if coverage < MIN_ANSWER_COVERAGE:
            llm_output_stats.record_card_gate(REJECT_UNGROUNDED)
            logger.info("flashcard: dropped unit card, answer in no sentence: %r", answer[:80])
            continue
        if names_not_in(question, names_text):
            llm_output_stats.record_card_gate(REJECT_UNGROUNDED)
            logger.info("flashcard: dropped unit card, names someone unshown: %r", question[:80])
            continue
        cards.append({"question": question, "answer": answer, "source_excerpt": unit_quote(unit)})
    return cards


def _writer_for(setting: str, has_context: bool, embedder: object) -> str:
    """The writer this request gets. The notes writer reads a passage in windows of ideas, one
    note per 1500 characters, so a reader's selection keeps the unit path's card per sentence;
    it finds each note's evidence by embedding, so without the embedder the unit path writes."""
    if setting == "notes" and (has_context or embedder is None):
        return "units"
    return setting


def _card_level(writer: str, item: dict, difficulty: str) -> tuple[str | None, str]:
    """The Bloom level and difficulty a card is stored with.

    A unit card asks about one sentence code chose, so it recalls what the text states whatever
    difficulty was asked for, and its stored level says so (#222). A notes card tests one idea
    the model chose; it reads no difficulty and states no level, as chapter cards do.
    """
    if writer == "units":
        return DEPTH_TO_BLOOM["fact"], "easy"
    if writer == "notes":
        return None, "medium"
    return bloom_from(item), difficulty


class _NoteWriter:
    """The Practice panel's cards from the chapter writer's notes (#330), a batch at a time.

    It carries on where the last batch stopped, so asking for five cards stops the model once
    it has them, and starts over when the request's fallback moves on to another passage.
    Close it once the request is done with it: the chapter writer is a generator.
    """

    def __init__(
        self,
        llm: Any,
        model: str | None,
        encode: Callable[[list[str]], Any],
        book: Any,
        document_id: str,
        heading_of: Callable[[ChunkModel], str],
    ) -> None:
        self._llm, self._model, self._encode = llm, model, encode
        self._book, self._document_id, self._heading_of = book, document_id, heading_of
        self._stream: AsyncIterator[Any] | None = None
        self._passage: tuple[str, ...] = ()

    async def take(
        self,
        want: int,
        chunks: Sequence[ChunkModel],
        passage_ids: Sequence[str],
        classification: str | None,
    ) -> list[dict]:
        """Up to *want* cards from the passage *passage_ids* names, each already through every
        card gate the chapter writer runs, the restatement rule included."""
        from app.services.flashcard_chapter import Passage, note_cards  # noqa: PLC0415

        by_id = {c.id: c for c in chunks}
        if self._stream is None or self._passage != tuple(passage_ids):
            await self.aclose()
            self._passage = tuple(passage_ids)
            self._stream = note_cards(
                self._llm,
                self._model,
                self._encode,
                book=self._book,
                passages=[
                    Passage(cid, by_id[cid].text, self._heading_of(by_id[cid]))
                    for cid in passage_ids
                    if cid in by_id
                ],
                document_id=self._document_id,
                background=False,
            )
        cards: list[dict] = []
        while len(cards) < want:
            try:
                card = await anext(self._stream)
            except StopAsyncIteration:
                break
            cards.append(
                {
                    "question": card.question,
                    "answer": card.answer,
                    "source_excerpt": card.source_excerpt,
                    "grounding": grounding_state(card.source_excerpt, " ".join(card.window.units)),
                    # Its own window's: a fallback passage replaces the request's chunks, and
                    # with them what a card from an earlier passage would be filed under.
                    "own_chunks": [by_id[cid] for cid in card.window.chunk_ids if cid in by_id],
                    "chunk_classification": classification,
                }
            )
        return cards

    async def aclose(self) -> None:
        if self._stream is not None:
            await self._stream.aclose()
            self._stream = None


async def generate(
    document_id: str,
    scope: Literal["full", "section"],
    section_heading: str | None,
    count: int,
    session: AsyncSession,
    difficulty: Literal["easy", "medium", "hard"] = "medium",
    context: str | None = None,
    model: str | None = None,
    exclude_chunk_ids: set[str] | None = None,
    section_id: str | None = None,
) -> list[FlashcardModel]:
    """Generate flashcards from document chunks using LLM.

    *exclude_chunk_ids* names chunks an existing deck was already written from.
    A regeneration passes them so it reads material this document has not been
    questioned on yet -- see `_passage_not_yet_used`. Listing the previous
    questions in the prompt instead is what I-28 forbids: verbatim questions are
    exemplars the model copies, not a signal it steers away from.

    When *context* (selected text) is provided, uses it directly instead of
    fetching chunks -- this produces questions grounded in the exact selection.
    Otherwise fetches chunks (all or filtered by section heading), calls LiteLLM,
    parses JSON output, and persists cards in SQLite with fsrs_state='new'.
    """
    from app.services.flashcard import (  # noqa: PLC0415
        _CHUNK_CHAR_LIMIT,
        _build_enriched_text,
        _build_text,
        _classify_chunk,
        _fetch_chunks,
        _fetch_existing_embeddings,
        _filter_chunks_by_classification,
        _get_entity_names_for_document,
        _get_section_context_for_chunks,
        _is_near_duplicate,
        _repeats_this_call,
        _resolve_section_heading,
    )

    llm = _get_llm_service()

    # Before any generation: an unknown document otherwise spent the model's time and
    # then failed the flashcard insert's foreign key (#282).
    doc = await DocumentRepo(session).get_or_404(document_id)
    profile = DocumentProfile.of(doc)

    # Whether this recording has more than one participant, which is what
    # separates a meeting from a talk when no profile decided it. Only asked for
    # recordings, where the answer changes the prompt.
    has_speakers: bool | None = None
    if doc.format in MEDIA_FORMATS:
        has_speakers = await DocumentRepo(session).has_speaker_turns(document_id)

    # infer genre for genre-aware system prompt
    genre = _infer_genre(doc, has_speakers=has_speakers)
    system_prompt = _build_genre_system_prompt(genre)

    # When the caller supplies selected text, use it directly (bypass classifier).
    chunk_classification: str | None = None
    section_ctx: dict[str, tuple[str, str | None]] = {}
    resolved_section_heading: str | None = None
    eligible_chunks: list[ChunkModel] = []
    # [] rather than None: the passage was supplied text (a reader selection), so
    # there is nothing in the library to rebuild it from -- which is a different
    # fact from "we never recorded it" and has to stay distinguishable.
    passage_chunk_ids: list[str] = []
    if context and context.strip():
        combined_text = context.strip()[:_CHUNK_CHAR_LIMIT]
        names_text = combined_text
        # The document's first chunk, or none: never the document id, which is not a chunk.
        first_chunk_id = await DocumentRepo(session).first_chunk_id(document_id)
    else:
        chunks = await _fetch_chunks(document_id, scope, section_heading, session, section_id)
        if not chunks:
            return []

        # look up section headings for context enrichment
        section_ctx = await _get_section_context_for_chunks(chunks, session)

        # classify chunks and filter to concept/definition (+ adjacent elaborators)
        classified = _filter_chunks_by_classification(chunks)
        if classified:
            eligible_chunks = [c for c, _ in classified]
            chunk_classification = classified[0][1]  # dominant label of first chunk
            logger.info(
                "flashcard.generate: %d/%d chunks eligible after classification (genre=%s)",
                len(eligible_chunks),
                len(chunks),
                genre,
            )
            # If classified concept chunks are too narrow for the requested card count
            # (e.g. only 1-2 chunks in a 100+ chunk document), supplement them with content
            # chunks across the document so the generator does not starve or duplicate questions.
            if len(eligible_chunks) < min(count, 5) and len(chunks) > len(eligible_chunks):
                content_chunks = [
                    c
                    for c in chunks
                    if c.id not in {ec.id for ec in eligible_chunks}
                    and len(c.text.strip()) >= 80
                    and _classify_chunk(c.text) != "transition"
                ]
                if content_chunks:
                    needed = max(3, count) - len(eligible_chunks)
                    eligible_chunks = eligible_chunks + content_chunks[: needed * 2]
        else:
            eligible_chunks = chunks
            logger.info(
                "flashcard.generate: no concept/definition chunks found, using all %d chunks",
                len(chunks),
            )

        if exclude_chunk_ids:
            swapped = _passage_not_yet_used(chunks, eligible_chunks, exclude_chunk_ids)
            if swapped and swapped[0].id != eligible_chunks[0].id:
                # The passage is no longer the classifier's pick, so the label it
                # produced does not describe what these cards were written from.
                chunk_classification = None
            eligible_chunks = swapped

        if section_ctx:
            combined_text, first_chunk_id, passage_chunk_ids = _build_enriched_text(
                eligible_chunks, section_ctx
            )
        else:
            combined_text, first_chunk_id, passage_chunk_ids = _build_text(eligible_chunks)
        if not combined_text:
            return []
        names_text = _passage_text(eligible_chunks, passage_chunk_ids)

        first_sec = eligible_chunks[0].section_id if eligible_chunks else None
        if first_sec and first_sec in section_ctx:
            resolved_section_heading = _resolve_section_heading(eligible_chunks[0], section_ctx)

    extra_instructions = ""
    if profile.is_narrative_prose:
        extra_instructions = _BOOK_CONTENT_GUIDELINE
        entity_names = await _get_entity_names_for_document(
            document_id, types=["PERSON", "PLACE"], limit=5
        )
        if entity_names:
            names_str = ", ".join(entity_names)
            extra_instructions += (
                f"Key characters and places in this work: {names_str}. "
                "Reference these names directly in questions when relevant.\n"
            )

    # The persisted flag counts too, so a technical talk qualifies. In practice
    # that adds nothing for media -- the excerpts below come from has_code
    # chunks, which a transcript has none of -- but it removes a fourth private
    # definition of "technical" rather than leaving it to drift.
    is_tech = profile.is_technical
    has_context = bool(context and context.strip())
    if is_tech and not has_context:
        code_chunks = [c for c in eligible_chunks if c.has_code]
        if code_chunks:
            code_excerpts = "\n\n".join(c.text[:1000] for c in code_chunks[:3])
            extra_instructions += (
                f"Code blocks from the document:\n{code_excerpts}\n"
                "Include code examples in questions where appropriate.\n"
            )

    from app.services.embedder import get_embedding_service  # noqa: PLC0415

    _existing_qs, deck_q = await _fetch_existing_embeddings(
        "default", session, document_id=document_id
    )

    embedder = None
    try:
        embedder = get_embedding_service()
    except Exception:
        logger.warning(
            "Embedding dedup: failed to get embedding service; skipping dedup", exc_info=True
        )

    call_q: Any = None
    call_a: Any = None
    deduped = 0

    writer = _writer_for(get_settings().FLASHCARD_WRITER, has_context, embedder)
    asked_units: set[str] = set()
    note_writer: _NoteWriter | None = None
    if writer == "notes" and embedder is not None:
        from app.services.chapter_cards import book_for  # noqa: PLC0415

        note_writer = _NoteWriter(
            llm,
            model or _generation_model(),
            embedder.encode,
            # The genre generate() decided, which knows whether a recording has speakers.
            dataclasses.replace(await book_for(document_id, session), genre=genre),
            document_id,
            lambda chunk: _resolve_section_heading(chunk, section_ctx) or "",
        )

    async def _batch(want: int, avoid: list[str]) -> list[dict]:
        nonlocal call_q, call_a, deduped
        if note_writer is not None:
            parsed = await note_writer.take(
                want, eligible_chunks, passage_chunk_ids, chunk_classification
            )
        elif writer == "units":
            parsed = await _unit_cards(
                llm,
                combined_text,
                want,
                asked_units,
                model or _generation_model(),
                document_id,
                names_text,
            )
        else:
            batch_prompt = flashcard_user_tmpl().format(
                count=want,
                difficulty=difficulty,
                difficulty_guidelines=_DIFFICULTY_GUIDELINES.get(difficulty, ""),
                extra_instructions=extra_instructions,
                text=combined_text,
            ) + _avoid_suffix(avoid)
            raw = await llm.generate(
                batch_prompt,
                system=system_prompt,
                model=model or _generation_model(),
                stream=False,
                response_format={"type": "json_object"},
            )
            parsed = _parse_llm_response(raw, document_id, expect="object")
        gated = (
            parsed if note_writer is not None else _gate_cards(parsed, source_text=combined_text)
        )
        screened = await _screen_factuality(gated, combined_text)
        if not screened:
            return []

        cand_q = cand_a = None
        if embedder is not None:
            try:
                cand_q, cand_a = await _encode_card_texts(embedder, screened)
            except Exception:
                logger.warning(
                    "Embedding dedup: candidate encode failed; skipping dedup", exc_info=True
                )

        kept: list[dict] = []
        for i, item in enumerate(screened):
            question = str(item.get("question", "")).strip()
            if _is_lexical_duplicate(item, kept):
                logger.info(
                    "flashcard.generate: skipping lexical duplicate: %r",
                    question[:80],
                )
                deduped += 1
                continue
            if cand_q is not None:
                if (deck_q is not None and _is_near_duplicate(cand_q[i], deck_q)) or (
                    call_q is not None and _repeats_this_call(cand_q[i], cand_a[i], call_q, call_a)
                ):
                    logger.info(
                        "flashcard.generate: skipping near-duplicate question: %r",
                        question[:80],
                    )
                    deduped += 1
                    continue
                call_q, call_a = _extend_pool(call_q, call_a, cand_q[i : i + 1], cand_a[i : i + 1])
            kept.append(item)
        return kept

    await session.commit()  # Release read locks to prevent WAL deadlocks during LLM call

    # The notes writer is a generator; close it however the request ends.
    try:
        with trace_chain(
            "flashcard.generate",
            input_value=f"doc={document_id} scope={scope} count={count} difficulty={difficulty}",
        ) as span:
            span.set_attribute("flashcard.document_id", document_id)
            span.set_attribute("flashcard.scope", scope)
            span.set_attribute("flashcard.requested_count", count)
            span.set_attribute("flashcard.difficulty", difficulty)
            if section_heading:
                span.set_attribute("flashcard.section_heading", section_heading)

            candidates = await _collect_with_backfill(count, _batch)

            # Resilient fallback: if the initial passage yields 0 cards and there are
            # unused chunks available in the document, advance to the next unused passage
            # instead of returning empty to the learner.
            def _short() -> bool:
                # The notes writer keeps about one note in four, the chapter writer's own rate, so
                # one passage often gives fewer cards than asked for: it reads on, as in a chapter.
                return not candidates or (writer == "notes" and len(candidates) < count)

            if _short() and not has_context and chunks:
                tried_chunks = set(passage_chunk_ids)
                attempts_left = 2
                while _short() and attempts_left > 0:
                    attempts_left -= 1
                    fallback_chunks = _passage_not_yet_used(
                        chunks, chunks, (exclude_chunk_ids or set()) | tried_chunks
                    )
                    if not fallback_chunks or {c.id for c in fallback_chunks}.issubset(
                        tried_chunks
                    ):
                        break
                    if section_ctx:
                        next_text, first_chunk_id, next_p_ids = _build_enriched_text(
                            fallback_chunks, section_ctx
                        )
                    else:
                        next_text, first_chunk_id, next_p_ids = _build_text(fallback_chunks)
                    if not next_text or next_text == combined_text:
                        break
                    combined_text = next_text
                    passage_chunk_ids = next_p_ids
                    eligible_chunks = fallback_chunks
                    names_text = _passage_text(eligible_chunks, passage_chunk_ids)
                    chunk_classification = None
                    tried_chunks.update(passage_chunk_ids)
                    first_sec = fallback_chunks[0].section_id if fallback_chunks else None
                    if first_sec and first_sec in section_ctx:
                        resolved_section_heading = _resolve_section_heading(
                            fallback_chunks[0], section_ctx
                        )
                    else:
                        resolved_section_heading = None
                    logger.info(
                        "flashcard.generate: retrying with fallback passage (%d chunks, %d chars)",
                        len(fallback_chunks),
                        len(combined_text),
                    )
                    candidates += await _collect_with_backfill(count - len(candidates), _batch)

            span.set_attribute("flashcard.generated_count", len(candidates))
    finally:
        if note_writer is not None:
            await note_writer.aclose()

    now = datetime.now(UTC)

    if not candidates:
        logger.warning(
            "flashcard.generate: 0 usable cards (model=%s)",
            model or _generation_model() or "default",
        )

    flashcards: list[FlashcardModel] = []
    for item in candidates:
        question = str(item.get("question", "")).strip()
        answer = str(item.get("answer", "")).strip()
        source_excerpt = str(item.get("source_excerpt", "")).strip()
        card_bloom_level, card_difficulty = _card_level(writer, item, difficulty)
        own_chunks = item.get("own_chunks")
        if own_chunks:
            card_chunk_ids = [c.id for c in own_chunks]
            home = home_chunk(own_chunks, card_chunk_ids, source_excerpt)
        else:
            card_chunk_ids = _card_chunk_ids(eligible_chunks, passage_chunk_ids, source_excerpt)
            home = home_chunk(eligible_chunks, card_chunk_ids, source_excerpt)

        card = FlashcardModel(
            id=str(uuid.uuid4()),
            document_id=document_id,
            chunk_id=home.id if home else first_chunk_id,
            question=question,
            answer=answer,
            source_excerpt=source_excerpt,
            difficulty=card_difficulty,
            fsrs_state="new",
            fsrs_stability=0.0,
            fsrs_difficulty=0.0,
            due_date=now,
            reps=0,
            lapses=0,
            created_at=now,
            chunk_classification=item.get("chunk_classification", chunk_classification),
            bloom_level=card_bloom_level,
            section_heading=(
                _resolve_section_heading(home, section_ctx) if home else resolved_section_heading
            ),
            grounding=item.get("grounding", GROUNDING_UNCHECKED),
            factuality=item.get("factuality", FACTUALITY_UNCHECKED),
            source_chunk_ids=card_chunk_ids,
        )
        session.add(card)
        await FlashcardRepo(session).sync_fts(card)
        flashcards.append(card)

    if deduped:
        llm_output_stats.record_items_deduped(deduped)
        logger.info(
            "flashcard.generate: %d of %d candidates removed as near-duplicates of cards "
            "this document already has, or of each other",
            deduped,
            len(candidates) + deduped,
        )

    if flashcards:
        await session.commit()
        for card in flashcards:
            await session.refresh(card)

    return flashcards


async def generate_from_notes(
    tag: str | None,
    note_ids: list[str] | None,
    count: int,
    session: AsyncSession,
    difficulty: Literal["easy", "medium", "hard"] = "medium",
    replacing_note_id: str | None = None,
) -> list[FlashcardModel]:
    """Generate flashcards from user notes scoped by tag or explicit note IDs.

    *replacing_note_id* names the note whose deck is being replaced. A note is a
    single short text, so unlike a document there is no unread material to move
    to -- the mechanism that makes a replacement different is therefore
    rejection, not selection: every candidate is compared against that note's
    existing cards and a near-duplicate is dropped. Extraction is widened at the
    same time so the run has spare concepts to fall back on, which costs no
    extra call.

    Filtering the *concepts* on the previous questions was tried first and
    measured useless: extraction returns whole sentences ("TF-IDF measures the
    importance of a word in a document within a corpus"), which never occur
    inside a question, so on two real notes it dropped 0 of 12 and 0 of 11. A
    check that cannot fire is not a check.
    """
    from app.services.flashcard import _CHUNK_CHAR_LIMIT  # noqa: PLC0415

    if not tag and not note_ids:
        raise ValueError("Must provide tag or note_ids")

    llm = _get_llm_service()

    notes = (
        await NoteRepo(session).by_ids(note_ids)
        if note_ids
        else await NoteRepo(session).tagged(tag)
    )

    if not notes:
        return []

    combined_text = "\n\n".join(n.content for n in notes)[:_CHUNK_CHAR_LIMIT]
    if not combined_text:
        return []

    extract_prompt = NOTES_CONCEPT_EXTRACT_TMPL.format(
        max_concepts=max(count * 2, 12) if replacing_note_id else max(count, 8),
        text=combined_text,
    )

    await session.commit()  # Release read locks to prevent WAL deadlocks during LLM call

    with trace_chain(
        "flashcard.generate_from_notes",
        input_value=f"tag={tag} note_ids={note_ids} count={count} difficulty={difficulty}",
    ) as span:
        span.set_attribute("flashcard.source", "note")
        span.set_attribute("flashcard.requested_count", count)
        span.set_attribute("flashcard.difficulty", difficulty)

        raw_concepts = await llm.generate(
            extract_prompt,
            system=notes_concept_extract_system(),
            model=_generation_model(),
            stream=False,
        )
        domain, concepts = _parse_concept_extract(raw_concepts)
        concepts = concepts[:count]

        if not concepts:
            return []

        cards_data = await _generate_concept_cards(
            llm, domain, concepts, combined_text, difficulty, "notes", count
        )
        span.set_attribute("flashcard.generated_count", len(cards_data))

    now = datetime.now(UTC)
    # Attributable only when one note produced the passage. Several notes are
    # concatenated into one prompt, so naming any single one of them would be the
    # same false provenance `chunk_id` carried before I-35. NULL is the honest
    # answer there -- and it is why a card from a tag-wide run cannot be scoped to
    # a collection or replaced per note.
    owning_note_id = notes[0].id if len(notes) == 1 else None
    cards_data, deduped = await _drop_near_duplicates(
        cards_data, session, note_id=replacing_note_id
    )
    if deduped:
        logger.info(
            "flashcard.generate_from_notes: %d candidate(s) dropped as near-duplicates "
            "of cards this note already has",
            deduped,
        )
    flashcards: list[FlashcardModel] = []
    for item in cards_data:
        question = str(item.get("question", "")).strip()
        answer = str(item.get("answer", "")).strip()
        source_excerpt = str(item.get("source_excerpt", "")).strip()
        card = FlashcardModel(
            id=str(uuid.uuid4()),
            document_id=None,
            chunk_id=None,
            note_id=owning_note_id,
            source="note",
            question=question,
            answer=answer,
            source_excerpt=source_excerpt,
            difficulty=difficulty,
            fsrs_state="new",
            fsrs_stability=0.0,
            fsrs_difficulty=0.0,
            due_date=now,
            reps=0,
            lapses=0,
            created_at=now,
            grounding=item.get("grounding", GROUNDING_UNCHECKED),
            factuality=item.get("factuality", FACTUALITY_UNCHECKED),
        )
        session.add(card)
        await FlashcardRepo(session).sync_fts(card)
        flashcards.append(card)

    if flashcards:
        await session.commit()
        for card in flashcards:
            await session.refresh(card)

    return flashcards


async def generate_from_collection(
    collection_id: str,
    count_per_note: int,
    difficulty: Literal["easy", "medium", "hard"],
    session: AsyncSession,
    force_regenerate: bool = False,
) -> dict:
    """Generate flashcards for every note in a collection with hash-based deduplication.

    Each note is processed sequentially (I-1: no asyncio.gather with shared session).
    Returns {created: int, skipped: int, deck: str}.
    """
    from app.services.flashcard import _CHUNK_CHAR_LIMIT  # noqa: PLC0415

    llm = _get_llm_service()

    collections = CollectionRepo(session)
    collection = await collections.find(collection_id)
    if collection is None:
        raise ValueError(f"Collection {collection_id!r} not found")

    deck_name = collection.name
    note_ids = await collections.note_ids(collection_id)
    notes = NoteRepo(session)
    cards = FlashcardRepo(session)

    created = 0
    skipped = 0

    for note_id in note_ids:
        note = await notes.find(note_id)
        if note is None or not note.content:
            continue

        content_hash = hashlib.sha256(note.content[:500].encode()).hexdigest()[:16]

        if not force_regenerate:
            if await cards.deck_has_note_content(deck_name, content_hash):
                skipped += 1
                continue

        combined_text = note.content[:_CHUNK_CHAR_LIMIT]

        await session.commit()  # Release read locks to prevent WAL deadlocks during LLM call

        raw_concepts = await llm.generate(
            NOTES_CONCEPT_EXTRACT_TMPL.format(
                max_concepts=max(count_per_note, 8),
                text=combined_text,
            ),
            system=notes_concept_extract_system(),
            model=_generation_model(),
            stream=False,
        )
        domain, concepts = _parse_concept_extract(raw_concepts)
        concepts = concepts[:count_per_note]
        if not concepts:
            continue

        cards_data = await _generate_concept_cards(
            llm, domain, concepts, combined_text, difficulty, note_id, count_per_note
        )

        now = datetime.now(UTC)
        for item in cards_data:
            question = str(item.get("question", "")).strip()
            answer = str(item.get("answer", "")).strip()
            source_excerpt = str(item.get("source_excerpt", "")).strip()
            card = FlashcardModel(
                id=str(uuid.uuid4()),
                document_id=None,
                chunk_id=None,
                source="note",
                deck=deck_name,
                source_content_hash=content_hash,
                note_id=note_id,
                question=question,
                answer=answer,
                source_excerpt=source_excerpt,
                difficulty=difficulty,
                fsrs_state="new",
                fsrs_stability=0.0,
                fsrs_difficulty=0.0,
                due_date=now,
                reps=0,
                lapses=0,
                created_at=now,
                grounding=item.get("grounding", GROUNDING_UNCHECKED),
                factuality=item.get("factuality", FACTUALITY_UNCHECKED),
            )
            session.add(card)
            await FlashcardRepo(session).sync_fts(card)
            created += 1

        await session.commit()

    return {"created": created, "skipped": skipped, "deck": deck_name}


async def generate_from_graph(
    document_id: str,
    k: int,
    session: AsyncSession,
    cards_per_pair: int = 1,
) -> list[FlashcardModel]:
    """Generate flashcards from graph entity relationship pairs.

    For each of the top-k entity pairs (by edge weight), fetches shared
    chunk context and calls LiteLLM with a relationship-framing prompt.
    Falls through gracefully when the graph is empty or Ollama is unreachable.
    """
    from app.services.flashcard import _CHUNK_CHAR_LIMIT  # noqa: PLC0415
    from app.services.graph import get_graph_service  # noqa: PLC0415

    llm = _get_llm_service()
    graph = get_graph_service()

    co_pairs = await graph.get_co_occurring_pairs_for_document(document_id, limit=k)
    pairs = [(a, b, "co-occurs", w) for a, b, w in co_pairs]

    # The prompt shows names, not ids, and orders the model to write "the
    # relationship between 'X' and 'Y'". Handed the same name twice it must invent
    # one, which is where "how are the two mentions of Ulysses connected?" came
    # from. Two ids sharing a name are no better than one id twice.
    pairs = [p for p in pairs if p[0].strip().casefold() != p[1].strip().casefold()]

    if not pairs:
        logger.info("generate_from_graph: no entity pairs found for doc=%s", document_id)
        return []

    semaphore = asyncio.Semaphore(5)

    async def _generate_one(name_a: str, name_b: str, relation_label: str) -> list[FlashcardModel]:
        async with semaphore:
            from app.services.retriever import get_retriever  # noqa: PLC0415

            retriever = get_retriever()
            query = f"{name_a} {name_b}"
            scored_chunks = await retriever.retrieve(query=query, document_ids=[document_id], k=5)
            if not scored_chunks:
                return []

            ctx = "\n\n".join(c.text for c in scored_chunks)[:_CHUNK_CHAR_LIMIT]
            first_chunk_id = scored_chunks[0].chunk_id
            passage_ids = [c.chunk_id for c in scored_chunks]

            prompt = GRAPH_FLASHCARD_USER_TMPL.format(
                name_a=name_a,
                name_b=name_b,
                relation_label=relation_label or "related",
                context=ctx,
                count=cards_per_pair,
            )
            raw = await llm.generate(
                prompt,
                system=GRAPH_FLASHCARD_SYSTEM,
                model=_generation_model(),
                stream=False,
            )
            cards_data = _parse_llm_response(raw, document_id, expect="array")

            now = datetime.now(UTC)
            cards: list[FlashcardModel] = []
            for item in cards_data:
                if not isinstance(item, dict):
                    continue
                question = str(item.get("question", "")).strip()
                answer = str(item.get("answer", "")).strip()
                source_excerpt = str(item.get("source_excerpt", "")).strip()
                verdict = card_rejection(question, answer, source_excerpt, ctx)
                if verdict:
                    logger.info(
                        "flashcard: dropped low-quality card (%s): %r", verdict[1], question[:80]
                    )
                    continue
                cards.append(
                    FlashcardModel(
                        id=str(uuid.uuid4()),
                        document_id=document_id,
                        chunk_id=first_chunk_id,
                        source="graph",
                        deck="graph",
                        question=question,
                        answer=answer,
                        source_excerpt=source_excerpt,
                        difficulty="medium",
                        fsrs_state="new",
                        fsrs_stability=0.0,
                        fsrs_difficulty=0.0,
                        due_date=now,
                        reps=0,
                        lapses=0,
                        created_at=now,
                        grounding=grounding_state(source_excerpt, ctx),
                        source_chunk_ids=passage_ids,
                    )
                )
            return cards

    await session.commit()  # Release read locks to prevent WAL deadlocks
    raw_results = await asyncio.gather(
        *[_generate_one(a, b, label) for a, b, label, _conf in pairs],
        return_exceptions=True,
    )

    all_cards: list[FlashcardModel] = []
    for res in raw_results:
        if isinstance(res, (LLMServiceUnavailableError, LLMAPIConnectionError)):
            raise res  # type: ignore[misc]
        if isinstance(res, BaseException):
            logger.warning("generate_from_graph: error for a pair: %s", res)
            continue
        all_cards.extend(res)  # type: ignore[arg-type]

    for card in all_cards:
        session.add(card)
        await FlashcardRepo(session).sync_fts(card)
    if all_cards:
        await session.commit()
        for card in all_cards:
            await session.refresh(card)
        logger.info("generate_from_graph: created %d cards for doc=%s", len(all_cards), document_id)

    return all_cards
