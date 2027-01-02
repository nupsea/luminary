import re
from pathlib import Path

import pytest
from bs4 import BeautifulSoup
from markdown_it import MarkdownIt

trafilatura = pytest.importorskip("trafilatura")

from app.services.article_extractor import ArticleExtractor  # noqa: E402
from app.services.html_to_markdown import to_markdown  # noqa: E402

PAD = "padding sentence for extractor density. " * 20


def _extract(html: str) -> str:
    """The real pipeline: prepare, extract, then restore protected blocks."""
    extractor = ArticleExtractor()
    prepared, protected, _ = extractor._prepare_html(html, "testdoc")
    markdown = trafilatura.extract(
        prepared,
        output_format="markdown",
        include_links=True,
        include_images=True,
        include_formatting=True,
    )
    return extractor._restore_protected(markdown or "", protected)


def _prepared(html: str) -> str:
    return ArticleExtractor()._prepare_html(html, "testdoc")[0]


def _wrap(body: str) -> str:
    return (
        f"<html><body><article><h1>Title</h1><p>{PAD}</p>{body}<p>{PAD}</p></article></body></html>"
    )


class TestLazyImageHydration:
    def test_picture_source_srcset_is_hydrated(self):
        html = _wrap(
            "<figure><picture>"
            '<source srcset="https://cdn.test/small.png 640w, https://cdn.test/large.png 1400w">'
            '<img role="presentation" width="700">'
            "</picture></figure>"
        )
        assert "![](https://cdn.test/large.png)" in _extract(html)

    def test_data_src_is_hydrated(self):
        html = _wrap('<figure><img data-src="https://cdn.test/diagram.png"></figure>')
        assert "https://cdn.test/diagram.png" in _extract(html)

    def test_figcaption_becomes_alt_text(self):
        html = _wrap(
            '<figure><img data-src="https://cdn.test/d.png">'
            "<figcaption>Figure 1: system schematic</figcaption></figure>"
        )
        assert "![Figure 1: system schematic](https://cdn.test/d.png)" in _extract(html)

    def test_existing_src_is_not_overwritten(self):
        html = _wrap(
            '<figure><picture><source srcset="https://cdn.test/other.png 1400w">'
            '<img src="https://cdn.test/original.png"></picture></figure>'
        )
        assert "https://cdn.test/original.png" in _extract(html)


class TestListStructure:
    def test_bold_prefixed_items_keep_bullets_and_spacing(self):
        html = _wrap(
            "<ul>"
            "<li><strong>Positive Signals:</strong> capturing engagement.</li>"
            "<li><strong>Negative Signals:</strong> capturing fatigue.</li>"
            "</ul>"
        )
        lines = _extract(html).splitlines()
        assert "- **Positive Signals:** capturing engagement." in lines
        assert "- **Negative Signals:** capturing fatigue." in lines

    def test_link_leading_item_is_not_dropped(self):
        html = _wrap('<ul><li><a href="https://test.dev">Planner</a> writes intent.</li></ul>')
        assert "- [Planner](https://test.dev) writes intent." in _extract(html).splitlines()

    def test_plain_items_are_unaffected(self):
        html = _wrap("<ul><li>first item</li><li>second item</li></ul>")
        lines = _extract(html).splitlines()
        assert "- first item" in lines
        assert "- second item" in lines


class TestAnchorFlatteningScope:
    def test_anchors_in_prose_stay_real_links(self):
        """Flattened anchors are invisible to trafilatura's link-density heuristic."""
        html = _wrap('<p>See <a href="https://test.dev">the docs</a> for detail.</p>')
        prepared = _prepared(html)
        assert '<a href="https://test.dev">the docs</a>' in prepared

    def test_anchors_in_navigation_lists_are_untouched(self):
        html = _wrap('<nav><ul><li><a href="/home">Home</a></li></ul></nav>')
        prepared = _prepared(html)
        assert '<a href="/home">Home</a>' in prepared

    def test_anchors_in_content_list_items_are_flattened(self):
        html = _wrap('<ul><li><a href="https://test.dev">Planner</a> writes intent.</li></ul>')
        prepared = _prepared(html)
        assert "[Planner](https://test.dev)" in prepared


class TestInlineFormatting:
    def test_inter_element_spacing_is_preserved(self):
        html = _wrap(
            "<p>Uses <strong>fast</strong> <em>slow</em> "
            '<a href="https://t.dev">policy</a> here.</p>'
        )
        assert "Uses **fast** *slow* [policy](https://t.dev) here." in _extract(html)

    def test_a_pre_block_becomes_a_fence_not_inline_code(self):
        """A code block is a block. Collapsing it to inline code was the defect."""
        html = _wrap("<pre><code>value = compute(1)</code></pre>")
        extracted = _extract(html)
        assert "```" in extracted
        assert "value = compute(1)" in extracted


def _rendered_both_ways(body: str) -> list[str]:
    """The paragraph holding "One", through both serialisers, as CommonMark renders it.

    CommonMark leaves an emphasis marker whose delimiter run is not flanking as
    literal text, which is how `**` reached the reader (#610).
    """
    html = _wrap(body)
    prepared = _prepared(html)
    region = to_markdown(BeautifulSoup(prepared, "html.parser").article)
    out = []
    for markdown in (region, _extract(html)):
        line = next(ln for ln in markdown.splitlines() if "One" in ln)
        out.append(MarkdownIt("commonmark").renderInline(line))
    return out


class TestEmphasisReachesTheReaderAsMarkup:
    @pytest.mark.parametrize(
        ("body", "expected"),
        [
            ("<p>One <b>alpha</b> two.</p>", "One <strong>alpha</strong> two."),
            ("<p>One <b>alpha</b><b>beta</b> two.</p>", "One <strong>alphabeta</strong> two."),
            (
                "<p>One <b>alpha</b><span><strong>beta</strong></span> two.</p>",
                "One <strong>alphabeta</strong> two.",
            ),
            ("<p>One <i>alpha</i><i>beta</i> two.</p>", "One <em>alphabeta</em> two."),
            ("<p>One <b>alpha </b>beta two.</p>", "One <strong>alpha</strong> beta two."),
            ("<p>One<b> alpha</b> beta two.</p>", "One <strong>alpha</strong> beta two."),
            ("<p>One <b><i>alpha</i></b> two.</p>", "One <em><strong>alpha</strong></em> two."),
            (
                "<p>One <b><code>alpha</code></b> two.</p>",
                "One <strong><code>alpha</code></strong> two.",
            ),
            (
                '<p>One <b>"alpha"</b>beta two.</p>',
                "One <strong>&quot;alpha</strong>&quot;beta two.",
            ),
            (
                '<p>One alpha<b>"beta"</b> two.</p>',
                "One alpha&quot;<strong>beta&quot;</strong> two.",
            ),
            ("<p>One <b>Label:</b>value two.</p>", "One <strong>Label</strong>:value two."),
            ("<p>One <b>a</b><b>b</b><b>c</b> two.</p>", "One <strong>abc</strong> two."),
            # No placement opens: the text stays, the emphasis goes.
            ("<p>One alpha<b><code>beta</code></b> two.</p>", "One alpha<code>beta</code> two."),
            ("<p>One alpha<b>:</b>beta two.</p>", "One alpha:beta two."),
        ],
    )
    def test_shape_renders_as_emphasis(self, body, expected):
        for rendered in _rendered_both_ways(body):
            assert rendered == expected

    @pytest.mark.parametrize("inner", [" ", "<br>"])
    def test_blank_bold_leaves_no_markers_and_keeps_the_gap(self, inner):
        for rendered in _rendered_both_ways(f"<p>One<b>{inner}</b>two.</p>"):
            assert "*" not in rendered
            assert "Onetwo" not in rendered

    def test_bold_across_a_line_break_keeps_both_words(self):
        for rendered in _rendered_both_ways("<p>One <b>alpha<br>beta</b> two.</p>"):
            assert rendered.startswith("One <strong>alpha")
            assert "alphabeta" not in rendered
            assert "*" not in rendered

    def test_bold_around_a_link_keeps_the_link(self):
        body = '<p>One <b><a href="https://t.dev/x">alpha</a></b> two.</p>'
        for rendered in _rendered_both_ways(body):
            assert rendered == 'One <strong><a href="https://t.dev/x">alpha</a></strong> two.'


class TestUncapturedVisualDetection:
    PROSE = "word " * 300  # comfortably above the article-length floor

    def _detect(self, html: str, markdown: str) -> list[str]:
        extractor = ArticleExtractor()
        return extractor._detect_uncaptured_visuals(html, markdown, len(markdown.split()))

    def test_js_app_with_prose_but_no_images_warns(self):
        html = "<html><body><script>self.__next_f.push([])</script></body></html>"
        assert self._detect(html, self.PROSE)

    def test_dehydrated_streaming_app_warns(self):
        html = "<html><body>...dehydratedQueryClient...stream-barrier...</body></html>"
        assert self._detect(html, self.PROSE)

    def test_static_text_only_article_does_not_warn(self):
        html = "<html><body><article><p>plain server-rendered prose</p></article></body></html>"
        assert self._detect(html, self.PROSE) == []

    def test_js_app_that_yielded_an_image_does_not_warn(self):
        html = "<html><body><script>self.__next_f.push([])</script></body></html>"
        md = self.PROSE + "\n\n![](__LUMINARY_IMG__/doc/a.png)"
        assert self._detect(html, md) == []

    def test_short_page_does_not_warn(self):
        html = "<html><body><script>self.__next_f.push([])</script></body></html>"
        assert self._detect(html, "too short to be an article") == []


class TestBestSrcsetUrl:
    @pytest.mark.parametrize(
        ("srcset", "expected"),
        [
            ("https://cdn.test/a.png 640w, https://cdn.test/b.png 1400w", "https://cdn.test/b.png"),
            ("https://cdn.test/only.png", "https://cdn.test/only.png"),
            ("https://cdn.test/a.png bad, https://cdn.test/b.png 800w", "https://cdn.test/b.png"),
            ("", None),
            (None, None),
        ],
    )
    def test_picks_highest_width(self, srcset, expected):
        assert ArticleExtractor._best_srcset_url(srcset) == expected


class TestImportFidelity:
    """Each case below was a measured, silent loss before these passes existed.

    trafilatura is a boilerplate remover, not a fidelity-preserving converter: it
    normalises the text it keeps. Everything here is content a technical article
    carries its meaning in, so losing it quietly is worse than failing loudly.
    """

    def test_code_keeps_its_indentation(self):
        """Python without indentation is not ugly, it is a different program."""
        html = _wrap(
            '<pre><code class="language-python">class Value:\n'
            "    def __init__(self, data):\n"
            "        self.data = data\n"
            "</code></pre>"
        )
        extracted = _extract(html)
        assert "    def __init__(self, data):" in extracted
        assert "        self.data = data" in extracted

    def test_code_carries_its_language(self):
        html = _wrap('<pre><code class="language-python">x = 1</code></pre>')
        assert "```python" in _extract(html)

    def test_inline_math_keeps_the_sentence_around_it(self):
        """The formula mattered; the words after it mattered more.

        A rendered KaTeX span used to take the rest of its text node with it, so
        `Loss <math> here.` extracted as `Loss`.
        """
        html = _wrap(
            '<p>Loss <span class="katex"><span class="katex-mathml"><math><semantics>'
            '<annotation encoding="application/x-tex">L=\\sum_i y_i</annotation>'
            "</semantics></math></span></span> here.</p>"
        )
        extracted = _extract(html)
        assert "$L=\\sum_i y_i$" in extracted
        assert "here." in extracted

    def test_figure_caption_survives(self):
        html = _wrap(
            '<figure><img src="/d.png" alt="Arch">'
            "<figcaption>Figure 1: The pipeline</figcaption></figure>"
        )
        extracted = _extract(html)
        assert "Figure 1: The pipeline" in extracted
        assert "![Arch](/d.png)" in extracted

    def test_inline_svg_diagram_is_mirrored_and_referenced(self, tmp_path, monkeypatch):
        """An inline <svg> used to extract as nothing at all -- no graphic, no mark."""
        monkeypatch.setenv("DATA_DIR", str(tmp_path))
        from app.config import get_settings

        get_settings.cache_clear()
        svg = (
            '<svg width="600" height="400" aria-label="Architecture">'
            + ('<rect x="1" y="2" width="30" height="40"/>' * 20)
            + "</svg>"
        )
        extracted = _extract(_wrap(f"<figure>{svg}<figcaption>Figure 2</figcaption></figure>"))
        get_settings.cache_clear()
        assert "__LUMINARY_IMG__/testdoc/" in extracted
        assert ".svg)" in extracted
        assert "Figure 2" in extracted
        assert list((tmp_path / "images" / "testdoc").glob("*.svg"))

    def test_a_large_svg_in_page_furniture_is_still_chrome(self, tmp_path, monkeypatch):
        """Position decides, not size. This is the case that set the rule.

        On a real article the site logo inside <a> is 2,425 characters and a nav
        button icon 631, so a size floor alone reported nine pieces of chrome as
        lost diagrams -- a warning that cries wolf is worse than none.
        """
        monkeypatch.setenv("DATA_DIR", str(tmp_path))
        from app.config import get_settings

        get_settings.cache_clear()
        big = '<svg width="40" height="40">' + ('<path d="M0 0L1 1"/>' * 120) + "</svg>"
        html = _wrap(f'<footer><ul><li><a href="/x">{big}</a></li></ul></footer>')
        extracted = _extract(html)
        get_settings.cache_clear()
        assert len(big) > 400, "the guard must be tested above the size floor"
        assert "__LUMINARY_IMG__" not in extracted
        assert not (tmp_path / "images" / "testdoc").exists()

    def test_a_small_svg_icon_is_left_as_chrome(self, tmp_path, monkeypatch):
        """The other bracket: a glyph in prose is below the size floor."""
        monkeypatch.setenv("DATA_DIR", str(tmp_path))
        from app.config import get_settings

        get_settings.cache_clear()
        html = _wrap('<p>Next <svg width="8" height="8"><path d="M0 0"/></svg> item.</p>')
        extracted = _extract(html)
        get_settings.cache_clear()
        assert "__LUMINARY_IMG__" not in extracted
        assert not (tmp_path / "images" / "testdoc").exists()

    def test_tables_still_survive(self):
        """Guarding what already worked, so a future pass cannot quietly break it."""
        html = _wrap(
            "<table><thead><tr><th>Model</th><th>Score</th></tr></thead>"
            "<tbody><tr><td>A</td><td>0.91</td></tr></tbody></table>"
        )
        extracted = _extract(html)
        assert "| Model | Score |" in extracted
        assert "| A | 0.91 |" in extracted


class TestExtractionReport:
    """The report is a measurement, and a measurement that cannot be wrong is not one.

    The first version of `_extraction_report` ran after restoration, when every
    token has already been replaced by its content -- so it found no tokens and
    called a perfectly clean import a total loss. Both directions are pinned here.
    """

    def test_a_clean_import_reports_nothing_dropped(self):
        extractor = ArticleExtractor()
        markdown = "Prose LUMINARYPROTECTEDBLOCK0000ENDPROTECTED more prose."
        protected = {"LUMINARYPROTECTEDBLOCK0000ENDPROTECTED": "```py\nx = 1\n```"}
        dropped = extractor._dropped_blocks(markdown, protected, {})
        report = extractor._extraction_report(markdown, dropped, [])
        assert report["dropped"] == {}
        assert report["complete"] is True

    def test_a_token_that_never_arrived_is_reported(self):
        extractor = ArticleExtractor()
        markdown = "Prose with no tokens at all."
        protected = {
            "LUMINARYPROTECTEDBLOCK0000ENDPROTECTED": "```py\nx = 1\n```",
            "LUMINARYPROTECTEDBLOCK0001ENDPROTECTED": "![Diagram](__LUMINARY_IMG__/d/a.svg)",
        }
        dropped = extractor._dropped_blocks(markdown, protected, {})
        report = extractor._extraction_report(markdown, dropped, [])
        assert report["dropped"] == {"code block": 1, "diagram": 1}
        assert report["complete"] is False

    def test_notes_alone_make_an_import_incomplete(self):
        extractor = ArticleExtractor()
        report = extractor._extraction_report("Prose.", [], ["figures drawn by JavaScript"])
        assert report["dropped"] == {}
        assert report["complete"] is False


class TestVisualWarningScope:
    """The "figures may be missing" note reasons about the static path only."""

    def _extractor(self):
        from app.services.article_extractor import ArticleExtractor

        return ArticleExtractor()

    def test_a_static_js_page_with_no_images_is_still_warned_about(self):
        """The original inference: scripts never ran, so figures may be absent."""
        html = "<html><body><script>self.__next_f=[]</script><p>x</p></body></html>"
        warnings = self._extractor()._detect_uncaptured_visuals(html, "prose only", 500, "static")
        assert warnings, "a static hydrated page with no images must still warn"

    def test_a_rendered_page_with_no_canvas_is_not_warned_about(self):
        """After rendering, "no images" means the page has none.

        Inferring anyway told a reader content was missing from a chapter of
        prose and code that had no figures at all, and a warning that fires when
        nothing is wrong is one the reader learns to scroll past.
        """
        html = "<html><body><script>self.__next_f=[]</script><p>x</p></body></html>"
        warnings = self._extractor()._detect_uncaptured_visuals(html, "prose only", 500, "webview")
        assert warnings == []

    def test_a_rendered_page_with_a_canvas_is_warned_about(self):
        """Brackets the rule: canvas pixels need a screenshot, not a DOM capture."""
        html = "<html><body><canvas id='chart'></canvas><p>x</p></body></html>"
        warnings = self._extractor()._detect_uncaptured_visuals(html, "prose only", 500, "webview")
        assert warnings, "a rendered canvas is a real, uncapturable figure"


class TestPageSpecificTitle:
    """A site that gives every page one og:title makes a library of identical rows."""

    def _refine(self, title, html):
        from app.services.article_extractor import _title_specific_to_this_page

        return _title_specific_to_this_page(title, html)

    def test_a_site_name_as_metadata_title_is_replaced_by_the_page_title(self):
        html = (
            "<html><head><title>Chapter 4: Databases &#x2014; Where Data Lives "
            "&#x2014; The Builder&#x27;s Gita</title></head><body></body></html>"
        )
        assert self._refine("The Builder's Gita", html) == "Chapter 4: Databases — Where Data Lives"

    def test_a_correct_metadata_title_is_left_alone(self):
        """The bracketing case: here the metadata is a prefix, not a suffix.

        Taking the remainder would rename a correct title to the site's name.
        """
        html = "<html><head><title>Attention? Attention! | Lil&#39;Log</title></head></html>"
        assert self._refine("Attention? Attention!", html) == "Attention? Attention!"

    def test_a_title_matching_the_metadata_exactly_is_left_alone(self):
        html = "<html><head><title>Understanding LSTM Networks</title></head></html>"
        assert self._refine("Understanding LSTM Networks", html) == "Understanding LSTM Networks"

    def test_a_remainder_too_short_to_be_a_title_is_refused(self):
        """ "Ch 4" is a fragment, and the metadata title is the safer answer."""
        html = "<html><head><title>Ch 4 - The Builder&#x27;s Gita</title></head></html>"
        assert self._refine("The Builder's Gita", html) == "The Builder's Gita"

    def test_a_catalogue_number_before_the_title_is_not_the_title(self):
        """arXiv: no separator stands between the number and the paper's name."""
        html = "<html><head><title>[1706.03762] Attention Is All You Need</title></head></html>"
        assert self._refine("Attention Is All You Need", html) == "Attention Is All You Need"

    def test_a_page_with_no_title_tag_keeps_its_metadata(self):
        assert self._refine("Some Article", "<html><body>x</body></html>") == "Some Article"


class TestAccessGate:
    """A members-only post fetched without a login is its public preview."""

    def test_a_ghost_upgrade_cta_is_a_gate(self):
        html = _wrap('<aside class="gh-post-upgrade-cta"><h2>For subscribers only</h2></aside>')
        assert ArticleExtractor._detect_access_gate(html)

    def test_schema_org_paywall_markup_is_a_gate(self):
        html = (
            '<html><head><script type="application/ld+json">'
            '{"@type": "NewsArticle", "isAccessibleForFree": "False"}'
            f"</script></head><body><p>{PAD}</p></body></html>"
        )
        assert ArticleExtractor._detect_access_gate(html)

    def test_prose_about_paywalls_is_not_a_gate(self):
        """Brackets the rule: the markup names the gate, the words do not."""
        html = _wrap(
            "<p>Why every paywall on a members-only site fails.</p>"
            '<script type="application/ld+json">{"isAccessibleForFree": true}</script>'
        )
        assert ArticleExtractor._detect_access_gate(html) == []


class TestPagesWithoutContent:
    """A page whose content never reached the fetch is refused, not stored as an article."""

    async def test_an_empty_app_shell_is_refused(self):
        # The body claude.ai serves at an artifact link, minus its scripts.
        html = (
            '<html><head><title>Claude Artifact</title></head><body><header id="hdr"></header>'
            '<div id="hdr-degraded"><span class="byline">Content is user-generated and '
            'unverified.</span></div><main><div id="frame-slot"><div id="loading"></div>'
            "</div></main></body></html>"
        )
        with pytest.raises(ValueError, match=r"almost no readable text \(\d+ words\)"):
            await ArticleExtractor().extract(
                "https://example.com/app", doc_id="shell", rendered_html=html
            )

    async def test_a_short_article_is_kept(self):
        parsed = await ArticleExtractor().extract(
            "https://example.com/post", doc_id="short", rendered_html=_wrap("")
        )
        assert parsed.word_count >= 50

    async def test_a_page_that_is_mostly_code_is_kept(self):
        code = "\n".join(f"value_{i} = compute(value_{i - 1}) + {i}" for i in range(1, 25))
        html = (
            "<html><body><article><h1>Snippet</h1><p>The whole loop:</p>"
            f'<pre><code class="language-python">{code}</code></pre></article></body></html>'
        )
        parsed = await ArticleExtractor().extract(
            "https://example.com/snippet", doc_id="code", rendered_html=html
        )
        assert "value_24 = compute(value_23) + 24" in parsed.raw_text


class TestWikipediaEditLinks:
    """MediaWiki's section-edit links are page chrome, not article text (#159)."""

    async def test_no_edit_link_reaches_the_stored_text(self):
        html = (Path(__file__).parent / "fixtures" / "wikipedia_article.html").read_text()
        parsed = await ArticleExtractor().extract(
            "https://en.wikipedia.org/wiki/Lighthouse", doc_id="wiki", rendered_html=html
        )
        text = parsed.sections[0].text
        assert "Before the development of clearly defined ports" in text
        assert "Fresnel lens" in text
        assert "Modern construction" in text
        assert not re.search(r"\bedit\b", text, re.I)


class TestHeadingPermalinks:
    """omarchy.org wraps each heading in its permalink and appends an aria-hidden `#`."""

    @pytest.mark.parametrize("plausible", [True, False], ids=["region", "trafilatura"])
    async def test_a_hidden_glyph_leaves_the_heading(self, plausible, monkeypatch):
        from app.services import article_extractor

        if not plausible:
            monkeypatch.setattr(article_extractor, "region_is_plausible", lambda *_: False)
        para = "<p>" + "The theme sets the colours of every app you open. " * 8 + "</p>"
        html = (
            "<html><body><article><h1>Themes</h1>" + para + '<h3 id="boot">'
            '<a href="#boot" aria-label="Link to this section">Boot and login'
            '<span aria-hidden="true">#</span></a></h3>' + para + "</article></body></html>"
        )
        parsed = await ArticleExtractor().extract(
            "https://example.com/manual/themes/", doc_id="h", rendered_html=html
        )
        assert "Boot and login" in parsed.raw_text
        assert "Boot and login#" not in parsed.raw_text


def _image_bytes(fmt: str) -> bytes:
    from io import BytesIO

    from PIL import Image

    out = BytesIO()
    Image.new("RGB", (40, 30), "red").save(out, format=fmt)
    return out.getvalue()


SVG_BYTES = b'<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="40"/>'
PAGE = "https://www.example.com/articles/post/"


class TestImageMirroring:
    """An image the article kept is stored by its whole URL, whatever shape that URL has."""

    @pytest.fixture(params=["region", "trafilatura"])
    def web(self, request, tmp_path, monkeypatch):
        """A fake network serving `responses` (url -> (status, bytes)); 404 for the rest."""
        import cloudscraper

        from app.config import get_settings
        from app.services import article_extractor

        monkeypatch.setenv("DATA_DIR", str(tmp_path))
        get_settings.cache_clear()
        if request.param == "trafilatura":
            monkeypatch.setattr(article_extractor, "region_is_plausible", lambda *_: False)
        responses: dict[str, tuple[int, bytes]] = {}
        fetched: list[str] = []

        class Response:
            def __init__(self, status, content):
                self.status_code, self.content = status, content
                self.headers = {"content-type": "test/fake"}

        class Scraper:
            def get(self, url, timeout, headers=None):
                fetched.append(url)
                return Response(*responses.get(url, (404, b"not found")))

        monkeypatch.setattr(cloudscraper, "create_scraper", Scraper)

        async def extract(body: str, page: str | None = None):
            parsed = await ArticleExtractor().extract(
                PAGE, doc_id="testdoc", rendered_html=page or _wrap(body)
            )
            assert parsed.extraction_report["serializer"] == request.param
            return parsed

        yield extract, responses, fetched, tmp_path / "images" / "testdoc"
        get_settings.cache_clear()

    @pytest.mark.parametrize(
        "src, url",
        [
            pytest.param(
                "https://imgopt.infoq.com/fit-in/3000x4000/filters:quality(85)"
                "/filters:no_upscale()/articles/a/en/resources/graph.jpg",
                None,
                id="parentheses-in-path",
            ),
            pytest.param("https://cdn.test/f(x(1))/g.png", None, id="nested-parentheses"),
            pytest.param("https://miro.test/v2/resize:fit:1400/0*a1B2", None, id="no-extension"),
            pytest.param("https://cdn.test/img.php?id=7&amp;w=800", None, id="query-only"),
            pytest.param("/img/d.png", "https://www.example.com/img/d.png", id="root-relative"),
            pytest.param("//cdn.test/d.png", "https://cdn.test/d.png", id="protocol-relative"),
            pytest.param(
                "../shared/d.png", "https://www.example.com/articles/shared/d.png", id="relative"
            ),
            pytest.param("https://cdn.test/my diagram.png", None, id="space-in-path"),
        ],
    )
    async def test_every_url_shape_is_fetched_whole_and_stored(self, web, src, url):
        extract, responses, fetched, images_dir = web
        url = (url or src).replace("&amp;", "&")
        responses[url] = (200, _image_bytes("PNG"))

        parsed = await extract(f'<figure><img src="{src}" alt="Trends"></figure>')

        assert fetched == [url]
        (stored,) = images_dir.iterdir()
        assert f"![Trends](__LUMINARY_IMG__/testdoc/{stored.name})" in parsed.raw_text
        assert parsed.extraction_report["captured"]["images"] == 1
        assert parsed.extraction_report["dropped"] == {}

    async def test_an_svg_diagram_is_stored(self, web):
        extract, responses, _, images_dir = web
        responses["https://cdn.test/arch.svg"] = (200, SVG_BYTES)

        parsed = await extract('<figure><img src="https://cdn.test/arch.svg" alt="Arch"></figure>')

        (stored,) = images_dir.iterdir()
        assert stored.suffix == ".svg"
        assert f"![Arch](__LUMINARY_IMG__/testdoc/{stored.name})" in parsed.raw_text

    async def test_the_file_is_named_for_what_arrived(self, web):
        extract, responses, _, images_dir = web
        responses["https://cdn.test/photo.jpg"] = (200, _image_bytes("WEBP"))

        await extract('<figure><img src="https://cdn.test/photo.jpg"></figure>')

        assert [p.suffix for p in images_dir.iterdir()] == [".webp"]

    async def test_brackets_in_the_alt_text_do_not_end_the_link(self, web):
        extract, responses, _, images_dir = web
        responses["https://cdn.test/d.png"] = (200, _image_bytes("PNG"))

        parsed = await extract(
            '<figure><img src="https://cdn.test/d.png" alt="Fig [2]: flow"></figure>'
        )

        (stored,) = images_dir.iterdir()
        assert f"![Fig (2): flow](__LUMINARY_IMG__/testdoc/{stored.name})" in parsed.raw_text

    async def test_a_placeholder_pixel_gives_way_to_the_lazy_url(self, web):
        extract, responses, fetched, _ = web
        responses["https://cdn.test/real.png"] = (200, _image_bytes("PNG"))
        pixel = "data:image/gif;base64,R0lGODlhAQABAAAAACw="

        await extract(f'<figure><img src="{pixel}" data-src="https://cdn.test/real.png"></figure>')

        assert fetched == ["https://cdn.test/real.png"]

    async def test_an_image_inside_a_paragraph_keeps_its_sentence(self, web):
        extract, responses, _, images_dir = web
        responses["https://cdn.test/icon.png"] = (200, _image_bytes("PNG"))

        parsed = await extract(
            '<p>Press <img src="https://cdn.test/icon.png" alt="run"> to start.</p>'
        )

        (stored,) = images_dir.iterdir()
        assert f"Press ![run](__LUMINARY_IMG__/testdoc/{stored.name}) to start." in parsed.raw_text

    @pytest.mark.parametrize(
        "status, content",
        [(404, b"not found"), (200, b"<!DOCTYPE html><html><body>Hotlinking denied</body></html>")],
        ids=["http-error", "html-instead-of-image"],
    )
    async def test_an_image_that_cannot_be_stored_is_reported_missing(self, web, status, content):
        extract, responses, _, images_dir = web
        responses["https://cdn.test/d.png"] = (status, content)

        parsed = await extract('<figure><img src="https://cdn.test/d.png" alt="Gone"></figure>')

        assert "![Gone](https://cdn.test/d.png)" in parsed.raw_text
        assert not images_dir.exists() or list(images_dir.iterdir()) == []
        assert parsed.extraction_report["captured"]["images"] == 0
        assert parsed.extraction_report["dropped"] == {"image": 1}
        assert parsed.extraction_report["complete"] is False

    async def test_a_relative_image_that_cannot_be_stored_keeps_its_whole_url(self, web):
        extract, _, fetched, _ = web

        parsed = await extract('<figure><img src="/static/hero.png" alt="Hero"></figure>')

        assert fetched == ["https://www.example.com/static/hero.png"]
        assert "![Hero](https://www.example.com/static/hero.png)" in parsed.raw_text
        assert "](/static/" not in parsed.raw_text

    async def test_an_image_outside_the_article_is_never_fetched(self, web):
        extract, responses, fetched, _ = web
        responses["https://cdn.test/d.png"] = (200, _image_bytes("PNG"))
        page = _wrap('<figure><img src="https://cdn.test/d.png"></figure>').replace(
            "<body>", '<body><nav><img src="https://cdn.test/logo.png" alt="Logo"></nav>'
        )

        parsed = await extract("", page)

        assert fetched == ["https://cdn.test/d.png"]
        assert parsed.extraction_report["dropped"] == {}

    async def test_an_authors_photo_is_not_a_figure(self, web):
        extract, responses, fetched, _ = web
        responses["https://cdn.test/d.png"] = (200, _image_bytes("PNG"))
        byline = (
            '<div class="author-bio"><div class="author-bio__avatar">'
            '<img src="https://cdn.test/face.png" alt="Ada"></div><p>Ada writes here.</p></div>'
        )

        await extract(f'{byline}<figure><img src="https://cdn.test/d.png"></figure>')

        assert fetched == ["https://cdn.test/d.png"]

    def test_a_portrait_in_a_figure_is_the_figure(self):
        """An interview's captioned photo of its subject is content, whatever its class.

        Asked of the rule itself: trafilatura drops an `author`-named block on its own.
        """
        from bs4 import BeautifulSoup

        from app.services.article_extractor import _not_a_figure

        soup = BeautifulSoup(
            '<figure><div class="author-photo"><img src="s.png"></div></figure>'
            '<div class="author-bio"><img src="a.png"></div>',
            "html.parser",
        )
        subject, byline = soup.find_all("img")
        assert not _not_a_figure(subject, "s.png")
        assert _not_a_figure(byline, "a.png")

    async def test_a_hidden_placeholder_under_the_real_image_is_left_out(self, web):
        extract, responses, _, images_dir = web
        responses["https://cdn.test/real.png"] = (200, _image_bytes("PNG"))
        blur = "data:image/bmp;base64,Qk32BAAAAAAAADYAAAAoAAAACAAAAAgAAAABABgA"

        parsed = await extract(
            f'<figure><img src="{blur}" alt="" aria-hidden="true">'
            '<img src="https://cdn.test/real.png" alt="Real"></figure>'
        )

        (stored,) = images_dir.iterdir()
        assert f"![Real](__LUMINARY_IMG__/testdoc/{stored.name})" in parsed.raw_text
        assert "data:image" not in parsed.raw_text

    @pytest.mark.parametrize(
        "dark",
        [
            '<img class="hidden dark-theme:block" src="https://cdn.test/fig-dark.png" alt="Fig">',
            '<img src="https://cdn.test/fig-dark.png#gh-dark-mode-only" alt="Fig">',
        ],
        ids=["tailwind-variant", "github-fragment"],
    )
    async def test_a_dark_theme_twin_is_not_stored_twice(self, web, dark):
        extract, responses, fetched, _ = web
        responses["https://cdn.test/fig-light.png"] = (200, _image_bytes("PNG"))

        parsed = await extract(
            f'<figure><img src="https://cdn.test/fig-light.png" alt="Fig">{dark}</figure>'
        )

        assert fetched == ["https://cdn.test/fig-light.png"]
        assert parsed.raw_text.count("![Fig]") == 1


class TestCommentThreads:
    async def test_a_long_thread_leaves_neither_serialiser(self):
        """With the thread only out of our region, trafilatura's reference still held it,
        our region read as a mis-pick against it, and the fallback kept the comments."""
        thread = "<p>" + ("Great post, this helped me with my own talk. " * 60) + "</p>"
        html = (
            "<html><body><article><h1>Speaking</h1><h2>Getting started</h2>"
            f"<p>{PAD}</p><h2>Travel</h2><p>{PAD}</p>"
            f'<section id="comments"><h2>Top comments (40)</h2>{thread * 4}</section>'
            "</article></body></html>"
        )

        parsed = await ArticleExtractor().extract(
            "https://example.com/talk", doc_id="talk", rendered_html=html
        )

        assert parsed.extraction_report["serializer"] == "region"
        assert "Great post" not in parsed.raw_text
        assert "## Travel" in parsed.raw_text


async def test_images_are_fetched_side_by_side(tmp_path, monkeypatch):
    """One dead image host once held an import for 77 seconds, the rest queued behind it."""
    import threading

    import cloudscraper

    from app.services import article_extractor

    together = threading.Barrier(2, timeout=10)
    timeouts = []

    class Scraper:
        def get(self, url, timeout, headers=None):
            timeouts.append(timeout)
            together.wait()  # raises unless a second fetch arrives while this one is open
            raise OSError("dead host")

    monkeypatch.setattr(cloudscraper, "create_scraper", Scraper)
    monkeypatch.setattr(article_extractor, "library_root", lambda _settings: tmp_path)
    images = {"T1": ("/a.png", "a"), "T2": ("/b.png", "b")}
    protected: dict[str, str] = {}
    failed = await ArticleExtractor()._mirror_images(
        "T1 T2", images, protected, "doc", "https://example.test/post"
    )
    assert failed == 2 and not together.broken
    assert protected["T1"] == "![a](https://example.test/a.png)"
    assert all(connect <= 10 for connect, _read in timeouts)
