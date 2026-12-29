"""The follow-up eval's chat arm scores citations by chunk id (#440)."""

import sys
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parent.parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from evals import run_followup_eval  # noqa: E402
from evals.run_followup_eval import cites_gold, gold_chunk_ids  # noqa: E402


class _Chunks:
    def __init__(self, chunks: list[dict]) -> None:
        self._chunks = chunks

    def raise_for_status(self) -> None:
        pass

    def json(self) -> list[dict]:
        return self._chunks


def test_a_row_s_gold_chunk_is_the_chunk_that_holds_its_hint(monkeypatch):
    chunks = [
        {"id": "c1", "text": "The Time Traveller smiled round at us."},
        {"id": "c2", "text": "nothing on them but a pair of\ntattered, blood-stained socks."},
    ]
    monkeypatch.setattr(run_followup_eval.httpx, "get", lambda *a, **k: _Chunks(chunks))
    rows = [{"id": "tm-b1", "context_hint": ["tattered, blood-stained socks"]}]

    assert gold_chunk_ids("http://backend", "doc", rows) == {"tm-b1": {"c2"}}


def test_a_citation_counts_by_its_chunk_not_by_the_excerpt_it_shows():
    # The excerpt is a window chosen to suit the answer, so a correct citation can
    # show text the hint is not in.
    citations = [
        {"chunk_id": "c9", "excerpt": "an unrelated passage"},
        {"chunk_id": "c2", "excerpt": "He walked with just such a limp"},
    ]

    assert cites_gold(citations, {"c2"})
    assert not cites_gold(citations[:1], {"c2"})
    assert not cites_gold([], {"c2"})


def test_each_document_is_scored_on_its_own_rows():
    # A mean over every row nets one document's loss against another's gain, so the
    # arm reports each document separately as well.
    def row(rid: str, src: str) -> dict:
        return {
            "id": rid,
            "source_file": src,
            "dependency": "coreference",
            "context_hint": [f"passage {rid}"],
        }

    rows = [row("a", "DATA/books/one.txt"), row("b", "DATA/books/two.txt")]
    contexts = [["passage a"], ["something else"]]

    metrics = run_followup_eval.score_arm(rows, contexts, [False, False])

    assert metrics["hit_rate_5"] == 0.5
    assert metrics["per_document"]["one"]["hit_rate_5"] == 1.0
    assert metrics["per_document"]["two"]["hit_rate_5"] == 0.0
