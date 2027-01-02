"""EPUB and connector-bundle markup: HTML to Markdown, and one chapter file to sections."""

import re
from dataclasses import replace

from bs4 import BeautifulSoup, Tag

from app.types import Section

_RE_WHITESPACE = re.compile(r"\s+")
_RE_CODE_LANGUAGE = re.compile(
    r"language-(\w+)|lang-(\w+)|python|bash|json|sql|javascript|typescript|"
    r"yaml|rust|go|cpp|c\+\+|html|css",
    re.IGNORECASE,
)


def _classes(tag: Tag | None) -> list[str]:
    if tag is None:
        return []
    value = tag.get("class")
    return value if isinstance(value, list) else [value or ""]


def _code_language(pre: Tag) -> str:
    named = pre.get("data-code-language", "") or pre.get("data-language", "")
    if named:
        return named
    match = _RE_CODE_LANGUAGE.search(" ".join(_classes(pre) + _classes(pre.find("code"))))
    return (match.group(1) or match.group(2) or match.group(0)) if match else ""


def _one_line(text: str) -> str:
    """CommonMark ends the paragraph at a blank line inside `![...]`, which breaks the image."""
    return _RE_WHITESPACE.sub(" ", text).strip()


def _figure_markdown(figure: Tag, img: Tag) -> str:
    caption = figure.find(["figcaption", "h6", "h5", "p"])
    caption_text = caption.get_text().strip() if caption else ""
    alt = _one_line(img.get("alt") or "")
    lines = [f"[Figure: {alt}]"] if alt else []
    if caption_text and caption_text != alt:
        lines.append(caption_text)
    shown = "\n".join(f"*{line}*" for line in lines or ["[Figure]"])
    label = alt or _one_line(caption_text) or "Figure"
    return f"![{label}]({img.get('src') or ''})\n{shown}"


def _image_markdown(img: Tag) -> str:
    alt = _one_line(img.get("alt", "") or img.get("title", ""))
    label = f"\n*[Figure: {alt}]*\n" if alt else ""
    return f"![{alt or 'Figure'}]({img.get('src', '')}){label}"


def _table_markdown(table: Tag) -> str:
    rows = []
    for tr in table.find_all("tr"):
        cells = [cell.get_text().strip().replace("\n", " ") for cell in tr.find_all(["th", "td"])]
        if cells:
            rows.append("| " + " | ".join(cells) + " |")
    if len(rows) > 1:
        columns = len(rows[0].split("|")) - 2
        rows.insert(1, "| " + " | ".join(["---"] * max(1, columns)) + " |")
    return "\n".join(rows)


def _list_items(tag: Tag) -> list[str]:
    return [li.get_text().strip() for li in tag.find_all("li", recursive=False)]


def _epub_html_to_markdown(html_content: str) -> str:
    """An EPUB XHTML fragment as Markdown: code, headings, figures, lists, tables, quotes."""
    if not html_content or not html_content.strip():
        return ""
    soup = BeautifulSoup(html_content, "html.parser")
    for tag in soup(["script", "style", "head", "meta", "link"]):
        tag.decompose()

    def as_block(tag: Tag, markdown: str) -> None:
        tag.replace_with(f"\n\n{markdown}\n\n")

    # Each pass leaves text for the next, so code goes first and paragraphs last.
    for pre in soup.find_all("pre"):
        as_block(pre, f"```{_code_language(pre)}\n{pre.get_text().strip()}\n```")
    for code in soup.find_all("code"):
        code.replace_with(f"`{code.get_text()}`")
    for figure in soup.find_all("figure"):
        img = figure.find("img")
        # A figure with no image (a listing, a table) is converted by its own elements below.
        if img is not None:
            as_block(figure, _figure_markdown(figure, img))
    for img in soup.find_all("img"):
        as_block(img, _image_markdown(img))
    for level in range(1, 7):
        for heading in soup.find_all(f"h{level}"):
            as_block(heading, f"{'#' * level} {heading.get_text().strip()}")
    for quote in soup.find_all("blockquote"):
        as_block(quote, f"> {quote.get_text().strip()}")
    for ul in soup.find_all("ul"):
        as_block(ul, "\n".join(f"- {item}" for item in _list_items(ul)))
    for ol in soup.find_all("ol"):
        as_block(ol, "\n".join(f"{n}. {item}" for n, item in enumerate(_list_items(ol), 1)))
    for table in soup.find_all("table"):
        markdown = _table_markdown(table)
        if markdown:
            as_block(table, markdown)
    for br in soup.find_all("br"):
        br.replace_with("\n")
    for p in soup.find_all("p"):
        as_block(p, p.get_text().strip())

    return re.sub(r"\n{3,}", "\n\n", soup.get_text()).strip()


_RE_EPUB_HEADING = re.compile(r"<h([1-6])[^>]*>(.*?)</h\1>", re.IGNORECASE | re.DOTALL)


_RE_EPUB_CONTAINER = re.compile(
    r"<(/?)(section|div|aside|figure|figcaption|nav)\b([^>]*?)(/?)>", re.IGNORECASE
)


_RE_EPUB_TYPE = re.compile(r"""(?:data-type|epub:type)\s*=\s*["']([^"']*)["']""", re.IGNORECASE)


_RE_EPUB_CLASS = re.compile(r"""class\s*=\s*["']([^"']*)["']""", re.IGNORECASE)


# HTMLBook / EPUB 3 structural types: each one nests the headings inside it one level deeper.
_EPUB_STRUCTURE = re.compile(
    r"^(part|chapter|preface|foreword|introduction|appendix|afterword|conclusion|sect[1-5])$"
)


# A box beside the text, not a division of it: a heading inside one is part of its section.
_EPUB_BOXES = {"sidebar", "note", "warning", "tip", "caution", "important"}


def _epub_heading_depths(raw_html: str) -> dict[int, int | None]:
    """Each heading's offset mapped to how many structural sections enclose it, or None when it
    sits in a figure, an aside, a nav or a note/sidebar box and must not start a section."""
    depths: dict[int, int | None] = {}
    stack: list[tuple[str, bool, bool]] = []  # (tag, structural, box)
    tokens = sorted(
        [(m.start(), "c", m) for m in _RE_EPUB_CONTAINER.finditer(raw_html)]
        + [(m.start(), "h", m) for m in _RE_EPUB_HEADING.finditer(raw_html)],
        key=lambda t: t[0],
    )
    for pos, kind, m in tokens:
        if kind == "h":
            boxed = any(box for _, _, box in stack)
            depths[pos] = None if boxed else sum(st for _, st, _ in stack)
            continue
        closing, tag, attrs, self_closing = m.group(1), m.group(2).lower(), m.group(3), m.group(4)
        if closing:
            _close(stack, tag)
        elif not self_closing:
            stack.append((tag, *_container_kind(tag, attrs)))
    return depths


def _close(stack: list[tuple[str, bool, bool]], tag: str) -> None:
    """Pop to the nearest open tag of this name; a stray close tag pops nothing."""
    for k in range(len(stack) - 1, -1, -1):
        if stack[k][0] == tag:
            del stack[k:]
            return


def _container_kind(tag: str, attrs: str) -> tuple[bool, bool]:
    """(structural, box) for an opening container tag."""
    type_m, class_m = _RE_EPUB_TYPE.search(attrs), _RE_EPUB_CLASS.search(attrs)
    types = set((type_m.group(1) if type_m else "").lower().split())
    classes = set((class_m.group(1) if class_m else "").lower().split())
    structural = tag == "section" and any(_EPUB_STRUCTURE.match(t) for t in types)
    box = tag in ("aside", "figure", "figcaption", "nav") or bool((types | classes) & _EPUB_BOXES)
    return structural, box


def _split_epub_document(raw_html: str, fallback_heading: str) -> list[tuple[str, int, str]]:
    """Split one EPUB document into (heading, level, markdown) per heading that divides it.

    Text before the first heading is kept under `fallback_heading` so front matter is not
    dropped. A heading in a figure, an aside or a note/sidebar box stays in its section's text.
    Levels follow the book's structural <section>s where it has them, else the heading tags,
    unshifted: one EPUB's files must agree, so callers renumber the whole book, not each file.
    """
    depths = _epub_heading_depths(raw_html)
    valid = [m for m in _RE_EPUB_HEADING.finditer(raw_html) if depths[m.start()] is not None]

    if not valid:
        md = _epub_html_to_markdown(raw_html)
        return [(fallback_heading, 1, md)] if md else []

    structured = any(depths[m.start()] for m in valid)
    levels = [max(depths[m.start()] or 1, 1) if structured else int(m.group(1)) for m in valid]

    out: list[tuple[str, int, str]] = []
    preamble = _epub_html_to_markdown(raw_html[: valid[0].start()])
    if preamble:
        out.append((fallback_heading, min(levels), preamble))

    for i, m in enumerate(valid):
        heading = _epub_html_to_markdown(m.group(2)).strip() or fallback_heading
        heading = re.sub(r"^#+\s*", "", heading).strip()
        end = valid[i + 1].start() if i + 1 < len(valid) else len(raw_html)
        # Kept when empty: a page title with no text of its own still sets the page's level.
        out.append((heading, levels[i], _epub_html_to_markdown(raw_html[m.end() : end])))
    return out


# The EPUB path's floor on a section's text; a bundle shares it, so a book parses alike either way.
MIN_SECTION_CHARS = 50


def outermost_level_one(sections: list[Section]) -> list[Section]:
    """Renumber so the document's shallowest kept section is level 1: a chapter file whose own
    heading was too short to keep would otherwise leave the book with no top level."""
    shift = min((s.level for s in sections), default=1) - 1
    return [replace(s, level=s.level - shift) for s in sections] if shift else sections


def epub_chapter_sections(
    raw_html: str, fallback_heading: str, top_level: int | None = None
) -> list[Section]:
    """One chapter document's sections, split at its headings. With `top_level`, the file's
    shallowest heading takes that level even when its own section is too short to keep."""
    split = _split_epub_document(raw_html, fallback_heading)
    shift = min(lv for _, lv, _ in split) - top_level if top_level and split else 0
    return [
        Section(heading=heading, level=level - shift, text=text, page_start=0, page_end=0)
        for heading, level, text in split
        if len(text) >= MIN_SECTION_CHARS
    ]
