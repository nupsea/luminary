"""The accurate reranker is a learner's opt-in, and never reranks before it is on disk (#446)."""

import pytest

from app.services import components as components_module
from app.services import model_prefetch, rerank_choice
from app.services.retriever_strategies import _CrossEncoderReranker


@pytest.fixture(autouse=True)
def _models(tmp_path, monkeypatch):
    monkeypatch.setattr(model_prefetch, "models_root", lambda: tmp_path)
    return tmp_path


def _put_on_disk(choice: str) -> None:
    spec = rerank_choice.spec(choice)
    snap = (
        model_prefetch.cache_dir(spec)
        / f"models--{spec.repo_id.replace('/', '--')}"
        / "snapshots"
        / "rev"
    )
    snap.mkdir(parents=True)
    (snap / "config.json").write_text("{}")


def test_the_standard_reranker_is_the_default():
    assert rerank_choice.chosen() == "standard"
    assert rerank_choice.active_spec().key == "reranker"


def test_the_accurate_choice_reranks_only_once_its_weights_are_on_disk():
    rerank_choice.choose("accurate")
    assert rerank_choice.active_spec().key == "reranker", "an uncached model would download"

    _put_on_disk("accurate")
    assert rerank_choice.active_spec().repo_id == "BAAI/bge-reranker-v2-m3"


def test_an_unknown_choice_on_disk_reads_as_standard(_models):
    (_models / "rerank_model").write_text("fastest")
    assert rerank_choice.chosen() == "standard"


def test_the_loader_follows_a_switch_on_the_next_search(monkeypatch):
    import sentence_transformers

    built: list[tuple[str, bool]] = []

    def build(repo_id, **kwargs):
        built.append((repo_id, kwargs["local_files_only"]))
        return object()

    monkeypatch.setattr(sentence_transformers, "CrossEncoder", build)
    _put_on_disk("standard")
    _put_on_disk("accurate")
    reranker = _CrossEncoderReranker()

    reranker._load()
    reranker._load()
    rerank_choice.choose("accurate")
    reranker._load()
    rerank_choice.choose("standard")
    reranker._load()

    standard = rerank_choice.spec("standard").repo_id
    assert built == [
        (standard, True),
        ("BAAI/bge-reranker-v2-m3", True),
        (standard, True),
    ], "loaded once per switch, cache-only every time"


@pytest.mark.parametrize("choice", ["standard", "accurate"])
def test_every_reranker_scores_raw_logits(monkeypatch, choice):
    """RELEVANT_RERANK_LOGIT is a logit (I-73). bge-reranker-v2-m3's config names no
    activation, so CrossEncoder would apply a Sigmoid, and every score in (0, 1) would
    clear 0: the gate would read "high" for any question."""
    import sentence_transformers
    import torch

    seen: list = []
    monkeypatch.setattr(
        sentence_transformers,
        "CrossEncoder",
        lambda repo_id, **kwargs: seen.append(kwargs["activation_fn"]) or object(),
    )
    _put_on_disk(choice)
    rerank_choice.choose(choice)

    _CrossEncoderReranker()._load()

    assert len(seen) == 1 and isinstance(seen[0], torch.nn.Identity)


async def _install(monkeypatch, name: str, prefetch) -> list[dict]:
    monkeypatch.setattr(model_prefetch, "hub_reachable", lambda timeout=5.0: True)
    monkeypatch.setattr(model_prefetch, "prefetch", prefetch)
    return [e async for e in components_module.install_component(f"reranker:{name}")]


async def test_choosing_accurate_downloads_it_then_switches(monkeypatch):
    fetched: list[str] = []

    def prefetch(specs, status=None):
        fetched.extend(s.repo_id for s in specs)
        _put_on_disk("accurate")
        return {}

    events = await _install(monkeypatch, "accurate", prefetch)

    assert fetched == ["BAAI/bge-reranker-v2-m3"]
    assert events[-1]["state"] == "ready"
    assert rerank_choice.chosen() == "accurate"


async def test_choosing_a_reranker_already_on_disk_does_not_download(monkeypatch):
    _put_on_disk("standard")
    rerank_choice.choose("accurate")

    def no_fetch(specs, status=None):
        raise AssertionError("weights already on disk; no network")

    events = await _install(monkeypatch, "standard", no_fetch)

    assert events[-1]["state"] == "ready"
    assert rerank_choice.chosen() == "standard"


async def test_a_failed_download_keeps_the_reranker_that_was_working(monkeypatch):
    def blocked(specs, status=None):
        return {specs[0].key: "Connection aborted."}

    events = await _install(monkeypatch, "accurate", blocked)

    assert events[-1]["state"] == "failed"
    assert rerank_choice.chosen() == "standard"


async def test_removing_the_accurate_reranker_falls_back_to_standard():
    _put_on_disk("standard")
    _put_on_disk("accurate")
    rerank_choice.choose("accurate")

    # "Answer ranking" removes the reranker in use.
    await components_module.remove_component("reranker")

    assert rerank_choice.chosen() == "standard"
    assert not model_prefetch.is_cached(rerank_choice.spec("accurate"))
    assert model_prefetch.is_cached(rerank_choice.spec("standard"))


async def test_status_offers_both_rerankers(monkeypatch):
    async def no_models() -> set[str]:
        return set()

    monkeypatch.setattr(components_module, "_installed_ollama_models", no_models)
    _put_on_disk("standard")

    status = await components_module.component_status()
    row = next(c for c in status if c["id"] == "reranker")

    assert row["installed"] is True
    assert [c["model"] for c in row["rerank_choices"]] == ["standard", "accurate"]
    assert [c["installed"] for c in row["rerank_choices"]] == [True, False]
    assert [c["selected"] for c in row["rerank_choices"]] == [True, False]
    assert components_module.get_component("reranker:fastest") is None


def test_a_bulk_fetch_never_downloads_the_accurate_reranker(monkeypatch, tmp_path):
    """The test cache and CI run this; the opt-in model is 2.2GB nobody asked for."""
    fetched: list[str] = []
    monkeypatch.setattr(model_prefetch, "_download", lambda spec, root: fetched.append(spec.key))

    model_prefetch.main(["--models-dir", str(tmp_path / "bulk")])

    assert "reranker" in fetched
    assert "reranker_accurate" not in fetched
