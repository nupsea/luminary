"""Chapter cards (#231): one card per study note, gated, stored held until practised."""

import json
import re
from types import SimpleNamespace

import numpy as np
import pytest
from sqlalchemy import func, select

from app.library import DEFAULT_LIBRARY
from app.models import (
    ChunkModel,
    DocumentModel,
    FlashcardModel,
    ReadingPositionModel,
)
from app.repos.flashcard_repo import FlashcardRepo
from app.repos.study_repo import DueScope, StudyRepo
from app.services import chapter_backfill, chapter_cards, llm_admission
from app.services.flashcard_chapter import (
    MAX_CHAPTER_WINDOWS,
    MAX_EVIDENCE_RESTATED,
    Book,
    Passage,
    Window,
    _evidence_restated,
    build_windows,
    card_from_reply,
)
from app.services.flashcard_prompts import CHAPTER_NOTES_SYSTEM
from app.services.flashcard_units import split_units
from tests.factories import make_card, make_chunk, make_document, make_section

DDIA = Book(title="DDIA", genre="technical")

LOG = (
    "A log is an append-only sequence of records stored on disk. "
    "Appending to a log is very efficient because every write is sequential. "
    "Finding a key by scanning the whole log takes time proportional to its length."
)
INDEX = (
    "An index is an additional structure derived from the primary data. "
    "Every index speeds up some reads but slows down every write to the database."
)


def _window(text: str, heading: str = "Storage") -> Window:
    return Window(heading=heading, text=text, chunk_ids=["c1"], units=split_units(text))


def _reply(question: str, answer: str) -> str:
    return json.dumps({"question": question, "answer": answer})


def _gate(question: str, answer: str, text: str = LOG, book: Book = DDIA) -> str:
    evidence = split_units(text)[0]
    _, why = card_from_reply(
        _reply(question, answer),
        book=book,
        window=_window(text),
        shown=evidence,
        evidence=evidence,
        document_id="d",
    )
    return why


def test_a_grounded_standalone_card_passes():
    assert _gate("What is a log in a storage engine?", "An append-only sequence of records") == "ok"


@pytest.mark.parametrize(
    ("question", "answer", "reason"),
    [
        ("A log is what", "An append-only sequence of records", "not a question"),
        ("What is a log in a storage engine?", "A replicated consensus protocol", "no sentence"),
        ("What did the study find about logs?", "An append-only sequence of records", "referent"),
    ],
)
def test_each_gate_fires(question, answer, reason):
    assert reason in _gate(question, answer)


XOR = "**XOR**, short for “eXclusive OR”, asks if one *and only one* of its inputs is true."
ASIDE = (
    "Performance optimizations As always, a lot of detail goes into making a storage engine "
    "perform well in practice."
)


def test_the_restated_evidence_ceiling():
    """Two judged cards bracket MAX_EVIDENCE_RESTATED: a right answer and a non-answer."""
    right = (
        "What does an XOR gate return when exactly one input is true?",
        "An exclusive OR (XOR) gate returns true only when exactly one of its inputs is "
        "different, not both.",
    )
    non_answer = (
        "What performance issue affects storage engines when searching for non-existent keys?",
        "They can be slow because a lot of detail goes into making the storage engine perform "
        "well in practice.",
    )
    assert _evidence_restated(right[1], XOR) < MAX_EVIDENCE_RESTATED
    assert _evidence_restated(non_answer[1], ASIDE) >= MAX_EVIDENCE_RESTATED
    assert _gate(*right, text=XOR) == "ok"
    assert "restates its evidence" in _gate(*non_answer, text=ASIDE)


def test_the_narrator_passes_only_when_the_question_names_the_book():
    text = "The narrator descended the well on metal bars made for smaller creatures."
    answer = "On metal bars made for smaller creatures"
    named = "How does the narrator of The Time Machine descend the well?"
    unnamed = "How does the narrator descend the well?"
    story = Book(title="The Time Machine", genre="narrative")
    assert _gate(named, answer, text, book=story) == "ok"
    assert _gate(unnamed, answer, text, book=story) != "ok"


def test_a_technical_book_has_no_narrator_to_name():
    """Only a story has one; elsewhere it is "the author" restated (#253)."""
    text = "The narrator explains that a function is a named sequence of statements."
    question = "According to the narrator of Think Python, what is a function?"
    answer = "A named sequence of statements"
    assert _gate(question, answer, text, Book("Think Python", "narrative")) == "ok"
    assert _gate(question, answer, text, Book("Think Python", "technical")) != "ok"


PIKE = (
    "Rob Pike says that you cannot tell where a program is going to spend its time. "
    "Bottlenecks occur in surprising places, so do not guess until you have measured."
)


@pytest.mark.parametrize(
    ("genre", "question", "answer", "why"),
    [
        ("technical", "Who says you cannot tell where a program spends its time?", "Rob Pike",
         "asks who"),
        ("technical", "Where does Rob Pike say bottlenecks occur?", "In surprising places",
         "names a person (rob pike)"),
        ("academic", "Who says you cannot tell where a program spends its time?", "Rob Pike",
         "asks who"),
        # A person is a story's subject, and in a technical book a question on the rule passes.
        ("narrative", "Who says you cannot tell where a program spends its time?", "Rob Pike",
         "ok"),
        ("technical", "Where do bottlenecks occur in a program?", "In surprising places", "ok"),
    ],
)  # fmt: skip
def test_a_technical_card_about_a_person_is_refused(genre, question, answer, why):
    book = Book(title="The Art of Unix", genre=genre, known_names="rob pike", people=("rob pike",))
    assert _gate(question, answer, PIKE, book) == why


def test_windows_drop_reference_lists_and_chunk_overlap():
    tail = LOG[-200:]
    windows = build_windows(
        [
            Passage("c1", LOG, "Logs"),
            Passage("c2", tail + " " + INDEX, "Logs"),
            Passage("c3", "[1] A. Author. In Proceedings of X, pages 1-9, 2001.\n" * 4, "Notes"),
        ]
    )
    assert len(windows) == 1
    assert windows[0].text.count("proportional to its length") == 1
    assert windows[0].chunk_ids == ["c1", "c2"]


def test_a_very_long_chapter_is_sampled_not_read_whole():
    passages = [Passage(f"c{i}", f"Section {i}. " + LOG * 25, f"H{i}") for i in range(80)]
    assert len(build_windows(passages)) == MAX_CHAPTER_WINDOWS


# -- the enrichment job -------------------------------------------------------------------

_WORD = re.compile(r"[a-z]+")


def _embed(texts: list[str]) -> list[list[float]]:
    out = []
    for t in texts:
        v = np.zeros(256, dtype=np.float32)
        for w in _WORD.findall(t.lower()):
            v[hash(w) % 256] += 1.0
        out.append((v / (np.linalg.norm(v) or 1.0)).tolist())
    return out


class _Embedder:
    encode = staticmethod(_embed)


class _FakeLLM:
    """Notes name what a window says; each card answers with its evidence's opening words."""

    def __init__(self) -> None:
        self.calls = 0
        self.foreground = 0
        self.not_ahead = 0
        self.systems: list[str] = []
        self.verdict = "yes"

    async def generate(self, prompt: str, *, system: str, **kw) -> str:
        self.calls += 1
        self.foreground += not kw.get("background")
        self.not_ahead += not llm_admission._ahead.get()
        self.systems.append(system)
        if system.startswith("You check whether a flashcard answer"):
            return json.dumps({"verdict": self.verdict})
        if system.startswith(CHAPTER_NOTES_SYSTEM):
            return json.dumps({"notes": ["A log is an append-only sequence of records."]})
        if "Evidence from the book:\n" not in prompt:
            return json.dumps({"cards": []})  # any other writer's prompt
        evidence = prompt.split("Evidence from the book:\n", 1)[1].split("\n")[0]
        return _reply("What is a log in a storage engine?", " ".join(evidence.split()[:8]))


@pytest.fixture
async def book(memory_db):
    async with memory_db.factory() as session:
        session.add(
            make_document(
                id="doc", title="DDIA", format="pdf", file_path="/tmp/ddia.pdf", stage="parsing"
            )
        )
        session.add(make_section(id="s1", document_id="doc", heading="Logs"))
        session.add(make_chunk(id="c1", document_id="doc", section_id="s1", text=LOG))
        await session.commit()
    return memory_db


@pytest.fixture
def fakes(monkeypatch):
    llm = _FakeLLM()
    import app.services.flashcard as flashcard

    monkeypatch.setattr(flashcard, "get_llm_service", lambda: llm)
    monkeypatch.setattr(chapter_cards, "get_embedding_service", lambda: _Embedder())
    return llm


async def test_the_job_writes_held_cards_outside_the_review_queue(book, fakes):
    await chapter_cards.chapter_cards_handler("doc", "job")
    # Background: stays on this machine in Hybrid mode and yields to the user; paced in Quiet
    # mode like any unattended work, but ahead of it.
    assert fakes.calls > 0 and fakes.foreground == 0 and fakes.not_ahead == 0

    async with book.factory() as session:
        cards = (await session.execute(select(FlashcardModel))).scalars().all()
        assert len(cards) == 1
        card = cards[0]
        assert (card.fsrs_state, card.due_date, card.chapter_id) == ("held", None, "s1")
        assert card.section_heading == "DDIA"
        assert card.source_chunk_ids == ["c1"]
        assert card.grounding == "verified"
        assert await StudyRepo(session).count_due(DueScope(document_ids=["doc"])) == 0


@pytest.mark.parametrize(("verdict", "stored"), [("yes", ["supported"]), ("no", [])])
async def test_a_separate_judge_drops_a_chapter_card_its_window_does_not_support(
    book, fakes, monkeypatch, verdict, stored
):
    monkeypatch.setattr(chapter_cards, "factuality_model", lambda: "judge")
    monkeypatch.setattr(chapter_cards, "effective_generation_model", lambda: "writer")
    fakes.verdict = verdict
    await chapter_cards.chapter_cards_handler("doc", "job")
    async with book.factory() as session:
        cards = (await session.execute(select(FlashcardModel))).scalars().all()
        assert [c.factuality for c in cards] == stored


async def test_a_chapter_card_stays_unchecked_when_the_judge_would_grade_its_own_writing(
    book, fakes, monkeypatch
):
    monkeypatch.setattr(chapter_cards, "factuality_model", lambda: "same")
    monkeypatch.setattr(chapter_cards, "effective_generation_model", lambda: "same")
    fakes.verdict = "no"
    await chapter_cards.chapter_cards_handler("doc", "job")
    async with book.factory() as session:
        cards = (await session.execute(select(FlashcardModel))).scalars().all()
        assert [c.factuality for c in cards] == ["unchecked"]


async def test_the_prompts_follow_the_kind_of_book(book, fakes):
    """Both steps carry the document's card genre: a technical book is never asked who (#253)."""
    from sqlalchemy import update

    async with book.factory() as session:
        await session.execute(
            update(DocumentModel)
            .where(DocumentModel.id == "doc")
            .values(form="prose", domain="technical", register="expository")
        )
        await session.commit()
    await chapter_cards.chapter_cards_handler("doc", "job")

    notes, card = fakes.systems
    assert "This is a technical book" in notes and "never about a person" in notes
    assert "Never ask who wrote, built or said something" in card


async def test_the_book_holds_only_multi_word_people(book):
    from app.models import GraphEntityModel

    async with book.factory() as session:
        entities = [("rob pike", "PERSON"), ("flink", "PERSON"), ("rob pike's rule", "CONCEPT")]
        for name, kind in entities:
            session.add(GraphEntityModel(id=name, document_id="doc", name=name, type=kind))
        await session.commit()
        built = await chapter_cards.book_for("doc", session)

    assert built.people == ("rob pike",)
    assert set(built.known_names.split(" ")) >= {"flink", "rob", "pike"}


async def test_a_rerun_skips_chapters_that_already_have_cards(book, fakes):
    await chapter_cards.chapter_cards_handler("doc", "job")
    calls = fakes.calls
    await chapter_cards.chapter_cards_handler("doc", "job")

    assert fakes.calls == calls
    async with book.factory() as session:
        assert (await session.execute(select(func.count(FlashcardModel.id)))).scalar_one() == 1


# -- writing the rest as the reader goes ---------------------------------------------------------

# Long enough that the document is not one chapter (chapters.WHOLE_DOCUMENT_CHARS).
_CHAPTER_TEXT = (LOG + " ") * 120


@pytest.fixture
async def long_book(memory_db):
    async with memory_db.factory() as session:
        session.add(
            make_document(id="bk", title="DDIA", format="pdf", file_path="/x", stage="parsing")
        )
        for i in range(5):
            sid = f"ch{i}"
            session.add(
                make_section(
                    id=sid, document_id="bk", heading=f"Chapter {i + 1}. Part", section_order=i
                )
            )
            session.add(
                make_chunk(
                    id=f"k{i}", document_id="bk", section_id=sid, text=_CHAPTER_TEXT, chunk_index=i
                )
            )
        await session.commit()
    return memory_db


async def _written(db) -> set[str]:
    async with db.factory() as session:
        return await FlashcardRepo(session).chapters_written("bk")


async def _read_at(db, section_id: str) -> None:
    async with db.factory() as session:
        session.add(ReadingPositionModel(document_id="bk", last_section_id=section_id))
        await session.commit()


async def test_ingestion_writes_only_the_first_chapters(long_book, fakes):
    await chapter_cards.chapter_cards_handler("bk", "job")
    assert await _written(long_book) == {"ch0", "ch1"}


async def test_nothing_beyond_ingestion_for_a_book_nobody_opened(long_book, fakes):
    await chapter_cards.chapter_cards_handler("bk", "job")
    assert await chapter_backfill.next_chapter() is None


async def test_the_chapter_being_read_and_the_next_come_first(long_book, fakes):
    await chapter_cards.chapter_cards_handler("bk", "job")
    await _read_at(long_book, "ch2")

    pick = await chapter_backfill.next_chapter()
    assert (pick.chapter.id, pick.ahead) == ("ch2", True)

    async with long_book.factory() as session:
        repo = FlashcardRepo(session)
        await repo.record_chapter_written("bk", "ch2", 0)
        await repo.record_chapter_written("bk", "ch3", 0)
        await session.commit()
    pick = await chapter_backfill.next_chapter()
    assert (pick.chapter.id, pick.ahead) == ("ch4", False)


async def test_a_reader_in_the_pdf_view_is_placed_by_page(long_book, fakes):
    """The PDF view saves a page and no section; reading chapter 3 there is not chapter 1."""
    from sqlalchemy import update

    await chapter_cards.chapter_cards_handler("bk", "job")
    async with long_book.factory() as session:
        for i in range(5):
            await session.execute(
                update(ChunkModel).where(ChunkModel.id == f"k{i}").values(page_number=10 * i + 5)
            )
        session.add(ReadingPositionModel(document_id="bk", last_pdf_page=25))
        await session.commit()

    pick = await chapter_backfill.next_chapter()
    assert (pick.chapter.id, pick.ahead) == ("ch2", True)


@pytest.mark.parametrize(
    ("plugged", "percent", "ahead", "blocked"),
    [
        (False, 90, False, "on battery"),
        (False, 20, True, "battery low"),
        (False, 90, True, None),
        (True, 10, False, None),
    ],
)
def test_battery_policy(monkeypatch, plugged, percent, ahead, blocked):
    battery = SimpleNamespace(percent=percent, power_plugged=plugged)
    monkeypatch.setattr(chapter_backfill.psutil, "sensors_battery", lambda: battery)
    assert chapter_backfill._battery_reason(ahead) == blocked


async def test_later_chapters_wait_while_the_learner_is_asking(monkeypatch, memory_db):
    from app.services import llm_admission

    async with llm_admission.interactive_call():
        assert await chapter_backfill._idle_reason([DEFAULT_LIBRARY]) == "in use"
    # The quiet period after the question still counts as in use.
    assert await chapter_backfill._idle_reason([DEFAULT_LIBRARY]) == "in use"


async def test_a_chapter_that_yields_no_card_is_not_written_again(long_book, fakes, monkeypatch):
    async def no_cards(*_a, **_kw):
        return []

    monkeypatch.setattr(chapter_cards, "write_chapter_cards", no_cards)

    async def now(_pick, _libraries):
        return None

    monkeypatch.setattr(chapter_backfill, "not_now", now)
    await _read_at(long_book, "ch0")
    assert (await chapter_backfill.run_once())[0] is True
    assert (await chapter_backfill.run_once())[0] is True
    assert await _written(long_book) == {"ch0", "ch1"}


async def test_a_chapter_is_never_written_twice_at_once(long_book, fakes, monkeypatch):
    import asyncio

    release = asyncio.Event()
    real = chapter_cards.write_chapter_cards

    async def slow(*a, **kw):
        await release.wait()
        return await real(*a, **kw)

    monkeypatch.setattr(chapter_cards, "write_chapter_cards", slow)
    first = asyncio.create_task(chapter_cards.chapter_cards_handler("bk", "job"))
    await asyncio.sleep(0)
    while not chapter_cards.being_written("bk"):
        await asyncio.sleep(0.01)

    # The backfill passes over the chapter ingestion is writing, waits rather than write the
    # next one alongside it, and refuses the first if handed it.
    await _read_at(long_book, "ch0")
    pick = await chapter_backfill.next_chapter()
    assert pick.chapter.id == "ch1"
    assert await chapter_backfill.not_now(pick) == "a chapter is being written"
    async with long_book.factory() as session:
        chapters = await chapter_cards.chapters_for_document("bk", "DDIA", session)
        assert await chapter_cards.write_chapter("bk", DDIA, chapters[0], session) is None

    release.set()
    await first
    assert await _written(long_book) == {"ch0", "ch1"}
    assert not chapter_cards.being_written("bk")


async def test_a_new_documents_first_chapters_come_before_the_backfill(long_book, fakes):
    """A book just added is read from its start; another book's backfill would halve its speed."""
    from datetime import UTC, datetime

    from app.models import EnrichmentJobModel

    await _read_at(long_book, "ch2")
    pick = await chapter_backfill.next_chapter()
    assert pick.ahead
    async with long_book.factory() as session:
        job = EnrichmentJobModel(
            id="j1",
            document_id="bk",
            job_type="chapter_cards",
            status="pending",
            created_at=datetime.now(UTC),
        )
        session.add(job)
        await session.commit()
        assert await chapter_backfill.not_now(pick) == "a new document's first chapters come first"
        job.status = "done"
        await session.commit()
    assert await chapter_backfill.not_now(pick) != "a new document's first chapters come first"


async def test_two_chapters_are_written_one_after_the_other(long_book, fakes, monkeypatch):
    import asyncio

    release = asyncio.Event()
    entered: list[str] = []
    real = chapter_cards.write_chapter_cards

    async def slow(*a, **kw):
        entered.append(kw["passages"][0].chunk_id)
        await release.wait()
        return await real(*a, **kw)

    monkeypatch.setattr(chapter_cards, "write_chapter_cards", slow)
    async with long_book.factory() as session:
        chapters = await chapter_cards.chapters_for_document("bk", "DDIA", session)

    async def write(chapter):
        async with long_book.factory() as session:
            return await chapter_cards.write_chapter("bk", DDIA, chapter, session)

    tasks = [asyncio.create_task(write(c)) for c in chapters[2:4]]
    while not entered:
        await asyncio.sleep(0.01)
    await asyncio.sleep(0.05)
    assert entered == ["k2"], "the second writer started alongside the first"

    release.set()
    await asyncio.gather(*tasks)
    assert entered == ["k2", "k3"]


async def test_a_machine_booted_moments_ago_with_no_question_is_quiet(monkeypatch):
    monkeypatch.setattr(chapter_backfill.time, "monotonic", lambda: 10.0)
    assert chapter_backfill._learner_quiet() is True


async def test_a_model_the_backfill_loaded_is_unloaded_when_work_runs_out(monkeypatch):
    unloaded: list[str] = []
    steps = iter([(True, "qwen3.5:4b"), (True, None), (False, None)])

    async def run_once(_libraries):
        return next(steps)

    async def unload(model):
        unloaded.append(model)

    monkeypatch.setattr(chapter_backfill, "run_once", run_once)
    monkeypatch.setattr(chapter_backfill, "_unload", unload)
    backfill = chapter_backfill.ChapterBackfill()
    assert [await backfill._step() for _ in range(3)] == [True, True, False]
    assert unloaded == ["qwen3.5:4b"]


async def test_a_model_already_loaded_is_left_for_the_learner(monkeypatch):
    unloaded: list[str] = []

    async def run_once(_libraries):
        return False, None

    async def unload(model):
        unloaded.append(model)

    monkeypatch.setattr(chapter_backfill, "run_once", run_once)
    monkeypatch.setattr(chapter_backfill, "_unload", unload)
    await chapter_backfill.ChapterBackfill()._step()
    assert unloaded == []


# -- practising a chapter --------------------------------------------------------------------


async def test_practising_a_chapter_admits_its_cards_to_review(book, fakes):
    from httpx import ASGITransport, AsyncClient

    from app.main import app

    await chapter_cards.chapter_cards_handler("doc", "job")
    async with book.factory() as session:
        assert await StudyRepo(session).due_or_unscheduled_for_document("doc") == []

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        before = (await client.get("/sections/doc/chapters")).json()["chapters"]
        practised = await client.post("/sections/doc/chapters/s1/practice")
        after = (await client.get("/sections/doc/chapters")).json()["chapters"]
        missing = await client.post("/sections/doc/chapters/nope/practice")

    assert [(c["id"], c["title"], c["cards"], c["held"], c["due"]) for c in before] == [
        ("s1", "DDIA", 1, 1, 0)
    ]
    assert practised.status_code == 200
    assert [c["fsrs_state"] for c in practised.json()] == ["new"]
    assert [(c["held"], c["due"]) for c in after] == [(0, 1)]
    assert missing.status_code == 404
    async with book.factory() as session:
        # A practised card enters as an unseen card; it is due only after a review (I-83).
        repo, scope = StudyRepo(session), DueScope(document_ids=["doc"])
        assert (await repo.count_new(scope), await repo.count_due(scope)) == (1, 0)


def test_a_draw_takes_unpractised_cards_before_practised_ones():
    import random

    cards = [SimpleNamespace(id=f"h{i}", fsrs_state="held") for i in range(5)] + [
        SimpleNamespace(id=f"r{i}", fsrs_state="review") for i in range(5)
    ]
    rng = random.Random(7)
    assert {c.id for c in chapter_cards.draw(cards, 3, rng)} <= {f"h{i}" for i in range(5)}
    seven = chapter_cards.draw(cards, 7, rng)
    assert len(seven) == 7 and {f"h{i}" for i in range(5)} <= {c.id for c in seven}
    assert len(chapter_cards.draw(cards, None, rng)) == 10
    assert len(chapter_cards.draw(cards, 50, rng)) == 10


async def test_practising_part_of_a_chapter_leaves_the_rest_new(book):
    from datetime import UTC, datetime

    from httpx import ASGITransport, AsyncClient

    from app.main import app

    async with book.factory() as session:
        for i in range(5):
            session.add(
                make_card(
                    id=f"card{i}",
                    document_id="doc",
                    chunk_id="c1",
                    question=f"Question {i}?",
                    answer="An answer.",
                    source_excerpt=LOG,
                    fsrs_state="held",
                    created_at=datetime.now(UTC),
                    chapter_id="s1",
                )
            )
        await session.commit()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        first = await client.post("/sections/doc/chapters/s1/practice", json={"count": 2})
        middle = (await client.get("/sections/doc/chapters")).json()["chapters"]
        second = await client.post("/sections/doc/chapters/s1/practice", json={"count": 3})
        after = (await client.get("/sections/doc/chapters")).json()["chapters"]
        zero = await client.post("/sections/doc/chapters/s1/practice", json={"count": 0})

    assert [c["fsrs_state"] for c in first.json()] == ["new", "new"]
    assert [(c["cards"], c["held"], c["due"]) for c in middle] == [(5, 3, 2)]
    # The second draw takes the three never practised, not the two just seen.
    assert {c["id"] for c in second.json()}.isdisjoint({c["id"] for c in first.json()})
    assert [(c["held"], c["due"]) for c in after] == [(0, 5)]
    assert zero.status_code == 422


async def test_dont_ask_for_this_book_is_remembered(book):
    from httpx import ASGITransport, AsyncClient

    from app.main import app

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        first = (await client.get("/sections/doc/chapters")).json()["ask_at_chapter_end"]
        off = await client.put("/sections/doc/chapters/prompt", json={"ask_at_chapter_end": False})
        later = (await client.get("/sections/doc/chapters")).json()["ask_at_chapter_end"]
        unknown = await client.put(
            "/sections/nope/chapters/prompt", json={"ask_at_chapter_end": False}
        )

    assert (first, off.status_code, later, unknown.status_code) == (True, 204, False, 404)


# -- cards stored before detection moved a chapter's start (#480) ----------------------------


@pytest.fixture
async def moved_book(memory_db):
    """Two marked chapters, each with a subsection. Cards and a written run are stored under the
    first chapter's subsection, `c1b`, as an earlier detection that opened a chapter there left
    them."""
    from datetime import UTC, datetime

    from app.models import ChapterCardRunModel

    sections = [("c1", "Chapter 1. Logs"), ("c1b", "Compaction"), ("c2", "Chapter 2. Trees"),
                ("c2b", "Pages")]  # fmt: skip
    async with memory_db.factory() as session:
        session.add(
            make_document(id="mv", title="DDIA", format="pdf", file_path="/x", stage="parsing")
        )
        for i, (sid, heading) in enumerate(sections):
            session.add(make_section(id=sid, document_id="mv", heading=heading, section_order=i))
            session.add(make_chunk(id=f"k-{sid}", document_id="mv", section_id=sid,
                                   text=_CHAPTER_TEXT, chunk_index=i))  # fmt: skip
        for n in range(3):
            card = make_card(
                id=f"old{n}",
                document_id="mv",
                chunk_id="k-c1b",
                question=f"Question {n}?",
                answer="An answer.",
                source_excerpt=LOG,
                fsrs_state="held",
                created_at=datetime.now(UTC),
                chapter_id="c1b",
            )
            session.add(card)
        session.add(ChapterCardRunModel(document_id="mv", chapter_id="c1b", cards=3))
        await session.commit()
    return memory_db


async def test_stored_cards_follow_their_section_into_the_current_chapter(moved_book):
    async with moved_book.factory() as session:
        _, overview = await chapter_cards.chapter_overview("mv", session)

    assert [(o.chapter.id, o.cards, o.held) for o in overview] == [("c1", 3, 3), ("c2", 0, 0)]


async def test_a_chapter_counts_its_reviewed_cards_past_three_weeks_as_mature(moved_book):
    async with moved_book.factory() as session:
        for card_id, state, stability in (("old0", "review", 30.0), ("old1", "review", 20.0)):
            card = await session.get(FlashcardModel, card_id)
            card.fsrs_state, card.fsrs_stability = state, stability
        await session.commit()
        _, overview = await chapter_cards.chapter_overview("mv", session)

    assert [(o.chapter.id, o.held, o.mature) for o in overview] == [("c1", 1, 1), ("c2", 0, 0)]


async def test_practice_reaches_cards_stored_under_an_old_start(moved_book):
    async with moved_book.factory() as session:
        drawn = await chapter_cards.practise_chapter("mv", "c1", None, session)

    assert sorted(c.id for c in drawn) == ["old0", "old1", "old2"]


async def test_a_chapter_written_under_an_old_start_is_not_written_again(moved_book, fakes):
    await chapter_cards.chapter_cards_handler("mv", "job")

    async with moved_book.factory() as session:
        runs = await FlashcardRepo(session).chapters_written("mv")
        cards = (await session.execute(select(func.count()).select_from(FlashcardModel))).scalar()
    assert runs == {"c1b", "c2"}
    assert cards > 3, "chapter 2 was still written"


# -- the Practice panel (#330) ------------------------------------------------------------------


@pytest.fixture
def practice_fakes(fakes, monkeypatch):
    import app.services.embedder as embedder

    monkeypatch.setattr(embedder, "get_embedding_service", lambda: _Embedder())
    return fakes


async def _practice(memory_db, **kw):
    from app.services.flashcard import FlashcardService  # noqa: PLC0415

    async with memory_db.factory() as session:
        return await FlashcardService().generate(
            document_id="doc", scope="full", section_heading=None, session=session, **kw
        )


async def test_the_practice_panel_writes_its_cards_from_notes_in_the_foreground(
    book, practice_fakes
):
    cards = await _practice(book, count=1, difficulty="hard")

    assert [c.question for c in cards] == ["What is a log in a storage engine?"]
    assert any(s.startswith(CHAPTER_NOTES_SYSTEM) for s in practice_fakes.systems)
    # The user is waiting on these, so nothing is sent as background work.
    assert practice_fakes.foreground == practice_fakes.calls
    card = cards[0]
    # The writer reads no difficulty and states no level, as chapter cards do.
    assert (card.difficulty, card.bloom_level, card.fsrs_state) == ("medium", None, "new")
    assert card.grounding == "verified"
    assert card.source_chunk_ids == ["c1"]
    assert card.section_heading == "Logs"


# subject: (a sentence about it, a card on it). Worded apart, so no card is a near-duplicate.
_TOPICS = {
    "log": (
        "A log is an append-only sequence of records stored on disk.",
        ("What is a log?", "An append-only sequence of records."),
    ),
    "heap": (
        "A heap file keeps table rows in no particular order inside its pages.",
        ("How does a heap file order table rows?", "In no particular order inside pages."),
    ),
    "queue": (
        "A queue delivers each message to consumers in arrival order.",
        ("In what order does a queue deliver messages?", "To consumers in arrival order."),
    ),
    "cache": (
        "A cache holds recently read blocks in memory for faster access.",
        ("What does a cache hold in memory?", "Recently read blocks for faster access."),
    ),
}
_SUBJECTS = tuple(_TOPICS)


def _topic_text(subject: str) -> str:
    """A window's worth (WINDOW_CHARS) of text about one subject."""
    return " ".join([_TOPICS[subject][0]] * 60)


class _TopicLLM(_FakeLLM):
    """A note and a card about whichever subject the window or evidence is on."""

    async def generate(self, prompt: str, *, system: str, **kw) -> str:
        self.calls += 1
        self.foreground += not kw.get("background")
        self.systems.append(system)
        subject = next(s for s, (text, _) in _TOPICS.items() if text in prompt)
        if system.startswith(CHAPTER_NOTES_SYSTEM):
            return json.dumps({"notes": [_TOPICS[subject][0]]})
        return _reply(*_TOPICS[subject][1])


@pytest.fixture
async def topics(memory_db, monkeypatch):
    """Four sections of one window each; the first three fill a passage (_CHUNK_CHAR_LIMIT)."""
    async with memory_db.factory() as session:
        session.add(make_document(id="doc", title="DDIA", format="pdf", file_path="/tmp/d.pdf"))
        for i, subject in enumerate(_SUBJECTS, 1):
            session.add(make_section(id=f"s{i}", document_id="doc", heading=subject.title()))
            session.add(
                make_chunk(
                    id=f"c{i}",
                    document_id="doc",
                    section_id=f"s{i}",
                    text=_topic_text(subject),
                    chunk_index=i,
                )
            )
        await session.commit()
    llm = _TopicLLM()
    import app.services.embedder as embedder
    import app.services.flashcard as flashcard

    monkeypatch.setattr(flashcard, "get_llm_service", lambda: llm)
    monkeypatch.setattr(embedder, "get_embedding_service", lambda: _Embedder())
    return memory_db, llm


async def test_the_notes_writer_stops_once_it_has_the_cards_asked_for(topics):
    memory_db, llm = topics
    cards = await _practice(memory_db, count=1)

    # One note call and one card call: the passage's later windows are never read.
    assert len(cards) == 1 and llm.calls == 2


async def test_a_short_passage_is_topped_up_from_the_next_and_each_card_keeps_its_chunk(topics):
    memory_db, llm = topics
    cards = await _practice(memory_db, count=4)

    by_subject = {next(s for s in _SUBJECTS if s in c.question): c for c in cards}
    assert sorted(by_subject) == sorted(_SUBJECTS)
    # Filed under the window each was written from, not the passage read last.
    for i, subject in enumerate(_SUBJECTS, 1):
        card = by_subject[subject]
        assert (card.source_chunk_ids, card.chunk_id) == ([f"c{i}"], f"c{i}")
        assert card.section_heading == subject.title()


async def test_a_reader_selection_keeps_the_unit_path(book, practice_fakes):
    await _practice(book, count=1, context=LOG)

    assert not any(s.startswith(CHAPTER_NOTES_SYSTEM) for s in practice_fakes.systems)


async def test_a_request_that_fails_closes_the_notes_writer_at_once(topics, monkeypatch):
    import app.services.flashcard_chapter as chapter
    import app.services.flashcard_generators as generators

    memory_db, _ = topics
    closed: list[bool] = []
    real = chapter.note_cards

    async def recorded(*args, **kw):
        try:
            async for card in real(*args, **kw):
                yield card
        finally:
            closed.append(True)

    async def broken(cards, text):
        raise RuntimeError("screen failed")

    monkeypatch.setattr(chapter, "note_cards", recorded)
    monkeypatch.setattr(generators, "_screen_factuality", broken)
    with pytest.raises(RuntimeError, match="screen failed"):
        await _practice(memory_db, count=1)

    # Closed by the request, not left suspended for the garbage collector's finalizer.
    assert closed == [True]
