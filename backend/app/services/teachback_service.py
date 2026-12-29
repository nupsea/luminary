"""Teach-back: grade a learner's explanation of a card against its source passage.

The evaluation, its rubric, the FSRS write-back and the correction card that
follows a misconception. `routers/study.py` holds only the endpoints.
"""

import asyncio
import json
import logging
import re
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_session_factory
from app.exceptions import DependencyUnavailable, NotFound
from app.models import (
    ChunkModel,
    FlashcardModel,
    MisconceptionModel,
    ReviewEventModel,
    TeachbackResultModel,
)
from app.repos.document_repo import DocumentRepo
from app.repos.flashcard_repo import FlashcardRepo
from app.repos.study_repo import StudyRepo
from app.schemas.study import (
    RubricCompletenessResponse,
    RubricDimensionResponse,
    TeachbackResponse,
    TeachbackResultItem,
    TeachbackResultsBatchResponse,
    TeachbackRubricResponse,
)
from app.services.background import fire_and_forget, task_registry
from app.services.fsrs_service import get_fsrs_service
from app.services.llm import get_llm_service
from app.services.llm_json import parse_llm_json_object, salvage_llm_json_object
from app.services.misconceptions import (
    PASSING_TEACHBACK_SCORE,
    resolve_for_flashcard,
)

logger = logging.getLogger(__name__)

# Background task set -- strong refs prevent GC (same pattern as feynman_service.py)
_background_tasks = task_registry(__name__)


def _fire_and_forget(coro) -> None:  # type: ignore[no-untyped-def]
    fire_and_forget(coro, _background_tasks, label="study background task")


# Serialize background teachback evaluations to avoid SQLite "database is locked"
# when multiple concurrent tasks try to write (invariant I-1).
_teachback_eval_sem = asyncio.Semaphore(1)


# Teach-back grades what the learner wrote against the material, and it had two
# defects the flashcard path already paid for.
#
# It never saw the source. The evaluator was given the card's answer and the
# student's explanation, so it graded against a reference that may itself be
# ungrounded -- measured on a real library, 26% of cards quoting anything quoted
# text absent from their document. `source_chunk_ids` makes the passage
# recoverable, so the passage is what the explanation is graded against and the
# card's answer is context rather than truth.
#
# And the axis was undefined: "score 0 to 100" with nothing anchoring it. An
# undefined axis is answered with whatever is agreeable -- that is what returned
# `atomicity 1.0000` on a set that was two thirds multi-point answers. The bands
# below say what each score means, and the evaluator has to quote the passage for
# its accuracy claim, which is the one thing it cannot produce from memory.
#
# Two more, found on a real run (2026-09-09):
#
# It never saw the question. The template interpolated passage, card answer and
# explanation, so `completeness` -- "how much of what the passage covers the
# student said" -- was measured against the whole passage rather than against
# what was asked. On a card asking why personal context matters, the stored
# missing_points were "creating a personalized workflow definition (agents.md)"
# and "demonstrating the iterative checking process with /skeptical": two topics
# the question did not raise. Completeness 10/100. The question is in the prompt
# now and both `completeness` and `missing_points` are scoped to it.
#
# And `score` was a fourth integer asked for alongside the three dimensions,
# with nothing relating them. Real rows: score 0 against completeness 50, and
# score 60 against accuracy 40. The learner reads the headline and the breakdown
# as one judgment; they were two. The model is no longer asked for a score --
# `_score_from_dimensions` computes it, so the breakdown always explains it.
_TEACHBACK_SYSTEM = (
    "You grade a student's explanation against a source passage. "
    "Judge only against the passage: not against what you know about the subject. "
    "Output a JSON object with no preamble or markdown."
)

_TEACHBACK_USER_TMPL = (
    "PASSAGE (the source material):\n{source}\n\n"
    "The QUESTION the student was asked: {question}\n\n"
    "The card's answer, for reference: {answer}\n\n"
    "The student explained:\n{explanation}\n\n"
    "Judge the explanation against the passage, as an answer to that question.\n\n"
    "correct_points: what the student got right, as short phrases.\n"
    "missing_points: what the passage says IN ANSWER TO THE QUESTION and the "
    "explanation does not. Empty if the explanation covers it. Never list "
    "material the question did not ask about.\n"
    "misconceptions: claims that contradict the passage. Empty if there are none "
    "-- do not invent one to seem thorough.\n"
    "accuracy -- how much of what the student said the passage supports:\n"
    "  90-100  every claim is in the passage\n"
    "  70-89   the substance is in the passage, with one unsupported aside\n"
    "  40-69   partly supported, with a claim the passage does not back\n"
    "  1-39    mostly unsupported, or reverses what the passage says\n"
    "  0       unrelated to the passage, empty, or unintelligible\n"
    "completeness -- how much of the passage's answer TO THAT QUESTION the "
    "student gave. Material the passage covers that the question did not ask "
    "about is not missing:\n"
    "  90-100  nothing the question asked for is left out\n"
    "  70-89   the main point is there, a supporting detail is not\n"
    "  40-69   about half of what the question asked for\n"
    "  1-39    a fragment of it\n"
    "  0       nothing the question asked for\n"
    "clarity: 0-100, how clearly it was put.\n"
    "evidence: one sentence copied word for word from the PASSAGE that supports "
    "your accuracy score. Copy it exactly; do not paraphrase.\n\n"
    'Output JSON: {{"correct_points": [str], '
    '"missing_points": [str], "misconceptions": [str], '
    '"accuracy": int, "completeness": int, "clarity": int, "evidence": str}}'
)

# Field order is load-bearing. The quote goes last: the local model opens it with an
# escaped quote, loses the string boundary and swallows whatever follows, so with the
# integers after it 5 of 30 replies lost their score. Last, a broken quote costs only
# itself (`salvage_llm_json_object` keeps the pairs before it). No free-text field
# before the integers either: a `clarity_note` there was empty on 7 of 10 real
# answers and moved the scores. Re-run evals/run_teachback_eval.py before changing it.

# A passage for a *prompt*, not for a substring search. `passage_for_card` falls
# back to the whole document when a card predates `source_chunk_ids`, which is
# right for the grounding audit -- it searches the text -- and catastrophic here:
# a 700,000-character book in the evaluation prompt overruns the context window,
# and the model returns something unparseable. Measured: 2 of 4 teach-back calls
# came back HTTP 503 "unreadable evaluation" until this was bounded.
_TEACHBACK_PASSAGE_CHARS = 6000


# A discontinuous passage presented as a continuous one invites the evaluator to
# read across the join. The generation prompt already marks its seams this way;
# `passage_for_card` does not, because the grounding audit substring-searches its
# output and a marker would break a quote spanning a seam. So the marker is added
# here, where the text is only ever read by a model.
_PASSAGE_SEAM = "\n\n[...]\n\n"


async def _card_scope_passage(card: FlashcardModel, session: AsyncSession) -> str:
    """The recorded chunks narrowed to the ones this card was written from.

    `source_chunk_ids` is the whole *batch's* passage: every card produced by one
    generation call records the same list (`flashcard_generators.py`), and over
    `_CHUNK_CHAR_LIMIT` that list is windows sampled from across the document.
    Measured on this library on 2026-09-09, over the 171 cards whose quote can be
    located: a recorded passage is 6.5 chunks and the card's own run of them is
    3.7, so **38% of the text called "the passage" is material the card was not
    written from**, and 41% of those passages jump across the document.
    Completeness is scored against that text, so a learner who answered the
    question fully was marked down for not also explaining two unrelated topics.

    (81% by a stricter reading that counts only the single chunk holding the
    quote as the card's. That is not the number this removes: the chunks either
    side of a quote are its context, and a run keeps them.)

    The card's own quote locates it, and the generation gate has already checked
    that quote is verbatim: 171 of the 173 cards carrying recorded chunks name a
    sentence that is really inside one contiguous run of them. Runs rather than
    single chunks, because a quote spanning a seam is real.

    Returns "" only when the recorded chunks are already one continuous run, in
    which case the caller's fallback produces the same text. When the quote
    locates nothing, the whole recorded passage is returned with its seams
    marked: grading against too much beats grading against nothing, but the
    evaluator may not read across a gap it cannot see.
    """
    from app.services.flashcard_grounding import (  # noqa: PLC0415
        contiguous_runs,
        run_containing,
    )

    ids = [c for c in (card.source_chunk_ids or []) if isinstance(c, str)]
    # A card with no quote cannot be narrowed, but its recorded chunks are just
    # as discontinuous, so it still needs its seams marked.
    excerpt = (card.source_excerpt or "").strip()
    if len(ids) < 2:
        return ""
    runs = contiguous_runs(list(await DocumentRepo(session).chunks_by_ids(ids)))
    if len(runs) < 2:
        return ""
    matched = run_containing(runs, excerpt)
    if matched is not None:
        return _run_text(matched)
    # The quote is in none of the runs, or in more than one, so there is no
    # narrowing to do. Keep everything -- grading against too much beats grading
    # against nothing -- but stop presenting four places in a document as one
    # continuous passage.
    return _PASSAGE_SEAM.join(_run_text(run) for run in runs)


def _run_text(run: Sequence[ChunkModel]) -> str:
    return "\n\n".join(c.text for c in run if c.text)


async def _source_passage(card: FlashcardModel, session: AsyncSession) -> str:
    """The passage this card was written from, bounded for use in a prompt.

    A card with recorded chunks gets exactly those. A card without gets a window
    of its document centred on the quote it claims, which is the best available
    guess at where it came from -- and far better than grading the learner
    against the card's own answer, which is what this replaced.

    Never raises: a teach-back that cannot find its source still scores, it just
    scores against less.
    """
    from app.services.flashcard_grounding import passage_for_card  # noqa: PLC0415

    try:
        text = await _card_scope_passage(card, session) or await passage_for_card(card, session)
    except Exception:  # noqa: BLE001
        logger.warning("teachback: could not rebuild the passage for card %s", card.id)
        return ""
    return bounded_passage(text, card.source_excerpt or "")


def bounded_passage(text: str, quote: str) -> str:
    """*text* cut to what a grading prompt holds, centred on *quote* rather than taking the
    opening of the document, which is unlikely to be where the quote came from."""
    from app.services.flashcard_parsers import _normalise_for_match  # noqa: PLC0415

    if len(text) <= _TEACHBACK_PASSAGE_CHARS:
        return text
    excerpt = _normalise_for_match(quote)[:80]
    haystack = _normalise_for_match(text)
    found = haystack.find(excerpt) if excerpt else -1
    if found < 0:
        return text[:_TEACHBACK_PASSAGE_CHARS]
    # Offsets shift under normalisation, so scale back into the raw string.
    middle = int(found * len(text) / max(len(haystack), 1))
    half = _TEACHBACK_PASSAGE_CHARS // 2
    return text[max(0, middle - half) : middle + half]


def verified_evidence(parsed: dict, source: str) -> str:
    """The evaluator's quote, kept only when it is really in the passage.

    It is asked to copy a sentence rather than paraphrase, which is the one part
    of its answer it cannot produce from memory. An unverifiable quote is dropped
    rather than shown: presenting it would be the product vouching for a sentence
    it could not find.
    """
    from app.services.flashcard_parsers import excerpt_is_verbatim  # noqa: PLC0415

    evidence = str(parsed.get("evidence") or "").strip()
    if not evidence or not source:
        return ""
    return evidence if excerpt_is_verbatim(evidence, source) else ""


# What the headline score is made of. Accuracy leads because a teach-back that
# states something the passage does not support is worse than one that stops
# short: the learner is being asked to say what is true, not to say everything.
#
# Clarity carries no weight. It is the one dimension with no passage behind it --
# nothing grounds it, and it scored 6/100 on an explanation whose own
# correct_points named two right concepts. A number the evaluator produces out of
# taste may describe an answer; it may not grade one. It is still shown.
_SCORE_WEIGHTS: dict[str, float] = {"accuracy": 0.6, "completeness": 0.4}

# Below this, a dimension is not a partial answer but a missing one, and no
# weighted mean may carry it to a pass. The two cases that bracket the floor:
# accuracy 100 with completeness 20 -- everything the student said was right and
# it was a fifth of the answer, which must not pass -- and accuracy 70 with
# completeness 50, the substance with a supporting detail missing, which must.
# The mean alone passes both (68 and 62); the floor is what separates them.
_DIMENSION_FLOOR = 40


def _score_from_dimensions(parsed: dict) -> int | None:
    """The headline score, computed from the dimensions the learner is shown.

    It used to be a fourth integer asked for beside them, and nothing related the
    four. Across the 90 stored verdicts carrying a breakdown, 24 of them (27%)
    have a headline **outside the range their own two dimensions bracket** --
    `score` 85 under 95/90, `score` 75 over 60/50 -- which no weighting of the
    two can produce, so the disagreement is not a matter of the weights chosen
    here. Five of those told the learner "Good explanation!" and scheduled the
    card as known while both dimensions failed. The panel prints the breakdown
    directly beneath the headline, so a reader takes one for the explanation of
    the other; they were two opinions.

    None when a dimension is missing or out of range, which fails the parse and
    costs the reply a retry. A score assembled from numbers nobody produced is a
    measurement that did not happen; the same rule `_rubric_from_evaluation`
    follows for the breakdown.
    """
    scores: dict[str, int] = {}
    for key in _SCORE_WEIGHTS:
        value = parsed.get(key)
        if isinstance(value, bool) or not isinstance(value, int):
            return None
        if not 0 <= value <= 100:
            return None
        scores[key] = value
    weighted = round(sum(scores[k] * w for k, w in _SCORE_WEIGHTS.items()))
    if min(scores.values()) < _DIMENSION_FLOOR:
        return min(weighted, PASSING_TEACHBACK_SCORE - 1)
    return weighted


def _rubric_from_evaluation(parsed: dict, evidence: str) -> dict | None:
    """The three-dimension rubric, read off the one grounded judgment above.

    Two of these three produce the headline score (`_score_from_dimensions`);
    clarity is shown and does not.

    It used to be a second LLM call, and that call was handed the card's answer
    as its source material -- so the rubric the learner reads graded them
    against the card rather than against the document, which is the defect the
    evaluation prompt was rewritten to fix. Asking one call for both costs one
    round trip where a teach-back used to cost two, and leaves the learner one
    judgment to disagree with instead of two that can contradict each other.

    Returns None rather than a filled-in default when a dimension is missing or
    out of range: a rubric assembled from numbers nobody produced is a
    measurement that did not happen. The null case already renders
    (InlineTeachbackFeedback.tsx) and says the rubric is unavailable.
    """
    scores: dict[str, int] = {}
    for key in ("accuracy", "completeness", "clarity"):
        value = parsed.get(key)
        if isinstance(value, bool) or not isinstance(value, int):
            return None
        if not 0 <= value <= 100:
            return None
        scores[key] = value
    missed = parsed.get("missing_points")
    return {
        # The verified quote, never the raw one: an unverifiable sentence is
        # dropped by verified_evidence rather than shown as the reason for a score.
        "accuracy": {"score": scores["accuracy"], "evidence": evidence},
        "completeness": {
            "score": scores["completeness"],
            "missed_points": missed if isinstance(missed, list) else [],
        },
        # No comment: the evaluator is asked for a number here and nothing else,
        # for the reason recorded next to the prompt. An empty string says "no
        # remark", which is what happened -- never a sentence assembled here.
        "clarity": {"score": scores["clarity"], "evidence": ""},
    }


_CORRECTION_SYSTEM = (
    "You are a flashcard generator creating a targeted correction card. "
    "Output a JSON object with no markdown."
)

# This asked for a `source_excerpt` while supplying no source, so every quote it
# produced was necessarily invented -- the same defect as `fill_gaps`, which wrote
# cards from a section heading. The passage is supplied now and the card goes
# through the same grounding gate as every other card.
_CORRECTION_USER_TMPL = (
    "PASSAGE (the source material):\n{source}\n\n"
    "The student has this misconception: {misconception}\n"
    'The card\'s answer to "{question}" is: {answer}\n\n'
    "Write one correction flashcard addressing that misconception, using only "
    "what the passage says. The answer is a single sentence. "
    "source_excerpt is copied word for word from the PASSAGE -- copy it exactly, "
    "do not paraphrase, and do not write one if the passage does not support the "
    "card.\n"
    'Output JSON: {{"question": str, "answer": str, "source_excerpt": str}}'
)


def _score_to_rating(score: int) -> str:
    """Map teach-back score (0-100) to FSRS rating for spaced repetition."""
    if score >= 80:
        return "good"
    if score >= 60:
        return "hard"
    return "again"


def _latest_attempt_per_card(
    rows: Sequence[TeachbackResultModel],
) -> list[TeachbackResultModel]:
    """One row per card: the latest attempt, which is the verdict that stands.

    A card can be answered more than once in a run -- that is the whole point of
    "Answer this one again". Counting every attempt made the same question
    appear twice in the summary and averaged a score the learner had already
    replaced into the one they are shown: a 10 improved to a 45 read as two
    cards averaging 27.5, and the run's card count exceeded the cards in it.

    The earlier attempts are kept, never deleted. They are the record of how the
    learner got there; they are just not the verdict.
    """
    latest: dict[str, TeachbackResultModel] = {}
    for row in sorted(rows, key=lambda r: (r.created_at, r.id)):
        latest[row.flashcard_id] = row
    return list(latest.values())


def latest_event_per_card(
    events: Sequence[ReviewEventModel],
) -> list[ReviewEventModel]:
    """One review event per card: the latest, which is the grade that stands.

    The recall arm's twin of `_latest_attempt_per_card`. A card can be graded
    more than once in a sitting, and the summary counts cards, not grades.
    """
    latest: dict[str, ReviewEventModel] = {}
    for event in sorted(events, key=lambda e: (e.reviewed_at, e.id)):
        latest[event.flashcard_id] = event
    return list(latest.values())


def teachback_tally(
    rows: Sequence[TeachbackResultModel],
) -> tuple[int, int, float | None, int]:
    """(cards_reviewed, cards_correct, accuracy_pct, pending) over latest attempts.

    accuracy_pct is None while any card's standing attempt is still being
    scored: a mean over the ones that happen to have finished is a number for a
    run that is not over. It is never defaulted to 0.0 -- an unscored card is
    unscored, not a zero (see `_parse_teachback_response`).
    """
    latest = _latest_attempt_per_card(rows)
    pending = sum(1 for tb in latest if tb.status == "pending")
    scores = [tb.score for tb in latest if tb.status == "complete" and tb.score is not None]
    accuracy = None if pending else (round(sum(scores) / len(scores), 1) if scores else 0.0)
    return len(latest), sum(1 for sc in scores if sc >= 60), accuracy, pending


async def _is_first_attempt(
    session: AsyncSession,
    tb_row: TeachbackResultModel,
) -> bool:
    """True when no earlier attempt on this card exists in this session."""
    if tb_row.session_id is None:
        return True
    return not await StudyRepo(session).has_earlier_attempt(tb_row)


async def _finalize_session_tally_if_ready(
    session: AsyncSession,
    session_id: str,
) -> None:
    """Recompute session tally once the last pending teach-back completes.

    Called from the background evaluator after writing a teach-back result.
    No-op if the session hasn't been ended yet, or if there are still pending
    evaluations (they will trigger the final update themselves).
    """
    repo = StudyRepo(session)
    sess = await repo.find_session(session_id)
    if sess is None or sess.ended_at is None:
        return

    tb_rows = await repo.list_teachback_results(session_id)
    if not tb_rows:
        return
    if any(tb.status == "pending" for tb in tb_rows):
        return

    reviewed, correct, accuracy, _pending = teachback_tally(tb_rows)
    sess.cards_reviewed = reviewed
    sess.cards_correct = correct
    sess.accuracy_pct = accuracy
    logger.info(
        "Study session tally finalized",
        extra={
            "session_id": session_id,
            "cards_reviewed": sess.cards_reviewed,
            "cards_correct": sess.cards_correct,
            "accuracy_pct": sess.accuracy_pct,
        },
    )


async def _read_passage(card_id: str) -> str:
    """The card's passage, read in its own short-lived session.

    The background evaluator must not share a session with its caller (I-1), and
    holding one across the LLM call that follows starves concurrent writers.
    """
    async with get_session_factory()() as read_session:
        card = await FlashcardRepo(read_session).find(card_id)
        return await _source_passage(card, read_session) if card is not None else ""


async def grade(source: str, question: str, answer: str, explanation: str) -> dict | None:
    """The teach-back verdict on *explanation*, judged against *source*; None when unreadable."""
    prompt = _TEACHBACK_USER_TMPL.format(
        source=source or "(the source passage could not be recovered)",
        question=question,
        answer=answer,
        explanation=explanation,
    )
    return await _evaluate_teachback_llm(prompt, explanation)


_WORD = re.compile(r"[a-z0-9]{4,}")
# fmt: off
_FUNCTION_WORDS = frozenset(
    [
        "that", "this", "with", "from", "have", "they", "their", "them", "which", "what", "when",
        "also", "than", "were", "been", "into", "does", "about", "there", "these", "those",
    ]
)
# fmt: on


def content_words(text: str) -> set[str]:
    return {w for w in _WORD.findall(text.lower()) if w not in _FUNCTION_WORDS}


def _keep_points_said(parsed: dict, explanation: str) -> bool:
    """Drop correct points the student never said; False when a pass named points and none survive.

    The local evaluator copies the card's reference answer into `correct_points`: an unrelated
    explanation scored 100 that way, its one "correct point" the card's answer word for word.
    A point counts as said when half its content words are in the explanation: a learner's
    paraphrase keeps the key terms, an unrelated explanation shares none (both cases in
    test_teachback_rubric.py). A pass that names no points carries no such evidence and stands.
    """
    named = parsed["correct_points"]
    said = content_words(explanation)
    points = [p for p in named if _said(p, said)]
    parsed["correct_points"] = points
    return bool(points) or not named or parsed["score"] < PASSING_TEACHBACK_SCORE


def _said(point: str, explanation_words: set[str]) -> bool:
    words = content_words(point)
    return bool(words) and 2 * len(words & explanation_words) >= len(words)


async def _store_verdict(
    session: AsyncSession,
    tb_row: TeachbackResultModel,
    *,
    card_id: str,
    session_id: str | None,
    rating: str,
    verdict: dict,
) -> bool:
    """Complete the row and, on a first attempt, schedule the card. Returns whether it did."""
    for field, value in verdict.items():
        setattr(tb_row, field, value)
    tb_row.status = "complete"

    # FSRS is scheduled by the FIRST attempt on this card in this
    # session, and by no later one. A re-answer is written after the
    # panel has shown the expected answer and the points that were
    # missed, so what the learner says the second time is partly the
    # product's own text handed back -- scheduling on it would let
    # material we supplied set the retention interval. The later
    # attempt is still stored, still scored, and still what the
    # summary reads; it just does not move the card's schedule.
    first_attempt = await _is_first_attempt(session, tb_row)
    if first_attempt:
        # ReviewEventModel so end_session tallies include this card, one per card per session;
        # added first so the schedule's commit carries it.
        if session_id:
            session.add(
                ReviewEventModel(
                    id=str(uuid.uuid4()),
                    session_id=session_id,
                    flashcard_id=card_id,
                    rating=rating,
                    is_correct=rating != "again",
                )
            )
        await get_fsrs_service().schedule(card_id, rating, session)

    # Self-heal session tally: if the parent session has already
    # been ended by the user (e.g. they navigated away mid-eval)
    # and this was the last pending evaluation, recompute
    # cards_correct / accuracy_pct on the session row so session
    # history reflects the final scores.
    if session_id:
        await _finalize_session_tally_if_ready(session, session_id)
    return first_attempt


async def _evaluate_teachback_bg(
    tb_id: str,
    card_id: str,
    card_answer: str,
    card_document_id: str,
    card_question: str,
    user_explanation: str,
    session_id: str | None = None,
) -> None:
    """Background coroutine: evaluate teach-back and update the row.

    Uses its own DB session (invariant I-1: no shared AsyncSession across tasks).
    After scoring, creates an FSRS review + ReviewEventModel so teach-back
    results feed into spaced repetition and session progress stats.

    Exactly one LLM call stands between the learner submitting and the verdict
    appearing. It used to be two, and three on a card scored under 60 -- which
    is the card a learner most wants an answer on -- all of them serial and all
    of them finishing before the row flipped to "complete". The rubric is now
    read off this call (`_rubric_from_evaluation`) and the correction card is
    written afterwards by `_teachback_correction_bg`, because the learner never
    sees that card during the run they are waiting in. Ollama yields at the
    granularity of one completed call (I-31), so the only lever on this wait is
    how many calls it contains.
    """
    logger.info("Teachback bg task started for %s", tb_id)

    source = await _read_passage(card_id)
    # The one call on the critical path. The rubric comes out of it rather than
    # out of a second call of its own.
    parsed = await grade(source, card_question, card_answer, user_explanation)
    if parsed is None:
        await _mark_teachback_error(tb_id)
        return
    score = parsed.get("score", 0)
    correct_points: list[str] = _string_list(parsed.get("correct_points"))
    missing_points: list[str] = _string_list(parsed.get("missing_points"))
    misconceptions: list[str] = _string_list(parsed.get("misconceptions"))

    # A correction card asserts the student is wrong about something. The
    # evaluator has to have quoted the passage before the product will say that:
    # if it could not produce a sentence that is really there, its misconception
    # list is not grounded in anything, and the card it seeds would carry an
    # invented quote of its own.
    evidence = verified_evidence(parsed, source)
    rubric_dict = _rubric_from_evaluation(parsed, evidence)
    rating = _score_to_rating(score)

    # Serialize DB writes to avoid SQLite "database is locked" (invariant I-1)
    async with _teachback_eval_sem:
        session_factory = get_session_factory()
        async with session_factory() as session:
            try:
                # Update the pending row
                tb_row = await StudyRepo(session).find_teachback(tb_id)
                if tb_row is None:
                    logger.error("Teachback row %s disappeared", tb_id)
                    return

                first_attempt = await _store_verdict(
                    session,
                    tb_row,
                    card_id=card_id,
                    session_id=session_id,
                    rating=rating,
                    verdict={
                        "score": score,
                        "correct_points": correct_points,
                        "missing_points": missing_points,
                        "misconceptions": misconceptions,
                        "rubric_json": rubric_dict,
                    },
                )

                await session.commit()
                logger.info(
                    "Teachback bg evaluated",
                    extra={
                        "teachback_id": tb_id,
                        "score": score,
                        "fsrs_rating": rating,
                        "rescheduled": first_attempt,
                        "rubric": rubric_dict is not None,
                    },
                )

            except Exception:
                logger.exception("Teachback background evaluation failed for %s", tb_id)
                try:
                    await session.rollback()
                    tb_row = await StudyRepo(session).find_teachback(tb_id)
                    if tb_row:
                        tb_row.status = "error"
                        await session.commit()
                except Exception:  # noqa: BLE001
                    logger.exception("Failed to mark teachback %s as error", tb_id)
                return

    # The verdict is on screen by here. What follows costs another LLM call and
    # produces a card the learner meets in a later run, so it is not something
    # they should wait on.
    if score < 60 and misconceptions:
        _queue_correction(
            tb_id=tb_id,
            card_id=card_id,
            card_document_id=card_document_id,
            user_explanation=user_explanation,
            misconceptions=misconceptions,
            source=source,
            evidence=evidence,
        )


def _queue_correction(
    *,
    tb_id: str,
    card_id: str,
    card_document_id: str,
    user_explanation: str,
    misconceptions: list[str],
    source: str,
    evidence: str,
) -> None:
    if not evidence:
        logger.info(
            "teachback %s: misconceptions reported without a verifiable quote; no correction card",
            tb_id,
        )
        return
    _fire_and_forget(
        _teachback_correction_bg(
            tb_id=tb_id,
            card_id=card_id,
            card_document_id=card_document_id,
            user_explanation=user_explanation,
            misconceptions=misconceptions,
            source=source,
        )
    )


async def _teachback_correction_bg(
    tb_id: str,
    card_id: str,
    card_document_id: str,
    user_explanation: str,
    misconceptions: list[str],
    source: str,
) -> None:
    """Record the misconceptions and seed a correction card, after the verdict.

    Split out of `_evaluate_teachback_bg` because it was the third serial LLM
    call in front of a learner watching a spinner, for a card that only appears
    in a later run. Failing here costs the correction card and nothing else --
    the teach-back row is already complete and committed.
    """
    factory = get_session_factory()
    async with factory() as read_session:
        correction_card = await FlashcardRepo(read_session).find(card_id)
    if correction_card is None:
        return

    # Background: the verdict is already on screen, so nobody is waiting for
    # this. Unmarked, it held the runtime's only slot after the run ended and
    # blocked the next interactive call -- saving a note awaits the tagger
    # (notes.py), so a learner who finished practising and typed a note watched
    # it hang on "Saving..." behind a card they will not see for days.
    payload = await _llm_correction_card_payload(
        card=correction_card,
        misconception=misconceptions[0],
        source=source,
        background=True,
    )

    # Serialize DB writes to avoid SQLite "database is locked" (invariant I-1)
    async with _teachback_eval_sem:
        async with factory() as session:
            try:
                if card_document_id:
                    for m_text in misconceptions:
                        session.add(
                            MisconceptionModel(
                                id=str(uuid.uuid4()),
                                document_id=card_document_id,
                                flashcard_id=card_id,
                                user_answer=user_explanation,
                                error_type="misconception",
                                correction_note=m_text,
                            )
                        )
                if payload is not None:
                    await _insert_correction_flashcard(
                        card=correction_card,
                        payload=payload,
                        session=session,
                        source=source,
                    )
                await session.commit()
            except Exception:
                logger.exception("Teachback correction card failed for %s", tb_id)
                await session.rollback()


async def _mark_teachback_error(tb_id: str) -> None:
    """Flag a teachback row as failed so the UI offers a retry."""
    try:
        async with get_session_factory()() as session:
            row = await StudyRepo(session).find_teachback(tb_id)
            if row:
                row.status = "error"
                await session.commit()
    except Exception:  # noqa: BLE001
        logger.exception("Failed to mark teachback %s as error", tb_id)


async def _evaluate_teachback_llm(prompt: str, explanation: str) -> dict | None:
    """Run the teachback evaluation, retrying once on an unparseable or unfounded reply.

    Temperature 0: sampled, the same explanation scored 30 on one submission and
    94 on the next. The retry samples, because a greedy retry repeats the reply
    that just failed.
    """
    llm = get_llm_service()
    for attempt, temperature in ((1, 0.0), (2, None)):
        raw = await llm.generate(prompt=prompt, system=_TEACHBACK_SYSTEM, temperature=temperature)
        parsed = _parse_teachback_response(raw)
        if parsed is None:
            logger.warning("Teachback evaluation unparseable (attempt %d/2)", attempt)
        elif not _keep_points_said(parsed, explanation):
            logger.warning("Teachback pass named nothing the student said (attempt %d/2)", attempt)
        else:
            return parsed
    return None


def _string_list(value: object) -> list[str]:
    """Whatever the model put in a list-of-strings field, as a list of strings.

    Local models nest these: `misconceptions` came back as `[["a", "b"]]` on a
    real card, and nothing downstream survived it. The row's JSON column stored
    the nested list, and then `TeachbackResultItem` -- which declares
    `list[str]` -- failed validation, so GET /teachback/results answered 500.
    That is not one card losing its verdict: the panel polls every card of the
    run in one batch, so a single nested list took out the whole run's feedback.
    The misconception rows failed to insert separately, SQLite refusing to bind
    a list as `correction_note`.

    One level of nesting is flattened and scalars are stringified, because that
    is what the model meant. Empty strings are dropped. Nothing is invented: a
    field that holds nothing usable yields an empty list, which is what an
    evaluator that named no misconceptions is saying.
    """
    if isinstance(value, str):
        return [value] if value.strip() else []
    if not isinstance(value, list):
        return []
    out: list[str] = []
    for item in value:
        if isinstance(item, list):
            out.extend(s for s in (str(i).strip() for i in item) if s)
        elif item is not None and not isinstance(item, dict):
            text = str(item).strip()
            if text:
                out.append(text)
    return out


def _unescape_bare_quotes(raw: str) -> str:
    """Repair `"evidence": \\"...\\"`, the local model's usual way of quoting the passage.

    Only for a reply that has already failed to parse: inside a valid string `: \\"` is
    a legitimate escape. The quote it recovers is still checked against the passage.
    """
    raw = re.sub(r'(":\s*)\\"', r'\1"', raw)
    return re.sub(r'\\"(\s*[,}])', r'"\1', raw)


def _parse_teachback_response(raw: str) -> dict | None:
    """Parse the teachback rubric from an LLM completion. None when unparseable.

    Never substitute a zero for a failed parse: the learner reads that as "you
    got nothing right", it drags the session average down, and _score_to_rating
    feeds it to FSRS as a failed card.

    The list fields are normalised here rather than at each use: this is the one
    place the model's output enters the system, and everything downstream --
    the response schema, the JSON columns, the misconception rows -- is typed
    for `list[str]`. See `_string_list`.
    """
    # The dimensions are required below whichever of these produced the object.
    parsed = (
        parse_llm_json_object(raw)
        or parse_llm_json_object(_unescape_bare_quotes(raw))
        or salvage_llm_json_object(raw)
    )
    if parsed is None:
        logger.warning("Failed to parse teachback JSON", extra={"raw": raw[:2000]})
        return None
    # Overwrites any `score` the model volunteered unasked, which is the point:
    # the headline has to be a function of the breakdown printed under it.
    score = _score_from_dimensions(parsed)
    if score is None:
        logger.warning("Teachback reply carried no usable dimensions", extra={"raw": raw[:2000]})
        return None
    parsed["score"] = score
    for field in ("correct_points", "missing_points", "misconceptions"):
        parsed[field] = _string_list(parsed.get(field))
    return parsed


async def _llm_correction_card_payload(
    card: FlashcardModel,
    misconception: str,
    source: str = "",
    *,
    background: bool = False,
) -> dict | None:
    """Run the LLM call for a correction flashcard -- no DB I/O.

    Split out from _generate_correction_flashcard so the LLM round-trip can
    happen OUTSIDE the SQLite write transaction. Holding the write lock during
    an LLM call starves concurrent HTTP inserts past the busy_timeout.

    `background` marks the call as work nobody is waiting for, which is true
    once the teach-back verdict is already on screen. The runtime serves one
    call at a time, so an unmarked call here holds the only slot against
    whatever the learner does next -- and what they do next may itself be
    waiting on the model. The sync /teachback endpoint passes False, because
    there the learner is holding an open request for this exact card.
    """
    llm = get_llm_service()
    prompt = _CORRECTION_USER_TMPL.format(
        source=source or "(the source passage could not be recovered)",
        misconception=misconception,
        question=card.question,
        answer=card.answer,
    )
    raw = await llm.generate(prompt=prompt, system=_CORRECTION_SYSTEM, background=background)
    cleaned = raw.strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        cleaned = "\n".join(lines[1:-1]) if len(lines) > 2 else cleaned

    try:
        data = json.loads(cleaned)
    except (json.JSONDecodeError, ValueError):
        logger.warning("Failed to parse correction flashcard JSON")
        return None

    if not isinstance(data, dict):
        return None
    return data


def _restates_question(candidate: str, original: str) -> bool:
    """Whether a correction card hands back the question it was correcting.

    Word-set Jaccard over the whole question. The deck's duplicate rules are too loose
    here: a correction is about its card's passage by design, so it shares names and
    context. Bracketed: "What did she think regarding cleaning up in the cottage..."
    returned as "What did Snow White think regarding..." is 0.83; "What distinguishes
    spaced repetition from massed practice?" correcting "What is spaced repetition?"
    is 0.43.
    """

    def words(text: str) -> set[str]:
        return {w for w in re.sub(r"[^\w\s]", "", text.lower()).split() if len(w) > 2}

    a, b = words(candidate), words(original)
    return bool(a and b) and len(a & b) / len(a | b) >= 0.6


async def _insert_correction_flashcard(
    card: FlashcardModel,
    payload: dict,
    session: AsyncSession,
    source: str = "",
) -> str | None:
    """Insert a correction flashcard row -- caller must have the LLM payload.

    Returns None when the card fails the same grounding gate every other card
    passes. This path used to ask for a `source_excerpt` while supplying no
    source, so the quote was invented by construction and went into the deck
    under a "Source" heading.
    """
    from app.services.flashcard_parsers import card_rejection, grounding_state  # noqa: PLC0415

    question = payload.get("question") or f"Correction: {card.question}"
    answer = payload.get("answer") or card.answer
    excerpt = str(payload.get("source_excerpt") or "").strip()
    verdict = card_rejection(question, answer, excerpt, source)
    if verdict:
        logger.info("teachback: dropped correction card (%s): %r", verdict[1], question[:80])
        return None
    if _restates_question(question, card.question):
        logger.info("teachback: dropped correction card (repeats its card): %r", question[:80])
        return None

    new_id = str(uuid.uuid4())
    correction = FlashcardModel(
        id=new_id,
        document_id=card.document_id,
        chunk_id=card.chunk_id,
        question=question,
        answer=answer,
        source_excerpt=excerpt,
        grounding=grounding_state(excerpt, source),
        source_chunk_ids=card.source_chunk_ids,
        fsrs_state="new",
        fsrs_stability=0.0,
        fsrs_difficulty=0.0,
        due_date=datetime.now(UTC),
        reps=0,
        lapses=0,
    )
    # correction card persisted in caller's session; commit is caller's responsibility
    session.add(correction)
    # Without this the card exists but cannot be found: flashcard search reads the
    # FTS index, and a card that never enters it is invisible to every query.
    await FlashcardRepo(session).sync_fts(correction)
    return new_id


async def _generate_correction_flashcard(
    card: FlashcardModel,
    misconception: str,
    session: AsyncSession,
) -> str | None:
    """LLM-generate and persist a correction flashcard.

    Kept for the sync /teachback endpoint which already runs outside the
    background semaphore path. New code should call the split helpers so the
    LLM call happens outside the DB transaction.
    """
    source = await _source_passage(card, session)
    payload = await _llm_correction_card_payload(card, misconception, source)
    if payload is None:
        return None
    return await _insert_correction_flashcard(card, payload, session, source)


def _rubric_response(rubric: dict | None) -> TeachbackRubricResponse | None:
    if rubric is None:
        return None
    try:
        return TeachbackRubricResponse(
            accuracy=RubricDimensionResponse(**rubric["accuracy"]),
            completeness=RubricCompletenessResponse(**rubric["completeness"]),
            clarity=RubricDimensionResponse(**rubric["clarity"]),
        )
    except (KeyError, TypeError, ValueError):
        return None


async def evaluate_now(
    session: AsyncSession, flashcard_id: str, user_explanation: str
) -> TeachbackResponse:
    """Grade an explanation inside the request. Tracks misconceptions."""
    # One session for the result row, misconceptions and correction card, so they commit together.
    card = await FlashcardRepo(session).find(flashcard_id)
    if card is None:
        raise NotFound("Flashcard not found")

    source = await _source_passage(card, session)
    parsed = await grade(source, card.question, card.answer, user_explanation)
    if parsed is None:
        raise DependencyUnavailable(
            "The model returned an unreadable evaluation. Please try again."
        )
    score = parsed.get("score", 0)
    correct_points: list[str] = _string_list(parsed.get("correct_points"))
    missing_points: list[str] = _string_list(parsed.get("missing_points"))
    misconceptions: list[str] = _string_list(parsed.get("misconceptions"))

    # The rubric comes out of the call above, not a second one of its own. See
    # _rubric_from_evaluation for what that call was grading against before.
    rubric_dict = _rubric_from_evaluation(parsed, verified_evidence(parsed, source))

    session.add(
        TeachbackResultModel(
            id=str(uuid.uuid4()),
            flashcard_id=card.id,
            user_explanation=user_explanation,
            score=score,
            correct_points=correct_points,
            missing_points=missing_points,
            misconceptions=misconceptions,
            rubric_json=rubric_dict,
        )
    )

    correction_card_id: str | None = None
    if score < 60 and misconceptions:
        # Note-sourced cards have no document to attach a misconception to.
        if card.document_id:
            for m_text in misconceptions:
                session.add(
                    MisconceptionModel(
                        id=str(uuid.uuid4()),
                        document_id=card.document_id,
                        flashcard_id=card.id,
                        user_answer=user_explanation,
                        error_type="misconception",
                        correction_note=m_text,
                    )
                )
        correction_card_id = await _generate_correction_flashcard(
            card=card,
            misconception=misconceptions[0],
            session=session,
        )

    # this legacy path skips FSRS scheduling, so the resolve-on-good-review hook
    # in fsrs_service never fires here -- resolve passing scores explicitly
    if score >= PASSING_TEACHBACK_SCORE:
        await resolve_for_flashcard(session, card.id)

    await session.commit()
    logger.info(
        "Teachback evaluated",
        extra={"flashcard_id": card.id, "score": score, "misconceptions": len(misconceptions)},
    )
    return TeachbackResponse(
        score=score,
        correct_points=correct_points,
        missing_points=missing_points,
        misconceptions=misconceptions,
        correction_flashcard_id=correction_card_id,
        rubric=_rubric_response(rubric_dict),
    )


async def submit(
    session: AsyncSession,
    flashcard_id: str,
    user_explanation: str,
    session_id: str | None,
) -> str:
    """Store a pending result and grade it in the background. Returns the result id."""
    card = await FlashcardRepo(session).find(flashcard_id)
    if card is None:
        raise NotFound("Flashcard not found")

    if session_id:
        study_sess = await StudyRepo(session).find_session(session_id)
        if study_sess and study_sess.mode != "teachback":
            study_sess.mode = "teachback"

    tb_id = str(uuid.uuid4())
    session.add(
        TeachbackResultModel(
            id=tb_id,
            flashcard_id=card.id,
            user_explanation=user_explanation,
            score=0,
            correct_points=[],
            missing_points=[],
            misconceptions=[],
            status="pending",
            session_id=session_id,
        )
    )
    await session.commit()
    logger.info("Teachback async submitted: id=%s flashcard=%s", tb_id, card.id)

    # The evaluator opens its own sessions (I-1).
    _fire_and_forget(
        _evaluate_teachback_bg(
            tb_id=tb_id,
            card_id=card.id,
            card_answer=card.answer,
            card_document_id=card.document_id,
            card_question=card.question,
            user_explanation=user_explanation,
            session_id=session_id,
        )
    )
    return tb_id


async def results(
    session: AsyncSession, *, ids: list[str] | None = None, session_id: str | None = None
) -> TeachbackResultsBatchResponse:
    """Results by id or for a study session. A pending or failed one carries no verdict."""
    rows = await StudyRepo(session).teachback_results_with_cards(ids=ids, session_id=session_id)
    items: list[TeachbackResultItem] = []
    for tb, question, expected_answer in rows:
        complete = tb.status == "complete"
        items.append(
            TeachbackResultItem(
                id=tb.id,
                status=tb.status,
                flashcard_id=tb.flashcard_id,
                question=question or "",
                expected_answer=expected_answer or "",
                score=tb.score if complete else None,
                correct_points=_string_list(tb.correct_points) if complete else [],
                missing_points=_string_list(tb.missing_points) if complete else [],
                misconceptions=_string_list(tb.misconceptions) if complete else [],
                rubric=_rubric_response(tb.rubric_json) if complete else None,
                user_explanation=tb.user_explanation if complete else None,
            )
        )
    return TeachbackResultsBatchResponse(results=items)
