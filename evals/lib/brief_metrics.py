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


def copying(pairs: list[tuple[str, str]]) -> dict[str, float | None]:
    """How much of the support rate could be copying. Reported beside `support`
    because a Brief of pasted quotes scores well and says nothing.

    The rule is the product's own (`text_overlap.copied_share`, which `brief_service`
    uses to leave such points out), so `near_copy_rate` above zero means that refusal
    stopped working. `text_overlap` imports nothing heavy; `brief_service` does.
    """
    from app.services.text_overlap import NEAR_COPY_SHARE, copied_share  # noqa: PLC0415

    shares = sorted(copied_share(claim, passage) for claim, passage in pairs)
    if not shares:
        return {"copied_share_median": None, "near_copy_rate": None}
    return {
        "copied_share_median": shares[len(shares) // 2],
        "near_copy_rate": sum(s >= NEAR_COPY_SHARE for s in shares) / len(shares),
    }


def resolution_rate(briefs: list[dict]) -> float | None:
    """Claims that named a real passage over claims proposed, pooled across documents.

    Not kept over proposed: the service also leaves out a point that only repeats
    its quote, and that point did name a passage.
    """
    proposed = sum(int(b.get("claims_proposed") or 0) for b in briefs)
    unresolved = sum(int(b.get("claims_unresolved") or 0) for b in briefs)
    return (proposed - unresolved) / proposed if proposed else None
