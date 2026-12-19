"""teach_back_node (intent='teach_back').

Evaluates the learner's explanation against retrieved passages and returns a
__card__ sentinel string, so stream_answer() emits a structured SSE card. It
routes directly to END (bypass synthesize + confidence) because the card is
fully formed here. Asking the learner first is the reader's Study mode (#629),
not an intent.
"""

import json
import logging

from app.services.llm import LLMUnavailableError, get_llm_service
from app.services.retriever import get_retriever
from app.types import ChatState, ScoredChunk

logger = logging.getLogger(__name__)


_TEACH_BACK_SYSTEM = (
    "You are a learning coach. The learner explained a concept in their own words. "
    "Identify: (a) what they got right, (b) specific misconceptions (things stated that are "
    "factually wrong), (c) important gaps (key aspects not mentioned). "
    "Be specific -- name exact concepts. Do not re-explain the whole topic. "
    "Structure response as JSON: "
    '{"correct": ["..."], "misconceptions": ["..."], "gaps": ["..."], '
    '"encouragement": "one sentence of genuine encouragement"}'
)


async def teach_back_node(state: ChatState) -> dict:
    """Evaluate the user's explanation against authoritative passages.

    (1) Retrieves k=5 chunks relevant to the explanation.
    (2) Calls LiteLLM (non-streaming) with a learning coach prompt.
    (3) Parses JSON response; on parse failure returns fallback card.
    (4) On Ollama offline: returns card with 'error' field.

    Routes directly to END -- card answers bypass synthesize/confidence nodes.
    """
    doc_ids = state.get("doc_ids") or []
    document_id = doc_ids[0] if doc_ids else None
    question = state["question"]

    logger.info("teach_back_node: document_id=%s", document_id)

    # Use first 150 chars of the explanation as retrieval query
    retrieval_query = question[:150]

    chunks_retrieved: list[ScoredChunk] = []
    try:
        retriever = get_retriever()
        filter_ids = [document_id] if document_id else None
        chunks_retrieved = await retriever.retrieve(retrieval_query, filter_ids, k=5)
    except Exception:
        logger.warning("teach_back_node: retrieval failed", exc_info=True)

    passages = "\n---\n".join(c.text for c in chunks_retrieved[:5])[:3000]
    user_msg = f"LEARNER EXPLANATION:\n{question}\n\nAUTHORITATIVE PASSAGES:\n{passages}"

    fallback_card = {
        "type": "teach_back_result",
        "correct": [],
        "misconceptions": [],
        "gaps": [],
        "encouragement": "I had trouble analyzing your explanation. Try rephrasing.",
        "error_detail": "Could not parse evaluation",
        "document_id": document_id or "",
    }

    try:
        text = (
            await get_llm_service().complete(
                messages=[
                    {"role": "system", "content": _TEACH_BACK_SYSTEM},
                    {"role": "user", "content": user_msg},
                ],
                temperature=0.3,
            )
        ).strip()

        if text.startswith("```"):
            text = text.split("\n", 1)[-1].strip()
            if text.endswith("```"):
                text = text[: text.rfind("```")].strip()

        try:
            parsed = json.loads(text)
        except json.JSONDecodeError:
            logger.warning("teach_back_node: JSON parse failed, using fallback")
            return {"answer": "__card__" + json.dumps(fallback_card), "chunks": []}

        card = {
            "type": "teach_back_result",
            "correct": parsed.get("correct") or [],
            "misconceptions": parsed.get("misconceptions") or [],
            "gaps": parsed.get("gaps") or [],
            "encouragement": parsed.get("encouragement") or "Good effort!",
            "document_id": document_id or "",
        }
        return {"answer": "__card__" + json.dumps(card), "chunks": []}

    except LLMUnavailableError:
        logger.warning("teach_back_node: LLM unavailable")
        card = {
            "type": "teach_back_result",
            "correct": [],
            "misconceptions": [],
            "gaps": [],
            "encouragement": "",
            "document_id": document_id or "",
            "error": "LLM unavailable. Check Settings.",
        }
        return {"answer": "__card__" + json.dumps(card), "chunks": []}

    except Exception:
        logger.warning("teach_back_node: LLM call failed", exc_info=True)
        return {"answer": "__card__" + json.dumps(fallback_card), "chunks": []}
