#!/usr/bin/env bash
# The iPhone app's signing, made once (docs/phone-testing.md):
#
#   scripts/ios_signing.sh csr                      # a key and a certificate request
#   scripts/ios_signing.sh secrets <cer> <profile>  # the three secrets ios-testflight.yml reads
#
# The private key stays in ~/.config/luminary/ios-signing (mode 700), never in the repo, and no
# secret is printed. `secrets` checks that the profile is an App Store one for sh.luminary.mobile
# that names this certificate, so a wrong download fails here rather than in a 20-minute CI run.
set -euo pipefail

BUNDLE_ID="sh.luminary.mobile"
DIR="${LUMINARY_SIGNING_DIR:-$HOME/.config/luminary/ios-signing}"
KEY="$DIR/distribution.key"
CSR="$DIR/distribution.csr"
OPENSSL=/usr/bin/openssl # LibreSSL: its .p12 imports into a CI keychain, OpenSSL 3's does not

die() { echo "error: $*" >&2; exit 1; }

make_csr() {
    mkdir -p "$DIR"
    chmod 700 "$DIR"
    if [ -f "$KEY" ]; then
        echo "A key already exists at $KEY; reusing it."
    else
        (umask 077 && "$OPENSSL" genrsa -out "$KEY" 2048 2>/dev/null)
    fi
    "$OPENSSL" req -new -key "$KEY" -out "$CSR" -subj "/CN=Luminary iOS Distribution"
    echo "Certificate request: $CSR"
    echo "Upload it at developer.apple.com > Certificates > + > Apple Distribution."
}

profile_plist() {
    security cms -D -i "$1" > "$2" 2>/dev/null || die "$1 is not a provisioning profile"
}

check_profile() {
    local profile="$1" cert_der="$2" plist
    plist="$(mktemp)"
    profile_plist "$profile" "$plist"
    python3 - "$plist" "$cert_der" "$BUNDLE_ID" <<'PY' || { rm -f "$plist"; exit 1; }
import plistlib, sys
plist, cert, bundle = sys.argv[1:]
with open(plist, "rb") as f:
    p = plistlib.load(f)
with open(cert, "rb") as f:
    der = f.read()
app_id = p.get("Entitlements", {}).get("application-identifier", "")
if not app_id.endswith("." + bundle):
    sys.exit(f"error: the profile is for {app_id or 'no app'}, not {bundle}")
if "ProvisionedDevices" in p or p.get("ProvisionsAllDevices"):
    sys.exit("error: the profile is Ad Hoc, Development or Enterprise; make an App Store Connect one")
if der not in p.get("DeveloperCertificates", []):
    sys.exit("error: the profile does not include this certificate; edit it, select the certificate, download again")
PY
    rm -f "$plist"
}

set_secrets() {
    local cer="$1" profile="$2"
    [ -f "$KEY" ] || die "no key at $KEY; run '$0 csr' first and make the certificate from that request"
    [ -f "$cer" ] || die "no certificate at $cer"
    [ -f "$profile" ] || die "no profile at $profile"
    command -v gh >/dev/null || die "the GitHub CLI (gh) is needed to store the secrets"

    work="$(mktemp -d)"
    trap 'rm -rf "${work:-}"' EXIT
    # Apple serves DER; accept PEM too.
    "$OPENSSL" x509 -inform DER -in "$cer" -out "$work/cert.pem" 2>/dev/null \
        || "$OPENSSL" x509 -in "$cer" -out "$work/cert.pem" 2>/dev/null \
        || die "$cer is not a certificate"
    "$OPENSSL" x509 -in "$work/cert.pem" -outform DER -out "$work/cert.der"
    [ "$("$OPENSSL" x509 -in "$work/cert.pem" -noout -modulus)" = "$("$OPENSSL" rsa -in "$KEY" -noout -modulus 2>/dev/null)" ] \
        || die "the certificate was not made from this machine's request ($CSR)"
    check_profile "$profile" "$work/cert.der"

    local password
    password="$("$OPENSSL" rand -hex 24)"
    "$OPENSSL" pkcs12 -export -inkey "$KEY" -in "$work/cert.pem" -out "$work/dist.p12" \
        -name "Luminary iOS Distribution" -passout "pass:$password"

    local repo
    repo="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
    base64 -i "$work/dist.p12" | gh secret set IOS_CERTIFICATE --repo "$repo"
    printf '%s' "$password" | gh secret set IOS_CERTIFICATE_PASSWORD --repo "$repo"
    base64 -i "$profile" | gh secret set IOS_MOBILE_PROVISION --repo "$repo"
    echo "Set IOS_CERTIFICATE, IOS_CERTIFICATE_PASSWORD and IOS_MOBILE_PROVISION on $repo."
    echo "Next: GitHub > Actions > iOS TestFlight > Run workflow."
}

case "${1:-}" in
    csr) make_csr ;;
    secrets) [ $# -eq 3 ] || die "usage: $0 secrets <distribution.cer> <profile.mobileprovision>"; set_secrets "$2" "$3" ;;
    *) echo "usage: $0 csr | secrets <distribution.cer> <profile.mobileprovision>" >&2; exit 2 ;;
esac
