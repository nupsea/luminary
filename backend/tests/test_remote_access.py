"""This computer's Tailscale name, set in Settings > Devices so a phone can pair (#535).

Remote access stays off until a name is set; the name must be a ts.net one; setting it
widens the Host check and turns on the token rule at once, and only this computer may set it.
"""

import pytest
from httpx import ASGITransport, AsyncClient
from starlette.responses import PlainTextResponse

import app.services.devices as devices
import app.services.remote_access as remote_access
import app.services.tailscale_status as tailscale_status
from app.exceptions import InvalidInput
from app.main import app
from app.runtime.request_auth import HostGuard, RequestAuthMiddleware

OWN = "http://127.0.0.1:7820"
NAME = "mac.tail1234.ts.net"


@pytest.fixture(autouse=True)
def _fresh_state(monkeypatch):
    monkeypatch.setattr(remote_access, "_phone_host", None)
    monkeypatch.setattr(remote_access, "_env_hosts", lambda: frozenset())
    # Never the machine's own Tailscale: a test's answer must not depend on where it runs.
    monkeypatch.setattr(tailscale_status, "_probe", lambda port: None)
    devices._active_code = None
    devices._attempts.clear()
    yield
    devices._active_code = None
    devices._attempts.clear()


@pytest.fixture
async def local(memory_db):
    async with AsyncClient(transport=ASGITransport(app=app), base_url=OWN) as c:
        yield c


@pytest.mark.parametrize(
    ("typed", "stored"),
    [
        (NAME, NAME),
        ("Mac.Tail1234.TS.NET", NAME),
        (f"https://{NAME}/", NAME),
        (f"  {NAME} ", NAME),
    ],
)
def test_a_tailscale_name_is_read_forgivingly(typed, stored):
    assert remote_access.normalise(typed) == stored


@pytest.mark.parametrize(
    "typed",
    [
        "luminary.lan",  # a LAN name: plain HTTP or a self-signed certificate
        "192.168.1.20",
        "100.64.0.7",  # a tailnet address has no certificate; its name does
        "mac.tail1234.ts.net.evil.example",
        "ts.net",
        "mac..ts.net",
        "-mac.ts.net",
        f"http://{NAME}:7820",
    ],
)
def test_anything_but_a_tailscale_name_is_refused(typed):
    with pytest.raises(InvalidInput):
        remote_access.normalise(typed)


async def test_remote_access_is_off_until_a_name_is_set(local):
    body = (await local.get("/devices/remote")).json()
    assert body["host"] is None and body["server"] is None
    assert remote_access.remote_hosts() == frozenset()
    assert (await local.post("/devices/pairing-code")).json()["server"] is None


async def test_setting_the_name_gives_the_qr_its_server(local, memory_db):
    resp = await local.put("/devices/remote", json={"host": f"https://{NAME}"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["host"] == NAME
    assert resp.json()["server"] == f"https://{NAME}"
    assert resp.json()["port"] == 7820
    assert (await local.post("/devices/pairing-code")).json()["server"] == f"https://{NAME}"

    # It survives a restart: read back from the registry.
    remote_access._phone_host = None
    await remote_access.load()
    assert remote_access.phone_host() == NAME


async def test_clearing_the_name_turns_remote_access_off(local):
    await local.put("/devices/remote", json={"host": NAME})
    resp = await local.put("/devices/remote", json={"host": ""})
    assert resp.json()["host"] is None
    assert remote_access.remote_hosts() == frozenset()


async def test_a_bad_name_is_refused_and_changes_nothing(local):
    await local.put("/devices/remote", json={"host": NAME})
    resp = await local.put("/devices/remote", json={"host": "luminary.lan"})
    assert resp.status_code == 422
    assert remote_access.phone_host() == NAME


async def test_a_paired_device_cannot_change_the_address(local):
    code = (await local.post("/devices/pairing-code")).json()["code"]
    paired = await local.post(
        "/devices/pair",
        json={"code": code, "name": "phone"},
        headers={"Origin": "https://phone.example"},
    )
    bearer = {"Authorization": f"Bearer {paired.json()['token']}"}

    resp = await local.put("/devices/remote", json={"host": NAME}, headers=bearer)
    assert resp.status_code == 403
    assert remote_access.phone_host() is None


async def test_the_environment_name_is_the_server_when_none_is_set(monkeypatch):
    monkeypatch.setattr(
        remote_access, "_env_hosts", lambda: frozenset({"luminary.lan", "box.tail9.ts.net"})
    )
    assert remote_access.phone_server() == "https://box.tail9.ts.net"
    remote_access._phone_host = NAME
    assert remote_access.phone_server() == f"https://{NAME}"


async def _status(guarded, host: str) -> int:
    transport = ASGITransport(app=guarded, client=("127.0.0.1", 51000))
    async with AsyncClient(transport=transport, base_url=OWN) as c:
        return (await c.get("/health", headers={"Host": host})).status_code


async def _ok(scope, receive, send):
    await PlainTextResponse("ok")(scope, receive, send)


async def test_the_host_check_widens_the_moment_the_name_is_set():
    guarded = HostGuard(_ok, remote_hosts=remote_access.remote_hosts)

    assert await _status(guarded, "127.0.0.1:7820") == 200
    assert await _status(guarded, NAME) == 400
    remote_access._phone_host = NAME
    assert await _status(guarded, NAME) == 200
    # A rebinding page's own domain stays refused.
    assert await _status(guarded, "evil.example") == 400


async def test_setting_the_name_makes_a_client_beyond_loopback_need_a_token(memory_db):
    served = RequestAuthMiddleware(
        app,
        api_prefix="",
        app_origins=frozenset(),
        pair_path="/devices/pair",
        remote_needs_token=lambda: bool(remote_access.remote_hosts()),
    )
    transport = ASGITransport(app=served, client=("100.64.0.7", 51000))
    async with AsyncClient(transport=transport, base_url=f"https://{NAME}") as phone:
        remote_access._phone_host = NAME
        assert (await phone.get("/notes")).status_code == 401


PHONE_APP = "tauri://localhost"


def _preflight(origin: str) -> dict[str, str]:
    return {
        "Origin": origin,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization",
    }


@pytest.mark.parametrize("origin", ["tauri://localhost", "http://tauri.localhost"])
async def test_the_phone_app_may_send_its_token_cross_origin(local, origin):
    resp = await local.options("/health", headers=_preflight(origin))
    assert resp.status_code == 200
    assert resp.headers["access-control-allow-origin"] == origin


async def test_another_origin_gets_no_cors_answer(local):
    resp = await local.options("/health", headers=_preflight("https://evil.example"))
    assert "access-control-allow-origin" not in resp.headers


async def test_cors_lets_the_phone_app_read_but_not_act_without_a_token(local):
    """The phone sees why it was refused, and only its paired token admits it."""
    origin = {"Origin": PHONE_APP}
    refused = await local.get("/health", headers=origin)
    assert refused.status_code == 401
    assert refused.headers["access-control-allow-origin"] == PHONE_APP

    code = (await local.post("/devices/pairing-code")).json()["code"]
    paired = await local.post(
        "/devices/pair", json={"code": code, "name": "phone"}, headers=origin
    )
    assert paired.status_code == 201
    bearer = {**origin, "Authorization": f"Bearer {paired.json()['token']}"}
    assert (await local.get("/health", headers=bearer)).status_code == 200


async def test_the_phone_app_can_read_an_etag(local):
    """Cross-origin, fetch hides every header not exposed: without ETag the phone's cache
    could never ask "unchanged?" and would re-download each document it opens (#454)."""
    resp = await local.get("/health", headers={"Origin": PHONE_APP})
    exposed = resp.headers.get("access-control-expose-headers", "").lower()
    assert "etag" in exposed.split(", ")


@pytest.fixture
async def tailnet_phone(memory_db):
    """The phone app through tailscale serve to `make dev` (full mode, routes at the root):
    beyond loopback, over TLS, from the app's origin, asking under /api as it always does."""
    remote_access._phone_host = NAME
    transport = ASGITransport(app=app, client=("100.64.0.7", 51000))
    async with AsyncClient(
        transport=transport, base_url=f"https://{NAME}", headers={"Origin": PHONE_APP}
    ) as c:
        yield c


async def test_a_phone_pairs_with_make_dev_under_api(tailnet_phone):
    """Was refused as a tokenless remote call: the pairing path is /devices/pair there."""
    code, _ = devices.issue_pairing_code()
    paired = await tailnet_phone.post("/api/devices/pair", json={"code": code, "name": "phone"})
    assert paired.status_code == 201, paired.text

    bearer = {"Authorization": f"Bearer {paired.json()['token']}"}
    assert (await tailnet_phone.get("/api/health", headers=bearer)).status_code == 200
    assert (await tailnet_phone.get("/api/health")).status_code == 401
    # Only /api itself is the alias, not a path that merely starts with its letters.
    assert (await tailnet_phone.get("/apihealth", headers=bearer)).status_code == 404


async def test_a_media_link_is_checked_against_the_path_the_phone_asked_for(tailnet_phone):
    code, _ = devices.issue_pairing_code()
    paired = await tailnet_phone.post("/api/devices/pair", json={"code": code, "name": "phone"})
    bearer = {"Authorization": f"Bearer {paired.json()['token']}"}
    image = "/api/images/no-such-image/raw"
    links = await tailnet_phone.post("/api/media-links", json={"paths": [image]}, headers=bearer)
    assert links.status_code == 200, links.text
    sig = links.json()["links"][0]["sig"]

    # Admitted, and routed to the image route, which knows no such image.
    assert (await tailnet_phone.get(image, params={"sig": sig})).status_code == 404
    # Signed for the /api path, so the bare one is not opened by it.
    assert (await tailnet_phone.get(image[4:], params={"sig": sig})).status_code == 401
