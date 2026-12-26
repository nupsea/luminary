"""Free-recall quiz items (#630): written in every engine mode, answered in the learner's own words
and graded against the passage, crediting nothing the question or the passage supplied."""

from unittest.mock import patch

import pytest
from sqlalchemy import select

from app.models import ChunkModel, QuizItemModel, QuizModel, StudyArmModel
from app.services import quiz_service, retention, teachback_service
from app.services.quiz_recall import PASSAGE_RUN, credited, on_question, outcome_for
from tests.test_quiz_api import (  # noqa: F401 -- fixtures
    StubLLM,
    _call,
    _model,
    _settle,
    library,
    stub,
)

_PASSAGE = (
    "A log is an append-only sequence of records stored on disk. Appending is fast because every "
    "write is sequential, and reads scan the log from a known offset to find what they need."
)
_STEM = "Why is appending to a log fast?"


class TestCredited:
    def test_a_definition_recalled_word_for_word_is_the_learners_own(self):
        # 11 words verbatim from the passage: memory, not a paste.
        recalled = "a log is an append-only sequence of records stored on disk"
        assert credited(recalled, _STEM, _PASSAGE).text == recalled

    def test_a_pasted_sentence_is_cut(self):
        pasted = "every write is sequential, and reads scan the log from a known offset to find"
        assert len(pasted.split()) >= PASSAGE_RUN
        own = credited(pasted, _STEM, _PASSAGE)
        assert own.text == "" and own.supplied_words >= PASSAGE_RUN

    def test_the_learners_words_around_a_paste_survive(self):
        answer = f"Because nothing seeks. {_PASSAGE}"
        assert credited(answer, _STEM, _PASSAGE).text == "Because nothing seeks."

    def test_the_question_restated_is_cut(self):
        own = credited("Why is appending to a log fast? Sequential writes.", _STEM, _PASSAGE)
        assert own.text == "Sequential writes."

    def test_an_answer_with_nothing_copied_is_untouched(self):
        assert credited("It writes in order.", _STEM, _PASSAGE).text == "It writes in order."


def test_the_graders_score_maps_to_an_outcome():
    on = ["sequential"]
    assert outcome_for(80, on, on) == ("correct", 0.8)
    assert outcome_for(40, on, on) == ("partial", 0.4)
    assert outcome_for(40, [], []) == ("wrong", 0.4)
    assert outcome_for(0, [], []) == ("wrong", 0.0)
    # A pass naming no points stands; a pass resting only on points off the question does not.
    assert outcome_for(80, [], []) == ("correct", 0.8)
    assert outcome_for(80, ["the leader sends each change"], []) == ("wrong", 0.0)


def test_a_true_point_about_another_question_is_not_credited():
    # Both cases from a real grading by the local model (#630).
    stem = "What process occurs when a database restarts after crashing to ensure consistency?"
    answer = "The log is replayed to restore the data to a consistent state."
    off = "The leader sends each change to its followers in a replication log."
    on = "On restart it replays the log so the data is consistent again."
    assert on_question([off, on], stem, answer) == [on]


class FakeGrader:
    """Records what reached the grader; scores whatever it is given 80."""

    def __init__(self) -> None:
        self.read: list[str] = []
        self.points = ["handles it with care"]

    async def __call__(self, source, question, answer, explanation):
        self.read.append(explanation)
        return {
            "score": 80,
            "correct_points": self.points,
            "missing_points": [],
            "misconceptions": [],
            "evidence": "",
        }


@pytest.fixture
def private_mode():
    with patch.object(quiz_service, "_engine_mode", return_value="private"):
        yield


@pytest.fixture
def grader():
    fake = FakeGrader()
    with patch.object(teachback_service, "grade", fake):
        yield fake


class _Pick:
    def __init__(self, arm: str) -> None:
        self.arm = arm

    def choice(self, _arms):
        return self.arm


async def _draw(library, off: set[str] = frozenset()):  # noqa: F811
    """Fix each section's free_recall arm: on, except the headings in *off*."""
    async with library["factory"]() as session:
        for s in library["sections"]:
            arm = "off" if s.heading in off else "on"
            await retention.assign_arm(
                session, "free_recall", library["doc"].id, s.id, [s.id], _Pick(arm)
            )
        await session.commit()


@pytest.fixture
async def all_on(library):  # noqa: F811
    await _draw(library)


async def _recall_quiz(library, count=2, mode="practice"):  # noqa: F811
    body = {
        "document_id": library["doc"].id,
        "question_kinds": "recall",
        "question_count": count,
        "mode": mode,
    }
    resp = await _call("POST", "/study/quizzes", json=body)
    assert resp.status_code == 201, resp.text
    await _settle()
    return (await _call("GET", f"/study/quizzes/{resp.json()['id']}")).json()


async def _passage_of(library, item_id):  # noqa: F811
    async with library["factory"]() as session:
        item = await session.get(QuizItemModel, item_id)
        rows = await session.execute(
            select(ChunkModel).where(ChunkModel.id.in_(item.source_chunk_ids))
        )
        return " ".join(c.text for c in rows.scalars())


@pytest.mark.asyncio
async def test_a_recall_quiz_is_written_in_private_mode_without_wrong_answers(
    library,  # noqa: F811
    stub,  # noqa: F811
    private_mode,
    all_on,
):
    quiz = await _recall_quiz(library)
    assert quiz["status"] == "ready" and len(quiz["questions"]) == 2
    for q in quiz["questions"]:
        assert q["kind"] == "recall" and q["level"] is None and q["select_count"] is None
        # The one option is the answer: not listed before it is revealed.
        assert q["options"] == [] and not q["revealed"]
    # Only question calls: no wrong answers, no judge, no guesses.
    assert stub.calls == stub.questions == 2


@pytest.mark.asyncio
async def test_a_pasted_passage_is_refused_and_never_graded(
    library,  # noqa: F811
    stub,  # noqa: F811
    private_mode,
    all_on,
    grader,
):
    quiz = await _recall_quiz(library, count=1)
    question = quiz["questions"][0]
    passage = await _passage_of(library, question["item_id"])

    resp = await _call(
        "POST",
        f"/study/quizzes/{quiz['id']}/answers",
        json={"position": 0, "answer_text": passage},
    )

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["outcome"] == "wrong" and body["score"] == 0
    assert body["question"]["answer"]["grading"]["refused"] == "supplied"
    assert grader.read == []


@pytest.mark.asyncio
async def test_the_grader_reads_only_the_learners_own_words(
    library,  # noqa: F811
    stub,  # noqa: F811
    private_mode,
    all_on,
    grader,
):
    quiz = await _recall_quiz(library, count=1)
    question = quiz["questions"][0]
    passage = await _passage_of(library, question["item_id"])
    answer = f"It is careful with each case. {passage}"

    resp = await _call(
        "POST",
        f"/study/quizzes/{quiz['id']}/answers",
        json={"position": 0, "answer_text": answer, "confidence": "think"},
    )

    assert resp.status_code == 200, resp.text
    assert grader.read == ["It is careful with each case."]
    body = resp.json()
    assert (body["outcome"], body["score"]) == ("correct", 0.8)
    shown = body["question"]
    assert shown["answer"]["answer_text"] == answer
    assert shown["answer"]["grading"]["credited"] == "It is careful with each case."
    # Revealed in practice: the answer and its quote.
    assert len(shown["options"]) == 1 and shown["options"][0]["quote"]


@pytest.mark.asyncio
async def test_an_exam_answer_shows_no_grading_until_the_quiz_is_finished(
    library,  # noqa: F811
    stub,  # noqa: F811
    private_mode,
    all_on,
    grader,
):
    quiz = await _recall_quiz(library, count=1, mode="exam")

    resp = await _call(
        "POST",
        f"/study/quizzes/{quiz['id']}/answers",
        json={"position": 0, "answer_text": "It writes in order."},
    )

    assert resp.status_code == 200, resp.text
    shown = resp.json()["question"]
    assert not shown["revealed"] and shown["options"] == []
    assert shown["answer"]["grading"] is None
    finished = (await _call("POST", f"/study/quizzes/{quiz['id']}/finish")).json()
    assert finished["questions"][0]["answer"]["grading"]["credited"] == "It writes in order."


@pytest.mark.asyncio
async def test_a_pass_resting_on_a_point_off_the_question_earns_nothing(
    library,  # noqa: F811
    stub,  # noqa: F811
    private_mode,
    all_on,
    grader,
):
    grader.points = ["Zebras migrate across the savanna every spring."]
    quiz = await _recall_quiz(library, count=1)

    resp = await _call(
        "POST",
        f"/study/quizzes/{quiz['id']}/answers",
        json={"position": 0, "answer_text": "Zebras migrate in spring."},
    )

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert (body["outcome"], body["score"]) == ("wrong", 0)
    assert body["question"]["answer"]["grading"]["correct_points"] == []


@pytest.mark.asyncio
async def test_without_a_model_a_card_becomes_a_recall_item(
    library,  # noqa: F811
    private_mode,
    all_on,
):
    with _model(StubLLM(fail=True)):
        quiz = await _recall_quiz(library, count=1)
    q = quiz["questions"][0]
    assert (q["kind"], q["origin"], q["stem"]) == (
        "recall",
        "cards",
        library["card"].question,
    )


@pytest.mark.asyncio
async def test_a_section_drawn_off_is_never_asked_about(library, stub, private_mode):  # noqa: F811
    await _draw(library, off={"Partitioning", "Transactions"})
    quiz = await _recall_quiz(library, count=4)
    by_heading = {s.id: s.heading for s in library["sections"]}
    asked = {by_heading[q["section_id"]] for q in quiz["questions"]}
    assert asked and asked <= {"Replication", "Consistency"}
    assert quiz["held_out_sections"] == 2


@pytest.mark.asyncio
async def test_every_section_in_scope_is_drawn_once(library, stub, private_mode):  # noqa: F811
    await _recall_quiz(library, count=1)
    first = await _arms(library)
    await _recall_quiz(library, count=1)
    assert len(first) == len(library["sections"]) and await _arms(library) == first


async def _arms(library):  # noqa: F811
    async with library["factory"]() as session:
        rows = await session.execute(
            select(StudyArmModel.section_id, StudyArmModel.arm).where(
                StudyArmModel.feature == "free_recall"
            )
        )
        return dict(rows.all())


@pytest.mark.asyncio
async def test_a_scope_held_out_whole_says_so(library, stub, private_mode):  # noqa: F811
    await _draw(library, off={"Replication"})
    section = next(s for s in library["sections"] if s.heading == "Replication")
    body = {
        "document_id": library["doc"].id,
        "question_kinds": "recall",
        "scope_type": "section",
        "scope_ref": section.id,
    }
    resp = await _call("POST", "/study/quizzes", json=body)
    await _settle()
    quiz = (await _call("GET", f"/study/quizzes/{resp.json()['id']}")).json()
    assert quiz["status"] == "error" and "held out" in quiz["error"]
    assert stub.calls == 0


@pytest.mark.asyncio
async def test_a_quiz_whose_scope_was_retired_still_opens(
    library,  # noqa: F811
    stub,  # noqa: F811
    private_mode,
    all_on,
):
    section = next(s for s in library["sections"] if s.heading == "Replication")
    body = {
        "document_id": library["doc"].id,
        "question_kinds": "recall",
        "scope_type": "section",
        "scope_ref": section.id,
        "question_count": 1,
    }
    resp = await _call("POST", "/study/quizzes", json=body)
    assert resp.status_code == 201, resp.text
    quiz_id = resp.json()["id"]
    await _settle()
    # A re-parse gives the section a new id; the quiz keeps the old one.
    async with library["factory"]() as session:
        quiz = await session.get(QuizModel, quiz_id)
        quiz.scope_ref = "retired-section"
        await session.commit()

    got = await _call("GET", f"/study/quizzes/{quiz_id}")

    assert got.status_code == 200, got.text
    assert got.json()["held_out_sections"] == 0


@pytest.mark.asyncio
async def test_each_kind_takes_its_own_answer(
    library,  # noqa: F811
    stub,  # noqa: F811
    private_mode,
    all_on,
):
    quiz = await _recall_quiz(library, count=1)
    url = f"/study/quizzes/{quiz['id']}/answers"
    bodies = [{"position": 0}, {"position": 0, "selected_option_ids": ["x"], "answer_text": "a"}]
    for body in bodies:
        assert (await _call("POST", url, json=body)).status_code == 422
