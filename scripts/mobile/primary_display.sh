#!/usr/bin/env bash
# Print the primary display's id from a `simctl io screenshot` refusal, or nothing:
#   primary_display.sh <screenshot.err>
# A simulator with two displays refuses a plain screenshot and lists them, as
#   --display=3  LCD-1 (primary-1) 2007x2853
#   --display=1  LCD (primary) 1398x2034
# and the one marked exactly "(primary)" is the phone's own screen.
set -euo pipefail
grep -E -o -- '--display=[0-9]+[[:space:]]+[^[:space:]]+[[:space:]]+\(primary\)' "$1" \
    | head -n 1 | grep -E -o '[0-9]+' | head -n 1 || true
