"""The runtime settings a pass runs under (#252): the `runtime_settings` row, else the
default. There is no other layer: no flag, no environment variable and no file.

Pure: `run.py` reads the row and the `runtime_secrets` rows and calls `resolve` at the
start of every pass, so a change in the web needs no restart. A stage provider resolves as
one unit: a slot whose backend is stored comes whole from its own columns (an unset model is
that backend's default, never another slot's), so a model never pairs with another slot's
backend. Nothing is assumed for a missing provider or cap: a stage that runs with neither its
own provider nor the default one stored fails the pass (`SettingsInvalid` ->
`settings_invalid`), and an unset cap is no cap. Before the profile is confirmed no stage runs,
so the caller does not require a provider (`provider_required=False`): the row may then have no
provider at all, but what it stores is checked as the web checks a save.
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
# The triage stage's own hosted provider (JEV's native API); every other triage
# provider is a requirements-stage provider answering the packs (`extract`).
OPENROUTER_NATIVE = "openrouter-native"
# The name each provider's adapter reads its key under in `stage_env`'s dict.
_ENV_KEY = {"api": "PROVIDER_API_KEY", OPENROUTER_NATIVE: "OPENROUTER_API_KEY"}


class SettingsInvalid(ValueError):
    """A setting, or a combination of them, the pass cannot run with. `setting` names it."""

    def __init__(self, setting: str, message: str):
        super().__init__(f"{setting}: {message}")
        self.setting = setting


@dataclass(frozen=True)
class StageProvider:
    backend: str
    model: str | None
    effort: str | None
    base_url: str | None


@dataclass(frozen=True)
class Settings:
    requirements: StageProvider | None
    triage: StageProvider | None
    requirements_call_cap: int | None
    requirements_workers: int
    triage_limit: int | None
    triage_spend_cap_usd: Decimal | None
    feeds: tuple
    browser_sources: bool
    pass_interval_hours: int

    @property
    def uncapped(self) -> tuple:
        """The caps left unset on a stage this pass runs on a metered provider (`api`,
        `openrouter-native`): an unset cap is no cap, so the pass names each one."""
        out = []
        if self.requirements and _metered(self.requirements) \
                and self.requirements_call_cap is None:
            out.append("requirements_call_cap")
        if self.triage and self.triage.backend == OPENROUTER_NATIVE:
            if self.triage_spend_cap_usd is None:
                out.append("triage_spend_cap_usd")
        elif self.triage and _metered(self.triage) and self.triage_limit is None:
            out.append("triage_limit")
        return tuple(out)


def secret_name(backend: str, base_url: str | None) -> str | None:
    """The `runtime_secrets` row a provider's key lives in, or None for a provider with
    no key. A provider is its key row: `openrouter-native` and an `api` provider at
    OpenRouter's base URL are one provider sharing one key."""
    if backend == OPENROUTER_NATIVE:
        return "openrouter"
    if backend == "api":
        return "openrouter" if _norm(base_url) == OPENROUTER_BASE_URL else "api"
    return None


def stored_key(stage: StageProvider, secrets: dict) -> dict | None:
    """The `runtime_secrets` row this stage sends as its key, or None. A key is used only
    for the base URL it was stored with, so it never reaches another server."""
    row = secrets.get(secret_name(stage.backend, stage.base_url))
    return row if row and _norm(row["base_url"]) == _norm(stage.base_url) else None


def stage_env(stage: StageProvider, secrets: dict) -> dict:
    """The names a stage's adapter reads: its base URL and its stored key. Built from the
    settings alone, so no environment or `.env` value can reach a provider."""
    out = {}
    if stage.backend == "ollama":
        out["OLLAMA_HOST"] = stage.base_url
    elif stage.backend == "api":
        out["PROVIDER_API_BASE_URL"] = stage.base_url
    key = stored_key(stage, secrets)
    if key:
        out[_ENV_KEY[stage.backend]] = key["value"]
    return out


def resolve(row: dict | None, *, requirements: bool, triage: bool,
            provider_required: bool = True) -> Settings:
    """The settings for one pass. `requirements`/`triage` say which stages run: a provider
    is required, and its combination checked, only for a stage that runs. With
    `provider_required` false a row with no provider at all resolves both stages to None;
    every stored value is still checked, and so is what the web refuses to save: a stage's
    own provider with no default provider, and a spend cap with triage not on
    `openrouter-native`."""
    row = row or {}
    default = _provider(row, "provider")
    req = _provider(row, "requirements_provider") or default
    if requirements and req is None and provider_required:
        raise SettingsInvalid("provider", "no default provider is set in Settings, AI provider")
    tri = _provider(row, "triage_provider") or default
    if not provider_required and default is None and (req is not None or tri is not None):
        raise SettingsInvalid("provider", "a stage has a provider of its own, but no default "
                                          "provider is set in Settings, AI provider")

    cap = row.get("requirements_call_cap")
    workers = row.get("requirements_workers")
    workers = 1 if workers is None else workers
    limit = row.get("triage_limit")
    spend = _decimal(row.get("triage_spend_cap_usd"))
    interval = row.get("pass_interval_hours")
    interval = DEFAULT_SCHEDULE_HOURS if interval is None else interval

    for name, value in (("requirements_call_cap", cap), ("requirements_workers", workers)):
        if value is not None and value <= 0:
            raise SettingsInvalid(name, f"must be a positive number (got {value}); "
                                        "leave a cap empty for no cap")
    # A float such as 1.5 divides 24 but is no whole number of clock hours (pass_due).
    if not isinstance(interval, int) or isinstance(interval, bool) \
            or interval < 1 or 24 % interval:
        raise SettingsInvalid("pass_interval_hours",
                              f"must be a whole number of hours that divides 24 (got {interval})")

    if triage:
        if tri is None and provider_required:
            raise SettingsInvalid("provider", "no default provider is set for the triage stage")
        if limit is not None and limit <= 0:
            raise SettingsInvalid("triage_limit", f"must be a positive number (got {limit})")
        if spend is not None:
            if tri is None or tri.backend != OPENROUTER_NATIVE:
                raise SettingsInvalid("triage_spend_cap_usd",
                                      "applies only to openrouter-native (extract reports "
                                      "no cost); cap it with the triage limit")
            if not (spend.is_finite() and spend > 0):
                raise SettingsInvalid("triage_spend_cap_usd",
                                      f"must be a positive number (got {spend})")

    return Settings(requirements=req if requirements else None,
                    triage=tri if triage else None,
                    requirements_call_cap=cap, requirements_workers=workers,
                    triage_limit=limit, triage_spend_cap_usd=spend, feeds=_feeds(row),
                    browser_sources=bool(row.get("browser_sources")),
                    pass_interval_hours=interval)


def _provider(row: dict, slot: str) -> StageProvider | None:
    """The provider stored in one slot (`provider`, `requirements_provider`,
    `triage_provider`), or None when its backend is not set."""
    prefix = slot.removesuffix("_provider")
    backend = row.get(f"{prefix}_backend")
    if backend is None:
        return None
    if slot == "triage_provider" and backend == OPENROUTER_NATIVE:
        return StageProvider(OPENROUTER_NATIVE, None, None, OPENROUTER_BASE_URL)
    if backend == "none":
        # No model call at all: for tests, which pass it as a resolved Settings. The web
        # refuses to save it, under the same names.
        raise SettingsInvalid(slot if slot == "triage_provider" else f"{slot}.backend",
                              "none is not a provider a pass can run on")
    provider = PROVIDERS.get(backend)
    if provider is None:
        raise SettingsInvalid(f"{slot}.backend", f"unknown backend {backend!r} (want one of "
                              f"{', '.join(p for p in PROVIDERS if p != 'none')})")
    model = row.get(f"{prefix}_model") or provider.default_model
    if provider.model_required and not model:
        raise SettingsInvalid(f"{slot}.model", f"backend {backend} needs a model")
    effort = row.get(f"{prefix}_effort")
    if effort is not None and effort not in EFFORT_VALUES:
        raise SettingsInvalid(f"{slot}.effort", f"must be one of {', '.join(EFFORT_VALUES)}")
    effort = (effort or DEFAULT_EFFORT) if provider.effort else None
    default_base = {"api": DEFAULT_API_BASE_URL, "ollama": DEFAULT_OLLAMA_HOST}.get(backend)
    base_url = _norm(row.get(f"{prefix}_base_url") or default_base) if default_base else None
    return StageProvider(backend, model, effort, base_url)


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


def _metered(stage: StageProvider) -> bool:
    return stage.backend == OPENROUTER_NATIVE or PROVIDERS[stage.backend].paid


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
