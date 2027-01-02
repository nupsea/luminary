"""synthesize_node and its citation/contradiction helpers.

synthesize_node prepares the LLM prompt + system prompt and stores
them in state as `_llm_prompt` and `_system_prompt` *without* calling
the LLM. `stream_answer()` runs the LLM streaming so the first SSE
token event reaches the client as soon as the LLM emits it (not after
the whole response is buffered).

Pass-through behaviour: if a strategy node already set a non-empty
`answer` (e.g. summary_node with a cached executive summary), this
node returns {} so stream_answer() emits the existing answer.
"""

import logging

from app.config import get_settings
from app.database import get_session_factory
from app.repos.document_repo import ChunkLocation, DocumentRepo, fetch_chunk_locations
from app.repos.image_repo import ImageRepo
from app.runtime.chat_nodes._shared import _get_system_prompt
from app.services import graph as _graph_module  # indirect: get_graph_service is patched
from app.services.context_packer import pack_context_indexed, resolve_context_budget, token_estimate
from app.services.qa import (
    CITATION_MIN_SCORE,
    CITATION_REL_RATIO,
    MAX_CITATIONS,
    QA_NOTES_RECENT_SYSTEM_PROMPT,
    _excerpt_from_chunk,
    _should_use_summary,
)
from app.services.retriever import relevant_rerank_logit
from app.services.summarizer import get_summarization_service
from app.types import ChatState, TransparencyInfo

logger = logging.getLogger(__name__)


def _cap_text_tokens(text: str, token_cap: int) -> str:
    """Trim *text* to *token_cap* tokens on a word boundary.

    Counted, not estimated from words: a screenshot of a script runs to three tokens a
    word. Applied to the OPTIONAL prompt injections only -- never to the packed chunk
    context, because an `[S3]` marker the model is told to cite must still have its
    passage present when the citation is resolved (I-33).
    """
    if token_cap <= 0 or not text:
        return text
    count = token_estimate(text)
    if count <= token_cap:
        return text
    words = text.split()
    while words and count > token_cap:
        words = words[: min(len(words) - 1, int(len(words) * token_cap / count))]
        count = token_estimate(" ".join(words))
    return " ".join(words) + " ..."


def _retrieval_confidence(chunks: list[dict]) -> str:
    """'low' when nothing relevant came back, 'unknown' when no reranker scored it (I-73)."""
    if not chunks:
        return "low"
    logits = [c["rerank_score"] for c in chunks if c.get("rerank_score") is not None]
    if not logits:
        return "unknown"
    return "high" if max(logits) >= relevant_rerank_logit() else "low"


# Cap injected visual descriptions so they inform the answer without crowding out
# the retrieved prose. image_ids are already scoped to the answer's documents by
# HybridRetriever.retrieve_with_images.
_MAX_IMAGE_CONTEXT = 4


async def _fetch_image_context(image_ids: list[str], doc_titles: dict[str, str]) -> str:
    """Format vision-analyzed image descriptions as a labeled context block.

    Skips decorative images (no informational content). Returns "" when no
    described, non-decorative images are found so the prompt is unchanged.
    """
    if not image_ids:
        return ""
    async with get_session_factory()() as session:
        images = await ImageRepo(session).described_by_ids(image_ids)

    if not images:
        return ""

    # Preserve retrieval rank: image_ids arrive best-first from the retriever.
    order = {iid: i for i, iid in enumerate(image_ids)}
    images.sort(key=lambda im: order.get(im.id, len(order)))

    lines: list[str] = []
    for img in images[:_MAX_IMAGE_CONTEXT]:
        title = doc_titles.get(img.document_id, "")
        kind = (img.image_type or "image").replace("_", " ")
        where = f" | Document: {title}" if title else ""
        lines.append(f"[Figure ({kind}){where}]\n{img.description}")

    return "The following figures appear in the source material:\n\n" + "\n\n".join(lines)


async def _fetch_doc_titles_for_chunks(chunks_dicts: list[dict]) -> dict[str, str]:
    doc_ids = list({c["document_id"] for c in chunks_dicts if c.get("document_id")})
    if not doc_ids:
        return {}
    async with get_session_factory()() as session:
        return await DocumentRepo(session).titles(doc_ids)


async def _fetch_section_ids_and_pages_for_chunks(
    chunk_ids: list[str],
) -> dict[str, tuple[str | None, int | None]]:
    """Return {chunk_id: (section_id, pdf_page_number, pdf_page_label, heading)}.

    Kept as a name because `chat_graph` re-exports it. The query itself lives in
    the repo layer so the `/qa` citation path resolves location identically --
    the two lists render side by side under one answer and must not disagree
    about which section a chunk is in.
    """
    return await fetch_chunk_locations(chunk_ids)


async def _fetch_contradiction_context(doc_ids: list[str]) -> str:
    """Return a formatted context block of SAME_CONCEPT contradictions for the given documents.

    Fetches SAME_CONCEPT edges with contradiction=True that involve any of the given doc_ids.
    Looks up publication_year to include '[YYYY source preferred]' when available.
    Returns empty string if no contradictions exist or on any error.
    Caps output at 3 contradictions to avoid prompt bloat.
    """

    try:
        svc = _graph_module.get_graph_service()
        relevant = await svc.get_contradiction_edges_for_docs(doc_ids)
        if not relevant:
            return ""

        # Look up publication years for the documents involved
        all_doc_ids: set[str] = set()
        for e in relevant:
            all_doc_ids.add(e["source_doc_id"])
            all_doc_ids.add(e["target_doc_id"])

        doc_years: dict[str, int | None] = {}
        try:
            async with get_session_factory()() as session:
                doc_years = await DocumentRepo(session).publication_years(list(all_doc_ids))
        except Exception:
            logger.debug("_fetch_contradiction_context: year lookup failed", exc_info=True)

        lines: list[str] = ["[Cross-source contradictions detected:]"]
        for e in relevant[:3]:
            prefer = ""
            if e["prefer_source"] == "b":
                year = doc_years.get(e["target_doc_id"])
                prefer = f" [{year} source preferred]" if year else " (newer source preferred)"
            elif e["prefer_source"] == "a":
                year = doc_years.get(e["source_doc_id"])
                prefer = f" [{year} source preferred]" if year else " (first source preferred)"
            lines.append(f'- Concept "{e["name_a"]}": {e["contradiction_note"]}{prefer}')
        return "\n".join(lines)
    except Exception:
        logger.debug("_fetch_contradiction_context failed", exc_info=True)
        return ""


_CONTEXT_SEPARATOR = "\n\n---\n\n"
# ~500 tokens, so the conversation cannot crowd out the retrieved context.
_HISTORY_WORD_CAP = 385

_LIBRARY_ATTRIBUTION_INSTRUCTION = (
    "\n\nThe user is asking about their entire library. "
    "Answer using only the provided passages. "
    "If the passages come from multiple documents, synthesise across them. "
    "Be explicit about which document each point comes from."
)
_VERSION_MISMATCH_INSTRUCTION = (
    "\n\nSome context comes from web sources labeled [Web: ...]. "
    "If the web source mentions a newer version than the local content "
    "(e.g. 'Python 3.12' vs 'Python 3.9'), explicitly note the discrepancy: "
    "'Your book covers X [Local]. The current recommendation is Y [Web: domain].' "
    "In the citations JSON, add version_mismatch=true to any citation where "
    "a version discrepancy is detected between local and web content."
)


def _cap_injection(text: str) -> str:
    return _cap_text_tokens(text, get_settings().QA_SUMMARY_INJECTION_TOKEN_CAP)


def _image_ids(state: ChatState) -> list[str]:
    """The images the question asked about, then the ones retrieval matched."""
    return list(
        dict.fromkeys((state.get("asked_image_ids") or []) + (state.get("image_ids") or []))
    )


async def _with_image_context(context: str, state: ChatState, chunks: list[dict]) -> str:
    """Append figure descriptions, so diagrams inform the answer and not only retrieval."""
    image_ids = _image_ids(state)
    if not image_ids:
        return context
    try:
        image_context = await _fetch_image_context(
            image_ids, await _fetch_doc_titles_for_chunks(chunks)
        )
        if not image_context:
            return context
        image_context = _cap_injection(image_context)
        logger.info("synthesize_node: injected image context (%d chars)", len(image_context))
        return f"{context}{_CONTEXT_SEPARATOR}{image_context}" if context else image_context
    except Exception:
        logger.debug("synthesize_node: image context fetch failed", exc_info=True)
        return context


async def _with_document_summary(context: str, state: ChatState) -> str:
    """Prepend the cached executive summary when one document is asked a summary-like question."""
    doc_ids = state.get("doc_ids")
    if (
        state.get("intent") == "summary"
        or state.get("scope", "all") != "single"
        or not doc_ids
        or not _should_use_summary(state["question"])
    ):
        return context
    try:
        summary = await get_summarization_service()._fetch_cached(doc_ids[0], "executive")
        if not summary:
            return context
        return f"[Document Summary]\n{_cap_injection(summary.content)}{_CONTEXT_SEPARATOR}{context}"
    except Exception:
        logger.warning("synthesize_node: failed to fetch executive summary", exc_info=True)
        return context


async def _with_contradictions(context: str, state: ChatState) -> str:
    """Prepend cross-source contradictions for a library-wide question."""
    doc_ids = state.get("doc_ids")
    if state.get("scope", "all") != "all" or not doc_ids:
        return context
    try:
        contradictions = await _fetch_contradiction_context(doc_ids)
        if not contradictions:
            return context
        contradictions = _cap_injection(contradictions)
        logger.info(
            "synthesize_node: injected contradiction context (%d chars)", len(contradictions)
        )
        return contradictions + _CONTEXT_SEPARATOR + context
    except Exception:
        logger.debug("synthesize_node: contradiction context fetch failed", exc_info=True)
        return context


def _history_block(history: list[dict]) -> str:
    """The most recent turns that fit the word cap, oldest first; "" when none do."""
    kept: list[str] = []
    word_count = 0
    for msg in reversed(history):
        label = "User" if msg.get("role", "") == "user" else "Assistant"
        line = f"{label}: {msg.get('content', '')}"
        word_count += len(line.split())
        if word_count > _HISTORY_WORD_CAP:
            break
        kept.append(line)
    if not kept:
        return ""
    return "Prior conversation (most recent last):\n" + "\n".join(reversed(kept))


def _system_prompt_additions(state: ChatState) -> str:
    additions = ""
    if state.get("scope", "all") == "all" and state.get("intent") in ("factual", "exploratory"):
        additions += _LIBRARY_ATTRIBUTION_INSTRUCTION
    if any(s.get("version_info") for s in state.get("web_snippets") or []):
        additions += _VERSION_MISMATCH_INSTRUCTION
    return additions


def _log_prompt_size(prompt: str, system_prompt: str, context: str, token_budget: int) -> None:
    # Approximate (~1.3 tokens/word): an exact count costs a tokenizer pass per answer.
    approx_tokens = int(len((prompt + system_prompt).split()) * 1.3)
    ceiling = get_settings().QA_PROMPT_TOKEN_CEILING
    if ceiling and approx_tokens > ceiling:
        logger.warning(
            "synthesize_node: prompt ~%d tokens exceeds ceiling %d (context %d chars, "
            "budget %d) -- an injection is outgrowing the context budget",
            approx_tokens,
            ceiling,
            len(context),
            token_budget,
        )
    else:
        logger.info("synthesize_node: prompt ~%d tokens", approx_tokens)


def _citation_dedup_key(chunk_id: str, location: ChunkLocation) -> str:
    """One citation per section, or per page of it in a PDF; an unlinked chunk is its own."""
    if not location.section_id:
        return chunk_id
    if location.pdf_page is not None:
        return f"{location.section_id}:{location.pdf_page}"
    return location.section_id


def _source_citation(
    chunk: dict, location: ChunkLocation, doc_titles: dict[str, str], question: str
) -> dict:
    doc_id = chunk.get("document_id", "")
    doc_title = doc_titles.get(doc_id, "")
    # `own_text` is this chunk alone. `text` can carry a generated summary (I-33), and
    # `source_text` can be joined to a neighbour from the previous section.
    chunk_text = chunk.get("own_text") or chunk.get("source_text") or chunk.get("text", "") or ""
    return {
        "chunk_id": chunk.get("chunk_id", ""),
        "document_id": doc_id,
        "document_title": doc_title,
        "section_id": location.section_id,
        # From the section row first: embed_node writes an empty heading into every vector row.
        "section_heading": (location.heading or chunk.get("section_heading", "") or "").strip(),
        "pdf_page_number": location.pdf_page,
        # The printed page, shown on the chip; navigation uses pdf_page_number.
        "pdf_page_label": location.pdf_page_label,
        "start_time": location.start_time,
        # The reader's highlight fuzzy-matches these words, so they must be the sentence
        # that answers the question, verbatim, not the chunk's opening.
        "section_preview_snippet": _excerpt_from_chunk(
            chunk_text, hint=question, doc_title=doc_title
        ),
    }


async def _collect_source_citations(chunks: list[dict], question: str) -> tuple[list[dict], int]:
    """(citations best-first, distinct sections across all the chunks).

    Chunks scoring far below the best are dropped, but the best source is always kept.
    """
    if not chunks:
        return [], 0
    ranked = sorted(chunks, key=lambda c: c.get("score", 0.0), reverse=True)
    floor = max(CITATION_MIN_SCORE, ranked[0].get("score", 0.0) * CITATION_REL_RATIO)

    locations = await _fetch_section_ids_and_pages_for_chunks(
        [c["chunk_id"] for c in ranked if c.get("chunk_id")]
    )
    doc_titles = await _fetch_doc_titles_for_chunks(ranked)

    citations: list[dict] = []
    seen: set[str] = set()
    for chunk in ranked:
        if len(citations) >= MAX_CITATIONS:
            break
        if citations and chunk.get("score", 0.0) < floor:
            continue
        chunk_id = chunk.get("chunk_id", "")
        location = locations.get(chunk_id) or ChunkLocation(None, None, None, None, None)
        key = _citation_dedup_key(chunk_id, location)
        if key in seen:
            continue
        seen.add(key)
        citations.append(_source_citation(chunk, location, doc_titles, question))

    section_count = len({loc[0] for loc in locations.values() if loc[0] is not None})
    return citations, section_count


def _transparency_info(state: ChatState, chunk_count: int, section_count: int) -> TransparencyInfo:
    """What the retrieval panel shows; stream_answer() adds confidence_level after streaming."""
    augmented = state.get("transparency_augmented", False)
    by_strategy = {"graph_node": "graph_traversal", "comparative_node": "comparative"}
    if state.get("from_summary"):
        strategy_used = "executive_summary" if state.get("scope") == "single" else "library_summary"
    elif augmented:
        strategy_used = "augmented_hybrid"
    else:
        strategy_used = by_strategy.get(state.get("primary_strategy") or "", "hybrid_retrieval")
    return {
        "strategy_used": strategy_used,
        "chunk_count": chunk_count,
        "section_count": section_count,
        "augmented": augmented,
    }


async def synthesize_node(state: ChatState) -> dict:
    """Prepare the LLM prompt for stream_answer(), which makes the streaming call itself.

    Pass-through ({}) when a strategy node already set an answer; {"not_found": True} when
    there are neither chunks nor section_context.
    """
    if state.get("answer", ""):
        logger.info("synthesize_node: answer already set — pass-through, skipping LLM call")
        if not state.get("from_summary"):
            return {}
        return {"confidence": "unknown", "transparency": _transparency_info(state, 0, 0)}

    chunks = state.get("chunks") or []
    section_context = state.get("section_context")
    question = state["question"]
    intent = state.get("intent")

    if not chunks and not section_context:
        logger.info("synthesize_node: no context available — returning not_found")
        return {"not_found": True}

    token_budget, budget_reason = resolve_context_budget()
    logger.info(
        "synthesize_node: intent=%s chunks=%d section_context=%s budget=%d (%s)",
        intent,
        len(chunks),
        "yes" if section_context else "no",
        token_budget,
        budget_reason,
    )

    # Each chunk carries an [S<n>] marker, so a citation's excerpt comes from it (I-33).
    chunks_context, cited_chunks = (
        pack_context_indexed(chunks, token_budget=token_budget) if chunks else ("", [])
    )
    logger.info(
        "synthesize_node: packed %d/%d passages into %d chars at budget %d (%s)",
        len(cited_chunks),
        len(chunks),
        len(chunks_context),
        token_budget,
        budget_reason,
    )

    context = _CONTEXT_SEPARATOR.join(
        part for part in (_cap_injection(section_context or ""), chunks_context) if part
    )
    context = await _with_image_context(context, state, chunks)
    context = await _with_document_summary(context, state)
    context = await _with_contradictions(context, state)

    history_block = _history_block(state.get("conversation_history") or [])
    prompt = f"Context:\n\n{context}\n\nQuestion: {question}"
    if history_block:
        prompt = f"{history_block}\n\n{prompt}"
    system_prompt = (
        QA_NOTES_RECENT_SYSTEM_PROMPT if state.get("notes_recent") else _get_system_prompt(intent)
    )
    _log_prompt_size(prompt, system_prompt, context, token_budget)

    source_citations, section_count = await _collect_source_citations(chunks, question)

    return {
        "_llm_prompt": prompt,
        "_system_prompt": system_prompt + _system_prompt_additions(state),
        # No passages were looked for, so there are none to judge or to look for again.
        "confidence": "unknown" if state.get("from_summary") else _retrieval_confidence(chunks),
        "image_ids": _image_ids(state),
        "source_citations": source_citations,
        "cited_chunks": cited_chunks,
        "transparency": _transparency_info(state, len(chunks), section_count),
        # Shown under the answer: the budget is halved on a slow host (#100), and the
        # reader is told.
        "_context_budget": token_budget,
        "_budget_reason": budget_reason,
        "_passages_sent": len(cited_chunks),
        "_context_chars": len(chunks_context),
    }
