"""Refuses a generated card that repeats one the learner already has, or one from the same call."""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

logger = logging.getLogger(__name__)

_QUESTION_STOP_WORDS = frozenset(
    {
        "what",
        "why",
        "how",
        "when",
        "where",
        "which",
        "who",
        "whom",
        "whose",
        "does",
        "did",
        "are",
        "the",
        "and",
        "that",
        "this",
        "these",
        "those",
        "for",
        "with",
        "from",
        "their",
        "its",
        "can",
        "could",
        "would",
        "might",
        "may",
        "will",
        "should",
        "one",
        "two",
        "three",
        "between",
        "such",
        "than",
        "more",
        "most",
        "also",
        "into",
        "over",
        "after",
        "before",
        "about",
        "been",
        "have",
        "has",
        "had",
        "they",
        "them",
        "some",
        "lead",
        "other",
    }
)


def _stem(word: str) -> str:
    """Lightweight suffix stripping for token overlap."""
    w = word.lower()
    for suffix in ("ing", "tion", "tions", "ies", "ed", "es", "s", "ly", "ment"):
        if w.endswith(suffix) and len(w) - len(suffix) >= 3:
            return w[: -len(suffix)]
    return w


@dataclass(frozen=True)
class _CardTokens:
    words: frozenset[str]
    content: frozenset[str]
    stems: frozenset[str]
    excerpt: str
    excerpt_words: frozenset[str]

    @classmethod
    def of(cls, card: dict) -> _CardTokens:
        words = _words(str(card.get("question", "")).lower())
        content = words - _QUESTION_STOP_WORDS
        excerpt = str(card.get("source_excerpt", "")).strip().lower()
        return cls(
            words=words,
            content=content,
            stems=frozenset(_stem(w) for w in content),
            excerpt=excerpt,
            excerpt_words=_words(excerpt),
        )


def _words(text: str) -> frozenset[str]:
    return frozenset(w for w in re.sub(r"[^\w\s]", "", text).split() if len(w) > 2)


def _overlap(a: frozenset[str], b: frozenset[str], min_words: int = 1) -> float:
    """Jaccard overlap, or 0.0 when either side is too short to judge."""
    if len(a) < min_words or len(b) < min_words:
        return 0.0
    return len(a & b) / len(a | b)


def _same_excerpt(a: _CardTokens, b: _CardTokens) -> bool:
    shorter = min(len(a.excerpt), len(b.excerpt))
    if shorter < 15:
        return False
    if a.excerpt == b.excerpt:
        return True
    if shorter >= 25 and (a.excerpt in b.excerpt or b.excerpt in a.excerpt):
        return True
    return _overlap(a.excerpt_words, b.excerpt_words, min_words=5) >= 0.70


def _asks_the_same(a: _CardTokens, b: _CardTokens) -> bool:
    shared_stems = len(a.stems & b.stems)
    stem_overlap = _overlap(a.stems, b.stems)
    if _same_excerpt(a, b) and (shared_stems >= 2 or stem_overlap >= 0.25):
        return True
    if _overlap(a.words, b.words) >= 0.60 or _overlap(a.content, b.content, min_words=3) >= 0.50:
        return True
    return min(len(a.stems), len(b.stems)) >= 3 and (shared_stems >= 4 or stem_overlap >= 0.45)


def _is_lexical_duplicate(card: dict, kept_cards: Sequence[dict]) -> bool:
    """Return True if candidate card duplicates any card already kept in this call."""
    tokens = _CardTokens.of(card)
    return any(_asks_the_same(tokens, _CardTokens.of(other)) for other in kept_cards)


def _cosine_sims(candidate_vec: Any, pool_vecs: Any) -> Any:
    """Cosine similarity of one vector against every row of a pool."""
    import numpy as np  # noqa: PLC0415

    candidate_norm = candidate_vec / (np.linalg.norm(candidate_vec) + 1e-10)
    pool_norms = pool_vecs / (np.linalg.norm(pool_vecs, axis=1, keepdims=True) + 1e-10)
    return pool_norms @ candidate_norm


def _is_near_duplicate(
    candidate_vec: Any,
    existing_vecs: Any,
    threshold: float = 0.85,
) -> bool:
    """Return True if candidate_vec is within *threshold* cosine similarity of any existing_vec."""
    import numpy as np  # noqa: PLC0415

    return bool(np.any(_cosine_sims(candidate_vec, existing_vecs) >= threshold))


# Within one call the answer is a second axis. The bars are bracketed by real cards: 0.8014/0.7614
# is one fact asked twice, 0.7890/0.7410 is two facts. Never applied to the whole deck, where they
# refuse a median 19.1% of a document's cards, plainly distinct ones included.
_SAME_FACT_QUESTION = 0.78
_SAME_FACT_ANSWER = 0.75


def _repeats_this_call(
    q_vec: Any,
    a_vec: Any,
    call_q: Any,
    call_a: Any,
) -> bool:
    """Return True if this card repeats one already accepted from the same call."""
    import numpy as np  # noqa: PLC0415

    q_sims = _cosine_sims(q_vec, call_q)
    if bool(np.any(q_sims >= 0.85)):
        return True
    if a_vec is None or call_a is None:
        return False
    a_sims = _cosine_sims(a_vec, call_a)
    return bool(np.any((q_sims >= _SAME_FACT_QUESTION) & (a_sims >= _SAME_FACT_ANSWER)))


async def _encode_card_texts(embedder: Any, cards: list[dict]) -> tuple[Any, Any]:
    """Embed candidate questions and answers, in two batches."""
    import numpy as np  # noqa: PLC0415

    questions = [str(c.get("question", "")).strip() for c in cards]
    answers = [str(c.get("answer", "")).strip() for c in cards]
    q_vecs = np.array(await asyncio.to_thread(embedder.encode, questions))
    a_vecs = np.array(await asyncio.to_thread(embedder.encode, answers))
    return q_vecs, a_vecs


def _extend_pool(pool_q: Any, pool_a: Any, q_row: Any, a_row: Any) -> tuple[Any, Any]:
    """Add an accepted candidate to this call's pool, which the next one is compared against."""
    import numpy as np  # noqa: PLC0415

    if pool_q is None:
        return q_row, a_row
    return np.vstack([pool_q, q_row]), np.vstack([pool_a, a_row])


class DuplicateFilter:
    """Keeps the cards that repeat neither the deck nor one this filter already kept."""

    def __init__(self, deck_q: Any, source: str) -> None:
        self._deck_q = deck_q
        self._source = source
        self._kept_q: Any = None
        self._kept_a: Any = None
        self.dropped = 0

    def keep(self, cards: list[dict], vectors: tuple[Any, Any] | None) -> list[dict]:
        """*vectors* are the cards' (question, answer) embeddings; None checks the words alone."""
        kept: list[dict] = []
        for i, card in enumerate(cards):
            if _is_lexical_duplicate(card, kept):
                self._drop(card, "lexical duplicate")
                continue
            if vectors is not None:
                q_vecs, a_vecs = vectors
                if self._repeats(q_vecs[i], a_vecs[i]):
                    self._drop(card, "near-duplicate question")
                    continue
                self._kept_q, self._kept_a = _extend_pool(
                    self._kept_q, self._kept_a, q_vecs[i : i + 1], a_vecs[i : i + 1]
                )
            kept.append(card)
        return kept

    def _repeats(self, q_vec: Any, a_vec: Any) -> bool:
        if self._deck_q is not None and _is_near_duplicate(q_vec, self._deck_q):
            return True
        return self._kept_q is not None and _repeats_this_call(
            q_vec, a_vec, self._kept_q, self._kept_a
        )

    def _drop(self, card: dict, reason: str) -> None:
        self.dropped += 1
        question = str(card.get("question", "")).strip()
        logger.info("%s: skipping %s: %r", self._source, reason, question[:80])
