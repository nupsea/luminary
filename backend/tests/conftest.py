"""Session-scoped test isolation fixture.

Ensures all tests use an isolated temp directory for DATA_DIR instead of the
production ~/.luminary path.  This prevents:

  - Accidental reads/writes to production SQLite or LanceDB data

Individual test files may still monkeypatch DATA_DIR further (e.g. test_db
fixtures with in-memory SQLite).  The session fixture provides the safe
baseline: even tests that don't define their own DB fixture will never touch
~/.luminary.
"""

import asyncio
import asyncio.base_events
import concurrent.futures
import os
import shutil
import socket
import time
import warnings
from pathlib import Path
from typing import NamedTuple
from unittest.mock import patch

import keyring
import keyring.backend
import keyring.errors
import pytest
import pytest_asyncio
from aiosqlite_closed_loop import install as _keep_aiosqlite_threads_serving
from exit_trace import install_from_env as _trace_exits_if_asked
from inherited_work import settle_inherited_work
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker
from task_drain import dispose_engine
from timeout_notice import (  # noqa: F401 - hooks: a timed-out test names itself
    pytest_timeout_cancel_timer,
    pytest_timeout_set_timer,
)

# litellm's import calls load_dotenv() unless LITELLM_MODE=PRODUCTION, copying the
# CWD's backend/.env (which install.sh writes) into os.environ, where it outranks
# every .env a test writes. Must precede any import that reaches litellm.
os.environ["LITELLM_MODE"] = "PRODUCTION"

# Filter aiosqlite DeprecationWarning for Python 3.12+ datetime adapter
warnings.filterwarnings("ignore", category=DeprecationWarning, module="aiosqlite")

# A test's loop closing mid-query no longer kills that connection's thread and
# strands its SQLite handle (#476, #211); see tests/aiosqlite_closed_loop.py.
_keep_aiosqlite_threads_serving()

# Who ends a Windows worker with status 1 and no output (#476, #211): on in that CI job only.
_trace_exits_if_asked()


class _InMemoryKeyring(keyring.backend.KeyringBackend):
    priority = 100

    def __init__(self):
        self._store: dict[tuple[str, str], str] = {}

    def set_password(self, service, username, password):
        self._store[(service, username)] = password

    def get_password(self, service, username):
        return self._store.get((service, username))

    def delete_password(self, service, username):
        if (service, username) not in self._store:
            raise keyring.errors.PasswordDeleteError("not found")
        del self._store[(service, username)]


@pytest.fixture(autouse=True)
def in_memory_keyring():
    """Every test gets an in-memory keyring: a real one wrote test keys into the
    developer's login keychain under the app's own service name."""
    backend = _InMemoryKeyring()
    keyring.set_keyring(backend)
    yield backend
    keyring.core._keyring_backend = None  # noqa: SLF001


_HUB_HOSTS = ("huggingface.co", "hf.co")


@pytest.fixture(autouse=True)
def no_model_hub_traffic(monkeypatch):
    """Refuse every Hugging Face lookup and fail the test that made it.

    Download paths swallow their own errors (an install reports `failed` and the
    test still passes), so refusing alone would hide the call; failing names it.
    """
    attempts: list[str] = []
    real_getaddrinfo = socket.getaddrinfo

    def guarded(host, *args, **kwargs):
        name = str(host).lower()
        if any(name == h or name.endswith("." + h) for h in _HUB_HOSTS):
            attempts.append(name)
            raise socket.gaierror(f"tests may not reach {name}")
        return real_getaddrinfo(host, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", guarded)
    yield
    if attempts:
        pytest.fail(f"test reached the model hub: {sorted(set(attempts))}")


@pytest.fixture(scope="session", autouse=True)
def host_is_supported():
    """Pin the host-support verdict so the suite does not read the hardware.

    `host_support.local_inference_support()` refuses local inference on a machine
    with no accelerator, and `LLMService._resolve_model` turns that into a
    `DependencyUnavailable`. Left to read the real machine, the suite passes on an
    Apple Silicon laptop and fails on a GitHub runner -- which is exactly what
    happened: `test_llm.py` lost seven tests and then hung out the job.

    A test suite may not have a different result on different hardware. Tests that
    exercise the refusal patch `local_inference_support` themselves
    (`test_host_support.py`), which is the only honest way to assert on a verdict.
    """
    previous = os.environ.get("LUMINARY_HOST_SUPPORTED")
    os.environ["LUMINARY_HOST_SUPPORTED"] = "1"
    yield
    if previous is None:
        os.environ.pop("LUMINARY_HOST_SUPPORTED", None)
    else:
        os.environ["LUMINARY_HOST_SUPPORTED"] = previous


@pytest.fixture(scope="session", autouse=True)
def isolated_data_dir(tmp_path_factory):
    """Set DATA_DIR to a session-scoped temp directory for all tests.

    Runs once before any test; tears down after all tests complete.
    It is safe to run the full test suite alongside a live dev backend.
    """
    data_dir = str(tmp_path_factory.mktemp("luminary_test_data"))
    os.environ["DATA_DIR"] = data_dir

    # Model weights are the one thing a fresh DATA_DIR must not re-fetch. They are
    # content-addressed downloads rather than library state, and every model cache
    # hangs off `DATA_DIR/models/<slug>` -- the embedder, the cross-encoder, GLiNER
    # and `model_prefetch` all read it. A per-session temp dir therefore made every
    # suite run re-download them: bge-small alone costs a measured 22.8s on first
    # encode against 0.01s warm, and `POST /notes` pays it inside a fire-and-forget
    # `run_in_executor`, which is where it became the I-40 teardown wedge.
    #
    # Only the cache is shared; every other path stays isolated, so a live dev
    # backend is still safe to run alongside the suite. Nothing in the app deletes
    # this directory -- component uninstall removes a tool binary, not a model.
    shared_models = Path(
        os.environ.get("LUMINARY_TEST_MODEL_CACHE")
        or Path.home() / ".cache" / "luminary" / "test-models"
    ).expanduser()
    shared_models.mkdir(parents=True, exist_ok=True)
    Path(data_dir, "models").symlink_to(shared_models, target_is_directory=True)
    # Disable Phoenix tracing so tests do not try to bind port 4317/6006.
    # This prevents conflicts when a live dev backend is running concurrently.
    os.environ["PHOENIX_ENABLED"] = "false"

    # No test may reach a live model. Several write paths fire background LLM
    # work that swallows its own errors -- `POST /notes` generates a description
    # via `asyncio.create_task` (routers/notes.py:121) -- so on a developer
    # machine with Ollama running, the first such test silently loaded whatever
    # LITELLM_DEFAULT_MODEL names and left it resident for the keep-alive window:
    # measured at 10.3GB, on every `make ci`, started by the first note test.
    # A closed port is the honest answer for a unit suite: the fire-and-forget
    # paths log and move on, and a test that genuinely needs a model must mock
    # it or carry the e2e marker.
    os.environ["OLLAMA_URL"] = "http://127.0.0.1:1"

    # Pin every model knob to its declared default, overriding `backend/.env`.
    # pydantic-settings ranks env vars above the file, so without this a
    # developer's .env *is* the suite's idea of the product defaults: this
    # machine's pins `ollama/qwen2.5:14b-instruct` while the shipped default is
    # `ollama/qwen3.5:4b`. It has already broken a test that passed on GitHub
    # (which has no .env) and failed locally, and it silently makes any
    # model-resolution assertion a statement about the developer's box.
    # Read from the field defaults so there is nothing here to drift.
    from app.config import Settings  # noqa: PLC0415

    for _knob in (
        "LITELLM_DEFAULT_MODEL",
        "LITELLM_GENERATION_MODEL",
        "VISION_MODEL",
        "FLASHCARD_FACTUALITY_MODEL",
        "FLASHCARD_WRITER",
        "LUMINARY_MEMORY_PROFILE",
    ):
        os.environ[_knob] = str(Settings.model_fields[_knob].default)

    # Clear the settings LRU cache so get_settings() picks up the new env var.
    from app.config import get_settings

    get_settings.cache_clear()

    # Reset module-level singletons so they are (re)created against the temp
    # data_dir rather than whatever path they may have been initialised with.
    import app.database as db_module
    import app.services.graph as graph_module
    import app.services.vector_store as vs_module

    db_module._engine = None
    db_module._session_factory = None
    graph_module._graph_service = None
    vs_module._lancedb_service = None

    yield data_dir

    # Teardown: remove the env var and clear the settings cache so the next
    # process (or interactive session) is not affected.
    os.environ.pop("DATA_DIR", None)
    os.environ.pop("PHOENIX_ENABLED", None)
    from app.config import get_settings as _gs

    _gs.cache_clear()


@pytest.fixture(autouse=True)
def _reset_lancedb_singleton():
    """Drop the cached LanceDB service before each test.

    The service is a module-level singleton; without this it persists across
    the whole suite, so note/chunk vectors from 1676 tests pile into one
    instance until LanceDB spills to disk under memory pressure and errors
    (LanceError(IO): Spill) -- which flakes note/embed-adjacent tests. Resetting
    per test gives each a fresh, small store (recreated lazily against the
    current DATA_DIR; on-disk data for shared dirs is reopened intact).
    """
    import app.services.vector_store as _vs_module

    _vs_module._lancedb_service = None
    yield


@pytest.fixture(autouse=True)
def _settings_from_this_tests_env():
    """A task reading settings late in one test's teardown caches that test's DATA_DIR (#211)."""
    from app.config import get_settings

    get_settings.cache_clear()
    yield


@pytest.fixture(autouse=True)
def _fresh_pairing_state():
    """Pairing state is module-level, and every test client pairs from the same address: pairings
    in earlier files on one xdist worker used up the 4-per-300s window, so whichever pairing test
    came fifth got a 429. Which test that is depends on how files land on workers."""
    from app.services import devices

    devices._active_code = None
    devices._attempts.clear()
    yield


@pytest.fixture(autouse=True)
def _no_inherited_work():
    settle_inherited_work(Path(os.environ["DATA_DIR"]) / "luminary.db")
    yield


@pytest.fixture(autouse=True)
def _fresh_default_engine():
    """Give each test its own default engine; the database file itself is kept.

    Each TestClient runs on its own loop, and aiosqlite answers a call on the loop that
    made it: a pooled connection whose call returns after that loop closed loses its
    worker thread (`RuntimeError: Event loop is closed`), and the next test's call on
    it never returns.

    The engines are disposed, not dropped. Collecting an engine closes nothing: each
    pooled aiosqlite connection kept its thread and its handle on the file, and a worker
    reached 20 of them before a SQLite call on Windows sat out the 120 s timeout (#476).
    Disposed on a fresh loop in its own thread, since a test's loop may still be running.
    """
    yield
    from app.database import dispose_engines

    with concurrent.futures.ThreadPoolExecutor(1) as pool:
        pool.submit(asyncio.run, dispose_engines()).result()


# --- The default-executor join, bounded -------------------------------------
#
# `with TestClient(app)` runs the app on anyio's blocking portal, whose thread ends
# in `asyncio.Runner.close()` -> `loop.shutdown_default_executor(THREAD_JOIN_TIMEOUT)`.
# That constant is **300 seconds**, and the join waits out every thread the loop's
# default executor is still running -- which is every `asyncio.to_thread` call, and
# I-2 puts LanceDB there, with the embedder and GLiNER loads landing there
# too. One fire-and-forget task still inside a `to_thread` when the client exits
# therefore parks `TestClient.__exit__` until that call returns on its own, far past
# the 120s per-test timeout, which kills the session and blames whichever test
# happened to own that client.
#
# **This is a second mechanism, not the task-gathering one `_drain_leaked_tasks`
# below handles, and no amount of task-draining reaches it.** Measured on this repo:
# a 30s executor call held `__exit__` for 30.3s with *no pending task at all*.
# Nothing awaits these threads through a task, so there is nothing to cancel or
# detach -- which is why the hang survived two rounds of task-draining fixes. Both
# mechanisms are real; they just need different remedies.
#
# 30s is bracketed by two measured cases: a GLiNER load takes ~6s and must never trip
# this, and the per-test timeout is 120s, so one wedged client has to stay well under
# it or the session dies anyway. On timeout the stdlib abandons the executor with
# `shutdown(wait=False)`, which is the behaviour we want -- the threads finish on
# their own, after the test that leaked them has stopped blocking the suite.
_EXECUTOR_JOIN_GRACE_S = 30.0

SLOW_EXECUTOR_JOINS: list[str] = []
_CURRENT_NODEID = ""

_original_shutdown_default_executor = asyncio.base_events.BaseEventLoop.shutdown_default_executor


async def _bounded_shutdown_default_executor(self, timeout=None):
    """Join the default executor for `_EXECUTOR_JOIN_GRACE_S`, never for 300.

    The grace is read from the module global on every call so a test can shorten
    it; `timeout` from the caller is deliberately ignored, because the only caller
    is the stdlib passing its own 300s constant.
    """
    started = time.monotonic()
    await _original_shutdown_default_executor(self, _EXECUTOR_JOIN_GRACE_S)
    elapsed = time.monotonic() - started
    if elapsed >= _EXECUTOR_JOIN_GRACE_S:
        SLOW_EXECUTOR_JOINS.append(f"{_CURRENT_NODEID} :: waited {elapsed:.1f}s")


asyncio.base_events.BaseEventLoop.shutdown_default_executor = _bounded_shutdown_default_executor


def pytest_runtest_setup(item):
    # Attribution for the report above: the join happens during teardown, by which
    # point the node is no longer current.
    global _CURRENT_NODEID
    _CURRENT_NODEID = item.nodeid


UNDRAINABLE_TASKS: list[str] = []


def _detach_from_loop_shutdown(task: asyncio.Task) -> None:
    """Remove a task from the registry that asyncio's loop-close routine walks.

    There is no public API: `_cancel_all_tasks()` reads `asyncio.all_tasks()`, so
    unregistering the task is the only way to stop it being waited on.
    """
    try:
        import _asyncio

        _asyncio._unregister_task(task)
        return
    except Exception:  # noqa: BLE001 - pure-Python asyncio has no C accelerator
        pass
    try:
        asyncio.tasks._all_tasks.discard(task)  # type: ignore[attr-defined]
    except Exception:  # noqa: BLE001 - best effort; a hang here is worse than a miss
        pass


def pytest_terminal_summary(terminalreporter):
    if SLOW_EXECUTOR_JOINS:
        terminalreporter.section(
            "Background thread work outlived its test (executor join abandoned)", sep="="
        )
        for entry in SLOW_EXECUTOR_JOINS:
            terminalreporter.write_line(f"  {entry}")
    if not UNDRAINABLE_TASKS:
        return
    terminalreporter.section("Leaked background tasks (ignored cancellation)", sep="=")
    for entry in UNDRAINABLE_TASKS:
        terminalreporter.write_line(f"  {entry}")


def _task_module(task: asyncio.Task) -> str:
    """Module that a task's coroutine was defined in, or "" if it cannot be read."""
    coro = task.get_coro()
    frame = getattr(coro, "cr_frame", None) or getattr(coro, "ag_frame", None)
    if frame is None:
        return ""
    return str(frame.f_globals.get("__name__", ""))


@pytest_asyncio.fixture(autouse=True)
async def _drain_leaked_tasks(request):
    """Cancel any fire-and-forget task the test spawned, while its loop is still alive.

    Routers fire ~12 kinds of background task (document pre-generate, tag enrichment,
    note embedding/description, XP awards...). In the app that is correct: the loop
    outlives them. Under pytest-asyncio each test gets its OWN loop, so a task spawned
    by test A is bound to loop A -- and whatever the task is awaiting (an LLM call, an
    embedder load, a DB handle) resolves on a loop that is about to close. The task then
    surfaces in a LATER test's teardown, where the finalizer awaits a future that can
    never complete, and the suite hangs at the 120s timeout blaming an innocent test.

    Cancelling here, inside the owning loop, is the only point where cancellation can
    actually be processed.

    Only tasks running OUR code are cancelled. Tests marked @pytest.mark.anyio are driven
    by anyio's TestRunner, which runs the test -- and this very fixture -- from its own
    asyncio tasks. Cancelling everything except `current` therefore cancelled the harness
    running the test, which surfaced as CancelledError at teardown of every anyio test and
    as "previous item was not torn down properly" in the tests after it.
    """
    yield
    current = asyncio.current_task()
    leaked = [
        t
        for t in asyncio.all_tasks()
        if t is not current and not t.done() and _task_module(t).startswith("app.")
    ]
    for t in leaked:
        t.cancel()
    if leaked:
        # Bounded: a task stuck in a thread executor cannot be cancelled, and waiting
        # forever for it would recreate the hang this fixture exists to prevent.
        await asyncio.wait(leaked, timeout=5)

    # Anything still alive ignored its cancellation -- typically sitting in a thread
    # executor (GLiNER/NER, embedding) where cancellation cannot land until the call
    # returns. Left registered, it is then gathered by the loop-close routine WITHOUT a
    # timeout, so one such task hangs the run until the 120s session timeout kills it,
    # blaming whichever test was running. Detaching lets teardown finish; the task is
    # already cancelled and its loop is going away regardless. Reported at session end
    # so the leak stays visible rather than silently tolerated.
    survivors = [t for t in leaked if not t.done()]
    for t in survivors:
        UNDRAINABLE_TASKS.append(f"{request.node.nodeid} :: {_task_module(t)} :: {t!r}")
        _detach_from_loop_shutdown(t)


@pytest.fixture(autouse=True)
def _isolate_model_lab_history(tmp_path_factory):
    """Keep the suite out of the committed model-comparison record.

    `model_lab` appends a row per run to `evals/model_matrix_history.jsonl`, which
    is what P6 reads to compare models, and the tests monkeypatch the runner but
    never the path. Every suite run therefore appended stub arms to the real file:
    68 of its 79 rows were test output, so anyone reading it to compare two models
    was reading mostly runs that never happened.
    """
    from app.services import model_lab

    path = tmp_path_factory.mktemp("model_lab") / "model_matrix_history.jsonl"
    with patch.object(model_lab, "HISTORY_PATH", path):
        yield


@pytest.fixture(autouse=True)
def _no_real_library_summary_generation():
    """Stop summary_node's fire-and-forget task from outliving the test that spawned it.

    scope='all' with no cached library summary fires
    `asyncio.create_task(_generate_library_summary_task())`. In the app that is
    correct -- it warms the summary for next time. In tests it is a live task holding
    an LLM call, and pytest-asyncio gives each test its own event loop: the task
    outlives its test, and the NEXT loop close calls _cancel_all_tasks, which cancels
    then gathers. An LLM call sitting in a thread executor cannot be cancelled, so the
    gather blocks until the 120s per-test timeout kills the whole session -- attributed
    to whatever unlucky test happened to be running (seen on CI in test_note_title, and
    locally ~30% into the suite; the culprit is neither).

    Neutralising the coroutine keeps the create_task call observable -- tests asserting
    that generation was fired still pass -- while the task completes instantly.
    """

    async def _noop() -> None:
        return

    with patch("app.runtime.chat_nodes.summary._generate_library_summary_task", _noop):
        yield


@pytest.fixture(autouse=True)
def _no_real_library_summary_refresh(request):
    """The same leak, reached from ingestion rather than from chat.

    `enrichment_enqueue_node` fires `_run_pregenerate` as a background task, and
    `pregenerate` ends by calling `refresh_library_summary`, which streams a
    library summary and touches the database. A test that runs real ingestion --
    `test_e2e_upload` does, and needs to -- therefore spawns a DB-touching task
    that outlives its event loop.

    Observed as a 120s session timeout attributed to `test_e2e_upload`, whose
    captured stderr carries the real story: `stream_library_summary failed ...
    no such table: summaries`, the in-memory database of an earlier test already
    disposed, with aiosqlite's `_connection_worker_thread` still blocked. That
    thread is why `_drain_leaked_tasks` cannot save it -- a task parked in a
    thread executor cannot be cancelled, only detached.

    Neutralised rather than suppressed: ingestion still runs for real and still
    schedules the task, so anything asserting that it was scheduled still holds.
    Only the part that reaches the database after the loop is gone is removed.

    A test whose subject *is* this method opts out with
    `@pytest.mark.real_library_summary`, which is what keeps the neutralisation
    from hiding the behaviour it is meant to keep out of other tests' loops.
    """
    if "real_library_summary" in {m.name for m in request.node.iter_markers()}:
        yield
        return

    async def _noop(self) -> None:
        return

    with patch("app.services.library_summary.LibrarySummaryService.refresh_library_summary", _noop):
        yield


# Deterministic service stubs live in tests/stubs.py (Belief #25)
# Test files import directly: from stubs import MockLLMService


class MemoryDB(NamedTuple):
    engine: AsyncEngine
    factory: async_sessionmaker
    tmp_path: Path


@pytest.fixture(scope="session")
def _schema_template(tmp_path_factory) -> Path:
    """The schema built once; each test copies the file (~10 ms) instead of
    running the DDL (~1 s on a file, several on Windows CI)."""
    from app.database import make_engine
    from app.db_init import create_all_tables

    path = tmp_path_factory.mktemp("schema") / "template.db"

    async def build() -> None:
        engine = make_engine(f"sqlite+aiosqlite:///{path}")
        await create_all_tables(engine)
        await engine.dispose()

    # Its own thread: a session fixture can be set up while a test's loop is running.
    with concurrent.futures.ThreadPoolExecutor(1) as pool:
        pool.submit(asyncio.run, build()).result()
    return path


@pytest.fixture
async def memory_db(tmp_path, monkeypatch, _schema_template):
    """A per-test SQLite database wired into `app.database`'s singletons.

    The one copy of what 96 test files each defined as their own `test_db` (#50).
    A file, not `:memory:`: an in-memory engine is one StaticPool connection, so a
    request and its background sessions share a transaction and one's rollback
    drops the other's committed-looking write. Production pools per session.
    """
    import app.database as db_module
    from app.config import get_settings
    from app.database import make_engine

    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    db_file = tmp_path / "test.db"
    shutil.copyfile(_schema_template, db_file)
    engine = make_engine(f"sqlite+aiosqlite:///{db_file}")
    factory = async_sessionmaker(engine, expire_on_commit=False)
    # Saved by hand, not via monkeypatch: several tests call monkeypatch.undo()
    # mid-test, which would unwire the database under them.
    saved = db_module._engine, db_module._session_factory
    db_module._engine, db_module._session_factory = engine, factory

    yield MemoryDB(engine, factory, tmp_path)

    db_module._engine, db_module._session_factory = saved
    get_settings.cache_clear()
    await dispose_engine(engine)


@pytest.fixture
def unit_writer(monkeypatch):
    """Flashcard generation on the unit path (#191), which the notes writer replaced."""
    from app.config import get_settings

    monkeypatch.setenv("FLASHCARD_WRITER", "units")
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@pytest.fixture
def single_prompt(monkeypatch):
    """Flashcard generation on the single-prompt path, which the notes writer replaced."""
    from app.config import get_settings

    monkeypatch.setenv("FLASHCARD_WRITER", "prompt")
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@pytest.fixture
def test_db(memory_db):
    """(engine, factory, tmp_path). A file needing a different shape overrides this."""
    return memory_db


@pytest.fixture
def card_documents():
    """Give each flushed flashcard a stand-in document row, for files whose subject is the card.

    flashcards.document_id is a foreign key (#242). Opt in per file with
    `pytestmark = pytest.mark.usefixtures("card_documents")`; a test of the key itself must not.
    """
    from sqlalchemy import event
    from sqlalchemy.dialects.sqlite import insert
    from sqlalchemy.orm import Session

    from app.models import DocumentModel, FlashcardModel

    def _before_flush(session, _context, _instances):
        new = session.new
        doc_ids = {o.document_id for o in new if isinstance(o, FlashcardModel) and o.document_id}
        doc_ids -= {o.id for o in new if isinstance(o, DocumentModel)}
        if doc_ids:
            rows = [
                {"id": d, "title": d, "format": "txt", "form": "entries", "file_path": "/x"}
                for d in sorted(doc_ids)
            ]
            session.connection().execute(insert(DocumentModel).on_conflict_do_nothing(), rows)

    event.listen(Session, "before_flush", _before_flush)
    yield
    event.remove(Session, "before_flush", _before_flush)
