"""The Tailscale overlay reaches the stack over TLS only, through a relay on 127.0.0.1 (#608, I-87).

The live counterpart is scripts/smoke/compose_tailscale.sh: a plain-HTTP request from another
container on the compose network is refused.
"""

import json
from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parents[2]


class _Loader(yaml.SafeLoader):
    pass


# Compose's merge tag: `ports: !reset []` drops what the base file publishes.
_Loader.add_constructor("!reset", lambda loader, node: {"!reset": loader.construct_sequence(node)})


def _compose(name: str) -> dict:
    return yaml.load((REPO / name).read_text(), Loader=_Loader)  # noqa: S506 - SafeLoader subclass


OVERLAY = _compose("docker-compose.tailscale.yml")
BASE = _compose("docker-compose.yml")
SERVE = json.loads((REPO / "docker/tailscale/serve.json").read_text())


def _env(service: dict) -> dict[str, str]:
    return dict(item.split("=", 1) for item in service.get("environment") or [])


def test_the_app_shares_the_relay_namespace_and_publishes_nothing():
    app = OVERLAY["services"]["app"]
    assert app["network_mode"] == "service:tailscale"
    assert app["ports"] == {"!reset": []}
    assert "ports" not in OVERLAY["services"]["tailscale"]


def test_the_relay_proxies_to_loopback_over_https_only():
    assert SERVE["TCP"] == {"443": {"HTTPS": True}}
    (site,) = SERVE["Web"].values()
    proxies = {handler["Proxy"] for handler in site["Handlers"].values()}
    assert proxies == {"http://127.0.0.1:7820"}
    assert "AllowFunnel" not in SERVE, "Funnel would put the library on the public internet"


def test_no_service_widens_the_forwarded_header_trust():
    for compose in (BASE, OVERLAY):
        for name, service in compose["services"].items():
            assert "FORWARDED_ALLOW_IPS" not in _env(service), name


def test_the_auth_key_is_never_written_into_the_file():
    assert _env(OVERLAY["services"]["tailscale"])["TS_AUTHKEY"] == "${TS_AUTHKEY:-}"


def test_remote_serving_is_on_so_every_tailnet_request_needs_a_token():
    allowed = _env(OVERLAY["services"]["app"])["LUMINARY_ALLOWED_HOSTS"]
    assert allowed == "${TS_HOSTNAME:-luminary}.${TS_TAILNET:-}"
