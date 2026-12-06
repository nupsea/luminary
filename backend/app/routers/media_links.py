"""Signed media links for a paired device (#535).

Routes: POST /media-links

Always registered, like devices: it is how a paired device loads media without its token.
"""

from datetime import UTC, datetime

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.runtime.request_auth import device_scope
from app.services import media_links

router = APIRouter(prefix="/media-links", tags=["media-links"])


class MediaLinksRequest(BaseModel):
    # Paths as the device will request them, API prefix included; one document's images at once.
    paths: list[str] = Field(..., min_length=1, max_length=500)


class MediaLink(BaseModel):
    path: str
    # Sent as `?sig=` on a GET of `path`.
    sig: str


class MediaLinksResponse(BaseModel):
    expires_at: datetime
    links: list[MediaLink]


@router.post("", response_model=MediaLinksResponse, dependencies=[device_scope("read")])
async def create_media_links(req: MediaLinksRequest, request: Request) -> MediaLinksResponse:
    principal = getattr(request.state, "principal", None)
    sigs, expires = media_links.sign_for(principal, req.paths)
    return MediaLinksResponse(
        expires_at=datetime.fromtimestamp(expires, UTC),
        links=[MediaLink(path=p, sig=s) for p, s in zip(req.paths, sigs, strict=True)],
    )
