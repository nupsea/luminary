import asyncio
import hashlib
import logging
import re
from html import unescape
from io import BytesIO
from itertools import islice
from urllib.parse import urljoin

import httpx
from bs4 import BeautifulSoup, Comment, NavigableString
from PIL import Image as PILImage

from app.config import get_settings
from app.full_extras import require_extra
from app.services.html_region import drop_comment_threads, region_is_plausible, select_region
from app.services.html_to_markdown import to_markdown
from app.services.markdown_emphasis import flatten_emphasis
from app.storage import library_root
from app.types import DOCUMENT_IMAGE_FORMATS, ParsedDocument, Section

logger = logging.getLogger(__name__)

USER_AGENTS = [
    (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    ),
    (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    ),
]

# Wikimedia's robot policy: a client gives its name and a contact address, or gets a 403.
# The project's public address, never anything about the person importing.
_NAMED_CLIENT = {"User-Agent": "Luminary (+https://github.com/nupsea/luminary)"}


_BOILERPLATE_CONTAINERS = ("nav", "header", "footer", "aside")

# Substrings that betray a client-hydrated JavaScript page across the common
# SSR frameworks. Their presence means the initial HTML we fetch is a hydration
# shell: prose is often server-rendered, but figures drawn by client-only
# components (charts, diagrams, canvases) exist only after JS runs in a browser,
# which a static fetch never does. Matched case-insensitively.
_JS_HYDRATION_MARKERS = (
    "__next_data__",
    "self.__next_f",
    "__nuxt__",
    "data-server-rendered",
    "data-reactroot",
    "astro-island",
    "data-sveltekit",
    "dehydratedstate",
    "dehydrateddata",
    "dehydratedqueryclient",
    "stream-barrier",
)

# Below this word count the page is not a real article, so a lack of images is
# unremarkable and must not trigger a warning.
_MIN_ARTICLE_WORDS_FOR_VISUAL_WARNING = 200

# Fewer words than this is a page whose content never reached the fetch, not an
# article: a claude.ai artifact's viewer yields 5, the shortest article in a real
# library is 517.
_MIN_PAGE_WORDS = 50

_IMAGE_FETCH_WIDTH = 4
# Seconds to connect, then between bytes: a dead host is given up on, a slow large image is not.
_IMAGE_TIMEOUT = (5.0, 30.0)

# Parents in which an <img> sits inside running text.
_INLINE_PARENTS = frozenset(
    [
        "a",
        "b",
        "em",
        "figcaption",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "i",
        "label",
        "li",
        "p",
        "small",
        "span",
        "strong",
        "sub",
        "sup",
        "td",
        "th",
    ]
)

# dev.to's `crayons-avatar`, GitHub's `author-bio__avatar`, Fowler's `author-list`.
_PORTRAIT_HINT = re.compile(r"avatar|author", re.I)

# Without image/avif listed, a negotiating CDN answers with a format Pillow can open.
_IMAGE_ACCEPT = {"Accept": "image/webp,image/png,image/jpeg,image/gif,image/svg+xml,*/*;q=0.5"}

# Placeholder tokens for content restored after extraction. Letters and digits
# only, and long enough that no article writes one by accident: trafilatura
# normalises punctuation and drops paragraphs that read as bare symbols.
_MARK_PREFIX = "LUMINARYPROTECTEDBLOCK"
_MARK_SUFFIX = "ENDPROTECTED"

# The schema.org paywall markup search engines ask gated publishers for, and the
# class/id names publishers give the element that replaces the withheld text
# (Ghost's `gh-post-upgrade-cta`, Substack's `paywall`).
_GATED_JSON_LD = re.compile(r'"isAccessibleForFree"\s*:\s*"?false"?', re.I)
_FALSE = re.compile(r"^\s*false\s*$", re.I)
_GATE_HINT = re.compile(
    r"paywall|regwall|content-gate|upgrade-cta|members-only|subscribers?-only", re.I
)

# An <svg> is content only when it is drawn large in BOTH axes. Markup length is
# a bad proxy and position alone is not enough: measured across seven real
# articles, every inline <svg> that passed a 400-character floor was chrome --
# a 12x6.13 nav chevron whose path data runs to 631 characters, Tailwind `h-5 w-5`
# icons at 20px, and a 570x64 logo wordmark that is wide but only a strip tall.
# Requiring both axes rejects the wordmark, which a single-axis rule would keep.
# Not one of those pages carried a real inline-SVG diagram, so this path stays
# silent by design rather than reporting furniture as lost figures.
_SVG_CHROME_ANCESTORS = (*_BOILERPLATE_CONTAINERS, "button", "a", "form", "summary", "details")
_MIN_SVG_DIMENSION = 200


def _svg_dimensions(svg) -> tuple[float, float] | None:
    """Rendered size from width/height, else the viewBox. None when undeclared."""

    def _num(raw: str | None) -> float | None:
        if not raw:
            return None
        match = re.match(r"\s*([0-9]*\.?[0-9]+)\s*(px)?\s*$", raw)
        return float(match.group(1)) if match else None

    width, height = _num(svg.get("width")), _num(svg.get("height"))
    if width and height:
        return width, height
    box = (svg.get("viewBox") or "").replace(",", " ").split()
    if len(box) == 4:
        try:
            return abs(float(box[2])), abs(float(box[3]))
        except ValueError:
            return None
    return None


def _decoded(response) -> str:
    """Decode the body by what it is, not by what HTTP defaults to.

    RFC 9110 says a `text/*` response with no `charset` is ISO-8859-1, and
    requests obeys it -- so a UTF-8 page that omits the parameter comes back with
    every curly quote, dash and accent mangled. Measured on a real article:
    a right single quote (U+2019) arrived as the three characters it encodes to
    under latin-1, and 24 such sequences were stored as the document's text.

    A declared charset is the server's own statement and is trusted. Only when
    none is declared do we fall back to detection.
    """
    declared = (response.headers.get("content-type") or "").lower()
    if "charset=" not in declared:
        detected = response.apparent_encoding
        if detected:
            response.encoding = detected
    return response.text


def _md_image(alt: str, dest: str) -> str:
    """`![alt](dest)` that reads back as one link.

    Neither serialiser escapes anything, so a `]` in the alt text or a `)` in the URL
    ends the link early: InfoQ's CDN puts `filters:quality(85)` in every image path.
    """
    alt = " ".join(alt.split()).replace("[", "(").replace("]", ")")
    if re.search(r"[\s()<>]", dest):
        dest = "<" + dest.replace("<", "%3C").replace(">", "%3E") + ">"
    return f"![{alt}]({dest})"


def _image_extension(content: bytes) -> str | None:
    """The extension for what the bytes are, or None when they are no image we can store.

    Neither the URL nor the status says what arrived: a CDN negotiates the format
    (InfoQ's `.jpg` URLs answer with WebP), and a refused hotlink answers 200 with HTML.
    """
    head = content[:4096].lower()
    if b"<svg" in head and b"<html" not in head and b"<!doctype html" not in head:
        return "svg"
    try:
        with PILImage.open(BytesIO(content), formats=DOCUMENT_IMAGE_FORMATS) as image:
            found = image.format
    except Exception:
        return None
    return "jpg" if found == "JPEG" else found.lower()


def _is_portrait(img) -> bool:
    """An author's or commenter's photo: an `avatar`/`author` box within three levels.

    Outside a <figure> only, so an interview's captioned photo of its subject stays.
    """
    if img.find_parent("figure") is not None:
        return False
    for tag in (img, *islice(img.parents, 3)):
        names = " ".join(tag.get("class") or []) + " " + (tag.get("id") or "")
        if _PORTRAIT_HINT.search(names):
            return True
    return False


def _not_a_figure(img, src: str) -> bool:
    """An <img> the page never shows as content: a placeholder, a dark-theme twin, a portrait.

    A blur-up placeholder is a hidden `data:` image painted under the real one. A
    themed figure ships twice, the dark copy hidden by default (Next.js's blog:
    `hidden dark-theme:block`; GitHub: `#gh-dark-mode-only`), and kept, it repeats.
    """
    if src.startswith("data:") and img.get("aria-hidden") == "true":
        return True
    classes = img.get("class") or []
    if "hidden" in classes and any(c.startswith("dark") and ":" in c for c in classes):
        return True
    return src.endswith("#gh-dark-mode-only") or _is_portrait(img)


def _describe_block(markdown: str) -> str:
    """Name a protected block by what it is, for the report the reader sees."""
    if markdown.startswith("```"):
        return "code block"
    if markdown.startswith("!["):
        return "diagram"
    return "formula"


def _wrap_tex(tex: str, display: bool) -> str:
    """TeX as markdown math. Display math takes its own block."""
    return f"$$\n{tex}\n$$" if display else f"${tex}$"


_EMPHASIS_MARKERS = {"strong": "**", "b": "**", "em": "*", "i": "*"}


# Separators sites put between a page title and the site name.
_TITLE_SEPARATORS = " |-–—·»:"

# Below this a recovered head is more likely a fragment than a title ("Ch 4"),
# and keeping the metadata title is the safer answer.
_MIN_RECOVERED_TITLE_CHARS = 12


def _title_specific_to_this_page(title: str, html: str) -> str:
    """Recover a page title that `og:title` gave over to the site name.

    Metadata is trusted first because it is usually right. It is wrong in one
    specific, common way: a site that sets one `og:title` for every page. Every
    chapter of one book imported as "The Builder's Gita", so a library of them
    was a list of identical rows and the reader could not tell which they had
    opened.

    The `<title>` tag still carried "Chapter 4: Databases — Where Data Lives —
    The Builder's Gita". The site name conventionally goes **last**, so the
    metadata title being a *suffix* of `<title>` is the signal that it named the
    site rather than the page. Both cases that decide this are real:
    "Attention? Attention! | Lil'Log" has its metadata as a *prefix* and is
    already correct, so the rule must not fire there.
    """
    if not title or not html:
        return title
    match = re.search(r"<title[^>]*>(.*?)</title>", html, re.S | re.I)
    if not match:
        return title

    document_title = unescape(match.group(1)).strip()
    metadata_title = unescape(title).strip()
    if not document_title.lower().endswith(metadata_title.lower()):
        return title
    if len(document_title) <= len(metadata_title):
        return title

    head = document_title[: len(document_title) - len(metadata_title)].rstrip()
    # "[1706.03762] Attention Is All You Need": no separator, so the suffix is the title itself.
    if not head.endswith(tuple(_TITLE_SEPARATORS.strip())):
        return title
    head = head.strip(_TITLE_SEPARATORS)
    return head if len(head) >= _MIN_RECOVERED_TITLE_CHARS else title


class PageHasNoText(ValueError):
    pass


class ArticleExtractor:
    """
    Unified article extraction for a high-fidelity reading experience.
    """

    async def extract(
        self, url: str, doc_id: str | None = None, rendered_html: str | None = None
    ) -> ParsedDocument:
        # The desktop shell may hand over the post-JS DOM from its hidden webview; it matters
        # only for a page that computes its content.
        if rendered_html:
            return await self.extract_html(url, rendered_html, doc_id, "webview")
        return await self.extract_html(url, await self.fetch_html(url), doc_id, "static")

    async def fetch_html(self, url: str) -> str:
        require_extra("cloudscraper", "URL article extraction")
        import cloudscraper

        try:
            scraper = cloudscraper.create_scraper()
            response = await asyncio.to_thread(scraper.get, url, timeout=15)
            if response.status_code == 200:
                html = _decoded(response)
                if html:
                    return html
        except Exception as e:
            logger.warning("cloudscraper failed for %s: %s", url, e)

        async with httpx.AsyncClient(timeout=300.0, follow_redirects=True) as client:
            resp = await client.get(url, headers={"User-Agent": USER_AGENTS[0]})
            if resp.status_code == 403:
                resp = await client.get(url, headers=_NAMED_CLIENT)
            resp.raise_for_status()
            return resp.text

    async def extract_html(
        self, url: str, html_content: str, doc_id: str | None, fetch_mode: str
    ) -> ParsedDocument:
        logger.info("Extracting unified article from URL: %s", url)
        require_extra("trafilatura", "URL article extraction")
        import trafilatura

        # 2. Extract metadata
        metadata = trafilatura.metadata.extract_metadata(html_content)
        title = (metadata.title if metadata and metadata.title else "Untitled Article").strip()
        # Sphinx ends a heading with a pilcrow that links to it.
        title = _title_specific_to_this_page(title, html_content).rstrip("¶").rstrip()
        # Mirror images under the caller's document_id so image_extract_handler
        # (which scans images/{document_id}) finds them. Fall back to a URL hash
        # only when called outside the ingestion flow.
        doc_id = doc_id or hashlib.md5(url.encode(), usedforsecurity=False).hexdigest()

        # 3. Mirror Images AND Extract Markdown in one pass
        # We let trafilatura handle the extraction first to find the "real" content
        prepared_html, protected, images = self._prepare_html(html_content, doc_id)
        reference = trafilatura.extract(
            prepared_html,
            url=url,
            output_format="markdown",
            include_links=True,
            include_images=True,
            include_formatting=True,
            include_tables=True,
            # Recall over precision. A reading app can survive a stray line of
            # furniture; it cannot survive losing a section of the article, and
            # the reader has no original to compare against. Measured across
            # seven articles: this recovers 502 words on a Next.js page whose
            # <ol> sections were being pruned from inside <article> (63% -> 100%
            # of prose), and leaves the other six byte-identical with no
            # boilerplate pulled in.
            favor_recall=True,
        )

        # Serialise the article subtree ourselves; fall back to trafilatura's own
        # output when our region cannot be trusted. It decides content well and
        # structure badly -- on a custom-element page its pruned tree holds zero
        # headings, so a page extracted through it reads as one unbroken wall.
        markdown_text, serializer = self._serialize(prepared_html, reference or "")

        # Counted with code blocks restored, so a page that is mostly code is not refused.
        found = len(self._restore_protected(markdown_text, protected).split())
        if found < _MIN_PAGE_WORDS:
            raise PageHasNoText(
                f"That page has almost no readable text ({found} words). Its content probably "
                "loads in the browser or only after you sign in. Save the page from your "
                "browser, or export it, and upload the file instead."
            )

        logger.debug(
            "ArticleExtractor: extracted markdown (first 500 chars): %s",
            markdown_text[:500],
        )

        # 4. Store each image extraction kept, and link the local copy.
        not_stored = await self._mirror_images(markdown_text, images, protected, doc_id, url)

        # 5. Measure fidelity BEFORE restoring, then restore. Order is
        # load-bearing: restoration replaces every token with its content, so a
        # report taken afterwards finds no tokens and calls a clean import a
        # total loss.
        dropped = self._dropped_blocks(markdown_text, protected, images) + ["image"] * not_stored
        markdown_text = self._restore_protected(markdown_text, protected)

        # 6. Normalize Markdown (The "### Fix")
        markdown_text = self._normalize_markdown(markdown_text)

        word_count = len(markdown_text.split())
        warnings = self._detect_access_gate(html_content) + self._detect_uncaptured_visuals(
            html_content, markdown_text, word_count, fetch_mode
        )
        report = self._extraction_report(markdown_text, dropped, warnings)
        # Two independent choices, recorded separately: how the HTML was obtained,
        # and what turned it into Markdown. Collapsing them into one field makes a
        # regression in either impossible to attribute.
        report["fetch"] = fetch_mode
        report["serializer"] = serializer
        for warning in warnings:
            logger.info("ArticleExtractor notice for %s: %s", url, warning)
        if report["dropped"]:
            logger.warning("ArticleExtractor dropped content for %s: %s", url, report["dropped"])

        # For Articles, we keep them as one primary "Section" to ensure unified flow in UI
        sections = [Section(heading=title, level=1, text=markdown_text, page_start=0, page_end=0)]

        return ParsedDocument(
            title=title,
            format="md",
            pages=1,
            word_count=word_count,
            sections=sections,
            raw_text=markdown_text,
            warnings=warnings,
            extraction_report=report,
        )

    @staticmethod
    def _detect_access_gate(html: str) -> list[str]:
        """Warns when the page withheld part of the article from this fetch.

        The fetch carries no login, so a members-only post arrives as its public
        preview and would otherwise be stored as if it were the whole article.
        """
        soup = BeautifulSoup(html, "html.parser")
        gated = bool(_GATED_JSON_LD.search(html)) or bool(
            soup.find("meta", attrs={"itemprop": "isAccessibleForFree", "content": _FALSE})
            or soup.find(class_=_GATE_HINT)
            or soup.find(id=_GATE_HINT)
        )
        if not gated:
            return []
        return [
            "This page shows only part of the article unless you are signed in, so only "
            "that part was imported. To import all of it, save the page from your browser "
            "while signed in and attach it as a saved page."
        ]

    def _detect_uncaptured_visuals(
        self, html: str, markdown: str, word_count: int, fetch_mode: str = "static"
    ) -> list[str]:
        """Warns when a page's figures were almost certainly lost to static fetching.

        A static HTTP fetch cannot run JavaScript, so figures drawn by client-only
        components (chart/diagram widgets, canvases) are absent from the HTML we
        receive and vanish silently. We cannot see those unrendered components to
        count them, so we infer the loss from a conservative signature: a real
        article's worth of prose came through, yet not a single image did, on a
        page that is a client-hydrated JS app. A plain static text-only article
        trips none of these (no hydration markers), and any page from which we did
        mirror an image is left alone -- keeping false positives rare.

        **The inference only holds for the static path.** Once the page has been
        rendered, its scripts have run and what the browser drew is what we saw,
        so "no images" means the page has none rather than that we missed them.
        Inferring anyway told a reader that content was missing from a chapter of
        prose and code that had no figures at all -- and a warning that fires when
        nothing is wrong is one the reader learns to scroll past, which costs the
        warnings that are real. After rendering, only a `<canvas>` still justifies
        it: its pixels need a screenshot, which a DOM capture does not take.
        """
        if word_count < _MIN_ARTICLE_WORDS_FOR_VISUAL_WARNING:
            return []
        if "![" in markdown:
            return []
        lowered = html.lower()
        if fetch_mode == "webview":
            return (
                [
                    "Some figures on this page are drawn onto a canvas by the browser "
                    "and could not be captured. The text was imported in full."
                ]
                if "<canvas" in lowered
                else []
            )
        if not any(marker in lowered for marker in _JS_HYDRATION_MARKERS):
            return []
        return [
            "Some figures on this page are drawn by JavaScript in the browser and "
            "could not be captured. The text was imported in full; interactive "
            "charts or diagrams may be missing."
        ]

    def _prepare_html(
        self, html: str, doc_id: str
    ) -> tuple[str, dict[str, str], dict[str, tuple[str, str]]]:
        """Repairs markup that trafilatura's extractor silently drops.

        Returns the repaired HTML, a token -> markdown map for content that
        cannot survive extraction as markup and is restored afterwards, and the
        image tokens among them as token -> (src, alt). Measured
        losses that these passes exist to close: code blocks come back with every
        leading space stripped and no language, inline math takes the words after
        it with it, figure captions vanish, and an inline <svg> extracts as
        nothing at all.
        """
        soup = BeautifulSoup(html, "html.parser")
        protected: dict[str, str] = {}
        # MediaWiki's per-heading "[edit]" links; left in, they reach chunks and citations (#159).
        for editsection in soup.find_all(class_="mw-editsection"):
            editsection.decompose()
        # From the page, not only our region, or the plausibility check reverts (I-76).
        drop_comment_threads(soup)
        # Order matters: hydrate first so a lazy <img> inside a <figure> has a
        # src before the figure is rewritten, and protect <pre> before the
        # inline pass, which must never reach inside a code block.
        self._hydrate_lazy_images(soup)
        self._inline_svg_to_img(soup, doc_id, protected)
        self._promote_figcaptions(soup)
        self._protect_code_blocks(soup, protected)
        # Some site builders (Framer, at least) plant bare `<!--$-->` markers as
        # their own hydration boundaries around ordinary rich-text spans. bs4's
        # Comment is a NavigableString subclass, so left in the tree its `$` /
        # `/$` text reads as content to every downstream walker -- both
        # serializers wrapped the very link it straddled in bogus inline-math
        # delimiters: `$[3 to 329 seconds](https://...)/$`. Stripped only after
        # code blocks are protected, so a code sample that quotes an HTML
        # comment verbatim already carries it as an opaque token by this point.
        for comment in soup.find_all(string=lambda s: isinstance(s, Comment)):
            comment.extract()
        self._protect_math(soup, protected)
        # A permalink glyph the author marks as not content (omarchy's `#` after every heading).
        for heading in soup.find_all(["h1", "h2", "h3", "h4", "h5", "h6"]):
            for hidden in heading.find_all(attrs={"aria-hidden": "true"}):
                hidden.decompose()
        images = self._protect_images(soup, protected)
        self._flatten_inline_formatting(soup)
        return str(soup), protected, images

    def _serialize(self, prepared_html: str, reference: str) -> tuple[str, str]:
        """Our Markdown if the region holds up, else the reference extraction.

        Returns the markdown and the name of what produced it, so the extraction
        report can record which path a document came through instead of leaving
        the difference invisible.
        """
        try:
            region = select_region(prepared_html)
            if region_is_plausible(region, reference):
                mine = to_markdown(region)
                if len(mine.split()) >= len(reference.split()) * 0.9:
                    return mine, "region"
                logger.info("region serialiser under-produced; using reference extraction")
            else:
                logger.info("region failed the plausibility check; using reference extraction")
        except Exception:
            logger.warning("region serialiser failed; using reference extraction", exc_info=True)
        return reference, "trafilatura"

    def _token(self, protected: dict[str, str], markdown: str) -> str:
        """Mint a placeholder trafilatura will carry through as ordinary text.

        Letters and digits only: any punctuation risks being normalised, and a
        token that reads as a bare symbol invites the boilerplate heuristics to
        drop the paragraph holding it.
        """
        token = f"{_MARK_PREFIX}{len(protected):04d}{_MARK_SUFFIX}"
        protected[token] = markdown
        return token

    def _protect_code_blocks(self, soup: BeautifulSoup, protected: dict[str, str]) -> None:
        """Fence each <pre> verbatim, keeping indentation and language.

        trafilatura strips every leading space inside <pre><code>, which for
        Python is not a cosmetic loss -- the code stops meaning what it said.
        """
        for pre in soup.find_all("pre"):
            code = pre.find("code")
            text = (code or pre).get_text()
            text = text.replace("\r\n", "\n").strip("\n")
            if not text.strip():
                continue
            lang = self._code_language(pre) or self._code_language(code)
            fence = "```" + (lang or "") + "\n" + text + "\n```"
            placeholder = soup.new_tag("p")
            placeholder.string = self._token(protected, fence)
            pre.replace_with(placeholder)

    @staticmethod
    def _code_language(tag) -> str | None:
        """Language from a `language-x` / `lang-x` / bare `x` class, if any."""
        if tag is None:
            return None
        for cls in tag.get("class") or []:
            for prefix in ("language-", "lang-", "highlight-"):
                if cls.startswith(prefix) and len(cls) > len(prefix):
                    return cls[len(prefix) :]
        return None

    def _protect_math(self, soup: BeautifulSoup, protected: dict[str, str]) -> None:
        """Keep the TeX, and the sentence it sits in.

        A rendered KaTeX span is a tree of presentational elements; trafilatura
        drops it and takes the rest of the text node with it, so `Loss <math>
        here.` extracted as `Loss`. The formula is replaced inline by a token so
        the surrounding prose is never orphaned.
        """
        for script in soup.find_all("script", attrs={"type": re.compile(r"math/tex")}):
            tex = script.get_text().strip()
            display = "mode=display" in (script.get("type") or "")
            if tex:
                script.replace_with(
                    NavigableString(self._token(protected, _wrap_tex(tex, display)))
                )

        for node in soup.select(".katex, mjx-container"):
            annotation = node.find("annotation", attrs={"encoding": "application/x-tex"})
            tex = annotation.get_text().strip() if annotation else ""
            if not tex:
                continue
            classes = node.get("class") or []
            display = "katex-display" in classes or node.get("display") == "true"
            node.replace_with(NavigableString(self._token(protected, _wrap_tex(tex, display))))

    def _promote_figcaptions(self, soup: BeautifulSoup) -> None:
        """Lift <figcaption> out of its <figure> so it survives as prose.

        trafilatura emits the image and drops the caption, which in a technical
        article is where the figure is actually explained.
        """
        for figure in soup.find_all("figure"):
            caption = figure.find("figcaption")
            if caption is None:
                continue
            text = caption.get_text(" ", strip=True)
            caption.extract()
            if not text:
                continue
            para = soup.new_tag("p")
            para.append(soup.new_string(text))
            figure.insert_after(para)

    def _inline_svg_to_img(
        self, soup: BeautifulSoup, doc_id: str, protected: dict[str, str]
    ) -> None:
        """Mirror inline <svg> to the document's image dir and link it.

        An inline <svg> extracts as nothing whatsoever -- not the graphic, not a
        placeholder -- so architecture diagrams disappear without trace. Writing
        it out turns it into an ordinary image the rest of the pipeline handles.
        """
        svgs = soup.find_all("svg")
        if not svgs:
            return
        images_dir = library_root() / "images" / doc_id
        for svg in svgs:
            if any(p.name in _SVG_CHROME_ANCESTORS for p in svg.parents):
                continue
            size = _svg_dimensions(svg)
            if size is None or min(size) < _MIN_SVG_DIMENSION:
                continue
            markup = str(svg)
            name = hashlib.md5(markup.encode(), usedforsecurity=False).hexdigest() + ".svg"
            try:
                images_dir.mkdir(parents=True, exist_ok=True)
                (images_dir / name).write_text(markup, encoding="utf-8")
            except OSError as exc:
                logger.warning("Could not mirror inline svg for %s: %s", doc_id, exc)
                continue
            # A token rather than an <img>: trafilatura validates the src and
            # drops `__LUMINARY_IMG__/...`, which is a local convention and not a
            # URL, so the mirrored diagram vanished exactly as the inline svg had.
            alt = svg.get("aria-label") or "Diagram"
            placeholder = soup.new_tag("p")
            placeholder.string = self._token(
                protected, _md_image(alt, f"__LUMINARY_IMG__/{doc_id}/{name}")
            )
            svg.replace_with(placeholder)

    def _protect_images(
        self, soup: BeautifulSoup, protected: dict[str, str]
    ) -> dict[str, tuple[str, str]]:
        """Set every <img> aside as a token (I-75); returns token -> (src, alt).

        Neither serialiser hands a URL back intact: trafilatura keeps only a src
        ending in a raster extension, so an .svg diagram or an extensionless CDN
        URL vanishes, and both write `![alt](src)` unescaped. A token is text both
        carry, and it reaches the output only where extraction kept the image.
        """
        images: dict[str, tuple[str, str]] = {}
        for img in soup.find_all("img"):
            src = (img.get("src") or "").strip()
            if not src:
                continue
            if _not_a_figure(img, src):
                img.decompose()
                continue
            alt = img.get("alt") or ""
            token = self._token(protected, _md_image(alt, src))
            images[token] = (src, alt)
            self._replace_with_token(soup, img, token)
        return images

    @staticmethod
    def _replace_with_token(soup: BeautifulSoup, img, token: str) -> None:
        """Inline text where the image sits in a sentence, its own paragraph anywhere else."""
        target = img.parent if img.parent and img.parent.name == "picture" else img
        if target.parent is not None and target.parent.name in _INLINE_PARENTS:
            target.replace_with(NavigableString(token))
            return
        placeholder = soup.new_tag("p")
        placeholder.string = token
        target.replace_with(placeholder)

    @staticmethod
    def _restore_protected(markdown: str, protected: dict[str, str]) -> str:
        """Put the protected blocks back where their tokens landed."""
        for token, replacement in protected.items():
            markdown = markdown.replace(token, replacement)
        return markdown

    @staticmethod
    def _dropped_blocks(
        markdown: str, protected: dict[str, str], images: dict[str, tuple[str, str]]
    ) -> list[str]:
        """Protected blocks whose token never reached the output.

        This is an exact signal, not a heuristic: we know precisely what was set
        aside, so a token that is absent means extraction discarded the paragraph
        holding it. Image tokens are excluded: every nav logo and share widget is
        one, extraction correctly removes them, and a warning that cries wolf is
        not a warning.
        """
        return [
            _describe_block(body)
            for token, body in protected.items()
            if token not in markdown and token not in images
        ]

    def _extraction_report(self, markdown: str, dropped: list[str], notes: list[str]) -> dict:
        """What arrived, and what did not.

        Persisted with the document so an incomplete import is visible to whoever
        reads it, rather than a silence the reader has no way to interpret.
        `dropped` must be measured before restoration -- see the call site.
        """
        counts: dict[str, int] = {}
        for kind in dropped:
            counts[kind] = counts.get(kind, 0) + 1
        return {
            "captured": {
                "code_blocks": markdown.count("```") // 2,
                # Stored copies only: a link left pointing at the page is counted in `dropped`.
                "images": markdown.count("](__LUMINARY_IMG__/"),
                "tables": len(re.findall(r"^\|[-\s|:]+\|$", markdown, flags=re.M)),
                "math": len(re.findall(r"\$[^$\n]+\$", markdown)),
            },
            "dropped": counts,
            "notes": notes,
            "complete": not counts and not notes,
        }

    def _hydrate_lazy_images(self, soup: BeautifulSoup) -> None:
        """
        Gives every <img> a real src. Lazy-loading sites ship <img> with no src at
        all and keep the true URL in a sibling <picture><source srcset> or a data-*
        attribute; trafilatura only reads img/@src, so those images vanish entirely.
        """
        for img in soup.find_all("img"):
            # A data: src on a lazy image is a placeholder pixel; the real URL is elsewhere.
            if not img.get("src") or img["src"].startswith("data:"):
                url = None
                picture = img.find_parent("picture")
                if picture:
                    for source in picture.find_all("source"):
                        url = self._best_srcset_url(source.get("srcset")) or url
                url = (
                    url
                    or img.get("data-src")
                    or img.get("data-original")
                    or img.get("data-lazy-src")
                    or self._best_srcset_url(img.get("srcset"))
                )
                if url:
                    img["src"] = url

            if not img.get("alt"):
                figure = img.find_parent("figure")
                caption = figure.find("figcaption") if figure else None
                if caption and caption.get_text().strip():
                    img["alt"] = caption.get_text().strip()

    def _flatten_inline_formatting(self, soup: BeautifulSoup) -> None:
        """
        Rewrites inline tags to literal markdown before extraction.

        trafilatura 2.0.0's markdown serialiser mishandles any block whose first
        child is an inline element: a <li> starting with <strong> loses its bullet
        and merges into the previous item, and one starting with <a> is dropped
        outright. Feeding it plain text sidesteps the bug and also preserves the
        inter-element spacing the serialiser otherwise strips.

        Anchors are flattened only inside non-boilerplate list items. Flattening
        them everywhere hides them from trafilatura's link-density heuristic, which
        is how it recognises navigation and ad blocks -- measured to pull sponsor
        markup into the article body on sites whose main content is already
        marginal. Innermost-first so nested tags are rewritten before their parent.
        """
        openers: dict[int, NavigableString] = {}
        for tag in reversed(list(soup.find_all([*_EMPHASIS_MARKERS, "code", "a"]))):
            if tag.find_parent("pre"):
                continue
            if tag.name in _EMPHASIS_MARKERS:
                flatten_emphasis(tag, _EMPHASIS_MARKERS[tag.name], openers)
                continue
            if tag.name == "a":
                list_item = tag.find_parent("li")
                if not list_item or list_item.find_parent(_BOILERPLATE_CONTAINERS):
                    continue
            text = tag.get_text()
            if not text.strip():
                continue
            if tag.name == "a":
                href = tag.get("href")
                replacement = f"[{text}]({href})" if href else text
            else:
                replacement = f"`{text}`"
            tag.replace_with(NavigableString(replacement))

    @staticmethod
    def _best_srcset_url(srcset: str | None) -> str | None:
        """Picks the highest-resolution candidate from a srcset attribute."""
        if not srcset:
            return None
        candidates: list[tuple[int, str]] = []
        for candidate in srcset.split(","):
            parts = candidate.strip().split()
            if not parts:
                continue
            width = 0
            if len(parts) > 1 and parts[1].endswith("w"):
                try:
                    width = int(parts[1][:-1])
                except ValueError:
                    width = 0
            candidates.append((width, parts[0]))
        return max(candidates)[1] if candidates else None

    async def _mirror_images(
        self,
        markdown: str,
        images: dict[str, tuple[str, str]],
        protected: dict[str, str],
        doc_id: str,
        base_url: str,
    ) -> int:
        """Store each image whose token survived extraction; returns how many could not be.

        A stored image's token is pointed at the local copy. One that fails keeps its
        source link, made absolute: the reader shows it as missing rather than as a
        local file that was never written, and a `/static/...` path would have pointed
        at the reader's own server.
        """
        import cloudscraper

        images_dir = library_root(get_settings()) / "images" / doc_id
        scraper = cloudscraper.create_scraper()
        # Root- and protocol-relative srcs need the article's scheme and host.
        wanted = {
            token: (urljoin(base_url, src), alt)
            for token, (src, alt) in images.items()
            if token in markdown and not src.startswith("data:")
        }
        gate = asyncio.Semaphore(_IMAGE_FETCH_WIDTH)

        async def fetch(url: str) -> str | None:
            async with gate:
                return await self._download_image(scraper, url, images_dir)

        urls = list(dict.fromkeys(url for url, _ in wanted.values()))
        stored = dict(zip(urls, await asyncio.gather(*map(fetch, urls)), strict=True))
        failed = 0
        for token, (url, alt) in wanted.items():
            name = stored[url]
            if name is None:
                failed += 1
                protected[token] = _md_image(alt, url)
            else:
                protected[token] = _md_image(alt, f"__LUMINARY_IMG__/{doc_id}/{name}")
        return failed

    @staticmethod
    async def _download_image(scraper, url: str, images_dir) -> str | None:
        """The stored file's name, or None when the URL gave no image we can store."""
        try:
            resp = await asyncio.to_thread(
                scraper.get, url, timeout=_IMAGE_TIMEOUT, headers=_IMAGE_ACCEPT
            )
            if resp.status_code == 403:
                named = {**_IMAGE_ACCEPT, **_NAMED_CLIENT}
                resp = await asyncio.to_thread(
                    scraper.get, url, timeout=_IMAGE_TIMEOUT, headers=named
                )
        except Exception as exc:
            logger.warning("Failed to mirror image %s: %s", url, exc)
            return None
        ext = _image_extension(resp.content) if resp.status_code == 200 else None
        if ext is None:
            logger.warning(
                "Image %s not stored: HTTP %s, %s",
                url,
                resp.status_code,
                resp.headers.get("content-type"),
            )
            return None
        name = f"{hashlib.md5(url.encode(), usedforsecurity=False).hexdigest()}.{ext}"
        images_dir.mkdir(parents=True, exist_ok=True)
        await asyncio.to_thread((images_dir / name).write_bytes, resp.content)
        return name

    def _normalize_markdown(self, text: str) -> str:
        """Fixes common markdown parsing issues."""
        # Fix #Header -> # Header (ensure space after hashes)
        text = re.sub(r"^(#{1,6})([^\s#])", r"\1 \2", text, flags=re.M)
        # Ensure double newlines before headers for proper block separation
        text = re.sub(r"([^\n])\n(#{1,6}\s)", r"\1\n\n\2", text)
        return text


_extractor = ArticleExtractor()


def get_article_extractor() -> ArticleExtractor:
    return _extractor
