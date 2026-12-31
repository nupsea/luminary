"""Bloom-progressive chat suggestion generation with LLM + dedup"""

import json
import logging
import re
import uuid
from datetime import UTC, datetime
from functools import lru_cache

from app.config import get_settings
from app.database import get_session_factory
from app.models import ChatSuggestionHistoryModel
from app.repos.suggestion_repo import SuggestionRepo
from app.repos.summary_repo import SummaryRepo
from app.services.llm import LLMUnavailableError, get_llm_service
from app.services.llm_admission import YieldedToInteractive, run_yielding_to_interactive
from app.services.prompt_spec import NO_FENCES, PromptSpec, render_for
from app.services.qa import _excerpt_is_grounded, _normalize_for_match
from app.services.retriever import get_retriever, relevant_rerank_logit
from app.services.settings_service import get_rerank_enabled
from app.types import ScoredChunk

logger = logging.getLogger(__name__)

# Bloom levels name a depth of understanding; they are NOT phrasing instructions.
# Putting the taxonomy verb in the prompt ("generate questions at level 5
# (Evaluate)") made a small local model write exam papers -- "Evaluate how X's
# reliance on Y can be advantageous", which no reader would ever type, and which
# reads to the intent classifier as a learner's explanation awaiting a grade.
# The level selects a description of what the question should reach for; the word
# itself never leaves this module.
_LEVEL_GUIDANCE = {
    2: "Ask what the main ideas mean and how they work.",
    3: "Ask how the ideas would play out in a specific, concrete situation.",
    4: "Ask how the ideas relate to each other, or why the material makes the choices it does.",
    5: "Ask where an approach breaks down, and what it is traded off against.",
}

_STYLE_RULES = (
    "Write each question the way a curious reader would type it into a chat box: "
    "short, plain, and specific. Do not open with a command verb and do not address "
    "the reader -- a question asks for something, it never assigns a task. "
    "Every question must be answerable from the material shown below; never ask about "
    "something that is not there. "
    "Ground questions strictly on what the text says -- do not attach an entity name to "
    "general concepts or architectures unless the passage explicitly states that entity "
    "uses or implements them."
)

SUGGESTION_SPEC = PromptSpec(
    task="suggestions",
    contract=(
        "You are helping someone study a document they are reading. "
        "Write exactly 6 questions they could ask about it.\n"
        "{guidance}\n"
        f"{_STYLE_RULES}\n"
        "These topics are already covered -- prefer different ones: {history}\n\n"
        "Each passage is labelled like [P1]. For every question, name the passage that "
        "answers it and copy, word for word, the words in that passage that answer it. "
        "The labels are for you; never mention one in a question.\n\n"
        "Output a JSON array of objects with keys 'question', 'depth' "
        "(integer, always {bloom_level}), 'source' (the passage label) and 'evidence' "
        "(the copied words)."
    ),
    accommodations=(NO_FENCES,),
)

# A question is shown only when its evidence is text of the passage it names (#66).
# The floor is the flashcard quote floor: "def add(a, b):" is checkable, "the author"
# proves nothing.
_MIN_EVIDENCE_CHARS = 12
# A chunk this short is a heading, a caption or a nav line, not text to ask about.
_MIN_PASSAGE_CHARS = 200


_PASSAGE_LABEL = re.compile(r"\bP\d+\b")


def _quoted_from(item: dict, passages: list[str]) -> bool:
    """Whether the question's evidence is text of the passage it names.

    The question itself must not name a label: "[P3]" exists only in the prompt, so a
    question about "P3" means nothing to a reader. A label the document's own text
    uses ("P1 incidents") is the document's vocabulary and stays.
    """
    labels = _PASSAGE_LABEL.findall(str(item.get("question", "")))
    if any(not any(re.search(rf"\b{label}\b", p) for p in passages) for label in labels):
        return False
    match = re.fullmatch(r"\[?P(\d+)\]?", str(item.get("source", "")).strip(), re.IGNORECASE)
    evidence = str(item.get("evidence", ""))
    if not match or len(evidence.strip()) < _MIN_EVIDENCE_CHARS:
        return False
    index = int(match.group(1)) - 1
    if not 0 <= index < len(passages):
        return False
    return _excerpt_is_grounded(evidence, _normalize_for_match(passages[index]))


def _user_prompt(
    document_id: str | None, summary: str, entity_names: list[str], passages: list[str] | None
) -> str:
    entities = ", ".join(entity_names[:10])
    if document_id is None:
        return (
            f"Passages from across the documents:\n{summary[:4000]}\n\n"
            f"Key entities: {entities}\n\n"
            f"Write the 6 questions."
        )
    if passages:
        grounding = "\n\n".join(f"[P{i}] {p}" for i, p in enumerate(passages, 1))
    else:
        grounding = summary[:3000]
    return _USER_PROMPT.format(passages=grounding, entities=entities)


def _keep_quoted(candidates: list[dict], passages: list[str], document_id: str) -> list[dict]:
    quoted = [c for c in candidates if _quoted_from(c, passages)]
    logger.info(
        "suggestions: %d of %d candidates quote their passage for doc=%s",
        len(quoted),
        len(candidates),
        document_id,
    )
    return quoted


# What Ask retrieves for a question scoped to one document (search_node's k).
_ASK_K = 10


def _unanswerable(candidate: dict, chunks: list[ScoredChunk]) -> str | None:
    """Why Ask could not answer *candidate* from what it retrieves for it, or None.

    A question quoting its passage can still be one Ask fails on: retrieval does not reach
    the passage (the Odyssey's cattle, d2l's forward propagation), or nothing it reaches is
    relevant to what the question presupposes ("Calypso's husband"). Either way the answer
    reads "not in the text", for a question the product itself offered (#66).
    """
    evidence = str(candidate.get("evidence", ""))
    if not any(_excerpt_is_grounded(evidence, _normalize_for_match(c.text)) for c in chunks):
        return "retrieval does not reach its evidence"
    logits = [c.rerank_score for c in chunks if c.rerank_score is not None]
    if logits and max(logits) < relevant_rerank_logit():
        return f"nothing retrieved is relevant (best logit {max(logits):.2f})"
    return None


async def _keep_answerable(candidates: list[dict], document_id: str) -> list[dict]:
    """The candidates Ask's own retrieval answers, run as Ask runs it for this document.

    A check that cannot run keeps every candidate: the quote check has already passed them,
    and an unreachable vector store must not empty the chips.
    """
    try:
        async with get_session_factory()() as session:
            rerank = await get_rerank_enabled(session)
        retriever = get_retriever()
        retrieved = [
            await retriever.retrieve(c["question"], [document_id], k=_ASK_K, rerank=rerank)
            for c in candidates
        ]
    except Exception:
        logger.warning(
            "suggestions: answerability check failed for doc=%s", document_id, exc_info=True
        )
        return candidates
    kept = []
    for candidate, chunks in zip(candidates, retrieved, strict=True):
        why = _unanswerable(candidate, chunks)
        if why:
            logger.info("suggestions: dropped %r: %s", candidate["question"][:80], why)
            continue
        kept.append(candidate)
    return kept


def _system_prompt() -> str:
    return render_for(SUGGESTION_SPEC, "background")


_USER_PROMPT = (
    "Passages from the document:\n{passages}\n\nKey entities: {entities}\n\nWrite the 6 questions."
)

CROSS_DOC_SUGGESTION_SPEC = PromptSpec(
    task="suggestions_cross_doc",
    contract=(
        "You are helping someone study their own library. Write exactly 6 questions "
        "that connect ideas across the documents shown.\n"
        "{guidance}\n"
        f"{_STYLE_RULES}\n"
        "These topics are already covered -- prefer different ones: {history}\n\n"
        "Output a JSON array of objects with keys 'question' and 'depth' "
        "(integer, always {bloom_level})."
    ),
    accommodations=(NO_FENCES,),
)


def _cross_doc_system() -> str:
    return render_for(CROSS_DOC_SUGGESTION_SPEC, "background")


# Words that carry no subject matter. Only used to reduce past questions to the
# topics they covered -- see _history_topics.
_TOPIC_STOPWORDS: frozenset[str] = frozenset(
    {
        "what",
        "when",
        "where",
        "which",
        "whose",
        "does",
        "define",
        "extent",
        "that",
        "this",
        "these",
        "those",
        "there",
        "their",
        "them",
        "they",
        "with",
        "from",
        "into",
        "about",
        "would",
        "could",
        "should",
        "have",
        "been",
        "being",
        "then",
        "than",
        "some",
        "such",
        "used",
        "using",
        "your",
        "ways",
        "role",
        "make",
        "makes",
        "made",
        "given",
        "specific",
        "between",
        "within",
        "across",
        "under",
        "over",
        "more",
        "most",
        "less",
        "other",
        "another",
        "each",
        "both",
        "also",
        "however",
        "while",
        "explain",
        "describe",
        "discuss",
        "compare",
        "contrast",
        "evaluate",
        "assess",
        "critique",
        "analyze",
        "analyse",
        "summarize",
        "summarise",
        "important",
        "significance",
        "significant",
        "influence",
        "impact",
        "advantages",
        "disadvantages",
        "effectively",
        "effective",
    }
)


def _history_topics(history: list[str], limit: int = 20) -> list[str]:
    """Reduce past questions to bare topic words.

    The prompt used to carry the previous questions verbatim under "avoid
    these". On a document with a long history that is dozens of in-context
    exemplars, and a small model copies their register -- which is how exam
    phrasing survived being removed from the instructions. Topics preserve the
    avoid-signal and carry no phrasing to imitate.
    """
    topics: list[str] = []
    for question in history:
        for word in re.findall(r"[a-z][a-z'\-]{3,}", question.lower()):
            if word in _TOPIC_STOPWORDS:
                continue
            if word not in topics:
                topics.append(word)
    return topics[:limit]


def _jaccard_similarity(a: str, b: str) -> float:
    """Word-level Jaccard similarity between two strings."""
    set_a = set(a.lower().split())
    set_b = set(b.lower().split())
    if not set_a or not set_b:
        return 0.0
    return len(set_a & set_b) / len(set_a | set_b)


def _depth_of(item: dict) -> int:
    """Read the level off a parsed item.

    The wire key is 'depth' so the taxonomy word never appears in the prompt;
    'bloom_level' stays accepted because it is the column name and older models
    still echo it.
    """
    raw = item.get("depth", item.get("bloom_level", 2))
    try:
        return int(raw)
    except (TypeError, ValueError):
        return 2


def _items_from(result: object) -> list[dict]:
    """Normalise a parsed JSON array into question records."""
    if not isinstance(result, list):
        return []
    return [
        {
            "question": str(item.get("question", "")),
            "bloom_level": _depth_of(item),
            "source": item.get("source"),
            "evidence": item.get("evidence"),
        }
        for item in result
        if isinstance(item, dict) and item.get("question")
    ]


# A question the model wrote bare, without its opening quote and often its closing one too:
#   {"question": Why does Iceberg belong early?", "depth": 2, ...}
# Its value runs to the next key or the end of the object. A quoted value never matches.
_BARE_QUESTION = re.compile(
    r'("question"\s*:\s*)(?!["\s]|null\b)([^\n]*?)"?(?=\s*(?:,\s*"[a-z_]+"\s*:|\}))'
)


def _requote_questions(text: str) -> str:
    return _BARE_QUESTION.sub(lambda m: m.group(1) + json.dumps(m.group(2).strip()), text)


def _parse_questions(raw: str) -> list[dict]:
    """Parse LLM JSON output into list of {question, bloom_level}.

    Small local models routinely emit six well-formed objects and then simply
    stop, never closing the array. Strict parsing and the bracket-match fallback
    both need the closing "]", so every one of those responses scored as zero
    candidates and fell back to templates -- the suggestion feature looked like
    it was off. The last stage salvages whole objects from an unterminated array,
    mirroring the truncated-citations salvage in the QA path.

    qwen2.5:14b also leaves the quotes off a question's value, every question in the
    reply alike, in about one reply in five; no stage could read any of them.
    """
    if not raw:
        return []
    cleaned = _requote_questions(re.sub(r"```[^\n]*\n?", "", raw).strip())

    try:
        items = _items_from(json.loads(cleaned))
        if items:
            return items
    except (json.JSONDecodeError, ValueError):
        pass

    match = re.search(r"\[.*\]", cleaned, re.DOTALL)
    if match:
        try:
            items = _items_from(json.loads(match.group(0)))
            if items:
                return items
        except (json.JSONDecodeError, ValueError):
            pass

    salvaged: list[dict] = []
    for obj in re.findall(r"\{[^{}]*\}", cleaned):
        try:
            parsed = json.loads(obj)
        except (json.JSONDecodeError, ValueError):
            continue
        salvaged.extend(_items_from([parsed]))
    return salvaged


class SuggestionService:
    """Generates Bloom-progressive, LLM-powered chat suggestions with dedup."""

    async def get_target_bloom_level(self, document_id: str | None) -> int:
        """Question depth: starts at 2, +1 per 4 asked. Ceiling=5.

        The ladder used to run the other way -- a document you had never opened
        led with level 5, so first contact with new material was a demand to
        evaluate it. Depth is earned by engagement, so it climbs.
        """
        async with get_session_factory()() as session:
            asked_count = await SuggestionRepo(session).count_asked(document_id)

        # Level 6 ("Create") is deliberately unreachable: the chat answers from
        # the learner's own documents, and a create-level task has no grounded
        # answer to retrieve.
        level = 2 + (asked_count // 4)
        return min(level, 5)

    async def get_recent_history(self, document_id: str | None, limit: int = 50) -> list[str]:
        """Return recent suggestion texts for dedup."""
        async with get_session_factory()() as session:
            return await SuggestionRepo(session).recent_texts(document_id, limit)

    async def get_executive_summary(self, document_id: str) -> str | None:
        """Fetch executive summary for a document."""
        async with get_session_factory()() as session:
            summary = await SummaryRepo(session).latest(document_id, "executive")
            return summary.content if summary else None

    async def get_grounding_passages(self, document_id: str, limit: int = 6) -> list[str]:
        """The document's own text, sampled evenly across it, for question generation.

        Never summaries: a summary is a paraphrase, and questions written from one
        presupposed framings the document never makes (#66).
        """
        async with get_session_factory()() as session:
            chunks = await SummaryRepo(session).chunks(document_id)
        texts = [c.text for c in chunks if c.text]
        passages = [t for t in texts if len(t) >= _MIN_PASSAGE_CHARS] or texts

        if len(passages) > limit:
            step = len(passages) / limit
            passages = [passages[int(i * step)] for i in range(limit)]
        return [p[:800] for p in passages]

    async def get_multi_doc_summaries(self, limit: int = 5) -> str:
        """The latest executive summary of up to `limit` live documents, for cross-doc context."""
        async with get_session_factory()() as session:
            summaries = await SummaryRepo(session).latest_executive_summaries(limit)
        return "\n---\n".join(summaries)

    def filter_near_duplicates(
        self,
        candidates: list[dict],
        history: list[str],
        threshold: float = 0.7,
    ) -> list[dict]:
        """Remove candidates that are near-duplicates of history items."""
        filtered = []
        for c in candidates:
            q = c["question"]
            is_dup = any(_jaccard_similarity(q, h) > threshold for h in history)
            if not is_dup:
                filtered.append(c)
        return filtered

    async def persist_shown(
        self,
        suggestions: list[dict],
        document_id: str | None,
    ) -> list[dict]:
        """Persist shown suggestions to history and return with IDs."""
        factory = get_session_factory()
        results = []
        async with factory() as session:
            for s in suggestions:
                row_id = str(uuid.uuid4())
                row = ChatSuggestionHistoryModel(
                    id=row_id,
                    document_id=document_id,
                    suggestion_text=s["question"],
                    bloom_level=s["bloom_level"],
                    was_asked=False,
                    shown_at=datetime.now(UTC),
                    session_id=None,
                )
                session.add(row)
                results.append({"id": row_id, "text": s["question"]})
            await session.commit()
        return results

    async def mark_asked(self, suggestion_id: str) -> bool:
        """Mark a suggestion as asked. Returns True if found."""
        async with get_session_factory()() as session:
            found = await SuggestionRepo(session).mark_asked(suggestion_id)
            await session.commit()
        return found

    async def _usable(
        self,
        raw: str,
        document_id: str | None,
        passages: list[str] | None,
        history: list[str],
    ) -> list[dict]:
        """The parsed questions that quote their passage, are new, and Ask can answer."""
        parsed = _parse_questions(raw)
        if document_id is not None and passages:
            quoted = _keep_quoted(parsed, passages, document_id)
            new = self.filter_near_duplicates(quoted, history)
            kept = await _keep_answerable(new, document_id) if new else []
        else:
            quoted = new = self.filter_near_duplicates(parsed, history)
            kept = new
        # An empty return falls back to templates at the caller. That fallback was
        # silent, so a model emitting unparseable JSON looked identical to a document
        # with nothing to ask about; each stage's count says which one emptied it.
        if not kept:
            logger.info(
                "suggestions: no usable candidates for doc=%s "
                "(parsed=%d, quoted=%d, new=%d, answerable=0, raw_chars=%d)",
                document_id,
                len(parsed),
                len(quoted),
                len(new),
                len(raw or ""),
            )
        return kept[:6]

    async def generate_suggestions(
        self,
        document_id: str | None,
        summary: str,
        entity_names: list[str],
        target_bloom: int,
        passages: list[str] | None = None,
    ) -> list[dict]:
        """Call LLM to generate questions at the target depth. Returns parsed list."""
        history = await self.get_recent_history(document_id)
        topics = _history_topics(history)
        history_text = ", ".join(topics) if topics else "(none)"
        guidance = _LEVEL_GUIDANCE.get(target_bloom, _LEVEL_GUIDANCE[2])

        system = (_system_prompt() if document_id is not None else _cross_doc_system()).format(
            guidance=guidance,
            bloom_level=target_bloom,
            history=history_text,
        )
        user = _user_prompt(document_id, summary, entity_names, passages)

        try:
            # Abandoned if the user ends up waiting on it. Suggestions are the
            # one LLM call here that is safe to lose: they are regenerable, and
            # an empty return already means "templates answer instead" at both
            # callers. Nothing is persisted until after this returns, so a
            # cancelled call leaves no half-written state.
            raw = await run_yielding_to_interactive(
                get_llm_service().complete(
                    messages=[
                        {"role": "system", "content": system},
                        {"role": "user", "content": user},
                    ],
                    temperature=0.7,
                    background=True,
                ),
                after_seconds=get_settings().LLM_BACKGROUND_YIELD_AFTER_SECONDS,
            )
        except YieldedToInteractive:
            logger.info(
                "suggestions: abandoned for doc=%s so a waiting question could have "
                "the slot; templates answer instead",
                document_id,
            )
            return []
        try:
            return await self._usable(raw, document_id, passages, history)
        except LLMUnavailableError:
            logger.warning("LLM unavailable for suggestion generation; falling back to templates")
            raise


@lru_cache
def get_suggestion_service() -> SuggestionService:
    return SuggestionService()
