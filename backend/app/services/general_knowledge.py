"""General knowledge in an answer: labelled, kept apart, never cited (#443).

The prompt that allows it has the model begin that part with GENERAL_KNOWLEDGE_LABEL.
Everything from the label on is the model's own knowledge, so it is split off the
answer: it is shown apart from the passages' citations, carries none of them, and an
answer that is all general knowledge does not read as grounded. A question Luminary
suggested is answered from the documents alone (#66), so there the part is dropped.
"""

import re
from dataclasses import dataclass
from typing import Literal

GENERAL_KNOWLEDGE_LABEL = "This is not covered in your documents, but:"

# The label as models write it: bold or quoted, the comma or colon dropped, any case.
_LABEL = re.compile(
    r"[*_\"'\u201c]*\s*This is not covered in (?:your|the) documents,?\s*but\s*:?[*_\"'\u201d]*",
    re.IGNORECASE,
)
_RANK = {"low": 0, "medium": 1, "high": 2}
_MARKER = re.compile(r"\[(S\d+)\]")

Outside = Literal["all", "part"]


@dataclass(frozen=True)
class SplitAnswer:
    documents: str
    general: str  # the labelled part with the label taken off; "" when there is none

    @property
    def outside(self) -> Outside | None:
        if not self.general:
            return None
        return "part" if self.documents else "all"


def split_general_knowledge(answer: str) -> SplitAnswer:
    """The answer from the documents, and the labelled part that follows it."""
    match = _LABEL.search(answer)
    if match is None:
        return SplitAnswer(answer.strip(), "")
    general = answer[match.end() :].strip()
    return SplitAnswer(answer[: match.start()].strip(), general)


def capped_confidence(confidence: str, outside: Outside | None) -> str:
    """No confidence reads as grounded over text that is not from the documents."""
    if outside == "all":
        return "low"
    if outside == "part" and _RANK.get(confidence, 0) > _RANK["medium"]:
        return "medium"
    return confidence


def citations_for_documents(citations: list[dict], split: SplitAnswer) -> list[dict]:
    """The citations the documents part may keep: none named only in the labelled part."""
    if split.outside == "all":
        return []
    in_general = set(_MARKER.findall(split.general)) - set(_MARKER.findall(split.documents))
    return [c for c in citations if c.get("source") not in in_general]


def without_markers(text: str) -> str:
    """The labelled part shows no passage markers: it cites nothing."""
    return re.sub(r"[ \t]*\[S\d+\]", "", text)
