"""summary_node and its DB helpers.

intent='summary' path: serve cached executive summaries (per-doc or library-wide)
as section_context, so synthesize_node still tailors them to the actual question
rather than replaying the same cached text at every question.

When the cached summary is missing, both paths fall through to retrieval
(intent='factual', which _route_after_strategy sends to search_node) instead of
refusing to answer; the library-wide path also kicks off generation in the
background for next time.
"""

import asyncio
import logging

from app.database import get_session_factory
from app.repos.document_repo import DocumentRepo
from app.repos.summary_repo import SummaryRepo
from app.runtime.chat_nodes._shared import _background_tasks
from app.services.intent import asks_about_the_whole
from app.services.library_summary import get_library_summary_service
from app.services.llm_admission import unattended
from app.types import ChatState

logger = logging.getLogger(__name__)


async def _fetch_single_doc_executive_summary(doc_id: str) -> str | None:
    """Return executive summary content for a single document, or None if absent."""
    async with get_session_factory()() as session:
        summary = await SummaryRepo(session).latest(doc_id, "executive")
        return summary.content if summary else None


async def _title(doc_id: str) -> str:
    async with get_session_factory()() as session:
        return (await DocumentRepo(session).titles([doc_id])).get(doc_id, "")


async def _fetch_all_doc_executive_summaries() -> list[tuple[str, str]]:
    """Return (document_title, summary_content) for every doc that has an executive summary.

    Fetches the latest executive summary per document via a single joined query.
    Returns an empty list if none exist.
    """
    async with get_session_factory()() as session:
        return await SummaryRepo(session).latest_executive_with_titles()


async def _fetch_library_executive_summary() -> str | None:
    """Return the most recent library-level executive summary, or None if absent."""
    async with get_session_factory()() as session:
        summary = await SummaryRepo(session).latest_library("executive")
        return summary.content if summary else None


async def _generate_library_summary_task() -> None:
    """Background coroutine: trigger executive library summary generation and storage."""

    svc = get_library_summary_service()
    try:
        # background=True: nothing is waiting on this. Left interactive it would
        # take the serving slot ahead of the very question that fired it.
        async for _ in svc.stream_library_summary(
            mode="executive", model=None, force_refresh=False, background=True
        ):
            pass  # consuming the generator triggers generation + storage
    except Exception:
        logger.warning("_generate_library_summary_task: failed", exc_info=True)


async def summary_node(state: ChatState) -> dict:
    """Fetch executive summary from DB; fall through to search if absent.

    scope='single': fetch this document's executive summary and set answer directly
                    (no LLM call — the cached summary IS the answer).
    scope='all':    fetch per-document executive summaries for ALL docs in parallel,
                    format them as section_context so synthesize_node calls the LLM
                    to synthesize a cross-library answer with proper citations.
    """
    doc_ids = state.get("doc_ids") or []
    scope = state.get("scope", "all")

    logger.info("summary_node: scope=%s", scope)

    if scope == "single" and doc_ids:
        try:
            summary_content = await _fetch_single_doc_executive_summary(doc_ids[0])
            title = await _title(doc_ids[0])
        except Exception:
            logger.warning("summary_node: single-doc DB lookup failed", exc_info=True)
            summary_content = None

        if not summary_content:
            logger.info(
                "summary_node: no cached summary for doc %s — falling through to search",
                doc_ids[0],
            )
            return {"intent": "factual"}

        logger.info(
            "summary_node: passing cached summary (%d chars) as context for LLM tailoring",
            len(summary_content),
        )
        # Pass as section_context rather than answer so synthesize_node calls the LLM
        # to answer the specific question.  Returning the full executive summary as
        # `answer` bypasses the LLM and gives every question the same cached text.
        return {
            "section_context": f"[Document Summary]\n{summary_content}",
            "chunks": [],
            "from_summary": asks_about_the_whole(state["question"], title),
        }

    # scope='all': use pre-computed LibrarySummaryModel if available
    try:
        library_summary = await _fetch_library_executive_summary()
    except Exception:
        logger.warning("summary_node: library summary DB lookup failed", exc_info=True)
        library_summary = None

    if library_summary:
        logger.info(
            "summary_node: passing cached library summary (%d chars) as context for LLM tailoring",
            len(library_summary),
        )
        return {
            "section_context": f"[Library Summary]\n{library_summary}",
            "chunks": [],
            "from_summary": asks_about_the_whole(state["question"]),
        }

    # No library summary yet — check how many docs exist before deciding what to do
    try:
        all_summaries = await _fetch_all_doc_executive_summaries()
    except Exception:
        logger.warning("summary_node: all-doc summaries lookup failed", exc_info=True)
        all_summaries = []

    if len(all_summaries) == 1:
        # Single-document library: skip the cross-library path and serve that doc's summary
        title, content = all_summaries[0]
        logger.info(
            "summary_node: single-doc library — serving '%s' summary as section_context",
            title,
        )
        return {
            "section_context": f"[Document Summary: {title}]\n{content}",
            "chunks": [],
            "from_summary": asks_about_the_whole(state["question"], title),
        }

    # Multiple docs but no cached library summary yet — fire background generation
    logger.info("summary_node: no library summary found — firing background generation")
    with unattended():
        task = asyncio.create_task(_generate_library_summary_task())
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)

    # Fall through to retrieval rather than answering "ask again in a moment". The
    # summary is warming in the background, but the question still deserves a real
    # answer now, from the documents it is actually about. Mirrors the single-doc
    # path above, which already falls through when its summary is missing.
    return {"intent": "factual"}
