"""Read the images a question asks about, when image analysis has not reached them yet.

Every other question is answered without waiting for image analysis; this is the exception.
"""

import logging
import time
from collections.abc import Sequence

from app.database import get_session_factory
from app.models import ImageModel
from app.repos.image_repo import ImageRepo
from app.services.image_enricher import read_image
from app.services.intent import asks_about_an_image
from app.services.llm_routing import refusal
from app.services.retriever import get_retriever
from app.types import ScoredChunk

logger = logging.getLogger(__name__)

# As many as an answer's prompt carries (synthesize._MAX_IMAGE_CONTEXT).
_MAX_FIGURES = 4
# No further image is started once this is spent: one takes seconds on a GPU, minutes on a CPU.
_READING_BUDGET_SECONDS = 60.0
_PASSAGES = 6


async def unread_figures(
    question: str, document_ids: Sequence[str], scope: str
) -> list[ImageModel]:
    """The unread images the question asks about: those beside the passages that match it."""
    if not asks_about_an_image(question) or refusal("vision") is not None:
        return []
    within = list(document_ids) if scope == "single" and document_ids else None
    async with get_session_factory()() as session:
        unread = await ImageRepo(session).undescribed_in(within)
    if not unread:
        return []
    if within is not None and len(unread) <= _MAX_FIGURES:
        return unread

    passages = await get_retriever().retrieve(question, within, k=_PASSAGES)
    return _beside(passages, unread)[:_MAX_FIGURES]


def _beside(passages: Sequence[ScoredChunk], images: Sequence[ImageModel]) -> list[ImageModel]:
    """The images anchored to one of the passages or on its page, best passage first."""
    rank: dict[str, int] = {}
    for i, passage in enumerate(passages):
        rank.setdefault(passage.chunk_id, i)
        if passage.page:  # 0 where the document has no pages
            rank.setdefault(f"{passage.document_id}:{passage.page}", i)

    def nearest(image: ImageModel) -> int:
        # ImageModel.page is 0-based; a passage's page is 1-based.
        page = f"{image.document_id}:{image.page + 1}"
        return min(rank.get(image.chunk_id or "", len(passages)), rank.get(page, len(passages)))

    return sorted((im for im in images if nearest(im) < len(passages)), key=nearest)


async def read_figures(images: Sequence[ImageModel]) -> list[str]:
    """Read the images now, best first; the ids of those that were read."""
    started = time.monotonic()
    read: list[str] = []
    for image in images:
        if read and time.monotonic() - started > _READING_BUDGET_SECONDS:
            break
        try:
            if await read_image(image):
                read.append(image.id)
        except Exception as exc:
            logger.warning("read_figures: image_id=%s could not be read: %s", image.id, exc)
            break
    logger.info("[perf] read %d image(s) in %.2fs", len(read), time.monotonic() - started)
    return read
