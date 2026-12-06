"""Short-lived signed links for media a paired device loads without its token (#535, I-88).

`<img>`, `<audio>` and pdf.js cannot send `Authorization`, so the device asks for a
signature over (device, expiry, path) and sends it as `?sig=`. The key lives only in this
process: a restart voids every link, which lives ten minutes anyway, and no key is kept at
rest. A link admits only its device, and verifying reads the device's row, so revoking the
device voids its links at once (`runtime/request_auth.py`).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import time
from collections.abc import Sequence
from urllib.parse import unquote

from app.exceptions import InvalidInput
from app.types import Principal

LINK_TTL_S = 600
_KEY = secrets.token_bytes(32)


def _mac(device_id: str, expires: int, path: str) -> str:
    message = f"{device_id}\n{expires}\n{path}".encode()
    digest = hmac.new(_KEY, message, hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def sign(device_id: str, path: str, now: float | None = None) -> tuple[str, int]:
    """A signature for *path* as the server will see it (percent-decoded), and its expiry."""
    expires = int(time.time() if now is None else now) + LINK_TTL_S
    return f"{device_id}.{expires}.{_mac(device_id, expires, unquote(path))}", expires


def sign_for(principal: Principal | None, paths: Sequence[str]) -> tuple[list[str], int]:
    """Signatures for *paths*, for the paired device asking with its token."""
    if principal is None or principal.kind != "device" or principal.device_id is None:
        raise InvalidInput("Only a paired device needs media links.")
    if principal.via_link:
        raise InvalidInput("A media link cannot ask for more links.")
    for path in paths:
        _check_path(path)
    now = time.time()
    signed = [sign(principal.device_id, path, now) for path in paths]
    return [sig for sig, _ in signed], int(now) + LINK_TTL_S


def _check_path(path: str) -> None:
    """A link signs a bare path; the query carries only the signature."""
    if not path.startswith("/") or "?" in path or "#" in path:
        raise InvalidInput(f"Not a path on this server: {path!r}")


def verified_device(sig: str, path: str, now: float | None = None) -> str | None:
    """The device a link for *path* was signed for, or None if it is forged or expired."""
    parts = sig.split(".")
    if len(parts) != 3 or not parts[1].isdigit():
        return None
    device_id, expires_s, mac = parts
    expires = int(expires_s)
    current = time.time() if now is None else now
    # The upper bound refuses an expiry this process would never have signed.
    if not current <= expires <= current + LINK_TTL_S:
        return None
    if not hmac.compare_digest(mac, _mac(device_id, expires, path)):
        return None
    return device_id
