"""Tests for S170: Note vector dimension fix, ReindexService, and admin endpoint."""

import os
import statistics
import time
import uuid
from datetime import UTC, datetime
from unittest.mock import MagicMock, patch

import pyarrow as pa
import pytest
from fastapi.testclient import TestClient

import app.services.vector_store as vs_module
from app.main import app
from app.models import NoteModel, NoteTagIndexModel  # noqa: F401
from app.services.vector_store import EMBEDDING_DIM
from tests.factories import make_note

# Fixtures


@pytest.fixture
def test_db(memory_db, monkeypatch):
    monkeypatch.setattr(vs_module, "_lancedb_service", None)
    return memory_db


@pytest.fixture
def client(test_db):
    """Sync TestClient bound to the test_db fixture."""
    with TestClient(app) as c:
        yield c


# Helper


def _make_note(note_id: str | None = None, content: str = "test", **kwargs) -> NoteModel:
    return make_note(
        id=note_id,
        content=content,
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
        **kwargs,
    )


# Test: dim mismatch detection triggers drop-and-recreate


def test_dim_mismatch_triggers_drop_and_recreate(tmp_path):
    """A table whose vector dimension is not the shared one is dropped and recreated.

    This case used to assert the opposite -- that a 384-dim table gets dropped --
    because `NOTE_VECTOR_DIM` was a hand-written 1024. The test passed while
    every note embedding was rejected (I-9). 1024 is the shape that actually
    shipped, so it is the shape this now feeds in.
    """
    from app.services.vector_store import NOTE_TABLE_NAME, NOTE_VECTOR_DIM, LanceDBService

    svc = LanceDBService()

    # The shape found in a real library: a note table left at 1024.
    bad_schema = pa.schema(
        [
            pa.field("note_id", pa.string()),
            pa.field("document_id", pa.string()),
            pa.field("content", pa.string()),
            pa.field("vector", pa.list_(pa.float32(), 1024)),
        ]
    )
    mock_table = MagicMock()
    mock_table.schema = bad_schema
    # Every write to it failed, so it holds nothing.
    mock_table.count_rows.return_value = 0

    mock_db = MagicMock()
    mock_db.list_tables.return_value.tables = [NOTE_TABLE_NAME]
    mock_db.open_table.return_value = mock_table
    mock_db.create_table.return_value = MagicMock()

    svc._db = mock_db

    import logging

    with patch.object(logging.getLogger("app.services.vector_store"), "warning") as mock_warn:
        svc._get_or_create_note_table()

    # drop_table should have been called once with the note table name
    mock_db.drop_table.assert_called_once_with(NOTE_TABLE_NAME)
    # create_table should have been called to recreate
    mock_db.create_table.assert_called_once()
    # Warning should have been logged mentioning the dim mismatch
    assert mock_warn.called
    warn_args = mock_warn.call_args[0]
    assert 1024 in warn_args
    assert NOTE_VECTOR_DIM in warn_args


@pytest.mark.parametrize("name", ["chunk_vectors_v3", "note_vectors_v2", "concept_vectors_v1"])
def test_a_table_of_another_width_holding_rows_is_refused_never_dropped(tmp_path, name):
    """Written by another embedder: its rows are rebuilt by a re-embed, not deleted (I-9)."""
    from app.exceptions import Conflict
    from app.services.vector_store import TABLES, LanceDBService

    key, schema = TABLES[name]
    other = 1024 if schema.field("vector").type.list_size != 1024 else 384
    wrong = schema.set(
        schema.get_field_index("vector"), pa.field("vector", pa.list_(pa.float32(), other))
    )
    row = {f.name: 0 if pa.types.is_integer(f.type) else "" for f in wrong}
    svc = LanceDBService(directory=tmp_path)
    svc._connect()
    svc._db.create_table(name, schema=wrong).add([{**row, key: "k", "vector": [0.0] * other}])

    with pytest.raises(Conflict, match="re-embed"):
        svc.keys(name)
    assert svc._db.open_table(name).count_rows() == 1


def test_correct_dim_does_not_trigger_drop(tmp_path):
    """A table already at the shared dimension is left alone."""
    from app.services.vector_store import NOTE_TABLE_NAME, NOTE_VECTOR_DIM, LanceDBService

    svc = LanceDBService()

    good_schema = pa.schema(
        [
            pa.field("note_id", pa.string()),
            pa.field("document_id", pa.string()),
            pa.field("content", pa.string()),
            pa.field("vector", pa.list_(pa.float32(), NOTE_VECTOR_DIM)),
        ]
    )
    mock_table = MagicMock()
    mock_table.schema = good_schema

    mock_db = MagicMock()
    mock_db.list_tables.return_value.tables = [NOTE_TABLE_NAME]
    mock_db.open_table.return_value = mock_table

    svc._db = mock_db
    result = svc._get_or_create_note_table()

    mock_db.drop_table.assert_not_called()
    assert result is mock_table


# Test: reindex_notes returns correct reindexed count


@pytest.mark.anyio
async def test_reindex_notes_reindexes_absent_notes(test_db):
    """reindex_notes returns reindexed=2 when 2 of 3 notes are absent from LanceDB."""
    engine, factory, _ = test_db

    note_ids = [str(uuid.uuid4()) for _ in range(3)]
    async with factory() as session:
        for nid in note_ids:
            session.add(_make_note(nid, content=f"note content {nid}"))
        await session.commit()

    from app.services.reindex_service import ReindexService

    svc = ReindexService()

    # First note is present, last two are absent
    present_id = note_ids[0]

    def _mock_count_rows(filter_expr: str) -> int:
        nid = filter_expr.split("'")[1]
        return 1 if nid == present_id else 0

    mock_tbl = MagicMock()
    mock_tbl.count_rows.side_effect = _mock_count_rows

    mock_vs = MagicMock()
    mock_vs._get_or_create_note_table.return_value = mock_tbl
    mock_vs.upsert_note_vector = MagicMock()

    mock_embedder = MagicMock()
    mock_embedder.encode.return_value = [[0.0] * EMBEDDING_DIM]

    with (
        patch("app.services.reindex_service.get_reindex_service"),
        patch("app.services.vector_store.get_lancedb_service", return_value=mock_vs),
        patch("app.services.embedder.get_embedding_service", return_value=mock_embedder),
    ):
        async with factory() as session:
            report = await svc.reindex_notes(session)

    assert report["total"] == 3
    assert report["reindexed"] == 2
    assert report["failed"] == 0
    assert mock_vs.upsert_note_vector.call_count == 2


@pytest.mark.anyio
async def test_reindex_notes_counts_failed_on_exception(test_db):
    """reindex_notes increments failed when embedding raises."""
    engine, factory, _ = test_db

    note_ids = [str(uuid.uuid4()) for _ in range(2)]
    async with factory() as session:
        for nid in note_ids:
            session.add(_make_note(nid))
        await session.commit()

    from app.services.reindex_service import ReindexService

    svc = ReindexService()

    mock_tbl = MagicMock()
    mock_tbl.count_rows.return_value = 0  # all absent

    mock_vs = MagicMock()
    mock_vs._get_or_create_note_table.return_value = mock_tbl

    mock_embedder = MagicMock()
    mock_embedder.encode.side_effect = RuntimeError("embedding unavailable")

    with (
        patch("app.services.vector_store.get_lancedb_service", return_value=mock_vs),
        patch("app.services.embedder.get_embedding_service", return_value=mock_embedder),
    ):
        async with factory() as session:
            report = await svc.reindex_notes(session)

    assert report["total"] == 2
    assert report["reindexed"] == 0
    assert report["failed"] == 2


# Test: admin key auth


def test_reindex_endpoint_wrong_key_returns_403(test_db, monkeypatch):
    """POST /admin/notes/reindex returns 403 when X-Admin-Key is wrong and ADMIN_KEY set."""
    monkeypatch.setenv("ADMIN_KEY", "supersecret")
    from app.config import get_settings

    get_settings.cache_clear()
    try:
        with TestClient(app) as c:
            resp = c.post("/admin/notes/reindex", headers={"X-Admin-Key": "wrongkey"})
        assert resp.status_code == 403
    finally:
        monkeypatch.delenv("ADMIN_KEY", raising=False)
        get_settings.cache_clear()


def test_reindex_endpoint_correct_key_returns_200(test_db, monkeypatch):
    """POST /admin/notes/reindex returns 200 with correct X-Admin-Key."""
    monkeypatch.setenv("ADMIN_KEY", "supersecret")
    from app.config import get_settings

    get_settings.cache_clear()

    try:
        with TestClient(app) as c:
            resp = c.post("/admin/notes/reindex", headers={"X-Admin-Key": "supersecret"})
        assert resp.status_code == 200
        body = resp.json()
        assert body["queued"] is True
        assert isinstance(body["total_notes"], int)
    finally:
        monkeypatch.delenv("ADMIN_KEY", raising=False)
        get_settings.cache_clear()


def test_reindex_endpoint_denied_when_admin_key_empty(test_db):
    """Admin routes fail closed when ADMIN_KEY is unset.

    This previously asserted the opposite -- an empty ADMIN_KEY short-circuited
    the check and left admin routes open on every default install. Auth that
    disables itself by default is the bug, so the expectation is inverted.
    """
    from app.config import get_settings

    get_settings.cache_clear()
    assert get_settings().ADMIN_KEY == ""

    with TestClient(app) as c:
        resp = c.post("/admin/notes/reindex")
    assert resp.status_code == 403


# Performance test: 1,000-note tag query p95 < 100ms


@pytest.mark.slow
@pytest.mark.skipif(
    not os.getenv("LUMINARY_PERF_TESTS"),
    reason="Set LUMINARY_PERF_TESTS=1 to run performance tests",
)
@pytest.mark.anyio
async def test_tag_query_p95_under_100ms_at_1000_notes(test_db):
    """GET /notes?tag=science p95 < 100ms with 1,000 notes + NoteTagIndexModel indexes."""
    engine, factory, _ = test_db

    # Insert 1,000 NoteModel + NoteTagIndexModel rows
    async with factory() as session:
        for i in range(1000):
            nid = str(uuid.uuid4())
            note = make_note(
                id=nid,
                content=f"note {i}",
                tags=["science"],
                created_at=datetime.now(UTC),
                updated_at=datetime.now(UTC),
            )
            session.add(note)
            session.add(
                NoteTagIndexModel(
                    note_id=nid,
                    tag_full="science",
                    tag_root="science",
                    tag_parent="",
                )
            )
        await session.commit()

    times: list[float] = []
    with TestClient(app) as c:
        for _ in range(10):
            start = time.perf_counter()
            resp = c.get("/notes?tag=science")
            elapsed = time.perf_counter() - start
            assert resp.status_code == 200
            times.append(elapsed)

    p95 = statistics.quantiles(times, n=20)[18]  # 95th percentile
    assert p95 < 0.1, f"p95 tag query latency {p95 * 1000:.1f}ms exceeds 100ms threshold"
