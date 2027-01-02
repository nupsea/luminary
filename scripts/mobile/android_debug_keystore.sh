#!/usr/bin/env bash
# The Android test builds' one debug key (docs/phone-testing.md):
#
#   scripts/mobile/android_debug_keystore.sh make      # once: a key, and the secret to store
#   scripts/mobile/android_debug_keystore.sh install   # CI: put ANDROID_DEBUG_KEYSTORE in place
#
# Android installs an update only when it is signed with the key the installed app was, and
# removing the app deletes everything it saved. Gradle makes a fresh debug key on every CI
# runner, so each test APK needed the old app removed first, and the phone lost its library.
#
# This key signs debug builds only, never a release. It uses Android's standard debug store
# password and alias, which Gradle expects; the file itself is the secret. It stays in
# ~/.config/luminary/android-debug (mode 700), never in the repo. A PKCS12 store, which Gradle
# reads like any other: made with keytool where a JDK is installed, otherwise with openssl,
# since a Mac without Android Studio has no Java.
set -euo pipefail

DIR="${LUMINARY_SIGNING_DIR:-$HOME/.config/luminary/android-debug}"
KEYSTORE="$DIR/debug.keystore"
TARGET="$HOME/.android/debug.keystore"
ALIAS=androiddebugkey
PASS=android

has_keytool() { keytool -help >/dev/null 2>&1; }

# Whether $1 holds the debug key under its alias, readable with the debug password.
holds_debug_key() {
    if has_keytool; then
        keytool -list -keystore "$1" -storetype PKCS12 -storepass "$PASS" -alias "$ALIAS" >/dev/null 2>&1
    else
        openssl pkcs12 -in "$1" -passin "pass:$PASS" -nokeys 2>/dev/null | grep -q "friendlyName: $ALIAS"
    fi
}

case "${1:-}" in
make)
    if [ -e "$KEYSTORE" ]; then
        echo "A key is already at $KEYSTORE; remove it first to make another." >&2
        echo "A new key means every phone must remove the app once more." >&2
        exit 1
    fi
    mkdir -p "$DIR"
    chmod 700 "$DIR"
    if has_keytool; then
        keytool -genkeypair -keystore "$KEYSTORE" -storetype PKCS12 -storepass "$PASS" \
            -keypass "$PASS" -alias "$ALIAS" -keyalg RSA -keysize 2048 -validity 10000 \
            -dname "CN=Android Debug,O=Android,C=US" >/dev/null
    else
        work="$(mktemp -d)"
        trap 'rm -rf "$work"' EXIT
        openssl req -x509 -newkey rsa:2048 -nodes -days 10000 -subj "/CN=Android Debug/O=Android/C=US" \
            -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null
        # AES and SHA-256, not openssl's old RC2 default, which OpenSSL 3 and newer JDKs refuse.
        openssl pkcs12 -export -inkey "$work/key.pem" -in "$work/cert.pem" -name "$ALIAS" \
            -keypbe AES-256-CBC -certpbe AES-256-CBC -macalg sha256 \
            -passout "pass:$PASS" -out "$KEYSTORE"
    fi
    chmod 600 "$KEYSTORE"
    holds_debug_key "$KEYSTORE" || { echo "The key made at $KEYSTORE does not read back." >&2; exit 1; }
    echo "Made $KEYSTORE. Store it as the CI secret with:"
    echo "  base64 -i \"$KEYSTORE\" | gh secret set ANDROID_DEBUG_KEYSTORE"
    ;;
install)
    if [ -z "${ANDROID_DEBUG_KEYSTORE:-}" ]; then
        echo "::warning::ANDROID_DEBUG_KEYSTORE is not set: this APK is signed with the runner's own key, and installs only after the app is removed."
        exit 0
    fi
    mkdir -p "$(dirname "$TARGET")"
    printf '%s' "$ANDROID_DEBUG_KEYSTORE" | base64 --decode > "$TARGET"
    chmod 600 "$TARGET"
    if ! holds_debug_key "$TARGET"; then
        echo "::error::ANDROID_DEBUG_KEYSTORE is not a debug keystore with the $ALIAS alias." >&2
        rm -f "$TARGET"
        exit 1
    fi
    echo "Debug builds are signed with the project's debug key."
    ;;
*)
    echo "usage: $0 make|install" >&2
    exit 2
    ;;
esac
