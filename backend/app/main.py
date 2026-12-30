import asyncio
import logging
import logging.config
import sys
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
from pydantic import BaseModel, RootModel
from pythonjsonlogger.json import JsonFormatter
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings, get_settings
from app.database import dispose_engines, get_db, get_engine, optimize_database
from app.db_init import init_database
from app.exceptions import LuminaryError
from app.parent_watch import watch_parent
from app.paths import app_version, spa_dist
from app.repos.settings_repo import SettingsRepo
from app.request_log import RequestLogMiddleware
from app.routers.admin import router as admin_router
from app.routers.annotations import router as annotations_router
from app.routers.audio import router as audio_router
from app.routers.blog import router as blog_router
from app.routers.changes import router as changes_router
from app.routers.chat_meta import router as chat_meta_router
from app.routers.chat_sessions import router as chat_sessions_router
from app.routers.clips import router as clips_router
from app.routers.collections import router as collections_router
from app.routers.concepts import router as concepts_router
from app.routers.connectors import router as connectors_router
from app.routers.devices import router as devices_router
from app.routers.documents import router as documents_router
from app.routers.engagement import router as engagement_router
from app.routers.evals import router as evals_router
from app.routers.explain import router as explain_router
from app.routers.feynman import router as feynman_router
from app.routers.flashcards import router as flashcards_router
from app.routers.goals import router as goals_router
from app.routers.graph import router as graph_router
from app.routers.home import router as home_router
from app.routers.images import router as images_router
from app.routers.libraries import router as libraries_router
from app.routers.mastery import router as mastery_router
from app.routers.media_links import router as media_links_router
from app.routers.model_lab import router as model_lab_router
from app.routers.monitoring import router as monitoring_router
from app.routers.notes import router as notes_router
from app.routers.pomodoro import router as pomodoro_router
from app.routers.progress import router as progress_router
from app.routers.qa import router as qa_router
from app.routers.quiz import router as quiz_router
from app.routers.reading import router as reading_router
from app.routers.references import router as references_router
from app.routers.retention import router as retention_router
from app.routers.search import router as search_router
from app.routers.sections import router as sections_router
from app.routers.settings import router as settings_router
from app.routers.setup import router as setup_router
from app.routers.study import router as study_router
from app.routers.summarize import router as summarize_router
from app.routers.tags import router as tags_router
from app.runtime.api_alias import ApiPrefixAlias
from app.runtime.idempotency import prune_keys
from app.runtime.json_gzip import JsonGzip
from app.runtime.library_work import serve_library, serving, stop_serving
from app.runtime.request_auth import (
    DEV_APP_ORIGINS,
    PHONE_APP_ORIGINS,
    SCHEMA_PATH,
    HostGuard,
    RequestAuthMiddleware,
    authorize_route,
    device_scope,
    require_this_computer,
)
from app.services.background import all_pending, clear_registries, task_registry
from app.services.change_feed import prune_tombstones
from app.services.chapter_backfill import ChapterBackfill
from app.services.components import (
    install_ollama_model,
    resolve_tool,
    running_in_container,
)
from app.services.executors import shutdown_model_executor
from app.services.graph_import import run_graph_import
from app.services.ingestion_jobs import cancel_all_ingestions
from app.services.libraries import purge_removed_libraries
from app.services.python_extras import activate_extras
from app.services.remote_access import load as load_remote_access
from app.services.remote_access import remote_hosts
from app.services.settings_service import _cache as _llm_cache
from app.services.startup_status import get_startup_status
from app.services.warmup import run_warmup
from app.storage import library_root, machine_root
from app.streaming import StreamingResponse
from app.surface_manifest import enabled_routers
from app.telemetry import setup_tracing
from app.types import DEFAULT_LIBRARY


def configure_logging(log_level: str = "INFO") -> None:
    handler = logging.StreamHandler()
    if log_level != "DEBUG":
        handler.setFormatter(JsonFormatter("%(asctime)s %(name)s %(levelname)s %(message)s"))
    else:
        handler.setFormatter(logging.Formatter("%(asctime)s %(name)s %(levelname)s %(message)s"))
    logger = logging.getLogger()
    logger.handlers = [handler]
    logger.setLevel(log_level)


logger = logging.getLogger(__name__)
_chapter_backfill = ChapterBackfill(serving)


_APP_VERSION = app_version()

# Warmup and the description backfill were fire-and-forget, so nothing cancelled
# them at shutdown and nothing held a reference against garbage collection.

_background_tasks = task_registry(__name__)
_SHUTDOWN_GRACE_S = 5.0


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    configure_logging(settings.LOG_LEVEL)

    # Before the migration below: if the desktop shell dies while we are still
    # starting, nothing else would ever stop us, and the database we go on to
    # open would stay held against the user's next launch.
    watch_parent()

    # Initial DB setup
    status = get_startup_status()
    status.set_state("db", "loading", "SQLite schema + LanceDB store")
    engine = get_engine()
    try:
        await init_database(engine)
    except Exception as exc:
        status.set_state("db", "failed", str(exc))
        raise
    status.set_state("db", "ready")

    # Before anything reads the graph tables, so none is read half-filled. Bounded: the
    # dev library's 98k graph rows copy in under a second.
    await run_graph_import(str(library_root(settings)))
    await optimize_database(engine)
    await prune_tombstones()
    await prune_keys()
    # Before the first request: which names beyond loopback this machine answers to.
    await load_remote_access()

    # NOTE: concept regeneration is a manual offline step (with the server stopped
    # so it does not starve the event loop):
    #   make concepts
    # See docs/concepts.md.

    # Telemetry setup
    if settings.PHOENIX_ENABLED:
        setup_tracing(phoenix_enabled=True, data_dir=str(machine_root(settings)))
        FastAPIInstrumentor.instrument_app(app)

    data_dir = library_root(settings)
    data_dir.mkdir(parents=True, exist_ok=True)
    # The library holds the user's documents, notes and (when no keyring is
    # available) API keys. Default mkdir/umask leaves it 0o755 -- readable by
    # every other local account and every unsandboxed app the user runs.
    _restrict_permissions(data_dir)
    (data_dir / "corpus").mkdir(exist_ok=True)
    (data_dir / "images").mkdir(exist_ok=True)
    (data_dir / "notes").mkdir(exist_ok=True)
    (data_dir / "audio").mkdir(exist_ok=True)

    # Components the user installed after the app itself. Must happen before
    # anything tries to import them.
    if activate_extras():
        logger.info("Activated user-installed extras", extra={"path": str(data_dir / "extras")})

    # Startup health check (Ollama) — only warn when private/hybrid mode needs it
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            resp = await client.get(f"{settings.OLLAMA_URL}/api/tags")
            if resp.status_code == 200:
                logger.info("Ollama reachable at %s", settings.OLLAMA_URL)
                status.set_state("ollama_server", "ready", settings.OLLAMA_URL)
    except Exception:
        status.set_state(
            "ollama_server", "failed", f"No local model server at {settings.OLLAMA_URL}"
        )

        _mode = _llm_cache.get("llm_mode", "private")
        if _mode in ("private", "hybrid"):
            logger.warning(
                "Ollama unreachable at startup (mode=%s) — local LLM features will be degraded. "
                "Ensure Ollama is running at: %s",
                _mode,
                settings.OLLAMA_URL,
            )
        else:
            logger.debug("Ollama not reachable at startup (mode=%s, not needed)", _mode)

    # ffmpeg check — required for video (MP4) ingestion.
    _ffmpeg_path = resolve_tool("ffmpeg")
    if _ffmpeg_path is None:
        logger.warning(
            "ffmpeg not found at startup — video (MP4) ingestion will be unavailable. %s",
            "Rebuild the image with WITH_MEDIA=1."
            if running_in_container()
            else "Add audio and video support from Settings.",
        )
    else:
        logger.info("ffmpeg found at startup", extra={"path": _ffmpeg_path})

    # Said once, at startup, because it is the single biggest thing shaping how
    # this install will feel and the README is not where most people meet it.
    # The compose stack reserves no GPU device, so inference here is CPU-only
    # whatever the host has: measured on an Intel i7-8850H in a 12GB Docker VM,
    # loading qwen3.5:4b took 9.6s to 155s and one question took 261s, 87.5s of
    # it a model load -- against seconds on the hosts this is tuned on.
    if running_in_container():
        logger.warning(
            "Running in a container: inference is CPU-only here (no GPU device is "
            "reserved), so answers and ingestion are slower than a native install. "
            "Prefer the .dmg on macOS, install.ps1 on Windows, or a source install."
        )

    # Hand back the entity model when ingestion stops using it. See
    # services/model_reaper: 1,417MB, and only background work pays the reload.
    from app.services.model_reaper import reap_idle_models  # noqa: PLC0415

    _background_tasks.add(asyncio.create_task(reap_idle_models()))

    # Before yielding, so jobs enqueued during the first request are dispatched. It loads the
    # library's settings too, so cloud mode is active from the first request.
    # Before any library opens: one removed while the last process had it open is deleted now.
    if purged := await asyncio.to_thread(purge_removed_libraries):
        logger.info("deleted removed libraries: %s", ", ".join(purged))
    await serve_library(DEFAULT_LIBRARY)
    _chapter_backfill.start()

    # Say it out loud at boot, not only at GET /settings/models. An oversized
    # configuration's first symptom was a crash during ingestion, which is the
    # least useful moment to learn that the models do not fit.
    #
    # This has to run AFTER the settings load above. It ran 80 lines earlier,
    # with the cache still empty, so every role resolved to the registry default
    # and a model chosen in Settings was invisible to it -- which is precisely
    # the configuration worth warning about. A shipped install running a figure
    # reader as its chat model booted silent.
    try:
        from app.services.model_router import warn_if_configuration_exceeds_host

        warn_if_configuration_exceeds_host()
    except Exception:  # noqa: BLE001 -- an advisory check may never block startup
        # warning, not debug: this swallowed a TypeError in the check itself for
        # as long as the check existed, so the advisory never ran and nothing said so.
        logger.warning("model residency check failed", exc_info=True)

    # Model-lab comparisons take hours; without this they exist only for the
    # life of the process, and `uvicorn --reload` restarts on every edit.
    try:
        from app.services.model_lab import load_history  # noqa: PLC0415

        load_history()
    except Exception:
        logger.warning("Failed to load model-lab history", exc_info=True)

    # Start pre-loading/warming up models in the background (skipped in test runs)
    import sys

    if "pytest" not in sys.modules:
        # Chained, not two tasks: keep-warm gates on what warm-up measured, so
        # it cannot start until warm-up has produced that number. On a host
        # where a reload is cheap the loop returns immediately.
        async def _warmup_then_keep_warm():
            from app.services.model_keepwarm import keep_warm_loop  # noqa: PLC0415

            await run_warmup()
            await keep_warm_loop()

        _background_tasks.add(asyncio.create_task(_warmup_then_keep_warm()))

    logger.info("Luminary backend started", extra={"data_dir": str(data_dir)})
    yield
    logger.info("Luminary backend shutting down")

    # Every step here is bounded. A desktop app that takes minutes to quit reads
    # as a hang, and a supervisor that gives up SIGKILLs whatever is mid-write.
    await _chapter_backfill.stop()
    await stop_serving()
    await cancel_all_ingestions()

    # Every registry, not a list maintained here. Naming them one at a time is how
    # this came to drain two of ten: post-ingest work -- deferred section
    # summaries, pregeneration -- kept running against a database that was closing
    # underneath it,
    #
    #   deferred section summaries failed (non-fatal):
    #   (sqlite3.ProgrammingError) Cannot operate on a closed database.
    #
    # and note, flashcard and tag work was doing the same thing unnoticed. A
    # registry declared through `task_registry` is drained here whether or not
    # anyone remembered to mention it.
    #
    # Cancelling bounds the tasks, not the threads they may be sitting in: work
    # inside `asyncio.to_thread` runs on to completion regardless (I-40).
    pending = all_pending()
    for task in pending:
        task.cancel()
    if pending:
        await asyncio.wait(pending, timeout=_SHUTDOWN_GRACE_S)
    clear_registries()
    await dispose_engines()

    shutdown_model_executor()
    await _release_default_executor()


# The stdlib joins the loop's default executor for `THREAD_JOIN_TIMEOUT` -- 300
# seconds -- on the way out of `asyncio.Runner.close()`, and every
# `asyncio.to_thread` call runs there (I-40). A quit can therefore sit for five
# minutes behind one embed or one model load.
#
# 20s is chosen against the two cases that bracket it. A SQLite or LanceDB write is
# sub-second to a few seconds, so a real write finishes inside it and is never
# abandoned mid-flight; a model load is tens of seconds and is abandoned, which is
# the trade `shutdown_model_executor` already makes for the same reason.
#
# **Bounding this is safer than not bounding it.** Unbounded, the desktop shell's
# supervisor gives up and SIGKILLs -- killing whatever is mid-write with no grace
# at all. A bounded, orderly abandon is the better of the two, not a free one.
_EXECUTOR_RELEASE_GRACE_S = 20.0


async def _release_default_executor() -> None:
    """Join the loop's default executor briefly, then stop waiting for it."""
    loop = asyncio.get_running_loop()
    try:
        await loop.shutdown_default_executor(_EXECUTOR_RELEASE_GRACE_S)
    except Exception:  # noqa: BLE001 - a slow quit must never become a failed one
        logger.warning("Default executor did not shut down cleanly", exc_info=True)
    # Detached so `Runner.close()` does not join it a second time for its own 300s.
    # Whatever is still running holds no lock we can release by waiting longer.
    loop._default_executor = None  # type: ignore[attr-defined]  # noqa: SLF001


def _resolve_chat_model() -> str:
    """What a chat would actually be served by, resolved not configured."""
    from app.services.model_router import resolve  # noqa: PLC0415

    return resolve("chat").model


def _restrict_permissions(data_dir: Path) -> None:
    """Tighten the library to owner-only. Best-effort: a mounted volume may not
    permit chmod, and that must not stop the app from starting."""
    for path, mode in (
        (data_dir, 0o700),
        (data_dir / "luminary.db", 0o600),
        (data_dir / "luminary.db-wal", 0o600),
        (data_dir / "luminary.db-shm", 0o600),
    ):
        try:
            if path.exists():
                path.chmod(mode)
        except OSError as exc:
            logger.warning("Could not restrict permissions on %s: %s", path, exc)


# Default-deny for devices: a route a device may call declares its scope (I-79). FastAPI's
# own schema and docs routes would bypass that, so they are registered below as API routes.
app = FastAPI(
    title="Luminary",
    lifespan=lifespan,
    dependencies=[Depends(authorize_route)],
    openapi_url=None,
    docs_url=None,
    redoc_url=None,
)


@app.exception_handler(LuminaryError)
async def _domain_error_handler(_request: Request, exc: LuminaryError) -> JSONResponse:
    body: dict[str, object] = {"detail": exc.detail}
    body.update(exc.extra)
    return JSONResponse(status_code=exc.status_code, content=body)


_mode = get_settings().LUMINARY_MODE

# In public mode the whole API lives under /api so SPA client routes (/notes,
# /study, /collections/:id, ...) never collide with router paths. full/test keep
# routers at root, so no test paths change.
_API_PREFIX = "/api" if _mode == "public" else ""
# Innermost: the lists the phone pulls (notes, documents, due cards, figures) go compressed.
app.add_middleware(JsonGzip)
# Full mode also answers under /api, where the phone app asks (#535). Innermost, so the
# auth check below sees the path the phone sent, which its media links are signed for.
if _mode == "full":
    app.add_middleware(ApiPrefixAlias)
# Host is pinned and CORS preflights are answered before a request is asked who it acts
# for. Both read the remote names per request: the phone's address is set in Settings
# while the app runs (#535).
app.add_middleware(
    RequestAuthMiddleware,
    api_prefix=_API_PREFIX,
    app_origins=DEV_APP_ORIGINS if _mode == "full" else frozenset(),
    pair_path=f"{_API_PREFIX}/devices/pair",
    remote_needs_token=lambda: bool(remote_hosts()),
    api_alias=_mode == "full",
)

# Load-bearing against DNS rebinding; widens only with a remote name set (#511).
# Skipped under pytest, where the ASGI transport invents its own Host values.
if "pytest" not in sys.modules:
    app.add_middleware(HostGuard, remote_hosts=remote_hosts)
# Outermost, so preflights are answered before auth. The phone app is another origin in
# every mode (#535); full also serves the frontend from Vite on another port.
app.add_middleware(
    CORSMiddleware,
    allow_origins=sorted(PHONE_APP_ORIGINS),
    allow_origin_regex=r"http://localhost:\d+" if _mode == "full" else None,
    allow_credentials=_mode == "full",
    allow_methods=["*"],
    allow_headers=["*"],
    # The phone's cache revalidates by ETag (#454); fetch hides unexposed headers cross-origin.
    expose_headers=["ETag"],
)


ROUTER_REGISTRY = {
    "admin": admin_router,
    "annotations": annotations_router,
    "audio": audio_router,
    "blog": blog_router,
    "clips": clips_router,
    "collections": collections_router,
    "concepts": concepts_router,
    "connectors": connectors_router,
    "changes": changes_router,
    "devices": devices_router,
    "media_links": media_links_router,
    "chat_meta": chat_meta_router,
    "chat_sessions": chat_sessions_router,
    "documents": documents_router,
    "engagement": engagement_router,
    "evals": evals_router,
    "explain": explain_router,
    "goals": goals_router,
    "feynman": feynman_router,
    "flashcards": flashcards_router,
    "graph": graph_router,
    "home": home_router,
    "images": images_router,
    "libraries": libraries_router,
    "model_lab": model_lab_router,
    "monitoring": monitoring_router,
    "notes": notes_router,
    "pomodoro": pomodoro_router,
    "progress": progress_router,
    "qa": qa_router,
    "quiz": quiz_router,
    "reading": reading_router,
    "references": references_router,
    "retention": retention_router,
    "search": search_router,
    "sections": sections_router,
    "settings": settings_router,
    "setup": setup_router,
    "mastery": mastery_router,
    "study": study_router,
    "summarize": summarize_router,
    "tags": tags_router,
}

# settings and setup are always registered: the Settings drawer needs one, and
# the other is what a user with an incomplete install has to reach. devices is
# how any caller but the app gets in, media_links how it loads media, and changes how it
# keeps its cache; libraries is which library the app opens.
_ALWAYS = {"settings", "setup", "devices", "media_links", "changes", "libraries"}
_enabled = enabled_routers(_mode) | _ALWAYS
for _name, _router in ROUTER_REGISTRY.items():
    if _name in _enabled:
        app.include_router(_router, prefix=_API_PREFIX)

# Misc app-level endpoints that live alongside the routers (root in dev, /api in prod).
misc_router = APIRouter()

# Probes are registered at BOTH the root and the API prefix. Process supervisors,
# container health checks and the desktop shell all probe before any SPA exists
# and know nothing about /api; the SPA calls them through its own /api base. When
# these lived only at the root, the About dialog's version request for
# /api/health hit serve_spa's 404-for-api/ guard in every shipped build.
probe_router = APIRouter()


@probe_router.get("/health", dependencies=[device_scope("read")])
async def health():
    # `mode` decides which surfaces are mounted; the smoke harness reads it to
    # skip scripts for surfaces this server does not serve.
    return {"status": "ok", "version": _APP_VERSION, "mode": _mode}


@probe_router.get("/healthz", dependencies=[device_scope("read")])
async def healthz():
    """Lightweight liveness probe for containers and monitors (no DB)."""
    from datetime import UTC, datetime

    return {"status": "ok", "timestamp": datetime.now(UTC).isoformat()}


# Not a device's: a phase's detail can carry an error naming paths on this computer.
@probe_router.get("/setup/status")
async def setup_status():
    """What startup has actually finished, as opposed to /health's 200."""
    snapshot = get_startup_status().snapshot()
    snapshot["version"] = _APP_VERSION
    return snapshot


@misc_router.get("/settings")
async def read_settings(settings: Settings = Depends(get_settings)):
    def mask(value: str) -> str:
        if value:
            return value[:4] + "***"
        return ""

    return {
        "DATA_DIR": settings.DATA_DIR,
        "OLLAMA_URL": settings.OLLAMA_URL,
        "LOG_LEVEL": settings.LOG_LEVEL,
        # The model that would actually serve a chat, which is not always the
        # configured default: Settings can point elsewhere.
        "chat_model": _resolve_chat_model(),
        "PHOENIX_ENABLED": settings.PHOENIX_ENABLED,
        "OPENAI_API_KEY": mask(settings.OPENAI_API_KEY),
        "ANTHROPIC_API_KEY": mask(settings.ANTHROPIC_API_KEY),
        "GOOGLE_API_KEY": mask(settings.GOOGLE_API_KEY),
        "LANGFUSE_PUBLIC_KEY": mask(settings.LANGFUSE_PUBLIC_KEY),
        "LANGFUSE_SECRET_KEY": mask(settings.LANGFUSE_SECRET_KEY),
    }


class SettingsUpdate(RootModel[dict[str, str]]):
    pass


@misc_router.patch("/settings")
async def patch_settings(
    request: SettingsUpdate,
    session: AsyncSession = Depends(get_db),
) -> dict:
    # Writes straight to the settings table, so it does NOT reach the OS keyring.
    # Secrets must go through PATCH /settings/llm, which routes them via
    # settings_service (keyring where there is one, `__plain__:` in a container).
    # Never add an API key to whatever calls this.
    updates = request.root
    repo = SettingsRepo(session)
    for key, value in updates.items():
        await repo.put(key, value)
    await session.commit()
    return {"updated": list(updates.keys())}


class OllamaPullRequest(BaseModel):
    model: str


@misc_router.post("/settings/ollama/pull")
async def pull_ollama_model(request: OllamaPullRequest) -> StreamingResponse:
    model = request.model.strip()
    if not model:
        raise HTTPException(status_code=400, detail="model is required")

    async def _stream():
        # Ollama's HTTP API, not `ollama pull`. Spawning the binary required it
        # on PATH, which a GUI-launched process does not have, and it yielded
        # text lines instead of byte counts.
        async for event in install_ollama_model(model):
            if event["state"] == "failed":
                yield f"data: error: {event['detail']}\n\n"
                return
            if detail := event.get("detail"):
                yield f"data: {detail}\n\n"
        yield "data: done\n\n"

    return StreamingResponse(_stream(), media_type="text/event-stream")


@misc_router.get("/settings/storage")
async def read_storage(settings: Settings = Depends(get_settings)) -> dict:
    data_dir = library_root(settings)

    def dir_size_mb(path: Path) -> float:
        if not path.exists():
            return 0.0
        total = sum(f.stat().st_size for f in path.rglob("*") if f.is_file())
        return round(total / (1024 * 1024), 2)

    return {
        "corpus_mb": dir_size_mb(data_dir / "corpus"),
        "images_mb": dir_size_mb(data_dir / "images"),
        "notes_mb": dir_size_mb(data_dir / "notes"),
        "audio_mb": dir_size_mb(data_dir / "audio"),
        "db_mb": dir_size_mb(data_dir / "luminary.db")
        if (data_dir / "luminary.db").exists()
        else 0.0,
    }


app.include_router(misc_router, prefix=_API_PREFIX)

# The schema is a read a paired device may make (smoke against a server sends a token); the
# middleware guards its root path in every mode (`SCHEMA_PATH`).
schema_router = APIRouter(include_in_schema=False)


@schema_router.get(SCHEMA_PATH, dependencies=[device_scope("read")])
async def openapi_schema() -> JSONResponse:
    return JSONResponse(app.openapi())


if _mode == "full":

    @schema_router.get("/docs", dependencies=[Depends(require_this_computer)])
    async def swagger_docs() -> HTMLResponse:
        return get_swagger_ui_html(openapi_url="/openapi.json", title="Luminary API")


app.include_router(schema_router)
app.include_router(probe_router, prefix=_API_PREFIX)
if _API_PREFIX:
    app.include_router(probe_router, include_in_schema=False)

# Outermost, so a request refused by any other middleware is still recorded.
app.add_middleware(
    RequestLogMiddleware,
    api_prefix=_API_PREFIX,
    serves_spa=_mode == "public",
    quiet_paths=frozenset(route.path for route in probe_router.routes),
)


def resolve_spa_asset(dist: Path, full_path: str) -> Path | None:
    """Resolve a request path to a real file inside ``dist``, or None.

    Returns None for empty paths and for any path that escapes ``dist`` (e.g.
    ``../`` traversal), so callers fall back to index.html. Containment is the
    load-bearing check: ``serve_spa`` is the only unauthenticated catch-all in
    prod, so a path that resolves outside ``dist`` must never be served.
    """
    if not full_path:
        return None
    candidate = (dist / full_path).resolve()
    if candidate.is_file() and candidate.is_relative_to(dist.resolve()):
        return candidate
    return None


# In public mode, serve the built SPA. The API is under /api, so everything else
# falls back to index.html for client-side routing (real files are served directly).
if _mode == "public":
    _DIST = spa_dist()

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str) -> FileResponse:
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not Found")
        asset = resolve_spa_asset(_DIST, full_path)
        if asset is not None:
            return FileResponse(asset)
        index = _DIST / "index.html"
        if not index.is_file():
            # The SPA isn't built (or is mid-rebuild). Return a clean 503 rather
            # than letting FileResponse raise a 500 stack trace at the user.
            raise HTTPException(
                status_code=503,
                detail="Frontend not built. Run `make build` (dist/ is missing or rebuilding).",
            )
        return FileResponse(index)
