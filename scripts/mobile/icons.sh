#!/usr/bin/env bash
# Draw Luminary's icon into the generated phone project, and prove it took:
#   icons.sh android|ios
# Run from src-tauri-mobile after `tauri <platform> init`. `init` writes Tauri's default
# icon, and nothing else replaces it; this fails if the launcher icon is unchanged after.
set -euo pipefail
platform="$1"
case "$platform" in
    android) probe="gen/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png" ;;
    ios) probe="$(find gen/apple/Assets.xcassets/AppIcon.appiconset -name '*.png' 2>/dev/null | sort | head -1)" ;;
    *) echo "usage: $0 android|ios" >&2; exit 2 ;;
esac
[ -f "$probe" ] || { echo "FAIL: no launcher icon at '$probe'; did init run?" >&2; exit 1; }
before="$(shasum "$probe" | cut -d' ' -f1)"
# White ground: an App Store icon may not be transparent.
npm run tauri -- icon ../src-tauri/icons/icon.png --ios-color '#ffffff'
after="$(shasum "$probe" | cut -d' ' -f1)"
if [ "$before" = "$after" ]; then
    echo "FAIL: $probe is still Tauri's default icon" >&2
    exit 1
fi
if [ "$platform" = ios ]; then
    # The white ground still leaves an alpha channel, which App Store Connect refuses.
    set=gen/apple/Assets.xcassets/AppIcon.appiconset
    swift "$(dirname "$0")/opaque_png.swift" "$set"/*.png
    if sips -g hasAlpha "$set"/*.png | grep -q 'hasAlpha: yes'; then
        echo "FAIL: an iOS icon in $set still has an alpha channel" >&2
        exit 1
    fi
fi
echo "PASS: $platform launcher icon is Luminary's ($probe)"
