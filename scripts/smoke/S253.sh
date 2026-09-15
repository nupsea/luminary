#!/usr/bin/env bash
# Smoke test for S253: GET /summarize/{document_id}/brief.
#
# What this guards: the Brief is read by the reader's Insights face and the
# library card. A document with no Brief yet must answer 200 with `brief: null`
# rather than 404, or the UI cannot tell "not generated" from "no such document".
#
# Verifies:
#   1. backend is healthy
#   2. an unknown document id is 404
#   3. a real document answers 200 with document_id and a brief key
#   4. every claim present carries a chunk_id and a non-empty excerpt
set -euo pipefail

BASE="${BASE:-http://localhost:7820}"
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

HTTP=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/health")
check "backend healthy" "200" "$HTTP"

MISSING=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/summarize/no-such-document-s253/brief")
check "an unknown document is 404" "404" "$MISSING"

# Regeneration on an unknown document only: a real one would spend an LLM call
# and replace a stored Brief, and a smoke run must leave the library as it found it.
REGEN_MISSING=$(curl -s -o /dev/null -w "%{http_code}" -X POST \
    -H "Content-Type: application/json" -d '{}' "$BASE/summarize/no-such-document-s253/brief")
check "regenerating an unknown document is 404" "404" "$REGEN_MISSING"

DOC_ID=$(curl -s "$BASE/documents?page_size=1" | python3 -c '
import json, sys
data = json.load(sys.stdin)
items = data.get("items", []) if isinstance(data, dict) else data
print(items[0]["id"] if items else "")
' 2>/dev/null || true)

if [ -z "$DOC_ID" ]; then
    echo "SKIP: no document in the library to read a brief for"
else
    BODY=$(curl -s -w "\n%{http_code}" "$BASE/summarize/$DOC_ID/brief")
    CODE=$(echo "$BODY" | tail -n1)
    check "a real document answers 200" "200" "$CODE"
    SHAPE=$(echo "$BODY" | sed '$d' | python3 -c '
import json, sys
d = json.load(sys.stdin)
ok = d.get("document_id") and "brief" in d
b = d.get("brief")
if ok and b is not None:
    ok = isinstance(b.get("claims"), list) and all(
        c.get("chunk_id") and c.get("excerpt") for c in b["claims"]
    )
print("ok" if ok else "bad")
')
    check "the body carries document_id, brief, and grounded claims" "ok" "$SHAPE"
fi

if [ "$FAIL" -eq 0 ]; then
    echo "S253: all smoke checks passed"
else
    exit 1
fi
