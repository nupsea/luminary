"""The chunker family: one graph node per chunker.

The graph routes media to `chunk_transcript` and everything else by the
document's measured form (`route_chunker`):
- _chunk_transcript     pre-built `_audio_chunks` from transcribe_node
- _chunk_code           source-code files (function/class granularity via CodeParser)
- _chunk_tech_book      reference and article: fenced code, numbered headings
- _chunk_book           prose and script, read start to finish
- _chunk_conversation   dialogue: speaker turns
- _chunk_paper          paper: abstract, method, results
- _chunk_generic        entries, and the fallback for the above

Each chunker writes ChunkModel rows (and CodeSnippetModel for code) and
returns an updated IngestionState. The shared chunker contract is:
populate `state["chunks"]` with dicts that have `id`, `document_id`,
`text`, `index`, plus optional section/page metadata.
"""

import asyncio
import logging
import uuid
from collections.abc import Iterator
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_session_factory
from app.models import ChunkModel, CodeSnippetModel, SectionModel
from app.repos.document_repo import DocumentRepo
from app.services.code_parser import get_code_parser
from app.services.conversation_chunker import ConversationChunker
from app.services.learning_objective_extractor import LearningObjectiveExtractorService
from app.services.tech_book_chunker import chunk_mixed_content
from app.services.tech_section_parser import (
    assign_parent_headings_dicts,
    detect_admonition,
    is_objective_candidate,
)
from app.telemetry import trace_ingestion_node
from app.types import PREVIEW_CHARS, chunk_config_for_form
from app.workflows.ingestion_nodes._shared import (
    IngestionState,
    _background_tasks,
    _update_stage,
    profile_of_state,
)

logger = logging.getLogger(__name__)


def _context_header(doc_title: str, section_heading: str) -> str:
    """Retrieval breadcrumb prepended to every chunk.

    A section may carry no heading (I-30); the document name alone avoids a
    dangling separator that would tokenise as content.
    """
    heading = (section_heading or "").strip()
    return f"[{doc_title} > {heading}]" if heading else f"[{doc_title}]"


def _splitter_cls():
    """Import lazily: `langchain_text_splitters` pulls in sentence-transformers
    and therefore torch at module scope, which cost 5.4s of every cold start
    for something only used once a document is being chunked."""
    from langchain_text_splitters import RecursiveCharacterTextSplitter  # noqa: PLC0415

    return RecursiveCharacterTextSplitter


async def _run_objective_extraction(doc_id: str, sections: list[tuple[str, str, str]]) -> None:
    """Background task: extract and store learning objectives for qualifying sections.

    sections is a list of (section_id, section_heading, section_text) tuples.
    Non-fatal: failure is logged and does not interrupt ingestion.
    """

    extractor = LearningObjectiveExtractorService()
    # Accumulate all extracted objectives first, then store in a single transaction
    # to avoid successive store() calls overwriting each other's rows.
    all_section_objectives: list[tuple[str, list[str]]] = []
    for section_id, section_heading, section_text in sections:
        objectives = await extractor.extract(doc_id, section_id, section_heading, section_text)
        if objectives:
            all_section_objectives.append((section_id, objectives))
            logger.info(
                "Objectives extracted for section",
                extra={"doc_id": doc_id, "section_id": section_id, "count": len(objectives)},
            )
    if all_section_objectives:
        await extractor.store_all(doc_id, all_section_objectives)


def _chunk_code_file(raw_text: str, file_path: str, doc_id: str) -> tuple[list[dict], list[dict]]:
    """Parse a code file into function/class chunks using CodeParser.

    Returns (chunks_for_db, definitions_with_metadata) where definitions include
    function_name, start_line, end_line for call-graph extraction.
    """

    parser = get_code_parser()
    lang = parser.detect_language(file_path) or "python"
    definitions = parser.parse_file(raw_text, lang, file_path)

    chunks: list[dict] = []
    chunk_metas: list[dict] = []
    for idx, defn in enumerate(definitions):
        # Prepend metadata header to chunk text for retrieval context
        header = (
            f"# {defn['kind']}: {defn['name']}"
            f" | language: {defn['language']}"
            f" | file: {file_path}"
            f" | lines: {defn['start_line']}-{defn['end_line']}\n"
        )
        text = header + defn["body_text"]
        chunk_id = str(uuid.uuid4())
        chunks.append({"id": chunk_id, "text": text, "index": idx})
        chunk_metas.append(
            {
                "chunk_id": chunk_id,
                "function_name": defn["name"] if defn["kind"] == "function" else None,
                "class_name": defn["name"] if defn["kind"] == "class" else None,
                "start_line": defn["start_line"],
                "end_line": defn["end_line"],
                "language": defn["language"],
                "file_path": file_path,
                "body_text": defn["body_text"],
                "kind": defn["kind"],
            }
        )

    # Fallback: if no definitions parsed, use text splitter
    if not chunks:
        splitter = _splitter_cls()(chunk_size=300, chunk_overlap=75)
        for idx, t in enumerate(splitter.split_text(raw_text)):
            chunk_id = str(uuid.uuid4())
            chunks.append({"id": chunk_id, "text": t, "index": idx})
            chunk_metas.append({})

    return chunks, chunk_metas


def _parsed_sections(pd: dict | None) -> list[dict]:
    """The parsed sections, or the whole text as one when the parser found none."""
    if pd and pd["sections"]:
        return pd["sections"]
    return [
        {
            "heading": "Full Text",
            "level": 1,
            "text": pd["raw_text"] if pd else "",
            "page_start": 0,
            "page_end": 0,
        }
    ]


async def _store_sections(
    session: AsyncSession, doc_id: str, raw_sections: list[dict], default_level: int = 1
) -> list[SectionModel]:
    """One flushed SectionModel per parsed section, in order."""
    sections = []
    for order, raw in enumerate(raw_sections):
        body = raw.get("text", "")
        sections.append(
            SectionModel(
                id=str(uuid.uuid4()),
                document_id=doc_id,
                heading=raw.get("heading", ""),
                level=raw.get("level", default_level),
                page_start=raw.get("page_start", 0),
                page_end=raw.get("page_end", 0),
                section_order=order,
                body=body,
                preview=body[:PREVIEW_CHARS],
                admonition_type=raw.get("admonition_type"),
            )
        )
    session.add_all(sections)
    await session.flush()
    return sections


class _SectionPageCursor:
    """Per-chunk PDF page within one section, advanced as chunks are emitted.

    Four chunking paths need this and three of them assigned the section's start
    page to every chunk in it, which is why a citation into a long chapter named
    the page the chapter opened on -- measured at 2,329 chunks all claiming one
    page. Chunks are emitted in order, so the search cursor only moves forward
    and repeated text later in the section cannot drag the page backwards.
    """

    def __init__(self, section_text: str, page_start: int | None, page_breaks: list[int]):
        self._text = section_text
        self._start = page_start
        self._breaks = page_breaks
        self._cursor = 0

    def page_for(self, chunk_text: str) -> int | None:
        if self._start is None:
            return None
        if not self._breaks:
            return self._start
        probe = chunk_text[:80]
        position = self._text.find(probe, self._cursor) if probe else -1
        if position < 0:
            # Some paths rewrite chunk text, so it cannot always be located.
            # The section's page is imprecise; a wrong page is worse.
            return self._start
        self._cursor = position
        return self._start + sum(1 for offset in self._breaks if offset <= position)


def _printed_label_for(page_labels: dict, page: int | None) -> str | None:
    """The number printed on a sheet, when the PDF says it differs.

    Keys survive the pipeline state as strings on one path and integers on
    another, so both are tried rather than depending on which serialiser ran.
    """
    if page is None or not page_labels:
        return None
    label = page_labels.get(page) or page_labels.get(str(page))
    return str(label) if label else None


class _ChunkWriter:
    """Numbers a document's chunks as they are added, as rows and as the pipeline's dicts."""

    def __init__(self, state: IngestionState, pd: dict | None, doc_id: str) -> None:
        self._doc_id = doc_id
        self._is_pdf = state.get("format", "").lower() == "pdf"
        self._page_labels: dict = (pd.get("page_labels") if pd else None) or {}
        self.rows: list[ChunkModel] = []
        self.chunks: list[dict] = []

    def add(
        self, text: str, *, chunk_id: str | None = None, extra: dict | None = None, **columns: Any
    ) -> ChunkModel:
        """*columns* go on the row; *extra* goes to the later pipeline nodes."""
        row = ChunkModel(
            **{
                "id": chunk_id or str(uuid.uuid4()),
                "document_id": self._doc_id,
                "text": text,
                "token_count": len(text.split()),
                "page_number": 0,
                "chunk_index": len(self.rows),
                **columns,
            }
        )
        self.rows.append(row)
        self.chunks.append(
            {
                "id": row.id,
                "document_id": self._doc_id,
                "text": text,
                "index": row.chunk_index,
                **(extra or {}),
            }
        )
        return row

    def pages(self, raw: dict, text: str, breaks: list[int] | None = None) -> _SectionPageCursor:
        """Finds each chunk's page in *text*; a document that is not a PDF has none."""
        start = (raw.get("page_start", 0) or 1) if self._is_pdf else None
        return _SectionPageCursor(
            text, start, (raw.get("page_breaks") or []) if breaks is None else breaks
        )

    def add_in_section(
        self,
        text: str,
        section: SectionModel,
        raw: dict,
        pages: _SectionPageCursor,
        **columns: Any,
    ) -> ChunkModel:
        page = pages.page_for(text)
        return self.add(
            text,
            section_id=section.id,
            page_number=raw.get("page_start", 0),
            pdf_page_number=page,
            pdf_page_label=_printed_label_for(self._page_labels, page),
            **columns,
        )


def _with_text(
    sections: list[SectionModel], raw_sections: list[dict]
) -> Iterator[tuple[SectionModel, dict, str]]:
    for section, raw in zip(sections, raw_sections, strict=True):
        text = raw.get("text", "")
        if text.strip():
            yield section, raw, text


def _without_form_feeds(text: str) -> tuple[str, list[int]]:
    """book_parser marks page breaks with form feeds: the text without them, and where they fell."""
    positions: list[int] = []
    for i, ch in enumerate(text):
        if ch == "\f":
            positions.append(i - len(positions))
    return text.replace("\f", ""), positions


async def _chunk_book(state: IngestionState, pd: dict | None, doc_id: str) -> IngestionState:
    """Prose read start to finish: split by paragraph, then sentence, never across a section."""
    cfg = chunk_config_for_form("prose")
    splitter = _splitter_cls()(
        chunk_size=cfg["chunk_size"],
        chunk_overlap=cfg["chunk_overlap"],
        separators=["\n\n", "\n", ". ", " ", ""],
    )
    raw_sections = _parsed_sections(pd)
    out = _ChunkWriter(state, pd, doc_id)
    is_pdf = state.get("format", "").lower() == "pdf"

    async with get_session_factory()() as session:
        book_title = await DocumentRepo(session).title(doc_id) or "Unknown Book"
        sections = await _store_sections(session, doc_id, raw_sections)

        for section, raw, body in _with_text(sections, raw_sections):
            # DocumentParser records page starts as offsets; only book_parser inserts markers.
            marked = is_pdf and "\f" in body
            text, breaks = _without_form_feeds(body) if marked else (body, None)
            pages = out.pages(raw, text, breaks)
            # The header rides in its own column (FTS and display), never in the embedded text.
            header = _context_header(book_title, section.heading)
            for piece in splitter.split_text(text):
                out.add_in_section(piece, section, raw, pages, context_header=header)

        session.add_all(out.rows)
        await DocumentRepo(session).update_fields(doc_id, chapter_count=len(sections))
        await session.commit()

    logger.info(
        "Hybrid Book chunking complete",
        extra={
            "doc_id": doc_id,
            "num_chunks": len(out.chunks),
            "context_injected": True,
            "chapter_count": len(sections),
        },
    )
    return {**state, "chunks": out.chunks, "status": "embedding"}


async def _chunk_tech_book(state: IngestionState, pd: dict | None, doc_id: str) -> IngestionState:
    """Reference and article: prose splits normally, a code block is one chunk and one snippet."""
    profile = profile_of_state(state)
    cfg = profile.chunk_config
    raw_sections = _parsed_sections(pd)
    assign_parent_headings_dicts(raw_sections)
    for raw in raw_sections:
        raw["admonition_type"] = detect_admonition(raw.get("text", ""))

    out = _ChunkWriter(state, pd, doc_id)
    snippets: list[CodeSnippetModel] = []

    async with get_session_factory()() as session:
        doc_title = await DocumentRepo(session).title(doc_id) or "Unknown"
        sections = await _store_sections(session, doc_id, raw_sections, default_level=2)
        # By index: headings repeat ("Summary"), so a heading map picks the wrong parent.
        for section, raw in zip(sections, raw_sections, strict=True):
            if raw.get("parent_index") is not None:
                section.parent_section_id = sections[raw["parent_index"]].id
        await session.flush()

        for section, raw, text in _with_text(sections, raw_sections):
            pages = out.pages(raw, text)
            header = _context_header(doc_title, section.heading)
            for piece in chunk_mixed_content(
                text, section.id, doc_id, cfg["chunk_size"], cfg["chunk_overlap"]
            ):
                row = out.add_in_section(
                    piece["text"],
                    section,
                    raw,
                    pages,
                    has_code=piece["has_code"],
                    code_language=piece["code_language"],
                    code_signature=piece["code_signature"],
                    context_header=header,
                )
                if piece["is_code_block"]:
                    snippets.append(
                        CodeSnippetModel(
                            id=str(uuid.uuid4()),
                            document_id=doc_id,
                            chunk_id=row.id,
                            section_id=section.id,
                            language=piece["code_language"],
                            signature=piece["code_signature"],
                            content=piece.get("code_content", piece["text"]),
                        )
                    )

        session.add_all(out.rows)
        await session.flush()
        session.add_all(snippets)
        await DocumentRepo(session).update_fields(doc_id, chapter_count=len(sections))
        await session.commit()

    _start_objective_extraction(
        doc_id, [(s.id, s.heading, text) for s, _raw, text in _with_text(sections, raw_sections)]
    )
    logger.info(
        "Tech-book chunking complete",
        extra={
            "doc_id": doc_id,
            "num_chunks": len(out.chunks),
            "num_snippets": len(snippets),
            "form": profile.form,
        },
    )
    return {**state, "chunks": out.chunks, "status": "embedding"}


def _start_objective_extraction(doc_id: str, sections: list[tuple[str, str, str]]) -> None:
    """Extract learning objectives in the background for the sections that may state some."""
    qualifying = [s for s in sections if is_objective_candidate(s[2])]
    if not qualifying:
        return
    task = asyncio.create_task(_run_objective_extraction(doc_id, qualifying))
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)


def _owners_by_position(chunk_chars: list[int], section_chars: list[int]) -> list[int]:
    """The section each chunk falls in, by its midpoint's share of the text.

    Speaker chunks are rebuilt from parsed turns, so their offsets in the source are lost;
    position is what is left. With one section, every chunk is its own (#286).
    """
    total_sections = sum(section_chars) or 1
    total_chunks = sum(chunk_chars) or 1
    bounds, run = [], 0
    for chars in section_chars:
        run += chars
        bounds.append(run / total_sections)
    owners, seen = [], 0
    for chars in chunk_chars:
        mid = (seen + chars / 2) / total_chunks
        owners.append(next((i for i, b in enumerate(bounds) if mid <= b), len(bounds) - 1))
        seen += chars
    return owners


_NO_SPEAKERS = {
    "speakers": [],
    "total_turns": 0,
    "has_timestamps": False,
    "first_timestamp": None,
    "last_timestamp": None,
}


def _add_speaker_turns(
    out: _ChunkWriter, chunker: ConversationChunker, raw_text: str, sections: list[SectionModel]
) -> dict:
    """Chunk by speaker turn; returns the document's roster and timeline."""
    turns = chunker.chunk(raw_text)
    owners = _owners_by_position(
        [len(t.text) for t in turns], [len(s.body or "") for s in sections]
    )
    for turn, owner in zip(turns, owners, strict=True):
        out.add(
            turn.text,
            section_id=sections[owner].id,
            token_count=len(turn.text) // 4,
            speaker=turn.speaker,
        )
    return {**chunker.extract_roster(turns), **chunker.extract_timeline(raw_text)}


def _add_plain_dialogue(out: _ChunkWriter, raw_text: str, sections: list[SectionModel]) -> dict:
    cfg = chunk_config_for_form("dialogue")
    splitter = _splitter_cls()(chunk_size=cfg["chunk_size"], chunk_overlap=cfg["chunk_overlap"])
    pieces = [
        (section.id, text)
        for section in sections
        if section.body
        for text in splitter.split_text(section.body)
    ] or [(sections[0].id, text) for text in splitter.split_text(raw_text)]
    for section_id, text in pieces:
        out.add(text, section_id=section_id)
    return dict(_NO_SPEAKERS)


async def _chunk_conversation(
    state: IngestionState, pd: dict | None, doc_id: str
) -> IngestionState:
    """Dialogue: one chunk per speaker turn, or plain splitting when no speakers are found."""
    raw_text = (pd["raw_text"] if pd else "") or ""
    raw_sections = (pd["sections"] if pd else []) or [{"heading": "Conversation", "text": raw_text}]
    chunker = ConversationChunker()
    out = _ChunkWriter(state, pd, doc_id)

    async with get_session_factory()() as session:
        sections = await _store_sections(session, doc_id, raw_sections)
        if chunker.detect(raw_text):
            metadata = _add_speaker_turns(out, chunker, raw_text, sections)
        else:
            metadata = _add_plain_dialogue(out, raw_text, sections)
        session.add_all(out.rows)
        await DocumentRepo(session).update_fields(doc_id, conversation_metadata=metadata)
        await session.commit()

    logger.info(
        "Conversation chunked",
        extra={
            "doc_id": doc_id,
            "num_chunks": len(out.chunks),
            "num_sections": len(sections),
            "speaker_count": len(metadata.get("speakers", [])),
        },
    )
    return {**state, "chunks": out.chunks, "status": "embedding"}


async def _chunk_transcript(state: IngestionState, pd: dict | None, doc_id: str) -> IngestionState:
    """The transcript windows transcribe_node built, one section each."""
    windows = state.get("_audio_chunks") or []
    out = _ChunkWriter(state, pd, doc_id)
    async with get_session_factory()() as session:
        # Without sections the reader shows "No content available" for text that retrieval can
        # find. The heading stays empty: nobody wrote one (I-30).
        sections = await _store_sections(
            session, doc_id, [{"heading": "", "text": w["text"]} for w in windows]
        )
        for window, section in zip(windows, sections, strict=True):
            times = {"start_time": window["start_time"], "end_time": window["end_time"]}
            out.add(
                window["text"],
                chunk_id=window["id"],
                extra=times,
                section_id=section.id,
                chunk_index=window["index"],
                **times,
            )
        session.add_all(out.rows)
        await session.commit()
    logger.info("transcript chunked", extra={"doc_id": doc_id, "num_chunks": len(out.chunks)})
    return {**state, "chunks": out.chunks, "status": "embedding"}


async def _chunk_code(state: IngestionState, pd: dict | None, doc_id: str) -> IngestionState:
    raw_text = pd["raw_text"] if pd else ""
    raw_chunks, metas = _chunk_code_file(raw_text, state["file_path"], doc_id)
    out = _ChunkWriter(state, pd, doc_id)
    for raw, meta in zip(raw_chunks, metas, strict=True):
        out.add(
            raw["text"],
            chunk_id=raw["id"],
            extra={k: v for k, v in meta.items() if k != "chunk_id"},
            page_number=meta.get("start_line", 0),
        )
    async with get_session_factory()() as session:
        session.add_all(out.rows)
        await session.commit()
    logger.info("Code chunked document", extra={"doc_id": doc_id, "num_chunks": len(out.chunks)})
    return {**state, "chunks": out.chunks, "status": "embedding"}


def route_chunker(state: IngestionState) -> str:
    """The chunker node for a text document's measured form."""
    form = profile_of_state(state).form
    if form == "source_code":
        return "chunk_code"
    if form in ("reference", "article"):
        return "chunk_tech_book"
    # A play is read start to finish, as prose is.
    if form in ("prose", "script"):
        return "chunk_book"
    if form == "dialogue":
        return "chunk_conversation"
    if form == "paper":
        return "chunk_paper"
    return "chunk_generic"


def _chunker_node(chunker):
    async def node(state: IngestionState) -> IngestionState:
        logger.debug("node_start", extra={"node": chunker.__name__, "doc_id": state["document_id"]})
        # The splitter's first import loads torch. Run on the loop inside a chunk
        # transaction, it froze the app and held the write lock for 12-43s (I-2, #88).
        await asyncio.to_thread(_splitter_cls)
        await _update_stage(state["document_id"], "chunking")
        with trace_ingestion_node("chunk", state):
            return await chunker(state, state["parsed_document"], state["document_id"])

    return node


async def _chunk_paper(state: IngestionState, pd: dict | None, doc_id: str) -> IngestionState:
    """A paper: captions atomic, figure internals and reference lists kept out of the index.

    Falls back to generic chunking when there is no recognisable paper structure, or on any
    failure: a paper that ingests imperfectly beats one that does not ingest at all.
    """
    from app.services.paper_chunker import looks_like_paper  # noqa: PLC0415

    raw_sections = (pd["sections"] if pd else []) or []
    if not looks_like_paper(raw_sections):
        logger.info(
            "Paper structure not recognised; using generic chunking",
            extra={"doc_id": doc_id, "num_sections": len(raw_sections)},
        )
        return await _chunk_generic(state, pd, doc_id)
    try:
        return await _chunk_paper_sections(state, pd, doc_id, raw_sections)
    except Exception as exc:
        logger.warning(
            "Paper chunking failed; falling back to generic chunking",
            exc_info=exc,
            extra={"doc_id": doc_id},
        )
        return await _chunk_generic(state, pd, doc_id)


async def _chunk_paper_sections(
    state: IngestionState, pd: dict | None, doc_id: str, raw_sections: list[dict]
) -> IngestionState:
    from app.services.paper_chunker import (  # noqa: PLC0415
        chunk_paper_section,
        is_references_heading,
    )

    cfg = chunk_config_for_form("paper")
    out = _ChunkWriter(state, pd, doc_id)
    skipped_reference_sections = 0
    async with get_session_factory()() as session:
        paper_title = await DocumentRepo(session).title(doc_id) or "Unknown Paper"
        sections = await _store_sections(session, doc_id, raw_sections)
        for section, raw, text in _with_text(sections, raw_sections):
            # Readable as a section, but author and venue strings never answer a question.
            if is_references_heading(section.heading):
                skipped_reference_sections += 1
                continue
            pages = out.pages(raw, text)
            header = _context_header(paper_title, section.heading)
            for piece in chunk_paper_section(text, cfg["chunk_size"], cfg["chunk_overlap"]):
                out.add_in_section(piece, section, raw, pages, context_header=header)
        session.add_all(out.rows)
        await session.commit()

    logger.info(
        "Paper chunking complete",
        extra={
            "doc_id": doc_id,
            "num_chunks": len(out.chunks),
            "num_sections": len(sections),
            "skipped_reference_sections": skipped_reference_sections,
        },
    )
    return {**state, "chunks": out.chunks, "status": "embedding"}


async def _chunk_generic(state: IngestionState, pd: dict | None, doc_id: str) -> IngestionState:
    """Section-aware chunking with the default splitter.

    Also the fallback for forms with a specialised chunker, so an
    unrecognised or malformed document still ingests instead of failing.
    """
    cfg = profile_of_state(state).chunk_config
    splitter = _splitter_cls()(chunk_size=cfg["chunk_size"], chunk_overlap=cfg["chunk_overlap"])
    raw_sections = _parsed_sections(pd)
    out = _ChunkWriter(state, pd, doc_id)
    async with get_session_factory()() as session:
        sections = await _store_sections(session, doc_id, raw_sections)
        for section, raw, text in _with_text(sections, raw_sections):
            pages = out.pages(raw, text)
            for piece in splitter.split_text(text):
                out.add_in_section(piece, section, raw, pages)
        session.add_all(out.rows)
        await session.commit()
    logger.info("Chunked document", extra={"doc_id": doc_id, "num_chunks": len(out.chunks)})
    return {**state, "chunks": out.chunks, "status": "embedding"}


chunk_transcript_node = _chunker_node(_chunk_transcript)
chunk_code_node = _chunker_node(_chunk_code)
chunk_tech_book_node = _chunker_node(_chunk_tech_book)
chunk_book_node = _chunker_node(_chunk_book)
chunk_conversation_node = _chunker_node(_chunk_conversation)
chunk_paper_node = _chunker_node(_chunk_paper)
chunk_generic_node = _chunker_node(_chunk_generic)
