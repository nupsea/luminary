"""JSON goes compressed to a client that accepts gzip; streams and media pass untouched."""

import gzip
import json

from httpx import ASGITransport, AsyncClient
from starlette.applications import Starlette
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.routing import Route

from app.runtime.json_gzip import COMPRESS_FROM_BYTES, JsonGzip

BIG = {"items": [{"id": i, "title": f"Document {i}"} for i in range(200)]}


async def big(_):
    return JSONResponse(BIG)


async def small(_):
    return JSONResponse({"ok": True})


async def pdf(_):
    return Response(b"%PDF" + b"0" * 5000, media_type="application/pdf")


async def stream(_):
    async def events():
        yield b"data: one\n\n"
        yield b"data: two\n\n"

    return StreamingResponse(events(), media_type="text/event-stream")


async def encoded(_):
    body = gzip.compress(json.dumps(BIG).encode())
    return Response(body, media_type="application/json", headers={"Content-Encoding": "gzip"})


APP = JsonGzip(
    Starlette(
        routes=[
            Route("/big", big),
            Route("/small", small),
            Route("/pdf", pdf),
            Route("/stream", stream),
            Route("/encoded", encoded),
        ]
    )
)
GZIP = {"Accept-Encoding": "gzip"}


def _client() -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=APP), base_url="http://test")


async def test_a_large_json_body_goes_compressed_and_reads_back_the_same():
    async with _client() as c:
        resp = await c.get("/big", headers=GZIP)
    assert resp.headers["content-encoding"] == "gzip"
    assert int(resp.headers["content-length"]) < len(json.dumps(BIG)) / 3
    assert "Accept-Encoding" in resp.headers["vary"]
    assert resp.json() == BIG


async def test_a_small_body_or_a_client_without_gzip_gets_it_plain():
    async with _client() as c:
        small_resp = await c.get("/small", headers=GZIP)
        plain = await c.get("/big", headers={"Accept-Encoding": "identity"})
    assert "content-encoding" not in small_resp.headers
    assert len(json.dumps({"ok": True})) < COMPRESS_FROM_BYTES
    assert "content-encoding" not in plain.headers and plain.json() == BIG


async def test_media_streams_and_already_encoded_bodies_pass_untouched():
    async with _client() as c:
        media = await c.get("/pdf", headers=GZIP)
        events = await c.get("/stream", headers=GZIP)
        done = await c.get("/encoded", headers=GZIP)
    assert "content-encoding" not in media.headers and media.content.startswith(b"%PDF")
    assert "content-encoding" not in events.headers
    assert events.text == "data: one\n\ndata: two\n\n"
    assert done.json() == BIG
