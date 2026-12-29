"""Ollama's own API, for what LiteLLM does not send: which models are loaded, and for how long.

LiteLLM's `ollama/` route files an unknown keyword under `options`, where `keep_alive` is not
an option, so a model's residency is set here instead (#705).
"""

from __future__ import annotations

import httpx

from app.config import get_settings


async def ollama(path: str, payload: dict | None = None) -> dict:
    """GET *path*, or POST *payload* to it, on the configured Ollama; raises on an error status."""
    url = f"{get_settings().OLLAMA_URL}{path}"
    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await (client.post(url, json=payload) if payload else client.get(url))
        resp.raise_for_status()
        return resp.json()


async def loaded_models() -> set[str]:
    """The names Ollama has resident now, each also without its `:latest` tag."""
    names = {m.get("name", "") for m in (await ollama("/api/ps")).get("models") or []}
    return names | {n.removesuffix(":latest") for n in names}


async def keep_loaded_for(model: str, keep_alive: str | int) -> bool:
    """Set how long a loaded *model* stays resident from now; 0 unloads it.

    A generate with no prompt sets the timer and generates nothing, but it loads a model that
    is not resident, so a model not loaded is left alone. True when the timer was set.
    """
    if model not in await loaded_models():
        return False
    await ollama("/api/generate", {"model": model, "keep_alive": keep_alive})
    return True
