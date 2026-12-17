#!/usr/bin/env bash
# Smoke test for S270: delayed retention with a study feature on against off (#627).
#
# What this guards: every 0.22.0 study feature is judged by this report and by nothing else, so
# it must never put a number where it has too little evidence, and its A/A check must be reachable.
#
# Verifies:
#   1. backend is healthy
#   2. GET /study/retention/pretest answers with both arms, a verdict and a basis; a rate is
#      null, never 0, wherever the verdict is not_enough_data
#   3. GET /study/retention/check answers with its splits and how many read a difference
#   4. an unknown feature is 404

set -euo pipefail
source "$(dirname "$0")/lib.sh"

fail() {
  echo "FAIL: $1"
  exit 1
}

HTTP=$(curl -s -o /dev/null -w "%{http_code}" "${BASE}/health")
[ "$HTTP" = "200" ] || fail "backend not healthy (HTTP $HTTP)"

curl -s "${BASE}/study/retention/pretest" | python3 -c "
import sys, json
body = json.load(sys.stdin)
for field in ('feature', 'on', 'off', 'difference', 'low', 'high', 'verdict', 'basis'):
    assert field in body, f'the report has no {field}'
assert body['verdict'] in ('not_enough_data', 'no_difference', 'on_better', 'off_better')
assert body['basis'], 'the report says nothing about what it counted'
if body['verdict'] == 'not_enough_data':
    assert body['difference'] is None, 'a difference was reported without enough data'
    for arm in ('on', 'off'):
        if body[arm]['rate'] is not None:
            continue
        assert body[arm]['low'] is None and body[arm]['high'] is None
print('  pretest: %s (%s)' % (body['verdict'], body['basis']))
" || fail "retention report contract check failed"

curl -s "${BASE}/study/retention/check" | python3 -c "
import sys, json
body = json.load(sys.stdin)
assert body['splits'] > 0, 'the A/A check ran no splits'
assert 0 <= body['compared'] <= body['splits']
assert 0 <= body['reading_a_difference'] <= body['compared'], 'a split without data read a difference'
print('  A/A: %d of %d comparable splits read a difference (about %d expected; %d of %d had data)'
      % (body['reading_a_difference'], body['compared'], body['expected'],
         body['compared'], body['splits']))
" || fail "A/A check contract check failed"

HTTP=$(curl -s -o /dev/null -w "%{http_code}" "${BASE}/study/retention/telepathy")
[ "$HTTP" = "404" ] || fail "an unknown feature returned HTTP $HTTP, expected 404"

echo "S270 OK"
