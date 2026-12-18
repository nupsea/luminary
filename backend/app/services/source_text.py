"""Decode a text source and remove the page furniture a web scrape left in it.

Three parsers previously decoded text themselves — `parser._parse_txt`,
`BookParser.parse` and `UniversalParser._read_text` — each with its own chardet
call. Decoding is one job, so it lives here once and they call it.

**Why furniture removal belongs in ingestion.** A document captured by scraping a
site carries that site's navigation, footers and any error page the scrape walked
into, interleaved with the prose rather than bracketing it, because every page
contributes its own chrome. Luminary ingests web content as a first-class path
(`POST /documents/ingest-url`), so this reaches a real library, not just a test
corpus: nav lines become chunks, retrieval returns them, and entity extraction
turns the site's own name into a document tag.

**How it is detected.** Structurally, never by keyword — a keyword list only
recognises the sites someone already looked at. Furniture is text that repeats
verbatim: prose does not appear eight times in a document, and navigation does.
A run of consecutive lines that each recur is furniture, whatever it says, in
whatever language.

Measured over the 14 text corpora in DATA: 18.6% of the one scraped document
removed (403 lines of 2166), and **nothing at all from the other 13**, including
two verse texts and a legal corpus whose repetition would defeat a naive
frequency filter.

Consecutive is literal, and that is the limit of the detector: a blank line
between two furniture lines ends the run, so a scrape that double-spaces its
navigation is not collapsed. Relaxing it — blanks neutral, neither breaking a
run nor counting toward it — was measured and rejected: it deletes Hamlet's
repeated speaker exchanges, the Federalist Papers' per-paper bylines and Alice's
scene breaks. Those are content at that position which happens to recur, and no
frequency rule can tell them from a pager.

This matters for I-30. A scrape repeats a chapter heading as heading, breadcrumb
and body text, so the heading sits inside a furniture run, and a filter that
deletes runs outright removes an authored label entirely — measured on the
scraped corpus, deleting runs loses 8 of its 10 chapter headings, collapsing
them loses none.

The rule is a collapse, never a delete: a line is dropped only where the
document still holds it elsewhere. That makes losing content impossible by
construction rather than by threshold, at the cost of leaving one instance of
each furniture line behind.

One exception deletes: a page carrying the DocBook "Prev / Up / Next" footer has its
nav-only lines dropped, since a pager line is never an authored label (#240).
"""

from __future__ import annotations

import html
import logging
import re
from collections import Counter
from pathlib import Path

import chardet

logger = logging.getLogger(__name__)

# A long title wraps Gutenberg's marker over lines, but a marker is one paragraph:
# a blank line ends it, so a missing closing "***" cannot run on into the book.
_MARKER_REST = r"(?:[^*\n]|\n(?![ \t\r]*\n))*?\*{3}"
GUTENBERG_START = re.compile(
    r"\*{3}\s*START OF (?:THE |THIS )?PROJECT GUTENBERG" + _MARKER_REST, re.IGNORECASE
)
GUTENBERG_END = re.compile(
    r"\*{3}\s*END OF (?:THE |THIS )?PROJECT GUTENBERG" + _MARKER_REST, re.IGNORECASE
)


def gutenberg_body(text: str) -> str:
    """The text between Project Gutenberg's START and END lines; all of it when they are absent."""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    m_start = GUTENBERG_START.search(text)
    if m_start:
        text = text[m_start.end() :]
    m_end = GUTENBERG_END.search(text)
    if m_end:
        text = text[: m_end.start()]
    return text


# A line must recur at least this often to count as furniture at all.
_MIN_REPEATS = 3
# ...and that many must sit consecutively. One repeated line is a refrain; a
# block of them is a template.
_MIN_RUN = 3

# A scraped DocBook page's navigation: "Prev", "Up", "Next", "Home" alone, or
# naming the neighbouring page ("Prev Part I. Context"). Never a subtitle (#229).
_NAV_LINE = re.compile(
    r"(?:Prev|Next|Up|Home)|Prev\s.+|(?:Next|Up)\s+(?:Part|Chapter|Appendix)\s.+"
)
# The footer every DocBook page repeats. The collapse above keeps one copy of each nav
# line, so they are dropped outright, but only where this footer shows the pattern:
# a novel's lone "Next" line is prose (#240).
_NAV_FOOTER = ("Prev", "Up", "Next")
_MIN_NAV_FOOTERS = 2


def is_nav_line(line: str) -> bool:
    return _NAV_LINE.fullmatch(line) is not None


# A play or dialogue opens its chapter with the first speaker's name ("Arjuna.",
# "Dhritirashtra:") and the speech follows on the very next line. A subtitle that
# ends in a full stop ("Loomings.") is set apart by a blank line instead.
_SPEAKER_LABEL = re.compile(r"[A-Z][\w'-]*(?: [A-Z][\w'-]*){0,2}[.:](?:\[FN#\w+\])?")


def is_speaker_label(line: str, next_line: str) -> bool:
    return bool(next_line.strip()) and _SPEAKER_LABEL.fullmatch(line) is not None


# A Markdown code fence: ``` or ~~~, indented at most three spaces.
_MD_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$", re.M)


def fenced_spans(text: str, *, closed_only: bool = False) -> list[tuple[int, int]]:
    """[start, end) of each fenced code block, by CommonMark's rules.

    A fence closes on the same character, at least as long, with nothing after it; one never
    closed runs to the end of the text, or is left out when `closed_only`.
    """
    spans: list[tuple[int, int]] = []
    opened: re.Match[str] | None = None
    for m in _MD_FENCE.finditer(text):
        fence, rest = m.group(1), m.group(2)
        if opened is None:
            opened = m
        elif (
            fence[0] == opened.group(1)[0]
            and len(fence) >= len(opened.group(1))
            and not rest.strip()
        ):
            spans.append((opened.start(), m.end()))
            opened = None
    if opened is not None and not closed_only:
        spans.append((opened.start(), len(text)))
    return spans


def _fenced_lines(lines: list[str]) -> set[int]:
    """Indexes of the lines inside a closed fence. A stray fence protects nothing."""
    text = "\n".join(lines)
    fenced: set[int] = set()
    line = seen = 0
    for start, end in fenced_spans(text, closed_only=True):
        first = line + text.count("\n", seen, start)
        line, seen = first + text.count("\n", start, end), end
        fenced.update(range(first, line + 1))
    return fenced


def _has_page_nav(lines: list[str]) -> bool:
    stripped = [ln.strip() for ln in lines]
    footers = sum(
        tuple(stripped[i : i + 3]) == _NAV_FOOTER for i in range(len(stripped) - 2)
    )
    return footers >= _MIN_NAV_FOOTERS


def _recurring_lines(lines: list[str]) -> list[bool]:
    """Whether each line repeats often enough, and sits where, page furniture would."""
    # An indented line is never furniture. Scrape chrome arrives flush-left --
    # 0 of 516 recurring lines in the corpus this was written for carry any
    # indentation -- while repeated *content* is usually indented: a three-line
    # `try/except` idiom shared by three functions repeats at exactly the
    # threshold, and collapsing it deleted the bodies of the second and third
    # functions outright. Frequency cannot tell the two apart; the left margin
    # can, and it does so without a number to tune.
    freq = Counter(line.strip() for line in lines if line.strip())
    # Nor is a fenced line: diagrams and listings repeat their own lines, and each needs all of
    # them (I-90).
    fenced = _fenced_lines(lines)
    return [
        bool(ln.strip())
        and k not in fenced
        and ln == ln.lstrip()
        and freq[ln.strip()] >= _MIN_REPEATS
        for k, ln in enumerate(lines)
    ]


def _collapse_repeated_furniture(lines: list[str]) -> list[str]:
    """Collapse runs of recurring lines to a single instance of each line.

    Collapse, not delete: a line is removed only where the document still holds
    it somewhere else. Nothing distinct is ever lost, so an authored label that
    a scrape happened to bury inside its navigation survives (I-30) without the
    function needing to tell a heading from a pager. Trying to make that
    distinction is what a frequency threshold does, and it is guesswork -- it
    silently deletes any label that recurs more often than the furniture does.

    The residue is one instance of each furniture line: 403 lines removed on the
    scraped corpus, 61 left standing.

    "Nothing distinct is ever lost" holds at document scale and not at position
    scale: the surviving instance is wherever it first appeared, so a block that
    legitimately recurs is gone from every later place it belonged. That is why
    `_MIN_REPEATS` is set from the measured gap between chrome and content
    rather than at the smallest number that works.
    """
    recurring = _recurring_lines(lines)
    in_run = [False] * len(lines)
    i = 0
    while i < len(lines):
        if not recurring[i]:
            i += 1
            continue
        j = i
        while j < len(lines) and recurring[j]:
            j += 1
        if j - i >= _MIN_RUN:
            for k in range(i, j):
                in_run[k] = True
        i = j

    if not any(in_run):
        return lines

    # Everything outside a run stays, and each distinct line inside one keeps
    # its first occurrence.
    seen = {ln.strip() for k, ln in enumerate(lines) if not in_run[k] and ln.strip()}
    kept: list[str] = []
    for k, line in enumerate(lines):
        if not in_run[k]:
            kept.append(line)
            continue
        text = line.strip()
        if text and text not in seen:
            seen.add(text)
            kept.append(line)
    return kept


def normalise(text: str) -> str:
    """Unescape HTML entities and drop scrape furniture. Pure, not idempotent.

    `&nbsp;` unescapes to U+00A0, so unescaping alone trades one artifact for
    another: a non-breaking space splits phrases for anything matching on
    whitespace, including the eval's own hint matching.

    One pass, deliberately. Removing a run makes lines that were separated
    adjacent, so a second pass finds new runs and keeps nibbling — 403 lines on
    the first pass over the scraped corpus, then one per pass indefinitely. Every
    caller normalises the original file, so chasing a fixed point would only cost
    content.
    """
    unescaped = html.unescape(text).replace("\xa0", " ")
    lines = unescaped.splitlines()
    kept = _collapse_repeated_furniture(lines)
    if _has_page_nav(lines):
        kept = [ln for ln in kept if not is_nav_line(ln.strip())]
    if len(kept) != len(lines):
        logger.info(
            "source_text: removed %d furniture lines of %d", len(lines) - len(kept), len(lines)
        )
    return "\n".join(kept)


def decode(raw_bytes: bytes) -> str:
    """Bytes to text. Never raises on a bad byte.

    Valid UTF-8 is UTF-8; the encoding is guessed only for bytes that are not (I-68).
    """
    try:
        return raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        pass
    # Not charset-normalizer: it decoded 18 of 42 cp1252 sources correctly, chardet 42.
    encoding = chardet.detect(raw_bytes).get("encoding") or "utf-8"
    return raw_bytes.decode(encoding, errors="replace")


def read_source_text(file_path: Path) -> str:
    """Read a text source, decoded and normalised. The one way to read one."""
    return normalise(decode(Path(file_path).read_bytes()))


__all__ = ["decode", "fenced_spans", "is_nav_line", "normalise", "read_source_text"]
