"""The embedder screen's scoring (#445), which must score as run_eval scores."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from evals.compare_embedders import first_hit, metrics  # noqa: E402


def test_the_first_chunk_holding_a_hint_sets_the_rank():
    chunks = ["the cat sat", "a grin without a cat", "the grin again"]
    assert first_hit([2, 0, 1], chunks, ["grin without"]) == 3
    assert first_hit([0, 2], chunks, ["grin without"]) is None


def test_ranks_score_as_hit_rate_and_reciprocal_rank_at_five():
    found = metrics([1, 4, 6, None])
    assert found == {"hr5": 0.5, "mrr5": (1 + 1 / 4) / 4, "recall20": 0.75, "recall50": 0.75}
