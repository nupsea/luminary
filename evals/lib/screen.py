"""Scoring shared by the model screens (`compare_embedders.py`, `compare_rerankers.py`).

A screen ranks the chunks of each golden question's own document and scores the first chunk
holding the row's hint, as run_eval does, so a screen's HR@5 and MRR@5 read like run_eval's.
"""

from __future__ import annotations

from collections.abc import Sequence


def first_hit(order: Sequence[int], chunks: Sequence[str], hints: Sequence[str]) -> int | None:
    """The 1-based rank of the first chunk in *order* holding any hint, or None."""
    for rank, index in enumerate(order, start=1):
        if any(h in chunks[index] for h in hints):
            return rank
    return None


def metrics(ranks: Sequence[int | None]) -> dict[str, float]:
    """HR@5 and MRR@5 as run_eval reports them, and the pool's recall at 20 and 50."""
    n = len(ranks) or 1

    def within(depth: int) -> float:
        return sum(1 for r in ranks if r is not None and r <= depth) / n

    return {
        "hr5": within(5),
        "mrr5": sum(1 / r for r in ranks if r is not None and r <= 5) / n,
        "recall20": within(20),
        "recall50": within(50),
    }
