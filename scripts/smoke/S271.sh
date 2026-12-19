#!/usr/bin/env bash
# Smoke test for S271: a chapter pretest (#628) answers on the wire and is never a review (I-91).
#
# Verifies:
#   1. backend is healthy
#   2. for the first document with an unpractised chapter, POST .../pretest answers with an arm
#      and, in the on arm, cards still held; the chapter's counts are unchanged after it
#   3. an unknown chapter is 404
# A library with no unpractised chapter skips step 2.

set -euo pipefail
source "$(dirname "$0")/lib.sh"

fail() {
  echo "FAIL: $1"
  exit 1
}

HTTP=$(curl -s -o /dev/null -w "%{http_code}" "${BASE}/health")
[ "$HTTP" = "200" ] || fail "backend not healthy (HTTP $HTTP)"

DOC_IDS=$(curl -s "${BASE}/documents?page_size=50" | python3 -c "
import sys, json
print(' '.join(d['id'] for d in json.load(sys.stdin).get('items', [])))
")

CHAPTER=""
for DOC in $DOC_IDS; do
  CHAPTER=$(curl -s "${BASE}/sections/${DOC}/chapters" | python3 -c "
import sys, json
try:
    chapters = json.load(sys.stdin).get('chapters', [])
except ValueError:
    chapters = []
print(next((c['id'] for c in chapters if c['cards'] > 0 and c['held'] == c['cards']), ''))
")
  [ -n "$CHAPTER" ] && break
done

if [ -z "$CHAPTER" ]; then
  echo "SKIP: no document has an unpractised chapter"
  exit "$SMOKE_SKIP"
fi

BEFORE=$(curl -s "${BASE}/sections/${DOC}/chapters")
curl -s -X POST "${BASE}/sections/${DOC}/chapters/${CHAPTER}/pretest" | python3 -c "
import sys, json
body = json.load(sys.stdin)
assert body['arm'] in ('on', 'off', None), f'arm is {body[\"arm\"]!r}'
if body['arm'] != 'on':
    assert body['cards'] == [], 'a chapter outside the on arm was asked questions'
for card in body['cards']:
    assert card['fsrs_state'] == 'held', 'a pretest card left the held state'
print('  pretest: arm %s, %d question(s)' % (body['arm'], len(body['cards'])))
" || fail "pretest contract check failed"
AFTER=$(curl -s "${BASE}/sections/${DOC}/chapters")
[ "$BEFORE" = "$AFTER" ] || fail "a pretest changed the chapter's card counts (I-91)"

HTTP=$(curl -s -o /dev/null -w "%{http_code}" -X POST "${BASE}/sections/${DOC}/chapters/nope/pretest")
[ "$HTTP" = "404" ] || fail "an unknown chapter returned HTTP $HTTP, expected 404"

echo "S271 OK"
