"""A question is answered before background work, and waits only for an image it needs (I-94)."""

import asyncio
import json
import uuid
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text

import app.config as config_module
from app.main import app
from app.models import ImageModel, SummaryModel
from app.runtime import question_figures
from app.runtime.qa_stream import get_qa_service
from app.services import llm_admission
from app.services.enrichment_worker import EnrichmentQueueWorker
from app.services.image_enricher import ImageEnricherService
from app.services.intent import (
    asks_about_an_image,
    asks_about_the_whole,
    classify_intent_heuristic,
    document_name,
    wants_the_summary_as_it_is,
)
from app.services.llm import LLMService
from app.types import ScoredChunk
from tests.factories import make_document
from tests.test_image_enricher import _make_varied_png

LOCAL = "ollama/llama3.2"
WAIT = 5.0


@pytest.fixture(autouse=True)
def gate(monkeypatch):
    monkeypatch.setattr(llm_admission, "trim_if_ballooned", AsyncMock(return_value=False))
    monkeypatch.setattr(llm_admission, "_POLL_SECONDS", 0.01)
    settings = config_module.get_settings()
    monkeypatch.setattr(settings, "LLM_ADMISSION_GRACE_SECONDS", 0.0)
    monkeypatch.setattr(settings, "OLLAMA_NUM_PARALLEL", 2)
    return settings


def _completion(content: str) -> MagicMock:
    reply = MagicMock()
    reply.choices[0].message.content = content
    reply.usage = None
    return reply


async def _until(condition) -> None:
    async with asyncio.timeout(WAIT):
        while not condition():
            await asyncio.sleep(0.01)


# Background work gives way


async def test_a_running_background_call_is_dropped_for_a_question_and_asked_again():
    calls: list[str] = []
    dropped = asyncio.Event()

    async def model(**_kwargs):
        calls.append("call")
        if len(calls) > 1:
            return _completion("read")
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            dropped.set()
            raise

    with patch("litellm.acompletion", side_effect=model):
        job = asyncio.create_task(
            LLMService().complete([{"role": "user", "content": "x"}], model=LOCAL, background=True)
        )
        await _until(lambda: calls)
        async with llm_admission.question(LOCAL):
            await asyncio.wait_for(dropped.wait(), WAIT)
            await asyncio.sleep(0.1)
            assert len(calls) == 1, "asked again while the question was still being answered"
            assert llm_admission.paused_for_interaction()
        assert await asyncio.wait_for(job, WAIT) == "read"
    assert len(calls) == 2


async def test_a_background_call_someone_waits_on_is_not_dropped():
    finish = asyncio.Event()
    calls: list[str] = []

    async def model(**_kwargs):
        calls.append("call")
        await finish.wait()
        return _completion("card")

    async def asked_for():
        with llm_admission.awaited():
            return await LLMService().complete(
                [{"role": "user", "content": "x"}], model=LOCAL, background=True
            )

    with patch("litellm.acompletion", side_effect=model):
        job = asyncio.create_task(asked_for())
        await _until(lambda: calls)
        async with llm_admission.question(LOCAL):
            await asyncio.sleep(0.1)
        finish.set()
        assert await asyncio.wait_for(job, WAIT) == "card"
    assert len(calls) == 1


async def test_a_call_let_in_after_a_long_wait_is_not_dropped_by_the_same_question(monkeypatch):
    monkeypatch.setattr(llm_admission, "_MAX_DEFER_CEILING_SECONDS", 0.1)
    calls: list[str] = []

    async def run():
        calls.append("call")
        await asyncio.sleep(0.1)
        return "done"

    async with llm_admission.question(LOCAL):
        assert (
            await asyncio.wait_for(llm_admission.run_admitted(LOCAL, run, background=True), WAIT)
            == "done"
        )
    assert len(calls) == 1


async def test_stopping_a_job_cancels_its_model_call():
    started, stopped = asyncio.Event(), asyncio.Event()

    async def call():
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            stopped.set()

    job = asyncio.create_task(llm_admission.run_admitted(LOCAL, call, background=True))
    await asyncio.wait_for(started.wait(), WAIT)
    job.cancel()
    await asyncio.wait_for(stopped.wait(), WAIT)
    with pytest.raises(asyncio.CancelledError):
        await job


async def test_a_question_for_a_cloud_model_holds_nothing():
    async with llm_admission.question("openai/gpt-5.4"):
        assert not llm_admission.under_interactive_pressure()


async def test_the_next_job_waits_for_the_answer(monkeypatch):
    ran: list[str] = []
    worker = EnrichmentQueueWorker()
    jobs = iter([MagicMock(id="j", document_id="d", job_type="web_refs"), None])
    repo = MagicMock()
    repo.return_value.next_pending = AsyncMock(side_effect=lambda _doc: next(jobs))
    monkeypatch.setattr("app.services.enrichment_worker.EnrichmentRepo", repo)
    monkeypatch.setattr(
        "app.services.enrichment_worker.DocumentRepo",
        MagicMock(return_value=MagicMock(finish_enriching=AsyncMock())),
    )
    monkeypatch.setattr(worker, "_run_job", AsyncMock(side_effect=lambda *a: ran.append("ran")))

    async with llm_admission.question(LOCAL):
        runner = asyncio.create_task(worker._run_for_document("d"))
        await asyncio.sleep(0.1)
        assert ran == []
    await asyncio.wait_for(runner, WAIT)
    assert ran == ["ran"]


async def test_background_work_waits_from_the_moment_a_question_is_asked(monkeypatch):
    """Finding the passages counts: the hold used to begin with the answer's first model call."""
    monkeypatch.setattr("app.runtime.qa_stream._store_model_for", lambda _model: LOCAL)
    searching, found = asyncio.Event(), asyncio.Event()
    own_call: list[str] = []

    async def graph(_state):
        # A call the question itself makes must not wait for the question to end.
        own_call.append(
            await llm_admission.run_admitted(
                LOCAL, AsyncMock(return_value="expanded"), background=True
            )
        )
        searching.set()
        await found.wait()
        return {"answer": "An answer.", "confidence": "high"}

    async def ask():
        return [e async for e in get_qa_service().stream_answer("Who is X?", None, "all", None)]

    job_call = AsyncMock(return_value="job")
    with (
        patch("app.runtime.chat_graph.get_chat_graph", return_value=MagicMock(ainvoke=graph)),
        patch("app.repos.qa_repo.insert_qa_history", new=AsyncMock(return_value="q")),
    ):
        asking = asyncio.create_task(ask())
        await asyncio.wait_for(searching.wait(), WAIT)
        job = asyncio.create_task(llm_admission.run_admitted(LOCAL, job_call, background=True))
        await asyncio.sleep(0.1)
        assert own_call == ["expanded"]
        job_call.assert_not_called()
        found.set()
        await asyncio.wait_for(asking, WAIT)
        assert await asyncio.wait_for(job, WAIT) == "job"


# A question about the whole document is answered from its summary


@pytest.mark.parametrize(
    "question",
    [
        "What is this about?",
        "what's this article about",
        "Summarize this document",
        "Summarise the book in three sentences.",
        "What are the main ideas?",
        "Give me a short overview",
        "tl;dr",
        "What is Thinking Like a Data Engineer about?",
    ],
)
def test_a_question_about_the_whole_document(question):
    assert asks_about_the_whole(question, "Thinking Like a Data Engineer")


@pytest.mark.parametrize(
    "question",
    [
        "Summarize the part on replication",
        "Summarize chapter 3",
        "What are the main causes of the war?",
        "What is this about, and what does the diagram show?",
        "Who wrote this?",
        "I don't need a summary, who wrote it?",
    ],
)
def test_a_question_that_names_a_subject_is_not_about_the_whole(question):
    assert not asks_about_the_whole(question, "Thinking Like a Data Engineer")


@pytest.mark.parametrize(
    "question",
    ["What is my library about?", "What's in my library?", "What are my documents all about?"],
)
def test_a_question_about_the_library_is_answered_from_its_summary(question):
    assert classify_intent_heuristic(question) == ("summary", 0.9)
    assert wants_the_summary_as_it_is(question, "my library") == ("library" in question)


@pytest.mark.parametrize(
    "question",
    ["What is in my library about Iceberg?", "What is my note about?", "What are my books on SQL?"],
)
def test_a_subject_in_the_library_is_still_searched_for(question):
    assert classify_intent_heuristic(question)[0] != "summary"


@pytest.mark.parametrize(
    ("title", "name"),
    [
        ("The Manual - Omarchy", "omarchy"),
        ("User Guide: Widgets", "widgets"),
        ("[From the Archives] Thinking Like a Data Engineer", "thinking like a data engineer"),
        ("Sapiens: A Brief History", "sapiens"),
        ("The Manual", "manual"),
        ("Ada Lovelace — Notes on the Engine", "ada lovelace — notes on the engine"),
    ],
)
def test_a_document_is_called_by_what_it_is_about(title, name):
    assert document_name(title) == name


@pytest.mark.parametrize(
    "question",
    [
        "Give a brief about Omarchy",
        "what's this doc all about?",
        "Tell me about the Omarchy manual",
        "What is Omarchy?",
        "Summarize this document",
    ],
)
def test_a_plain_request_gets_the_stored_summary(question):
    assert wants_the_summary_as_it_is(question, "The Manual - Omarchy")


@pytest.mark.parametrize(
    "question",
    [
        "Summarize this document in three sentences",
        "What are the main themes?",
        "How do I install Omarchy?",
        "What themes does Omarchy have?",
        "Who makes Omarchy?",
        "What is the page file?",
        "Is it in the book?",
        "What does the book say about it?",
        "Explain this in the book",
        "Tell me about the Super key",
    ],
)
def test_a_length_an_angle_or_a_subject_is_not_a_plain_request(question):
    assert not wants_the_summary_as_it_is(question, "The Manual - Omarchy")


@pytest.mark.parametrize(
    ("question", "as_it_is"),
    [
        ("Summarize it", False),
        ("Summarize this", False),
        ("Summarize this document", True),
        ("Give a brief about Omarchy", True),
    ],
)
def test_a_follow_up_gets_the_stored_summary_only_by_name(question, as_it_is):
    assert wants_the_summary_as_it_is(question, "The Manual - Omarchy", follow_up=True) is as_it_is


async def _ask(question: str, doc_id: str, **options) -> list[dict]:
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        reply = await client.post(
            "/qa",
            json={"question": question, "document_ids": [doc_id], "scope": "single", **options},
        )
    assert reply.status_code == 200
    return [
        json.loads(line[len("data: ") :])
        for line in reply.text.splitlines()
        if line.startswith("data: ")
    ]


def _answering_model(prompts: list[str]):
    async def model(**kwargs):
        prompts.append(kwargs["messages"][-1]["content"])

        async def tokens():
            chunk = MagicMock()
            chunk.choices[0].delta.content = "An article on how data engineers think. " * 3
            yield chunk

        return tokens()

    return model


async def _document(factory, summary="Data engineers think in flows.", **images) -> str:
    doc_id = str(uuid.uuid4())
    async with factory() as session:
        session.add(make_document(id=doc_id, title="Field Notes"))
        session.add(
            SummaryModel(
                id=str(uuid.uuid4()),
                document_id=doc_id,
                mode="executive",
                content=summary,
            )
        )
        for image_id, path in images.items():
            session.add(
                ImageModel(
                    id=image_id,
                    document_id=doc_id,
                    page=0,
                    path=path,
                    width=200,
                    height=200,
                    content_hash=image_id,
                )
            )
        await session.commit()
    return doc_id


@pytest.mark.parametrize(
    ("question", "searches", "strategy"),
    [
        ("What is this about, in one sentence?", 0, "executive_summary"),
        ("Give me a short overview of Field Notes", 0, "executive_summary"),
        ("What are the main causes of delay?", 1, "augmented_hybrid"),
    ],
)
async def test_only_a_question_about_the_whole_skips_the_search(
    test_db, question, searches, strategy
):
    _engine, factory, _tmp = test_db
    doc_id = await _document(factory)
    passage = ScoredChunk("c1", doc_id, "Delays come from retries.", "", 1, 0.9, "vector")
    retriever = MagicMock(retrieve=AsyncMock(return_value=[passage]))
    prompts: list[str] = []
    with (
        patch("litellm.acompletion", side_effect=_answering_model(prompts)),
        patch("app.runtime.chat_nodes.confidence.get_retriever", return_value=retriever),
    ):
        events = await _ask(question, doc_id)

    assert retriever.retrieve.await_count == searches
    assert "Data engineers think in flows." in prompts[-1]
    assert ("Delays come from retries." in prompts[-1]) == bool(searches)
    shown = next(e for e in events if e.get("type") == "transparency")
    assert shown["strategy_used"] == strategy


@pytest.mark.parametrize("question", ["What is this about?", "Give a brief about Field Notes"])
async def test_a_plain_request_is_answered_without_a_model(test_db, question):
    _engine, factory, _tmp = test_db
    doc_id = await _document(factory, summary="Engineers think in flows:\n\n- **one**\n- two")
    prompts: list[str] = []
    with patch("litellm.acompletion", side_effect=_answering_model(prompts)):
        events = await _ask(question, doc_id)

    assert prompts == []
    done = events[-1]
    assert done["answer"] == "Engineers think in flows:\n\n- **one**\n- two"
    assert "".join(e["token"] for e in events if "token" in e) == done["answer"]
    assert done["receipt"]["engine"] == "none"
    shown = next(e for e in events if e.get("type") == "transparency")
    assert (shown["strategy_used"], shown["confidence_level"]) == ("executive_summary", "unknown")


async def test_a_style_is_still_written_by_the_model(test_db):
    _engine, factory, _tmp = test_db
    doc_id = await _document(factory)
    prompts: list[str] = []
    with patch("litellm.acompletion", side_effect=_answering_model(prompts)):
        await _ask("What is this about?", doc_id, socratic=True)
    assert len(prompts) == 1


# A question about an image waits for that image


@pytest.mark.parametrize(
    ("question", "about_an_image"),
    [
        ("What does the diagram show?", True),
        ("Explain figure 3", True),
        ("Describe the images in this article", True),
        ("What does the chart say about cost?", True),
        ("What is the big picture?", False),
        ("How did they figure out the cause?", False),
        ("How do I build a Docker image?", False),
        ("What is a knowledge graph?", False),
        ("What is this about?", False),
    ],
)
def test_a_question_about_an_image(question, about_an_image):
    assert asks_about_an_image(question) is about_an_image


@pytest.fixture
async def unread_image(test_db, monkeypatch):
    """(document id, image id, what the vision model was asked), one image not yet analyzed."""
    _engine, factory, tmp_path = test_db
    monkeypatch.setattr(config_module.get_settings(), "DATA_DIR", str(tmp_path))
    image_id = str(uuid.uuid4())
    _make_varied_png(tmp_path / "figure.png")
    doc_id = await _document(factory, **{image_id: "figure.png"})
    asked = AsyncMock(
        return_value='{"image_type": "flowchart", "description": "Kafka feeds Spark"}'
    )
    monkeypatch.setattr("app.services.image_enricher.read_figure", asked)
    embedder = MagicMock()
    embedder.encode.return_value = [[0.1] * 384]
    monkeypatch.setattr("app.services.embedder.get_embedding_service", lambda: embedder)
    store = MagicMock()
    monkeypatch.setattr("app.services.vector_store.get_lancedb_service", lambda: store)
    return doc_id, image_id, asked


async def _ask_with_passage(question: str, doc_id: str, prompts: list[str]) -> list[dict]:
    passage = ScoredChunk("c1", doc_id, "See the diagram.", "", 1, 0.9, "vector", rerank_score=5.0)
    retriever = MagicMock(
        retrieve=AsyncMock(return_value=[passage]),
        retrieve_with_images=AsyncMock(return_value=([passage], [])),
    )
    with (
        patch("litellm.acompletion", side_effect=_answering_model(prompts)),
        patch("app.runtime.chat_nodes.search.get_retriever", return_value=retriever),
        patch("app.runtime.chat_nodes.confidence.get_retriever", return_value=retriever),
        patch.object(question_figures, "get_retriever", return_value=retriever),
        patch.object(question_figures, "refusal", return_value=None),
    ):
        return await _ask(question, doc_id)


async def test_a_question_about_an_unread_image_has_it_read_first(unread_image, test_db):
    doc_id, image_id, vision = unread_image
    prompts: list[str] = []
    events = await _ask_with_passage("What does the diagram show?", doc_id, prompts)

    vision.assert_awaited_once()
    assert "Kafka feeds Spark" in prompts[-1]
    assert events[0]["level"] == "progress"
    assert events[-1]["image_ids"] == [image_id]

    # The job that was going to read it finds it done, and indexes it no second time.
    await ImageEnricherService().enrich(doc_id)
    vision.assert_awaited_once()
    _engine, factory, _tmp = test_db
    async with factory() as session:
        indexed = await session.execute(text("SELECT image_id FROM images_fts"))
        assert indexed.scalars().all() == [image_id]


async def test_any_other_question_does_not_wait_for_images(unread_image, test_db):
    doc_id, image_id, vision = unread_image
    events = await _ask_with_passage("What is this about?", doc_id, [])

    vision.assert_not_called()
    assert not [e for e in events if e.get("type") == "notice"]
    _engine, factory, _tmp = test_db
    async with factory() as session:
        row = await session.scalar(select(ImageModel).where(ImageModel.id == image_id))
    assert row.description is None


async def test_an_image_that_cannot_be_read_is_said_and_the_question_still_answered(unread_image):
    doc_id, _image_id, vision = unread_image
    vision.side_effect = RuntimeError("no vision model")
    events = await _ask_with_passage("What does the diagram show?", doc_id, [])

    notices = [e["message"] for e in events if e.get("type") == "notice"]
    assert "could not be read" in notices[-1]
    assert events[-1]["answer"]


async def test_an_image_beside_the_matching_passage_is_the_one_read(test_db):
    _engine, factory, _tmp = test_db
    images = {f"{uuid.uuid4()}": "x.png" for _ in range(6)}
    doc_id = await _document(factory, **images)
    wanted = list(images)[4]
    async with factory() as session:
        row = await session.get(ImageModel, wanted)
        row.page = 11
        await session.commit()
    passage = ScoredChunk("c9", doc_id, "Figure 4 shows...", "", 12, 0.9, "keyword")
    with (
        patch.object(question_figures, "refusal", return_value=None),
        patch.object(
            question_figures,
            "get_retriever",
            return_value=MagicMock(retrieve=AsyncMock(return_value=[passage])),
        ),
    ):
        found = await question_figures.unread_figures("Explain figure 4", [doc_id], "single")
    assert [image.id for image in found] == [wanted]
