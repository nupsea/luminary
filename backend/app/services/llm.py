"""LiteLLM-backed LLM service — unified gateway for Ollama, OpenAI, Anthropic, Gemini.

All LLM completions in the codebase MUST go through this module so that telemetry
(OpenTelemetry spans) and Langfuse logging are applied uniformly. Direct calls to
litellm.acompletion in services/routers bypass observability.
"""

import asyncio
import logging
import re
import socket
import warnings
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from typing import Any

import litellm

from app.config import Settings, get_settings
from app.model_registry import context_window_for
from app.services.llm_admission import admit, run_admitted
from app.telemetry import trace_llm_call

logger = logging.getLogger(__name__)

litellm.suppress_debug_info = True
litellm.telemetry = False
# Drop provider-unsupported params instead of crashing: gpt-5 models reject
# temperature != 1 (and reasoning models reject others). Without this a chat
# routed to a gpt-5 model dies with UnsupportedParamsError -> blank screen.
# The model just falls back to its supported default for the dropped param.
litellm.drop_params = True
logging.getLogger("LiteLLM").setLevel(logging.WARNING)

# LiteLLM serializes the assembled streaming ModelResponse in its internal logging path; its
# `choices` field is typed for the streaming union (StreamingChoices) but holds the non-streaming
# Choices/Message at that point, so Pydantic v2 emits a cosmetic "serializer warnings" UserWarning
# on every streamed call. The JSON it produces is still correct -- silence just this one warning
# (matched by its distinctive message) rather than all UserWarnings.
warnings.filterwarnings(
    "ignore",
    message="Pydantic serializer warnings",
    category=UserWarning,
)

LLMServiceUnavailableError = litellm.ServiceUnavailableError
LLMAPIConnectionError = litellm.APIConnectionError
LLMNotFoundError = litellm.NotFoundError
LLMRateLimitError = litellm.RateLimitError
LLMAuthenticationError = litellm.AuthenticationError
LLMTimeoutError = litellm.Timeout

LLMUnavailableError: tuple[type[BaseException], ...] = (
    LLMServiceUnavailableError,
    LLMAPIConnectionError,
    LLMNotFoundError,
    LLMRateLimitError,
    LLMAuthenticationError,
    LLMTimeoutError,
    ConnectionRefusedError,
)

# The subset meaning "could not reach the provider" -- the offline case. Auth,
# rate-limit and not-found are deliberately excluded: they are configuration
# faults, and silently answering from a different model would hide them.
LLMUnreachableError: tuple[type[BaseException], ...] = (
    LLMServiceUnavailableError,
    LLMAPIConnectionError,
    LLMTimeoutError,
    ConnectionRefusedError,
)

# litellm maps a connection failure to InternalServerError ("OpenAIException -
# Connection error"), NOT APIConnectionError, so isinstance alone misses the very
# case this exists for. Walk the cause chain for the underlying socket/DNS error
# instead. InternalServerError from a genuine provider 500 has no such cause and
# is correctly left to propagate.
# Ollama reports a model it never pulled as 404 {"error":"model 'X' not found"},
# which litellm wraps as APIConnectionError -- by type, indistinguishable from
# the server being down. The message is the only signal.
_MODEL_NOT_FOUND_RE = re.compile(
    r"model\s+[\"']?([A-Za-z0-9._:/-]+?)[\"']?\s+not\s+found", re.IGNORECASE
)


def missing_model_from(exc: BaseException) -> str | None:
    """The model name a provider said it does not have, or None.

    Walks the cause chain: litellm re-wraps provider errors, so the text is
    often only on an inner exception.
    """
    seen: set[int] = set()
    cur: BaseException | None = exc
    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        match = _MODEL_NOT_FOUND_RE.search(str(cur))
        if match:
            return match.group(1)
        cur = cur.__cause__ or cur.__context__
    return None


# A refused cloud call is retried on the same model after the delay the provider states.
# Bounded by the cases that decide it: a per-minute window never asks for more than 60 s
# (Gemini's free tier said 12 s), and a daily quota is never waited for, whatever delay it
# names (it said 31 s with 20 requests a day used up, #514).
_MAX_REFUSAL_WAIT_S = 60.0
_REFUSAL_RETRIES = 2
# An overloaded provider names no delay; a short pause, not a backoff schedule.
_UNSTATED_WAIT_S = 5.0
_pause = asyncio.sleep  # a test's clock

# The structured field first: Gemini's prose rounds differently ("retry in 12.4s" beside 12s).
_RETRY_DELAY_RES = (
    re.compile(r"""retryDelay["']?\s*:\s*["']?(\d+(?:\.\d+)?)s"""),
    re.compile(r"(?:retry|try again) in (\d+(?:\.\d+)?)\s*s", re.IGNORECASE),
)
_DAILY_QUOTA_RE = re.compile(r"PerDay|per\s+day|daily", re.IGNORECASE)
_SPENT_QUOTA_RE = re.compile(r"insufficient_quota|billing|credit", re.IGNORECASE)
# The status inside a body, for a 429 a gateway wrapped in a 5xx envelope.
_BODY_429_RE = re.compile(r"RESOURCE_EXHAUSTED|[\"']code[\"']\s*:\s*429")
_OVERLOADED_RE = re.compile(r"overloaded|[\"']UNAVAILABLE[\"']|[\"']code[\"']\s*:\s*503")


@dataclass(frozen=True)
class Refusal:
    """A provider that answered and declined: "quota", "rate_limit" or "overloaded"."""

    kind: str
    retry_after: float | None


def _chain(exc: BaseException) -> list[BaseException]:
    seen: list[BaseException] = []
    cur: BaseException | None = exc
    while cur is not None and cur not in seen:
        seen.append(cur)
        cur = cur.__cause__ or cur.__context__
    return seen


def _stated_delay(exc: BaseException, text: str) -> float | None:
    headers = getattr(exc, "litellm_response_headers", None) or {}
    try:
        return float(headers.get("retry-after") or headers.get("Retry-After"))
    except (TypeError, ValueError, AttributeError):
        pass
    for pattern in _RETRY_DELAY_RES:
        if match := pattern.search(text):
            return float(match.group(1))
    return None


def provider_refusal(exc: BaseException) -> Refusal | None:
    """How a cloud provider declined the call, or None when it was not a refusal.

    By the body as well as the type: litellm raised ServiceUnavailableError for a
    quota refusal, and a gateway may wrap a 429 in a 5xx.
    """
    chain = _chain(exc)
    text = " ".join(str(e) for e in chain)
    if _any_is(chain, (LLMRateLimitError,)) or _BODY_429_RE.search(text):
        return _rate_refusal(text, _stated_delay(exc, text))
    if _any_is(chain, (socket.gaierror, ConnectionError)):
        return None
    if _any_is(chain, (LLMServiceUnavailableError,)) or _OVERLOADED_RE.search(text):
        return Refusal("overloaded", _stated_delay(exc, text))
    return None


def _any_is(chain: list[BaseException], types: tuple[type[BaseException], ...]) -> bool:
    return any(isinstance(e, types) for e in chain)


def _rate_refusal(text: str, delay: float | None) -> Refusal:
    if _DAILY_QUOTA_RE.search(text) or (delay is None and _SPENT_QUOTA_RE.search(text)):
        return Refusal("quota", None)
    return Refusal("rate_limit", delay)


def _refusal_wait(refusal: Refusal | None, attempt: int) -> float | None:
    """Seconds to wait before asking the same model again, or None to stop asking."""
    if refusal is None or refusal.kind == "quota" or attempt >= _REFUSAL_RETRIES:
        return None
    wait = refusal.retry_after if refusal.retry_after is not None else _UNSTATED_WAIT_S
    return wait if wait <= _MAX_REFUSAL_WAIT_S else None


def describe_llm_failure(exc: BaseException, model: str) -> str:
    """One sentence for the user on why a call to *model* failed."""
    refusal = provider_refusal(exc)
    if refusal is not None:
        return {
            "quota": f"{model} refused the calls: its quota is used up",
            "rate_limit": f"{model} refused the calls: too many requests (rate limit)",
            "overloaded": f"{model} refused the calls: the provider is overloaded",
        }[refusal.kind]
    if _is_offline_error(exc):
        return f"{model} could not be reached"
    return f"{model} failed ({type(exc).__name__})"


def _local_inference_supported() -> bool:
    try:
        from app.host_support import local_inference_support  # noqa: PLC0415

        return local_inference_support().supported
    except Exception:
        logger.debug("local inference support check failed", exc_info=True)
        return True


def _local_model(settings: Settings) -> str:
    """The on-device model to fall back to when a cloud call cannot be made.

    Reads the model chosen in Settings, not the configured default, so going
    offline does not silently change models underneath the user.
    """
    try:
        from app.services.settings_service import get_local_chat_model  # noqa: PLC0415

        chosen = get_local_chat_model()
    except Exception:
        from app.model_registry import default_chat_model  # noqa: PLC0415

        chosen = default_chat_model()
    return chosen if chosen.startswith("ollama/") else f"ollama/{chosen}"


def _is_offline_error(exc: BaseException) -> bool:
    if isinstance(exc, LLMUnreachableError):
        return True
    seen: set[int] = set()
    cur: BaseException | None = exc
    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        if isinstance(cur, LLMUnreachableError):
            return True
        if isinstance(cur, (socket.gaierror, ConnectionError)):
            return True
        if isinstance(cur, OSError) and "Connect" in type(cur).__name__:
            return True
        cur = cur.__cause__ or cur.__context__
    return False


# Langfuse — optional LLM call observability

_langfuse = None  # type: ignore[var-annotated]


def _init_langfuse():
    """Initialize Langfuse client if keys are configured; else return None."""
    settings = get_settings()
    if settings.LANGFUSE_PUBLIC_KEY and settings.LANGFUSE_SECRET_KEY:
        try:
            from langfuse import Langfuse  # noqa: PLC0415

            return Langfuse(
                public_key=settings.LANGFUSE_PUBLIC_KEY,
                secret_key=settings.LANGFUSE_SECRET_KEY,
            )
        except Exception:
            logger.warning("Failed to initialize Langfuse client; tracing disabled")
    return None


def get_langfuse():
    """Return singleton Langfuse client (None if not configured)."""
    global _langfuse  # noqa: PLW0603
    if _langfuse is None:
        _langfuse = _init_langfuse()
    return _langfuse


def _log_to_langfuse(
    model: str,
    prompt: str,
    completion: str,
    prompt_tokens: int,
    completion_tokens: int,
) -> None:
    """Log a completed LLM generation to Langfuse (no-op when not configured)."""
    client = get_langfuse()
    if client is None:
        return
    try:
        gen = client.start_generation(
            name="llm.generate",
            model=model,
            input=prompt[:2000],
            output=completion,
            usage={"input": prompt_tokens, "output": completion_tokens},
        )
        gen.end()
    except Exception:
        logger.debug("Langfuse generation log failed", exc_info=True)


class LLMService:
    """Single call-site for all LLM completions.

    Usage::
        service = get_llm_service()
        text = await service.generate("Summarise this", system="Be brief")
        # streaming:
        gen = await service.generate("Explain X", stream=True)
        async for token in gen:
            print(token, end="", flush=True)
    """

    def _build_kwargs(
        self,
        model: str,
        messages: list[dict],
        settings: Settings,
        *,
        override_key: str | None = None,
        timeout: float | None = None,
        num_ctx: int | None = None,
    ) -> dict:
        kwargs: dict = {"model": model, "messages": messages}
        if timeout is not None:
            kwargs["request_timeout"] = timeout
            kwargs["timeout"] = timeout
        if override_key is not None:
            kwargs["api_key"] = override_key
        elif model.startswith("ollama/"):
            kwargs["api_base"] = settings.OLLAMA_URL
            # Keep the model resident across requests and set the context window
            # explicitly (Ollama defaults to 2048 and silently truncates beyond it).
            # num_ctx is a per-model property here, not a per-call one: overriding
            # it forces Ollama to unload and reload the runner, so leave it unset
            # unless a call genuinely needs a different model instance. The value
            # comes from the model's registry profile (I-27), which is what makes
            # it impossible for two call sites to disagree about it.
            # keep_alive is deliberately NOT sent here. LiteLLM's ollama_chat
            # transformation lifts it to the top level, but the `ollama/`
            # completion path -- the one every local call takes -- drops every
            # unrecognised kwarg into `options`, where keep_alive is not an
            # option. Ollama answers `invalid option provided option=keep_alive`
            # and ignores it, so this never controlled residency; it only
            # emitted a warning on every request. Residency is a property of the
            # server, set with OLLAMA_KEEP_ALIVE on the Ollama process itself.
            kwargs["num_ctx"] = num_ctx or context_window_for(model)
            # Thinking-capable models (qwen3+) auto-enable reasoning, which
            # streams as reasoning_content (never surfaced) and burns the
            # num_ctx generation budget BEFORE any answer tokens -- on real QA
            # prompts the window dies mid-think and the answer arrives empty.
            # Luminary's prompts are all direct-answer shaped, so thinking is
            # disabled globally for local models.
            kwargs["think"] = False
        elif model.startswith(("openai/", "anthropic/", "gemini/")):
            # A pinned model (an explicit per-request override, e.g. from the
            # chat header's model selector) reaches here with override_key=None,
            # so it must resolve its key the same way routed calls do -- DB/
            # keychain first, env fallback -- or a key added only through
            # Settings (the only path a packaged desktop app's user has) works
            # for "Auto" chat and silently fails for every explicit choice.
            from app.services.settings_service import resolve_provider_api_key  # noqa: PLC0415

            provider = model.split("/", 1)[0]
            kwargs["api_key"] = resolve_provider_api_key(provider)
        return kwargs

    def _offline_fallback_kwargs(
        self,
        requested_model: str | None,
        effective_model: str,
        kwargs: dict,
        settings: Settings,
        *,
        num_ctx: int | None = None,
    ) -> dict | None:
        """Rebuild kwargs against the local model, or None when not applicable.

        Keeps the app usable with no internet: a cloud call that cannot reach its
        provider is retried on Ollama. Only for calls whose model came from
        routing -- an explicitly pinned model is honoured or allowed to fail, so
        evals and per-request overrides stay reproducible rather than silently
        answering from a different model.
        """
        if requested_model is not None:
            return None
        if effective_model.startswith("ollama/"):
            return None
        # A CPU-only server has no local model: the retry only turned a provider's
        # refusal into "cannot connect to 127.0.0.1:11434" (#514).
        if not _local_inference_supported():
            return None

        local_model = _local_model(settings)

        retry = self._build_kwargs(
            local_model,
            kwargs["messages"],
            settings,
            override_key=None,
            timeout=kwargs.get("timeout"),
            num_ctx=num_ctx,
        )
        for key in ("temperature", "max_tokens", "response_format", "stream"):
            if key in kwargs:
                retry[key] = kwargs[key]
        return retry

    async def _reroute_if_offline(
        self, requested_model: str | None, effective_model: str, settings: Settings
    ) -> tuple[str, str | None, bool]:
        """Swap a routed cloud model for the local one when the provider is
        unreachable, before any call is attempted.

        Returns (model, override_key, rerouted). Skipped for pinned models so
        evals and overrides stay reproducible. Doing this up front avoids the
        SDK's multi-retry stall on a dead connection.
        """
        from app.services.connectivity import is_cloud_model, provider_reachable  # noqa: PLC0415

        if requested_model is not None or not is_cloud_model(effective_model):
            return effective_model, None, False
        if await asyncio.to_thread(provider_reachable, effective_model):
            return effective_model, None, False
        if not _local_inference_supported():
            return effective_model, None, False

        local_model = _local_model(settings)
        logger.warning(
            "%s provider unreachable; routing to local model %s",
            effective_model,
            local_model,
        )
        return local_model, None, True

    def _resolve_model(self, model: str | None, *, background: bool) -> tuple[str, str | None]:
        if model is not None:
            return self._refuse_unsupported_local(model), None
        try:
            from app.services.settings_service import (  # noqa: PLC0415
                get_effective_routing,
            )

            resolved, key = get_effective_routing(background=background)
        except ValueError:
            raise
        except Exception:
            from app.model_registry import default_chat_model  # noqa: PLC0415

            resolved, key = default_chat_model(), None
        return self._refuse_unsupported_local(resolved), key

    @staticmethod
    def _refuse_unsupported_local(model: str) -> str:
        """Refuse a call that would run locally on a host that cannot do it well.

        Here rather than in `get_effective_routing`, which *describes* a route as
        often as it picks one -- role resolution and the environment report both
        call it without issuing anything, and raising there failed a test that
        merely asked what an 8GB host would resolve to.

        Keyed on the model that will actually run, so a locally pinned override is
        refused on the same terms as the default. A cloud model is never refused:
        a key makes the host irrelevant to the answer, and that is the way out
        this error names (I-16).
        """
        from app.services.connectivity import is_cloud_model  # noqa: PLC0415

        if is_cloud_model(model):
            return model

        from app.host_support import local_inference_support  # noqa: PLC0415

        verdict = local_inference_support()
        if verdict.supported:
            return model

        from app.exceptions import LocalInferenceRefused  # noqa: PLC0415

        raise LocalInferenceRefused(
            verdict.message or "This system cannot run local models.",
            host=verdict.detail,
            reason=verdict.reason,
        )

    async def complete(
        self,
        messages: list[dict],
        *,
        model: str | None = None,
        background: bool = False,
        temperature: float | None = None,
        timeout: float | None = None,
        max_tokens: int | None = None,
        response_format: dict | None = None,
        api_base: str | None = None,
        extra: dict[str, Any] | None = None,
        num_ctx: int | None = None,
    ) -> str:
        """Run a non-streaming completion against the given message list.

        Caller controls message shape (multi-turn, system+user, multimodal vision).
        Telemetry span and Langfuse logging are applied uniformly.
        """
        from app.services.connectivity import is_cloud_model  # noqa: PLC0415

        settings = get_settings()
        effective_model, override_key = self._resolve_model(model, background=background)
        effective_model, override_key, _ = await self._reroute_if_offline(
            model, effective_model, settings
        )

        kwargs = self._build_kwargs(
            effective_model,
            messages,
            settings,
            override_key=override_key,
            timeout=timeout,
            num_ctx=num_ctx,
        )
        if temperature is not None:
            kwargs["temperature"] = temperature
        if max_tokens is not None:
            kwargs["max_tokens"] = max_tokens
        if response_format is not None:
            kwargs["response_format"] = response_format
        if api_base is not None:
            kwargs["api_base"] = api_base
        if extra:
            kwargs.update(extra)

        with trace_llm_call("complete", model=effective_model) as span:
            attempt = 0
            while True:
                try:
                    response = await run_admitted(
                        effective_model,
                        lambda: litellm.acompletion(**kwargs),
                        background=background,
                    )
                    break
                except Exception as exc:
                    refusal = provider_refusal(exc) if is_cloud_model(effective_model) else None
                    wait = _refusal_wait(refusal, attempt)
                    if refusal is not None and wait is not None:
                        attempt += 1
                        logger.warning(
                            "%s refused the call (%s); asking again in %.0fs (%d/%d)",
                            effective_model,
                            refusal.kind,
                            wait,
                            attempt,
                            _REFUSAL_RETRIES,
                        )
                        await _pause(wait)
                        continue
                    response, effective_model = await self._fall_back(
                        exc, refusal, model, effective_model, kwargs, settings, num_ctx, background
                    )
                    span.set_attribute("llm.offline_fallback", True)
                    break
            content = response.choices[0].message.content or ""
            usage = getattr(response, "usage", None)
            prompt_tokens = 0
            completion_tokens = 0
            if usage:
                prompt_tokens = getattr(usage, "prompt_tokens", 0)
                completion_tokens = getattr(usage, "completion_tokens", 0)
                span.set_attribute("llm.prompt_tokens", prompt_tokens)
                span.set_attribute("llm.completion_tokens", completion_tokens)
        prompt_text = _messages_to_text(messages)
        _log_to_langfuse(effective_model, prompt_text, content, prompt_tokens, completion_tokens)
        return content

    async def _fall_back(
        self,
        exc: Exception,
        refusal: Refusal | None,
        requested_model: str | None,
        effective_model: str,
        kwargs: dict,
        settings: Settings,
        num_ctx: int | None,
        background: bool,
    ) -> tuple[Any, str]:
        """The local model's response to a call the cloud could not serve, else *exc*."""
        offline = _is_offline_error(exc) and (refusal is None or refusal.kind == "overloaded")
        retry = (
            self._offline_fallback_kwargs(
                requested_model, effective_model, kwargs, settings, num_ctx=num_ctx
            )
            if offline
            else None
        )
        if retry is None:
            if refusal is not None:
                logger.warning("%s refused the call (%s)", effective_model, refusal.kind)
            await _note_document_failure(exc, effective_model)
            raise exc
        logger.warning(
            "%s %s (%s); retrying on local model %s",
            effective_model,
            "is overloaded" if refusal is not None else "unreachable",
            type(exc).__name__,
            retry["model"],
        )
        response = None
        try:
            response = await run_admitted(
                retry["model"], lambda: litellm.acompletion(**retry), background=background
            )
        except Exception:
            logger.warning("local model %s failed too", retry["model"], exc_info=True)
        if response is None:
            # The provider's reason, not the fallback's, is what the user can act on.
            await _note_document_failure(exc, effective_model)
            raise exc
        return response, retry["model"]

    async def stream_messages(
        self,
        messages: list[dict],
        *,
        model: str | None = None,
        background: bool = False,
        temperature: float | None = None,
        timeout: float | None = None,
        max_tokens: int | None = None,
        num_ctx: int | None = None,
    ) -> "TokenStream":
        """Stream content deltas for the given message list."""
        settings = get_settings()
        effective_model, override_key = self._resolve_model(model, background=background)
        effective_model, override_key, _ = await self._reroute_if_offline(
            model, effective_model, settings
        )
        kwargs = self._build_kwargs(
            effective_model,
            messages,
            settings,
            override_key=override_key,
            timeout=timeout,
            num_ctx=num_ctx,
        )
        if temperature is not None:
            kwargs["temperature"] = temperature
        if max_tokens is not None:
            kwargs["max_tokens"] = max_tokens
        fallback = self._offline_fallback_kwargs(
            model, effective_model, kwargs, settings, num_ctx=num_ctx
        )
        return TokenStream(self, kwargs, fallback, background=background)

    async def generate(
        self,
        prompt: str,
        system: str = "",
        model: str | None = None,
        stream: bool = False,
        timeout: float | None = None,
        background: bool = False,
        response_format: dict | None = None,
        num_ctx: int | None = None,
        temperature: float | None = None,
        max_tokens: int | None = None,
    ) -> "str | TokenStream":
        messages: list[dict] = []
        if system:
            messages.append({"role": "system", "content": system})
        messages.append({"role": "user", "content": prompt})
        if stream:
            return await self.stream_messages(
                messages,
                model=model,
                background=background,
                timeout=timeout,
                max_tokens=max_tokens,
                num_ctx=num_ctx,
                temperature=temperature,
            )
        return await self.complete(
            messages,
            model=model,
            background=background,
            timeout=timeout,
            max_tokens=max_tokens,
            response_format=response_format,
            num_ctx=num_ctx,
            temperature=temperature,
        )

    async def _token_stream(
        self,
        kwargs: dict,
        fallback_kwargs: dict | None = None,
        *,
        background: bool = False,
        served: "TokenStream | None" = None,
    ) -> AsyncGenerator[str]:
        """Stream deltas, holding the admission gate while tokens are flowing.

        A stream is not finished when its first token arrives -- the user is
        still being served. But the gate must not depend on this generator being
        closed either: a consumer that breaks out of the loop may never close
        it. So each token refreshes the gate's activity clock, and an abandoned
        stream stops applying pressure shortly after its last token.
        """
        async with admit(str(kwargs.get("model", "")), background=background) as keepalive:
            try:
                response = await litellm.acompletion(stream=True, **kwargs)
            except Exception as exc:
                refusal = provider_refusal(exc)
                if (
                    fallback_kwargs is None
                    or not _is_offline_error(exc)
                    or (refusal is not None and refusal.kind != "overloaded")
                ):
                    raise
                logger.warning(
                    "%s unreachable while streaming (%s); retrying on local model %s",
                    kwargs.get("model"),
                    type(exc).__name__,
                    fallback_kwargs["model"],
                )
                fallback_kwargs.pop("stream", None)
                response = await litellm.acompletion(stream=True, **fallback_kwargs)
                if served is not None:
                    served.model = str(fallback_kwargs["model"])
            try:
                async for chunk in response:
                    delta = chunk.choices[0].delta.content
                    if delta:
                        # Tells the gate the answer is still being delivered. Without
                        # it, pressure is held by this generator's lifetime, and a
                        # consumer that stops reading may never close it -- which
                        # left the gate stuck and suspended every background call.
                        keepalive()
                        yield delta
            finally:
                # Releases the HTTP stream, which is what stops the server generating
                # when a consumer ends the answer early.
                close = getattr(response, "aclose", None)
                if close is not None:
                    await close()


class TokenStream:
    """The deltas of one streamed call, and the model that actually served them.

    Read `model` after consuming the stream: a routed cloud answer that fell back
    to the local model must not be reported as cloud (the privacy receipt).
    """

    def __init__(
        self, service: "LLMService", kwargs: dict, fallback: dict | None, *, background: bool
    ) -> None:
        self.model = str(kwargs.get("model", ""))
        self._gen = service._token_stream(kwargs, fallback, background=background, served=self)

    def __aiter__(self) -> AsyncGenerator[str]:
        return self._gen

    async def aclose(self) -> None:
        await self._gen.aclose()


async def _note_document_failure(exc: BaseException, model: str) -> None:
    from app.services.enrichment_outcome import record_failure  # noqa: PLC0415

    await record_failure(describe_llm_failure(exc, model))


def _messages_to_text(messages: list[dict]) -> str:
    parts: list[str] = []
    for m in messages:
        content = m.get("content", "")
        if isinstance(content, str):
            parts.append(content)
        elif isinstance(content, list):
            for block in content:
                if isinstance(block, dict) and block.get("type") == "text":
                    parts.append(str(block.get("text", "")))
    return "\n".join(parts)


_llm_service: LLMService | None = None


def get_llm_service() -> LLMService:
    global _llm_service
    if _llm_service is None:
        _llm_service = LLMService()
    return _llm_service
