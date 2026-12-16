#!/usr/bin/env bash
# Install the simulator build on a fresh iPhone simulator, open it, and check what it shows:
#   launch_ios.sh <Luminary.app> <out-dir>
# Leaves the app's screenshot and the home screen's (for the icon) in <out-dir>.
set -euo pipefail
app="$1"
out="$2"
here="$(cd "$(dirname "$0")" && pwd)"
bundle=sh.luminary.mobile
mkdir -p "$out"

# The newest iOS runtime and an iPhone it supports; runner images change both.
read -r runtime device < <(xcrun simctl list -j | python3 -c '
import json, sys
d = json.load(sys.stdin)
rts = [r for r in d["runtimes"] if r.get("isAvailable") and r["identifier"].startswith("com.apple.CoreSimulator.SimRuntime.iOS")]
rt = max(rts, key=lambda r: [int(x) for x in r["version"].split(".")])
phones = [t for t in rt.get("supportedDeviceTypes", []) if t.get("productFamily") == "iPhone"]
print(rt["identifier"], phones[-1]["identifier"])')
udid="$(xcrun simctl create luminary-check "$device" "$runtime")"
trap 'xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true; xcrun simctl delete "$udid" >/dev/null 2>&1 || true' EXIT
xcrun simctl boot "$udid"
xcrun simctl bootstatus "$udid" -b >/dev/null

xcrun simctl install "$udid" "$app"
xcrun simctl launch "$udid" "$bundle"
for _ in $(seq 1 30); do
    sleep 3
    xcrun simctl io "$udid" screenshot "$out/ios.png" >/dev/null 2>&1
    if "$here/screen_check.sh" "$out/ios.png" >/dev/null 2>&1; then break; fi
done
"$here/screen_check.sh" "$out/ios.png"

xcrun simctl terminate "$udid" "$bundle" || true
sleep 2
xcrun simctl io "$udid" screenshot "$out/ios-home.png" >/dev/null 2>&1
