#!/usr/bin/env bash
# Whether a screenshot of the phone app shows its first screen, read by OCR (macOS's
# Vision there, tesseract elsewhere):
#   screen_check.sh <screenshot.png>
# Passes on the pairing screen's own button text; fails on a blank page, the shell's
# "asset not found", or the keychain refusing to answer. Prints what it read either way.
set -euo pipefail
shot="$1"
here="$(cd "$(dirname "$0")" && pwd)"

read_text() {
    if [ "$(uname)" != Darwin ]; then
        tesseract "$1" - 2>/dev/null
        return
    fi
    local bin="${TMPDIR:-/tmp}/luminary-ocr"
    [ "$bin" -nt "$here/ocr.swift" ] || xcrun swiftc -O "$here/ocr.swift" -o "$bin"
    # Vision can fail on a runner image (#666); tesseract reads the same screen.
    if ! "$bin" "$1" && command -v tesseract >/dev/null; then
        tesseract "$1" - 2>/dev/null
    fi
}

text="$(read_text "$shot" | tr -s '[:space:]' ' ')"
echo "screen text: $text"
# "not found", not the whole phrase: OCR has misread "asset" before, and nothing on the
# pairing screen says it.
for bad in "not found" "keychain could not be read"; do
    if grep -qi "$bad" <<<"$text"; then
        echo "FAIL: the screen says '$bad'" >&2
        exit 1
    fi
done
if ! grep -qi "scan the code" <<<"$text"; then
    echo "FAIL: the pairing screen did not render" >&2
    exit 1
fi
echo "PASS: the pairing screen rendered"
