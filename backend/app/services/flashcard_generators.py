"""Flashcard generators for everything but a document's prose: technical, cloze, notes, graph.

Each function is one complete run: fetch the source, call the LLM, parse, store, and return the
created rows. ``FlashcardService`` delegates to them.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from datetime import UTC, datetime
from typing import Any, Literal

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import FlashcardModel
from app.repos.collection_repo import CollectionRepo
from app.repos.document_repo import DocumentRepo
from app.repos.flashcard_repo import FlashcardRepo
from app.repos.note_repo import NoteRepo
from app.services.flashcard_dedup import DuplicateFilter, _encode_card_texts
from app.services.flashcard_grounding import home_chunk
from app.services.flashcard_parsers import (
    _build_cloze_question,
    _parse_cloze_llm_response,
    _parse_cloze_text,
    _parse_concept_extract,
    _parse_llm_response,
    card_rejection,
    grounding_state,
)
from app.services.flashcard_pipeline import (
    _avoid_suffix,
    _card_chunk_ids,
    _collect_with_backfill,
    _gate_cards,
    _generation_model,
    _get_llm_service,
    _screen_factuality,
    add_cards,
    card_from_item,
    item_text,
    new_card,
    save_cards,
)
from app.services.flashcard_prompts import (
    _DIFFICULTY_GUIDELINES,
    CLOZE_SYSTEM,
    CLOZE_USER_TMPL,
    GRAPH_FLASHCARD_SYSTEM,
    GRAPH_FLASHCARD_USER_TMPL,
    NOTES_CARD_FROM_CONCEPTS_SYSTEM,
    NOTES_CARD_FROM_CONCEPTS_TMPL,
    NOTES_CONCEPT_EXTRACT_TMPL,
    TECH_FLASHCARD_SYSTEM,
    TECH_FLASHCARD_USER_TMPL,
    bloom_from,
    notes_concept_extract_system,
)
from app.services.llm import LLMAPIConnectionError, LLMServiceUnavailableError
from app.telemetry import trace_chain

logger = logging.getLogger(__name__)

_GRAPH_LLM_CONCURRENCY = 5


async def generate_technical(
    document_id: str,
    scope: Literal["full", "section"],
    section_heading: str | None,
    count: int,
    session: AsyncSession,
    model: str | None = None,
) -> list[FlashcardModel]:
    """Typed cards for a technical document: each carries a flashcard_type and a bloom_level."""
    from app.services.flashcard import _build_text, _fetch_chunks  # noqa: PLC0415

    llm = _get_llm_service()

    chunks = await _fetch_chunks(document_id, scope, section_heading, session)
    if not chunks:
        return []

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
            has_code=str(any(c.has_code for c in chunks)),
            admonition_type=admonition_type or "(none)",
            text=combined_text,
        ) + _avoid_suffix(avoid)
        raw = await llm.generate(
            prompt,
            system=TECH_FLASHCARD_SYSTEM,
            model=model or _generation_model(),
            stream=False,
        )
        parsed = _parse_llm_response(raw, document_id, expect="array")
        return await _screen_factuality(
            _gate_cards(parsed, source_text=combined_text), combined_text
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

        items = await _collect_with_backfill(count, _batch)
        span.set_attribute("flashcard.generated_count", len(items))

    now = datetime.now(UTC)
    cards: list[FlashcardModel] = []
    for item in items:
        excerpt = item_text(item, "source_excerpt")
        card_chunk_ids = _card_chunk_ids(chunks, passage_chunk_ids, excerpt)
        home = home_chunk(chunks, card_chunk_ids, excerpt)
        cards.append(
            card_from_item(
                now,
                item,
                document_id=document_id,
                chunk_id=home.id if home else first_chunk_id,
                flashcard_type=str(item.get("flashcard_type", "definition")).strip(),
                # From the card's type or depth word: the prompt names no taxonomy (I-28).
                bloom_level=bloom_from(item),
                source_chunk_ids=card_chunk_ids,
            )
        )
    return await save_cards(cards, session)


async def generate_cloze(
    section_id: str,
    count: int,
    session: AsyncSession,
) -> list[FlashcardModel]:
    """Fill-in-the-blank cards for a section; one retry when the first response has none valid.

    `cloze_text` keeps the raw {{term}} markers for rendering, `question` shows them as [____],
    and `answer` lists the terms. A sentence with no marker is skipped.
    """
    from app.services.flashcard import _build_text  # noqa: PLC0415

    llm = _get_llm_service()

    chunks = await DocumentRepo(session).chunks_in_section(section_id)
    if not chunks:
        return []
    combined_text, _, passage_chunk_ids = _build_text(chunks)
    if not combined_text:
        return []
    document_id, first_chunk_id = chunks[0].document_id, chunks[0].id

    async def _ask() -> list[dict]:
        raw = await llm.generate(
            CLOZE_USER_TMPL.format(count=count, text=combined_text),
            system=CLOZE_SYSTEM,
            model=_generation_model(),
            stream=False,
        )
        return _parse_cloze_llm_response(raw)

    await session.commit()  # Release read locks to prevent WAL deadlocks during LLM call

    with trace_chain(
        "flashcard.generate_cloze",
        input_value=f"section={section_id} count={count}",
    ) as span:
        span.set_attribute("flashcard.section_id", section_id)
        span.set_attribute("flashcard.requested_count", count)
        span.set_attribute("flashcard.mode", "cloze")

        items = await _ask()
        if not items:
            logger.warning(
                "generate_cloze: no valid cards on first attempt for section=%s, retrying",
                section_id,
            )
            items = await _ask()
        span.set_attribute("flashcard.generated_count", len(items))

    now = datetime.now(UTC)
    cards: list[FlashcardModel] = []
    for item in items:
        cloze_text = item_text(item, "cloze_text")
        blanks = _parse_cloze_text(cloze_text)
        if not blanks:
            continue
        question = _build_cloze_question(cloze_text)
        excerpt = item_text(item, "source_excerpt")
        cards.append(
            new_card(
                now,
                document_id=document_id,
                chunk_id=first_chunk_id,
                question=question,
                answer=", ".join(blanks),
                source_excerpt=excerpt,
                flashcard_type="cloze",
                cloze_text=cloze_text,
                # A cloze is its passage, so its sentence stands in for a missing quote.
                grounding=grounding_state(excerpt or question.replace("[____]", ""), combined_text),
                source_chunk_ids=_card_chunk_ids(chunks, passage_chunk_ids, excerpt),
            )
        )
    return await save_cards(cards, session)


async def _drop_near_duplicates(
    cards: list[dict], session: AsyncSession, *, note_id: str | None
) -> tuple[list[dict], int]:
    """(kept, dropped): candidates that repeat a card the same note already has are refused.

    A note is one short text, so a replacement cannot move on to unread material as a document's
    can; rejection is what makes it different. An embedding failure keeps everything, because an
    empty deck is worse than a repeat.
    """
    if not note_id or not cards:
        return cards, 0

    from app.services.embedder import get_embedding_service  # noqa: PLC0415
    from app.services.flashcard import _fetch_existing_embeddings  # noqa: PLC0415

    # With an empty deck the batch is still checked against itself.
    _questions, deck_q = await _fetch_existing_embeddings("default", session, note_id=note_id)
    try:
        vectors = await _encode_card_texts(get_embedding_service(), cards)
    except Exception:
        logger.warning("Embedding dedup: candidate encode failed; keeping all", exc_info=True)
        return cards, 0

    duplicates = DuplicateFilter(deck_q, "flashcard.generate_from_notes")
    return duplicates.keep(cards, vectors), duplicates.dropped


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


async def _extract_concepts(llm: Any, text: str, max_concepts: int) -> tuple[str, list]:
    raw = await llm.generate(
        NOTES_CONCEPT_EXTRACT_TMPL.format(max_concepts=max_concepts, text=text),
        system=notes_concept_extract_system(),
        model=_generation_model(),
        stream=False,
    )
    return _parse_concept_extract(raw)


async def generate_from_notes(
    tag: str | None,
    note_ids: list[str] | None,
    count: int,
    session: AsyncSession,
    difficulty: Literal["easy", "medium", "hard"] = "medium",
    replacing_note_id: str | None = None,
) -> list[FlashcardModel]:
    """Cards from the user's notes, scoped by tag or explicit note IDs.

    *replacing_note_id* names the note whose deck is being replaced: candidates that repeat its
    cards are dropped, and more concepts are extracted so the run has spares. Filtering the
    concepts on the old questions does nothing: they are whole sentences no question contains.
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
    combined_text = "\n\n".join(n.content for n in notes)[:_CHUNK_CHAR_LIMIT]
    if not combined_text:
        return []
    # Several notes share one prompt, so a card names its note only when there was one.
    owning_note_id = notes[0].id if len(notes) == 1 else None

    await session.commit()  # Release read locks to prevent WAL deadlocks during LLM call

    with trace_chain(
        "flashcard.generate_from_notes",
        input_value=f"tag={tag} note_ids={note_ids} count={count} difficulty={difficulty}",
    ) as span:
        span.set_attribute("flashcard.source", "note")
        span.set_attribute("flashcard.requested_count", count)
        span.set_attribute("flashcard.difficulty", difficulty)

        domain, concepts = await _extract_concepts(
            llm, combined_text, max(count * 2, 12) if replacing_note_id else max(count, 8)
        )
        concepts = concepts[:count]
        if not concepts:
            return []

        items = await _generate_concept_cards(
            llm, domain, concepts, combined_text, difficulty, "notes", count
        )
        span.set_attribute("flashcard.generated_count", len(items))

    now = datetime.now(UTC)
    items, deduped = await _drop_near_duplicates(items, session, note_id=replacing_note_id)
    if deduped:
        logger.info(
            "flashcard.generate_from_notes: %d candidate(s) dropped as near-duplicates "
            "of cards this note already has",
            deduped,
        )
    cards = [
        card_from_item(now, item, note_id=owning_note_id, source="note", difficulty=difficulty)
        for item in items
    ]
    return await save_cards(cards, session)


async def generate_from_collection(
    collection_id: str,
    count_per_note: int,
    difficulty: Literal["easy", "medium", "hard"],
    session: AsyncSession,
    force_regenerate: bool = False,
) -> dict:
    """Cards for every note in a collection, skipping notes whose content already has some.

    Notes are processed one at a time (I-1: no asyncio.gather with a shared session).
    Returns {created: int, skipped: int, deck: str}.
    """
    from app.services.flashcard import _CHUNK_CHAR_LIMIT  # noqa: PLC0415

    llm = _get_llm_service()

    collections = CollectionRepo(session)
    collection = await collections.find(collection_id)
    if collection is None:
        raise ValueError(f"Collection {collection_id!r} not found")
    deck_name = collection.name

    created = 0
    skipped = 0
    for note_id in await collections.note_ids(collection_id):
        note = await NoteRepo(session).find(note_id)
        if note is None or not note.content:
            continue

        content_hash = hashlib.sha256(note.content[:500].encode()).hexdigest()[:16]
        if not force_regenerate and await FlashcardRepo(session).deck_has_note_content(
            deck_name, content_hash
        ):
            skipped += 1
            continue

        combined_text = note.content[:_CHUNK_CHAR_LIMIT]

        await session.commit()  # Release read locks to prevent WAL deadlocks during LLM call

        domain, concepts = await _extract_concepts(llm, combined_text, max(count_per_note, 8))
        concepts = concepts[:count_per_note]
        if not concepts:
            continue

        items = await _generate_concept_cards(
            llm, domain, concepts, combined_text, difficulty, note_id, count_per_note
        )
        now = datetime.now(UTC)
        cards = [
            card_from_item(
                now,
                item,
                source="note",
                deck=deck_name,
                source_content_hash=content_hash,
                note_id=note_id,
                difficulty=difficulty,
            )
            for item in items
        ]
        await add_cards(cards, session)
        await session.commit()
        created += len(cards)

    return {"created": created, "skipped": skipped, "deck": deck_name}


async def _pair_cards(
    llm: Any, document_id: str, name_a: str, name_b: str, relation: str, count: int
) -> list[FlashcardModel]:
    """Cards on how two entities relate, from the passages that mention both."""
    from app.services.flashcard import _CHUNK_CHAR_LIMIT  # noqa: PLC0415
    from app.services.retriever import get_retriever  # noqa: PLC0415

    scored_chunks = await get_retriever().retrieve(
        query=f"{name_a} {name_b}", document_ids=[document_id], k=5
    )
    if not scored_chunks:
        return []
    passage = "\n\n".join(c.text for c in scored_chunks)[:_CHUNK_CHAR_LIMIT]

    raw = await llm.generate(
        GRAPH_FLASHCARD_USER_TMPL.format(
            name_a=name_a, name_b=name_b, relation_label=relation, context=passage, count=count
        ),
        system=GRAPH_FLASHCARD_SYSTEM,
        model=_generation_model(),
        stream=False,
    )

    now = datetime.now(UTC)
    cards: list[FlashcardModel] = []
    for item in _parse_llm_response(raw, document_id, expect="array"):
        if not isinstance(item, dict):
            continue
        question = item_text(item, "question")
        answer = item_text(item, "answer")
        excerpt = item_text(item, "source_excerpt")
        verdict = card_rejection(question, answer, excerpt, passage)
        if verdict:
            logger.info("flashcard: dropped low-quality card (%s): %r", verdict[1], question[:80])
            continue
        cards.append(
            new_card(
                now,
                document_id=document_id,
                chunk_id=scored_chunks[0].chunk_id,
                source="graph",
                deck="graph",
                question=question,
                answer=answer,
                source_excerpt=excerpt,
                grounding=grounding_state(excerpt, passage),
                source_chunk_ids=[c.chunk_id for c in scored_chunks],
            )
        )
    return cards


async def generate_from_graph(
    document_id: str,
    k: int,
    session: AsyncSession,
    cards_per_pair: int = 1,
) -> list[FlashcardModel]:
    """Relationship cards for the document's top-k co-occurring entity pairs.

    Empty when the graph has none; an unreachable LLM raises, any other failed pair is skipped.
    """
    from app.services.graph import get_graph_service  # noqa: PLC0415

    llm = _get_llm_service()
    co_occurring = await get_graph_service().get_co_occurring_pairs_for_document(
        document_id, limit=k
    )
    # The prompt shows names, not ids: given one name twice, the model invents a relationship.
    pairs = [
        (name_a, name_b)
        for name_a, name_b, _weight in co_occurring
        if name_a.strip().casefold() != name_b.strip().casefold()
    ]
    if not pairs:
        logger.info("generate_from_graph: no entity pairs found for doc=%s", document_id)
        return []

    semaphore = asyncio.Semaphore(_GRAPH_LLM_CONCURRENCY)

    async def _bounded(name_a: str, name_b: str) -> list[FlashcardModel]:
        async with semaphore:
            return await _pair_cards(llm, document_id, name_a, name_b, "co-occurs", cards_per_pair)

    await session.commit()  # Release read locks to prevent WAL deadlocks
    results = await asyncio.gather(*[_bounded(a, b) for a, b in pairs], return_exceptions=True)

    cards: list[FlashcardModel] = []
    for result in results:
        if isinstance(result, (LLMServiceUnavailableError, LLMAPIConnectionError)):
            raise result
        if isinstance(result, BaseException):
            logger.warning("generate_from_graph: error for a pair: %s", result)
            continue
        cards.extend(result)

    await save_cards(cards, session)
    if cards:
        logger.info("generate_from_graph: created %d cards for doc=%s", len(cards), document_id)
    return cards
