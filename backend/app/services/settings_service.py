"""LLM settings service — DB-backed mode/provider/key management with OS keychain storage."""

import asyncio
import contextlib
import hashlib
import logging
import socket
from collections.abc import Iterator
from contextvars import ContextVar
from pathlib import Path

import keyring
import keyring.backends.fail
import keyring.errors
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_session_factory
from app.exceptions import CloudKeyMissing
from app.library import DEFAULT_LIBRARY, current_library, use_library
from app.repos.settings_repo import SettingsRepo
from app.services.cloud_models import PROVIDER_DEFAULT_MODEL, check_key
from app.storage import library_root

logger = logging.getLogger(__name__)

# Keychain constants

_KEYCHAIN_SERVICE = "luminary"
_KEYCHAIN_SENTINEL = "__keychain__"

# XOR encryption — kept for migration of pre-keychain DB entries only

_XOR_KEY: bytes = hashlib.sha256(socket.gethostname().encode()).digest()

_LLM_SETTING_KEYS = (
    "llm_mode",
    # "1" once the learner has waved the engine offer away without answering it.
    # Persisted rather than held in component state: a notice that returns on
    # every launch is a nag, and dismissing is not the same as choosing.
    "llm_offer_dismissed",
    "cloud_provider",
    "cloud_model",
    # Empty means "whatever config says". Kept settable because a user who
    # installs a model has no other way to start using it.
    "local_chat_model",
    "vision_model",
    "openai_api_key",
    "anthropic_api_key",
    "google_api_key",
)

API_KEY_FIELDS = frozenset({"openai_api_key", "anthropic_api_key", "google_api_key"})

_DEFAULTS: dict[str, str] = {
    "llm_mode": "private",
    "llm_offer_dismissed": "",
    "cloud_provider": "openai",
    "cloud_model": PROVIDER_DEFAULT_MODEL["openai"],
    "local_chat_model": "",
    "vision_model": "",
    "openai_api_key": "",
    "anthropic_api_key": "",
    "google_api_key": "",
}

# The default library's preferences, and the API keys of every library -- populated on startup
# and updated on PATCH. Key fields hold the raw (decrypted) value.
_cache: dict[str, str] = dict(_DEFAULTS)

# Any other library's preferences, keyed by root as the database's handles are (#389). Keys are
# the machine user's, not a library's: they stay in the keychain and the default library's rows.
_library_caches: dict[Path, dict[str, str]] = {}

# Roots whose library holds a `llm_mode` row, which is a different question from what the mode
# is. Every library predating the engine question runs `private` because that is the default in
# `_DEFAULTS`, not because anyone declined the cloud, and only the row tells the two apart.
_mode_chosen: set[Path] = set()


def _prefs() -> dict[str, str]:
    """The current library's preferences; read API keys from `_cache` in every library."""
    library = current_library()
    if library == DEFAULT_LIBRARY:
        return _cache
    root = library_root(library=library)
    if root not in _library_caches:
        _library_caches[root] = {k: v for k, v in _DEFAULTS.items() if k not in API_KEY_FIELDS}
    return _library_caches[root]


def encrypt_setting(value: str) -> str:
    """XOR-encrypt a string value; returns a hex string. Kept for legacy migration only."""
    b = value.encode()
    return bytes([b[i] ^ _XOR_KEY[i % len(_XOR_KEY)] for i in range(len(b))]).hex()


def decrypt_setting(encrypted: str) -> str:
    """Decrypt a hex string previously encrypted by encrypt_setting.

    Kept for legacy migration only.
    """
    b = bytes.fromhex(encrypted)
    return bytes([b[i] ^ _XOR_KEY[i % len(_XOR_KEY)] for i in range(len(b))]).decode()


def _is_xor_encrypted(value: str) -> bool:
    """Return True if value looks like an old XOR-encrypted hex string.

    Old XOR values are even-length strings containing only hex characters.
    """
    if not value or value == _KEYCHAIN_SENTINEL:
        return False
    if len(value) % 2 != 0:
        return False
    try:
        bytes.fromhex(value)
        return True
    except ValueError:
        return False


# Prefix written to DB when no OS keyring is available (e.g. Docker).
# The actual key follows the prefix so load can distinguish it from legacy XOR values.
_PLAINTEXT_PREFIX = "__plain__:"

# Keyring helpers — fall back to plaintext-in-DB when no system keyring (e.g. Docker).
# Call them in a thread: a keychain prompt blocks the call for as long as it is up (I-2).


def _keyring_set(field: str, value: str) -> bool:
    """Store *value* in the OS keyring. Returns False (no-op) when unavailable.

    Catches KeyringError, not just NoKeyringError: a locked/denied keychain
    (KeyringLocked -- e.g. the user clicked Deny on the OS permission prompt)
    is exactly as unavailable as no backend at all, and the caller already
    falls back to a plaintext-prefixed DB row for either case.
    """
    try:
        keyring.set_password(_KEYCHAIN_SERVICE, field, value)
        return True
    except keyring.errors.KeyringError as exc:
        logger.warning("keyring set failed for %r, falling back to DB storage: %s", field, exc)
        return False


def _keyring_get(field: str) -> str | None:
    """Retrieve a value from the OS keyring. Returns None when unavailable.

    A denied/locked keychain used to raise KeyringLocked, which only
    NoKeyringError was caught for -- so one denied field aborted
    load_llm_settings' whole loop (via the broad except in main.py's
    lifespan) instead of just leaving that one field empty, and every
    later cloud-provider setting silently reverted to its default too.
    """
    try:
        return keyring.get_password(_KEYCHAIN_SERVICE, field)
    except keyring.errors.KeyringError as exc:
        logger.warning("keyring get failed for %r, treating as unset: %s", field, exc)
        return None


def keyring_available() -> bool:
    """Whether a key saved from Settings will reach an OS keychain at all.

    The write path already falls back to a plaintext-prefixed row when no keyring
    answers -- a container has none -- but nothing reported which of the two
    happened, so the dialog promised "stored in your OS keychain, never in the
    library" on installs where the key goes into the library. A claim about where
    a secret lives has to be read from the machine making it.

    Probes the resolved backend rather than writing one: `fail.Keyring` is exactly
    what raises `NoKeyringError` in `_keyring_set`.
    """
    try:
        return not isinstance(keyring.get_keyring(), keyring.backends.fail.Keyring)
    except Exception:
        return False


def _keyring_delete(field: str) -> None:
    """Delete a value from the OS keyring, ignoring all errors."""
    with contextlib.suppress(keyring.errors.PasswordDeleteError, keyring.errors.NoKeyringError):
        keyring.delete_password(_KEYCHAIN_SERVICE, field)


async def load_llm_settings(db: AsyncSession) -> None:
    """Load the current library's LLM settings from *db*, its database, into the cache.

    For API key fields, read from the default library alone: resolves the keychain sentinel
    to the raw value, and auto-migrates legacy XOR-encrypted values to the OS keychain on
    first read. When no system keyring is available (e.g. Docker), XOR-encrypted DB values
    are used directly without migration.
    """
    prefs = _prefs()
    root = library_root()
    in_default = current_library() == DEFAULT_LIBRARY
    for key in _LLM_SETTING_KEYS:
        if key in API_KEY_FIELDS and not in_default:
            continue
        row = await SettingsRepo(db).find(key)
        if key == "llm_mode":
            if row is None:
                _mode_chosen.discard(root)
            else:
                _mode_chosen.add(root)
        if row is None:
            continue

        raw_value = str(row.value)

        if key not in API_KEY_FIELDS:
            prefs[key] = raw_value
            continue

        # API key field: resolve by storage format
        if raw_value == _KEYCHAIN_SENTINEL:
            retrieved = await asyncio.to_thread(_keyring_get, key)
            _cache[key] = retrieved or ""
        elif raw_value == "":
            _cache[key] = ""
        elif raw_value.startswith(_PLAINTEXT_PREFIX):
            # No-keyring fallback path (e.g. Docker) — strip prefix and use directly
            _cache[key] = raw_value[len(_PLAINTEXT_PREFIX) :]
        elif _is_xor_encrypted(raw_value):
            # Legacy XOR-encrypted entry — try to migrate to OS keychain or plaintext prefix
            try:
                plaintext = decrypt_setting(raw_value)
            except Exception:
                logger.warning("Failed to decrypt legacy key %r -- clearing it", key)
                _cache[key] = ""
                continue
            if await asyncio.to_thread(_keyring_set, key, plaintext):
                new_db_value = _KEYCHAIN_SENTINEL
                logger.debug("Migrated legacy XOR key %r to OS keychain", key)
            else:
                new_db_value = _PLAINTEXT_PREFIX + plaintext
                logger.debug("Migrated legacy XOR key %r to plaintext-prefix (no keyring)", key)
            await SettingsRepo(db).put(key, new_db_value)
            await db.commit()
            _cache[key] = plaintext
        else:
            # Unrecognised format — treat as raw value (handles any pre-migration entries)
            logger.warning("unexpected DB format for key %r, loading as-is", key)
            _cache[key] = raw_value


async def get_llm_settings(db: AsyncSession) -> dict:
    """Return current LLM settings (with has_*_key booleans, no raw key values)."""
    await load_llm_settings(db)
    prefs = _prefs()
    return {
        "mode": prefs["llm_mode"],
        "provider": prefs["cloud_provider"],
        "model": prefs["cloud_model"],
        "local_chat_model": get_local_chat_model(),
        "vision_model": get_vision_model(),
        # The key a call would send, so an environment key (Docker's `.env`) counts too.
        "has_openai_key": bool(resolve_provider_api_key("openai")),
        "has_anthropic_key": bool(resolve_provider_api_key("anthropic")),
        "has_google_key": bool(resolve_provider_api_key("gemini")),
        "mode_chosen": library_root() in _mode_chosen,
        "keyring_available": keyring_available(),
        "offer_dismissed": bool(prefs["llm_offer_dismissed"]),
    }


def _with_ollama_prefix(model: str) -> str:
    return model if "/" in model else f"ollama/{model}"


def configured_chat_override() -> str | None:
    """An explicit chat choice from Settings, or None when nobody chose.

    Mirrors `configured_vision_override`, and exists for the same reason: a
    chosen model is honoured as-is, while the *default* is free to resolve to
    whatever the machine can hold. `get_local_chat_model()` cannot answer which
    of the two happened -- it has already substituted the default.
    """
    chosen = _prefs()["local_chat_model"]
    return _with_ollama_prefix(chosen) if chosen else None


def get_local_chat_model() -> str:
    """The on-device chat model: what Settings holds, else the registry default."""
    from app.model_registry import default_chat_model  # noqa: PLC0415

    return configured_chat_override() or default_chat_model()


def configured_vision_override() -> str | None:
    """An explicit vision choice from Settings, or None when nobody chose.

    The distinction is load-bearing: a chosen model is honoured even when it does
    not fit the host, while the *default* is free to resolve to whatever the
    machine can actually hold.
    """
    chosen = _prefs()["vision_model"]
    return _with_ollama_prefix(chosen) if chosen else None


def get_vision_model() -> str:
    """The model that reads figures: Settings, else the registry default."""
    from app.model_registry import default_vision_model  # noqa: PLC0415

    return configured_vision_override() or default_vision_model()


async def save_provider_key(db: AsyncSession, provider: str, api_key: str) -> tuple[str, str]:
    """Check *api_key* with the provider and keep it unless the provider refused it.

    A key the provider could not be asked about is kept: offline is not a verdict.
    """

    status, message = await check_key(provider, api_key)
    if status != "rejected":
        field = _PROVIDER_KEY_FIELDS[provider][0]
        await update_llm_settings(db, **{field: api_key})
    return status, message


async def update_llm_settings(
    db: AsyncSession,
    *,
    mode: str | None = None,
    provider: str | None = None,
    model: str | None = None,
    offer_dismissed: bool | None = None,
    local_chat_model: str | None = None,
    vision_model: str | None = None,
    openai_api_key: str | None = None,
    anthropic_api_key: str | None = None,
    google_api_key: str | None = None,
) -> None:
    """Save LLM settings to DB and refresh module-level cache.

    Passing ``None`` for a field means 'do not change'.
    Passing an empty string for a key field means 'clear this key'.

    API keys are stored in the OS keychain; the sentinel '__keychain__' is
    written to the default library's SQLite so no raw key ever appears in a database.
    """
    updates_db: dict[str, str] = {}
    updates_cache: dict[str, str] = {}

    if mode is not None:
        updates_db["llm_mode"] = mode
        updates_cache["llm_mode"] = mode
    if provider is not None:
        updates_db["cloud_provider"] = provider
        updates_cache["cloud_provider"] = provider
        # A provider and a model are stored separately but spent together:
        # `get_effective_routing` returns f"{provider}/{cloud_model}". Choosing a
        # provider without naming a model used to leave the previous provider's
        # model in place, so the engine question -- which sends a provider and no
        # model -- produced `anthropic/gpt-4o-mini` and a first answer that could
        # not resolve. Only a provider *change* resets it, so a model deliberately
        # picked for the provider being kept survives.
        if model is None and provider != _prefs().get("cloud_provider"):
            fallback = PROVIDER_DEFAULT_MODEL.get(provider)
            if fallback:
                updates_db["cloud_model"] = fallback
                updates_cache["cloud_model"] = fallback
    if model is not None:
        updates_db["cloud_model"] = model
        updates_cache["cloud_model"] = model
    # Empty string is meaningful here: it clears the override and falls back to
    # the configured default, so it must not be treated as "do not change".
    if local_chat_model is not None:
        updates_db["local_chat_model"] = local_chat_model
        updates_cache["local_chat_model"] = local_chat_model
    if vision_model is not None:
        updates_db["vision_model"] = vision_model
        updates_cache["vision_model"] = vision_model
    if offer_dismissed is not None:
        updates_db["llm_offer_dismissed"] = "1" if offer_dismissed else ""
        updates_cache["llm_offer_dismissed"] = "1" if offer_dismissed else ""

    repo = SettingsRepo(db)
    for key, value in updates_db.items():
        await repo.put(key, value)
    await db.commit()
    await _store_keys(
        db,
        {
            "openai_api_key": openai_api_key,
            "anthropic_api_key": anthropic_api_key,
            "google_api_key": google_api_key,
        },
    )
    if "llm_mode" in updates_db:
        _mode_chosen.add(library_root())
    _prefs().update(updates_cache)
    logger.debug("LLM settings updated: %s", list(updates_db.keys()))


async def _store_keys(db: AsyncSession, keys: dict[str, str | None]) -> None:
    """Keep each key given, or clear it when empty, in the keychain and the default library."""
    rows: dict[str, str] = {}
    for field, raw_value in keys.items():
        if raw_value is None:
            continue
        if raw_value:
            if await asyncio.to_thread(_keyring_set, field, raw_value):
                # OS keyring available — store sentinel in DB
                rows[field] = _KEYCHAIN_SENTINEL
            else:
                # No system keyring (e.g. Docker) — store with plaintext prefix.
                # XOR is avoided because Docker container hostnames change on restart,
                # making the derived XOR key unstable across runs.
                rows[field] = _PLAINTEXT_PREFIX + raw_value
        else:
            await asyncio.to_thread(_keyring_delete, field)
            rows[field] = ""
    if not rows:
        return
    if current_library() == DEFAULT_LIBRARY:
        await _put_rows(db, rows)
    else:
        with use_library(DEFAULT_LIBRARY):
            async with get_session_factory()() as session:
                await _put_rows(session, rows)
    _cache.update({field: keys[field] or "" for field in rows})


async def _put_rows(db: AsyncSession, rows: dict[str, str]) -> None:
    repo = SettingsRepo(db)
    for key, value in rows.items():
        await repo.put(key, value)
    await db.commit()


_RERANK_KEY = "rerank_enabled"

# Default ON: the ablation harness already treats rrf+rerank as the shipped
# arm, and the reranker fails soft to plain RRF order on any load/inference
# error, so the toggle exists to opt OUT (e.g. on very slow CPUs).
_RERANK_DEFAULT = True


async def get_rerank_enabled(db: AsyncSession) -> bool:
    value = await SettingsRepo(db).get(_RERANK_KEY)
    return value if isinstance(value, bool) else _RERANK_DEFAULT


async def set_rerank_enabled(db: AsyncSession, enabled: bool) -> None:
    await SettingsRepo(db).set_flag(_RERANK_KEY, enabled)


_NEW_CARDS_KEY = "study_new_cards_per_day"
# Each new card adds reviews for weeks after it is first seen, so the intake is what sets
# tomorrow's load; 10 a day is a common default that keeps a daily session short.
NEW_CARDS_PER_DAY_DEFAULT = 10
NEW_CARDS_PER_DAY_MAX = 200


async def get_new_cards_per_day(db: AsyncSession) -> int:
    value = await SettingsRepo(db).get(_NEW_CARDS_KEY)
    if isinstance(value, bool) or not isinstance(value, int):
        return NEW_CARDS_PER_DAY_DEFAULT
    return min(max(value, 0), NEW_CARDS_PER_DAY_MAX)


async def set_new_cards_per_day(db: AsyncSession, per_day: int) -> None:
    await SettingsRepo(db).put(_NEW_CARDS_KEY, min(max(per_day, 0), NEW_CARDS_PER_DAY_MAX))
    await db.commit()


_WEEK_GOAL_KEY = "study_days_per_week"
# A goal of days, not cards: missing a day costs one step of seven, never the whole streak.
WEEK_GOAL_DEFAULT = 5


async def get_days_per_week(db: AsyncSession) -> int:
    value = await SettingsRepo(db).get(_WEEK_GOAL_KEY)
    if isinstance(value, bool) or not isinstance(value, int):
        return WEEK_GOAL_DEFAULT
    return min(max(value, 1), 7)


async def set_days_per_week(db: AsyncSession, days: int) -> None:
    await SettingsRepo(db).put(_WEEK_GOAL_KEY, min(max(days, 1), 7))
    await db.commit()


def get_llm_error_message(exc: BaseException | None = None) -> str:
    """What to tell the user about a failed model call; read from *exc* when there is one."""
    if exc is not None:
        from app.services.llm_errors import describe  # noqa: PLC0415

        return describe(exc)[1]
    mode = _prefs().get("llm_mode", "private")
    if mode == "private":
        from app.host_support import local_inference_support  # noqa: PLC0415

        verdict = local_inference_support()
        if not verdict.supported and verdict.message:
            return verdict.message
        from app.services.llm_errors import server_down_message  # noqa: PLC0415

        return server_down_message()
    elif mode == "hybrid":
        return (
            "LLM service is unreachable. "
            "Please check your internet connection, API key settings, or if Ollama is running."
        )
    else:
        return (
            "LLM service is unreachable. Please check your internet connection or API key settings."
        )


# Routing helper — used by LLMService

# provider -> (DB/keychain cache field, environment variable name)
_PROVIDER_KEY_FIELDS: dict[str, tuple[str, str]] = {
    "openai": ("openai_api_key", "OPENAI_API_KEY"),
    "anthropic": ("anthropic_api_key", "ANTHROPIC_API_KEY"),
    "gemini": ("google_api_key", "GOOGLE_API_KEY"),
}


def cloud_provider_prefixes() -> frozenset[str]:
    """The prefixes `get_effective_routing` prepends to send a call off-device.

    Exposed so nothing else has to keep its own copy: a report deciding whether
    work runs on this machine has to read the same set routing writes, or the two
    disagree the moment a provider is added.
    """
    return frozenset(_PROVIDER_KEY_FIELDS)


# An unsaved mode/provider/model, layered over the preferences for the current task only.
# A ContextVar rather than a write to the cache: a preview must never reach a real call.
_routing_preview: ContextVar[dict[str, str] | None] = ContextVar("routing_preview", default=None)


def _routing_value(key: str) -> str:
    preview = _routing_preview.get()
    if preview and key in preview:
        return preview[key]
    return _prefs()[key]


@contextlib.contextmanager
def previewing_routing(mode: str | None, provider: str | None, model: str | None) -> Iterator[None]:
    """Resolve routes as if *mode*, *provider* and *model* were saved.

    A provider without a model takes that provider's default, as saving would (I-53).
    """
    preview: dict[str, str] = {}
    if mode:
        preview["llm_mode"] = mode
    if provider:
        preview["cloud_provider"] = provider
        if not model and provider != _prefs()["cloud_provider"]:
            model = PROVIDER_DEFAULT_MODEL.get(provider)
    if model:
        preview["cloud_model"] = model
    token = _routing_preview.set(preview)
    try:
        yield
    finally:
        _routing_preview.reset(token)


def active_routing() -> tuple[str, str | None]:
    """The stored mode, and the cloud provider when one is in play.

    Reads the same cache `get_effective_routing` reads. The provider is None in
    `private` mode because no provider is selected there, which is different from
    a provider being configured and unused.
    """
    mode = _routing_value("llm_mode")
    provider = _routing_value("cloud_provider") if mode in ("hybrid", "cloud") else None
    return mode, provider


def resolve_provider_api_key(provider: str) -> str:
    """The key that will actually be sent for *provider*: DB/keychain first,
    then the same-named environment variable. Empty when neither is set.

    A packaged desktop app's user has only one way to add a key -- the
    Settings dialog, which writes to the OS keychain -- so this precedence
    must be the single source of truth for every call site that resolves a
    provider key, whether the model came from mode-based routing
    (get_effective_routing) or a pinned per-request override
    (LLMService._build_kwargs). Two independent resolutions is how they drift:
    routing already fell back to the env key while an override read the env
    key only, so a key added through Settings worked for "Auto" chat and
    silently failed for every explicit model choice.
    """
    key_field, env_field = _PROVIDER_KEY_FIELDS.get(provider, (None, None))
    if key_field is None:
        return ""
    api_key = _cache.get(key_field, "")
    if api_key:
        return api_key
    from app.config import get_settings  # noqa: PLC0415

    return getattr(get_settings(), env_field, "") or ""


def get_effective_routing(background: bool = False) -> tuple[str, str | None]:
    """Return (litellm_model_string, api_key_or_none).

    background=True  — the call must stay on the machine. In hybrid mode this
                       forces local Ollama. Two kinds of caller need it: automatic
                       tasks (ingestion, backfills), and anything handling the
                       user's own notes or documents, even when a click triggered
                       it. The default is local; cloud is opt-in per call site.
    background=False — caller is user-facing and the cloud is the point of hybrid
                       mode (chat, explain, feynman, study, flashcard generation).

    Raises CloudKeyMissing when cloud routing is active but the API key is missing.
    """
    mode = _routing_value("llm_mode")

    # Hybrid: background tasks → local Ollama; interactive → cloud
    effective_mode = ("private" if background else "cloud") if mode == "hybrid" else mode

    if effective_mode == "private":
        return get_local_chat_model(), None

    provider = _routing_value("cloud_provider")
    cloud_model = _routing_value("cloud_model")
    prefix = provider if provider in _PROVIDER_KEY_FIELDS else "openai"
    api_key = resolve_provider_api_key(prefix)

    if not api_key:
        raise CloudKeyMissing(
            f"Cloud LLM key not configured for {provider}. Go to Settings to add your API key."
        )

    return f"{prefix}/{cloud_model}", api_key


def get_litellm_kwargs(background: bool = False) -> dict:
    """Return a kwargs dict ready to pass to litellm.acompletion.

    background=True  — routes to local Ollama in hybrid mode (background tasks).
    background=False — routes to cloud in hybrid/cloud mode (interactive features).

    Usage::
        kwargs = get_litellm_kwargs()                    # interactive
        kwargs = get_litellm_kwargs(background=True)     # background task
        response = await litellm.acompletion(messages=[...], **kwargs)
    """
    model, api_key = get_effective_routing(background=background)
    kwargs: dict = {"model": model}
    if api_key:
        kwargs["api_key"] = api_key
    elif model.startswith("ollama/"):
        from app.config import get_settings  # noqa: PLC0415

        kwargs["api_base"] = get_settings().OLLAMA_URL
    return kwargs
