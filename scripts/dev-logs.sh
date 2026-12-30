#!/usr/bin/env bash
# dev-logs.sh — start backend, frontend and Phoenix with colorized, prefixed output.
# Backend lines: cyan [BACKEND]; frontend lines: green [FRONTEND]; Phoenix: magenta [PHOENIX].
# Ctrl-C cleanly stops the child processes.
#
# Requirements: bash, awk, uv, npm — all available on macOS without extra installs.

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Phoenix, the dev-only tracing UI (Monitoring view + localhost:6006), as its own process;
# prefix each line with magenta [PHOENIX]. scripts/phoenix.sh turns off its phone-home.
(bash "$REPO_ROOT/scripts/phoenix.sh" 2>&1) \
    | awk 'BEGIN{p="\033[0;35m[PHOENIX]\033[0m "}{print p $0; fflush()}' &
PHOENIX_PID=$!

# Start backend with DEBUG logging; prefix each line with cyan [BACKEND].
# PHOENIX_ENABLED=true sends its spans to Phoenix; the runtime default is off so end users
# skip it. LITELLM_LOCAL_MODEL_COST_MAP keeps dev offline-clean: no doomed GitHub cost-map
# fetch.
(cd "$REPO_ROOT/backend" && LOG_LEVEL=DEBUG PHOENIX_ENABLED=true LITELLM_LOCAL_MODEL_COST_MAP=true uv run uvicorn app.main:app --reload --port 7820 2>&1) \
    | awk 'BEGIN{p="\033[0;36m[BACKEND]\033[0m "}{print p $0; fflush()}' &
BACKEND_PID=$!

# Start frontend; prefix each line with green [FRONTEND]
(cd "$REPO_ROOT/frontend" && npm run dev 2>&1) \
    | awk 'BEGIN{p="\033[0;32m[FRONTEND]\033[0m "}{print p $0; fflush()}' &
FRONTEND_PID=$!

# Forward SIGINT/TERM to the children and wait for clean shutdown
_stop() {
    kill "$BACKEND_PID" "$FRONTEND_PID" "$PHOENIX_PID" 2>/dev/null || true
    wait "$BACKEND_PID" "$FRONTEND_PID" "$PHOENIX_PID" 2>/dev/null || true
    exit 0
}
trap _stop INT TERM

wait "$BACKEND_PID" "$FRONTEND_PID"
