"""A chunk the model is already being shown must not be pasted into its neighbour.

Retrieval often returns a consecutive run. Expanding each hit into `[prev, self, next]` blind to
the others made 58% of the prompt the same prose twice, and a 1500-token budget carried two
passages. An isolated hit still gets the prose either side of it.
"""

import pytest

from app.runtime.chat_nodes import search
from app.types import ScoredChunk


def _hit(index: int, doc: str = "d") -> ScoredChunk:
    return ScoredChunk(
        chunk_id=f"{doc}-{index}",
        document_id=doc,
        text=f"{doc}{index}",
        section_heading="",
        page=0,
        score=1.0,
        source="vector",
        chunk_index=index,
    )


@pytest.fixture
def expand(monkeypatch):
    async def neighbors(keys):
        return {(d, i): [(i - 1, f"{d}{i - 1}"), (i + 1, f"{d}{i + 1}")] for d, i in keys}

    monkeypatch.setattr(search, "_fetch_neighbor_chunks_batch", neighbors)

    async def run(*hits: ScoredChunk) -> list[str]:
        return [c["source_text"] for c in await search._with_neighbors(list(hits))]

    return run


async def test_a_consecutive_run_sends_each_chunk_once(expand):
    texts = await expand(*[_hit(i) for i in range(1, 8)])

    sent = [piece for text in texts for piece in text.split("\n\n")]
    assert sorted(sent) == sorted(f"d{i}" for i in range(9))


async def test_an_isolated_hit_keeps_both_neighbours_in_reading_order(expand):
    assert await expand(_hit(42)) == ["d41\n\nd42\n\nd43"]


async def test_the_edge_of_a_run_keeps_the_outward_neighbour(expand):
    assert await expand(_hit(5), _hit(6)) == ["d4\n\nd5", "d6\n\nd7"]


async def test_the_same_index_in_another_document_is_not_confused(expand):
    assert await expand(_hit(42), _hit(41, "other")) == [
        "d41\n\nd42\n\nd43",
        "other40\n\nother41\n\nother42",
    ]


async def test_own_text_never_carries_a_neighbour(expand):
    [chunk] = await search._with_neighbors([_hit(42)])
    assert chunk["own_text"] == "d42"
