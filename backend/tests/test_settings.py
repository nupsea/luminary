"""Tests for LLM settings service — keychain storage, sentinel, migration, and routing."""

import asyncio

import keyring
import keyring.backend
import keyring.errors
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

import app.services.settings_service as svc_module
from app.main import app
from app.models import SettingsModel
from app.services.settings_service import (
    _DEFAULTS,
    _KEYCHAIN_SENTINEL,
    decrypt_setting,
    encrypt_setting,
    get_effective_routing,
    get_llm_error_message,
    update_llm_settings,
)

# Fixtures


@pytest.fixture
def test_db(memory_db, monkeypatch):
    # Model listing honours env keys, so a developer's own key must not reach these tests.
    for var in ("OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GOOGLE_API_KEY"):
        monkeypatch.delenv(var, raising=False)
    svc_module._cache.update(_DEFAULTS)
    yield memory_db.engine, memory_db.factory
    svc_module._cache.update(_DEFAULTS)


# Tests


async def test_default_mode_is_private(test_db):
    """GET /settings/llm returns mode=private with no DB rows written."""
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        import unittest.mock

        with unittest.mock.patch(
            "app.routers.settings._fetch_ollama_models", return_value=(False, [])
        ):
            resp = await client.get("/settings/llm")

    assert resp.status_code == 200
    data = resp.json()
    assert data["mode"] == "private"
    assert data["has_openai_key"] is False
    assert data["has_anthropic_key"] is False
    assert data["has_google_key"] is False


async def test_patch_llm_settings_persists_mode(test_db):
    """PATCH /settings/llm persists mode and provider changes."""
    import unittest.mock

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with unittest.mock.patch(
            "app.routers.settings._fetch_ollama_models", return_value=(False, [])
        ):
            resp = await client.patch(
                "/settings/llm",
                json={"mode": "cloud", "provider": "anthropic"},
            )

    assert resp.status_code == 200
    data = resp.json()
    assert data["mode"] == "cloud"
    assert data["provider"] == "anthropic"
    assert svc_module._cache["llm_mode"] == "cloud"
    assert svc_module._cache["cloud_provider"] == "anthropic"


async def test_local_models_default_to_config_and_are_settable(test_db, monkeypatch):
    """Installing a model you cannot then select is not a setting.

    Both were config-only, so the vision model a user installed could never be
    put to use without editing .env.
    """
    import unittest.mock

    from app.model_registry import default_chat_model, default_vision_model
    from app.services.settings_service import get_local_chat_model, get_vision_model

    # Compared against the registry, not raw config: with nothing chosen these
    # fall back to the *host-aware* default, which deliberately differs from the
    # configured value on a machine that can hold something better. Asserting
    # equality with `get_settings().LITELLM_DEFAULT_MODEL` passed only while a
    # developer .env happened to name the same model the registry resolved to.
    assert get_local_chat_model() == default_chat_model()
    assert get_vision_model() == default_vision_model()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with unittest.mock.patch(
            "app.routers.settings._fetch_ollama_models",
            return_value=(True, ["ollama/qwen3:8b", "ollama/qwen2.5vl:7b"]),
        ):
            resp = await client.patch(
                "/settings/llm",
                json={"local_chat_model": "ollama/qwen3:8b", "vision_model": "qwen2.5vl:7b"},
            )

    assert resp.status_code == 200
    data = resp.json()
    assert data["local_chat_model"] == "ollama/qwen3:8b"
    # A bare name is stored as given and normalised on read.
    assert data["vision_model"] == "ollama/qwen2.5vl:7b"
    assert get_vision_model() == "ollama/qwen2.5vl:7b"

    # The chat routing follows the choice, not the config default.
    assert get_effective_routing()[0] == "ollama/qwen3:8b"
    # And what the UI reports as active is what routing uses -- those disagreed.
    assert data["active_model"] == "ollama/qwen3:8b"


async def test_clearing_a_model_choice_falls_back_to_config(test_db):
    """Empty means 'use the configured default', not 'leave unchanged'."""
    import unittest.mock

    from app.config import get_settings
    from app.services.settings_service import get_vision_model

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with unittest.mock.patch(
            "app.routers.settings._fetch_ollama_models", return_value=(False, [])
        ):
            await client.patch("/settings/llm", json={"vision_model": "ollama/other-vl:3b"})
            assert get_vision_model() == "ollama/other-vl:3b"

            await client.patch("/settings/llm", json={"vision_model": ""})

    assert get_vision_model() == get_settings().VISION_MODEL


async def test_patch_llm_settings_rejects_unknown_fields(test_db):
    """PATCH /settings/llm returns 422 for unknown field names (extra='forbid')."""
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.patch(
            "/settings/llm",
            json={"mode": "cloud", "rogue_field": "x"},
        )
    assert resp.status_code == 422


@pytest.mark.parametrize("provider", ["openai", "anthropic", "gemini"])
async def test_every_provider_lists_models_before_a_key_is_saved(test_db, provider):
    """Gemini listed nothing without a key, so its model field showed the previous
    provider's `gpt-4o-mini` and asked for a key the form had not offered yet."""
    from app.services.cloud_models import PROVIDER_DEFAULT_MODEL

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/settings/llm/models", params={"provider": provider})
    assert resp.status_code == 200
    models = resp.json()
    assert models[0]["id"] == PROVIDER_DEFAULT_MODEL[provider]
    assert [m["id"] for m in models if m["recommended"]] == [PROVIDER_DEFAULT_MODEL[provider]]


def test_curated_prices_come_from_the_cost_map():
    """Prices are litellm's, never typed here: the hand table had Haiku 4.5 at a
    quarter of its price. A model the map does not know is shown without one."""
    import litellm

    from app.services.cloud_models import _price_per_million

    entry = litellm.model_cost["claude-haiku-4-5-20251001"]
    assert _price_per_million("anthropic", "claude-haiku-4-5-20251001") == (
        round(entry["input_cost_per_token"] * 1e6, 4),
        round(entry["output_cost_per_token"] * 1e6, 4),
    )
    # Gemini entries are keyed `gemini/<id>` in the map.
    assert _price_per_million("gemini", "gemini-3.1-pro-preview")[0] is not None
    assert _price_per_million("openai", "gpt-99-unknown") == (None, None)


async def test_gemini_lists_live_models_with_a_key_and_drops_retired_ones(test_db, monkeypatch):
    import httpx

    seen: dict = {}

    def handle(request: httpx.Request) -> httpx.Response:
        seen["key"] = request.headers.get("x-goog-api-key")
        seen["url"] = str(request.url)
        return httpx.Response(
            200,
            json={
                "models": [
                    {
                        "name": "models/gemini-9-flash",
                        "supportedGenerationMethods": ["generateContent"],
                    },
                    {
                        "name": "models/gemini-3.8-flash",
                        "displayName": "Gemini 3.8 Flash",
                        "supportedGenerationMethods": ["generateContent"],
                    },
                    {
                        "name": "models/gemini-2.0-flash",
                        "supportedGenerationMethods": ["generateContent"],
                    },
                    {
                        "name": "models/text-embedding-004",
                        "supportedGenerationMethods": ["embedContent"],
                    },
                ]
            },
        )

    real = httpx.AsyncClient
    transport = httpx.MockTransport(handle)
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: real(transport=transport, **kw))
    svc_module._cache["google_api_key"] = "AIza-test"

    async with real(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/settings/llm/models", params={"provider": "gemini"})
    assert [m["id"] for m in resp.json()] == ["gemini-3.8-flash", "gemini-9-flash"]
    # The key travels in a header, never in a URL a log line could print.
    assert seen["key"] == "AIza-test"
    assert "AIza-test" not in seen["url"]


def _mock_provider(
    monkeypatch, status: int, body: dict | None = None, exc: Exception | None = None
):
    import httpx

    def handle(_request: httpx.Request) -> httpx.Response:
        if exc is not None:
            raise exc
        return httpx.Response(status, json=body or {})

    real = httpx.AsyncClient
    transport = httpx.MockTransport(handle)
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: real(transport=transport, **kw))
    return real


async def test_a_key_the_provider_accepts_is_saved(test_db, monkeypatch):
    real = _mock_provider(monkeypatch, 200, {"models": []})
    async with real(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(
            "/settings/llm/key", json={"provider": "gemini", "api_key": "  AIza-good  "}
        )
        settings = (await client.get("/settings/llm")).json()
    assert resp.status_code == 200
    assert resp.json()["status"] == "verified"
    assert resp.json()["saved"] is True
    assert svc_module._cache["google_api_key"] == "AIza-good"
    assert settings["has_google_key"] is True


async def test_a_key_the_provider_refuses_is_not_saved(test_db, monkeypatch):
    body = {
        "error": {
            "code": 400,
            "message": "API key not valid.",
            "status": "INVALID_ARGUMENT",
            "details": [{"reason": "API_KEY_INVALID"}],
        }
    }
    real = _mock_provider(monkeypatch, 400, body)
    async with real(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post("/settings/llm/key", json={"provider": "gemini", "api_key": "bad"})
    assert resp.json()["status"] == "rejected"
    assert resp.json()["saved"] is False
    assert svc_module._cache["google_api_key"] == ""


async def test_a_region_refusal_is_not_reported_as_a_bad_key(test_db, monkeypatch):
    """Google also answers 400 for an unsupported region; another key would not help."""
    body = {
        "error": {
            "code": 400,
            "message": "User location is not supported for the API use.",
            "status": "FAILED_PRECONDITION",
        }
    }
    real = _mock_provider(monkeypatch, 400, body)
    async with real(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post("/settings/llm/key", json={"provider": "gemini", "api_key": "k"})
    data = resp.json()
    assert data["status"] == "unchecked"
    assert "User location is not supported" in data["message"]


async def test_an_unreachable_provider_keeps_the_key(test_db, monkeypatch):
    import httpx

    real = _mock_provider(monkeypatch, 0, exc=httpx.ConnectError("Name or service not known"))
    async with real(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(
            "/settings/llm/key", json={"provider": "openai", "api_key": "sk-x"}
        )
    data = resp.json()
    assert data["status"] == "unchecked"
    assert data["saved"] is True
    assert "could not find the server" in data["message"]
    assert svc_module._cache["openai_api_key"] == "sk-x"


async def test_a_blank_key_is_refused_before_any_request(test_db):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post("/settings/llm/key", json={"provider": "gemini", "api_key": "   "})
    assert resp.status_code == 422


async def test_openai_model_list_fetches_live_when_key_configured(test_db):
    """A configured key means whatever that key can actually reach, not a
    fixed curated roster -- regression test for a hardcoded OpenAI list that
    never checked what the user's own key could see.
    """
    import unittest.mock

    svc_module._cache["openai_api_key"] = "sk-test-key"
    with unittest.mock.patch(
        "litellm.get_valid_models", return_value=["gpt-4o", "gpt-6-preview"]
    ) as mock_list:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            resp = await client.get("/settings/llm/models", params={"provider": "openai"})
    assert resp.status_code == 200
    ids = {m["id"] for m in resp.json()}
    assert ids == {"gpt-4o", "gpt-6-preview"}
    assert mock_list.call_args.kwargs["api_key"] == "sk-test-key"
    assert mock_list.call_args.kwargs["custom_llm_provider"] == "openai"


async def test_anthropic_model_list_strips_the_provider_prefix(test_db):
    """litellm's Anthropic `get_models` returns `anthropic/<id>` while its
    OpenAI one returns a bare id. Every consumer re-attaches the prefix, so a
    prefixed id passed through becomes `anthropic/anthropic/claude-...` and
    resolves to nothing.
    """
    import unittest.mock

    svc_module._cache["anthropic_api_key"] = "ant-test-key"
    with unittest.mock.patch(
        "litellm.get_valid_models",
        return_value=["anthropic/claude-sonnet-5-5", "anthropic/claude-99-future"],
    ):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            resp = await client.get("/settings/llm/models", params={"provider": "anthropic"})
    assert resp.status_code == 200
    ids = [m["id"] for m in resp.json()]
    assert ids == ["claude-sonnet-5-5", "claude-99-future"]
    assert not any(i.startswith("anthropic/") for i in ids)
    # A known id keeps its display name; an unknown one falls back to the id.
    by_id = {m["id"]: m["name"] for m in resp.json()}
    assert by_id["claude-sonnet-5-5"] == "Claude Sonnet 5.5"
    assert by_id["claude-99-future"] == "claude-99-future"


async def test_model_list_drops_non_chat_models(test_db):
    """`/v1/models` returns embeddings, audio and image models too. A model
    newer than litellm's cost map is kept (that staleness is the bug being
    fixed); a non-chat *family* is dropped whatever its version.
    """
    import unittest.mock

    svc_module._cache["openai_api_key"] = "sk-test-key"
    with unittest.mock.patch(
        "litellm.get_valid_models",
        return_value=[
            "gpt-4o",
            "gpt-7-unreleased",  # newer than the cost map -> kept
            "text-embedding-3-small",
            "whisper-1",
            "dall-e-3",
            "tts-1-hd",
            "sora-2",
            "omni-moderation-latest",
        ],
    ):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            resp = await client.get("/settings/llm/models", params={"provider": "openai"})
    assert resp.status_code == 200
    assert {m["id"] for m in resp.json()} == {"gpt-4o", "gpt-7-unreleased"}


async def test_openai_model_list_falls_back_on_live_failure(test_db):
    """A failed live call must not empty the dropdown -- falls back to curated."""
    import unittest.mock

    svc_module._cache["openai_api_key"] = "sk-test-key"
    with unittest.mock.patch("litellm.get_valid_models", side_effect=RuntimeError("boom")):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            resp = await client.get("/settings/llm/models", params={"provider": "openai"})
    assert resp.status_code == 200
    ids = [m["id"] for m in resp.json()]
    assert "gpt-6-luna" in ids


async def test_openai_model_list_curated_without_key(test_db):
    """No key configured -- the live endpoint is never called, curated list stands."""
    import unittest.mock

    with unittest.mock.patch("litellm.get_valid_models") as mock_list:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            resp = await client.get("/settings/llm/models", params={"provider": "openai"})
    assert resp.status_code == 200
    mock_list.assert_not_called()
    ids = [m["id"] for m in resp.json()]
    assert "gpt-6-luna" in ids


async def test_switch_to_gpt5_persists(test_db):
    """Selecting a GPT-5 model saves and is what the pipeline will resolve."""
    import unittest.mock

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with unittest.mock.patch(
            "app.routers.settings._fetch_ollama_models", return_value=(False, [])
        ):
            resp = await client.patch(
                "/settings/llm",
                json={"mode": "cloud", "provider": "openai", "model": "gpt-5.1"},
            )
    assert resp.status_code == 200
    assert svc_module._cache["cloud_model"] == "gpt-5.1"


async def test_api_key_stored_as_keychain_sentinel(test_db, in_memory_keyring):
    """set() writes '__keychain__' sentinel to SQLite; get() returns original value."""
    engine, factory = test_db
    raw_key = "sk-test-plaintext-secret"

    async with factory() as session:
        await update_llm_settings(session, openai_api_key=raw_key)

    # SQLite row must contain the sentinel, not the raw key
    async with factory() as session:
        result = await session.execute(
            select(SettingsModel).where(SettingsModel.key == "openai_api_key")
        )
        row = result.scalar_one()
        assert row.value == _KEYCHAIN_SENTINEL, f"SQLite stored {row.value!r} instead of sentinel"

    # Keychain holds the raw value
    stored_in_keychain = in_memory_keyring.get_password("luminary", "openai_api_key")
    assert stored_in_keychain == raw_key

    # Cache holds the raw value (used by get_effective_routing)
    assert svc_module._cache["openai_api_key"] == raw_key


async def test_load_resolves_keychain_sentinel(test_db, in_memory_keyring):
    """load_llm_settings() fetches the actual key from keychain when sentinel is stored."""
    engine, factory = test_db
    raw_key = "sk-resolved-from-keychain"

    # Pre-populate keychain and write sentinel directly to SQLite
    in_memory_keyring.set_password("luminary", "openai_api_key", raw_key)
    async with factory() as session:
        session.add(SettingsModel(key="openai_api_key", value=_KEYCHAIN_SENTINEL))
        await session.commit()

    # Reset cache to simulate a fresh load
    svc_module._cache.update(_DEFAULTS)

    async with factory() as session:
        from app.services.settings_service import load_llm_settings

        await load_llm_settings(session)

    assert svc_module._cache["openai_api_key"] == raw_key


async def test_legacy_xor_key_migrated_on_load(test_db, in_memory_keyring):
    """Existing XOR-encrypted DB entries are auto-migrated to keychain on first load."""
    engine, factory = test_db
    raw_key = "sk-old-xor-encrypted"
    xor_hex = encrypt_setting(raw_key)

    # Simulate old DB with XOR-encrypted value
    async with factory() as session:
        session.add(SettingsModel(key="openai_api_key", value=xor_hex))
        await session.commit()

    # Reset cache
    svc_module._cache.update(_DEFAULTS)

    async with factory() as session:
        from app.services.settings_service import load_llm_settings

        await load_llm_settings(session)

    # Cache should hold the raw key after migration
    assert svc_module._cache["openai_api_key"] == raw_key

    # SQLite should now have the sentinel
    async with factory() as session:
        result = await session.execute(
            select(SettingsModel).where(SettingsModel.key == "openai_api_key")
        )
        row = result.scalar_one()
        assert row.value == _KEYCHAIN_SENTINEL

    # Keychain should hold the raw key
    assert in_memory_keyring.get_password("luminary", "openai_api_key") == raw_key


async def test_has_key_boolean_true_after_save(test_db):
    """GET /settings/llm reflects has_openai_key=True after saving a key."""
    import unittest.mock

    engine, factory = test_db
    async with factory() as session:
        await update_llm_settings(session, openai_api_key="sk-test-key-12345")

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with unittest.mock.patch(
            "app.routers.settings._fetch_ollama_models", return_value=(False, [])
        ):
            resp = await client.get("/settings/llm")

    assert resp.status_code == 200
    data = resp.json()
    assert data["has_openai_key"] is True


async def test_an_environment_key_counts_as_a_key(test_db, monkeypatch):
    """Docker passes the key in `.env`; routing sends it, so Settings must not ask for one
    (the UI refused to save cloud mode with "Add a key first")."""
    import unittest.mock

    from app.config import get_settings

    monkeypatch.setenv("OPENAI_API_KEY", "sk-from-env")
    get_settings.cache_clear()
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            with unittest.mock.patch(
                "app.routers.settings._fetch_ollama_models", return_value=(False, [])
            ):
                data = (await client.get("/settings/llm")).json()
    finally:
        get_settings.cache_clear()

    assert data["has_openai_key"] is True
    assert data["has_google_key"] is False


async def test_clear_key_removes_from_keychain(test_db, in_memory_keyring):
    """Passing empty string clears key from keychain and writes empty string to SQLite."""
    engine, factory = test_db
    async with factory() as session:
        await update_llm_settings(session, openai_api_key="sk-to-delete")

    async with factory() as session:
        await update_llm_settings(session, openai_api_key="")

    assert svc_module._cache["openai_api_key"] == ""
    assert in_memory_keyring.get_password("luminary", "openai_api_key") is None

    async with factory() as session:
        result = await session.execute(
            select(SettingsModel).where(SettingsModel.key == "openai_api_key")
        )
        row = result.scalar_one()
        assert row.value == ""


async def test_stale_sentinel_missing_from_keychain(test_db):
    """Sentinel in SQLite but no keychain entry -> cache falls back to empty string."""
    engine, factory = test_db

    async with factory() as session:
        session.add(SettingsModel(key="openai_api_key", value=_KEYCHAIN_SENTINEL))
        await session.commit()

    svc_module._cache.update(_DEFAULTS)

    async with factory() as session:
        from app.services.settings_service import load_llm_settings

        await load_llm_settings(session)

    assert svc_module._cache["openai_api_key"] == ""


async def test_locked_keychain_degrades_that_field_without_aborting_the_load(
    test_db, monkeypatch, caplog
):
    """A denied/locked keychain (KeyringLocked) must not abort load_llm_settings.

    Only NoKeyringError used to be caught, so a user clicking "Deny" on the OS
    permission prompt raised KeyringLocked out of the whole settings-load loop --
    caught only by main.py's broad lifespan except, which then silently reverted
    every OTHER cloud setting (cloud_provider, cloud_model, ...) to its default
    too, not just the denied key.
    """
    import logging

    engine, factory = test_db

    async with factory() as session:
        session.add(SettingsModel(key="openai_api_key", value=_KEYCHAIN_SENTINEL))
        session.add(SettingsModel(key="cloud_provider", value="anthropic"))
        await session.commit()

    svc_module._cache.update(_DEFAULTS)

    monkeypatch.setattr(
        keyring,
        "get_password",
        lambda *a, **k: (_ for _ in ()).throw(keyring.errors.KeyringLocked("denied")),
    )

    with caplog.at_level(logging.WARNING, logger="app.services.settings_service"):
        async with factory() as session:
            from app.services.settings_service import load_llm_settings

            await load_llm_settings(session)

    # The locked field degrades to empty rather than raising...
    assert svc_module._cache["openai_api_key"] == ""
    # ...and a field with nothing to do with the keychain still loads.
    assert svc_module._cache["cloud_provider"] == "anthropic"
    assert any("keyring get failed" in r.message for r in caplog.records)


async def test_unknown_format_key_loaded_with_warning(test_db, caplog):
    """Non-sentinel, non-empty, non-hex DB value loads as-is with a warning logged."""
    import logging

    engine, factory = test_db
    raw_value = "plaintext-not-hex!"

    async with factory() as session:
        session.add(SettingsModel(key="openai_api_key", value=raw_value))
        await session.commit()

    svc_module._cache.update(_DEFAULTS)

    with caplog.at_level(logging.WARNING, logger="app.services.settings_service"):
        async with factory() as session:
            from app.services.settings_service import load_llm_settings

            await load_llm_settings(session)

    assert svc_module._cache["openai_api_key"] == raw_value
    assert any("unexpected DB format" in r.message for r in caplog.records)


async def test_cloud_mode_raises_when_no_key(test_db, monkeypatch):
    """get_effective_routing raises ValueError only when neither the keychain nor
    the .env key is present."""
    from types import SimpleNamespace

    import app.config as config_module

    monkeypatch.setattr(
        config_module,
        "get_settings",
        lambda: SimpleNamespace(OPENAI_API_KEY="", ANTHROPIC_API_KEY="", GOOGLE_API_KEY=""),
    )
    svc_module._cache.update(
        {"llm_mode": "cloud", "cloud_provider": "openai", "openai_api_key": ""}
    )

    with pytest.raises(ValueError, match="key not configured"):
        get_effective_routing()


async def test_cloud_mode_falls_back_to_env_key(test_db, monkeypatch):
    """When the app keychain has no key, the .env key is used — so mode-based
    'Auto' chat behaves consistently with explicit overrides and evals."""
    from types import SimpleNamespace

    import app.config as config_module

    monkeypatch.setattr(
        config_module,
        "get_settings",
        lambda: SimpleNamespace(
            OPENAI_API_KEY="sk-env-fallback", ANTHROPIC_API_KEY="", GOOGLE_API_KEY=""
        ),
    )
    svc_module._cache.update(
        {
            "llm_mode": "cloud",
            "cloud_provider": "openai",
            "cloud_model": "gpt-5.1",
            "openai_api_key": "",  # keychain empty
        }
    )

    model_str, api_key = get_effective_routing()
    assert model_str == "openai/gpt-5.1"
    assert api_key == "sk-env-fallback"


async def test_keychain_key_preferred_over_env(test_db, monkeypatch):
    """A key set in the app (keychain) takes precedence over the .env key."""
    from types import SimpleNamespace

    import app.config as config_module

    monkeypatch.setattr(
        config_module,
        "get_settings",
        lambda: SimpleNamespace(OPENAI_API_KEY="sk-env", ANTHROPIC_API_KEY="", GOOGLE_API_KEY=""),
    )
    svc_module._cache.update(
        {
            "llm_mode": "cloud",
            "cloud_provider": "openai",
            "cloud_model": "gpt-4o",
            "openai_api_key": "sk-keychain",
        }
    )

    _model_str, api_key = get_effective_routing()
    assert api_key == "sk-keychain"


async def test_cloud_mode_returns_raw_key(test_db):
    """get_effective_routing returns the raw API key directly (no XOR decrypt needed)."""
    raw_key = "sk-live-key-xyz"
    svc_module._cache.update(
        {
            "llm_mode": "cloud",
            "cloud_provider": "openai",
            "cloud_model": "gpt-4o",
            "openai_api_key": raw_key,
        }
    )

    model_str, api_key = get_effective_routing()
    assert model_str == "openai/gpt-4o"
    assert api_key == raw_key


def test_encrypt_decrypt_roundtrip():
    """encrypt_setting/decrypt_setting are symmetric (kept for legacy migration)."""
    original = "my-secret-key-abc123"
    assert decrypt_setting(encrypt_setting(original)) == original


def test_encrypt_returns_hex_not_plaintext():
    """encrypt_setting does not return plaintext (kept for legacy migration)."""
    original = "super-secret"
    encrypted = encrypt_setting(original)
    assert encrypted != original
    bytes.fromhex(encrypted)


@pytest.fixture
def restore_mode():
    original = svc_module._cache.get("llm_mode", "private")
    yield
    svc_module._cache["llm_mode"] = original


def test_llm_error_message_private_mentions_ollama(restore_mode):
    svc_module._cache["llm_mode"] = "private"
    assert "local model server is not answering" in get_llm_error_message()


def test_llm_error_message_hybrid_mentions_keys_and_ollama(restore_mode):
    svc_module._cache["llm_mode"] = "hybrid"
    msg = get_llm_error_message()
    assert "API key" in msg
    assert "Ollama" in msg


def test_llm_error_message_cloud_mentions_keys_not_ollama(restore_mode):
    svc_module._cache["llm_mode"] = "cloud"
    msg = get_llm_error_message()
    assert "API key" in msg
    assert "Ollama" not in msg


def test_llm_error_message_defaults_to_private_when_unset(restore_mode):
    svc_module._cache.pop("llm_mode", None)
    assert "local model server is not answering" in get_llm_error_message()


# The engine offer — whether the fast-or-private question was ever answered
#
# `EngineChoice` is mounted only by the first-run guide, which an upgrade never
# meets, so a library carrying documents from before rung 0.10.0 keeps `private`
# without anyone declining the cloud. `mode_chosen` is what lets that library be
# offered the question, and it reads the row rather than the value: the value is
# `private` either way (roadmap 0.10.0).


async def test_a_library_that_was_never_asked_reports_no_choice(test_db):
    import unittest.mock

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with unittest.mock.patch(
            "app.routers.settings._fetch_ollama_models", return_value=(False, [])
        ):
            data = (await client.get("/settings/llm")).json()

    assert data["mode"] == "private"
    assert data["mode_chosen"] is False
    assert data["offer_dismissed"] is False


async def test_answering_the_question_records_a_choice(test_db):
    import unittest.mock

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with unittest.mock.patch(
            "app.routers.settings._fetch_ollama_models", return_value=(False, [])
        ):
            patched = (await client.patch("/settings/llm", json={"mode": "private"})).json()
            fetched = (await client.get("/settings/llm")).json()

    # Same value as the default, and now a decision rather than one.
    assert patched["mode"] == "private"
    assert patched["mode_chosen"] is True
    assert fetched["mode_chosen"] is True


async def test_waving_the_offer_away_survives_a_reload(test_db):
    import unittest.mock

    _engine, factory = test_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with unittest.mock.patch(
            "app.routers.settings._fetch_ollama_models", return_value=(False, [])
        ):
            patched = (await client.patch("/settings/llm", json={"offer_dismissed": True})).json()

    assert patched["offer_dismissed"] is True
    # Still un-answered: dismissing is not choosing.
    assert patched["mode_chosen"] is False

    # Drop the cache the way a restart does, then read it back off the row.
    svc_module._cache.update(_DEFAULTS)
    async with factory() as session:
        reloaded = await svc_module.get_llm_settings(session)
    assert reloaded["offer_dismissed"] is True


async def test_a_dismissal_can_be_taken_back(test_db):
    import unittest.mock

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with unittest.mock.patch(
            "app.routers.settings._fetch_ollama_models", return_value=(False, [])
        ):
            await client.patch("/settings/llm", json={"offer_dismissed": True})
            data = (await client.patch("/settings/llm", json={"offer_dismissed": False})).json()

    assert data["offer_dismissed"] is False


# Provider and model are spent together
#
# `get_effective_routing` returns f"{provider}/{cloud_model}". The engine question
# sends a provider and no model, so leaving the previous provider's model in place
# produced `anthropic/gpt-4o-mini` -- a first answer that cannot resolve, on the
# default path through the one question this rung is about.


async def test_choosing_a_provider_carries_a_model_that_provider_serves(test_db):
    import unittest.mock

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with unittest.mock.patch(
            "app.routers.settings._fetch_ollama_models", return_value=(False, [])
        ):
            data = (
                await client.patch(
                    "/settings/llm",
                    json={"mode": "hybrid", "provider": "anthropic", "anthropic_api_key": "sk-x"},
                )
            ).json()

    assert data["provider"] == "anthropic"
    assert data["model"].startswith("claude-")
    model, api_key = get_effective_routing(background=False)
    assert model == f"anthropic/{data['model']}"
    assert api_key == "sk-x"


async def test_every_offered_provider_resolves_to_one_of_its_own_models(test_db):
    import unittest.mock

    expected_prefix = {"openai": "gpt-", "anthropic": "claude-", "gemini": "gemini-"}
    key_field = {
        "openai": "openai_api_key",
        "anthropic": "anthropic_api_key",
        "gemini": "google_api_key",
    }

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with unittest.mock.patch(
            "app.routers.settings._fetch_ollama_models", return_value=(False, [])
        ):
            for provider, prefix in expected_prefix.items():
                data = (
                    await client.patch(
                        "/settings/llm",
                        json={
                            "mode": "hybrid",
                            "provider": provider,
                            key_field[provider]: "sk-x",
                        },
                    )
                ).json()
                assert data["model"].startswith(prefix), (provider, data["model"])
                model, _key = get_effective_routing(background=False)
                assert model == f"{provider}/{data['model']}"


async def test_a_model_picked_for_the_provider_being_kept_survives(test_db):
    import unittest.mock

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with unittest.mock.patch(
            "app.routers.settings._fetch_ollama_models", return_value=(False, [])
        ):
            await client.patch(
                "/settings/llm",
                json={"mode": "cloud", "provider": "openai", "model": "gpt-4o"},
            )
            # Re-sending the same provider is not a change and must not reset it.
            data = (await client.patch("/settings/llm", json={"provider": "openai"})).json()

    assert data["model"] == "gpt-4o"


async def test_a_named_model_wins_over_the_provider_default(test_db):
    import unittest.mock

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with unittest.mock.patch(
            "app.routers.settings._fetch_ollama_models", return_value=(False, [])
        ):
            data = (
                await client.patch(
                    "/settings/llm",
                    json={"provider": "anthropic", "model": "claude-opus-4-6"},
                )
            ).json()

    assert data["model"] == "claude-opus-4-6"


async def test_two_writers_of_an_absent_setting_both_succeed(test_db):
    """#251: a fresh library's first chat-model install adopts the model from two
    places at once. Select-then-insert let both find no row and both insert.

    The barrier holds each writer after any read of `settings` until the other has
    read too, the interleaving production hit. Cursor events run inside SQLAlchemy's
    greenlet on the loop thread, so they await the barrier with `await_only`."""
    import asyncio

    from sqlalchemy import event
    from sqlalchemy.util import await_only

    engine, factory = test_db
    barrier = asyncio.Barrier(2)

    def hold_after_read(conn, cursor, statement, *_):  # noqa: ARG001
        if statement.lstrip().upper().startswith("SELECT") and "settings" in statement:
            await_only(asyncio.wait_for(barrier.wait(), 5))

    async def adopt(model: str) -> None:
        async with factory() as session:
            await update_llm_settings(session, local_chat_model=model)

    event.listen(engine.sync_engine, "after_cursor_execute", hold_after_read)
    try:
        await asyncio.gather(adopt("qwen3.5:4b"), adopt("qwen3.5:4b"))
    finally:
        event.remove(engine.sync_engine, "after_cursor_execute", hold_after_read)

    async with factory() as session:
        row = (
            await session.execute(
                select(SettingsModel).where(SettingsModel.key == "local_chat_model")
            )
        ).scalar_one()
    assert row.value == "qwen3.5:4b"


@pytest.mark.parametrize("action", ["save", "clear", "load"])
async def test_a_keychain_prompt_does_not_stall_the_event_loop(test_db, in_memory_keyring, action):
    """macOS shows a prompt inside the keyring call; on the event loop, every request waited on
    it until the app was quit (I-2)."""
    import threading

    from app.services.settings_service import load_llm_settings

    _engine, factory = test_db
    async with factory() as session:
        await update_llm_settings(session, openai_api_key="sk-old-key")
    loop = asyncio.get_running_loop()
    loop_ran_during_prompt: list[bool] = []

    def prompting(*_args):
        ran = threading.Event()
        loop.call_soon_threadsafe(ran.set)
        loop_ran_during_prompt.append(ran.wait(timeout=2))

    for method in ("set_password", "get_password", "delete_password"):
        setattr(in_memory_keyring, method, prompting)
    async with factory() as session:
        if action == "load":
            await load_llm_settings(session)
        else:
            await update_llm_settings(session, openai_api_key="sk-new" if action == "save" else "")
    assert loop_ran_during_prompt == [True]


@pytest.mark.parametrize(
    ("tag", "offered"),
    [
        # The shapes a current Ollama's /api/tags returns, from the dev host.
        ({"name": "qwen3.5:4b", "capabilities": ["completion", "vision"]}, True),
        ({"name": "nomic-embed-text:latest", "capabilities": ["embedding"]}, False),
        # An older Ollama lists no capabilities: the family decides.
        ({"name": "nomic-embed-text:latest", "details": {"family": "nomic-bert"}}, False),
        ({"name": "bge-m3:latest", "details": {"family": "bert", "families": ["bert"]}}, False),
        ({"name": "qwen2.5:14b", "details": {"family": "qwen2", "families": ["qwen2"]}}, True),
        # Nothing says otherwise, so it stays.
        ({"name": "gemma4:latest", "details": {"family": "", "families": None}}, True),
    ],
)
def test_an_embedding_model_is_never_offered_to_write(tag, offered):
    """nomic-embed-text was listed in the Ask, Study and Practice model pickers."""
    from app.routers.settings import _generates_text

    assert _generates_text(tag) is offered
