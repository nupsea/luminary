"""Who a request acts for, and the refusal of every caller that is neither the app nor paired.

The backend binds loopback, but any page in any tab can still reach it: a form POST or a
text/plain fetch is sent without a CORS preflight and runs before the browser hides the
response. So a browser request is tokenless only from the app's own origin; any other
origin needs a paired device's bearer token (`services/devices.py`). A request with no
`Origin` is either a same-origin read or not from a browser at all (the shell, smoke,
evals); a browser marks the cross-site kind with `Sec-Fetch-Site`, and that one is refused.

Those headers are only evidence on loopback. A server that answers beyond it
(`LUMINARY_ALLOWED_HOSTS`, #511) admits a client from beyond loopback by token alone, since a
direct client writes whatever `Origin` and `Host` it likes. A same-host reverse proxy
(`tailscale serve`, Caddy) connects from 127.0.0.1, so a request is from beyond loopback if
its address is not loopback, OR it names a host that is not, OR it carries a forwarding header.
The forwarding header counts in every configuration: neither the desktop app nor `make dev`
sends one, so only a proxy does. uvicorn, launched without `--proxy-headers` flags everywhere,
also rewrites the address from `X-Forwarded-For` when the connection is from 127.0.0.1
(`FORWARDED_ALLOW_IPS`). A proxy that rewrites `Host` to loopback and forwards nothing
(nginx's default `proxy_pass`) is indistinguishable from this computer and is unsupported.

A request from beyond loopback must arrive over TLS (I-87, #535), or its bearer token and any
pairing code cross the network in clear. TLS ends at `tailscale serve` on this machine, which
marks a request it received over TLS with `X-Forwarded-Proto: https`; uvicorn turns that into the
`https` scheme only for a connection from 127.0.0.1, so a client elsewhere cannot claim it.

What an admitted device may then do is decided after routing (#532): a route is the app's
alone unless it declares a device scope (`device_scope`), and `authorize_route`, an app-wide
dependency, admits a device only to a route whose scope its token holds. A device may also
arrive by a signed media link in place of its token (`services/media_links.py`); that admits
a GET of the signed path only, on a route that declares `media_link`.

The request then runs in its principal's library (#388): a device's is the one it paired into,
the app's is the active library (`services/libraries.py`). Devices are looked up in the
default library's database, the registry, whatever library they belong to.

Pure ASGI, like `RequestLogMiddleware`, so SSE responses are not wrapped.
"""

from __future__ import annotations

import dataclasses
import ipaddress
from collections.abc import Callable
from urllib.parse import urlsplit

from fastapi import Depends, Request
from fastapi.params import Depends as DependsParam
from fastapi.routing import APIRoute
from starlette.datastructures import Headers, QueryParams
from starlette.responses import JSONResponse, PlainTextResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.database import get_session_factory
from app.exceptions import Forbidden
from app.library import use_library
from app.repos.device_repo import DeviceRepo
from app.runtime.api_alias import API_ALIAS
from app.runtime.library_work import serve_library
from app.services.devices import TokenRefusal, resolve_link, resolve_token
from app.services.libraries import active_library
from app.services.media_links import verified_device
from app.types import DEFAULT_LIBRARY, LOCAL_PRINCIPAL, DeviceScope, Principal

# Vite's dev server, and the port it falls back to when 5173 is taken (`make clean`).
DEV_APP_ORIGINS = frozenset(
    f"http://{host}:{port}" for host in ("localhost", "127.0.0.1") for port in (5173, 5174)
)

# The phone app's webview (Tauri: iOS, then Android without and with its https scheme).
# CORS only lets it read responses; every request from it still needs a device token.
PHONE_APP_ORIGINS = frozenset(
    {"tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"}
)

_UNPAIRED = "This origin is not paired with Luminary. Pair it under Settings > Devices."
# Each refusal of a token names its reason in `code`, which the phone acts on (`TokenRefusal`).
_TOKEN_REFUSED = {
    TokenRefusal.REVOKED: (
        "This device's pairing was revoked. Pair it again under Settings > Devices."
    ),
    TokenRefusal.UNKNOWN: (
        "This server has no pairing for this device: it may be another Luminary, or its "
        "library was replaced. Pair it again under Settings > Devices."
    ),
}
_REMOTE = "Requests from another machine need a paired device's token."
_LOCAL_ONLY = "Only Luminary on this computer can do this; a paired device cannot."
_LINK_REFUSED = "This media link has expired, or its device was revoked. Ask for a new one."
_LINK_ONLY_MEDIA = "A media link only reads the media it was signed for."
_CLEARTEXT = (
    "Luminary is reached from another machine only over HTTPS. "
    "Serve it with `tailscale serve` and use its https://<name>.ts.net address."
)
_SECURE_SCHEMES = frozenset({"https", "wss"})


# Served at the origin root in every mode, where smoke reads it.
SCHEMA_PATH = "/openapi.json"
_LOOPBACK_NAMES = frozenset({"127.0.0.1", "localhost", "::1"})
_FORWARDING_HEADERS = ("forwarded", "x-forwarded-for", "x-forwarded-host", "x-real-ip")


def is_loopback(client: tuple[str, int] | None) -> bool:
    if client is None:
        return False
    try:
        return ipaddress.ip_address(client[0]).is_loopback
    except ValueError:
        return False


def is_forwarded(scope: Scope) -> bool:
    """Whether a proxy relayed the request: only a proxy writes these."""
    headers = Headers(scope=scope)
    return any(name in headers for name in _FORWARDING_HEADERS)


def from_beyond_loopback(scope: Scope) -> bool:
    """Whether the request came from another machine, directly or through a proxy here."""
    if not is_loopback(scope.get("client")) or is_forwarded(scope):
        return True
    host = urlsplit(f"//{Headers(scope=scope).get('host', '')}").hostname or ""
    return host not in _LOOPBACK_NAMES


def require_this_computer(request: Request) -> None:
    """For a tool route (the API docs): this computer only, never a device."""
    if is_device(request) or from_beyond_loopback(request.scope):
        raise Forbidden(_LOCAL_ONLY)


class _DeviceAccess:
    """Marks a route a device may call with `scope`. Never called for its result."""

    def __init__(self, scope: DeviceScope) -> None:
        self.scope = scope

    def __call__(self) -> None:
        return None


def device_scope(scope: DeviceScope) -> DependsParam:
    """Declare, on a route or a whole router, the device scope that admits a device to it."""
    return Depends(_DeviceAccess(scope))


class _LinkAccess:
    """Marks a media route a signed link may read. Never called for its result."""

    def __call__(self) -> None:
        return None


def media_link() -> DependsParam:
    """Declare that a signed media link (`?sig=`) may GET this route, beside its read scope."""
    return Depends(_LinkAccess())


def accepts_link(route: APIRoute) -> bool:
    return any(isinstance(dep.call, _LinkAccess) for dep in route.dependant.dependencies)


def _link_reads(method: str, route: object) -> bool:
    return method in ("GET", "HEAD") and isinstance(route, APIRoute) and accepts_link(route)


def route_scopes(route: APIRoute) -> list[DeviceScope]:
    """Every device scope `route` declares; none means the app's alone."""
    return [
        dep.call.scope
        for dep in route.dependant.dependencies
        if isinstance(dep.call, _DeviceAccess)
    ]


def is_device(request: Request) -> bool:
    principal: Principal | None = getattr(request.state, "principal", None)
    return principal is not None and principal.kind == "device"


def authorize_route(request: Request) -> None:
    """Admit a device only to a route that declares a scope its token holds."""
    principal: Principal | None = getattr(request.state, "principal", None)
    # None: pairing, or a path the middleware does not guard. The app itself may do anything.
    if principal is None or principal.kind == "local":
        return
    route = request.scope.get("route")
    if principal.via_link and not _link_reads(request.method, route):
        raise Forbidden(_LINK_ONLY_MEDIA)
    scopes = route_scopes(route) if isinstance(route, APIRoute) else []
    if not scopes:
        raise Forbidden(_LOCAL_ONLY)
    if not principal.scopes.issuperset(scopes):
        raise Forbidden(f"This device was not given the {', '.join(scopes)} permission.")


def needs_token(
    origin: str | None, sec_fetch_site: str | None, own_origin: str, app_origins: frozenset[str]
) -> bool:
    if origin is not None:
        return origin != own_origin and origin not in app_origins
    return sec_fetch_site == "cross-site"


class HostGuard:
    """Refuse a `Host` this server does not answer to, against DNS rebinding (#511).

    The app's own origin is trusted without a token, and a hostile page can rebind its
    own domain to 127.0.0.1 and become same-origin; pinning Host rejects it before
    routing. Unlike Starlette's TrustedHostMiddleware the names are read per request,
    so the phone's address set in Settings applies without a restart.
    """

    def __init__(self, app: ASGIApp, *, remote_hosts: Callable[[], frozenset[str]]) -> None:
        self.app = app
        self.remote_hosts = remote_hosts

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] in ("http", "websocket"):
            host = urlsplit(f"//{Headers(scope=scope).get('host', '')}").hostname or ""
            if host not in _LOOPBACK_NAMES and host not in self.remote_hosts():
                if scope["type"] == "websocket":
                    await send({"type": "websocket.close", "code": 1008})
                else:
                    await PlainTextResponse("Invalid host header", 400)(scope, receive, send)
                return
        await self.app(scope, receive, send)


class RequestAuthMiddleware:
    def __init__(
        self,
        app: ASGIApp,
        *,
        api_prefix: str,
        app_origins: frozenset[str],
        pair_path: str,
        remote_needs_token: bool | Callable[[], bool] = False,
        api_alias: bool = False,
    ) -> None:
        self.app = app
        # A callable is read per request: the phone's address is set while the app runs.
        self.remote_needs_token = (
            remote_needs_token if callable(remote_needs_token) else lambda: remote_needs_token
        )
        self.api_prefix = api_prefix
        self.app_origins = app_origins
        # Reachable unpaired, or nothing could ever pair. Under the /api alias too where
        # `ApiPrefixAlias` answers it (full mode): the phone pairs there (`runtime/api_alias.py`).
        aliased = {API_ALIAS + pair_path} if api_alias else set()
        self.pair_paths = frozenset({pair_path, *aliased})

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket") or not self._guards(scope["path"]):
            await self.app(scope, receive, send)
            return

        # Before the token is read or a pairing code checked: either would already have crossed.
        if self._remote(scope) and scope.get("scheme") not in _SECURE_SCHEMES:
            await self._refuse(scope, receive, send, _CLEARTEXT, status=403)
            return

        principal, refusal = await self._principal(scope)
        if refusal is not None:
            await self._refuse(scope, receive, send, refusal)
            return

        if principal is not None and principal.kind == "local":
            principal = dataclasses.replace(principal, library=active_library())
        library = principal.library if principal is not None else DEFAULT_LIBRARY
        if library != DEFAULT_LIBRARY:  # startup serves the default
            await serve_library(library)
        scope.setdefault("state", {})["principal"] = principal
        with use_library(library):
            await self.app(scope, receive, send)

    async def _principal(self, scope: Scope) -> tuple[Principal | None, str | None]:
        """Who the request acts for, or why it is refused. No principal only for pairing."""
        headers = Headers(scope=scope)
        presented = await self._presented(scope, headers)
        if presented is not None:
            return presented
        if scope["path"] in self.pair_paths:
            return None, None
        if self._remote(scope):
            return None, _REMOTE
        own_origin = f"{scope.get('scheme', 'http')}://{headers.get('host', '')}"
        if needs_token(
            headers.get("origin"), headers.get("sec-fetch-site"), own_origin, self.app_origins
        ):
            return None, _UNPAIRED
        return LOCAL_PRINCIPAL, None

    async def _presented(
        self, scope: Scope, headers: Headers
    ) -> tuple[Principal | None, str | None] | None:
        """The device a token or a media link stands for, or why it is refused; None if neither."""
        authorization = headers.get("authorization")
        if authorization is not None:
            admitted = await self._device(authorization)
            if isinstance(admitted, TokenRefusal):
                return None, admitted
            return admitted, None
        sig = QueryParams(scope.get("query_string", b"")).get("sig")
        if sig is not None:
            principal = await self._linked(sig, scope["path"])
            return (principal, None) if principal is not None else (None, _LINK_REFUSED)
        return None

    def _remote(self, scope: Scope) -> bool:
        """Whether the request is from another machine: relayed, or arrived from beyond loopback."""
        return is_forwarded(scope) or (self.remote_needs_token() and from_beyond_loopback(scope))

    def _guards(self, path: str) -> bool:
        # In public mode only the API and its schema are guarded: the SPA's files are public,
        # and the root health routes are what the shell reads before the SPA exists.
        return not self.api_prefix or path.startswith(self.api_prefix + "/") or path == SCHEMA_PATH

    @staticmethod
    async def _device(authorization: str) -> Principal | TokenRefusal:
        scheme, _, token = authorization.partition(" ")
        if scheme.lower() != "bearer" or not token.strip():
            return TokenRefusal.UNKNOWN
        with use_library(DEFAULT_LIBRARY):
            async with get_session_factory()() as session:
                return await resolve_token(DeviceRepo(session), token.strip())

    @staticmethod
    async def _linked(sig: str, path: str) -> Principal | None:
        device_id = verified_device(sig, path)
        if device_id is None:
            return None
        with use_library(DEFAULT_LIBRARY):
            async with get_session_factory()() as session:
                return await resolve_link(DeviceRepo(session), device_id)

    @staticmethod
    async def _refuse(
        scope: Scope, receive: Receive, send: Send, refusal: str, status: int = 401
    ) -> None:
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        # A token cannot cure a 403, so only a 401 invites one.
        headers = {"WWW-Authenticate": "Bearer"} if status == 401 else {}
        body: dict[str, str] = {"detail": refusal}
        if isinstance(refusal, TokenRefusal):
            body = {"detail": _TOKEN_REFUSED[refusal], "code": refusal.value}
        response = JSONResponse(body, status_code=status, headers=headers)
        await response(scope, receive, send)
