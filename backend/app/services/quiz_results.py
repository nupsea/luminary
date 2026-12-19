"""A finished quiz's results: score, calibration, traps, sections to revisit and what is retaken.
Pure, over the rows a quiz holds."""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence

from app.models import QuizAttemptModel, QuizItemModel, QuizOptionModel, QuizQuestionModel
from app.schemas.quiz import QuizCalibration, QuizResults, QuizRevisit, QuizTrapStat

_CONFIDENCES = ("sure", "think", "guess")


def needs_retake(outcome: str, confidence: str | None) -> bool:
    """Missed, partly right, or right on a guess: asked again in the retake round."""
    return outcome != "correct" or confidence == "guess"


def _calibration(answered: Sequence[QuizAttemptModel]) -> list[QuizCalibration]:
    return [
        QuizCalibration(
            confidence=c,  # type: ignore[arg-type]
            answered=sum(1 for a in answered if a.confidence == c),
            correct=sum(1 for a in answered if a.confidence == c and a.outcome == "correct"),
        )
        for c in _CONFIDENCES
    ]


def _score_pct(answered: Sequence[QuizAttemptModel]) -> float | None:
    if not answered:
        return None
    return round(100 * sum(a.score for a in answered) / len(answered), 1)


def summarise(
    questions: Sequence[QuizQuestionModel],
    items: dict[str, QuizItemModel],
    options: dict[str, list[QuizOptionModel]],
    attempts: dict[int, QuizAttemptModel],
    headings: dict[str, str],
) -> QuizResults:
    answered = [attempts[q.position] for q in questions if q.position in attempts]
    return QuizResults(
        answered=len(answered),
        total=len(questions),
        correct=sum(1 for a in answered if a.outcome == "correct"),
        score_pct=_score_pct(answered),
        calibration=_calibration(answered),
        traps=_traps(answered, options),
        revisit=_revisit(answered, items, headings),
        retake_count=sum(1 for a in answered if needs_retake(a.outcome, a.confidence)),
    )


def _revisit(
    answered: Sequence[QuizAttemptModel], items: dict[str, QuizItemModel], headings: dict[str, str]
) -> list[QuizRevisit]:
    """Sections with an answer that was not fully right, most missed first."""
    missed = Counter(
        section
        for a in answered
        if a.outcome != "correct" and (section := items[a.item_id].section_id)
    )
    return [
        QuizRevisit(section_id=s, heading=headings.get(s, ""), missed=n)
        for s, n in missed.most_common()
    ]


def _traps(
    answered: Sequence[QuizAttemptModel], options: dict[str, list[QuizOptionModel]]
) -> list[QuizTrapStat]:
    """Per trap, how often a wrong option of that kind was shown and how often it was picked."""
    shown: Counter[str] = Counter()
    picked: Counter[str] = Counter()
    for attempt in answered:
        selected = set(attempt.selected_option_ids)
        for option in options[attempt.item_id]:
            if option.trap:
                shown[option.trap] += 1
                picked[option.trap] += option.id in selected
    return [QuizTrapStat(trap=t, shown=n, picked=picked[t]) for t, n in shown.most_common()]
