"""`/api/<path>` answered as `/<path>` where the routes are at the root (full mode, `make dev`).

The phone app asks every server under /api, as the desktop app and a production server serve
it (#535); `make dev` serves at the root, so a phone paired with it got 404s, and its pairing
request was refused as a tokenless remote call. Nothing in full mode is routed under /api, so
the alias is unambiguous.

Innermost, after `RequestAuthMiddleware`: a media link is signed for, and checked against, the
path the phone asked for, /api included (`services/media_links.py`); only routing sees it bare.
"""

from __future__ import annotations

from starlette.types import ASGIApp, Receive, Scope, Send

API_ALIAS = "/api"
_RAW_ALIAS = API_ALIAS.encode()


def strip_alias(path: str) -> str | None:
    """The path without the alias, or None when it is not under it ("/apix" is not)."""
    if path == API_ALIAS:
        return "/"
    if path.startswith(API_ALIAS + "/"):
        return path[len(API_ALIAS) :]
    return None


class ApiPrefixAlias:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] in ("http", "websocket"):
            bare = strip_alias(scope["path"])
            if bare is not None:
                raw = scope.get("raw_path")
                scope = {
                    **scope,
                    "path": bare,
                    "raw_path": raw[len(_RAW_ALIAS) :] or b"/" if raw else bare.encode(),
                }
        await self.app(scope, receive, send)
