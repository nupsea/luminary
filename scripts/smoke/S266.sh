#!/usr/bin/env bash
# Smoke test for S266: the Study landing's shelves and weekly goal (read-only).
#
#   GET /study/shelves lists collections and books; each counts due, new and mature
#   within its cards, and due and new never overlap (I-83).
#   GET /settings/study carries days_per_week in 1..7; PATCH outside that range is 422.
set -euo pipefail
source "$(dirname "$0")/lib.sh"

TMP="$SMOKE_TMP/s266.json"
fail() { echo "FAIL: S266 -- $1"; exit 1; }
check() { python3 -c "import json,sys; d=json.load(open('$TMP')); sys.exit(0 if ($1) else 1)" || fail "$2"; }

code=$(curl -s -o "$TMP" -w '%{http_code}' "$BASE/study/shelves")
[ "$code" = "200" ] || fail "GET /study/shelves returned $code"
check 'isinstance(d, list)' "shelves is not a list"
check 'all(s["kind"] in ("collection", "book") for s in d)' "a shelf has an unknown kind"
check 'all(s["due"] + s["new"] <= s["cards"] and s["mature"] <= s["cards"] for s in d)' \
    "a shelf counts more cards than it holds"

code=$(curl -s -o "$TMP" -w '%{http_code}' "$BASE/settings/study")
[ "$code" = "200" ] || fail "GET /settings/study returned $code"
check '1 <= d["days_per_week"] <= 7' "days_per_week is outside 1..7"

code=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH "$BASE/settings/study" \
    -H 'Content-Type: application/json' -d '{"days_per_week": 8}')
[ "$code" = "422" ] || fail "a goal of 8 days returned $code"

echo "PASS: S266 -- shelves and weekly goal"
