#!/usr/bin/env bash
# Try the phone app against this Mac (docs/phone-testing.md):
#
#   scripts/phone_test_server.sh start          # build, serve on the tailnet, turn on Reach from your phone
#   scripts/phone_test_server.sh stop           # stop the server and its tailscale serve
#   scripts/phone_test_server.sh apk [device]   # fetch master's Android build; send it by Taildrop
#
# LIBRARY picks the library it serves:
#   (unset)  this checkout's library (.luminary): the one `make dev` and `make luminary` use,
#            with or without TAILSCALE=1, so the phone and the browser read one database
#   dev      the same, by name
#   scratch  a throwaway library of its own (.luminary/phone-test), for trying pairing
#   desktop  the desktop app's library (macOS: ~/Library/Application Support/sh.luminary.app)
#   <path>   any library folder
# A phone that moves between two libraries keeps only the documents the one it syncs with
# lists, so serving it a different library than the browser uses costs its saved copies.
# A real library is refused while another Luminary has it open: two servers on one library
# corrupt its indexes. Runs the production build (API under /api), the way the desktop app
# serves it. `make dev` reaches a phone too (it answers /api as an alias); this is for the
# production build, or a library `make dev` does not use.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${LUMINARY_PHONE_PORT:-7830}"
# This script's own files, never inside a library.
RUN="$REPO/.luminary/phone-server"
PID_FILE="$RUN/server.pid"
LOG="$RUN/server.log"
LOCAL="http://127.0.0.1:$PORT"

SCRATCH="$REPO/.luminary/phone-test"

library_dir() {
    case "${LIBRARY:-}" in
        "" | dev) echo "$REPO/.luminary" ;;
        scratch) echo "$SCRATCH" ;;
        desktop) echo "$HOME/Library/Application Support/sh.luminary.app" ;;
        /*) echo "$LIBRARY" ;;
        *) echo "error: LIBRARY is dev, scratch, desktop or an absolute path, not '$LIBRARY'" >&2; return 1 ;;
    esac
}

die() { echo "error: $*" >&2; exit 1; }

# shellcheck source=scripts/tailscale_lib.sh
. "$REPO/scripts/tailscale_lib.sh"

# Refuse to replace someone else's `tailscale serve` on 443; ours points at this port. Another
# https port (`make luminary TAILSCALE=1` on 8443) is another app's, and stays.
check_serve_free() {
    local target
    target="$(ts_https_target "$TS" 443)"
    if [ -n "$target" ] && [ "$target" != "http://127.0.0.1:$PORT" ]; then
        [ "${FORCE:-0}" = 1 ] || die "https://<name> already forwards to $target (see '$TS serve status'). FORCE=1 replaces it."
    fi
}

# Refuse a library another process has open: its database file is held by that server.
check_library_free() {
    local db="$1/luminary.db" holders
    [ -f "$db" ] || return 0
    # lsof exits 1 when a file is missing or unheld, which pipefail would turn into an exit.
    holders="$({ lsof -t "$db" "$db-wal" 2>/dev/null || true; } | sort -u | tr '\n' ' ')"
    [ -z "$holders" ] && return 0
    echo "error: another Luminary has this library open:" >&2
    for pid in $holders; do
        echo "  pid $pid: $(ps -o command= -p "$pid" | cut -c1-120)" >&2
    done
    die "stop it first (make dev: Ctrl-C; the desktop app: quit it), then run this again"
}

start() {
    TS="$(ts_cli)" || exit 1
    local name data
    name="$(ts_name "$TS")" || exit 1
    data="$(library_dir)" || exit 1
    check_serve_free
    if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
        die "already running (pid $(cat "$PID_FILE")); '$0 stop' first"
    fi
    if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
        die "port $PORT is in use; set LUMINARY_PHONE_PORT"
    fi
    # This checkout's library is made on first start, as `make dev` makes it; a named other
    # one must already be a library, so a typo never starts an empty one.
    case "${LIBRARY:-}" in
        "" | dev | scratch) ;;
        *) [ -f "$data/luminary.db" ] || die "no library at $data (no luminary.db there)" ;;
    esac
    [ "$data" = "$SCRATCH" ] || check_library_free "$data"
    mkdir -p "$RUN" "$data"

    if [ "${SKIP_BUILD:-0}" != 1 ]; then
        local fe="$REPO/frontend"
        # `git pull` installs nothing, and a package the pull added fails the build. npm
        # writes node_modules/.package-lock.json at each install, so an older one is stale.
        if [ ! -f "$fe/node_modules/.package-lock.json" ] \
            || [ "$fe/package-lock.json" -nt "$fe/node_modules/.package-lock.json" ]; then
            echo "Installing the app's packages (package-lock.json changed since the last install)..."
            (cd "$fe" && npm ci --no-audit --no-fund >"$RUN/npm.log" 2>&1) \
                || { tail -30 "$RUN/npm.log" >&2; die "npm ci failed; the whole log is $RUN/npm.log"; }
        fi
        echo "Building the app (production mode)..."
        (cd "$fe" && VITE_LUMINARY_MODE=public VITE_API_BASE=/api npm run build >"$RUN/build.log" 2>&1) \
            || { tail -30 "$RUN/build.log" >&2; die "the build failed; the whole log is $RUN/build.log"; }
    fi

    echo "Starting the server on $LOCAL with the library in $data..."
    # The scratch library needs no model, and offline keeps its first start from fetching one.
    # A real library uses the models it has, as it does under `make dev`.
    local offline=0
    [ "$data" = "$SCRATCH" ] && offline=1
    (cd "$REPO/backend" && DATA_DIR="$data" LUMINARY_MODE=public \
        HF_HUB_OFFLINE="${HF_HUB_OFFLINE:-$offline}" TRANSFORMERS_OFFLINE="${TRANSFORMERS_OFFLINE:-$offline}" \
        nohup uv run --no-sync uvicorn app.main:app --port "$PORT" >"$LOG" 2>&1 &
        echo $! >"$PID_FILE")
    echo "$data" >"$RUN/library"
    local i=0
    until curl -sf --max-time 2 "$LOCAL/health" >/dev/null; do
        i=$((i + 1))
        kill -0 "$(cat "$PID_FILE")" 2>/dev/null || die "the server exited; see $LOG"
        [ "$i" -lt 120 ] || die "the server did not answer in 2 minutes; see $LOG"
        sleep 1
    done
    # `uv run` exits on a signal without passing it on, so the pid to stop is the listener's.
    lsof -t -nP -iTCP:"$PORT" -sTCP:LISTEN | head -1 >"$PID_FILE"

    echo "Serving https://$name on your tailnet..."
    "$TS" serve --bg "$PORT" >/dev/null
    curl -sf -X PUT -H "Content-Type: application/json" -d "{\"host\":\"$name\"}" \
        "$LOCAL/api/devices/remote" >/dev/null || die "could not turn on Reach from your phone"

    # The whole path, from this Mac: TLS, the tailnet, and the token rule (401 without one).
    local reached
    reached="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "https://$name/api/health" || true)"
    if [ "$reached" = 401 ]; then
        echo "Checked: https://$name answers, and asks for a token."
    else
        echo "warning: https://$name answered $reached, not 401. HTTPS Certificates must be on in the" >&2
        echo "  Tailscale admin console (DNS page); the first request can take a minute for the certificate." >&2
    fi

    cat <<EOF

Ready. On this Mac open $LOCAL, then Settings > Devices > Pair a device.
On the phone (Tailscale on, same account): open the Luminary app and scan the code.
Stop with: make phone-server-stop
EOF
}

stop() {
    TS="$(ts_cli)" || exit 1
    if [ -f "$PID_FILE" ]; then
        local pid i=0
        pid="$(cat "$PID_FILE")"
        kill "$pid" 2>/dev/null || true
        while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 20 ]; do
            sleep 0.5
            i=$((i + 1))
        done
        kill -0 "$pid" 2>/dev/null && die "the server (pid $pid) did not stop; stop it by hand"
        rm -f "$PID_FILE"
        echo "Server stopped."
    fi
    if "$TS" serve status --json 2>/dev/null | grep -q "127.0.0.1:$PORT"; then
        "$TS" serve --https=443 off >/dev/null
        echo "tailscale serve turned off."
    fi
    local data
    data="$(cat "$RUN/library" 2>/dev/null || true)"
    rm -f "$RUN/library"
    if [ "$data" = "$SCRATCH" ]; then
        echo "The scratch library stays in $data; delete that folder to start over."
    elif [ -n "$data" ]; then
        echo "Reach from your phone stays on in $data; turn it off in Settings > Devices if you like."
    fi
}

apk() {
    command -v gh >/dev/null || die "the GitHub CLI (gh) is needed to fetch the build"
    local branch="${BRANCH:-master}" found run sha out
    # The newest APK, not the newest green run: an unrelated cancelled job fails a whole run.
    # Sorted here: the API does not list newest first, and on 2026-12-29 its first entry was
    # the build before the 0.22.8 bump, ten minutes older than the release commit's.
    found="$(gh api "repos/{owner}/{repo}/actions/artifacts?name=luminary-android-debug&per_page=100" \
        -q "[.artifacts[] | select(.workflow_run.head_branch == \"$branch\" and (.expired | not))]
            | sort_by(.created_at) | last // empty
            | \"\\(.workflow_run.id) \\(.workflow_run.head_sha[0:8])\"")"
    read -r run sha <<<"$found"
    [ -n "$run" ] || die "no Android build kept for $branch; CI keeps one for each push to a PR or master"
    out="$RUN/apk"
    rm -rf "$out"
    mkdir -p "$out"
    gh run download "$run" -n luminary-android-debug -D "$out"
    local file
    file="$(find "$out" -name '*.apk' | head -1)"
    [ -n "$file" ] || die "run $run kept no APK"
    echo "Android build of $branch at $sha, CI run $run: $file"
    if [ -n "${1:-}" ]; then
        TS="$(ts_cli)" || exit 1
        # Taildrop reaches only a connected phone; Android pauses Tailscale in the background.
        "$TS" status --json | python3 -c '
import json, sys
want = sys.argv[1].lower()
peers = (json.load(sys.stdin).get("Peer") or {}).values()
match = [p for p in peers if want in (p.get("DNSName", "").split(".")[0].lower(), p.get("HostName", "").lower())]
if not match:
    names = ", ".join(sorted(p.get("DNSName", "").split(".")[0] for p in peers))
    sys.exit(f"error: no device named {want} on your tailnet; devices: {names}")
if not match[0].get("Online"):
    sys.exit(f"error: {want} is offline on Tailscale. On the phone open Tailscale, make sure it says "
             "Connected and keep it open, then run this again. So it stays on: Android Settings > Apps > "
             "Tailscale > Battery > Unrestricted. The APK is also here: " + sys.argv[2])' "$1" "$file" || exit 1
        "$TS" file cp "$file" "$1:"
        echo "Sent to $1. On the phone, open it from the Tailscale notification or Downloads."
    else
        echo "Send it to the phone with: make phone-apk PHONE=<its Tailscale machine name>"
    fi
}

case "${1:-}" in
    start) start ;;
    stop) stop ;;
    apk) apk "${2:-}" ;;
    *) echo "usage: $0 start | stop | apk [device]" >&2; exit 2 ;;
esac
