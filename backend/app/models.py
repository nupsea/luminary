import logging
from datetime import UTC, date, datetime

from sqlalchemy import (
    DDL,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    event,
    text,
)
from sqlalchemy.dialects.sqlite import JSON
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.types import DEFAULT_DEVICE_SCOPES, DEFAULT_LIBRARY

logger = logging.getLogger(__name__)


class DocumentModel(Base):
    __tablename__ = "documents"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    format: Mapped[str] = mapped_column(String, nullable=False)  # pdf|docx|txt|md|code
    word_count: Mapped[int] = mapped_column(Integer, default=0)
    page_count: Mapped[int] = mapped_column(Integer, default=0)
    file_path: Mapped[str] = mapped_column(String, nullable=False)
    # SHA-256 hex digest of the original file — used for upload deduplication.
    # Nullable so rows created before this column was added are not affected.
    file_hash: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    # parsing|chunking|embedding|complete|enriching|error
    stage: Mapped[str] = mapped_column(String, default="parsing")
    tags: Mapped[list] = mapped_column(JSON, default=list)
    # Number of detected sections/chapters (set during book ingestion).
    chapter_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Speaker roster and timeline for conversation documents (set during ingestion).
    conversation_metadata: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Duration in seconds for audio documents (set during transcription).
    audio_duration_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    # Human-readable error detail written by error_finalize_node (e.g. "ffmpeg not found").
    # Surfaced to the UI via GET /documents/{id}/status as error_message.
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Startup resumes of the current ingestion; capped so a document that kills the
    # process is failed rather than retried at every launch. Reset when it finishes.
    ingest_resumes: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # Original URL for YouTube-ingested documents (e.g. https://www.youtube.com/watch?v=...).
    # Null for locally uploaded files.
    source_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The video's own title, from the source (a YouTube bundle's manifest).
    video_title: Mapped[str | None] = mapped_column(String, nullable=True)
    # The channel or uploader name, from the source.
    channel_name: Mapped[str | None] = mapped_column(String, nullable=True)
    # Canonical YouTube video URL -- set during YouTube ingestion, same value as source_url.
    # Separate field so API consumers can identify YouTube docs without heuristic URL parsing.
    youtube_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Terms the source's own metadata spells (title, tags, description), handed to
    # the speech model so a re-import transcribes with the same hints. Null = none.
    transcript_vocabulary: Mapped[list | None] = mapped_column(JSON, nullable=True)
    # captions|speech: the uploader's caption track, or speech-to-text. Null = not media.
    transcript_source: Mapped[str | None] = mapped_column(String(20), nullable=True)
    # Corrections applied to the transcript: [{"heard", "term", "source": user|model,
    # "count"}]. User entries are re-applied on re-import; model ones are re-derived.
    transcript_corrections: Mapped[list | None] = mapped_column(JSON, nullable=True)
    # Approximate publication year parsed from document front matter (Copyright YYYY).
    # Nullable: most documents will not have explicit year information.
    publication_year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Layout discovered while parsing: book|paper|script|chat. Null when undiscovered.
    structure_type: Mapped[str | None] = mapped_column(String(20), nullable=True)
    # Facets: shape, subject, and whether it tells or explains. See DocumentProfile;
    # the library's kind derives from these and `format` (#223).
    # Null = nothing has classified this row, or a probe could not answer.
    form: Mapped[str | None] = mapped_column(String(20), nullable=True)
    domain: Mapped[str | None] = mapped_column(String(20), nullable=True)
    register: Mapped[str | None] = mapped_column(String(20), nullable=True)
    # "reader" when a reader chose the kind, so ingestion keeps form and domain
    # instead of re-measuring them; null when they were measured.
    facets_source: Mapped[str | None] = mapped_column(String(10), nullable=True)
    # What the importer captured and what it could not: {"captured": {...},
    # "dropped": {...}, "notes": [...], "complete": bool}. Persisted so a
    # partial import is visible to the reader rather than a silence they have
    # no way to interpret. Null = the parser does not measure its own fidelity.
    extraction_report: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    is_favorite: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0"
    )
    # The reader stops offering chapter practice at each chapter's end ("Don't ask for this book").
    chapter_prompt_off: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0"
    )
    # Chunks entity extraction read; below the chunk count on a sampled long document
    # (#63). NULL: the graph predates the count.
    entity_chunks_scanned: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))
    last_accessed_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class SectionModel(Base):
    __tablename__ = "sections"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    heading: Mapped[str] = mapped_column(String, nullable=False)
    level: Mapped[int] = mapped_column(Integer, nullable=False)  # 1-6
    page_start: Mapped[int] = mapped_column(Integer, default=0)
    page_end: Mapped[int] = mapped_column(Integer, default=0)
    section_order: Mapped[int] = mapped_column(Integer, nullable=False)
    # Reading text, uncapped (I-29); `preview` is a capped snippet.
    # server_default keeps raw-SQL inserts valid and matches the migration.
    body: Mapped[str] = mapped_column(Text, default="", server_default="")
    preview: Mapped[str] = mapped_column(Text, default="")
    # Tech section detection fields (set by tech_book/tech_article content type)
    admonition_type: Mapped[str | None] = mapped_column(String(20), nullable=True)
    parent_section_id: Mapped[str | None] = mapped_column(String, nullable=True)
    # A back-of-book index: readable, but never retrieved for an answer (#442).
    is_book_index: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")


class ChunkModel(Base):
    __tablename__ = "chunks"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    section_id: Mapped[str | None] = mapped_column(String, nullable=True)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    token_count: Mapped[int] = mapped_column(Integer, default=0)
    page_number: Mapped[int] = mapped_column(Integer, default=0)
    speaker: Mapped[str | None] = mapped_column(String, nullable=True)
    chunk_index: Mapped[int] = mapped_column(Integer, nullable=False)
    # PDF page number (1-based) for chunks from PDF documents.
    # Null for non-PDF content types (txt, docx, epub, audio, code, etc.).
    pdf_page_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # The number printed on that sheet, when the PDF says it differs from the
    # sheet's position -- a book numbers its front matter separately, so sheet
    # 41 of one 613-page book is printed "19". Display only: navigation still
    # uses pdf_page_number, because that is what the viewer scrolls to. Null
    # when the PDF defines no labels, or the label is the sheet number already.
    pdf_page_label: Mapped[str | None] = mapped_column(String, nullable=True)
    # Where this chunk starts and ends in a recording, in seconds. Transcription
    # groups Whisper segments into ~60s windows and knows both bounds
    # (`transcribe.py` `_chunk_audio`); until these columns existed they were
    # dropped at the write, so `ChunkItem.start_time` was hardcoded null and a
    # citation into a lecture could name no moment in it. Null for everything
    # that is not a recording, and for recordings ingested before this existed.
    start_time: Mapped[float | None] = mapped_column(Float, nullable=True)
    end_time: Mapped[float | None] = mapped_column(Float, nullable=True)
    # Code-aware chunking fields (set by tech_book/tech_article content type)
    has_code: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    code_language: Mapped[str | None] = mapped_column(String(50), nullable=True)
    code_signature: Mapped[str | None] = mapped_column(Text, nullable=True)
    # canonical entity tail injected at index time for vocabulary bridging
    # ("[Entities: A, B, C]"); concatenated into FTS5 text and embedding input,
    # not into the displayed text.
    entities_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    # "[Title > Section]" provenance header. Concatenated into FTS text (and
    # available for display), but DELIBERATELY kept out of the embedding: a
    # constant per-section prefix compresses the normalized bge-small space and
    # measurably lowered dense recall (iceberg vector HR@5 .53->.43 with it in).
    # Held here instead of in text so citations stay clean.
    context_header: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Content date parsed from the chunk (forward-filled per entry) -- the date
    # the text was WRITTEN, for temporal query filters ("notes from this month").
    # Distinct from created_at (ingest time). Null when no date is detectable.
    entry_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class SummaryModel(Base):
    __tablename__ = "summaries"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    # one_sentence|executive|detailed|conversation
    mode: Mapped[str] = mapped_column(String, nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class FlashcardModel(Base):
    __tablename__ = "flashcards"
    __table_args__ = (Index("idx_flashcards_concept_id", "concept_id"),)

    id: Mapped[str] = mapped_column(String, primary_key=True)
    # A card written for a document deleted mid-generation fails the key, never orphans (#242).
    document_id: Mapped[str | None] = mapped_column(
        String,
        ForeignKey("documents.id", name="fk_flashcards_document_id_documents", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    chunk_id: Mapped[str | None] = mapped_column(String, nullable=True)
    # 'document' for book-chunk cards, 'note' for note-sourced cards, 'gap' for gap-bridge cards
    source: Mapped[str] = mapped_column(String, nullable=False, default="document")
    # Logical deck name; 'gaps' for cards created via POST /flashcards/from-gaps
    deck: Mapped[str] = mapped_column(String, nullable=False, default="default")
    question: Mapped[str] = mapped_column(Text, nullable=False)
    answer: Mapped[str] = mapped_column(Text, nullable=False)
    source_excerpt: Mapped[str] = mapped_column(Text, nullable=False)
    difficulty: Mapped[str] = mapped_column(String, nullable=False, default="medium")
    is_user_edited: Mapped[bool] = mapped_column(Boolean, default=False)
    fsrs_stability: Mapped[float] = mapped_column(Float, default=0.0)
    fsrs_difficulty: Mapped[float] = mapped_column(Float, default=0.0)
    due_date: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    fsrs_state: Mapped[str] = mapped_column(String, default="new")  # new|learning|review|relearning
    # The learning or relearning step the scheduler left the card at; NULL outside them (#533).
    fsrs_step: Mapped[int | None] = mapped_column(Integer, nullable=True)
    reps: Mapped[int] = mapped_column(Integer, default=0)
    lapses: Mapped[int] = mapped_column(Integer, default=0)
    last_review: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # Bloom's Taxonomy fields — set by generate_technical(); null for non-tech cards
    flashcard_type: Mapped[str | None] = mapped_column(String(40), nullable=True)
    bloom_level: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # cloze deletion text with {{term}} markers; null for non-cloze cards
    cloze_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 16-char hex SHA-256 prefix of note.content[:500]; enables content-hash deduplication
    # for collection-based generation. Null for non-collection cards.
    source_content_hash: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # note_id FK for note-sourced cards; enables per-note coverage tracking
    note_id: Mapped[str | None] = mapped_column(String, nullable=True)
    # chunk classifier label (concept/definition/example/analogy/narrative/transition);
    # null for note/gap/context-sourced cards that bypass the classifier
    chunk_classification: Mapped[str | None] = mapped_column(String(20), nullable=True)
    # section heading denormalized at generation time for source grounding display
    section_heading: Mapped[str | None] = mapped_column(String(300), nullable=True)
    # Concept linkage (two-lane model). concept_id is NULLABLE: a card with no tracked
    # concept is an "unmapped card" -- fully functional under FSRS, mapped later.
    # source_scope records the scope the card was generated from (e.g. 'note:<id>').
    # mapping_status: mapped | unmapped | proposed. See docs/two-lane-model.md.
    concept_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    # Durable card->concept binding by STABLE slug (concept_id churns on a concept rebuild).
    # persist_concepts re-maps cards by this slug so a rebuild re-derives mastery instead of
    # orphaning the learner's work (docs/concepts.md).
    concept_slug: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    source_scope: Mapped[str | None] = mapped_column(String, nullable=True)
    # server_default so Base.metadata.create_all emits a SQL DEFAULT -- keeps raw-SQL
    # inserts that omit this column valid (matches the db_init ALTER's DEFAULT 'mapped').
    mapping_status: Mapped[str] = mapped_column(
        String, nullable=False, default="mapped", server_default=text("'mapped'")
    )
    # Whether this card can prove where it came from: unchecked | verified |
    # unsupported | unverifiable (app.services.flashcard_parsers.GROUNDING_*).
    # Defaults to 'unchecked' rather than to a verdict -- a row nobody has audited
    # is not a row that passed. server_default for the same reason as above.
    grounding: Mapped[str] = mapped_column(
        String, nullable=False, default="unchecked", server_default=text("'unchecked'")
    )
    # Whether the answer follows from the passage: unchecked | supported |
    # unsupported | unverifiable (app.services.flashcard_factuality.FACTUALITY_*).
    # Separate from `grounding`, which only proves the quote is real -- a card can
    # quote a genuine sentence and still say something the passage does not.
    factuality: Mapped[str] = mapped_column(
        String, nullable=False, default="unchecked", server_default=text("'unchecked'")
    )
    # The chunks whose text was actually in the prompt, in reading order. This is
    # the card's passage; `chunk_id` above is only the first chunk of the scope and
    # is not a usable answer to "what was this card written from". NULL means the
    # card predates this column or came from a path with no chunks; [] means the
    # passage was text supplied directly (a reader selection) and is not
    # reconstructible from the library.
    source_chunk_ids: Mapped[list | None] = mapped_column(JSON, nullable=True)
    # The chapter a pre-written card belongs to, by the id of the chapter's first section
    # (app.services.chapters). Such cards wait in fsrs_state 'held' until the chapter is practised.
    chapter_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class ConceptModel(Base):
    """The studyable atom -- the SQLite source of truth for a Concept's hot state.

    Distinct from a graph entity (a lexical NER mention). A Concept carries persistent
    learning state and trust provenance and is the routing unit for sessions/goals/gaps.
    Topology lives in `graph_concept_edges`; the derived vector lives in LanceDB; the OKF
    file is a projection. See docs/concepts.md.
    """

    __tablename__ = "concepts"
    __table_args__ = (Index("idx_concepts_parent_id", "parent_id"),)

    id: Mapped[str] = mapped_column(String, primary_key=True)
    # human-readable, stable across renames; the OKF filename and link target
    slug: Mapped[str] = mapped_column(String, nullable=False, unique=True, index=True)
    label: Mapped[str] = mapped_column(String, nullable=False)
    # 'concept' (strong claim) | 'keyword' (weak claim)
    kind: Mapped[str] = mapped_column(String, nullable=False, default="concept")
    # document | note | quiz | chat | import
    origin: Mapped[str] = mapped_column(String, nullable=False, default="document")
    # candidate | proposed | confirmed
    status: Mapped[str] = mapped_column(String, nullable=False, default="proposed", index=True)
    # learning state -- written by the assessment pipeline only (I-19). NOT text-matched.
    mastery: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    stability: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    last_reviewed: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # the trust receipt: [{document_id, chunk_id, quote}]
    evidence_json: Mapped[list] = mapped_column(JSON, default=list)
    # Flat concept layer: parent_id is unused (the multi-level tiers were dropped). salience
    # (coverage x frequency x centrality) ranks which concepts surface. See docs/concepts.md.
    parent_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    level: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default=text("0"))
    salience: Mapped[float] = mapped_column(
        Float, nullable=False, default=0.0, server_default=text("0")
    )
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=lambda: datetime.now(UTC), onupdate=lambda: datetime.now(UTC)
    )


class OverrideModel(Base):
    """A user correction over Lumen's guesses -- the permanent voice over auto-generation.

    Keyed by STABLE identity (concept slug, edge key) so it survives re-parse: re-parse
    produces fresh proposals, then apply_overrides re-applies every decision on top (I-22).
    See docs/concepts.md (corrections) and docs/concepts.md (file edits feed this same channel).
    """

    __tablename__ = "overrides"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    # rename | reject_concept | reclassify | merge | confirm_concept
    kind: Mapped[str] = mapped_column(String, nullable=False)
    target_type: Mapped[str] = mapped_column(String, nullable=False)  # concept | edge | gap
    # stable identity: concept slug (not id -- ids churn on re-parse), edge "src::tgt", gap label
    target_key: Mapped[str] = mapped_column(String, nullable=False, index=True)
    payload_json: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class StudySessionModel(Base):
    __tablename__ = "study_sessions"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str | None] = mapped_column(String, nullable=True)
    collection_id: Mapped[str | None] = mapped_column(String, nullable=True)
    started_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))
    ended_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    cards_reviewed: Mapped[int] = mapped_column(Integer, default=0)
    cards_correct: Mapped[int] = mapped_column(Integer, default=0)
    accuracy_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    # flashcard|teachback|socratic|synthesis
    mode: Mapped[str] = mapped_column(String, nullable=False)
    # Planned flashcard queue captured at session start. Resume uses this to
    # reconstruct the remaining queue instead of re-querying due cards, which
    # would otherwise pull in cards that became due after the session began.
    planned_card_ids: Mapped[list | None] = mapped_column(JSON, nullable=True)


class ReviewEventModel(Base):
    __tablename__ = "review_events"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    session_id: Mapped[str] = mapped_column(String, nullable=False)
    flashcard_id: Mapped[str] = mapped_column(String, nullable=False)
    rating: Mapped[str] = mapped_column(String, nullable=False)  # again|hard|good|easy
    is_correct: Mapped[bool] = mapped_column(Boolean, nullable=False)
    reviewed_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))
    predicted_rating: Mapped[str | None] = mapped_column(String, nullable=True)


class StudyEventModel(Base):
    """The umbrella unit of assessment (generalizes 'session').

    Every study handle in the app produces a StudyEvent through one pipeline.
    A full_session also links to a StudySessionModel row. See docs/two-lane-model.md.
    """

    __tablename__ = "study_events"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    # full_session | quick_quiz | drill | checkpoint
    kind: Mapped[str] = mapped_column(String, nullable=False)
    # scope taxonomy (see docs/study-launcher.md):
    # daily | concept | collection | doc | note | tag | selection | chat | planWeek
    scope_type: Mapped[str] = mapped_column(String, nullable=False)
    # the id/name the scope points at (null for 'daily')
    scope_ref: Mapped[str | None] = mapped_column(String, nullable=True)
    # path to the sessions/*.json transcript
    transcript_path: Mapped[str | None] = mapped_column(String, nullable=True)
    # link to study_sessions.id when kind == full_session
    session_id: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class TeachbackResultModel(Base):
    __tablename__ = "teachback_results"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    flashcard_id: Mapped[str] = mapped_column(String, nullable=False)
    user_explanation: Mapped[str] = mapped_column(Text, nullable=False)
    score: Mapped[int] = mapped_column(Integer, nullable=False)
    correct_points: Mapped[list] = mapped_column(JSON, default=list)
    missing_points: Mapped[list] = mapped_column(JSON, default=list)
    misconceptions: Mapped[list] = mapped_column(JSON, default=list)
    # structured rubric JSON; null when rubric LLM call fails or for legacy rows
    rubric_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Async evaluation: "pending" | "complete" | "error"
    status: Mapped[str] = mapped_column(String, nullable=False, default="pending")
    # Link to study session for persistence across tab switches
    session_id: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class MisconceptionModel(Base):
    __tablename__ = "misconceptions"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(String, nullable=False)
    flashcard_id: Mapped[str] = mapped_column(String, nullable=False)
    user_answer: Mapped[str] = mapped_column(Text, nullable=False)
    # misconception|incomplete|unrelated|memory_lapse
    error_type: Mapped[str] = mapped_column(String, nullable=False)
    correction_note: Mapped[str] = mapped_column(Text, nullable=False)
    detected_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))
    # open|resolved -- resolved deterministically by a later good review / passing
    # teach-back on the same flashcard, never by an LLM (docs/recommender-spec.md)
    status: Mapped[str] = mapped_column(String, nullable=False, default="open")
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class NoteModel(Base):
    __tablename__ = "notes"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str | None] = mapped_column(String, nullable=True)
    chunk_id: Mapped[str | None] = mapped_column(String, nullable=True)
    section_id: Mapped[str | None] = mapped_column(String, nullable=True)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    tags: Mapped[list] = mapped_column(JSON, default=list)
    group_name: Mapped[str | None] = mapped_column(String, nullable=True)
    # Persisted note title. NULL means "no title yet" (auto-gen will fill on
    # the next content threshold). title_auto_generated tracks whether the
    # current value came from the LLM or from a manual user edit; the
    # generator never overwrites a manually-set title.
    title: Mapped[str | None] = mapped_column(String, nullable=True)
    title_auto_generated: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="1"
    )
    # Short auto-generated summary shown as card context. NULL until generated.
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # short hash of content for dedup (sha256[:16])
    content_hash: Mapped[str | None] = mapped_column(String, nullable=True)
    # archived flag -- excluded from default GET /notes list; set by archive-stale
    archived: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0"
    )
    is_favorite: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0"
    )
    # Bumped by every edit through the note routes, never by background writes (an auto title),
    # so an edit made against an older revision is refused instead of overwriting (#451).
    rev: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class QAHistoryModel(Base):
    __tablename__ = "qa_history"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str | None] = mapped_column(String, nullable=True)
    scope: Mapped[str] = mapped_column(String, nullable=False)  # single|all
    question: Mapped[str] = mapped_column(Text, nullable=False)
    answer: Mapped[str] = mapped_column(Text, nullable=False)
    citations: Mapped[list] = mapped_column(JSON, default=list)
    confidence: Mapped[str] = mapped_column(String, nullable=False)  # high|medium|low
    model_used: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class LibrarySummaryModel(Base):
    __tablename__ = "library_summaries"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    # one_sentence|executive|detailed
    mode: Mapped[str] = mapped_column(String, nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class SectionSummaryModel(Base):
    __tablename__ = "section_summaries"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    section_id: Mapped[str | None] = mapped_column(String, nullable=True)
    heading: Mapped[str] = mapped_column(String(200), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    unit_index: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class SettingsModel(Base):
    __tablename__ = "settings"

    key: Mapped[str] = mapped_column(String, primary_key=True)
    value: Mapped[dict] = mapped_column(JSON, nullable=False)


class EvalRunModel(Base):
    __tablename__ = "eval_runs"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    dataset_name: Mapped[str] = mapped_column(String, nullable=False)
    run_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))
    hit_rate_5: Mapped[float | None] = mapped_column(Float, nullable=True)
    mrr: Mapped[float | None] = mapped_column(Float, nullable=True)
    faithfulness: Mapped[float | None] = mapped_column(Float, nullable=True)
    answer_relevance: Mapped[float | None] = mapped_column(Float, nullable=True)
    context_precision: Mapped[float | None] = mapped_column(Float, nullable=True)
    context_recall: Mapped[float | None] = mapped_column(Float, nullable=True)
    model_used: Mapped[str] = mapped_column(String, nullable=False)
    # tags the kind of eval -- 'retrieval', 'generation', 'classifier',
    # 'summary', 'flashcard', 'citation'. Nullable for legacy rows.
    eval_kind: Mapped[str | None] = mapped_column(String, nullable=True, default="retrieval")
    citation_support_rate: Mapped[float | None] = mapped_column(Float, nullable=True)
    theme_coverage: Mapped[float | None] = mapped_column(Float, nullable=True)
    no_hallucination: Mapped[float | None] = mapped_column(Float, nullable=True)
    conciseness_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    factuality: Mapped[float | None] = mapped_column(Float, nullable=True)
    atomicity: Mapped[float | None] = mapped_column(Float, nullable=True)
    clarity_avg: Mapped[float | None] = mapped_column(Float, nullable=True)
    routing_accuracy: Mapped[float | None] = mapped_column(Float, nullable=True)
    per_route: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    ablation_metrics: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Generic bucket for metric families added without a schema change
    # (topic_precision/recall/f1, junk_rate, future label-quality metrics).
    extra_metrics: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # 'complete' | 'failed' — failed subprocesses persist here so they stay
    # visible after the process-local in-flight tracker forgets them.
    status: Mapped[str] = mapped_column(
        String, nullable=False, default="complete", server_default="complete"
    )
    error_message: Mapped[str | None] = mapped_column(String, nullable=True)


class GoldenDatasetModel(Base):
    __tablename__ = "golden_datasets"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    name: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # small|medium|large
    size: Mapped[str] = mapped_column(String(16), nullable=False)
    generator_model: Mapped[str] = mapped_column(String, nullable=False)
    source_document_ids: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    # pending|generating|complete|failed
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending", index=True)
    generated_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    target_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=lambda: datetime.now(UTC), index=True
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)


class GoldenQuestionModel(Base):
    __tablename__ = "golden_questions"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    dataset_id: Mapped[str] = mapped_column(
        String, ForeignKey("golden_datasets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    question: Mapped[str] = mapped_column(Text, nullable=False)
    ground_truth_answer: Mapped[str] = mapped_column(Text, nullable=False)
    context_hint: Mapped[str] = mapped_column(Text, nullable=False)
    source_chunk_id: Mapped[str] = mapped_column(String, nullable=False)
    source_document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    quality_score: Mapped[float] = mapped_column(Float, nullable=False, default=1.0)
    included: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class ReadingProgressModel(Base):
    """Track which sections a user has read and for how long.

    Note: any new delete path in documents.py must also delete these rows
    (no FK CASCADE in SQLite without pragma enforcement).
    """

    __tablename__ = "reading_progress"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    section_id: Mapped[str] = mapped_column(String, nullable=False)
    first_seen_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )
    view_count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)

    __table_args__ = (
        UniqueConstraint("document_id", "section_id", name="uq_reading_progress_doc_section"),
    )


class LearningGoalModel(Base):
    """typed learning goal (studying|read|recall|write|explore).

    Replaces the older document-centric goal/FSRS-readiness schema. Sessions in
    pomodoro_sessions can attribute progress via the nullable goal_id column;
    SQLite cannot ALTER ADD FK so referential integrity is enforced in the
    LearningGoalsService (delete_goal NULLs out linked sessions).
    """

    __tablename__ = "learning_goals"
    __table_args__ = (
        Index("idx_learning_goals_status", "status"),
        Index("idx_learning_goals_goal_type", "goal_type"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # studying|read|recall|write|explore
    goal_type: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    # minutes|pages|cards|notes|turns -- nullable for goals with no quantitative target
    target_value: Mapped[int | None] = mapped_column(Integer, nullable=True)
    target_unit: Mapped[str | None] = mapped_column(String(16), nullable=True)
    document_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    deck_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    collection_id: Mapped[str | None] = mapped_column(String, nullable=True)
    # active|paused|completed|archived
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active", index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class CodeSnippetModel(Base):
    """Extracted code block from a tech_book or tech_article document.

    Each row corresponds to one atomic code block (fenced or indented) found
    during tech_book chunking.  The language and AST-derived signature are
    stored for downstream use (flashcard generation, Run button, filtering).

    Note: any new delete path in documents.py must also delete these rows.
    """

    __tablename__ = "code_snippets"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    chunk_id: Mapped[str] = mapped_column(String, nullable=False)
    section_id: Mapped[str | None] = mapped_column(String, nullable=True)
    language: Mapped[str | None] = mapped_column(String(50), nullable=True)
    signature: Mapped[str | None] = mapped_column(Text, nullable=True)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class LearningObjectiveModel(Base):
    """Learning objective extracted from a tech_book/tech_article chapter introduction.

    Rows are created by LearningObjectiveExtractorService as a background task
    during ingestion.  They are shown in the Learning tab Chapter Goals panel.

    Note: any new delete path in documents.py must also delete these rows
    (no FK CASCADE in SQLite without pragma enforcement).
    """

    __tablename__ = "learning_objectives"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    section_id: Mapped[str] = mapped_column(String, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    covered: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class FeynmanSessionModel(Base):
    """A guided Feynman technique session for a document section concept.

    status values: active | complete
    Note: any new delete path in documents.py must also delete these rows.
    """

    __tablename__ = "feynman_sessions"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    section_id: Mapped[str | None] = mapped_column(String, nullable=True)
    concept: Mapped[str] = mapped_column(String(300), nullable=False)
    # active|complete
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="active")
    # structured rubric JSON written at complete_session(); null until completion
    rubric_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # model-generated explanation and key points (null until POST /model-explanation)
    model_explanation_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    key_points_json: Mapped[list | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class FeynmanTurnModel(Base):
    """One turn in a Feynman session (tutor or learner message).

    role values: tutor | learner
    gaps_identified: JSON list of gap strings; null for learner turns and opening.
    Note: any new delete path in documents.py must also delete these rows.
    """

    __tablename__ = "feynman_turns"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    session_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    turn_index: Mapped[int] = mapped_column(Integer, nullable=False)
    # tutor|learner
    role: Mapped[str] = mapped_column(String(20), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    # JSON list of identified gap strings; null for learner turns
    gaps_identified: Mapped[list | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class AnnotationModel(Base):
    """Persistent text highlights anchored to a document section.

    Note: any new delete path in documents.py must also delete these rows
    (no FK CASCADE in SQLite without pragma enforcement).
    """

    __tablename__ = "annotations"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    section_id: Mapped[str] = mapped_column(String, nullable=False)
    # chunk_id is nullable: sections do not map 1:1 to chunks
    chunk_id: Mapped[str | None] = mapped_column(String, nullable=True)
    selected_text: Mapped[str] = mapped_column(Text, nullable=False)
    start_offset: Mapped[int] = mapped_column(Integer, nullable=False)
    end_offset: Mapped[int] = mapped_column(Integer, nullable=False)
    # yellow|green|blue|pink
    color: Mapped[str] = mapped_column(String(20), nullable=False, default="yellow")
    note_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    # PDF page number (1-based); null for non-PDF documents
    page_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )


class EnrichmentJobModel(Base):
    """Async enrichment job queue entry.

    job_type values registered so far:
      image_extract    -- PDF/EPUB image extraction
      image_analyze    -- vision LLM image description
      diagram_extract  -- diagram-type routing and COMPONENT node extraction
      web_refs         -- web reference resolution
      concept_link     -- cross-document concept linking
      chapter_cards    -- cards written per chapter, held until the chapter is practised

    status values:
      pending  -- queued, not yet started
      running  -- worker has picked this job up
      done     -- completed successfully
      failed   -- error_message contains the cause
      skipped  -- a component it needs is not installed; re-queued when one arrives

    attempts counts worker pickups and bounds boot-time retries: a job that
    fails deterministically must not re-run its model on every launch.

    Note: any new delete path in documents.py must also delete these rows
    (no FK CASCADE in SQLite without FK pragma enforcement).
    """

    __tablename__ = "enrichment_jobs"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    job_type: Mapped[str] = mapped_column(String, nullable=False)
    status: Mapped[str] = mapped_column(String, nullable=False, default="pending")
    started_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class ChapterCardRunModel(Base):
    """A chapter whose cards have been written, so it is never written twice (#231).

    Recorded even when the chapter yielded no card: "has cards" cannot mark a chapter done,
    and one that gives none (a 200-character part title, first-person fiction) would be
    picked again on every pass. `chapter_id` is the chapter's first section id.

    Note: any new delete path in documents.py must also delete these rows
    (no FK CASCADE in SQLite without pragma enforcement).
    """

    __tablename__ = "chapter_card_runs"

    document_id: Mapped[str] = mapped_column(String, primary_key=True)
    chapter_id: Mapped[str] = mapped_column(String, primary_key=True)
    cards: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    written_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class ImageModel(Base):
    """Extracted image from a PDF or EPUB document.

    chunk_id is the nearest preceding prose chunk by page/index (set during
    extraction; null if no prose chunk precedes the image on the same page).
    image_type and description are null until  (vision analysis) runs.

    Note: any new delete path in documents.py must also delete these rows.
    """

    __tablename__ = "images"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    chunk_id: Mapped[str | None] = mapped_column(String, nullable=True)
    page: Mapped[int] = mapped_column(Integer, nullable=False)
    # Relative path from DATA_DIR, e.g. "images/{doc_id}/{page}_{index}.png"
    path: Mapped[str] = mapped_column(String, nullable=False)
    width: Mapped[int] = mapped_column(Integer, nullable=False)
    height: Mapped[int] = mapped_column(Integer, nullable=False)
    content_hash: Mapped[str] = mapped_column(String, nullable=False)
    # null until vision analysis populates it
    image_type: Mapped[str | None] = mapped_column(String, nullable=True)
    # null until vision analysis populates it
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))

    __table_args__ = (UniqueConstraint("document_id", "content_hash", name="uq_image_doc_hash"),)


class WebReferenceModel(Base):
    """LLM-generated canonical web reference for a key concept in a section.

    source_quality values (ordered best to worst):
      official_docs | spec | academic | encyclopedia | wiki | tutorial | blog | unknown

    is_llm_suggested=True means URL was produced by the LLM from training knowledge
    and has not been verified via a live HEAD request.
    is_llm_suggested=False means a HEAD request confirmed the URL is reachable.

    Note: any new delete path in documents.py must also delete these rows
    (no FK CASCADE in SQLite without pragma enforcement).
    """

    __tablename__ = "web_references"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    section_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    term: Mapped[str] = mapped_column(String(200), nullable=False)
    url: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    excerpt: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # official_docs | spec | wiki | tutorial | blog | unknown
    source_quality: Mapped[str] = mapped_column(String(30), nullable=False, default="unknown")
    is_llm_suggested: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # URL validation status — None = unchecked, True = reachable, False = dead link
    is_valid: Mapped[bool | None] = mapped_column(Boolean, nullable=True, default=None)
    last_checked_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True, default=None)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )

    __table_args__ = (
        UniqueConstraint(
            "document_id",
            "section_id",
            "term",
            "url",
            name="uq_web_ref_doc_section_term_url",
        ),
    )


class ClipModel(Base):
    """Persistent passage clip from any document reader view.

    selected_text is the raw clipped text.
    section_heading is denormalized at clip time to avoid JOIN in Reading Journal.
    pdf_page_number is null for non-PDF documents.
    user_note is editable and auto-saved by the Reading Journal card.

    Note: any new delete path in documents.py must also delete these rows
    (no FK CASCADE in SQLite without pragma enforcement).
    """

    __tablename__ = "clips"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    section_id: Mapped[str | None] = mapped_column(String, nullable=True)
    section_heading: Mapped[str | None] = mapped_column(String(300), nullable=True)
    pdf_page_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
    selected_text: Mapped[str] = mapped_column(Text, nullable=False)
    user_note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )


class ReadingPositionModel(Base):
    """Stores the last reading position per document — one row per document (PK = document_id).

    last_section_id and last_section_heading record the section visible when the user last read.
    last_pdf_page is set only for PDF documents; last_epub_chapter_index only for EPUB.
    updated_at is refreshed on every upsert so the banner can show a relative timestamp.

    Note: any new delete path in documents.py must also delete these rows
    (no FK CASCADE in SQLite without pragma enforcement).
    """

    __tablename__ = "reading_positions"

    document_id: Mapped[str] = mapped_column(String, primary_key=True)
    last_section_id: Mapped[str | None] = mapped_column(String, nullable=True)
    last_section_heading: Mapped[str | None] = mapped_column(String(300), nullable=True)
    last_pdf_page: Mapped[int | None] = mapped_column(Integer, nullable=True)
    last_epub_chapter_index: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # A chapter can run to 20,000 words, so the place inside it is the index of
    # the first block (paragraph, list item, figure) on screen.
    last_epub_block_index: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Placed by the reader, unlike last_pdf_page; the position POST never touches it.
    pdf_bookmark_page: Mapped[int | None] = mapped_column(Integer, nullable=True)
    epub_bookmark_chapter_index: Mapped[int | None] = mapped_column(Integer, nullable=True)
    epub_bookmark_block_index: Mapped[int | None] = mapped_column(Integer, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )


class CollectionModel(Base):
    """A named collection of notes and documents supporting up to 2 levels of nesting.

    parent_collection_id is null for top-level collections.
    Max depth: child collections may not themselves have children (enforced at API layer).
    """

    __tablename__ = "collections"
    __table_args__ = (Index("idx_collections_auto_doc_id", "auto_document_id"),)

    id: Mapped[str] = mapped_column(String, primary_key=True)
    name: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    color: Mapped[str] = mapped_column(String(20), nullable=False, default="#6366F1")
    icon: Mapped[str | None] = mapped_column(String(50), nullable=True)
    # Self-FK for 2-level hierarchy; null = top-level collection
    parent_collection_id: Mapped[str | None] = mapped_column(String, nullable=True)
    # auto-collection for a document (one per document, nullable for manual collections)
    auto_document_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class CollectionMemberModel(Base):
    """Pivot table: maps members (notes, documents) to collections (many-to-many).

    Duplicate (member_id, collection_id, member_type) triples are silently ignored
    via ON CONFLICT DO NOTHING.
    """

    __tablename__ = "collection_members"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    collection_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    member_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    # note | document
    member_type: Mapped[str] = mapped_column(String, nullable=False, default="note")
    added_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))

    __table_args__ = (
        UniqueConstraint("member_id", "collection_id", "member_type", name="uq_collection_member"),
    )


class NoteTagIndexModel(Base):
    """Shadow/denorm table: one row per (note, tag) pair for O(1) tag prefix lookup.

    note_id has no FK (shadow table -- avoids FK overhead and cascade complexity).
    tag_full: full tag path e.g. 'science/biology/genetics'
    tag_root: first segment e.g. 'science'
    tag_parent: all-but-last segment e.g. 'science/biology', empty string if top-level
    Composite PK on (note_id, tag_full) enforces uniqueness without a surrogate key.
    """

    __tablename__ = "note_tag_index"
    __table_args__ = (
        Index("idx_note_tag_index_tag_full", "tag_full"),
        Index("idx_note_tag_index_note_id", "note_id"),
    )

    note_id: Mapped[str] = mapped_column(String, primary_key=True)
    tag_full: Mapped[str] = mapped_column(String, primary_key=True)
    tag_root: Mapped[str] = mapped_column(String, nullable=False)
    tag_parent: Mapped[str] = mapped_column(String, nullable=False, default="")


class DocumentTagProvenanceModel(Base):
    """Per (document, tag) source-tracking row.

    Records whether a tag came from a human (`source='manual'`) or from the
    auto-tagging pipeline (`source='auto'`), plus the tagger version that
    produced it. Separate from DocumentTagIndexModel so the shadow index
    stays focused on lookup and this stays focused on lineage.

    Composite PK (document_id, tag_full) makes auto-tag re-runs idempotent.
    """

    __tablename__ = "document_tag_provenance"

    document_id: Mapped[str] = mapped_column(String, primary_key=True)
    tag_full: Mapped[str] = mapped_column(String, primary_key=True)
    source: Mapped[str] = mapped_column(String, nullable=False)  # 'manual' | 'auto'
    tagger_version: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class DocumentTagIndexModel(Base):
    """Shadow/denorm table: one row per (document, tag) pair for O(1) tag prefix lookup.

    document_id has no FK (shadow table -- mirrors NoteTagIndexModel pattern).
    Same column semantics: tag_full / tag_root / tag_parent.
    Composite PK on (document_id, tag_full) enforces uniqueness.
    """

    __tablename__ = "document_tag_index"
    __table_args__ = (
        Index("idx_document_tag_index_tag_full", "tag_full"),
        Index("idx_document_tag_index_document_id", "document_id"),
    )

    document_id: Mapped[str] = mapped_column(String, primary_key=True)
    tag_full: Mapped[str] = mapped_column(String, primary_key=True)
    tag_root: Mapped[str] = mapped_column(String, nullable=False)
    tag_parent: Mapped[str] = mapped_column(String, nullable=False, default="")


class CanonicalTagModel(Base):
    """Registry of canonical tag slugs with slash-convention hierarchy.

    id is the full slug (PK), e.g. 'science/biology'.
    parent_tag is the parent slug e.g. 'science', or None for top-level tags.
    usage_count is the denormalized total across notes + documents, kept
    accurate by sync_tag_index and sync_document_tag_index.
    """

    __tablename__ = "canonical_tags"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # full slug
    display_name: Mapped[str] = mapped_column(String, nullable=False)
    parent_tag: Mapped[str | None] = mapped_column(String, nullable=True)
    usage_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class TagAliasModel(Base):
    """Maps a deprecated/aliased tag slug to its canonical replacement.

    Created when tags are merged (source -> target).
    """

    __tablename__ = "tag_aliases"

    alias: Mapped[str] = mapped_column(String, primary_key=True)
    canonical_tag_id: Mapped[str] = mapped_column(String, nullable=False, index=True)


class TagMergeSuggestionModel(Base):
    """Suggested tag pair merges from SmartTagNormalizerService.

    status: 'pending' | 'accepted' | 'rejected'
    suggested_canonical_id: whichever of tag_a or tag_b has higher usage_count (the merge target).
    """

    __tablename__ = "tag_merge_suggestions"
    __table_args__ = (Index("idx_tag_merge_suggestions_status", "status"),)

    id: Mapped[str] = mapped_column(String, primary_key=True)
    tag_a_id: Mapped[str] = mapped_column(String, nullable=False)
    tag_b_id: Mapped[str] = mapped_column(String, nullable=False)
    similarity: Mapped[float] = mapped_column(Float, nullable=False)
    suggested_canonical_id: Mapped[str] = mapped_column(String, nullable=False)
    status: Mapped[str] = mapped_column(String, nullable=False, default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class ClusterSuggestionModel(Base):
    """A cluster of semantically similar notes suggested as a collection.

    note_ids: JSON list of note id strings.
    confidence_score: mean pairwise cosine similarity of cluster members (0.0 - 1.0).
    status: 'pending' | 'accepted' | 'rejected'
    """

    __tablename__ = "cluster_suggestions"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    suggested_name: Mapped[str] = mapped_column(String, nullable=False)
    note_ids: Mapped[list] = mapped_column(JSON, nullable=False)
    confidence_score: Mapped[float] = mapped_column(Float, nullable=False)
    status: Mapped[str] = mapped_column(String, nullable=False, default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class GraphConceptEdgeModel(Base):
    """A concept-to-concept edge. The concepts rows are the nodes; deleting one drops its edges."""

    __tablename__ = "graph_concept_edges"
    __table_args__ = (
        UniqueConstraint("kind", "source_id", "target_id", name="uq_graph_concept_edge"),
        CheckConstraint("kind IN ('related', 'prerequisite')", name="ck_graph_concept_edge_kind"),
        Index("ix_graph_concept_edges_target", "kind", "target_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    source_id: Mapped[str] = mapped_column(
        String, ForeignKey("concepts.id", ondelete="CASCADE"), nullable=False
    )
    target_id: Mapped[str] = mapped_column(
        String, ForeignKey("concepts.id", ondelete="CASCADE"), nullable=False
    )
    weight: Mapped[float | None] = mapped_column(Float, nullable=True)
    confidence: Mapped[float | None] = mapped_column(Float, nullable=True)
    # proposed | confirmed
    status: Mapped[str | None] = mapped_column(String, nullable=True)
    # 0.17.0's library scope; unread until then.


class GraphConceptDocumentModel(Base):
    """A document a concept was extracted from."""

    __tablename__ = "graph_concept_documents"
    __table_args__ = (Index("ix_graph_concept_documents_document", "document_id"),)

    concept_id: Mapped[str] = mapped_column(
        String, ForeignKey("concepts.id", ondelete="CASCADE"), primary_key=True
    )
    document_id: Mapped[str] = mapped_column(
        String, ForeignKey("documents.id", ondelete="CASCADE"), primary_key=True
    )


class GraphEntityModel(Base):
    """An entity extracted from one document; ids are document-scoped, so it goes with it."""

    __tablename__ = "graph_entities"
    __table_args__ = (
        Index("ix_graph_entities_document_type", "document_id", "type"),
        Index("ix_graph_entities_name", "name"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(
        String, ForeignKey("documents.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String, nullable=False)
    type: Mapped[str] = mapped_column(String, nullable=False)
    # Both grow by one per extracted mention; they diverge on re-extraction, and the
    # readers use them for different things (node size vs. ranking), so both are kept.
    frequency: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    mention_count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    aliases: Mapped[list] = mapped_column(JSON, nullable=False, default=list)


class GraphEntityEdgeModel(Base):
    """A directed entity-to-entity edge within one document; `kind` names the relation."""

    __tablename__ = "graph_entity_edges"
    __table_args__ = (
        UniqueConstraint("kind", "source_id", "target_id", name="uq_graph_entity_edge"),
        Index("ix_graph_entity_edges_document", "document_id", "kind"),
        Index("ix_graph_entity_edges_source", "source_id", "kind"),
        Index("ix_graph_entity_edges_target", "target_id", "kind"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    # The relation names the graph API sends: CO_OCCURS, PREREQUISITE_OF, CALLS,
    # IMPLEMENTS, EXTENDS, USES, REPLACES, DEPENDS_ON, VERSION_OF.
    kind: Mapped[str] = mapped_column(String, nullable=False)
    source_id: Mapped[str] = mapped_column(
        String, ForeignKey("graph_entities.id", ondelete="CASCADE"), nullable=False
    )
    target_id: Mapped[str] = mapped_column(
        String, ForeignKey("graph_entities.id", ondelete="CASCADE"), nullable=False
    )
    document_id: Mapped[str] = mapped_column(
        String, ForeignKey("documents.id", ondelete="CASCADE"), nullable=False
    )
    weight: Mapped[float | None] = mapped_column(Float, nullable=True)
    confidence: Mapped[float | None] = mapped_column(Float, nullable=True)
    source_section_id: Mapped[str | None] = mapped_column(String, nullable=True)
    # Optional relation text; only legacy RELATED_TO rows from the Kuzu import carry one.
    label: Mapped[str | None] = mapped_column(String, nullable=True)


class GraphEntityLinkModel(Base):
    """Two entities from different documents judged to be the same concept."""

    __tablename__ = "graph_entity_links"
    __table_args__ = (
        UniqueConstraint("source_id", "target_id", name="uq_graph_entity_link"),
        Index("ix_graph_entity_links_target", "target_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    source_id: Mapped[str] = mapped_column(
        String, ForeignKey("graph_entities.id", ondelete="CASCADE"), nullable=False
    )
    target_id: Mapped[str] = mapped_column(
        String, ForeignKey("graph_entities.id", ondelete="CASCADE"), nullable=False
    )
    source_document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    target_document_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    confidence: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    contradiction: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    contradiction_note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # "a" | "b" | ""
    prefer_source: Mapped[str] = mapped_column(String, nullable=False, default="")


class GraphDiagramNodeModel(Base):
    """A component, actor or step read from a diagram image."""

    __tablename__ = "graph_diagram_nodes"
    __table_args__ = (Index("ix_graph_diagram_nodes_document_type", "document_id", "node_type"),)

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(
        String, ForeignKey("documents.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String, nullable=False)
    node_type: Mapped[str] = mapped_column(String, nullable=False)
    source_image_id: Mapped[str] = mapped_column(String, nullable=False, default="")
    frequency: Mapped[int] = mapped_column(Integer, nullable=False, default=1)


class GraphDiagramEdgeModel(Base):
    """An arrow between two diagram nodes. `label` holds the arrow's text, if any."""

    __tablename__ = "graph_diagram_edges"
    __table_args__ = (
        UniqueConstraint("kind", "source_id", "target_id", name="uq_graph_diagram_edge"),
        Index("ix_graph_diagram_edges_document", "document_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    # CONNECTS_TO | STORES_IN | SENDS_TO | HAS_FIELD | REFERENCES_DM | LEADS_TO
    kind: Mapped[str] = mapped_column(String, nullable=False)
    source_id: Mapped[str] = mapped_column(
        String, ForeignKey("graph_diagram_nodes.id", ondelete="CASCADE"), nullable=False
    )
    target_id: Mapped[str] = mapped_column(
        String, ForeignKey("graph_diagram_nodes.id", ondelete="CASCADE"), nullable=False
    )
    document_id: Mapped[str] = mapped_column(
        String, ForeignKey("documents.id", ondelete="CASCADE"), nullable=False
    )
    label: Mapped[str] = mapped_column(Text, nullable=False, default="")


class GraphDiagramDepictionModel(Base):
    """A diagram node that depicts a known entity."""

    __tablename__ = "graph_diagram_depictions"
    __table_args__ = (Index("ix_graph_diagram_depictions_entity", "entity_id"),)

    node_id: Mapped[str] = mapped_column(
        String, ForeignKey("graph_diagram_nodes.id", ondelete="CASCADE"), primary_key=True
    )
    entity_id: Mapped[str] = mapped_column(
        String, ForeignKey("graph_entities.id", ondelete="CASCADE"), primary_key=True
    )
    document_id: Mapped[str] = mapped_column(
        String, ForeignKey("documents.id", ondelete="CASCADE"), nullable=False
    )


class GraphNoteEntityModel(Base):
    """An entity a note is about: named in its text, or matched by one of its tags."""

    __tablename__ = "graph_note_entities"
    __table_args__ = (
        CheckConstraint("kind IN ('written_about', 'tag')", name="ck_graph_note_entity_kind"),
        Index("ix_graph_note_entities_entity", "entity_id"),
    )

    note_id: Mapped[str] = mapped_column(
        String, ForeignKey("notes.id", ondelete="CASCADE"), primary_key=True
    )
    entity_id: Mapped[str] = mapped_column(
        String, ForeignKey("graph_entities.id", ondelete="CASCADE"), primary_key=True
    )
    kind: Mapped[str] = mapped_column(String, primary_key=True)
    confidence: Mapped[float] = mapped_column(Float, nullable=False, default=1.0)
    tag: Mapped[str | None] = mapped_column(String, nullable=True)


class GraphImportStateModel(Base):
    """Progress of the one-time Kuzu-to-SQLite graph import, one row per domain."""

    __tablename__ = "graph_import_state"

    domain: Mapped[str] = mapped_column(String, primary_key=True)
    # done | failed | deferred
    status: Mapped[str] = mapped_column(String, nullable=False)
    attempted_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))
    imported_json: Mapped[dict] = mapped_column(JSON, default=dict)
    skipped_json: Mapped[dict] = mapped_column(JSON, default=dict)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)


class NoteLinkModel(Base):
    """Explicit note-to-note Zettelkasten-style link

    Each row represents a directed typed connection from source_note_id to target_note_id.
    Bidirectionality is achieved by querying both directions in GET /notes/{id}/links.
    FK cascades ensure rows are removed when either note is deleted.
    UniqueConstraint prevents duplicate (source, target, link_type) triples.
    """

    __tablename__ = "note_links"
    __table_args__ = (
        UniqueConstraint("source_note_id", "target_note_id", "link_type", name="uq_note_link"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True)
    source_note_id: Mapped[str] = mapped_column(
        String, ForeignKey("notes.id", ondelete="CASCADE"), nullable=False, index=True
    )
    target_note_id: Mapped[str] = mapped_column(
        String, ForeignKey("notes.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # elaborates | contradicts | see-also | supports | questions
    link_type: Mapped[str] = mapped_column(String(20), nullable=False, default="see-also")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class NoteSourceModel(Base):
    """Pivot table: maps notes to source documents (many-to-many).

    NoteModel.document_id (single nullable FK) is kept for backward compatibility.
    New multi-document source linkage is stored here.
    Composite PK (note_id, document_id) enforces uniqueness without a surrogate key.
    note_id has FK+cascade; document_id is a plain string (matching NoteModel.document_id
    pattern -- no FK to documents to avoid constraint failures when documents are deleted
    asynchronously or in test scenarios).
    """

    __tablename__ = "note_sources"

    note_id: Mapped[str] = mapped_column(
        String, ForeignKey("notes.id", ondelete="CASCADE"), primary_key=True
    )
    document_id: Mapped[str] = mapped_column(String, primary_key=True)
    added_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class PredictionEventModel(Base):
    """Records each Predict-then-Run attempt by the user.

    strip() comparison is used for prediction_correct:
      expected='hello' vs actual='hello\\n' yields correct=True
      (trailing newlines are normalized).

    chunk_id is nullable because the PredictPanel is section-scoped.
    code_content is truncated to 2000 chars at write time.
    document_id has no FK constraint (same pattern as review_events).
    """

    __tablename__ = "prediction_events"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    chunk_id: Mapped[str | None] = mapped_column(String, nullable=True)
    document_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    code_content: Mapped[str] = mapped_column(Text, nullable=False)
    expected: Mapped[str] = mapped_column(Text, nullable=False)
    actual: Mapped[str] = mapped_column(Text, nullable=False)
    correct: Mapped[bool] = mapped_column(Boolean, nullable=False)
    language: Mapped[str] = mapped_column(String(50), nullable=False, default="python")
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )


class ChatSuggestionHistoryModel(Base):
    """Tracks shown/asked chat suggestion pills for Bloom-progressive dedup"""

    __tablename__ = "chat_suggestion_history"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    suggestion_text: Mapped[str] = mapped_column(Text, nullable=False)
    bloom_level: Mapped[int] = mapped_column(Integer, nullable=False)
    was_asked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    shown_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )
    session_id: Mapped[str | None] = mapped_column(String, nullable=True)


class RecommendationFeedbackModel(Base):
    __tablename__ = "recommendation_feedback"
    __table_args__ = (
        UniqueConstraint("kind", "target_type", "target_ref", name="uq_reco_kind_target"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    target_type: Mapped[str] = mapped_column(String, nullable=False)
    target_ref: Mapped[str] = mapped_column(String, nullable=False)
    shown_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_shown_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    dismissed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    acted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


# Engagement: Streaks, XP, Achievements, Focus Sessions


class StudyStreakModel(Base):
    """Tracks daily study streak and freeze tokens for the local user."""

    __tablename__ = "study_streaks"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    current_streak: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    longest_streak: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_study_date: Mapped[datetime | None] = mapped_column(Date, nullable=True)
    streak_freezes_available: Mapped[int] = mapped_column(Integer, nullable=False, default=2)
    streak_freezes_used_this_week: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    week_start_date: Mapped[datetime | None] = mapped_column(Date, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )


class XPLedgerModel(Base):
    """Individual XP award events -- append-only ledger."""

    __tablename__ = "xp_ledger"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    action: Mapped[str] = mapped_column(String(50), nullable=False, index=True)
    xp_amount: Mapped[int] = mapped_column(Integer, nullable=False)
    detail_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )


class AchievementModel(Base):
    """Tracks unlock state and progress for each achievement."""

    __tablename__ = "achievements"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    key: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    icon_name: Mapped[str] = mapped_column(String(50), nullable=False, default="trophy")
    category: Mapped[str] = mapped_column(String(50), nullable=False)
    progress_current: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    progress_target: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    unlocked_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )


class PomodoroSessionModel(Base):
    """A Pomodoro focus interval owned by the global header timer; the one focus-session record.

    Status state machine: active -> paused -> active -> completed | abandoned.
    goal_id is a free-form string until adds the learning_goals FK.
    """

    __tablename__ = "pomodoro_sessions"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    started_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    focus_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=25)
    break_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    # active|paused|completed|abandoned
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active", index=True)
    # read|recall|write|explore|none
    surface: Mapped[str] = mapped_column(String(16), nullable=False, default="none")
    document_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    deck_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    goal_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    paused_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    pause_accumulated_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC), index=True
    )


class ChatSessionModel(Base):
    """Persisted chat thread. One row per conversation."""

    __tablename__ = "chat_sessions"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    title: Mapped[str] = mapped_column(String, nullable=False, default="New chat")
    # 'single' or 'all' -- scope at time of session creation; preserved per session
    scope: Mapped[str] = mapped_column(String(16), nullable=False, default="all")
    # JSON list of document ids the session is bound to (empty for scope='all')
    document_ids: Mapped[list] = mapped_column(JSON, default=list)
    # Optional preferred model for the session (null = use global default)
    model: Mapped[str | None] = mapped_column(String, nullable=True)
    # Whether the title was auto-generated by LLM (so we don't overwrite a user rename)
    title_auto: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC), index=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )
    last_message_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC), index=True
    )


class ChatMessageModel(Base):
    """Single user/assistant turn within a chat session."""

    __tablename__ = "chat_messages"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    session_id: Mapped[str] = mapped_column(
        String, ForeignKey("chat_sessions.id"), nullable=False, index=True
    )
    role: Mapped[str] = mapped_column(String(16), nullable=False)  # 'user' | 'assistant'
    content: Mapped[str] = mapped_column(Text, nullable=False)
    # Optional structured payload for assistant turns: citations, confidence, web_sources, etc.
    extra: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC), index=True
    )


class TimeOnTaskModel(Base):
    """One continuous stretch of foreground attention on one thing.

    What this measures, exactly: the surface was mounted and the tab was
    visible, sampled by a client heartbeat. It is not proof of attention, and
    the Progress surface must say so rather than call it "time studied".

    A row is an *interval*, not a beat. Each heartbeat extends the open interval
    for its (activity, member_id) when the gap since the last beat is small
    enough to be continuous, and starts a new row when it is not -- so a session
    costs about one row instead of one per sample, and a gap the user spent away
    is never credited to anything.

    `started_at` is UTC and buckets are computed at query time, matching
    EngagementService: the timezone offset can change and the raw instant stays
    true. An interval spanning local midnight is attributed to the day it began.
    """

    __tablename__ = "time_on_task"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    # 'document' | 'note' | 'review' | 'study'
    activity: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    # The document/note/session the time was spent on; null where the activity
    # has no single member.
    member_id: Mapped[str | None] = mapped_column(String, nullable=True)
    started_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC), index=True
    )
    last_beat_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )
    seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class ContentActivityModel(Base):
    """Last *meaningful* interaction per (member_id, member_type).

    Distinct from documents.last_accessed_at (which bumps on any open click);
    this column drives the "recently touched" hub feed where pure clicks
    must NOT bump (plan 2E.8). Only ActivityService writes here.
    """

    __tablename__ = "content_activity"

    # 'document' | 'note' (extensible to other content types in future)
    member_type: Mapped[str] = mapped_column(String(16), primary_key=True)
    member_id: Mapped[str] = mapped_column(String, primary_key=True)
    last_meaningful_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC), index=True
    )


class DeviceModel(Base):
    """A paired device. Only the token's SHA-256 is stored; the token is shown once.

    Revoking keeps the row, so the list says which device was cut off and when. The default
    library's table is the registry: a device's requests run in its `library` (#388).
    """

    __tablename__ = "devices"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    library: Mapped[str] = mapped_column(
        String(63), nullable=False, default=DEFAULT_LIBRARY, server_default=DEFAULT_LIBRARY
    )
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    # What the device may do (`DeviceScope`); devices paired before 0.19.0 got the defaults.
    scopes: Mapped[list] = mapped_column(
        JSON,
        nullable=False,
        default=lambda: list(DEFAULT_DEVICE_SCOPES),
        # The literal the migration wrote, so a later default never rewrites the schema.
        server_default='["read", "notes:write", "reviews:write"]',
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class ChangeLogModel(Base):
    """A note's or document's newest write, or its deletion: one row each (#450).

    Written only by the triggers below, in the writing transaction, so Core bulk statements and
    raw SQL are recorded too. A newer change replaces the older row with a larger `seq`.
    """

    __tablename__ = "change_log"
    __table_args__ = (
        UniqueConstraint("entity", "entity_id", name="uq_change_log_entity"),
        {"sqlite_autoincrement": True},
    )

    seq: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    entity: Mapped[str] = mapped_column(String(16), nullable=False)
    entity_id: Mapped[str] = mapped_column(String, nullable=False)
    op: Mapped[str] = mapped_column(String(8), nullable=False)  # upsert | delete
    at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, server_default=text("CURRENT_TIMESTAMP")
    )


class ChangeFeedStateModel(Base):
    """The library's change-feed epoch, and the oldest cursor its pruned tombstones still answer.

    One row. A restored library gets a new epoch, so a client's cursor from the old one resyncs.
    """

    __tablename__ = "change_feed_state"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    epoch: Mapped[str] = mapped_column(String(36), nullable=False)
    horizon_seq: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")


# The columns a client shows; a write that touches none of them (last_accessed_at, a content hash)
# is not a change. The migration that created these triggers keeps its own frozen copy.
CHANGE_FEED_TABLES: dict[str, tuple[str, tuple[str, ...]]] = {
    "documents": (
        "document",
        (
            "title",
            "format",
            "stage",
            "tags",
            "word_count",
            "page_count",
            "chapter_count",
            "error_message",
            "form",
            "domain",
            "register",
            "is_favorite",
        ),
    ),
    "notes": (
        "note",
        (
            "document_id",
            "chunk_id",
            "section_id",
            "content",
            "tags",
            "group_name",
            "title",
            "description",
            "archived",
            "is_favorite",
        ),
    ),
}


def change_feed_triggers(table: str) -> list[str]:
    """Delete then insert, never INSERT OR REPLACE: an outer statement's OR clause overrides a
    trigger's, so `INSERT OR IGNORE INTO notes` would turn the record into a silent no-op."""
    entity, columns = CHANGE_FEED_TABLES[table]

    def record(row: str, op: str) -> str:
        return (
            f"DELETE FROM change_log WHERE entity = '{entity}' AND entity_id = {row}.id; "  # noqa: S608 -- constants, never input
            f"INSERT INTO change_log (entity, entity_id, op, at) "
            f"VALUES ('{entity}', {row}.id, '{op}', CURRENT_TIMESTAMP);"
        )

    return [
        f"CREATE TRIGGER IF NOT EXISTS change_feed_{table}_insert AFTER INSERT ON {table} "
        f"BEGIN {record('NEW', 'upsert')} END",
        f"CREATE TRIGGER IF NOT EXISTS change_feed_{table}_update "
        f"AFTER UPDATE OF {', '.join(columns)} ON {table} BEGIN {record('NEW', 'upsert')} END",
        f"CREATE TRIGGER IF NOT EXISTS change_feed_{table}_delete AFTER DELETE ON {table} "
        f"BEGIN {record('OLD', 'delete')} END",
    ]


for _table in CHANGE_FEED_TABLES:
    for _ddl in change_feed_triggers(_table):
        event.listen(Base.metadata.tables[_table], "after_create", DDL(_ddl))


class IdempotencyKeyModel(Base):
    """A write a client may retry, keyed by its `Idempotency-Key` (#451).

    Reserved before the write runs (`status_code` NULL), completed with the response, so a retry
    of the same request replays it and a concurrent duplicate is refused rather than run twice.
    """

    __tablename__ = "idempotency_keys"

    principal: Mapped[str] = mapped_column(String(80), primary_key=True)
    key: Mapped[str] = mapped_column(String(200), primary_key=True)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    body: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )


class QuizModel(Base):
    """One quiz a learner asked for: its scope, its settings and how far its build has got."""

    __tablename__ = "quizzes"
    __table_args__ = (
        CheckConstraint(
            "difficulty IN ('easy', 'medium', 'hard', 'adaptive')", name="ck_quizzes_difficulty"
        ),
        CheckConstraint("mode IN ('practice', 'exam')", name="ck_quizzes_mode"),
        CheckConstraint(
            "question_kinds IN ('single', 'multi', 'mixed', 'recall')",
            name="ck_quizzes_question_kinds",
        ),
        CheckConstraint(
            "status IN ('building', 'ready', 'complete', 'error')", name="ck_quizzes_status"
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(
        String, ForeignKey("documents.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # document | chapter | section; scope_ref is the id the type names
    scope_type: Mapped[str] = mapped_column(String, nullable=False)
    scope_ref: Mapped[str] = mapped_column(String, nullable=False)
    difficulty: Mapped[str] = mapped_column(String, nullable=False)
    mode: Mapped[str] = mapped_column(String, nullable=False)
    question_count: Mapped[int] = mapped_column(Integer, nullable=False)
    question_kinds: Mapped[str] = mapped_column(String, nullable=False)
    status: Mapped[str] = mapped_column(String, nullable=False)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    session_id: Mapped[str | None] = mapped_column(String, nullable=True)
    retake_of: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class QuizItemModel(Base):
    """A question and its options, kept as a bank so a retake or a second quiz starts at once."""

    __tablename__ = "quiz_items"
    __table_args__ = (
        CheckConstraint("kind IN ('single', 'multi', 'recall')", name="ck_quiz_items_kind"),
        CheckConstraint(
            "difficulty IN ('easy', 'medium', 'hard')", name="ck_quiz_items_difficulty"
        ),
        CheckConstraint(
            "support_check IN ('unchecked', 'supported', 'unsupported')",
            name="ck_quiz_items_support_check",
        ),
        CheckConstraint("origin IN ('model', 'cards')", name="ck_quiz_items_origin"),
        Index("ix_quiz_items_scope", "document_id", "section_id"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True)
    document_id: Mapped[str] = mapped_column(
        String, ForeignKey("documents.id", ondelete="CASCADE"), nullable=False
    )
    section_id: Mapped[str | None] = mapped_column(String, nullable=True)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    # A level is what the wrong options do; a recall item has none and no level.
    difficulty: Mapped[str | None] = mapped_column(String, nullable=True)
    stem: Mapped[str] = mapped_column(Text, nullable=False)
    # The chunks that reached the prompt (I-35).
    source_chunk_ids: Mapped[list] = mapped_column(JSON, nullable=False)
    flashcard_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("flashcards.id", ondelete="SET NULL"), nullable=True, index=True
    )
    model: Mapped[str | None] = mapped_column(String, nullable=True)
    # model: written by a model from a passage; cards: assembled from grounded cards without one
    origin: Mapped[str] = mapped_column(String, nullable=False, default="model")
    support_check: Mapped[str] = mapped_column(String, nullable=False, default="unchecked")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class QuizOptionModel(Base):
    __tablename__ = "quiz_options"
    __table_args__ = (
        CheckConstraint(
            "trap IS NULL OR trap IN ('near_miss_detail', 'swapped_relation', 'overgeneralised', "
            "'wrong_condition', 'related_but_different', 'common_misconception')",
            name="ck_quiz_options_trap",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True)
    item_id: Mapped[str] = mapped_column(
        String, ForeignKey("quiz_items.id", ondelete="CASCADE"), nullable=False, index=True
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    is_correct: Mapped[bool] = mapped_column(Boolean, nullable=False)
    explanation: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # Right options only: a verbatim span of the passage.
    evidence_quote: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Wrong options only: the kind of mistake the option sets up.
    trap: Mapped[str | None] = mapped_column(String, nullable=True)
    # Wrong options only: cosine to the nearest right option.
    key_similarity: Mapped[float | None] = mapped_column(Float, nullable=True)


class QuizQuestionModel(Base):
    __tablename__ = "quiz_questions"

    quiz_id: Mapped[str] = mapped_column(
        String, ForeignKey("quizzes.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(Integer, primary_key=True)
    item_id: Mapped[str] = mapped_column(
        String, ForeignKey("quiz_items.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # Option ids in the order this quiz shows them, shuffled in code.
    option_order: Mapped[list] = mapped_column(JSON, nullable=False)


class QuizAttemptModel(Base):
    __tablename__ = "quiz_attempts"
    __table_args__ = (
        UniqueConstraint("quiz_id", "position", name="uq_quiz_attempts_question"),
        CheckConstraint(
            "confidence IS NULL OR confidence IN ('sure', 'think', 'guess')",
            name="ck_quiz_attempts_confidence",
        ),
        CheckConstraint(
            "outcome IN ('correct', 'partial', 'wrong')", name="ck_quiz_attempts_outcome"
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True)
    quiz_id: Mapped[str] = mapped_column(
        String, ForeignKey("quizzes.id", ondelete="CASCADE"), nullable=False
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    item_id: Mapped[str] = mapped_column(
        String, ForeignKey("quiz_items.id", ondelete="CASCADE"), nullable=False, index=True
    )
    selected_option_ids: Mapped[list] = mapped_column(JSON, nullable=False)
    # A recall answer: what the learner wrote, and the grader's verdict on the part of it that
    # was theirs (correct, missing and wrong points, the quote, what was set aside as supplied).
    answer_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    grading: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    confidence: Mapped[str | None] = mapped_column(String, nullable=True)
    outcome: Mapped[str] = mapped_column(String, nullable=False)
    score: Mapped[float] = mapped_column(Float, nullable=False)
    time_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    answered_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))


class StudyArmModel(Base):
    """Which arm of a study feature a section was put in, at random, once (#627).

    Never reassigned: a section that changed arm would count its cards on both sides. `unit_id`
    is what the arm was drawn for (a chapter, or the section itself): sections drawn together
    are one unit of variance.
    """

    __tablename__ = "study_arms"
    __table_args__ = (
        CheckConstraint("arm IN ('on', 'off')", name="ck_study_arms_arm"),
        Index("ix_study_arms_document", "document_id"),
    )

    feature: Mapped[str] = mapped_column(String(32), primary_key=True)
    section_id: Mapped[str] = mapped_column(String, primary_key=True)
    unit_id: Mapped[str] = mapped_column(String, nullable=False)
    document_id: Mapped[str] = mapped_column(
        String, ForeignKey("documents.id", ondelete="CASCADE"), nullable=False
    )
    arm: Mapped[str] = mapped_column(String(3), nullable=False)
    assigned_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC)
    )


class CardStateEventModel(Base):
    """What a card's schedule became, and why: append-only, never deleted (#453).

    One row per review (its rating and the scheduler's output) and per change to the schedule
    that is not a review (a card created, held cards released, a card archived), so a later merge
    replays from where two devices diverged instead of overwriting the card. `review_events`
    stays the activity record (streaks, XP, accuracy) and is not this log.
    """

    __tablename__ = "card_state_events"
    __table_args__ = (
        Index("idx_card_state_events_card", "flashcard_id", "id"),
        {"sqlite_autoincrement": True},
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    flashcard_id: Mapped[str] = mapped_column(String, nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)  # baseline|created|review|state
    rating: Mapped[str | None] = mapped_column(String(8), nullable=True)
    state: Mapped[str | None] = mapped_column(String, nullable=True)
    step: Mapped[int | None] = mapped_column(Integer, nullable=True)
    stability: Mapped[float | None] = mapped_column(Float, nullable=True)
    difficulty: Mapped[float | None] = mapped_column(Float, nullable=True)
    due_date: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    last_review: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    reps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    lapses: Mapped[int | None] = mapped_column(Integer, nullable=True)
    device_id: Mapped[str | None] = mapped_column(String, nullable=True)
    client_seq: Mapped[int | None] = mapped_column(Integer, nullable=True)
    at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, server_default=text("CURRENT_TIMESTAMP")
    )


# A review is logged by `FSRSService.schedule`, with its rating; every other change to a card's
# schedule by trigger, so a bulk release or an ORM archive cannot skip the log. Only the
# scheduler writes `last_review` and `reps`, which is how the update trigger tells the two
# apart: a review merged into the past (#458) leaves `last_review` as it was, never `reps`.
_CARD_STATE_COLUMNS = (
    "flashcard_id, kind, state, step, stability, difficulty, due_date, last_review, reps, lapses"
)


def card_state_triggers() -> list[str]:
    def snapshot(kind: str) -> str:
        return (
            f"INSERT INTO card_state_events ({_CARD_STATE_COLUMNS}) VALUES (NEW.id, '{kind}', "  # noqa: S608 -- constants, never input
            "NEW.fsrs_state, NEW.fsrs_step, NEW.fsrs_stability, NEW.fsrs_difficulty, "
            "NEW.due_date, NEW.last_review, NEW.reps, NEW.lapses);"
        )

    return [
        "CREATE TRIGGER IF NOT EXISTS card_state_created AFTER INSERT ON flashcards "
        f"BEGIN {snapshot('created')} END",
        "CREATE TRIGGER IF NOT EXISTS card_state_changed "
        "AFTER UPDATE OF fsrs_state, fsrs_step, fsrs_stability, fsrs_difficulty, due_date "
        "ON flashcards WHEN NEW.last_review IS OLD.last_review AND NEW.reps IS OLD.reps "
        f"BEGIN {snapshot('state')} END",
    ]


for _ddl in card_state_triggers():
    event.listen(Base.metadata.tables["flashcards"], "after_create", DDL(_ddl))
