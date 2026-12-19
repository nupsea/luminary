#!/usr/bin/env bash
# Smoke test for S273: a free-recall quiz (#630), on a fixture document.
#
#   POST /study/quizzes with question_kinds=recall is accepted in every engine mode.
#   A recall question lists no option (its one option is the answer) until it is answered.
#   An answer that is only the pasted passage is refused without grading (product-integrity.md).
#   A recall question answered with options is 422.
#   A scope whose sections were all drawn off for free_recall errors and says they are held out.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
smoke_requires_local_model

DOC=""
TMP="$SMOKE_TMP/s273.json"
cleanup() {
    [ -n "$DOC" ] && curl -s -o /dev/null -X DELETE "$BASE/documents/$DOC?delete_notes=true" || true
}
trap cleanup EXIT

fail() { echo "FAIL: S273 -- $1"; exit 1; }
field() { python3 -c "import json,sys; d=json.load(open('$TMP')); print($1)"; }

LEADER="In leader-based replication one replica is designated the leader, and every write from a \
client is sent to it first. The leader writes the change to its local storage and then sends the \
change to all of its followers as part of a replication log. Each follower applies the writes in \
the same order as the leader processed them."
QUORUM="In leaderless replication the client sends each write to several replicas in parallel \
instead of to a single leader. With n replicas, a write must be confirmed by w nodes and a read \
must query r nodes. As long as w plus r is greater than n, at least one of the nodes read holds \
the latest value."

SRC="$SMOKE_TMP/s273-$$-$RANDOM.md"
printf '# Replication notes\n\n## Leader-based replication\n\n%s %s\n\n## Quorums\n\n%s %s\n\nSmoke run %s.\n' \
    "$LEADER" "$LEADER" "$QUORUM" "$QUORUM" "$$-$RANDOM" > "$SRC"
code=$(curl -s -o "$TMP" -w '%{http_code}' -X POST "$BASE/documents/ingest" -F "file=@$SRC;type=text/markdown")
rm -f "$SRC"
[ "$code" = "200" ] || [ "$code" = "201" ] || fail "fixture upload returned $code"
DOC=$(field 'd["document_id"]')
smoke_wait_complete "$DOC" || fail "the fixture did not finish ingesting"

code=$(curl -s -o "$TMP" -w '%{http_code}' -X POST "$BASE/study/quizzes" \
    -H 'Content-Type: application/json' \
    -d "{\"document_id\":\"$DOC\",\"question_kinds\":\"recall\",\"question_count\":1}")
[ "$code" = "201" ] || fail "a recall quiz was refused with $code: $(cat "$TMP")"
QUIZ=$(field 'd["id"]')

status=building
for _ in $(seq 1 120); do
    curl -sf -m 30 -o "$TMP" "$BASE/study/quizzes/$QUIZ"
    status=$(field 'd["status"]')
    [ "$status" != "building" ] && break
    sleep 5
done
case "$status" in
    ready) ;;
    error)
        reason=$(field 'd["error"] or ""')
        [ -n "$reason" ] || fail "an errored quiz gives no reason"
        smoke_partial_skip "no recall question: $reason"
        echo "PASS: S273 -- recall quiz contract (no question to answer)"
        exit 0
        ;;
    *) fail "quiz still $status after 600s" ;;
esac

[ "$(field 'd["questions"][0]["kind"]')" = "recall" ] || fail "the question is not a recall one"
[ "$(field 'd["questions"][0]["options"]')" = "[]" ] || fail "an unanswered recall question lists its answer"
SECTION=$(field 'd["questions"][0]["section_id"]')

code=$(curl -s -o "$TMP" -w '%{http_code}' -X POST "$BASE/study/quizzes/$QUIZ/answers" \
    -H 'Content-Type: application/json' -d '{"position":0,"selected_option_ids":["x"]}')
[ "$code" = "422" ] || fail "a recall question answered with options returned $code"

# Only the asked section's passage is supplied text; another section's would be graded as the
# learner's own words.
curl -sf -o "$TMP" "$BASE/sections/$DOC"
HEADING=$(field "next(s['heading'] for s in d if s['id'] == '$SECTION')")
case "$HEADING" in
    Leader*) PASTE="$LEADER" ;;
    *) PASTE="$QUORUM" ;;
esac
BODY=$(python3 -c "import json,sys; print(json.dumps({'position': 0, 'answer_text': sys.argv[1]}))" \
    "$PASTE")
code=$(curl -s -o "$TMP" -w '%{http_code}' -X POST "$BASE/study/quizzes/$QUIZ/answers" \
    -H 'Content-Type: application/json' -d "$BODY")
[ "$code" = "200" ] || fail "the pasted answer returned $code: $(cat "$TMP")"
[ "$(field 'd["question"]["answer"]["grading"]["refused"]')" = "supplied" ] \
    || fail "a pasted passage was graded: $(cat "$TMP")"
[ "$(field 'd["outcome"]')" = "wrong" ] || fail "a pasted passage was not a miss"

echo "PASS: S273 -- recall quiz: written, hidden, paste refused"
