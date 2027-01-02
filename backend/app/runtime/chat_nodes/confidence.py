"""confidence_gate_node + augment_node + web_augment_node

confidence_gate_node is a no-op data node; the routing decision lives
in `_route_after_confidence_gate`. The retry loop is single-shot:
`retry_attempted` guards both web and local augmentation paths.

augment_node fans out a complementary retrieval strategy chosen from
`primary_strategy`, *appends* (never replaces) new context, and sets
`transparency_augmented=True` so synthesize_node flags the SSE event.

web_augment_node is the optional first leg of the retry loop -- only
fires when web is enabled, confidence is low, and the per-conversation
rate limit (3 calls) has not been hit. Snippets are stored in state
only; they're never persisted to disk (privacy invariant).
"""

import logging

from langgraph.graph import END

from app.runtime.chat_nodes._shared import _chunk_to_dict, _read_rerank_enabled
from app.runtime.chat_nodes.graph import (
    _extract_entities_from_question,
    _graph_lines_for_entity,
)
from app.services import (
    note_search as _note_search_module,  # indirect: get_note_search_service is patched
)
from app.services import (
    web_searcher as _web_searcher_module,  # indirect: get_web_searcher is patched
)
from app.services.retriever import get_retriever
from app.types import ChatState

logger = logging.getLogger(__name__)


async def confidence_gate_node(state: ChatState) -> dict:
    """No-op node; routing decision is made by _route_after_confidence_gate."""
    confidence = state.get("confidence", "low")
    retry_attempted = state.get("retry_attempted", False)
    logger.info(
        "confidence_gate_node: confidence=%s retry_attempted=%s",
        confidence,
        retry_attempted,
    )
    return {}


def _route_after_confidence_gate(state: ChatState) -> str:
    """Conditional edge after confidence_gate_node.

    Routes to END unless confidence is 'low' AND this is the first attempt.
    When web_enabled=True and within rate limit, routes to web_augment_node first.
    Guarantees at most 1 retry loop (retry_attempted guards both web and local augment).
    """
    confidence = state.get("confidence", "low")
    retry_attempted = state.get("retry_attempted", False)
    if confidence == "low" and not retry_attempted:
        web_enabled = state.get("web_enabled", False)
        web_calls_used = state.get("web_calls_used", 0)
        if web_enabled and web_calls_used < 3:
            logger.info(
                "confidence_gate_node: low confidence + web_enabled -- routing to web_augment_node"
            )
            return "web_augment_node"
        logger.info("confidence_gate_node: low confidence, triggering augment retry")
        return "augment_node"
    logger.info("confidence_gate_node: confidence=%s -- routing to END", confidence)
    return END


# Hybrid search as the second look: (chunks to fetch, keep the document filter).
_HYBRID_RETRY = {
    "graph_node": (15, True),
    "summary_node": (10, True),
    "comparative_node": (10, False),
}


async def _complementary_context(
    primary: str, question: str, doc_ids: list[str] | None
) -> tuple[list[dict], list[str]]:
    """(chunks, section lines) from a strategy other than the one that fell short."""
    if primary in _HYBRID_RETRY:
        k, keep_filter = _HYBRID_RETRY[primary]
        # The same rerank setting search_node uses (I-55).
        rerank = await _read_rerank_enabled(logger, "augment_node")
        chunks = await get_retriever().retrieve(
            question, doc_ids if keep_filter else None, k=k, rerank=rerank
        )
        return [_chunk_to_dict(c) for c in chunks], []
    if primary == "notes_node":
        notes = await _note_search_module.get_note_search_service().search(question, k=10)
        return [], ["[From your notes] " + note.content for note in notes]
    if primary in ("search_node", "factual", "exploratory"):
        lines: list[str] = []
        for name in _extract_entities_from_question(question)[:5]:
            lines.extend(await _graph_lines_for_entity(name, doc_ids))
        return [], lines
    return [], []


async def augment_node(state: ChatState) -> dict:
    """Add context from a complementary strategy when confidence is low.

    Appends to the existing chunks and section_context; pack_context() deduplicates.
    Non-fatal: a failure leaves the context as it was.
    """
    primary = state.get("primary_strategy") or "search_node"
    question = state.get("rewritten_question") or state["question"]
    doc_ids = (state.get("doc_ids") or []) if state.get("scope", "all") == "single" else None
    logger.info("augment_node: low confidence — augmenting context (primary=%s)", primary)

    # transparency_augmented tells synthesize_node to report the retry.
    outcome: dict = {"retry_attempted": True, "transparency_augmented": True}
    try:
        new_chunks, new_lines = await _complementary_context(primary, question, doc_ids)
    except Exception:
        logger.warning("augment_node: augmentation failed", exc_info=True)
        return outcome

    chunks = list(state.get("chunks") or []) + new_chunks
    section_context = state.get("section_context") or ""
    if new_lines:
        supplement = "Knowledge graph supplement:\n" + "\n".join(new_lines)
        section_context = f"{section_context}\n\n{supplement}" if section_context else supplement

    logger.info(
        "augment_node: added %d chunks + %d graph lines (total chunks now %d)",
        len(new_chunks),
        len(new_lines),
        len(chunks),
    )
    return {"chunks": chunks, "section_context": section_context, **outcome}


async def web_augment_node(state: ChatState) -> dict:
    """Fetch web snippets to supplement low-confidence local answers.

    Fires only when:
      - state['web_enabled'] is True
      - state['confidence'] is 'low' (string value, not float)
      - state['web_calls_used'] < 3 (per-conversation rate limit)

    Returns {} (no-op) when any condition is False.
    Appends snippets to state['web_snippets'], increments web_calls_used.
    Sets retry_attempted=True so confidence_gate_node routes to END on next pass.
    Web snippets are NOT written to DB (privacy invariant).
    """
    web_enabled = state.get("web_enabled", False)
    confidence = state.get("confidence", "high")
    web_calls_used = state.get("web_calls_used", 0)

    if not web_enabled:
        logger.info("web_augment_node: web_enabled=False -- skipping")
        return {}

    if confidence != "low":
        logger.info("web_augment_node: confidence=%s -- skipping (only fires on low)", confidence)
        return {}

    if web_calls_used >= 3:
        logger.info(
            "web_augment_node: rate limit reached (%d/3) -- local-only fallback", web_calls_used
        )
        return {}

    question = state.get("rewritten_question") or state["question"]
    logger.info("web_augment_node: fetching web snippets for query=%r", question[:60])

    snippets: list[dict] = []
    try:
        results = await _web_searcher_module.get_web_searcher().search(question, k=3)
        snippets = [dict(s) for s in results]
    except Exception:
        logger.warning("web_augment_node: web search failed", exc_info=True)
        snippets = []

    if not snippets:
        logger.info("web_augment_node: no web results returned")
        # Still set retry_attempted=True to prevent a second augment loop
        return {"web_calls_used": web_calls_used + 1, "retry_attempted": True}

    # Format snippets as labeled section_context entries
    existing_section_context = state.get("section_context") or ""
    web_lines = [f"[Web: {s['domain']}]\nTitle: {s['title']}\n{s['content']}" for s in snippets]
    web_context = "\n\n".join(web_lines)

    if existing_section_context:
        combined = existing_section_context + "\n\n---\n\n" + web_context
    else:
        combined = web_context

    existing_snippets = list(state.get("web_snippets") or [])
    logger.info(
        "web_augment_node: added %d web snippets (total web_calls_used=%d)",
        len(snippets),
        web_calls_used + 1,
    )
    return {
        "section_context": combined,
        "web_snippets": existing_snippets + snippets,
        "web_calls_used": web_calls_used + 1,
        "retry_attempted": True,  # prevents a second confidence-gate retry loop
    }
