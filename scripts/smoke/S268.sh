#!/usr/bin/env bash
# Smoke test for S268: this computer's Tailscale name, for pairing a phone (#535).
#
# Verifies:
#   1. backend is healthy
#   2. GET /devices/remote answers with host, server, from_environment, port and the
#      Tailscale hints (tailscale_name, https_ready, serving, serve_ports)
#   3. a name that is not a ts.net name is refused (422)
#   4. a ts.net name is stored and gives the pairing code its https server
#   5. the setting is restored to what it was
set -euo pipefail
source "$(dirname "$0")/lib.sh"

FAIL=0
NAME="smoke-s268.tail0000.ts.net"

check() {
    local desc="$1" expected="$2" actual="$3"
    if [ "$actual" != "$expected" ]; then
        echo "FAIL: $desc (expected=$expected, actual=$actual)"
        FAIL=1
    else
        echo "PASS: $desc"
    fi
}

field() {
    python3 -c "import json,sys;v=json.load(sys.stdin).get('$1');print('' if v is None else v)"
}

HTTP=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/health")
check "backend healthy" "200" "$HTTP"

BEFORE=$(curl -sf "$BASE/devices/remote" | field host)
restore() {
    curl -s -o /dev/null -X PUT -H "Content-Type: application/json" \
        -d "{\"host\":\"$BEFORE\"}" "$BASE/devices/remote"
}
trap restore EXIT

KEYS=$(curl -sf "$BASE/devices/remote" | python3 -c "import json,sys;print(','.join(sorted(json.load(sys.stdin))))")
check "remote access has its fields" "from_environment,host,https_ready,port,serve_ports,server,serving,tailscale_name" "$KEYS"

HTTP=$(curl -s -o /dev/null -w "%{http_code}" -X PUT -H "Content-Type: application/json" \
    -d '{"host":"luminary.lan"}' "$BASE/devices/remote")
check "a LAN name is refused" "422" "$HTTP"

HOST=$(curl -sf -X PUT -H "Content-Type: application/json" \
    -d "{\"host\":\"https://$NAME/\"}" "$BASE/devices/remote" | field host)
check "a ts.net name is stored bare" "$NAME" "$HOST"

SERVER=$(curl -sf -X POST "$BASE/devices/pairing-code" | field server)
check "the pairing code carries the server" "https://$NAME" "$SERVER"

exit $FAIL
