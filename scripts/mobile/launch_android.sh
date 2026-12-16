#!/usr/bin/env bash
# Install the APK on the running emulator, open the app, and check what it shows:
#   launch_android.sh <app.apk> <out-dir>
# Leaves the screenshot and the app's log in <out-dir>.
set -euo pipefail
apk="$1"
out="$2"
here="$(cd "$(dirname "$0")" && pwd)"
pkg=sh.luminary.mobile
mkdir -p "$out"

adb wait-for-device
adb install -r "$apk"
adb logcat -c
adb shell monkey -p "$pkg" -c android.intent.category.LAUNCHER 1 >/dev/null

# The first launch extracts the webview and loads the page; poll rather than guess a delay.
for _ in $(seq 1 30); do
    sleep 3
    adb exec-out screencap -p >"$out/android.png"
    if "$here/screen_check.sh" "$out/android.png" >/dev/null 2>&1; then break; fi
done
adb logcat -d >"$out/logcat.txt" || true
if grep -qi "asset not found" "$out/logcat.txt"; then
    echo "FAIL: the shell could not find the page:" >&2
    grep -i "asset not found" "$out/logcat.txt" | head -5 >&2
    exit 1
fi
"$here/screen_check.sh" "$out/android.png"
