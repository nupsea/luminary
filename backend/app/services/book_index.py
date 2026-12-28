"""A back-of-book index, told apart by its shape (#442).

An index matches every term in the book and explains none of them, so retrieval
ranks it high and the answer cites it. It stays readable in the reader and in-book
search; only retrieval for answers leaves it out.

Detection reads the structure, never a title: most of an index's lines are a term
and the pages it is on (`ACID properties (transactions), 90, 223`, `Aristotle,
liii, cxxxiii, 4, 63, 163.`). A heading alone would catch a chapter called "Index
Structures" and miss an index the parser split under letter headings.
"""

import re

from sqlalchemy.ext.asyncio import AsyncSession

from app.repos.section_repo import SectionRepo

# A page: 12, 253-254, xlviii, "29 seqq.", "169 ff". Roman numerals are lowercase, as in
# front-matter page numbers, so a sentence ending ", did." is not one.
_PAGE = r"(?:\d{1,4}(?:\s*[-\u2013]\s*\d{1,4})?|[ivxlc]{1,8})(?:\s*(?:seqq|ff?)\.?)?"
_ENTRY = re.compile(rf"^[^\d\s].*?,\s*{_PAGE}(?:\s*,\s*{_PAGE})*\s*\.?$")
# An entry is one short line; a longer one is prose, and would only slow the match.
_MAX_ENTRY_CHARS = 300
# Under this many lines there is too little to judge, and too little to matter.
MIN_LINES = 15
# Bracketed by the dev library: the lowest real index is Iceberg: The Definitive
# Guide's at 0.79 (its sub-entries wrap onto lines with no pages); the highest
# section that is not one is a paper's "Discussion and Limitations" at 0.19, whose
# reference lines end in a year ("..., 2021.").
MIN_ENTRY_SHARE = 0.5


def entry_share(body: str) -> float:
    """Share of the non-blank lines that read as an index entry."""
    lines = [line.strip() for line in body.splitlines() if line.strip()]
    if not lines:
        return 0.0
    entries = sum(
        1 for line in lines if len(line) <= _MAX_ENTRY_CHARS and _ENTRY.match(line) is not None
    )
    return entries / len(lines)


def is_book_index(body: str) -> bool:
    """True when the section reads as a back-of-book index."""
    if sum(1 for line in body.splitlines() if line.strip()) < MIN_LINES:
        return False
    return entry_share(body) >= MIN_ENTRY_SHARE


async def mark_book_indexes(session: AsyncSession, document_id: str) -> int:
    """Flag the document's index sections; returns how many. The caller commits."""
    repo = SectionRepo(session)
    flagged = [sid for sid, body in await repo.bodies(document_id) if is_book_index(body)]
    await repo.set_book_index(document_id, flagged)
    return len(flagged)
