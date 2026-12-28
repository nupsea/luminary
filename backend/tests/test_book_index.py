"""A back-of-book index is told by its shape and kept out of retrieval (#442)."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest
from sqlalchemy import select
from stubs import MockEmbeddingService

from app.models import SectionModel
from app.repos.document_repo import index_chunks_fts
from app.services.book_index import entry_share, is_book_index, mark_book_indexes
from app.services.retriever import HybridRetriever
from tests.factories import make_chunk, make_document, make_section

# The shapes of the dev library's three indexes, a few lines each.
DDIA = """Index

A
aborts (transactions), 222, 224

in two-phase commit, 356
performance of optimistic concurrency con-

trol, 266
retrying aborted transactions, 231
abstraction, 21, 27, 222, 266, 321
access path (in network model), 37, 60
accidental complexity, removing, 21
accountability, 535
ACID properties (transactions), 90, 223
atomicity, 223, 228
consistency, 224, 529
durability, 226
isolation, 225, 228
acknowledgements (messaging), 445
storage engines, 69-103, 530
"""
HEGEL = """Index.

Absolute (the), xlviii, 7.

Abstraction, 74.

Accent, 81, 87.

Ages of man, 17.

Animal magnetism, clxi, 5, 29 seqq.

Anthropology, xxv, lxxxviii, 12 seqq.

Appetite, 53.

Aristotle, liii, cxxxiii, 4, 63, 163.

Art, xxxix seqq., 169 seqq.

Asceticism, cxv, cxliii, clxxxvii, 159.

Association of ideas, 73.

Atheism, 183.

Athens, cxxx.

Attention, clxxiii, 69.

Beauty, 169 ff.
"""
# Sub-entries wrap onto lines with no pages: the lowest share of the three.
ICEBERG = """Index

A
ABAC (attribute-based access control), 257
access control lists (ACLs), 245, 250, 253-254
access controls

authentication and identity management,

244, 249-250, 255
Azure Key Vault, 252
bucket policies (Amazon S3), 248
catalog-level pros and cons, 262
Dremio, 258-260
encryption (see encryption)
least privilege access principle, 244
Nessie, 263
RBAC, 252, 257, 259, 261-262, 264
semantic layer best practices, 257
TBAC, 265-267
ACID transactions/guarantees, 12, 14, 20, 23
"""
# A chapter named for indexes, a reference list ending in years, code full of numbers,
# and a table: none is an index.
CHAPTER = "\n".join(
    ["Index Structures"]
    + [f"An index on column {i} speeds up lookups, at the cost of writes." for i in range(20)]
)
REFERENCES = "\n".join(
    ["Discussion and Limitations"]
    + [f"Our results agree with Smith et al., {2000 + i}." for i in range(8)]
    + [f"We leave a larger study of model {i} to future work." for i in range(12)]
)
CODE = "\n".join(
    ["Create Apache Iceberg Tables"]
    + [f"({i}, 'Pasta-thin', 60, 45, '3/25/2023')," for i in range(20)]
)
TABLE = "\n".join(["Opcode Map"] + [f"0F 38 {i:02X} /r PSHUFB xmm1, xmm2/m128" for i in range(20)])


@pytest.mark.parametrize("body", [DDIA, HEGEL, ICEBERG], ids=["ddia", "hegel", "iceberg"])
def test_an_index_is_told_by_its_entries(body):
    assert is_book_index(body)


@pytest.mark.parametrize(
    "body", [CHAPTER, REFERENCES, CODE, TABLE], ids=["chapter", "references", "code", "table"]
)
def test_a_section_with_numbers_is_not_an_index(body):
    assert not is_book_index(body)
    assert entry_share(body) < 0.5


def test_a_few_entries_are_too_few_to_judge():
    assert not is_book_index("Index\nfoo, 12\nbar, 14\nbaz, 16-18")


@pytest.fixture
async def book(memory_db):
    """A book whose last chapter and index both mention storage engines."""
    async with memory_db.factory() as s:
        s.add(make_document(id="book", title="DDIA", file_path="/x", stage="complete"))
        s.add(make_section(id="ch3", document_id="book", heading="Storage", section_order=0))
        s.add(make_section(id="idx", document_id="book", heading="Index", section_order=1))
        for i, sid, body in [
            (0, "ch3", "A storage engine lays out the data files that a database reads."),
            (1, "idx", DDIA),
        ]:
            s.add(make_chunk(id=f"c{i}", document_id="book", section_id=sid, text=body))
        await s.flush()
        for sid, body in [("ch3", "Storage\n\nA storage engine lays out data."), ("idx", DDIA)]:
            (await s.get(SectionModel, sid)).body = body
        await index_chunks_fts(s, "book")
        await s.commit()
    return memory_db


async def test_marking_flags_only_the_index(book):
    async with book.factory() as s:
        assert await mark_book_indexes(s, "book") == 1
        await s.commit()
        flags = dict((await s.execute(select(SectionModel.id, SectionModel.is_book_index))).all())
    assert flags == {"ch3": False, "idx": True}


@pytest.mark.parametrize("expand_context", [False, True], ids=["ranked", "with-neighbours"])
async def test_the_index_is_never_retrieved(book, expand_context):
    async with book.factory() as s:
        await mark_book_indexes(s, "book")
        await s.commit()

    results = await HybridRetriever().retrieve(
        "storage engine",
        ["book"],
        k=5,
        strategy="fts",
        spell_correct=False,
        expand_context=expand_context,
    )

    assert [r.chunk_id for r in results] == ["c0"]


async def test_the_index_stays_in_the_book_search(book):
    async with book.factory() as s:
        await mark_book_indexes(s, "book")
        await s.commit()

    # In-book search reads chunks_fts unfiltered, so the reader still finds the index.
    results = await HybridRetriever().keyword_search("storage engines", ["book"], k=5)

    assert {r.chunk_id for r in results} == {"c0", "c1"}


def test_vector_search_drops_excluded_chunks_before_the_limit():
    search = MagicMock()
    search.metric.return_value = search
    search.limit.return_value = search
    search.where.return_value = search
    search.to_list.return_value = []
    lancedb = MagicMock()
    lancedb._get_table.return_value.search.return_value = search
    chunk = "5a625e80-bbfa-497c-9c34-0f6d2f1b7a10"

    with (
        patch("app.services.vector_store.get_lancedb_service", return_value=lancedb),
        patch("app.services.embedder.get_embedding_service", return_value=MockEmbeddingService()),
    ):
        HybridRetriever().vector_search("q", None, k=5, exclude={chunk})

    (where,), kwargs = search.where.call_args
    assert where == f"NOT (chunk_id IN ('{chunk}'))" and kwargs == {"prefilter": True}
