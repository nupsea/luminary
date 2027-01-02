"""Tests for the /evals router.

Tests:
  - test_get_results_empty_when_no_file
  - test_get_results_returns_latest_per_dataset
  - test_post_run_returns_202
  - test_post_run_invalid_dataset
"""

import json
from types import SimpleNamespace

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

import app.database as db_module
import app.routers.evals as evals_module
from app.main import app
from app.models import (
    EvalRunModel,
    GoldenDatasetModel,
    GoldenQuestionModel,
)
from tests.factories import make_chunk, make_document

# Shared fixture — in-memory SQLite DB


@pytest.fixture
def test_db(memory_db):
    (memory_db.tmp_path / "raw").mkdir()
    return memory_db.tmp_path


# Tests


@pytest.mark.asyncio
async def test_get_results_empty_when_no_file(test_db, tmp_path, monkeypatch):
    """GET /evals/results returns HTTP 200 and [] when scores_history.jsonl does not exist."""
    # Point _SCORES_HISTORY_PATH to a nonexistent file
    nonexistent = tmp_path / "nonexistent_scores_history.jsonl"
    monkeypatch.setattr(evals_module, "_SCORES_HISTORY_PATH", nonexistent)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/evals/results")

    assert resp.status_code == 200
    assert resp.json() == []


@pytest.mark.asyncio
async def test_get_results_returns_latest_per_dataset(test_db, tmp_path, monkeypatch):
    """GET /evals/results returns latest result per dataset (2 datasets = 2 items)."""
    history_path = tmp_path / "scores_history.jsonl"

    # Two book entries with different timestamps; one paper entry
    entries = [
        {
            "timestamp": "2024-01-01T10:00:00+00:00",
            "dataset": "book",
            "model": "no-llm",
            "hr5": 0.50,
            "mrr": 0.40,
            "faithfulness": None,
            "passed": False,
        },
        {
            "timestamp": "2024-01-02T10:00:00+00:00",
            "dataset": "book",
            "model": "no-llm",
            "hr5": 0.70,
            "mrr": 0.55,
            "faithfulness": None,
            "passed": True,
        },
        {
            "timestamp": "2024-01-01T12:00:00+00:00",
            "dataset": "paper",
            "model": "no-llm",
            "hr5": 0.60,
            "mrr": 0.48,
            "faithfulness": None,
            "passed": True,
        },
    ]
    with history_path.open("w") as f:
        for e in entries:
            f.write(json.dumps(e) + "\n")

    monkeypatch.setattr(evals_module, "_SCORES_HISTORY_PATH", history_path)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/evals/results")

    assert resp.status_code == 200
    data = resp.json()

    # Should return exactly 2 items (one per dataset)
    assert len(data) == 2

    datasets = {item["dataset"] for item in data}
    assert datasets == {"book", "paper"}

    # Latest book entry should be the one from 2024-01-02 with hr5=0.70
    book_item = next(item for item in data if item["dataset"] == "book")
    assert book_item["hit_rate_5"] == pytest.approx(0.70)
    assert book_item["mrr"] == pytest.approx(0.55)
    assert book_item["passed_thresholds"] is True


@pytest.mark.asyncio
async def test_post_run_returns_202(test_db, monkeypatch):
    """POST /evals/run {dataset: 'book'} returns HTTP 202 with status='started'."""
    # Ensure golden file exists so the 404 check passes
    golden_dir = test_db / "golden"
    golden_dir.mkdir(parents=True, exist_ok=True)
    (golden_dir / "book.jsonl").write_text('{"question": "test"}')

    # Patch the background subprocess so tests don't actually run evals.
    # Close the coroutine explicitly to suppress 'coroutine was never awaited' warnings.
    monkeypatch.setattr(evals_module, "_fire_and_forget", lambda coro: coro.close())

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post("/evals/run", json={"dataset": "book"})

    assert resp.status_code == 202
    body = resp.json()
    assert body["status"] == "started"
    assert body["dataset"] == "book"


@pytest.mark.asyncio
async def test_post_run_invalid_dataset(test_db):
    """POST /evals/run with invalid dataset returns HTTP 404."""
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post("/evals/run", json={"dataset": "invalid"})

    assert resp.status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("dataset", ["book_time_machine", "book_alice", "odyssey"])
async def test_post_run_per_book_dataset(test_db, monkeypatch, dataset):
    """POST /evals/run with per-book dataset names returns HTTP 202 when the JSONL file exists."""
    golden_dir = test_db / "golden"
    golden_dir.mkdir(parents=True, exist_ok=True)
    (golden_dir / f"{dataset}.jsonl").write_text('{"question": "test"}')

    monkeypatch.setattr(evals_module, "_fire_and_forget", lambda coro: coro.close())

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post("/evals/run", json={"dataset": dataset})

    assert resp.status_code == 202
    body = resp.json()
    assert body["status"] == "started"
    assert body["dataset"] == dataset


@pytest.mark.asyncio
async def test_create_generated_dataset_returns_status(test_db, monkeypatch):
    """POST /evals/datasets creates a DB-backed generated dataset and returns 202."""
    import app.services.dataset_generator_service as generator_module

    monkeypatch.setattr(generator_module, "_fire_and_forget", lambda coro: coro.close())

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(
            "/evals/datasets",
            json={"name": "Chapter eval", "document_ids": ["doc-1"], "size": "small"},
        )

    assert resp.status_code == 202
    body = resp.json()
    assert body["status"] == "pending"
    assert body["id"]

    async with db_module.get_session_factory()() as session:
        dataset = await session.get(GoldenDatasetModel, body["id"])
        assert dataset is not None
        assert dataset.target_count == 10


@pytest.mark.asyncio
async def test_generated_dataset_detail_golden_and_runs(test_db, monkeypatch):
    """Generated dataset endpoints expose status, questions, JSONL-shaped rows, and runs."""

    async with db_module.get_session_factory()() as session:
        # The pinned source document must exist — a dataset whose documents
        # were all deleted is refused by the run endpoint (409, dead-document
        # guard) rather than silently scoring 0%.
        session.add(
            make_document(
                id="doc-1",
                title="Doc 1",
                format="pdf",
                word_count=100,
                file_path="doc1.pdf",
                file_hash="h1",
                page_count=1,
            )
        )
        dataset = GoldenDatasetModel(
            id="ds-1",
            name="Generated",
            size="small",
            generator_model="ollama/gemma4",
            source_document_ids=["doc-1"],
            status="complete",
            generated_count=1,
            target_count=10,
        )
        session.add(dataset)
        session.add(
            GoldenQuestionModel(
                id="q-1",
                dataset_id="ds-1",
                question="What is tested?",
                ground_truth_answer="The generated dataset API.",
                context_hint="generated dataset API",
                source_chunk_id="chunk-1",
                source_document_id="doc-1",
                quality_score=1.0,
                included=True,
            )
        )
        session.add(
            EvalRunModel(
                id="run-1",
                dataset_name="ds-1",
                hit_rate_5=0.8,
                mrr=0.7,
                model_used="no-llm",
                eval_kind="retrieval",
            )
        )
        await session.commit()

    monkeypatch.setattr(evals_module, "_fire_and_forget", lambda coro: coro.close())

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        status = await client.get("/evals/datasets/ds-1/status")
        detail = await client.get("/evals/datasets/ds-1")
        golden = await client.get("/evals/datasets/ds-1/golden")
        runs = await client.get("/evals/datasets/ds-1/runs")
        run_resp = await client.post("/evals/datasets/ds-1/run", json={})

    assert status.status_code == 200
    assert status.json()["status"] == "complete"
    assert detail.status_code == 200
    assert detail.json()["questions"][0]["question"] == "What is tested?"
    assert detail.json()["last_run"]["hit_rate_5"] == pytest.approx(0.8)
    assert golden.status_code == 200
    assert golden.json()[0]["source_document_id"] == "doc-1"
    assert runs.status_code == 200
    assert runs.json()[0]["mrr"] == pytest.approx(0.7)
    assert run_resp.status_code == 202


@pytest.mark.asyncio
async def test_delete_generated_dataset_cascades_questions(test_db):
    """DELETE /evals/datasets/{id} removes the generated questions first."""
    async with db_module.get_session_factory()() as session:
        session.add(
            GoldenDatasetModel(
                id="ds-delete",
                name="Generated",
                size="small",
                generator_model="ollama/gemma4",
                source_document_ids=["doc-1"],
                status="complete",
                generated_count=1,
                target_count=10,
            )
        )
        session.add(
            GoldenQuestionModel(
                id="q-delete",
                dataset_id="ds-delete",
                question="What is removed?",
                ground_truth_answer="The question row.",
                context_hint="question row",
                source_chunk_id="chunk-1",
                source_document_id="doc-1",
                quality_score=1.0,
                included=True,
            )
        )
        await session.commit()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.delete("/evals/datasets/ds-delete")

    assert resp.status_code == 204
    async with db_module.get_session_factory()() as session:
        assert await session.get(GoldenDatasetModel, "ds-delete") is None
        assert await session.get(GoldenQuestionModel, "q-delete") is None


# POST /evals/store (moved from the retired /monitoring/evals/store)


async def test_store_eval_run_creates_row(test_db):
    """POST /evals/store inserts an EvalRunModel row."""
    payload = {
        "dataset_name": "book",
        "model_used": "ollama/mistral",
        "hit_rate_5": 0.7,
        "mrr": 0.6,
        "faithfulness": 0.85,
        "answer_relevance": 0.9,
        "context_precision": 0.8,
        "context_recall": 0.75,
        "theme_coverage": 0.88,
        "no_hallucination": 0.95,
        "conciseness_pct": 1.1,
        "factuality": 0.92,
        "atomicity": 0.84,
        "clarity_avg": 4.1,
        "routing_accuracy": 0.93,
        "per_route": {"search": {"precision": 1.0, "recall": 0.9}},
        "ablation_metrics": {"vector": {"hit_rate_5": 0.5, "mrr": 0.4}},
    }

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post("/evals/store", json=payload)

    assert resp.status_code == 201
    data = resp.json()
    assert data["dataset_name"] == "book"
    assert data["model_used"] == "ollama/mistral"
    assert data["hit_rate_5"] == pytest.approx(0.7)
    assert data["routing_accuracy"] == pytest.approx(0.93)
    assert data["per_route"]["search"]["recall"] == pytest.approx(0.9)
    assert data["ablation_metrics"]["vector"]["mrr"] == pytest.approx(0.4)
    assert "id" in data
    assert "run_at" in data

    async with db_module.get_session_factory()() as session:
        row = await session.get(EvalRunModel, data["id"])
    assert row is not None
    assert row.dataset_name == "book"


async def test_store_eval_run_with_null_ragas_scores(test_db):
    """POST /evals/store accepts None for RAGAS metrics (LLM unavailable)."""
    payload = {
        "dataset_name": "paper",
        "model_used": "ollama/mistral",
        "hit_rate_5": 0.5,
        "mrr": 0.4,
    }

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post("/evals/store", json=payload)

    assert resp.status_code == 201
    data = resp.json()
    assert data["faithfulness"] is None
    assert data["answer_relevance"] is None


@pytest.mark.asyncio
async def test_environment_reports_resolved_models_and_corpus(test_db):
    """GET /evals/environment reports the corpus fingerprint and resolved models."""
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/evals/environment")

    assert resp.status_code == 200
    data = resp.json()
    assert data["embedding_dim"] == 384
    assert data["embedding_model"]
    assert data["rerank_model"]
    assert data["chat_model"]
    assert data["library"] == {"documents": 0, "chunks": 0}


@pytest.mark.asyncio
async def test_environment_names_the_commit_the_backend_runs_from(test_db):
    """The backend's own checkout, not the harness's (#737): they differ in every A/B."""
    import shutil
    import subprocess

    from app.services.eval_environment import BACKEND_DIR

    git = shutil.which("git")
    if git is None:
        pytest.skip("no git on this host")
    expected = subprocess.run(  # noqa: S603 -- fixed argv
        [git, "describe", "--tags", "--always", "--dirty"],
        cwd=BACKEND_DIR,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        data = (await client.get("/evals/environment")).json()

    assert data["backend_commit"] == expected


def test_a_backend_outside_its_checkout_reports_no_commit(tmp_path, monkeypatch):
    """A packaged app has no checkout; one inside another repository must not claim its commit."""
    import subprocess

    from app.services import eval_environment

    monkeypatch.setattr(eval_environment, "BACKEND_DIR", tmp_path)
    assert eval_environment.backend_commit() is None

    other = tmp_path / "repo"
    (other / "app").mkdir(parents=True)
    subprocess.run(["git", "init", "-q", str(other)], check=True)  # noqa: S603, S607
    # A commit, so `describe` would answer there if the checkout were not checked.
    subprocess.run(  # noqa: S603, S607
        [
            "git",
            "-C",
            str(other),
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "x",
        ],
        check=True,
    )
    monkeypatch.setattr(eval_environment, "BACKEND_DIR", other / "app")
    assert eval_environment.backend_commit() is None


@pytest.mark.asyncio
async def test_environment_counts_the_corpus_it_measures(test_db):
    """The fingerprint tracks the library, so a run in a changed corpus is visible as changed."""
    async with db_module.get_session_factory()() as session:
        session.add(
            make_document(
                id="d1",
                title="t",
                form="article",
                domain="technical",
                word_count=1,
                page_count=1,
                file_path="/tmp/x.txt",
            )
        )
        session.add(make_chunk(id="c1", document_id="d1", text="hello"))
        await session.commit()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        data = (await client.get("/evals/environment")).json()

    assert data["library"] == {"documents": 1, "chunks": 1}


@pytest.mark.asyncio
async def test_output_stats_counts_what_a_completion_needed(test_db):
    """The signal that distinguishes a model emitting clean JSON from one the
    parser carries. Byte-identical objects come out either way, so without these
    counters a model swap cannot move any number."""
    from app.services import llm_output_stats
    from app.services.llm_json import parse_llm_json_array, parse_llm_json_object

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        before = (await client.get("/evals/output-stats")).json()

        assert parse_llm_json_object('{"a": 1}') == {"a": 1}
        assert parse_llm_json_object('```json\n{"b": 2}\n```') == {"b": 2}
        assert parse_llm_json_array('[{"c": 3},') == [{"c": 3}]

        after = (await client.get("/evals/output-stats")).json()

    moved = llm_output_stats.delta(before, after)["counts"]
    assert moved["parses"] == 3
    assert moved["parses_first_pass"] == 1
    assert moved["repair_fenced"] == 1
    assert moved["repair_truncated"] == 1


@pytest.mark.asyncio
async def test_output_stats_rate_is_none_before_anything_parsed():
    """0.0 would read as 'this model never emits clean JSON'."""
    from app.services import llm_output_stats

    empty = {"counts": {}}
    assert llm_output_stats.delta(empty, empty)["first_pass_rate"] is None


def test_the_eval_command_carries_every_option_and_an_empty_judge():
    bare = evals_module._eval_command(
        ["--dataset", "book"], evals_module.EvalRunRequest(dataset="book")
    )
    assert bare[3:6] == ["run_eval.py", "--dataset", "book"]
    assert bare[6] == "--backend-url" and len(bare) == 8

    # "" says no judge; None leaves it to the script.
    full = evals_module._eval_command(
        ["--dataset-id", "ds"],
        evals_module.GeneratedRunRequest(
            model="m",
            judge_model="",
            max_questions=5,
            assert_thresholds=True,
            check_citations=True,
            rerank=True,
            ablation=True,
            generate=True,
        ),
    )
    assert full[8:14] == ["--model", "m", "--judge-model", "", "--max-questions", "5"]
    assert set(full[14:]) == {
        "--assert-thresholds",
        "--check-citations",
        "--rerank",
        "--ablation",
        "--generate",
    }


async def test_a_failed_eval_run_is_stored_with_its_last_error_line(test_db, monkeypatch):
    monkeypatch.setattr(
        evals_module.subprocess,
        "run",
        lambda *a, **k: SimpleNamespace(returncode=1, stdout=b"", stderr=b"trace\nboom\n"),
    )
    await evals_module._run_eval_subprocess(
        "book",
        ["--dataset", "book"],
        evals_module.EvalRunRequest(dataset="book", generate=True),
        model_used="",
    )
    async with db_module.get_session_factory()() as session:
        [run] = (await session.execute(select(EvalRunModel))).scalars().all()
    assert (run.status, run.error_message, run.model_used, run.eval_kind) == (
        "failed",
        "boom",
        "app-default",
        "generation",
    )
