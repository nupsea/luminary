"""Priority gate in front of the local runtime's serving slots.

Residency (P1) is a memory control with no latency term in it. Capping loaded
models does nothing for an Ask that arrives while ingestion holds the only slot:
measured on a 36GB host, interactive TTFT under ingest load was 75-115s against
0.56s idle. Left alone, that trades a crash for a stall.

Ollama has no preemption, but cancelling the client's request frees the slot. So a
background call nobody waits on is held while someone is being served, and one already
running when they ask is dropped and asked again afterwards (`run_admitted`, I-94).
Interactive work never waits here, it goes straight to the runtime.

Three properties are load-bearing:

- **Only a call someone waits on runs beside a question** (`awaited`), and only in a
  slot the question leaves free: none at one slot, `width - 1` above that.
- **The grace window keeps a multi-turn chat ahead of the queue.** Without it a
  background call is admitted between a user's turns and the next question waits
  behind it.
- **Deferral is bounded, and pressure expires.** A user who chats continuously
  must not stop ingestion for ever, so a call waiting longer than the bound is
  admitted anyway and counted as a forced admission; separately, an interactive
  call still in flight after ten minutes is presumed leaked and stops counting.
  Nothing here can wedge permanently, which matters because a deferring
  background call may be holding a lock an interactive request needs.

Only local models are gated. A cloud call contends for nothing on this machine,
and holding one back would make hybrid mode slower for no reason.
"""

import asyncio
import contextlib
import contextvars
import itertools
import logging
import time
import weakref
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field

from app import config as _config_module
from app.services.connectivity import is_cloud_model
from app.services.enrichment_concurrency import enrichment_concurrency
from app.services.runtime_memory import trim_if_ballooned

logger = logging.getLogger(__name__)

_POLL_SECONDS = 0.2

# How long an interactive call keeps applying pressure with no sign of life.
#
# Pressure decays from the call's **last activity**, not from when it started: a
# stream bumps this on every token, so a live answer keeps yielding to the user
# however long it runs, while one the client walked away from stops counting
# shortly after its last token.
#
# That distinction is load-bearing rather than tidy. Holding the gate for the
# lifetime of an async generator means the release depends on that generator
# being closed, and a consumer that breaks out of the loop -- a browser
# navigating away mid-answer, a probe that stops at the first token -- may never
# close it. Measured: one abandoned stream left `interactive_inflight` stuck at
# 1, which suspends every background call behind it.
#
# Sized above the worst first-token latency measured under ingest load (88s) so
# a genuinely slow answer is never mistaken for an abandoned one, and far below
# the old 600s, which stalled ingestion for ten minutes per abandoned stream.
_STALE_INTERACTIVE_SECONDS = 180.0

# Absolute ceiling on how long background work may be deferred.
#
# Not `_STALE_INTERACTIVE_SECONDS`: that is "no token for three minutes", a
# liveness test, and a healthy answer streaming for six minutes never trips it.
# Reusing it as the deferral ceiling force-admitted background work into the
# middle of a live answer, which is the case this bound exists to prevent.
#
# Ten minutes is where an answer is pathological rather than slow and ingestion
# should get the runtime back regardless. Nothing depends on this for safety --
# pressure decay already stops the gate wedging; this only decides how long
# ingestion yields to a user who is actually being served.
_MAX_DEFER_CEILING_SECONDS = 600.0

# Set only around a call someone is waiting on. Scoped to the call, never to a
# task or a request: background work they spawn inherits their context.
_awaited: contextvars.ContextVar[bool] = contextvars.ContextVar("llm_awaited", default=False)

# Set on work nobody is waiting on: enrichment jobs, the chapter backfill, summaries finished
# after a document is readable. Inherited by the tasks it spawns.
_unattended: contextvars.ContextVar[bool] = contextvars.ContextVar("llm_unattended", default=False)

# Set while a question's context is gathered: a background-routed call made there is part of
# the question, and would otherwise wait for the question to end.
_answering: contextvars.ContextVar[bool] = contextvars.ContextVar("llm_answering", default=False)

# Set on unattended work a reader reaches first: a new book's first chapters (#231).
_ahead: contextvars.ContextVar[bool] = contextvars.ContextVar("llm_ahead", default=False)


@dataclass
class AdmissionState:
    """Live counters for one event loop. Also the source of the UI's paused state."""

    # One entry per in-flight interactive call, holding its last-activity time.
    # A list of single-element lists so a streaming call can bump its own entry
    # in place without needing an index that reordering would invalidate.
    interactive_activity: list[list[float]] = field(default_factory=list)
    # Same shape as interactive_activity, so a background stream nobody closes
    # stops holding a slot instead of wedging every background call behind it.
    background_activity: list[list[float]] = field(default_factory=list)
    background_waiting: int = 0
    # Background callers not yet admitted, as (priority, arrival) tickets. Admission
    # goes in ticket order: polling alone admits whichever waiter wakes first, so one
    # call behind twenty could wait indefinitely.
    queue: list[tuple[int, int]] = field(default_factory=list)
    arrivals: itertools.count = field(default_factory=itertools.count)
    last_interactive_start: float = 0.0
    last_interactive_end: float = 0.0
    # Unattended calls wait until then: see `_paced_turn`.
    rest_until: float = 0.0
    # Unattended callers waiting for their turn, resting included, as (priority, arrival).
    paced_queue: list[tuple[int, int]] = field(default_factory=list)
    # How long the most recent interactive call ran. The deferral bound is
    # wall-clock, and 60s was calibrated where a call takes seconds; on a CPU-only
    # host one runs into minutes, so the bound expired mid-answer and admitted
    # background work into a one-slot runtime AHEAD of the user's own call.
    # Measured on such a host: 45s of prompt eval inside a 280s wait for first
    # token.
    last_interactive_seconds: float = 0.0
    deferred_calls: int = 0
    deferred_seconds: float = 0.0
    forced_admissions: int = 0

    @property
    def interactive_inflight(self) -> int:
        return len(self.interactive_activity)

    @property
    def background_inflight(self) -> int:
        return len(self.background_activity)

    def live_background(self) -> int:
        now = time.monotonic()
        return sum(now - seen[0] < _MAX_DEFER_CEILING_SECONDS for seen in self.background_activity)


# Keyed by running loop, as in enrichment_concurrency: state shared within the
# app's single loop, isolated across per-test event loops.
_states: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, AdmissionState] = (
    weakref.WeakKeyDictionary()
)


def _state() -> AdmissionState:
    loop = asyncio.get_running_loop()
    state = _states.get(loop)
    if state is None:
        state = AdmissionState()
        _states[loop] = state
    return state


def current_state() -> AdmissionState | None:
    """State for the running loop, or None when called outside one."""
    try:
        return _state()
    except RuntimeError:
        return None


def _settings():
    return _config_module.get_settings()


def admission_enabled() -> bool:
    return bool(_settings().LLM_ADMISSION_ENABLED)


def background_reserve() -> int:
    """How many `awaited` background calls may run while interactive work is live.

    One slot is held back for interactive work. Background work nobody waits on gets none.
    """
    return max(0, enrichment_concurrency() - 1)


def _max_defer_seconds(state: AdmissionState | None = None) -> float:
    """The configured bound, or the last interactive call's duration if longer.

    Deferring background work for 60s means "wait out the answer" only where an
    answer takes less than 60s. Where one takes six minutes the bound expires
    while the user is still waiting, and the forced admission queues background
    work ahead of them -- the opposite of what the guard is for.

    Still bounded, and never past the staleness window, so the starvation guard
    this exists for keeps working: a user chatting continuously cannot hold
    ingestion off for ever, and nothing here can wedge.
    """
    configured = float(_settings().LLM_ADMISSION_MAX_DEFER_SECONDS)
    if state is None:
        return configured
    return min(max(configured, state.last_interactive_seconds), _MAX_DEFER_CEILING_SECONDS)


def under_interactive_pressure() -> bool:
    """Whether an interactive call is in flight or finished within the grace window.

    A call with no activity for longer than `_STALE_INTERACTIVE_SECONDS` stops
    counting. A stream bumps its own activity per token, so this separates a slow
    answer from one the client walked away from -- which a start-time-only rule
    could not, and which leaked in practice.
    """
    state = current_state()
    if state is None:
        return False
    if _answer_live(state):
        return True
    now = time.monotonic()
    if state.last_interactive_end <= 0.0:
        return False
    grace = float(_settings().LLM_ADMISSION_GRACE_SECONDS)
    return (now - state.last_interactive_end) < grace


def paused_for_interaction() -> bool:
    """Whether background LLM work is being held back right now.

    This is the honest signal behind the UI's "paused while you're asking" state
    (I-10): it is true only when a background call is actually waiting, not
    merely when a question is in flight -- nor when it waits only for other
    background work.
    """
    state = current_state()
    return state is not None and state.background_waiting > 0 and under_interactive_pressure()


def admission_stats() -> dict[str, float | int | bool]:
    state = current_state()
    if state is None:
        return {}
    return {
        "enabled": admission_enabled(),
        "reserve": background_reserve(),
        "interactive_inflight": state.interactive_inflight,
        "background_inflight": state.background_inflight,
        "background_waiting": state.background_waiting,
        "deferred_calls": state.deferred_calls,
        "deferred_seconds": round(state.deferred_seconds, 3),
        "forced_admissions": state.forced_admissions,
    }


def _answer_live(state: AdmissionState) -> bool:
    now = time.monotonic()
    return any(now - seen[0] < _STALE_INTERACTIVE_SECONDS for seen in state.interactive_activity)


def _held_for_interactive(state: AdmissionState, reserve: int) -> bool:
    return state.live_background() >= reserve and under_interactive_pressure()


def _held_for_background(state: AdmissionState, width: int, ticket: tuple[int, int]) -> bool:
    # Never more background calls than serving slots, pressure or not: the excess
    # queues inside the runtime, and a question arriving later waits behind all of
    # it (I-31). Measured: four queued there ahead of a /qa that then timed out.
    free = width - state.live_background()
    return sum(other < ticket for other in state.queue) >= free


async def _wait_for_slot(state: AdmissionState, awaited: bool) -> None:
    ticket = (0 if awaited else 1, next(state.arrivals))
    state.queue.append(ticket)
    try:
        await _wait_in_queue(state, ticket, background_reserve() if awaited else 0)
    finally:
        state.queue.remove(ticket)


async def _wait_in_queue(state: AdmissionState, ticket: tuple[int, int], reserve: int) -> None:
    width = enrichment_concurrency()
    forced = False

    def held() -> bool:
        if _held_for_background(state, width, ticket):
            return True
        return not forced and _held_for_interactive(state, reserve)

    if not held():
        return

    max_defer = _max_defer_seconds(state)
    started = time.monotonic()
    state.background_waiting += 1
    state.deferred_calls += 1
    try:
        while held():
            waited = time.monotonic() - started
            # The starvation guard fires between turns, never into a live answer:
            # a one-slot runtime serves a forced call ahead of the user's own.
            bound = _MAX_DEFER_CEILING_SECONDS if _answer_live(state) else max_defer
            # The bound lifts the interactive reserve only, never the width cap:
            # forcing past the width put every long waiter into the runtime queue.
            if not forced and waited >= bound and _held_for_interactive(state, reserve):
                forced = True
                state.forced_admissions += 1
                logger.warning(
                    "background LLM call admitted after %.1fs of interactive pressure; "
                    "ingestion would otherwise stall",
                    waited,
                )
                continue
            await asyncio.sleep(_POLL_SECONDS)
    finally:
        state.background_waiting -= 1
        state.deferred_seconds += time.monotonic() - started


@asynccontextmanager
async def interactive_call():
    """Mark interactive pressure for the life of a call, plus the grace window."""
    state = _state()
    started = time.monotonic()
    entry = [started]
    state.interactive_activity.append(entry)
    state.last_interactive_start = started
    try:
        yield entry
    finally:
        with contextlib.suppress(ValueError):
            state.interactive_activity.remove(entry)
        now = time.monotonic()
        state.last_interactive_end = now
        state.last_interactive_seconds = now - started


@asynccontextmanager
async def question(model: str):
    """Hold background work from the moment a question is asked until its answer ends.

    Yields a `keepalive`, as `admit` does. A question for a cloud model holds nothing.
    """
    async with admit(model, background=False) as keepalive:
        yield keepalive


@contextlib.contextmanager
def answering():
    """Serve the background-routed calls made inside as part of the question being answered."""
    token = _answering.set(True)
    try:
        yield
    finally:
        _answering.reset(token)


@contextlib.contextmanager
def awaited():
    """Admit background calls made inside ahead of other background work.

    For a background call someone is waiting on: a request's own LLM call, or one
    a document needs before it reaches `complete` (#142). `background=True` still
    decides routing; this decides only its place in the queue.
    """
    token = _awaited.set(True)
    try:
        yield
    finally:
        _awaited.reset(token)


@contextlib.contextmanager
def unattended():
    """Mark work started inside as unattended, so its local calls are paced (`_paced_turn`)."""
    token = _unattended.set(True)
    try:
        yield
    finally:
        _unattended.reset(token)


@contextlib.contextmanager
def ahead():
    """Give unattended work started inside the next paced turn, before other unattended work."""
    token = _ahead.set(True)
    try:
        yield
    finally:
        _ahead.reset(token)


def background_duty() -> float:
    """The share of time unattended work may keep the runtime busy; 1.0 is unpaced."""
    from app.services.background_prefs import quiet_background  # noqa: PLC0415

    if not quiet_background():
        return 1.0
    return min(1.0, max(0.1, float(_settings().BACKGROUND_LLM_DUTY)))


def _is_paced() -> bool:
    return _unattended.get() and not _awaited.get() and background_duty() < 1.0


def _rested_and_alone(state: AdmissionState) -> bool:
    return state.rest_until <= time.monotonic() and not state.live_background()


def _paced_turn_open(state: AdmissionState, ticket: tuple[int, int]) -> bool:
    return _rested_and_alone(state) and not state.queue and min(state.paced_queue) == ticket


async def _paced_turn(state: AdmissionState) -> None:
    """Wait until this unattended call may run: alone, after the last one's rest, in turn (I-78).

    A rest happens inside whatever the caller holds, so it costs at most one call's length.
    """
    ticket = (0 if _ahead.get() else 1, next(state.arrivals))
    state.paced_queue.append(ticket)
    try:
        while not _paced_turn_open(state, ticket):
            rest_left = state.rest_until - time.monotonic()
            await asyncio.sleep(max(_POLL_SECONDS, rest_left))
    finally:
        state.paced_queue.remove(ticket)


def _earn_rest(state: AdmissionState, busy: float) -> None:
    duty = background_duty()
    rest = busy * (1.0 - duty) / duty
    state.rest_until = max(state.rest_until, time.monotonic() + rest)


@asynccontextmanager
async def background_call():
    """Hold a background call until the runtime has room for it."""
    state = _state()
    paced = _is_paced()
    while True:
        if paced:
            await _paced_turn(state)
        if admission_enabled():
            await _wait_for_slot(state, _awaited.get())
        # Held for an interactive call, this one may have been passed, or a rest earned meanwhile.
        if not paced or _rested_and_alone(state):
            break
    # Claim the slot before any await, or a waiter behind this one is admitted past the width.
    alone = not state.background_activity and not state.interactive_activity
    started = time.monotonic()
    entry = [started]
    state.background_activity.append(entry)
    try:
        # With nothing else in flight an unload strands no call (I-64).
        if alone:
            await trim_if_ballooned()
        yield entry
    finally:
        with contextlib.suppress(ValueError):
            state.background_activity.remove(entry)
        if paced:
            _earn_rest(state, time.monotonic() - started)


@asynccontextmanager
async def admit(model: str, *, background: bool):
    """The one gate `LLMService` applies. Cloud models pass straight through.

    Yields a `keepalive` callable. A streaming caller must invoke it as tokens
    arrive: that is what tells the gate the answer is still being delivered
    rather than abandoned.
    """
    if is_cloud_model(model):
        yield _noop
        return
    if background and not _part_of_question():
        async with background_call() as entry:

            def keepalive_background() -> None:
                entry[0] = time.monotonic()

            yield keepalive_background
        return
    async with interactive_call() as entry:

        def keepalive() -> None:
            entry[0] = time.monotonic()

        yield keepalive


def _part_of_question() -> bool:
    return _answering.get() and not _unattended.get()


def _gives_way(model: str) -> bool:
    waited_on = _awaited.get() or _part_of_question()
    return admission_enabled() and not waited_on and not is_cloud_model(model)


async def run_admitted[T](
    model: str, make_call: Callable[[], Awaitable[T]], *, background: bool
) -> T:
    """Run one whole (non-streaming) call through the gate.

    Background work nobody waits on gives way: its call is dropped when someone asks
    something, and made again once they are served, so the caller only sees it take longer.
    """
    if not (background and _gives_way(model)):
        async with admit(model, background=background):
            return await make_call()
    while True:
        async with background_call() as entry:
            call = asyncio.ensure_future(make_call())
            try:
                while not call.done() and not _asked_since(entry[0]):
                    await asyncio.wait({call}, timeout=_POLL_SECONDS)
                if call.done():
                    return call.result()
            finally:
                if not call.done():
                    call.cancel()
                    await asyncio.wait({call})
        logger.info("background LLM call to %s gave way to a question; will ask again", model)


def _asked_since(admitted: float) -> bool:
    # Not pressure alone: a call admitted by the starvation bound starts under it.
    state = _state()
    return state.last_interactive_start > admitted and _answer_live(state)


async def wait_while_answering() -> None:
    """Hold the start of a background job, model call or not, while someone is served."""
    if not admission_enabled() or not under_interactive_pressure():
        return
    state = _state()
    started = time.monotonic()
    state.background_waiting += 1
    try:
        while under_interactive_pressure():
            if time.monotonic() - started >= _MAX_DEFER_CEILING_SECONDS:
                break
            await asyncio.sleep(_POLL_SECONDS)
    finally:
        state.background_waiting -= 1


def _noop() -> None:
    """Keepalive for a call the gate does not track."""


class YieldedToInteractive(Exception):
    """A background call was abandoned so an interactive one could have the slot."""


async def run_yielding_to_interactive(coro, *, after_seconds: float):
    """Run a background coroutine, abandoning it if the user ends up waiting on it.

    Admission (`background_call`) decides whether to *start* a background call,
    and that is the whole story wherever a call is short. It is not the story on
    a host where one runs for a minute: a call admitted a second before the user
    asks anything is already in flight, and Ollama does not preempt (I-31), so
    the question queues behind it. Measured on an Intel i7-8850H: chat
    suggestions were generated at 11:51:20, a question arrived at 11:51:21, and
    48.5s of that question's 102s time-to-first-token was spent waiting for
    garnish to finish.

    Cancelling the client request is what frees the slot, and it genuinely does
    -- Ollama logs `srv stop: cancel task` and releases the slot immediately. A
    call cancelled at 12.0s here was followed by one served in 0.44s.

    Two states look alike from outside and must not be confused. A background
    call *waiting* in admission while a question runs is blocking nobody, and
    abandoning it would spend suggestion quality to buy latency nobody was
    losing -- on any host where a question outlasts the window, which is most of
    them. A call *in flight* when the question arrives is the one holding the
    slot. The discriminator is whether pressure was absent at some point while
    we ran: admission only admits when it is, so the timer arms only after that
    has been observed, and a call queued behind a question never arms at all.

    `after_seconds` is then continuous pressure *after arming*. A call that
    finishes inside the window can never be abandoned, which is what keeps this
    inert on hosts where background work is quick.

    Only for work that is cheap to lose and has a real fallback. Abandoning an
    enrichment call throws away minutes and leaves no equivalent second answer;
    abandoning suggestions costs one set of pills that templates then render.

    Raises:
        YieldedToInteractive: the call was abandoned; the caller must fall back.
    """
    task = asyncio.ensure_future(coro)
    armed = False
    pressure_since: float | None = None
    while True:
        done, _ = await asyncio.wait({task}, timeout=_POLL_SECONDS)
        if done:
            return task.result()
        if not under_interactive_pressure():
            # Admission admits only when this is true, so reaching here means the
            # call is running rather than queued behind someone's question.
            armed = True
            pressure_since = None
            continue
        if not armed:
            continue
        now = time.monotonic()
        if pressure_since is None:
            pressure_since = now
        elif now - pressure_since >= after_seconds:
            task.cancel()
            # The result is being discarded either way, and a provider error
            # raised by a call we just cancelled says nothing about the caller.
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task
            raise YieldedToInteractive
