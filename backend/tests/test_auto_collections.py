"""Tests for S192: auto-collection per document.

Covers:
- GET /collections/by-document/{document_id} returns auto-collection or 404
- POST /collections/auto/{document_id} creates auto-collection; idempotent
- CollectionModel.auto_document_id column present
"""

import uuid

import pytest
from fastapi.testclient import TestClient

from app.main import app
from tests.factories import make_document


@pytest.fixture()
def client():
    with TestClient(app) as c:
        yield c


def _create_document(client, title="Test Book", form="prose", **facets) -> str:
    """Create a minimal document and return its id."""
    doc_id = str(uuid.uuid4())
    import asyncio  # noqa: PLC0415

    from app.database import get_session_factory  # noqa: PLC0415

    async def _insert():
        async with get_session_factory()() as session:
            doc = make_document(
                id=doc_id,
                title=title,
                form=form,
                word_count=1000,
                page_count=10,
                file_path="/tmp/fake.txt",
                **facets,
            )
            session.add(doc)
            await session.commit()

    asyncio.run(_insert())
    return doc_id


# GET /collections/by-document/{document_id}


def test_by_document_is_null_when_no_auto_collection(client):
    """Most documents are in no collection: an answer, not a 404 logged on every open (#738)."""
    resp = client.get(f"/collections/by-document/{_create_document(client)}")
    assert resp.status_code == 200
    assert resp.json() is None


def test_by_document_404_for_missing_document(client):
    resp = client.get(f"/collections/by-document/{uuid.uuid4()}")
    assert resp.status_code == 404


def test_by_document_returns_auto_collection(client):
    """GET /collections/by-document returns the auto-collection after creation."""
    doc_id = _create_document(client)
    # Create auto-collection first
    create_resp = client.post(f"/collections/auto/{doc_id}")
    assert create_resp.status_code == 201
    col_data = create_resp.json()

    # Now GET should find it
    resp = client.get(f"/collections/by-document/{doc_id}")
    assert resp.status_code == 200
    data = resp.json()
    assert data["id"] == col_data["id"]
    assert data["auto_document_id"] == doc_id


# POST /collections/auto/{document_id}


def test_create_auto_collection(client):
    """POST /collections/auto creates auto-collection with correct name and color."""
    doc_id = _create_document(client, title="The Odyssey", form="prose")
    resp = client.post(f"/collections/auto/{doc_id}")
    assert resp.status_code == 201
    data = resp.json()
    assert data["name"] == "THE-ODYSSEY-BOOK"
    assert data["auto_document_id"] == doc_id
    assert data["color"] == "#8B5CF6"  # book color


def test_an_auto_collection_is_named_for_the_kind_the_library_shows(client):
    """A technical book stored as `tech_book` was suffixed "Tech_book"; it follows the kind now."""
    doc_id = _create_document(client, title="Kubernetes", form="reference", domain="technical")
    data = client.post(f"/collections/auto/{doc_id}").json()
    assert data["name"] == "KUBERNETES-TECHNICAL"


def test_create_auto_collection_idempotent(client):
    """POST /collections/auto returns same collection on second call."""
    doc_id = _create_document(client)
    resp1 = client.post(f"/collections/auto/{doc_id}")
    assert resp1.status_code == 201
    resp2 = client.post(f"/collections/auto/{doc_id}")
    # Idempotent -- returns existing (still 201 since the endpoint always returns 201)
    assert resp2.status_code == 201
    assert resp1.json()["id"] == resp2.json()["id"]


def test_create_auto_collection_404_for_missing_document(client):
    """POST /collections/auto returns 404 when document does not exist."""
    resp = client.post(f"/collections/auto/{uuid.uuid4()}")
    assert resp.status_code == 404


# DELETE /documents/{id}: its auto-collection does not outlive it unless it holds notes


def _add_note_member(collection_id: str) -> None:
    import asyncio  # noqa: PLC0415

    from app.database import get_session_factory  # noqa: PLC0415
    from app.models import CollectionMemberModel  # noqa: PLC0415

    async def _insert():
        async with get_session_factory()() as session:
            session.add(
                CollectionMemberModel(
                    id=str(uuid.uuid4()),
                    collection_id=collection_id,
                    member_id=str(uuid.uuid4()),
                    member_type="note",
                )
            )
            await session.commit()

    asyncio.run(_insert())


def test_deleting_a_document_drops_its_empty_auto_collection(client):
    doc_id = _create_document(client)
    col_id = client.post(f"/collections/auto/{doc_id}").json()["id"]

    assert client.delete(f"/documents/{doc_id}").status_code in (200, 204)

    assert client.get(f"/collections/by-document/{doc_id}").status_code == 404
    assert client.get(f"/collections/{col_id}").status_code == 404


def test_deleting_a_document_keeps_an_auto_collection_that_holds_notes(client):
    doc_id = _create_document(client)
    col_id = client.post(f"/collections/auto/{doc_id}").json()["id"]
    _add_note_member(col_id)

    assert client.delete(f"/documents/{doc_id}").status_code in (200, 204)

    assert client.get(f"/collections/by-document/{doc_id}").status_code == 404
    kept = client.get(f"/collections/{col_id}")
    assert kept.status_code == 200
    assert kept.json()["auto_document_id"] is None
