"""
universal_parser.py
===================
Generic, signature-driven parser for books, tech papers, scripts, and chats.
Discovers document structure by identifying repeating, monotonic sequences.
Optimised for low-resource environments (laptops).
"""

from __future__ import annotations

import logging
import re
from bisect import bisect_right
from dataclasses import dataclass, replace
from itertools import pairwise
from pathlib import Path

from markdown_it import MarkdownIt

from app.services.epub_html import _epub_html_to_markdown
from app.services.source_bundle import parse_bundle
from app.services.source_text import (
    GUTENBERG_END,
    GUTENBERG_START,
    fenced_spans,
    is_speaker_label,
    read_source_text,
)
from app.services.source_text import is_nav_line as _is_nav_line
from app.types import ParsedDocument, Section

logger = logging.getLogger(__name__)

# Headers that often look like chat names but are just document metadata
_METADATA_HEADERS = {
    "title",
    "author",
    "release date",
    "language",
    "credits",
    "produced by",
    "updated",
    "character",
    "scene",
    "location",
    "time",
    "date",
    "table of contents",
}

# Regex for chat_standard false positives: academic paper labels like
# "Figure 1", "Table 2", "Encoder", "Decoder", "Algorithm 1", etc.
_RE_NON_SPEAKER = re.compile(
    r"^(?:figure|table|fig|tab|algorithm|equation|listing|"
    r"encoder|decoder|appendix|lemma|theorem|corollary|proof|"
    r"definition|proposition|example|remark|note|step)\b",
    re.IGNORECASE,
)


# Authored markdown headings that make a document structured rather than
# incidentally heading-bearing. Below this a chat signature may still win.
#
# Bracketing cases: a transcript exported to markdown carries a title and
# perhaps a date, and must still segment as a transcript; an article divides its
# body and must segment on those divisions. The article that forced this had 21
# headings against 57 lines reading "Perplexity: 30" -- the captions of its
# interactive figures, which have the shape of dialogue and none of the meaning.
_MIN_AUTHORED_HEADINGS = 3

_MARKDOWN_FORMATS = frozenset({"md", "markdown"})


# A heading labels a section; it is not a sentence. Terminal punctuation alone
# does not separate the two, so length carries the decision. The word bound
# applies only to candidates that end like a sentence.
_MARKER_MAX_CHARS = 90
_MARKER_MAX_SENTENCE_WORDS = 4

# Markdown images and link targets, read past when judging whether text is prose.
_MD_IMAGE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
_MD_LINK = re.compile(r"\[([^\]]*)\]\([^)]*\)")
# A YAML block opening the file. CommonMark reads its closing `---` as an underlined heading.
_FRONT_MATTER = re.compile(r"\A---[ \t]*\r?\n(?P<block>.*?)^---[ \t]*\r?(?:\n|\Z)", re.M | re.S)
# A key, an indented continuation, a list item, a comment or a blank line. A thematic break
# followed by a paragraph opening "Note: ..." is not front matter: its paragraphs fail this.
_YAML_LINE = re.compile(r"[\w-]+:(?:[ \t].*)?|[ \t]+\S.*|-(?:[ \t].*)?|#.*|[ \t]*")
_YAML_KEY = re.compile(r"[\w-]+:(?:[ \t].*)?")


def strip_front_matter(text: str) -> str:
    """The text without a leading YAML block, when every line of the block reads as YAML."""
    m = _FRONT_MATTER.match(text)
    if m is None:
        return text
    lines = m.group("block").splitlines()
    if not lines or not _YAML_KEY.fullmatch(lines[0]):
        return text
    if not all(_YAML_LINE.fullmatch(line) for line in lines):
        return text
    return text[m.end() :]


# A numbered run is a poem's stanzas or a list inside one piece, not chapters, when every
# marker but the last is this close to the next and the run covers this little of the text.
# Usher's six stanzas sit 230-260 characters apart in 4% of the story (#357); the closest real
# chapters measured are The Time Machine's, 2,672 apart. A book of short numbered poems covers
# all of its text, so it keeps them.
_STANZA_SPAN_MAX = 1000
_STANZA_RUN_SHARE = 0.1


def is_stanza_run(text: str, matches: list[re.Match[str]]) -> bool:
    starts = [m.start() for m in matches]
    close = all(b - a < _STANZA_SPAN_MAX for a, b in pairwise(starts))
    return close and (starts[-1] - starts[0]) < len(text) * _STANZA_RUN_SHARE


def _outside_fences(text: str, matches: list[re.Match[str]]) -> list[re.Match[str]]:
    # A fenced block's lines are code: "# load the data" in Python reads as a heading otherwise.
    spans = fenced_spans(text)
    starts = [start for start, _ in spans]
    outside = []
    for m in matches:
        k = bisect_right(starts, m.start()) - 1
        if k < 0 or m.start() >= spans[k][1]:
            outside.append(m)
    return outside


def _drop_bodyless(sections: list[Section]) -> list[Section]:
    """Drop sections that carry a heading and no text.

    A contents page matches the same signature as the chapter openings, so each
    chapter is found twice, once with nothing under it. A heading that opens a
    deeper section with text is a title over it, not a contents entry, and stays:
    Sherlock's "I. A SCANDAL IN BOHEMIA" over its parts, Gulliver's "PART I" over
    its chapters (#334). Keeps everything when the filter would empty the document.
    """
    kept = [
        s
        for s, after in zip(sections, [*sections[1:], None], strict=True)
        if s.text.strip() or (after is not None and after.level > s.level and after.text.strip())
    ]
    return kept or sections


def _is_marker(candidate: str, *, authored: bool = False) -> bool:
    """Whether a matched line is a section label rather than a line of prose.

    `authored` means the source marked it as a heading itself, as markdown `##`
    does. Then the only question left is whether a serializer promoted a
    paragraph into a heading, which length already answers -- an authored
    heading is free to end in a full stop, and one that reads
    "4. Random noise doesn't always look random." was losing its title to the
    sentence rule.
    """
    text = candidate.strip()
    if not text or len(text) > _MARKER_MAX_CHARS:
        return False
    if authored:
        return True
    return not (text[-1] in ".?!" and len(text.split()) > _MARKER_MAX_SENTENCE_WORDS)


def _preamble_is_content(preamble: str) -> bool:
    """Whether text above the first heading is prose or a diagram, not a title line or nav bar."""
    visible = _MD_IMAGE.sub("", _MD_LINK.sub(r"\1", preamble))
    # Only a closed fence: a title underlined with ~~~~ is not a code block.
    return bool(fenced_spans(preamble, closed_only=True)) or any(
        line.strip() and not _is_marker(line) for line in visible.splitlines()
    )


def markdown_sections(text: str) -> list[Section]:
    """Split Markdown on its headings, each body the source lines as written.

    A body rebuilt from parsed inline text loses what is not inline: fenced code, Mermaid
    diagrams, list markers and table rules (I-90). Text above the first heading carries no
    heading (I-30). Reads underlined headings too, which the `markdown_header` signature does not.
    """
    text = strip_front_matter(text.replace("\r\n", "\n"))
    lines = text.split("\n")
    starts = [(0, 0, "", 1)]  # (heading line, body line, heading, level)
    tokens = MarkdownIt().parse(text)
    for opening, inline in pairwise(tokens):
        if opening.type == "heading_open" and opening.level == 0 and opening.map:
            starts.append((*opening.map, inline.content, int(opening.tag[1])))
    ends = [start[0] for start in starts[1:]] + [len(lines)]
    sections = [
        Section(
            heading=heading,
            level=level,
            text="\n".join(lines[body:end]).strip("\n"),
            page_start=0,
            page_end=0,
        )
        for (_, body, heading, level), end in zip(starts, ends, strict=True)
    ]
    if len(sections) > 1 and not _preamble_is_content(sections[0].text):
        sections = sections[1:]
    return _drop_bodyless(sections)


@dataclass
class Signature:
    id: str
    pattern: re.Pattern[str]
    doc_type: str  # 'book', 'paper', 'script', 'chat'
    score: float = 0.0
    matches: list[re.Match[str]] = None

    def __post_init__(self):
        if self.matches is None:
            self.matches = []


def read_document_text(file_path: Path) -> str:
    """Text of a source document, read the way ingestion reads it.

    Dispatches on suffix so a caller needs no knowledge that a PDF is extracted
    while a text file is decoded and stripped of scrape furniture. Anything
    sampling a document to reason about what ingestion will produce -- the eval
    golden generator above all -- must come through here: reading a PDF as bytes
    yields `%PDF-1.5 /FlateDecode`, and a golden generated from that asks
    questions about the container.
    """
    if file_path.is_dir():  # a stored source bundle
        return parse_bundle(file_path).raw_text
    suffix = file_path.suffix.lower()
    if suffix == ".pdf":
        return UniversalParser._read_pdf_text(file_path)
    if suffix == ".epub":
        return _read_epub_text(file_path)
    if suffix == ".docx":
        return _read_docx_text(file_path)
    return read_source_text(file_path).replace("\r\n", "\n")


def _read_epub_text(file_path: Path) -> str:
    """EPUB reading text, extracted the way `_parse_epub` extracts it.

    An EPUB is a zip, so byte decoding returns `PK\x03\x04 ... mimetype
    application/epub+zip` -- the same failure the PDF branch exists to prevent,
    and with the same consequence: a golden generated from it asks about the
    container, and an integrity check reports every hint unresolved.
    """
    import ebooklib  # noqa: PLC0415
    from ebooklib import epub  # noqa: PLC0415

    book = epub.read_epub(str(file_path), options={"ignore_ncx": True})
    parts: list[str] = []
    for item in book.get_items_of_type(ebooklib.ITEM_DOCUMENT):
        # Navigation documents are structure, not reading text; ingestion skips
        # them, so counting them here would report loss that did not happen.
        if any(k in item.get_name().lower() for k in ("nav", "toc", "ncx")):
            continue
        text = _epub_html_to_markdown(item.get_content().decode("utf-8", errors="replace"))
        if text.strip():
            parts.append(text)
    return "\n\n".join(parts)


def _read_docx_text(file_path: Path) -> str:
    """DOCX reading text. Also a zip, and so also unreadable as bytes."""
    from docx import Document as DocxDocument  # noqa: PLC0415

    document = DocxDocument(str(file_path))
    return "\n\n".join(p.text for p in document.paragraphs if p.text.strip())


class UniversalParser:
    """
    Universal parser that discovers structural 'signatures' in any document.
    """

    def __init__(self):
        # Universal Candidate Signatures
        self.candidates = [
            # 1. Tech/Academic: 1.1, 1.2.3, 2.1
            Signature(
                "num_hierarchical",
                re.compile(r"^[ \t]*(\d+\.\d+(?:\.\d+)?)[ \t]+([A-Z\d].*)$", re.M),
                "paper",
            ),
            # 2. Simple List/Section: 1. Introduction, 2. Methods
            Signature(
                "num_simple",
                re.compile(r"^[ \t]*(\d+)\.[ \t]+([A-Z].*)$", re.M),
                "paper",
            ),
            # 3. Explicit Book: CHAPTER I, Chapter - 1, CHAP: IV, CHAPTER FIRST
            Signature(
                "book_explicit",
                re.compile(
                    r"^[ \t]*(?:CHAPTER|CHAP\.?|SECTION|BOOK)\s*[:\-]?\s*"
                    r"([IVXLCDM]+|\d+|ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|TEN|"
                    r"FIRST|SECOND|THIRD|FOURTH|FIFTH|SIXTH|SEVENTH|EIGHTH|NINTH|TENTH)"
                    r"\b.*$",
                    re.M | re.I,
                ),
                "book",
            ),
            # 4. Traditional Roman: I., II., III. (Left-aligned)
            Signature(
                "book_roman_dotted",
                re.compile(r"^[ \t]*([IVXLCDM]+\.)\s*$", re.M),
                "book",
            ),
            # 5. Centered Roman (Gatsby style): "    I", "    IX"
            # Require at least 2 spaces to be considered 'centered'
            Signature(
                "book_roman_centered",
                re.compile(r"^[ \t]{2,}([IVXLCDM]+)[ \t]*$", re.M | re.I),
                "book",
            ),
            # 6. Movie Scripts: INT. KITCHEN, EXT. PORCH
            Signature(
                "script_scene",
                re.compile(r"^[ \t]*(?:INT\.|EXT\.|INT/EXT\.?)\s+[A-Z].*$", re.M),
                "script",
            ),
            # 7. Conversations: Name: Speaker
            Signature(
                "chat_standard",
                re.compile(r"^[ \t]*([A-Z][\w\s]{1,20}):\s+(.*)$", re.M),
                "chat",
            ),
            # 8. Tech Paper Headers: Abstract, References, Introduction
            Signature(
                "paper_headers",
                re.compile(
                    r"^[ \t]*(?:Abstract|Introduction|Methods|Results|Discussion|"
                    r"Conclusion|References)\s*$",
                    re.M | re.I,
                ),
                "paper",
            ),
            # 9. Markdown: # Header, ## Header
            Signature(
                "markdown_header",
                re.compile(r"^#{1,6}\s+(.+)$", re.M),
                "paper",  # Use 'paper' doc_type as a generic structure
            ),
        ]
        # "1. Like this" is a list item in Markdown, never a section title.
        self.markdown_candidates = [s for s in self.candidates if s.id != "num_simple"]

    def parse(self, file_path: Path, fmt: str = "txt") -> ParsedDocument | None:
        try:
            raw_text = self._read_text(file_path)
            if not raw_text:
                return None

            # 0. Strip boilerplate (Gutenberg, etc.) for better discovery
            clean_text, start_offset, end_offset = self._strip_boilerplate(raw_text)
            if fmt == "md":
                clean_text = strip_front_matter(clean_text)

            # 1. Discovery Phase: Find the 'beat' of the document
            best_sig = self._discover_signature(clean_text, fmt)

            # Minimum score threshold to prevent accidental segmentation
            # Lowered for short test files, but still robust for books
            if not best_sig or best_sig.score < 0.3:
                logger.debug(
                    "UniversalParser: No signature for %s (best=%.2f)",
                    file_path,
                    best_sig.score if best_sig else 0.0,
                )
                return None

            logger.info(
                "UniversalParser: detected %s (%s, score=%.2f, matches=%d)",
                best_sig.doc_type,
                best_sig.id,
                best_sig.score,
                len(best_sig.matches),
            )

            # 2. Segmentation Phase: split the text using the discovered signature
            sections = self._segment(clean_text, best_sig)

            if not sections:
                return None

            return ParsedDocument(
                title=file_path.stem.replace("_", " ").title(),
                format=fmt,
                pages=0,
                word_count=len(clean_text.split()),
                sections=sections,
                raw_text=clean_text,
                structure_type=best_sig.doc_type,
            )
        except Exception:
            logger.exception("UniversalParser failed for %s", file_path)
            return None

    def _read_text(self, file_path: Path) -> str:
        return read_document_text(file_path)

    @staticmethod
    def _read_pdf_text(file_path: Path) -> str:
        """Extract text from PDF using PyMuPDF instead of raw byte reading."""
        import fitz  # noqa: PLC0415

        doc = fitz.open(str(file_path))
        return "\n".join(page.get_text() for page in doc)

    def _strip_boilerplate(self, text: str) -> tuple[str, int, int]:
        """Returns (clean_text, start_offset, end_offset)."""
        start_offset = 0
        end_offset = len(text)

        m_start = GUTENBERG_START.search(text)
        if m_start:
            start_offset = m_start.end()

        m_end = GUTENBERG_END.search(text)
        if m_end:
            end_offset = m_end.start()

        return text[start_offset:end_offset], start_offset, end_offset

    def _authored_signature(self, text: str) -> Signature | None:
        header = next(s for s in self.candidates if s.id == "markdown_header")
        matches = _outside_fences(text, list(header.pattern.finditer(text)))
        if len(matches) < _MIN_AUTHORED_HEADINGS:
            return None
        return replace(header, score=len(matches) / 5.0, matches=matches)

    def _discover_signature(self, text: str, fmt: str = "txt") -> Signature | None:
        """Adaptive discovery: probes first 50k, falls back to full text if weak.

        Markdown states its own structure, so its headings are read from the whole text
        before anything is inferred, and win however often another pattern matches (I-90).
        """
        candidates = self.candidates
        if fmt.lower() in _MARKDOWN_FORMATS:
            if authored := self._authored_signature(text):
                return authored
            candidates = self.markdown_candidates

        # Skip the very beginning which might have TOC
        probe_start = 0
        if len(text) > 15000:
            probe_start = 5000

        probe_len = 60000
        probe_text = text[probe_start : probe_start + probe_len]

        best = self._probe(probe_text, candidates)
        # If we have a very strong hit in the probe window, use it.
        # Strong hit = monotonic sequence or many markers.
        if best and best.score >= 2.0:
            return best

        # Otherwise scan the whole doc to be sure
        full_best = self._probe(text, candidates)
        return full_best if not best or (full_best and full_best.score > best.score) else best

    def _probe(self, probe_text: str, candidates: list[Signature]) -> Signature | None:
        """Statistical analysis of candidate patterns in a text block."""
        scored_sigs = []

        for sig in candidates:
            matches = list(sig.pattern.finditer(probe_text))
            if sig.id == "markdown_header":
                matches = _outside_fences(probe_text, matches)
            if not matches:
                continue

            # Filter out matches that look like metadata
            valid_matches = []
            for m in matches:
                # If it's a "Name: ..." pattern, check if "Name" is a metadata header
                # or an academic paper label (Figure, Table, Encoder, etc.)
                if sig.id == "chat_standard":
                    name = m.group(1).strip()
                    if name.lower() in _METADATA_HEADERS:
                        continue
                    if _RE_NON_SPEAKER.match(name):
                        continue
                valid_matches.append(m)

            if not valid_matches:
                continue
            if sig.id.startswith("book_roman") and is_stanza_run(probe_text, valid_matches):
                continue

            # Base Score: match frequency (normalized: 5 matches = 1.0 base score)
            score = len(valid_matches) / 5.0

            # Refinement: Regularity of spacing between markers
            if len(valid_matches) > 2:
                intervals = [
                    valid_matches[i].start() - valid_matches[i - 1].start()
                    for i in range(1, len(valid_matches))
                ]
                avg_interval = sum(intervals) / len(intervals)
                if avg_interval > 0:
                    variance = sum((x - avg_interval) ** 2 for x in intervals) / len(intervals)
                    std_dev_rel = (variance**0.5) / avg_interval

                    if std_dev_rel < 0.2:  # Extremely regular
                        score *= 2.0
                    elif std_dev_rel < 0.4:  # Very regular
                        score *= 1.5
                    elif std_dev_rel > 1.2:  # Irregular
                        score *= 0.5

            # Special Case: Numbering monotonicity (does 1 follow 2?)
            if sig.id.startswith("num_") or sig.id.startswith("book_roman"):
                if self._is_monotonic(valid_matches):
                    score *= 2.5  # Heavy boost for monotonicity
                else:
                    score *= 0.2  # Penalize if it looks like numbers but doesn't count

            # Special Case: Chat (typically high frequency)
            if sig.doc_type == "chat":
                if len(valid_matches) > 15:
                    score *= 1.5
                elif len(valid_matches) < 6:
                    score *= 0.1

            # Special Case: Script Scene Headers
            if sig.id == "script_scene":
                score *= 1.5

            new_sig = Signature(sig.id, sig.pattern, sig.doc_type, score, valid_matches)
            scored_sigs.append(new_sig)

        if not scored_sigs:
            return None

        # Explicit structure beats inferred structure. A markdown heading is
        # what the author wrote to divide the document; a "Name: value" line is
        # a guess from shape, and figure captions, settings tables and
        # glossaries all share that shape. Scoring alone cannot separate them --
        # the guess is often far more frequent than the headings it buries --
        # and losing this contest costs every heading in the document, because
        # a transcript is segmented by turn and carries no section titles.
        authored = next((s for s in scored_sigs if s.id == "markdown_header"), None)
        if authored and len(authored.matches) >= _MIN_AUTHORED_HEADINGS:
            scored_sigs = [s for s in scored_sigs if s.doc_type != "chat"]

        return max(scored_sigs, key=lambda s: s.score)

    def _is_monotonic(self, matches: list[re.Match[str]]) -> bool:
        """Check if numeric markers are increasing."""
        vals = []
        for m in matches:
            v_str = m.group(1).strip(".")
            # Case 1: Simple numbers (1, 1.1)
            if v_str.replace(".", "").isdigit():
                parts = v_str.split(".")
                try:
                    vals.append(int(parts[0]))
                except ValueError:
                    continue
            # Case 2: Roman numerals (I, II)
            elif re.match(r"^[IVXLCDM]+$", v_str, re.I):
                vals.append(self._roman_to_int(v_str))
            # Case 3: Ordinal words (ONE, TWO)
            elif v_str.upper() in _WORD_TO_INT:
                vals.append(_WORD_TO_INT[v_str.upper()])

        if len(vals) < 2:
            return False

        # Check for sequence breaks. Allow some noise (Gutenberg TOC often repeats numerals)
        # but the main body should be monotonic.
        increases = 0
        for i in range(1, len(vals)):
            if vals[i] > vals[i - 1]:
                increases += 1
            elif vals[i] == vals[i - 1]:
                # Equality might happen in TOCs, but we prefer strict increases
                pass

        return (increases / (len(vals) - 1)) > 0.7 if len(vals) > 1 else False

    def _roman_to_int(self, s: str) -> int:
        d = {"I": 1, "V": 5, "X": 10, "L": 50, "C": 100, "D": 500, "M": 1000}
        res, prev = 0, 0
        for c in reversed(s.upper()):
            curr = d.get(c, 0)
            if curr >= prev:
                res += curr
            else:
                res -= curr
            prev = curr
        return res

    def _segment(self, text: str, sig: Signature) -> list[Section]:
        """Split the text into sections based on the winning signature."""
        sections = []
        # Re-run finditer on the FULL clean text to get all matches
        matches = list(sig.pattern.finditer(text))
        if sig.id == "markdown_header":
            matches = _outside_fences(text, matches)

        # Re-filter matches if it's chat to avoid metadata
        if sig.id == "chat_standard":
            matches = [m for m in matches if m.group(1).lower().strip() not in _METADATA_HEADERS]

        if not matches:
            return []

        # Text before the first heading is a web article's lede, and it was dropped (#97).
        # Only prose is kept: a title line or a scraped nav bar is furniture. No heading (I-30).
        # The same before a chat's first turn: an essay whose examples read as "Name: ..."
        # lines scores as a chat, and lost everything above its first example.
        preamble = text[: matches[0].start()].strip()
        if _preamble_is_content(preamble):
            sections.append(Section(heading="", level=1, text=preamble, page_start=0, page_end=0))

        # Always group: the generic loop treats a matched line as a heading,
        # and for a transcript that line is the utterance. Turn count is not a
        # reason to fall back into it.
        if sig.doc_type == "chat":
            return sections + self._segment_chat_grouped(text, matches)

        for i, m in enumerate(matches):
            is_markdown = sig.id == "markdown_header"
            heading = m.group(1).strip() if is_markdown else m.group(0).strip()
            # A match that swallowed prose is content, not a label; the section
            # then carries no heading rather than an invented one (I-30).
            if _is_marker(heading, authored=is_markdown):
                start_pos = m.end()
            else:
                heading = ""
                start_pos = m.start()
            end_pos = matches[i + 1].start() if i + 1 < len(matches) else len(text)
            body_chunk = text[start_pos:end_pos]

            # Adaptive Subtitle Detection (Gatsby/Classics)
            if sig.doc_type == "book":
                lines = body_chunk.strip("\n").splitlines()
                subtitle = ""
                body_start_line = 0
                for li, line in enumerate(lines):
                    stripped = line.strip()
                    if stripped and _is_nav_line(stripped):
                        break
                    if stripped:
                        # subtitle: short, no end period, not another heading
                        # and check for Title Case or ALL CAPS (subtitles are rarely sentence-case)
                        words = stripped.split()
                        skip_words = {
                            "a",
                            "an",
                            "the",
                            "and",
                            "but",
                            "or",
                            "for",
                            "in",
                            "on",
                            "at",
                            "to",
                            "by",
                        }
                        is_title_case = all(
                            w[0].isupper() or w.lower() in skip_words for w in words if w
                        )

                        following = lines[li + 1] if li + 1 < len(lines) else ""
                        if (
                            len(stripped) < 80
                            and stripped[-1] not in "."
                            and not is_speaker_label(stripped, following)
                            and not sig.pattern.match(line)
                            and len(words) <= 12
                            and (is_title_case or stripped.isupper())
                        ):
                            subtitle = stripped
                            body_start_line = li + 1
                        break
                if subtitle:
                    heading = f"{heading} — {subtitle}" if heading else subtitle
                body = "\n".join(lines[body_start_line:]).strip()
            else:
                body = body_chunk.strip()

            # Markdown states its own depth. Flattening every heading to level 1
            # makes a figure's inner label a peer of the chapter it sits in, so
            # the contents list reads as a run of unrelated sections.
            level = 1
            if is_markdown:
                raw = m.group(0)
                level = len(raw) - len(raw.lstrip("#")) or 1

            sections.append(
                Section(
                    heading=heading,
                    level=level,
                    text=body,
                    page_start=0,
                    page_end=0,
                )
            )

        return _drop_bodyless(sections)

    def _segment_chat_grouped(self, text: str, matches: list[re.Match[str]]) -> list[Section]:
        """Group turns into sections so each utterance stays in the body.

        The heading is left empty: a transcript has no authored section titles,
        and the reader draws none for an unlabelled section (I-30).
        """
        sections = []
        chunk_size = 30
        for i in range(0, len(matches), chunk_size):
            m_start = matches[i]
            m_end_idx = min(i + chunk_size, len(matches))

            next_m = matches[m_end_idx] if m_end_idx < len(matches) else None
            end_pos = next_m.start() if next_m else len(text)

            body = text[m_start.start() : end_pos].strip()

            sections.append(Section(heading="", level=1, text=body, page_start=0, page_end=0))
        return sections


_WORD_TO_INT = {
    "ONE": 1,
    "TWO": 2,
    "THREE": 3,
    "FOUR": 4,
    "FIVE": 5,
    "SIX": 6,
    "SEVEN": 7,
    "EIGHT": 8,
    "NINE": 9,
    "TEN": 10,
    "FIRST": 1,
    "SECOND": 2,
    "THIRD": 3,
    "FOURTH": 4,
    "FIFTH": 5,
    "SIXTH": 6,
    "SEVENTH": 7,
    "EIGHTH": 8,
    "NINTH": 9,
    "TENTH": 10,
}
