---
description: Luminary architecture overview -- always loaded. Read before making any structural change to the backend or frontend.
---

# Luminary Architecture

**The default path is local.** A fresh install works with no account, no key and no network; every
cloud provider is an opt-in alternative to a local path that already exists (was I-16).

## Six-Layer Import Rule

```
Types --> Config --> Repo --> Service --> Runtime --> API
```

- **Types** (`schemas/`, `types.py`, `exceptions.py`, Pydantic models, enums): zero I/O, zero imports from other layers
- **Config** (`config.py`): singleton `Settings` via `@lru_cache`, reads `.env`
- **Repo**: SQLAlchemy async queries, LanceDB ops. Reads/writes only.
- **Service**: business logic, orchestrates repos + ML models, implements domain rules
- **Runtime** (`runtime/`, `workflows/`): LangGraph state machines, background workers, lifespan hooks
- **API** (`routers/`): thin FastAPI handlers -- validate input (Pydantic), call service, return response

**Never import backwards.** A Repo importing a Service is a build failure. A Router containing business logic is a review failure.

Enforced by `backend/tools/layer_linter.py`, which `make ci` runs and which
exits 1 on any violation. `LAYER_ORDER`/`SUBDIR_MAP` must name every directory:
an unlisted one resolves to `None`, which the checker skips as unclassified, so
a missing entry silently exempts a whole layer rather than failing loudly.
`KNOWN_VIOLATIONS` is empty and must stay so.

The same linter holds the library seam (#388): an engine, a session factory or a LanceDB,
SQLite or Kuzu connection is opened only by the module that resolves the current library
(`STORE_OPENERS`); everything else asks `get_session_factory()`, `get_engine()` or
`get_lancedb_service()`.

## Tech Stack

| Layer | Technology |
|---|---|
| Backend language | Python 3.13 + uv (never pip/Poetry) |
| Web framework | FastAPI + uvicorn (async-first) |
| Workflow routing | LangGraph (not plain LangChain) |
| Embeddings | BAAI/bge-small-en-v1.5 via SentenceTransformer (384-dim) |
| Vector DB | LanceDB (embedded, Apache Arrow) |
| Keyword search | SQLite FTS5 (BM25) |
| Graph | SQLite tables (`graph_*`), traversal in Python |
| Retrieval | RRF = vector + keyword + graph fusion |
| NER | GLiNER (zero-shot, custom types) |
| LLM routing | LiteLLM (Ollama local + cloud providers) |
| Spaced repetition | FSRS (not SM-2) |
| Tracing | Arize Phoenix (local, OpenTelemetry) |
| Frontend | React 19 + TypeScript 5.9 + Vite 7 |
| UI components | shadcn/ui + Tailwind CSS 3 + Lucide icons |
| Knowledge graph viz | Sigma.js v3 + Graphology (WebGL) |
| State | Zustand v5 |
| Data fetching | TanStack Query v5 |

## Data Stores

Every store below belongs to one library and lives under that library's root, so libraries
are separated by directory, not by a column (#388). The default library's root is `DATA_DIR`;
another library's is `<DATA_DIR>/libraries/<id>`. The current library rides in a ContextVar
(`app/library.py`) that asyncio tasks and `to_thread` inherit, and `library_root()`,
`get_session_factory()` and `get_lancedb_service()` resolve it, so code opens a store without
naming the library. `RequestAuthMiddleware` runs each request in its principal's library: the
app's own origin is the **active library**, and a paired device is the library recorded beside it
in the default library's `devices` table. What a device may do there is its `scopes` (`read`,
`notes:write`, `reviews:write`); a route admits a device only by declaring one (I-79).

| Machine-wide, whatever library is active | Where |
|---|---|
| The active library | `<machine root>/active_library.json`, written by rename; a name whose library is gone opens the default (`services/libraries.py`) |
| The device registry | the default library's `devices` table; `get_device_repo` opens the default library itself |
| API keys | the keychain and the default library's rows (`docs/engine-and-hosts.md`) |
| Models, the engine, downloads, connectors | `machine_root()` |

Engine mode, model picks and background pacing are each library's. A library's background work
(its enrichment queue and startup backfills) starts in that library the first time the process
serves it (`runtime/library_work.py`), after loading its preferences. A switch leaves the
previous library's work running.

A library's snapshot is one archive of its root (`services/library_snapshot.py`, #390); a
folder joined onto `library_root()` must be listed in `storage.LIBRARY_FILE_DIRS` to be carried.
The app calls a library a *space*, since its Library tab is the document list inside one.
A library's name and colour are the `library_profile` setting inside it, so they travel with an
export. An export goes to `~/Luminary Exports/` or a sync service's folder
(`services/sync_folders.py`), built under `machine_root()/downloads` and renamed in finished; an
import is a new library, never over an existing one (`routers/libraries.py`). Requests name an
archive by destination id and listed file name, never by path. A removed library that this
process has served is marked `.removed` and deleted at the next startup, since its in-flight work
could reopen its database. The frontend keeps library-scoped browser state per library
(`lib/libraryScope.ts`). Its vectors are derived from its database: a re-embed
(`services/reembed.py`) rebuilds every table beside the live folder, resumes a killed run, and
swaps the rebuild in once it matches.

- **SQLite** (`~/.luminary/luminary.db`): all structured metadata -- documents, chunks, sections, summaries, flashcards, notes, Q&A history, and **concepts** (hot learning state: mastery, FSRS stability, origin, status, evidence refs). Schema is Alembic-versioned and migrated to head on boot (I-23)
- **LanceDB**: dense embeddings for chunks and notes (both bge-small, 384-dim, one shared space) and **concepts** (384-dim centroid of evidence chunks, in the same space -- derived, for similarity/linking/dedup, never retrieval-primary)
- **SQLite FTS5**: `chunks_fts` and `notes_fts` virtual tables for BM25 keyword search
- **Change feed** (`change_log`, `change_feed_state`; `GET /changes`, #450): one row per note and document, its newest write or its deletion, written by triggers in the writing transaction (I-81). A client's cursor is `(epoch, seq)`; `since=0` lists the library. Each page names the space it is of (`library`, `library_name`), the one a paired device paired into. A restored library gets a new epoch, a deletion older than 180 days is pruned at startup (`services/change_feed.py`), and a cursor neither can answer is told to resync. Only notes and documents are recorded; a write to a column no client shows (`last_accessed_at`, `file_hash`) is not a change
- **Retried writes** (`idempotency_keys`, `runtime/idempotency.py`, #451): note create, edit and delete and a card review take an `Idempotency-Key`. The key is reserved for its principal before the write runs, so a retry replays the first response, the same key on another request is refused (422), and a duplicate arriving while the first runs is refused (409) rather than run. Keys older than 30 days are pruned at startup. A note edit that sends `rev` is refused with 409 and the current note once the note has moved past it; `rev` moves only through the note routes, never through a background write (an auto title or description), so those never make a client's edit stale. An edit without `rev`, as the desktop editor sends, applies as before
- **Card schedule log** (`card_state_events`, #453): append-only and never deleted, not even with its card or session. One row per review, with its rating, device and client order and what the scheduler produced (state, step, stability, difficulty, due, reps, lapses), written in the review's transaction by `FSRSService.schedule`; one row per other change to a schedule (a card created, held cards released, a card archived), written by trigger (I-82). An upgraded library starts with one `baseline` row per card. `review_events` stays the activity record that streaks, XP and accuracy count; the log is not counted there. A review sent with `reviewed_at` that the log has moved past (one made offline on a phone, #458) is placed at that time and the log replayed from the card's last row that is not a review, fuzz off; a `merge` row records the result and is itself never replayed. The update trigger requires `last_review` and `reps` unchanged, which only the scheduler writes, so a replay is never logged as a `state` change
- **The phone's store** (IndexedDB `luminary-reading` in the app's webview, `frontend/src/mobile/cache.ts`): what the phone copied from the server (documents, each opened document's text windows with their ETags, images, covers, notes, the Study shelves and the cards of the first six, the feed cursor) and, apart from it, the user's own unsent work (the note outbox and the review outbox). A sync asks `GET /changes` from its cursor every 30 seconds while the app is on screen, on return to it and when its network comes back, and reads only what the feed names, a hundred ids to a request (`GET /documents?ids=`, `GET /notes?ids=`; a server that ignores the filter is read id by id). Up to four requests run at once. Favorites and the Recently opened row are saved after a sync when the user keeps them (`keep.ts`, a choice in `localStorage`), each asked again only when the feed names it or once per app start. A document's text is revalidated by ETag (304 when unchanged), and its windows must name one import (`revision`, a hash of its section ids) or it is read again; a whole listing of another library holds the first one's saved copies under its epoch rather than deleting them (I-93); an image or cover already held is never asked for again, and one the server lacks is asked again after an hour. The Study shelves (`GET /study/shelves?with_notes=true`) and the first six shelves' cards (up to 40 each, `GET /study/due` with the shelf's scope) are asked for on open and then every 5 minutes; a shelf opened that is not saved is fetched then. A card on two shelves is stored once, and one no saved shelf holds is let go. Which shelves are hidden and when each was last studied are the reader's choices, kept in the webview's `localStorage` apart from the store, so a re-pair keeps them. JSON goes gzip-compressed to a client that accepts it (`runtime/json_gzip.py`). Writes go through the outboxes, each with its own Idempotency-Key, so a retry is the same request. **Upgrades:** a new build bumps the store's version and only adds stores or optional fields; it may drop the feed cursor so the next sync lists the library whole, or clear a store of copied data whose shape it changes (version 6 clears the cards, saved since by shelf), and it never removes or reshapes a store of the user's own work. An older build installed over a newer store opens it as it is. The server side keeps to the same rule: a new request field is optional, so a phone built before it still works, and a phone sending one to an older server is not refused (Pydantic ignores it)
- **Stored sources** (`raw/`): what each document was ingested from, `raw/<doc_id>.<ext>`, or a connector's source bundle. A web link with no connector is stored as its extracted Markdown. When the page links to 3 or more pages beneath its own path (a manual's contents page), those pages are fetched too: one level deep, at most 100, in the page's order, skipping any the site's robots.txt disallows. They are fetched in the document's job as the `downloading` stage, and each goes under its own heading with the blocks most pages repeat (the sidebar) removed (`services/linked_pages.py`). Re-import fetches them again, and the reader's import notice names any page left out. A connector's bundle as the directory `raw/<doc_id>.bundle/` (`manifest.json`, `sections/`, `assets/`). The manifest's one definition is `schemas/source_bundle.py`, published as `packages/luminary-source-sdk/schema/source-bundle.schema.json`. `services/source_bundle.py` is the only way a bundle is stored, and it checks each entry as it copies. The parser reads a directory as a bundle whatever the document's `format` says, so re-import and resume never run the connector again. A text bundle's document is `format="epub"` and opens in the book view, whose table of contents, chapters, figures and cover (`epub_service`, the asset and cover routes, `image_extractor`) read a bundle's sections, `assets/` and `cover` by storage, as they read an EPUB. Deleting a document removes its `raw/<doc_id>.*`, bundle included
- **Installed connectors** (`<machine root>/connectors/<name>/`, shared by every library): the connector's own Python environment (`env/`, built by `uv sync` from its project), what it described itself as (`connector.json`) and its owner-only `credentials.json`. The core never imports a connector: `services/connector_runner.py` runs it as its own process group, one request per run (`packages/luminary-source-sdk/`), and a link it claims by prefix goes to it before any built-in path (`/documents/ingest-url`). Its fetch lands in `raw/<doc_id>.fetch/`, which the importer copies from and then deletes. An audio or YouTube bundle's document points `file_path` at the audio inside its bundle, so the player, the transcriber and re-import read it as they read a downloaded talk; its captions are the track the manifest names (`captions_for`). The core checks, before a fetch, that the connector holds a required sign-in (401 naming the connector, which opens its connect form) and that it has the components the connector's declared `media` and `tools` need. `/connectors` lists, connects, previews and ingests for every connector alike, and the frontend draws its settings card, sign-in form and upload-dialog choices from `describe` (`lib/connectorsApi.ts`): a new connector needs no route or screen. The catalogue (`services/connector_catalogue.py`) pins each installable connector to a source archive by sha256 and shows its licence and terms before the user's install; the install fetches uv on request (`services/managed_tools.py`, under `<machine root>/tools/`), unpacks the connector's folder as `source/` and builds exactly its `uv.lock`. Uninstall removes `env/`, `source/` and the record and keeps the sign-in
- **SQLite graph tables** (`graph_*`, repos in `app/repos/graph_*_repo.py`, facade `services/graph.py`): concept topology; entities, the edges between them and cross-document `SAME_CONCEPT` links; diagram nodes and edges; the entities each note is about. Every row hangs off a document, note, concept or entity by a cascading foreign key (I-63). `Entity` is the raw NER layer beneath concepts.
- **`graph.kuzu`** (libraries from before 0.15.0): read once, read-only, by the startup import (`services/graph_import.py`), which records its progress per domain in `graph_import_state`. Nothing else opens it, and it is never modified or deleted.

## Knowledge layer (the Concept primitive)

A **Concept** is the single studyable atom -- distinct from a graph `Entity` (a lexical NER
mention). Concepts carry mastery and are the routing unit for sessions and study. Source of truth =
SQLite (state and topology); derived projections = LanceDB vector + OKF Markdown files. Before
any concept/mastery/graph/study work, read:

- `docs/concepts.md` -- the Concept primitive (the canonical "what is a concept").
- `docs/two-lane-model.md` -- the orchestration spine (Lane A/B, Study Events, the 14-rule constitution).
- `docs/study-launcher.md` -- one sheet, many doors; `POST /study/assemble` + scope resolver.
- `docs/concepts.md` -- the portable knowledge projection (export/grounding/import).

## Navigation Tabs

**Learner rail (top of sidebar):** `Library | Notes | Study | Ask | Map | Progress`

- `Library` (route `/`) — document grid; landing page. Today-hero strip surfaces due cards or Continue-reading.
- `Notes` (`/notes`) — markdown notes list, collections, tags. Individual notes live at `/notes/:noteId` (always-live CodeMirror editor, autosave, reading view, `[[` wiki-links + backlinks, outline rail); quick capture via `QuickNoteComposer` (Notes "New", reader selection/section notes, gap-analysis preloads).
- `Study` (`/study`) — flashcards (FSRS), teach-back, collection study dashboard.
- `Ask` (`/chat`) — RAG chat across the library with source citations. Renamed from "Chat" in the design refactor; route name preserved for deep-link / cross-tab event compatibility.
- `Map` (`/viz`) — knowledge graph (Sigma.js entity + relationship view). Renamed from "Viz" for the same reasons.
- `Progress` (`/progress`) — streaks, XP, mastery, review schedule. Uses the Luminary lantern glyph as its nav icon.

**Dev rail (bottom of sidebar, full mode only):** `Quality | Admin | Monitoring`

- `Quality` (`/quality`) — eval console: golden datasets, runs, retrieval/topic/generation metrics. The single eval surface.
- `Admin` (`/admin`) — dev tools, ingestion queue, model usage.
- `Monitoring` (`/monitoring`) — Phoenix traces, operational metrics, mastery heatmap (no evals; those live on Quality).

## Surface modes

Two modes, declared per surface in `surface-manifest.json` (v2, `mode` key) and selected by one env
knob: `LUMINARY_MODE=full` (default; `make luminary` — every surface on, routers at root, CORS open
for Vite) or `LUMINARY_MODE=public` (Docker/installers — curated learner set: Hub, Library, Notes,
Study, Ask, Progress, Collections, document overview, tags; SPA + API on one port under `/api`).
The frontend mirrors this at build time via `VITE_LUMINARY_MODE`. There are no runtime feature
toggles; `backend/app/surface_manifest.py` and `frontend/src/lib/surfaceManifest.ts` must stay
mirrored.

## Backend Directory

```
backend/app/
  main.py            FastAPI app factory, router registration, lifespan
  config.py          Settings (pydantic-settings, @lru_cache singleton)
  database.py        Engine + async session factory
  alembic/           Migrations (source of truth for schema changes; see I-23)
  db_init.py         init_database() at startup: migrate to head. Also holds the
                     FROZEN pre-Alembic bridge + the FTS5 DDL
  models.py          SQLAlchemy ORM models (single file)
  types.py           Cross-layer dataclasses / TypedDicts (no I/O)
  telemetry.py       Arize Phoenix tracing + OpenTelemetry exporters
  schemas/           Pydantic request/response schemas (per domain)
  repos/             Data-access layer (SQLAlchemy queries, LanceDB ops)
  services/          Business logic (one file per domain -- ~45 services)
  routers/           Thin FastAPI handlers (one file per domain -- ~30 routers)
  runtime/           LangGraph chat graph + chat_nodes/ (graph node fns)
  workflows/         Ingestion pipeline (LangGraph) + ingestion_nodes/
  scripts/           One-off maintenance / migration scripts
backend/tests/       pytest tests (mirror app/ structure)
```

## Frontend Directory

```
frontend/src/
  App.tsx            Router, nav rail, Cmd+K, global chat panel, prefetch
  main.tsx           React 19 root
  mobile/           The phone's shell: its own entry (mobile.html, `npm run build:mobile`),
                     wrapped by `src-tauri-mobile/`, a Tauri crate apart from the desktop's
                     (Apache-2.0, no backend; CI builds it for Android). The crate holds
                     the pairing in the OS keychain and scans the pairing QR (`native.ts`)
  index.css          Tailwind layers + design tokens (--type-*, .lum-*)
  store.ts, vizStore.ts  Zustand stores (main + knowledge map)
  store/             Additional Zustand slice files
  pages/             Tab-level routes
    Learning.tsx, Learning/              Library (route '/')
    Notes.tsx, Notes/
    Study.tsx, Study/
    Chat.tsx, Chat/                      'Ask' tab
    Viz.tsx, Viz/                        'Map' tab
    Progress.tsx
    Admin.tsx, Quality.tsx, Monitoring.tsx (full-mode dev-rail surfaces)
  components/
    library/         DocumentCard, FilterBar, SearchBar, UploadDialog, ...
    reader/          PDFViewer, EPUBViewer, DocumentReader, ...
    chat/            Chat session list + message components
    study/           CollectionStudyDashboard, struggling-cards panel, ...
    Teachback/       Teach-back result row + expandable detail
    evals/, goals/   Eval dashboard + goal manager components
    icons/           Custom SVG icon components (LuminaryGlyph)
    ui/              shadcn/ui primitives
    *.tsx            Top-level shared components (~30 files)
  lib/               apiClient, utility functions
  hooks/             Custom React hooks (useDebounce, useReviewNotification, ...)
  types/             Generated openapi types (api.ts)
  assets/            Static assets bundled by Vite
```

**Layers (#448).** api (`lib/apiClient.ts`, `lib/config.ts`, `lib/*Api.ts`) -> domain (the rest of
`lib/`, `hooks/`, `store/`, `types/`) -> ui (`components/`, `pages/`, `App.tsx`). Code imports at
runtime only from its own layer or one below, and `mobile/` never imports a desktop screen
(`pages/`, `App`); ESLint enforces both (`eslint.config.js`, `layerRule`). A type-only import is
allowed, since it is erased at build: a few domain types still live under `components/` and
`pages/`.
