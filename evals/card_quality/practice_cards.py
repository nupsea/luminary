"""Practice-panel cards for the step 4 gate (#330): what `POST /flashcards/generate` writes. Local.

    uv run --directory backend python <repo>/evals/card_quality/practice_cards.py \
        --library <DATA_DIR> --work <scratch dir> --run 1 --doc <id> [--doc <id> ...] \
        --out <scratch dir>/cards.jsonl

The library is read through SQLite's backup API from a read-only connection into --work, and
every card is written to that copy: `generate()` persists what it writes, so it is never pointed
at the library itself. The model caches are linked, not copied; they are loaded cache-only. Each
document gets the panel's request: scope full, count 5, medium, avoid used material.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import sqlite3
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[2] / "backend"


def _copy_library(library: Path, work: Path) -> None:
    work.mkdir(parents=True, exist_ok=True)
    target = work / "luminary.db"
    if not target.exists():
        src = sqlite3.connect(f"file:{library / 'luminary.db'}?mode=ro", uri=True)
        dst = sqlite3.connect(target)
        src.backup(dst)
        dst.close()
        src.close()
    models = work / "models"
    if not models.exists():
        models.symlink_to(library / "models", target_is_directory=True)


async def _run(args: argparse.Namespace) -> None:
    from app.database import get_session_factory  # noqa: PLC0415
    from app.repos.document_repo import DocumentRepo  # noqa: PLC0415
    from app.routers.flashcards import _used_chunk_ids  # noqa: PLC0415
    from app.services.flashcard import FlashcardService  # noqa: PLC0415

    args.out.parent.mkdir(parents=True, exist_ok=True)
    for doc_id in args.doc:
        async with get_session_factory()() as session:
            doc = await DocumentRepo(session).get_or_404(doc_id)
            title = doc.title
            cards = await FlashcardService().generate(
                document_id=doc_id,
                scope="full",
                section_heading=None,
                count=args.count,
                difficulty="medium",
                session=session,
                exclude_chunk_ids=await _used_chunk_ids(doc_id, session),
            )
            rows = []
            for n, card in enumerate(cards, 1):
                chunks = await DocumentRepo(session).chunks_by_ids(card.source_chunk_ids or [])
                rows.append(
                    {
                        "card_id": f"p330-{args.run}-{doc_id[:6]}-{n}",
                        "run": args.run,
                        "doc": title,
                        "chapter": card.section_heading or "",
                        "question": card.question,
                        "answer": card.answer,
                        "source_excerpt": card.source_excerpt,
                        "passage": "\n\n".join(c.text for c in chunks),
                    }
                )
        with args.out.open("a") as out:
            for row in rows:
                out.write(json.dumps(row) + "\n")
        print(f"run {args.run}: {title}: {len(rows)} cards", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--library", type=Path, required=True, help="the DATA_DIR to read")
    parser.add_argument("--work", type=Path, required=True, help="scratch DATA_DIR for the copy")
    parser.add_argument("--doc", action="append", required=True)
    parser.add_argument("--run", type=int, default=1)
    parser.add_argument("--count", type=int, default=5)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--log", action="store_true", help="log why each card was dropped")
    args = parser.parse_args()
    if args.log:
        logging.basicConfig(level=logging.INFO, format="%(name)s: %(message)s")
    if args.work.resolve() == args.library.resolve():
        parser.error("--work must not be the library: generate() writes its cards there")
    _copy_library(args.library, args.work)
    # Before any app import: settings are read once.
    os.environ["DATA_DIR"] = str(args.work.resolve())
    if str(BACKEND) not in sys.path:
        sys.path.insert(0, str(BACKEND))
    asyncio.run(_run(args))


if __name__ == "__main__":
    main()
