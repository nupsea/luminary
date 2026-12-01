"""The repo's PreToolUse(Bash) guard blocks what it names and nothing that merely mentions it."""

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

GUARD = Path(__file__).resolve().parents[2] / ".claude" / "hooks" / "bash_guards.sh"

pytestmark = pytest.mark.skipif(
    sys.platform == "win32" or not shutil.which("jq") or not shutil.which("bash"),
    reason="the hook is a bash script that reads its input with jq",
)

BLOCKED = [
    "pip install requests",
    "uv pip install requests",
    "backend/.venv/bin/python -m pip install x",
    "poetry add httpx",
    "python3 -I /tmp/x/scratchpad/probe.py",
    "nice -n 10 backend/.venv/bin/python /tmp/scratchpad/run.py",
    "uv run --directory backend python tools/encoder_probe.py",
    "python3 -c 'import onnxruntime; CoreMLExecutionProvider'",
    "npx tsc --noEmit",
    "npx --yes tsc -b",
    "git stash",
    "git stash pop",
    "git -C .claude/worktrees/x stash -q",
    "uv run pytest -q tests | tail -5",
    "uv run pytest -q tests 2>&1 | tail -5",
    "make ci | tee ci.log",
    "git status && make test | grep passed",
    "backend/.venv/bin/python -m pytest tests | head",
    "uv run python tools/quality_ratchet.py | grep -v ok",
]

ALLOWED = [
    "uv add httpx",
    "git commit -m 'drop the pip install step from the scratchpad probe python notes'",
    "echo 'python probe in scratchpad' > notes.txt",
    "grep -rn 'npx tsc' docs",
    "MEM_CAP_GB=12 scripts/capped_run.sh python3 -I /tmp/scratchpad/probe.py",
    "frontend/node_modules/.bin/tsc -b frontend",
    "git stash list",
    "git stash show -p stash@{0}",
    "uv run pytest -q tests",
    "uv run pytest -q tests > run.log 2>&1",
    "make ci || true",
    "set -o pipefail; uv run pytest -q | tail -3",
    "git log --oneline | head -5",
    "ls backend",
]


def _run(command: str) -> subprocess.CompletedProcess:
    payload = json.dumps({"tool_input": {"command": command}})
    return subprocess.run(
        ["bash", str(GUARD)], input=payload, capture_output=True, text=True, timeout=10
    )


@pytest.mark.parametrize("command", BLOCKED)
def test_blocks(command):
    result = _run(command)
    assert result.returncode == 2, f"not blocked: {command!r}"
    assert result.stderr.startswith("BLOCK:")


@pytest.mark.parametrize("command", ALLOWED)
def test_allows(command):
    result = _run(command)
    assert result.returncode == 0, f"wrongly blocked: {command!r}: {result.stderr}"
