"""JSON responses sent gzip-compressed to a client that accepts it.

The phone pulls its notes, its document list, its due cards and each book's figure list as
JSON; uncompressed they were 100 to 300 KB each, and gzip takes 65 to 77% off. Only a JSON
body is touched, so the answer streams (SSE) are never held back and ranged audio and PDF are
never recompressed: the reasons `cached_json` compresses per response instead of a blanket
middleware. A response that already carries a Content-Encoding (`cached_json`'s) passes as is.
"""

from __future__ import annotations

import gzip

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

# Below this, gzip's header and the CPU cost outweigh what it saves.
COMPRESS_FROM_BYTES = 1024


def _accepts_gzip(scope: Scope) -> bool:
    return "gzip" in Headers(scope=scope).get("accept-encoding", "")


class JsonGzip:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not _accepts_gzip(scope):
            await self.app(scope, receive, send)
            return
        start: Message | None = None
        chunks: list[bytes] = []

        async def held(message: Message) -> None:
            nonlocal start
            if message["type"] == "http.response.start":
                headers = Headers(raw=message["headers"])
                json = headers.get("content-type", "").startswith("application/json")
                if json and "content-encoding" not in headers:
                    start = message
                    return
                await send(message)
                return
            if start is None or message["type"] != "http.response.body":
                await send(message)
                return
            chunks.append(message.get("body", b""))
            if message.get("more_body", False):
                return
            await send_whole(start, b"".join(chunks))

        async def send_whole(message: Message, body: bytes) -> None:
            headers = MutableHeaders(raw=message["headers"])
            headers.add_vary_header("Accept-Encoding")
            if len(body) >= COMPRESS_FROM_BYTES:
                body = gzip.compress(body, compresslevel=6)
                headers["Content-Encoding"] = "gzip"
                headers["Content-Length"] = str(len(body))
            await send(message)
            await send({"type": "http.response.body", "body": body})

        await self.app(scope, receive, held)
