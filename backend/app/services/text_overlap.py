"""How much of a generated statement is copied from the passage it cites.

Imports nothing beyond the standard library, deliberately: the eval harness runs in
its own environment and imports this rule so that what the Brief refuses and what
the eval reports cannot drift apart. Importing it through `brief_service` pulled in
`llm` and `telemetry`, whose tracing dependency the eval environment does not carry,
and two eval runs lost every judged verdict to that import at the last step.
"""

from __future__ import annotations

import re

# A point this much of which is one unbroken run of its quote's words is the quote
# again, shown twice, and passes any support check by construction. Measured over 64
# points on 13 documents: 19 were at or above this and 18 of them were judged
# supported, against 22 of 45 below it. Bracketed by real points: "Thus did he speak.
# Every one approved his saying..." copies 1.00 of itself from its quote; "The Time
# Traveller was expounding a recondite matter to us..." restates at 0.47.
NEAR_COPY_SHARE = 0.8

_WORD_RE = re.compile(r"[a-z0-9']+")


def copied_share(claim: str, excerpt: str) -> float:
    """The longest unbroken run of the claim's words found in the excerpt, over the
    claim's length."""
    c = _WORD_RE.findall(claim.lower())
    e = _WORD_RE.findall(excerpt.lower())
    best = 0
    for i in range(len(c)):
        for j in range(len(e)):
            k = 0
            while i + k < len(c) and j + k < len(e) and c[i + k] == e[j + k]:
                k += 1
            best = max(best, k)
    return best / len(c) if c else 0.0
