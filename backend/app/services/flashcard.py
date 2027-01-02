"""Flashcard generation service — LLM-based QA flashcard generation."""

import asyncio
import logging
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal

from sqlalchemy.ext.asyncio import AsyncSession

from app.exceptions import NotFound
from app.models import (
    ChunkModel,
    FlashcardModel,
)
from app.repos.collection_repo import CollectionRepo
from app.repos.document_repo import DocumentRepo
from app.repos.flashcard_repo import FlashcardRepo
from app.services import flashcard_document, flashcard_generators
from app.services.flashcard_parsers import (
    _CLOZE_BLANK_RE,
    GROUNDING_UNVERIFIABLE,
    _build_cloze_question,
    _parse_cloze_llm_response,
    _parse_cloze_text,
    _parse_concept_extract,
    _parse_gap_flashcard,
    _parse_llm_response,
)
from app.services.flashcard_pipeline import _generation_model, add_cards, new_card
from app.services.flashcard_prompts import (
    _BOOK_CONTENT_GUIDELINE,
    _DIFFICULTY_GUIDELINES,
    CLOZE_SYSTEM,
    CLOZE_USER_TMPL,
    FLASHCARD_SYSTEM,
    GAP_FLASHCARD_SYSTEM,
    GAP_FLASHCARD_USER_TMPL,
    GRAPH_FLASHCARD_SYSTEM,
    GRAPH_FLASHCARD_USER_TMPL,
    NOTES_CARD_FROM_CONCEPTS_SYSTEM,
    NOTES_CARD_FROM_CONCEPTS_TMPL,
    NOTES_CONCEPT_EXTRACT_TMPL,
    TECH_FLASHCARD_SYSTEM,
    TECH_FLASHCARD_USER_TMPL,
    _build_genre_system_prompt,
    _infer_genre,
    flashcard_user_tmpl,
    notes_concept_extract_system,
)
from app.services.flashcard_search import (
    FlashcardSearchService,
    _sanitize_fts5_query,
)
from app.services.llm import (
    LLMAPIConnectionError,
    LLMServiceUnavailableError,
    get_llm_service,
)

# Re-exported for back-compat (tests + routers import these here).
__all__ = [
    "CLOZE_SYSTEM",
    "CLOZE_USER_TMPL",
    "FLASHCARD_SYSTEM",
    "GAP_FLASHCARD_SYSTEM",
    "GAP_FLASHCARD_USER_TMPL",
    "GRAPH_FLASHCARD_SYSTEM",
    "GRAPH_FLASHCARD_USER_TMPL",
    "NOTES_CARD_FROM_CONCEPTS_SYSTEM",
    "NOTES_CARD_FROM_CONCEPTS_TMPL",
    "NOTES_CONCEPT_EXTRACT_TMPL",
    "TECH_FLASHCARD_SYSTEM",
    "TECH_FLASHCARD_USER_TMPL",
    "_BOOK_CONTENT_GUIDELINE",
    "_CLOZE_BLANK_RE",
    "_DIFFICULTY_GUIDELINES",
    "FlashcardSearchService",
    "FlashcardService",
    "_build_cloze_question",
    "_build_genre_system_prompt",
    "_infer_genre",
    "_parse_cloze_llm_response",
    "_parse_cloze_text",
    "_parse_concept_extract",
    "_parse_gap_flashcard",
    "_parse_llm_response",
    "_sanitize_fts5_query",
    "flashcard_user_tmpl",
    "get_flashcard_service",
    "notes_concept_extract_system",
]

logger = logging.getLogger(__name__)


# Keep well within mistral's 8K-token context (~4 chars/token, reserve ~2K for prompt+response)
_CHUNK_CHAR_LIMIT = 10_000


async def _get_section_context_for_chunks(
    chunks: list[ChunkModel],
    session: AsyncSession,
) -> dict[str, tuple[str, str | None]]:
    """Return a map of section_id -> (section_heading, parent_heading).

    Used to enrich prompt text with section/chapter context.
    """
    section_ids = list({c.section_id for c in chunks if c.section_id})
    if not section_ids:
        return {}

    repo = DocumentRepo(session)
    sections = await repo.sections_by_id(section_ids)

    # Resolve parent headings (one level up = chapter)
    parent_ids = [s.parent_section_id for s in sections.values() if s.parent_section_id]
    parents = await repo.sections_by_id(parent_ids)

    context_map: dict[str, tuple[str, str | None]] = {}
    for sid, sec in sections.items():
        parent_heading = (
            parents[sec.parent_section_id].heading
            if sec.parent_section_id and sec.parent_section_id in parents
            else None
        )
        context_map[sid] = (sec.heading, parent_heading)
    return context_map


async def _get_entity_names_for_document(
    document_id: str,
    types: list[str] | None = None,
    limit: int = 5,
) -> list[str]:
    """Top entity names for a document, filtered by type.

    Returns up to *limit* names. Non-fatal: returns [] on error.
    """
    try:
        from app.services.graph import get_graph_service  # noqa: PLC0415

        graph_svc = get_graph_service()
        by_type = await graph_svc.get_entities_by_type_for_document(document_id)
        names: list[str] = []
        target_types = types or ["PERSON", "PLACE"]
        for t in target_types:
            names.extend(by_type.get(t, []))
        # Deduplicate while preserving order, take top N
        seen: set[str] = set()
        unique: list[str] = []
        for n in names:
            if n not in seen:
                seen.add(n)
                unique.append(n)
        return unique[:limit]
    except Exception:
        logger.debug(
            "Entity lookup failed for %s; skipping enrichment",
            document_id,
            exc_info=True,
        )
        return []


def _build_enriched_text(
    chunks: list[ChunkModel],
    section_ctx: dict[str, tuple[str, str | None]],
) -> tuple[str, str, list[str]]:
    """Build combined text with section heading prefixes for context.

    Returns (enriched_text, first_chunk_id, used_chunk_ids). The third element is
    the card's passage; this loop stops at `_CHUNK_CHAR_LIMIT`, so it is a prefix
    of *chunks* and not all of them.
    """
    if not chunks:
        return "", "", []

    parts: list[str] = []
    used: list[str] = []
    total = 0
    for c in chunks:
        if total >= _CHUNK_CHAR_LIMIT:
            break
        prefix = ""
        if c.section_id and c.section_id in section_ctx:
            heading, parent = section_ctx[c.section_id]
            prefix = f"[{parent} > {heading}]\n" if parent else f"[{heading}]\n"
        part = prefix + c.text
        parts.append(part)
        used.append(c.id)
        total += len(part)

    return "\n\n".join(parts), chunks[0].id, used


def _resolve_section_heading(
    chunk: ChunkModel,
    section_ctx: dict[str, tuple[str, str | None]],
) -> str | None:
    """Build a display-friendly section heading for a card from its chunk's section context."""
    if not chunk.section_id or chunk.section_id not in section_ctx:
        return None
    heading, parent = section_ctx[chunk.section_id]
    if parent:
        return f"{parent} - {heading}"
    return heading


# Marks of a bibliography entry. Three in one chunk decide it, bracketed on the dev library's
# 47k chunks: at 3 or more, all 449 unheaded chunks were reference lists or endnotes (two open
# with a few lines of prose); at 2, prose such as DDIA's "Asynchronous message passing ..." appears.
_REFERENCE_MARK = re.compile(
    r"^\s*\[\d{1,3}\]\s+\S|\bIn\s+(?:Proceedings|Advances\s+in)\b"
    r"|\bpages?\s+\d+\s*[–-]\s*\d+|\bpp\.\s*\d+|\d+\s*\(\d+\)\s*:\s*\d+|\barXiv\b"
    r"|,\s+(?:19|20)\d\d[a-z]?\.",
    re.M,
)
_REFERENCE_MARKS_PER_CHUNK = 3
_REFERENCE_HEADING = re.compile(
    r"^\W*(?:\d+(?:\.\d+)*\.?\s*)?(?:references|bibliography|works cited|literature cited)\b",
    re.I,
)


def _is_reference_chunk(text: str, heading: str | None) -> bool:
    """A bibliography chunk: under a references heading, or dense with entry marks.

    Both are needed: a paper's reference list is often parsed under its last heading
    ("Conclusion"), and a references section split mid-entry can carry no marks at all.
    """
    if heading and _REFERENCE_HEADING.search(heading):
        return True
    return len(_REFERENCE_MARK.findall(text)) >= _REFERENCE_MARKS_PER_CHUNK


async def _drop_reference_lists(
    chunks: list[ChunkModel], session: AsyncSession
) -> list[ChunkModel]:
    """Chunks that are not bibliography, or all of them when nothing else is left."""
    from app.repos.study_repo import StudyRepo  # noqa: PLC0415

    headings = await StudyRepo(session).chunk_section_headings([c.id for c in chunks])
    kept = [c for c in chunks if not _is_reference_chunk(c.text, headings.get(c.id))]
    return kept or chunks


async def _fetch_chunks(
    document_id: str,
    scope: Literal["full", "section"],
    section_heading: str | None,
    session: AsyncSession,
    section_id: str | None = None,
) -> list[ChunkModel]:
    """Return ordered chunks for the document, filtered by section when scope='section'.

    A whole-document read leaves out front matter, back matter and reference lists: a card
    asking who sent in typo reports or where a cited paper appeared tests nothing the
    document teaches. A section the reader chose is read as is.
    """
    if scope == "section":
        return await _fetch_section_chunks(document_id, section_id, section_heading, session)
    chunks = await _fetch_document_chunks(document_id, session)
    return await _drop_reference_lists(chunks, session)


async def _fetch_section_chunks(
    document_id: str, section_id: str | None, section_heading: str | None, session: AsyncSession
) -> list[ChunkModel]:
    """The chosen section's chunks; a section that cannot be found is an error (I-70)."""
    repo = DocumentRepo(session)
    section = None
    if section_id:
        section = await repo.section(section_id)
    elif section_heading:
        section = await repo.first_section_headed(document_id, section_heading)
    if section is None or section.document_id != document_id:
        raise NotFound(
            f"No section {section_id or section_heading!r} in document {document_id}",
            section_id=section_id,
            section_heading=section_heading,
        )
    return list(await repo.chunks_in_section(section.id, document_id))


async def _fetch_document_chunks(document_id: str, session: AsyncSession) -> list[ChunkModel]:
    repo = DocumentRepo(session)
    all_chunks = list(await repo.chunks_for_document(document_id))

    from app.services.chapters import document_extents, matter_section_ids  # noqa: PLC0415

    skip = matter_section_ids(await document_extents(document_id, session))
    kept = [c for c in all_chunks if c.section_id not in skip]
    return kept or all_chunks


def _build_text(chunks: list[ChunkModel]) -> tuple[str, str, list[str]]:
    """Build combined text from chunks.

    If the total text exceeds _CHUNK_CHAR_LIMIT, it samples chunks from the
    beginning, middle, and end to provide better coverage of the entire document.

    Returns (combined_text, first_chunk_id, used_chunk_ids). The third element is
    what makes a card's passage recoverable later, and it is the *sampled* subset
    rather than every chunk of the scope: over the limit this function drops the
    text between its three windows, so recording the full list would name text the
    model was never shown. `first_chunk_id` is NOT that passage -- it is the first
    chunk of the scope, and mistaking it for the card's source is what made a
    retrospective factuality measurement read 0.3333 (the judge was shown a passage
    without the card's own quote in it 56 times out of 60).
    """
    if not chunks:
        return "", "", []

    total_chars = sum(len(c.text) for c in chunks)
    if total_chars <= _CHUNK_CHAR_LIMIT:
        return "\n\n".join(c.text for c in chunks), chunks[0].id, [c.id for c in chunks]

    # Sampling strategy:
    # 1. Take first 25% of the limit from the beginning
    # 2. Take 50% from the middle
    # Windows spread across the whole document, not three contiguous runs.
    #
    # Measured on `the_odyssey`: begin/middle/end gave a prompt of 9,345 chars --
    # 1.3% of the book -- spanning 3 of its 24 sections, and every card generated
    # from it came from those three places. Ten cards requested from one corner of
    # a book are ten cards about that corner: three of ten were the same fact
    # about Penelope's weaving, reworded.
    #
    # Same budget, same single call, more of the document. A window is aligned to
    # a section when the chunks carry one, so a window is a passage rather than an
    # arbitrary cut.
    windows = _sample_windows(chunks, _CHUNK_CHAR_LIMIT)
    used = [c.id for window in windows for c in window]
    combined = "\n\n[...]\n\n".join("\n\n".join(c.text for c in window) for window in windows)
    # dict.fromkeys rather than set(): the order is the reading order of the
    # passage, and rebuilding it out of order breaks any quote spanning a seam.
    return combined, chunks[0].id, list(dict.fromkeys(used))


# How many places in the document one generation draws from. Six against the
# previous three: a card asks for one fact, so N cards want at least a few
# distinct passages, and the budget divided much further stops being a passage --
# 10,000 chars across 6 windows is ~1,600 each, about a scene.
_SAMPLE_WINDOWS = 6


def _sample_windows(chunks: list[ChunkModel], budget: int) -> list[list[ChunkModel]]:
    """Contiguous runs of chunks taken from evenly spaced points in the document.

    Prefers to start each window at a section boundary, so a window reads as a
    passage rather than as a cut. Falls back to even spacing by index when the
    chunks carry no sections.
    """
    if not chunks:
        return []
    per_window = max(1, budget // _SAMPLE_WINDOWS)

    starts: list[int] = []
    seen_sections: set[str] = set()
    for i, chunk in enumerate(chunks):
        if chunk.section_id and chunk.section_id not in seen_sections:
            seen_sections.add(chunk.section_id)
            starts.append(i)
    if len(starts) < _SAMPLE_WINDOWS:
        # Too few sections to spread across: fall back to even index spacing.
        step = max(1, len(chunks) // _SAMPLE_WINDOWS)
        starts = list(range(0, len(chunks), step))
    if len(starts) > _SAMPLE_WINDOWS:
        # Spread the picks across the whole list rather than taking the first N,
        # which would be the same front-of-the-book bias in a new shape.
        stride = len(starts) / _SAMPLE_WINDOWS
        starts = [starts[int(i * stride)] for i in range(_SAMPLE_WINDOWS)]

    windows: list[list[ChunkModel]] = []
    for begin in starts[:-1]:
        window: list[ChunkModel] = []
        size = 0
        for chunk in chunks[begin:]:
            if window and size + len(chunk.text) > per_window:
                break
            window.append(chunk)
            size += len(chunk.text)
        if window:
            windows.append(window)

    # The last window is taken backwards from the end, so the close of the
    # document is always in the prompt. Spacing the starts evenly does not
    # guarantee that -- the final start landed one window short of the end and
    # the last chapters were never sampled, which the previous begin/middle/end
    # sampler did get right.
    tail: list[ChunkModel] = []
    size = 0
    for chunk in reversed(chunks):
        if tail and size + len(chunk.text) > per_window:
            break
        tail.append(chunk)
        size += len(chunk.text)
    tail.reverse()
    if tail and (not windows or tail[0].id != windows[-1][0].id):
        windows.append(tail)
    return windows


# Chunk classifier helpers

_ANALOGY_PATTERNS = re.compile(
    r"\b(like a|similar to|imagine|think of it as|is like|just as|as if|as though"
    r"|analogous to|metaphor|by analogy)\b",
    re.IGNORECASE,
)
_EXAMPLE_PATTERNS = re.compile(
    r"\b(for example|for instance|e\.g\.|consider this|such as|to illustrate"
    r"|as an example|as a case)\b",
    re.IGNORECASE,
)
_DEFINITION_PATTERNS = re.compile(
    r"(is defined as|refers to|means that|is the process of|is a term|"
    r"can be defined|:\s*a\s+\w|:\s*the\s+\w)",
    re.IGNORECASE,
)
_CONCEPT_PATTERNS = re.compile(
    r"\b(therefore|as a result|the key idea|the principle|this means|the reason"
    r"|this enables|this causes|the mechanism|the implication|the effect|"
    r"crucially|fundamentally|essentially)\b",
    re.IGNORECASE,
)
_TRANSITION_PATTERNS = re.compile(
    r"\b(in the next|in the following|as we saw|moving on|in summary|"
    r"to recap|we have seen|in this chapter)\b",
    re.IGNORECASE,
)

_CHUNK_CLASSIFICATION_LABELS = frozenset(
    {"concept", "definition", "example", "analogy", "narrative", "transition"}
)
_ELIGIBLE_LABELS = frozenset({"concept", "definition"})


def _classify_chunk(text: str) -> str:
    """Classify a chunk of text into one of six categories.

    Rules applied in order -- first match wins:
      definition > concept > analogy > example > transition > narrative
    """
    if _DEFINITION_PATTERNS.search(text):
        return "definition"
    if _CONCEPT_PATTERNS.search(text):
        return "concept"
    if _ANALOGY_PATTERNS.search(text):
        return "analogy"
    if _EXAMPLE_PATTERNS.search(text):
        return "example"
    if len(text.strip()) < 80 or _TRANSITION_PATTERNS.search(text):
        return "transition"
    return "narrative"


def _filter_chunks_by_classification(
    chunks: list[ChunkModel],
) -> list[tuple[ChunkModel, str]]:
    """Return (chunk, label) pairs for chunks eligible for flashcard generation.

    Eligible: concept or definition chunks, plus any immediately adjacent
    example/analogy chunk that elaborates a concept/definition chunk.
    """
    if not chunks:
        return []

    labels = [_classify_chunk(c.text) for c in chunks]
    eligible_indices: set[int] = set()

    for i, label in enumerate(labels):
        if label in _ELIGIBLE_LABELS:
            eligible_indices.add(i)
            # Adjacent elaborators
            if i > 0 and labels[i - 1] in ("example", "analogy"):
                eligible_indices.add(i - 1)
            if i < len(chunks) - 1 and labels[i + 1] in ("example", "analogy"):
                eligible_indices.add(i + 1)

    return [(chunks[i], labels[i]) for i in sorted(eligible_indices)]


async def _study_scope_member_ids(document_id: str, session: AsyncSession) -> list[str]:
    """Ids of every document and note sharing a collection with *document_id*.

    A study session draws on a whole collection, so those cards are exactly the
    ones a newly generated question can end up sitting beside.
    """
    return await CollectionRepo(session).co_member_ids(document_id)


async def _fetch_existing_embeddings(
    deck: str,
    session: AsyncSession,
    document_id: str | None = None,
    note_id: str | None = None,
) -> "tuple[list[str], list] | tuple[list, None]":
    """Embed the questions a new card could be a duplicate of, in one batch.

    Deck alone is too narrow: note-derived cards land in a tag-named deck while
    document-derived ones land in "default", so the two never compared even
    though a collection session interleaves them. When *document_id* is given,
    the scope widens to that document and everything sharing a collection with
    it. *note_id* narrows instead: replacing one note's deck compares against
    that note's own cards and nothing else, so a repeat is rejected without a
    card about a different note counting as one.

    Returns (questions, vectors) or ([], None) when nothing to compare against
    or embedding fails.
    """
    import numpy as np  # noqa: PLC0415

    from app.services.embedder import get_embedding_service  # noqa: PLC0415

    member_ids = (
        await _study_scope_member_ids(document_id, session)
        if note_id is None and document_id is not None
        else []
    )
    existing_questions = await FlashcardRepo(session).questions(
        note_id=note_id, document_id=document_id, member_ids=member_ids, deck=deck
    )
    if not existing_questions:
        return [], None

    embedder = get_embedding_service()
    try:
        vecs = await asyncio.to_thread(embedder.encode, existing_questions)
        return existing_questions, np.array(vecs)
    except Exception:
        logger.warning(
            "Embedding dedup: failed to encode existing questions; skipping dedup", exc_info=True
        )
        return [], None


# What "Regenerate" asks for on a document with no deck yet. Same as the
# Generate button's default, so the two produce comparably sized decks.
_DEFAULT_REGENERATE_COUNT = 10


@dataclass
class RegenerateResult:
    """Outcome of a deck replacement, reported rather than inferred.

    `requested` and the length of `cards` differ whenever the quality gate drops
    a card the backfill could not replace, and the user saw that as a deck that
    silently shrank (5 cards asked for, 3 delivered, no explanation). The caller
    states both. `kept_previous` is the honest name for the case where nothing
    survived and the old deck is still there.
    """

    cards: list[FlashcardModel]
    requested: int
    replaced: int
    kept_previous: bool
    sessions_removed: int = 0


@dataclass
class MaterialHeadroom:
    """What a scope still has to be questioned on. See `material_headroom`."""

    total_chunks: int
    used_chunks: int
    unused_chunks: int
    cards: int
    cards_without_sources: int


class FlashcardService(FlashcardSearchService):
    async def generate(
        self,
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
        return await flashcard_document.generate(
            document_id,
            scope,
            section_heading,
            count,
            session,
            difficulty,
            context,
            model,
            exclude_chunk_ids=exclude_chunk_ids,
            section_id=section_id,
        )

    async def material_headroom(
        self,
        session: AsyncSession,
        document_id: str,
        section_id: str | None = None,
    ) -> MaterialHeadroom:
        """How much of this scope's material no card has been written from yet.

        The question the Practice panel asks before offering to write more. Its
        "add more" button used to be offered unconditionally and then explain
        itself with an error, because generation reads one passage and the
        near-duplicate filter silently removes everything it produced from a
        passage the deck already covers (`_passage_not_yet_used`). Asking first
        is the difference between a button that does nothing and a button that
        is not there.

        Used means "named in some card's `source_chunk_ids`", which is the same
        set `regenerate` excludes, so this predicts what generation will do
        rather than approximating it. Cards written before that column existed
        name nothing, so on an old deck this over-states the headroom -- it can
        say there is material left when generation still comes back empty. It
        never under-states it, so it will not hide a button that would have
        worked, and the caller keeps its empty-result message for that case.
        """
        if section_id:
            chunks = await DocumentRepo(session).chunks_in_section(section_id, document_id)
            rows = await FlashcardRepo(session).list_for_section(document_id, section_id)
            decks = [card for card, _sid in rows]
        else:
            # The same reader `generate` uses, so a book's skipped front matter
            # is not counted as material anyone can be questioned on.
            chunks = await _fetch_chunks(document_id, "full", None, session)
            decks = list(
                await FlashcardRepo(session).list_for_document(document_id, newest_first=False)
            )

        used: set[str] = set()
        unattributed = 0
        for card in decks:
            ids = [c for c in (card.source_chunk_ids or []) if isinstance(c, str)]
            if ids:
                used.update(ids)
            else:
                unattributed += 1

        chunk_ids = {c.id for c in chunks}
        return MaterialHeadroom(
            total_chunks=len(chunk_ids),
            used_chunks=len(chunk_ids & used),
            unused_chunks=len(chunk_ids - used),
            cards=len(decks),
            cards_without_sources=unattributed,
        )

    async def regenerate(
        self,
        session: AsyncSession,
        document_id: str | None = None,
        note_id: str | None = None,
        count: int | None = None,
        difficulty: Literal["easy", "medium", "hard"] = "medium",
        model: str | None = None,
        section_id: str | None = None,
        section_heading: str | None = None,
    ) -> "RegenerateResult":
        """Replace one source's deck with cards written from material it has not used.

        The order is the fix. The old deck is read first, so its chunks can be excluded from the
        run. Generation runs while the old cards are still stored, so the near-duplicate filter
        has something to compare against. They are deleted last, and only if new ones exist.

        One source per call, so a failed run costs that source nothing. `section_id` narrows
        every step to one section and leaves the rest of the book's deck alone.
        """
        if bool(document_id) == bool(note_id):
            raise ValueError("regenerate takes exactly one of document_id, note_id")
        if section_id and not document_id:
            raise ValueError("regenerate: section_id needs a document_id")

        previous_ids, used_chunk_ids = await self._deck_to_replace(
            session, document_id, note_id, section_id
        )
        requested = count if count is not None else len(previous_ids)
        requested = max(1, min(requested or _DEFAULT_REGENERATE_COUNT, 50))

        if document_id:
            cards = await self.generate(
                document_id=document_id,
                scope="section" if section_id or section_heading else "full",
                section_heading=section_heading,
                section_id=section_id,
                count=requested,
                session=session,
                difficulty=difficulty,
                model=model,
                exclude_chunk_ids=used_chunk_ids or None,
            )
        else:
            cards = await self.generate_from_notes(
                tag=None,
                note_ids=[note_id or ""],
                count=requested,
                session=session,
                difficulty=difficulty,
                replacing_note_id=note_id,
            )

        source = {"document_id": document_id} if document_id else {"note_id": note_id}
        if not cards:
            logger.warning(
                "flashcard.regenerate: no usable cards; keeping the existing deck",
                extra={**source, "kept": len(previous_ids)},
            )
            return RegenerateResult(cards=[], requested=requested, replaced=0, kept_previous=True)

        sessions_removed = await self._delete_replaced(session, document_id, previous_ids)
        logger.info(
            "flashcard.regenerate: replaced deck",
            extra={
                **source,
                "replaced": len(previous_ids),
                "requested": requested,
                "delivered": len(cards),
                "sessions_removed": sessions_removed,
            },
        )
        return RegenerateResult(
            cards=cards,
            requested=requested,
            replaced=len(previous_ids),
            kept_previous=False,
            sessions_removed=sessions_removed,
        )

    async def _deck_to_replace(
        self,
        session: AsyncSession,
        document_id: str | None,
        note_id: str | None,
        section_id: str | None,
    ) -> tuple[list[str], set[str]]:
        """The ids of the cards being replaced, and the chunks they were written from."""
        repo = FlashcardRepo(session)
        if section_id and document_id:
            # Scoped as GET /flashcards/{id}?section_id= is, so this is the deck the panel shows.
            rows = await repo.list_for_section(document_id, section_id)
            previous = [(card.id, card.source_chunk_ids) for card, _sid in rows]
        else:
            previous = await repo.source_chunks_by_card(document_id=document_id, note_id=note_id)
        used = {cid for row in previous for cid in (row[1] or []) if isinstance(cid, str)}
        return [row[0] for row in previous], used

    async def _delete_replaced(
        self, session: AsyncSession, document_id: str | None, card_ids: list[str]
    ) -> int:
        """Delete the old cards and the study runs left holding none; returns the runs removed."""
        from app.repos.study_repo import StudyRepo  # noqa: PLC0415

        repo = FlashcardRepo(session)
        for card_id in card_ids:
            await repo.delete_fts(card_id)
        await repo.delete_by_ids(card_ids)
        if not document_id:
            return 0
        # The ids go too: a collection run plans several documents, and this names no collection.
        return await StudyRepo(session).purge_runs_without_live_cards(
            document_ids=[document_id], deleted_card_ids=card_ids
        )

    async def generate_from_notes(
        self,
        tag: str | None,
        note_ids: list[str] | None,
        count: int,
        session: AsyncSession,
        difficulty: Literal["easy", "medium", "hard"] = "medium",
        replacing_note_id: str | None = None,
    ) -> list[FlashcardModel]:
        return await flashcard_generators.generate_from_notes(
            tag, note_ids, count, session, difficulty, replacing_note_id=replacing_note_id
        )

    async def generate_from_collection(
        self,
        collection_id: str,
        count_per_note: int,
        difficulty: Literal["easy", "medium", "hard"],
        session: AsyncSession,
        force_regenerate: bool = False,
    ) -> dict:
        return await flashcard_generators.generate_from_collection(
            collection_id, count_per_note, difficulty, session, force_regenerate
        )

    async def _run_gap_generation(
        self,
        gaps: list[str],
        document_id: str,
        session: AsyncSession,
        *,
        source: str,
        deck: str,
        flashcard_type: str | None,
        log_prefix: str,
    ) -> tuple[int, list[str]]:
        """Shared engine for gap-based flashcard generation.

        Used by both generate_from_gaps and generate_from_feynman_gaps. Calls
        the LLM once per gap with bounded concurrency, parses the {front,back}
        JSON, persists matching FlashcardModel rows, syncs FTS, and returns
        (created_count, card_ids). Re-raises Ollama-offline errors; logs and
        skips any other per-gap exception.
        """
        llm = get_llm_service()
        semaphore = asyncio.Semaphore(5)

        async def _generate_one(gap: str) -> FlashcardModel | None:
            async with semaphore:
                prompt = GAP_FLASHCARD_USER_TMPL.format(gap=gap)
                raw = await llm.generate(
                    prompt,
                    system=GAP_FLASHCARD_SYSTEM,
                    model=_generation_model(),
                    stream=False,
                )
                item = _parse_gap_flashcard(raw, gap)
                if item is None:
                    return None
                typed = {} if flashcard_type is None else {"flashcard_type": flashcard_type}
                return new_card(
                    datetime.now(UTC),
                    document_id=document_id or None,
                    source=source,
                    deck=deck,
                    question=item["front"].strip(),
                    answer=item["back"].strip(),
                    # The gap phrase, not a quote: this path never sees the document.
                    source_excerpt=gap,
                    grounding=GROUNDING_UNVERIFIABLE,
                    **typed,
                )

        await session.commit()  # Release read locks to prevent WAL deadlocks
        raw_results = await asyncio.gather(
            *[_generate_one(g) for g in gaps], return_exceptions=True
        )
        # Re-raise Ollama-offline errors so the router can map them to 503.
        # Any other unexpected exception is logged and skipped (same policy as malformed JSON).
        for exc in raw_results:
            if isinstance(exc, (LLMServiceUnavailableError, LLMAPIConnectionError)):
                raise exc
            if isinstance(exc, BaseException):
                logger.warning("%s: unexpected error for a gap, skipping: %s", log_prefix, exc)
        cards = [r for r in raw_results if isinstance(r, FlashcardModel)]
        ids = [card.id for card in cards]
        await add_cards(cards, session)
        if cards:
            await session.commit()
            logger.info("%s: created %d flashcards from %d gaps", log_prefix, len(cards), len(gaps))
        return len(cards), ids

    async def generate_from_gaps(
        self,
        gaps: list[str],
        document_id: str,
        session: AsyncSession,
    ) -> tuple[int, list[str]]:
        """Generate one flashcard per gap using bounded LLM concurrency (semaphore=5).

        Skips gaps whose LLM response cannot be parsed.
        Raises LLMServiceUnavailableError if Ollama is unreachable.
        Returns (created_count, card_ids).
        """
        return await self._run_gap_generation(
            gaps,
            document_id,
            session,
            source="gap",
            deck="gaps",
            flashcard_type=None,
            log_prefix="generate_from_gaps",
        )

    async def generate_from_feynman_gaps(
        self,
        gaps: list[str],
        document_id: str,
        session: AsyncSession,
    ) -> tuple[int, list[str]]:
        """Generate concept_explanation flashcards from Feynman session gaps.

        Identical to generate_from_gaps but sets source='feynman',
        deck='feynman', flashcard_type='concept_explanation'.
        Raises LLMServiceUnavailableError if Ollama is unreachable.
        Returns (created_count, card_ids).
        """
        return await self._run_gap_generation(
            gaps,
            document_id,
            session,
            source="feynman",
            deck="feynman",
            flashcard_type="concept_explanation",
            log_prefix="generate_from_feynman_gaps",
        )

    async def generate_from_graph(
        self,
        document_id: str,
        k: int,
        session: AsyncSession,
        cards_per_pair: int = 1,
    ) -> list[FlashcardModel]:
        return await flashcard_generators.generate_from_graph(
            document_id, k, session, cards_per_pair
        )

    async def generate_technical(
        self,
        document_id: str,
        scope: Literal["full", "section"],
        section_heading: str | None,
        count: int,
        session: AsyncSession,
        model: str | None = None,
    ) -> list[FlashcardModel]:
        return await flashcard_generators.generate_technical(
            document_id, scope, section_heading, count, session, model
        )

    async def generate_cloze(
        self,
        section_id: str,
        count: int,
        session: AsyncSession,
    ) -> list[FlashcardModel]:
        return await flashcard_generators.generate_cloze(section_id, count, session)


_flashcard_service: FlashcardService | None = None


def get_flashcard_service() -> FlashcardService:
    global _flashcard_service  # noqa: PLW0603
    if _flashcard_service is None:
        _flashcard_service = FlashcardService()
    return _flashcard_service
