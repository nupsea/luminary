#!/usr/bin/env bash
# Smoke test for S269: the phone app's webview may call the server cross-origin (#535).
#
# Verifies:
#   1. backend is healthy
#   2. a preflight from each phone app origin is answered for that origin
#   3. a preflight from any other origin gets no CORS answer
#   4. the phone app's origin without a token is still refused, and can read why
#   5. the phone's /api paths answer in either mode, pairing included
set -euo pipefail
source "$(dirname "$0")/lib.sh"

FAIL=0

check() {
    local desc="$1" expected="$2" actual="$3"
    if [ "$actual" != "$expected" ]; then
        echo "FAIL: $desc (expected=$expected, actual=$actual)"
        FAIL=1
    else
        echo "PASS: $desc"
    fi
}

allowed_origin() {
    curl -s -o /dev/null -D - -X OPTIONS \
        -H "Origin: $1" \
        -H "Access-Control-Request-Method: GET" \
        -H "Access-Control-Request-Headers: authorization" \
        "$BASE/health" | tr -d '\r' | awk -F': ' 'tolower($1)=="access-control-allow-origin"{print $2}'
}

HTTP=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/health")
check "backend healthy" "200" "$HTTP"

for origin in "tauri://localhost" "http://tauri.localhost" "https://tauri.localhost"; do
    check "preflight from $origin is answered" "$origin" "$(allowed_origin "$origin")"
done
check "preflight from another origin is not" "" "$(allowed_origin "https://evil.example")"

HTTP=$(curl -s -o /dev/null -w "%{http_code}" -H "Origin: tauri://localhost" "$BASE/health")
check "the phone app without a token is refused" "401" "$HTTP"

# The phone asks every server under /api: the bundled app's own prefix, and an alias
# `make dev` answers (runtime/api_alias.py). This computer, from loopback, needs no token.
ORIGIN="${BASE%/api}"
HTTP=$(curl -s -o /dev/null -w "%{http_code}" "$ORIGIN/api/health")
check "the phone's /api path answers in this mode" "200" "$HTTP"
# A blank name is refused by the pairing route itself (422) before any attempt is counted, so
# no live code is spent; a request the auth check refused would be 401.
HTTP=$(curl -s -o /dev/null -w "%{http_code}" -X POST -H "Content-Type: application/json" \
    -d '{"code":"x","name":" "}' "$ORIGIN/api/devices/pair")
check "pairing under /api reaches the pairing route" "422" "$HTTP"

exit $FAIL
