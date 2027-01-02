"""Async enrichment queue worker.

Polls the enrichment_jobs table for pending jobs and dispatches them to
registered job-type handlers.  One job at a time per document (sequential),
parallel across different documents.
"""

import asyncio
import contextlib
import logging
import random
from collections.abc import Callable, Coroutine
from datetime import UTC, datetime
from typing import Any

from app.database import get_session_factory
from app.exceptions import LocalInferenceRefused
from app.library import current_library, use_library
from app.models import EnrichmentJobModel
from app.repos.document_repo import DocumentRepo
from app.repos.enrichment_repo import EnrichmentRepo
from app.services.components import component_for_model
from app.services.enrichment_outcome import for_document
from app.services.llm import LLMUnavailableError, missing_model_from
from app.services.llm_admission import unattended, wait_while_answering

logger = logging.getLogger(__name__)

# The model role each registered job type calls. Handlers catch model failures per
# item, so a job whose model this host refuses would otherwise finish "done" having
# written nothing. `test_every_registered_job_declares_its_model` fails on a job
# type in neither set.
JOB_MODEL_ROLE: dict[str, str] = {
    "image_analyze": "vision",
    "diagram_extract": "background",
    "web_refs": "background",
    "concept_link": "background",
    "chapter_cards": "background",
}
JOBS_WITHOUT_A_MODEL = frozenset({"image_extract"})


def _refusal_for_job(job_type: str) -> str | None:
    role = JOB_MODEL_ROLE.get(job_type)
    if role is None:
        return None
    from app.services.llm_routing import refusal  # noqa: PLC0415

    return refusal(role)


async def _record_skip(job_id: str, message: str, *, refund_attempt: bool) -> None:
    values: dict[str, object] = {
        "status": "skipped",
        "completed_at": datetime.now(UTC),
        "error_message": message,
    }
    if refund_attempt:
        # A refused call did no work, so it must not spend the retry budget that
        # bounds real attempts.
        values["attempts"] = EnrichmentJobModel.attempts - 1
    await _update_job(job_id, **values)


async def _update_job(job_id: str, **values: object) -> None:
    async with get_session_factory()() as session:
        await EnrichmentRepo(session).update_job(job_id, **values)
        await session.commit()


# Type alias: (document_id, job_id) -> None (raises on failure)
JobHandler = Callable[[str, str], Coroutine[Any, Any, None]]

# Insurance against a genuinely transient LLM outage (Ollama restarting): retry
# in-process with exponential backoff + jitter before terminally failing. Calls
# are bounded by enrichment_concurrency + a 180s timeout, so the common slow/
# saturated case no longer fails here -- attempts stay low to bound worst-case
# churn on a deterministic failure.
_LLM_RETRY_MAX_ATTEMPTS = 3
_LLM_RETRY_BASE_DELAY_S = 2.0
_LLM_RETRY_MAX_DELAY_S = 30.0

# How long stop() waits for cancelled job tasks before abandoning them. A job
# cancelled inside a thread executor (embedding, vision -- see I-2) cannot observe
# the cancellation until that call returns, so this wait must be bounded or
# shutdown never finishes.
_STOP_GRACE_S = 5.0

# How many times a failed job is retried across restarts before it is left
# alone. Without a bound, a deterministically-failing job re-runs its model
# on every launch for the life of the library.
_MAX_BOOT_ATTEMPTS = 3


class EnrichmentQueueWorker:
    """Background worker that drains the enrichment_jobs table.

    Design:
    - One asyncio Task per document_id runs at a time.
    - Jobs for different documents run in parallel.
    - Jobs for the same document run sequentially (FIFO by created_at).
    - Handlers are registered per job_type via register().
    - poll_interval_s controls how often idle workers check for new jobs.
    """

    def __init__(self, poll_interval_s: float = 5.0) -> None:
        self._handlers: dict[str, JobHandler] = {}
        self._poll_interval_s = poll_interval_s
        self._running = False
        self._task: asyncio.Task | None = None
        # Set by stop() to end the poll's sleep; made in start(), on the loop that waits on it.
        self._wake: asyncio.Event | None = None
        # Strong reference set — prevents GC on running document tasks
        self._doc_tasks: set[asyncio.Task] = set()
        self._active_doc_ids: set[str] = set()

    def register(self, job_type: str, handler: JobHandler) -> None:
        """Register a handler for a job_type."""
        self._handlers[job_type] = handler
        logger.info("EnrichmentQueueWorker: registered handler for job_type=%s", job_type)

    async def start(self) -> None:
        """Start the background polling loop (called from lifespan).

        Requeues on boot, by status:

        - 'running' was interrupted mid-flight by a shutdown, so it never
          finished and must be retried.
        - 'skipped' is waiting on a component; a restart is the likeliest
          moment for one to have arrived, and the re-check costs one refused
          call with no model work.
        - 'failed' is retried only while under _MAX_BOOT_ATTEMPTS. A job that
          fails deterministically (an undecodable figure, a prompt the model
          always rejects) otherwise re-runs its model on every single launch,
          which is minutes of GPU per document that the user never asked for.
        """
        async with get_session_factory()() as session:
            jobs = EnrichmentRepo(session)
            reset_ids = await jobs.requeue_for_boot(_MAX_BOOT_ATTEMPTS)
            exhausted = await jobs.count_exhausted(_MAX_BOOT_ATTEMPTS)
            if reset_ids:
                await session.commit()
                logger.info(
                    "EnrichmentQueueWorker: requeued %d interrupted/skipped/failed job(s)",
                    len(reset_ids),
                )
            if exhausted:
                logger.info(
                    "EnrichmentQueueWorker: %d job(s) left failed after %d attempts; "
                    "they will not be retried automatically",
                    exhausted,
                    _MAX_BOOT_ATTEMPTS,
                )

        self._running = True
        self._wake = asyncio.Event()
        # Every job inherits this: nobody waits on a queued job (llm_admission._paced_turn).
        with unattended():
            self._task = asyncio.create_task(self._poll_loop())
        logger.info("EnrichmentQueueWorker: started")

    async def stop(self) -> None:
        """Stop the polling loop (called from lifespan shutdown)."""
        self._running = False
        if self._task:
            # The poll finishes the query it is in, then sees _running. A poll cancelled
            # mid-query strands its connection: SQLAlchemy closes it in a task that the
            # shutting-down loop never runs, and its aiosqlite thread outlives the app (#476).
            if self._wake is not None:
                self._wake.set()
            done, _pending = await asyncio.wait([self._task], timeout=_STOP_GRACE_S)
            if not done:
                self._task.cancel()
                await asyncio.wait([self._task], timeout=_STOP_GRACE_S)

        for task in list(self._doc_tasks):
            task.cancel()
        if self._doc_tasks:
            _done, pending = await asyncio.wait(self._doc_tasks, timeout=_STOP_GRACE_S)
            if pending:
                logger.warning(
                    "EnrichmentQueueWorker: %d job task(s) ignored cancellation after %ss; "
                    "abandoning them so shutdown can finish",
                    len(pending),
                    _STOP_GRACE_S,
                )
            self._doc_tasks.clear()
            self._active_doc_ids.clear()

        logger.info("EnrichmentQueueWorker: stopped")

    async def _poll_loop(self) -> None:
        while self._running:
            await self._dispatch_pending()
            if self._wake is None:
                await asyncio.sleep(self._poll_interval_s)
                continue
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._wake.wait(), self._poll_interval_s)

    async def _dispatch_pending(self) -> None:
        """Find pending jobs; launch per-document runners for any doc not already active."""
        async with get_session_factory()() as session:
            doc_ids = await EnrichmentRepo(session).documents_with_pending()

        for doc_id in doc_ids:
            if doc_id in self._active_doc_ids:
                continue
            self._active_doc_ids.add(doc_id)
            task = asyncio.create_task(self._run_for_document(doc_id))
            self._doc_tasks.add(task)
            task.add_done_callback(self._doc_tasks.discard)
            task.add_done_callback(lambda t, d=doc_id: self._active_doc_ids.discard(d))

    async def _run_for_document(self, document_id: str) -> None:
        """Process all pending jobs for one document sequentially (FIFO).

        After all jobs finish, set the document stage to 'complete'.
        """
        while True:
            async with get_session_factory()() as session:
                job = await EnrichmentRepo(session).next_pending(document_id)

            if job is None:
                break

            await wait_while_answering()
            await self._run_job(job.id, job.document_id, job.job_type)

        # All enrichment jobs for this document are done (or failed).
        # Transition stage from 'enriching' to 'complete'.
        async with get_session_factory()() as session:
            await DocumentRepo(session).finish_enriching(document_id)
            await session.commit()
        logger.info("EnrichmentQueueWorker: document enrichment complete doc=%s", document_id)

    async def _invoke_with_backoff(
        self, handler: JobHandler, document_id: str, job_id: str
    ) -> None:
        attempt = 0
        while True:
            try:
                await handler(document_id, job_id)
                return
            except LLMUnavailableError as exc:
                # A model that was never pulled cannot appear mid-backoff.
                if missing_model_from(exc) is not None:
                    raise
                attempt += 1
                if attempt >= _LLM_RETRY_MAX_ATTEMPTS:
                    raise
                delay = min(
                    _LLM_RETRY_BASE_DELAY_S * 2 ** (attempt - 1),
                    _LLM_RETRY_MAX_DELAY_S,
                )
                delay += random.uniform(0, delay * 0.25)  # noqa: S311
                logger.info(
                    "EnrichmentQueueWorker: LLM unavailable, retry %d/%d in %.1fs job_id=%s doc=%s",
                    attempt,
                    _LLM_RETRY_MAX_ATTEMPTS - 1,
                    delay,
                    job_id,
                    document_id,
                )
                await asyncio.sleep(delay)

    async def _run_job(self, job_id: str, document_id: str, job_type: str) -> None:
        handler = self._handlers.get(job_type)

        refused = _refusal_for_job(job_type)
        if refused is not None:
            logger.info(
                "EnrichmentQueueWorker: job skipped (host refuses its model) "
                "job_id=%s doc=%s job_type=%s",
                job_id,
                document_id,
                job_type,
            )
            await _record_skip(job_id, refused, refund_attempt=False)
            return

        await _update_job(
            job_id,
            status="running",
            started_at=datetime.now(UTC),
            attempts=EnrichmentJobModel.attempts + 1,
        )

        logger.info(
            "EnrichmentQueueWorker: starting job job_id=%s job_type=%s doc=%s",
            job_id,
            job_type,
            document_id,
        )

        if handler is None:
            error_msg = f"No handler registered for job_type={job_type}"
            logger.warning(error_msg)
            await _update_job(
                job_id, status="failed", completed_at=datetime.now(UTC), error_message=error_msg
            )
            return

        try:
            with for_document(document_id):
                await self._invoke_with_backoff(handler, document_id, job_id)
            await _update_job(job_id, status="done", completed_at=datetime.now(UTC))
            logger.info("EnrichmentQueueWorker: job done job_id=%s doc=%s", job_id, document_id)
        except LLMUnavailableError as exc:
            # Same exception type, two situations: a model the user never
            # installed is skipped (the fix is an install button); Ollama down
            # for the whole backoff window is a failure.
            missing = missing_model_from(exc)
            if missing is not None:
                comp = component_for_model(missing)
                status = "skipped"
                message = (
                    f"Needs the {comp.label.lower()} ({comp.ref}), which is not installed."
                    if comp is not None
                    else f"Needs the model {missing}, which is not installed."
                )
                logger.info(
                    "EnrichmentQueueWorker: job skipped (model not installed) "
                    "job_id=%s doc=%s job_type=%s model=%s",
                    job_id,
                    document_id,
                    job_type,
                    missing,
                )
            else:
                status = "failed"
                message = f"LLM unavailable: {exc.__class__.__name__}"
                logger.info(
                    "EnrichmentQueueWorker: job failed (LLM unavailable) "
                    "job_id=%s doc=%s job_type=%s: %s",
                    job_id,
                    document_id,
                    job_type,
                    exc.__class__.__name__,
                )
            if status == "skipped":
                await _record_skip(job_id, message, refund_attempt=True)
                return
            await _update_job(
                job_id, status=status, completed_at=datetime.now(UTC), error_message=message
            )
            return
        except LocalInferenceRefused as exc:
            await _record_skip(job_id, exc.detail, refund_attempt=True)
            return
        except Exception as exc:
            logger.warning(
                "EnrichmentQueueWorker: job failed job_id=%s doc=%s: %s",
                job_id,
                document_id,
                exc,
                exc_info=exc,
            )
            await _update_job(
                job_id, status="failed", completed_at=datetime.now(UTC), error_message=str(exc)
            )


async def requeue_skipped_jobs() -> int:
    """Re-queue work that was skipped for want of a component, in every library. Returns the count.

    Called when a component finishes installing: without it, documents already
    in the library wait for a restart, which reads as the install having failed.
    """
    total = 0
    for library in list(_workers) or [current_library()]:
        with use_library(library):
            async with get_session_factory()() as session:
                requeued = await EnrichmentRepo(session).requeue_skipped()
                if requeued:
                    await session.commit()
                    logger.info("EnrichmentQueueWorker: re-queued %d skipped jobs", len(requeued))
        total += len(requeued)
    return total


# One worker per library, each polling its own library's queue (#388).
_workers: dict[str, EnrichmentQueueWorker] = {}


def get_enrichment_worker() -> EnrichmentQueueWorker:
    """The current library's worker."""
    library = current_library()
    if library not in _workers:
        _workers[library] = EnrichmentQueueWorker()
    return _workers[library]


def drop_enrichment_worker() -> None:
    """Forget the current library's worker once it is stopped."""
    _workers.pop(current_library(), None)
