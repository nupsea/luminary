"""An import that cannot work says why, and a re-import that fails leaves the document alone."""

import uuid

import httpx
import pytest
from httpx import ASGITransport, AsyncClient

from app.main import app
from app.models import ChunkModel, SectionModel
from app.services import article_extractor
from app.services.ingestion_jobs import IngestionJobRegistry
from app.services.network_errors import explain_page_status
from app.workflows.ingestion_nodes.parse import parse_node
from tests.factories import make_chunk, make_document, make_section

URL = "https://example.test/post"


def _refusal(code: int) -> httpx.HTTPStatusError:
    request = httpx.Request("GET", URL)
    return httpx.HTTPStatusError("x", request=request, response=httpx.Response(code))


def _client() -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://t")


@pytest.mark.parametrize(
    ("code", "says"),
    [(403, "attach the saved page"), (404, "no page at that address"), (500, "Try again later")],
)
async def test_a_page_the_site_refuses_says_what_to_do(test_db, monkeypatch, code, says):
    async def refused(*_args):
        raise _refusal(code)

    async def page(_url):
        return None

    monkeypatch.setattr("app.routers.documents.fetch_remote_document", page)
    monkeypatch.setattr("app.routers.documents.read_start_page", refused)
    async with _client() as client:
        response = await client.post("/documents/ingest-url", json={"url": URL})
    assert response.status_code == 400
    assert says in response.json()["detail"]
    assert "developer.mozilla.org" not in response.json()["detail"]


async def test_a_failed_reimport_says_why_and_keeps_the_document(test_db, monkeypatch):
    _, factory, tmp_path = test_db
    doc_id = str(uuid.uuid4())
    raw = tmp_path / f"{doc_id}.md"
    raw.write_text("The stored article.", encoding="utf-8")
    async with factory() as session:
        session.add(make_document(id=doc_id, format="md", file_path=str(raw), source_url=URL))
        session.add(make_section(id="sec1", document_id=doc_id))
        session.add(make_chunk(id="chunk1", document_id=doc_id, section_id="sec1"))
        await session.commit()

    async def refused(*_args):
        raise _refusal(403)

    monkeypatch.setattr("app.routers.documents.read_start_page", refused)
    async with _client() as client:
        response = await client.post(f"/documents/{doc_id}/reparse", json={"confirm": True})
    assert response.status_code == 400
    assert response.json()["detail"] == explain_page_status(403)
    assert raw.read_text(encoding="utf-8") == "The stored article."
    async with factory() as session:
        assert await session.get(SectionModel, "sec1") is not None
        assert await session.get(ChunkModel, "chunk1") is not None


async def test_a_confirmed_reimport_reads_as_running_at_once(test_db, monkeypatch):
    """The reader asks for the status straight away; "complete" would leave it on the old text."""
    _, factory, tmp_path = test_db
    doc_id = str(uuid.uuid4())
    raw = tmp_path / f"{doc_id}.txt"
    raw.write_text("The stored text.", encoding="utf-8")
    async with factory() as session:
        session.add(make_document(id=doc_id, format="txt", stage="complete", file_path=str(raw)))
        await session.commit()

    def launch(_registry, _doc_id, work):
        work.close()

    monkeypatch.setattr(IngestionJobRegistry, "launch", launch)
    async with _client() as client:
        response = await client.post(f"/documents/{doc_id}/reparse", json={"confirm": True})
        assert response.status_code == 200, response.text
        status = (await client.get(f"/documents/{doc_id}/status")).json()
    assert status["stage"] == "parsing" and not status["done"]


@pytest.mark.parametrize("text", ["", " \n\n "])
async def test_a_file_without_text_is_not_a_finished_import(test_db, text):
    _, factory, tmp_path = test_db
    raw = tmp_path / "empty.txt"
    raw.write_text(text, encoding="utf-8")
    async with factory() as session:
        session.add(make_document(id="empty", format="txt", file_path=str(raw)))
        await session.commit()
    with pytest.raises(Exception, match="no text in it"):
        await parse_node({"document_id": "empty", "file_path": str(raw), "format": "txt"})


@pytest.mark.parametrize("named_is_served", [True, False])
async def test_a_site_that_refuses_a_browser_is_asked_once_by_name(monkeypatch, named_is_served):
    agents: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        agents.append(request.headers["user-agent"])
        served = named_is_served and agents[-1].startswith("Luminary (+https://")
        return httpx.Response(200 if served else 403, text="<p>page</p>")

    class NoScraper:
        def get(self, *_args, **_kwargs):
            raise OSError("refused")

    real = httpx.AsyncClient
    monkeypatch.setattr("cloudscraper.create_scraper", NoScraper)
    monkeypatch.setattr(
        article_extractor.httpx,
        "AsyncClient",
        lambda **_kwargs: real(transport=httpx.MockTransport(answer)),
    )
    fetch = article_extractor.ArticleExtractor().fetch_html(URL)
    if named_is_served:
        assert await fetch == "<p>page</p>"
    else:
        with pytest.raises(httpx.HTTPStatusError):
            await fetch
    assert len(agents) == 2 and "Luminary" not in agents[0]
