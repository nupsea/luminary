"""Device auth and pairing: the 0.16.0 exit gate.

An unpaired origin or a revoked device is refused. Every test here that sends a foreign
`Origin` passes only while `RequestAuthMiddleware` is mounted and pairing works.
"""

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

import app.services.devices as devices
from app.main import app
from app.models import DeviceModel, SettingsModel
from app.runtime.request_auth import (
    DEV_APP_ORIGINS,
    RequestAuthMiddleware,
    is_loopback,
    needs_token,
)

OWN = "http://127.0.0.1:7820"
EVIL = {"Origin": "https://evil.example"}


@pytest.fixture(autouse=True)
def _no_active_code():
    devices._active_code = None
    devices._attempts.clear()
    yield
    devices._active_code = None
    devices._attempts.clear()


@pytest.fixture
async def client(memory_db):
    async with AsyncClient(transport=ASGITransport(app=app), base_url=OWN) as c:
        yield c


async def _pair(client: AsyncClient, name: str = "phone") -> tuple[str, str]:
    code = (await client.post("/devices/pairing-code")).json()["code"]
    resp = await client.post("/devices/pair", json={"code": code, "name": name}, headers=EVIL)
    assert resp.status_code == 201, resp.text
    body = resp.json()
    return body["device_id"], body["token"]


async def test_an_unpaired_origin_cannot_write(client, memory_db):
    # A cross-site form POST needs no preflight; before 0.16.0 this ran.
    resp = await client.patch("/settings", json={"planted": "yes"}, headers=EVIL)

    assert resp.status_code == 401
    assert resp.headers["www-authenticate"] == "Bearer"
    async with memory_db.factory() as session:
        assert await session.get(SettingsModel, "planted") is None


async def test_a_null_origin_is_not_the_app(client):
    # Sandboxed iframes and file:// pages send the literal "null".
    resp = await client.get("/devices", headers={"Origin": "null"})
    assert resp.status_code == 401


async def test_a_cross_site_request_without_an_origin_is_refused(client):
    resp = await client.get("/tags", headers={"Sec-Fetch-Site": "cross-site"})
    assert resp.status_code == 401


@pytest.mark.parametrize(
    "headers",
    [
        {},  # the shell, smoke, evals: not a browser
        {"Origin": OWN},  # the SPA served by this backend
        {"Origin": "http://localhost:5173"},  # Vite in full mode
        {"Sec-Fetch-Site": "same-origin"},
        {"Sec-Fetch-Site": "none"},  # typed into the address bar
    ],
)
async def test_the_app_itself_needs_no_token(client, headers):
    resp = await client.get("/devices", headers=headers)
    assert resp.status_code == 200, resp.text


async def test_a_paired_device_is_admitted_until_revoked(client):
    device_id, token = await _pair(client)
    bearer = {**EVIL, "Authorization": f"Bearer {token}"}

    assert (await client.get("/notes", headers=bearer)).status_code == 200

    assert (await client.delete(f"/devices/{device_id}")).status_code == 204
    resp = await client.get("/notes", headers=bearer)
    assert resp.status_code == 401
    listed = (await client.get("/devices")).json()
    assert listed[0]["id"] == device_id and listed[0]["revoked_at"] is not None


async def test_a_device_cannot_manage_devices(client):
    _, token = await _pair(client)
    bearer = {"Authorization": f"Bearer {token}"}

    assert (await client.post("/devices/pairing-code", headers=bearer)).status_code == 403
    assert (await client.get("/devices", headers=bearer)).status_code == 403


@pytest.mark.parametrize("authorization", ["Bearer lum_not-a-token", "Basic abc", "Bearer "])
async def test_an_unknown_or_malformed_token_is_refused_even_from_the_app(client, authorization):
    resp = await client.get("/tags", headers={"Origin": OWN, "Authorization": authorization})
    assert resp.status_code == 401
    assert resp.json()["code"] == "device_unknown"


async def test_a_revoked_token_is_told_apart_from_an_unknown_one(client):
    # The phone deletes its copy of the library only for a revoke; another Luminary at the
    # same address answers a still-paired phone with an unknown token.
    device_id, token = await _pair(client)
    bearer = {**EVIL, "Authorization": f"Bearer {token}"}
    assert (await client.delete(f"/devices/{device_id}")).status_code == 204

    revoked = await client.get("/notes", headers=bearer)
    unknown = await client.get("/notes", headers={**EVIL, "Authorization": "Bearer lum_other"})

    assert (revoked.status_code, revoked.json()["code"]) == (401, "device_revoked")
    assert (unknown.status_code, unknown.json()["code"]) == (401, "device_unknown")
    assert revoked.headers["www-authenticate"] == unknown.headers["www-authenticate"] == "Bearer"


async def test_only_the_tokens_hash_is_stored(client, memory_db):
    _, token = await _pair(client)
    async with memory_db.factory() as session:
        stored = (await session.execute(select(DeviceModel))).scalar_one()
        dump = "\n".join(str(r) for r in (await session.execute(text("SELECT * FROM devices"))))
    assert stored.token_hash == devices.hash_secret(token)
    assert token not in dump


async def test_a_pairing_code_pairs_once(client):
    code = (await client.post("/devices/pairing-code")).json()["code"]
    first = await client.post("/devices/pair", json={"code": code, "name": "a"}, headers=EVIL)
    second = await client.post("/devices/pair", json={"code": code, "name": "b"}, headers=EVIL)

    assert first.status_code == 201
    assert second.status_code == 403


async def test_the_code_is_read_forgivingly(client):
    code = (await client.post("/devices/pairing-code")).json()["code"]
    typed = code.replace("-", " ").lower()
    resp = await client.post("/devices/pair", json={"code": typed, "name": "a"}, headers=EVIL)
    assert resp.status_code == 201


async def _guess_from(address: str, code: str) -> int:
    # One client may not make five attempts (#532), so the guesses come from several.
    transport = ASGITransport(app=app, client=(address, 50000))
    async with AsyncClient(transport=transport, base_url=OWN) as c:
        resp = await c.post("/devices/pair", json={"code": code, "name": "x"})
    return resp.status_code


async def test_five_wrong_guesses_void_the_code(client):
    code = (await client.post("/devices/pairing-code")).json()["code"]
    for i in range(5):
        assert await _guess_from(f"127.0.0.{i + 2}", "AAAA-AAAA") == 403
    resp = await client.post("/devices/pair", json={"code": code, "name": "x"})
    assert resp.status_code == 403


async def test_four_wrong_guesses_leave_the_code_usable(client):
    code = (await client.post("/devices/pairing-code")).json()["code"]
    for i in range(4):
        assert await _guess_from(f"127.0.0.{i + 2}", "AAAA-AAAA") == 403
    resp = await client.post("/devices/pair", json={"code": code, "name": "x"})
    assert resp.status_code == 201


async def test_an_expired_code_is_refused(client, monkeypatch):
    code = (await client.post("/devices/pairing-code")).json()["code"]
    later = devices.time.monotonic() + devices._CODE_TTL_S + 1
    monkeypatch.setattr(devices.time, "monotonic", lambda: later)

    resp = await client.post("/devices/pair", json={"code": code, "name": "x"})
    assert resp.status_code == 403


async def test_a_new_code_replaces_the_old_one(client):
    old = (await client.post("/devices/pairing-code")).json()["code"]
    await client.post("/devices/pairing-code")
    resp = await client.post("/devices/pair", json={"code": old, "name": "x"})
    assert resp.status_code == 403


async def test_revoking_an_unknown_device_is_404(client):
    assert (await client.delete("/devices/nope")).status_code == 404


def test_the_origin_rule():
    own = "http://127.0.0.1:7820"
    assert not needs_token(own, None, own, frozenset())
    assert not needs_token("http://localhost:5173", None, own, DEV_APP_ORIGINS)
    # Public mode trusts no dev server.
    assert needs_token("http://localhost:5173", None, own, frozenset())
    # Another port on loopback is another origin.
    assert needs_token("http://127.0.0.1:7821", None, own, frozenset())
    assert needs_token(None, "cross-site", own, frozenset())
    assert not needs_token(None, "same-site", own, frozenset())
    assert not needs_token(None, None, own, frozenset())


# A server that answers beyond loopback (#511): the headers above are evidence only there.
REMOTE_CLIENT = ("203.0.113.7", 51000)


@pytest.fixture
async def remote(memory_db):
    served = RequestAuthMiddleware(
        app,
        api_prefix="",
        app_origins=frozenset(),
        pair_path="/devices/pair",
        remote_needs_token=True,
    )
    transport = ASGITransport(app=served, client=REMOTE_CLIENT)
    async with AsyncClient(transport=transport, base_url="https://luminary.lan:7820") as c:
        yield c


@pytest.mark.parametrize(
    "headers",
    [
        {},  # curl, a script: what loopback trusts as the shell
        {"Host": "127.0.0.1:7820"},  # a direct client names loopback itself
        {"Origin": "http://luminary.lan:7820"},  # the server's own origin
        {"Sec-Fetch-Site": "same-origin"},
    ],
)
async def test_a_client_beyond_loopback_needs_a_token(remote, memory_db, headers):
    resp = await remote.patch("/settings", json={"planted": "yes"}, headers=headers)

    assert resp.status_code == 401
    assert resp.headers["www-authenticate"] == "Bearer"
    async with memory_db.factory() as session:
        assert await session.get(SettingsModel, "planted") is None


async def test_a_client_beyond_loopback_is_admitted_with_a_token(client, remote):
    _, token = await _pair(client)

    assert (
        await remote.get("/notes", headers={"Authorization": f"Bearer {token}"})
    ).status_code == 200
    assert (await remote.post("/devices/pairing-code")).status_code == 401


async def test_a_client_beyond_loopback_can_pair(client, remote):
    code = (await client.post("/devices/pairing-code")).json()["code"]
    resp = await remote.post("/devices/pair", json={"code": code, "name": "phone"})
    assert resp.status_code == 201


def test_only_a_loopback_address_is_loopback():
    assert is_loopback(("127.0.0.1", 1)) and is_loopback(("::1", 1))
    assert not is_loopback(("172.17.0.1", 1))  # Docker's gateway: the published port's view
    assert not is_loopback(("testclient", 1)) and not is_loopback(None)


@pytest.fixture
async def proxied(memory_db):
    """A same-host reverse proxy (tailscale serve, Caddy): it connects from loopback."""
    served = RequestAuthMiddleware(
        app,
        api_prefix="",
        app_origins=frozenset(),
        pair_path="/devices/pair",
        remote_needs_token=True,
    )
    transport = ASGITransport(app=served, client=("127.0.0.1", 51000))
    async with AsyncClient(transport=transport, base_url="https://127.0.0.1:7820") as c:
        yield c


@pytest.mark.parametrize(
    "headers",
    [
        {"Host": "luminary.tailnet.ts.net"},
        {"Forwarded": "for=203.0.113.7"},
        {"X-Forwarded-For": "203.0.113.7"},
        {"X-Forwarded-Host": "luminary.tailnet.ts.net"},
        {"X-Real-IP": "203.0.113.7"},
    ],
)
async def test_a_request_through_a_proxy_here_needs_a_token(proxied, memory_db, headers):
    resp = await proxied.patch("/settings", json={"planted": "yes"}, headers=headers)

    assert resp.status_code == 401, resp.text
    async with memory_db.factory() as session:
        assert await session.get(SettingsModel, "planted") is None


async def test_the_server_itself_needs_no_token_with_remote_serving_on(proxied):
    assert (await proxied.get("/devices")).status_code == 200
    assert (await proxied.get("/devices", headers={"Host": "localhost:7820"})).status_code == 200


# Beyond loopback only over TLS (#535): a token or code sent in clear has already leaked.
def _served(remote_needs_token: bool = True) -> RequestAuthMiddleware:
    return RequestAuthMiddleware(
        app,
        api_prefix="",
        app_origins=frozenset(),
        pair_path="/devices/pair",
        remote_needs_token=remote_needs_token,
    )


def _assert_cleartext_refusal(resp) -> None:
    assert resp.status_code == 403, resp.text
    assert "www-authenticate" not in resp.headers
    assert "HTTPS" in resp.json()["detail"]


async def test_a_token_over_plain_http_from_beyond_loopback_is_refused(client):
    _, token = await _pair(client)
    transport = ASGITransport(app=_served(), client=REMOTE_CLIENT)
    async with AsyncClient(transport=transport, base_url="http://luminary.lan:7820") as c:
        resp = await c.get("/notes", headers={"Authorization": f"Bearer {token}"})
    _assert_cleartext_refusal(resp)


async def test_pairing_over_plain_http_from_beyond_loopback_is_refused_and_costs_nothing(client):
    code = (await client.post("/devices/pairing-code")).json()["code"]
    transport = ASGITransport(app=_served(), client=REMOTE_CLIENT)
    async with AsyncClient(transport=transport, base_url="http://luminary.lan:7820") as c:
        for _ in range(5):
            resp = await c.post("/devices/pair", json={"code": code, "name": "x"})
            _assert_cleartext_refusal(resp)
    # Neither consumed nor counted as a guess: the code still pairs over TLS.
    assert (await client.post("/devices/pair", json={"code": code, "name": "x"})).status_code == 201


async def test_a_relayed_request_over_plain_http_is_refused_even_without_remote_serving(client):
    _, token = await _pair(client)
    transport = ASGITransport(app=_served(remote_needs_token=False), client=("127.0.0.1", 51000))
    async with AsyncClient(transport=transport, base_url=OWN) as c:
        resp = await c.get(
            "/notes",
            headers={"Authorization": f"Bearer {token}", "X-Forwarded-For": "203.0.113.7"},
        )
    _assert_cleartext_refusal(resp)


async def test_the_app_on_this_computer_still_uses_plain_http(client):
    transport = ASGITransport(app=_served(), client=("127.0.0.1", 51000))
    async with AsyncClient(transport=transport, base_url=OWN) as c:
        assert (await c.get("/devices")).status_code == 200


async def _through_uvicorn(client_address: tuple[str, int], token: str) -> int:
    """uvicorn's own proxy-header handling, as it runs in front of the app by default."""
    chain = ProxyHeadersMiddleware(_served(), trusted_hosts="127.0.0.1")
    transport = ASGITransport(app=chain, client=client_address)
    headers = {
        "Authorization": f"Bearer {token}",
        "X-Forwarded-Proto": "https",
        "X-Forwarded-For": "100.64.0.9",
        "Host": "luminary.tailnet.ts.net",
    }
    async with AsyncClient(transport=transport, base_url="http://luminary.tailnet.ts.net") as c:
        return (await c.get("/notes", headers=headers)).status_code


async def test_tailscale_serve_on_this_computer_is_admitted(client):
    # tailscale serve terminates TLS and relays from loopback with X-Forwarded-Proto: https.
    _, token = await _pair(client)
    assert await _through_uvicorn(("127.0.0.1", 51000), token) == 200


async def test_a_client_elsewhere_cannot_claim_https_with_a_header(client):
    _, token = await _pair(client)
    assert await _through_uvicorn(("192.168.1.20", 51000), token) == 403
