"""The /api alias full mode answers for the phone app (#535): only /api, path and raw path."""

import pytest

from app.runtime.api_alias import ApiPrefixAlias, strip_alias


@pytest.mark.parametrize(
    ("path", "bare"),
    [
        ("/api/devices/pair", "/devices/pair"),
        ("/api", "/"),
        ("/api/", "/"),
        ("/apihealth", None),  # not under the alias, only its letters
        ("/devices/pair", None),
        ("/x/api/y", None),
    ],
)
def test_only_paths_under_api_lose_it(path, bare):
    assert strip_alias(path) == bare


async def test_the_raw_path_keeps_its_encoding_without_the_alias():
    seen = {}

    async def app(scope, receive, send):
        seen.update(path=scope["path"], raw_path=scope["raw_path"])

    scope = {
        "type": "http",
        "path": "/api/images/an image/raw",
        "raw_path": b"/api/images/an%20image/raw",
    }
    await ApiPrefixAlias(app)(scope, None, None)
    assert seen == {"path": "/images/an image/raw", "raw_path": b"/images/an%20image/raw"}
    assert scope["path"] == "/api/images/an image/raw"  # the caller's scope is untouched


async def test_lifespan_passes_through():
    seen = []

    async def app(scope, receive, send):
        seen.append(scope)

    scope = {"type": "lifespan"}
    await ApiPrefixAlias(app)(scope, None, None)
    assert seen == [scope]
