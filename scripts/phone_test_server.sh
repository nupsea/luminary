#!/usr/bin/env bash
# Try the phone app against this Mac (docs/phone-testing.md):
#
#   scripts/phone_test_server.sh start          # build, serve on the tailnet, turn on Reach from your phone
#   scripts/phone_test_server.sh stop           # stop the server and its tailscale serve
#   scripts/phone_test_server.sh apk [device]   # fetch master's Android build; send it by Taildrop
#
# A scratch library of its own (.luminary/phone-test), on its own port, so it never touches
# your library or a dev server on 7820. Runs the production build (API under /api), the way
# the desktop app serves it; `make luminary` serves the API at the root, where the phone app
# does not look.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${LUMINARY_PHONE_PORT:-7830}"
DATA="$REPO/.luminary/phone-test"
PID_FILE="$DATA/server.pid"
LOG="$DATA/server.log"
LOCAL="http://127.0.0.1:$PORT"

die() { echo "error: $*" >&2; exit 1; }

tailscale_cli() {
    if command -v tailscale >/dev/null; then
        echo tailscale
    elif [ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]; then
        echo /Applications/Tailscale.app/Contents/MacOS/Tailscale
    else
        die "Tailscale is not installed: https://tailscale.com/download"
    fi
}

# This machine's ts.net name, or why there is none.
ts_name() {
    "$TS" status --json | python3 -c '
import json, sys
s = json.load(sys.stdin)
if s.get("BackendState") != "Running":
    sys.exit("Tailscale is not connected; sign in and turn it on.")
name = (s.get("Self") or {}).get("DNSName", "").rstrip(".")
if not name.endswith(".ts.net"):
    sys.exit("No ts.net name: turn on MagicDNS at https://login.tailscale.com/admin/dns")
if not s.get("CertDomains"):
    sys.exit("No HTTPS certificate: turn on HTTPS Certificates at https://login.tailscale.com/admin/dns")
print(name)'
}

# Refuse to replace someone else's `tailscale serve`; ours points at this port.
check_serve_free() {
    local status
    status="$("$TS" serve status --json 2>/dev/null || echo '{}')"
    if [ "$status" != "{}" ] && [ -n "$status" ] && ! grep -q "127.0.0.1:$PORT" <<<"$status"; then
        [ "${FORCE:-0}" = 1 ] || die "tailscale serve already serves something else (see '$TS serve status'). FORCE=1 replaces it."
    fi
}

start() {
    TS="$(tailscale_cli)"
    local name
    name="$(ts_name)" || exit 1
    check_serve_free
    if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
        die "already running (pid $(cat "$PID_FILE")); '$0 stop' first"
    fi
    if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
        die "port $PORT is in use; set LUMINARY_PHONE_PORT"
    fi
    mkdir -p "$DATA"

    if [ "${SKIP_BUILD:-0}" != 1 ]; then
        local fe="$REPO/frontend"
        # `git pull` installs nothing, and a package the pull added fails the build. npm
        # writes node_modules/.package-lock.json at each install, so an older one is stale.
        if [ ! -f "$fe/node_modules/.package-lock.json" ] \
            || [ "$fe/package-lock.json" -nt "$fe/node_modules/.package-lock.json" ]; then
            echo "Installing the app's packages (package-lock.json changed since the last install)..."
            (cd "$fe" && npm ci --no-audit --no-fund >"$DATA/npm.log" 2>&1) \
                || { tail -30 "$DATA/npm.log" >&2; die "npm ci failed; the whole log is $DATA/npm.log"; }
        fi
        echo "Building the app (production mode)..."
        (cd "$fe" && VITE_LUMINARY_MODE=public VITE_API_BASE=/api npm run build >"$DATA/build.log" 2>&1) \
            || { tail -30 "$DATA/build.log" >&2; die "the build failed; the whole log is $DATA/build.log"; }
    fi

    echo "Starting the server on $LOCAL with a scratch library..."
    # Pairing needs no model; offline keeps a first start from downloading any.
    (cd "$REPO/backend" && DATA_DIR="$DATA" LUMINARY_MODE=public \
        HF_HUB_OFFLINE="${HF_HUB_OFFLINE:-1}" TRANSFORMERS_OFFLINE="${TRANSFORMERS_OFFLINE:-1}" \
        nohup uv run --no-sync uvicorn app.main:app --port "$PORT" >"$LOG" 2>&1 &
        echo $! >"$PID_FILE")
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
    TS="$(tailscale_cli)"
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
    echo "The scratch library stays in $DATA; delete that folder to start over."
}

apk() {
    command -v gh >/dev/null || die "the GitHub CLI (gh) is needed to fetch the build"
    local run out
    run="$(gh run list --workflow ci.yml --branch master --status success --limit 1 \
        --json databaseId -q '.[0].databaseId')"
    [ -n "$run" ] || die "no successful CI run on master yet"
    out="$DATA/apk"
    rm -rf "$out"
    mkdir -p "$out"
    gh run download "$run" -n luminary-android-debug -D "$out"
    local file
    file="$(find "$out" -name '*.apk' | head -1)"
    [ -n "$file" ] || die "run $run kept no APK"
    echo "Android build from CI run $run: $file"
    if [ -n "${1:-}" ]; then
        TS="$(tailscale_cli)"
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
