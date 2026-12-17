"""Delayed retention with a study feature on against off (#627).

Routes: GET /study/retention/check, GET /study/retention/{feature}
"""

from __future__ import annotations

from dataclasses import asdict

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.schemas.retention import RetentionCheck, RetentionComparison
from app.services import retention

router = APIRouter(prefix="/study/retention", tags=["study"])


@router.get("/check", response_model=RetentionCheck)
async def retention_check(session: AsyncSession = Depends(get_db)) -> RetentionCheck:
    """Whether the comparison finds differences where none can exist (an A/A check)."""
    return RetentionCheck.model_validate(asdict(await retention.aa_report(session)))


@router.get("/{feature}", response_model=RetentionComparison)
async def retention_comparison(
    feature: str, session: AsyncSession = Depends(get_db)
) -> RetentionComparison:
    return RetentionComparison.model_validate(
        asdict(await retention.retention_report(session, feature))
    )
