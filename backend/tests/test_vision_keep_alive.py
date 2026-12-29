"""The vision model's stay after a document's figures, set through Ollama's own API (#705)."""

from types import SimpleNamespace

import pytest


class FakeOllama:
    """Ollama's /api/ps and /api/generate as the helper calls them."""

    def __init__(self, loaded: list[str]):
        self.loaded = loaded
        self.generated: list[dict] = []

    async def __call__(self, path: str, payload: dict | None = None) -> dict:
        if path == "/api/ps":
            return {"models": [{"name": n} for n in self.loaded]}
        assert path == "/api/generate"
        self.generated.append(payload or {})
        return {}


@pytest.fixture
def ollama(monkeypatch):
    import app.services.ollama_api as api

    def install(loaded: list[str]) -> FakeOllama:
        fake = FakeOllama(loaded)
        monkeypatch.setattr(api, "ollama", fake)
        return fake

    return install


@pytest.fixture
def models(monkeypatch):
    import app.services.image_enricher as ie
    import app.services.model_router as router

    def install(vision: str, chat: str, background: str | None = None) -> None:
        by_role = {
            "vision": vision,
            "chat": chat,
            "generation": chat,
            "background": background or chat,
        }
        monkeypatch.setattr(
            router, "resolve", lambda role, **_: SimpleNamespace(model=by_role[role])
        )
        monkeypatch.setattr(ie, "get_vision_model", lambda: vision)

    return install


@pytest.mark.asyncio
async def test_a_loaded_model_gets_its_timer_and_nothing_else(ollama):
    from app.services.ollama_api import keep_loaded_for

    fake = ollama(["qwen2.5vl:7b"])
    assert await keep_loaded_for("qwen2.5vl:7b", "60s") is True
    assert fake.generated == [{"model": "qwen2.5vl:7b", "keep_alive": "60s"}]


@pytest.mark.asyncio
async def test_a_model_not_loaded_is_never_loaded_to_set_it(ollama):
    from app.services.ollama_api import keep_loaded_for

    fake = ollama(["qwen3.5:4b"])
    assert await keep_loaded_for("qwen2.5vl:7b", "60s") is False
    assert fake.generated == []


@pytest.mark.asyncio
async def test_a_tagless_name_matches_its_latest_tag(ollama):
    from app.services.ollama_api import keep_loaded_for

    fake = ollama(["gemma3:latest"])
    assert await keep_loaded_for("gemma3", 0) is True
    assert fake.generated == [{"model": "gemma3", "keep_alive": 0}]


@pytest.mark.asyncio
async def test_a_separate_vision_model_is_released_after_the_figures(ollama, models):
    from app.services.image_enricher import release_vision_model

    models(vision="ollama/qwen2.5vl:7b", chat="ollama/qwen2.5:14b-instruct")
    fake = ollama(["qwen2.5vl:7b", "qwen2.5:14b-instruct"])
    await release_vision_model()
    assert fake.generated == [{"model": "qwen2.5vl:7b", "keep_alive": "60s"}]


@pytest.mark.asyncio
async def test_a_vision_model_the_chat_also_runs_on_is_left_loaded(ollama, models):
    from app.services.image_enricher import release_vision_model

    models(vision="ollama/qwen3.5:4b", chat="ollama/qwen3.5:4b")
    fake = ollama(["qwen3.5:4b"])
    await release_vision_model()
    assert fake.generated == []


@pytest.mark.asyncio
async def test_a_cloud_reader_leaves_ollama_alone(ollama, models):
    from app.services.image_enricher import release_vision_model

    models(vision="gemini/gemini-3.5-flash-lite", chat="ollama/qwen3.5:4b")
    # The local fallback reads figures too; it is the chat model here, so it stays.
    fake = ollama(["qwen3.5:4b"])
    await release_vision_model()
    assert fake.generated == []


@pytest.mark.asyncio
async def test_an_unreachable_ollama_does_not_fail_the_job(monkeypatch, models):
    import httpx

    import app.services.ollama_api as api
    from app.services.image_enricher import release_vision_model

    async def down(path, payload=None):
        raise httpx.ConnectError("refused")

    models(vision="ollama/qwen2.5vl:7b", chat="ollama/qwen3.5:4b")
    monkeypatch.setattr(api, "ollama", down)
    await release_vision_model()  # logged, not raised


@pytest.mark.asyncio
async def test_the_figure_request_no_longer_carries_keep_alive(monkeypatch):
    """LiteLLM filed it under options, where Ollama ignored it (#705)."""
    from unittest.mock import MagicMock

    import app.services.image_enricher as ie

    sent: list[dict] = []

    async def capture(**kwargs):
        sent.append(kwargs)
        return "{}"

    svc = MagicMock()
    svc.complete = capture
    monkeypatch.setattr(ie, "get_llm_service", lambda: svc)
    settings = SimpleNamespace(OLLAMA_URL="http://ollama:11434")
    await ie.read_figure([{"role": "user", "content": "x"}], "ollama/qwen2.5vl:7b", settings, 30.0)
    assert "extra" not in sent[0] or sent[0]["extra"] is None
