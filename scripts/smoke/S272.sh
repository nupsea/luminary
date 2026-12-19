#!/usr/bin/env bash
# Smoke test for S272: a section's arm for a section-by-section study feature (#629).
#
# Verifies:
#   1. backend is healthy
#   2. POST /study/retention/attempt_first/sections/{id}/arm answers on or off, and the same arm
#      on a second call (drawn once)
#   3. an unknown section and an unknown feature are 404
# A library with no section skips step 2.

set -euo pipefail
source "$(dirname "$0")/lib.sh"

fail() {
  echo "FAIL: $1"
  exit 1
}

HTTP=$(curl -s -o /dev/null -w "%{http_code}" "${BASE}/health")
[ "$HTTP" = "200" ] || fail "backend not healthy (HTTP $HTTP)"

DOC=$(curl -s "${BASE}/documents?page_size=1" | python3 -c "
import sys, json
items = json.load(sys.stdin).get('items', [])
print(items[0]['id'] if items else '')
")
if [ -z "$DOC" ]; then
  echo "SKIP: the library has no document"
  exit "$SMOKE_SKIP"
fi
SECTION=$(curl -s "${BASE}/sections/${DOC}" | python3 -c "
import sys, json
sections = json.load(sys.stdin)
print(sections[0]['id'] if sections else '')
")
if [ -z "$SECTION" ]; then
  echo "SKIP: the first document has no section"
  exit "$SMOKE_SKIP"
fi

FIRST=$(curl -s -X POST "${BASE}/study/retention/attempt_first/sections/${SECTION}/arm")
AGAIN=$(curl -s -X POST "${BASE}/study/retention/attempt_first/sections/${SECTION}/arm")
echo "$FIRST" | python3 -c "
import sys, json
assert json.load(sys.stdin)['arm'] in ('on', 'off'), 'no arm'
" || fail "the arm is not on or off"
[ "$FIRST" = "$AGAIN" ] || fail "a section's arm was drawn twice: $FIRST then $AGAIN"
echo "  attempt_first: $FIRST"

HTTP=$(curl -s -o /dev/null -w "%{http_code}" -X POST "${BASE}/study/retention/attempt_first/sections/nowhere/arm")
[ "$HTTP" = "404" ] || fail "an unknown section returned HTTP $HTTP, expected 404"
HTTP=$(curl -s -o /dev/null -w "%{http_code}" -X POST "${BASE}/study/retention/telepathy/sections/${SECTION}/arm")
[ "$HTTP" = "404" ] || fail "an unknown feature returned HTTP $HTTP, expected 404"

echo "S272 OK"
