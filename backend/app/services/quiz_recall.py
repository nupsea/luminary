"""Free-recall quiz items: the sections they may be asked in, and an answer graded against its
passage by the teach-back grader. Text the question or the passage supplies earns nothing
(product-integrity.md): it is cut before the grader reads the answer (I-92)."""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from app.exceptions import DependencyUnavailable, NotFound
from app.models import ChunkModel, QuizItemModel, QuizModel, QuizOptionModel
from app.repos.quiz_repo import QuizRepo
from app.repos.retention_repo import RetentionRepo
from app.schemas.quiz import QuizRecallGrading
from app.services import quiz_builder, retention, teachback_service
from app.services.flashcard_units import bare_passage
from app.services.misconceptions import PASSING_TEACHBACK_SCORE
from app.types import QuizOutcome

HELD_OUT = (
    "Every section here is held out of recall quizzes, so that what you remember of them can be "
    "compared with what you remember of the sections quizzed."
)

_TOKEN = re.compile(r"[\w']+")

# A run this long copied from the passage was pasted, not recalled: a definition recalled word for
# word runs to about a dozen words (the 11-word log definition in test_quiz_recall.py), a pasted
# passage to sentences of 15 and more.
PASSAGE_RUN = 15
# Five words of the question in a row restate it ("does replication keep on several machines").
STEM_RUN = 5


@dataclass(frozen=True)
class Credited:
    """The learner's own part of an answer, and how many words were cut as supplied."""

    text: str
    supplied_words: int


def _tokens(text: str) -> list[re.Match[str]]:
    return list(_TOKEN.finditer(text))


def _covered(answer: Sequence[str], supplied: Sequence[str], run: int) -> set[int]:
    """Positions in *answer* inside a run of *run* or more words that *supplied* also holds."""
    if len(supplied) < run:
        return set()
    grams = {tuple(supplied[i : i + run]) for i in range(len(supplied) - run + 1)}
    covered: set[int] = set()
    for i in range(len(answer) - run + 1):
        if tuple(answer[i : i + run]) in grams:
            covered.update(range(i, i + run))
    return covered


def credited(answer: str, stem: str, passage: str) -> Credited:
    """*answer* with every run copied from the passage or the stem cut out."""
    found = _tokens(answer)
    words = [m.group().lower() for m in found]

    def lowered(text: str) -> list[str]:
        return [m.group().lower() for m in _tokens(text)]

    cut = _covered(words, lowered(passage), PASSAGE_RUN) | _covered(words, lowered(stem), STEM_RUN)
    if not cut:
        return Credited(answer.strip(), 0)
    # The text after a word (its punctuation, the space) goes with it.
    kept = [answer[: found[0].start()]]
    for i, match in enumerate(found):
        if i not in cut:
            end = found[i + 1].start() if i + 1 < len(found) else len(answer)
            kept.append(answer[match.start() : end])
    return Credited(re.sub(r"\s+", " ", "".join(kept)).strip(), len(cut))


def has_words(text: str) -> bool:
    return bool(_TOKEN.search(text))


def _stems(text: str) -> set[str]:
    # Five letters fold "replays" and "replayed", "restart" and "restarts" together.
    return {w[:5] for w in teachback_service.content_words(text)}


def on_question(points: Sequence[str], stem: str, answer: str) -> list[str]:
    """The points that bear on what was asked: a true sentence about another part of the passage
    is not part of the answer. The grader credited "the leader sends each change to its
    followers" against a question on crash recovery; that point shares no stem with the question
    or its answer, while a paraphrase of the answer shares its terms (test_quiz_recall.py)."""
    asked = _stems(stem) | _stems(answer)
    return [p for p in points if _stems(p) & asked]


def outcome_for(
    score: int, named: Sequence[str], correct_points: Sequence[str]
) -> tuple[QuizOutcome, float]:
    """The grader's 0-100 as a quiz outcome: passing is correct, nothing right is wrong. A score
    resting only on points about something else is nothing right; a pass naming no points stands,
    as in teach-back."""
    if named and not correct_points:
        return "wrong", 0.0
    if score >= PASSING_TEACHBACK_SCORE:
        return "correct", score / 100
    if score == 0 or not correct_points:
        return "wrong", score / 100
    return "partial", score / 100


async def sections_drawn_on(
    session: AsyncSession, document_id: str, chunks: Sequence[ChunkModel]
) -> list[str]:
    """Recall is judged by retention against sections not quizzed (`docs/metrics.md`), so each
    section in scope is drawn once, at random, and only those drawn on are asked about."""
    on = []
    for section_id in dict.fromkeys(c.section_id for c in chunks if c.section_id):
        arm = await retention.assign_arm(
            session, "free_recall", document_id, section_id, [section_id]
        )
        if arm == "on":
            on.append(section_id)
    await session.commit()
    return on


async def held_out(session: AsyncSession, quiz: QuizModel) -> int:
    """How many sections in a recall quiz's scope it may not ask about (drawn off); 0 otherwise."""
    if quiz.question_kinds != "recall":
        return 0
    try:
        sections = await quiz_builder.scope_sections(
            session,
            quiz.document_id,
            quiz.scope_type,  # type: ignore[arg-type]
            quiz.scope_ref,
        )
    except NotFound:
        # A re-parse or re-detection can retire the scope; the quiz and its results still stand.
        return 0
    return await RetentionRepo(session).count_off("free_recall", quiz.document_id, sections)


async def grade_answer(
    repo: QuizRepo, item: QuizItemModel, options: Sequence[QuizOptionModel], answer_text: str
) -> tuple[QuizOutcome, float, QuizRecallGrading]:
    """The grader's verdict on the learner's own words, against the item's passage. An answer
    that is only supplied text is refused without a call."""
    right = next(o for o in options if o.is_correct)
    chunks = await repo.chunks(item.source_chunk_ids)
    passage = teachback_service.bounded_passage(
        bare_passage([c.text or "" for c in chunks]), right.evidence_quote or ""
    )
    own = credited(answer_text, item.stem, passage)
    if not has_words(own.text):
        refused = QuizRecallGrading(refused="supplied", supplied_words=own.supplied_words)
        return "wrong", 0.0, refused
    parsed = await teachback_service.grade(passage, item.stem, right.text, own.text)
    if parsed is None:
        raise DependencyUnavailable(
            "The model returned an unreadable evaluation. Please try again."
        )
    points = on_question(parsed["correct_points"], item.stem, right.text)
    outcome, score = outcome_for(parsed["score"], parsed["correct_points"], points)
    return outcome, score, QuizRecallGrading(
        credited=own.text,
        supplied_words=own.supplied_words,
        score=parsed["score"],
        correct_points=points,
        missing_points=parsed["missing_points"],
        misconceptions=parsed["misconceptions"],
        evidence=teachback_service.verified_evidence(parsed, passage),
    )
