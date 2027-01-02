"""CRUD endpoints for notes.

Routes: POST /notes, GET /notes, PUT /notes/{id}, DELETE /notes/{id}, GET /notes/groups,
        GET /notes/search.
"""

import asyncio
import hashlib
import logging
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db, get_session_factory
from app.exceptions import InvalidInput
from app.models import (
    NoteModel,
)
from app.repos.collection_repo import CollectionRepo
from app.repos.note_repo import NoteRepo, get_note_repo
from app.runtime.idempotency import IdempotentRoute, idempotent
from app.runtime.request_auth import device_scope
from app.schemas.membership import CollectionRef
from app.schemas.notes import (
    BatchAcceptItem,
    BatchAcceptRequest,
    ClusterNotePreview,
    ClusterSuggestionResponse,
    DescriptionBackfillResponse,
    GapDetectRequest,
    GapDetectResponse,
    GroupInfo,
    GroupsResponse,
    NamingFixItem,
    NamingFixRequest,
    NamingViolation,
    NoteAutocompleteItem,
    NoteCreateRequest,
    NoteEntityItem,
    NoteFlashcardGenerateRequest,
    NoteFlashcardGenerateResponse,
    NoteFlashcardItem,
    NoteLinkCreateRequest,
    NoteLinkItem,
    NoteLinksResponse,
    NoteResponse,
    NoteSearchItem,
    NoteSearchResponse,
    NoteTitleSuggestRequest,
    NoteTitleSuggestResponse,
    NoteUpdateRequest,
    SuggestedTagsResponse,
    TagInfo,
)

# indirect: tests patch `app.services.note_tagger.get_note_tagger`
from app.services import note_tagger as _note_tagger_module
from app.services.activity_service import ActivityService
from app.services.background import task_registry

# Promoted from inline lazy imports — all import cleanly without back-importing `app.routers.notes`;
# the original noqa: PLC0415 markers were leftovers from earlier circular
# cycles that have since been broken.
from app.services.clustering_service import get_clustering_service
from app.services.engagement_service import EngagementService
from app.services.export_service import get_export_service
from app.services.flashcard import get_flashcard_service
from app.services.gap_detector import get_gap_detector
from app.services.llm import LLMUnavailableError
from app.services.llm_admission import awaited, unattended
from app.services.naming import normalize_tag_slug
from app.services.note_graph import get_note_graph_service
from app.services.note_search import get_note_search_service
from app.services.note_title_generator import get_title_generator
from app.services.notes_service import NoteChanged
from app.services.notes_service import (
    auto_tag_and_store_note as _auto_tag_and_store_note,
)
from app.services.notes_service import (
    backfill_missing_descriptions as _backfill_missing_descriptions,
)
from app.services.notes_service import (
    embed_and_store_note as _embed_and_store_note,
)
from app.services.notes_service import (
    fts_delete as _fts_delete,
)
from app.services.notes_service import (
    fts_insert as _fts_insert,
)
from app.services.notes_service import (
    fts_update as _fts_update,
)
from app.services.notes_service import (
    generate_and_store_description as _generate_and_store_description,
)
from app.services.notes_service import (
    primary_document_id as _primary_document_id,
)
from app.services.notes_service import (
    sync_note_sources as _sync_note_sources,
)
from app.services.notes_service import (
    sync_tag_index as _sync_tag_index,
)
from app.services.notes_service import (
    to_response as _to_response,
)
from app.services.notes_service import (
    upsert_note_graph as _upsert_note_graph,
)
from app.services.settings_service import get_llm_error_message
from app.services.vector_store import get_lancedb_service

logger = logging.getLogger(__name__)

_background_tasks = task_registry(__name__)

# The editor saves as you type; a note is described once it has been left alone this long,
# not once per save.
_DESCRIBE_AFTER_SECONDS = 20.0
_latest_content: dict[str, str] = {}


def _schedule_description(note_id: str, content: str) -> None:
    """Fire-and-forget summary generation. Short notes keep the card's content
    snippet (no point summarising a line or two), so skip them."""
    if len(content.strip()) < 40:
        return
    _latest_content[note_id] = content
    with unattended():
        task = asyncio.create_task(_describe_once_settled(note_id, content))
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)


async def _describe_once_settled(note_id: str, content: str) -> None:
    await asyncio.sleep(_DESCRIBE_AFTER_SECONDS)
    if _latest_content.get(note_id) != content:
        return
    del _latest_content[note_id]
    await _generate_and_store_description(note_id, content)


def _schedule_auto_tag(note_id: str, content: str) -> None:
    """Fire-and-forget tag suggestion for a note saved with none."""
    with unattended():
        task = asyncio.create_task(_auto_tag_and_store_note(note_id, content))
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)


router = APIRouter(prefix="/notes", tags=["notes"], route_class=IdempotentRoute)

# The phone reads the notes the change feed named in one request, up to this many.
MAX_LISTED_IDS = 100

# Back-compat re-exports for tests and routers/tags.py that import these
# private aliases from this module.
__all__ = [
    "BatchAcceptItem",
    "BatchAcceptRequest",
    "ClusterNotePreview",
    "ClusterSuggestionResponse",
    "DescriptionBackfillResponse",
    "GapDetectRequest",
    "GapDetectResponse",
    "GroupInfo",
    "GroupsResponse",
    "NamingFixItem",
    "NamingFixRequest",
    "NamingViolation",
    "NoteAutocompleteItem",
    "NoteCreateRequest",
    "NoteEntityItem",
    "NoteFlashcardGenerateRequest",
    "NoteFlashcardGenerateResponse",
    "NoteFlashcardItem",
    "NoteLinkCreateRequest",
    "NoteLinkItem",
    "NoteLinksResponse",
    "NoteResponse",
    "NoteSearchItem",
    "NoteSearchResponse",
    "NoteTitleSuggestRequest",
    "NoteTitleSuggestResponse",
    "NoteUpdateRequest",
    "SuggestedTagsResponse",
    "TagInfo",
    "_embed_and_store_note",
    "_fts_delete",
    "_fts_insert",
    "_fts_update",
    "_sync_note_sources",
    "_sync_tag_index",
    "_to_response",
    "_upsert_note_graph",
    "router",
]


@router.post(
    "", response_model=NoteResponse, status_code=201, dependencies=[device_scope("notes:write")]
)
@idempotent
async def create_note(
    req: NoteCreateRequest,
    session: AsyncSession = Depends(get_db),
    repo: NoteRepo = Depends(get_note_repo),
) -> NoteResponse:
    """Create a new note."""

    # Dedup: if a note with identical (document_id, section_id, content_hash) was
    # created within the last 5 seconds, return the existing note instead.
    content_hash = hashlib.sha256(req.content.encode()).hexdigest()[:16]
    dedup_cutoff = datetime.now(UTC) - timedelta(seconds=5)
    existing = await repo.find_for_dedup(
        document_id=req.document_id,
        section_id=req.section_id,
        content_hash=content_hash,
        content=req.content,
        cutoff=dedup_cutoff,
    )
    if existing is not None:
        logger.info("Dedup: returning existing note %s", existing.id)
        return _to_response(existing)

    # Tags given by the caller are kept as-is. A note saved with none gets
    # suggested tags in the background (see `_schedule_auto_tag` below) rather
    # than blocking this request on the tagger's LLM call: that call queues
    # behind whatever else holds the model, and awaiting it here used to hang
    # every note save -- and the "Open full note" navigation gated on it --
    # for as long as the queue was busy.
    tags = [_nt for t in (req.tags or []) if (_nt := normalize_tag_slug(t))]

    now = datetime.now(UTC)
    note = NoteModel(
        id=str(uuid.uuid4()),
        document_id=req.document_id,
        chunk_id=req.chunk_id,
        section_id=req.section_id,
        content=req.content,
        content_hash=content_hash,
        group_name=req.group_name,
        title=(req.title or "").strip() or None,
        title_auto_generated=req.title is None,
        is_favorite=bool(req.is_favorite),
        created_at=now,
        updated_at=now,
    )
    note.tags = tags
    # Four-table transactional write: note + FTS index + tag index + source pivot must
    # all commit atomically; breaking this into a repo method adds no clarity.
    session.add(note)
    await _fts_insert(note.id, note.content, note.document_id, session)
    await _sync_tag_index(note.id, note.tags or [], session)
    # sync multi-document source pivot
    await _sync_note_sources(note.id, req.source_document_ids, session)
    await session.commit()
    # Note creation is meaningful by definition; no debounce needed.
    await ActivityService(session).record_note_edit(note.id)
    task = asyncio.create_task(_embed_and_store_note(note.id, note.content, note.document_id))
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)
    graph_task = asyncio.create_task(
        _upsert_note_graph(note.id, note.content, note.document_id, note.tags or [])
    )
    _background_tasks.add(graph_task)
    graph_task.add_done_callback(_background_tasks.discard)

    # Fire-and-forget XP award for note creation.
    async def _award_note_xp() -> None:
        try:
            async with get_session_factory()() as xp_session:
                svc = EngagementService(xp_session)
                await svc.award_note_xp(note.id, len(tags))
                await xp_session.commit()  # dedicated XP session; isolated from the note session
        except Exception:
            logger.warning("Failed to award XP for note creation", exc_info=True)

    _xp_task = asyncio.create_task(_award_note_xp())
    _background_tasks.add(_xp_task)
    _xp_task.add_done_callback(_background_tasks.discard)

    _schedule_description(note.id, note.content)
    if not tags and req.content.strip():
        _schedule_auto_tag(note.id, note.content)

    logger.info("Created note", extra={"note_id": note.id})
    return _to_response(note, source_document_ids=req.source_document_ids)


@router.get("/search", response_model=NoteSearchResponse, dependencies=[device_scope("read")])
async def search_notes(
    q: str = Query(..., min_length=1),
    k: int = Query(default=10, ge=1, le=50),
) -> NoteSearchResponse:
    """Hybrid FTS + semantic search over notes. Returns 422 if q is empty."""

    results = await get_note_search_service().search(q, k=k)
    return NoteSearchResponse(
        query=q,
        results=[
            NoteSearchItem(
                note_id=r.note_id,
                content=r.content,
                tags=r.tags,
                group_name=r.group_name,
                document_id=r.document_id,
                score=round(r.score, 6),
                source=r.source,
            )
            for r in results
        ],
        total=len(results),
    )


@router.get("/groups", response_model=GroupsResponse, dependencies=[device_scope("read")])
async def get_groups(session: AsyncSession = Depends(get_db)) -> GroupsResponse:
    """Return distinct group names (with counts) and distinct tags (with counts)."""
    repo = NoteRepo(session)
    groups = [GroupInfo(name=g, count=n) for g, n in await repo.group_counts()]
    tags = [TagInfo(name=t, count=n) for t, n in await repo.tag_counts()]
    total_notes = await repo.count_unarchived()
    favorites_count = await repo.favorite_count()

    return GroupsResponse(
        groups=groups, tags=tags, total_notes=total_notes, favorites_count=favorites_count
    )


@router.get("", response_model=list[NoteResponse], dependencies=[device_scope("read")])
async def list_notes(
    document_id: str | None = Query(default=None),
    group: str | None = Query(default=None),
    tag: str | None = Query(default=None),
    collection_id: str | None = Query(default=None),
    favorite: bool | None = Query(default=None, description="Filter by favorite status"),
    ids: str | None = Query(
        default=None,
        description=f"Comma-separated note ids, at most {MAX_LISTED_IDS}: only these",
    ),
    page: int = Query(default=1, ge=1),
    page_size: int | None = Query(
        default=None,
        ge=1,
        le=500,
        description=(
            "Omit for the full list (the historical behaviour every caller relies on). "
            "Declared because FastAPI drops unknown query params silently, so a caller "
            "that passed page_size used to believe it had paginated when it had not."
        ),
    ),
    session: AsyncSession = Depends(get_db),
) -> list[NoteResponse]:
    """List notes with optional filters."""
    wanted = list(dict.fromkeys(v.strip() for v in (ids or "").split(",") if v.strip()))
    if len(wanted) > MAX_LISTED_IDS:
        raise InvalidInput(f"At most {MAX_LISTED_IDS} ids at once.")
    repo = NoteRepo(session)
    notes = await repo.listed(
        document_id=document_id,
        group=group,
        tag=tag,
        collection_id=collection_id,
        favorite=favorite,
        page=page,
        page_size=page_size,
        ids=wanted,
    )
    coll_map: dict[str, list[CollectionRef]] = {}
    src_map: dict[str, list[str]] = {}
    if notes:
        note_ids = [n.id for n in notes]
        refs_by_note = await CollectionRepo(session).refs_for_members(note_ids, member_type="note")
        coll_map = {
            nid: [CollectionRef(id=cid, name=name, color=color) for cid, name, color in refs]
            for nid, refs in refs_by_note.items()
        }
        src_map = await repo.source_document_ids_by_note(note_ids)

    return [_to_response(n, coll_map.get(n.id, []), src_map.get(n.id, [])) for n in notes]


async def _apply_note_update(
    note_id: str, req: NoteUpdateRequest, session: AsyncSession, repo: NoteRepo
) -> NoteResponse:
    note = await repo.get_or_404(note_id)
    # Claimed before any change, in the same transaction, so two edits against one revision
    # cannot both pass the check.
    if not await repo.claim_revision(note_id, req.rev):
        await session.rollback()
        raise NoteChanged(
            f"note {note_id} changed since revision {req.rev}",
            note=_to_response(await repo.get_or_404(note_id)).model_dump(mode="json"),
        )
    await session.refresh(note, ["rev"])

    if req.content is not None:
        note.content = req.content
    if req.tags is not None:
        note.tags = [normalize_tag_slug(t) for t in req.tags if normalize_tag_slug(t)]
    if req.group_name is not None:
        note.group_name = req.group_name
    if req.section_id is not None:
        note.section_id = req.section_id
    if req.title is not None:
        # Manual title edit. Empty string clears to NULL so future content
        # changes can re-trigger auto-gen if the user wants. Either way we
        # flip the auto flag off so a manual title is never clobbered.
        cleaned = req.title.strip()
        note.title = cleaned or None
        note.title_auto_generated = False
    if req.is_favorite is not None:
        note.is_favorite = req.is_favorite
    if req.source_document_ids is not None:
        primary = _primary_document_id(note.document_id, req.source_document_ids)
        if primary != note.document_id:
            # Section and chunk belong to the old document.
            note.document_id, note.section_id, note.chunk_id = primary, None, None
    note.updated_at = datetime.now(UTC)

    await session.flush()  # Ensure content update is visible to other queries if needed
    await _fts_update(note.id, note.content, note.document_id, session)
    if req.tags is not None:
        await _sync_tag_index(note.id, note.tags or [], session)
    # sync source document pivot only when field is explicitly supplied
    if req.source_document_ids is not None:
        await _sync_note_sources(note.id, req.source_document_ids, session)
    # Four-table update (note + FTS + tag index + source pivot) must commit together.
    await session.commit()
    # Bump meaningful-activity timestamp when the content actually changed.
    # Plan 2E.8: tag/title-only edits don't count -- pure metadata edits
    # shouldn't drag the note up the "recently touched" hub feed.
    if req.content is not None:
        await ActivityService(session).record_note_edit(note.id)
    # After the commit, so it reads the pivot rows _sync_note_sources wrote.
    src_rows = await repo.source_document_ids_for(note.id)
    # Delete stale vector synchronously so hybrid search doesn't return the
    # old embedding while the background task re-embeds the new content.

    await asyncio.to_thread(get_lancedb_service().delete_note_vector, note.id)
    task = asyncio.create_task(_embed_and_store_note(note.id, note.content, note.document_id))
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)
    graph_task = asyncio.create_task(
        _upsert_note_graph(note.id, note.content, note.document_id, note.tags or [])
    )
    _background_tasks.add(graph_task)
    graph_task.add_done_callback(_background_tasks.discard)
    # Content changed -> refresh the auto-summary off the request path.
    if req.content is not None:
        _schedule_description(note.id, note.content)
    # Re-fetch collection refs for a fully populated response. Single-note
    # path; reuse the batch helper to keep one source of truth for ordering.
    coll_refs_raw = (
        await CollectionRepo(session).refs_for_members([note.id], member_type="note")
    ).get(note.id, [])

    logger.info("Updated note", extra={"note_id": note_id})
    return _to_response(
        note,
        collections=[
            CollectionRef(id=cid, name=name, color=color) for cid, name, color in coll_refs_raw
        ],
        source_document_ids=list(src_rows),
    )


@router.put("/{note_id}", response_model=NoteResponse, dependencies=[device_scope("notes:write")])
@idempotent
async def update_note(
    note_id: str,
    req: NoteUpdateRequest,
    session: AsyncSession = Depends(get_db),
    repo: NoteRepo = Depends(get_note_repo),
) -> NoteResponse:
    """Update a note's content, tags, or group."""
    return await _apply_note_update(note_id, req, session, repo)


@router.patch("/{note_id}", response_model=NoteResponse, dependencies=[device_scope("notes:write")])
@idempotent
async def patch_note(
    note_id: str,
    req: NoteUpdateRequest,
    session: AsyncSession = Depends(get_db),
    repo: NoteRepo = Depends(get_note_repo),
) -> NoteResponse:
    """Partially update a note's content, tags, or group."""
    return await _apply_note_update(note_id, req, session, repo)


# A phone's cache learns of it from the change feed's tombstone (#450).
@router.delete("/{note_id}", status_code=204, dependencies=[device_scope("notes:write")])
@idempotent
async def delete_note(
    note_id: str,
    rev: int | None = Query(
        default=None, description="The revision the client last read; a stale delete is a 409"
    ),
    session: AsyncSession = Depends(get_db),
    repo: NoteRepo = Depends(get_note_repo),
) -> None:
    """Delete a note by ID."""
    await repo.get_or_404(note_id)
    # A delete made offline must not discard an edit made elsewhere since (#655).
    if rev is not None and not await repo.claim_revision(note_id, rev):
        await session.rollback()
        raise NoteChanged(
            f"note {note_id} changed since revision {rev}",
            note=_to_response(await repo.get_or_404(note_id)).model_dump(mode="json"),
        )

    await _fts_delete(note_id, session)
    await _sync_tag_index(note_id, [], session)
    await repo.delete_by_id(note_id)

    await asyncio.to_thread(get_lancedb_service().delete_note_vector, note_id)
    logger.info("Deleted note", extra={"note_id": note_id})


@router.get(
    "/{note_id}/entities", response_model=list[NoteEntityItem], dependencies=[device_scope("read")]
)
async def get_note_entities(note_id: str) -> list[NoteEntityItem]:
    """Return the entities a note is about: named in its text, or matched by a tag."""

    entities = await get_note_graph_service().get_entities_for_note(note_id)
    return [NoteEntityItem(**e) for e in entities]


@router.get("/{note_id}/export", dependencies=[device_scope("read")])
async def export_note(
    note_id: str,
    format: str = "markdown",
    session: AsyncSession = Depends(get_db),
) -> Response:
    """Export a single note as a Markdown file.

    ?format=markdown -- returns .md with YAML frontmatter and Obsidian [[title]] wikilinks
    (PDF export is rendered client-side via the browser's print dialog.)
    """
    if format != "markdown":
        raise HTTPException(status_code=422, detail="format must be 'markdown'")

    try:
        data, filename = await get_export_service().export_note_markdown(note_id, session)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return Response(
        content=data,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


@router.get("/flashcards/generate/preview", dependencies=[device_scope("read")])
async def preview_note_flashcard_generation(
    collection_id: str,
    session: AsyncSession = Depends(get_db),
) -> dict:
    """Return {total_notes, already_covered} for a collection without generating"""
    collection = await CollectionRepo(session).find(collection_id)
    if collection is None:
        raise HTTPException(status_code=404, detail="Collection not found")
    repo = NoteRepo(session)
    total_notes = await repo.note_member_count(collection_id)
    already_covered = await repo.covered_note_count(collection.name)

    return {"total_notes": total_notes, "already_covered": already_covered}


@router.post("/flashcards/generate", status_code=201)
async def generate_note_flashcards(
    req: NoteFlashcardGenerateRequest,
    session: AsyncSession = Depends(get_db),
) -> list[NoteFlashcardItem] | NoteFlashcardGenerateResponse:
    """Generate flashcards from user notes scoped by tag, note IDs, or collection"""

    # 422 guard: collection_id and note_ids are mutually exclusive
    if req.collection_id and req.note_ids:
        raise HTTPException(
            status_code=422,
            detail="Provide either collection_id or note_ids, not both",
        )

    try:
        if req.collection_id:
            result = await get_flashcard_service().generate_from_collection(
                collection_id=req.collection_id,
                count_per_note=req.count,
                difficulty=req.difficulty,
                session=session,
                force_regenerate=req.force_regenerate,
            )
            logger.info(
                "Collection flashcard gen: created=%d skipped=%d deck=%s",
                result["created"],
                result["skipped"],
                result["deck"],
            )
            return NoteFlashcardGenerateResponse(**result)

        cards = await get_flashcard_service().generate_from_notes(
            tag=req.tag,
            note_ids=req.note_ids,
            count=req.count,
            difficulty=req.difficulty,
            session=session,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except LLMUnavailableError as exc:
        raise HTTPException(
            status_code=503,
            detail=get_llm_error_message(exc),
        ) from exc

    logger.info("Generated %d note flashcards tag=%s", len(cards), req.tag)
    return [NoteFlashcardItem.model_validate(c) for c in cards]


@router.get(
    "/flashcards", response_model=list[NoteFlashcardItem], dependencies=[device_scope("read")]
)
async def list_note_flashcards(
    session: AsyncSession = Depends(get_db),
) -> list[NoteFlashcardItem]:
    """Return all flashcards generated from notes (source='note'), newest first."""

    cards = await NoteRepo(session).note_flashcards()
    return [NoteFlashcardItem.model_validate(c) for c in cards]


# Cluster endpoints — static paths must come before /{note_id} catch-all


@router.post("/cluster", status_code=202)
async def trigger_cluster(
    session: AsyncSession = Depends(get_db),
    repo: NoteRepo = Depends(get_note_repo),
) -> dict:
    """Fire-and-forget HDBSCAN clustering over note_vectors_v2.

    Returns {queued: True, total_notes: int} or {cached: True, last_run: ISO str}
    if a pending suggestion was created within the last hour.
    """

    svc = get_clustering_service()

    # Check rate-limit synchronously before spawning task
    last_run = await svc.get_pending_last_run(session)
    if last_run is not None:
        now = datetime.now(UTC)
        age = now - (last_run.replace(tzinfo=UTC) if last_run.tzinfo is None else last_run)
        if age < timedelta(hours=1):
            return {"cached": True, "last_run": last_run.isoformat()}

    # Count total notes
    total_notes = await repo.count_all()

    # Spawn fire-and-forget task with its own session
    async def _run_clustering() -> None:
        try:
            async with get_session_factory()() as new_session:
                count = await get_clustering_service().cluster_notes(new_session)
                logger.info("Background clustering finished: %d suggestions", count)
        except Exception:
            logger.exception("Background clustering task failed")

    task = asyncio.create_task(_run_clustering())
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)

    return {"queued": True, "total_notes": total_notes}


@router.get(
    "/cluster/suggestions",
    response_model=list[ClusterSuggestionResponse],
    dependencies=[device_scope("read")],
)
async def list_cluster_suggestions(
    session: AsyncSession = Depends(get_db),
) -> list[ClusterSuggestionResponse]:
    """Return pending cluster suggestions sorted by confidence_score DESC with note previews."""

    items = await get_clustering_service().get_pending_suggestions(session)
    return [
        ClusterSuggestionResponse(
            id=item["id"],
            suggested_name=item["suggested_name"],
            note_ids=item.get("note_ids", []),
            note_count=item["note_count"],
            confidence_score=item["confidence_score"],
            status=item["status"],
            created_at=item["created_at"],
            previews=[ClusterNotePreview(**p) for p in item["previews"]],
        )
        for item in items
    ]


# NOTE: batch-accept must be registered BEFORE /{suggestion_id} routes
@router.post("/cluster/suggestions/batch-accept")
async def batch_accept_cluster_suggestions(
    req: BatchAcceptRequest,
    session: AsyncSession = Depends(get_db),
) -> dict:
    """Accept multiple cluster suggestions in a single transaction.

    Returns list of created collection IDs.
    """

    items_dicts = [
        {
            "suggestion_id": it.suggestion_id,
            "name_override": it.name_override,
            "note_ids": it.note_ids,
        }
        for it in req.items
    ]
    created_ids = await get_clustering_service().batch_accept_suggestions(items_dicts, session)
    return {"collection_ids": created_ids}


# Naming normalization check & apply


# NOTE: These routes registered BEFORE /{suggestion_id} to prevent path collision
@router.post("/cluster/normalize-check", response_model=list[NamingViolation])
async def normalize_check(
    session: AsyncSession = Depends(get_db),
) -> list[NamingViolation]:
    """Return naming violation suggestions for tags and collections."""

    violations = await get_clustering_service().detect_naming_violations(session)
    return [NamingViolation(**v) for v in violations]


@router.post("/cluster/normalize-apply")
async def normalize_apply(
    req: NamingFixRequest,
    session: AsyncSession = Depends(get_db),
) -> dict:
    """Apply naming fixes transactionally."""

    fixes_dicts = [f.model_dump() for f in req.fixes]
    result = await get_clustering_service().apply_naming_fixes(fixes_dicts, session)
    return result


@router.post("/cluster/suggestions/{suggestion_id}/accept")
async def accept_cluster_suggestion(
    suggestion_id: str,
    session: AsyncSession = Depends(get_db),
) -> dict:
    """Accept a cluster suggestion: create Collection + member rows."""

    collection_id = await get_clustering_service().accept_suggestion(suggestion_id, session)
    if collection_id is None:
        raise HTTPException(status_code=404, detail="Cluster suggestion not found")
    return {"collection_id": collection_id}


@router.post("/cluster/suggestions/{suggestion_id}/reject")
async def reject_cluster_suggestion(
    suggestion_id: str,
    session: AsyncSession = Depends(get_db),
) -> dict:
    """Reject a cluster suggestion."""

    found = await get_clustering_service().reject_suggestion(suggestion_id, session)
    if not found:
        raise HTTPException(status_code=404, detail="Cluster suggestion not found")
    return {"ok": True}


# Note links and autocomplete
# NOTE: /autocomplete before /{note_id} — prevents FastAPI treating "autocomplete" as a note ID.


@router.get(
    "/autocomplete", response_model=list[NoteAutocompleteItem], dependencies=[device_scope("read")]
)
async def autocomplete_notes(
    q: str = Query(default="", max_length=200),
    repo: NoteRepo = Depends(get_note_repo),
) -> list[NoteAutocompleteItem]:
    """Return up to 8 notes whose content starts with q (case-insensitive).

    Registered BEFORE /{note_id} to prevent FastAPI from matching "autocomplete"
    as a note ID wildcard.
    """
    rows = (
        await repo.list_recent(limit=8)
        if not q.strip()
        else await repo.autocomplete_content(q.strip(), limit=8)
    )
    return [
        NoteAutocompleteItem(
            id=nid,
            preview=(title.strip() if title and title.strip() else content[:100].strip())
            or "Untitled note",
        )
        for nid, content, title in rows
    ]


@router.post(
    "/{note_id}/links",
    response_model=NoteLinkItem,
    status_code=201,
    dependencies=[device_scope("notes:write")],
)
async def create_note_link(
    note_id: str,
    req: NoteLinkCreateRequest,
    repo: NoteRepo = Depends(get_note_repo),
) -> NoteLinkItem:
    """Create a typed link from note_id to req.target_note_id.

    Returns 404 if source or target note missing.
    Returns 409 if the (source, target, link_type) triple already exists.
    """

    # Validate source and target exist
    await repo.get_or_404(note_id, name="Source note")
    target = await repo.get_or_404(req.target_note_id, name="Target note")

    # Check uniqueness
    if await repo.find_link(note_id, req.target_note_id, req.link_type) is not None:
        raise HTTPException(status_code=409, detail="Link already exists")

    link = await repo.create_link(
        source_note_id=note_id,
        target_note_id=req.target_note_id,
        link_type=req.link_type,
        created_at=datetime.now(UTC),
    )

    return NoteLinkItem(
        id=link.id,
        note_id=req.target_note_id,
        preview=target.content[:100],
        link_type=link.link_type,
        created_at=link.created_at,
    )


@router.delete(
    "/{note_id}/links/{target_note_id}", status_code=204, dependencies=[device_scope("notes:write")]
)
async def delete_note_link(
    note_id: str,
    target_note_id: str,
    link_type: str = Query(default="see-also"),
    repo: NoteRepo = Depends(get_note_repo),
) -> None:
    """Delete a typed link from note_id to target_note_id.

    Returns 404 if link not found.
    """

    link = await repo.find_link(note_id, target_note_id, link_type)
    if link is None:
        raise HTTPException(status_code=404, detail="Link not found")

    await repo.delete_link(link)


@router.get(
    "/{note_id}/links", response_model=NoteLinksResponse, dependencies=[device_scope("read")]
)
async def get_note_links(
    note_id: str,
    repo: NoteRepo = Depends(get_note_repo),
) -> NoteLinksResponse:
    """Return outgoing and incoming links for a note.

    Outgoing: links WHERE source_note_id = note_id
    Incoming: links WHERE target_note_id = note_id (backlinks)
    Each item includes a 100-char preview from the linked note's content.
    """
    out_rows = await repo.outgoing_links_with_content(note_id)
    in_rows = await repo.incoming_links_with_content(note_id)

    outgoing = [
        NoteLinkItem(
            id=r.link.id,
            note_id=r.link.target_note_id,
            preview=r.content[:100],
            link_type=r.link.link_type,
            created_at=r.link.created_at,
        )
        for r in out_rows
    ]
    incoming = [
        NoteLinkItem(
            id=r.link.id,
            note_id=r.link.source_note_id,
            preview=r.content[:100],
            link_type=r.link.link_type,
            created_at=r.link.created_at,
        )
        for r in in_rows
    ]
    return NoteLinksResponse(outgoing=outgoing, incoming=incoming)


@router.get("/{note_id}", response_model=NoteResponse, dependencies=[device_scope("read")])
async def get_note(
    note_id: str,
    repo: NoteRepo = Depends(get_note_repo),
) -> NoteResponse:
    """Get a single note by ID, including its collection memberships.

    Registered AFTER all static-path GET routes (/search, /groups, /flashcards)
    to prevent the dynamic {note_id} segment from shadowing them.
    """
    note = await repo.get_or_404(note_id)
    src_rows = await repo.source_document_ids_for(note_id)
    coll_refs_raw = (
        await CollectionRepo(repo.session).refs_for_members([note_id], member_type="note")
    ).get(note_id, [])
    coll_refs = [
        CollectionRef(id=cid, name=name, color=color) for cid, name, color in coll_refs_raw
    ]
    return _to_response(note, coll_refs, src_rows)


@router.post("/gap-detect", response_model=GapDetectResponse)
async def gap_detect(
    req: GapDetectRequest,
    session: AsyncSession = Depends(get_db),
) -> GapDetectResponse:
    """Identify book concepts absent from the user's notes."""
    if not req.note_ids:
        raise HTTPException(status_code=422, detail="note_ids must be non-empty")

    try:
        with awaited():
            report = await get_gap_detector().detect_gaps(
                note_ids=req.note_ids,
                document_id=req.document_id,
                session=session,
            )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except LLMUnavailableError as exc:
        raise HTTPException(
            status_code=503,
            detail=get_llm_error_message(exc),
        ) from exc

    logger.info(
        "gap_detect: doc=%s gaps=%d covered=%d",
        req.document_id,
        len(report["gaps"]),
        len(report["covered"]),
    )
    return GapDetectResponse(
        gaps=report["gaps"],
        covered=report["covered"],
        query_used=report["query_used"],
    )


@router.post("/{note_id}/suggest-tags", response_model=SuggestedTagsResponse)
async def suggest_tags(
    note_id: str,
    repo: NoteRepo = Depends(get_note_repo),
) -> SuggestedTagsResponse:
    """Return LLM-suggested tags for an existing note. Always HTTP 200 when note exists."""
    note = await repo.get_or_404(note_id)

    # Grab content before releasing DB session to avoid holding a connection
    # during a potentially slow LLM call.
    note_content = note.content

    with awaited():
        raw_tags = await _note_tagger_module.get_note_tagger().suggest_tags(note_content)
    tags = [n for t in raw_tags if (n := normalize_tag_slug(t))]
    logger.debug("suggest_tags note_id=%s returned %d tags", note_id, len(tags))
    return SuggestedTagsResponse(tags=tags)


@router.post("/suggest-title", response_model=NoteTitleSuggestResponse)
async def suggest_title(
    req: NoteTitleSuggestRequest,
) -> NoteTitleSuggestResponse:
    """Return LLM-suggested title for the provided note content."""

    with awaited():
        title = await get_title_generator().suggest_title(req.content)
    return NoteTitleSuggestResponse(title=title)


@router.post("/descriptions/backfill", response_model=DescriptionBackfillResponse)
async def backfill_descriptions(
    force: bool = False,
    session: AsyncSession = Depends(get_db),
) -> DescriptionBackfillResponse:
    """Manually (re)generate card summaries. Default fills only notes missing
    one; force=True refreshes every eligible note. Runs in the background; the
    response reports how many notes were queued."""
    queued = await NoteRepo(session).count_needing_description(force=force)

    task = asyncio.create_task(_backfill_missing_descriptions(force=force))
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)
    return DescriptionBackfillResponse(queued=queued)
