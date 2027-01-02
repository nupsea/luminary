"""A contents page imports with the pages it lists: one level deep, capped, in its own order.

A documentation site's sidebar lists every page of the manual on every page, so one level
from the contents page reaches the whole manual, and following further finds only the same
links again.
"""

import asyncio
import logging
import re
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from urllib.parse import SplitResult, urljoin, urlsplit, urlunsplit
from urllib.robotparser import RobotFileParser

import httpx
from bs4 import BeautifulSoup

from app.services.article_extractor import USER_AGENTS, PageHasNoText, get_article_extractor
from app.types import ParsedDocument

logger = logging.getLogger(__name__)

# omarchy.org/manual/ lists 51 chapters; the cap bounds the fetch, never a page's text.
MAX_LINKED_PAGES = 100
# A page listing 3+ pages beneath its own path is a contents page; an article lists none there.
MIN_CONTENTS_LINKS = 3
_FETCH_WIDTH = 4
_MAX_CRAWL_DELAY_S = 10.0
_ROBOTS_AGENT = "Luminary"
_NOT_A_PAGE = re.compile(
    r"\.(pdf|zip|gz|tgz|tar|dmg|exe|png|jpe?g|gif|svg|webp|mp3|mp4|webm|xml|json|txt|css|js)$",
    re.I,
)
# What a site hangs beneath every article: replies (Substack, WordPress), a feed, an AMP copy.
# These alone do not make a contents page; a manual keeps a chapter that has such a name.
_ARTICLE_EXTRA = re.compile(r"(comments?|comment-page-\d+|feed|amp|embed|trackback)(/|$)", re.I)
# A repository page lists its own screens (issues, pulls, branches); only its wiki is a manual.
_CODE_HOSTS = frozenset({"github.com", "gitlab.com", "bitbucket.org", "codeberg.org"})
_FENCE = re.compile(r"^\s*(```|~~~)")


@dataclass(frozen=True)
class ContentsLink:
    url: str
    label: str


@dataclass(frozen=True)
class LinkedPage:
    link: ContentsLink
    outcome: str  # imported | empty | failed | disallowed
    parsed: ParsedDocument | None = None


async def read_start_page(
    url: str, doc_id: str, rendered_html: str | None
) -> tuple[ParsedDocument, list[ContentsLink]]:
    extractor = get_article_extractor()
    html = rendered_html or await extractor.fetch_html(url)
    parsed = await extractor.extract_html(
        url, html, doc_id, "webview" if rendered_html else "static"
    )
    return parsed, contents_links(html, url)


def contents_links(html: str, page_url: str) -> list[ContentsLink]:
    """Pages beneath this page's own path, in the order the page first links them.

    Scoped to the path, not the site: a site root, or an article whose path has nothing
    beneath it, lists nothing, so only a page that is an index for its section expands.
    """
    start = urlsplit(page_url)
    path = re.sub(r"/index\.html?$", "/", start.path)
    prefix = path if path.endswith("/") else f"{path}/"
    if prefix == "/" or (start.netloc in _CODE_HOSTS and "/wiki/" not in prefix):
        return []
    labels: dict[str, str] = {}
    for anchor in BeautifulSoup(html, "html.parser").find_all("a", href=True):
        target = urlsplit(urljoin(page_url, anchor["href"]))
        if not _beneath(target, start, prefix):
            continue
        url = urlunsplit((target.scheme, target.netloc, target.path, "", ""))
        if not labels.get(url):
            labels[url] = " ".join(anchor.get_text().split())
    if _chapter_count(labels, prefix) < MIN_CONTENTS_LINKS:
        return []
    return [ContentsLink(url, label) for url, label in labels.items()]


def _chapter_count(urls: Iterable[str], prefix: str) -> int:
    below = (urlsplit(url).path.removeprefix(prefix) for url in urls)
    return sum(not _ARTICLE_EXTRA.match(path) for path in below)


def _beneath(target: SplitResult, start: SplitResult, prefix: str) -> bool:
    """A page on the same site under `prefix`, other than the start page and not a file."""
    return (
        target.scheme in ("http", "https")
        and target.netloc == start.netloc
        and not target.query
        and target.path.startswith(prefix)
        and target.path.rstrip("/") != start.path.rstrip("/")
        and not _NOT_A_PAGE.search(target.path)
    )


async def _robots(page_url: str) -> RobotFileParser | None:
    """The site's robots.txt, or None when it has none to give."""
    parts = urlsplit(page_url)
    robots_url = urlunsplit((parts.scheme, parts.netloc, "/robots.txt", "", ""))
    try:
        async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as client:
            resp = await client.get(robots_url, headers={"User-Agent": USER_AGENTS[0]})
    except httpx.HTTPError as exc:
        logger.info("No robots.txt from %s: %s", robots_url, exc)
        return None
    if resp.status_code != 200:
        return None
    parser = RobotFileParser()
    parser.parse(resp.text.splitlines())
    return parser


async def fetch_linked_pages(
    page_url: str,
    links: list[ContentsLink],
    doc_id: str,
    on_progress: Callable[[float], None],
) -> list[LinkedPage]:
    extractor = get_article_extractor()
    robots = await _robots(page_url)
    delay = robots.crawl_delay(_ROBOTS_AGENT) if robots else None
    gate = asyncio.Semaphore(1 if delay else _FETCH_WIDTH)
    done = 0

    async def fetch(link: ContentsLink) -> LinkedPage:
        if robots and not robots.can_fetch(_ROBOTS_AGENT, link.url):
            return LinkedPage(link, "disallowed")
        async with gate:
            try:
                html = await extractor.fetch_html(link.url)
                parsed = await extractor.extract_html(link.url, html, doc_id, "static")
                return LinkedPage(link, "imported", parsed)
            except PageHasNoText:
                return LinkedPage(link, "empty")
            except Exception as exc:
                logger.warning("Linked page %s not imported: %s", link.url, exc)
                return LinkedPage(link, "failed")
            finally:
                if delay:
                    await asyncio.sleep(min(float(delay), _MAX_CRAWL_DELAY_S))

    async def counted(link: ContentsLink) -> LinkedPage:
        nonlocal done
        page = await fetch(link)
        done += 1
        on_progress(done / len(links))
        return page

    return await asyncio.gather(*(counted(link) for link in links))


def _blocks(markdown: str) -> list[str]:
    """Blank-line-separated blocks; a fenced code block stays whole, blank lines and all."""
    blocks: list[str] = []
    current: list[str] = []
    fenced = False
    for line in markdown.splitlines():
        if _FENCE.match(line):
            fenced = not fenced
        if not fenced and not line.strip():
            if current:
                blocks.append("\n".join(current))
                current = []
            continue
        current.append(line)
    if current:
        blocks.append("\n".join(current))
    return blocks


def drop_repeated_blocks(pages: list[str]) -> list[str]:
    """Remove the furniture every page repeats: a block on more than half the pages.

    omarchy's chapter sidebar is on 52 of 52 pages; a note a manual repeats in a few
    chapters is well under half. A heading is kept, because the text under it is not
    repeated and would lose its label.
    """
    split = [_blocks(page) for page in pages]
    counts = Counter(block for blocks in split for block in set(blocks))
    repeated = {
        block
        for block, n in counts.items()
        if n > max(1, len(pages) / 2) and not block.lstrip().startswith("#")
    }
    return ["\n\n".join(b for b in blocks if b not in repeated) for blocks in split]


def _under_its_heading(text: str, label: str) -> list[str]:
    """A page from its first top-level heading, as a bundle section is read; breadcrumbs
    before it are dropped. A page with none goes under the label its link was given
    (I-30: a label the source authored)."""
    blocks = _blocks(text)
    first = next((i for i, block in enumerate(blocks) if block.startswith("# ")), None)
    if first is not None:
        return blocks[first:]
    return [f"# {label}", *blocks] if blocks and label else blocks


def compose(start: ParsedDocument, pages: list[LinkedPage]) -> str:
    """One document: the contents page, then each imported page under its own heading."""
    imported = [p for p in pages if p.parsed is not None]
    labels = [start.title, *(p.link.label for p in imported)]
    texts = drop_repeated_blocks([start.raw_text, *(p.parsed.raw_text for p in imported)])
    blocks = [
        block
        for label, text in zip(labels, texts, strict=True)
        for block in _under_its_heading(text, label)
    ]
    return "\n\n".join(blocks) + "\n"


_LEFT_OUT = {
    "failed": "{n} linked pages could not be fetched and are missing.",
    "disallowed": (
        "{n} linked pages are closed to automated fetching by the site's robots.txt "
        "and were not imported."
    ),
    "empty": "{n} linked pages had almost no text and were left out.",
}


def _left_out(outcomes: Counter, listed: int, fetched: int) -> list[str]:
    capped = (
        [f"This page lists {listed} pages; the first {fetched} were imported."]
        if listed > fetched
        else []
    )
    return capped + [text.format(n=outcomes[k]) for k, text in _LEFT_OUT.items() if outcomes[k]]


def combined_report(start: ParsedDocument, pages: list[LinkedPage], listed: int) -> dict | None:
    """The start page's report, summed over every imported page, with what was left out."""
    if start.extraction_report is None:
        return None
    report = {**start.extraction_report}
    captured = Counter(report.get("captured", {}))
    dropped = Counter(report.get("dropped", {}))
    notes = list(report.get("notes", []))
    for page in pages:
        page_report = page.parsed.extraction_report if page.parsed else None
        if not page_report:
            continue
        captured.update(page_report.get("captured", {}))
        dropped.update(page_report.get("dropped", {}))
        notes.extend(n for n in page_report.get("notes", []) if n not in notes)
    outcomes = Counter(page.outcome for page in pages)
    notes.extend(_left_out(outcomes, listed, len(pages)))
    report.update(
        captured=dict(captured),
        dropped=dict(dropped),
        notes=notes,
        complete=not dropped and not notes,
        pages={"listed": listed, **outcomes},
    )
    return report


async def import_linked_pages(
    page_url: str,
    start: ParsedDocument,
    links: list[ContentsLink],
    doc_id: str,
    on_progress: Callable[[float], None],
) -> tuple[str, dict | None]:
    pages = await fetch_linked_pages(page_url, links[:MAX_LINKED_PAGES], doc_id, on_progress)
    return compose(start, pages), combined_report(start, pages, len(links))
