"""Intent classification for the V2 agentic chat router.

classify_intent_heuristic — pure function, no imports from other app layers.
_llm_classify_fallback    — async, calls LiteLLM when heuristic confidence < 0.7.
"""

import logging
import re
from functools import lru_cache

from app.services.prompt_spec import Accommodation, PromptSpec, render_for

logger = logging.getLogger(__name__)

_VALID_INTENTS: frozenset[str] = frozenset(
    {
        "summary",
        "factual",
        "relational",
        "comparative",
        "exploratory",
        "notes",
        "notes_gap",
        "teach_back",
    }
)

# Intents the LLM classifier may not choose. Each of these switches the chat out
# of question-answering and into an interactive mode: teach_back grades the
# message as a learner's explanation, and the notes modes read personal notes
# instead of the document. A mode is only right when the user's own phrasing
# asks for it -- which the heuristic already detects
# at 0.95 and returns without ever consulting the LLM. So by construction the LLM
# is only asked about questions that are NOT a mode request, and any mode answer
# it gives is a misfire: a plain question ("To what extent can Lloyd's algorithm
# ...") came back as teach_back and was graded as an explanation the user never
# wrote, producing an empty "what you got right / misconceptions / gaps" card.
_MODE_INTENTS: frozenset[str] = frozenset({"teach_back", "notes", "notes_gap"})

_LLM_SELECTABLE_INTENTS: frozenset[str] = _VALID_INTENTS - _MODE_INTENTS

# Keyword sets — order matters: checked top to bottom, first match wins.
# These are hints only; the LLM classifier handles ambiguous cases (threshold < 0.9).
_TEACH_BACK_KWS: frozenset[str] = frozenset(
    {
        "let me explain",
        "i think this means",
        "i understand this as",
        "my understanding is",
        "in my own words",
        "i believe that",
        "if i understand correctly",
        "here is my understanding",
    }
)

_NOTES_GAP_KWS: frozenset[str] = frozenset(
    {
        "find gaps in my notes",
        "gaps in my notes",
        "what am i missing",
        "what am i missing from",
        "compare my notes",
        "compare notes with",
        "notes vs book",
        "gaps between my notes",
        "missing from my notes",
        "what have i missed",
        "notes against the book",
        "notes versus the book",
        "my notes vs",
    }
)

_NOTES_KWS: frozenset[str] = frozenset(
    {
        "my notes",
        "i wrote",
        "i noted",
        "i have noted",
        "according to my notes",
        "in my notes",
        "from my notes",
        "what did i note",
        "what have i noted",
        "what i wrote",
    }
)

# Words that phrase a notes question rather than name what it is about.
_NOTES_FRAME_WORDS: frozenset[str] = frozenset(
    {
        "what",
        "whats",
        "what's",
        "did",
        "do",
        "does",
        "have",
        "has",
        "had",
        "i",
        "i've",
        "ive",
        "me",
        "my",
        "mine",
        "note",
        "noted",
        "notes",
        "noting",
        "wrote",
        "write",
        "written",
        "writing",
        "jotted",
        "about",
        "on",
        "regarding",
        "concerning",
        "in",
        "from",
        "to",
        "of",
        "for",
        "according",
        "the",
        "a",
        "an",
        "any",
        "all",
        "some",
        "is",
        "are",
        "was",
        "were",
        "been",
        "there",
        "say",
        "said",
        "tell",
        "show",
        "list",
        "give",
        "can",
        "could",
        "you",
        "please",
    }
)

# Subjects that cover the notes as a whole: in a reading tool every note is a reading
# note. "what did I note about my reading" leaves only "reading" (generic); "about my
# reading of Hamlet" leaves "hamlet" (specific), which must still search (#141).
_GENERIC_NOTE_SUBJECTS: frozenset[str] = frozenset(
    {
        "reading",
        "read",
        "readings",
        "study",
        "studying",
        "studies",
        "learning",
        "anything",
        "everything",
        "stuff",
        "things",
        "lately",
        "recently",
        "recent",
        "so",
        "far",
        "today",
        "week",
        "month",
    }
)


def notes_subject_is_generic(question: str) -> bool:
    """True when a notes question names no subject beyond the notes themselves."""
    words = re.findall(r"[a-z0-9']+", question.lower())
    return all(w in _NOTES_FRAME_WORDS or w in _GENERIC_NOTE_SUBJECTS for w in words)


_SUMMARY_KWS: frozenset[str] = frozenset(
    {
        # Explicit summary requests
        "summarize",
        "summary",
        "synopsis",
        "overview",
        "outline",
        "give me a summary",
        "give an overview",
        "brief me",
        # Theme/topic breadth
        "what are the themes",
        "what are the main",
        "what is this about",
        "main theme",
        "main topics",
        "main points",
        "main ideas",
        "key theme",
        "key ideas",
        "key takeaways",
        "key points",
        "major theme",
        "core theme",
        "central theme",
        "major topics",
        "important topics",
        # Big-picture language
        "big picture",
        "high level",
        "high-level",
        "across all",
        "across my",
        # Common phrasings
        "what does this book",
        "what does this document",
        "what is the book about",
        "what is the document about",
        "what covers",
        # Summary words that lived only in qa.py's parallel list. Two sets for one
        # concept disagreed: "Recap the document" routed to search here while
        # counting as summary intent there.
        "recap",
        "gist",
        "tldr",
        "tl;dr",
    }
)

# Some intents are a sentence shape rather than a phrase. "What is <this|the>
# <noun> about?" is combinatorial in the determiner and in the noun -- and the
# noun is whatever the user calls their own document, which no corpus can
# enumerate. Matching the shape generalises to documents the goldens never saw;
# listing the phrasings only ever fits the goldens.
_SUMMARY_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(
        r"\bwhat(?:'s|s| is| are)\s+(?:this|that|the|it|these|those)\b"
        r"[\w\s-]{0,24}\babout\b"
    ),
    re.compile(
        r"\bwhat(?:'s|s| is| are)\s+(?:my|our)\s+(?:whole |entire )?"
        r"(?:library|collection|documents|books|papers|articles)\s+(?:all )?about\b"
    ),
    re.compile(r"\bwhat(?:'s|s| is)\s+in\s+(?:my|our|the)\s+(?:library|collection)\s*(?:\?|$)"),
    re.compile(r"\bwhat\s+(?:is|are)\s+[\w\s-]{0,24}\b(?:mainly|broadly|generally)\s+about\b"),
    # The verb, in both spellings and all four forms. `summarize` and `summary`
    # are keywords, but _inflected_regex only adds an optional (e)s -- so
    # "summarised", "summarising" and every -ise spelling matched nothing and
    # fell to the 0.5 catch-all, which is BELOW LLM_FALLBACK_BELOW. On a slow
    # host that turned "Summarise the main argument in two sentences." into a
    # 17s LLM call to be told `summary`; with the fallback gated off it routes
    # to search instead, which is the wrong answer rather than a slow one.
    # A shape, not a phrase list: it generalises to the spellings and tenses no
    # golden enumerates, which is why it lives here and not in _SUMMARY_KWS.
    re.compile(r"\bsummari[sz](?:e|es|ed|ing)\b"),
)

# Words a question about a whole document is made of. One that uses any other word names a
# subject ("summarize the part on replication"), which the document's summary may not cover.
_WHOLE_WORDS_TEXT = """
what whats is are was were does do did has have can could would you please i me my we us our
the a an this that it its these those of in on for from to and by with about as
summarize summarise summarized summarised summarizing summarising summary summaries synopsis
overview outline recap gist tldr tl dr brief briefly describe explain give tell show say says
cover covers covered covering discuss discusses talk talks
main key central core major important big picture high level overall general generally mainly
broadly theme themes topic topics point points idea ideas takeaway takeaways message argument
arguments thesis purpose
document doc book article paper pdf page text file story post video recording transcript
author writer library collection documents books articles papers
all across whole entire everything content contents
short quick quickly simple terms one two three four five few sentence sentences paragraph
paragraphs bullet bullets line lines word words
"""
_WHOLE_DOCUMENT_WORDS: frozenset[str] = frozenset(_WHOLE_WORDS_TEXT.split())


# Title words that say what kind of document it is, not what it is about.
_KINDS = r"(?:user |reference )?(?:manual|guide|handbook|docs|documentation|readme)"
_KIND_ONLY = re.compile(rf"(?:the )?{_KINDS}|home|introduction|overview")

# What a request for the document's summary, and nothing more particular, is made of.
_REQUEST_TEXT = """
what whats is are does can could would you please i me us the a an of in on for to and about
give tell get want brief describe explain all
"""
_REQUEST_WORDS: frozenset[str] = frozenset(_REQUEST_TEXT.split())
_ASKS = frozenset({"what", "whats", "tell", "brief", "describe", "explain"})
_AS_IT_IS_TEXT = """
this it its summarize summarise summary overview synopsis recap gist tldr tl dr cover covers
main key points ideas takeaways document doc book article paper pdf video whole entire
"""
_AS_IT_IS_WORDS: frozenset[str] = _REQUEST_WORDS | frozenset(_AS_IT_IS_TEXT.split())
_THE_DOCUMENT = re.compile(r"\b(?:this|the) (?:document|doc|book|article|paper|pdf|video)\b")


def document_name(title: str) -> str:
    """What people call a document: "The Manual - Omarchy" is "omarchy", a subtitle is dropped."""
    plain = re.sub(r"^\[[^\]]*\]\s*|\.(?:pdf|docx|txt|md|epub)$", "", title.strip().lower())
    parts = [part.strip() for part in re.split(r":| [-\u2013] ", plain)]
    name = next((part for part in parts if part and not _KIND_ONLY.fullmatch(part)), parts[0])
    return re.sub(r"^(?:the|an?) ", "", name)


def _title_as_this_document(question: str, title: str) -> str:
    """The question with the document's own title, subtitle or not, read as "this document"."""
    name = document_name(re.split(r" [|\u2014] ", title)[0])
    if len(name) < 3:
        return question.lower()
    called = rf"\b(?:the )?{re.escape(name)}(?: {_KINDS})?(?!\w)"
    return re.sub(called, "this document", question.lower())


def _words(question: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", re.sub(r"['\u2019]", "", question))


def _only_asks_for_the_document(question: str) -> bool:
    """ "Give a brief about this document": a request with the document named, and nothing else.

    A leftover "it" or "this" is something said earlier ("is it in the book?").
    """
    rest = _words(_THE_DOCUMENT.sub(" ", question, count=1))
    named = _THE_DOCUMENT.search(question) is not None
    return named and _REQUEST_WORDS.issuperset(rest) and not _ASKS.isdisjoint(rest)


def wants_the_summary_as_it_is(question: str, title: str = "", follow_up: bool = False) -> bool:
    """True when the stored summary is the answer: no length, form or angle is asked for.

    In a follow-up only a named document counts: "summarize it" may mean the last answer.
    """
    called = _title_as_this_document(question, title)
    if follow_up and not _THE_DOCUMENT.search(called):
        return False
    return asks_about_the_whole(question, title) and _AS_IT_IS_WORDS.issuperset(_words(called))


def asks_about_the_whole(question: str, title: str = "") -> bool:
    """True when a question asks only what a document, or the library, is about."""
    question = _title_as_this_document(question, title)
    if not matches_summary_request(question):
        return _only_asks_for_the_document(question)
    return all(word in _WHOLE_DOCUMENT_WORDS or word.isdigit() for word in _words(question))


# "chart" and "graph" are left out as verbs and as graph-the-structure; "figure out" and "big
# picture" are idioms, and a Docker or disk image is not one to look at.
_IMAGE_WORD = re.compile(
    r"\b(?:images?|(?<!big )pictures?|photos?|photographs?|figures?(?! out\b)|fig\.?(?= ?\d)|"
    r"diagrams?|screenshots?|illustrations?|flowcharts?|infographics?|"
    r"(?:the|this|that|these|those) (?:charts?|graphs?|plots?|drawings?))\b"
)
_NOT_A_PICTURE = re.compile(
    r"\b(?:docker|container|base|disk|system|oci|vm|self|public|brand)[ -]images?\b"
)


def asks_about_an_image(question: str) -> bool:
    """True when answering needs what an image in the documents shows."""
    return mentions(_NOT_A_PICTURE.sub(" ", question.lower()), _IMAGE_WORD)


_RELATIONAL_KWS: frozenset[str] = frozenset(
    {
        # Explicit relationship words
        "relation between",
        "relationship between",
        "connection between",
        "what is the relationship",
        # "what <relation verb>" — a family, completed. The set already held
        # connects/links while "ties" existed only as the noun "ties between", so
        # "What ties X to Y?" matched nothing and fell through to search.
        "what connects",
        "what links",
        "what ties",
        "what relates",
        "what binds",
        "what joins",
        # "related to" / "connected to"
        "related to",
        "connected to",
        "associated with",
        "link between",
        "ties between",
        "bond between",
        "interaction between",
    }
)

# Question openers, not relationship words. They carry graph queries that name no
# relation word, and removing them cost graph recall 0.9231 -> 0.6154, so they still
# route to relational -- but below LLM_FALLBACK_BELOW, and below any keyword or shape:
# "How does X compare with Y" is a comparison, and "How does the filter work?" a lookup.
_RELATIONAL_OPENERS: frozenset[str] = frozenset(
    {"how are", "how is", "how do", "how does", "how did"}
)

# Some intents are a sentence shape, not a phrase. These carry the questions that
# state an intent WITHOUT its keyword -- a comparison with no "compare", a
# relation with no "connect" -- which fell through to search: on the adversarial
# routing set, comparative recall was 0.29 and graph 0.33 while both held perfect
# precision, the signature of a trigger that only fires on its own word.
#
# Slots are bounded and stop at "?" so a shape cannot span two questions. Each
# one names a structure, never a subject: what a user calls their own topics is
# not enumerable, which is the whole reason keywords ran out.
_COMPARATIVE_SHAPES: tuple[re.Pattern[str], ...] = (
    # "Which of X and Y ...", "which one of X or Y ..." -- choosing between
    # named alternatives is a comparison whatever verb follows.
    re.compile(r"\bwhich (?:one )?of\b[^?]{0,70}\b(?:and|or)\b"),
    # "if I had to choose between X and Y", "deciding between X and Y".
    re.compile(
        r"\b(?:choose|choosing|chose|decide|deciding|pick|picking|select|prefer)\b"
        r"[^?]{0,30}\bbetween\b"
    ),
    # A bare polar question containing "or" is NOT a shape. "Does the author
    # mention Alice or her sister?" and "Was it built in 1895 or later?" are
    # lookups, and a shape firing at 0.8 puts them above the LLM fallback with
    # no recourse. Explicit choices are covered above; the ambiguous rest is
    # exactly what the fallback is for.
    # Two subjects and a verb of (dis)agreement: "where do X and Y disagree",
    # "the points where A and B diverge". The family completed the way the
    # relation verbs were -- `differ` was already a keyword, its siblings were
    # not.
    re.compile(
        r"\b(?:and|or)\b[^?]{0,50}\b(?:disagree|agrees?|agreed|diverge[sd]?|"
        r"converge[sd]?|overlaps?|conflict|clash)\b"
    ),
)

_RELATIONAL_SHAPES: tuple[re.Pattern[str], ...] = (
    # A verb of position before "between": "what sits between X and Y", "what
    # lies between them". Bare `between ... and` is a range -- "how many years
    # passed between 1895 and 1900", "the steps between installing and running"
    # -- and claiming those at 0.8 denied them the LLM fallback.
    re.compile(r"\b(?:sits?|lie|lies|stands?|comes?|falls?|goes)\s+between\b"),
    # The relation-verb family, extended from "what connects" to the same verbs
    # used in the middle of a sentence: "X leads into Y", "how A feeds into B".
    re.compile(
        r"\b(?:leads?|led|feeds?|fed|flows?|points?|ties?|links?|connects?|relates?|"
        r"contributes?|builds?|follows?)\s+(?:in)?to\b"
    ),
    # "What does X have to do with Y" -- an idiom whose slots are the subjects,
    # matched as a shape for the same reason "what is <this> <noun> about" is.
    re.compile(r"\b(?:have|has|had|having)\s+to\s+do\s+with\b"),
    # A path between two things: "from X through to Y", "from A into B". Plain
    # "from X to Y" is deliberately excluded -- it is how page and date ranges
    # are written, and it would take ordinary lookups into the graph route.
    re.compile(r"\bfrom\b[^?]{0,60}\b(?:through to|into|onto|towards?)\b"),
)

_COMPARATIVE_KWS: frozenset[str] = frozenset(
    {
        # Explicit comparison
        "compare",
        "comparison",
        "compare and contrast",
        "contrast",
        # Difference. The word forms are listed rather than a "differ" stem
        # because matching is word-boundary anchored, and they are what catches a
        # comparison of named subjects: the set previously held only the pronoun
        # phrasings ("how do THEY differ"), so "How are Penelope and Minerva
        # different?" matched nothing here and fell to the relational openers.
        "differ",
        "differs",
        "different",
        "difference between",
        "differences between",
        "what distinguishes",
        # Similarity
        "similarity",
        "similarities",
        "similarities between",
        "what do they have in common",
        "in common",
        "alike",
        "similar to",
        # Versus
        "versus",
        "vs.",
        "vs ",
        # Better/worse
        "better than",
        "worse than",
        "superior to",
        "inferior to",
    }
)

# Generative-synthesis requests ("write a kids story based on ...", "turn this
# into a poem"). These match no question keyword and would otherwise fall to the
# exploratory catch-all at 0.5, deferring to the LLM classifier -- which mislabels
# them teach_back/notes and routes AWAY from retrieval, so the grounding content is
# never fetched. They are open-ended generation grounded in the corpus: route to
# search_node with confidence high enough to skip the LLM.
_GENERATIVE_KWS: frozenset[str] = frozenset(
    {
        "write a",
        "write an",
        "write me",
        "write us",
        "generate a",
        "generate an",
        "create a",
        "create an",
        "compose a",
        "compose an",
        "compose me",
        "make up a",
        "make me a",
        "draft a",
        "draft an",
        "draft me",
        "turn this into",
        "turn it into",
        "turn these into",
        "tell me a story",
        "tell a story",
    }
)

_FACTUAL_KWS: frozenset[str] = frozenset(
    {
        # Who
        "who is",
        "who was",
        "who are",
        "who were",
        "who did",
        # What
        "what is",
        "what was",
        "what are",
        "what were",
        "what does",
        "what did",
        "what happened",
        "what happens",
        # Where / When
        "where is",
        "where was",
        "where are",
        "when did",
        "when was",
        "when is",
        "when does",
        # How (quantitative)
        "how many",
        "how much",
        "how long",
        "how often",
        "how old",
        # Lists and definitions
        "list all",
        "list the",
        "name all",
        "name the",
        "define",
        "definition of",
        # Description and explanation
        "describe",
        "explain",
        "what is the meaning",
        "what does it mean",
        # Examples
        "give an example",
        "examples of",
        "what are examples",
        # Which / other specifiers
        "which",
        "what year",
        "what time",
        "discuss",
        "talk about",
    }
)


# A keyword only routes when nothing negates it. "I don't need the whole
# overview, just tell me what year it was published" asked for a fact and got a
# summary, because `overview` matched and the `don't` in front of it did not
# count. Negation is a rule about the sentence, not a phrase to add to a list:
# any of these markers governing any keyword suppresses that occurrence.
_NEGATION_RE = re.compile(
    r"\b(?:not|no|never|none|don'?t|doesn'?t|didn'?t|won'?t|can'?t|cannot|"
    r"skip|forget|omit|avoid|besides|rather than|instead of|other than|without)\b"
)

# Negation reaches only to the end of its own clause. Without this, "I don't
# understand this document, can you summarise it?" would read as a negated
# summary request, when the negation governs `understand` and the request that
# follows the comma is exactly what it asks for.
_CLAUSE_BREAK_RE = re.compile(r"[,;:.!?]|\bbut\b|\bjust\b|\bhowever\b|\balthough\b|\byet\b")

# How far back a negation reaches inside its clause, in words. Five covers
# "don't give me the long summary" without spanning a whole sentence.
_NEGATION_WINDOW_WORDS = 5


def _is_negated_at(text: str, start: int) -> bool:
    """True when a negation governs the keyword occurrence beginning at *start*."""
    prefix = text[:start]
    breaks = list(_CLAUSE_BREAK_RE.finditer(prefix))
    clause = prefix[breaks[-1].end() :] if breaks else prefix
    recent = " ".join(clause.split()[-_NEGATION_WINDOW_WORDS:])
    return bool(_NEGATION_RE.search(recent))


def mentions(text: str, pattern: re.Pattern[str]) -> bool:
    """True when *pattern* matches somewhere it is not negated.

    Every occurrence has to be negated for the mention to be suppressed: "no
    summary of chapter 1, give me the summary of chapter 2" still asks for a
    summary.
    """
    return any(not _is_negated_at(text, m.start()) for m in pattern.finditer(text))


@lru_cache(maxsize=512)
def _inflected_regex(keyword: str) -> re.Pattern[str]:
    """A keyword on word boundaries, allowing its own plural.

    The summary keywords are written singular and must catch the plural --
    "outline" has to match "outlines", "central theme" has to match "central
    themes". Plain substring matching did that and much more: `gist` is inside
    register, registry and logistics, so "How do I register a new account?"
    routed to summary at confidence 0.9, above the threshold where the LLM
    would have corrected it.
    """
    return re.compile(rf"\b{re.escape(keyword)}(?:e?s)?\b")


def mentions_substring(text: str, keyword: str) -> bool:
    """A keyword occurrence, in its own right and not negated."""
    return any(
        not _is_negated_at(text, m.start()) for m in _inflected_regex(keyword).finditer(text)
    )


@lru_cache(maxsize=512)
def _kw_regex(kw: str) -> re.Pattern[str]:
    """Word-boundary matcher for one keyword.

    Bare `kw in question` matches inside a longer word: "ties between" is a
    substring of "similari|ties between", which routed every "similarities
    between X and Y" question to relational. The boundary is only asserted on the
    side where the keyword itself ends in a word character, so entries like
    "vs " and "vs." keep matching what they were written to match.
    """
    pre = r"(?<![a-z0-9])" if kw[:1].isalnum() else ""
    post = r"(?![a-z0-9])" if kw[-1:].isalnum() else ""
    return re.compile(pre + re.escape(kw) + post)


def matches_summary_request(question: str) -> bool:
    """True when the question asks for the document as a whole.

    The one predicate for "is this a summary request". `qa.py` decides whether to
    attach the executive summary from this plus a few looser words; keeping that
    a superset of this is what stops the two from disagreeing, as they did when
    each carried its own list and "Recap the document" was a summary to one and a
    search to the other.
    """
    q = question.lower()
    return any(mentions_substring(q, kw) for kw in _SUMMARY_KWS) or any(
        mentions(q, p) for p in _SUMMARY_PATTERNS
    )


def _best_match(question: str, keywords: frozenset[str]) -> str | None:
    """Longest keyword matching *question* on word boundaries, or None."""
    hits = [kw for kw in keywords if mentions(question, _kw_regex(kw))]
    return max(hits, key=len) if hits else None


def classify_intent_heuristic(question: str) -> tuple[str, float]:
    """Pure function — no imports from other app layers.

    Rules in priority order (first match wins). At or above LLM_FALLBACK_BELOW
    the heuristic decides; below it the LLM does, where the host can afford it.
      teach_back / notes_gap / notes             0.95
      summary                                    0.9
      relational / comparative keyword           0.85
      comparative / relational shape             0.8
      relational opener ("how does ...")         0.6
      generative ("write a story based on ...")  0.75 — the LLM mislabels these
      factual opener ("what is", "which", ...)   0.6
      exploratory catch-all                      0.5

    Returns:
        (intent_str, confidence_float)
    """
    q = question.lower()

    if any(kw in q for kw in _TEACH_BACK_KWS):
        return ("teach_back", 0.95)
    if any(kw in q for kw in _NOTES_GAP_KWS):
        return ("notes_gap", 0.95)
    if any(kw in q for kw in _NOTES_KWS):
        return ("notes", 0.95)
    if matches_summary_request(question):
        return ("summary", 0.9)
    # Relational and comparative share a confidence; the more specific keyword wins,
    # so set order never decides between them.
    relational = _best_match(q, _RELATIONAL_KWS)
    comparative = _best_match(q, _COMPARATIVE_KWS)
    # A shape decides only when neither family matched a keyword: a keyword names
    # the intent outright, a shape infers it from structure, and an inference
    # must not outrank a statement.
    comparative_shape = any(mentions(q, p) for p in _COMPARATIVE_SHAPES)
    relational_shape = any(mentions(q, p) for p in _RELATIONAL_SHAPES)
    if relational or comparative:
        if comparative and (relational is None or len(comparative) >= len(relational)):
            return ("comparative", 0.85)
        return ("relational", 0.85)
    if comparative_shape or relational_shape:
        # Comparative first: "which of X and Y" is also "between X and Y" read
        # loosely, and choosing between two things is the narrower reading.
        return ("comparative" if comparative_shape else "relational", 0.8)
    # An opener says a question was asked, not which kind, so it ranks below every
    # keyword and shape and leaves the decision to the LLM where one may run.
    if _best_match(q, _RELATIONAL_OPENERS):
        return ("relational", OPENER_CONFIDENCE)
    # Before factual, so a generative request keeps bypassing the LLM.
    if any(kw in q for kw in _GENERATIVE_KWS):
        return ("exploratory", 0.75)
    if any(kw in q for kw in _FACTUAL_KWS):
        return ("factual", OPENER_CONFIDENCE)
    return ("exploratory", 0.5)


# Below this the heuristic is guessing and the LLM decides. Shared so the chat
# graph and anything measuring it cannot drift apart.
LLM_FALLBACK_BELOW = 0.7

# A route guessed from a question opener. Below the threshold so the LLM decides
# wherever it may run: "Which is cheaper, the salt tax or the window tax?" opens
# like "Which chapter introduces the filter?".
OPENER_CONFIDENCE = 0.6


def should_use_llm_fallback(confidence: float) -> tuple[bool, str]:
    """(ask the LLM classifier, why) for THIS host.

    Lives here rather than in the chat node for the same reason
    `resolve_context_budget` lives in the packer: one predicate, so the graph
    and anything measuring the graph cannot drift apart.

    The gate is the same measured host fact as the keep-warm loop and the
    context budget -- `local_inference_is_slow()` -- rather than a third
    threshold that could disagree with them. Unmeasured is not slow, so a host
    nothing is known about keeps the shipped behaviour.

    Why a classifier call is worth gating at all: it is not a rounding error
    against the answer on a host like this. Measured on an i7-8850H with the
    model already resident (`/api/ps` showed one model, no load), `classify_node`
    spent 17.02s of a 50.12s question to return `summary` -- the label the
    heuristic had already returned at 0.50.

    The cost is real and is NOT hidden: below the threshold the heuristic is
    guessing, and on a slow host the guess stands. Both arms, priced on the model
    in `chat_model`, are in `docs/eval-coverage.md`;
    `QA_INTENT_LLM_FALLBACK_ON_SLOW_HOST` buys the rescues back.
    """
    if confidence >= LLM_FALLBACK_BELOW:
        return (False, "heuristic confident")

    from app.config import get_settings  # noqa: PLC0415
    from app.services import model_keepwarm  # noqa: PLC0415

    if get_settings().QA_INTENT_LLM_FALLBACK_ON_SLOW_HOST:
        return (True, "heuristic below threshold")
    if model_keepwarm.local_inference_is_slow():
        probe = model_keepwarm.measured_probe_seconds()
        return (
            False,
            f"slow host (probe {probe:.1f}s)" if probe is not None else "slow host",
        )
    return (True, "heuristic below threshold")


# The classifier prompt as a contract plus what this model needed to follow it.
# The bare-topic rule carries a corpus entity as its example, which is the
# hardcoded-example rule's own counter-case: the observation is real, so it is
# tagged rather than deleted, and the example goes when the matrix says the rule
# holds without it.
INTENT_CLASSIFY_SPEC = PromptSpec(
    task="intent",
    contract=(
        "The user has asked a question about their documents. Decide how to "
        "look the answer up. Reply with exactly one word: "
        "summary, factual, relational, comparative, or exploratory. "
        "Use 'summary' ONLY when the user explicitly asks to summarize, or "
        "for an overview of a whole body of work. Breadth of scope is not a "
        "request for a summary. "
        "Use 'factual' for questions about specific people, facts, concepts, "
        "or entities, even if phrased as what they 'discuss' or 'explain'. "
        "A bare topic or entity name with no verb is 'factual', whatever the scope."
    ),
    accommodations=(
        Accommodation(
            id="bare_topic_example",
            kind="example",
            text="For example, a two-word product name on its own is 'factual', not 'summary'.",
            introduced_for="ollama/llama3.2",
            because=(
                "a bare entity name under scope='all' classified as 'summary', "
                "returning the library summary instead of what the library says "
                "about that entity"
            ),
            drop_when="the matrix shows bare topics classified as factual without it",
        ),
    ),
)


async def _llm_classify_fallback(question: str, default: str, scope: str = "all") -> str:
    """Call LiteLLM to classify intent when heuristic confidence < 0.7.

    Chooses only among the retrieval intents; see _MODE_INTENTS for why the
    interactive modes are the heuristic's alone to pick. Falls back to 'factual'
    (not `default`) when the LLM is offline or returns anything unrecognised or
    out of bounds — because factual is the safest retrieval mode.

    Args:
        question: raw user question
        default: the heuristic's best guess (used only for logging)
        scope: 'single' (one document) or 'all' (entire library)

    Returns:
        one of _LLM_SELECTABLE_INTENTS
    """
    from app.services.llm import get_llm_service  # noqa: PLC0415

    # Scope says WHERE to look, never WHAT is being asked. It used to add
    # "especially when scope is the entire library" to the summary rule, which made
    # every bare topic under scope='all' classify as `summary`: "Apache Iceberg"
    # returned the library summary (or a "being generated" placeholder) instead of
    # what the library says about Iceberg. The same query scoped to one document
    # correctly returned `factual`.
    scope_hint = (
        "The user is searching their ENTIRE document library (all content)."
        if scope == "all"
        else "The user is searching a SINGLE specific document."
    )
    try:
        content = await get_llm_service().complete(
            messages=[
                {
                    "role": "system",
                    "content": f"{scope_hint} " + render_for(INTENT_CLASSIFY_SPEC, "chat"),
                },
                {"role": "user", "content": question},
            ],
            temperature=0.0,
        )
        result = content.strip().lower().strip("\"'`.,:;!?*")
        if result in _LLM_SELECTABLE_INTENTS:
            logger.debug(
                "intent LLM: %r → %s (heuristic default was %s)", question[:60], result, default
            )
            return result
        if result in _MODE_INTENTS:
            logger.info(
                "intent LLM chose the interactive mode %r for a plain question; "
                "modes are keyword-gated, using 'factual'",
                result,
            )
            return "factual"
        logger.debug("intent LLM returned unrecognised %r, falling back to 'factual'", result)
        return "factual"
    except Exception:
        logger.warning(
            "intent LLM classification failed (LLM unavailable or model error),"
            " defaulting to 'factual'",
            exc_info=True,
        )
        return "factual"
