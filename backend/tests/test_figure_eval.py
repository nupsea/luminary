"""The figure-reading eval's scoring (#124): it must match what a caption says, and fail."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from evals.lib.loader import load_golden  # noqa: E402
from evals.lib.schemas import FigureGoldenEntry  # noqa: E402
from evals.run_figure_eval import GOLDEN, holds, normalize, recall, score  # noqa: E402


def test_spelling_and_punctuation_do_not_decide_a_match():
    assert normalize("Add & Norm") == "add norm"
    assert holds("The model is qwen2.5vl:7b.", ["qwen2.5vl:7b"])
    assert holds("Two stacked Add-and-Norm blocks", ["add & norm", "add and norm"])
    assert holds("several encoders", ["encoder"])


def test_a_term_must_be_whole_words():
    assert not holds("in 2019 the model", ["19"])
    assert not holds("a generalisation", ["general"])
    assert not holds("", ["encoder"])


def test_recall_is_the_share_of_groups_held():
    assert recall("encoder then decoder", [["encoder"], ["decoder"], ["masked"]]) == 2 / 3
    assert recall("anything", []) is None


def test_the_controls_sit_below_a_caption_that_read_the_figure():
    rows = [
        {"id": "a", "types": ["chart"], "labels": [["pdf"], ["epub"]], "concepts": []},
        {"id": "b", "types": ["table"], "labels": [["gemma"], ["role"]], "concepts": []},
        {"id": "blank", "types": ["other"], "labels": [], "concepts": [], "control": True},
    ]
    captions = {
        "a": {"caption": "A chart of PDF and EPUB times", "image_type": "chart", "seconds": 2},
        "b": {"caption": "A table with gemma and its role", "image_type": "photo", "seconds": 4},
        "blank": {"caption": "A blank white image.", "image_type": "other", "seconds": 1},
    }
    found = score(rows, captions)
    assert found["label_recall"] == 1.0
    assert found["type_accuracy"] == 0.5
    assert found["control_blank"] == 0.0
    assert found["control_swapped"] == 0.0


def test_a_failed_figure_is_counted_not_scored():
    rows = [{"id": "a", "types": ["chart"], "labels": [["pdf"]], "concepts": []}]
    found = score(rows, {"a": {"error": "timed out", "seconds": 300}})
    assert (found["figures"], found["read"], found["label_recall"]) == (1, 0, None)


# Loading validates each row against FigureGoldenEntry: types, labels, no blank terms.
ROWS = load_golden(GOLDEN.stem, FigureGoldenEntry)


@pytest.mark.parametrize("row", ROWS, ids=[r["id"] for r in ROWS])
def test_every_figure_exists(row):
    assert (GOLDEN.parent / row["file"]).is_file()


def test_a_figure_row_without_printed_terms_is_refused():
    with pytest.raises(ValueError, match="no printed terms"):
        FigureGoldenEntry.model_validate(
            {"id": "x", "file": "x.png", "types": ["chart"], "source": "s", "labels": []}
        )
    with pytest.raises(ValueError, match="non-blank"):
        FigureGoldenEntry.model_validate(
            {"id": "x", "file": "x.png", "types": ["chart"], "source": "s", "labels": [[" "]]}
        )


def test_exactly_one_control_and_every_id_once():
    assert sum(1 for r in ROWS if r.get("control")) == 1
    assert len({r["id"] for r in ROWS}) == len(ROWS)
