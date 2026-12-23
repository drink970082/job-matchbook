"""The runtime settings a pass runs under (#252): the `runtime_settings` row, else the
default. There is no other layer: no flag, no environment variable and no file.

Pure: `run.py` reads the row and the `runtime_secrets` rows and calls `resolve` at the
start of every pass, so a change in the web needs no restart. There is ONE provider: every
model call of a pass goes to it. Nothing is assumed for a missing provider or cap: with no
provider stored the pass fails (`SettingsInvalid` -> `settings_invalid`), and an unset cap is no
cap. Before the profile is confirmed no model is called, so the caller does not require a
provider (`provider_required=False`), but what the row stores is checked as the web checks a save.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

from .config import DEFAULT_SCHEDULE_HOURS, Feed
from .providers import DEFAULT_API_BASE_URL, DEFAULT_OLLAMA_HOST, PROVIDERS

EFFORT_VALUES = ("none", "low", "medium", "high", "xhigh", "max")
DEFAULT_EFFORT = "medium"
OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"
# JEV over its native API; every other provider answers the same questions through `extract`.
OPENROUTER_NATIVE = "openrouter-native"
# The name each provider's adapter reads its key under in `provider_env`'s dict.
_ENV_KEY = {"api": "PROVIDER_API_KEY", OPENROUTER_NATIVE: "OPENROUTER_API_KEY"}


class SettingsInvalid(ValueError):
    """A setting, or a combination of them, the pass cannot run with. `setting` names it."""

    def __init__(self, setting: str, message: str):
        super().__init__(f"{setting}: {message}")
        self.setting = setting


@dataclass(frozen=True)
class ModelProvider:
    backend: str
    model: str | None
    effort: str | None
    base_url: str | None


@dataclass(frozen=True)
class Settings:
    provider: ModelProvider | None
    triage_limit: int | None
    triage_spend_cap_usd: Decimal | None
    feeds: tuple
    browser_sources: bool
    pass_interval_hours: int

    @property
    def uncapped(self) -> tuple:
        """The cap left unset on a metered provider (`api`, `openrouter-native`): an unset cap is
        no cap, so the pass names it."""
        if self.provider is None:
            return ()
        if self.provider.backend == OPENROUTER_NATIVE:
            return ("triage_spend_cap_usd",) if self.triage_spend_cap_usd is None else ()
        metered = PROVIDERS[self.provider.backend].paid
        return ("triage_limit",) if metered and self.triage_limit is None else ()


def secret_name(backend: str, base_url: str | None) -> str | None:
    """The `runtime_secrets` row a provider's key lives in, or None for a provider with
    no key. A provider is its key row: `openrouter-native` and an `api` provider at
    OpenRouter's base URL are one provider sharing one key."""
    if backend == OPENROUTER_NATIVE:
        return "openrouter"
    if backend == "api":
        return "openrouter" if _norm(base_url) == OPENROUTER_BASE_URL else "api"
    return None


def stored_key(provider: ModelProvider, secrets: dict) -> dict | None:
    """The `runtime_secrets` row the provider sends as its key, or None. A key is used only
    for the base URL it was stored with, so it never reaches another server."""
    row = secrets.get(secret_name(provider.backend, provider.base_url))
    return row if row and _norm(row["base_url"]) == _norm(provider.base_url) else None


def provider_env(provider: ModelProvider, secrets: dict) -> dict:
    """The names the provider's adapter reads: its base URL and its stored key. Built from the
    settings alone, so no environment or `.env` value can reach a provider."""
    out = {}
    if provider.backend == "ollama":
        out["OLLAMA_HOST"] = provider.base_url
    elif provider.backend == "api":
        out["PROVIDER_API_BASE_URL"] = provider.base_url
    key = stored_key(provider, secrets)
    if key:
        out[_ENV_KEY[provider.backend]] = key["value"]
    return out


def resolve(row: dict | None, *, provider_required: bool = True) -> Settings:
    """The settings for one pass. With `provider_required` false a row with no provider
    resolves it to None; every stored value is still checked."""
    row = row or {}
    provider = _provider(row)
    if provider is None and provider_required:
        raise SettingsInvalid("provider", "no AI provider is set in Settings, AI provider")

    limit = row.get("triage_limit")
    spend = _decimal(row.get("triage_spend_cap_usd"))
    interval = row.get("pass_interval_hours")
    interval = DEFAULT_SCHEDULE_HOURS if interval is None else interval
    # A float such as 1.5 divides 24 but is no whole number of clock hours (pass_due).
    if not isinstance(interval, int) or isinstance(interval, bool) \
            or interval < 1 or 24 % interval:
        raise SettingsInvalid("pass_interval_hours",
                              f"must be a whole number of hours that divides 24 (got {interval})")
    if limit is not None and limit <= 0:
        raise SettingsInvalid("triage_limit", f"must be a positive number (got {limit}); "
                                              "leave a cap empty for no cap")
    if spend is not None:
        if provider is None or provider.backend != OPENROUTER_NATIVE:
            raise SettingsInvalid("triage_spend_cap_usd",
                                  "applies only to openrouter-native (no other provider reports "
                                  "a cost); cap it with the triage limit")
        if not (spend.is_finite() and spend > 0):
            raise SettingsInvalid("triage_spend_cap_usd",
                                  f"must be a positive number (got {spend})")
    return Settings(provider=provider, triage_limit=limit, triage_spend_cap_usd=spend,
                    feeds=_feeds(row), browser_sources=bool(row.get("browser_sources")),
                    pass_interval_hours=interval)


def _provider(row: dict) -> ModelProvider | None:
    """The stored provider, or None when its backend is not set."""
    backend = row.get("provider_backend")
    if backend is None:
        return None
    if backend == OPENROUTER_NATIVE:
        return ModelProvider(OPENROUTER_NATIVE, None, None, OPENROUTER_BASE_URL)
    provider = PROVIDERS.get(backend)
    if provider is None:
        raise SettingsInvalid("provider.backend", f"unknown backend {backend!r} (want one of "
                              f"{', '.join((*PROVIDERS, OPENROUTER_NATIVE))})")
    model = row.get("provider_model") or provider.default_model
    if provider.model_required and not model:
        raise SettingsInvalid("provider.model", f"backend {backend} needs a model")
    effort = row.get("provider_effort")
    if effort is not None and effort not in EFFORT_VALUES:
        raise SettingsInvalid("provider.effort", f"must be one of {', '.join(EFFORT_VALUES)}")
    effort = (effort or DEFAULT_EFFORT) if provider.effort else None
    default_base = {"api": DEFAULT_API_BASE_URL, "ollama": DEFAULT_OLLAMA_HOST}.get(backend)
    base_url = _norm(row.get("provider_base_url") or default_base) if default_base else None
    return ModelProvider(backend, model, effort, base_url)


def _feeds(row) -> tuple:
    """The discovery feeds: the row's Simplify switch and categories; none when unset."""
    enabled, cats = _bool(row.get("feeds_enabled")), row.get("feed_categories")
    if enabled is None and cats is None:
        return ()
    if cats is not None:
        try:
            cats = json.loads(cats)
        except ValueError:
            cats = None
        if not (isinstance(cats, list) and all(isinstance(c, str) for c in cats)):
            raise SettingsInvalid("feed_categories", "must be a JSON array of strings")
    base = Feed("simplify")
    return (Feed("simplify", enabled=bool(enabled),
                 categories=list(base.categories if cats is None else cats)),)


def _norm(url: str | None) -> str | None:
    return url.rstrip("/") if url else url


def _bool(value):
    return None if value is None else bool(value)


def _decimal(value):
    if value is None:
        return None
    try:
        return Decimal(str(value))
    except InvalidOperation:
        raise SettingsInvalid("triage_spend_cap_usd", f"not a number: {value!r}") from None
