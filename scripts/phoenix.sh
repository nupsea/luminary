#!/usr/bin/env bash
# phoenix.sh -- run Phoenix, the dev tracing UI, as its own process.
#
# Usage: bash scripts/phoenix.sh            (make luminary and make dev-logs start it)
#        DATA_DIR=/path bash scripts/phoenix.sh
#
# Phoenix runs from tools/phoenix, its own locked environment, so its server and its
# dependencies never constrain the backend's; the backend only sends it spans when
# PHOENIX_ENABLED=true. Loopback only, for the UI on :6006 and the OTLP gRPC receiver
# alike: traces hold prompts and document text. Traces persist in <DATA_DIR>/phoenix.
# A Phoenix already answering on :6006 is left running and reused.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_DIR="${DATA_DIR:-$REPO_ROOT/.luminary}"

if curl -sf -o /dev/null --max-time 2 "http://127.0.0.1:6006/healthz"; then
    echo "Phoenix is already running at http://localhost:6006"
    exit 0
fi

export PHOENIX_HOST=127.0.0.1
export PHOENIX_PORT=6006
export PHOENIX_GRPC_PORT="${PHOENIX_GRPC_PORT:-4317}"
export PHOENIX_WORKING_DIR="$DATA_DIR/phoenix"
export PHOENIX_TELEMETRY_ENABLED=false
mkdir -p "$PHOENIX_WORKING_DIR"

exec uv run --project "$REPO_ROOT/tools/phoenix" --locked phoenix serve
