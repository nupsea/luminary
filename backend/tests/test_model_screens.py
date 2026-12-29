"""The model screens' scoring (#445, #446), which must score as run_eval scores."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from evals.lib.screen import first_hit, metrics  # noqa: E402


def test_the_first_chunk_holding_a_hint_sets_the_rank():
    chunks = ["the cat sat", "a grin without a cat", "the grin again"]
    assert first_hit([2, 0, 1], chunks, ["grin without"]) == 3
    assert first_hit([0, 2], chunks, ["grin without"]) is None


def test_ranks_score_as_hit_rate_and_reciprocal_rank_at_five():
    found = metrics([1, 4, 6, None])
    assert found == {"hr5": 0.5, "mrr5": (1 + 1 / 4) / 4, "recall20": 0.75, "recall50": 0.75}


def test_a_pool_is_reranked_by_score_and_a_tie_keeps_the_rrf_order():
    from evals.compare_rerankers import reranked  # noqa: PLC0415

    assert reranked([0.1, 2.0, -3.0, 2.0]) == [1, 3, 0, 2]


def test_latency_reads_the_median_and_the_95th_percentile_in_milliseconds():
    from evals.compare_rerankers import latency  # noqa: PLC0415

    assert latency([i / 1000 for i in range(1, 21)]) == {"p50_ms": 10.5, "p95_ms": 19.0}
    assert latency([]) == {"p50_ms": 0.0, "p95_ms": 0.0}
