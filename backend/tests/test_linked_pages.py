"""A contents page imports with the pages it lists: one level, capped, furniture removed."""

from pathlib import Path
from urllib.robotparser import RobotFileParser

import pytest
from httpx import ASGITransport, AsyncClient

from app.main import app
from app.models import DocumentModel
from app.services import linked_pages
from app.services.article_extractor import PageHasNoText
from app.services.linked_pages import (
    ContentsLink,
    LinkedPage,
    combined_report,
    compose,
    contents_links,
    drop_repeated_blocks,
)
from app.types import ParsedDocument

START = "https://docs.example.test/manual/"
SIDEBAR = "\n\n".join(
    ["**Chapters**"] + [f"{i}. [Chapter {i}](/manual/c{i}/)" for i in range(1, 6)]
)


def _contents_html(hrefs: list[str]) -> str:
    items = "".join(f'<li><a href="{h}">{h.strip("/").split("/")[-1]}</a></li>' for h in hrefs)
    return f"<html><body><nav><ol>{items}</ol></nav><main><p>Welcome.</p></main></body></html>"


def _parsed(text: str, title: str = "T", report: dict | None = None) -> ParsedDocument:
    return ParsedDocument(
        title=title,
        format="md",
        pages=1,
        word_count=len(text.split()),
        sections=[],
        raw_text=text,
        extraction_report=report,
    )


class TestContentsLinks:
    def test_a_manual_lists_its_pages_in_its_own_order(self):
        html = _contents_html(
            [
                "/manual/",
                "/manual/getting-started/",
                "/manual/navigation/",
                "https://docs.example.test/manual/themes/#colours",
                "/manual/navigation/",
                "/manual/print.pdf",
                "/manual/search?q=x",
                "/news/",
                "https://other.example.test/manual/x/",
                "/manual/hotkeys/",
            ]
        )
        assert [link.url for link in contents_links(html, START)] == [
            "https://docs.example.test/manual/getting-started/",
            "https://docs.example.test/manual/navigation/",
            "https://docs.example.test/manual/themes/",
            "https://docs.example.test/manual/hotkeys/",
        ]

    def test_a_link_keeps_the_first_label_that_names_it(self):
        html = (
            '<a href="/manual/a/"><img src="i.png"></a><a href="/manual/a/">Alpha</a>'
            '<a href="/manual/b/">B</a><a href="/manual/c/">C</a>'
        )
        assert contents_links(html, START)[0] == ContentsLink(
            "https://docs.example.test/manual/a/", "Alpha"
        )

    def test_an_article_beside_its_siblings_lists_nothing(self):
        html = _contents_html(["/blog/one/", "/blog/two/", "/blog/three/", "/blog/four/"])
        assert contents_links(html, "https://example.test/blog/this-post") == []

    def test_a_site_root_lists_nothing(self):
        html = _contents_html(["/a/", "/b/", "/c/", "/d/"])
        assert contents_links(html, "https://example.test/") == []

    def test_two_pages_beneath_are_not_a_contents_page(self):
        html = _contents_html(["/manual/a/", "/manual/b/"])
        assert contents_links(html, START) == []

    def test_an_articles_comment_links_do_not_make_it_a_contents_page(self):
        """A Substack post links each comment beneath its own path."""
        post = "https://example.test/p/a-post"
        html = _contents_html(
            ["/p/a-post/comment/1", "/p/a-post/comment/2", "/p/a-post/comments", "/p/a-post/feed"]
        )
        assert contents_links(html, post) == []

    def test_a_manual_keeps_its_comments_chapter(self):
        html = _contents_html(["/manual/a/", "/manual/b/", "/manual/c/", "/manual/comments/"])
        assert len(contents_links(html, START)) == 4


class TestRepeatedBlocks:
    def test_a_page_on_its_own_keeps_every_block(self):
        assert drop_repeated_blocks(["# A\n\nOne.\n\nTwo."]) == ["# A\n\nOne.\n\nTwo."]

    def test_a_sidebar_on_every_page_leaves_every_page(self):
        pages = [f"{SIDEBAR}\n\n# Page {i}\n\nBody {i}." for i in range(4)]
        cleaned = drop_repeated_blocks(pages)
        assert cleaned == [f"# Page {i}\n\nBody {i}." for i in range(4)]

    def test_a_block_on_half_the_pages_or_fewer_stays(self):
        note = "Back up your drive before installing."
        pages = [f"{note}\n\nA.", f"{note}\n\nB.", "C.", "D."]
        assert drop_repeated_blocks(pages) == pages

    def test_a_repeated_heading_keeps_its_label(self):
        pages = [f"## Next steps\n\nStep {i}." for i in range(4)]
        assert drop_repeated_blocks(pages) == pages

    def test_a_code_block_with_blank_lines_stays_whole(self):
        code = "```sh\necho one\n\n\necho two\n```"
        pages = [f"{SIDEBAR}\n\n{code}", f"{SIDEBAR}\n\nB.", f"{SIDEBAR}\n\nC."]
        assert drop_repeated_blocks(pages)[0] == code


def _page(label: str, text: str) -> LinkedPage:
    return LinkedPage(ContentsLink(f"u-{label}", label), "imported", _parsed(text))


class TestWhatIsAManual:
    def _links(self, *paths: str) -> str:
        return "".join(f'<a href="{path}">{path}</a>' for path in paths)

    def test_a_contents_page_named_index_html_lists_its_siblings(self):
        html = self._links("appetite.html", "interpreter.html", "introduction.html")
        links = contents_links(html, "https://docs.example.org/3/tutorial/index.html")
        assert [link.url for link in links] == [
            "https://docs.example.org/3/tutorial/appetite.html",
            "https://docs.example.org/3/tutorial/interpreter.html",
            "https://docs.example.org/3/tutorial/introduction.html",
        ]

    def test_a_site_root_index_html_still_lists_nothing(self):
        html = self._links("/a", "/b", "/c")
        assert contents_links(html, "https://example.org/index.html") == []

    def test_a_repository_page_is_not_a_manual_of_its_issues_and_pulls(self):
        html = self._links("/pallets/flask/issues", "/pallets/flask/pulls", "/pallets/flask/tags")
        assert contents_links(html, "https://github.com/pallets/flask") == []

    def test_a_repositorys_wiki_is_a_manual(self):
        html = self._links("/o/r/wiki/Install", "/o/r/wiki/Use", "/o/r/wiki/FAQ")
        assert len(contents_links(html, "https://github.com/o/r/wiki")) == 3


class TestCompose:
    def test_each_page_follows_under_its_own_heading_without_the_sidebar(self):
        start = _parsed(f"{SIDEBAR}\n\n# Welcome\n\nHello.", title="The Manual")
        pages = [
            _page("Getting Started", f"{SIDEBAR}\n\n# Getting Started\n\nInstall it."),
            _page("Fonts", f"{SIDEBAR}\n\nPick one."),
            LinkedPage(ContentsLink("u3", "Gone"), "failed"),
        ]
        assert compose(start, pages) == (
            "# Welcome\n\nHello.\n\n# Getting Started\n\nInstall it.\n\n# Fonts\n\nPick one.\n"
        )

    def test_a_breadcrumb_before_the_pages_heading_is_dropped_not_doubled(self):
        """omarchy's Hotkeys page opens with "Manual" before its `# Hotkeys`."""
        start = _parsed("# Welcome\n\nHello.")
        pages = [_page("Hotkeys", "Manual\n\n# Hotkeys\n\nPress Super + K.")]
        assert compose(start, pages) == "# Welcome\n\nHello.\n\n# Hotkeys\n\nPress Super + K.\n"

    def test_a_shell_comment_in_a_code_block_is_not_the_pages_heading(self):
        start = _parsed("# Welcome\n\nHello.")
        pages = [_page("Setup", "Run this:\n\n```sh\n# install\nmake\n```")]
        assert compose(start, pages).endswith(
            "# Setup\n\nRun this:\n\n```sh\n# install\nmake\n```\n"
        )

    def test_the_start_page_survives_when_no_linked_page_imports(self):
        start = _parsed("# Welcome\n\nHello.")
        pages = [LinkedPage(ContentsLink("u1", "Gone"), "empty")]
        assert compose(start, pages) == "# Welcome\n\nHello.\n"


class TestCombinedReport:
    def test_counts_sum_and_every_page_left_out_is_named(self):
        start = _parsed(
            "x",
            report={
                "captured": {"images": 1},
                "dropped": {},
                "notes": ["JS"],
                "complete": False,
                "fetch": "static",
            },
        )
        page = _parsed(
            "y",
            report={
                "captured": {"images": 2},
                "dropped": {"image": 1},
                "notes": ["JS"],
                "complete": False,
            },
        )
        pages = [
            LinkedPage(ContentsLink("a", "A"), "imported", page),
            LinkedPage(ContentsLink("b", "B"), "failed"),
            LinkedPage(ContentsLink("c", "C"), "disallowed"),
            LinkedPage(ContentsLink("d", "D"), "empty"),
        ]
        report = combined_report(start, pages, listed=6)
        assert report["captured"] == {"images": 3}
        assert report["dropped"] == {"image": 1}
        assert report["fetch"] == "static"
        assert report["complete"] is False
        assert report["notes"][0] == "JS"
        assert len(report["notes"]) == 5
        assert "lists 6 pages; the first 4" in report["notes"][1]
        assert report["pages"] == {
            "listed": 6,
            "imported": 1,
            "failed": 1,
            "disallowed": 1,
            "empty": 1,
        }

    def test_a_clean_import_says_nothing(self):
        clean = {"captured": {}, "dropped": {}, "notes": [], "complete": True}
        pages = [LinkedPage(ContentsLink("a", "A"), "imported", _parsed("y", report=clean))]
        report = combined_report(_parsed("x", report=clean), pages, listed=1)
        assert report["notes"] == [] and report["complete"] is True


class _Site:
    """Pages by URL; a page set to an exception raises it."""

    def __init__(self, pages: dict[str, object]):
        self.pages = pages
        self.fetched: list[str] = []

    async def fetch_html(self, url):
        self.fetched.append(url)
        page = self.pages[url]
        if isinstance(page, Exception):
            raise page
        return page

    async def extract_html(self, url, html, doc_id, fetch_mode):
        if html == "EMPTY":
            raise PageHasNoText("almost no readable text")
        return _parsed(html, report={"captured": {}, "dropped": {}, "notes": [], "complete": True})


def _robots_from(lines: list[str]):
    parser = RobotFileParser()
    parser.parse(lines)

    async def _robots(_url):
        return parser

    return _robots


@pytest.mark.anyio
async def test_every_outcome_is_recorded_and_progress_reaches_the_end(monkeypatch):
    site = _Site(
        {
            f"{START}a/": "# A\n\nText.",
            f"{START}b/": OSError("connection reset"),
            f"{START}c/": "EMPTY",
        }
    )
    monkeypatch.setattr(linked_pages, "get_article_extractor", lambda: site)
    monkeypatch.setattr(
        linked_pages, "_robots", _robots_from(["User-agent: *", "Disallow: /manual/private/"])
    )
    links = [ContentsLink(f"{START}{p}/", p) for p in ("a", "b", "c", "private")]
    progress: list[float] = []

    pages = await linked_pages.fetch_linked_pages(START, links, "doc", progress.append)

    assert [p.outcome for p in pages] == ["imported", "failed", "empty", "disallowed"]
    assert f"{START}private/" not in site.fetched
    assert max(progress) == 1.0


@pytest.mark.anyio
async def test_a_contents_page_imports_its_pages_as_one_document(test_db, monkeypatch):
    _, factory, _tmp = test_db
    chapters = {f"{START}{p}/": f"{SIDEBAR}\n\n# {p.title()}\n\nAbout {p}." for p in "abc"}
    site = _Site({START: _contents_html(["/manual/a/", "/manual/b/", "/manual/c/"]), **chapters})

    async def _extract(url, html, doc_id, fetch_mode):
        text = chapters.get(url, f"{SIDEBAR}\n\n# Welcome\n\nHello there.")
        return _parsed(
            text,
            title="The Manual",
            report={"captured": {}, "dropped": {}, "notes": [], "complete": True},
        )

    site.extract_html = _extract
    monkeypatch.setattr(linked_pages, "get_article_extractor", lambda: site)
    monkeypatch.setattr(linked_pages, "_robots", _robots_from([]))
    ingested: list[tuple] = []

    async def _ingest(doc_id, file_path, fmt, **_k):
        ingested.append((doc_id, file_path, fmt))

    monkeypatch.setattr("app.workflows.linked_page_ingestion.run_ingestion", _ingest)

    async def _not_a_file(_url):
        return None

    monkeypatch.setattr("app.routers.documents.fetch_remote_document", _not_a_file)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as c:
        r = await c.post("/documents/ingest-url", json={"url": START})
    assert r.status_code == 200, r.text
    doc_id = r.json()["document_id"]

    from app.services.ingestion_jobs import get_ingestion_jobs

    await get_ingestion_jobs().get(doc_id)

    ((_, file_path, fmt),) = ingested
    assert fmt == "md"
    assert Path(file_path).read_text(encoding="utf-8") == (
        "# Welcome\n\nHello there.\n\n# A\n\nAbout a.\n\n# B\n\nAbout b.\n\n# C\n\nAbout c.\n"
    )
    async with factory() as s:
        doc = await s.get(DocumentModel, doc_id)
    assert doc.title == "The Manual"
    assert doc.source_url == START
    assert doc.extraction_report["pages"] == {"listed": 3, "imported": 3}
