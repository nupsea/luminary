"""A URL that points at a file must be ingested as that file, or refused.

The bug: a link to a PDF in a GitHub repository was fetched as an HTML page and
the site's navigation chrome was stored as the document, reporting success.
"""

import uuid

import httpx
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from app.main import app  # noqa: F401 (used via ASGITransport)
from app.models import DocumentModel
from app.services import remote_source
from app.services.remote_source import (
    RemoteDocumentTooLarge,
    UningestibleRemoteContent,
    canonical_source_url,
    fetch_remote_document,
)

MINIMAL_PDF = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n"

# What GitHub serves at a /blob/ URL: a shell whose text is all navigation.
GITHUB_BLOB_HTML = b"""<!doctype html><html><body>
<nav>Skip to content Navigation Menu Sign in Appearance settings Platform
GitHub Copilot Write better code with AI</nav></body></html>"""


@pytest.fixture
def serve(monkeypatch):
    """Answer every request from a routing table instead of the network."""
    requested: list[str] = []

    def _install(routes: dict[str, httpx.Response]):
        def handler(request: httpx.Request) -> httpx.Response:
            requested.append(str(request.url))
            for prefix, response in routes.items():
                if str(request.url).startswith(prefix):
                    return response
            return httpx.Response(404)

        real_client = httpx.AsyncClient

        def factory(*args, **kwargs):
            kwargs["transport"] = httpx.MockTransport(handler)
            return real_client(*args, **kwargs)

        monkeypatch.setattr(remote_source.httpx, "AsyncClient", factory)
        return requested

    return _install


# The URL rewrite


def test_github_blob_url_is_rewritten_to_the_raw_file():
    assert (
        canonical_source_url("https://github.com/owner/repo/blob/main/paper.pdf")
        == "https://raw.githubusercontent.com/owner/repo/main/paper.pdf"
    )


def test_gitlab_blob_url_is_rewritten_to_the_raw_file():
    assert (
        canonical_source_url("https://gitlab.com/group/sub/project/-/blob/main/doc.pdf")
        == "https://gitlab.com/group/sub/project/-/raw/main/doc.pdf"
    )


def test_an_ordinary_article_url_is_left_alone():
    url = "https://example.com/blog/how-we-built-it"
    assert canonical_source_url(url) == url


def test_a_github_url_that_is_not_a_blob_is_left_alone():
    url = "https://github.com/owner/repo/issues/40"
    assert canonical_source_url(url) == url


# What the fetch decides


async def test_a_pdf_behind_a_blob_url_is_fetched_from_the_raw_url(serve):
    requested = serve(
        {
            "https://raw.githubusercontent.com/": httpx.Response(
                200, content=MINIMAL_PDF, headers={"content-type": "application/pdf"}
            ),
            "https://github.com/": httpx.Response(
                200, content=GITHUB_BLOB_HTML, headers={"content-type": "text/html"}
            ),
        }
    )

    doc = await fetch_remote_document("https://github.com/owner/repo/blob/main/except.pdf")

    assert doc is not None
    assert doc.content == MINIMAL_PDF
    assert doc.format == "pdf"
    assert doc.filename == "except"
    assert requested == ["https://raw.githubusercontent.com/owner/repo/main/except.pdf"], (
        "the viewer page must never be fetched -- its chrome is what got stored as a document"
    )


async def test_a_pdf_served_as_octet_stream_is_still_recognised(serve):
    serve(
        {
            "https://": httpx.Response(
                200, content=MINIMAL_PDF, headers={"content-type": "application/octet-stream"}
            )
        }
    )

    doc = await fetch_remote_document("https://files.example.com/download?id=7")

    assert doc is not None, "the magic bytes decide, not the declared type"
    assert doc.format == "pdf"


async def test_an_html_page_is_left_to_the_article_extractor(serve):
    serve(
        {
            "https://": httpx.Response(
                200,
                content=b"<html><body><p>real prose</p></body></html>",
                headers={"content-type": "text/html; charset=utf-8"},
            )
        }
    )

    assert await fetch_remote_document("https://example.com/blog/post") is None


async def test_plain_text_is_left_to_the_article_extractor(serve):
    serve(
        {
            "https://": httpx.Response(
                200, content=b"just prose", headers={"content-type": "text/plain"}
            )
        }
    )

    assert await fetch_remote_document("https://example.com/notes.txt") is None


async def test_a_word_document_is_refused_by_name(serve):
    serve(
        {
            "https://": httpx.Response(
                200,
                content=b"PK\x03\x04binary",
                headers={
                    "content-type": (
                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                    )
                },
            )
        }
    )

    with pytest.raises(UningestibleRemoteContent) as exc:
        await fetch_remote_document("https://example.com/report.docx")
    assert "Word document" in str(exc.value)


async def test_an_oversized_pdf_is_refused_rather_than_buffered(serve, monkeypatch):
    monkeypatch.setattr(remote_source, "_MAX_BYTES", 4096)
    serve(
        {
            "https://": httpx.Response(
                200,
                content=MINIMAL_PDF + b"\x00" * 20000,
                headers={"content-type": "application/pdf"},
            )
        }
    )

    with pytest.raises(RemoteDocumentTooLarge):
        await fetch_remote_document("https://example.com/huge.pdf")


async def test_an_unreachable_url_raises_rather_than_falling_through(serve):
    serve({"https://": httpx.Response(500)})

    with pytest.raises(httpx.HTTPStatusError):
        await fetch_remote_document("https://example.com/gone.pdf")


async def test_a_refused_sniff_leaves_the_page_to_the_article_extractor(serve):
    """Wikimedia answers this client 403 and the extractor's own fetch 200.

    Raising here aborted the ingest before the extractor ever ran, so a Wikipedia
    link could not be added from a home connection.
    """
    serve({"https://": httpx.Response(403)})

    assert await fetch_remote_document("https://en.wikipedia.org/wiki/Spaced_repetition") is None


async def test_a_missing_page_still_fails_the_request(serve):
    serve({"https://": httpx.Response(404)})

    with pytest.raises(httpx.HTTPStatusError):
        await fetch_remote_document("https://example.com/typo")


@pytest.mark.parametrize(
    "url",
    [
        "https://claude.ai/artifact/Ras74RueBG78azA9UQckRo#8db0990c-95bf",
        "https://claude.ai/code/artifact/c715c00e-c05a-4f02-8df6-bb92da9b41f2",
    ],
)
async def test_a_claude_artifact_link_is_refused_without_fetching_it(serve, url):
    requested = serve({"https://": httpx.Response(200, content=b"<html></html>")})

    with pytest.raises(UningestibleRemoteContent) as exc:
        await fetch_remote_document(url)
    assert "signed in to claude.ai" in str(exc.value)
    assert requested == []


async def test_a_claude_page_that_is_not_an_artifact_is_still_fetched(serve):
    page = httpx.Response(200, content=b"<html></html>", headers={"content-type": "text/html"})
    requested = serve({"https://": page})

    assert await fetch_remote_document("https://claude.ai/download") is None
    assert requested == ["https://claude.ai/download"]


# End to end through the endpoint


async def test_ingest_url_stores_a_linked_pdf_as_a_pdf(test_db, serve, monkeypatch):
    _engine, factory, tmp_path = test_db

    async def _mock_run_ingestion(document_id, file_path, fmt, content_type=None, **_kwargs):
        pass

    monkeypatch.setattr("app.routers.documents.run_ingestion", _mock_run_ingestion)
    serve(
        {
            "https://raw.githubusercontent.com/": httpx.Response(
                200, content=MINIMAL_PDF, headers={"content-type": "application/pdf"}
            )
        }
    )

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(
            "/documents/ingest-url",
            json={"url": "https://github.com/owner/repo/blob/main/except.pdf"},
        )

    assert resp.status_code == 200, resp.text
    doc_id = resp.json()["document_id"]

    async with factory() as session:
        doc = (
            await session.execute(select(DocumentModel).where(DocumentModel.id == doc_id))
        ).scalar_one()

    assert doc.format == "pdf", "a PDF stored as markdown is the bug this closes"
    assert doc.source_url == "https://raw.githubusercontent.com/owner/repo/main/except.pdf"
    assert (tmp_path / "raw" / f"{doc_id}.pdf").read_bytes() == MINIMAL_PDF


async def test_ingest_url_refuses_a_linked_word_document_with_415(test_db, serve):
    serve(
        {
            "https://": httpx.Response(
                200,
                content=b"PK\x03\x04binary",
                headers={"content-type": "application/msword"},
            )
        }
    )

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(
            "/documents/ingest-url", json={"url": "https://example.com/report.doc"}
        )

    assert resp.status_code == 415
    assert "upload the file" in resp.json()["detail"]


async def test_ingest_url_refuses_a_claude_artifact_with_415(test_db, serve):
    _engine, factory, _tmp = test_db
    serve({})

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(
            "/documents/ingest-url",
            json={"url": "https://claude.ai/artifact/Ras74RueBG78azA9UQckRo"},
        )

    assert resp.status_code == 415
    assert "Export it from claude.ai" in resp.json()["detail"]
    async with factory() as session:
        assert (await session.execute(select(DocumentModel))).first() is None


async def test_ingest_url_still_creates_an_article_for_a_web_page(test_db, serve, monkeypatch):
    """The article path must be untouched by the probe in front of it."""
    _engine, factory, _tmp = test_db

    async def _mock_run_ingestion(document_id, file_path, fmt, content_type=None, **_kwargs):
        pass

    monkeypatch.setattr("app.routers.documents.run_ingestion", _mock_run_ingestion)
    serve(
        {
            "https://": httpx.Response(
                200, content=b"<html></html>", headers={"content-type": "text/html"}
            )
        }
    )

    from app.types import ParsedDocument, Section

    class _Extractor:
        async def fetch_html(self, url):
            return "<html></html>"

        async def extract_html(self, url, html, doc_id, fetch_mode):
            return ParsedDocument(
                title="A Real Article",
                format="md",
                pages=1,
                word_count=3,
                sections=[
                    Section(
                        heading="A Real Article", level=1, text="a b c", page_start=0, page_end=0
                    )
                ],
                raw_text="a b c",
                warnings=[],
            )

    monkeypatch.setattr("app.services.linked_pages.get_article_extractor", lambda: _Extractor())

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(
            "/documents/ingest-url", json={"url": "https://example.com/blog/post"}
        )

    assert resp.status_code == 200, resp.text
    async with factory() as session:
        doc = (
            await session.execute(
                select(DocumentModel).where(DocumentModel.id == resp.json()["document_id"])
            )
        ).scalar_one()
    assert doc.format == "md"
    assert doc.title == "A Real Article"


async def test_document_ids_are_distinct_per_ingest(test_db, serve, monkeypatch):
    """Guards the shared doc_id the PDF branch inherits from the article branch."""

    async def _mock_run_ingestion(document_id, file_path, fmt, content_type=None, **_kwargs):
        pass

    monkeypatch.setattr("app.routers.documents.run_ingestion", _mock_run_ingestion)
    serve(
        {
            "https://": httpx.Response(
                200, content=MINIMAL_PDF, headers={"content-type": "application/pdf"}
            )
        }
    )

    seen = set()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        for _ in range(2):
            resp = await client.post(
                "/documents/ingest-url", json={"url": "https://example.com/paper.pdf"}
            )
            assert resp.status_code == 200, resp.text
            seen.add(resp.json()["document_id"])

    assert len(seen) == 2
    assert all(uuid.UUID(s) for s in seen)


async def test_a_saved_page_is_recorded_as_saved_not_as_a_webview_render(
    test_db, serve, monkeypatch
):
    """Two sources of supplied HTML must stay attributable in the report."""
    _engine, factory, _tmp = test_db

    async def _mock_run_ingestion(document_id, file_path, fmt, content_type=None, **_kwargs):
        pass

    monkeypatch.setattr("app.routers.documents.run_ingestion", _mock_run_ingestion)
    serve(
        {
            "https://": httpx.Response(
                200, content=b"<html></html>", headers={"content-type": "text/html"}
            )
        }
    )

    from app.types import ParsedDocument, Section

    seen: dict = {}

    class _Extractor:
        async def fetch_html(self, url):
            raise AssertionError("the saved page was supplied; nothing should be fetched")

        async def extract_html(self, url, html, doc_id, fetch_mode):
            seen["rendered_html"] = html
            return ParsedDocument(
                title="A Members Post",
                format="md",
                pages=1,
                word_count=3,
                sections=[
                    Section(
                        heading="A Members Post", level=1, text="a b c", page_start=0, page_end=0
                    )
                ],
                raw_text="a b c",
                warnings=[],
                extraction_report={"fetch": "webview", "complete": True},
            )

    monkeypatch.setattr("app.services.linked_pages.get_article_extractor", lambda: _Extractor())

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(
            "/documents/ingest-url",
            json={
                "url": "https://example.com/members/post",
                "rendered_html": "<html>signed in</html>",
                "render_state": "saved",
            },
        )

    assert resp.status_code == 200, resp.text
    assert seen["rendered_html"] == "<html>signed in</html>"
    async with factory() as session:
        doc = (
            await session.execute(
                select(DocumentModel).where(DocumentModel.id == resp.json()["document_id"])
            )
        ).scalar_one()
    assert doc.extraction_report["fetch"] == "saved"
