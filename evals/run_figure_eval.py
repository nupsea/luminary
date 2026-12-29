"""How well a vision model reads figures, scored on the terms its caption must carry (#124).

    uv run --project backend python evals/run_figure_eval.py \
        --models ollama/qwen3.5:4b ollama/qwen2.5vl:7b ollama/gemma3:4b --runs 2

Each figure in evals/golden/figures.jsonl is sent with the product's own prompt, resize and
context window, and the reply is parsed and stored the product's way, labels folded in
(app.services.image_enricher). The stored caption is what image search indexes, so that is
what is scored, structurally rather than by a judge:

- label recall: of the term groups printed in the figure, the share the caption holds;
- concept recall: of the terms a searcher would type for it, printed or not, the share held;
- type accuracy: whether image_type is one the golden accepts.

The figure goes alone, with no document context, so a term can only come from reading it.

Two controls run beside every score, because a metric that cannot fail certifies anything:
the blank page's caption scored against every figure's terms, and each caption scored against
another figure's. Both must sit far below the real score. Report-only: no floor until two runs
per model give a distribution.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path

import httpx

REPO_ROOT = Path(__file__).resolve().parent.parent
for _path in (REPO_ROOT, REPO_ROOT / "backend"):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

from app.model_registry import context_window_for  # noqa: E402
from app.services.image_enricher import (  # noqa: E402
    figure_png_b64,
    merge_labels,
    parse_vision_reply,
    vision_messages,
)

GOLDEN = REPO_ROOT / "evals" / "golden" / "figures.jsonl"
TIMEOUT_S = 300


def normalize(text: str) -> str:
    """Lower case, every run of non-alphanumerics one space: `Add & norm` is `add norm`."""
    return " ".join(re.sub(r"[\W_]+", " ", text.casefold()).split())


def holds(caption: str, alternatives: Sequence[str]) -> bool:
    """Whether the caption holds any alternative as whole words, a plural allowed."""
    text = f" {normalize(caption)} "
    for term in alternatives:
        words = normalize(term)
        if words and re.search(
            rf"(?<![a-z0-9]){re.escape(words)}(?:e?s)?(?![a-z0-9])", text
        ):
            return True
    return False


def recall(caption: str, groups: Sequence[Sequence[str]]) -> float | None:
    """The share of term groups the caption holds; None when there are none to hold."""
    if not groups:
        return None
    return sum(1 for g in groups if holds(caption, g)) / len(groups)


def mean(values: Sequence[float | None]) -> float | None:
    present = [v for v in values if v is not None]
    return sum(present) / len(present) if present else None


def score(rows: list[dict], captions: dict[str, dict]) -> dict:
    """One model's run: the three scores, and the two controls beside them."""
    figures = [r for r in rows if not r.get("control")]
    read = [
        r for r in figures if r["id"] in captions and not captions[r["id"]].get("error")
    ]
    blank = next((captions.get(r["id"]) for r in rows if r.get("control")), None)
    blank_caption = (blank or {}).get("caption", "")
    # Each caption against the next figure's terms: a fixed derangement.
    swapped = [
        recall(captions[a["id"]]["caption"], b["labels"] + b["concepts"])
        for a, b in zip(read, read[1:] + read[:1], strict=True)
    ]
    return {
        "figures": len(figures),
        "read": len(read),
        "label_recall": mean(
            [recall(captions[r["id"]]["caption"], r["labels"]) for r in read]
        ),
        "concept_recall": mean(
            [recall(captions[r["id"]]["caption"], r["concepts"]) for r in read]
        ),
        "type_accuracy": mean(
            [float(captions[r["id"]].get("image_type") in r["types"]) for r in read]
        ),
        "seconds_per_figure": mean([captions[r["id"]]["seconds"] for r in read]),
        "control_blank": mean(
            [recall(blank_caption, r["labels"] + r["concepts"]) for r in read]
        ),
        "control_swapped": mean(swapped),
    }


class Ollama:
    def __init__(self, url: str) -> None:
        self.url = url.rstrip("/")
        self.client = httpx.Client(timeout=TIMEOUT_S)

    def describe(self, name: str) -> dict:
        shown = self.client.post(f"{self.url}/api/show", json={"model": name}).json()
        tags = self.client.get(f"{self.url}/api/tags").json()["models"]
        digest = next((m["digest"] for m in tags if m["name"] == name), None)
        return {
            "digest": digest,
            "capabilities": shown.get("capabilities", []),
            "parameters": shown.get("details", {}).get("parameter_size"),
            "quantization": shown.get("details", {}).get("quantization_level"),
        }

    def resident_gb(self, name: str) -> float | None:
        """What the loaded model holds, as Ollama reports it, right after it read."""
        loaded = self.client.get(f"{self.url}/api/ps").json().get("models", [])
        size = next((m.get("size") for m in loaded if m["name"] == name), None)
        return round(size / 1e9, 2) if size else None

    def read(self, model: str, figure: Path, thinks: bool) -> dict:
        """One figure through the product's request, the product's way: no thinking, temp 0."""
        (message,) = vision_messages(figure_png_b64(figure))
        text = next(p["text"] for p in message["content"] if p["type"] == "text")
        url = next(
            p["image_url"]["url"]
            for p in message["content"]
            if p["type"] == "image_url"
        )
        body: dict = {
            "model": model.removeprefix("ollama/"),
            "messages": [
                {"role": "user", "content": text, "images": [url.split(",", 1)[1]]}
            ],
            "stream": False,
            "options": {"temperature": 0, "num_ctx": context_window_for(model)},
        }
        if thinks:
            body["think"] = False
        started = time.monotonic()
        try:
            reply = self.client.post(f"{self.url}/api/chat", json=body)
            reply.raise_for_status()
        except httpx.HTTPError as exc:
            return {"error": str(exc), "seconds": time.monotonic() - started}
        raw = reply.json()["message"]["content"].strip()
        parsed = parse_vision_reply(raw)
        return {
            "seconds": round(time.monotonic() - started, 1),
            "image_type": parsed.get("image_type"),
            "caption": merge_labels(parsed),
            "raw": raw,
        }


def _fmt(value: float | None) -> str:
    return "  -  " if value is None else f"{value:.3f}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--models", nargs="+", required=True, help="ollama/<name> each")
    parser.add_argument("--runs", type=int, default=2)
    parser.add_argument("--ollama-url", default="http://127.0.0.1:11434")
    parser.add_argument(
        "--out", type=Path, help="write every caption and score as JSON"
    )
    args = parser.parse_args()

    rows = [
        json.loads(line)
        for line in GOLDEN.read_text(encoding="utf-8").splitlines()
        if line
    ]
    ollama = Ollama(args.ollama_url)
    report: dict = {
        "at": datetime.now(UTC).isoformat(),
        "golden": GOLDEN.name,
        "models": {},
    }
    print(
        "model                 run  labels concepts  type   s/fig  blank swapped",
        flush=True,
    )
    for model in args.models:
        about = ollama.describe(model.removeprefix("ollama/"))
        if "vision" not in about["capabilities"]:
            sys.exit(
                f"{model} does not read images (capabilities: {about['capabilities']})"
            )
        runs = []
        for run in range(1, args.runs + 1):
            captions = {
                r["id"]: ollama.read(
                    model,
                    GOLDEN.parent / r["file"],
                    "thinking" in about["capabilities"],
                )
                for r in rows
            }
            scores = score(rows, captions)
            runs.append({"run": run, "scores": scores, "captions": captions})
            failed = scores["figures"] - scores["read"]
            print(
                f"{model:21} {run:>3}  {_fmt(scores['label_recall'])}  "
                f"{_fmt(scores['concept_recall'])}  {_fmt(scores['type_accuracy'])} "
                f"{scores['seconds_per_figure'] or 0:6.1f}  {_fmt(scores['control_blank'])} "
                f"{_fmt(scores['control_swapped'])}"
                + (f"  ({failed} failed)" if failed else ""),
                flush=True,
            )
        about["resident_gb"] = ollama.resident_gb(model.removeprefix("ollama/"))
        print(f"{model:21} resident {about['resident_gb']} GB", flush=True)
        report["models"][model] = {**about, "runs": runs}
    if args.out:
        args.out.write_text(json.dumps(report, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()
