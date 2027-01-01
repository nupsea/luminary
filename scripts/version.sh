#!/usr/bin/env bash
# version.sh — read or set the shared Luminary version across backend + frontend.
#
#   scripts/version.sh           print the current backend + frontend versions
#   scripts/version.sh 0.2.0     set both to 0.2.0 (keeps them in sync)
#
# Edits are targeted regex replacements so file formatting is preserved.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PYPROJECT="$REPO_ROOT/backend/pyproject.toml"
PKG="$REPO_ROOT/frontend/package.json"
# npm rewrites this from package.json whenever it runs, so a version.sh that
# skipped it left the lockfile on an older number until some unrelated build
# silently corrected it and dirtied the tree. It sat on 0.7.5 through three
# releases before a docker build happened to fix it.
PKG_LOCK="$REPO_ROOT/frontend/package-lock.json"
# The desktop shell carries the version twice more. Missed here, the .app
# reports a stale version in Finder and About while the backend reports the new
# one -- and the DMG filename comes from a different source again.
TAURI_CONF="$REPO_ROOT/src-tauri/tauri.conf.json"
CARGO="$REPO_ROOT/src-tauri/Cargo.toml"
# Both lockfiles record the workspace package's own version. Nothing wrote them
# here, so they kept the previous number until uv or cargo happened to run and
# rewrote them as a side effect -- which dirtied the tree at an unpredictable
# moment, and `make release` refuses a dirty tree. Two releases in a row stalled
# on it.
UV_LOCK="$REPO_ROOT/backend/uv.lock"
CARGO_LOCK="$REPO_ROOT/src-tauri/Cargo.lock"
# The README's download buttons link each release file by its versioned name.
README="$REPO_ROOT/README.md"
# The phone's shell. Left out, every phone build said 0.1.0 whatever it carried, so a tester
# could not tell which release was installed. Android's versionCode comes from it
# (major * 1000000 + minor * 1000 + patch) and must never go down, which a shared number
# keeps; iOS build numbers are the TestFlight run's own.
MOBILE_CONF="$REPO_ROOT/src-tauri-mobile/tauri.conf.json"
MOBILE_CARGO="$REPO_ROOT/src-tauri-mobile/Cargo.toml"
MOBILE_LOCK="$REPO_ROOT/src-tauri-mobile/Cargo.lock"

if [ "$#" -eq 0 ]; then
    python3 - "$PYPROJECT" "$PKG" "$PKG_LOCK" "$TAURI_CONF" "$CARGO" "$UV_LOCK" "$CARGO_LOCK" "$README" \
        "$MOBILE_CONF" "$MOBILE_CARGO" "$MOBILE_LOCK" <<'PY'
import re, sys
(pyproject, pkg, pkg_lock, tauri_conf, cargo, uv_lock, cargo_lock, readme,
 mobile_conf, mobile_cargo, mobile_lock) = sys.argv[1:12]


def show(label, path, pattern):
    m = re.search(pattern, open(path).read())
    print(f"{label:<10}", m.group(1) if m else "?")


def lock_pattern(package: str) -> str:
    return rf'(?ms)^\[\[package\]\]\nname = "{re.escape(package)}"\nversion = "([^"]+)"'


show("backend:", pyproject, r'(?m)^version\s*=\s*"([^"]+)"')
show("frontend:", pkg, r'"version"\s*:\s*"([^"]+)"')
show("tauri:", tauri_conf, r'"version"\s*:\s*"([^"]+)"')
show("cargo:", cargo, r'(?m)^version\s*=\s*"([^"]+)"')
# The capturing group is the version itself here, not the surrounding literal
# the bump patterns use -- show() prints group(1).
show("pkg-lock:", pkg_lock, r'"version"\s*:\s*"([^"]+)"')
show("uv.lock:", uv_lock, lock_pattern("luminary-backend"))
show("Cargo.lock:", cargo_lock, lock_pattern("luminary-desktop"))
show("README:", readme, r'releases/download/v([^/]+)/')
show("phone:", mobile_conf, r'"version"\s*:\s*"([^"]+)"')
show("phone-cargo:", mobile_cargo, r'(?m)^version\s*=\s*"([^"]+)"')
show("phone-lock:", mobile_lock, lock_pattern("luminary-mobile"))
PY
    exit 0
fi

VERSION="$1"
if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+.].*)?$ ]]; then
    echo "Invalid version: $VERSION (expected semver, e.g. 0.2.0)" >&2
    exit 1
fi

python3 - "$PYPROJECT" "$PKG" "$PKG_LOCK" "$TAURI_CONF" "$CARGO" "$UV_LOCK" "$CARGO_LOCK" "$README" \
    "$MOBILE_CONF" "$MOBILE_CARGO" "$MOBILE_LOCK" "$VERSION" <<'PY'
import re, sys
(pyproject, pkg, pkg_lock, tauri_conf, cargo, uv_lock, cargo_lock, readme,
 mobile_conf, mobile_cargo, mobile_lock, version) = sys.argv[1:13]


def bump(path, pattern, label):
    text = open(path).read()
    text, n = re.subn(pattern, rf'\g<1>{version}\g<2>', text, count=1)
    assert n == 1, f"no version field found in {label}"
    open(path, "w").write(text)


def lock_pattern(package: str) -> str:
    """Scoped to the workspace package's own block.

    A lockfile lists every dependency, and a dependency can legitimately sit at
    the version being replaced -- `libloading` was at 0.7.4 in Cargo.lock during
    the 0.7.5 bump. Anchoring on the [[package]] header and the name keeps the
    edit on the one entry that means "this repo".
    """
    return (
        rf'(?ms)^(\[\[package\]\]\nname = "{re.escape(package)}"\nversion = ")'
        rf'[^"]+(")'
    )


bump(pyproject, r'(?m)^(version\s*=\s*")[^"]+(")', "pyproject.toml")
bump(pkg, r'("version"\s*:\s*")[^"]+(")', "package.json")


def bump_pkg_lock(path: str) -> None:
    """Both project fields, and no dependency's.

    npm records the project version twice -- top level and packages[""] -- and
    keeps them in step. A regex with count=1 moved only the first, leaving the
    file internally inconsistent so npm rewrote it on the next run; a regex
    without count would have rewritten every dependency pinned at that version.
    Parsed, so neither can happen.
    """
    import json  # noqa: PLC0415

    data = json.loads(open(path).read())
    data["version"] = version
    if "" in data.get("packages", {}):
        data["packages"][""]["version"] = version
    open(path, "w").write(json.dumps(data, indent=2) + "\n")
    print("  package-lock.json")


bump_pkg_lock(pkg_lock)
bump(tauri_conf, r'("version"\s*:\s*")[^"]+(")', "tauri.conf.json")
bump(cargo, r'(?m)^(version\s*=\s*")[^"]+(")', "src-tauri/Cargo.toml")
# Targeted rather than `uv lock` / `cargo update`: re-resolving dependencies is
# not something a version bump should do quietly on the way to a tag.
bump(uv_lock, lock_pattern("luminary-backend"), "backend/uv.lock")
bump(cargo_lock, lock_pattern("luminary-desktop"), "src-tauri/Cargo.lock")

text, n = re.subn(
    r'(releases/download/v)[^/]+(/Luminary_)[^_]+(_)', rf'\g<1>{version}\g<2>{version}\g<3>', open(readme).read()
)
assert n > 0, "no download links found in README.md"
open(readme, "w").write(text)

bump(mobile_conf, r'("version"\s*:\s*")[^"]+(")', "src-tauri-mobile/tauri.conf.json")
bump(mobile_cargo, r'(?m)^(version\s*=\s*")[^"]+(")', "src-tauri-mobile/Cargo.toml")
bump(mobile_lock, lock_pattern("luminary-mobile"), "src-tauri-mobile/Cargo.lock")
PY

echo "Set version to $VERSION"
echo "  backend/pyproject.toml, frontend/package.json, frontend/package-lock.json,"
echo "  src-tauri/tauri.conf.json, src-tauri/Cargo.toml,"
echo "  backend/uv.lock, src-tauri/Cargo.lock, README.md download links,"
echo "  src-tauri-mobile/tauri.conf.json, src-tauri-mobile/Cargo.toml, src-tauri-mobile/Cargo.lock"
