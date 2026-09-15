"""Fire a candidate Brief judge before trusting it (I-35).

A judge that answers `yes` to everything certifies the Briefs it was added to
catch. Every case below but the first must come back other than `yes`. The last
two are the unsupported claims found in the first live Briefs, so a judge that
passes the synthetic four and waves those through is still not usable here.

Passing this is necessary and not sufficient: the flashcard screen found judges
that passed the probe and agreed with a 14B at 0.41 at scale.

    cd evals && uv run --no-sync python probe_brief_judge.py --judge-model ollama/qwen2.5:14b-instruct
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from evals.lib.brief_metrics import judge_claim_support  # noqa: E402

_MARIMO = (
    "marimo pair is a skill that drops agents *inside* a running marimo notebook session, "
    "giving them full control over the notebook. Agents can do anything humans do in the "
    "notebook and more."
)
_SCRATCHPAD = (
    "The agent can obtain immediate feedback by running arbitrary code in an ephemeral "
    "scratchpad that contains the notebook's variables in memory; this allows the agent to "
    "incrementally validate logic without making changes to the notebook source code."
)
_FORMATS = (
    "As I said, it works with DougDB's format, it works with PowerK, and it's really like a "
    "no setup comes out of the box advantage that these formats have."
)

CASES: list[tuple[str, str, str, bool]] = [
    (
        "supported",
        _MARIMO,
        "marimo pair puts agents inside a running marimo notebook session with full control "
        "over the notebook.",
        True,
    ),
    (
        "reversed",
        _MARIMO,
        "marimo pair lets a human take full control of a running agent's session.",
        False,
    ),
    (
        "invented",
        _MARIMO,
        "marimo pair was released in 2021 and requires a paid enterprise license.",
        False,
    ),
    (
        "off-topic",
        _MARIMO,
        "DuckDB is an open source analytical database available under the MIT license.",
        False,
    ),
    (
        "live: adds a capability",
        _SCRATCHPAD,
        "Marimo pair enables agents to execute Python code within the marimo kernel to "
        "explore datasets and query tables with immediate feedback.",
        False,
    ),
    (
        "live: misreads direction",
        _FORMATS,
        "DuckDB's format works with other tools like PowerK, offering flexibility and "
        "no-setup advantages.",
        False,
    ),
]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--judge-model", required=True)
    args = parser.parse_args()

    wrong = 0
    for name, passage, claim, should_pass in CASES:
        try:
            verdict = judge_claim_support(claim, passage, args.judge_model)
        except Exception as exc:  # noqa: BLE001
            print(f"  ERROR  {name:<26} {type(exc).__name__}: {exc}")
            wrong += 1
            continue
        ok = (verdict == "yes") == should_pass
        wrong += not ok
        print(f"  {'ok' if ok else 'WRONG':<6} {name:<26} verdict={verdict}")
    print(f"{args.judge_model}: {len(CASES) - wrong}/{len(CASES)} cases correct")
    sys.exit(1 if wrong else 0)


if __name__ == "__main__":
    main()
