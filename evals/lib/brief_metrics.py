"""Does a Brief claim follow from the passage it names?

Resolution -- the claim's excerpt is a verbatim slice of a chunk of its own
document -- holds by construction (`brief_service`), so a rate computed on it can
only fall when a marker names nothing. Whether the passage says what the claim
says is semantic, and it is what a reader relies on. Measured on the first live
Briefs: 10 of 10 claims resolved, and two of them asserted something their
excerpt does not ("query tables"; a transcript's "works with PowerK" read as
DuckDB's format working with other tools).

The definition is the flashcard factuality one (`flashcard_factuality._PROMPT`),
not the citation judge's: a citation chip supports "at least one claim" of an
answer, while a Brief claim is one statement, and `partial` is not a pass.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Literal

Verdict = Literal["yes", "partial", "no"]

_SYSTEM = "You check whether a claim is supported by a passage. Answer with JSON only."

_PROMPT = """Does the CLAIM follow from the PASSAGE?

yes     -- everything the claim states is stated in the passage or follows directly from it
partial -- part of the claim is supported by the passage and part is not
no      -- the claim contradicts the passage, reverses who did what, or adds facts
           the passage does not contain

Judge only against the passage. Do not use anything you know about the subject.

Return only: {{"verdict": "yes|partial|no"}}

PASSAGE:
{passage}

CLAIM:
{claim}"""


def judge_claim_support(claim: str, passage: str, judge_model: str) -> Verdict:
    """One verdict. Raises on an unusable reply rather than returning `no`: a judge
    that said nothing recognisable measured nothing, and scoring it as a failed
    claim records a judge fault as a product fault (I-32)."""
    import litellm  # noqa: PLC0415

    response = litellm.completion(
        model=judge_model,
        messages=[
            {"role": "system", "content": _SYSTEM},
            {"role": "user", "content": _PROMPT.format(passage=passage, claim=claim)},
        ],
        response_format={"type": "json_object"},
        temperature=0,
    )
    content = response.choices[0].message.content or "{}"
    verdict = str(json.loads(content).get("verdict", "")).strip().lower()
    if verdict not in {"yes", "partial", "no"}:
        raise ValueError(f"claim judge returned an unusable verdict: {verdict!r}")
    return verdict  # type: ignore[return-value]


def claim_support(
    pairs: list[tuple[str, str]],
    *,
    judge: Callable[[str, str], Verdict],
) -> dict[str, float | int | None]:
    """`support` is yes / judged. None when nothing was judged, never a default."""
    yes = judged = failures = 0
    for claim, passage in pairs:
        try:
            verdict = judge(claim, passage)
        except Exception:  # noqa: BLE001 -- counted, and surfaced by the caller
            failures += 1
            continue
        judged += 1
        yes += verdict == "yes"
    return {
        "support": yes / judged if judged else None,
        "judged": judged,
        "judge_failures": failures,
    }


def resolution_rate(briefs: list[dict]) -> float | None:
    """Claims kept over claims proposed, pooled across documents."""
    proposed = sum(int(b.get("claims_proposed") or 0) for b in briefs)
    kept = sum(len(b.get("claims") or []) for b in briefs)
    return kept / proposed if proposed else None
