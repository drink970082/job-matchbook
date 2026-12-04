"""The runtime settings a pass runs under (#252): the `runtime_settings` row beats a flag,
a flag beats the default.

Pure: `run.py` reads the row and the `runtime_secrets` rows and calls `resolve` at the
start of every pass, so a change in the web needs no restart. The flag layer is what was
typed on the command line, nothing else: no `.env` value and no file. The
feeds, browser sources and pass interval have no flag at all (stored, else the default).
The one env read left: a provider the typed flags chose takes its base URL and key from
`.env` (`stage_env`), until the web can store keys. A stage provider resolves as one unit: a slot
whose backend is stored comes whole from the row (an unset model is that backend's
default, never a flag's), else whole from the flags, so a model never pairs with another
layer's backend. There is no default provider and no default cap: no provider anywhere
fails the pass (`SettingsInvalid` -> `settings_invalid`), and an unset cap is no cap.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation

from .config import DEFAULT_SCHEDULE_HOURS, Feed
from .providers import (  # noqa: F401 (retired_env re-exported)
    DEFAULT_API_BASE_URL, DEFAULT_OLLAMA_HOST, PROVIDERS, retired_env)

EFFORT_VALUES = ("none", "low", "medium", "high", "xhigh", "max")
DEFAULT_EFFORT = "medium"
OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"
# The triage stage's own hosted provider (the measured packs); every other triage
# provider is a requirements-stage provider answering the packs (`extract`).
OPENROUTER_NATIVE = "openrouter-native"
# The env key a provider's key falls back to when the provider itself came from flags.
_ENV_KEY = {"api": "PROVIDER_API_KEY", OPENROUTER_NATIVE: "OPENROUTER_API_KEY"}


class SettingsInvalid(ValueError):
    """A setting, or a combination of them, the pass cannot run with. `setting` names it."""

    def __init__(self, setting: str, message: str):
        super().__init__(f"{setting}: {message}")
        self.setting = setting


@dataclass(frozen=True)
class Flags:
    """The flag layer: the typed command line. None = not typed."""
    backend: str | None = None            # --provider-backend
    model: str | None = None              # --provider-model
    ollama_model: str | None = None       # --model
    effort: str | None = None             # --provider-effort
    api_base_url: str | None = None       # .env PROVIDER_API_BASE_URL, for a typed api backend
    ollama_host: str | None = None        # .env OLLAMA_HOST, for a typed ollama backend
    triage_backend: str | None = None     # --triage-backend
    requirements_call_cap: int | None = None   # --requirements-call-cap
    requirements_workers: int | None = None    # --requirements-workers
    triage_limit: int | None = None            # --triage-limit
    triage_spend_cap_usd: Decimal | None = None  # --triage-spend-cap-usd


@dataclass(frozen=True)
class StageProvider:
    backend: str
    model: str | None
    effort: str | None
    base_url: str | None
    source: str               # db | flag: a .env key goes only to a flag-layer provider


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
    sources: dict = field(default_factory=dict)    # setting -> db | flag | default
    overridden: tuple = ()                         # settings where the DB beat a flag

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

    def record(self) -> dict:
        """What the pass record stores beside the effective values: where each came from,
        and which metered stage ran uncapped. Never a key or a base URL."""
        return {"sources": dict(self.sources), "uncapped": list(self.uncapped)}


def secret_name(backend: str, base_url: str | None) -> str | None:
    """The `runtime_secrets` row a provider's key lives in, or None for a provider with
    no key. A provider is its key row: `openrouter-native` and an `api` provider at
    OpenRouter's base URL are one provider sharing one key."""
    if backend == OPENROUTER_NATIVE:
        return "openrouter"
    if backend == "api":
        return "openrouter" if _norm(base_url) == OPENROUTER_BASE_URL else "api"
    return None


def stage_env(env: dict, stage: StageProvider, secrets: dict) -> dict:
    """The per-pass env dict for one stage's provider: its base URL and its key. A stored
    key is used only for the base URL it was stored with; a `.env` key only for a provider
    the flags chose, so a base URL set in the DB never receives either by accident."""
    out = dict(env)
    if stage.backend == "ollama":
        out["OLLAMA_HOST"] = stage.base_url
    elif stage.backend == "api":
        out["PROVIDER_API_BASE_URL"] = stage.base_url
    env_key = _ENV_KEY.get(stage.backend)
    if env_key is None:
        return out
    stored = secrets.get(secret_name(stage.backend, stage.base_url))
    if stored and _norm(stored.get("base_url")) == _norm(stage.base_url):
        out[env_key] = stored["value"]
    elif not (stage.source == "flag" and env.get(env_key)):
        out.pop(env_key, None)
    return out


def resolve(row: dict | None, flags: Flags, *, requirements: bool, triage: bool,
            ignore_db: bool = False) -> Settings:
    """The settings for one pass. `requirements`/`triage` say which stages run: a provider
    is required, and its combination checked, only for a stage that runs."""
    row = {} if (row is None or ignore_db) else row
    sources: dict = {}
    overridden: list = []

    def pick(name, db_value, flag_value, default):
        if db_value is not None:
            sources[name] = "db"
            if flag_value is not None:
                overridden.append(name)
            return db_value
        if flag_value is not None:
            sources[name] = "flag"
            return flag_value
        sources[name] = "default"
        return default

    default = _db_provider(row, "provider")
    if default is not None:
        sources["provider"] = "db"
        if any(v is not None for v in (flags.backend, flags.model, flags.ollama_model,
                                       flags.effort)):
            overridden.append("provider")
    elif flags.backend is not None:
        default = _flag_provider(flags)
        sources["provider"] = "flag"
    else:
        sources["provider"] = "default"

    req = _db_provider(row, "requirements_provider")
    sources["requirements_provider"] = "db" if req else "default"
    req = req or default
    if requirements and req is None:
        raise SettingsInvalid("provider", "no default provider is set (set it in the web, "
                                          "or pass --provider-backend)")

    tri = _db_provider(row, "triage_provider")
    if tri is not None:
        sources["triage_provider"] = "db"
        if flags.triage_backend is not None:
            overridden.append("triage_provider")
    elif flags.triage_backend is not None:
        sources["triage_provider"] = "flag"
        if flags.triage_backend == OPENROUTER_NATIVE:
            tri = _openrouter("flag")
        elif flags.triage_backend == "extract":
            tri = default
        else:
            raise SettingsInvalid("triage_provider.backend",
                                  f"{flags.triage_backend!r} is not openrouter-native or extract")
    else:
        sources["triage_provider"] = "default"
        tri = default

    cap = pick("requirements_call_cap", row.get("requirements_call_cap"),
               flags.requirements_call_cap, None)
    workers = pick("requirements_workers", row.get("requirements_workers"),
                   flags.requirements_workers or None, 1)
    limit = pick("triage_limit", row.get("triage_limit"), flags.triage_limit, None)
    spend = pick("triage_spend_cap_usd", _decimal(row.get("triage_spend_cap_usd")),
                 flags.triage_spend_cap_usd, None)
    browser = pick("browser_sources", _bool(row.get("browser_sources")), None, False)
    interval = pick("pass_interval_hours", row.get("pass_interval_hours"), None,
                    DEFAULT_SCHEDULE_HOURS)
    feeds = _feeds(row, sources)

    for name, value in (("requirements_call_cap", cap), ("requirements_workers", workers)):
        if value is not None and value <= 0:
            raise SettingsInvalid(name, f"must be a positive number (got {value}); "
                                        "leave a cap empty for no cap")
    # A float such as 1.5 divides 24 but is no wall-clock slot (cron_hours needs an int).
    if not isinstance(interval, int) or isinstance(interval, bool) \
            or interval < 1 or 24 % interval:
        raise SettingsInvalid("pass_interval_hours",
                              f"must be a whole number of hours that divides 24 (got {interval})")

    # The default provider `none` (tests and development; the web does not offer it) gives
    # triage no provider: the stage is skipped and its postings wait (DEC-2 (a)). A
    # triage provider set to `none` on its own is refused below.
    if triage and tri is not None and tri.backend == "none" \
            and sources["triage_provider"] == "default":
        tri = None
        triage = False
    elif triage:
        if tri is None:
            raise SettingsInvalid("provider", "no default provider is set for the triage stage")
        if tri.backend == "none":
            raise SettingsInvalid("triage_provider", "the triage stage needs a provider "
                                                     "other than none")
        if limit is not None and limit <= 0:
            raise SettingsInvalid("triage_limit", f"must be a positive number (got {limit})")
        if spend is not None:
            if tri.backend != OPENROUTER_NATIVE:
                raise SettingsInvalid("triage_spend_cap_usd",
                                      "applies only to openrouter-native (extract reports "
                                      "no cost); cap it with the triage limit")
            if not (spend.is_finite() and spend > 0):
                raise SettingsInvalid("triage_spend_cap_usd",
                                      f"must be a positive number (got {spend})")

    return Settings(requirements=req if requirements else None,
                    triage=tri if triage else None,
                    requirements_call_cap=cap, requirements_workers=workers,
                    triage_limit=limit, triage_spend_cap_usd=spend, feeds=feeds,
                    browser_sources=bool(browser), pass_interval_hours=interval,
                    sources=sources, overridden=tuple(overridden))


def _db_provider(row: dict, slot: str) -> StageProvider | None:
    """The provider stored in one slot (`provider`, `requirements_provider`,
    `triage_provider`), or None when its backend is not set."""
    prefix = slot.removesuffix("_provider") if slot != "provider" else "provider"
    backend = row.get(f"{prefix}_backend")
    if backend is None:
        return None
    if slot == "triage_provider" and backend == OPENROUTER_NATIVE:
        return _openrouter("db")
    return _provider(slot, backend, model=row.get(f"{prefix}_model"),
                     effort=row.get(f"{prefix}_effort"),
                     base_url=row.get(f"{prefix}_base_url"), source="db")


def _flag_provider(flags: Flags) -> StageProvider:
    base = flags.ollama_host if flags.backend == "ollama" else flags.api_base_url
    model = flags.ollama_model if flags.backend == "ollama" else flags.model
    return _provider("provider", flags.backend, model=model, effort=flags.effort,
                     base_url=base, source="flag")


def _provider(slot, backend, *, model, effort, base_url, source) -> StageProvider:
    provider = PROVIDERS.get(backend)
    if provider is None:
        raise SettingsInvalid(f"{slot}.backend", f"unknown backend {backend!r} (want one of "
                                                 f"{', '.join(PROVIDERS)})")
    model = model or provider.default_model
    if provider.model_required and not model:
        raise SettingsInvalid(f"{slot}.model", f"backend {backend} needs a model")
    if effort is not None and effort not in EFFORT_VALUES:
        raise SettingsInvalid(f"{slot}.effort", f"must be one of {', '.join(EFFORT_VALUES)}")
    effort = (effort or DEFAULT_EFFORT) if provider.effort else None
    default_base = {"api": DEFAULT_API_BASE_URL, "ollama": DEFAULT_OLLAMA_HOST}.get(backend)
    base_url = _norm(base_url or default_base) if default_base else None
    return StageProvider(backend, model, effort, base_url, source)


def _openrouter(source: str) -> StageProvider:
    return StageProvider(OPENROUTER_NATIVE, None, None, OPENROUTER_BASE_URL, source)


def _feeds(row, sources) -> tuple:
    """The discovery feeds: the row's Simplify switch and categories; none when unset."""
    enabled, cats = _bool(row.get("feeds_enabled")), row.get("feed_categories")
    if enabled is None and cats is None:
        sources["feeds"] = "default"
        return ()
    sources["feeds"] = "db"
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
