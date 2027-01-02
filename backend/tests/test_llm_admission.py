"""Admission control: background LLM work yields to interactive work (P5).

The property under test is an ordering one, so every test drives it with explicit
events rather than sleeps -- a sleep only ever asserts that the gate did *not*
release early, which is the safe direction to be wrong in.
"""

import asyncio
import time
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx import ASGITransport, AsyncClient

import app.config as config_module
from app.services import llm_admission
from app.services.llm import LLMService
from tests.factories import make_document

LOCAL = "ollama/llama3.2"
CLOUD = "openai/gpt-5.4"


@pytest.fixture
def admission_settings(monkeypatch):
    """Override Settings for the admission gate only, without touching the env."""
    # The runner-memory check probes the real Ollama port; test_prompt_cache_guard covers it.
    monkeypatch.setattr(llm_admission, "trim_if_ballooned", AsyncMock(return_value=False))

    def _apply(**overrides):
        base = config_module.Settings()
        stub = base.model_copy(update=overrides)
        monkeypatch.setattr(config_module, "get_settings", lambda: stub)
        return stub

    return _apply


def _completion(content: str) -> MagicMock:
    msg = MagicMock()
    msg.content = content
    choice = MagicMock()
    choice.message = msg
    resp = MagicMock()
    resp.choices = [choice]
    resp.usage = None
    return resp


def _chunk(content: str) -> MagicMock:
    delta = MagicMock()
    delta.content = content
    choice = MagicMock()
    choice.delta = delta
    chunk = MagicMock()
    chunk.choices = [choice]
    return chunk


@pytest.mark.asyncio
async def test_background_waits_while_an_interactive_call_runs(admission_settings):
    admission_settings(OLLAMA_NUM_PARALLEL=1, LLM_ADMISSION_GRACE_SECONDS=0.0)
    order: list[str] = []
    interactive_started = asyncio.Event()
    release = asyncio.Event()

    async def interactive():
        async with llm_admission.interactive_call():
            order.append("interactive_start")
            interactive_started.set()
            await release.wait()
        order.append("interactive_end")

    async def background():
        await interactive_started.wait()
        async with llm_admission.background_call():
            order.append("background_start")

    tasks = [asyncio.create_task(interactive()), asyncio.create_task(background())]
    await interactive_started.wait()
    await asyncio.sleep(0.4)

    assert order == ["interactive_start"]
    assert llm_admission.paused_for_interaction() is True

    release.set()
    await asyncio.gather(*tasks)
    assert order == ["interactive_start", "interactive_end", "background_start"]
    assert llm_admission.paused_for_interaction() is False
    assert llm_admission.admission_stats()["deferred_calls"] == 1


@pytest.mark.asyncio
async def test_interactive_never_waits_for_background(admission_settings):
    admission_settings(OLLAMA_NUM_PARALLEL=1, LLM_ADMISSION_GRACE_SECONDS=0.0)
    release = asyncio.Event()
    admitted = asyncio.Event()

    async def background():
        async with llm_admission.background_call():
            admitted.set()
            await release.wait()

    task = asyncio.create_task(background())
    await admitted.wait()

    started = time.monotonic()
    async with llm_admission.interactive_call():
        pass
    assert time.monotonic() - started < 0.1

    release.set()
    await task


@pytest.mark.asyncio
async def test_grace_window_holds_the_gap_between_two_turns(admission_settings):
    admission_settings(OLLAMA_NUM_PARALLEL=1, LLM_ADMISSION_GRACE_SECONDS=0.5)

    async with llm_admission.interactive_call():
        pass
    turn_ended = time.monotonic()

    async with llm_admission.background_call():
        admitted_after = time.monotonic() - turn_ended

    assert admitted_after >= 0.4


@pytest.mark.asyncio
async def test_a_held_background_call_is_admitted_before_ingestion_stalls(
    admission_settings,
):
    """Turn after turn inside the grace window: the bound admits it between turns."""
    admission_settings(
        OLLAMA_NUM_PARALLEL=1,
        LLM_ADMISSION_GRACE_SECONDS=0.3,
        LLM_ADMISSION_MAX_DEFER_SECONDS=0.5,
    )
    stop = asyncio.Event()

    async def chatting():
        while not stop.is_set():
            async with llm_admission.interactive_call():
                await asyncio.sleep(0.1)
            await asyncio.sleep(0.05)

    task = asyncio.create_task(chatting())
    await asyncio.sleep(0)

    started = time.monotonic()
    async with llm_admission.background_call():
        waited = time.monotonic() - started
        answers_live = llm_admission.current_state().interactive_inflight

    assert 0.4 <= waited < 3.0
    assert answers_live == 0
    assert llm_admission.admission_stats()["forced_admissions"] == 1

    stop.set()
    await task


@pytest.mark.asyncio
async def test_a_live_answer_is_not_cut_into_before_the_ceiling(admission_settings, monkeypatch):
    """A one-slot runtime serves a forced call ahead of the user's own question.

    Measured on a CPU-only host: two background calls force-admitted 0.2s after a
    question's LLM call began, and one delayed the next question by 28s.
    """
    admission_settings(
        OLLAMA_NUM_PARALLEL=1,
        LLM_ADMISSION_GRACE_SECONDS=0.0,
        LLM_ADMISSION_MAX_DEFER_SECONDS=0.2,
    )
    monkeypatch.setattr(llm_admission, "_MAX_DEFER_CEILING_SECONDS", 1.0)
    release = asyncio.Event()

    async def answering():
        async with llm_admission.interactive_call():
            await release.wait()

    task = asyncio.create_task(answering())
    await asyncio.sleep(0)

    started = time.monotonic()
    async with llm_admission.background_call():
        waited = time.monotonic() - started

    assert 0.9 <= waited < 3.0
    assert llm_admission.admission_stats()["forced_admissions"] == 1

    release.set()
    await task


@pytest.mark.asyncio
async def test_a_stream_the_client_walked_away_from_stops_applying_pressure(
    admission_settings, monkeypatch
):
    """The gate cannot depend on a generator being closed.

    Holding it for the generator's lifetime means a consumer that breaks out of
    the loop -- a browser navigating away mid-answer, a probe that stops at the
    first token -- may never close it. Measured against a live backend: one
    abandoned stream left `interactive_inflight` stuck at 1, which suspends
    every background call behind it until the staleness horizon.
    """
    admission_settings(OLLAMA_NUM_PARALLEL=1, LLM_ADMISSION_GRACE_SECONDS=0.0)
    monkeypatch.setattr(llm_admission, "_STALE_INTERACTIVE_SECONDS", 0.3)
    svc = LLMService()

    async def stream_chunks():
        for token in ("one", "two", "three"):
            yield _chunk(token)

    async def fake_acompletion(**kwargs):
        return stream_chunks()

    with patch("litellm.acompletion", side_effect=fake_acompletion):
        gen = await svc.stream_messages([{"role": "user", "content": "hi"}], model=LOCAL)
        async for _ in gen:
            break  # exactly what a disconnecting client does

    # The entry is still held -- the generator was never closed.
    assert llm_admission.current_state().interactive_inflight == 1
    # But pressure decays from the last token, so background work is not stuck.
    await asyncio.sleep(0.4)
    assert llm_admission.under_interactive_pressure() is False


@pytest.mark.asyncio
async def test_a_slow_live_stream_keeps_yielding_to_the_user(admission_settings, monkeypatch):
    """The other half of the same rule: a stream still producing tokens must keep
    background work back however long it runs, or the decay would cut off a
    genuinely slow answer."""
    admission_settings(OLLAMA_NUM_PARALLEL=1, LLM_ADMISSION_GRACE_SECONDS=0.0)
    monkeypatch.setattr(llm_admission, "_STALE_INTERACTIVE_SECONDS", 0.3)
    svc = LLMService()

    async def slow_chunks():
        for token in ("a", "b", "c", "d"):
            await asyncio.sleep(0.15)
            yield _chunk(token)

    async def fake_acompletion(**kwargs):
        return slow_chunks()

    seen = 0
    with patch("litellm.acompletion", side_effect=fake_acompletion):
        gen = await svc.stream_messages([{"role": "user", "content": "hi"}], model=LOCAL)
        async for _ in gen:
            seen += 1
            # Well past the horizon in elapsed time, but tokens keep arriving.
            assert llm_admission.under_interactive_pressure() is True

    assert seen == 4


@pytest.mark.asyncio
async def test_an_abandoned_interactive_call_does_not_hold_the_gate_for_ever(
    admission_settings, monkeypatch
):
    """A stream the client walked away from must not slow ingestion for the life of the process."""
    admission_settings(
        OLLAMA_NUM_PARALLEL=1,
        LLM_ADMISSION_GRACE_SECONDS=0.0,
        LLM_ADMISSION_MAX_DEFER_SECONDS=30.0,
    )
    monkeypatch.setattr(llm_admission, "_STALE_INTERACTIVE_SECONDS", 0.3)
    never = asyncio.Event()

    async def abandoned():
        async with llm_admission.interactive_call():
            await never.wait()

    task = asyncio.create_task(abandoned())
    await asyncio.sleep(0)

    started = time.monotonic()
    async with llm_admission.background_call():
        waited = time.monotonic() - started

    assert waited < 3.0
    assert llm_admission.admission_stats()["forced_admissions"] == 0

    task.cancel()


@pytest.mark.asyncio
async def test_reserve_comes_from_the_serving_width(admission_settings):
    admission_settings(OLLAMA_NUM_PARALLEL=2, LLM_ADMISSION_GRACE_SECONDS=0.0)
    assert llm_admission.background_reserve() == 1

    release = asyncio.Event()
    first_admitted = asyncio.Event()
    second_admitted = asyncio.Event()

    async def interactive():
        async with llm_admission.interactive_call():
            await release.wait()

    async def background(flag: asyncio.Event):
        async with llm_admission.background_call():
            flag.set()
            await release.wait()

    async def waited_on(flag: asyncio.Event):
        with llm_admission.awaited():
            await background(flag)

    nobody_waits = asyncio.Event()
    tasks = [
        asyncio.create_task(interactive()),
        asyncio.create_task(background(nobody_waits)),
        asyncio.create_task(waited_on(first_admitted)),
        asyncio.create_task(waited_on(second_admitted)),
    ]
    await asyncio.wait_for(first_admitted.wait(), timeout=1.0)
    await asyncio.sleep(0.3)

    assert second_admitted.is_set() is False
    assert nobody_waits.is_set() is False

    release.set()
    await asyncio.gather(*tasks)


@pytest.mark.asyncio
async def test_single_slot_suspends_background_outright(admission_settings):
    admission_settings(OLLAMA_NUM_PARALLEL=1)
    assert llm_admission.background_reserve() == 0


@pytest.mark.asyncio
async def test_a_cloud_call_is_not_gated(admission_settings):
    admission_settings(OLLAMA_NUM_PARALLEL=1, LLM_ADMISSION_GRACE_SECONDS=0.0)
    release = asyncio.Event()

    async def interactive():
        async with llm_admission.interactive_call():
            await release.wait()

    task = asyncio.create_task(interactive())
    await asyncio.sleep(0)

    started = time.monotonic()
    async with llm_admission.admit(CLOUD, background=True):
        pass
    assert time.monotonic() - started < 0.1

    release.set()
    await task


@pytest.mark.asyncio
async def test_disabled_gate_admits_immediately(admission_settings):
    admission_settings(
        OLLAMA_NUM_PARALLEL=1,
        LLM_ADMISSION_ENABLED=False,
        LLM_ADMISSION_GRACE_SECONDS=0.0,
    )
    release = asyncio.Event()

    async def interactive():
        async with llm_admission.interactive_call():
            await release.wait()

    task = asyncio.create_task(interactive())
    await asyncio.sleep(0)

    started = time.monotonic()
    async with llm_admission.background_call():
        pass
    assert time.monotonic() - started < 0.1

    release.set()
    await task


@pytest.mark.asyncio
async def test_llm_service_applies_the_gate_so_callers_do_not(admission_settings):
    """The gate lives inside LLMService: `background=True` is all a caller passes."""
    admission_settings(OLLAMA_NUM_PARALLEL=1, LLM_ADMISSION_GRACE_SECONDS=0.0)
    svc = LLMService()
    events: list[str] = []
    interactive_started = asyncio.Event()
    release = asyncio.Event()

    async def fake_acompletion(**kwargs):
        tag = kwargs["messages"][0]["content"]
        events.append(tag)
        if tag == "interactive":
            interactive_started.set()
            await release.wait()
        return _completion("ok")

    def _msg(tag: str) -> list[dict]:
        return [{"role": "user", "content": tag}]

    with patch("litellm.acompletion", side_effect=fake_acompletion):
        first = asyncio.create_task(svc.complete(_msg("interactive"), model=LOCAL))
        await interactive_started.wait()
        second = asyncio.create_task(svc.complete(_msg("background"), model=LOCAL, background=True))
        await asyncio.sleep(0.4)

        assert events == ["interactive"]

        release.set()
        await asyncio.gather(first, second)

    assert events == ["interactive", "background"]


@pytest.mark.asyncio
async def test_a_stream_holds_the_gate_until_it_is_exhausted(admission_settings):
    """A stream is not finished when its first token lands -- the user is still being served."""
    admission_settings(OLLAMA_NUM_PARALLEL=1, LLM_ADMISSION_GRACE_SECONDS=0.0)
    svc = LLMService()
    events: list[str] = []
    first_token = asyncio.Event()
    release = asyncio.Event()

    async def stream_chunks():
        yield _chunk("one")
        await release.wait()
        yield _chunk("two")

    async def fake_acompletion(**kwargs):
        if kwargs.get("stream"):
            return stream_chunks()
        events.append("background")
        return _completion("ok")

    with patch("litellm.acompletion", side_effect=fake_acompletion):
        gen = await svc.stream_messages([{"role": "user", "content": "hi"}], model=LOCAL)

        async def consume():
            async for _ in gen:
                first_token.set()

        streaming = asyncio.create_task(consume())
        await first_token.wait()

        background = asyncio.create_task(
            svc.complete([{"role": "user", "content": "bg"}], model=LOCAL, background=True)
        )
        await asyncio.sleep(0.4)

        assert events == []

        release.set()
        await asyncio.gather(streaming, background)

    assert events == ["background"]


def test_admission_stats_outside_a_loop_is_empty():
    assert llm_admission.admission_stats() == {}
    assert llm_admission.paused_for_interaction() is False


@pytest.mark.asyncio
async def test_an_unreachable_provider_still_releases_the_gate(admission_settings):
    admission_settings(OLLAMA_NUM_PARALLEL=1, LLM_ADMISSION_GRACE_SECONDS=0.0)
    svc = LLMService()

    with (
        patch(
            "litellm.acompletion",
            new_callable=AsyncMock,
            side_effect=ConnectionRefusedError("down"),
        ),
        pytest.raises(ConnectionRefusedError),
    ):
        await svc.complete([{"role": "user", "content": "x"}], model=LOCAL, background=True)

    stats = llm_admission.admission_stats()
    assert stats["background_inflight"] == 0
    assert stats["interactive_inflight"] == 0


@pytest.mark.asyncio
async def test_status_endpoint_reports_the_pause_the_ui_shows(memory_db, tmp_path, monkeypatch):
    """I-10: the pause has an explicit state, and it is the gate's own, not a guess."""
    from sqlalchemy.ext.asyncio import async_sessionmaker

    import app.database as db_module
    from app.config import get_settings
    from app.main import app

    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    # One slot leaves no background reserve, so the background call must wait.
    # Set in the env, which beats a local .env.
    monkeypatch.setenv("OLLAMA_NUM_PARALLEL", "1")
    get_settings.cache_clear()

    engine = memory_db.engine
    factory = async_sessionmaker(engine, expire_on_commit=False)
    orig_engine, orig_factory = db_module._engine, db_module._session_factory
    db_module._engine, db_module._session_factory = engine, factory

    try:
        async with factory() as session:
            session.add(
                make_document(id="doc-1", title="t", file_path="/tmp/t.txt", stage="entity_extract")
            )
            await session.commit()

        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            body = (await client.get("/documents/doc-1/status")).json()
            assert body["paused_for_interaction"] is False

            release = asyncio.Event()
            held = asyncio.Event()

            async def interactive():
                async with llm_admission.interactive_call():
                    held.set()
                    await release.wait()

            async def background():
                await held.wait()
                async with llm_admission.background_call():
                    pass

            tasks = [asyncio.create_task(interactive()), asyncio.create_task(background())]
            await held.wait()
            await asyncio.sleep(0.3)

            body = (await client.get("/documents/doc-1/status")).json()
            assert body["paused_for_interaction"] is True

            release.set()
            await asyncio.gather(*tasks)

            body = (await client.get("/documents/doc-1/status")).json()
            assert body["paused_for_interaction"] is False
    finally:
        db_module._engine, db_module._session_factory = orig_engine, orig_factory
        get_settings.cache_clear()
        await engine.dispose()


def test_the_defer_bound_stretches_to_the_length_of_a_slow_answer(admission_settings):
    """60s means "wait out the answer" only where an answer takes under 60s.

    Measured on a CPU-only host: a chat answer took 375s wall-clock, of which
    Ollama's own timing accounted for 140s -- the rest was the question queued
    behind background calls that the expiring bound had force-admitted into a
    one-slot runtime ahead of it.
    """
    admission_settings(LLM_ADMISSION_MAX_DEFER_SECONDS=60.0)
    state = llm_admission.AdmissionState()
    state.last_interactive_seconds = 375.0
    assert llm_admission._max_defer_seconds(state) == 375.0


def test_a_fast_host_keeps_the_configured_bound(admission_settings):
    """The stretch must be a no-op wherever answers are quick, or it would trade
    ingestion throughput for nothing."""
    admission_settings(LLM_ADMISSION_MAX_DEFER_SECONDS=60.0)
    state = llm_admission.AdmissionState()
    state.last_interactive_seconds = 2.0
    assert llm_admission._max_defer_seconds(state) == 60.0


def test_the_bound_never_outlives_the_staleness_window(admission_settings):
    """An answer still going after ten minutes is pathological rather than slow,
    and ingestion should get the runtime back. The ceiling is deliberately NOT
    the staleness window: that is a three-minute liveness test, and a healthy
    six-minute answer never trips it, so using it there force-admitted
    background work into the middle of a live answer."""
    admission_settings(LLM_ADMISSION_MAX_DEFER_SECONDS=60.0)
    state = llm_admission.AdmissionState()
    state.last_interactive_seconds = 10_000.0
    assert llm_admission._max_defer_seconds(state) == llm_admission._MAX_DEFER_CEILING_SECONDS


@pytest.mark.asyncio
async def test_an_interactive_call_records_how_long_it_ran(admission_settings):
    """The bound can only adapt if something measures the answer."""
    admission_settings()
    state = llm_admission._state()
    state.last_interactive_seconds = 0.0

    async with llm_admission.interactive_call():
        await asyncio.sleep(0.05)

    assert state.last_interactive_seconds >= 0.05


@pytest.mark.asyncio
async def test_background_never_exceeds_the_serving_width(admission_settings):
    """With no question in flight, extra background calls queue here, not in Ollama."""
    admission_settings(OLLAMA_NUM_PARALLEL=1, LLM_ADMISSION_GRACE_SECONDS=0.0)
    release = asyncio.Event()
    first_admitted = asyncio.Event()
    second_admitted = asyncio.Event()

    async def background(flag: asyncio.Event):
        async with llm_admission.background_call():
            flag.set()
            await release.wait()

    tasks = [
        asyncio.create_task(background(first_admitted)),
        asyncio.create_task(background(second_admitted)),
    ]
    await asyncio.wait_for(first_admitted.wait(), timeout=1.0)
    await asyncio.sleep(0.4)

    assert second_admitted.is_set() is False
    assert llm_admission.paused_for_interaction() is False

    release.set()
    await asyncio.wait_for(asyncio.gather(*tasks), timeout=2.0)
    assert second_admitted.is_set() is True


@pytest.mark.asyncio
async def test_the_defer_bound_never_forces_past_the_width(admission_settings):
    admission_settings(
        OLLAMA_NUM_PARALLEL=1,
        LLM_ADMISSION_GRACE_SECONDS=0.3,
        LLM_ADMISSION_MAX_DEFER_SECONDS=0.2,
    )
    release_background = asyncio.Event()
    release_chat = asyncio.Event()
    first_admitted = asyncio.Event()
    second_admitted = asyncio.Event()

    async def background(flag: asyncio.Event, release: asyncio.Event):
        async with llm_admission.background_call():
            flag.set()
            await release.wait()

    async def chatting():
        while not release_chat.is_set():
            async with llm_admission.interactive_call():
                await asyncio.sleep(0.1)
            await asyncio.sleep(0.05)

    first = asyncio.create_task(background(first_admitted, release_background))
    await asyncio.wait_for(first_admitted.wait(), timeout=1.0)
    chat = asyncio.create_task(chatting())
    await asyncio.sleep(0)
    second = asyncio.create_task(background(second_admitted, asyncio.Event()))
    await asyncio.sleep(0.6)

    assert second_admitted.is_set() is False

    release_background.set()
    await asyncio.wait_for(second_admitted.wait(), timeout=2.0)
    assert llm_admission.admission_stats()["forced_admissions"] == 1

    release_chat.set()
    second.cancel()
    await asyncio.gather(first, chat, second, return_exceptions=True)


@pytest.mark.asyncio
async def test_an_awaited_call_is_admitted_ahead_of_other_background(
    admission_settings,
):
    admission_settings(OLLAMA_NUM_PARALLEL=1, LLM_ADMISSION_GRACE_SECONDS=0.0)
    release = asyncio.Event()
    holding = asyncio.Event()
    order: list[str] = []

    async def holder():
        async with llm_admission.background_call():
            holding.set()
            await release.wait()

    async def background(name: str, critical: bool):
        if critical:
            with llm_admission.awaited():
                async with llm_admission.background_call():
                    order.append(name)
        else:
            async with llm_admission.background_call():
                order.append(name)

    hold = asyncio.create_task(holder())
    await holding.wait()
    garnish = asyncio.create_task(background("garnish", critical=False))
    await asyncio.sleep(0.3)
    probe = asyncio.create_task(background("probe", critical=True))
    await asyncio.sleep(0.3)

    release.set()
    await asyncio.wait_for(asyncio.gather(hold, garnish, probe), timeout=2.0)
    assert order == ["probe", "garnish"]


@pytest.mark.asyncio
async def test_background_waiters_are_admitted_in_arrival_order(admission_settings):
    """Polling alone admits whichever waiter wakes first; one call can wait for ever."""
    admission_settings(OLLAMA_NUM_PARALLEL=1, LLM_ADMISSION_GRACE_SECONDS=0.0)
    release = asyncio.Event()
    holding = asyncio.Event()
    order: list[int] = []

    async def holder():
        async with llm_admission.background_call():
            holding.set()
            await release.wait()

    async def background(n: int):
        async with llm_admission.background_call():
            order.append(n)
            await asyncio.sleep(0.05)

    hold = asyncio.create_task(holder())
    await holding.wait()
    waiters = []
    for n in range(6):
        waiters.append(asyncio.create_task(background(n)))
        await asyncio.sleep(0.03)

    release.set()
    await asyncio.wait_for(asyncio.gather(hold, *waiters), timeout=5.0)
    assert order == list(range(6))


@pytest.mark.asyncio
async def test_a_request_waiting_on_suggest_tags_runs_its_call_as_awaited(monkeypatch):
    """A request's own background-routed call must not queue behind enrichment."""
    from app.routers import notes as notes_router
    from app.services import note_tagger

    seen: list[bool] = []

    class _Tagger:
        async def suggest_tags(self, content: str) -> list[str]:
            seen.append(llm_admission._awaited.get())
            return ["x"]

    class _Note:
        content = "a note long enough to be tagged by the model"

    class _Repo:
        async def get_or_404(self, note_id):
            return _Note()

    monkeypatch.setattr(note_tagger, "get_note_tagger", lambda: _Tagger())
    await notes_router.suggest_tags("n1", repo=_Repo())

    assert seen == [True]
    assert llm_admission._awaited.get() is False


@pytest.mark.asyncio
async def test_a_background_stream_nobody_closed_does_not_wedge_the_gate(
    admission_settings, monkeypatch
):
    admission_settings(OLLAMA_NUM_PARALLEL=1, LLM_ADMISSION_GRACE_SECONDS=0.0)
    monkeypatch.setattr(llm_admission, "_MAX_DEFER_CEILING_SECONDS", 0.3)

    abandoned = llm_admission.background_call()
    await abandoned.__aenter__()

    started = time.monotonic()
    async with llm_admission.background_call():
        waited = time.monotonic() - started

    assert 0.2 <= waited < 2.0
    await abandoned.__aexit__(None, None, None)
