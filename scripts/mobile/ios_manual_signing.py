"""Put manual signing into the app target of the generated Xcode project.

tauri-cli 2.11 appends a missing build setting one line past the previous one, so every setting
after the first lands outside its block and Xcode reports the target "requires a provisioning
profile" (tauri-apps/tauri#14462, fixed in 2.12). It rewrites a setting already present in place,
so all of them are put there first.

usage: ios_manual_signing.py <project.pbxproj> <profile uuid> <team id>
"""

import re
import sys
from pathlib import Path

TARGET_LIST = re.compile(
    r'/\* Build configuration list for PBXNativeTarget ".*_iOS" \*/ = \{$'
)
OBJECT_ID = re.compile(r"^\t+([0-9A-F]{24}) /\*")


def quote(value: str) -> str:
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def target_configuration_ids(lines: list[str]) -> list[str]:
    start = next((i for i, line in enumerate(lines) if TARGET_LIST.search(line)), None)
    if start is None:
        raise SystemExit("no configuration list for an _iOS target")
    ids = []
    for line in lines[start + 1 :]:
        if line.strip() == ");":
            break
        if match := OBJECT_ID.match(line):
            ids.append(match.group(1))
    if not ids:
        raise SystemExit("the _iOS target lists no build configurations")
    return ids


def set_settings(lines: list[str], config_id: str, settings: dict[str, str]) -> None:
    head = next(
        (i for i, line in enumerate(lines) if line.startswith(f"\t\t{config_id} /* ")),
        None,
    )
    if head is None:
        raise SystemExit(f"build configuration {config_id} not found")
    open_at = next(
        i for i in range(head, len(lines)) if lines[i].strip() == "buildSettings = {"
    )
    indent = lines[open_at][: len(lines[open_at]) - len(lines[open_at].lstrip("\t"))]
    close_at = next(i for i in range(open_at, len(lines)) if lines[i] == f"{indent}}};")

    pending = dict(settings)
    for i in range(open_at + 1, close_at):
        if lines[i].startswith(indent + "\t\t"):  # inside a multi-line value
            continue
        key = lines[i].strip().split(" = ", 1)[0]
        if key in pending:
            lines[i] = f"{indent}\t{key} = {pending.pop(key)};"
    lines[close_at:close_at] = [
        f"{indent}\t{key} = {value};" for key, value in pending.items()
    ]


def main() -> None:
    path, profile_uuid, team = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
    settings = {
        "CODE_SIGN_STYLE": "Manual",
        "CODE_SIGN_IDENTITY": quote("Apple Distribution"),
        quote("CODE_SIGN_IDENTITY[sdk=iphoneos*]"): quote("Apple Distribution"),
        "DEVELOPMENT_TEAM": quote(team),
        quote("DEVELOPMENT_TEAM[sdk=iphoneos*]"): quote(team),
        "PROVISIONING_PROFILE_SPECIFIER": quote(profile_uuid),
        quote("PROVISIONING_PROFILE_SPECIFIER[sdk=iphoneos*]"): quote(profile_uuid),
    }
    lines = path.read_text().split("\n")
    for config_id in target_configuration_ids(lines):
        set_settings(lines, config_id, settings)
    path.write_text("\n".join(lines))


if __name__ == "__main__":
    main()
