"""Reads and writes over a document's sections that no other store needs."""

from __future__ import annotations

from collections.abc import Collection

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import SectionModel


class SectionRepo:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def bodies(self, document_id: str) -> list[tuple[str, str]]:
        """(section id, reading text) of every section of the document."""
        rows = await self.session.execute(
            select(SectionModel.id, func.coalesce(SectionModel.body, "")).where(
                SectionModel.document_id == document_id
            )
        )
        return [(sid, body) for sid, body in rows.all()]

    async def set_book_index(self, document_id: str, section_ids: Collection[str]) -> None:
        """Flag exactly these of the document's sections as its back-of-book index (#442)."""
        flagged = SectionModel.id.in_(list(section_ids)) if section_ids else False
        await self.session.execute(
            update(SectionModel)
            .where(SectionModel.document_id == document_id)
            .values(is_book_index=flagged)
        )
