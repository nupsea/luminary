#!/usr/bin/env bash
# S197 Smoke Test — Compare notes with book: auto-collection gap analysis
# Verifies:
#   1. GET /collections/by-document/{doc_id} returns 404 for non-existent doc
#   2. POST /collections/auto/{doc_id} creates an auto-collection
#   3. GET /collections/by-document/{doc_id} returns the auto-collection

set -euo pipefail
source "$(dirname "$0")/lib.sh"

# BSD mktemp only substitutes Xs at the END of a template, so
# `mktemp /tmp/foo.XXXXXX.json` created that name literally: the script worked
# once per machine and then failed "File exists" forever. One per-run directory
# keeps the extensions -- uploads are validated on them -- and cleans up itself.
SMOKE_TMPDIR=$(mktemp -d)
FAIL=0
TMPFILE="$SMOKE_TMPDIR/smoke_s197.json"

echo "=== S197 Smoke: auto-collection gap analysis ==="

# An id nothing owns, for the 404 case only.
MISSING_ID="smoke-doc-s197-$(date +%s)"

# The create case needs a document that exists: `create_auto_collection` resolves
# the document through get_or_404 to read its title and kind, so a
# fabricated id is a 404 by design and asking for 201 asked for the wrong thing.
DOC_ID=$(curl -s "${BASE}/documents" | python3 -c "
import json, sys
docs = json.load(sys.stdin)
items = docs.get('items', docs) if isinstance(docs, dict) else docs
ready = [d for d in items if isinstance(d, dict) and d.get('stage') == 'complete']
print(ready[0]['id'] if ready else '')
" 2>/dev/null || echo "")

if [ -z "$DOC_ID" ]; then
  echo "SKIP: no complete document to build an auto-collection for"
  exit "$SMOKE_SKIP"
fi

# Only clean up a collection this run created; an auto-collection the library
# already had is the user's.
# A document in no collection answers null (#738).
collection_of() {
  curl -s "${BASE}/collections/by-document/$1" \
    | python3 -c "import json,sys; print((json.load(sys.stdin) or {}).get('id',''))" 2>/dev/null || echo ""
}
PRE_EXISTING=$(collection_of "$DOC_ID")
cleanup() {
  rm -rf "$SMOKE_TMPDIR"
  if [ -z "$PRE_EXISTING" ]; then
    CID=$(collection_of "$DOC_ID")
    [ -n "$CID" ] && curl -s -o /dev/null -X DELETE "${BASE}/collections/${CID}" || true
  fi
}
trap cleanup EXIT

# 1. GET /collections/by-document/{doc_id} should 404 for unknown doc
echo "[1/3] GET /collections/by-document/${MISSING_ID} (expect 404)"
STATUS=$(curl -s -o "$TMPFILE" -w "%{http_code}" "${BASE}/collections/by-document/${MISSING_ID}")
if [ "$STATUS" = "404" ]; then
  echo "  PASS: 404 for unknown doc"
else
  echo "  FAIL: expected 404 got $STATUS"
  FAIL=1
fi

# 2. POST /collections/auto/{doc_id} creates auto-collection
echo "[2/3] POST /collections/auto/${DOC_ID} (expect 201)"
STATUS=$(curl -s -o "$TMPFILE" -w "%{http_code}" -X POST "${BASE}/collections/auto/${DOC_ID}")
if [ "$STATUS" = "201" ]; then
  echo "  PASS: auto-collection created"
else
  echo "  FAIL: expected 201 got $STATUS"
  FAIL=1
fi

# 3. GET /collections/by-document/{doc_id} now returns the collection
echo "[3/3] GET /collections/by-document/${DOC_ID} (expect 200)"
STATUS=$(curl -s -o "$TMPFILE" -w "%{http_code}" "${BASE}/collections/by-document/${DOC_ID}")
if [ "$STATUS" = "200" ]; then
  echo "  PASS: auto-collection found"
else
  echo "  FAIL: expected 200 got $STATUS"
  FAIL=1
fi

if [ "$FAIL" -ne 0 ]; then
  echo "=== S197 SMOKE FAILED ==="
  exit 1
fi

echo "=== S197 SMOKE PASSED ==="
exit 0
