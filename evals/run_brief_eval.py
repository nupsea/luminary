"""Brief grounding eval: does each claim follow from the passage it names?

Three numbers, because they fail differently. `resolution_rate` is claims that named
a real passage over claims proposed -- it falls only when the model names a passage
that was never shown, and cannot catch a claim its passage does not support.
`claim_support` is the judged half: each claim against the excerpt the reader is
shown beside it. `near_copy_rate` is structural and guards the other two: a claim
that only repeats its quote passes any judge, so the service leaves those out and a
rate above zero means that stopped.

Every document's Brief is regenerated through `POST /summarize/{id}/brief`, so the
score belongs to the model running now. Scoring the stored Brief would score
whichever model wrote it first -- the defect `run_summary_eval.fetch_summary`
documents.

No floor is set yet. A floor here is derived from repeated runs on this corpus
(`eval-integrity`), and until that exists `--assert-thresholds` fails only on what
could not be computed.

Not measured: support against the full chunk (no route serves a chunk by id), and
whether the claims are the document's important ones rather than merely true.
"""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

import httpx

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))
BACKEND_DIR = REPO_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import get_settings  # noqa: E402
from evals.lib.brief_metrics import (  # noqa: E402
    claim_support,
    copying,
    judge_claim_support,
    resolution_rate,
)
from evals.lib.environment import capture as capture_environment  # noqa: E402
from evals.lib.environment import self_judging  # noqa: E402
from evals.lib.manifest import ensure_ingested, load_manifest  # noqa: E402
from evals.lib.scoring_history import append_history  # noqa: E402

BRIEF_REQUEST_TIMEOUT = 900.0

# Empty until measured: see the module docstring.
THRESHOLDS: dict[str, float] = {}


def generate_brief(backend_url: str, document_id: str, model: str | None) -> dict | None:
    resp = httpx.post(
        f"{backend_url}/summarize/{document_id}/brief",
        json={"model": model} if model else {},
        timeout=BRIEF_REQUEST_TIMEOUT,
    )
    resp.raise_for_status()
    return resp.json().get("brief")


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the Brief grounding eval.")
    parser.add_argument("--dataset", default="brief")
    parser.add_argument("--backend-url", default="http://localhost:7820")
    parser.add_argument("--model", default="", help="Generation model; default is the backend's.")
    parser.add_argument("--judge-model", default=get_settings().LITELLM_DEFAULT_MODEL)
    parser.add_argument("--limit", type=int, default=0, help="First N manifest documents only.")
    parser.add_argument("--assert-thresholds", action="store_true")
    args = parser.parse_args()

    manifest = load_manifest()
    sources = sorted(manifest)
    if args.limit:
        sources = sources[: args.limit]

    briefs: list[dict] = []
    failed: list[str] = []
    pairs: list[tuple[str, str]] = []
    for source in sources:
        doc_id = ensure_ingested(args.backend_url, source, manifest)
        if not doc_id:
            failed.append(f"{source}: not ingested")
            continue
        started = time.monotonic()
        try:
            brief = generate_brief(args.backend_url, doc_id, args.model or None)
        except httpx.HTTPError as exc:
            failed.append(f"{source}: {type(exc).__name__}")
            print(f"WARNING: brief failed for {source}: {exc}", file=sys.stderr)
            continue
        elapsed = time.monotonic() - started
        if brief is None:
            # The backend could not produce one: a hole, never an empty pass (I-32).
            failed.append(f"{source}: no brief")
            continue
        briefs.append(brief)
        claims = brief.get("claims") or []
        print(
            f"  {source}: {len(claims)}/{brief.get('claims_proposed')} claims kept "
            f"in {elapsed:.1f}s"
        )
        pairs.extend((c["text"], c["excerpt"]) for c in claims)

    # Before the judge, not after it: this imports the product's copy rule, and an
    # import that fails at the last step throws away every verdict the judge produced.
    copy_stats = copying(pairs)

    verdicts: list[tuple[str, str]] = []

    def _judge(claim: str, passage: str) -> str:
        verdict = judge_claim_support(claim, passage, args.judge_model)
        verdicts.append((verdict, claim))
        return verdict

    support = claim_support(pairs, judge=_judge)
    for verdict, claim in verdicts:
        if verdict != "yes":
            print(f"    [{verdict}] {claim[:110]}")

    metrics = {
        "claim_support": support["support"],
        # Read beside claim_support, never apart from it: pasted quotes pass the judge.
        **copy_stats,
        "resolution_rate": resolution_rate(briefs),
        "claims_judged": support["judged"],
        "judge_failures": support["judge_failures"],
        "documents_briefed": len(briefs),
        "documents_failed": len(failed),
    }

    violations: list[str] = []
    if failed:
        violations.append(f"{len(failed)} document(s) produced no brief: {failed[:3]}")
    if metrics["claim_support"] is None:
        violations.append("claim_support could not be computed on any claim")
    if metrics["resolution_rate"] is None:
        violations.append("resolution_rate could not be computed: no claims were proposed")
    if support["judge_failures"]:
        violations.append(f"{support['judge_failures']} judge call(s) failed")
    for key, floor in THRESHOLDS.items():
        value = metrics.get(key)
        if isinstance(value, float) and value < floor:
            violations.append(f"{key} {value:.4f} below floor {floor}")

    environment = capture_environment(args.backend_url, judge_model=args.judge_model)
    same_model = self_judging(environment)
    environment["self_judged"] = bool(same_model)
    if same_model:
        print(
            f"WARNING: {same_model} both wrote and judged these Briefs; "
            "claim_support is biased upward and not comparable to another judge's run.",
            file=sys.stderr,
        )
    model_name = args.model or environment.get("generation_model") or "backend-default"
    append_history(
        args.dataset,
        str(model_name),
        metrics,
        not violations,
        eval_kind="brief",
        environment=environment,
    )

    print(f"\n{'=' * 58}\n  Brief evaluation -- judge={args.judge_model}\n{'=' * 58}")
    for key, value in metrics.items():
        shown = "n/a" if value is None else f"{value:.4f}" if isinstance(value, float) else value
        print(f"  {key:<20}  {shown}")
    print(f"{'=' * 58}\n")

    if args.assert_thresholds and violations:
        for violation in violations:
            print(f"QUALITY GATE FAILED: {violation}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
