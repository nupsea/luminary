"""Follow-up retrieval eval (#322): does a follow-up question retrieve the passage it is about?

A follow-up leans on the turns before it ("why can't we compute the second one?"), so
its own wording can point at the wrong passage. Each row carries the user turns before
it and a hand-written standalone rewrite. Every arm is scoped to the row's document:

  raw         the follow-up as typed -- what search_node sees when no rewrite fires
  concat      the previous user turn prepended -- the naive fix
  standalone  the hand rewrite -- what resolving the references buys. On the technical
              pair it is the ceiling a rewriter can reach; on The Time Machine,
              which its narrator tells as "I", naming him sends retrieval to the
              chapters where others speak of him, and it scores below raw
  chat        (--chat) the shipped /qa path with the conversation replayed live; scores
              whether the hint reached the generator's context (gold_in_context) and
              whether the answer cites the gold chunk (gold_cited); with
              --judge-model, also the share of shown citations that support the
              answer (citation_support_rate, as `make eval-gen` scores it)

`standalone - raw` is the headroom a rewriter can claim, read per document: the mean
over all rows nets The Time Machine's loss against the technical pair's gain. Baseline
only: no floor until a change has been measured against it.

Usage:
    cd evals
    uv run python run_followup_eval.py --backend-url http://localhost:7820 \
        [--chat --model ollama/qwen3.5:4b [--judge-model ollama/qwen2.5:14b-instruct]]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import httpx

_REPO_ROOT = Path(__file__).resolve().parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from evals.lib.citation_metrics import (  # noqa: E402
    compute_citation_support_rate,
    judge_citation,
    pair_answer_with_citations,
)
from evals.lib.environment import capture as capture_environment  # noqa: E402
from evals.lib.loader import load_golden  # noqa: E402
from evals.lib.manifest import (  # noqa: E402
    ensure_ingested,
    load_manifest,
    require_backend,
    resolve_backend_base,
)
from evals.lib.retrieval_metrics import (  # noqa: E402
    _extract_hint_norms,
    _norm,
    arm_metrics,
    compute_hit_rate_5,
)
from evals.lib.scoring_history import append_history  # noqa: E402
from evals.run_eval import QA_REQUEST_TIMEOUT, SearchFailedError, search_chunks  # noqa: E402

DATASET = "followups"
SEARCH_ARMS = ("raw", "concat", "standalone")


def query_for(row: dict, arm: str) -> str:
    if arm == "raw":
        return row["question"]
    if arm == "concat":
        return f"{row['history'][-1]} {row['question']}"
    return row["standalone"]


def score_arm(rows: list[dict], contexts: list[list[str]], failed: list[bool]) -> dict:
    samples = [
        {**row, "contexts": ctx, "search_failed": bad}
        for row, ctx, bad in zip(rows, contexts, failed, strict=True)
    ]
    metrics = arm_metrics(samples)
    if metrics["hit_rate_5"] is not None:
        by_dep: dict[str, list[dict]] = {}
        for s in samples:
            by_dep.setdefault(s["dependency"], []).append(s)
        metrics["per_dependency"] = {
            dep: {"n": len(group), "hit_rate_5": compute_hit_rate_5(group)}
            for dep, group in sorted(by_dep.items())
        }
        by_doc: dict[str, list[dict]] = {}
        for s in samples:
            by_doc.setdefault(Path(s["source_file"]).stem, []).append(s)
        metrics["per_document"] = {
            doc: {"n": len(group), **arm_metrics(group)}
            for doc, group in sorted(by_doc.items())
        }
    return metrics


def post_qa(
    backend_url: str, question: str, doc_id: str, model: str, messages: list[dict]
) -> dict:
    """The final SSE event of one /qa turn, or {} when the call failed."""
    payload = {
        "question": question,
        "document_ids": [doc_id],
        "scope": "single",
        "model": model,
        "messages": messages,
        "include_context": True,
    }
    try:
        resp = httpx.post(f"{backend_url}/qa", json=payload, timeout=QA_REQUEST_TIMEOUT)
        resp.raise_for_status()
    except httpx.HTTPError as exc:
        print(f"  WARNING: /qa failed: {exc}", file=sys.stderr)
        return {}
    final: dict = {}
    for line in resp.text.splitlines():
        raw = line.removeprefix("data:").strip()
        if not line.startswith("data:") or not raw:
            continue
        try:
            event = json.loads(raw)
        except json.JSONDecodeError:
            continue
        if event.get("done"):
            final = event
    return final


class Conversation:
    """Replays each prior user turn through /qa once, so a follow-up carries the
    answers the product actually gave rather than text the harness wrote."""

    def __init__(self, backend_url: str, model: str) -> None:
        self.backend_url = backend_url
        self.model = model
        self._answers: dict[tuple, str | None] = {}

    def messages_for(self, history: list[str], doc_id: str) -> list[dict] | None:
        messages: list[dict] = []
        for i, turn in enumerate(history):
            key = (doc_id, tuple(history[: i + 1]))
            if key not in self._answers:
                resp = post_qa(self.backend_url, turn, doc_id, self.model, messages)
                self._answers[key] = resp.get("answer") or None
            answer = self._answers[key]
            if answer is None:
                return None
            messages += [
                {"role": "user", "content": turn},
                {"role": "assistant", "content": answer},
            ]
        return messages


def gold_chunk_ids(
    backend_url: str, doc_id: str, rows: list[dict]
) -> dict[str, set[str]]:
    """Each row's gold chunks: the document's chunks whose text holds the row's hint.

    A citation names its chunk by id and shows only an excerpt of it, so matching
    the hint against the excerpt would miss a correct citation whose window falls
    elsewhere in the chunk.
    """
    resp = httpx.get(f"{backend_url}/documents/{doc_id}/chunks", timeout=60.0)
    resp.raise_for_status()
    chunks = [(c["id"], _norm(c.get("text") or "")) for c in resp.json()]
    return {
        row["id"]: {
            cid
            for cid, text in chunks
            if any(h in text for h in _extract_hint_norms(row))
        }
        for row in rows
    }


def cites_gold(citations: list, gold_ids: set[str]) -> bool:
    return any(isinstance(c, dict) and c.get("chunk_id") in gold_ids for c in citations)


def run_chat_arm(
    backend_url: str,
    rows: list[dict],
    doc_ids: dict,
    model: str,
    judge_model: str | None,
) -> dict:
    conversation = Conversation(backend_url, model)
    gold: dict[str, set[str]] = {}
    for src, doc_id in doc_ids.items():
        gold |= gold_chunk_ids(
            backend_url, doc_id, [r for r in rows if r["source_file"] == src]
        )
    in_context = cited = uncited = failures = 0
    pairs: list[tuple[str, str]] = []
    for i, row in enumerate(rows, 1):
        doc_id = doc_ids[row["source_file"]]
        messages = conversation.messages_for(row["history"], doc_id)
        resp = (
            post_qa(backend_url, row["question"], doc_id, model, messages)
            if messages
            else {}
        )
        chunks = resp.get("context_chunks")
        if not resp or chunks is None:
            failures += 1
            print(f"  [{i}/{len(rows)}] FAILED   {row['id']}")
            continue
        hints = _extract_hint_norms(row)
        hit = any(h in _norm(c) for c in chunks for h in hints)
        citations = resp.get("citations") or []
        gold_hit = cites_gold(citations, gold[row["id"]])
        in_context += hit
        cited += gold_hit
        uncited += not citations
        pairs += pair_answer_with_citations(resp.get("answer") or "", citations)
        print(
            f"  [{i}/{len(rows)}] {'hit ' if hit else 'miss'} "
            f"{'cited' if gold_hit else '-    '} {row['id']}"
        )
    support = (
        compute_citation_support_rate(
            pairs, judge=lambda claim, chunk: judge_citation(claim, chunk, judge_model)
        )
        if judge_model and not failures
        else None
    )
    return {
        "gold_in_context": None if failures else in_context / len(rows),
        "gold_cited": None if failures else cited / len(rows),
        "uncited_answers": uncited,
        "citation_support_rate": support,
        "judge_model": judge_model,
        "failures": failures,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Follow-up retrieval eval (#322).")
    ap.add_argument("--backend-url", default="http://localhost:7820")
    ap.add_argument(
        "--no-rerank", action="store_true", help="search arms without the cross-encoder"
    )
    ap.add_argument(
        "--chat", action="store_true", help="also replay conversations through /qa"
    )
    ap.add_argument(
        "--model", default=None, help="answering model for --chat; required with it"
    )
    ap.add_argument(
        "--judge-model",
        default=None,
        help="with --chat, judge whether each shown citation supports the answer",
    )
    args = ap.parse_args()
    if args.chat and not args.model:
        # An unpinned /qa outside the app resolves to the router default, not the
        # model chosen in Settings, so the arm would measure a model nobody uses.
        sys.exit("--chat needs --model")
    if args.judge_model and not args.chat:
        sys.exit("--judge-model scores the chat arm's citations; it needs --chat")

    require_backend(args.backend_url)
    backend_url = resolve_backend_base(args.backend_url)
    rows = load_golden(DATASET)
    manifest = load_manifest()
    doc_ids = {
        src: ensure_ingested(backend_url, src, manifest)
        for src in {r["source_file"] for r in rows}
    }
    missing = [src for src, doc_id in doc_ids.items() if not doc_id]
    if missing:
        sys.exit(f"not ingested: {missing}")

    rerank = not args.no_rerank
    metrics: dict = {"arms": {}}
    for arm in SEARCH_ARMS:
        contexts, failed = [], []
        for row in rows:
            try:
                ctx = search_chunks(
                    backend_url,
                    query_for(row, arm),
                    doc_ids[row["source_file"]],
                    rerank=rerank,
                )
                contexts.append(ctx)
                failed.append(False)
            except SearchFailedError as exc:
                print(f"  WARNING: {row['id']} {arm}: {exc}", file=sys.stderr)
                contexts.append([])
                failed.append(True)
        metrics["arms"][arm] = score_arm(rows, contexts, failed)
    if args.chat:
        metrics["arms"]["chat"] = run_chat_arm(
            backend_url, rows, doc_ids, args.model, args.judge_model
        )

    raw, ceiling = (
        metrics["arms"]["raw"]["hit_rate_5"],
        metrics["arms"]["standalone"]["hit_rate_5"],
    )
    metrics["headroom_hr5"] = None if raw is None or ceiling is None else ceiling - raw
    raw_docs = metrics["arms"]["raw"].get("per_document", {})
    std_docs = metrics["arms"]["standalone"].get("per_document", {})
    metrics["headroom_hr5_per_document"] = {
        doc: std_docs[doc]["hit_rate_5"] - raw_docs[doc]["hit_rate_5"]
        for doc in sorted(raw_docs.keys() & std_docs.keys())
    }

    print("\n" + "=" * 64)
    print(f"  Follow-up eval -- {len(rows)} rows, rerank={'on' if rerank else 'off'}")
    for arm, m in metrics["arms"].items():
        if arm == "chat":
            print(
                f"  {arm:11} gold_in_context {m['gold_in_context']}  gold_cited {m['gold_cited']}"
                f"  uncited {m['uncited_answers']}  failures {m['failures']}"
            )
            if m["judge_model"]:
                print(
                    f"  {'':11} citation_support_rate {m['citation_support_rate']}"
                    f"  (judge {m['judge_model']})"
                )
            continue
        print(
            f"  {arm:11} HR@5 {m['hit_rate_5']}  MRR {m['mrr']}  failures {m['search_failures']}"
        )
        for doc, d in (m.get("per_document") or {}).items():
            print(
                f"      {doc:28} n={d['n']:2}  HR@5 {d['hit_rate_5']:.4f}"
                f"  MRR {d['mrr']:.4f}"
            )
        for dep, d in (m.get("per_dependency") or {}).items():
            print(f"      {dep:20} n={d['n']:2}  HR@5 {d['hit_rate_5']:.4f}")
    print(f"  headroom (standalone - raw HR@5) {metrics['headroom_hr5']}")
    for doc, gap in metrics["headroom_hr5_per_document"].items():
        print(f"      {doc:28} {gap:+.4f}")
    print("=" * 64)

    failures = sum(
        m.get("search_failures") or m.get("failures") or 0
        for m in metrics["arms"].values()
    )
    append_history(
        DATASET,
        args.model or "retrieval-only",
        metrics,
        passed=failures == 0,
        eval_kind="followup",
        environment=capture_environment(
            backend_url,
            dataset=DATASET,
            rerank=rerank,
            chat=args.chat,
            model=args.model,
        ),
    )
    if failures:
        sys.exit(f"FAIL: {failures} call(s) failed; the arms they touch are uncomputed")


if __name__ == "__main__":
    main()
