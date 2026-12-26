"""What Settings > Devices learns from Tailscale on this computer (#535): read only, and a
machine without it, or with a hung daemon, simply gets no hint."""

import json
import sys

import pytest
from httpx import ASGITransport, AsyncClient

import app.services.remote_access as remote_access
import app.services.tailscale_status as tailscale_status
from app.main import app

RUNNING = {
    "BackendState": "Running",
    "Self": {"DNSName": "Laptop.tail1234.ts.net."},
    "CertDomains": ["laptop.tail1234.ts.net"],
}
SERVING_7820 = {
    "Web": {"laptop.tail1234.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:7820"}}}}
}
SERVING_57699 = {
    "Web": {"laptop.tail1234.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:57699"}}}}
}


def test_a_running_tailscale_gives_the_name_bare_and_lowercase():
    state = tailscale_status.read_state(RUNNING, SERVING_7820, 7820)
    assert state == tailscale_status.TailscaleState(
        name="laptop.tail1234.ts.net",
        https_ready=True,
        serving=True,
        serve_ports=(7820,),
        address="https://laptop.tail1234.ts.net",
    )


@pytest.mark.parametrize(
    "status",
    [None, {}, {**RUNNING, "BackendState": "Stopped"}, {**RUNNING, "BackendState": "NeedsLogin"}],
)
def test_no_hint_unless_tailscale_is_running(status):
    assert tailscale_status.read_state(status, SERVING_7820, 7820) is None


def test_https_off_and_no_magicdns_name_are_reported_as_such():
    state = tailscale_status.read_state(
        {**RUNNING, "CertDomains": None, "Self": {"DNSName": "100.64.0.7"}}, None, 7820
    )
    # `serve status` gave no answer: whether it forwards is unknown, not off.
    assert state == tailscale_status.TailscaleState(name=None, https_ready=False, serving=None)


@pytest.mark.parametrize(
    ("config", "port", "serving"),
    [
        (SERVING_7820, 7820, True),
        ({"Web": {"x:443": {"Handlers": {"/": {"Proxy": "http://localhost:7830"}}}}}, 7830, True),
        (SERVING_7820, 7830, False),  # another port is not this app
        ({}, 7820, False),
        (SERVING_57699, 5769, False),  # a port is matched whole, not as a prefix
        (SERVING_57699, 57699, True),
    ],
)
def test_serving_means_forwarding_to_this_port(config, port, serving):
    assert tailscale_status.forwards_to(config, port) is serving


def test_another_app_holding_the_address_is_named_by_its_port():
    # The desktop app holds the address while `make dev` answers on 7820.
    state = tailscale_status.read_state(RUNNING, SERVING_57699, 7820)
    assert state is not None
    assert (state.serving, state.serve_ports) == (False, (57699,))
    assert tailscale_status.read_state(RUNNING, {}, 7820) == tailscale_status.TailscaleState(
        name="laptop.tail1234.ts.net", https_ready=True, serving=False
    )


def _fake_cli(code: str) -> tuple[str, str, str]:
    # argv becomes [python, -c, code, --json]: a real subprocess standing in for the CLI.
    return sys.executable, "-c", code


def test_the_cli_answer_is_read_from_a_real_subprocess():
    cli, flag, code = _fake_cli(f"print({json.dumps(json.dumps(RUNNING))})")
    assert tailscale_status._run_json(cli, flag, code) == RUNNING


@pytest.mark.parametrize(
    "code",
    [
        "import sys; sys.exit(1)",  # the daemon refused
        "print('not json')",
        "print('[1, 2]')",  # json, but not an object
    ],
)
def test_a_failed_or_odd_answer_is_no_answer(code):
    cli, flag, code = _fake_cli(code)
    assert tailscale_status._run_json(cli, flag, code) is None


# The macOS app's binary, run with no TERM or SHLVL (as the desktop app starts the backend),
# tries to open a second GUI and prints that instead of the status.
_GUI_UNLESS_A_SHELL = (
    "import os, json; print(json.dumps({'BackendState': 'Running'}) if os.environ.get('TERM') "
    "or os.environ.get('SHLVL') else 'The Tailscale GUI failed to start')"
)


def test_the_cli_is_asked_as_from_a_shell_when_the_app_started_without_one(monkeypatch):
    monkeypatch.delenv("TERM", raising=False)
    monkeypatch.delenv("SHLVL", raising=False)
    cli, flag, code = _fake_cli(_GUI_UNLESS_A_SHELL)
    assert tailscale_status._run_json(cli, flag, code) == {"BackendState": "Running"}


def test_a_hung_cli_is_abandoned(monkeypatch):
    monkeypatch.setattr(tailscale_status, "_TIMEOUT_S", 0.5)
    cli, flag, code = _fake_cli("import time; time.sleep(5)")
    assert tailscale_status._run_json(cli, flag, code) is None


def test_no_cli_means_no_probe(monkeypatch):
    monkeypatch.setattr(tailscale_status.shutil, "which", lambda name: None)
    monkeypatch.setattr(tailscale_status, "_KNOWN_CLIS", ("/nonexistent/tailscale",))
    assert tailscale_status._probe(7820) is None


@pytest.fixture
async def local(memory_db, monkeypatch):
    monkeypatch.setattr(remote_access, "_phone_host", None)
    monkeypatch.setattr(remote_access, "_env_hosts", lambda: frozenset())
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://127.0.0.1:7820") as c:
        yield c


async def test_settings_get_the_name_and_what_is_missing(local, monkeypatch):
    seen_ports = []

    def probe(port):
        seen_ports.append(port)
        return tailscale_status.TailscaleState(
            name="laptop.tail1234.ts.net", https_ready=False, serving=False
        )

    monkeypatch.setattr(tailscale_status, "_probe", probe)
    body = (await local.get("/devices/remote")).json()
    assert body["tailscale_name"] == "laptop.tail1234.ts.net"
    assert body["https_ready"] is False and body["serving"] is False
    assert seen_ports == [7820]  # the port this server answers on


async def test_without_tailscale_the_hints_are_empty(local, monkeypatch):
    monkeypatch.setattr(tailscale_status, "_probe", lambda port: None)
    body = (await local.get("/devices/remote")).json()
    assert (
        body["tailscale_name"] is None and body["https_ready"] is None and body["serving"] is None
    )


def _state(serving, ports=()):
    return tailscale_status.TailscaleState(
        name="laptop.tail1234.ts.net", https_ready=True, serving=serving, serve_ports=ports
    )


@pytest.mark.parametrize(
    ("probed", "serving", "ports"),
    [
        (_state(False, (57699,)), False, [57699]),  # another app holds the address
        (_state(True, (7820,)), True, [7820]),
        (None, None, []),  # Tailscale could not be asked: no claim either way
    ],
)
async def test_a_pairing_code_says_whether_its_address_leads_here(
    local, monkeypatch, probed, serving, ports
):
    monkeypatch.setattr(remote_access, "_phone_host", "laptop.tail1234.ts.net")
    monkeypatch.setattr(tailscale_status, "_probe", lambda port: probed)
    body = (await local.post("/devices/pairing-code")).json()
    assert body["server"] == "https://laptop.tail1234.ts.net"
    assert (body["serving"], body["serve_ports"]) == (serving, ports)
    assert body["port"] == (7820 if probed else None)


async def test_no_address_means_no_tailscale_probe(local, monkeypatch):
    def probe(port):
        raise AssertionError("probed without an address to check")

    monkeypatch.setattr(tailscale_status, "_probe", probe)
    body = (await local.post("/devices/pairing-code")).json()
    assert body["server"] is None and body["serving"] is None


def _web(*listeners):
    """A serve config: (https port, proxy target) per listener on laptop.tail1234.ts.net."""
    return {
        "Web": {
            f"laptop.tail1234.ts.net:{https}": {"Handlers": {"/": {"Proxy": target}}}
            for https, target in listeners
        }
    }


@pytest.mark.parametrize(
    ("config", "port", "address"),
    [
        (_web((443, "http://127.0.0.1:7820")), 7820, "https://laptop.tail1234.ts.net"),
        # The desktop app keeps 443 and `make luminary TAILSCALE=1` adds 8443.
        (
            _web((443, "http://127.0.0.1:57699"), (8443, "http://127.0.0.1:7820")),
            7820,
            "https://laptop.tail1234.ts.net:8443",
        ),
        (
            _web((443, "http://127.0.0.1:57699"), (8443, "http://127.0.0.1:7820")),
            57699,
            "https://laptop.tail1234.ts.net",
        ),
        # Served on both: the address without a port wins.
        (
            _web((8443, "http://127.0.0.1:7820"), (443, "http://localhost:7820")),
            7820,
            "https://laptop.tail1234.ts.net",
        ),
        (_web((443, "http://127.0.0.1:57699")), 5769, None),
        ({}, 7820, None),
    ],
)
def test_the_address_is_the_one_that_forwards_to_this_port(config, port, address):
    assert tailscale_status.served_address(config, port) == address


async def test_a_second_app_pairs_on_its_own_https_port(local, monkeypatch):
    monkeypatch.setattr(remote_access, "_phone_host", "laptop.tail1234.ts.net")
    config = _web((443, "http://127.0.0.1:57699"), (8443, "http://127.0.0.1:7820"))
    monkeypatch.setattr(
        tailscale_status, "_probe", lambda port: tailscale_status.read_state(RUNNING, config, port)
    )
    code = (await local.post("/devices/pairing-code")).json()
    assert (code["server"], code["serving"]) == ("https://laptop.tail1234.ts.net:8443", True)
    remote = (await local.get("/devices/remote")).json()
    assert remote["server"] == "https://laptop.tail1234.ts.net:8443"
    assert remote["serve_ports"] == [57699, 7820]


async def test_an_address_on_another_name_is_not_offered(local, monkeypatch):
    # The host check answers only to the configured name, so a renamed machine's
    # address would be refused: the configured one stays, with the state that explains it.
    monkeypatch.setattr(remote_access, "_phone_host", "laptop.tail1234.ts.net")
    state = tailscale_status.TailscaleState(
        name="renamed.tail1234.ts.net",
        https_ready=True,
        serving=True,
        serve_ports=(7820,),
        address="https://renamed.tail1234.ts.net:8443",
    )
    monkeypatch.setattr(tailscale_status, "_probe", lambda port: state)
    code = (await local.post("/devices/pairing-code")).json()
    assert code["server"] == "https://laptop.tail1234.ts.net"
