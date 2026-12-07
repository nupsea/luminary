"""The host names this server answers to beyond loopback (#511), and the phone's address (#535).

Two sources: `LUMINARY_ALLOWED_HOSTS`, set by whoever runs a server, and the machine's
Tailscale name, set in Settings > Devices so the downloaded app can be reached by a phone.
The setting lives in the default library's settings, the machine's registry, like devices.
It is read on every request (`runtime/request_auth.py`, `HostGuard`), so setting or clearing
it takes effect at once. Phase 1 reaches a phone only through Tailscale, so the setting
accepts only a `.ts.net` name: anything else would be plain HTTP or a self-signed certificate.
"""

from __future__ import annotations

import re

from app.config import get_settings
from app.database import get_session_factory
from app.exceptions import InvalidInput
from app.library import DEFAULT_LIBRARY, use_library
from app.repos.settings_repo import SettingsRepo

# The machine's, not the library's: a snapshot leaves it out (`library_snapshot.py`).
PHONE_HOST_KEY = "phone_host"
_TS_NAME = re.compile(r"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ts\.net$")

_phone_host: str | None = None


def _env_hosts() -> frozenset[str]:
    return frozenset(
        h.strip().lower() for h in get_settings().LUMINARY_ALLOWED_HOSTS.split(",") if h.strip()
    )


def remote_hosts() -> frozenset[str]:
    """Every name a client beyond loopback may use; empty means loopback only."""
    return _env_hosts() | ({_phone_host} if _phone_host else frozenset())


def phone_host() -> str | None:
    return _phone_host


def phone_server() -> str | None:
    """The https address a phone pairs with: the setting, else an environment ts.net name."""
    if _phone_host:
        return f"https://{_phone_host}"
    ts_names = sorted(h for h in _env_hosts() if h.endswith(".ts.net"))
    return f"https://{ts_names[0]}" if ts_names else None


def normalise(raw: str) -> str:
    """The bare ts.net name in what the user typed, or why it is not one."""
    name = raw.strip().lower().removeprefix("https://").rstrip("/")
    if len(name) > 253 or not _TS_NAME.match(name):
        raise InvalidInput(
            "Use this computer's Tailscale name, like mac.tail1234.ts.net "
            "(Tailscale admin console, Machines)."
        )
    return name


async def load() -> None:
    global _phone_host
    with use_library(DEFAULT_LIBRARY):
        factory = get_session_factory()
    async with factory() as session:
        value = await SettingsRepo(session).get(PHONE_HOST_KEY)
    _phone_host = value if isinstance(value, str) and value else None


async def set_phone_host(raw: str | None) -> str | None:
    """Store the phone's address, or clear it with None or an empty string."""
    global _phone_host
    host = normalise(raw) if raw and raw.strip() else None
    with use_library(DEFAULT_LIBRARY):
        factory = get_session_factory()
    async with factory() as session:
        await SettingsRepo(session).put(PHONE_HOST_KEY, host or "")
        await session.commit()
    _phone_host = host
    return host
