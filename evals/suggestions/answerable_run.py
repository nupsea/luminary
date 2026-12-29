"""#66's measure: how many suggested questions Ask answers "not in the text". Local only.

    python evals/suggestions/answerable_run.py --base http://127.0.0.1:7831 \
        --docs docs.txt --run 1 --out rows.jsonl

For each document id in --docs: GET /chat/suggestions, then each question shown is asked
through POST /qa scoped to that document, as a click on the chip asks it. A row per question
records the answer, whether the question was a template (the API gives a template no id), and
whether it reads as unanswered: the stream's not_found, an error, or PR #288's phrase saying the
text does not say, a candidate signal that a hand-read confirms. The phrase is looked for only
in the grounded answer: #689's general-knowledge block follows an answer the text gave, and its
label alone flagged 27 answered questions in run 1.

Point --base at a server on a copy of a library: suggestions and answers are written to its
history.
"""

from __future__ import annotations

import argparse
import json
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path

# PR #288's phrase flag.
UNANSWERED = re.compile(
    r"does(?: not|n't) (?:mention|say|provide|specify|state|describe|discuss|contain)"
    r"|(?:is )?not (?:mentioned|stated|specified|described|covered|discussed|provided)"
    r"|no (?:information|mention|details?) (?:about|on|of|regarding)"
    r"|NOT_FOUND_IN_CONTENT",
    re.I,
)
# app.services.general_knowledge.GENERAL_KNOWLEDGE_LABEL: what follows it is not the text's answer.
GENERAL_KNOWLEDGE_LABEL = "This is not covered in your documents, but:"


def _get(base: str, path: str, timeout: float) -> dict:
    with urllib.request.urlopen(f"{base}{path}", timeout=timeout) as resp:  # noqa: S310 - main() checks http
        return json.load(resp)


def ask(base: str, question: str, doc_id: str, timeout: float) -> dict:
    body = {"question": question, "document_ids": [doc_id], "scope": "single"}
    req = urllib.request.Request(  # noqa: S310 - main() checks the scheme is http
        f"{base}/qa",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    tokens: list[str] = []
    final: dict = {}
    started = time.monotonic()
    with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310
        for raw in resp:
            line = raw.decode().strip()
            if not line.startswith("data: "):
                continue
            payload = json.loads(line[len("data: ") :])
            if "token" in payload:
                tokens.append(str(payload["token"]))
            if payload.get("done"):
                final = payload
    answer = "".join(tokens)
    return {
        "answer": answer,
        "not_found": bool(final.get("not_found")),
        "error": final.get("error"),
        "confidence": (final.get("receipt") or {}).get("confidence")
        or final.get("confidence"),
        "flag_phrase": bool(
            UNANSWERED.search(answer.split(GENERAL_KNOWLEDGE_LABEL)[0])
        ),
        "seconds": round(time.monotonic() - started, 1),
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--base", required=True)
    ap.add_argument("--docs", type=Path, required=True, help="one document id per line")
    ap.add_argument("--run", required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--per-doc", type=int, default=4)
    ap.add_argument("--timeout", type=float, default=900)
    args = ap.parse_args()
    if not args.base.startswith(("http://", "https://")):
        ap.error("--base must be an http(s) URL")
    done = set()
    if (
        args.out.exists()
    ):  # resumable: a document already in --out for this run is skipped
        for line in args.out.read_text().splitlines():
            row = json.loads(line)
            if row["run"] == args.run:
                done.add(row["doc"])
    for doc_id in [d.strip() for d in args.docs.read_text().splitlines() if d.strip()]:
        if doc_id in done:
            continue
        query = urllib.parse.urlencode({"document_id": doc_id})
        try:
            shown = _get(args.base, f"/chat/suggestions?{query}", args.timeout)[
                "suggestions"
            ]
        except Exception as exc:  # noqa: BLE001 - a row says what failed
            shown, failure = [], str(exc)
        else:
            failure = None
        rows = []
        if not shown:
            rows.append(
                {"run": args.run, "doc": doc_id, "question": None, "error": failure}
            )
        for item in shown[: args.per_doc]:
            try:
                result = ask(args.base, item["text"], doc_id, args.timeout)
            except Exception as exc:  # noqa: BLE001
                result = {"error": str(exc)}
            rows.append(
                {
                    "run": args.run,
                    "doc": doc_id,
                    "question": item["text"],
                    "template": not item.get("id"),
                    **result,
                }
            )
        with args.out.open("a") as out:
            for row in rows:
                out.write(json.dumps(row) + "\n")
        flagged = sum(1 for r in rows if r.get("not_found") or r.get("flag_phrase"))
        print(
            f"run {args.run} {doc_id[:8]}: {len(shown)} shown, {flagged} unanswered",
            flush=True,
        )


if __name__ == "__main__":
    main()
