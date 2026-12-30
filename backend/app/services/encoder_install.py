"""Installing and removing the encoder models a learner fetches on request.

An encoder is an `hf_model` component: weights downloaded into the cache its loader
reads (I-57). The reranker is the one with a choice of model (`rerank_choice`), so
its components resolve their weights there.
"""

import asyncio
import shutil
from collections.abc import AsyncIterator

from app.services import model_prefetch, network_errors, rerank_choice


def encoder_spec(component_id: str) -> model_prefetch.ModelSpec | None:
    """The weights an `hf_model` component stands for. Reads the disk for the reranker."""
    return rerank_choice.component_spec(component_id) or model_prefetch.spec_for(component_id)


async def install(component_id: str) -> AsyncIterator[dict]:
    """Download an encoder into the cache its loader reads (I-57), reporting bytes."""
    spec = await asyncio.to_thread(encoder_spec, component_id)
    if spec is None:
        yield {"state": "failed", "detail": f"unknown model: {component_id}"}
        return
    if await asyncio.to_thread(rerank_choice.switch_if_present, component_id):
        yield {"state": "ready", "detail": spec.repo_id}
        return
    if not await asyncio.to_thread(model_prefetch.hub_reachable):
        detail = network_errors.unreachable("No internet connection. Connect, then try again.")
        yield {"state": "failed", "detail": detail}
        return

    task = asyncio.ensure_future(asyncio.to_thread(model_prefetch.prefetch, [spec]))
    while not task.done():
        await asyncio.wait({task}, timeout=1.0)
        yield {
            "state": "downloading",
            "detail": spec.repo_id,
            "completed_bytes": min(model_prefetch.downloaded_bytes(spec), spec.size_bytes),
            "total_bytes": spec.size_bytes,
        }
    if error := task.result().get(spec.key):
        yield {"state": "failed", "detail": network_errors.explain(error) or error[:300]}
        return
    await asyncio.to_thread(rerank_choice.installed, component_id)
    yield {"state": "ready", "detail": spec.repo_id}


async def remove(component_id: str) -> None:
    spec = await asyncio.to_thread(encoder_spec, component_id)
    if spec is None:
        return
    # This repo's own entry only: the directory can hold a sibling model and
    # the tokenizer base it shares.
    repo_dir = model_prefetch.cache_dir(spec) / f"models--{spec.repo_id.replace('/', '--')}"
    await asyncio.to_thread(shutil.rmtree, repo_dir, True)
    await asyncio.to_thread(rerank_choice.forget, spec)
