"""Delayed retention with a study feature on against off (#627)."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel


class ArmRetention(BaseModel):
    arm: Literal["on", "off"]
    cards: int
    recalled: int
    # None below the per-arm floor: a rate from a handful of cards is not reported.
    rate: float | None
    low: float | None
    high: float | None


class RetentionComparison(BaseModel):
    feature: str
    on: ArmRetention
    off: ArmRetention
    difference: float | None
    low: float | None
    high: float | None
    verdict: Literal["not_enough_data", "no_difference", "on_better", "off_better"]
    basis: str


class SectionArmResponse(BaseModel):
    arm: Literal["on", "off"]


class RetentionCheck(BaseModel):
    """Random splits of the library with nothing applied, and how many read a difference."""

    splits: int
    # Splits with enough data in both arms; reading_a_difference counts among these only.
    compared: int
    reading_a_difference: int
    expected: int
    example: RetentionComparison
