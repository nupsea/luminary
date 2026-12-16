"""Signed media links (#535): a GET of the one signed media path, for ten minutes, until revoked.

An admitted link reaches the route, which answers 404 for the unknown ids used here; a refused
one stops at the middleware with 401 or 403.
"""

import time

import pytest
from fastapi.routing import APIRoute
from httpx import ASGITransport, AsyncClient

import app.services.devices as devices
from app.main import app
from app.runtime.request_auth import RequestAuthMiddleware, accepts_link
from app.services import media_links

OWN = "http://127.0.0.1:7820"
PHONE = {"Origin": "https://phone.example"}
IMAGE = "/images/no-such-image/raw"

LINK_ROUTES = {
    ("GET", "/documents/{document_id}/asset/{asset_path:path}"),
    ("GET", "/documents/{document_id}/audio"),
    ("GET", "/documents/{document_id}/cover"),
    ("GET", "/documents/{document_id}/file"),
    ("GET", "/documents/{document_id}/video"),
    ("GET", "/images/local/{doc_id}/{filename}"),
    ("GET", "/images/{image_id}/raw"),
    ("HEAD", "/documents/{document_id}/asset/{asset_path:path}"),
}


@pytest.fixture(autouse=True)
def _fresh_pairing_state():
    devices._active_code = None
    devices._attempts.clear()
    yield
    devices._active_code = None
    devices._attempts.clear()


@pytest.fixture
async def local(memory_db):
    async with AsyncClient(transport=ASGITransport(app=app), base_url=OWN) as c:
        yield c


@pytest.fixture
async def phone(memory_db):
    """The phone as the server sees it through tailscale serve: beyond loopback, over TLS."""
    served = RequestAuthMiddleware(
        app,
        api_prefix="",
        app_origins=frozenset(),
        pair_path="/devices/pair",
        remote_needs_token=True,
    )
    transport = ASGITransport(app=served, client=("100.64.0.7", 51000))
    async with AsyncClient(transport=transport, base_url="https://luminary.tail.ts.net") as c:
        yield c


async def _pair(local: AsyncClient) -> tuple[str, dict[str, str]]:
    code = (await local.post("/devices/pairing-code")).json()["code"]
    resp = await local.post("/devices/pair", json={"code": code, "name": "phone"}, headers=PHONE)
    assert resp.status_code == 201, resp.text
    return resp.json()["device_id"], {"Authorization": f"Bearer {resp.json()['token']}"}


async def _link(phone: AsyncClient, bearer: dict[str, str], path: str) -> str:
    resp = await phone.post("/media-links", json={"paths": [path]}, headers=bearer)
    assert resp.status_code == 200, resp.text
    (link,) = resp.json()["links"]
    assert link["path"] == path
    return link["sig"]


def test_every_route_a_link_reads_is_one_this_test_names():
    declared = {
        (method, route.path)
        for route in app.routes
        if isinstance(route, APIRoute) and accepts_link(route)
        for method in route.methods
    }
    assert declared == LINK_ROUTES


async def test_a_link_admits_a_get_of_its_path_without_the_token(local, phone):
    _, bearer = await _pair(local)
    sig = await _link(phone, bearer, IMAGE)

    assert (await phone.get(IMAGE, params={"sig": sig})).status_code == 404
    assert (await phone.get(IMAGE)).status_code == 401


async def test_a_link_for_one_path_does_not_open_another(local, phone):
    _, bearer = await _pair(local)
    sig = await _link(phone, bearer, IMAGE)

    resp = await phone.get("/images/another-image/raw", params={"sig": sig})
    assert resp.status_code == 401


async def test_a_percent_encoded_path_is_signed_as_the_server_sees_it(local, phone):
    _, bearer = await _pair(local)
    path = "/images/an%20image/raw"
    sig = await _link(phone, bearer, path)

    assert (await phone.get(path, params={"sig": sig})).status_code == 404


async def test_an_expired_link_is_refused(local, phone):
    device_id, _ = await _pair(local)
    sig, _ = media_links.sign(device_id, IMAGE, now=time.time() - media_links.LINK_TTL_S - 1)

    resp = await phone.get(IMAGE, params={"sig": sig})
    assert resp.status_code == 401
    assert "expired" in resp.json()["detail"]


async def test_an_expiry_this_server_would_not_sign_is_refused(local, phone):
    device_id, _ = await _pair(local)
    sig, _ = media_links.sign(device_id, IMAGE, now=time.time() + 3600)

    assert (await phone.get(IMAGE, params={"sig": sig})).status_code == 401


@pytest.mark.parametrize("tamper", ["device", "expiry", "mac", "shape"])
async def test_a_forged_link_is_refused(local, phone, tamper):
    device_id, bearer = await _pair(local)
    sig = await _link(phone, bearer, IMAGE)
    dev, exp, mac = sig.split(".")
    # Always a different last character: an id that already ends in "0" made this no forgery.
    other_id = device_id[:-1] + ("1" if device_id.endswith("0") else "0")
    forged = {
        "device": f"{other_id}.{exp}.{mac}",
        "expiry": f"{dev}.{int(exp) - 1}.{mac}",
        "mac": f"{dev}.{exp}.{mac[:-2]}AA",
        "shape": f"{dev}.{exp}",
    }[tamper]

    assert (await phone.get(IMAGE, params={"sig": forged})).status_code == 401


async def test_revoking_the_device_voids_its_links_at_once(local, phone):
    device_id, bearer = await _pair(local)
    sig = await _link(phone, bearer, IMAGE)

    assert (await local.delete(f"/devices/{device_id}")).status_code == 204
    assert (await phone.get(IMAGE, params={"sig": sig})).status_code == 401


async def test_a_link_reads_no_route_that_does_not_take_one(local, phone):
    _, bearer = await _pair(local)
    sig = await _link(phone, bearer, "/notes")

    resp = await phone.get("/notes", params={"sig": sig})
    assert resp.status_code == 403
    assert resp.json()["detail"] == "A media link only reads the media it was signed for."


async def test_a_link_cannot_ask_for_more_links(local, phone):
    _, bearer = await _pair(local)
    sig = await _link(phone, bearer, "/media-links")

    resp = await phone.post("/media-links", params={"sig": sig}, json={"paths": [IMAGE]})
    assert resp.status_code == 403


async def test_a_link_over_plain_http_from_beyond_loopback_is_refused(local, phone):
    _, bearer = await _pair(local)
    sig = await _link(phone, bearer, IMAGE)
    served = RequestAuthMiddleware(
        app,
        api_prefix="",
        app_origins=frozenset(),
        pair_path="/devices/pair",
        remote_needs_token=True,
    )
    transport = ASGITransport(app=served, client=("100.64.0.7", 51000))
    async with AsyncClient(transport=transport, base_url="http://luminary.tail.ts.net") as plain:
        assert (await plain.get(IMAGE, params={"sig": sig})).status_code == 403


async def test_only_a_paired_device_asks_for_links(local):
    resp = await local.post("/media-links", json={"paths": [IMAGE]})
    assert resp.status_code == 422


@pytest.mark.parametrize("path", ["images/x/raw", "/images/x/raw?sig=a", "/a#b"])
async def test_a_link_is_for_a_bare_path(local, phone, path):
    _, bearer = await _pair(local)
    resp = await phone.post("/media-links", json={"paths": [path]}, headers=bearer)
    assert resp.status_code == 422
