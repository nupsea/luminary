"""General knowledge in an answer is labelled, kept apart and never cited (#443)."""

from __future__ import annotations

import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.services.general_knowledge import (
    SplitAnswer,
    capped_confidence,
    citations_for_documents,
    split_general_knowledge,
)

COVERED = "In Iceberg the table format describes the files, and an engine writes them [S1]."
OUTSIDE = "Redshift keeps its own storage layer, which no other engine may touch [S2]."
JSON = '\n{"citations":[{"source":"S1"},{"source":"S2"}],"confidence":"high"}'


@pytest.mark.parametrize(
    "label",
    [
        "This is not covered in your documents, but:",
        "**This is not covered in your documents, but:**",
        "this is not covered in the documents but",
    ],
)
def test_the_label_splits_the_answer_however_it_is_written(label):
    split = split_general_knowledge(f"{COVERED}\n\n{label} {OUTSIDE}")

    assert split == SplitAnswer(COVERED, OUTSIDE)
    assert split.outside == "part"


def test_an_answer_with_no_label_is_all_from_the_documents():
    assert split_general_knowledge(COVERED) == SplitAnswer(COVERED, "")
    assert split_general_knowledge(COVERED).outside is None


def test_confidence_never_reads_as_grounded_over_labelled_text():
    assert capped_confidence("high", "all") == "low"
    assert capped_confidence("high", "part") == "medium"
    assert capped_confidence("low", "part") == "low"
    assert capped_confidence("high", None) == "high"


def test_a_citation_named_only_in_the_labelled_part_is_dropped():
    split = SplitAnswer(COVERED, OUTSIDE)
    cited = [{"source": "S1"}, {"source": "S2"}]

    assert citations_for_documents(cited, split) == [{"source": "S1"}]
    assert citations_for_documents(cited, SplitAnswer("", OUTSIDE)) == []


async def _ask(llm_text: str, *, suggested: bool = False) -> dict:
    """Stream one answer through QAService with the model's text fixed; returns done."""
    from app.runtime import qa_stream  # noqa: PLC0415

    async def _tokens(*_args, **_kwargs):
        for word in llm_text.split(" "):
            yield word + " "

    llm = MagicMock()
    llm.generate = AsyncMock(side_effect=_tokens)
    graph = MagicMock()
    graph.ainvoke = AsyncMock(
        return_value={
            "answer": "",
            "confidence": "medium",
            "citations": [],
            "chunks": [],
            "section_context": "",
            "intent": "factual",
            "source_citations": [{"document_id": "d1", "section_heading": "Storage"}],
            "_llm_prompt": "Where is the storage engine in a warehouse?",
            "_system_prompt": qa_stream.QA_FACTUAL_SYSTEM_PROMPT,
        }
    )
    # Grounding is tested elsewhere; here it keeps what it is handed.
    grounded = AsyncMock(side_effect=lambda _text, cits, _result, _scope: qa_stream._Grounded(cits))
    qa = qa_stream.get_qa_service()
    with (
        patch("app.runtime.qa_stream.get_llm_service", return_value=llm),
        patch("app.runtime.chat_graph.get_chat_graph", return_value=graph),
        patch("app.runtime.qa_stream._ground_citations", grounded),
        patch.object(qa, "_store_qa", AsyncMock(return_value="qa-1")),
    ):
        events = [
            e
            async for e in qa.stream_answer(
                "Where is the storage engine in a warehouse?",
                ["d1"],
                "single",
                None,
                suggested=suggested,
            )
        ]
    return json.loads(events[-1][len("data: ") :])


async def test_covered_parts_are_cited_and_the_rest_labelled():
    done = await _ask(f"{COVERED}\n\nThis is not covered in your documents, but: {OUTSIDE}{JSON}")

    assert done["answer"] == COVERED
    assert done["general_knowledge"] == OUTSIDE.replace(" [S2]", "")
    assert done["outside_documents"] == "part"
    assert done["citations"] == [{"source": "S1"}]
    assert done["confidence"] == "medium"
    assert done["source_citations"]


async def test_an_answer_wholly_from_outside_carries_no_citation_or_source():
    # #66: an Odyssey suggestion answered from general knowledge rendered with five chips.
    done = await _ask(f"**This is not covered in your documents, but:** {OUTSIDE}{JSON}")

    assert done["answer"] == ""
    assert done["outside_documents"] == "all"
    assert done["citations"] == []
    assert done["source_citations"] == []
    assert done["confidence"] == "low"


async def test_a_suggested_question_gets_no_general_knowledge_block():
    done = await _ask(
        f"{COVERED}\n\nThis is not covered in your documents, but: {OUTSIDE}{JSON}",
        suggested=True,
    )

    assert done["answer"] == COVERED
    assert "general_knowledge" not in done and "outside_documents" not in done
    assert done["citations"] == [{"source": "S1"}]


async def test_a_suggested_question_answered_only_from_outside_is_not_found():
    done = await _ask(
        f"This is not covered in your documents, but: {OUTSIDE}{JSON}", suggested=True
    )

    assert done == {"done": True, "not_found": True}
