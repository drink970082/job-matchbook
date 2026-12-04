"""The provider registry: one row per backend, for both stages.

Stdlib-only at import time so `doctor` can list the rows on a checkout whose deps are
missing; each `build` imports its adapter lazily. Adding a provider = one row here
plus its adapter in `requirements.backends` plus tests.

Backends: two subscription CLIs (`codex`, `claude-code`), the local free default
(`ollama`, native /api/chat so `num_ctx` and thinking-off still apply), one generic
OpenAI-compatible `api` backend for every hosted vendor (OpenAI, OpenRouter, Gemini,
LM Studio, vLLM, ...), and `none` (deterministic gates only).

AUTO-DETECTION MUST NEVER SELECT A PAID BACKEND: there is no default backend (#252); the
operator names one in the web or on the command line, and a pass with none fails.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

DEFAULT_OLLAMA_HOST = "http://localhost:11434"
DEFAULT_API_BASE_URL = "https://api.openai.com/v1"

# Environment names the worker no longer reads -> what replaces each. The runtime settings
# left .env in #252 (stored in the web, else typed on the command line); the provider key
# and base URL were renamed in #316. `run.main` refuses to start while one is set, and
# `doctor` names it: ignoring it would run a stage on another provider, and a verdict is
# stored once. Nothing reads an old name as a fallback. Here rather than in settings.py so
# stdlib-only `doctor` can import it.
RETIRED_ENV = {
    "SCREEN_BACKEND": "--provider-backend or the web (Settings)",
    "SCREEN_MODEL": "--provider-model or the web (Settings)",
    "SCREEN_EFFORT": "--provider-effort or the web (Settings)",
    "SCREEN_LIMIT": "--requirements-call-cap or the web (Settings)",
    "SCREEN_WORKERS": "--requirements-workers or the web (Settings)",
    "OLLAMA_MODEL": "--model or the web (Settings)",
    "JEV_BACKEND": "--triage-backend or the web (Settings)",
    "SCREEN_API_KEY": "PROVIDER_API_KEY",
    "SCREEN_API_BASE_URL": "PROVIDER_API_BASE_URL",
}


def retired_env(*envs: dict) -> list[str]:
    """One line per retired name set (non-empty) in any of `envs`, naming its replacement."""
    names = sorted({k for env in envs for k in RETIRED_ENV if env.get(k)})
    return [f"{k} is no longer read: use {RETIRED_ENV[k]}" for k in names]


# Retired values -> what replaces them; `run.main` fails startup with this hint.
RETIRED = {"openai-api": "api", "claude-api": "api (e.g. via OpenRouter)"}


@dataclass(frozen=True)
class Provider:
    name: str
    # (env, http, model, effort, num_ctx) -> extract callable, or None for `none`
    build: Callable
    default_model: str | None
    paid: bool
    doctor_hint: str          # what the backend needs, shown by `doctor`
    quota: bool = False       # has a subscription usage fetcher (usage._FETCHERS)
    effort: bool = False      # honours --provider-effort
    model_required: bool = False


def _ollama(env, http, model, effort, num_ctx):
    from .requirements import make_ollama_extract
    return make_ollama_extract(http=http, model=model, num_ctx=num_ctx,
                               ollama_host=env.get("OLLAMA_HOST", DEFAULT_OLLAMA_HOST))


def _codex(env, http, model, effort, num_ctx):
    from .requirements import make_codex_extract
    if effort is None:
        return make_codex_extract(model)
    return make_codex_extract(model, reasoning_effort=effort)


def _claude_code(env, http, model, effort, num_ctx):
    from .requirements import make_claude_code_extract
    return make_claude_code_extract(model)


def _api(env, http, model, effort, num_ctx):
    from .requirements import make_api_extract
    return make_api_extract(
        base_url=(env.get("PROVIDER_API_BASE_URL") or DEFAULT_API_BASE_URL).rstrip("/"),
        api_key=env.get("PROVIDER_API_KEY") or None, model=model, http=http)


PROVIDERS: dict[str, Provider] = {p.name: p for p in (
    Provider("ollama", _ollama, "qwen3.5:4b", paid=False,
             doctor_hint="a running Ollama (OLLAMA_HOST)"),
    Provider("codex", _codex, "gpt-5.6-luna", paid=False, quota=True, effort=True,
             doctor_hint="the codex CLI, logged in (ChatGPT subscription)"),
    Provider("claude-code", _claude_code, None, paid=False, quota=True,
             doctor_hint="the claude CLI, logged in (Claude subscription)"),
    Provider("api", _api, None, paid=True, model_required=True,
             doctor_hint="a model, plus a base URL (default OpenAI) and a key (omit for "
                         "a keyless local server)"),
    Provider("none", lambda *_: None, None, paid=False,
             doctor_hint="nothing (deterministic gates only; LOW RECALL on sponsorship)"),
)}
