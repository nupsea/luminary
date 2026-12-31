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

# The newest iOS runtime and an iPhone it supports; runner images change both. A plain
# numbered iPhone ("iPhone 18") over the newest type: Xcode 27's newest has two displays,
# and `simctl io screenshot` refuses to choose between them.
read -r runtime device < <(xcrun simctl list -j | python3 -c '
import json, re, sys
d = json.load(sys.stdin)
rts = [r for r in d["runtimes"] if r.get("isAvailable") and r["identifier"].startswith("com.apple.CoreSimulator.SimRuntime.iOS")]
rt = max(rts, key=lambda r: [int(x) for x in r["version"].split(".")])
phones = [t for t in rt.get("supportedDeviceTypes", []) if t.get("productFamily") == "iPhone"]
plain = [t for t in phones if re.fullmatch(r"iPhone \d+", t["name"])]
phone = max(plain, key=lambda t: int(t["name"].split()[1])) if plain else phones[-1]
print(rt["identifier"], phone["identifier"])
print("simulator: " + phone["name"] + " on " + rt["name"], file=sys.stderr)')
udid="$(xcrun simctl create luminary-check "$device" "$runtime")"
trap 'xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true; xcrun simctl delete "$udid" >/dev/null 2>&1 || true' EXIT
xcrun simctl boot "$udid"
xcrun simctl bootstatus "$udid" -b >/dev/null

# When no plain iPhone is offered (iOS 27.2's runtime offered "iPhone Duo"), a screenshot
# is refused until it names a display; the refusal lists them and the primary is taken.
display=""
shot() {
    if [ -n "$display" ]; then
        xcrun simctl io "$udid" screenshot --display="$display" "$1" >/dev/null 2>"$out/screenshot.err" && return 0
    elif xcrun simctl io "$udid" screenshot "$1" >/dev/null 2>"$out/screenshot.err"; then
        return 0
    fi
    display="$("$here/primary_display.sh" "$out/screenshot.err")"
    [ -n "$display" ] || return 1
    echo "simulator: screenshots of display $display (primary)" >&2
    xcrun simctl io "$udid" screenshot --display="$display" "$1" >/dev/null 2>"$out/screenshot.err"
}

xcrun simctl install "$udid" "$app"
xcrun simctl launch "$udid" "$bundle"
# A screenshot can fail while the simulator is still settling; that is a retry, not the
# end of the check (set -e ended it here once, silently). The last error is kept.
for _ in $(seq 1 30); do
    sleep 3
    if ! shot "$out/ios.png"; then
        continue
    fi
    if "$here/screen_check.sh" "$out/ios.png" >/dev/null 2>&1; then break; fi
done
if [ ! -f "$out/ios.png" ]; then
    echo "FAIL: no screenshot of the simulator could be taken:" >&2
    cat "$out/screenshot.err" >&2
    exit 1
fi
"$here/screen_check.sh" "$out/ios.png"

xcrun simctl terminate "$udid" "$bundle" || true
sleep 2
shot "$out/ios-home.png"
