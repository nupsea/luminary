#!/usr/bin/env bash
# With `make docker-run-tailscale` up, check what the tailnet cannot see (#608, I-87):
#   - plain HTTP to the app from another container on the compose network is refused,
#     whatever Host it claims;
#   - a pairing code is minted from inside the app container.
# The tailnet side (https://<name>.ts.net with a paired device) is a manual pass.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a
[ -f .env ] && . ./.env
set +a
compose=(docker compose -f docker-compose.yml -f docker-compose.tailscale.yml --profile ai)

relay=$("${compose[@]}" ps -q tailscale)
app=$("${compose[@]}" ps -q app)
[ -n "$relay" ] && [ -n "$app" ] || { echo "Start the stack first: make docker-run-tailscale"; exit 1; }
network=$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' "$relay")
image=$(docker inspect -f '{{.Image}}' "$app")

fail=0
for host in "${TS_HOSTNAME:-luminary}.${TS_TAILNET:-}" "127.0.0.1"; do
  status=$(docker run --rm --network "$network" --entrypoint python "$image" -c '
import sys, urllib.error, urllib.request
req = urllib.request.Request("http://tailscale:7820/api/documents", headers={"Host": sys.argv[1]})
try:
    print(urllib.request.urlopen(req, timeout=10).status)
except urllib.error.HTTPError as e:
    print(e.code)
' "$host")
  if [ "$status" = 403 ]; then
    echo "ok   plain HTTP with Host $host from another container: 403"
  else
    echo "FAIL plain HTTP with Host $host from another container: $status, expected 403"
    fail=1
  fi
done

if "${compose[@]}" exec -T app python -m app.scripts.pairing_code | grep -q "Pairing code"; then
  echo "ok   pairing code minted inside the container"
else
  echo "FAIL no pairing code from inside the container"
  fail=1
fi
exit "$fail"
