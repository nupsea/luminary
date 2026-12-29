"""Tests for GET /chat/suggestions endpoint (S187 baseline + S195 Bloom-progressive).

Covers:
  (a) test_suggestions_book_document: book doc returns suggestions with entity names
  (b) test_suggestions_null_document_id: null document_id returns cross-document suggestions
  (c) test_suggestions_technical_document: tech doc returns concept suggestions, no tradeoff
  (d) test_suggestions_video_document: video doc returns argument/evidence suggestions
  (e) test_suggestions_empty_library: no documents returns NO pills (empty state guides);
      populated library with no shared entities returns real cross-doc suggestions;
      missing document id returns NO pills
  (f) test_suggestions_returns_four: always returns exactly 4 suggestions
  (g) test_suggestions_not_in_history: AC11 -- returned suggestions not in recent history
  (h) test_bloom_level_climbs_with_engagement: AC12 -- depth climbs per 4 asked questions
  (i) test_fallback_on_llm_unavailable: AC13 -- fallback to templates when LLM raises
  (j) test_jaccard_filter: AC14 -- near-duplicate filtered out at threshold > 0.7
"""

import uuid
from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch

import pytest

from app.models import (
    ChatSuggestionHistoryModel,
    DocumentModel,
    SectionModel,
    SummaryModel,
)
from app.services.suggestion_service import SuggestionService, _jaccard_similarity
from tests.factories import make_chunk, make_document, make_section

# Fixtures


@pytest.fixture()
async def db_session(memory_db):
    async with memory_db.factory() as session:
        yield session


def _make_doc(doc_id: str, title: str, **facets) -> DocumentModel:
    return make_document(
        id=doc_id,
        title=title,
        **facets,
        word_count=1000,
        page_count=10,
        file_path=f"/tmp/{doc_id}.txt",
        stage="parsing",
    )


def _make_section(doc_id: str, heading: str, order: int) -> SectionModel:
    return make_section(document_id=doc_id, heading=heading, section_order=order)


# (a) Book document returns suggestions with entity names


@pytest.mark.asyncio
async def test_suggestions_book_document(db_session):
    """Book doc with PERSON and CONCEPT entities returns character/theme suggestions."""
    doc = _make_doc("doc-book-1", "The Odyssey", form="prose")
    db_session.add(doc)
    db_session.add(_make_section("doc-book-1", "The Journey Home", 1))
    db_session.add(_make_section("doc-book-1", "The Sirens", 2))
    await db_session.commit()

    entities = {
        "PERSON": ["Ulysses", "Penelope"],
        "CONCEPT": ["hospitality", "loyalty"],
        "PLACE": ["Ithaca"],
    }

    with patch("app.routers.chat_meta.get_graph_service", return_value=AsyncMock()) as mock_graph:
        mock_graph.return_value.get_entities_by_type_for_document.return_value = entities
        from app.routers.chat_meta import get_suggestions

        result = await get_suggestions(document_id="doc-book-1")

    assert len(result.suggestions) == 4
    all_text = " ".join(s.text for s in result.suggestions)
    assert "Ulysses" in all_text


# (b) Null document_id returns cross-document suggestions


@pytest.mark.asyncio
async def test_suggestions_null_document_id(db_session):
    """Null document_id returns cross-document entity suggestions."""
    shared_entities = ["quantum entanglement", "Schrodinger", "wave function"]

    with patch("app.routers.chat_meta.get_graph_service", return_value=AsyncMock()) as mock_graph:
        mock_graph.return_value.get_cross_document_entities.return_value = shared_entities

        from app.routers.chat_meta import get_suggestions

        result = await get_suggestions(document_id=None)

    assert len(result.suggestions) == 4
    all_text = " ".join(s.text for s in result.suggestions)
    assert "quantum entanglement" in all_text


# (c) Technical document returns concept suggestions


@pytest.mark.asyncio
async def test_suggestions_technical_document(db_session):
    """Tech doc with CONCEPT and TECHNOLOGY entities returns suggestions about them,
    and none asserting a tradeoff the text may never draw (#66)."""
    doc = _make_doc("doc-tech-1", "System Design Guide", form="reference", domain="technical")
    db_session.add(doc)
    db_session.add(_make_section("doc-tech-1", "Caching Strategies", 1))
    await db_session.commit()

    entities = {
        "CONCEPT": ["consistency", "availability"],
        "TECHNOLOGY": ["Redis", "PostgreSQL"],
    }

    with patch("app.routers.chat_meta.get_graph_service", return_value=AsyncMock()) as mock_graph:
        mock_graph.return_value.get_entities_by_type_for_document.return_value = entities

        from app.routers.chat_meta import get_suggestions

        result = await get_suggestions(document_id="doc-tech-1")

    assert len(result.suggestions) == 4
    all_text = " ".join(s.text for s in result.suggestions)
    assert "consistency" in all_text or "Redis" in all_text
    assert "tradeoff" not in all_text.lower()


# (d) Video document returns argument/evidence suggestions


@pytest.mark.asyncio
async def test_suggestions_video_document(db_session):
    """Video doc with CONCEPT and PERSON entities returns argument suggestions."""
    doc = _make_doc("doc-video-1", "AI Lecture", form="dialogue", format="mp4")
    db_session.add(doc)
    await db_session.commit()

    entities = {
        "CONCEPT": ["neural networks", "backpropagation"],
        "PERSON": ["Geoffrey Hinton"],
    }

    with patch("app.routers.chat_meta.get_graph_service", return_value=AsyncMock()) as mock_graph:
        mock_graph.return_value.get_entities_by_type_for_document.return_value = entities

        from app.routers.chat_meta import get_suggestions

        result = await get_suggestions(document_id="doc-video-1")

    assert len(result.suggestions) == 4
    all_text = " ".join(s.text for s in result.suggestions)
    assert "neural networks" in all_text or "Hinton" in all_text


# (e) Empty library returns onboarding suggestions


@pytest.mark.asyncio
async def test_suggestions_empty_library(db_session):
    """A genuinely empty library (no documents) returns NO pills -- the chat empty
    state provides the (non-clickable) onboarding guidance instead."""
    with patch("app.routers.chat_meta.get_graph_service", return_value=AsyncMock()) as mock_graph:
        mock_graph.return_value.get_cross_document_entities.return_value = []

        from app.routers.chat_meta import get_suggestions

        result = await get_suggestions(document_id=None)

    assert result.suggestions == []


@pytest.mark.asyncio
async def test_suggestions_missing_document_returns_no_pills(db_session):
    """A stale/missing document id (e.g. deleted doc) returns NO pills, never fake
    onboarding chips that would submit their own text as a dead question."""
    with patch("app.routers.chat_meta.get_graph_service", return_value=AsyncMock()) as mock_graph:
        mock_graph.return_value.get_entities_by_type_for_document.return_value = {}

        from app.routers.chat_meta import get_suggestions

        result = await get_suggestions(document_id="does-not-exist")

    assert result.suggestions == []


@pytest.mark.asyncio
async def test_suggestions_populated_library_no_shared_entities(db_session):
    """A library WITH documents but no cross-document entity overlap must get real,
    answerable questions -- never the onboarding "upload a document" chips."""
    doc = _make_doc("doc-ready-1", "Some Book", form="prose")
    doc.stage = "complete"
    db_session.add(doc)
    await db_session.commit()

    with patch("app.routers.chat_meta.get_graph_service", return_value=AsyncMock()) as mock_graph:
        mock_graph.return_value.get_cross_document_entities.return_value = []

        from app.routers.chat_meta import get_suggestions

        result = await get_suggestions(document_id=None)

    assert len(result.suggestions) == 4
    all_text = " ".join(s.text for s in result.suggestions)
    assert "Upload" not in all_text and "YouTube" not in all_text
    assert "Viz tab" not in all_text


# (f) Always returns exactly 4 suggestions


@pytest.mark.asyncio
async def test_suggestions_returns_four(db_session):
    """Even with minimal entity data, suggestions list has exactly 4 items."""
    doc = _make_doc("doc-sparse-1", "Sparse Doc", form="entries")
    db_session.add(doc)
    await db_session.commit()

    entities = {"CONCEPT": ["one-concept"]}

    with patch("app.routers.chat_meta.get_graph_service", return_value=AsyncMock()) as mock_graph:
        mock_graph.return_value.get_entities_by_type_for_document.return_value = entities

        from app.routers.chat_meta import get_suggestions

        result = await get_suggestions(document_id="doc-sparse-1")

    assert len(result.suggestions) == 4


@pytest.mark.asyncio
@pytest.mark.parametrize("document_id", [None, "doc-short-1"])
async def test_fewer_generated_than_four(db_session, document_id):
    """Across documents, templates top 1-3 generated questions up to 4. For one document the
    generated questions stand alone: a template there is unchecked against the text."""
    db_session.add(_make_doc("doc-short-1", "Short Doc", form="entries"))
    db_session.add(_make_section("doc-short-1", "Intro", 1))
    await db_session.commit()
    generated = [
        {"question": "What does the intro claim?", "bloom_level": 2},
        {"question": "Why does the intro matter?", "bloom_level": 2},
    ]

    with (
        patch("app.routers.chat_meta.get_graph_service", return_value=AsyncMock()) as mock_graph,
        patch.object(SuggestionService, "get_multi_doc_summaries", AsyncMock(return_value="s")),
        patch.object(SuggestionService, "get_grounding_passages", AsyncMock(return_value=["p"])),
        patch.object(SuggestionService, "generate_suggestions", AsyncMock(return_value=generated)),
    ):
        mock_graph.return_value.get_cross_document_entities.return_value = ["intro"]
        mock_graph.return_value.get_entities_by_type_for_document.return_value = {
            "CONCEPT": ["intro"]
        }
        from app.routers.chat_meta import get_suggestions

        result = await get_suggestions(document_id=document_id)

    assert len(result.suggestions) == (4 if document_id is None else 2)
    assert [s.text for s in result.suggestions[:2]] == [g["question"] for g in generated]
    assert all(s.id for s in result.suggestions[:2])
    assert len({s.text for s in result.suggestions}) == len(result.suggestions)


# (g) AC11: suggestions not in recent history


@pytest.mark.asyncio
async def test_suggestions_not_in_history(db_session):
    """Returned LLM suggestions must not overlap with recent history texts."""
    doc = _make_doc("doc-hist-1", "History Doc", form="prose")
    db_session.add(doc)
    # Need executive summary for LLM path to activate
    db_session.add(
        SummaryModel(
            id=str(uuid.uuid4()),
            document_id="doc-hist-1",
            mode="executive",
            content="A story about Alice and curiosity.",
        )
    )
    await db_session.commit()

    # Seed 3 history rows
    for i in range(3):
        db_session.add(
            ChatSuggestionHistoryModel(
                id=str(uuid.uuid4()),
                document_id="doc-hist-1",
                suggestion_text=f"Previously shown question {i}",
                bloom_level=5,
                was_asked=False,
                shown_at=datetime.now(UTC),
            )
        )
    await db_session.commit()

    entities = {"PERSON": ["Alice"], "CONCEPT": ["curiosity"]}

    # Mock LLM to return questions that do NOT overlap with history
    llm_questions = [
        {"question": "What motivates Alice?", "bloom_level": 5},
        {"question": "Explain curiosity in context", "bloom_level": 5},
        {"question": "How does Alice change?", "bloom_level": 5},
        {"question": "Why is curiosity central?", "bloom_level": 5},
        {"question": "Compare Alice early vs late", "bloom_level": 5},
        {"question": "Evaluate Alice decisions", "bloom_level": 5},
    ]
    import json as _json

    mock_llm_response = AsyncMock()
    mock_llm_response.choices = [AsyncMock(message=AsyncMock(content=_json.dumps(llm_questions)))]

    with (
        patch("app.routers.chat_meta.get_graph_service", return_value=AsyncMock()) as mock_graph,
        patch(
            "app.services.llm.litellm.acompletion",
            return_value=mock_llm_response,
        ),
        patch(
            "app.services.settings_service.get_litellm_kwargs",
            return_value={"model": "test"},
        ),
    ):
        mock_graph.return_value.get_entities_by_type_for_document.return_value = entities
        from app.routers.chat_meta import get_suggestions

        result = await get_suggestions(document_id="doc-hist-1")

    history_texts = {f"Previously shown question {i}" for i in range(3)}
    for item in result.suggestions:
        assert item.text not in history_texts
        assert item.id != ""


# (h) AC12: bloom level climbs per 4 asked questions


@pytest.mark.asyncio
async def test_bloom_level_climbs_with_engagement(db_session):
    """Depth starts at 2 on an unopened document, +1 per 4 asked, ceiling at 5."""
    svc = SuggestionService()

    # 0 asked -> level 2: first contact must not open at evaluate-depth
    level = await svc.get_target_bloom_level("doc-bloom-1")
    assert level == 2

    # Seed 4 asked rows
    for i in range(4):
        db_session.add(
            ChatSuggestionHistoryModel(
                id=str(uuid.uuid4()),
                document_id="doc-bloom-1",
                suggestion_text=f"Asked question {i}",
                bloom_level=5,
                was_asked=True,
                shown_at=datetime.now(UTC),
            )
        )
    await db_session.commit()

    level = await svc.get_target_bloom_level("doc-bloom-1")
    assert level == 3

    # Seed 4 more (total 8) -> level 4
    for i in range(4, 8):
        db_session.add(
            ChatSuggestionHistoryModel(
                id=str(uuid.uuid4()),
                document_id="doc-bloom-1",
                suggestion_text=f"Asked question {i}",
                bloom_level=4,
                was_asked=True,
                shown_at=datetime.now(UTC),
            )
        )
    await db_session.commit()

    level = await svc.get_target_bloom_level("doc-bloom-1")
    assert level == 4

    # Seed many more to hit the ceiling
    for i in range(8, 20):
        db_session.add(
            ChatSuggestionHistoryModel(
                id=str(uuid.uuid4()),
                document_id="doc-bloom-1",
                suggestion_text=f"Asked question {i}",
                bloom_level=3,
                was_asked=True,
                shown_at=datetime.now(UTC),
            )
        )
    await db_session.commit()

    level = await svc.get_target_bloom_level("doc-bloom-1")
    assert level == 5


# (i) AC13: fallback to template when LLM raises ServiceUnavailableError


@pytest.mark.asyncio
async def test_fallback_on_llm_unavailable(db_session):
    """When LLM raises ServiceUnavailableError, fallback to S187 templates."""
    import litellm as litellm_mod

    doc = _make_doc("doc-fallback-1", "Fallback Book", form="prose")
    db_session.add(doc)
    db_session.add(_make_section("doc-fallback-1", "Chapter One", 1))
    # Seed executive summary so the LLM path is entered
    db_session.add(
        SummaryModel(
            id=str(uuid.uuid4()),
            document_id="doc-fallback-1",
            mode="executive",
            content="A tale of a hero and bravery in a kingdom.",
        )
    )
    await db_session.commit()

    entities = {
        "PERSON": ["Hero"],
        "CONCEPT": ["bravery"],
        "PLACE": ["Kingdom"],
    }

    with (
        patch("app.routers.chat_meta.get_graph_service", return_value=AsyncMock()) as mock_graph,
        patch(
            "app.services.llm.litellm.acompletion",
            side_effect=litellm_mod.ServiceUnavailableError(
                message="Service unavailable",
                model="test",
                llm_provider="test",
            ),
        ),
        patch("app.services.settings_service.get_litellm_kwargs", return_value={"model": "test"}),
    ):
        mock_graph.return_value.get_entities_by_type_for_document.return_value = entities
        from app.routers.chat_meta import get_suggestions

        result = await get_suggestions(document_id="doc-fallback-1")

    # Should still get 4 template-based suggestions
    assert len(result.suggestions) == 4
    all_text = " ".join(s.text for s in result.suggestions)
    assert "Hero" in all_text


# (j) AC14: Jaccard > 0.7 filtered out


def test_jaccard_filter():
    """Near-duplicate suggestion with Jaccard > 0.7 is filtered out."""
    # Identical strings -> Jaccard 1.0
    assert _jaccard_similarity("what motivates the hero", "what motivates the hero") == 1.0
    # Very similar
    sim = _jaccard_similarity(
        "what motivates the hero throughout the story",
        "what motivates the hero throughout the narrative",
    )
    assert sim > 0.7

    # Different strings -> low similarity
    sim_low = _jaccard_similarity(
        "what motivates the hero",
        "explain the economic policy of the kingdom",
    )
    assert sim_low < 0.3

    # Integration: filter_near_duplicates removes high-similarity candidates
    svc = SuggestionService()
    candidates = [
        {"question": "what motivates the hero throughout the story", "bloom_level": 5},
        {"question": "explain the economic system", "bloom_level": 5},
    ]
    history = ["what motivates the hero throughout the narrative"]
    filtered = svc.filter_near_duplicates(candidates, history, threshold=0.7)
    assert len(filtered) == 1
    assert filtered[0]["question"] == "explain the economic system"


@pytest.mark.parametrize(
    ("fields", "entities", "family"),
    [
        # A textbook stored as `book`: its domain decides, not a title keyword.
        ({"form": "article", "domain": "technical"}, {}, "technical"),
        ({"form": "prose", "domain": "general"}, {}, "book"),
        # A journal is not a story.
        ({"form": "entries", "domain": "general"}, {}, "generic"),
        ({"form": "paper", "domain": "technical"}, {}, "technical"),
        # A recording follows its format, technical talk or not.
        (
            {"format": "flac", "form": "dialogue", "domain": "technical"},
            {},
            "video",
        ),
        # No measured domain: the entity mix decides between textbook and story.
        (
            {"form": "prose"},
            {"CONCEPT": ["gradient descent", "dropout", "attention"], "PERSON": ["users"]},
            "technical",
        ),
        ({"form": "prose"}, {"PERSON": ["Ulysses"], "PLACE": ["Ithaca"]}, "book"),
    ],
)
def test_templates_follow_the_measured_profile(fields, entities, family):
    """A technical book must not get narrative ('throughout the story') templates."""
    from app.routers.chat_meta import _template_family

    doc = DocumentModel(id="d", title="Field Notes", file_path="/x", **{"format": "txt", **fields})
    assert _template_family(doc, entities) == family


def test_parses_unterminated_json_array():
    """Six good objects with no closing bracket must still yield six questions.

    Local models stop mid-array often enough that treating it as a parse failure
    silently disabled LLM suggestions and showed templates instead.
    """
    from app.services.suggestion_service import _parse_questions

    raw = (
        '[\n  {"question": "What is dropout?", "depth": 2},\n'
        '  {"question": "How does batching work?", "depth": 2}'
    )
    parsed = _parse_questions(raw)

    assert [p["question"] for p in parsed] == ["What is dropout?", "How does batching work?"]
    assert all(p["bloom_level"] == 2 for p in parsed)


@pytest.mark.parametrize(
    "line",
    [
        # Opening quote left off; qwen2.5:14b, the Iceberg book.
        '{"question": What should a local catalog be like?", "depth": 2, "source": "P3"}',
        # Both quotes left off.
        '{"question": What should a local catalog be like?, "depth": 2, "source": "P3"}',
        # Bare and last in its object.
        '{"depth": 2, "source": "P3", "question": What should a local catalog be like?}',
    ],
)
def test_parses_a_question_written_without_quotes(line):
    """A reply whose questions all lack their quotes parsed to nothing, and the document
    showed unchecked templates instead of the model's quoted questions (#66)."""
    from app.services.suggestion_service import _parse_questions

    raw = f'[\n  {line},\n  {{"question": "What does a catalog track?", "depth": 2}}\n]'
    assert [p["question"] for p in _parse_questions(raw)] == [
        "What should a local catalog be like?",
        "What does a catalog track?",
    ]


@pytest.mark.parametrize(
    "raw",
    [
        '[{"question": "Why say \\"boring\\", here?", "depth": 2}]',
        '[{"question": null, "depth": 2}, {"question": "What is kept?", "depth": 2}]',
    ],
)
def test_quoted_questions_are_left_alone(raw):
    """The repair touches only a bare value: a quoted one, escapes and all, parses as before."""
    import json

    from app.services.suggestion_service import _parse_questions

    expected = [item["question"] for item in json.loads(raw) if item["question"]]
    assert [p["question"] for p in _parse_questions(raw)] == expected


def test_parses_well_formed_json_array():
    """The strict path still wins when the model closes the array properly."""
    from app.services.suggestion_service import _parse_questions

    raw = '[{"question": "What is dropout?", "depth": 4}]'
    assert _parse_questions(raw) == [
        {"question": "What is dropout?", "bloom_level": 4, "source": None, "evidence": None}
    ]


def test_history_reduced_to_topics_not_questions():
    """Past questions must reach the prompt as topics, never as sentences.

    Injecting them verbatim gave a small model dozens of exam-phrased exemplars
    to copy, which reproduced the register the prompt rules had just removed.
    """
    from app.services.suggestion_service import _history_topics

    topics = _history_topics(
        [
            "To what extent can Lloyd's algorithm cluster high-dimensional data?",
            "Evaluate how spectral clustering handles graph structures.",
        ]
    )

    joined = " ".join(topics)
    assert "lloyd's" in joined
    assert "spectral" in joined
    for leaked in ("extent", "evaluate", "what"):
        assert leaked not in topics
    assert all(" " not in t for t in topics)


def test_prompts_carry_no_taxonomy_verb():
    """The Bloom verb must never reach the model.

    Naming the taxonomy level in the prompt made a small local model emit exam
    phrasing, which the intent classifier then read as a learner's explanation
    and answered with an empty teach-back card.
    """
    from app.services.suggestion_service import (
        _LEVEL_GUIDANCE,
        _USER_PROMPT,
        _cross_doc_system,
        _system_prompt,
    )

    rendered = " ".join(
        [
            _system_prompt().format(guidance=_LEVEL_GUIDANCE[5], bloom_level=5, history="(none)"),
            _cross_doc_system().format(
                guidance=_LEVEL_GUIDANCE[5], bloom_level=5, history="(none)"
            ),
            _USER_PROMPT.format(passages="p", entities="e"),
        ]
    ).lower()

    for verb in ("evaluate", "analyze", "apply", "remember", "create", "bloom", "taxonomy"):
        assert verb not in rendered, f"prompt leaks taxonomy term {verb!r}"


@pytest.mark.asyncio
async def test_grounding_passages_are_document_text_across_the_document(db_session):
    """Passages are chunk text spanning the document, never summaries (#66)."""
    from app.models import SectionSummaryModel

    db_session.add(
        SectionSummaryModel(
            id=str(uuid.uuid4()),
            document_id="doc-passages",
            section_id=None,
            heading="Summary",
            content="A paraphrase of the book.",
            unit_index=0,
        )
    )
    for i in range(20):
        db_session.add(
            make_chunk(
                document_id="doc-passages",
                text=f"Chunk {i:02d} " + "body text " * 30,
                chunk_index=i,
            )
        )
    db_session.add(make_chunk(document_id="doc-passages", text="Contents", chunk_index=20))
    await db_session.commit()

    passages = await SuggestionService().get_grounding_passages("doc-passages", limit=4)

    assert len(passages) == 4
    assert all(p.startswith("Chunk ") for p in passages)
    # Taking the first N is what produced questions drawn entirely from the preface.
    assert passages[0].startswith("Chunk 00")
    assert passages[-1].startswith("Chunk 15")


_PASSAGES = [
    "Iceberg keeps table state outside one warehouse, so any engine can read it.",
    "A catalog can expose table locations and namespaces through open patterns.",
]


@pytest.mark.parametrize(
    ("item", "kept"),
    [
        ({"source": "P2", "evidence": "expose table locations and namespaces"}, True),
        ({"source": "[P1]", "evidence": "keeps table state outside one warehouse"}, True),
        # Real words, wrong passage: the question names a passage that does not say it.
        ({"source": "P1", "evidence": "expose table locations and namespaces"}, False),
        # A paraphrase is not a quote.
        ({"source": "P1", "evidence": "Iceberg stores state independently of warehouses"}, False),
        # Under the floor: "the author" proves nothing.
        ({"source": "P1", "evidence": "Iceberg"}, False),
        ({"source": "P9", "evidence": "keeps table state outside one warehouse"}, False),
        ({"evidence": "keeps table state outside one warehouse"}, False),
    ],
)
def test_a_suggestion_is_kept_only_when_it_quotes_its_passage(item, kept):
    from app.services.suggestion_service import _quoted_from

    assert _quoted_from({"question": "q", **item}, _PASSAGES) is kept


_INCIDENT_PASSAGES = [_PASSAGES[0], "On-call is paged for P1 incidents within five minutes."]


@pytest.mark.parametrize(
    ("question", "passages", "evidence", "kept"),
    [
        # "[P2]" exists only in the prompt; a reader has no P2.
        ("What does P2 say about catalogs?", _PASSAGES, "expose table locations", False),
        ("What can a catalog expose?", _PASSAGES, "expose table locations", True),
        # The document's own vocabulary is not a prompt label.
        (
            "How fast is on-call paged for P1 incidents?",
            _INCIDENT_PASSAGES,
            "within five minutes",
            True,
        ),
    ],
)
def test_a_suggestion_never_names_a_prompt_passage_label(question, passages, evidence, kept):
    from app.services.suggestion_service import _quoted_from

    item = {"question": question, "source": "P2", "evidence": evidence}
    assert _quoted_from(item, passages) is kept


def _scored(text: str, logit: float | None = None):
    from app.types import ScoredChunk

    return ScoredChunk("c", "doc-q", text, "", 1, 0.03, "both", rerank_score=logit)


class _Retriever:
    """Ask's retrieval, as a table from question to what comes back."""

    def __init__(self, answers: dict[str, list] | None = None, default: list | None = None):
        self.answers = answers or {}
        self.default = [_scored(p, 1.0) for p in _PASSAGES] if default is None else default
        self.calls: list[tuple[str, list[str], int]] = []

    async def retrieve(self, query, document_ids, k, *, rerank=False, **_kw):
        self.calls.append((query, document_ids, k))
        return self.answers.get(query, self.default)


@pytest.fixture
def retriever():
    fake = _Retriever()
    with patch("app.services.suggestion_service.get_retriever", return_value=fake):
        yield fake


_ICEBERG = {"question": "Where does Iceberg keep table state?", "evidence": "keeps table state"}


@pytest.mark.parametrize(
    ("chunks", "why"),
    [
        ([_scored(_PASSAGES[0], 2.1)], None),
        # No reranker ran: Ask reads "unknown", so only the evidence decides.
        ([_scored(_PASSAGES[0])], None),
        # The text answers it, but retrieval does not reach it (the Odyssey's cattle).
        ([_scored(_PASSAGES[1], 3.0)], "retrieval does not reach its evidence"),
        ([], "retrieval does not reach its evidence"),
        # Reached, yet nothing is relevant to what the question presupposes.
        ([_scored(_PASSAGES[0], -1.4)], "nothing retrieved is relevant (best logit -1.40)"),
    ],
)
def test_a_suggestion_is_offered_only_when_asks_retrieval_answers_it(chunks, why):
    from app.services.suggestion_service import _unanswerable

    assert _unanswerable(_ICEBERG, chunks) == why


@pytest.mark.asyncio
async def test_generation_drops_a_question_asks_retrieval_cannot_answer(db_session, retriever):
    raw = (
        '[{"question": "Where does Iceberg keep table state?", "depth": 2, "source": "P1", '
        '"evidence": "keeps table state outside one warehouse"}, '
        '{"question": "What does a catalog expose?", "depth": 2, "source": "P2", '
        '"evidence": "expose table locations and namespaces"}]'
    )
    retriever.answers["What does a catalog expose?"] = [_scored(_PASSAGES[0], 0.8)]
    llm = AsyncMock()
    llm.complete = AsyncMock(return_value=raw)
    with patch("app.services.suggestion_service.get_llm_service", return_value=llm):
        out = await SuggestionService().generate_suggestions(
            document_id="doc-q", summary="", entity_names=[], target_bloom=2, passages=_PASSAGES
        )

    assert [c["question"] for c in out] == ["Where does Iceberg keep table state?"]
    # Retrieved as Ask retrieves a question about one document.
    assert {(docs[0], k) for _q, docs, k in retriever.calls} == {("doc-q", 10)}


@pytest.mark.asyncio
async def test_a_check_that_cannot_run_keeps_the_quoted_questions(db_session):
    raw = (
        '[{"question": "Where does Iceberg keep table state?", "depth": 2, "source": "P1", '
        '"evidence": "keeps table state outside one warehouse"}]'
    )
    llm = AsyncMock()
    llm.complete = AsyncMock(return_value=raw)
    broken = AsyncMock()
    broken.retrieve = AsyncMock(side_effect=RuntimeError("vector store unavailable"))
    with (
        patch("app.services.suggestion_service.get_llm_service", return_value=llm),
        patch("app.services.suggestion_service.get_retriever", return_value=broken),
    ):
        out = await SuggestionService().generate_suggestions(
            document_id="doc-q", summary="", entity_names=[], target_bloom=2, passages=_PASSAGES
        )

    assert [c["question"] for c in out] == ["Where does Iceberg keep table state?"]


@pytest.mark.asyncio
async def test_generation_drops_questions_that_do_not_quote_the_document(db_session, retriever):
    raw = (
        '[{"question": "Where does Iceberg keep table state?", "depth": 2, "source": "P1", '
        '"evidence": "keeps table state outside one warehouse"}, '
        '{"question": "How do Minerva\'s arguments lead to the ship journey?", "depth": 2, '
        '"source": "P2", "evidence": "Minerva persuades the Phaeacians"}]'
    )
    llm = AsyncMock()
    llm.complete = AsyncMock(return_value=raw)
    with patch("app.services.suggestion_service.get_llm_service", return_value=llm):
        out = await SuggestionService().generate_suggestions(
            document_id="doc-q", summary="", entity_names=[], target_bloom=2, passages=_PASSAGES
        )

    assert [c["question"] for c in out] == ["Where does Iceberg keep table state?"]


@pytest.mark.asyncio
async def test_cross_document_context_is_one_latest_summary_per_live_document(db_session):
    """A deleted book's summary outlives it (507 such rows in one library); questions
    about the whole library must not be drawn from it, nor from a superseded summary."""
    from datetime import timedelta

    from app.models import SummaryModel

    t0 = datetime(2026, 1, 1, tzinfo=UTC)
    db_session.add(
        make_document(id="doc-live", title="Live", form="entries", file_path="/x", stage="parsing")
    )
    for i, (doc_id, content) in enumerate(
        [("doc-live", "old live"), ("doc-gone", "deleted book"), ("doc-live", "new live")]
    ):
        db_session.add(
            SummaryModel(
                id=str(uuid.uuid4()),
                document_id=doc_id,
                mode="executive",
                content=content,
                created_at=t0 + timedelta(minutes=i),
            )
        )
    await db_session.commit()

    assert await SuggestionService().get_multi_doc_summaries(limit=5) == "new live"
