"""Repository for `NoteModel`, `NoteLinkModel`, and `NoteSourceModel` reads.

Owns simple `session.execute / add / commit / delete` calls for the notes
router. Multi-step orchestration that flushes mid-transaction or fans out
to FTS / vector / graph services (e.g. `_apply_note_update`) stays in the
router because the ordering matters and the side-effects are not pure
data ops.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import NamedTuple

from fastapi import Depends
from sqlalchemy import case, delete, func, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import (
    CollectionMemberModel,
    CollectionModel,
    FlashcardModel,
    NoteLinkModel,
    NoteModel,
    NoteSourceModel,
    NoteTagIndexModel,
)
from app.repos._helpers import get_or_404
from app.repos.idempotency_repo import IdempotencyRepo


class NoteLinkWithContent(NamedTuple):
    link: NoteLinkModel
    content: str


class NoteRepo:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    # -- single-row reads --------------------------------------------------

    async def get_or_404(self, note_id: str, *, name: str = "Note") -> NoteModel:
        return await get_or_404(self.session, NoteModel, note_id, name=name)

    async def claim_revision(self, note_id: str, seen: int | None) -> bool:
        """Move the note to its next revision, if it is still at *seen* (any, when None). Not
        committed: the edit that follows commits with it or rolls it back."""
        stmt = update(NoteModel).where(NoteModel.id == note_id).values(rev=NoteModel.rev + 1)
        if seen is not None:
            stmt = stmt.where(NoteModel.rev == seen)
        result = await self.session.execute(stmt.execution_options(synchronize_session=False))
        return result.rowcount == 1

    async def find_for_dedup(
        self,
        *,
        document_id: str | None,
        section_id: str | None,
        content_hash: str,
        content: str,
        cutoff: datetime,
    ) -> NoteModel | None:
        result = await self.session.execute(
            select(NoteModel).where(
                NoteModel.document_id == document_id,
                NoteModel.section_id == section_id,
                NoteModel.content_hash == content_hash,
                # The hash is of the text a note was created with; an edited one is not a duplicate.
                NoteModel.content == content,
                NoteModel.created_at >= cutoff,
            )
        )
        return result.scalars().first()

    # -- list reads --------------------------------------------------------

    async def count_all(self) -> int:
        result = await self.session.execute(select(func.count(NoteModel.id)))
        return result.scalar_one()

    async def favorite_count(self) -> int:
        """Favorites among notes not archived."""
        result = await self.session.execute(
            select(func.count(NoteModel.id)).where(
                NoteModel.archived.is_(False), NoteModel.is_favorite.is_(True)
            )
        )
        return result.scalar_one()

    async def list_recent(self, limit: int = 8) -> list[tuple[str, str, str | None]]:
        result = await self.session.execute(
            select(NoteModel.id, NoteModel.content, NoteModel.title)
            .where(NoteModel.archived.is_(False))
            .order_by(NoteModel.updated_at.desc())
            .limit(limit)
        )
        return [(row[0], row[1], row[2]) for row in result.all()]

    async def tag_pairs(self, note_ids: Sequence[str]) -> list[tuple[str, str]]:
        """(tag, note id) from the tag index for these notes."""
        if not note_ids:
            return []
        result = await self.session.execute(
            select(NoteTagIndexModel.tag_full, NoteTagIndexModel.note_id).where(
                NoteTagIndexModel.note_id.in_(list(note_ids))
            )
        )
        return [(tag, nid) for tag, nid in result.all()]

    async def snippets(self, note_ids: Sequence[str], chars: int) -> list[tuple[str, str, int]]:
        """(id, first `chars` of content, content length), without loading whole bodies."""
        if not note_ids:
            return []
        result = await self.session.execute(
            select(
                NoteModel.id,
                func.substr(NoteModel.content, 1, chars),
                func.length(NoteModel.content),
            ).where(NoteModel.id.in_(list(note_ids)))
        )
        return [(nid, snippet or "", int(length or 0)) for nid, snippet, length in result.all()]

    async def autocomplete_content(
        self, prefix: str, limit: int = 8
    ) -> list[tuple[str, str, str | None]]:
        clean = prefix.strip()
        term = f"%{clean}%"
        result = await self.session.execute(
            select(NoteModel.id, NoteModel.content, NoteModel.title)
            .where(
                NoteModel.archived.is_(False),
                (NoteModel.content.ilike(term)) | (NoteModel.title.ilike(term)),
            )
            .order_by(
                case(
                    (NoteModel.title.ilike(f"{clean}%"), 1),
                    (NoteModel.content.ilike(f"{clean}%"), 2),
                    else_=3,
                ),
                NoteModel.updated_at.desc(),
            )
            .limit(limit)
        )
        return [(row[0], row[1], row[2]) for row in result.all()]

    # -- writes ------------------------------------------------------------

    def stage(self, note: NoteModel) -> None:
        """Stage a NoteModel for insert/update without committing.

        Use when the caller needs to perform additional session work in the
        same transaction (FTS sync, tag index sync, etc.) before commit.
        """
        self.session.add(note)

    async def commit(self) -> None:
        await self.session.commit()

    async def delete_by_id(self, note_id: str) -> None:
        # SQLite cannot ALTER ADD FK, so membership is cascaded here; orphaned
        # rows inflated every collection's note badge.
        await self.session.execute(
            delete(CollectionMemberModel).where(
                CollectionMemberModel.member_id == note_id,
                CollectionMemberModel.member_type == "note",
            )
        )
        await self.session.execute(delete(NoteModel).where(NoteModel.id == note_id))
        await IdempotencyRepo(self.session).forget_bodies_naming([note_id])
        await self.session.commit()

    # -- a deleted document's notes (caller commits) -------------------------

    async def contents_for_document(self, document_id: str) -> list[tuple[str, str]]:
        rows = await self.session.execute(
            select(NoteModel.id, NoteModel.content).where(NoteModel.document_id == document_id)
        )
        return [(r.id, r.content) for r in rows]

    async def detach_from_document(self, document_id: str) -> None:
        await self.session.execute(
            update(NoteModel)
            .where(NoteModel.document_id == document_id)
            .values(document_id=None, chunk_id=None, section_id=None)
        )

    async def delete_for_document(self, document_id: str, note_ids: Sequence[str]) -> None:
        await self.session.execute(
            delete(CollectionMemberModel).where(
                CollectionMemberModel.member_id.in_(note_ids),
                CollectionMemberModel.member_type == "note",
            )
        )
        await self.session.execute(delete(NoteModel).where(NoteModel.document_id == document_id))
        await IdempotencyRepo(self.session).forget_bodies_naming(note_ids)

    # -- collection / source membership reads ------------------------------

    async def in_collection_named(self, name: str) -> list[NoteModel]:
        """Notes in the collection with this NAME, case-insensitively.

        Matched by name rather than id because that is what the publishing
        surfaces key off: collections carry no category field, so "is this a
        blog note" is answered by belonging to a collection called "BLOG" --
        the same rule the note card's chip uses in the frontend. Name is not
        unique, so every collection sharing it contributes.
        """
        stmt = (
            select(NoteModel)
            .join(
                CollectionMemberModel,
                (CollectionMemberModel.member_id == NoteModel.id)
                & (CollectionMemberModel.member_type == "note"),
            )
            .join(CollectionModel, CollectionModel.id == CollectionMemberModel.collection_id)
            .where(func.lower(CollectionModel.name) == name.lower())
            .order_by(NoteModel.updated_at.desc())
            .distinct()
        )
        result = await self.session.execute(stmt)
        return list(result.scalars().all())

    async def listed(
        self,
        *,
        document_id: str | None,
        group: str | None,
        tag: str | None,
        collection_id: str | None,
        favorite: bool | None,
        page: int,
        page_size: int | None,
        ids: Sequence[str] = (),
    ) -> list[NoteModel]:
        """Unarchived notes, most recently updated first, under every filter given."""
        stmt = (
            select(NoteModel)
            .where(NoteModel.archived.is_(False))
            .order_by(NoteModel.updated_at.desc())
        )
        if ids:
            stmt = stmt.where(NoteModel.id.in_(ids))
        if document_id:
            # The legacy document_id column, or the note_sources pivot.
            stmt = stmt.where(
                or_(
                    NoteModel.document_id == document_id,
                    NoteModel.id.in_(
                        select(NoteSourceModel.note_id).where(
                            NoteSourceModel.document_id == document_id
                        )
                    ),
                )
            )
        if group:
            stmt = stmt.where(NoteModel.group_name == group)
        if tag:
            # Prefix match: 'science' also matches 'science/biology'.
            stmt = stmt.where(
                NoteModel.id.in_(
                    select(NoteTagIndexModel.note_id).where(
                        or_(
                            NoteTagIndexModel.tag_full == tag,
                            NoteTagIndexModel.tag_full.like(f"{tag}/%"),
                        )
                    )
                )
            )
        if collection_id:
            stmt = stmt.where(
                NoteModel.id.in_(
                    select(CollectionMemberModel.member_id).where(
                        CollectionMemberModel.collection_id == collection_id,
                        CollectionMemberModel.member_type == "note",
                    )
                )
            )
        if favorite is not None:
            stmt = stmt.where(NoteModel.is_favorite == favorite)
        if page_size is not None:
            stmt = stmt.limit(page_size).offset((page - 1) * page_size)
        return list((await self.session.execute(stmt)).scalars().all())

    async def source_document_ids_by_note(self, note_ids: Sequence[str]) -> dict[str, list[str]]:
        result = await self.session.execute(
            select(NoteSourceModel.note_id, NoteSourceModel.document_id).where(
                NoteSourceModel.note_id.in_(note_ids)
            )
        )
        out: dict[str, list[str]] = {}
        for note_id, document_id in result.all():
            out.setdefault(note_id, []).append(document_id)
        return out

    async def group_counts(self) -> list[tuple[str, int]]:
        result = await self.session.execute(
            select(NoteModel.group_name, func.count(NoteModel.id))
            .where(NoteModel.group_name.isnot(None))
            .group_by(NoteModel.group_name)
            .order_by(NoteModel.group_name)
        )
        return [(g, n) for g, n in result.all()]

    async def tag_counts(self) -> list[tuple[str, int]]:
        """(tag, notes) from each note's own tag array, archived notes included."""
        result = await self.session.execute(
            text(
                "SELECT j.value, COUNT(*) as cnt "
                "FROM notes, json_each(notes.tags) AS j "
                "GROUP BY j.value "
                "ORDER BY j.value"
            )
        )
        return [(t, n) for t, n in result.all()]

    async def count_unarchived(self) -> int:
        result = await self.session.execute(
            select(func.count()).select_from(NoteModel).where(NoteModel.archived.is_(False))
        )
        return result.scalar_one()

    @staticmethod
    def _needing_description(query, *, force: bool):
        """Unarchived notes of 40+ characters; with `force` False, only those with none yet."""
        query = query.where(func.length(NoteModel.content) >= 40).where(
            NoteModel.archived.is_(False)
        )
        return query if force else query.where(NoteModel.description.is_(None))

    async def count_needing_description(self, *, force: bool) -> int:
        query = self._needing_description(select(func.count()).select_from(NoteModel), force=force)
        return (await self.session.execute(query)).scalar_one()

    async def needing_description(self, *, force: bool, limit: int) -> list[tuple[str, str]]:
        """(id, content) of the notes `count_needing_description` counts."""
        query = self._needing_description(
            select(NoteModel.id, NoteModel.content), force=force
        ).limit(limit)
        return [(i, c) for i, c in (await self.session.execute(query)).all()]

    async def find(self, note_id: str) -> NoteModel | None:
        return await self.session.get(NoteModel, note_id)

    async def fts_matches(self, fts_query: str, k: int) -> list:  # noqa: ANN401 -- Rows
        """(note id, content, document id, bm25 score, tags JSON, group) best first."""
        rows = await self.session.execute(
            text(
                "SELECT nf.note_id, nf.content, nf.document_id, bm25(notes_fts) AS score, "
                "       n.tags, n.group_name "
                "FROM notes_fts AS nf "
                "JOIN notes AS n ON nf.note_id = n.id "
                "WHERE notes_fts MATCH :query "
                "ORDER BY score LIMIT :k"
            ),
            {"query": fts_query, "k": k},
        )
        return list(rows.fetchall())

    async def search_fields(self, note_ids: Sequence[str]) -> dict[str, tuple]:
        """{id: (id, content, tags, group, document id)} for the notes that still exist."""
        result = await self.session.execute(
            select(
                NoteModel.id,
                NoteModel.content,
                NoteModel.tags,
                NoteModel.group_name,
                NoteModel.document_id,
            ).where(NoteModel.id.in_(list(note_ids)))
        )
        return {row[0]: tuple(row) for row in result.all()}

    async def contents_with_documents(self) -> list[tuple[str, str, str | None]]:
        """(id, content, document id) of every note."""
        result = await self.session.execute(
            select(NoteModel.id, NoteModel.content, NoteModel.document_id)
        )
        return [(i, c, d) for i, c, d in result.all()]

    async def by_ids(self, note_ids: Sequence[str]) -> list[NoteModel]:
        if not note_ids:
            return []
        result = await self.session.execute(
            select(NoteModel).where(NoteModel.id.in_(list(note_ids)))
        )
        return list(result.scalars().all())

    async def tagged(self, tag: str) -> list[NoteModel]:
        """Notes whose tags list holds exactly `tag` (no descendants)."""
        result = await self.session.execute(
            select(NoteModel).where(
                text(
                    "EXISTS (SELECT 1 FROM json_each(notes.tags) WHERE json_each.value = :tag)"
                ).bindparams(tag=tag)
            )
        )
        return list(result.scalars().all())

    async def collection_names_for(self, note_id: str) -> list[str]:
        result = await self.session.execute(
            select(CollectionModel.name)
            .join(CollectionMemberModel, CollectionMemberModel.collection_id == CollectionModel.id)
            .where(
                CollectionMemberModel.member_id == note_id,
                CollectionMemberModel.member_type == "note",
            )
        )
        return list(result.scalars().all())

    async def content_of(self, note_id: str) -> str | None:
        return (
            await self.session.execute(select(NoteModel.content).where(NoteModel.id == note_id))
        ).scalar_one_or_none()

    # -- FTS and source pivot (uncommitted, in the note's write transaction) --

    async def fts_insert(self, note_id: str, content: str, document_id: str | None) -> None:
        await self.session.execute(
            text(
                "INSERT INTO notes_fts(note_id, content, document_id) VALUES (:nid, :content, :doc)"
            ),
            {"nid": note_id, "content": content, "doc": document_id or ""},
        )

    async def fts_delete(self, note_id: str) -> None:
        """note_id is UNINDEXED in the FTS5 table, so rows are deleted by their rowid."""
        await self.session.execute(
            text(
                "DELETE FROM notes_fts WHERE rowid IN "
                "(SELECT rowid FROM notes_fts WHERE note_id = :nid)"
            ),
            {"nid": note_id},
        )

    async def replace_sources(self, note_id: str, document_ids: list[str], added_at: str) -> None:
        """Keep exactly these source documents; rows already present keep their added_at."""
        if not document_ids:
            await self.session.execute(
                delete(NoteSourceModel).where(NoteSourceModel.note_id == note_id)
            )
            return
        await self.session.execute(
            delete(NoteSourceModel).where(
                NoteSourceModel.note_id == note_id,
                NoteSourceModel.document_id.not_in(document_ids),
            )
        )
        await self.session.execute(
            text(
                "INSERT OR IGNORE INTO note_sources (note_id, document_id, added_at)"
                " VALUES (:note_id, :document_id, :added_at)"
            ),
            [
                {"note_id": note_id, "document_id": doc_id, "added_at": added_at}
                for doc_id in document_ids
            ],
        )

    async def note_member_count(self, collection_id: str) -> int:
        result = await self.session.execute(
            select(func.count())
            .select_from(CollectionMemberModel)
            .where(
                CollectionMemberModel.collection_id == collection_id,
                CollectionMemberModel.member_type == "note",
            )
        )
        return result.scalar_one()

    async def ids_outside_collections(self) -> list[str]:
        """Unarchived notes that belong to no collection."""
        result = await self.session.execute(
            select(NoteModel.id).where(
                NoteModel.archived.is_(False),
                NoteModel.id.not_in(
                    select(CollectionMemberModel.member_id)
                    .where(CollectionMemberModel.member_type == "note")
                    .distinct()
                ),
            )
        )
        return [row[0] for row in result.all()]

    async def ids_with_deck_cards(self, deck: str, note_ids: Sequence[str]) -> set[str]:
        """Those of `note_ids` that have a note-sourced card in `deck`."""
        if not note_ids:
            return set()
        result = await self.session.execute(
            select(FlashcardModel.note_id.distinct()).where(
                FlashcardModel.source == "note",
                FlashcardModel.deck == deck,
                FlashcardModel.note_id.in_(list(note_ids)),
                FlashcardModel.note_id.is_not(None),
            )
        )
        return {row[0] for row in result.all()}

    async def stale_among(self, note_ids: Sequence[str], before: datetime) -> list[NoteModel]:
        """Unarchived notes among `note_ids` last updated before `before`."""
        if not note_ids:
            return []
        result = await self.session.execute(
            select(NoteModel).where(
                NoteModel.id.in_(list(note_ids)),
                NoteModel.archived.is_(False),
                NoteModel.updated_at < before,
            )
        )
        return list(result.scalars().all())

    async def top_tags_among(self, note_ids: Sequence[str], limit: int) -> list[tuple[str, int]]:
        """(tag, notes carrying it) over `note_ids`, most common first."""
        if not note_ids:
            return []
        count = func.count(NoteTagIndexModel.note_id)
        result = await self.session.execute(
            select(NoteTagIndexModel.tag_full, count)
            .where(NoteTagIndexModel.note_id.in_(list(note_ids)))
            .group_by(NoteTagIndexModel.tag_full)
            .order_by(count.desc())
            .limit(limit)
        )
        return [(t, n) for t, n in result.all()]

    async def covered_note_count(self, deck: str) -> int:
        """Distinct note contents a deck already has cards for."""
        result = await self.session.execute(
            select(func.count(FlashcardModel.source_content_hash.distinct())).where(
                FlashcardModel.deck == deck,
                FlashcardModel.source == "note",
                FlashcardModel.source_content_hash.is_not(None),
            )
        )
        return result.scalar_one()

    async def note_flashcards(self) -> list[FlashcardModel]:
        result = await self.session.execute(
            select(FlashcardModel)
            .where(FlashcardModel.source == "note")
            .order_by(FlashcardModel.created_at.desc())
        )
        return list(result.scalars().all())

    async def collection_ids_for(self, note_id: str) -> list[str]:
        result = await self.session.execute(
            select(CollectionMemberModel.collection_id).where(
                CollectionMemberModel.member_id == note_id,
                CollectionMemberModel.member_type == "note",
            )
        )
        return list(result.scalars().all())

    async def source_document_ids_for(self, note_id: str) -> list[str]:
        result = await self.session.execute(
            select(NoteSourceModel.document_id).where(NoteSourceModel.note_id == note_id)
        )
        return list(result.scalars().all())

    # -- note links --------------------------------------------------------

    async def find_link(
        self, source_note_id: str, target_note_id: str, link_type: str
    ) -> NoteLinkModel | None:
        result = await self.session.execute(
            select(NoteLinkModel).where(
                NoteLinkModel.source_note_id == source_note_id,
                NoteLinkModel.target_note_id == target_note_id,
                NoteLinkModel.link_type == link_type,
            )
        )
        return result.scalar_one_or_none()

    async def create_link(
        self,
        *,
        source_note_id: str,
        target_note_id: str,
        link_type: str,
        created_at: datetime,
    ) -> NoteLinkModel:
        link = NoteLinkModel(
            id=str(uuid.uuid4()),
            source_note_id=source_note_id,
            target_note_id=target_note_id,
            link_type=link_type,
            created_at=created_at,
        )
        self.session.add(link)
        await self.session.commit()
        await self.session.refresh(link)
        return link

    async def delete_link(self, link: NoteLinkModel) -> None:
        await self.session.delete(link)
        await self.session.commit()

    async def outgoing_links_with_content(self, note_id: str) -> Sequence[NoteLinkWithContent]:
        rows = (
            await self.session.execute(
                select(NoteLinkModel, NoteModel.content)
                .join(NoteModel, NoteLinkModel.target_note_id == NoteModel.id)
                .where(NoteLinkModel.source_note_id == note_id)
                .order_by(NoteLinkModel.created_at.desc())
            )
        ).all()
        return [NoteLinkWithContent(link=r[0], content=r[1]) for r in rows]

    async def incoming_links_with_content(self, note_id: str) -> Sequence[NoteLinkWithContent]:
        rows = (
            await self.session.execute(
                select(NoteLinkModel, NoteModel.content)
                .join(NoteModel, NoteLinkModel.source_note_id == NoteModel.id)
                .where(NoteLinkModel.target_note_id == note_id)
                .order_by(NoteLinkModel.created_at.desc())
            )
        ).all()
        return [NoteLinkWithContent(link=r[0], content=r[1]) for r in rows]


def get_note_repo(session: AsyncSession = Depends(get_db)) -> NoteRepo:
    return NoteRepo(session)
