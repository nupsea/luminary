#!/usr/bin/env bash
# Smoke test for S274: what the phone's sync reads from 0.24.1 on.
#
# What this guards: a phone read each document and note the change feed named with a request of
# its own, so a day of edits on the computer cost a Tailscale round trip per row; it could not
# tell a book re-imported between two content windows when the section count stayed the same;
# and it could not say which space it was reading.
#
# Verifies:
#   1. backend is healthy
#   2. GET /changes names its space (`library`, `library_name`)
#   3. GET /documents?ids= lists only those ids, and a gone one is simply absent
#   4. GET /notes?ids= does the same
#   5. more than 100 ids is refused with 422, on both
#   6. every content window of one document names the same import (`revision`)

set -euo pipefail
source "$(dirname "$0")/lib.sh"

fail() {
  echo "FAIL: $1"
  exit 1
}

HTTP=$(curl -s -o /dev/null -w "%{http_code}" "${BASE}/health")
[ "$HTTP" = "200" ] || fail "backend not healthy (HTTP $HTTP)"

curl -s "${BASE}/changes?limit=1" | python3 -c "
import json, sys
body = json.load(sys.stdin)
assert isinstance(body.get('library'), str) and body['library'], 'the feed does not name its space'
assert 'library_name' in body, 'the feed has no library_name'
print('  space: %s (%s)' % (body['library'], body['library_name']))
" || fail "the change feed does not name its space"

FIRST=$(curl -s "${BASE}/documents?page_size=100" | python3 -c "
import json, sys
done = [d['id'] for d in json.load(sys.stdin)['items'] if d['stage'] in ('complete', 'enriching')]
print(done[0] if done else '')
")
[ -n "$FIRST" ] || { echo "SKIP: no imported documents in this library"; exit "$SMOKE_SKIP"; }

curl -s "${BASE}/documents?ids=${FIRST},no-such-document&page_size=100" | python3 -c "
import json, sys
body = json.load(sys.stdin)
ids = [d['id'] for d in body['items']]
assert ids == ['${FIRST}'], f'asked for one document and one gone, got {ids}'
assert body['total'] == 1, f\"total {body['total']}, expected 1\"
print('  documents by id: 1 of 2 asked, the gone one absent')
" || fail "documents?ids did not list only the ids asked for"

MANY=$(python3 -c "print(','.join(f'x{i}' for i in range(101)))")
HTTP=$(curl -s -o /dev/null -w "%{http_code}" "${BASE}/documents?ids=${MANY}")
[ "$HTTP" = "422" ] || fail "101 document ids returned HTTP $HTTP, expected 422"
HTTP=$(curl -s -o /dev/null -w "%{http_code}" "${BASE}/notes?ids=${MANY}")
[ "$HTTP" = "422" ] || fail "101 note ids returned HTTP $HTTP, expected 422"

NOTE=$(curl -s "${BASE}/notes?page_size=1" | python3 -c "
import json, sys
notes = json.load(sys.stdin)
print(notes[0]['id'] if notes else '')
")
if [ -n "$NOTE" ]; then
  curl -s "${BASE}/notes?ids=${NOTE},no-such-note" | python3 -c "
import json, sys
ids = [n['id'] for n in json.load(sys.stdin)]
assert ids == ['${NOTE}'], f'asked for one note and one gone, got {ids}'
print('  notes by id: 1 of 2 asked, the gone one absent')
" || fail "notes?ids did not list only the ids asked for"
fi

A=$(curl -s "${BASE}/sections/${FIRST}/content?offset=0&limit=1")
B=$(curl -s "${BASE}/sections/${FIRST}/content?offset=1&limit=1")
python3 -c "
import json, sys
a, b = json.loads(sys.argv[1]), json.loads(sys.argv[2])
assert a.get('revision'), 'a content window does not name its import'
assert a['revision'] == b['revision'], 'two windows of one document name different imports'
print('  windows name one import: %s' % a['revision'])
" "$A" "$B" || fail "content windows do not name one import"

echo "S274 OK"
