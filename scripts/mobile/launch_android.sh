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
until [ "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1 ]; do sleep 2; done
# A freshly booted emulator's launcher can raise "isn't responding" over everything; the app
# is opened directly, so the launcher is not needed.
adb shell pm disable-user --user 0 com.google.android.apps.nexuslauncher >/dev/null 2>&1 || true
adb install -r "$apk"
adb logcat -c
open_app() { adb shell monkey -p "$pkg" -c android.intent.category.LAUNCHER 1 >/dev/null; }
open_app

# The first launch extracts the webview and loads the page; poll rather than guess a delay.
for _ in $(seq 1 30); do
    sleep 3
    adb exec-out screencap -p >"$out/android.png"
    seen="$("$here/screen_check.sh" "$out/android.png" 2>&1)" && break
    # Another app's "not responding" dialog is the emulator's, not ours: close it, reopen.
    if grep -qi "responding" <<<"$seen" && ! grep -qi "luminary isn" <<<"$seen"; then
        adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS >/dev/null 2>&1 || true
        open_app
    fi
done
adb logcat -d >"$out/logcat.txt" || true
if grep -qi "asset not found" "$out/logcat.txt"; then
    echo "FAIL: the shell could not find the page:" >&2
    grep -i "asset not found" "$out/logcat.txt" | head -5 >&2
    exit 1
fi
"$here/screen_check.sh" "$out/android.png"
