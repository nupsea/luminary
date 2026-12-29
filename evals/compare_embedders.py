"""Dense retrieval of the goldens under two embedders, paired, before any re-embed (#445).

    uv run --project backend python evals/compare_embedders.py \
        --library PATH/TO/DATA_DIR --model bge-m3 \
        --goldens book_alice book_alice_fr book_time_machine

Reads a library's chunks read-only and embeds each one as ingestion does (its text, then its
entity tail). Each question is embedded as search embeds it, and the question's own
document's chunks are ranked by cosine. A hit is a chunk holding the row's hint, matched as
the eval harness matches it.

There is no context expansion, fusion or rerank, so this measures the embedder alone, the
same way for every model. That makes it a screen for whether a candidate is worth a re-embed,
not the decision: the decision is `make eval` before and after, on the full funnel, through
the re-embed rail.

Calibration: on bge-small it gives The Time Machine HR@5 0.475 / MRR 0.315, as run_eval's
`vector` ablation arm does on the same library (2026-12-29).
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
import time
from collections.abc import Callable, Sequence
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
for _path in (REPO_ROOT, REPO_ROOT / "backend"):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

from evals.lib.retrieval_metrics import _extract_hint_norms, _norm  # noqa: E402

GOLDEN_DIR = REPO_ROOT / "evals" / "golden"
Encode = Callable[[list[str]], "object"]


def first_hit(order: Sequence[int], chunks: Sequence[str], hints: Sequence[str]) -> int | None:
    """The 1-based rank of the first chunk in *order* holding any hint, or None."""
    for rank, index in enumerate(order, start=1):
        if any(h in chunks[index] for h in hints):
            return rank
    return None


def metrics(ranks: Sequence[int | None]) -> dict[str, float]:
    """HR@5 and MRR@5 as run_eval reports them, and the pool's recall at 20 and 50."""
    n = len(ranks) or 1

    def within(depth: int) -> float:
        return sum(1 for r in ranks if r is not None and r <= depth) / n

    return {
        "hr5": within(5),
        "mrr5": sum(1 / r for r in ranks if r is not None and r <= 5) / n,
        "recall20": within(20),
        "recall50": within(50),
    }


def _bge_small(models: Path, device: str) -> tuple[Encode, Encode]:
    from sentence_transformers import SentenceTransformer  # noqa: PLC0415

    from app.services.embedder import QUERY_INSTRUCTION  # noqa: PLC0415

    model = SentenceTransformer(
        "BAAI/bge-small-en-v1.5",
        cache_folder=str(models / "bge-small"),
        device="cpu" if device == "auto" else device,
        local_files_only=True,
    )

    def encode(texts: list[str]):
        return model.encode(texts, batch_size=64, normalize_embeddings=True)

    return encode, lambda qs: encode([QUERY_INSTRUCTION + q for q in qs])


def _bge_m3(models: Path, device: str) -> tuple[Encode, Encode]:
    import torch  # noqa: PLC0415
    from transformers import AutoModel, AutoTokenizer  # noqa: PLC0415

    # The snapshot with the tokenizer; it ships no sentence-transformers config, whose default
    # pooling (mean) is not bge-m3's dense vector (the CLS token).
    snapshots = models / "bge-m3" / "models--BAAI--bge-m3" / "snapshots"
    snapshot = next(s for s in snapshots.iterdir() if (s / "tokenizer.json").exists())
    tokenizer = AutoTokenizer.from_pretrained(snapshot)
    if device == "auto":
        device = "mps" if torch.backends.mps.is_available() else "cpu"
    model = AutoModel.from_pretrained(snapshot).eval().to(device)

    def encode(texts: list[str]):
        import numpy as np  # noqa: PLC0415

        out = []
        for i in range(0, len(texts), 16):
            batch = tokenizer(
                texts[i : i + 16],
                padding=True,
                truncation=True,
                max_length=1024,
                return_tensors="pt",
            ).to(device)
            with torch.no_grad():
                cls = model(**batch).last_hidden_state[:, 0]
            out.append(torch.nn.functional.normalize(cls, dim=-1).float().cpu().numpy())
        return np.concatenate(out)

    return encode, encode  # bge-m3 takes no query instruction


MODELS = {"bge-small": _bge_small, "bge-m3": _bge_m3}


def run(library: Path, model: str, goldens: list[str], models: Path, device: str) -> dict:
    import numpy as np  # noqa: PLC0415

    con = sqlite3.connect(f"file:{library / 'luminary.db'}?mode=ro", uri=True)
    docs = {title: doc_id for doc_id, title in con.execute("SELECT id, title FROM documents")}
    passages, queries = MODELS[model](models, device)
    report: dict = {"model": model, "device": device, "datasets": {}}
    for name in goldens:
        path = GOLDEN_DIR / f"{name}.jsonl"
        rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line]
        title = Path(rows[0]["source_file"]).stem
        if title not in docs:
            sys.exit(f"{name}: no document titled {title!r} in {library}; ingest it first")
        chunks = con.execute(
            "SELECT text, entities_text FROM chunks WHERE document_id = ? ORDER BY chunk_index",
            (docs[title],),
        ).fetchall()
        started = time.monotonic()
        vectors = passages([t + ("\n" + e if e else "") for t, e in chunks])
        seconds = time.monotonic() - started
        normed = [_norm(t) for t, _ in chunks]
        asked = queries([r["question"] for r in rows])
        ranks = [
            first_hit(np.argsort(-(vectors @ q)), normed, _extract_hint_norms(r))
            for r, q in zip(rows, asked, strict=True)
        ]
        found = metrics(ranks)
        report["datasets"][name] = {
            **found,
            "rows": len(rows),
            "chunks": len(chunks),
            "passage_seconds": round(seconds, 1),
            "ranks": ranks,
        }
        print(
            f"{model:9} {name:18} HR@5={found['hr5']:.3f} MRR@5={found['mrr5']:.3f} "
            f"R@20={found['recall20']:.3f} R@50={found['recall50']:.3f} "
            f"({len(chunks)} chunks embedded in {seconds:.1f}s)"
        )
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--library", type=Path, required=True, help="a DATA_DIR, read-only")
    parser.add_argument("--model", choices=sorted(MODELS), required=True)
    parser.add_argument("--goldens", nargs="+", required=True)
    parser.add_argument(
        "--models-dir", type=Path, help="where the models are (default: the library's models/)"
    )
    parser.add_argument("--device", choices=["auto", "cpu", "mps"], default="cpu")
    parser.add_argument("--out", type=Path, help="write the report, ranks included, as JSON")
    args = parser.parse_args()
    models = args.models_dir or args.library / "models"
    report = run(args.library, args.model, args.goldens, models, args.device)
    if args.out:
        args.out.write_text(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
