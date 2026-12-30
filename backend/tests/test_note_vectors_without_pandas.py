"""Note vectors are read without pandas, which the desktop app does not install.

Note clustering and a collection's cohesion read note vectors with LanceDB's `to_pandas()`.
pandas reached the dev environment only through Phoenix, and the tests mocked `to_pandas`,
so everything passed while the app raised `No module named 'pandas'`: clustering failed,
and cohesion was never shown.
"""

import ast
import uuid
from pathlib import Path

import pytest

import app
import app.services.vector_store as vs_module
from app.services.vector_store import EMBEDDING_DIM, get_lancedb_service


@pytest.fixture
def lancedb(memory_db):
    saved = vs_module._lancedb_service
    vs_module._lancedb_service = None
    yield get_lancedb_service()
    vs_module._lancedb_service = saved


def test_note_vectors_reads_every_note_or_the_ones_asked(lancedb):
    ids = [str(uuid.uuid4()) for _ in range(3)]
    for i, note_id in enumerate(ids):
        lancedb.upsert_note_vector(note_id, None, f"note {i}", [float(i)] * EMBEDDING_DIM)

    every = dict(lancedb.note_vectors())
    assert set(every) == set(ids)
    assert list(every[ids[2]]) == [2.0] * EMBEDDING_DIM

    asked = lancedb.note_vectors([ids[1], str(uuid.uuid4())])
    assert [note_id for note_id, _ in asked] == [ids[1]]
    assert lancedb.note_vectors([]) == []


def test_note_vectors_of_an_empty_table(lancedb):
    assert lancedb.note_vectors() == []


def test_app_code_never_reaches_pandas():
    """pandas is in the dev group only, for the eval-harness tests."""
    offenders = []
    root = Path(app.__file__).parent
    for path in root.rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"), filename=str(path))):
            where = f"{path.relative_to(root)}:{getattr(node, 'lineno', 0)}"
            if isinstance(node, ast.Attribute) and node.attr == "to_pandas":
                offenders.append(where)
            elif isinstance(node, ast.Import) and any(
                alias.name.split(".")[0] == "pandas" for alias in node.names
            ):
                offenders.append(where)
            elif isinstance(node, ast.ImportFrom) and (node.module or "").split(".")[0] == "pandas":
                offenders.append(where)
    assert offenders == []
