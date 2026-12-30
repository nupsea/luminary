"""Tests for HybridRetriever — keyword, vector, and RRF merge."""

import uuid
from unittest.mock import MagicMock, patch

from sqlalchemy import text
from stubs import MockEmbeddingService as _MockEmbeddingService

from app.services.retriever import HybridRetriever
from app.types import ScoredChunk
from app.workflows.ingestion import IngestionState, keyword_index_node
from tests.factories import make_chunk, make_document

# Shared fixture — in-memory SQLite with FTS5


async def _insert_doc_and_chunk(factory, tmp_path, doc_id: str, chunk_id: str, text_content: str):
    """Helper: insert a document and one chunk into the DB."""
    async with factory() as session:
        session.add(
            make_document(
                id=doc_id,
                form="entries",
                word_count=10,
                page_count=1,
                file_path=str(tmp_path / "doc.txt"),
                stage="indexing",
            )
        )
        session.add(
            make_chunk(
                id=chunk_id,
                document_id=doc_id,
                section_id=None,
                text=text_content,
                token_count=len(text_content.split()),
                speaker=None,
            )
        )
        await session.commit()


async def _populate_fts(engine, doc_id: str):
    """Helper: insert chunks into FTS5 for a given document."""
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO chunks_fts(rowid, text, chunk_id, document_id) "
                "SELECT rowid, text, id, document_id FROM chunks WHERE document_id = :doc_id"
            ),
            {"doc_id": doc_id},
        )


# rrf_merge unit tests (no I/O)


def test_rrf_merge_chunk_in_both_ranks_first():
    """A chunk found in both vector and keyword results should rank highest."""
    retriever = HybridRetriever()
    shared_id = "chunk_shared"

    vec_results = [
        ScoredChunk(shared_id, "doc1", "shared text", "", 0, 0.9, "vector"),
        ScoredChunk("chunk_v", "doc1", "vector only", "", 0, 0.7, "vector"),
    ]
    kw_results = [
        ScoredChunk(shared_id, "doc1", "shared text", "", 0, -1.0, "keyword"),
        ScoredChunk("chunk_k", "doc1", "keyword only", "", 0, -2.0, "keyword"),
    ]

    merged = retriever.rrf_merge(vec_results, kw_results, k=3)

    assert len(merged) == 3
    assert merged[0].chunk_id == shared_id
    assert merged[0].source == "both"


def test_rrf_merge_source_labels_correct():
    """Chunks only in one list get correct source label."""
    retriever = HybridRetriever()
    vec_results = [ScoredChunk("v1", "doc1", "text", "", 0, 0.9, "vector")]
    kw_results = [ScoredChunk("k1", "doc1", "text", "", 0, -1.0, "keyword")]

    merged = retriever.rrf_merge(vec_results, kw_results, k=5)
    sources = {m.chunk_id: m.source for m in merged}

    assert sources["v1"] == "vector"
    assert sources["k1"] == "keyword"


def test_rrf_merge_respects_k():
    """rrf_merge returns at most k results."""
    retriever = HybridRetriever()
    vec_results = [
        ScoredChunk(f"c{i}", "doc1", f"text {i}", "", 0, float(10 - i), "vector") for i in range(10)
    ]

    merged = retriever.rrf_merge(vec_results, [], k=4)
    assert len(merged) == 4


def test_rrf_merge_scores_are_positive():
    """All RRF scores should be positive (1/(60+rank) > 0)."""
    retriever = HybridRetriever()
    vec_results = [ScoredChunk(f"c{i}", "d", f"t{i}", "", 0, 0.5, "vector") for i in range(5)]
    kw_results = [ScoredChunk(f"c{i}", "d", f"t{i}", "", 0, -1.0, "keyword") for i in range(5)]

    merged = retriever.rrf_merge(vec_results, kw_results, k=5)
    assert all(m.score > 0 for m in merged)


def test_rrf_merge_empty_inputs():
    """rrf_merge with both inputs empty returns empty list."""
    retriever = HybridRetriever()
    assert retriever.rrf_merge([], [], k=10) == []


def test_rrf_merge_one_empty_list():
    """rrf_merge with one empty list still ranks the other correctly."""
    retriever = HybridRetriever()
    vec_results = [
        ScoredChunk("c1", "d", "text 1", "", 0, 0.9, "vector"),
        ScoredChunk("c2", "d", "text 2", "", 0, 0.8, "vector"),
    ]
    merged = retriever.rrf_merge(vec_results, [], k=2)
    assert len(merged) == 2
    # c1 has rank 1, c2 has rank 2 → c1 ranks first
    assert merged[0].chunk_id == "c1"
    assert merged[0].source == "vector"


# keyword_search integration tests


async def test_keyword_search_returns_matching_chunks(test_db):
    """keyword_search finds a chunk by its text content."""
    engine, factory, tmp_path = test_db
    doc_id = str(uuid.uuid4())
    chunk_id = str(uuid.uuid4())

    await _insert_doc_and_chunk(factory, tmp_path, doc_id, chunk_id, "machine learning algorithms")
    await _populate_fts(engine, doc_id)

    retriever = HybridRetriever()
    results = await retriever.keyword_search("machine learning", None, k=5)

    assert len(results) >= 1
    assert results[0].chunk_id == chunk_id
    assert results[0].source == "keyword"
    assert results[0].document_id == doc_id


async def test_keyword_search_returns_empty_for_no_match(test_db):
    """keyword_search returns empty list when query matches nothing."""
    engine, factory, tmp_path = test_db
    doc_id = str(uuid.uuid4())
    chunk_id = str(uuid.uuid4())

    await _insert_doc_and_chunk(factory, tmp_path, doc_id, chunk_id, "machine learning algorithms")
    await _populate_fts(engine, doc_id)

    retriever = HybridRetriever()
    results = await retriever.keyword_search("quantum entanglement", None, k=5)
    assert results == []


async def test_keyword_search_filters_by_document_id(test_db):
    """keyword_search only returns results for the given document_ids."""
    engine, factory, tmp_path = test_db
    doc_id_a = str(uuid.uuid4())
    doc_id_b = str(uuid.uuid4())
    chunk_a = str(uuid.uuid4())
    chunk_b = str(uuid.uuid4())

    await _insert_doc_and_chunk(factory, tmp_path, doc_id_a, chunk_a, "neural network training")
    await _insert_doc_and_chunk(factory, tmp_path, doc_id_b, chunk_b, "neural network inference")
    await _populate_fts(engine, doc_id_a)
    await _populate_fts(engine, doc_id_b)

    retriever = HybridRetriever()
    results = await retriever.keyword_search("neural network", [doc_id_a], k=10)

    returned_docs = {r.document_id for r in results}
    assert returned_docs == {doc_id_a}
    assert chunk_b not in {r.chunk_id for r in results}


async def test_keyword_only_search_keeps_bm25_order_through_context_expansion(test_db):
    """`strategy="fts"` returns the strongest match first, with expansion on.

    BM25 is lower-is-better, and `_expand_context` sorts higher-is-better, so raw BM25
    scores came out worst first: the ablation's keyword arm read HR@5 0.075 on The Time
    Machine where the same index ranked in BM25 order reads 0.425 (2026-12-31).
    """
    engine, factory, tmp_path = test_db
    doc_id = str(uuid.uuid4())
    texts = {
        "strong": "storage engine storage engine storage engine",
        "middle": "the storage engine writes pages to the log",
        "weak": "a storage room full of crates and lamps and maps and charts",
    }
    async with factory() as session:
        session.add(
            make_document(
                id=doc_id,
                form="entries",
                word_count=30,
                page_count=1,
                file_path=str(tmp_path / "doc.txt"),
                stage="complete",
            )
        )
        # Indexes far apart, so expansion finds no neighbour and only the sort is tested.
        for index, (chunk_id, body) in enumerate(texts.items()):
            session.add(
                make_chunk(id=chunk_id, document_id=doc_id, text=body, chunk_index=index * 10)
            )
        await session.commit()
    await _populate_fts(engine, doc_id)

    results = await HybridRetriever().retrieve(
        "storage engine", [doc_id], k=3, strategy="fts", spell_correct=False, expand_context=True
    )

    assert [r.chunk_id for r in results] == ["strong", "middle", "weak"]
    assert all(a.score > b.score for a, b in zip(results, results[1:], strict=False))


# keyword_index_node integration test


async def test_keyword_index_node_populates_fts5(test_db):
    """keyword_index_node inserts chunks into FTS5 so they can be retrieved."""
    engine, factory, tmp_path = test_db
    doc_id = str(uuid.uuid4())
    chunk_id = str(uuid.uuid4())

    await _insert_doc_and_chunk(factory, tmp_path, doc_id, chunk_id, "deep learning research")

    state: IngestionState = {
        "document_id": doc_id,
        "file_path": str(tmp_path / "doc.txt"),
        "format": "txt",
        "parsed_document": None,
        "form": "entries",
        "chunks": [{"id": chunk_id, "text": "deep learning research", "index": 0}],
        "status": "indexing",
        "error": None,
    }

    await keyword_index_node(state)

    # Verify via direct FTS5 query
    async with engine.begin() as conn:
        result = await conn.execute(
            text("SELECT chunk_id FROM chunks_fts WHERE chunks_fts MATCH 'deep' LIMIT 5")
        )
        rows = result.fetchall()

    assert len(rows) >= 1
    assert any(row.chunk_id == chunk_id for row in rows)


# vector_search unit test (mocked LanceDB)


def test_vector_search_returns_scored_chunks(monkeypatch):
    """vector_search maps LanceDB rows to ScoredChunk with score=1-distance."""
    fake_row = {
        "chunk_id": "c1",
        "document_id": "d1",
        "text": "some text",
        "section_heading": "Intro",
        "page": 1,
        "_distance": 0.2,
    }

    mock_table = MagicMock()
    mock_search = MagicMock()
    mock_search.metric.return_value = mock_search
    mock_search.limit.return_value = mock_search
    mock_search.to_list.return_value = [fake_row]
    mock_table.search.return_value = mock_search

    mock_lancedb = MagicMock()
    mock_lancedb._get_table.return_value = mock_table

    mock_embedder = _MockEmbeddingService()

    with (
        patch("app.services.vector_store.get_lancedb_service", return_value=mock_lancedb),
        patch("app.services.embedder.get_embedding_service", return_value=mock_embedder),
    ):
        retriever = HybridRetriever()
        results = retriever.vector_search("test query", None, k=5)

    assert len(results) == 1
    assert results[0].chunk_id == "c1"
    assert results[0].source == "vector"
    assert abs(results[0].score - 0.8) < 1e-6  # 1.0 - 0.2


_DOC_ID = "02acff68-b6bb-4efa-a5af-d6a8d3d9e465"


def test_vector_search_filters_by_document_id(monkeypatch):
    """vector_search passes a WHERE filter when document_ids is provided."""
    mock_table = MagicMock()
    mock_search = MagicMock()
    mock_search.metric.return_value = mock_search
    mock_search.limit.return_value = mock_search
    mock_search.where.return_value = mock_search
    mock_search.to_list.return_value = []
    mock_table.search.return_value = mock_search

    mock_lancedb = MagicMock()
    mock_lancedb._get_table.return_value = mock_table

    mock_embedder = _MockEmbeddingService()

    with (
        patch("app.services.vector_store.get_lancedb_service", return_value=mock_lancedb),
        patch("app.services.embedder.get_embedding_service", return_value=mock_embedder),
    ):
        retriever = HybridRetriever()
        # A real document id. LanceDB predicates are interpolated, so ids are
        # shape-checked first (#95) and `doc_abc` no longer reaches one --
        # verified against the library, where no id of any kind fails the check.
        retriever.vector_search("query", [_DOC_ID], k=5)

    mock_search.where.assert_called_once()
    where_arg = mock_search.where.call_args[0][0]
    assert _DOC_ID in where_arg


def test_vector_search_refuses_a_malformed_document_id(monkeypatch):
    """An unusable scope matches nothing; it must not become an unscoped search.

    Dropping the filter would widen a document-scoped query to the whole
    library, which is a worse failure than returning nothing.
    """
    mock_table = MagicMock()
    mock_search = MagicMock()
    mock_search.metric.return_value = mock_search
    mock_search.limit.return_value = mock_search
    mock_search.where.return_value = mock_search
    mock_search.to_list.return_value = []
    mock_table.search.return_value = mock_search

    mock_lancedb = MagicMock()
    mock_lancedb._get_table.return_value = mock_table

    with (
        patch("app.services.vector_store.get_lancedb_service", return_value=mock_lancedb),
        patch("app.services.embedder.get_embedding_service", return_value=_MockEmbeddingService()),
    ):
        results = HybridRetriever().vector_search("query", ["x' OR '1'='1"], k=5)

    assert results == []
    mock_search.where.assert_not_called()


# _diversify unit tests


def test_diversify_no_op_when_already_diverse():
    """_diversify returns top-k unchanged when candidates span many sections."""
    from app.services.retriever import _diversify

    chunks = [
        ScoredChunk(f"c{i}", "d", f"t{i}", f"Section {i}", 0, 1.0 - i * 0.1, "vector")
        for i in range(10)
    ]
    # 10 different headings → concentration = 0.1 ≤ 0.6 → no reorder
    result = _diversify(chunks, k=5)
    assert len(result) == 5
    assert result[0].chunk_id == "c0"


def test_diversify_round_robin_when_clustered():
    """_diversify reorders when >60% of top-k chunks share the same section."""
    from app.services.retriever import _diversify

    chunks = [
        ScoredChunk(f"a{i}", "d", f"text a{i}", "Chapter 18", 0, 1.0 - i * 0.05, "vector")
        for i in range(8)
    ] + [
        ScoredChunk(f"b{i}", "d", f"text b{i}", "Chapter 1", 0, 0.3 - i * 0.05, "vector")
        for i in range(2)
    ]
    # Without diversity, top-5 are all Chapter 18 (concentration = 1.0)
    result = _diversify(chunks, k=5)

    headings = [c.section_heading for c in result]
    assert "Chapter 18" in headings
    assert "Chapter 1" in headings
    assert len(result) == 5


def test_diversify_fewer_candidates_than_k():
    """_diversify returns all candidates when fewer than k."""
    from app.services.retriever import _diversify

    chunks = [ScoredChunk(f"c{i}", "d", f"t{i}", "Section A", 0, 0.5, "vector") for i in range(3)]
    result = _diversify(chunks, k=10)
    assert len(result) == 3


def test_diversify_round_robin_visits_sections_by_relevance():
    """_diversify picks from more-relevant sections first in round-robin."""
    from app.services.retriever import _diversify

    # Section B has higher scores than Section A
    chunks = [
        ScoredChunk("b0", "d", "text b0", "Section B", 0, 0.9, "vector"),
        ScoredChunk("b1", "d", "text b1", "Section B", 0, 0.8, "vector"),
        ScoredChunk("b2", "d", "text b2", "Section B", 0, 0.7, "vector"),
        ScoredChunk("b3", "d", "text b3", "Section B", 0, 0.6, "vector"),
        ScoredChunk("b4", "d", "text b4", "Section B", 0, 0.55, "vector"),
        ScoredChunk("a0", "d", "text a0", "Section A", 0, 0.5, "vector"),
        ScoredChunk("a1", "d", "text a1", "Section A", 0, 0.4, "vector"),
    ]
    # Top-5 all from Section B → concentration = 1.0 → diversity kicks in
    result = _diversify(chunks, k=4)

    assert len(result) == 4
    # Section B (most relevant) leads each round
    assert result[0].chunk_id == "b0"
    assert result[1].chunk_id == "a0"
    assert result[2].chunk_id == "b1"
    assert result[3].chunk_id == "a1"


# S59 — Speaker-diversity tests


def _sc(chunk_id: str, speaker: str | None, score: float) -> ScoredChunk:
    """Helper to build a ScoredChunk with a speaker field."""
    return ScoredChunk(
        chunk_id=chunk_id,
        document_id="doc1",
        text=f"text {chunk_id}",
        section_heading="",
        page=0,
        score=score,
        source="vector",
        chunk_index=0,
        speaker=speaker,
    )


def test_diversify_speaker_balanced():
    """8 chunks from Alice + 2 from Bob → both speakers in k=5 result."""
    from app.services.retriever import _diversify

    candidates = [_sc(f"a{i}", "Alice", 0.9 - i * 0.05) for i in range(8)] + [
        _sc("b0", "Bob", 0.45),
        _sc("b1", "Bob", 0.40),
    ]
    result = _diversify(candidates, k=5)

    assert len(result) == 5
    speakers = {c.speaker for c in result}
    assert "Alice" in speakers, "Alice should be in k=5 result"
    assert "Bob" in speakers, "Bob should be in k=5 result (speaker-diversity)"


def test_diversify_speaker_no_op_when_diverse():
    """3 speakers with 2 chunks each (33% each) → no reorder needed."""
    from app.services.retriever import _diversify

    candidates = [
        _sc("a0", "Alice", 0.9),
        _sc("b0", "Bob", 0.85),
        _sc("c0", "Carol", 0.80),
        _sc("a1", "Alice", 0.75),
        _sc("b1", "Bob", 0.70),
        _sc("c1", "Carol", 0.65),
    ]
    result = _diversify(candidates, k=5)

    # Concentration = 2/5 = 40% < 60% threshold → should just return top-k
    assert len(result) == 5
    # Order should be unchanged (top 5 by score)
    assert result[0].chunk_id == "a0"
    assert result[1].chunk_id == "b0"
    assert result[2].chunk_id == "c0"


def test_diversify_falls_through_to_section_when_no_speaker():
    """When all chunks have speaker=None, section-diversity path is used."""
    from app.services.retriever import _diversify

    # 8 chunks in Section A + 2 in Section B → section diversity should kick in
    candidates = [
        ScoredChunk(f"a{i}", "doc", f"t{i}", "Section A", 0, 0.9 - i * 0.05, "vector")
        for i in range(8)
    ] + [
        ScoredChunk("b0", "doc", "tb0", "Section B", 0, 0.45, "vector"),
        ScoredChunk("b1", "doc", "tb1", "Section B", 0, 0.40, "vector"),
    ]
    result = _diversify(candidates, k=5)

    assert len(result) == 5
    sections = {c.section_heading for c in result}
    assert "Section A" in sections
    assert "Section B" in sections, "Section B should appear via section-diversity"
