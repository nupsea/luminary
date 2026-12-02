"""What a quiz question may be written from: a passage worth testing and the sentence it tests.

Code picks the sentence and the model only phrases a question about it, as for unit-first cards:
a model asked to choose what is worth testing wrote about licences and tables of contents (#191).
Pure module: no I/O, no LLM calls.
"""

from __future__ import annotations

import re
from collections.abc import Iterator, Sequence

from app.services.flashcard_units import _LEADING_LABEL, _learnable_words, split_units

# Chunks repeat the tail of the one before (the chunker's overlap). Shorter shared runs are
# ordinary repetition, not overlap.
_MIN_OVERLAP_CHARS = 20
_MAX_OVERLAP_CHARS = 1200

# A contents page: most lines are headings ("CHAPTER 73. Stubb and Flask kill a Right Whale;").
_HEADING_LINE = re.compile(
    r"^\s*(?:chapter|part|book|section|appendix|act|scene)\b[\s\dIVXLC.:-]*", re.IGNORECASE
)
_CONTENTS_SHARE = 0.4
# A quotation collection: each excerpt ends with its attribution ("— Paradise Lost .").
_ATTRIBUTION = re.compile(r"(?:^\s*|[”\"]\s*)[—–]{1,2}\s*[\"“]?[A-Z]", re.MULTILINE)
_MAX_ATTRIBUTIONS = 2
# Distribution terms, licences and colophons: about the file, not of the work.
_LICENCE = re.compile(
    r"Project Gutenberg|\bthis e-?book\b|all rights reserved|terms of (?:use|the licen[cs]e)",
    re.IGNORECASE,
)
# A reference list: numbered entries ("[17] Charles W. Bachman: ...") or catalogue numbers.
_REFERENCE = re.compile(r"^\s*\[\d+\]\s+\S|\bISBN\b", re.MULTILINE)
_MAX_REFERENCES = 1

# A key sentence carries one testable claim. Under ten words it is a label or a fragment
# ("Example 2-1."); over sixty it is several claims, and a question about it tests one at random.
_MIN_KEY_WORDS = 10
_MAX_KEY_WORDS = 60


def join_chunks(texts: Sequence[str]) -> str:
    """Chunk texts in reading order, section labels cut and each chunk's repeat of the one
    before it dropped, so the model never reads a sentence twice."""
    joined = ""
    for raw in texts:
        text = _LEADING_LABEL.sub("", raw, count=1)
        if joined:
            text = text[_overlap(joined, text) :]
            joined += "\n\n" + text.lstrip()
        else:
            joined = text
    return joined


def _overlap(before: str, after: str) -> int:
    longest = min(len(before), len(after), _MAX_OVERLAP_CHARS)
    for size in range(longest, _MIN_OVERLAP_CHARS - 1, -1):
        if before.endswith(after[:size]):
            return size
    return 0


def unfit_reason(passage: str) -> str | None:
    """Why *passage* is not material for a question, or None when it is."""
    lines = [line for line in passage.splitlines() if line.strip()]
    if not lines:
        return "empty"
    if sum(bool(_HEADING_LINE.match(line)) for line in lines) >= _CONTENTS_SHARE * len(lines):
        return "contents"
    if len(_ATTRIBUTION.findall(passage)) > _MAX_ATTRIBUTIONS:
        return "quotations"
    if _LICENCE.search(passage):
        return "licence"
    if len(_REFERENCE.findall(passage)) > _MAX_REFERENCES:
        return "references"
    return None


# A passage opens wherever its first chunk does, often mid-sentence; a fragment states half a claim.
# A question states no fact to test, and a numbered note ("2. In order that ... it is proposed to
# publish them four times a week") is about the work, not of it: chosen twice by length.
_OPENER = re.compile(r"^[\s\u2022*(\"\u201c\u2018-]*[A-Z]")
_CLOSER = re.compile(r"[.!][\"\u201d\u2019)\]]*\s*$")


def _whole(unit: str) -> bool:
    return bool(_OPENER.match(unit) and _CLOSER.search(unit))


# A sentence about the work itself, its parts or its plan, tests no idea of the material.
_SELF_REFERENCE = re.compile(
    r"\b(?:this|the\s+(?:next|previous|following|last)|a\s+former|an\s+earlier|a\s+later)\s+"
    r"(?:chapter|book|paper|section|part|volume|essay)\b"
    r"|\bwe\s+(?:will|shall|had\s+occasion|have\s+(?:seen|discussed))\b",
    re.I,
)


def key_candidates(passage: str) -> list[str]:
    """Whole sentences of *passage* a question may test, longest learnable first (#191: length
    after furniture is cut was the whole salience signal)."""
    units = [
        u
        for u in split_units(passage)
        if _MIN_KEY_WORDS <= len(u.split()) <= _MAX_KEY_WORDS
        and _whole(u)
        and not _SELF_REFERENCE.search(u)
    ]
    return sorted((u for u in units if _learnable_words(u) > 0), key=lambda u: -_learnable_words(u))


# Candidates far from the section's summary are asides ("the idolatrous dotings of the old Egyptians
# upon broiled ibis", 0.18 below the best); one 0.12 below gave a good question (Connecticut and
# Pennsylvania). Provisional: one case brackets each side.
CENTRAL_MARGIN = 0.15
CANDIDATES = 8


def pick_keys(
    passage: str, count: int, skip: set[str], closeness: Sequence[float] | None = None
) -> list[str]:
    """One key sentence for a single-answer question, the best not already tested; [] when none.
    *closeness* scores the first CANDIDATES against the section summary, when there is one: the
    longest of those near the closest wins."""
    if count != 1:
        raise ValueError("a multi-answer question's keys are list items: use pick_list")
    candidates = [u for u in key_candidates(passage) if u not in skip][:CANDIDATES]
    if closeness is not None and len(closeness) == len(candidates) and candidates:
        floor = max(closeness) - CENTRAL_MARGIN
        candidates = [u for u, c in zip(candidates, closeness, strict=True) if c >= floor]
    return candidates[:1]


# A multi-answer question asks which items of one list are true: sentences picked from anywhere
# in a passage share no subject, and the stem written over them named none (two blind runs).
_ITEM = re.compile(r"^\s*(?:[\u2022*\u25aa\u2013-]|\d{1,2}[.)])\s+(.+)$")
_MIN_ITEM_WORDS = 6
_MIN_ITEMS = 3


def _lists(passage: str) -> Iterator[tuple[str, list[str]]]:
    """Each list in *passage* that a line introduces, with that line."""
    lines = passage.splitlines()
    for start, line in enumerate(lines):
        if not _ITEM.match(line):
            continue
        lead = " ".join(lines[:start]).strip()
        lead_in = re.split(r"(?<=[.!?])\s+", lead)[-1] if lead else ""
        if lead_in.rstrip().endswith((":", "including", "include", "follows")):
            yield lead_in.strip(), _items(lines[start:])


def pick_list(passage: str, count: int) -> tuple[str, list[str]] | None:
    """The sentence that introduces a list in *passage*, and *count* of its items, longest
    first and shown in list order; None when the passage has no list of enough items."""
    for lead_in, items in _lists(passage):
        if len(items) >= max(_MIN_ITEMS, count + 1):
            chosen = sorted(items, key=lambda i: -len(i))[:count]
            return lead_in, sorted(chosen, key=items.index)
    return None


def untested_items(passage: str, keys: Sequence[str]) -> list[str]:
    """The other items of the list *keys* were picked from: true answers the question leaves out."""
    for _lead_in, items in _lists(passage):
        if set(keys) <= set(items):
            return [i for i in items if i not in keys]
    return []


# A first-person narrator's own words. Quoted speech belongs to whoever says it: in "“I shan’t
# sleep with him,” said I" only "said I" is narration.
_NARRATING = re.compile(r"\b(?:I|[Mm]e|[Mm]y|[Mm]yself)\b")
_AS_NARRATOR = (
    (re.compile(r"\bI(?:\s+am|['’]m)\b"), "the narrator is"),
    (re.compile(r"\bI\s+have\b"), "the narrator has"),
    (re.compile(r"\bI\b|\b[Mm]e\b|\b[Mm]yself\b"), "the narrator"),
    (re.compile(r"\b[Mm]y\b"), "the narrator's"),
)


def _opens_quoted(passage: str, start: int, end: int) -> bool:
    """Whether the text at *start*..*end* of *passage* begins inside a quotation. Counted from the
    passage's start: a blank line may be a chunk join inside a speech (Stubb's "Damn\n\nme"). A
    closing mark after it before any opening one means it is quoted too."""
    before = passage[:start]
    after = re.search(r"[“”]", passage[end:])
    return (
        before.count("“") > before.count("”")
        or before.count('"') % 2 == 1
        or (after is not None and after.group(0) == "”")
    )


def _spoken(passage: str, key: str) -> list[tuple[str, bool]] | None:
    """*key* in runs of narration (False) and quoted speech (True); None when *key* is not in
    *passage*."""
    # The key's spaces may be the passage's line breaks.
    found = re.search(r"\s+".join(map(re.escape, key.split())), passage)
    if not found:
        return None
    return _runs(key, _opens_quoted(passage, found.start(), found.end()))


_QUOTE_MARK = re.compile(r'([“”"])')


def _runs(key: str, inside: bool) -> list[tuple[str, bool]]:
    """*key* split at its quotation marks; each mark counts as quoted."""
    runs: list[tuple[str, bool]] = []
    for part in filter(None, _QUOTE_MARK.split(key)):
        if _QUOTE_MARK.fullmatch(part):
            runs.append((part, True))
            inside = part == "“" or (part == '"' and not inside)
        else:
            runs.append((part, inside))
    return runs


# Anyone else in the sentence. Entailment cannot tell who acted when two parties are in it ("the
# narrator told the landlord his house was full" scored 0.949 against the landlord telling him),
# and a sentence addressed to "thee" is a speaker's, not the narrator's: Ahab's unquoted
# soliloquies ("my heat has melted thee").
_OTHER_PARTY = re.compile(
    r"\b(?:he|she|him|her|his|hers|they|them|their|you|your|ye|thou|thee|thy|we|us|our)\b", re.I
)
# A numbered heading's "I." is a Roman numeral: "I. A Fast-Fish belongs to the party fast to it."
_NUMERAL = re.compile(r"^\s*[IVXLC]+\.\s+")
# A name: a capitalised word that does not open the sentence or follow its punctuation.
_NAME = re.compile(r"(?<=[a-z,;:—-]\s)(?!I\b)[A-Z][a-z]+")


def narrated(passage: str, key: str) -> bool:
    """Whether *key* is the narrator telling, as "I", outside anyone's quoted speech, with no other
    party in it: then an answer about "the narrator" cannot give them someone else's act."""
    runs = _spoken(passage, key)
    if not runs or any(quoted for _text, quoted in runs):
        return False
    told = _NUMERAL.sub("", key)
    return bool(
        _NARRATING.search(told) and not _OTHER_PARTY.search(told) and not _NAME.search(told)
    )


def as_narrator(passage: str, key: str) -> str:
    """*key* with the narrator's "I", "me" and "my" outside quoted speech named "the narrator",
    so a question's answer about the narrator can be checked against it."""
    out = []
    for run, quoted in _spoken(passage, key) or [(key, True)]:
        text = run
        if not quoted:
            for pattern, name in _AS_NARRATOR:
                text = pattern.sub(name, text)
        out.append(text)
    return "".join(out)


def _items(lines: Sequence[str]) -> list[str]:
    """A list's items from its first line. A wrapped line opens in lower case ("ing very large
    datasets"); a line that opens in upper case is the paragraph after the list."""
    items: list[str] = []
    for line in lines:
        stripped = line.strip()
        match = _ITEM.match(line)
        if match:
            items.append(match.group(1).strip())
        elif stripped and stripped[0].islower() and items:
            items[-1] += " " + stripped
        elif stripped:
            break
    return [i for i in items if len(i.split()) >= _MIN_ITEM_WORDS]
