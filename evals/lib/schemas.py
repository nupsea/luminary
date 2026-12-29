"""Pydantic schemas for golden datasets across eval kinds.

GoldenEntry is the base; family subclasses add eval-kind-specific required fields.
"""

from pydantic import BaseModel, Field, field_validator, model_validator


class GradedHint(BaseModel):
    """One distinct relevant passage: hint alternates + a relevance grade.

    Grades are small positive ints (convention: 2 = the passage the answer was
    authored from, 1 = another passage that also states the answer). nDCG@10
    normalises per-question, so the scale only needs to be ordinal.
    """

    hint: list[str] = Field(min_length=1)
    grade: int = Field(default=1, ge=1, le=3)

    @field_validator("hint", mode="before")
    @classmethod
    def _coerce_hint(cls, v: object) -> list[str]:
        if isinstance(v, str):
            if not v.strip():
                raise ValueError("hint must not be blank")
            return [v]
        if isinstance(v, list):
            for item in v:
                if not isinstance(item, str) or not item.strip():
                    raise ValueError("hint list elements must be non-blank str")
            return v
        raise ValueError(f"hint must be str or list[str], got {type(v).__name__}")


class GoldenEntry(BaseModel):
    """Base golden entry shared across all eval kinds."""

    question: str
    ground_truth_answer: str = ""
    source_file: str | None = None
    document_id: str | None = None

    model_config = {"extra": "allow"}


class RetrievalGoldenEntry(GoldenEntry):
    """Retrieval golden -- context_hint accepts str or list[str] (S226).

    ``relevance`` (optional) lists distinct graded passages for nDCG@10;
    ``context_hint`` stays the single-passage field HR@5/MRR match against.
    """

    context_hint: list[str] = []
    relevance: list[GradedHint] = []

    @field_validator("context_hint", mode="before")
    @classmethod
    def _coerce_hint(cls, v: object) -> list[str]:
        if v is None:
            return []
        if isinstance(v, str):
            return [v] if v.strip() else []
        if isinstance(v, list):
            if len(v) == 0:
                raise ValueError("context_hint list must not be empty")
            for item in v:
                if not isinstance(item, str):
                    raise ValueError(
                        f"context_hint list elements must be str, got {type(item).__name__}"
                    )
            return v
        raise ValueError(f"context_hint must be str or list[str], got {type(v).__name__}")


class SummaryGoldenEntry(GoldenEntry):
    """Summary golden -- expected themes/facts and target length per mode."""

    mode: str = "executive"
    expected_themes: list[str]
    expected_facts: list[str] = []
    target_length_chars: int = 0


class FlashcardGoldenEntry(GoldenEntry):
    """Flashcard golden -- chunk reference and expected facts."""

    chunk_id_or_text: str
    expected_card_count: int = 1
    expected_facts: list[str] = []


class FigureGoldenEntry(BaseModel):
    """Figure-reading golden (#124) -- a figure and the terms its caption must carry.

    Not a GoldenEntry: nothing is asked. ``labels`` and ``concepts`` are term
    groups, each a list of alternatives any one of which counts.
    """

    id: str
    file: str
    types: list[str] = Field(min_length=1)
    source: str
    labels: list[list[str]]
    concepts: list[list[str]] = []
    control: bool = False

    model_config = {"extra": "forbid"}

    @field_validator("labels", "concepts")
    @classmethod
    def _no_blank_terms(cls, groups: list[list[str]]) -> list[list[str]]:
        if any(not group or any(not term.strip() for term in group) for group in groups):
            raise ValueError("a term group needs at least one non-blank term")
        return groups

    @model_validator(mode="after")
    def _figures_print_terms(self) -> "FigureGoldenEntry":
        if not self.control and not self.labels:
            raise ValueError("a figure with no printed terms cannot measure reading")
        return self


class IntentGoldenEntry(GoldenEntry):
    """Intent / chat-graph routing golden -- expected route label."""

    expected_route: str
