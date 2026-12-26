"""What Tailscale on this computer says, for Settings > Devices to offer and check (#535).

Read only: `tailscale status` and `tailscale serve status`, never a command that changes
anything. Each answer is a hint for the page; the setting itself is still checked by
`remote_access.normalise`, and a machine without Tailscale simply gets no hint.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

# Where the CLI is when it is not on PATH: the macOS app, and the Windows installer.
_KNOWN_CLIS = (
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    r"C:\Program Files\Tailscale\tailscale.exe",
)
# A local CLI answers in well under a second; a hung daemon must not hold the page.
_TIMEOUT_S = 3


def _cli_env() -> dict[str, str]:
    """This process's environment with a TERM: the macOS app's binary runs as the CLI only when
    it sees TERM or SHLVL, and the desktop app starts the backend with neither."""
    return {"TERM": "dumb", **os.environ}


@dataclass(frozen=True)
class TailscaleState:
    # This computer's ts.net name, without the trailing dot; None without MagicDNS.
    name: str | None
    # Whether the tailnet issues HTTPS certificates; without them `tailscale serve` has none.
    https_ready: bool
    # Whether `tailscale serve` forwards to the given port; None when its config could not be read.
    serving: bool | None
    # The loopback ports `tailscale serve` forwards to: another app on this computer may hold the
    # address, and then a phone given it reaches that app, not this one.
    serve_ports: tuple[int, ...] = ()
    # The https address that forwards to the given port, with its port unless it is 443. Two
    # apps on one computer share the ts.net name, each on its own port (`make luminary
    # TAILSCALE=1` serves on 8443 beside the desktop app's 443).
    address: str | None = None


def _cli() -> str | None:
    found = shutil.which("tailscale")
    if found:
        return found
    return next((p for p in _KNOWN_CLIS if Path(p).is_file()), None)


def _run_json(cli: str, *args: str) -> dict | None:
    try:
        done = subprocess.run(  # noqa: S603 -- fixed argv, no request data
            [cli, *args, "--json"],
            capture_output=True,
            text=True,
            timeout=_TIMEOUT_S,
            check=False,
            env=_cli_env(),
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if done.returncode != 0:
        return None
    try:
        data = json.loads(done.stdout or "{}")
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


# A proxy target on this computer. The port is matched whole: 5769 is not 57699.
_LOOPBACK_TARGET = re.compile(r"(?:127\.0\.0\.1|localhost):(\d+)(?!\d)")


def served_ports(serve_config: dict) -> tuple[int, ...]:
    """The loopback ports a `tailscale serve status --json` config proxies to, in order."""
    found = (int(p) for p in _LOOPBACK_TARGET.findall(json.dumps(serve_config)))
    return tuple(dict.fromkeys(found))


def _proxies_to(entry: dict | None, port: int) -> bool:
    """Whether one web listener's handlers proxy to this loopback port."""
    handlers = (entry or {}).get("Handlers") or {}
    targets = (str((h or {}).get("Proxy") or "") for h in handlers.values())
    return any(int(p) == port for t in targets for p in _LOOPBACK_TARGET.findall(t))


def served_address(serve_config: dict, port: int) -> str | None:
    """The https address whose `tailscale serve` handler proxies to this port; 443 first."""
    found = []
    for listener, entry in (serve_config.get("Web") or {}).items():
        host, _, https_port = str(listener).rpartition(":")
        if host and https_port.isdigit() and _proxies_to(entry, port):
            found.append((int(https_port) != 443, int(https_port), host.lower()))
    if not found:
        return None
    _, https_port, host = min(found)
    return f"https://{host}" if https_port == 443 else f"https://{host}:{https_port}"


def forwards_to(serve_config: dict, port: int) -> bool:
    """Whether a `tailscale serve status --json` config proxies anywhere to this port."""
    return port in served_ports(serve_config)


def read_state(
    status: dict | None, serve_config: dict | None, port: int | None
) -> TailscaleState | None:
    """The state the two CLI answers describe; None when Tailscale is not running."""
    if not status or status.get("BackendState") != "Running":
        return None
    name = str((status.get("Self") or {}).get("DNSName") or "").rstrip(".").lower()
    return TailscaleState(
        name=name if name.endswith(".ts.net") else None,
        https_ready=bool(status.get("CertDomains")),
        serving=_serving(serve_config, port),
        serve_ports=served_ports(serve_config) if serve_config else (),
        address=served_address(serve_config, port) if serve_config and port is not None else None,
    )


def _serving(serve_config: dict | None, port: int | None) -> bool | None:
    if port is None:
        return False
    if serve_config is None:
        return None  # the CLI answered `status` but not `serve status`: unknown, not off
    return forwards_to(serve_config, port)


def _probe(port: int | None) -> TailscaleState | None:
    cli = _cli()
    if cli is None:
        return None
    status = _run_json(cli, "status")
    serve = _run_json(cli, "serve", "status") if status and port is not None else None
    return read_state(status, serve, port)


async def probe(port: int | None) -> TailscaleState | None:
    return await asyncio.to_thread(_probe, port)
