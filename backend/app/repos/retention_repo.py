"""The review history delayed retention is read from, and the stored arm of each section (#627)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import func, or_, select
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    ChunkModel,
    FlashcardModel,
    ReviewEventModel,
    SectionModel,
    StudyArmModel,
    StudySessionModel,
)

# A quiz miss writes `again` with a review row (I-84): recognition, never a recall of the card.
_NOT_RECALL_MODES = ("quiz",)


@dataclass(frozen=True)
class CardReview:
    card_id: str
    section_id: str
    reviewed_at: datetime
    rating: str


@dataclass(frozen=True)
class SectionArm:
    section_id: str
    unit_id: str
    arm: str
    assigned_at: datetime


class RetentionRepo:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def recall_reviews(self) -> list[CardReview]:
        """Every review asking the learner to recall a card filed under a section, oldest first."""
        result = await self.session.execute(
            select(
                ReviewEventModel.flashcard_id,
                ChunkModel.section_id,
                ReviewEventModel.reviewed_at,
                ReviewEventModel.rating,
            )
            .join(FlashcardModel, FlashcardModel.id == ReviewEventModel.flashcard_id)
            .join(ChunkModel, ChunkModel.id == FlashcardModel.chunk_id)
            .outerjoin(StudySessionModel, StudySessionModel.id == ReviewEventModel.session_id)
            .where(
                ChunkModel.section_id.is_not(None),
                or_(
                    StudySessionModel.mode.is_(None),
                    StudySessionModel.mode.not_in(_NOT_RECALL_MODES),
                ),
            )
            .order_by(ReviewEventModel.reviewed_at, ReviewEventModel.id)
        )
        return [CardReview(*row) for row in result.all()]

    async def arms(self, feature: str) -> list[SectionArm]:
        result = await self.session.execute(
            select(
                StudyArmModel.section_id,
                StudyArmModel.unit_id,
                StudyArmModel.arm,
                StudyArmModel.assigned_at,
            ).where(StudyArmModel.feature == feature)
        )
        return [SectionArm(*row) for row in result.all()]

    async def section_document(self, section_id: str) -> str | None:
        result = await self.session.execute(
            select(SectionModel.document_id).where(SectionModel.id == section_id)
        )
        return result.scalar_one_or_none()

    async def unit_arm(self, feature: str, unit_id: str) -> str | None:
        result = await self.session.execute(
            select(StudyArmModel.arm)
            .where(StudyArmModel.feature == feature, StudyArmModel.unit_id == unit_id)
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def section_arms(self, feature: str, section_ids: list[str]) -> list[str]:
        """The arms already stored for any of *section_ids*, one per section that has one."""
        if not section_ids:
            return []
        result = await self.session.execute(
            select(StudyArmModel.arm).where(
                StudyArmModel.feature == feature, StudyArmModel.section_id.in_(section_ids)
            )
        )
        return list(result.scalars().all())

    async def store_arm(
        self,
        feature: str,
        document_id: str,
        unit_id: str,
        section_ids: list[str],
        arm: str,
        at: datetime,
    ) -> None:
        """One row per section; a section that already has an arm keeps it."""
        await self.session.execute(
            insert(StudyArmModel)
            .values(
                [
                    {
                        "feature": feature,
                        "section_id": section_id,
                        "unit_id": unit_id,
                        "document_id": document_id,
                        "arm": arm,
                        "assigned_at": at,
                    }
                    for section_id in section_ids
                ]
            )
            .on_conflict_do_nothing(index_elements=["feature", "section_id"])
        )

    async def count_off(
        self, feature: str, document_id: str, section_ids: list[str] | None
    ) -> int:
        """Sections of the document drawn off for *feature*, among *section_ids* (None: all)."""
        stmt = select(func.count()).where(
            StudyArmModel.feature == feature,
            StudyArmModel.document_id == document_id,
            StudyArmModel.arm == "off",
        )
        if section_ids is not None:
            stmt = stmt.where(StudyArmModel.section_id.in_(section_ids))
        return int((await self.session.execute(stmt)).scalar_one())
