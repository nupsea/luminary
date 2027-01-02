"""Cards from a document: choose a passage, write from it, move on when it is spent."""

from __future__ import annotations

import dataclasses
import logging
from collections.abc import AsyncIterator, Callable, Sequence
from datetime import UTC, datetime
from typing import Any, Literal

from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.models import ChunkModel, DocumentModel, FlashcardModel
from app.repos.document_repo import DocumentRepo
from app.services import llm_output_stats
from app.services.flashcard_dedup import DuplicateFilter, _encode_card_texts
from app.services.flashcard_grounding import home_chunk
from app.services.flashcard_parsers import (
    REJECT_NOT_A_QUESTION,
    REJECT_UNGROUNDED,
    _parse_llm_response,
    card_field,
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
    card_from_item,
    item_text,
    save_cards,
)
from app.services.flashcard_prompts import (
    _BOOK_CONTENT_GUIDELINE,
    _DIFFICULTY_GUIDELINES,
    DEPTH_TO_BLOOM,
    FLASHCARD_UNITS_SYSTEM,
    _build_genre_system_prompt,
    _infer_genre,
    bloom_from,
    flashcard_units_user_tmpl,
    flashcard_user_tmpl,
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
from app.telemetry import trace_chain
from app.types import MEDIA_FORMATS, DocumentProfile

logger = logging.getLogger(__name__)

Difficulty = Literal["easy", "medium", "hard"]
SectionContext = dict[str, tuple[str, str | None]]

_MIN_CONTENT_CHARS = 80
_FALLBACK_PASSAGES = 2


def _content_chunks(chunks: Sequence[ChunkModel]) -> list[ChunkModel]:
    from app.services.flashcard import _classify_chunk  # noqa: PLC0415

    return [
        c
        for c in chunks
        if len(c.text.strip()) >= _MIN_CONTENT_CHARS and _classify_chunk(c.text) != "transition"
    ]


def _forward_sweep(all_chunks: list[ChunkModel], already_used: set[str]) -> list[ChunkModel]:
    """Unused chunks in reading order from the last used one, then those before it."""
    rest = [c for c in all_chunks if c.id not in already_used]
    used_indices = [
        c.chunk_index for c in all_chunks if c.id in already_used and c.chunk_index is not None
    ]
    if not used_indices:
        return rest
    last_used = max(used_indices)
    indexed = [c for c in rest if c.chunk_index is not None]
    return [c for c in indexed if c.chunk_index > last_used] + [
        c for c in indexed if c.chunk_index <= last_used
    ]


def _passage_not_yet_used(
    all_chunks: list[ChunkModel],
    preferred: list[ChunkModel],
    already_used: set[str],
) -> list[ChunkModel]:
    """The chunks a regeneration reads: the ones the current deck was not written from.

    The classifier's choice first, then the rest of the document in reading order, so
    successive regenerations sweep forward instead of re-reading the opening. When every chunk
    has been used, *preferred* is returned unchanged and the near-duplicate filter stops repeats.
    """
    fresh = [c for c in preferred if c.id not in already_used]
    if fresh:
        return fresh
    if all(c.id in already_used for c in all_chunks):
        return preferred

    sweep = _forward_sweep(all_chunks, already_used)
    candidates = _content_chunks(sweep) or sweep

    budget = sum(len(c.text) for c in preferred)
    # A narrow preferred set would leave the replacement too little room to find facts.
    if len(preferred) < 2 and budget < 1500:
        budget = 2000

    capped: list[ChunkModel] = []
    size = 0
    for chunk in candidates:
        if capped and size + len(chunk.text) > budget:
            break
        capped.append(chunk)
        size += len(chunk.text)
    return capped


def _passage_text(chunks: Sequence[ChunkModel], passage_chunk_ids: list[str]) -> str:
    by_id = {c.id: c.text or "" for c in chunks}
    return bare_passage([by_id[cid] for cid in passage_chunk_ids if cid in by_id])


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


@dataclasses.dataclass
class _Passage:
    """What a batch is written from, and what its cards are filed under."""

    text: str
    names_text: str
    first_chunk_id: str | None
    chunks: list[ChunkModel] = dataclasses.field(default_factory=list)
    # Empty for a reader's selection, which the library cannot rebuild; NULL would mean unrecorded.
    chunk_ids: list[str] = dataclasses.field(default_factory=list)
    classification: str | None = None
    heading: str | None = None


def _passage_from(
    chunks: list[ChunkModel], section_ctx: SectionContext, classification: str | None
) -> _Passage | None:
    from app.services.flashcard import (  # noqa: PLC0415
        _build_enriched_text,
        _build_text,
        _resolve_section_heading,
    )

    if section_ctx:
        text, first_chunk_id, chunk_ids = _build_enriched_text(chunks, section_ctx)
    else:
        text, first_chunk_id, chunk_ids = _build_text(chunks)
    if not text:
        return None
    return _Passage(
        text=text,
        names_text=_passage_text(chunks, chunk_ids),
        first_chunk_id=first_chunk_id,
        chunks=chunks,
        chunk_ids=chunk_ids,
        classification=classification,
        heading=_resolve_section_heading(chunks[0], section_ctx),
    )


def _eligible_chunks(
    chunks: list[ChunkModel], count: int, exclude_chunk_ids: set[str] | None, genre: str
) -> tuple[list[ChunkModel], str | None]:
    """The chunks worth asking about, and the classifier's label for the first of them."""
    from app.services.flashcard import _filter_chunks_by_classification  # noqa: PLC0415

    classification: str | None = None
    classified = _filter_chunks_by_classification(chunks)
    if classified:
        eligible = [c for c, _ in classified]
        classification = classified[0][1]
        logger.info(
            "flashcard.generate: %d/%d chunks eligible after classification (genre=%s)",
            len(eligible),
            len(chunks),
            genre,
        )
        # Too few concept chunks starve the writer into repeats, so content chunks top them up.
        if len(eligible) < min(count, 5):
            chosen = {c.id for c in eligible}
            spare = _content_chunks([c for c in chunks if c.id not in chosen])
            eligible = eligible + spare[: (max(3, count) - len(eligible)) * 2]
    else:
        eligible = chunks
        logger.info(
            "flashcard.generate: no concept/definition chunks found, using all %d chunks",
            len(chunks),
        )

    if exclude_chunk_ids:
        swapped = _passage_not_yet_used(chunks, eligible, exclude_chunk_ids)
        if swapped and swapped[0].id != eligible[0].id:
            # The label described the classifier's pick, which these cards are not written from.
            classification = None
        eligible = swapped
    return eligible, classification


async def _extra_instructions(document_id: str, profile: DocumentProfile, passage: _Passage) -> str:
    from app.services.flashcard import _get_entity_names_for_document  # noqa: PLC0415

    extra = ""
    if profile.is_narrative_prose:
        extra = _BOOK_CONTENT_GUIDELINE
        names = await _get_entity_names_for_document(
            document_id, types=["PERSON", "PLACE"], limit=5
        )
        if names:
            extra += (
                f"Key characters and places in this work: {', '.join(names)}. "
                "Reference these names directly in questions when relevant.\n"
            )
    # A reader's selection has no chunks, so it adds no code of its own.
    code_chunks = [c for c in passage.chunks if c.has_code] if profile.is_technical else []
    if code_chunks:
        code_excerpts = "\n\n".join(c.text[:1000] for c in code_chunks[:3])
        extra += (
            f"Code blocks from the document:\n{code_excerpts}\n"
            "Include code examples in questions where appropriate.\n"
        )
    return extra


def _embedder_or_none() -> Any:
    from app.services.embedder import get_embedding_service  # noqa: PLC0415

    try:
        return get_embedding_service()
    except Exception:
        logger.warning(
            "Embedding dedup: failed to get embedding service; skipping dedup", exc_info=True
        )
        return None


@dataclasses.dataclass
class _DocumentWriter:
    """Writes one request's cards, a batch at a time, from whichever passage it is on."""

    llm: Any
    model: str | None
    document_id: str
    kind: str
    difficulty: Difficulty
    system_prompt: str
    extra_instructions: str
    passage: _Passage
    embedder: Any
    duplicates: DuplicateFilter
    notes: _NoteWriter | None = None
    asked_units: set[str] = dataclasses.field(default_factory=set)

    async def batch(self, want: int, avoid: list[str]) -> list[dict]:
        cards = await _screen_factuality(await self._write(want, avoid), self.passage.text)
        if not cards:
            return []
        return self.duplicates.keep(cards, await self._vectors(cards))

    async def _write(self, want: int, avoid: list[str]) -> list[dict]:
        passage = self.passage
        if self.notes is not None:
            # Already through every card gate the chapter writer runs.
            return await self.notes.take(
                want, passage.chunks, passage.chunk_ids, passage.classification
            )
        model = self.model or _generation_model()
        if self.kind == "units":
            parsed = await _unit_cards(
                self.llm,
                passage.text,
                want,
                self.asked_units,
                model,
                self.document_id,
                passage.names_text,
            )
        else:
            prompt = flashcard_user_tmpl().format(
                count=want,
                difficulty=self.difficulty,
                difficulty_guidelines=_DIFFICULTY_GUIDELINES.get(self.difficulty, ""),
                extra_instructions=self.extra_instructions,
                text=passage.text,
            ) + _avoid_suffix(avoid)
            raw = await self.llm.generate(
                prompt,
                system=self.system_prompt,
                model=model,
                stream=False,
                response_format={"type": "json_object"},
            )
            parsed = _parse_llm_response(raw, self.document_id, expect="object")
        return _gate_cards(parsed, source_text=passage.text)

    async def _vectors(self, cards: list[dict]) -> tuple[Any, Any] | None:
        if self.embedder is None:
            return None
        try:
            return await _encode_card_texts(self.embedder, cards)
        except Exception:
            logger.warning(
                "Embedding dedup: candidate encode failed; skipping dedup", exc_info=True
            )
            return None

    async def write(
        self,
        count: int,
        chunks: list[ChunkModel],
        section_ctx: SectionContext,
        exclude_chunk_ids: set[str],
    ) -> list[dict]:
        """Up to *count* cards, reading on through *chunks* when a passage gives too few."""
        cards = await _collect_with_backfill(count, self.batch)
        tried = set(self.passage.chunk_ids)
        for _ in range(_FALLBACK_PASSAGES):
            if not self._reads_on(cards, count) or not self._advance(
                chunks, section_ctx, exclude_chunk_ids, tried
            ):
                break
            tried.update(self.passage.chunk_ids)
            cards += await _collect_with_backfill(count - len(cards), self.batch)
        return cards

    def _reads_on(self, cards: list[dict], count: int) -> bool:
        # The notes writer keeps about one note in four, so one passage often falls short.
        return not cards or (self.kind == "notes" and len(cards) < count)

    def _advance(
        self,
        chunks: list[ChunkModel],
        section_ctx: SectionContext,
        exclude_chunk_ids: set[str],
        tried: set[str],
    ) -> bool:
        """Move on to unread chunks; False when none are left."""
        unread = _passage_not_yet_used(chunks, chunks, exclude_chunk_ids | tried)
        if {c.id for c in unread} <= tried:
            return False
        following = _passage_from(unread, section_ctx, None)
        if following is None or following.text == self.passage.text:
            return False
        self.passage = following
        logger.info(
            "flashcard.generate: retrying with fallback passage (%d chunks, %d chars)",
            len(following.chunks),
            len(following.text),
        )
        return True

    def card(self, now: datetime, item: dict, section_ctx: SectionContext) -> FlashcardModel:
        from app.services.flashcard import _resolve_section_heading  # noqa: PLC0415

        passage = self.passage
        excerpt = item_text(item, "source_excerpt")
        bloom_level, difficulty = _card_level(self.kind, item, self.difficulty)
        # A notes card names its own window, which an earlier passage may have held.
        own_chunks = item.get("own_chunks")
        chunks = own_chunks or passage.chunks
        chunk_ids = (
            [c.id for c in own_chunks]
            if own_chunks
            else _card_chunk_ids(passage.chunks, passage.chunk_ids, excerpt)
        )
        home = home_chunk(chunks, chunk_ids, excerpt)
        return card_from_item(
            now,
            item,
            document_id=self.document_id,
            chunk_id=home.id if home else passage.first_chunk_id,
            difficulty=difficulty,
            chunk_classification=item.get("chunk_classification", passage.classification),
            bloom_level=bloom_level,
            section_heading=(
                _resolve_section_heading(home, section_ctx) if home else passage.heading
            ),
            source_chunk_ids=chunk_ids,
        )


async def _document_genre(doc: DocumentModel, session: AsyncSession) -> str:
    # Speaker turns tell a meeting from a talk, and only a recording has them.
    has_speakers = (
        await DocumentRepo(session).has_speaker_turns(doc.id)
        if doc.format in MEDIA_FORMATS
        else None
    )
    return _infer_genre(doc, has_speakers=has_speakers)


async def _note_writer(
    llm: Any,
    model: str | None,
    embedder: Any,
    document_id: str,
    genre: str,
    section_ctx: SectionContext,
    session: AsyncSession,
) -> _NoteWriter:
    from app.services.chapter_cards import book_for  # noqa: PLC0415
    from app.services.flashcard import _resolve_section_heading  # noqa: PLC0415

    return _NoteWriter(
        llm,
        model or _generation_model(),
        embedder.encode,
        # book_for cannot tell whether a recording has speakers; *genre* already has.
        dataclasses.replace(await book_for(document_id, session), genre=genre),
        document_id,
        lambda chunk: _resolve_section_heading(chunk, section_ctx) or "",
    )


async def generate(
    document_id: str,
    scope: Literal["full", "section"],
    section_heading: str | None,
    count: int,
    session: AsyncSession,
    difficulty: Difficulty = "medium",
    context: str | None = None,
    model: str | None = None,
    exclude_chunk_ids: set[str] | None = None,
    section_id: str | None = None,
) -> list[FlashcardModel]:
    """Write up to *count* cards from a document and store them.

    *context* is a reader's selection: the cards come from it alone, not from the chunks.
    *exclude_chunk_ids* names the chunks an existing deck was written from, so a regeneration
    reads new material. Listing the old questions in the prompt instead is what I-28 forbids.
    """
    from app.services.flashcard import (  # noqa: PLC0415
        _CHUNK_CHAR_LIMIT,
        _fetch_chunks,
        _fetch_existing_embeddings,
        _get_section_context_for_chunks,
    )

    llm = _get_llm_service()
    # Before any generation: an unknown document would spend the model's time first (#282).
    doc = await DocumentRepo(session).get_or_404(document_id)
    genre = await _document_genre(doc, session)

    selection = (context or "").strip()[:_CHUNK_CHAR_LIMIT]
    chunks: list[ChunkModel] = []
    section_ctx: SectionContext = {}
    passage: _Passage | None
    if selection:
        passage = _Passage(
            text=selection,
            names_text=selection,
            first_chunk_id=await DocumentRepo(session).first_chunk_id(document_id),
        )
    else:
        chunks = await _fetch_chunks(document_id, scope, section_heading, session, section_id)
        if not chunks:
            return []
        section_ctx = await _get_section_context_for_chunks(chunks, session)
        eligible, classification = _eligible_chunks(chunks, count, exclude_chunk_ids, genre)
        passage = _passage_from(eligible, section_ctx, classification)
    if passage is None:
        return []

    extra_instructions = await _extra_instructions(document_id, DocumentProfile.of(doc), passage)
    _questions, deck_q = await _fetch_existing_embeddings(
        "default", session, document_id=document_id
    )
    embedder = _embedder_or_none()
    kind = _writer_for(get_settings().FLASHCARD_WRITER, bool(selection), embedder)
    writer = _DocumentWriter(
        llm=llm,
        model=model,
        document_id=document_id,
        kind=kind,
        difficulty=difficulty,
        system_prompt=_build_genre_system_prompt(genre),
        extra_instructions=extra_instructions,
        passage=passage,
        embedder=embedder,
        duplicates=DuplicateFilter(deck_q, "flashcard.generate"),
    )
    if kind == "notes":
        writer.notes = await _note_writer(
            llm, model, embedder, document_id, genre, section_ctx, session
        )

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
            items = await writer.write(count, chunks, section_ctx, exclude_chunk_ids or set())
            span.set_attribute("flashcard.generated_count", len(items))
    finally:
        if writer.notes is not None:
            await writer.notes.aclose()

    if not items:
        logger.warning(
            "flashcard.generate: 0 usable cards (model=%s)",
            model or _generation_model() or "default",
        )

    now = datetime.now(UTC)
    cards = [writer.card(now, item, section_ctx) for item in items]

    deduped = writer.duplicates.dropped
    if deduped:
        llm_output_stats.record_items_deduped(deduped)
        logger.info(
            "flashcard.generate: %d of %d candidates removed as near-duplicates of cards "
            "this document already has, or of each other",
            deduped,
            len(items) + deduped,
        )
    return await save_cards(cards, session)
