"""search_node and its retrieval-augmentation helpers.

intent='factual' / 'exploratory' (single-doc) path: hybrid retrieval
with parent-child context expansion (each chunk + its index-1 / +1
neighbors) and section-summary augmentation. For scope='all',
caps at 2 chunks per document so no single doc dominates context.
"""

import logging
import time
from dataclasses import dataclass
from datetime import date

from app.config import get_settings
from app.database import get_session_factory
from app.repos.document_kind_repo import DocumentKindRepo
from app.repos.document_repo import DocumentRepo
from app.repos.summary_repo import SummaryRepo
from app.runtime.chat_nodes._shared import _read_rerank_enabled
from app.services.context_packer import _cap_per_document
from app.services.query_understanding import parse_query_filters
from app.services.retriever import get_retriever
from app.types import ChatState, ScoredChunk

logger = logging.getLogger(__name__)


READY_STAGE = "complete"


async def _searchable_document_ids() -> tuple[set[str], int]:
    """(ids that can actually be searched, total document count).

    A document is searchable only if it exists and has finished ingesting. Both
    halves were live defects on 2026-08-17:

    - A document 90 seconds into a 52,331-chunk ingest has its chunk rows in
      SQLite but no vectors, so it returns nothing while still consuming the
      result window.
    - A chat scoped to a *deleted* document returned nothing for nine days. The
      id came from the browser store and matched no row at all, so every question
      in that chat was filtered down to a document that did not exist.
    """
    async with get_session_factory()() as session:
        pairs = await DocumentRepo(session).id_stages()
    return {doc_id for doc_id, stage in pairs if stage == READY_STAGE}, len(pairs)


async def _fetch_section_summaries(
    doc_heading_pairs: list[tuple[str, str]],
) -> dict[tuple[str, str], str]:
    """Batch-fetch SectionSummaryModel rows by (document_id, heading).

    Returns a dict mapping (document_id, heading) -> summary content.
    """
    if not doc_heading_pairs:
        return {}
    async with get_session_factory()() as session:
        return await SummaryRepo(session).section_summaries_by_heading(doc_heading_pairs)


async def _fetch_neighbor_chunks(
    chunk_id: str, document_id: str, chunk_index: int
) -> list[tuple[int, str]]:
    """Fetch immediate neighbors (index-1, index+1) for a chunk to expand context."""
    async with get_session_factory()() as session:
        return await DocumentRepo(session).neighbor_chunks(document_id, chunk_index)


async def _fetch_neighbor_chunks_batch(
    chunk_keys: list[tuple[str, int]],
) -> dict[tuple[str, int], list[tuple[int, str]]]:
    """Batch-fetch immediate neighbors (chunk_index - 1, chunk_index + 1)
    for a list of (document_id, chunk_index) keys.
    """
    if not chunk_keys:
        return {}

    async with get_session_factory()() as session:
        fetched = await DocumentRepo(session).neighbor_chunk_texts(chunk_keys)

    results = {}
    for doc_id, idx in chunk_keys:
        neighbors = []
        for n_idx in (idx - 1, idx + 1):
            if (doc_id, n_idx) in fetched:
                neighbors.append((n_idx, fetched[(doc_id, n_idx)]))
        results[(doc_id, idx)] = neighbors
    return results


@dataclass
class _Corpus:
    """Which documents a question searches; None is the whole library."""

    doc_ids: list[str] | None
    date_from: date | None = None
    date_to: date | None = None
    # The question itself named a kind ("my notes"), so breadth inside it is wanted.
    narrowed: bool = False


async def _corpus_for(question: str, scope: str, doc_ids: list[str]) -> _Corpus:
    if scope == "single":
        return _Corpus(doc_ids)
    filters = parse_query_filters(question)
    corpus = _Corpus(None, filters.date_from, filters.date_to)
    if filters.kinds:
        async with get_session_factory()() as session:
            typed_ids = await DocumentKindRepo(session).ids_of_kinds(filters.kinds)
        if typed_ids:
            corpus.doc_ids, corpus.narrowed = typed_ids, True
    if filters.has_filter:
        logger.info(
            "search_node: applied filters kinds=%s dates=%s..%s docs=%s",
            filters.kinds,
            corpus.date_from,
            corpus.date_to,
            len(corpus.doc_ids) if corpus.doc_ids else "all",
        )
    return corpus


def _searchable_only(
    doc_ids: list[str] | None, searchable: set[str], unsearchable_exist: bool
) -> list[str] | None:
    """*doc_ids* without the missing and half-ingested ones.

    When none is left the rest of the library answers: the question is about material the user
    has, not about the id their chat was holding.
    """
    if doc_ids:
        kept = [d for d in doc_ids if d in searchable]
        if not kept:
            logger.info(
                "search_node: none of the %d requested document(s) are searchable "
                "(missing or still indexing) — searching the rest of the library",
                len(doc_ids),
            )
            doc_ids = None
        elif len(kept) != len(doc_ids):
            logger.info(
                "search_node: dropped %d unsearchable document(s) from the filter",
                len(doc_ids) - len(kept),
            )
            doc_ids = kept
    if doc_ids is None and unsearchable_exist:
        return sorted(searchable) or None
    return doc_ids


async def _with_neighbors(chunks: list[ScoredChunk]) -> list[dict]:
    """Each chunk with the prose either side of it, and its section's summary when enabled."""
    pairs = (
        list({(c.document_id, c.section_heading) for c in chunks if c.section_heading})
        if get_settings().QA_ATTACH_SECTION_SUMMARIES
        else []
    )
    summaries = await _fetch_section_summaries(pairs) if pairs else {}
    keys = [(c.document_id, c.chunk_index) for c in chunks]
    neighbors = await _fetch_neighbor_chunks_batch(keys)
    retrieved = set(keys)

    expanded: list[dict] = []
    for c in chunks:
        # A neighbour retrieved in its own right is already a passage; including it here sent
        # the same prose twice, 58% of the prompt on a consecutive run.
        parts = [(c.chunk_index, c.text)] + [
            (index, text)
            for index, text in neighbors.get((c.document_id, c.chunk_index), [])
            if (c.document_id, index) not in retrieved
        ]
        source_text = "\n\n".join(text for _index, text in sorted(parts, key=lambda x: x[0]))
        summary = summaries.get((c.document_id, c.section_heading)) if c.section_heading else None
        expanded.append(
            {
                "chunk_id": c.chunk_id,
                "document_id": c.document_id,
                "text": (
                    f"### {c.section_heading}\n{summary}\n---\n{source_text}"
                    if summary
                    else source_text
                ),
                # Never excerpt from `text` (it can carry a generated summary, I-33) or from
                # `source_text` (a neighbour can belong to the previous section). `own_text` is
                # the only text sure to sit under `section_heading`.
                "source_text": source_text,
                "own_text": c.text,
                "section_heading": c.section_heading,
                "section_summary": summary,
                "page": c.page,
                "score": c.score,
                "rerank_score": c.rerank_score,
                "source": c.source,
            }
        )
    return expanded


def _result_count(scope: str, narrowed: bool) -> int:
    """Fewer across the library, where context scatters; more inside a set the question named."""
    if narrowed:
        return 12
    return 6 if scope == "all" else 10


async def search_node(state: ChatState) -> dict:
    """Hybrid retrieval, each hit expanded with its immediate neighbours."""
    question = state.get("rewritten_question") or state["question"]
    scope = state.get("scope", "all")
    corpus = await _corpus_for(question, scope, state.get("doc_ids") or [])

    searchable, total_documents = await _searchable_document_ids()
    unsearchable_exist = len(searchable) != total_documents
    doc_ids = _searchable_only(corpus.doc_ids, searchable, unsearchable_exist)
    logger.info(
        "search_node: query=%r scope=%s filter_docs=%s",
        question[:80],
        scope,
        len(doc_ids) if doc_ids else "all",
    )

    rerank = await _read_rerank_enabled(logger, "search_node")
    chunks: list[dict] = []
    image_ids: list[str] = []
    retrieval_failed = False
    try:
        started = time.perf_counter()
        hits, image_ids = await get_retriever().retrieve_with_images(
            question,
            doc_ids,
            k=_result_count(scope, corpus.narrowed),
            rerank=rerank,
            date_from=corpus.date_from,
            date_to=corpus.date_to,
        )
        logger.info(
            "[perf] search_node retrieve_with_images took %.2fs (%d chunks)",
            time.perf_counter() - started,
            len(hits),
        )
        chunks = await _with_neighbors(hits)
    except Exception:
        logger.warning("search_node: retrieval failed", exc_info=True)
        retrieval_failed = True

    if unsearchable_exist:
        chunks = [c for c in chunks if c["document_id"] in searchable]
    # No single document dominates a library-wide answer, unless the question named its kind.
    if scope == "all" and chunks and not corpus.narrowed:
        chunks = _cap_per_document(chunks, max_per_doc=2)

    logger.info("search_node: returning %d chunks, %d image_ids", len(chunks), len(image_ids))
    return {
        "chunks": chunks,
        "image_ids": image_ids,
        "retrieval_failed": retrieval_failed,
    }
