#!/usr/bin/env bash
# Smoke test for S267: signed media links on the wire (#535, I-89).
#
# A page cannot send a token for <img>, <audio> or pdf.js, so a paired device signs the media
# path and sends ?sig= instead.
#
# Verifies:
#   1. backend is healthy
#   2. a paired device gets a link for a media path
#   3. the link reaches the route (404 for an unknown image: past auth)
#   4. the same link on another path is refused (401)
#   5. a link signed for a non-media route is refused there (403)
#   6. after revoking the device, its link is refused (401)
#
# Leaves one revoked device named "smoke-S267" in the list.
set -euo pipefail
source "$(dirname "$0")/lib.sh"

FAIL=0
PHONE="Origin: https://phone.example"
# A link signs the path the server sees, so it carries BASE's own path (/api in public mode).
PREFIX=$(python3 -c "import sys;from urllib.parse import urlsplit;print(urlsplit(sys.argv[1]).path)" "$BASE")
IMAGE="$PREFIX/images/smoke-s267/raw"

check() {
    local desc="$1" expected="$2" actual="$3"
    if [ "$actual" != "$expected" ]; then
        echo "FAIL: $desc (expected=$expected, actual=$actual)"
        FAIL=1
    else
        echo "PASS: $desc"
    fi
}

json_field() {
    python3 -c "import json,sys;print(json.load(sys.stdin)['$1'])"
}

first_sig() {
    python3 -c "import json,sys;print(json.load(sys.stdin)['links'][0]['sig'])"
}

HTTP=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/health")
check "backend healthy" "200" "$HTTP"

CODE=$(curl -sf -X POST "$BASE/devices/pairing-code" | json_field code)
PAIRED=$(curl -sf -X POST -H "$PHONE" -H "Content-Type: application/json" \
    -d "{\"code\":\"$CODE\",\"name\":\"smoke-S267\"}" "$BASE/devices/pair")
TOKEN=$(echo "$PAIRED" | json_field token)
DEVICE_ID=$(echo "$PAIRED" | json_field device_id)

SIG=$(curl -sf -X POST -H "$PHONE" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d "{\"paths\":[\"$IMAGE\"]}" "$BASE/media-links" | first_sig)
check "a link is signed" "3" "$(echo "$SIG" | tr '.' '\n' | wc -l | tr -d ' ')"

HTTP=$(curl -s -o /dev/null -w "%{http_code}" -H "$PHONE" "$BASE/images/smoke-s267/raw?sig=$SIG")
check "the link reaches the media route" "404" "$HTTP"

HTTP=$(curl -s -o /dev/null -w "%{http_code}" -H "$PHONE" "$BASE/images/another/raw?sig=$SIG")
check "the link opens no other path" "401" "$HTTP"

NOTES_SIG=$(curl -sf -X POST -H "$PHONE" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d "{\"paths\":[\"$PREFIX/notes\"]}" "$BASE/media-links" | first_sig)
HTTP=$(curl -s -o /dev/null -w "%{http_code}" -H "$PHONE" "$BASE/notes?sig=$NOTES_SIG")
check "a link reads no non-media route" "403" "$HTTP"

HTTP=$(curl -s -o /dev/null -w "%{http_code}" -X DELETE "$BASE/devices/$DEVICE_ID")
check "the device is revoked" "204" "$HTTP"

HTTP=$(curl -s -o /dev/null -w "%{http_code}" -H "$PHONE" "$BASE/images/smoke-s267/raw?sig=$SIG")
check "a revoked device's link is refused" "401" "$HTTP"

exit $FAIL
