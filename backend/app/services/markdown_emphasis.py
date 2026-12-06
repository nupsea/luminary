"""Rewrite an HTML emphasis element as Markdown that CommonMark renders as emphasis.

A marker only opens or closes emphasis when its delimiter run is flanking (CommonMark
6.2). Wrapped naively, HTML that a browser renders as bold reaches the reader as
literal asterisks (#610): `<b>a</b><b>b</b>` gives `**a****b**`, whitespace inside
the element gives `**a **b`, and punctuation inside against a letter outside gives
`**"a"**b`. Each rule below keeps one of those runs flanking.
"""

import unicodedata
from collections.abc import Iterator
from itertools import takewhile

from bs4 import NavigableString, PageElement, Tag

# Elements that sit inside a line of text. Anything else bounds the line, so the
# character beyond it is a line edge, which counts as whitespace.
_INLINE = {
    "a", "abbr", "b", "cite", "code", "del", "em", "font", "i", "ins", "kbd", "label",
    "mark", "q", "s", "small", "span", "strong", "sub", "sup", "time", "u", "var",
}  # fmt: skip

# Syntax another pass has already written; moving it would break that construct.
_SYNTAX = "*`"


def _is_punct(ch: str) -> bool:
    """CommonMark's Unicode punctuation: general category P or S."""
    return unicodedata.category(ch)[0] in "PS"


def _is_word(ch: str) -> bool:
    """A character that is neither a line edge, whitespace nor punctuation."""
    return bool(ch) and not ch.isspace() and not _is_punct(ch)


def _is_movable(ch: str) -> bool:
    return _is_punct(ch) and ch not in _SYNTAX


def _line_siblings(tag: Tag, forward: bool) -> Iterator[PageElement]:
    """Nodes beside `tag` in one direction, climbing out of inline parents."""
    node: Tag | None = tag
    while node is not None:
        sib = node.next_sibling if forward else node.previous_sibling
        while sib is not None:
            yield sib
            sib = sib.next_sibling if forward else sib.previous_sibling
        node = node.parent
        if node is None or node.name not in _INLINE:
            return


def _adjacent_string(tag: Tag, forward: bool) -> NavigableString | None:
    """The first non-empty text beside `tag` on its line, or None at a line edge."""
    for sib in _line_siblings(tag, forward):
        if isinstance(sib, Tag) and sib.name not in _INLINE:
            return None
        strings = [sib] if isinstance(sib, NavigableString) else list(sib.strings)
        strings = [s for s in strings if str(s)]
        if strings:
            return strings[0] if forward else strings[-1]
    return None


def _outside_char(tag: Tag, forward: bool) -> str:
    """The character a marker on that side of `tag` touches; "" at a line edge."""
    string = _adjacent_string(tag, forward)
    if string is None:
        return ""
    return str(string)[:1] if forward else str(string)[-1:]


def _take_edge(tag: Tag, count: int, from_start: bool) -> str:
    """Remove `count` characters from one end of `tag`'s text, across its strings."""
    strings = list(tag.strings)
    if not from_start:
        strings.reverse()
    taken = ""
    for string in strings:
        if count == 0:
            break
        text = str(string)
        k = min(count, len(text))
        if from_start:
            taken, rest = taken + text[:k], text[k:]
        else:
            taken, rest = text[len(text) - k :] + taken, text[: len(text) - k]
        string.replace_with(rest)
        count -= k
    return taken


def _edge_run(core: str, outside: str, from_start: bool) -> int | None:
    """How many edge characters of `core` must move outside the marker; None if no move works.

    An inner punctuation mark against a word character outside is the one case the
    marker cannot sit between, so that punctuation moves out and the marker meets
    it instead. Markers already in `core` belong to the same delimiter run, so the
    character that decides is the first one past them.
    """
    stripped = core.lstrip("*") if from_start else core.rstrip("*")
    edge = stripped[:1] if from_start else stripped[-1:]
    if not _is_word(outside) or not edge or not _is_punct(edge):
        return 0
    if len(stripped) != len(core):
        return None
    return len(list(takewhile(_is_movable, core if from_start else reversed(core)))) or None


def _edges(tag: Tag, text: str, joins: bool) -> tuple[int, int] | None:
    """Characters to move outside each marker, or None when no marker can open."""
    core = text.strip()
    if not core:
        return None
    lead = len(text) - len(text.lstrip())
    trail = len(text) - len(text.rstrip())
    # Whitespace outside a marker always lets it flank; a join writes no closer.
    before = " " if lead else _outside_char(tag, forward=False)
    after = " " if trail or joins else _outside_char(tag, forward=True)
    move_lead = _edge_run(core, before, from_start=True)
    move_trail = _edge_run(core, after, from_start=False)
    if move_lead is None or move_trail is None or move_lead + move_trail >= len(core):
        return None
    return lead + move_lead, trail + move_trail


def flatten_emphasis(tag: Tag, marker: str, openers: dict[int, NavigableString]) -> None:
    """Replace `tag` with its children between `marker`s, kept flanking.

    `openers` holds the opening markers already written, by id; holding the string
    keeps its id from being reused. Callers go last element first, so a run
    directly after this one has already written its opener, and the two join into
    one run instead of meeting as `****`.
    """
    for br in tag.find_all("br"):
        br.replace_with("\n")
    text = tag.get_text()
    nxt = _adjacent_string(tag, forward=True)
    joins = (
        text == text.rstrip()
        and nxt is not None
        and openers.get(id(nxt)) is nxt
        and str(nxt) == marker
    )
    edges = _edges(tag, text, joins)
    if edges is None:
        tag.unwrap()
        return

    head = _take_edge(tag, edges[0], from_start=True)
    tail = _take_edge(tag, edges[1], from_start=False)
    opener = NavigableString(marker)
    tag.insert_before(head, opener)
    openers[id(opener)] = opener
    if joins:
        nxt.replace_with("")
        tag.insert_after(tail)
    else:
        tag.insert_after(marker + tail)
    tag.unwrap()
