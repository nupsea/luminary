"""Ingest a contents page with the pages it lists, fetched in the document's job.

The request returns once the contents page is read; the linked pages show as the
`downloading` stage, as a connector fetch does.
"""

import asyncio
import logging
from pathlib import Path
from typing import Any

from app.database import get_session_factory
from app.models import DocumentModel
from app.repos.document_repo import DocumentRepo
from app.services import ingestion_progress
from app.services.ingestion_jobs import get_ingestion_jobs
from app.services.linked_pages import ContentsLink, import_linked_pages
from app.types import ParsedDocument
from app.workflows.ingestion import run_ingestion
from app.workflows.ingestion_nodes._shared import _persist_extraction_report, _update_stage

logger = logging.getLogger(__name__)


async def start_linked_ingestion(
    doc_id: str, url: str, start: ParsedDocument, links: list[ContentsLink], dest: Path
) -> dict[str, Any]:
    async with get_session_factory()() as session:
        session.add(
            DocumentModel(
                id=doc_id,
                title=start.title,
                format="md",
                word_count=start.word_count,
                page_count=1,
                file_path=str(dest),
                file_hash=None,
                stage="downloading",
                source_url=url,
            )
        )
        await session.commit()
    launch_linked_ingestion(doc_id, url, start, links, dest)
    logger.info("Linked-page ingestion started", extra={"doc_id": doc_id, "links": len(links)})
    return {"document_id": doc_id, "status": "processing"}


def launch_linked_ingestion(
    doc_id: str, url: str, start: ParsedDocument, links: list[ContentsLink], dest: Path
) -> None:
    get_ingestion_jobs().launch(doc_id, fetch_linked_and_ingest(doc_id, url, start, links, dest))


def replace_text_file(path: Path, text: str) -> None:
    partial = path.with_name(f"{path.name}.partial")
    partial.write_text(text, encoding="utf-8")
    partial.replace(path)


async def fetch_linked_and_ingest(
    doc_id: str, url: str, start: ParsedDocument, links: list[ContentsLink], dest: Path
) -> None:
    try:
        await _update_stage(doc_id, "downloading")
        markdown, report = await import_linked_pages(
            url,
            start,
            links,
            doc_id,
            on_progress=lambda f: ingestion_progress.report(doc_id, "downloading", f),
        )
        await asyncio.to_thread(dest.parent.mkdir, parents=True, exist_ok=True)
        await asyncio.to_thread(replace_text_file, dest, markdown)
        await _persist_extraction_report(doc_id, report)
    except Exception as exc:  # a document left at `downloading` would never say why
        logger.exception("Linked-page import of %s failed", url)
        async with get_session_factory()() as session:
            await DocumentRepo(session).update_fields(
                doc_id, stage="error", error_message=f"Could not import the linked pages: {exc}"
            )
            await session.commit()
        return
    finally:
        ingestion_progress.clear(doc_id)
    # run_ingestion records its own failures on the document.
    await run_ingestion(doc_id, str(dest), "md")
