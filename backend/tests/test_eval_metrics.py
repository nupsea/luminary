"""Unit tests for RAGAS eval metric functions in evals/run_eval.py.

These tests import the pure metric functions directly and verify correct
computation against synthetic samples.  No live backend required.

Tests:
  - test_hit_rate_exact_match         -- hint appears verbatim in chunk
  - test_hit_rate_partial_match       -- only first 80 chars of hint matched
  - test_hit_rate_no_match            -- hint not in any chunk -> 0.0
  - test_hit_rate_mixed               -- some hits, some misses -> fractional
  - test_hit_rate_fallback_to_ground_truth -- no context_hint, uses ground_truth prefix
  - test_mrr_first_chunk_match        -- hit in rank 1 -> MRR = 1.0
  - test_mrr_second_chunk_match       -- hit in rank 2 -> MRR = 0.5
  - test_mrr_no_match                 -- no hit -> MRR = 0.0
  - test_mrr_mixed                    -- multiple samples, avg reciprocal rank
  - test_passed_true_when_above_thresholds
  - test_passed_false_when_hr5_below_threshold
  - test_passed_false_when_mrr_below_threshold
"""

import sys
from pathlib import Path

import pytest

# Import from evals/run_eval.py -- it lives outside the backend package tree,
# so we resolve the path at import time. The repo root makes the evals.lib
# package importable before run_eval (which would otherwise add it) loads.
_EVALS_DIR = Path(__file__).resolve().parent.parent.parent / "evals"
sys.path.insert(0, str(_EVALS_DIR))
_REPO_ROOT = _EVALS_DIR.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from evals.lib.golden_relevance import find_graded_relevance  # noqa: E402
from evals.lib.schemas import GradedHint, RetrievalGoldenEntry  # noqa: E402
from pydantic import ValidationError  # noqa: E402
from run_eval import (  # noqa: E402
    DATASET_THRESHOLDS,
    THRESHOLDS,
    VALID_DATASETS,
    GoldenEntry,
    compute_hit_rate_5,
    compute_mrr,
    compute_ndcg_10,
    compute_recall_at,
    split_rows_by_document_liveness,
    thresholds_for_dataset,
    unresolved_sources,
)

# Helpers


def _sample(question: str, hint: str, chunks: list[str], ground_truth: str = "GT") -> dict:
    return {
        "question": question,
        "context_hint": hint,
        "contexts": chunks,
        "ground_truths": [ground_truth],
    }


def test_cross_domain_datasets_and_thresholds_are_configured():
    assert {"paper", "conversation", "notes", "code"} <= set(VALID_DATASETS)
    assert DATASET_THRESHOLDS["conversation"]["mrr"] == pytest.approx(0.40)
    assert thresholds_for_dataset("notes")["hit_rate_5"] == pytest.approx(0.60)
    assert thresholds_for_dataset("book_alice")["hit_rate_5"] == THRESHOLDS["hit_rate_5"]


def test_an_override_exists_only_where_it_differs_from_the_default():
    """A dataset restating the default is dead config that reads as a decision.

    `paper` carried 0.45/0.30 because 17 of its 40 questions asked about scrape
    furniture; the floor had been lowered instead of the data fixed. Regenerated
    clean it measures 0.850/0.703.

    It carries an override again since 2026-08-26, in the opposite direction and
    for the opposite reason: measured on the shipped (reranked) funnel it scores
    HR@5 0.9000, against which the global 0.50 floor would let it halve before
    firing. A floor RAISED to match a measurement is a collapse detector doing its
    job; a floor lowered to make a run pass is what this test exists to catch.
    """
    for dataset, overrides in DATASET_THRESHOLDS.items():
        differing = {k: v for k, v in overrides.items() if THRESHOLDS.get(k) != v}
        assert differing == overrides, f"{dataset} restates the default for {overrides}"

    assert thresholds_for_dataset("paper")["hit_rate_5"] > THRESHOLDS["hit_rate_5"]


# HR@5 tests


def test_hit_rate_exact_match():
    """Hint appears verbatim in the first chunk -> HR@5 = 1.0."""
    samples = [_sample("q1", "the quick brown fox", ["the quick brown fox jumps"])]
    assert compute_hit_rate_5(samples) == pytest.approx(1.0)


def test_hit_rate_partial_match():
    """Only the first 80 chars of a long hint need to appear in the chunk."""
    long_hint = "a" * 80 + "this suffix is never checked"
    chunk = "prefix text " + "a" * 80 + " suffix"
    samples = [_sample("q1", long_hint, [chunk])]
    assert compute_hit_rate_5(samples) == pytest.approx(1.0)


def test_hit_rate_no_match():
    """Hint not present in any chunk -> HR@5 = 0.0."""
    samples = [_sample("q1", "needle not here", ["haystack one", "haystack two"])]
    assert compute_hit_rate_5(samples) == pytest.approx(0.0)


def test_hit_rate_mixed():
    """Two samples, one hit and one miss -> HR@5 = 0.5."""
    samples = [
        _sample("q1", "found passage", ["found passage in this chunk"]),
        _sample("q2", "missing passage", ["completely different text"]),
    ]
    assert compute_hit_rate_5(samples) == pytest.approx(0.5)


def test_hit_rate_hint_in_second_chunk():
    """Hint in second chunk (still within top-5) counts as a hit."""
    samples = [_sample("q1", "target text", ["irrelevant chunk one", "target text is here"])]
    assert compute_hit_rate_5(samples) == pytest.approx(1.0)


def test_hit_rate_fallback_to_ground_truth():
    """When context_hint is empty, first 50 chars of ground_truth are used."""
    ground_truth = "the answer to the ultimate question of life the universe and everything"
    chunk = ground_truth[:50] + " extra text to pad the chunk"
    samples = [
        {
            "question": "q1",
            "context_hint": "",  # empty hint
            "contexts": [chunk],
            "ground_truths": [ground_truth],
        }
    ]
    assert compute_hit_rate_5(samples) == pytest.approx(1.0)


def test_hit_rate_empty_samples():
    """Empty sample list returns 0.0 without error."""
    assert compute_hit_rate_5([]) == pytest.approx(0.0)


def test_hit_rate_newline_in_chunk():
    """Hint with spaces matches chunk where whitespace is a newline (Gutenberg line-wrap fix)."""
    hint = "any real body must have extension in four directions"
    # Chunk text has a line break mid-phrase, as in Project Gutenberg plain-text files
    chunk = "any\nreal body must have extension in four directions: it must have"
    samples = [_sample("q1", hint, [chunk])]
    assert compute_hit_rate_5(samples) == pytest.approx(1.0)


# Recall@K tests (L1 pool recall)


def test_recall_at_hit_inside_window():
    """Hit at rank 7 counts for recall@10 but not recall@5."""
    chunks = ["filler"] * 6 + ["the gold passage text"] + ["filler"] * 3
    samples = [_sample("q1", "the gold passage text", chunks)]
    assert compute_recall_at(samples, 5) == pytest.approx(0.0)
    assert compute_recall_at(samples, 10) == pytest.approx(1.0)


def test_recall_at_mixed():
    """One hit inside the window, one gold absent entirely -> 0.5."""
    samples = [
        _sample("q1", "found passage", ["filler", "found passage here"]),
        _sample("q2", "missing passage", ["unrelated"] * 50),
    ]
    assert compute_recall_at(samples, 50) == pytest.approx(0.5)


def test_recall_at_empty_samples():
    assert compute_recall_at([], 100) == pytest.approx(0.0)


# MRR tests


def test_mrr_first_chunk_match():
    """Hit at rank 1 -> reciprocal rank = 1.0 -> MRR = 1.0."""
    samples = [_sample("q1", "target", ["target is right here", "other chunk"])]
    assert compute_mrr(samples) == pytest.approx(1.0)


def test_mrr_second_chunk_match():
    """Hit at rank 2 -> reciprocal rank = 0.5 -> MRR = 0.5."""
    samples = [_sample("q1", "target", ["irrelevant", "target is here", "more irrelevant"])]
    assert compute_mrr(samples) == pytest.approx(0.5)


def test_mrr_no_match():
    """No hit -> reciprocal rank = 0 -> MRR = 0.0."""
    samples = [_sample("q1", "needle", ["haystack a", "haystack b"])]
    assert compute_mrr(samples) == pytest.approx(0.0)


def test_mrr_mixed():
    """Two samples: rank-1 hit (1.0) and no hit (0.0) -> MRR = 0.5."""
    samples = [
        _sample("q1", "found", ["found here"]),
        _sample("q2", "missing", ["nothing relevant"]),
    ]
    assert compute_mrr(samples) == pytest.approx(0.5)


def test_mrr_empty_samples():
    """Empty sample list returns 0.0 without error."""
    assert compute_mrr([]) == pytest.approx(0.0)


# Threshold / passed logic tests


def test_passed_true_when_above_thresholds():
    """Metrics above thresholds -> passed=True."""
    hr5 = THRESHOLDS["hit_rate_5"] + 0.1  # above
    mrr = THRESHOLDS["mrr"] + 0.1  # above
    violations: list[str] = []
    if hr5 < THRESHOLDS["hit_rate_5"]:
        violations.append("HR@5 failed")
    if mrr < THRESHOLDS["mrr"]:
        violations.append("MRR failed")
    assert len(violations) == 0


def test_passed_false_when_hr5_below_threshold():
    """HR@5 below threshold -> violation recorded."""
    hr5 = THRESHOLDS["hit_rate_5"] - 0.1  # below
    mrr = THRESHOLDS["mrr"] + 0.1  # above
    violations: list[str] = []
    if hr5 < THRESHOLDS["hit_rate_5"]:
        violations.append(f"HR@5 {hr5:.4f} below threshold")
    if mrr < THRESHOLDS["mrr"]:
        violations.append(f"MRR {mrr:.4f} below threshold")
    assert len(violations) == 1
    assert "HR@5" in violations[0]


def test_passed_false_when_mrr_below_threshold():
    """MRR below threshold -> violation recorded."""
    hr5 = THRESHOLDS["hit_rate_5"] + 0.1  # above
    mrr = THRESHOLDS["mrr"] - 0.1  # below
    violations: list[str] = []
    if hr5 < THRESHOLDS["hit_rate_5"]:
        violations.append(f"HR@5 {hr5:.4f} below threshold")
    if mrr < THRESHOLDS["mrr"]:
        violations.append(f"MRR {mrr:.4f} below threshold")
    assert len(violations) == 1
    assert "MRR" in violations[0]


# S226: multi-hint context_hint schema and metrics


def test_golden_entry_accepts_string_hint():
    """Bare string context_hint coerces to single-element list."""
    entry = GoldenEntry(
        question="q",
        ground_truth_answer="a",
        context_hint="some hint",
    )
    assert entry.context_hint == ["some hint"]


def test_golden_entry_accepts_list_hint():
    """List of strings is preserved verbatim."""
    entry = GoldenEntry(
        question="q",
        ground_truth_answer="a",
        context_hint=["first alt", "second alt", "third alt"],
    )
    assert entry.context_hint == ["first alt", "second alt", "third alt"]


def test_golden_entry_rejects_empty_list():
    """Empty list context_hint raises ValidationError with a clear message."""
    with pytest.raises(ValidationError) as excinfo:
        GoldenEntry(question="q", ground_truth_answer="a", context_hint=[])
    assert "must not be empty" in str(excinfo.value)


def test_golden_entry_rejects_non_str_list_element():
    """List with a non-string element raises ValidationError."""
    with pytest.raises(ValidationError):
        GoldenEntry(
            question="q",
            ground_truth_answer="a",
            context_hint=["valid", 42],  # type: ignore[list-item]
        )


def test_golden_entry_omitted_hint_defaults_to_empty_list():
    """Missing context_hint is allowed (defaults to []); falls back to ground_truth in metrics."""
    entry = GoldenEntry(question="q", ground_truth_answer="a")
    assert entry.context_hint == []


def test_hit_rate_list_hint_any_match():
    """Multi-hint entry: HR@5=1 when ANY alternate is present in any top-5 chunk."""
    samples = [
        {
            "question": "q1",
            "context_hint": ["needle one absent", "needle two present"],
            "contexts": ["chunk with needle two present text"],
            "ground_truths": ["GT"],
        }
    ]
    assert compute_hit_rate_5(samples) == pytest.approx(1.0)


def test_hit_rate_list_hint_all_miss():
    """Multi-hint entry: HR@5=0 when no alternate matches any top-5 chunk."""
    samples = [
        {
            "question": "q1",
            "context_hint": ["alpha", "beta", "gamma"],
            "contexts": ["delta epsilon", "zeta eta"],
            "ground_truths": ["GT"],
        }
    ]
    assert compute_hit_rate_5(samples) == pytest.approx(0.0)


def test_hit_rate_list_hint_three_alternates_one_match():
    """Three alternates, only the third matches -> still a hit."""
    samples = [
        {
            "question": "q1",
            "context_hint": ["first miss", "second miss", "third matches here"],
            "contexts": ["irrelevant 1", "the third matches here in chunk 2", "irrelevant 3"],
            "ground_truths": ["GT"],
        }
    ]
    assert compute_hit_rate_5(samples) == pytest.approx(1.0)


def test_mrr_list_hint_first_matching_chunk_wins():
    """MRR for multi-hint: rank of FIRST top-K chunk that matches ANY alternate.

    Even if a later chunk matches a different alternate at higher 'priority',
    the rank of the earliest matching chunk is what counts.
    """
    samples = [
        {
            "question": "q1",
            "context_hint": ["only-in-three", "first-match"],
            "contexts": [
                "chunk one",
                "chunk two with first-match here",  # rank 2 matches alt[1]
                "chunk three with only-in-three here",  # rank 3 matches alt[0]
            ],
            "ground_truths": ["GT"],
        }
    ]
    assert compute_mrr(samples) == pytest.approx(0.5)


def test_mrr_list_hint_no_match():
    """No alternate matches -> MRR = 0."""
    samples = [
        {
            "question": "q1",
            "context_hint": ["alpha", "beta"],
            "contexts": ["nothing here", "or here"],
            "ground_truths": ["GT"],
        }
    ]
    assert compute_mrr(samples) == pytest.approx(0.0)


def test_existing_string_hints_remain_compatible_after_load():
    """Backwards-compat: a sample with bare-string context_hint still scores correctly.

    This emulates what compute_hit_rate_5 sees when an old golden file is
    loaded: rows pass through GoldenEntry which coerces str -> [str], so the
    sample dict carries list-form. But the metric must also handle a raw
    string in case a caller bypasses load_golden.
    """
    samples_str = [
        {
            "question": "q1",
            "context_hint": "raw string hint",
            "contexts": ["chunk with raw string hint embedded"],
            "ground_truths": ["GT"],
        }
    ]
    samples_list = [
        {
            "question": "q1",
            "context_hint": ["raw string hint"],
            "contexts": ["chunk with raw string hint embedded"],
            "ground_truths": ["GT"],
        }
    ]
    assert compute_hit_rate_5(samples_str) == pytest.approx(1.0)
    assert compute_hit_rate_5(samples_list) == pytest.approx(1.0)
    assert compute_mrr(samples_str) == pytest.approx(1.0)
    assert compute_mrr(samples_list) == pytest.approx(1.0)


# nDCG@10 metric


def _graded_sample(relevance: list[dict], chunks: list[str]) -> dict:
    return {
        "question": "q1",
        "context_hint": "",
        "relevance": relevance,
        "contexts": chunks,
        "ground_truths": ["GT"],
    }


def test_ndcg_threshold_is_configured_but_report_only():
    assert THRESHOLDS["ndcg_10"] == pytest.approx(0.40)


def test_ndcg_single_hint_rank1_is_perfect():
    samples = [_sample("q", "the needle", ["chunk with the needle", "other"])]
    assert compute_ndcg_10(samples) == pytest.approx(1.0)


def test_ndcg_single_hint_rank2_is_log_discounted():
    samples = [_sample("q", "the needle", ["other", "chunk with the needle"])]
    assert compute_ndcg_10(samples) == pytest.approx(1.0 / 1.5849625, rel=1e-6)


def test_ndcg_sees_ranks_6_to_10_that_mrr_and_hr5_do_not():
    chunks = ["miss"] * 6 + ["chunk with the needle"]
    samples = [_sample("q", "the needle", chunks)]
    assert compute_hit_rate_5(samples) == pytest.approx(0.0)
    assert compute_mrr(samples) == pytest.approx(0.0)
    assert compute_ndcg_10(samples) == pytest.approx(1.0 / 3.0, rel=1e-6)


def test_ndcg_graded_perfect_order():
    relevance = [
        {"hint": ["primary passage"], "grade": 2},
        {"hint": ["secondary passage"], "grade": 1},
    ]
    samples = [_graded_sample(relevance, ["has primary passage", "has secondary passage", "junk"])]
    assert compute_ndcg_10(samples) == pytest.approx(1.0)


def test_ndcg_graded_inverted_order_penalised():
    relevance = [
        {"hint": ["primary passage"], "grade": 2},
        {"hint": ["secondary passage"], "grade": 1},
    ]
    samples = [_graded_sample(relevance, ["has secondary passage", "has primary passage", "junk"])]
    dcg = 1.0 / 1.0 + 2.0 / 1.5849625
    idcg = 2.0 / 1.0 + 1.0 / 1.5849625
    assert compute_ndcg_10(samples) == pytest.approx(dcg / idcg, rel=1e-6)


def test_ndcg_passage_credited_only_once():
    """The same golden passage appearing in two retrieved chunks scores once."""
    samples = [
        _graded_sample(
            [{"hint": ["the needle"], "grade": 1}],
            ["chunk with the needle", "another chunk with the needle"],
        )
    ]
    assert compute_ndcg_10(samples) == pytest.approx(1.0)


def test_ndcg_chunk_matching_two_passages_claims_highest_grade():
    """A chunk containing both passages claims the grade-2 one; the grade-1
    passage stays claimable by a later chunk."""
    relevance = [
        {"hint": ["alpha passage"], "grade": 1},
        {"hint": ["beta passage"], "grade": 2},
    ]
    samples = [
        _graded_sample(
            relevance,
            ["has alpha passage and beta passage", "has alpha passage again"],
        )
    ]
    assert compute_ndcg_10(samples) == pytest.approx(1.0)


def test_ndcg_hint_alternates_within_item():
    samples = [
        _graded_sample(
            [{"hint": ["missing form", "present form"], "grade": 1}],
            ["chunk with present form"],
        )
    ]
    assert compute_ndcg_10(samples) == pytest.approx(1.0)


def test_ndcg_no_hints_scores_zero():
    samples = [{"question": "q", "contexts": ["chunk"], "ground_truths": [""]}]
    assert compute_ndcg_10(samples) == pytest.approx(0.0)


def test_ndcg_empty_samples():
    assert compute_ndcg_10([]) == pytest.approx(0.0)


def test_ndcg_malformed_relevance_falls_back_to_context_hint():
    samples = [
        {
            "question": "q",
            "context_hint": "the needle",
            "relevance": ["not-a-dict", {"grade": 2}, {"hint": 42, "grade": 1}],
            "contexts": ["chunk with the needle"],
            "ground_truths": ["GT"],
        }
    ]
    assert compute_ndcg_10(samples) == pytest.approx(1.0)


def test_mrr_depth_pinned_at_5():
    """MRR@5 ignores hits at rank 6+ even though contexts now carry 10 chunks."""
    chunks = ["miss"] * 5 + ["chunk with the needle"]
    samples = [_sample("q", "the needle", chunks)]
    assert compute_mrr(samples) == pytest.approx(0.0)


# Graded relevance schema


def test_graded_hint_coerces_string():
    gh = GradedHint(hint="a passage")
    assert gh.hint == ["a passage"]
    assert gh.grade == 1


def test_graded_hint_rejects_blank_and_bad_grade():
    with pytest.raises(ValidationError):
        GradedHint(hint="  ")
    with pytest.raises(ValidationError):
        GradedHint(hint="ok", grade=0)
    with pytest.raises(ValidationError):
        GradedHint(hint="ok", grade=4)


def test_retrieval_golden_entry_relevance_roundtrip():
    entry = RetrievalGoldenEntry(
        question="q",
        ground_truth_answer="a",
        context_hint="primary",
        relevance=[{"hint": "primary", "grade": 2}, {"hint": ["alt a", "alt b"]}],
    )
    dumped = entry.model_dump()
    assert dumped["relevance"] == [
        {"hint": ["primary"], "grade": 2},
        {"hint": ["alt a", "alt b"], "grade": 1},
    ]


def test_retrieval_golden_entry_relevance_optional():
    entry = RetrievalGoldenEntry(question="q", ground_truth_answer="a", context_hint="h")
    assert entry.relevance == []


# find_graded_relevance (golden generation)


def test_find_graded_relevance_primary_only_for_short_answer():
    items = find_graded_relevance("the hint", "Weena", "own chunk", ["Weena appears here"])
    assert items == [{"hint": ["the hint"], "grade": 2}]


def test_find_graded_relevance_discovers_secondary_passages():
    answer = "the sphinx guards the white door"
    own = "own chunk where the sphinx guards the white door originally"
    other = "elsewhere it is said that The Sphinx   guards the white door of the palace"
    items = find_graded_relevance("the hint", answer, own, [own, other, "irrelevant"])
    assert items[0] == {"hint": ["the hint"], "grade": 2}
    assert len(items) == 2
    assert items[1]["grade"] == 1
    assert "guards the white door" in items[1]["hint"][0].lower()
    assert items[1]["hint"][0] in other


# Dead-document row filtering (silent-zero regression)


def test_split_rows_all_alive_passthrough():
    rows = [{"source_document_id": "a"}, {"source_document_id": "b"}]
    kept, dead = split_rows_by_document_liveness(rows, lambda d: True)
    assert kept == rows
    assert dead == set()


def test_split_rows_drops_dead_document_rows():
    rows = [
        {"question": "q1", "source_document_id": "alive"},
        {"question": "q2", "source_document_id": "deleted"},
        {"question": "q3", "source_document_id": "alive"},
    ]
    kept, dead = split_rows_by_document_liveness(rows, lambda d: d == "alive")
    assert [r["question"] for r in kept] == ["q1", "q3"]
    assert dead == {"deleted"}


def test_split_rows_all_dead_returns_empty():
    rows = [{"source_document_id": "deleted"}]
    kept, dead = split_rows_by_document_liveness(rows, lambda d: False)
    assert kept == []
    assert dead == {"deleted"}


def test_split_rows_unpinned_rows_always_kept():
    rows = [{"question": "q1"}, {"question": "q2", "source_document_id": "deleted"}]
    kept, dead = split_rows_by_document_liveness(rows, lambda d: False)
    assert [r["question"] for r in kept] == ["q1"]
    assert dead == {"deleted"}


def test_find_graded_relevance_caps_and_dedupes_secondary():
    answer = "the sphinx guards the white door"
    passage = f"repeated text where {answer} appears"
    chunks = [passage, passage, f"variant one {answer} tail", f"variant two {answer} tail"]
    items = find_graded_relevance("the hint", answer, "own chunk", chunks, max_secondary=2)
    assert len(items) == 3
    secondary = [i["hint"][0] for i in items[1:]]
    assert len(set(secondary)) == 2


def test_a_source_whose_ingest_failed_stops_the_run():
    """A row with no document would search the whole library and score 0.0 (#444)."""
    rows = [
        {"question": "q1", "source_file": "DATA/books/alice_fr.txt"},
        {"question": "q2", "source_file": "DATA/books/alice_in_wonderland.txt"},
        {"question": "q3", "source_file": "DATA/books/x.txt", "source_document_id": "doc-x"},
    ]
    resolved = {"DATA/books/alice_fr.txt": None, "DATA/books/alice_in_wonderland.txt": "doc-en"}

    assert unresolved_sources(rows, resolved) == ["DATA/books/alice_fr.txt"]
    assert unresolved_sources(rows[1:], resolved) == []
