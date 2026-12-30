#!/usr/bin/env bash
# luminary.sh — start backend + frontend, stream backend logs, print ready URL.
#
# Usage: bash scripts/luminary.sh
#        TAILSCALE=1 bash scripts/luminary.sh   (make luminary TAILSCALE=1)
#
# Behaviour:
#   1. Backend (uvicorn :7820) and frontend (Vite :5173) start in parallel, with Phoenix
#      (:6006, scripts/phoenix.sh) beside a backend on the host.
#   2. All logs stream to stdout: [BACKEND] lines in cyan, [FRONTEND] in green, [PHOENIX]
#      in magenta.
#   3. The script polls /health, then the Vite port, then /documents.
#   4. Once the library API answers, a ready banner + clickable URL is printed.
#      A backend that exits first stops the script with status 1; one still
#      starting after 120 s gets a "not ready" banner, never a ready one.
#   5. Backend logs continue until Ctrl-C, which cleanly stops both processes.
#
# TAILSCALE=1 also serves the backend to phones on the tailnet, at
# https://<this computer>.ts.net:8443 (TAILSCALE_HTTPS_PORT), and turns on Reach from your
# phone in this checkout's library. Its own https port, so a desktop app serving
# https://<name> on 443 keeps it, with the phones paired to it. A port that already forwards
# somewhere else is refused (FORCE=1 replaces it). Ctrl-C removes only this port's serve.

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

BACKEND_PORT=7820
FRONTEND_PORT=5173  # default; actual port detected from Vite output below
TAILSCALE="${TAILSCALE:-0}"
TAILSCALE_HTTPS_PORT="${TAILSCALE_HTTPS_PORT:-8443}"
TS=""              # the Tailscale CLI, with TAILSCALE=1
PHOENIX_PIPE_PID="" # the Phoenix log printer, when the backend runs on the host
TS_NAME=""         # this computer's ts.net name, with TAILSCALE=1
TS_SERVING=false   # whether this run added the https port's serve, so Ctrl-C removes it

_info() { echo -e "\033[0;33m[LUMINARY]\033[0m $*"; }
_err()  { echo -e "\033[0;31m[LUMINARY]\033[0m $*" >&2; }

# Where install.sh puts uv (and Node on Linux); a shell opened before the
# install, or one whose profile never sources it, does not have it on PATH.
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"

# ---------------------------------------------------------------------------
# Pre-flight checks
# ---------------------------------------------------------------------------

# Install or refresh frontend deps when the checked-in npm lockfile changed.
if [ ! -d "$REPO_ROOT/frontend/node_modules" ] \
    || [ "$REPO_ROOT/frontend/package-lock.json" -nt "$REPO_ROOT/frontend/node_modules/.package-lock.json" ] \
    || [ "$REPO_ROOT/frontend/package.json" -nt "$REPO_ROOT/frontend/node_modules/.package-lock.json" ]; then
    _info "Installing frontend dependencies..."
    (cd "$REPO_ROOT/frontend" && npm ci)
fi

# On Intel Mac, several core packages (lancedb, onnxruntime, kuzu) have no
# PyPI wheels for macosx_x86_64 + Python 3.13. Use Docker for the backend.
USE_DOCKER_BACKEND=false
if [[ "$(uname -s)" == "Darwin" && "$(uname -m)" == "x86_64" ]]; then
    if ! command -v docker &>/dev/null; then
        echo "ERROR: Intel Mac requires Docker to run the backend (see README → Platform Notes → macOS Intel)."
        exit 1
    fi
    USE_DOCKER_BACKEND=true
fi

if [[ "$USE_DOCKER_BACKEND" == "false" ]] && ! command -v uv &>/dev/null; then
    _err "uv not found, so the backend cannot start. Install the dev workspace first:"
    _err "  make install-dev"
    exit 1
fi

# TAILSCALE=1: everything that can fail is checked before anything starts.
if [[ "$TAILSCALE" == "1" ]]; then
    # shellcheck source=scripts/tailscale_lib.sh
    . "$REPO_ROOT/scripts/tailscale_lib.sh"
    TS="$(ts_cli)" || exit 1
    TS_NAME="$(ts_name "$TS")" || exit 1
    if ! [[ "$TAILSCALE_HTTPS_PORT" =~ ^[0-9]+$ ]]; then
        _err "TAILSCALE_HTTPS_PORT is a port number, not '$TAILSCALE_HTTPS_PORT'"
        exit 1
    fi
    TS_TARGET="$(ts_https_target "$TS" "$TAILSCALE_HTTPS_PORT")"
    if [[ -n "$TS_TARGET" && "$TS_TARGET" != "http://127.0.0.1:$BACKEND_PORT" && "${FORCE:-0}" != "1" ]]; then
        _err "https://$TS_NAME:$TAILSCALE_HTTPS_PORT already forwards to $TS_TARGET."
        _err "  Pick another port with TAILSCALE_HTTPS_PORT=<port>, or replace it with FORCE=1."
        exit 1
    fi
fi

# ---------------------------------------------------------------------------
# Clear stale processes on required ports (graceful restart support)
# ---------------------------------------------------------------------------
# Listener-only, Docker-aware, SIGTERM-first. The previous version matched any
# socket on the port -- including a browser tab in CLOSE_WAIT -- and force-killed
# it after one second. See scripts/free_port.sh for the two incidents.
# shellcheck source=scripts/free_port.sh
. "$(dirname "${BASH_SOURCE[0]}")/free_port.sh"

_free_port() { free_port "$1"; }
_free_port "$BACKEND_PORT"
_free_port 5173
_free_port 5174

# ---------------------------------------------------------------------------
# Start processes — each piped through awk for prefixed, coloured output
# ---------------------------------------------------------------------------
DOCKER_CONTAINER=""
if [[ "$USE_DOCKER_BACKEND" == "true" ]]; then
    DOCKER_CONTAINER="luminary-backend-dev"
    _info "Building backend Docker image (Intel Mac)..."
    docker build -q -t luminary-backend "$REPO_ROOT/backend" >&2
    # Remove any leftover container from a previous unclean exit
    docker rm -f "$DOCKER_CONTAINER" 2>/dev/null || true
    # Build env-file args: pass .luminary/.env if it exists so users can set
    # GLINER_ENABLED, VISION_MODEL, API keys, etc. without touching the script.
    DOCKER_ENV_FILE_ARG=""
    if [[ -f "$REPO_ROOT/.luminary/.env" ]]; then
        DOCKER_ENV_FILE_ARG="--env-file $REPO_ROOT/.luminary/.env"
        _info "Loading settings from .luminary/.env"
    fi
    (docker run --rm \
        --name "$DOCKER_CONTAINER" \
        -p "${BACKEND_PORT}:${BACKEND_PORT}" \
        -v "$REPO_ROOT/.luminary:/app/.luminary" \
        -e OLLAMA_URL="http://host.docker.internal:11434" \
        -e DATA_DIR="/app/.luminary" \
        -e LUMINARY_MODE=full \
        -e PYTHON_KEYRING_BACKEND=keyring.backends.fail.Keyring \
        $DOCKER_ENV_FILE_ARG \
        luminary-backend 2>&1) \
        | awk 'BEGIN{p="\033[0;36m[BACKEND]\033[0m  "}{print p $0; fflush()}' &
else
    # Phoenix, the tracing UI the backend sends spans to, runs beside it (scripts/phoenix.sh).
    (DATA_DIR="$REPO_ROOT/.luminary" bash "$REPO_ROOT/scripts/phoenix.sh" 2>&1) \
        | awk 'BEGIN{p="\033[0;35m[PHOENIX]\033[0m  "}{print p $0; fflush()}' &
    PHOENIX_PIPE_PID=$!
    (cd "$REPO_ROOT/backend" && DATA_DIR="$REPO_ROOT/.luminary" LUMINARY_MODE=full PHOENIX_ENABLED=true LITELLM_LOCAL_MODEL_COST_MAP=true uv run uvicorn app.main:app --reload --port "$BACKEND_PORT" 2>&1) \
        | awk 'BEGIN{p="\033[0;36m[BACKEND]\033[0m  "}{print p $0; fflush()}' &
fi
BACKEND_PIPE_PID=$!

# Copy Vite output to a file so we can scrape the actual bound port
VITE_LOG=$(mktemp)
(cd "$REPO_ROOT/frontend" && npm run dev 2>&1) \
    | awk -v vlog="$VITE_LOG" 'BEGIN{p="\033[0;32m[FRONTEND]\033[0m "}{print > vlog; fflush(vlog); print p $0; fflush()}' &
FRONTEND_PIPE_PID=$!

# ---------------------------------------------------------------------------
# Cleanup on Ctrl-C / SIGTERM
# ---------------------------------------------------------------------------
_kill_tree() {
    local child
    for child in $(pgrep -P "$1" 2>/dev/null); do _kill_tree "$child"; done
    kill "$1" 2>/dev/null || true
}

_stop() {
    local status="${1:-0}"
    _tailscale_down
    if [[ -n "$DOCKER_CONTAINER" ]]; then
        _info "Stopping Docker container ($DOCKER_CONTAINER)..."
        # -t 90, a ceiling not a wait. Shutdown is variable (10.8s settled, over
        # 30s if it lands during a model load); 10s and 30s both SIGKILLed
        # healthy shutdowns. See scripts/free_port.sh.
        docker stop -t 90 "$DOCKER_CONTAINER" 2>/dev/null || true
    fi
    # npm, vite and uvicorn are grandchildren, so kill the whole tree. The awk
    # printers are spared: they end at EOF once every writer has exited, so
    # `wait` returns only after the ports are free and shutdown is logged.
    local child
    for child in $(pgrep -P $$); do
        [ "$child" = "$BACKEND_PIPE_PID" ] || [ "$child" = "$FRONTEND_PIPE_PID" ] \
            || [ "$child" = "$PHOENIX_PIPE_PID" ] || _kill_tree "$child"
    done
    wait 2>/dev/null || true
    rm -f "$VITE_LOG"
    exit "$status"
}
trap _stop INT TERM

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

# TAILSCALE=1, once the backend answers: serve it on its own https port, turn on Reach from
# your phone, and check the whole path. A failure here leaves the app running without it.
_tailscale_up() {
    local address="https://$TS_NAME:$TAILSCALE_HTTPS_PORT"
    if ! "$TS" serve --bg --https="$TAILSCALE_HTTPS_PORT" "http://127.0.0.1:$BACKEND_PORT" >/dev/null; then
        _err "tailscale serve failed; phones cannot reach this app. The app itself runs on."
        return 1
    fi
    TS_SERVING=true
    local host
    host="$(curl -sf --max-time 5 "http://127.0.0.1:$BACKEND_PORT/devices/remote" \
        | python3 -c 'import json, sys; print(json.load(sys.stdin).get("host") or "")' 2>/dev/null)"
    if [[ "$host" != "$TS_NAME" ]] && ! curl -sf --max-time 5 -X PUT -H "Content-Type: application/json" \
        -d "{\"host\":\"$TS_NAME\"}" "http://127.0.0.1:$BACKEND_PORT/devices/remote" >/dev/null; then
        _err "Could not turn on Reach from your phone; turn it on in Settings > Devices."
    fi
    # TLS, the tailnet and the token rule together: a phone without a token gets 401.
    local reached
    reached="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$address/api/health" || true)"
    if [[ "$reached" == "401" ]]; then
        _info "Phones reach this app at $address (it asks them for a token, as it should)."
    else
        _err "$address answered '$reached', not 401. The first request can wait a minute for its"
        _err "  certificate; HTTPS Certificates must be on in the Tailscale admin console (DNS page)."
    fi
}

# Remove this run's serve, and only if the port still forwards to this backend.
_tailscale_down() {
    [[ "$TS_SERVING" == "true" ]] || return 0
    TS_SERVING=false
    if [[ "$(ts_https_target "$TS" "$TAILSCALE_HTTPS_PORT")" == "http://127.0.0.1:$BACKEND_PORT" ]]; then
        "$TS" serve --https="$TAILSCALE_HTTPS_PORT" off >/dev/null 2>&1 \
            && _info "Stopped serving https://$TS_NAME:$TAILSCALE_HTTPS_PORT." \
            || _err "Could not stop serving https://$TS_NAME:$TAILSCALE_HTTPS_PORT; run: $TS serve --https=$TAILSCALE_HTTPS_PORT off"
    fi
}

# Poll a URL until it returns HTTP 200 or max_attempts seconds elapse.
# Returns 1 on timeout, 2 as soon as the optional watched PID has exited.
_wait_http() {
    local url="$1" label="$2" max="${3:-60}" pid="${4:-}"
    local i=0
    while ! curl -sf --max-time 2 "$url" > /dev/null 2>&1; do
        [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null && return 2
        i=$((i + 1))
        [ "$i" -ge "$max" ] && { _info "$label not ready after ${max}s — continuing"; return 1; }
        sleep 1
    done
    return 0
}

# Return the total document count from the API (0 on any error).
_doc_count() {
    curl -sf --max-time 3 "http://localhost:${BACKEND_PORT}/documents?page=1&page_size=1" 2>/dev/null \
        | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('total',0))" 2>/dev/null \
        || echo 0
}

# ---------------------------------------------------------------------------
# Ready sequence
# ---------------------------------------------------------------------------

# Detect actual Vite port from its output (handles port conflicts where Vite
# increments to 5174, 5175, etc.)
_detect_vite_port() {
    local deadline=$((SECONDS + 30))
    while [ $SECONDS -lt $deadline ]; do
        local port
        port=$(grep -oE 'localhost:[0-9]+' "$VITE_LOG" 2>/dev/null | head -1 | cut -d: -f2)
        if [ -n "$port" ]; then
            echo "$port"
            return 0
        fi
        sleep 1
    done
    echo "$FRONTEND_PORT"  # fallback to default
}

_info "Waiting for frontend..."
FRONTEND_PORT=$(_detect_vite_port)
_wait_http "http://localhost:${FRONTEND_PORT}" "frontend" 60

# Wait for /documents to return HTTP 200 — this is the true readiness signal.
# /health returns 200 early during lifespan, but /documents only succeeds once
# the DB is initialised and all startup hooks have completed.
_info "Waiting for backend library API on :${BACKEND_PORT}..."
_wait_http "http://localhost:${BACKEND_PORT}/documents?page=1&page_size=1" "library API" 120 "$BACKEND_PIPE_PID"
BACKEND_STATUS=$?

if [ "$BACKEND_STATUS" -eq 2 ]; then
    echo
    _err "The backend exited before it was ready -- see the [BACKEND] lines above."
    _stop 1
fi

if [[ "$TAILSCALE" == "1" ]]; then
    if [ "$BACKEND_STATUS" -eq 0 ]; then
        _tailscale_up
    else
        _err "Phone access not set up: the backend is not ready. Restart once it starts cleanly."
    fi
fi

# ---------------------------------------------------------------------------
# Ready banner
# ---------------------------------------------------------------------------
echo
if [ "$BACKEND_STATUS" -eq 0 ]; then
    echo -e "\033[1;32m  Luminary is ready\033[0m  --  $(_doc_count) document(s) in library"
else
    echo -e "\033[1;33m  Backend not ready yet\033[0m  --  still starting on :${BACKEND_PORT}; the app will error until it is"
fi
echo -e "\033[1;32m  http://localhost:${FRONTEND_PORT}\033[0m"
if [[ "$TS_SERVING" == "true" ]]; then
    echo -e "  Phones: https://${TS_NAME}:${TAILSCALE_HTTPS_PORT}  --  pair in Settings > Devices"
fi
echo

# Keep streaming until Ctrl-C
wait "$BACKEND_PIPE_PID" "$FRONTEND_PIPE_PID"
