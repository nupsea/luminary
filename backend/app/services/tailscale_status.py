"""What Tailscale on this computer says, for Settings > Devices to offer and check (#535).

Read only: `tailscale status` and `tailscale serve status`, never a command that changes
anything. Each answer is a hint for the page; the setting itself is still checked by
`remote_access.normalise`, and a machine without Tailscale simply gets no hint.
"""

from __future__ import annotations

import asyncio
import json
import os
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
    # Whether `tailscale serve` forwards to the given port.
    serving: bool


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


def forwards_to(serve_config: dict, port: int) -> bool:
    """Whether a `tailscale serve status --json` config proxies anywhere to this port."""
    text = json.dumps(serve_config)
    return any(f"{host}:{port}" in text for host in ("127.0.0.1", "localhost"))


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
        serving=port is not None and serve_config is not None and forwards_to(serve_config, port),
    )


def _probe(port: int | None) -> TailscaleState | None:
    cli = _cli()
    if cli is None:
        return None
    status = _run_json(cli, "status")
    serve = _run_json(cli, "serve", "status") if status and port is not None else None
    return read_state(status, serve, port)


async def probe(port: int | None) -> TailscaleState | None:
    return await asyncio.to_thread(_probe, port)
