"""Pure JSON parsers for flashcard LLM responses.

Extracted from ``flashcard.py``. No I/O, no DB, no LLM calls.
"""

from __future__ import annotations

import json
import logging
import re

from app.services import llm_output_stats
from app.services.flashcard_units import content_stems
from app.services.llm_json import (
    parse_array_with_repairs,
    parse_object_with_repairs,
    top_level_shape,
)

logger = logging.getLogger(__name__)


def _parse_concept_extract(raw: str) -> tuple[str, list[dict]]:
    """Parse the concept-extraction response: {"domain": "...", "concepts": [...]}.

    Returns (domain, concepts). Falls back gracefully if the LLM deviates from the format.
    """
    raw = raw.strip()
    # Strip markdown fences if present.
    if raw.startswith("```"):
        raw = raw.split("\n", 1)[-1]
        raw = raw.rsplit("```", 1)[0].strip()
    # Try to find the outermost JSON object.
    start = raw.find("{")
    end = raw.rfind("}") + 1
    if start != -1 and end > start:
        try:
            obj = json.loads(raw[start:end])
            domain = str(obj.get("domain", "")).strip()
            concepts = [
                c for c in obj.get("concepts", []) if isinstance(c, dict) and c.get("concept")
            ]
            return domain, concepts
        except (json.JSONDecodeError, ValueError):
            pass
    # Fallback: try to extract a bare array (old format compatibility).
    start = raw.find("[")
    end = raw.rfind("]") + 1
    if start != -1 and end > start:
        try:
            concepts = json.loads(raw[start:end])
            return "", [c for c in concepts if isinstance(c, dict) and c.get("concept")]
        except (json.JSONDecodeError, ValueError):
            pass
    logger.warning("Concept extract parse failed: %r", raw[:200])
    return "", []


def _parse_llm_response(raw: str, document_id: str, *, expect: str | None = None) -> list[dict]:
    """Extract flashcards from the LLM response, whichever shape it arrived in.

    Handles clean arrays, `{"flashcards": [...]}` objects, markdown fences,
    preamble or trailing prose, illegal escapes and truncation.

    **Dispatched on the shape the completion actually opens with, and counted
    once.** Trying the array parser first was not a harmless ordering: against
    the object the flashcard prompt asks for, it sliced out the inner array and
    recorded the `{"flashcards":` wrapper as prose around it. Every compliant
    generation was counted as repaired, so `first_pass_rate` read 0.0000 on a 3B
    model and on a 14B one -- a measurement of this function, not of either
    model.

    *expect* is the shape the prompt asked for, when the caller knows it. A
    clean parse in the other shape is a real deviation and is counted as one --
    separately from the repairs, because nothing had to be rewritten.
    """
    shape = top_level_shape(raw)
    attempts = (_from_object, _from_array) if shape == "object" else (_from_array, _from_object)

    first_repairs: frozenset[str] = frozenset()
    for i, attempt in enumerate(attempts):
        cards, repairs, got = attempt(raw)
        if i == 0:
            first_repairs = repairs
        if cards is not None:
            llm_output_stats.record_parse(ok=True, repairs=repairs)
            if expect is not None and got != expect:
                llm_output_stats.record_shape_deviation()
            return cards

    llm_output_stats.record_parse(ok=False, repairs=first_repairs)
    logger.warning("Flashcard JSON parse failed for doc %s: %r", document_id, raw[:200])
    return []


def _from_array(raw: str) -> tuple[list[dict] | None, frozenset[str], str]:
    parsed, repairs = parse_array_with_repairs(raw)
    return (parsed if parsed else None), repairs, "array"


def _from_object(raw: str) -> tuple[list[dict] | None, frozenset[str], str]:
    parsed, repairs = parse_object_with_repairs(raw)
    cards = _coerce_cards(parsed) if parsed is not None else None
    return (cards or None), repairs, "object"


def _coerce_cards(data: object) -> list | None:
    """A flashcard array from either a bare list, an object wrapping it, or a single card object."""
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        for key in ("flashcards", "cards", "questions", "items", "data"):
            if isinstance(data.get(key), list):
                return data[key]
        for v in data.values():
            if isinstance(v, list):
                return v
        if data.get("question") or data.get("front"):
            return [data]
    return None


def card_field(item: dict, *names: str) -> str:
    """First non-empty string among the given keys -- tolerates local models that use alternate
    field names (front/back, q/a, term/definition) instead of question/answer.

    An alternate name is counted: the JSON was valid but the shape was not the
    one the prompt asked for, and that difference is otherwise erased here.
    """
    for index, n in enumerate(names):
        v = item.get(n)
        if isinstance(v, str) and v.strip():
            if index:
                llm_output_stats.record_key_alias()
            return v.strip()
    return ""


# A trailing source pointer the model sometimes appends despite instructions,
# e.g. "... rather than assuming independence. In Part I. Foundations of Data
# Systems." The source is tracked separately, so strip it from the answer.
_TRAILING_SOURCE_REF = re.compile(
    r"[\s.]*(?:In|See)\s+(?:Part|Chapter|Section|Ch\.?|Sec\.?)\b.*$",
    re.IGNORECASE | re.DOTALL,
)


def strip_source_ref(answer: str) -> str:
    """Remove a trailing 'In Part/Chapter/Section ...' citation from an answer.

    Conservative: only fires when such a pointer starts a clause at the very end,
    and only when a real answer remains before it (never strips the whole thing).
    """
    stripped = _TRAILING_SOURCE_REF.sub("", answer).strip()
    if len(stripped.split()) >= _MIN_ANSWER_WORDS:
        return stripped if stripped[-1:] in ".!?" or not stripped else stripped + "."
    return answer.strip()


# Quality gate for generated Q/A cards. FLASHCARD_SYSTEM already forbids these
# shapes, but small local models still emit them; this is the deterministic
# backstop so a weak card never reaches the deck regardless of model.
_MIN_ANSWER_WORDS = 2
_BLOATED_QUESTION_WORDS = 22
_TRIVIAL_ANSWER_WORDS = 3

# Two or more enumerated items make the answer a list, and a list is several cards
# wearing one question -- the primary defect in a flashcard (rules 4, 9 and 10 of
# the card-writing canon). Measured 2026-08-17: with the prompt asking for bulleted
# answers, the atomicity floor was 0.7778 and 9 of 12 sampled cards carried
# bullets. One item is a lead sentence plus its detail and stays allowed.
_MAX_ENUMERATED_ITEMS = 1
_ENUM_LINE = re.compile(r"^\s*(?:[-*\u2022]|\d+[.)])\s+\S")

# Source-referencing / deictic phrases that make no sense on a standalone card.
_LEADING_PHRASES = (
    "in this passage",
    "in this text",
    "in this excerpt",
    "in this book",
    "in this document",
    "according to the text",
    "as described",
    "as stated",
    "this scenario",
    "the scenario",
    "this situation",
    "this case",
    "this context",
    "this example",
    "the author",
    "the writer",
)

# The list above enumerates PHRASINGS, so the model reaches for one it does not
# hold. "In the provided context, how are the two mentions of Ulysses connected?"
# shipped past it saying "the provided context" where the list had "this context";
# 31 of 1234 library cards point at their source in wording no entry covers ("the
# text suggests", "according to these notes", "in the provided text"). Key the rule
# on the REFERENT instead -- a noun naming the material, under something that
# points at it. A card is shown alone, so a question that needs the passage in
# view cannot be answered at all.
_SOURCE_NOUN = (
    r"(?:context|passage|text|excerpt|document|material|snippet|transcript"
    r"|notes|article|essay|paragraph|chapter|section|book|sentence)"
)
# A source noun taking "of"/"for" names a subject rather than the page in front of
# the reader, and both cases are real: "What are CoW and MoR in the context of
# modern data lakehouses?" must stand, "In the provided context, ..." must not.
# Without this exception the rule refuses 26 library cards for a topical qualifier.
_TOPICAL = r"(?!\s+(?:of|for)\b)"
_HANDED_OVER = r"(?:provided|given|above|attached|source|following|preceding|original)"

# Three ways a question reaches for the page. Bare "the <noun>" is deliberately not
# one of them: "the query and the document" is an IR pair and "the context window"
# is a model's input budget -- vocabulary, not deixis.
_SOURCE_REFERENCE = (
    # "this passage", "the provided text" -- pointing at something in view.
    re.compile(
        rf"\b(?:this|that|these|those)\s+{_SOURCE_NOUN}{_TOPICAL}\b"
        rf"|\b(?:the|this|that)\s+{_HANDED_OVER}\s+{_SOURCE_NOUN}{_TOPICAL}\b",
        re.I,
    ),
    # "according to the text", "mentioned in the excerpt" -- crediting the source.
    re.compile(
        rf"\b(?:in|from|per|within|according\s+to|based\s+on|mentioned\s+in"
        rf"|described\s+in|depicted\s+in|stated\s+in|shown\s+in|given\s+in"
        rf"|presented\s+in|discussed\s+in|found\s+in|outlined\s+in)\s+"
        rf"the\s+(?:{_HANDED_OVER}\s+)?{_SOURCE_NOUN}{_TOPICAL}\b",
        re.I,
    ),
    # "the text suggests", "the passage says" -- the source as the one speaking. The bare verb
    # after "does" counts too: "Why does the text argue ..." passed 5 library cards without it.
    re.compile(
        rf"\bthe\s+(?:{_HANDED_OVER}\s+)?{_SOURCE_NOUN}(?:'s)?\s+"
        rf"(?:also\s+|then\s+|further\s+)?"
        rf"(?:suggest|impl|argu|describ|defin|stat|say|mention|not|claim|frame|draw"
        rf"|highlight|cit|recommend|contrast|impos|explain|indicat|show|tell|refer"
        rf"|discuss|present|emphasi|list|call|treat|warn|assert)(?:e?s|e|ed|ing|y|ies)?\b",
        re.I,
    ),
    # "according to sentence four", "the first paragraph", "§4.2", "the given concept" -- a
    # position or a referent only the prompt had. On 1,217 library and 96 graded real-document
    # cards the last two fired 4 times, all on cards that cannot be answered alone.
    re.compile(
        r"\bsentence\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b"
        r"|\b(?:first|second|third|last|next|previous)\s+(?:sentence|paragraph)\b"
        r"|§\s*\d|\b(?:the|this)\s+given\s+\w+",
        re.I,
    ),
    # "according to [Debugging]": the section label the passage builder puts on each chunk.
    # Fired on 2 of 158 graded tech cards, both bad, and on none of 1,217 library cards.
    re.compile(r"(?<![\w`])\[[A-Z][^\],]{1,60}\]"),
    # "according to Chapter V", "in Book IX": the label's number, which a learner never sees
    # on the card. Fired on 6 of 8 Gita cards (all bad) and none of 3,329 library cards;
    # "Section 230 of the Act" names a subject and stays.
    re.compile(
        r"\b(?:chapter|section|part|book|canto|volume|act|scene|lecture|lesson|unit|module)s?\s+"
        r"(?:(?-i:[IVXLC]+)|\d+(?:\.\d+)*|one|two|three|four|five|six|seven|eight|nine|ten)\b"
        + _TOPICAL,
        re.I,
    ),
)

# An answer that concedes the source has none, or a bracketed placeholder for one. Fired on 477
# hand-graded #191 cards: 6 hits, all bad.
_NO_ANSWER = re.compile(
    rf"\b{_SOURCE_NOUN}\b[^.]*?\b(?:does\s+not|doesn't|did\s+not)\s+"
    r"(?:explicitly\s+|directly\s+|clearly\s+)?(?:state|say|mention|specify|describe)"
    # A bracketed phrase, not a bracketed value: "[1, 2, 3]" answers a code card.
    r"|^\s*\[[A-Z][a-z]+\s[^\]]*\]\W*$",
    re.I,
)


# A referent only the source can resolve: "the narrator", "in this system".
# Bare "this"/"those" stay allowed: "how does this workhorse improve" points back inside the
# question, and "differ from those who didn't" is a comparison.
_UNNAMED_REFERENT = re.compile(
    r"\bthe\s+(?:narrator|protagonist|main\s+character|characters?|speaker)\b"
    r"|\b(?:in|within|of|for|from|to|by|under|across|throughout)\s+(?:this|these)\s+"
    r"(?:specific\s+|particular\s+)?(?!day\b|reason\b)[a-z]",
    re.I,
)
# A first-person narrator carried into the question: "What did I exclaim", "the words ... on me".
# Case-sensitive, and "I" only as a narrating subject: "Type I error" and the quoted "'I' flag"
# (the one library hit of a bare "I") are not narrators. Fired on 4 graded cards, all bad.
_FIRST_PERSON = re.compile(
    r"\b(?:did|was|had|could|would)\s+I\b|\bI\s+(?:felt|was|had|did|said|saw|thought|met|knew)\b"
    r"|(?<![\w'\"‘“`])(?:me|my)\b(?![\w'\"’”`])"
)


# An answer that only says the question back: "It was a deduction of the greatest importance"
# for "What importance did ... hold?". Measured on the owner's 32 rated Practice cards (#330):
# it refuses 3 of the 6 rated thin and none of the 18 kept; on the dev library's 4026 cards it
# fires on 8, half of them restatements. An answer that opens on its subject ("Truth is defined
# by the majority") states something and is left alone, as is any answer with a figure, code or
# math or a bracketed value, whose few new words are the point.
_RESTATING_OPENER = re.compile(r"\W*(?:it|this|that|they|these|those|he|she|because|so)\b", re.I)
_EXACT_ANSWER = re.compile(r"[`=<>/\\()\[\]{}]|\d")
_MIN_RESTATED_WORDS = 4
_MAX_NEW_WORDS = 2
_MIN_SHARED_SHARE = 1 / 3


def _restates_question(q: str, a: str) -> bool:
    if len(a.split()) < _MIN_RESTATED_WORDS or _EXACT_ANSWER.search(a):
        return False
    if not _RESTATING_OPENER.match(a):
        return False
    words = content_stems(a)
    if not words:
        return False
    asked = content_stems(q)
    shared = len(words & asked) / len(words)
    return len(words - asked) <= _MAX_NEW_WORDS and shared >= _MIN_SHARED_SHARE


def _word_count(text: str) -> int:
    return len(re.findall(r"\b\w+\b", text))


# Stable kinds for the gate's verdicts. The message carries the specifics for a
# log line; the kind is what gets counted, so a metric survives a reworded
# message.
REJECT_EMPTY_FIELD = "empty_field"
REJECT_SHORT_ANSWER = "short_answer"
REJECT_DEICTIC = "deictic"
REJECT_BLOATED = "bloated"
REJECT_ENUMERATED = "enumerated"
REJECT_RESTATED = "restated"
REJECT_UNGROUNDED = "ungrounded"
# Unit-first cards only: a model handed a sentence sometimes pastes it back as the "question".
REJECT_NOT_A_QUESTION = "not_a_question"

# A quote has to be specific enough that finding it in the text means something.
# Counting words alone fails code: `def factorial(n):` is a precise, checkable
# quote in two whitespace tokens, and requiring four dropped signatures, formulas
# and API names -- the most quotable lines a technical passage has. Characters
# carry that specificity where words do not. The floor sits between the shortest
# quote worth having and the longest phrase that proves nothing: "def add(a, b):"
# is 14 characters and checkable, "the author" is 10 and appears in any text.
_MIN_EXCERPT_CHARS = 12
_MIN_EXCERPT_TOKENS = 2

# Curly quotes, dashes and ellipses differ between a model's output and the text
# it was given, and none of those differences mean the quote is invented.
_QUOTE_CHARS = str.maketrans(
    {
        "\u2018": "'",
        "\u2019": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u2010": "-",
        "\u2013": "-",
        "\u2014": "-",
        "\u2026": "...",
    }
)

# PDF text breaks words at line ends with U+2010 or a soft hyphen ("mem\u2010\nory"), and
# a model quotes the word whole. An ASCII "-" at a line end stays: "well-\nknown" is a
# real hyphen, so only the two characters a typesetter inserts are joined.
_PDF_LINE_BREAK = re.compile(r"[\u2010\u00ad]\s+")

# Markdown renders away, so a model quoting a marked-up sentence returns the sentence
# a reader sees rather than the source bytes. Notes are written in markdown and are the
# worst affected. A lone `*` or `_` carries content (`snake_case`, `a * b`, `2*3*4`), so
# a single `*` goes only as a pair hugging its text (`*skillfully*`), as markdown reads
# it. Links keep their text (a Nutshell expandable, `[:text](#id)`, is a link), footnote
# markers and list bullets go.
_MD_EMPHASIS = re.compile(r"\*\*|`")
_MD_SINGLE_EMPHASIS = re.compile(r"(?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])")
_MD_LINK = re.compile(r"\[:?([^\]\n]*)\]\([^)\s]*\)")
_MD_FOOTNOTE_REF = re.compile(r"\[\^[^\]\s]+\]:?")
_MD_BULLET = re.compile(r"^[ \t]*[*+-][ \t]+", re.MULTILINE)


def _normalise_for_match(text: str) -> str:
    """Lowercased, whitespace-collapsed, punctuation-, markup- and line-break-unified."""
    # Bullets before dashes are unified, so a line opening with an em dash keeps it.
    text = _MD_BULLET.sub("", _PDF_LINE_BREAK.sub("", text or "")).translate(_QUOTE_CHARS)
    text = _MD_SINGLE_EMPHASIS.sub(r"\1", _MD_EMPHASIS.sub("", text))
    text = _MD_FOOTNOTE_REF.sub("", _MD_LINK.sub(r"\1", text))
    return re.sub(r"\s+", " ", text).strip().lower()


# A model closes the sentence it quoted. Measured over the 392 checkable cards in
# a real library, 4 of the 129 rejections differed from the document by exactly one
# trailing character -- `.`, `"` or `)` -- on a span whose other 297 characters
# were verbatim. Stripping one such character cannot turn a content mismatch into a
# match: the cases that bracket this are "...netflix prize]." against a document
# ending "...netflix prize]" (formatting, must pass) and "...five moves on average."
# against a document containing none of it (22 characters of content, must fail).
_EXCERPT_EDGE = "\"'\u201c\u201d\u2018\u2019"
_EXCERPT_TAIL = ".,;:!?)]\"'"


def _is_prompt_supplied(excerpt: str) -> bool:
    """Whether the quote is text the prompt itself handed the model."""
    from app.services.flashcard_prompts import PROMPT_SUPPLIED_EXCERPTS  # noqa: PLC0415

    normalised = _normalise_for_match(excerpt)
    return any(_normalise_for_match(s) in normalised for s in PROMPT_SUPPLIED_EXCERPTS)


def _trim_edges(part: str) -> str:
    """Drop a wrapping quote and one trailing terminal character."""
    trimmed = part.strip().strip(_EXCERPT_EDGE).strip()
    if trimmed and trimmed[-1] in _EXCERPT_TAIL:
        trimmed = trimmed[:-1].strip()
    return trimmed


def excerpt_is_verbatim(excerpt: str, source_text: str) -> bool:
    """Whether *excerpt* is really a span of *source_text*.

    A model that must quote the passage has to look at it. This does not prove the
    answer follows from the quote -- that needs a judge -- but it does prove the
    card is anchored to text that exists, which a fabricated card cannot be.

    An excerpt elided with "..." is checked part by part: models shorten long
    quotes that way, and each surviving part must still be real.

    Callers that need to distinguish "no text to check against" from "checked and
    real" must use `grounding_state`; this returns True for the former.
    """
    haystack = _normalise_for_match(source_text)
    if not haystack:
        return True  # nothing to check against; not the card's fault
    parts = [p for p in _normalise_for_match(excerpt).split("...") if p.strip()]
    if not parts:
        return False
    # Whitespace differs between a quote and its source wherever notation is
    # involved -- "G ( n, p )" against "G(n,p)" is the same span, and rejecting it
    # loses real cards from mathematical and code-heavy passages. Fabrication does
    # not survive this comparison; formatting does.
    squeezed = haystack.replace(" ", "")
    return all(
        part in haystack or part.replace(" ", "") in squeezed
        for part in (_trim_edges(p) for p in parts)
        if len(part.split()) >= 2
    )


# Where a card's answer came from, as a state rather than a boolean. A boolean
# collapses the two cases that must never be confused: a card whose quote was
# checked and found, and a card nothing could be checked against. 46% of the cards
# in a real library carry no quote at all -- calling those `False` slanders them and
# calling them `True` is the exact shortcut `product-integrity.md` forbids.
GROUNDING_UNCHECKED = "unchecked"
GROUNDING_VERIFIED = "verified"
GROUNDING_UNSUPPORTED = "unsupported"
GROUNDING_UNVERIFIABLE = "unverifiable"

GROUNDING_STATES = frozenset(
    {GROUNDING_UNCHECKED, GROUNDING_VERIFIED, GROUNDING_UNSUPPORTED, GROUNDING_UNVERIFIABLE}
)


def grounding_state(source_excerpt: str | None, source_text: str | None) -> str:
    """Whether this card can prove where it came from.

    `unsupported` is the strong claim and is reserved for it: the card produced a
    quote and that quote is not in the text. A card with no quote, or one whose
    source text no longer exists, is `unverifiable` -- unproven, which is not the
    same as disproven and must not be reported as either verified or false.

    Never returns `unchecked`; that is the state of a row nobody has looked at.
    """
    excerpt = (source_excerpt or "").strip()
    if not source_text or not source_text.strip():
        return GROUNDING_UNVERIFIABLE
    if len(excerpt) < _MIN_EXCERPT_CHARS or len(excerpt.split()) < _MIN_EXCERPT_TOKENS:
        return GROUNDING_UNVERIFIABLE
    if _is_prompt_supplied(excerpt):
        return GROUNDING_UNSUPPORTED
    if excerpt_is_verbatim(excerpt, source_text):
        return GROUNDING_VERIFIED
    return GROUNDING_UNSUPPORTED


def _pointing_message(q: str) -> str | None:
    """Why *q* cannot stand alone on a card: it leads, points at its source, or names nobody."""
    q_lower = q.lower()
    for phrase in _LEADING_PHRASES:
        if phrase in q_lower:
            return f"leading/deictic phrase in question ({phrase!r})"
    for rule in _SOURCE_REFERENCE:
        match = rule.search(q)
        if match:
            pointed = " ".join(match.group(0).split())
            return f"question points at its source ({pointed!r})"
    unnamed = _UNNAMED_REFERENT.search(q) or _FIRST_PERSON.search(q)
    if unnamed:
        return f"question leaves its subject unnamed ({unnamed.group(0)!r})"
    return None


def card_rejection(
    question: str,
    answer: str,
    source_excerpt: str | None = None,
    source_text: str | None = None,
) -> tuple[str, str] | None:
    """(kind, message) for a low-quality Q/A card, or None if it passes.

    Catches the failure modes the generation prompt forbids but weak models
    still produce: empty fields, one-word answers (which includes bare yes/no),
    source-referencing/leading questions, answers that carry a list of facts
    instead of one, bloated leading questions paired with a trivial answer, and an
    answer that only says the question back.

    When the caller passes the text the card was generated from, two grounding
    rules also apply: the card must quote that text verbatim, and any number it
    asserts must appear there. Measured 2026-08-17: 27% of delivered cards were
    unsupported by their passage, unchanged by rewriting the prompt, because a
    model asked for a well-shaped card will still write what it already believes
    about a famous text. Quoting is the part it cannot do from memory.
    Cloze cards use a separate builder and are intentionally not run through this
    gate -- a cloze is one deletion by construction.

    The verdict used to be computed, logged and dropped. It is the one signal on
    this path that is deterministic, needs no judge, and measures whether the
    model followed the contract rather than whether its JSON parsed -- so it is
    counted now.
    """
    q = question.strip()
    a = answer.strip()
    if not q or not a:
        return REJECT_EMPTY_FIELD, "empty question or answer"

    q_words = _word_count(q)
    a_words = _word_count(a)

    if a_words < _MIN_ANSWER_WORDS:
        return REJECT_SHORT_ANSWER, f"answer too short ({a_words} word)"
    if _NO_ANSWER.search(a):
        return REJECT_EMPTY_FIELD, "answer says the source does not give one"

    pointing = _pointing_message(q)
    if pointing:
        return REJECT_DEICTIC, pointing

    enumerated = sum(1 for line in a.splitlines() if _ENUM_LINE.match(line))
    if enumerated > _MAX_ENUMERATED_ITEMS:
        return (
            REJECT_ENUMERATED,
            f"answer lists {enumerated} items; split it into one card each",
        )

    if q_words >= _BLOATED_QUESTION_WORDS and a_words <= _TRIVIAL_ANSWER_WORDS:
        return (
            REJECT_BLOATED,
            f"bloated question ({q_words}w) with trivial answer ({a_words}w)",
        )

    if _restates_question(q, a):
        return REJECT_RESTATED, "answer restates the question"

    # Grounding is only checkable when the caller knows which text the card came
    # from. Generators that build cards from concepts or gaps rather than a
    # passage pass nothing and skip these rules.
    return _grounding_rejection(source_excerpt, source_text) if source_text else None


def _grounding_rejection(source_excerpt: str | None, source_text: str) -> tuple[str, str] | None:
    """The card must quote *source_text* verbatim, with a quote the prompt did not supply."""
    excerpt = (source_excerpt or "").strip()
    if len(excerpt) < _MIN_EXCERPT_CHARS or len(excerpt.split()) < _MIN_EXCERPT_TOKENS:
        return (
            REJECT_UNGROUNDED,
            f"no usable source quote ({len(excerpt)} chars)",
        )
    # Text the prompt supplied can never be a card's evidence, even if a
    # passage happens to contain it. A verification the system can satisfy
    # with its own material verifies nothing.
    if _is_prompt_supplied(excerpt):
        return (
            REJECT_UNGROUNDED,
            "source quote is the prompt's own example, not the document",
        )
    if not excerpt_is_verbatim(excerpt, source_text):
        return (
            REJECT_UNGROUNDED,
            f"source quote is not in the text ({excerpt[:60]!r})",
        )
    return None


def card_rejection_reason(
    question: str,
    answer: str,
    source_excerpt: str | None = None,
    source_text: str | None = None,
) -> str | None:
    """The gate's message alone, for callers that only report it."""
    verdict = card_rejection(question, answer, source_excerpt, source_text)
    return verdict[1] if verdict else None


def _parse_gap_flashcard(raw: str, gap: str) -> dict | None:
    """Parse a single {front, back} JSON object from LLM response for one gap."""
    raw = raw.strip()
    raw = re.sub(r"^```[^\n]*\n?", "", raw)
    raw = re.sub(r"\n?```$", "", raw)
    raw = raw.strip()

    start = raw.find("{")
    end = raw.rfind("}")
    if start != -1 and end > start:
        try:
            data = json.loads(raw[start : end + 1])
            if isinstance(data, dict) and data.get("front") and data.get("back"):
                return data
        except (json.JSONDecodeError, ValueError):
            pass

    logger.warning("Gap flashcard JSON parse failed for gap %r: %r", gap[:50], raw[:200])
    return None


_CLOZE_BLANK_RE = re.compile(r"\{\{(.+?)\}\}")


def _parse_cloze_text(cloze_text: str) -> list[str]:
    """Return list of blank terms extracted from {{term}} markers in order."""
    return _CLOZE_BLANK_RE.findall(cloze_text)


def _build_cloze_question(cloze_text: str) -> str:
    """Replace {{term}} markers with [____] for list-view display."""
    return _CLOZE_BLANK_RE.sub("[____]", cloze_text)


def _parse_cloze_llm_response(raw: str) -> list[dict]:
    """Parse the LLM JSON array response for cloze cards.

    Filters out any element whose cloze_text has no {{}} markers (malformed).
    Returns only valid elements.
    """
    items = _parse_llm_response(raw, "cloze", expect="array")
    valid = []
    for item in items:
        if not isinstance(item, dict):
            continue
        cloze_text = str(item.get("cloze_text", "")).strip()
        if not cloze_text:
            continue
        blanks = _parse_cloze_text(cloze_text)
        if not blanks:
            logger.warning("Cloze item has no {{}} markers, skipping: %r", cloze_text[:100])
            continue
        valid.append(item)
    return valid
