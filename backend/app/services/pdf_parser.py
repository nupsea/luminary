"""PDF parsing: sections from the bookmarks, or from font sizes when there are none."""

import logging
import re
from collections import Counter
from collections.abc import Iterator
from itertools import pairwise
from pathlib import Path

import fitz  # PyMuPDF

from app.services import pdf_furniture, pdf_hyphens
from app.services.book_parser import BookParser
from app.types import ParsedDocument, Section

logger = logging.getLogger(__name__)

Compounds = frozenset[tuple[str, str]]

_RE_WHITESPACE = re.compile(r"\s+")
_DEFAULT_FONT_SIZE = 12.0
_HEADING_SCALE = 1.2
_MAX_HEADING_CHARS = 120

# "Chapter 5 describes...", "Part 3 are...", "volume 22 of..." — a chapter/part
# marker followed by a lowercase word is prose, not a heading. Real headings
# capitalize the title ("Chapter 5 Machine Learning") or use punctuation.
_RE_MARKER_PROSE = re.compile(
    r"^(?:chapter|chap|part|book|section|volume|adventure)\s+\w+\s+(\w+)",
    re.IGNORECASE,
)


def _norm_ws(s: str) -> str:
    """Collapse the multi-space runs PyMuPDF leaves between spans."""
    return _RE_WHITESPACE.sub(" ", s).strip()


# Google Docs PDF exports name every bookmark after its HTML anchor, so the
# TOC reads `_r9szt46p8rxa` instead of the heading the reader sees.
_RE_ANCHOR_ID = re.compile(r"^_[a-z0-9]{5,}$", re.IGNORECASE)


_DERIVED_HEADING_MAX = 80


def _has_words(text: str) -> bool:
    letters = sum(ch.isalpha() for ch in text)
    return letters >= 2 and letters >= len(text) * 0.5


def _heading_from_page(page, body_size: float) -> str:
    """The largest heading-sized line on a page, or "".

    The bookmark's destination is trustworthy even when its title is not, so the
    real heading is on the page it points at, set larger than body text. Reading
    the section's opening text instead returns the running header, which is the
    same on every page of a chapter.
    """
    best_size = 0.0
    best_text = ""
    for block in page.get_text("dict")["blocks"]:
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            spans = line.get("spans", [])
            if not spans:
                continue
            text = _norm_ws(_join_spans(spans))
            if not text or len(text) > _DERIVED_HEADING_MAX:
                continue
            # A continuation page has no heading, and its largest line is the
            # page number. Require real words.
            if not _has_words(text):
                continue
            size = max((s.get("size", 0.0) for s in spans), default=0.0)
            if size > best_size:
                best_size, best_text = size, text
    return best_text if best_size > body_size * 1.1 else ""


def _usable_heading(title: str, page, body_size: float, fallback_body: str) -> str:
    """The bookmark title, or the heading actually printed at its destination."""
    clean = _norm_ws(title)
    if clean and not _RE_ANCHOR_ID.match(clean):
        return clean
    recovered = _heading_from_page(page, body_size)
    if recovered:
        return recovered
    first_line = next(
        (ln.strip() for ln in fallback_body.splitlines() if _has_words(ln.strip())), ""
    )
    return _norm_ws(first_line)[:_DERIVED_HEADING_MAX].strip() or clean


# Kerning within a word is ~0 (often negative); a space glyph is 0.25-0.33em.
_SPACE_GAP_EM = 0.2


def _printed_page_labels(doc) -> dict[int, str]:
    """Sheet number -> the number printed on it, where the two differ.

    A book numbers its front matter separately, so a PDF carries page *labels*
    beside sheet positions: measured on a 613-page book, sheet 41 is printed
    "19" and sheet 6 is printed "iv". A citation naming the sheet therefore
    disagrees with the page in the reader's hands by twenty for the whole body.

    Only differing entries are kept: on three of four books in one library the
    PDF defines no labels at all, and storing "5" for sheet 5 would be noise
    that later code has to re-derive nothing from.
    """
    labels: dict[int, str] = {}
    try:
        for index in range(doc.page_count):
            raw = (doc[index].get_label() or "").strip()
            if raw and raw != str(index + 1):
                labels[index + 1] = raw
    except Exception:  # noqa: BLE001 - labels are a nicety; parsing must not fail for them
        logger.warning("PDF page labels unavailable; citations will name sheet numbers")
        return {}
    return labels


# How many lines at the top and bottom of a page count as its running header or
# footer. A page number lives there; a number three lines in is content.
_PAGE_NUMBER_BAND = 2


# Digits a bare number may have and still read as a page number rather than a
# year. Read by the folio scan and by heading detection, which must agree.
_PAGE_NUMBER_MAX_DIGITS = 3


# The share of a document's pages that must agree on one sheet-minus-printed
# offset before the reading is trusted. Bracketing cases: a scanned book prints
# its number on nearly every body page, so agreement is high; a slide deck with
# a figure labelled "12" in the corner of one page agrees with nothing and must
# yield no labels rather than a plausible-looking wrong one.
_MIN_OFFSET_AGREEMENT = 0.4


def _printed_numbers_from_text(doc) -> dict[int, str]:
    """Recover printed page numbers from each page's own header or footer.

    Used only when the PDF declares no page labels of its own. A book scanned
    or typeset without them still prints the number on the page -- measured on
    one 386-sheet volume, sheet 340 opens with the line "336" -- and that is the
    number the reader sees, so it is the number a citation must name.

    A bare integer in a header is not proof on its own: it could be a figure
    number or a year. What makes this trustworthy is agreement. The offset
    between sheet and printed number is constant through a book's body, so the
    reading is accepted only where a dominant offset holds, and each page is
    labelled from its own detected number rather than extrapolated.
    """
    detected: dict[int, int] = {}
    offsets: Counter = Counter()
    try:
        for index in range(doc.page_count):
            lines = [ln.strip() for ln in doc[index].get_text().splitlines() if ln.strip()]
            if not lines:
                continue
            band = lines[:_PAGE_NUMBER_BAND] + lines[-_PAGE_NUMBER_BAND:]
            for line in band:
                # Four digits is a year in a header far more often than a page.
                if line.isdigit() and 1 <= len(line) <= _PAGE_NUMBER_MAX_DIGITS:
                    sheet = index + 1
                    detected[sheet] = int(line)
                    offsets[sheet - int(line)] += 1
                    break
    except Exception:  # noqa: BLE001 - a nicety; parsing must not fail for it
        return {}

    if not offsets:
        return {}
    offset, agreeing = offsets.most_common(1)[0]
    if agreeing < _MIN_OFFSET_AGREEMENT * doc.page_count:
        logger.info(
            "PDF printed-page scan: no dominant offset (%d/%d agree); citations name sheets",
            agreeing,
            doc.page_count,
        )
        return {}
    return {
        sheet: str(number)
        for sheet, number in detected.items()
        if sheet - number == offset and sheet != number
    }


def _line_start_offsets(lines: list[str]) -> list[int]:
    """Character offset at which each line starts once joined by a newline."""
    offsets: list[int] = []
    running = 0
    for line in lines:
        offsets.append(running)
        running += len(line) + 1  # the "\n" the lines are joined with
    return offsets


def _block_start_offsets(blocks: list[str]) -> list[int]:
    """Character offset at which each block starts once joined by a blank line."""
    offsets: list[int] = []
    running = 0
    for block in blocks:
        offsets.append(running)
        running += len(block) + 2  # the "\n\n" the blocks are joined with
    return offsets


def _normalize_heading_text(text: str) -> str:
    return _RE_WHITESPACE.sub(" ", text).strip().lower()


def _find_heading_block(blocks: list[str], title: str, start_from: int = 0) -> int | None:
    """Index of the block that opens `title`, searched from `start_from`.

    A PDF heading is almost always its own block; when it is fused with its
    first sentence (no blank line before the prose starts), a leading match
    still counts, bounded so a short title cannot match deep inside a
    paragraph that merely mentions it.
    """
    target = _normalize_heading_text(title)
    if not target:
        return None
    for idx in range(start_from, len(blocks)):
        candidate = _normalize_heading_text(blocks[idx])
        if candidate.startswith(target) or target in candidate[: len(target) + 40]:
            return idx
    return None


def _is_folio(text: str) -> bool:
    """A line that is only a number is a page number, not a heading.

    The no-TOC scan promotes any large short line to a heading, and a book that
    sets its chapter-opening folio in display type therefore gets sections
    titled after the page number. Bounded at three digits for the reason
    `_printed_numbers_from_text` uses the same bound: `265` is a page, `1984` is
    a year and a legitimate heading.
    """
    stripped = text.strip().rstrip(".")
    return stripped.isdigit() and 1 <= len(stripped) <= _PAGE_NUMBER_MAX_DIGITS


def _block_text(block: dict) -> str:
    return " ".join(_join_spans(line.get("spans", [])) for line in block.get("lines", [])).strip()


def _is_page_furniture(block: dict, page_height: float) -> bool:
    """Any short margin block. The TOC path trusts its bookmarks for structure, so it can
    afford this; the fallback paths find headings in the text and use `pdf_furniture`."""
    bbox = block.get("bbox")
    if not bbox or len(bbox) < 4:
        return False
    if not pdf_furniture.in_margin(float(bbox[1]), float(bbox[3]), page_height):
        return False
    return 0 < len(_block_text(block)) <= pdf_furniture.FURNITURE_MAX_CHARS


def _is_running_furniture(
    block: dict, page_height: float, running: frozenset[str], heading_threshold: float
) -> bool:
    """A recurring margin block, unless it is set at heading size: the fallback scan reads
    headings from the text, and removing one would merge two sections."""
    bbox = block.get("bbox")
    if not running or not bbox or len(bbox) < 4:
        return False
    sizes = [s["size"] for line in block.get("lines", []) for s in line.get("spans", [])]
    if sizes and max(sizes) >= heading_threshold:
        return False
    return pdf_furniture.is_running(
        _block_text(block), float(bbox[1]), float(bbox[3]), page_height, running
    )


def _append_body_line(
    texts: list[str],
    raw_parts: list[str],
    line: str,
    continues_block: bool,
    compounds: frozenset[tuple[str, str]],
) -> None:
    """Append a line, or finish the word the block's previous line broke at its end."""
    if continues_block:
        joined = pdf_hyphens.join_breaks(f"{texts[-1]}\n{line}", compounds)
        if "\n" not in joined:
            texts[-1] = raw_parts[-1] = joined
            return
    texts.append(line)
    raw_parts.append(line)


# A stacked fraction (numerator, root symbol, denominator) sits on one visual
# row but PyMuPDF's layout segmenter gives each piece its own block, so
# `Attention(...) = softmax(QKT` / `dk` / `)V (1)` render as three
# disconnected paragraphs (#132). Ordinary prose blocks never share a
# vertical span -- a new line always starts below the last one ends, e.g.
# -6.4pt (no overlap) between two consecutive body paragraphs in that same
# PDF -- so overlap between consecutive blocks is a layout signal for "same
# row", never a claim about what the text says. 0.3 sits well clear of both
# the real 0.0 (unrelated paragraphs) and 0.58 (the formula's own numerator
# and denominator blocks) that bracket it in that document.
_MIN_ROW_OVERLAP_FRAC = 0.3


# A verso/recto running head prints two unrelated titles side by side in the
# page margin, and they share a row exactly the way a split formula does --
# found on the very page this merge was written for. A running head's two
# halves sit ~97pt apart there; the formula's own pieces sit within 4.3pt of
# each other (already touching or one point apart). 3x the body font size
# (~29pt in that document) sits clear of both and scales with the page's own
# type size rather than a fixed point value.
_MAX_ROW_GAP_EM = 3.0


def _merge_same_row_blocks(
    blocks: list[tuple[str, tuple[float, float, float, float]]], body_font_size: float
) -> list[str]:
    """Reunite blocks PyMuPDF split even though they sit on one visual row."""
    if not blocks:
        return []
    max_gap = _MAX_ROW_GAP_EM * (body_font_size or 10.0)
    groups: list[list[str]] = [[blocks[0][0]]]
    group_bbox = list(blocks[0][1])
    for text, bbox in blocks[1:]:
        overlap = min(group_bbox[3], bbox[3]) - max(group_bbox[1], bbox[1])
        shorter = min(group_bbox[3] - group_bbox[1], bbox[3] - bbox[1]) or 1.0
        gap = max(0.0, bbox[0] - group_bbox[2])
        if overlap / shorter >= _MIN_ROW_OVERLAP_FRAC and gap <= max_gap:
            groups[-1].append(text)
            group_bbox = [
                min(group_bbox[0], bbox[0]),
                min(group_bbox[1], bbox[1]),
                max(group_bbox[2], bbox[2]),
                max(group_bbox[3], bbox[3]),
            ]
        else:
            groups.append([text])
            group_bbox = list(bbox)

    def _flatten(text_parts: list[str]) -> str:
        if len(text_parts) == 1:
            return text_parts[0]
        return " ".join(t.replace("\n", " ").strip() for t in text_parts)

    return [_flatten(text_parts) for text_parts in groups]


def _join_spans(spans: list[dict]) -> str:
    """Rebuild a line's text from its spans, inferring word gaps from geometry.

    PyMuPDF opens a new span at every style change, so a PDF alternating Type3
    font subsets per glyph splits words across dozens of spans. Joining on a
    space corrupts every word; joining on nothing welds together words a PDF
    separates by position alone. Only the gap tells the two apart.
    """
    parts: list[str] = []
    prev_x1: float | None = None
    prev_text = ""
    for span in spans:
        text = span.get("text", "")
        if not text:
            continue
        x0, x1 = span["bbox"][0], span["bbox"][2]
        if (
            prev_x1 is not None
            and not prev_text[-1:].isspace()
            and not text[:1].isspace()
            and x0 - prev_x1 > _SPACE_GAP_EM * span.get("size", 12.0)
        ):
            parts.append(" ")
        parts.append(text)
        prev_x1 = x1
        prev_text = text
    return "".join(parts)


def _heading_is_prose(heading: str) -> bool:
    h = heading.strip()
    if len(h) > 100:
        return True
    m = _RE_MARKER_PROSE.match(h)
    return bool(m and m.group(1)[:1].islower())


def _pages_as_sections(section: Section) -> list[Section]:
    """A PDF with no headings as one untitled section per page (#491).

    The source names no part of it, so no heading is invented (I-30). Chapters window whole
    sections, so one section the size of the book became one chapter labelled with its first page.
    """
    bounds = [0, *section.page_breaks, len(section.text)]
    pages = []
    for n, (start, end) in enumerate(pairwise(bounds)):
        text = section.text[start:end].strip()
        if text:
            page = section.page_start + n
            pages.append(Section(heading="", level=1, text=text, page_start=page, page_end=page))
    return pages or [section]


def _sections_plausible(sections: list[Section]) -> bool:
    """Reject a segmentation whose headings are mostly prose fragments."""
    if not sections:
        return False
    prose = sum(1 for s in sections if _heading_is_prose(s.heading))
    return prose < len(sections) / 2


def _text_blocks(page) -> Iterator[dict]:
    return (b for b in page.get_text("dict")["blocks"] if b.get("type") == 0)


def _block_lines(block: dict) -> Iterator[list[dict]]:
    """The spans of each line that has any."""
    return (line["spans"] for line in block.get("lines", []) if line.get("spans"))


def _mean_font_size(doc) -> float:
    sizes = [
        span["size"]
        for page in doc
        for block in _text_blocks(page)
        for spans in _block_lines(block)
        for span in spans
    ]
    return sum(sizes) / len(sizes) if sizes else _DEFAULT_FONT_SIZE


def _joined_section(
    parts: list[str], separator: str, offsets: list[int], page_starts: list[int]
) -> tuple[str, list[int]]:
    """The parts as one stripped text, and where in it each later page begins."""
    joined = separator.join(parts)
    lead = len(joined) - len(joined.lstrip())
    breaks = [max(0, offsets[i] - lead) for i in page_starts if i < len(offsets)]
    return joined.strip(), breaks


class _BookmarkSections:
    """One section per bookmark, each ending where the next opens, whatever its level (#97)."""

    def __init__(self, doc, toc: list, body_size: float, compounds: Compounds) -> None:
        self._doc = doc
        self._toc = toc
        self._body_size = body_size
        self._compounds = compounds
        self._blocks: dict[int, list[str]] = {}
        # Blocks already claimed on a page that more than one bookmark opens on.
        self._claimed: dict[int, int] = {}

    def sections(self) -> list[Section]:
        front = self._front_matter()
        entries = [self._entry(i) for i in range(len(self._toc))]
        return [front, *entries] if front else entries

    def _page_blocks(self, index: int) -> list[str]:
        if index not in self._blocks:
            page = self._doc[index]
            page_height = float(page.rect.height) or 1.0
            blocks: list[tuple[str, tuple[float, float, float, float]]] = []
            for block in _text_blocks(page):
                if _is_page_furniture(block, page_height):
                    continue
                texts = [_join_spans(spans).strip() for spans in _block_lines(block)]
                text = "\n".join(t for t in texts if t)
                if text:
                    bbox = tuple(block.get("bbox") or (0.0, 0.0, 0.0, 0.0))
                    blocks.append((pdf_hyphens.join_breaks(text, self._compounds), bbox))
            self._blocks[index] = _merge_same_row_blocks(blocks, self._body_size)
        return self._blocks[index]

    def _text_of(self, blocks: list[str], page_starts: list[int]) -> tuple[str, list[int]]:
        # Blocks are the layout's own paragraphs, so a blank line between them is a real one.
        blocks = pdf_hyphens.join_block_breaks(blocks, self._compounds)
        return _joined_section(blocks, "\n\n", _block_start_offsets(blocks), page_starts)

    def _front_matter(self) -> Section | None:
        """Text before the first bookmark: a paper's title page and abstract. It has no
        heading (I-30)."""
        _level, title, page = self._toc[0]
        last = max(0, page - 1)
        blocks: list[str] = []
        page_starts: list[int] = []
        for index in range(last):
            if index:
                page_starts.append(len(blocks))
            blocks.extend(self._page_blocks(index))
        if last:
            page_starts.append(len(blocks))
        opening = self._page_blocks(last)
        blocks.extend(opening[: _find_heading_block(opening, title, 0) or 0])

        text, page_breaks = self._text_of(blocks, page_starts)
        if not text:
            return None
        return Section(
            heading="",
            level=1,
            text=text,
            page_start=1,
            page_end=last + 1,
            page_breaks=page_breaks,
        )

    def _entry(self, i: int) -> Section:
        level, title, page = self._toc[i]
        following = self._toc[i + 1] if i + 1 < len(self._toc) else None
        total = len(self._doc)
        page_end = min(following[2] - 1, total) if following else total
        first = max(0, page - 1)
        # The next bookmark opens on this same page, so only what precedes its heading is ours.
        next_title = following[1] if following and page_end < page else None

        blocks = self._claim(first, title, next_title)
        page_starts: list[int] = []
        if page_end >= page:
            for index in range(first + 1, page_end):
                page_starts.append(len(blocks))
                blocks.extend(self._page_blocks(index))

        text, page_breaks = self._text_of(blocks, page_starts)
        return Section(
            heading=_usable_heading(title, self._doc[first], self._body_size, text),
            level=level,
            text=text,
            page_start=page,
            # A parent that owns no text still sits on a page.
            page_end=max(page, page_end),
            page_breaks=page_breaks,
        )

    def _claim(self, index: int, title: str, next_title: str | None) -> list[str]:
        """The unclaimed blocks of a page from *title*'s heading up to *next_title*'s."""
        blocks = self._page_blocks(index)
        claimed = self._claimed.get(index, 0)
        start = _find_heading_block(blocks, title, claimed)
        if start is None:
            start = claimed
        end = None
        if next_title is not None:
            end = _find_heading_block(blocks, next_title, start)
        if end is None:
            # An unlocated sibling heading leaves that sibling empty rather than duplicated.
            end = len(blocks)
        self._claimed[index] = max(claimed, end)
        return blocks[start:end]


class _FontScan:
    """Sections from the text alone: a line set larger than the body is a heading."""

    def __init__(self, doc, body_size: float, compounds: Compounds) -> None:
        self._doc = doc
        self._compounds = compounds
        self._threshold = body_size * _HEADING_SCALE
        line_sizes = {
            max(span["size"] for span in spans)
            for page in doc
            for block in _text_blocks(page)
            for spans in _block_lines(block)
        }
        heading_sizes = sorted((s for s in line_sizes if s >= self._threshold), reverse=True)
        # The largest size is level 1 and every other heading size level 2.
        self._h1_min = heading_sizes[0] if heading_sizes else self._threshold
        logger.info(
            "PDF fallback scan: body_avg=%.1f threshold=%.1f h1_min=%.1f distinct_heading_sizes=%s",
            body_size,
            self._threshold,
            self._h1_min,
            heading_sizes[:10],
        )
        self.sections: list[Section] = []
        self.raw_parts: list[str] = []
        self.found_heading = False
        self._open("Introduction", 1, 1)
        self._scan()

    def _open(self, heading: str, level: int, page: int) -> None:
        self._heading, self._level, self._page_start = heading, level, page
        self._texts: list[str] = []
        # One entry per later page, even a blank one, so counting entries gives the page.
        self._page_marks: list[int] = []

    def _close(self, next_page: int) -> None:
        text, page_breaks = _joined_section(
            self._texts, "\n", _line_start_offsets(self._texts), self._page_marks
        )
        if text:
            self.sections.append(
                Section(
                    heading=_norm_ws(self._heading),
                    level=self._level,
                    text=text,
                    page_start=self._page_start,
                    page_end=next_page - 1,
                    page_breaks=page_breaks,
                )
            )

    def _scan(self) -> None:
        running = pdf_furniture.running_signatures(self._doc)
        # A broken word continues across blocks and pages (see join_block_breaks), never a heading.
        continues = False
        for page_number, page in enumerate(self._doc, 1):
            if page_number > self._page_start:
                self._page_marks.append(len(self._texts))
            page_height = float(page.rect.height) or 1.0
            for block in _text_blocks(page):
                if _is_running_furniture(block, page_height, running, self._threshold):
                    continue
                for spans in _block_lines(block):
                    line = _join_spans(spans).strip()
                    if line:
                        continues = self._add_line(line, spans, page_number, continues)
        self._close(len(self._doc) + 1)

    def _add_line(self, line: str, spans: list[dict], page: int, continues: bool) -> bool:
        """Whether the next line may finish a word this one broke."""
        size = max(span["size"] for span in spans)
        if size >= self._threshold and len(line) < _MAX_HEADING_CHARS and not _is_folio(line):
            self._close(page)
            self._open(line, 1 if size >= self._h1_min else 2, page)
            self.found_heading = True
            return False
        _append_body_line(self._texts, self.raw_parts, line, continues, self._compounds)
        return True


def parse_pdf(file_path: Path, book_parser: BookParser) -> ParsedDocument:
    """Sections from the PDF's own bookmarks, else its font sizes, else *book_parser*'s regexes."""
    # fitz can hang, not raise, on garbage bytes.
    with file_path.open("rb") as f:
        if not f.read(5).startswith(b"%PDF-"):
            raise ValueError(f"Not a valid PDF (missing %PDF- header): {file_path.name}")

    doc = fitz.open(str(file_path))
    total_pages = len(doc)
    page_labels = _printed_page_labels(doc) or _printed_numbers_from_text(doc)
    body_size = _mean_font_size(doc)
    # Joined inside a block, before any page-break offset is measured from its length.
    compounds = pdf_hyphens.printed_compounds(doc)

    def document(sections: list[Section], raw_text: str) -> ParsedDocument:
        return ParsedDocument(
            title=file_path.stem,
            format="pdf",
            pages=total_pages,
            word_count=len(raw_text.split()),
            sections=sections,
            raw_text=raw_text,
            page_labels=page_labels,
        )

    toc = doc.get_toc()  # [[level, title, page (1-based)], ...]
    if toc:
        # Entries at debug only: a manual has a thousand of them.
        logger.info("PDF TOC: %d entries", len(toc))
        logger.debug("PDF TOC entries: %s", toc)
        sections = _BookmarkSections(doc, toc, body_size, compounds).sections()
        return document(sections, "\n".join(s.text for s in sections))

    scan = _FontScan(doc, body_size, compounds)
    sections = scan.sections
    raw_text = "\n".join(scan.raw_parts)
    if not scan.found_heading and len(sections) == 1 and sections[0].page_breaks:
        sections = _pages_as_sections(sections[0])
    if _sections_plausible(sections):
        return document(sections, raw_text)

    # A flat-font PDF: the chapter regexes, unless what they find reads like prose fragments.
    doc.close()
    book = book_parser.parse(file_path, "pdf")
    if book is not None and _sections_plausible(book.sections):
        return book
    if not sections:
        sections = [
            Section(
                heading="Introduction", level=1, text=raw_text, page_start=1, page_end=total_pages
            )
        ]
    return document(sections, raw_text)
