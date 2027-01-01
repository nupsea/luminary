"""Device pairing: a one-time code shown by the app, exchanged for a named, revocable token.

One mechanism for every consumer that is not the app's own origin on loopback: the
self-hosted server, the phone and the capture extension (roadmap, 0.16.0). The token is
returned once and only its SHA-256 is stored; a 256-bit random secret needs no slow hash.
"""

from __future__ import annotations

import hashlib
import ipaddress
import secrets
import time
from collections import deque
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from enum import StrEnum

from app.exceptions import Forbidden, InvalidInput, TooManyRequests
from app.library import current_library
from app.models import DeviceModel
from app.repos.device_repo import DeviceRepo
from app.types import DEFAULT_DEVICE_SCOPES, DEVICE_SCOPES, Principal

# Unambiguous when read off a screen: no 0/O, 1/I/L.
_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
_CODE_LENGTH = 8
_CODE_TTL_S = 300
# Five wrong guesses kill the code: a 31^8 space then admits 5 in ~8.5e11 per code
# the user chose to show, and a typo or two still pairs.
_MAX_FAILED_ATTEMPTS = 5
_TOKEN_PREFIX = "lum_"  # noqa: S105 - a public marker that makes a leaked token greppable
# A request per device would otherwise be a write per request.
_TOUCH_INTERVAL = timedelta(seconds=60)
# Attempts one client may make in any window as long as a code lives (five minutes): one
# fewer than voids a code, so one LAN client cannot void the codes shown, and a typo still pairs.
_MAX_ATTEMPTS_PER_CLIENT = _MAX_FAILED_ATTEMPTS - 1
# Bounds memory; past it the least recently active client is forgotten, never all of them.
_MAX_TRACKED_CLIENTS = 1024


@dataclass
class _PairingCode:
    code_hash: str
    expires_at: float
    # The library whose app showed the code is the one the device pairs into.
    library: str
    failed_attempts: int = 0


# Process memory: one worker serves every request, and a restart only voids a
# code that lives five minutes anyway. Issuing a code replaces the previous one.
_active_code: _PairingCode | None = None
_attempts: dict[str, deque[float]] = {}


def hash_secret(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def _normalise_code(code: str) -> str:
    return "".join(ch for ch in code.upper() if ch.isalnum())


def issue_pairing_code() -> tuple[str, datetime]:
    global _active_code
    code = "".join(secrets.choice(_CODE_ALPHABET) for _ in range(_CODE_LENGTH))
    _active_code = _PairingCode(
        hash_secret(code), time.monotonic() + _CODE_TTL_S, current_library()
    )
    expires_at = datetime.now(UTC) + timedelta(seconds=_CODE_TTL_S)
    return f"{code[:4]}-{code[4:]}", expires_at


def _consume_code(code: str) -> str:
    """Spend the active code and return its library, or count a failure against it.

    One message for wrong, expired, used and absent: the caller is unpaired, and which
    of those it was would only help it guess.
    """
    global _active_code
    refused = Forbidden("That pairing code is not valid. Show a new one in Luminary.")
    active = _active_code
    if active is None or time.monotonic() > active.expires_at:
        _active_code = None
        raise refused
    if not secrets.compare_digest(hash_secret(_normalise_code(code)), active.code_hash):
        active.failed_attempts += 1
        if active.failed_attempts >= _MAX_FAILED_ATTEMPTS:
            _active_code = None
        raise refused
    _active_code = None
    return active.library


def _client_key(address: str) -> str:
    """An IPv6 client is its /64: one host holds a whole prefix and can rotate within it."""
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return address
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:
            return str(ip.ipv4_mapped)
        return str(ipaddress.ip_network(f"{ip}/64", strict=False))
    return str(ip)


def _count_attempt(address: str) -> None:
    now = time.monotonic()
    client = _client_key(address)
    # Popped and re-inserted, so the dict's order is least recently active first.
    window = _attempts.pop(client, None) or deque()
    if len(_attempts) >= _MAX_TRACKED_CLIENTS:
        del _attempts[next(iter(_attempts))]
    _attempts[client] = window
    while window and now - window[0] > _CODE_TTL_S:
        window.popleft()
    if len(window) >= _MAX_ATTEMPTS_PER_CLIENT:
        raise TooManyRequests("Too many pairing attempts from this device. Wait a few minutes.")
    window.append(now)


async def pair(repo: DeviceRepo, code: str, name: str, client: str) -> tuple[DeviceModel, str]:
    name = name.strip()
    if not name:
        raise InvalidInput("A device needs a name, so it can be told apart when revoking.")
    _count_attempt(client)
    library = _consume_code(code)
    token = _TOKEN_PREFIX + secrets.token_urlsafe(32)
    device = await repo.create(
        name=name, token_hash=hash_secret(token), library=library, scopes=DEFAULT_DEVICE_SCOPES
    )
    return device, token


class TokenRefusal(StrEnum):
    """Why a bearer token admits nothing. A phone deletes its copy of the library only for
    `REVOKED`: an unknown token is also what another Luminary, or this one after its library
    was replaced, answers a phone that is still paired with the right one."""

    REVOKED = "device_revoked"
    UNKNOWN = "device_unknown"


async def resolve_token(repo: DeviceRepo, token: str) -> Principal | TokenRefusal:
    """The principal a bearer token stands for, or why it stands for none."""
    device = await repo.by_token_hash(hash_secret(token))
    if device is None:
        return TokenRefusal.UNKNOWN
    if device.revoked_at is not None:
        return TokenRefusal.REVOKED
    return await _admit(repo, device)


async def resolve_link(repo: DeviceRepo, device_id: str) -> Principal | None:
    """The principal a verified media link stands for: its device, reading only."""
    device = await repo.get(device_id)
    if device is None or device.revoked_at is not None:
        return None
    principal = await _admit(repo, device)
    return replace(principal, scopes=principal.scopes & {"read"}, via_link=True)


async def _admit(repo: DeviceRepo, device: DeviceModel) -> Principal:
    """The principal of a device still paired, its last sighting noted."""
    now = datetime.now(UTC)
    seen = device.last_seen_at
    if seen is not None and seen.tzinfo is None:
        seen = seen.replace(tzinfo=UTC)
    if seen is None or now - seen > _TOUCH_INTERVAL:
        await repo.touch(device, now)
    # A scope this build does not know grants nothing.
    scopes = frozenset(device.scopes or ()) & frozenset(DEVICE_SCOPES)
    return Principal(kind="device", device_id=device.id, library=device.library, scopes=scopes)


async def list_devices(repo: DeviceRepo) -> Sequence[DeviceModel]:
    return await repo.list()


async def revoke(repo: DeviceRepo, device_id: str) -> DeviceModel:
    return await repo.revoke(device_id)
