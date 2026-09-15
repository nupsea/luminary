"""The Brief: claims resolve to passages of their own document, or are counted as not."""

import json
from unittest.mock import patch

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker
from stubs import CapturingLLMService

import app.database as db_module
from app.database import make_engine
from app.db_init import create_all_tables
from app.main import app
from app.models import BriefModel, ChunkModel, DocumentModel
from app.services.brief_service import (
    CLAIM_PLACEHOLDER,
    THESIS_PLACEHOLDER,
    BriefService,
)

DOC = "doc-brief"


@pytest.fixture
async def test_db(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    from app.config import get_settings

    get_settings.cache_clear()
    engine = make_engine("sqlite+aiosqlite:///:memory:")
    await create_all_tables(engine)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    orig_engine, orig_factory = db_module._engine, db_module._session_factory
    db_module._engine, db_module._session_factory = engine, factory
    yield factory
    db_module._engine, db_module._session_factory = orig_engine, orig_factory
    get_settings.cache_clear()
    await engine.dispose()


def _prose(n: int) -> str:
    return (
        f"Passage {n} explains that replicated logs keep every server in agreement. "
        f"Leaders append entries and followers acknowledge them before commitment {n}. "
        "When a leader fails, an election chooses a successor with the most complete log, "
        "and the cluster continues serving requests without losing acknowledged writes."
    )


async def _seed(factory, count: int, doc_id: str = DOC) -> list[str]:
    texts = [_prose(i) for i in range(count)]
    async with factory() as session:
        session.add(
            DocumentModel(
                id=doc_id,
                title="Consensus Notes",
                format="txt",
                content_type="notes",
                word_count=100 * count,
                page_count=1,
                file_path="/tmp/consensus.txt",
                stage="complete",
            )
        )
        for i, text in enumerate(texts):
            session.add(
                ChunkModel(
                    id=f"{doc_id}-c{i}",
                    document_id=doc_id,
                    section_id=f"{doc_id}-s{i}",
                    text=text,
                    chunk_index=i,
                    pdf_page_number=i + 10,
                    pdf_page_label=f"x{i}",
                    start_time=60.0 * i,
                )
            )
        await session.commit()
    return texts


def _response(thesis: str, claims: list[dict]) -> str:
    return json.dumps({"thesis": thesis, "claims": claims})


async def _generate(response: str) -> tuple[dict | None, CapturingLLMService]:
    llm = CapturingLLMService(response=response)
    with patch("app.services.brief_service.get_llm_service", return_value=llm):
        brief = await BriefService().generate(DOC)
    return brief, llm


async def test_a_claim_carries_a_verbatim_excerpt_of_the_chunk_its_marker_names(test_db):
    texts = await _seed(test_db, 3)
    brief, _ = await _generate(
        _response(
            "Replicated logs keep servers in agreement.",
            [{"text": "Followers acknowledge entries before commitment.", "source": "S2"}],
        )
    )
    assert brief is not None
    [claim] = brief["claims"]
    assert claim["chunk_id"] == f"{DOC}-c1"
    assert claim["excerpt"] in texts[1]
    # The locus is the named chunk's own, so the reader moves to that passage.
    assert (claim["section_id"], claim["pdf_page_number"]) == (f"{DOC}-s1", 11)
    assert (claim["pdf_page_label"], claim["start_time"]) == ("x1", 60.0)
    assert brief["claims_proposed"] == 1 and brief["claims_unresolved"] == 0


async def test_a_claim_naming_no_passage_is_dropped_and_counted(test_db):
    await _seed(test_db, 3)
    brief, _ = await _generate(
        _response(
            "Replicated logs keep servers in agreement.",
            [
                {"text": "The leader adds new records to the log.", "source": "S1"},
                {"text": "A passage that was never shown.", "source": "S9"},
                {"text": "A claim that names no source at all."},
            ],
        )
    )
    assert brief is not None
    assert [c["chunk_id"] for c in brief["claims"]] == [f"{DOC}-c0"]
    assert brief["claims_proposed"] == 3
    assert brief["claims_unresolved"] == 2


async def test_a_point_that_only_repeats_its_quote_is_left_out(test_db):
    texts = await _seed(test_db, 3)
    verbatim = texts[0].split(". ")[0] + "."
    brief, _ = await _generate(
        _response(
            "Replicated logs keep servers in agreement.",
            [
                {"text": verbatim, "source": "S1"},
                {"text": "Followers acknowledge entries before commitment.", "source": "S2"},
            ],
        )
    )
    assert brief is not None
    assert [c["chunk_id"] for c in brief["claims"]] == [f"{DOC}-c1"]
    # Repeating a real passage is not naming none: the two counts stay distinct.
    assert (brief["claims_proposed"], brief["claims_unresolved"]) == (2, 0)


def test_the_copy_line_sits_between_its_two_real_cases():
    from app.services.text_overlap import NEAR_COPY_SHARE, copied_share

    copied = copied_share(
        "Thus did he speak. Every one approved his saying, and agreed that he should have "
        "his escort",
        "Thus did he speak. Every one approved his saying, and agreed that he should have "
        "his escort inasmuch as it was late",
    )
    restated = copied_share(
        "The Time Traveller was expounding a recondite matter to us in an after-dinner "
        "atmosphere",
        "The Time Traveller (for so it will be convenient to speak of him) was expounding a "
        "recondite matter to us.",
    )
    assert copied >= NEAR_COPY_SHARE > restated


async def test_the_prompts_own_shape_text_is_never_stored(test_db):
    await _seed(test_db, 3)
    brief, _ = await _generate(
        _response(
            THESIS_PLACEHOLDER.capitalize() + ".",
            [{"text": CLAIM_PLACEHOLDER, "source": "S1"}],
        )
    )
    assert brief is not None
    assert brief["thesis"] is None
    assert brief["claims"] == []
    assert brief["claims_unresolved"] == 1


async def test_an_unparseable_reply_stores_nothing(test_db):
    await _seed(test_db, 3)
    brief, _ = await _generate("I cannot summarise this document.")
    assert brief is None
    async with test_db() as session:
        rows = (
            await session.execute(select(BriefModel).where(BriefModel.document_id == DOC))
        ).all()
    assert rows == []


async def test_the_sample_reaches_the_end_of_a_long_document(test_db):
    texts = await _seed(test_db, 80)
    _, llm = await _generate(_response("t", []))
    prompt = llm.captured_prompts[0]
    assert "Passage 0 " in prompt
    assert any(f"Passage {n} " in prompt for n in range(70, 80)), (
        "the packer budget cut the sample before the last part of the document"
    )
    assert "[S16]" in prompt and "[S17]" not in prompt
    assert len(texts) == 80


async def test_regenerating_replaces_the_documents_brief(test_db):
    await _seed(test_db, 3)
    await _generate(
        _response("first", [{"text": "The leader adds new records to the log.", "source": "S1"}])
    )
    second, _ = await _generate(_response("second", []))
    assert second is not None
    stored = await BriefService().get(DOC)
    assert stored is not None and stored["thesis"] == "second"


async def test_endpoint_distinguishes_missing_document_from_missing_brief(test_db):
    await _seed(test_db, 3)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        missing = await client.get("/summarize/no-such-doc/brief")
        assert missing.status_code == 404

        pending = await client.get(f"/summarize/{DOC}/brief")
        assert pending.status_code == 200
        assert pending.json() == {"document_id": DOC, "brief": None}

        await _generate(
            _response(
                "Replicated logs keep servers in agreement.",
                [{"text": "The leader adds new records to the log.", "source": "S1"}],
            )
        )
        ready = await client.get(f"/summarize/{DOC}/brief")
        body = ready.json()["brief"]
        assert body["thesis"] == "Replicated logs keep servers in agreement."
        assert body["claims"][0]["chunk_id"] == f"{DOC}-c0"


async def test_regenerate_endpoint_writes_with_the_model_it_names(test_db):
    await _seed(test_db, 3)
    llm = CapturingLLMService(
        response=_response(
            "Fresh thesis.", [{"text": "The leader adds new records to the log.", "source": "S1"}]
        )
    )
    seen_models: list[str | None] = []
    original = llm.generate

    async def _record(prompt, system="", stream=False, model=None, **kwargs):
        seen_models.append(model)
        return await original(prompt, system, stream, model)

    llm.generate = _record
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        missing = await client.post("/summarize/no-such-doc/brief", json={})
        assert missing.status_code == 404

        with patch("app.services.brief_service.get_llm_service", return_value=llm):
            made = await client.post(f"/summarize/{DOC}/brief", json={"model": "ollama/judge-x"})
        assert made.status_code == 200
        assert made.json()["brief"]["thesis"] == "Fresh thesis."
        assert seen_models == ["ollama/judge-x"]

        stored = await client.get(f"/summarize/{DOC}/brief")
        assert stored.json()["brief"]["thesis"] == "Fresh thesis."


class _RecordingLLM:
    """Keeps every keyword the call site passes; the shared stubs drop them."""

    def __init__(self, response: str) -> None:
        self.response = response
        self.calls: list[dict] = []

    async def generate(self, prompt, system="", **kwargs):
        self.calls.append({"prompt": prompt, "system": system, **kwargs})
        return self.response


async def test_the_brief_is_decoded_as_json(test_db):
    await _seed(test_db, 3)
    llm = _RecordingLLM(_response("t", []))
    with patch("app.services.brief_service.get_llm_service", return_value=llm):
        await BriefService().generate(DOC)
    [call] = llm.calls
    assert call["response_format"] == {"type": "json_object"}
    assert call["background"] is True


def test_the_prompt_asks_for_the_marker_in_the_claim_and_no_separate_quote():
    from app.services.brief_service import BRIEF_SYSTEM_PROMPT

    assert '"source":"S1"' in BRIEF_SYSTEM_PROMPT
    # The answer-citation rule's optional quote object is what split claims apart.
    assert '{"quote"' not in BRIEF_SYSTEM_PROMPT
    # Both remaining unparseable replies opened `"source":"[S8]}` and never closed.
    assert '"S1", not "[S1]"' in BRIEF_SYSTEM_PROMPT


async def test_a_quote_split_into_its_own_object_is_counted_not_kept(test_db):
    await _seed(test_db, 3)
    brief, _ = await _generate(
        json.dumps(
            {
                "thesis": "Replicated logs keep servers in agreement.",
                "claims": [
                    {"text": "The leader adds new records to the log.", "source": "S1"},
                    {"quote": "followers acknowledge them"},
                ],
            }
        )
    )
    assert brief is not None
    assert [c["chunk_id"] for c in brief["claims"]] == [f"{DOC}-c0"]
    assert (brief["claims_proposed"], brief["claims_unresolved"]) == (2, 1)
