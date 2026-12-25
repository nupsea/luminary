# Luminary

Local-first learning cockpit: ingest documents, retrieve over them (vector + keyword + graph),
and drive study from a measured learner record. Python 3.13 + FastAPI backend, React + Vite
frontend, Tauri desktop shell. Everything runs on the user's machine by default.

## Orientation

This file is a table of contents. The system of record is `docs/`.

| Before you… | Read |
|---|---|
| proposing or scoping work | `docs/roadmap.md` — the only doc carrying status |
| any backend change, or a review | `docs/invariants.md`, in full: the rule you are about to break is rarely the one you would grep for |
| a structural change | `docs/architecture.md` (6-layer rule, stores, directories) |
| writing backend code | `docs/patterns.md` (accumulated codebase patterns) |
| a schema change | I-23, then the `alembic-migration` skill |
| a retrieval change | `docs/retrieval-funnel.md`, then the `retrieval-change` skill |
| touching LLM routing, API keys or host support | `docs/engine-and-hosts.md` |
| touching the reader's docked panel | `docs/reader-panel.md` |
| styling any UI | `docs/design-system.md` (I-86) |
| a connector, the SDK or the bundle format | `docs/connectors.md` |
| an eval change, or quoting an eval number | `docs/eval-coverage.md`, then the `eval-integrity` skill |
| writing docs | the `project-docs` skill |
| calling a major feature or branch done | `.claude/rules/common/clean-code.md` — a cleanup pass over its own diff |

Never state a dependency version in prose — point at `package.json` / `pyproject.toml`.
Prose versions in this repo have drifted before.

## Commands

| Command | Does |
|---|---|
| `make install-dev` | contributor setup: `backend/.venv` (dev, full, media groups), node_modules, models, test-suite weights |
| `make uninstall` | remove what an install added; keeps `.luminary/` (`ARGS=--dry-run`, `ARGS=--purge-data`) |
| `make dev` | backend (:7820, reload) + frontend (:5173) |
| `make luminary` | full app the way a user runs it |
| `make ci` | **the gate.** ruff, layer_linter, boundary_checker, quality ratchet, pytest (coverage floor), manifest checks, frontend build, tsc, eslint, knip, vitest (coverage floor) |
| `make lint` | ruff + tsc + eslint + manifest checks |
| `make test` | `pytest` (backend) |
| `make smoke` | `scripts/smoke/all.sh` — ~160 numbered HTTP contract scripts; needs a running backend |
| `make eval` | retrieval quality vs. committed thresholds, on the running backend's library as it was ingested |
| `make eval-full` / `eval-gen-full` / `eval-cards-full` | retrieval / answers / cards on a fresh library this checkout ingests itself; the ones that see an ingestion change. `evals/README.md` picks the run |
| `make db-revision m="…"` | generate an Alembic revision (never raw `alembic revision` — see I-23) |
| `make db-migrate` | apply migrations to the dev database |
| `make regen-api-types` | regenerate `frontend/src/types/api.ts` from the OpenAPI schema |
| `make clean` | free :7820, :5173, :5174 — listeners only, SIGTERM first |
| `make docker-stop` / `docker-down` | stop the compose stack / also remove containers + network (never volumes) |
| `make phone-server` / `phone-server-stop` / `phone-apk` | the phone app against this computer: :7830 served on the tailnet, scratch library unless `LIBRARY=dev\|desktop`; master's Android APK, or `BRANCH=`'s. `docs/phone-testing.md` |

Ports: backend **7820**, frontend **5173**. Dev database: `<repo>/.luminary/luminary.db`.
The bundled desktop app uses `~/Library/Application Support/sh.luminary.app/` instead.

`make ci` is the gate. Local green is necessary, not sufficient — GLiNER memory pressure has
produced GitHub-only failures. Markers `slow` and `e2e` are excluded by default; nothing else is.

## Rules worth stating here

These are the ones that get violated by an agent working from general priors rather than
from this repo. The full set is in `docs/invariants.md`.

- **Every major feature ends with a clean-code pass over its own diff** — comments cut to a
  one- or two-line WHY, dead code and duplicates removed, committed separately.
  `.claude/rules/common/clean-code.md`.
- **Nothing the system supplies may satisfy a check on the system's output.** Prompt examples,
  placeholders and defaults are not evidence; a verification the product can pass with its own
  text verifies nothing. `.claude/rules/common/product-integrity.md`.
- **`uv` only.** Never `pip`, never `poetry`. Add packages with `uv add`; a hook blocks the others.
- **Read a dependency's licence before adding it.** `make ci` fails on a shipped package whose
  licence `scripts/licence_policy.json` has not decided; copyleft needs an exception with a reason
  and an issue, granted by the maintainer, never added to make a run green. (I-71)
- **All LLM calls go through LiteLLM.** Never a provider SDK directly.
- **Services and repos raise `LuminaryError` subclasses, never `HTTPException`.** One handler
  in `main.py` maps them.
- **Never import backwards** across `Types → Config → Repo → Service → Runtime → API`.
  `layer_linter.py` enforces it; its `KNOWN_VIOLATIONS` set is empty and must stay so.
- **Wrap synchronous LanceDB calls in `asyncio.to_thread`.** One worker serves every
  request, so a blocking call stalls the whole app. (I-2)
- **New endpoints need a pytest test**, and the surface manifest must stay covered.
- **Branch names are CI-enforced**: `feature/ feat/ fix/ bugfix/ hotfix/ chore/ docs/ refactor/ ci/`.
  A PR from any other name fails before the suite runs. CI runs on PRs and on master,
  not on a branch push: open the PR to get a run.

## Do not read

- `frontend/src/types/api.ts` — 18k generated lines, 565 KB. Opening it torches the context
  window. It is generated by `make regen-api-types`; `Grep` it for a specific type name instead.

Every file in `docs/` describes something that **exists**. The one exception is
`docs/roadmap.md`, which is the only place status lives — what is built, what is open (with
`file:line` evidence), and what was deliberately abandoned. Implementation plans are deleted
once their work ships, so a doc in the tree is never a stale plan.

## Writing invariants

When a bug turns out to have been unpredictable from the code, it becomes an invariant rather
than just a fix. State the mechanism, not only the rule, and name the test that guards it —
that is what turns prose into a gate. Use the `invariant-capture` skill.
