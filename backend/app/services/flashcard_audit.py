"""FlashcardAuditService -- Bloom's taxonomy coverage analysis and gap fill

Analyzes the distribution of bloom_level values across sections for a document
and generates missing-level cards for under-covered sections.
"""

import asyncio
import logging
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import FlashcardModel
from app.repos.deck_stats_repo import DeckStatsRepo
from app.repos.document_repo import DocumentRepo
from app.repos.flashcard_repo import FlashcardRepo
from app.services.flashcard import _parse_llm_response
from app.services.flashcard_parsers import card_rejection, grounding_state
from app.services.flashcard_pipeline import add_cards, item_text, new_card
from app.services.flashcard_prompts import bloom_from
from app.services.llm import get_llm_service
from app.types import BloomGap, BloomSectionStat, CoverageReport

logger = logging.getLogger(__name__)

# Level-specific prompt additions for gap fill (appended to TECH_FLASHCARD_SYSTEM).
# Plain-language shape, never the taxonomy label (I-28): the dict key is the level
# the code is filling a gap at, and only the sentence reaches the model. A label
# is not a specification -- the model pattern-matches the word to the register it
# has seen it in, which is how naming levels produced exam papers elsewhere.
_BLOOM_LEVEL_INSTRUCTIONS: dict[int, str] = {
    2: "Ask the reader to put this idea in their own words, or to say what it means.",
    3: "Ask how this idea would work out in one concrete, realistic situation.",
    4: (
        "Ask how two parts of this material relate, or why the text chose one "
        "approach over another."
    ),
    5: ("Ask where this approach breaks down, or what it costs, and why that trade-off was made."),
    6: (
        "Ask the reader to put together something the text does not state "
        "outright, using what it does say."
    ),
}

# Enough of a section to quote from without blowing a local model's context on a
# single gap-fill card. Matches `flashcard._CHUNK_CHAR_LIMIT` in intent.
_SECTION_CHAR_LIMIT = 6000

_AUDIT_FILL_SYSTEM = (
    "You are a learning assistant writing a single flashcard. "
    "Output a JSON array starting with [ and ending with ]. "
    'Each element: {"question": "...", "answer": "...", '
    '"source_excerpt": "...", "flashcard_type": "..."}. '
    "flashcard_type must be one of: definition, syntax_recall, "
    "concept_explanation, analogy, code_completion, api_signature, "
    "trace, pattern_recognition, design_decision, complexity, implementation. "
    "Questions must be self-contained -- never use 'in this passage' or 'in this text'. "
    "source_excerpt must be copied word for word from the section text you are given. "
    "Write no explanation, preamble, or markdown fences. "
    "Return exactly one card."
)


class FlashcardAuditService:
    """Analyze Bloom's taxonomy coverage and fill gaps for a document's flashcard deck."""

    async def analyze_coverage(self, document_id: str, db: AsyncSession) -> CoverageReport:
        """Return a CoverageReport for all flashcards belonging to document_id.

        Cards with null chunk_id (source='note', 'gap', 'feynman') are excluded
        from section analysis via the JOIN -- this is intentional; they have no
        section context. Cards with null bloom_level are counted in total_cards
        but excluded from by_bloom_level and gap computation.
        """
        total_cards = len(await FlashcardRepo(db).all_for(document_id))
        rows = await DeckStatsRepo(db).bloom_by_section(document_id)

        # Build per-section stats
        by_section: dict[str, BloomSectionStat] = {}
        global_by_level: dict[int, int] = {}

        for bloom_level, section_id, section_heading in rows:
            level = bloom_level
            global_by_level[level] = global_by_level.get(level, 0) + 1

            if section_id not in by_section:
                by_section[section_id] = BloomSectionStat(
                    section_heading=section_heading,
                    by_bloom_level={},
                    has_level_3_plus=False,
                )
            stat = by_section[section_id]
            stat["by_bloom_level"][level] = stat["by_bloom_level"].get(level, 0) + 1
            if level >= 3:
                stat["has_level_3_plus"] = True

        # coverage_score = fraction of sections with >= 1 L3+ card
        # Guard against division by zero when no section has bloom-level data
        total_sections = len(by_section)
        sections_with_l3_plus = sum(1 for s in by_section.values() if s["has_level_3_plus"])
        coverage_score = 0.0 if total_sections == 0 else sections_with_l3_plus / total_sections

        # Gaps: sections missing any levels 1-6 AND lacking L3+ card
        # (only sections with zero L3+ cards are actionable)
        gaps: list[BloomGap] = []
        for section_id, stat in by_section.items():
            if stat["has_level_3_plus"]:
                continue
            present_levels = set(stat["by_bloom_level"].keys())
            missing = [lv for lv in range(1, 7) if lv not in present_levels]
            if missing:
                gaps.append(
                    BloomGap(
                        section_id=section_id,
                        section_heading=stat["section_heading"],
                        missing_bloom_levels=missing,
                    )
                )

        return CoverageReport(
            total_cards=total_cards,
            by_bloom_level=global_by_level,
            by_section=by_section,
            coverage_score=coverage_score,
            gaps=gaps,
        )

    async def fill_gaps(
        self,
        document_id: str,
        gaps: list[BloomGap],
        db: AsyncSession,
    ) -> int:
        """Generate missing-level flashcards for each gap section.

        For each gap section and each missing bloom level, calls the LLM with a
        level-specific prompt to generate one card at that level. LLM calls run
        concurrently (bounded by a semaphore of 3); DB writes are sequential to
        avoid AsyncSession concurrent-access violations.

        Returns the total number of cards created.
        """
        if not gaps:
            return 0

        # Read before the concurrent calls, which cannot share the session. Without the text the
        # model would invent every quote.
        section_text: dict[str, str] = {}
        first_chunk: dict[str, str | None] = {}
        for gap in gaps:
            section_id = gap["section_id"]
            chunks = await DocumentRepo(db).chunks_in_section(section_id, document_id)
            section_text[section_id] = "\n\n".join(c.text for c in chunks if c.text)
            first_chunk[section_id] = chunks[0].id if chunks else None

        # Level 1 recall cards usually exist already.
        wanted = [
            (gap, level) for gap in gaps for level in gap["missing_bloom_levels"] if level >= 2
        ]
        if not wanted:
            return 0

        llm_sem = asyncio.Semaphore(3)

        async def _bounded(gap: BloomGap, level: int) -> list[dict]:
            async with llm_sem:
                return await _write_gap_card(
                    document_id, gap["section_heading"], section_text[gap["section_id"]], level
                )

        await db.commit()  # Release read locks to prevent WAL deadlocks during concurrent LLM calls
        results = await asyncio.gather(*[_bounded(gap, level) for gap, level in wanted])

        now = datetime.now(UTC)
        cards: list[FlashcardModel] = []
        for (gap, level), items in zip(wanted, results, strict=True):
            section_id = gap["section_id"]
            for item in items:
                card = _gap_card(now, item, section_text[section_id], level)
                if card is None:
                    continue
                card.document_id = document_id
                card.chunk_id = first_chunk[section_id]
                cards.append(card)

        await add_cards(cards, db)
        if cards:
            await db.commit()
            logger.info("fill_gaps created %d cards for document %s", len(cards), document_id)
        return len(cards)


async def _write_gap_card(document_id: str, heading: str, text: str, level: int) -> list[dict]:
    prompt = (
        f"Section: {heading}\n\n"
        f"Section text:\n{text[:_SECTION_CHAR_LIMIT]}\n\n"
        f"Target Bloom's level: {level}\n\n"
        f"Instruction: {_BLOOM_LEVEL_INSTRUCTIONS.get(level, '')}\n\n"
        "Generate exactly 1 flashcard as a JSON array."
    )
    raw = await get_llm_service().generate(
        prompt, system=_AUDIT_FILL_SYSTEM, stream=False, background=True
    )
    return _parse_llm_response(raw, document_id, expect="array")


def _gap_card(now: datetime, item: object, passage: str, level: int) -> FlashcardModel | None:
    """The card *item* describes, or None when the gate refuses it."""
    if not isinstance(item, dict):
        return None
    question = item_text(item, "question")
    answer = item_text(item, "answer")
    excerpt = item_text(item, "source_excerpt")
    verdict = card_rejection(question, answer, excerpt, passage)
    if verdict:
        logger.info("flashcard audit: dropped gap-fill card (%s): %r", verdict[1], question[:80])
        return None
    return new_card(
        now,
        source="audit",
        deck="bloom_gap",
        question=question,
        answer=answer,
        source_excerpt=excerpt,
        grounding=grounding_state(excerpt, passage),
        flashcard_type=str(item.get("flashcard_type", "concept_explanation")).strip(),
        # From the card's type (I-28: the prompt names no level), else the level being filled.
        bloom_level=bloom_from(item) or level,
    )


_audit_service: FlashcardAuditService | None = None


def get_flashcard_audit_service() -> FlashcardAuditService:
    global _audit_service  # noqa: PLW0603
    if _audit_service is None:
        _audit_service = FlashcardAuditService()
    return _audit_service
