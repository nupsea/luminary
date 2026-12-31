"""Keyword retrieval of the goldens under two FTS5 tokenizers, paired, before any migration.

    uv run --project backend python evals/compare_fts.py \
        --library PATH/TO/DATA_DIR --goldens book_alice book_time_machine

Reads a library's chunks read-only and indexes each one twice in memory, as
`index_chunks_fts` does (its context header, its text, then its entity tail), once per
tokenizer: today's `unicode61`, and `porter unicode61`, the English stemmer FTS5 ships. One
table holds the whole library, as `chunks_fts` does, so BM25's term weights are the app's.
Each question runs as `keyword_search` runs it: the sanitised terms as an AND match, then an
OR match backfilling to the depth, within the question's own document.

There is no fusion, rerank or query spell correction, so this measures the keyword leg alone,
the same way for both tokenizers. It decides whether stemming is worth a migration; the
decision itself is `make eval` before and after.
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
for _path in (REPO_ROOT, REPO_ROOT / "backend"):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

from app.services.fts_query import sanitize_fts_query  # noqa: E402
from evals.lib.retrieval_metrics import _extract_hint_norms, _norm  # noqa: E402
from evals.lib.screen import first_hit, metrics  # noqa: E402

GOLDEN_DIR = REPO_ROOT / "evals" / "golden"
TOKENIZERS = {"unicode61": "unicode61", "porter": "porter unicode61"}
DEPTH = 50

# The indexed text of `document_repo.index_chunks_fts`, column for column.
_INDEX_TEXT = (
    "SELECT CASE WHEN context_header IS NOT NULL AND context_header != '' "
    "THEN context_header || ' ' ELSE '' END || text || "
    "CASE WHEN entities_text IS NOT NULL AND entities_text != '' "
    "THEN ' ' || entities_text ELSE '' END, id, document_id FROM chunks"
)


def build_index(source: sqlite3.Connection, tokenizer: str) -> sqlite3.Connection:
    index = sqlite3.connect(":memory:")
    index.execute(
        "CREATE VIRTUAL TABLE chunks_fts USING fts5("
        f"text, chunk_id UNINDEXED, document_id UNINDEXED, tokenize = '{tokenizer}')"
    )
    index.executemany("INSERT INTO chunks_fts VALUES (?, ?, ?)", source.execute(_INDEX_TEXT))
    return index


def keyword_search(index: sqlite3.Connection, query: str, document_id: str) -> list[str]:
    """`HybridRetriever.keyword_search`'s AND-then-OR order, as chunk ids."""

    def match(expression: str) -> list[str]:
        return [
            chunk_id
            for (chunk_id,) in index.execute(
                "SELECT chunk_id FROM chunks_fts WHERE chunks_fts MATCH ? AND document_id = ? "
                "ORDER BY bm25(chunks_fts) LIMIT ?",
                (expression, document_id, DEPTH),
            )
        ]

    safe = sanitize_fts_query(query)
    if not safe:
        return []
    found = match(safe)
    terms = safe.split()
    if len(found) < DEPTH and len(terms) > 1:
        seen = set(found)
        found += [c for c in match(" OR ".join(terms)) if c not in seen]
    return found[:DEPTH]


def run(library: Path, goldens: list[str]) -> dict:
    source = sqlite3.connect(f"file:{library / 'luminary.db'}?mode=ro", uri=True)
    docs = {title: doc_id for doc_id, title in source.execute("SELECT id, title FROM documents")}
    indexes = {name: build_index(source, tok) for name, tok in TOKENIZERS.items()}
    report: dict = {"depth": DEPTH, "datasets": {}}
    for name in goldens:
        path = GOLDEN_DIR / f"{name}.jsonl"
        rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line]
        title = Path(rows[0]["source_file"]).stem
        if title not in docs:
            sys.exit(f"{name}: no document titled {title!r} in {library}; ingest it first")
        chunks = source.execute(
            "SELECT id, text FROM chunks WHERE document_id = ? ORDER BY chunk_index",
            (docs[title],),
        ).fetchall()
        position = {chunk_id: i for i, (chunk_id, _) in enumerate(chunks)}
        normed = [_norm(t) for _, t in chunks]
        report["datasets"][name] = {}
        for arm, index in indexes.items():
            ranks = [
                first_hit(
                    [position[c] for c in keyword_search(index, r["question"], docs[title])],
                    normed,
                    _extract_hint_norms(r),
                )
                for r in rows
            ]
            found = metrics(ranks)
            report["datasets"][name][arm] = {**found, "rows": len(rows), "ranks": ranks}
            print(
                f"{arm:9} {name:18} HR@5={found['hr5']:.3f} MRR@5={found['mrr5']:.3f} "
                f"R@20={found['recall20']:.3f} R@50={found['recall50']:.3f}"
            )
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--library", type=Path, required=True, help="a DATA_DIR, read-only")
    parser.add_argument("--goldens", nargs="+", required=True)
    parser.add_argument("--out", type=Path, help="write the report, ranks included, as JSON")
    args = parser.parse_args()
    report = run(args.library, args.goldens)
    if args.out:
        args.out.write_text(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
