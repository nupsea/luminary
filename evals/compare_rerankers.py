"""Rerank the goldens' RRF pools under a cross-encoder, paired, before any swap (#446).

    # Once: each question's pool, from a backend serving a COPY of the library.
    uv run --project backend python evals/compare_rerankers.py pool \
        --backend-url http://localhost:7841 --library PATH/TO/DATA_DIR \
        --goldens book_alice book_time_machine odyssey --out pools.json

    # Per model: the same pools, reranked.
    uv run --project backend python evals/compare_rerankers.py rank --pools pools.json \
        --model cross-encoder/ms-marco-MiniLM-L-12-v2 --models-dir PATH/TO/models

A pool is what the reranker is handed in production: `/search` with `rerank=false` and
`expand_context=false`, the top `--depth` RRF candidates of the question's own document. It
is fetched once and saved, so every model reranks the same chunks and the comparison is
paired. A hit is a chunk holding the row's hint, matched as run_eval matches it.

`rank` scores each (question, chunk text) pair as `retriever._rerank_candidates` does and
orders by the score alone: blend and threshold are off by default and the threshold never
reorders. It also times each question's pool on the chosen device, the number a slow host's
budget is read against.

A model loads as the app loads it, from `<models-dir>/<repo name, lowercased>/`
(`model_prefetch.repo_slug`), so a candidate is downloaded with
`RERANK_MODEL=<repo> python -m app.services.model_prefetch --models-dir DIR`. A candidate
that `CrossEncoder` cannot read as a sequence classifier needs its own loader here, as
bge-m3 has one in `compare_embedders.py`.

Like the embedder screen, this says whether a candidate is worth a full run, not the
decision: that is `make eval` before and after, with the gate's threshold re-derived (I-73).

Calibration: on the deployed MiniLM-L-12 it gives all 120 questions of book_alice,
book_time_machine and odyssey the same first-hit rank as the backend's own
`/search?rerank=true&expand_context=false` (2026-12-29), and reranked HR@5 of 0.775, 0.625
and 0.600, inside docs/retrieval-funnel.md's 57-77%.
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import statistics
import sys
import time
from collections.abc import Sequence
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
for _path in (REPO_ROOT, REPO_ROOT / "backend"):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

from evals.lib.retrieval_metrics import _extract_hint_norms, _norm  # noqa: E402
from evals.lib.screen import first_hit, metrics  # noqa: E402
from evals.lib.search import ranked_matches  # noqa: E402

GOLDEN_DIR = REPO_ROOT / "evals" / "golden"


def reranked(scores: Sequence[float]) -> list[int]:
    """Pool positions by score, highest first; a tie keeps the RRF order."""
    return sorted(range(len(scores)), key=lambda i: -scores[i])


def latency(seconds: Sequence[float]) -> dict[str, float]:
    """Median and 95th-percentile milliseconds per question's pool."""
    ms = sorted(s * 1000 for s in seconds)
    if not ms:
        return {"p50_ms": 0.0, "p95_ms": 0.0}
    return {
        "p50_ms": round(statistics.median(ms), 1),
        "p95_ms": round(ms[min(len(ms) - 1, round(0.95 * (len(ms) - 1)))], 1),
    }


def fetch_pools(backend: str, library: Path, goldens: list[str], depth: int) -> dict:
    import httpx  # noqa: PLC0415

    con = sqlite3.connect(f"file:{library / 'luminary.db'}?mode=ro", uri=True)
    docs = {title: doc_id for doc_id, title in con.execute("SELECT id, title FROM documents")}
    with httpx.Client(base_url=backend, timeout=120) as client:
        served = client.get("/health").json().get("version")
        report: dict = {"backend": served, "depth": depth, "datasets": {}}
        for name in goldens:
            path = GOLDEN_DIR / f"{name}.jsonl"
            rows = [
                json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line
            ]
            title = Path(rows[0]["source_file"]).stem
            if title not in docs:
                sys.exit(f"{name}: no document titled {title!r} in {library}; ingest it first")
            questions = []
            for row in rows:
                params = {
                    "q": row["question"],
                    "document_id": docs[title],
                    "limit": depth,
                    "rerank": "false",
                    "expand_context": "false",
                }
                resp = client.get("/search", params=params)
                resp.raise_for_status()
                pool = ranked_matches(resp.json(), docs[title])
                questions.append(
                    {
                        "question": row["question"],
                        "hints": _extract_hint_norms(row),
                        "chunks": [{"id": m["chunk_id"], "text": m["text"]} for m in pool],
                    }
                )
            report["datasets"][name] = questions
            print(f"{name:18} {len(questions)} pools of up to {depth}")
    return report


def rank_pools(pools: dict, model_repo: str, models: Path, device: str) -> dict:
    from sentence_transformers import CrossEncoder  # noqa: PLC0415

    from app.services.model_prefetch import repo_slug  # noqa: PLC0415

    model = CrossEncoder(
        model_repo,
        cache_folder=str(models / repo_slug(model_repo)),
        device=device,
        local_files_only=True,
    )
    model.predict([("warm", "up")], show_progress_bar=False)
    report: dict = {"model": model_repo, "device": device, "depth": pools["depth"], "datasets": {}}
    for name, questions in pools["datasets"].items():
        ranks, rrf_ranks, seconds = [], [], []
        for q in questions:
            texts = [c["text"] for c in q["chunks"]]
            normed = [_norm(t) for t in texts]
            started = time.perf_counter()
            scores = model.predict(
                [(q["question"], t) for t in texts], batch_size=32, show_progress_bar=False
            )
            seconds.append(time.perf_counter() - started)
            ranks.append(first_hit(reranked([float(s) for s in scores]), normed, q["hints"]))
            rrf_ranks.append(first_hit(range(len(texts)), normed, q["hints"]))
        found, rrf = metrics(ranks), metrics(rrf_ranks)
        report["datasets"][name] = {
            "hr5": found["hr5"],
            "mrr5": found["mrr5"],
            "rrf_hr5": rrf["hr5"],
            "rrf_mrr5": rrf["mrr5"],
            "pool_recall": rrf["recall50"],
            "rows": len(questions),
            **latency(seconds),
            "ranks": ranks,
        }
        row = report["datasets"][name]
        print(
            f"{repo_slug(model_repo):26} {name:18} HR@5={row['hr5']:.3f} MRR@5={row['mrr5']:.3f} "
            f"(RRF {row['rrf_hr5']:.3f}/{row['rrf_mrr5']:.3f}, "
            f"pool recall {row['pool_recall']:.3f}) "
            f"p50={row['p50_ms']}ms p95={row['p95_ms']}ms"
        )
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    pool = sub.add_parser("pool", help="save each golden question's RRF pool")
    pool.add_argument("--backend-url", required=True, help="serving a COPY of the library")
    pool.add_argument("--library", type=Path, required=True, help="that DATA_DIR, read-only")
    pool.add_argument("--goldens", nargs="+", required=True)
    pool.add_argument("--depth", type=int, default=50, help="RERANK_DEPTH (default 50)")
    pool.add_argument("--out", type=Path, required=True)
    rank = sub.add_parser("rank", help="rerank saved pools with one model")
    rank.add_argument("--pools", type=Path, required=True)
    rank.add_argument("--model", required=True, help="a Hugging Face repo id")
    rank.add_argument("--models-dir", type=Path, required=True, help="its models root")
    rank.add_argument("--device", choices=["cpu", "mps", "cuda"], default="cpu")
    rank.add_argument("--out", type=Path, help="write the report, ranks included, as JSON")
    args = parser.parse_args()
    if args.command == "pool":
        report = fetch_pools(args.backend_url, args.library, args.goldens, args.depth)
        args.out.write_text(json.dumps(report))
        return
    report = rank_pools(
        json.loads(args.pools.read_text()), args.model, args.models_dir, args.device
    )
    if args.out:
        args.out.write_text(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
