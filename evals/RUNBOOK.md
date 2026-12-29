# Eval Runbook — generating and running Luminary's metrics

The eval harness is a **full-mode** feature (surface `quality_dashboard`, route
`/quality`, plus the `dataset_generator` service). It is off in public builds and
always on in full mode (`make luminary`).

All commands run from the repo root. The backend must be running on
`http://localhost:7820` for anything that searches or ingests.

---

## 0. Prerequisites

- Backend up: `make start` (prod) or `make dev`.
- For golden **generation** only: `OPENAI_API_KEY` in `backend/.env` and Ollama
  running locally (used for cross-model verification). Generation is the *only*
  step that calls a frontier model.
- Running the metrics needs **no** frontier model — retrieval uses `/search`
  (no LLM); the optional RAGAS judge uses local Ollama.

---

## 1. (One-time) Generate the golden Q&A

The golden is a committed artifact (`evals/golden/d2l.jsonl`). You only
regenerate it when you deliberately want a new set — never per eval run.

```bash
make golden-d2l
# or, for any other document:
uv run --project backend python evals/generate_golden.py \
  --source PATH/TO/document.md --out evals/golden/NAME.jsonl \
  --generator-model openai/gpt-5.4 \
  --verify-models openai/gpt-5.1 ollama/qwen2.5:14b-instruct \
  --verify-axes answerable answer_correct --target 50
```

Output: `evals/golden/NAME.jsonl` (verified pairs, persona-tagged) and
`evals/golden/NAME.flagged.jsonl` (rejects + per-judge verdicts, for review).

## 2. Ingest the corpus

Retrieval/topic metrics need the document indexed in the backend. The runners
auto-ingest on first use and cache the doc id in `evals/golden/manifest.json` (local, untracked),
so this usually happens automatically. To do it explicitly, drop the file in the
library or let `make eval-d2l` ingest it on first run.

## 3. Run the metrics

| What | Command | Metrics |
|------|---------|---------|
| Retrieval | `make eval-d2l` | **HR@5**, **MRR** |
| Retrieval + reranker (A/B) | `make eval-d2l-rerank` | HR@5, MRR with cross-encoder |
| Topic generation | `make eval-topics` | topic precision/recall/**F1**, **junk_rate** |
| Generation (RAGAS) | `… run_eval.py --dataset d2l --judge-model ollama/qwen2.5:14b-instruct` | faithfulness, answer-relevance |
| Retrieval ablation | `… run_eval.py --dataset d2l --ablation` | HR@5/MRR per strategy (vector/fts/graph/rrf/rrf+rerank) |

Direct invocations (what the Make targets wrap):

```bash
# HR@5 / MRR (retrieval-only, no LLM). With no --rerank flag the arm matches
# whatever the backend reports shipping, which is the funnel a user gets.
cd evals && uv run --no-sync python run_eval.py --dataset d2l \
  --backend-url http://localhost:7820 --assert-thresholds

# Cross-encoder reranker A/B — run both and compare.
# NOTE: the reranker fail-softs (returns RRF order) in a long-running
# `uvicorn --reload` dev backend; run this against a fresh/restarted dev or a
# production (`make start`) backend, or the A/B will read as a no-op.
cd evals && uv run --no-sync python run_eval.py --dataset d2l --rerank
cd evals && uv run --no-sync python run_eval.py --dataset d2l --no-rerank
cd evals && uv run --no-sync python run_eval.py --dataset d2l --ablation

# Topic generation quality (backend venv — imports topic_service)
uv run --project backend python evals/run_topic_eval.py --dataset d2l \
  --backend-url http://localhost:7820 --assert-thresholds
```

## 3b. Comparing two models

`make eval-matrix MODELS=ollama/a,ollama/b` runs the model-sensitive evals against each candidate
in turn and prints the structural tier — the only one allowed to decide a swap. It switches the
backend's model per candidate, verifies the switch took, and restores the original afterwards.

```bash
# The default task set. Add TASKS=intent,flashcards,summary,qa for the answering path too.
make eval-matrix MODELS=ollama/llama3.2,ollama/qwen3.5:4b

# The instrument's own acceptance test: two models of different size must score differently.
make eval-matrix MODELS=ollama/qwen3.5:0.8b,ollama/qwen3.5:4b ASSERT_SEPARATION=1
```

**The scaffolding-tax arm needs a backend restart**, because the prompt is rendered at import:

```bash
PROMPT_ARM=bare make dev            # in the backend's own shell
make eval-matrix MODELS=... ARM=bare
```

It also flags any task whose every metric came out identical on both models — two models do not
score the same to full precision on work that depends on them, so an identical task measured
something else (the summary task did exactly this while `/summarize` replayed the stored summary,
which belongs to whichever model wrote it first; `run_summary_eval.py` now regenerates and refuses
any summary the stream does not report as `generated`).

The matrix refuses to run when the backend's arm is not the one asked for — a matrix that mixes
arms measures neither. Same for the necessity check, one accommodation at a time:
`PROMPT_DROP_ACCOMMODATIONS=no_fences`. Both are recorded in every run's environment block.

Runs append to `evals/model_matrix_history.jsonl`, which is separate from `scores_history.jsonl`
because a matrix row is a comparison rather than a measurement.

## 3c. Screening an embedder or a reranker (#445, #446)

The two screens say whether a candidate is worth a full `make eval` before and after, which is
the decision. Both read a library without writing it, score hints as run_eval does, and are
paired: every model sees the same chunks. A candidate's licence is read before it is downloaded
(I-71). Downloads need Hugging Face access, so the screens run on a machine that has it.

**Embedder** (`compare_embedders.py`): each golden question's own document, embedded as
ingestion embeds it and ranked by cosine. No fusion or rerank, so it isolates the embedder.

```bash
uv run --project backend python evals/compare_embedders.py \
    --library PATH/TO/DATA_DIR --model bge-m3 --goldens book_alice book_alice_fr book_time_machine
```

A model is added to `MODELS` in the script with its own pooling and query instruction, read
from its model card: a sentence-transformers default is not every model's dense vector.

**Reranker** (`compare_rerankers.py`): the pool the reranker is handed in production, fetched
once from a backend serving a copy of the library, then reranked by each model.

```bash
# The pools, once. The backend must serve a COPY (`DATA_DIR=...`), never the real library.
uv run --project backend python evals/compare_rerankers.py pool --backend-url http://localhost:7841 \
    --library PATH/TO/COPY --goldens book_alice book_time_machine odyssey --out pools.json

# Each candidate: download it into a models folder, then rerank the same pools.
cd backend && RERANK_MODEL=BAAI/bge-reranker-v2-m3 uv run python -m app.services.model_prefetch \
    --models-dir PATH/TO/models && cd ..
uv run --project backend python evals/compare_rerankers.py rank --pools pools.json \
    --model BAAI/bge-reranker-v2-m3 --models-dir PATH/TO/models --out bge-reranker-v2-m3.json
```

Run today's `cross-encoder/ms-marco-MiniLM-L-12-v2` on the same pools first: it is the baseline,
and on the 2026-12-29 pools it matched the backend's own reranked order for 120 of 120 questions.
The line reports reranked HR@5 and MRR@5, the RRF order's, the pool's recall (the ceiling no
reranker can pass), and milliseconds per question's pool on `--device` (default `cpu`, the slow
host's number). A model `CrossEncoder` cannot read as a sequence classifier gets its own loader
in the script. A swap also re-derives the confidence gate's threshold from the new model's
scores (I-73); it is never carried over.

## 4. Where results show up

Every run appends to `evals/scores_history.jsonl` **and** POSTs to the backend
store. They appear in the **Quality dashboard** (`/quality`, full mode):

- **Runs** tab — one row per run with HR@5, MRR, Faith, Routing, **Topic F1**,
  **Junk** (topic metrics ride in the generic `extra_metrics` column, so new
  metric families surface without a schema change). Filter by kind (`retrieval`,
  `topic`, `generation`, …).
- **Results** / **Ablations** / **Regressions** tabs — latest-per-dataset,
  strategy ablation, and regression deltas.

## 5. Thresholds (quality gates)

`--assert-thresholds` exits non-zero if a gate is missed. The gates live in each runner
(`THRESHOLDS` / `DATASET_THRESHOLDS` in `run_eval.py`, `THRESHOLDS` in `run_flashcard_eval.py`
and `run_topic_eval.py`); `README.md` says which library each run measures.
