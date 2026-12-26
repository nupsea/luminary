"""Device pairing and revocation.

Routes: POST /devices/pairing-code, POST /devices/pair, GET /devices, DELETE /devices/{id},
GET and PUT /devices/remote (this computer's Tailscale name, for phones)

Always registered: pairing is how any caller other than the app gets in, in both modes.
Only `/devices/pair` is reachable unpaired (`runtime/request_auth.py`); no route here
declares a device scope, so a paired device cannot mint codes or revoke its peers.
"""

from datetime import datetime
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field

from app.models import DeviceModel
from app.repos.device_repo import DeviceRepo, get_device_repo
from app.services import devices as device_service
from app.services import remote_access, tailscale_status

router = APIRouter(prefix="/devices", tags=["devices"])


class PairingCodeResponse(BaseModel):
    code: str
    expires_at: datetime
    # The https address a phone pairs with, for the QR code; None until one is set.
    server: str | None = None
    # Whether Tailscale forwards that address to this app. False: a phone given it reaches
    # nothing, or another app on this computer, which refuses a code it never issued.
    # None: Tailscale could not be asked, as in a container with a sidecar.
    serving: bool | None = None
    # The port this app answers on, and the ports Tailscale forwards to instead.
    port: int | None = None
    serve_ports: list[int] = Field(default_factory=list)


class RemoteAccessResponse(BaseModel):
    # This computer's Tailscale name, as set in Settings > Devices.
    host: str | None
    # The https address a phone uses: the setting, else a ts.net name from the environment.
    server: str | None
    # Names set by LUMINARY_ALLOWED_HOSTS, which the setting cannot change.
    from_environment: list[str]
    # The port `tailscale serve` must forward to.
    port: int | None
    # What Tailscale on this computer reports; all None when it is not installed or not running.
    # This computer's ts.net name, offered so nobody has to look it up.
    tailscale_name: str | None = None
    # Whether the tailnet issues HTTPS certificates (admin console, DNS page).
    https_ready: bool | None = None
    # Whether `tailscale serve` already forwards to `port`.
    serving: bool | None = None
    # The ports `tailscale serve` forwards to; one that is not `port` belongs to another app.
    serve_ports: list[int] = Field(default_factory=list)


class RemoteAccessUpdate(BaseModel):
    # None or "" turns remote access from Settings off.
    host: str | None = Field(None, max_length=300)


class PairRequest(BaseModel):
    code: str = Field(..., min_length=1, max_length=32)
    name: str = Field(..., min_length=1, max_length=80)


class PairResponse(BaseModel):
    device_id: str
    name: str
    # Shown once; only its hash is kept.
    token: str


class DeviceResponse(BaseModel):
    id: str
    name: str
    created_at: datetime
    last_seen_at: datetime | None
    revoked_at: datetime | None


def _to_response(device: DeviceModel) -> DeviceResponse:
    return DeviceResponse(
        id=device.id,
        name=device.name,
        created_at=device.created_at,
        last_seen_at=device.last_seen_at,
        revoked_at=device.revoked_at,
    )


@router.post("/pairing-code", response_model=PairingCodeResponse)
async def create_pairing_code(request: Request) -> PairingCodeResponse:
    code, expires_at = device_service.issue_pairing_code()
    response = PairingCodeResponse(
        code=code, expires_at=expires_at, server=remote_access.phone_server()
    )
    if response.server is None:
        return response
    # The code lives in this process only, so the address must lead here (phone-testing.md).
    port = _request_port(request)
    tailscale = await tailscale_status.probe(port)
    if tailscale is not None:
        response.server = _address_here(response.server, tailscale)
        response.serving = tailscale.serving
        response.port = port
        response.serve_ports = list(tailscale.serve_ports)
    return response


def _request_port(request: Request) -> int | None:
    server = request.scope.get("server")
    return server[1] if server else None


def _address_here(
    server: str | None, tailscale: tailscale_status.TailscaleState | None
) -> str | None:
    """The phone's address with the port Tailscale serves this app on, such as :8443.

    Only for the name this server answers to: an address on another name would be refused
    by the host check (`HostGuard`), so the configured one stands and Settings says why.
    """
    if server is None or tailscale is None or tailscale.address is None:
        return server
    same_name = urlsplit(tailscale.address).hostname == urlsplit(server).hostname
    return tailscale.address if same_name else server


async def _remote_response(request: Request) -> RemoteAccessResponse:
    port = _request_port(request)
    tailscale = await tailscale_status.probe(port)
    return RemoteAccessResponse(
        host=remote_access.phone_host(),
        server=_address_here(remote_access.phone_server(), tailscale),
        from_environment=sorted(remote_access.remote_hosts() - {remote_access.phone_host()}),
        port=port,
        tailscale_name=tailscale.name if tailscale else None,
        https_ready=tailscale.https_ready if tailscale else None,
        serving=tailscale.serving if tailscale else None,
        serve_ports=list(tailscale.serve_ports) if tailscale else [],
    )


@router.get("/remote", response_model=RemoteAccessResponse)
async def get_remote_access(request: Request) -> RemoteAccessResponse:
    return await _remote_response(request)


@router.put("/remote", response_model=RemoteAccessResponse)
async def set_remote_access(req: RemoteAccessUpdate, request: Request) -> RemoteAccessResponse:
    await remote_access.set_phone_host(req.host)
    return await _remote_response(request)


@router.post("/pair", response_model=PairResponse, status_code=201)
async def pair_device(
    req: PairRequest, request: Request, repo: DeviceRepo = Depends(get_device_repo)
) -> PairResponse:
    client = request.client.host if request.client else ""
    device, token = await device_service.pair(repo, req.code, req.name, client)
    return PairResponse(device_id=device.id, name=device.name, token=token)


@router.get("", response_model=list[DeviceResponse])
async def list_devices(repo: DeviceRepo = Depends(get_device_repo)) -> list[DeviceResponse]:
    return [_to_response(d) for d in await device_service.list_devices(repo)]


@router.delete("/{device_id}", status_code=204)
async def revoke_device(device_id: str, repo: DeviceRepo = Depends(get_device_repo)) -> Response:
    await device_service.revoke(repo, device_id)
    return Response(status_code=204)
