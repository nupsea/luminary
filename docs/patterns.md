# Luminary Backend Patterns

Patterns discovered through completed stories. Read before implementing new features.

## DateTime and Timezones

- **SQLite aiosqlite tz-naive columns**: aiosqlite returns DateTime columns as tz-naive even when stored from tz-aware datetimes. Any service comparing stored timestamps against `datetime.now(UTC)` must normalize first: `dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt`.

## Business Logic Patterns

- **Streak computation**: collect distinct UTC dates from completed rows into a `set[date]`, then walk back day-by-day from today checking set membership. Avoids window functions and works reliably across SQLite.
- **Single-active-resource invariant**: enforce in service via a query filter (e.g., `_get_active_or_paused()`) + a typed exception (e.g., `ActiveSessionExists(existing_id)`); map the exception to HTTP 409 in the router with `existing_id` in the detail payload.
- **Service-level ON DELETE SET NULL**: SQLite cannot ALTER ADD FK, so implement cascade-delete logic in the service. Before deleting a parent row whose ID is referenced by a nullable column in a child table, run `UPDATE child_table SET fk_col=NULL WHERE fk_col=:parent_id`; the FK column remains a plain nullable index. This pattern applies to any ownership relationship where foreign keys cannot be declared.
- **Type-dispatched compute methods**: keep the dispatcher trivial -- a series of `if self.type == 'A': return await self._compute_A()` branches ending with `raise InvalidType`. Each branch is independently testable and logic stays out of the dispatcher.
- **Subprocess backend URL constant**: When launching subprocesses from within a backend service (e.g., eval runner), they need to reach the backend API. Store the URL as a module-level constant (`_BACKEND_URL = "http://localhost:7820"`) and pass it as `--backend-url` to all subprocess invocations. Avoids hard-coded ports scattered across code.

## Stores and imports

- **AsyncSession** is not safe for concurrent use: never share one across `asyncio.gather` tasks. Give each task its own session, or serialise with `Semaphore(1)` (was I-1).
- **FTS5 UNINDEXED columns** are unreliable for equality on a large table. Read through the content shadow table (`notes_fts_content WHERE c1 = :nid`; columns follow CREATE order) and delete by rowid (was I-4).
- **List fields from a model** can arrive nested (`[["a", "b"]]`). Flatten one level and stringify where the value enters, never inventing one, because the schema that rejects it fails the whole batch (`_string_list`; was I-42).
- **Circular imports**: break a cycle with a lazy import inside the function (`from app.runtime.X import fn  # noqa: PLC0415`); tests then patch `app.runtime.X.fn`, not the call site.
- **Settings**: import `get_settings` at module level in services, never lazily and never under a bare `except`, so the patch target stays predictable.
- **SSE generators**: persist rows before the LLM call, and `await session.rollback()` explicitly in the error handler; the implicit rollback on close is not enough after a generator raises.

## ORM Relationships

- **`models.py` declares no `relationship()`, and nothing uses `selectinload`/`joinedload`.** Every association is joined by hand. This is deliberate: under async SQLAlchemy a lazy load outside the greenlet context raises `MissingGreenlet` at runtime, so an unannotated relationship access is a production error rather than a slow query. Keep writing explicit joins. The cost is that a "fetch children for each parent" loop is easy to write and reads as normal code -- when you need one, build a single grouped query keyed by parent id, not a query per row.

## Domain Exceptions

- **Services and repos raise `app.exceptions.LuminaryError` subclasses, never `HTTPException`.** `main.py` registers one handler that maps `status_code` to the response and spreads `extra` into the body. `NotFound`/`Conflict`/`InvalidInput`/`DependencyUnavailable` cover the common cases; a domain hierarchy (e.g. `GoalError`) subclasses `LuminaryError` and sets `status_code` per leaf. A router may still catch a specific type to add context, but it no longer has to -- an unmapped domain error returns its own status instead of a 500. `repos/_helpers.get_or_404` keeps its name and raises `NotFound`.

## Ingestion graph

- **A node that cannot continue raises; it never returns `status="error"`.** Every ingestion node is added with `error_handler=_to_error_finalize` (`workflows/ingestion.py`), which records the message on the document. A failure the next attempt can fix gets a `RetryPolicy` limited to its own exception type, as `embed` has for `VectorCountMismatch`. A node that may fail without failing the document catches its own errors, as `keyword_index` and `section_summarize` do. `test_ingestion_error_routing.py` and `test_graph_shape.py` pin both.
- **Keep the ingestion graph sequential.** In the LangGraph that `pyproject.toml` pins, a node that raises while another node runs in the same step skips its `error_handler` and fails the whole run, so the document gets no error message. Parallelising `keyword_index` with `embed` was measured not to be worth it: across 360 dev-library ingests, `keyword_index` averaged 0.11 s and `embed` 34 s.
- **A stage that persists something new records it where it is discovered, never only in graph state.** A resumed run (`resume_ingestion`) rebuilds its state from the rows, so a value that was held only in memory is lost: the word and page counts are written by `parse_node`, not at the end of the run. A stage added after `entity_extract` must also be idempotent (I-74), and a new resume entry goes in `_RESUME_AT`.

## Database Migrations and Schema Evolution

- **Replace model in-place with table name unchanged**: keep the SQLAlchemy class declaration as the new schema (so `create_all` generates the correct CREATE TABLE for fresh databases) and add idempotent ALTER TABLE statements in `db_init.py` for existing databases with the old schema. New columns are nullable by default; legacy NOT NULL columns in old databases are tolerated by the new model if it declares them nullable.
- **Long-running uvicorn --reload and schema mutations**: the file-watcher does not invalidate the SQLAlchemy connection pool's cached prepared-statement metadata when a table is dropped or recreated outside the process. After a manual DROP/CREATE on a watched table, restart the worker (kill and relaunch); --reload alone is insufficient.

## Search and Retrieval

- **Asymmetric query expansion for hybrid search**: SQLite FTS5 MATCH uses implicit AND across tokens, so appending tokens absent from the corpus collapses BM25 recall to zero. Route different expansions to different tiers: feed expansion (e.g., graph-augmented entity tokens) to dense vector search (which rewards semantic similarity regardless of exact token match), and keep keyword (FTS5) search on the original query. Exception: HyDE-style hypothetical-answer expansion is generated to look like source text and can flow into both because it shares vocabulary with the corpus.
- **FTS5 AND-first with OR backfill for NL queries**: the same implicit-AND behavior also makes a *plain natural-language question* (which no single chunk contains verbatim) return nothing. `HybridRetriever.keyword_search` therefore runs the precise AND MATCH first (best precision), and only if it under-fills `k` does it run a second OR MATCH (`term1 OR term2 …`, BM25-ranked) to backfill the remaining slots — keeping the exact AND hits ranked on top. `_sanitize_fts_query` stays a pure sanitizer (strip operator chars, no join); the AND/OR strategy lives in the executor. BM25 is lower-is-better, so `_fts_match` negates it: a keyword `ScoredChunk` is higher-is-better like every other. A raw BM25 score in a `ScoredChunk` is a bug — `_expand_context`'s descending sort once served every keyword-only search worst first (`test_keyword_only_search_keeps_bm25_order_through_context_expansion`). Repo rows (`RetrievalRepo.fts_chunks`, `NoteRepo`) stay raw BM25, in the query's order.

## FastAPI Routing

- **Literal vs. parametric endpoint ordering**: register literal-segment endpoints (e.g., `/resource/active`, `/resource/stats`) BEFORE `/resource/{id}/...` so the router does not match the literal segment as a path parameter.
- **HTTP 204 responses**: use `Response(status_code=204)` directly; FastAPI cannot serialize a `None` body via `response_model=` decorator.
- **Polymorphic JSONL field normalization at API boundary**: Golden JSONL files may have `context_hint` as string or list of strings. Normalize at the API response builder, not in consumers: `def _str_hint(raw: object) -> str | None: return None if raw is None else (" ".join(str(s) for s in raw) if isinstance(raw, list) else str(raw))`. This pattern applies to any JSONL ingestion where fields have variable types.
- **Validate any request value spread into subprocess argv**: endpoints that launch a CLI (eval harness `run_eval.py` / `generate_golden.py`) build an argv list and pass request-derived strings through. A single-value option (`--model X`) consumes exactly one token and is injection-safe, but a **list-valued option spread after a `nargs="*"` flag** (`--verify-models *models`) lets a value like `--source`/`--out` be re-parsed by the child's argparse as an injected flag — an arbitrary-file read/write primitive even with no `shell=True`. Validate every element against a strict shape (`_MODEL_ID_RE = ^(ollama|openai|anthropic|gemini)/[A-Za-z0-9._:-]+$`) so no token can start with `-`. Use `Path.is_relative_to(root)` for repo-containment checks, never `str(p).startswith(str(root))` (sibling-prefix hole: `<repo>-evil`).

## Testing

- **In-memory SQLite with isolation**: `make_engine("sqlite+aiosqlite:///:memory:")` + `create_all_tables()` + monkeypatch `db_module._engine` and `db_module._session_factory`. Effective for new domains where integration tests use a fresh in-memory database per test.
- **Stale .pyc bytecode masking test failures**: When a test fails on a code path it does not logically exercise, suspect cached bytecode before the source. Run `find . -name __pycache__ -type d -exec rm -rf {} +` to clear all .pyc files. The cached bytecode can be stale after code changes and cause mismatches between what you wrote and what Python executes.
- **Patch target for lazy-imported helpers**: When a helper imports a symbol inside its function body (e.g., `from app.services.X import fn  # noqa: PLC0415`), the patch target is `app.services.X.fn` (where the symbol is defined), NOT `app.services.retriever.fn` (the call site). The lazy import re-resolves the symbol at runtime, so mocking the call-site import does not intercept the lazy fetch.

## Frontend

- **Loading, error and empty states on every surface**: a skeleton rather than a page-blocking spinner, an inline error per section, and an explicit "No X yet". No blank panels.
- **The `done` SSE event carries the clean `answer`**: replace the streamed text with `payload.answer`, because streamed tokens include citation JSON fragments.
- **Cross-tab navigation**: dispatch `new CustomEvent('luminary:navigate', { detail: { tab, filter } })`, handled in `App.tsx`; never URL hacks or router state.
- **No `MarkdownRenderer` in list or table cells**: block elements inside a `<td>` break layout; use `stripMarkdown()` from `src/lib/utils.ts`.
- **Button-based tab nav with hash persistence**: @radix-ui/react-tabs may not be installed; use state-driven buttons + `window.location.hash` for URL persistence. Initialize tab from hash: `const [activeTab, setActiveTab] = useState(() => { const hash = window.location.hash.replace('#', '') as TabId; return TABS.some(t => t.id === hash) ? hash : 'default' })`. On change: `setActiveTab(tab); window.location.hash = tab`. Style with `border-b-2 border-primary` for active, `border-transparent` for inactive.
- **localStorage snapshot for persistent UI state**: module-level `readSnapshot()`, `writeSnapshot()`, `clearSnapshot()` triplet in Zustand modules; read snapshot at module load to seed initial state; call `writeSnapshot()` in a `useEffect` on every state change. On component mount, reconcile with server (e.g., `GET /resource/active`); if server has no record, `clearSnapshot()` and reset to idle; otherwise hydrate from server response. Critical: module-level read happens once per page load, so every state mutation must call `writeSnapshot()` to persist across refresh.
- **Vitest for pure logic only**: vitest config uses "node" environment (not jsdom). Convention: extract pure functions into helpers (lib/ or store/) and unit-test those; do NOT mount React components in vitest tests. See ClozeCard.test.ts and focusUtils.test.ts as canonical patterns.
- **409 conflict-with-id discriminated union**: when an endpoint returns 409 with a conflicting resource ID, type the response as `Resource | { status: 409; existing_id_field: string }`. Fetch wrapper returns the right branch based on `res.status` -- callers stay type-safe without try/catch.
- **Web Audio API chime**: use `new (window.AudioContext || window.webkitAudioContext)()` + oscillator + gain envelope for local-first chime without bundling binary audio files. Close context via `osc.onended` to avoid leaking contexts on repeated firing. Respect a mute toggle in store.
- **Phase-aware setInterval cleanup**: gate `setInterval` with a `useEffect` that depends on `phase`. Cleanup runs whenever phase changes, so paused phase naturally halts the interval; resume phase restarts it without manual clearing.
- **Tick-driven timer auto-completion**: keep store side-effect-free. Pin auto-complete logic in a separate `useEffect` on `secondsLeft === 0` (gated by phase + sessionId + a ref latch to avoid double-fire) -- component owns API calls, store owns state.
- **useQueries for N independent list-item fetches**: use `useQueries()` instead of mapping `useQuery()` calls (which violates rules of hooks). Each item query fails independently; react-query dedupes identical queryKey patterns. Useful pattern for per-item progress/metadata fetches on a list.
- **shadcn Sheet for side-panel surfaces**: use the existing Sheet primitive for detail panels or side drawers; supports `side="right"`, `side="left"`, `side="top"`, `side="bottom"`. No extra dependencies required -- prefer Sheet over building one-off drawer components.
- **Delete dead consumer code when backend API changes**: when a backend story replaces a public API contract (e.g., removing an endpoint or changing the response shape), the matching frontend story must delete the dead consumer code in the same commit. Greppable check: after the backend merges, search the frontend for any reference to the removed endpoint or old field name (e.g., `document_id-on-goal`, `/readiness`).
- **Inline computed-icon JSX wrapper**: when rendering a component from a mapped object (e.g., `GOAL_TYPE_ICON[key]`), JSX requires a capitalized identifier in scope. Use an IIFE: `{(() => { const Icon = MAP[k]; return <Icon /> })()}` instead of the invalid `<MAP[k] />`.
- **Cross-tab cache invalidation on session completion**: when a background event (e.g., auto-complete on pomodoro) completes a session linked to a goal, invalidate the goal's progress query (`["goal-progress", goalId]`), linked sessions query (`["goal-sessions", goalId]`), and the goals list query (`["goals"]`) to keep all surfaces in sync without refetch staleness windows.
- **Contextual back-navigation with `useBackNavigation()`**: when navigating programmatically from a contextual decision point (Hub card, document action menu, search result), pass `state: { from: window.location.pathname }` to `navigate(target, { state: { from: pathname } })`. Destination pages call `const { canGoBack, backLabel, goBack } = useBackNavigation()` and conditionally render a Back button using `canGoBack`. The hook resolves human-readable labels from the pathname (Back to Study, Back to Collection, etc.). `setSearchParams` cleanup calls must pass `{ replace: true, state: routeLocation.state }` to preserve `from` through URL param cleanup. Do NOT pass `from` state on tab-rail clicks or keyboard shortcuts (⌘+1..6) — those are explicit switches, not decision points.

---

## Router verification

Client-side routing is the one layer the automated gates cannot see. `tsc
--noEmit` and the vitest suite both pass against a broken router, because the
component/hook API (`Link`, `NavLink`, `Navigate`, `useLocation`,
`useNavigate`, `useParams`, `useSearchParams`) type-checks identically across
react-router majors — what changes underneath is runtime behaviour: the history
stack, `location.state` propagation, and whether a `replace` keeps state.

`make verify-router` drives the live UI in a real Chromium and asserts that
behaviour. **Re-run it after any react-router upgrade.**

### Running it

```sh
make luminary        # in one shell; the script drives the running app
make verify-router   # in another
```

Overrides: `LUMINARY_URL` (default `http://localhost:5173`), `LUMINARY_API`
(default `http://localhost:7820`). Exits non-zero if any check fails.
Screenshots and `results.json` land in `frontend/.router-verify/` (gitignored).

`playwright-core` is installed with `--no-save` on first run, so it never
enters `package.json` and CI never pulls a browser. The script needs a running
app, so it is deliberately not part of `make ci`.

### What it asserts

| Area | Check |
| --- | --- |
| Tab rail | Every `nav a` destination navigates, sets `aria-current="page"`, and renders content |
| History | Back ×3 and Forward ×2 replay the exact expected stack, and the view re-renders |
| Deep links | A pasted document URL opens the reader; a pasted note URL loads the note; both survive a hard refresh |
| Unknown routes | Self-heal to `/` via the catch-all redirect |
| `location.state` | A hub card's `state: { from }` reaches `useBackNavigation()` as a labelled back button, and `navigate(-1)` returns to the origin |
| `setSearchParams` | The library's `?doc=` cleanup strips the param, preserves `state.from` through the `replace`, and adds no history entry |
| Mount integrity | The app root stays mounted across route and view-mode changes |
| Console | No react-router warnings |

Checks that depend on library content (a document, a note, an in-progress hub
card) report `SKIP` with the reason on an empty install rather than failing.

### Why the mount-integrity check exists

A render crash inside a route unmounts the entire React root: the URL stays
correct, the tab title stays correct, and the page is blank. Any assertion that
only compares URLs — or counts `body.innerText` characters, which the app shell
alone satisfies — passes straight through it. Assert on content owned by the
route (for CodeMirror surfaces, `.cm-content`) and on `#root` having children.

### Scope

The script exercises the dev server. Deep-link URL handling under `make start`
is served by `serve_spa` in `backend/app/main.py` — a static-file fallback that
no frontend dependency bump can affect.
