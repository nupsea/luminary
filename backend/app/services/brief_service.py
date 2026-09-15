"""The Brief: what a document says it contains, each claim pinned to a passage of it.

Generated once after ingest from chunk text, never from a summary -- a summary is
a paraphrase, and a claim drawn from one presupposes framings the document never
makes (#66). A claim names its passage by marker and its excerpt is cut from that
chunk by `_resolve_marker_citations`, so the quote is verbatim by construction
(I-33). A claim whose marker names nothing is dropped and counted, so the
resolution rate is a number that can fall.
"""

from __future__ import annotations

import logging
import uuid
from functools import lru_cache

from sqlalchemy import delete, select

from app.database import get_session_factory
from app.exceptions import NotFound
from app.models import BriefModel, ChunkModel, DocumentModel, SectionModel
from app.services.context_packer import pack_context_indexed
from app.services.golden_quality import extract_json_object, is_structural_chunk
from app.services.llm import get_llm_service
from app.services.qa import _resolve_marker_citations
from app.services.text_overlap import NEAR_COPY_SHARE, copied_share

logger = logging.getLogger(__name__)

BRIEF_MAX_CLAIMS = 5

# Sixteen windows of 600 characters is ~2,400 tokens, inside the packer budget, so
# the budget never cuts the sample short -- a cut would drop the END of the
# document, and a Brief of a book's first chapters is a Brief of the wrong thing.
_SAMPLE_CHUNKS = 16
_PROMPT_CHARS_PER_CHUNK = 600
_CONTEXT_TOKEN_BUDGET = 3000

# The prompt's own shape text. A model that echoes these has stated nothing about
# the document, so they are refused by name rather than stored as a thesis or a claim.
THESIS_PLACEHOLDER = "one sentence stating what the document argues or explains"
CLAIM_PLACEHOLDER = "a statement the passage makes"

BRIEF_SYSTEM_PROMPT = (
    "You are given passages sampled from one document. State what the document "
    "contains using only what the passages say, never background knowledge about "
    "the subject. Respond with only this JSON: "
    f'{{"thesis":"{THESIS_PLACEHOLDER}",'
    f'"claims":[{{"text":"{CLAIM_PLACEHOLDER}","source":"S1"}}]}}. '
    f"Give at most {BRIEF_MAX_CLAIMS} claims. Each claim states one thing its one passage "
    "says, keeping close to the passage's own wording: never several facts joined "
    "together, never a detail, number or name the passage does not contain, and never a "
    "line a character speaks -- for a story or a play, say what happens. A claim is about "
    'the subject itself, never about the document ("the text discusses ..." is not a claim). '
    "Each passage is labelled with a marker like [S1]. Write that marker without its "
    'brackets in the claim\'s "source" field -- "S1", not "[S1]" -- and nothing else '
    "beside it. Do not copy passage text into the JSON -- the quote is filled in from "
    "the passage for you."
)
# The writing rules answer what the support judge refused, measured 2026-09-15 over
# 57 claims: judged against the whole chunk rather than the shown excerpt, only 3
# more passed (22 -> 25), so the claims and not the excerpt window were the gap.
# Not `qa.CITATION_RULE`: that rule is written for an answer's citations array, and
# its optional `{"quote": ...}` came back as a separate object inside a claim --
# `{"source":"S1"},{"quote":"..."}}` -- in two of seven unparseable replies.


def _is_placeholder(text: str, placeholder: str) -> bool:
    return " ".join(text.lower().strip(" .\"'").split()) == placeholder


def _prompt_window(text: str) -> str:
    if len(text) <= _PROMPT_CHARS_PER_CHUNK:
        return text
    return text[:_PROMPT_CHARS_PER_CHUNK].rsplit(" ", 1)[0]


def _sample_evenly(items: list, limit: int) -> list:
    if len(items) <= limit:
        return items
    step = len(items) / limit
    return [items[int(i * step)] for i in range(limit)]


class BriefService:
    async def _load_chunks(self, document_id: str) -> tuple[str, list[dict]]:
        async with get_session_factory()() as session:
            doc = await session.get(DocumentModel, document_id)
            if doc is None:
                raise NotFound(f"document {document_id} not found")
            rows = (
                await session.execute(
                    select(
                        ChunkModel.id,
                        ChunkModel.text,
                        ChunkModel.section_id,
                        ChunkModel.page_number,
                        ChunkModel.pdf_page_number,
                        ChunkModel.pdf_page_label,
                        ChunkModel.start_time,
                        SectionModel.heading,
                    )
                    .outerjoin(SectionModel, SectionModel.id == ChunkModel.section_id)
                    .where(ChunkModel.document_id == document_id)
                    .order_by(ChunkModel.chunk_index)
                )
            ).all()

        content = [r for r in rows if r.text and not is_structural_chunk(r.text)]
        sampled = _sample_evenly(content or [r for r in rows if r.text], _SAMPLE_CHUNKS)
        chunks = [
            {
                "chunk_id": r.id,
                "document_id": document_id,
                "text": _prompt_window(r.text),
                "own_text": r.text,
                "section_id": r.section_id,
                "section_heading": r.heading or "",
                "page": r.pdf_page_number or r.page_number or 0,
                "pdf_page_number": r.pdf_page_number,
                "pdf_page_label": r.pdf_page_label,
                "start_time": r.start_time,
                # Equal scores keep the packer in reading order.
                "score": 1.0,
            }
            for r in sampled
        ]
        return doc.title or "", chunks

    async def generate(self, document_id: str, model: str | None = None) -> dict | None:
        """Generate and store the Brief. Returns it, or None when nothing could be read."""
        title, chunks = await self._load_chunks(document_id)
        if not chunks:
            logger.info("brief: no chunks for %s", document_id)
            return None

        context, emitted = pack_context_indexed(chunks, token_budget=_CONTEXT_TOKEN_BUDGET)
        raw = await get_llm_service().generate(
            context,
            system=BRIEF_SYSTEM_PROMPT,
            model=model,
            background=True,
            # Unconstrained, qwen3.5:4b returned no parseable Brief for 12 of 26
            # corpus generations over two runs, each a JSON syntax error: a comma
            # inside a string, a stray bracket, a second object after a literal
            # `</think>`. Constrained, 1 of 13 in each of two runs. The grammar
            # rules out syntax between tokens but not a string that never closes:
            # both remaining failures opened `"source":"[S8]}` and ran until cut.
            response_format={"type": "json_object"},
        )
        try:
            parsed = extract_json_object(str(raw))
        except ValueError as exc:
            # The whole reply, not its head: a local model's JSON breaks past the
            # first line, and a 200-character cut hid every one of these (I-43).
            logger.warning(
                "brief: unparseable response for %s (%s): %.4000r", document_id, exc, raw
            )
            return None

        thesis = str(parsed.get("thesis") or "").strip()
        if not thesis or _is_placeholder(thesis, THESIS_PLACEHOLDER):
            thesis = ""

        # The resolver keeps only what a chat chip shows; the reader needs the rest
        # of the chunk's locus to move to the passage (section, PDF page, moment).
        by_id = {c["chunk_id"]: c for c in chunks}
        raw_claims = parsed.get("claims")
        proposed = raw_claims[:BRIEF_MAX_CLAIMS] if isinstance(raw_claims, list) else []
        claims: list[dict] = []
        unresolved = 0
        for item in proposed:
            text = str(item.get("text") or "").strip() if isinstance(item, dict) else ""
            source = item.get("source") if isinstance(item, dict) else None
            if not text or _is_placeholder(text, CLAIM_PLACEHOLDER) or source is None:
                unresolved += 1
                continue
            resolved, missing = _resolve_marker_citations(
                [{"source": source, "quote": item.get("quote") or ""}],
                emitted,
                {document_id: title},
                answer=text,
            )
            cite = resolved[0] if resolved else None
            if missing or cite is None or not cite.get("chunk_id") or not cite.get("excerpt"):
                unresolved += 1
                continue
            # Left out, and not counted as unresolved: it named a real passage, then
            # only repeated it. What was left this way is proposed - unresolved - kept.
            if copied_share(text, cite["excerpt"]) >= NEAR_COPY_SHARE:
                continue
            source_chunk = by_id[cite["chunk_id"]]
            claims.append(
                {
                    "text": text,
                    "chunk_id": cite["chunk_id"],
                    "excerpt": cite["excerpt"],
                    "section_heading": cite["section_heading"],
                    "page": cite["page"],
                    "section_id": source_chunk["section_id"],
                    "pdf_page_number": source_chunk["pdf_page_number"],
                    "pdf_page_label": source_chunk["pdf_page_label"],
                    "start_time": source_chunk["start_time"],
                }
            )

        row = BriefModel(
            id=str(uuid.uuid4()),
            document_id=document_id,
            thesis=thesis or None,
            claims=claims,
            claims_proposed=len(proposed),
            claims_unresolved=unresolved,
            model=model,
        )
        async with get_session_factory()() as session:
            await session.execute(delete(BriefModel).where(BriefModel.document_id == document_id))
            session.add(row)
            await session.commit()
        logger.info(
            "brief: stored for %s (%d of %d claims resolved)",
            document_id,
            len(claims),
            len(proposed),
        )
        return _to_dict(row)

    async def get(self, document_id: str) -> dict | None:
        async with get_session_factory()() as session:
            if await session.get(DocumentModel, document_id) is None:
                raise NotFound(f"document {document_id} not found")
            row = (
                await session.execute(
                    select(BriefModel)
                    .where(BriefModel.document_id == document_id)
                    .order_by(BriefModel.created_at.desc())
                    .limit(1)
                )
            ).scalar_one_or_none()
        return _to_dict(row) if row else None


def _to_dict(row: BriefModel) -> dict:
    return {
        "thesis": row.thesis,
        "claims": row.claims or [],
        "claims_proposed": row.claims_proposed,
        "claims_unresolved": row.claims_unresolved,
        "created_at": row.created_at,
    }


@lru_cache(maxsize=1)
def get_brief_service() -> BriefService:
    return BriefService()
