"""The provider registry: one row per backend that answers through `extract`.

Stdlib-only at import time so `doctor` can list the rows on a checkout whose deps are
missing; each `build` imports its adapter lazily. Adding a provider = one row here
plus its adapter in `requirements.backends` plus tests.

Backends: two subscription CLIs (`codex`, `claude-code`), the local free one
(`ollama`, native /api/generate so the context window and thinking-off still apply), one generic
OpenAI-compatible `api` backend for every hosted vendor (OpenAI, OpenRouter, Gemini,
LM Studio, vLLM, ...). JEV has an API of its own (settings.OPENROUTER_NATIVE, triage.OpenRouterClient).

AUTO-DETECTION MUST NEVER SELECT A PAID BACKEND: there is no default backend (#252); the
operator names one in the web, and a pass with none fails.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

DEFAULT_OLLAMA_HOST = "http://localhost:11434"
DEFAULT_API_BASE_URL = "https://api.openai.com/v1"


@dataclass(frozen=True)
class Provider:
    name: str
    # (env, http, model, effort) -> extract callable
    build: Callable
    default_model: str | None
    paid: bool
    quota: bool = False       # has a subscription usage fetcher (usage._FETCHERS)
    efforts: tuple[str, ...] = ()       # the reasoning efforts it takes
    default_effort: str | None = None   # None: the CLI's own
    model_required: bool = False


def _ollama(env, http, model, effort):
    from .requirements import make_ollama_extract
    return make_ollama_extract(http=http, model=model,
                               ollama_host=env.get("OLLAMA_HOST", DEFAULT_OLLAMA_HOST))


def _codex(env, http, model, effort):
    from .requirements import make_codex_extract
    if effort is None:
        return make_codex_extract(model)
    return make_codex_extract(model, reasoning_effort=effort)


def _claude_code(env, http, model, effort):
    from .requirements import make_claude_code_extract
    return make_claude_code_extract(model, effort=effort)


def _api(env, http, model, effort):
    from .requirements import make_api_extract
    return make_api_extract(
        base_url=(env.get("PROVIDER_API_BASE_URL") or DEFAULT_API_BASE_URL).rstrip("/"),
        api_key=env.get("PROVIDER_API_KEY") or None, model=model, http=http)


PROVIDERS: dict[str, Provider] = {p.name: p for p in (
    Provider("ollama", _ollama, "qwen3.5:4b", paid=False),
    Provider("codex", _codex, "gpt-5.6-luna", paid=False, quota=True,
             efforts=("none", "low", "medium", "high", "xhigh", "max"), default_effort="medium"),
    Provider("claude-code", _claude_code, None, paid=False, quota=True,
             efforts=("low", "medium", "high", "xhigh", "max")),
    Provider("api", _api, None, paid=True, model_required=True),
)}


def make_extractor(backend: str, *, env, http=None, model=None, effort=None):
    """The `extract(prompt, schema) -> dict` callable for `backend`. `env` holds the base URL
    and key the adapter reads (settings.provider_env). An unset `model` is the backend's
    default (None lets the claude CLI pick)."""
    provider = PROVIDERS.get(backend)
    if provider is None:
        raise ValueError(
            f"unknown provider backend: {backend!r} (want one of {', '.join(PROVIDERS)})")
    model = model or provider.default_model
    if provider.model_required and not model:
        raise ValueError(f"provider backend {backend} needs a model")
    return provider.build(env, http, model, effort if provider.efforts else None)
