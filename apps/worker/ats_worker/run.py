"""Entrypoint: wire real adapters and run the pipeline once or on a schedule.

WHY the env/adapter wiring lives only here: every other module is pure and
injected, so this is the single place that knows about secrets and external
services. `run_once` takes the typed flags and the env, reads the stored settings,
profile and watchlist, and builds the worker callables from them, calling the pipeline stages in order (fetch,
feed, expire, requirements, triage).

APScheduler is imported lazily inside the cron path so the test environment —
which lacks apscheduler — can still import and exercise this module.
"""
from __future__ import annotations

import argparse
import errno
import fcntl
import importlib.util
import logging
import os
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from datetime import datetime
from decimal import Decimal
from pathlib import Path

import requests

from . import config as config_mod
from . import db, triage, pipeline, profile, provider_check
from . import settings as settings_mod
from .fetch import board_has_listings, fetch_company, fetch_one_company
from .feed import embedded_gh, simplify
from .providers import PROVIDERS, RETIRED, RETIRED_ENV  # noqa: F401 (RETIRED_ENV: tests)
from .requirements import evaluate_requirements
from .requirements.errors import ModelResponseError, provider_failure_category
from .source_lifecycle import verify_board

# qwen3.5:4b runs fully on an 8GB GPU (~3GB resident) and returns clean JSON in
# ~2s/posting with thinking disabled. The 9b (6.6GB) spills to
# CPU on an 8GB card (~100s/call), so it's a poor fit here. Override per-deploy
# with --model or the stored model.
DEFAULT_OLLAMA_MODEL = PROVIDERS["ollama"].default_model

# The ONLY .env key an argparse default reads from os.environ (see run.main below). No
# runtime setting is read from .env (#252: stored in the web, else a typed flag, else the
# default). Secrets (PROVIDER_API_KEY, OPENROUTER_API_KEY) and the base URLs stay in the
# in-process `env` dict, used only for a provider the typed flags chose
# (settings.stage_env), never os.environ, so they never leak to a subprocess that
# inherits the full environment (the codex CLI).
_ENV_ARGPARSE_KEYS = frozenset({"DB_PATH"})


def capture_usage(*args, **kwargs):
    from .usage import capture_usage as capture
    return capture(*args, **kwargs)


# The subscription quota snapshot, next to the shared DB; the web's /api/quota reads it.
QUOTA_FILE = "quota.json"
EFFORT_VALUES = settings_mod.EFFORT_VALUES
PROVIDER_BACKENDS = tuple(PROVIDERS)
# `extract` runs the triage packs through the requirements stage's provider (UNVALIDATED).
TRIAGE_BACKENDS = ("openrouter-native", "extract")
# Flags renamed by #316 -> their names now. Startup refuses an old one and names the new
# one; nothing reads it.
RETIRED_FLAGS = {
    "--screen-backend": "--provider-backend", "--screen-model": "--provider-model",
    "--screen-effort": "--provider-effort", "--screen-limit": "--requirements-call-cap",
    "--screen-workers": "--requirements-workers",
    "--jev-backend": "--triage-backend", "--jev-limit": "--triage-limit",
    "--jev-max-usd": "--triage-spend-cap-usd",
}
# Flags removed outright -> why. Startup refuses one: the command line must drop it.
REMOVED_FLAGS = {
    flag: "triage runs on every confirmed pass (#317); drop the flag"
    for flag in ("--triage", "--jev")
}


def provider_model_for(backend: str, *, provider_model=None, ollama_model=None):
    """The model a pass actually uses (and records as provenance). Ollama takes
    --model (or the stored model) only, so a --provider-model meant for a hosted backend never
    reaches it; every other backend takes --provider-model, else its default (None lets
    the claude CLI pick)."""
    if backend == "ollama":
        return ollama_model or PROVIDERS["ollama"].default_model
    return provider_model or PROVIDERS[backend].default_model


def make_extractor(backend: str, *, env, http=None, model=None, provider_model=None,
                  provider_effort=None, num_ctx: int = 8192):
    """The `extract(prompt, schema) -> dict` callable for `backend`, or None for
    `none` (deterministic gates only, LOW RECALL on sponsorship). `model` is the Ollama
    tag (--model); `provider_model` the --provider-model override."""
    provider = PROVIDERS.get(backend)
    if provider is None:
        raise ValueError(
            f"unknown provider backend: {backend!r} (want one of {', '.join(PROVIDER_BACKENDS)})")
    resolved = provider_model_for(backend, provider_model=provider_model, ollama_model=model)
    if provider.model_required and not resolved:
        raise ValueError(f"provider backend {backend} needs a model (--provider-model)")
    return provider.build(env, http, resolved,
                          provider_effort if provider.effort else None, num_ctx)

# The feed fetches concurrently (pipeline.run_feed uses a thread pool). requests'
# Session isn't safe to share across threads, so hand each worker thread its own
# (keep-alive within a thread); a shorter timeout caps the wait on a slow host.
_FEED_TIMEOUT = 10
_feed_local = threading.local()


def _feed_session() -> requests.Session:
    s = getattr(_feed_local, "session", None)
    if s is None:
        s = _feed_local.session = requests.Session()
    return s


def load_env(path: str) -> dict:
    """Parse a minimal KEY=VALUE .env file (ignores blanks and # comments)."""
    out: dict[str, str] = {}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            lines = fh.readlines()
    except OSError:
        # Missing file, or a directory (docker creates an empty dir at the mount
        # target when the bind source doesn't exist) — tolerate both.
        return out
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        value = value.strip().strip('"').strip("'")
        out[key.strip()] = value
    return out


def _now() -> str:
    """ISO-8601 UTC timestamp with millisecond precision (matches Prisma)."""
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())


def run_once(*, db_path, env,
             ollama_model=None,
             provider_backend=None,
             provider_model=None,
             provider_effort=None,
             requirements_call_cap: int | None = None,
             fetch_only: bool = False, requirements_workers: int = 0,
             triage_limit: int | None = None,
             triage_spend_cap_usd: Decimal | None = None,
             triage_backend: str | None = None,
             ignore_db_settings: bool = False) -> None:
    """Run fetch -> feed -> expire -> requirements -> triage exactly once (`fetch_only` stops
    before the requirements stage; every other pass runs both stages once the profile is
    confirmed). The requirements stage never sees the résumé or profile; triage through
    `extract` sends the triage profile and experience context to its provider.

    The keyword arguments are the flag layer of the runtime settings: the stored
    `runtime_settings` row beats them, read at the start of this pass (settings.resolve;
    `ignore_db_settings` skips the row). No provider anywhere, or an invalid combination,
    fails the pass as `settings_invalid` before anything is fetched.

    Each posting is evaluated once (#225), whatever its age: the stages take only pending
    postings, each result records the profile version, and a profile edit re-queues
    only a posting still waiting for triage, when it changed a requirement (#470). A posting stays in progress until triage judges it or fails for good on it
    (#317); a pass on which triage cannot run leaves it waiting, counted in the pass record."""
    conn = db.connect(db_path)
    run_id = None
    try:
        # Before the first write: never run against a schema this worker does not write.
        problem = db.schema_problem(conn)
        if problem:
            raise SystemExit(f"{db_path}: the schema is not this worker's: {problem}")
        now = _now()
        # The pass record (#247), inserted before anything that can raise, so a pass that
        # fails early (invalid settings, a malformed profile) still leaves a `failed` row
        # with its category. run_once runs under pass_lock, so start_pass may mark any row
        # still `running` abandoned (a killed pass). The config is recorded in full once
        # settings and profile are resolved.
        run_id = db.start_pass(conn, now=now, fetch_only=fetch_only, triage_enabled=not fetch_only,
                               config=_pass_config(None, requirements=None, triage=None))
        flags = _typed_flags(
            env, provider_backend=provider_backend, provider_model=provider_model,
            ollama_model=ollama_model, provider_effort=provider_effort, triage_backend=triage_backend,
            requirements_call_cap=requirements_call_cap, requirements_workers=requirements_workers, triage_limit=triage_limit,
            triage_spend_cap_usd=triage_spend_cap_usd)
        st = settings_mod.resolve(db.get_runtime_settings(conn), flags,
                                  requirements=not fetch_only, triage=not fetch_only,
                                  ignore_db=ignore_db_settings)
        for name in st.overridden:
            print(f"[settings] {name}: the stored value overrides the flag "
                  "(--ignore-db-settings runs on the flags)")
        for name in st.uncapped:
            print(f"[settings] WARNING {name} is unset: a metered provider runs with no "
                  "cap this pass (set the cap in the web or on the command line)")
        req = st.requirements
        requirements_cfg = None if fetch_only else {
            "backend": req.backend, "model": req.model, "effort": req.effort,
            "limit": st.requirements_call_cap, "workers": st.requirements_workers}
        tri = st.triage
        native = tri is not None and tri.backend == settings_mod.OPENROUTER_NATIVE
        triage_cfg = None if tri is None else {
            "backend": "openrouter-native" if native else "extract",
            **({} if native else {"provider": tri.backend, "model": tri.model}),
            "limit": st.triage_limit,
            "max_usd": None if st.triage_spend_cap_usd is None else str(st.triage_spend_cap_usd)}
        # The candidate profile, read once up front: its search scope filters fetch, its
        # hard requirements drive the deterministic gate before the requirements stage and
        # that stage itself, and triage reads it below. No row or no requirement => no gate,
        # no requirements call. A malformed row raises here and fails the pass as `profile_invalid`.
        # Read only: the web and MCP write the row, the worker never creates it. With no
        # row the pass fetches unfiltered and the confirmation gate below stops it before
        # any model stage.
        prof = profile.load(conn)
        candidate = prof.requirements_candidate() if prof else None
        scope = prof or profile.CandidateProfile()
        version = prof.version if prof else None
        confirmed = prof is not None and prof.confirmed_at is not None
        # Nothing is cut before the profile is confirmed (#446): until then the fetch-time
        # gate and the stub gate get no candidate, so a posting in scope is stored in
        # progress whatever the requirements say. The scope above always applies.
        gate_candidate = candidate if confirmed else None
        db.update_pass_config(conn, run_id, _pass_config(scope, requirements=requirements_cfg,
                                                         triage=triage_cfg, settings=st))
        counts: dict = {}

        def record(stage: str, tally) -> None:
            counts[stage] = tally
            db.update_pass_counts(conn, run_id, counts)

        # The watchlist is DB-owned and set in the web; an empty one fetches no board.
        companies = db.get_watchlist(conn)

        # `browser`-source rows drive a headless Chromium (optional Playwright extra);
        # keep them off the default cycle unless explicitly enabled, so a normal run
        # stays pure `requests` and never imports Playwright.
        if not st.browser_sources:
            skipped = [c for c in companies if c["source"] == "browser"]
            if skipped:
                names = ", ".join(f"{c['source']}/{c['slug']}" for c in skipped)
                print(f"skipping {len(skipped)} browser-source row(s) "
                      f"(browser sources are off): {names}")
            for c in skipped:  # health reads `disabled`, not a never-fetched mystery
                pipeline.record_health(conn, c, now=now, status="disabled")
            companies = [c for c in companies if c["source"] != "browser"]
        elif any(c["source"] == "browser" for c in companies) and not playwright_available():
            print("[browser] browser sources are on, but this worker has no Playwright: "
                  "every browser-source board fails this pass (install "
                  "requirements-browser.txt)")

        fetch_counts: dict = {}
        pipeline.run_fetch(conn, companies, list(scope.title_include), now=now,
                           fetch_fn=fetch_company, title_exclude=list(scope.title_exclude),
                           max_age_days=scope.max_age_days, candidate=gate_candidate,
                           profile_version=version, counts=fetch_counts)
        record("fetch", fetch_counts)

        # Discovery feeds: broad listing streams resolved back to boards. Runs
        # before the requirements stage so feed-discovered 'new' rows are checked this same pass.
        feed_counts: dict = {}
        for feed in st.feeds:
            if not feed.enabled:
                continue
            if feed.name == "simplify":
                pipeline.run_feed(
                    conn, now=now, counts=feed_counts.setdefault(feed.name, {}),
                    feed_fn=lambda f=feed: simplify.fetch(url=f.url or simplify.DEFAULT_URL),
                    keep_categories=feed.categories, feed_name=feed.name,
                    # Bind a per-thread Session + shorter timeout into the network fns
                    # so the concurrent fetches reuse connections and don't stall long.
                    fetch_fn=lambda s, sl, n: fetch_company(
                        s, sl, n, session=_feed_session(), timeout=_FEED_TIMEOUT),
                    detail_fetch_fn=lambda s, sl, e, n: fetch_one_company(
                        s, sl, e, n, session=_feed_session(), timeout=_FEED_TIMEOUT),
                    resolve_embedded_fn=lambda url: embedded_gh.resolve_embedded(
                        url, session=_feed_session(), timeout=_FEED_TIMEOUT),
                    # The same three coarse filters run_fetch gets above. The feed
                    # is the firehose (~18k listings), so this is where they save
                    # the most: without them the majority of what the feed's own
                    # gate passes is material this profile already refuses.
                    title_filter=list(scope.title_include),
                    title_exclude=list(scope.title_exclude),
                    max_age_days=scope.max_age_days,
                    candidate=gate_candidate, profile_version=version,
                )
        record("feed", feed_counts)

        # Re-check a capped batch of live postings and expire the dead ones, so a
        # closed req stops sitting in the queue as a dead link.
        expire_counts: dict = {}
        gone = pipeline.run_expire(
            conn, now=now, counts=expire_counts,
            detail_fetch_fn=lambda s, sl, e, n: fetch_one_company(
                s, sl, e, n, session=_feed_session(), timeout=_FEED_TIMEOUT))
        record("expire", expire_counts)
        if gone:
            print(f"expired {gone} dead posting(s)")

        # Operator quota control: --fetch-only stops here so a board refresh (and its
        # log) costs zero requirements calls. The postings in progress wait for a later
        # pass — fetch is idempotent (upsert DO NOTHING).
        if fetch_only:
            print(f"fetch-only: {db.count_in_progress(conn)} posting(s) in progress, "
                  f"skipping the requirements stage")
            db.finish_pass(conn, run_id, now=_now(), counts=counts)
            return

        # The confirmation gate (#227): until the operator confirms the profile (the web
        # setup checklist, after reading the intake summary), a pass fetches and applies the
        # scope only. No model stage is built or called; the postings stay in progress, and
        # the first confirmed pass evaluates them. The pass records what the current
        # requirements would cut among them (a dry run). The confirmation is the one
        # read with the profile at the start: a profile confirmed since then waits for the
        # catch-up pass (`catch_up_due`), which reads it.
        if not confirmed:
            state = "no candidate profile is stored" if prof is None else \
                "the candidate profile is not confirmed"
            print(f"[gate] {state}: no requirements stage or triage call this pass (set it up and "
                  "confirm it in the web setup checklist)")
            record("requirements", {"skipped": GATE_SKIPPED,
                              **pipeline.preview_gate(conn, now=now, candidate=candidate)})
            record("triage", {"skipped": GATE_SKIPPED})
            db.finish_pass(conn, run_id, now=_now(), counts=counts)
            return

        # The provider keys, read here and only into this pass's per-stage env dicts,
        # never os.environ (the codex CLI inherits it) and never the pass record.
        secrets = _read_secrets(conn)
        num_ctx = int(env.get("OLLAMA_NUM_CTX", "8192"))
        requirements_extract = make_extractor(
            req.backend, env=settings_mod.stage_env(env, req, secrets), http=requests,
            model=req.model, provider_model=req.model, provider_effort=req.effort,
            num_ctx=num_ctx)

        def requirements_only_fn(posting):
            return evaluate_requirements(posting, extract=requirements_extract,
                                   candidate=candidate, num_ctx=num_ctx)

        record("requirements", pipeline.run_requirements(
            conn, now=now, requirements_fn=requirements_only_fn, extract=requirements_extract,
            candidate=candidate, backend=req.backend, model=req.model,
            effort=req.effort, limit=st.requirements_call_cap,
            requirements_workers=st.requirements_workers, clock=_now,
            profile_version=version))
        # Refresh the quota bar (and its re-login notice) for the subscription the
        # requirements stage just spent; one free GET, best-effort by contract.
        if PROVIDERS[req.backend].quota:
            capture_usage(os.path.join(
                os.path.dirname(os.path.realpath(db_path)), QUOTA_FILE), req.backend)
        # Triage runs on every confirmed pass (#317). When it cannot (nothing in the profile
        # to judge against, invalid packs, no key, a dead endpoint), the stage is skipped
        # with its reason, and the postings it would judge wait, counted.
        max_usd = (Decimal("Infinity") if st.triage_spend_cap_usd is None
                   else st.triage_spend_cap_usd)
        if tri is None:
            print("[triage] no provider: the default provider is none; skipping triage "
                  "this pass")
            triaged = {"skipped": "no_provider"}
        elif native:
            key = settings_mod.stage_env(
                {"OPENROUTER_API_KEY": os.environ.get("OPENROUTER_API_KEY", ""), **env},
                tri, secrets).get("OPENROUTER_API_KEY", "")
            triaged = _run_triage(conn, prof, key=key, limit=st.triage_limit,
                               max_usd=max_usd, now=now)
        else:
            extract = requirements_extract if tri == req else make_extractor(
                tri.backend, env=settings_mod.stage_env(env, tri, secrets),
                http=requests, model=tri.model, provider_model=tri.model,
                provider_effort=tri.effort, num_ctx=num_ctx)
            triaged = _run_triage_extract(
                conn, prof, extract=extract, limit=st.triage_limit, now=now,
                max_description_chars=num_ctx * 2,
                model=f"extract:{triage.EXTRACT_PROMPT_VERSION}:{tri.backend}:"
                      f"{tri.model}:{tri.effort}:jd{num_ctx * 2}")
        record("triage", _waiting(conn, triaged))
        db.finish_pass(conn, run_id, now=_now(), counts=counts)
    except BaseException as exc:
        if run_id is not None:
            try:
                db.fail_pass(conn, run_id, now=_now(), category=_pass_failure_category(exc))
            except Exception:  # noqa: BLE001 - the original error matters more
                pass  # the row stays `running`; the next pass marks it abandoned
        raise
    finally:
        conn.close()


GATE_SKIPPED = "profile not confirmed"


def _pass_failure_category(exc: BaseException) -> str:
    """The pass record's category for a pass that raised (db.PASS_FAILURE_CATEGORIES):
    the two failures the operator fixes without a traceback are named; any other raise
    is `crashed`."""
    if isinstance(exc, profile.ProfileError):
        return "profile_invalid"
    if isinstance(exc, settings_mod.SettingsInvalid):
        return "settings_invalid"
    return "crashed"

def _waiting(conn, tally: dict) -> dict:
    """The triage tally with `waiting`: the postings still in progress for triage after
    the stage, so a stage skipped or stopped pass after pass is visible."""
    if "waiting" in tally:
        return tally
    return {**tally, "waiting": db.count_waiting(conn)}


def _run_triage(conn, prof, *, key: str, limit: int | None, max_usd: Decimal, now: str) -> dict:
    """Wire the real OpenRouter transport into pipeline.run_triage. A missing key or an
    unreachable model endpoint skips the stage loudly; fetch and requirements already ran.
    Returns the stage tally for the pass record, or {"skipped": <closed reason>}."""
    key = (key or "").strip()
    if not key:
        print("[triage] no OpenRouter key is stored or set (OPENROUTER_API_KEY); skipping "
              "the triage stage this pass")
        return {"skipped": "no_api_key"}
    inputs = _triage_inputs(prof)
    if inputs is None:
        return {"skipped": _triage_skip_reason(prof)}
    if _context_too_large(inputs, extract=False):
        return {"skipped": "context_too_large"}
    client = triage.OpenRouterClient(requests.Session(), key)
    try:
        resolved = client.resolve_model()
    except Exception as exc:  # noqa: BLE001 - a dead endpoint must not fail the pass
        print(f"[triage] model metadata unavailable ({type(exc).__name__}); skipping this pass")
        return {"skipped": provider_failure_category(exc)}
    tally = pipeline.run_triage(
        conn, now=now, model=resolved, limit=limit, max_usd=max_usd, clock=_now,
        profile_version=prof.version if prof else None,
        candidate=prof.requirements_candidate() if prof else None,
        triage_fn=lambda posting: triage.assess(posting, inputs=inputs, post=client.post,
                                          resolved_model=resolved))
    return {**tally, "model": resolved}


def _run_triage_extract(conn, prof, *, extract, limit: int | None, model: str, now: str,
                     max_description_chars: int | None = None) -> dict:
    """--triage-backend extract: the packs through the requirements-stage provider. `model` names the
    backend, model and effort and is recorded on each verdict (provenance, never compared).
    The seam reports no cost: the triage limit is the only cap (unset = none)."""
    inputs = _triage_inputs(prof)
    if inputs is None:
        return {"skipped": _triage_skip_reason(prof)}
    if _context_too_large(inputs, extract=True):
        return {"skipped": "context_too_large"}
    print(f"[triage] backend {model} (UNVALIDATED; no cost reported, the triage limit caps "
          "postings)")
    tally = pipeline.run_triage(
        conn, now=now, model=model, limit=limit, max_usd=Decimal("Infinity"), clock=_now,
        profile_version=prof.version if prof else None,
        candidate=prof.requirements_candidate() if prof else None,
        triage_fn=lambda posting: triage.assess_extract(posting, inputs=inputs, extract=extract,
                                                  max_description_chars=max_description_chars))
    return {**tally, "model": model}


def _context_too_large(inputs, *, extract: bool) -> bool:
    """The candidate profile alone overflows a triage request: a configuration fault, so
    the stage is skipped and no posting is charged an attempt (DEC-2 (b))."""
    if not triage.context_too_large(inputs, extract=extract):
        return False
    print(f"[triage] the candidate profile alone is over the {triage.MAX_REQUEST_BYTES}-byte "
          "request limit; skipping triage this pass. Shorten the profile text or lists in "
          "Settings")
    return True


def _triage_skip_reason(prof) -> str:
    """The pass record's closed skip reason when _triage_inputs returned None."""
    return "no_profile" if prof is None or prof.triage_texts() is None else "invalid_packs"


def _triage_inputs(prof):
    """The triage inputs from the candidate profile, or None (logged) when triage
    has nothing to judge against or the stored custom packs are invalid."""
    texts = prof.triage_texts() if prof else None
    if texts is None:
        print("[triage] the candidate profile has no target role and no custom triage "
              "context; skipping triage this pass (set them in Settings or with "
              "set_candidate_profile)")
        return None
    try:
        return triage.inputs_from_texts(texts)
    except ValueError as exc:
        print(f"[triage] the stored custom question packs are invalid ({exc}); skipping "
              "triage; its postings wait. Clear them to use the committed default packs: "
              "'Use the committed default packs instead' in Settings, or the MCP tool "
              "set_candidate_profile with clear_custom_packs=true")
        return None


def _record_startup_failure(conn, args, exc: BaseException) -> None:
    """The daemon's startup check failed: write a pass record and fail it with the
    category, under the pass lock (so start_pass may abandon a killed pass's row, as a
    pass does). Best effort: a held lock means a live pass, which records its own.

    A restart loop (systemd `Restart=always`) repeats the same failure every few
    seconds, so it is recorded once: nothing is written while the newest row is
    already `failed` with this category. A different category, or a pass in between,
    records again."""
    category = _pass_failure_category(exc)
    try:
        with pass_lock(db_path=args.db):
            if db.latest_pass_failure(conn) == category:
                print(f"[startup] failed again ({category}); already in the pass record",
                      flush=True)
                return
            run_id = db.start_pass(conn, now=_now(), fetch_only=args.fetch_only,
                                   triage_enabled=not args.fetch_only,
                                   config=_pass_config(None, requirements=None, triage=None))
            db.fail_pass(conn, run_id, now=_now(), category=category)
    except Exception as rec:  # noqa: BLE001 - the startup error is the one to raise
        print(f"[startup] the failure was not recorded in the pass record: {rec}", flush=True)


def _no_work_failure_recorded(conn, flags, *, fetch_only: bool = False,
                              ignore_db: bool = False) -> str | None:
    """The category a pass would fail with before any work (`settings_invalid`,
    `profile_invalid`), when the newest pass row already records that failure; else
    None. Checks the settings and the profile as `run_once` reads them."""
    latest = db.latest_pass_failure(conn)
    if latest not in db.NO_WORK_FAILURES:
        return None
    try:
        settings_mod.resolve(db.get_runtime_settings(conn), flags, requirements=not fetch_only,
                             triage=not fetch_only, ignore_db=ignore_db)
        profile.load(conn)
    except (settings_mod.SettingsInvalid, profile.ProfileError) as exc:
        category = _pass_failure_category(exc)
        return category if category == latest else None
    return None


def _pass_config(scope, *, requirements: dict | None, triage: dict | None,
                 settings=None) -> dict:
    """The effective runtime config a pass records (worker_runs.config_json). Built
    from an explicit allowlist of non-secret values: no env value, key or base URL ever
    lands here. `scope` is the candidate profile the pass runs under, or None before the
    profile is read; `settings` the
    resolved runtime settings, or None before they are (then feeds, browser sources and
    the interval are recorded unknown: None)."""
    if settings is None:
        # `container` is known before anything resolves: a pass that fails on its settings
        # still tells the web not to offer a subscription CLI to a container worker.
        return {"requirements": requirements, "triage": triage, "feeds": None, "browser_sources": None,
                "max_age_days": None, "schedule_hours": None, "container": in_container()}
    return {"requirements": requirements, "triage": triage,
            "feeds": [f.name for f in settings.feeds if f.enabled],
            "browser_sources": settings.browser_sources,
            # Whether browser boards can run here: the web warns when browser sources are
            # on and this is false. None while browser sources are off (not checked).
            "playwright": playwright_available() if settings.browser_sources else None,
            "max_age_days": scope.max_age_days if scope is not None else None,
            # The pass interval: the web judges an overlong `running` row against it.
            "schedule_hours": settings.pass_interval_hours,
            "container": in_container(),
            **settings.record()}


def _read_secrets(conn) -> dict:
    """The stored provider keys, {name: {"value", "base_url"}}. The only reader of
    `runtime_secrets` (PRINCIPLES 10: wiring and secrets live in run.py). A database
    whose schema predates the table has none."""
    if not db.has_table(conn, "runtime_secrets"):
        return {}
    return {r["name"]: {"value": r["value"], "base_url": r["base_url"]}
            for r in conn.execute("SELECT name, value, base_url FROM runtime_secrets")}


def playwright_available() -> bool:
    """Whether the optional Playwright extra (requirements-browser.txt) is installed, which
    every `browser`-source board needs."""
    return importlib.util.find_spec("playwright") is not None


def in_container() -> bool:
    """Whether this worker runs in a container, recorded with each pass: the web marks
    the subscription CLI providers (codex, claude-code) "native deploy only" then."""
    return os.path.exists("/.dockerenv")


def _typed_flags(env, *, provider_backend=None, provider_model=None, ollama_model=None,
                 provider_effort=None, triage_backend=None, requirements_call_cap=None, requirements_workers=0,
                 triage_limit=None, triage_spend_cap_usd=None) -> settings_mod.Flags:
    """The flag layer: the typed command line, plus the `.env` base URLs a typed
    provider reads (settings.stage_env)."""
    return settings_mod.Flags(
        backend=provider_backend, model=provider_model, ollama_model=ollama_model,
        effort=provider_effort, api_base_url=env.get("PROVIDER_API_BASE_URL"),
        ollama_host=env.get("OLLAMA_HOST"), triage_backend=triage_backend,
        requirements_call_cap=requirements_call_cap, requirements_workers=requirements_workers or None,
        triage_limit=triage_limit, triage_spend_cap_usd=triage_spend_cap_usd)


def check_providers(db_path, *, env, flags, ignore_db=False, http=requests,
                    build=None) -> list[dict]:
    """Test connection (#253): one minimal call per stage under the settings a pass
    would resolve, through the adapter a pass builds (`make_extractor`, or the
    OpenRouter transport for `openrouter-native`) and with the key a pass would send."""
    conn = db.connect(db_path)
    try:
        row = None if ignore_db else db.get_runtime_settings(conn)
        secrets = _read_secrets(conn)
    finally:
        conn.close()
    build = build or make_extractor
    num_ctx = int(env.get("OLLAMA_NUM_CTX", "8192"))

    def call(_stage, provider):
        if provider.backend == settings_mod.OPENROUTER_NATIVE:
            key = settings_mod.stage_env(
                {"OPENROUTER_API_KEY": os.environ.get("OPENROUTER_API_KEY", ""), **env},
                provider, secrets).get("OPENROUTER_API_KEY", "")
            if not key:
                raise ModelResponseError("no OpenRouter key", category="provider_auth")
            client = triage.OpenRouterClient(http, key)
            client.check_key()
            client.resolve_model()
            return
        extract = build(provider.backend, env=settings_mod.stage_env(env, provider, secrets),
                        http=http, model=provider.model, provider_model=provider.model,
                        provider_effort=provider.effort, num_ctx=num_ctx)
        if extract is not None:
            extract(provider_check.PROMPT, provider_check.SCHEMA)

    return provider_check.check(row, flags, call=call)


# A request older than this is left unanswered: the web stops waiting after two minutes.
CHECK_WINDOW_S = 120
CHECK_POLL_S = 5
# Requests older than this are deleted.
CHECK_KEEP_S = 86400


def answer_connection_tests(db_path, *, env, flags, ignore_db=False, http=requests,
                            build=None, now=None) -> int:
    """Answer the web's pending "Test connection" requests with one check; returns how
    many were answered. Nothing pending reads no settings and calls nothing. The requests
    are claimed before the provider calls, so a result that cannot be written is not
    retried (each retry would spend a call); requests older than a day are deleted."""
    now = time.time() if now is None else now
    stamp = lambda t: time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(t))  # noqa: E731
    conn = db.connect(db_path)
    try:
        db.prune_connection_tests(conn, before=stamp(now - CHECK_KEEP_S))
        ids = db.pending_connection_tests(conn, since=stamp(now - CHECK_WINDOW_S))
        if not ids:
            return 0
        db.claim_connection_tests(conn, ids, now=_now())
        result = check_providers(db_path, env=env, flags=flags, ignore_db=ignore_db,
                                 http=http, build=build)
        db.finish_connection_tests(conn, ids, result, now=_now())
        return len(ids)
    finally:
        conn.close()


# The web's add_source waits 40 s for an answer (apps/web/src/lib/board-check.ts).
BOARD_CHECK_WINDOW_S = 40


def answer_board_checks(db_path, *, has_listings=None, now=None) -> int:
    """Answer the web MCP add_source's pending board checks (#231, #257): read each
    board's list once through its adapter (`source_lifecycle.verify_board`, no detail
    call) and store why it must not be added, None when it lists a posting. Returns how
    many were answered. Each is claimed before its fetch, so an answer that cannot be
    written is not fetched again; checks older than a day are deleted."""
    now = time.time() if now is None else now
    stamp = lambda t: time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(t))  # noqa: E731
    has_listings = has_listings or board_has_listings
    conn = db.connect(db_path)
    try:
        db.prune_board_checks(conn, before=stamp(now - CHECK_KEEP_S))
        answered = 0
        for row in db.pending_board_checks(conn, since=stamp(now - BOARD_CHECK_WINDOW_S)):
            if not db.claim_board_check(conn, row["id"], now=_now()):
                continue
            reason = verify_board(has_listings, row["source"], row["slug"], row["name"])
            db.finish_board_check(conn, row["id"], reason, now=_now())
            answered += 1
        return answered
    finally:
        conn.close()


def _check_loop(tick, *, sleep=time.sleep, running=lambda: True) -> None:
    """A daemon poll beside the pass schedule (connection tests, board checks): a failure
    is logged and the loop goes on."""
    while running():
        try:
            tick()
        except Exception:  # noqa: BLE001 - the loop must outlive one bad check
            logging.exception("check poll failed")
        sleep(CHECK_POLL_S)


def _start_check_loop(tick) -> None:  # pragma: no cover - a thread around _check_loop
    threading.Thread(target=_check_loop, args=(tick,), daemon=True,
                     name="check-poll").start()


def _print_check(rows) -> bool:
    """`--test-connection`'s report; True when every stage is ok."""
    for r in rows:
        status = "ok" if r["ok"] else r["category"]
        what = r.get("setting") or f"{r['backend']} {r['model'] or '(default model)'}"
        print(f"  [{'ok' if r['ok'] else 'no'}] {r['stage']}: {what}: {status}")
    return all(r["ok"] for r in rows)


# One pipeline pass at a time per DB. Keyed on the resolved --db path (see
# `_lock_path_for`) rather than on the temp dir, because the temp dir is not something
# two passes on the same host agree on: a systemd unit with PrivateTmp=yes, or a cron
# job with a sanitized env, resolves a different one than an interactive shell that
# exports TMPDIR — so both would acquire and both would check the same rows, which
# is the failure that costs provider quota. The DB path is what they DO agree on.
# Only used when no db path is available (tests); real passes go through
# `_lock_path_for`.
_LOCK_PATH = Path(tempfile.gettempdir()) / "ats-worker-pass.lock"


def _lock_path_for(db_path) -> Path:
    """The pass lock for one database: `<db>.pass.lock`, beside the DB itself.

    `resolve()` so a relative `--db`, a symlinked checkout and an absolute path all
    land on ONE file — the guard is void the moment two passes name it differently.
    Beside the DB rather than in the temp dir for the reason above, and the sidecar
    naming matches what SQLite already puts there (`-wal`, `-shm`); the web container
    bind-mounts that directory but never takes this lock.
    """
    db = Path(db_path).resolve()
    return db.with_name(db.name + ".pass.lock")


class PassInProgress(RuntimeError):
    """Another pipeline pass on this host already holds the lock."""


def _recorded_holder(fd) -> str:
    """The pid recorded in the lock file, but only if a process by that number is
    actually alive — else "unknown".

    The file is never unlinked, so whatever pid it holds outlives its writer. Two ways
    a contender would otherwise report a corpse as the live holder and send the
    operator hunting a process that does not exist: a read-only holder cannot
    overwrite the previous pid at all, and even a writable one has a window between
    taking the flock and writing. Liveness is the only thing that distinguishes them
    from here. A recycled pid can still mislead — which is exactly why the lock is an
    flock and the pid is a diagnostic, not the mechanism.
    """
    raw = os.pread(fd, 32, 0).decode("utf-8", "replace").strip()
    try:
        os.kill(int(raw), 0)
    except ValueError:
        return "unknown"                 # empty file, or not a number
    except ProcessLookupError:
        return "unknown"                 # recorded, but that process is gone
    except PermissionError:
        return raw                       # alive, just not ours to signal (a root pass)
    except OSError:
        return "unknown"
    return raw


def _lock_open_error(path, exc) -> str:
    """The message for a lock we could not open AT ALL. Opening is not contention and
    must never be reported as it, so it names the path and the fix."""
    return (f"cannot open the pass lock at {path}: {exc}. Nothing is wrong with the "
            f"pipeline — fix the file (check its owner and mode) or point --db at a "
            f"directory this user can write.")


@contextmanager
def pass_lock(path=None, db_path=None):
    """Hold the pass lock for one database for the duration of one whole pass.

    `flock` rather than a bare PID file, because staleness then solves itself: the
    kernel drops the lock when the holder dies, so a host killed mid-pass leaves a
    file the next pass can take immediately — no manual cleanup, and no guessing
    whether a recorded pid is the same process or a reused number. Release therefore
    covers every exit: normal return, exception, SIGINT (the `finally` runs), and
    SIGTERM/SIGKILL (the kernel releases it with the process).

    Raises `PassInProgress` at once if another pass holds it — never blocks, never
    queues. The file is only truncated and rewritten with the holder's pid, never
    unlinked: unlinking races (a second process can end up holding a lock on an inode
    that is no longer the one at this path).

    An unwritable lock file degrades to a read-only hold rather than failing: `flock`
    needs no write access, so refusing there would trade a working guard for a broken
    daemon (see the PermissionError branch).
    """
    # `is None`, not `or`, on both: a falsy path ("" from an unset env var, say) would
    # otherwise silently fall back to the process-wide default and lock the real
    # /tmp file — the one case where a caller asking for an isolated lock must not
    # quietly get the shared one. An explicit `path` still wins over `db_path` so a
    # test can point the lock anywhere.
    if path is None:
        path = _LOCK_PATH if db_path is None else _lock_path_for(db_path)
    path = Path(path)
    _flags = os.O_CREAT | os.O_CLOEXEC | os.O_NOFOLLOW
    try:
        # O_NOFOLLOW: the temp dir is world-writable and sticky, so refuse to follow a
        # symlink another user planted at this path rather than truncating its target.
        fd = os.open(str(path), os.O_RDWR | _flags, 0o644)
    except PermissionError:
        # `flock` needs no write access, so an unwritable lock file must not stop the
        # guard from WORKING — it only stops the pid diagnostic. This matters because
        # the failure is otherwise both permanent and invisible: one accidental
        # `sudo python -m ats_worker.run` leaves a root-owned file that is never
        # unlinked (by design, see above), and every pass after the launch pass
        # runs inside the APScheduler job, so the RuntimeError below would be raised there,
        # where the executor catches and logs it. The unit would stay `active
        # (running)`, report a healthy schedule, and never complete a pass — which is
        # the worse failure, not the better one. Degrade to read-only instead.
        try:
            fd = os.open(str(path), os.O_RDONLY | _flags)
            read_only = True
        except OSError as exc:
            # Not even readable — a 0600 file owned by someone else lands HERE, not in
            # the generic branch below, because EACCES is a PermissionError. Nothing to
            # degrade to, so fail loud like any other unopenable lock.
            raise RuntimeError(_lock_open_error(path, exc)) from exc
    except OSError as exc:
        # Opening the lock is NOT contention, and must not be reported as it. A missing
        # TMPDIR, a symlink refused by O_NOFOLLOW (ELOOP), a read-only filesystem
        # (EROFS) — each fails here forever, and "never unlinked" means nothing
        # self-heals. Fail loud and name the path, rather than a traceback or a false
        # "already running".
        raise RuntimeError(_lock_open_error(path, exc)) from exc
    else:
        read_only = False
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            if exc.errno not in (errno.EWOULDBLOCK, errno.EAGAIN):
                # flock unsupported or broken on this filesystem (NFS without lockd, some
                # FUSE mounts). Reporting that as contention would refuse EVERY pass
                # forever while telling the operator a pass is already running.
                raise RuntimeError(
                    f"the pass lock at {path} could not be taken: {exc}. This is not "
                    f"contention — the filesystem holding it does not support flock. "
                    f"Put the DB on a local filesystem."
                ) from exc
            raise PassInProgress(
                f"another pipeline pass is already running on this host "
                f"(pid {_recorded_holder(fd)}, lock {path}) — refusing to start a "
                f"second one; a duplicate pass would re-spend provider quota"
            ) from None
        if read_only:
            # The lock is held and doing its job; only the pid record is unavailable,
            # so the file keeps whatever pid its last writable holder left. That is why
            # a contender checks liveness (_recorded_holder) instead of trusting the
            # bytes — otherwise it would name a corpse as the running pass. Say all of
            # it out loud: the operator should fix the file's owner, not learn to
            # ignore a degraded lock.
            print(f"[pass] holding {path} read-only (pid {os.getpid()} NOT recorded — "
                  f"this file is not writable by this user, so it still holds an older "
                  f"pid. Check its owner and mode)", flush=True)
        else:
            os.ftruncate(fd, 0)
            os.write(fd, f"{os.getpid()}\n".encode())
            # Printed because the guard is void between two passes that resolve the
            # path differently, and that is otherwise undetectable from the outside.
            print(f"[pass] holding {path} (pid {os.getpid()})", flush=True)
        yield path
    finally:
        os.close(fd)   # releases the flock


# The wall-clock slot set. Pure arithmetic and no apscheduler import, so the suite can
# assert the SCHEDULE directly instead of trusting a trigger object it has no dependency
# for.
def cron_hours(schedule_hours: int) -> str:
    """`4` -> `"0,4,8,12,16,20"`; `24` -> `"0"`: the hours `slot_due` fires on.

    Only a divisor of 24 is legal (`settings.resolve` enforces it), because
    `range(0, 24, h)` for a non-divisor leaves a `24 % h` gap across midnight that is
    always TIGHTER than the configured cadence, and any `h > 24` collapses to `"0"`.
    """
    return ",".join(str(h) for h in range(0, 24, schedule_hours))


def slot_due(hour: int, schedule_hours: int) -> bool:
    """Whether the hourly tick at local `hour` runs a pass: the same wall-clock slots as
    `cron_hours`, decided at each tick so a changed interval needs no rescheduling."""
    return hour % schedule_hours == 0


class MalformedStoredTime(ValueError):
    """A stored pass start or confirmation time does not parse."""


def _epoch(stamp: str | None) -> float | None:
    """Epoch seconds of a stored ISO-8601 stamp; None when absent. A malformed one raises
    `MalformedStoredTime` (data integrity: fail loud): read as absent, a pass start would
    mean "no pass ever ran" and run a pass at launch and a catch-up at every tick. The
    daemon then runs no pass, at launch or at a tick, and logs the value each time."""
    if stamp is None:
        return None
    try:
        return datetime.fromisoformat(stamp).timestamp()
    except (TypeError, ValueError):
        raise MalformedStoredTime(
            f"a stored time does not parse: {stamp!r} (worker_runs.started_at or "
            "candidate_profile.confirmed_at); correct or delete that row") from None


def launch_due(started_at: str | None, now: float, schedule_hours: int) -> bool:
    """Whether the daemon runs a pass at launch: no pass has started within the last
    interval. A daemon restarting in a loop runs at most one pass per interval, not one
    per restart."""
    t = _epoch(started_at)
    return t is None or now - t >= schedule_hours * 3600


# A due slot is skipped when a pass started this recently: at most an hour, so the longest
# gap between passes is the interval + 1h, inside the web's staleness alarm.
SLOT_SKIP_MAX_S = 3600


def slot_taken(started_at: str | None, now: float, schedule_hours: int) -> bool:
    """Whether a due slot is skipped: a pass (a launch pass, a `--once`) started less than
    min(1h, half the interval) ago. A launch at 23:55 runs that pass and skips the 00:00
    slot; a slot pass, an interval after the last one, runs."""
    t = _epoch(started_at)
    return t is not None and now - t < min(SLOT_SKIP_MAX_S, schedule_hours * 3600 / 2)


def catch_up_due(confirmed_at: str | None, started_at: str | None) -> bool:
    """Whether the profile was confirmed after the newest pass started: the postings it
    let through wait for a pass, so one runs at the next hourly tick instead of the next
    slot. The pass it runs starts after the confirmation, so this fires once."""
    c = _epoch(confirmed_at)
    if c is None:
        return False
    t = _epoch(started_at)
    return t is None or c > t


def _clock() -> float:
    """Epoch seconds; the daemon's clock, replaced in tests."""
    return time.time()


def _local_hour() -> int:
    """The wall-clock hour in the process's TZ, the one APScheduler's trigger uses."""
    return time.localtime().tm_hour


_last_schedule_problem: list = [None]


def pass_interval(conn, *, ignore_db: bool) -> int:
    """The pass interval the daemon schedules on, read at every tick: the stored value,
    else the default. A stored row the pass would refuse, on any setting (the interval
    or another, such as a provider), leaves the default; that slot's pass then fails
    `settings_invalid` naming it. The fallback is printed once per distinct problem,
    not at every hourly tick."""
    try:
        hours = settings_mod.resolve(
            db.get_runtime_settings(conn),
            settings_mod.Flags(),
            requirements=False, triage=False, ignore_db=ignore_db).pass_interval_hours
        _last_schedule_problem[0] = None
        return hours
    except settings_mod.SettingsInvalid as exc:
        if str(exc) != _last_schedule_problem[0]:
            _last_schedule_problem[0] = str(exc)
            print(f"[schedule] {exc}; scheduling every "
                  f"{config_mod.DEFAULT_SCHEDULE_HOURS}h", flush=True)
        return config_mod.DEFAULT_SCHEDULE_HOURS


# A tick that starts late still runs inside its own hour, so `slot_due` judges the slot
# it was scheduled for. Any grace under an hour keeps that true; 3599 s keeps the most
# tolerance (a host resuming 59 minutes past a slot still runs it).
MISFIRE_GRACE_S = 3599


def _run_scheduler(job, schedule_hours: int) -> None:  # pragma: no cover
    """Block on the hourly scheduler. Not covered, and deliberately thin.

    `requirements-dev.txt` excludes apscheduler by design and CI installs only the dev
    requirements, so the suite cannot import this. Everything decidable without
    apscheduler — the slot arithmetic, the tick, the `--run-now` sequencing — is tested
    through `slot_due`, `pass_interval` and `main` instead; what is left here is wiring.
    `schedule_hours` is the interval at start, for the startup line only: `job` (main's
    tick) reads the stored interval at every firing.
    """
    from apscheduler.schedulers.blocking import BlockingScheduler
    from apscheduler.triggers.cron import CronTrigger

    # Every hour, on the hour. `minute=0` is set EXPLICITLY: CronTrigger's default for a
    # field below the most significant one supplied happens to be 0, but that is a
    # field-ordering rule, not something readable at this call site, and the failure if
    # it ever changed is 60 ticks an hour.
    trigger = CronTrigger(minute=0)

    # basicConfig HERE, in the daemon branch only, so importing this module still
    # installs nothing. Without it APScheduler's misfire warnings, max-instances skips
    # and job tracebacks all fall to `logging.lastResort`: message only, level prefix, no
    # TIMESTAMP and no logger name. This is the handler the pass-skip warning wants.
    # It does NOT unify the streams: `lastResort` and a default `basicConfig` are both
    # StreamHandlers on stderr, and the pipeline still `print()`s to stdout. What this
    # buys is timestamps and provenance, which is what journald needs to interleave them.
    logging.basicConfig(level=logging.INFO,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    scheduler = BlockingScheduler()
    scheduler.add_job(
        job, trigger,
        # `max_instances` and `coalesce` are BOTH already APScheduler's defaults
        # (`BaseScheduler._configure`: `max_instances=1`, `coalesce=True`). They are
        # restated because each carries a cost if it ever silently changed — a second
        # concurrent pass re-spends paid quota, and un-coalesced catch-up would fire one
        # queued tick per missed hour after a suspend. Neither line changes behavior today.
        max_instances=1,
        coalesce=True,
        # THIS is the only non-default here. APScheduler's is ONE SECOND, so any tick the
        # host was busy through is dropped silently. Just under an hour, so a late tick
        # still runs inside the hour it was scheduled for. A host resuming an hour or more
        # past a slot runs no catch-up pass: it waits for the next slot.
        misfire_grace_time=MISFIRE_GRACE_S,
    )

    # Say the schedule out loud. A freshly started daemon is otherwise indistinguishable
    # from a hung one for up to `schedule_hours`. The timezone matters as much as the
    # hours: it comes from `tzlocal`, so a UTC host would quietly defeat the whole point
    # of wall-clock slots — set `TZ=` to fix it without touching code.
    print(f"[schedule] passes at {cron_hours(schedule_hours)}:00 {trigger.timezone} "
          f"(every {schedule_hours}h, wall-clock; the interval is re-read every hour)",
          flush=True)
    scheduler.start()


def main(argv=None) -> None:
    # Load .env BEFORE the parser is built: the argparse default for --db reads
    # os.environ, so a .env value
    # has to be in os.environ by the time add_argument runs. setdefault = a real process
    # env var (e.g. a shell-exported DB_PATH) still wins and an explicit CLI flag
    # still overrides; --env is peeked first so a custom path is honored.
    pre = argparse.ArgumentParser(add_help=False)
    pre.add_argument("--env", default=".env")
    env = load_env(pre.parse_known_args(argv)[0].env)
    for key, value in env.items():
        if key in _ENV_ARGPARSE_KEYS:
            os.environ.setdefault(key, value)

    parser = argparse.ArgumentParser(description="Job-hunt pipeline worker")
    parser.add_argument("--once", action="store_true", help="run a single pass and exit")
    parser.add_argument("--run-now", action="store_true",
                        help="daemon mode only: run one pass at launch even when one "
                             "started within the last interval, then keep the wall-clock "
                             "schedule")
    parser.add_argument("--fetch-only", action="store_true",
                        help="run fetch/feed/expire then stop, before any requirements call "
                             "(quota-free board refresh)")
    parser.add_argument("--test-connection", action="store_true",
                        help="check the providers a pass would use (stored, else typed) "
                             "with one minimal call per stage, print ok or a closed "
                             "category per stage, and exit (non-zero on a failure). "
                             "Makes real provider calls")
    parser.add_argument("--env", default=".env")
    # No install step creates ../web/prisma/applications.db: set DB_PATH (or --db) to the
    # shared db/applications.db (SETUP Path A).
    parser.add_argument("--db",
                        default=os.environ.get("DB_PATH", "../web/prisma/applications.db"))
    # The runtime settings flags below are the fallback layer: a value stored in the web
    # (the runtime_settings row) beats them at the start of every pass, and the pass
    # prints one line naming each one it overrides. --ignore-db-settings runs on them.
    parser.add_argument("--ignore-db-settings", action="store_true",
                        help="ignore the runtime settings stored in the web and run on "
                             "the command-line values (a measured run)")
    parser.add_argument("--model",
                        help=f"Ollama model tag used for the requirements stage (default "
                             f"{DEFAULT_OLLAMA_MODEL})")
    parser.add_argument("--provider-backend",
                        help="the default provider's backend, for both stages. No "
                             "default: with none stored and none given, the pass fails "
                             "settings_invalid. 'none' runs the deterministic gates "
                             "only and is LOW RECALL on sponsorship")
    parser.add_argument("--provider-model",
                        help="model for the provider backend (Codex defaults to "
                             "gpt-5.6-luna)")
    parser.add_argument("--provider-effort", choices=EFFORT_VALUES,
                        help="Codex reasoning effort (default medium)")
    parser.add_argument("--requirements-call-cap", type=int,
                        help="maximum provider calls per requirements pass (unset = no cap; "
                             "must be positive)")
    parser.add_argument("--triage-backend",
                        help="the provider of triage, which runs on every confirmed pass: "
                             "openrouter-native (the JEV provider, measured, paid, needs an "
                             "OpenRouter key) or extract (the default provider answers the "
                             "same packs; UNVALIDATED, no USD cap). Unset: extract")
    parser.add_argument("--triage-limit", type=int,
                        help="max postings the triage stage assesses per pass (unset = no "
                             "cap)")
    parser.add_argument("--triage-spend-cap-usd",
                        help="stop the triage stage once a pass has spent this much (USD; "
                             "unset = no cap; refused with --triage-backend extract)")
    parser.add_argument("--requirements-workers", type=int, default=0,
                        help="concurrent requirements-stage calls (0 = 1)")
    for arg in (sys.argv[1:] if argv is None else argv):
        old = arg.split("=", 1)[0]
        if old in RETIRED_FLAGS:
            parser.error(f"{old} was renamed: use {RETIRED_FLAGS[old]}")
        if old in REMOVED_FLAGS:
            parser.error(f"{old} was removed: {REMOVED_FLAGS[old]}")
    args = parser.parse_args(argv)
    # A retired environment name (#252, #316) refuses the start: ignored, it would let a
    # stage run on another provider, and a verdict is stored once.
    stale = settings_mod.retired_env(env, os.environ)
    if stale:
        raise SystemExit("[settings] the worker did not start: " + "; ".join(stale))
    # Checked here rather than by argparse `choices`, so a retired value names its
    # replacement.
    if args.provider_backend is not None and args.provider_backend not in PROVIDERS:
        hint = (f"; use --provider-backend {RETIRED[args.provider_backend]}"
                if args.provider_backend in RETIRED else "")
        parser.error(f"unknown provider backend {args.provider_backend!r} "
                     f"(want one of {', '.join(PROVIDER_BACKENDS)}){hint}")
    if (args.provider_backend is not None and PROVIDERS[args.provider_backend].model_required
            and not args.provider_model):
        parser.error(f"--provider-backend {args.provider_backend} needs --provider-model")

    # `--run-now` forces the daemon's launch pass; `--once` runs a pass and exits. Asking
    # for both is asking for two different programs, and the likely intent (just run one
    # pass) is exactly `--once`. Fail rather than silently picking one.
    if args.run_now and args.once:
        parser.error("--run-now is for daemon mode: it runs one pass and then STAYS on "
                     "the schedule. For a single pass that exits, use --once alone.")

    if not args.fetch_only and args.requirements_call_cap is not None and args.requirements_call_cap <= 0:
        parser.error("--requirements-call-cap must be a positive provider-call cap")
    if args.requirements_workers < 0:
        parser.error("--requirements-workers must be >= 0 (0 selects the default)")
    if args.provider_effort and args.provider_effort not in EFFORT_VALUES:
        parser.error("--provider-effort must be one of " + ", ".join(EFFORT_VALUES))

    if args.triage_backend is not None and args.triage_backend not in TRIAGE_BACKENDS:
        parser.error(f"--triage-backend must be one of {', '.join(TRIAGE_BACKENDS)}")
    if args.triage_backend == "extract" and args.provider_backend == "none":
        parser.error("--triage-backend extract needs a provider backend other than none")
    if args.triage_backend == "extract" and args.triage_spend_cap_usd is not None:
        parser.error("--triage-spend-cap-usd does not apply to --triage-backend extract (no cost "
                     "is reported); cap it with --triage-limit")
    if args.triage_limit is not None and args.triage_limit <= 0:
        parser.error("--triage-limit must be positive")
    if args.triage_spend_cap_usd is not None:
        try:
            args.triage_spend_cap_usd = Decimal(args.triage_spend_cap_usd)
        except ArithmeticError:
            parser.error("--triage-spend-cap-usd must be a number")
        if not (args.triage_spend_cap_usd.is_finite() and args.triage_spend_cap_usd > 0):
            parser.error("--triage-spend-cap-usd must be a positive finite number")

    flags = _typed_flags(
        env, provider_backend=args.provider_backend, provider_model=args.provider_model,
        ollama_model=args.model, provider_effort=args.provider_effort,
        triage_backend=args.triage_backend, requirements_call_cap=args.requirements_call_cap,
        requirements_workers=args.requirements_workers, triage_limit=args.triage_limit,
        triage_spend_cap_usd=args.triage_spend_cap_usd)
    if args.test_connection:
        print("test connection: one minimal call per stage")
        if not _print_check(check_providers(args.db, env=env, flags=flags,
                                            ignore_db=args.ignore_db_settings)):
            raise SystemExit(1)
        return

    def once(foreground: bool = False):
        # The predicate is "does a refused pass kill the caller", and it is passed
        # EXPLICITLY rather than inferred from `args.once`, because `--run-now` is neither
        # a hand run nor a scheduled firing and inference gets it wrong in the expensive
        # direction. Only a FOREGROUND `--once` exits non-zero, so a wrapper script sees
        # the refusal. Everything in daemon mode — the `--run-now` startup pass and every
        # scheduled slot — logs and carries on, because a daemon that dies because someone
        # happened to be running a pass by hand is worse than a daemon that skips one.
        # A whole pass runs under the lock for THIS db. APScheduler's max_instances=1 stops
        # the scheduler overlapping ITSELF, but not a hand-run pass landing inside a
        # scheduled one — likelier the higher the cadence, and a duplicated pass
        # re-spends provider quota.
        try:
            with pass_lock(db_path=args.db):
                run_once(db_path=args.db, env=env, ollama_model=args.model,
                         provider_backend=args.provider_backend,
                         provider_model=args.provider_model,
                         provider_effort=args.provider_effort,
                         requirements_call_cap=args.requirements_call_cap,
                         fetch_only=args.fetch_only,
                         requirements_workers=args.requirements_workers,
                         triage_limit=args.triage_limit,
                         triage_spend_cap_usd=args.triage_spend_cap_usd,
                         triage_backend=args.triage_backend,
                         ignore_db_settings=args.ignore_db_settings)
        except settings_mod.SettingsInvalid as exc:
            # The pass record already says `failed / settings_invalid`. A hand run exits
            # non-zero with the setting named; the daemon logs it and waits for the next
            # slot, by which time the web may have fixed it.
            message = f"[settings] the pass did not run: {exc}"
            if foreground:
                raise SystemExit(message) from None
            print(message, flush=True)
        except PassInProgress as exc:
            # A hand run exits non-zero so a wrapper script sees the refusal; a
            # scheduled firing skips this slot and waits for the next one. Neither
            # queues, blocks, or runs a partial pass.
            if foreground:
                raise SystemExit(str(exc)) from None
            # `logging`, not `print`: this and APScheduler's own misfire and
            # max-instances warnings are the same signal — "a pass did not run" — and
            # APScheduler emits its half through `logging`, so one handler carries both.
            # `_run_scheduler` installs that handler; a bare import still installs none,
            # so calling this outside the daemon falls to `logging.lastResort`.
            logging.warning("skipping this pass: %s", exc)

    if args.once:
        once(foreground=True)
        return

    conn = db.connect(args.db)
    try:
        # A schema this worker does not write (no worker_runs, no failed_attempts, a
        # database from before v2.0.0) would fail each slot while the daemon looked alive, or pay for a
        # triage call it then cannot store. Refuse to start instead.
        problem = db.schema_problem(conn)
        if problem:
            raise SystemExit(f"{args.db}: the schema is not this worker's: {problem}. "
                             "Then restart.")
        try:
            interval = pass_interval(conn, ignore_db=args.ignore_db_settings)
        except Exception as exc:
            # An unattended daemon that dies here would otherwise leave only "no pass
            # started": record it as a failed pass with its category first.
            _record_startup_failure(conn, args, exc)
            raise
        last_started = db.last_pass_started(conn)
        last_evaluating = db.last_pass_started(conn, count_fetch_only=args.fetch_only)
        confirmed_at = db.profile_confirmed_at(conn)
    finally:
        conn.close()

    # The launch pass: a new install judges postings without a second command, and a
    # restart loop costs at most one pass per interval, because any pass that started
    # within the last interval and may have done work waits out the slots instead.
    # `--run-now` runs one regardless; a confirmation newer than the last pass runs one.
    # The web's "Test connection" requests and MCP add_source's board checks are answered
    # within seconds, beside the pass schedule (a pass need not be running), each on its
    # own thread so a slow board never holds a connection test.
    _start_check_loop(lambda: answer_connection_tests(
        args.db, env=env, flags=flags, ignore_db=args.ignore_db_settings))
    _start_check_loop(lambda: answer_board_checks(args.db))
    try:
        launch = (args.run_now or launch_due(last_started, _clock(), interval)
                  or catch_up_due(confirmed_at, last_evaluating))
    except MalformedStoredTime as exc:
        # As at a tick: no pass, logged, and the daemon stays up so connection tests and
        # board checks are still answered. Each tick logs it again until it is fixed.
        logging.error("no pass at launch: %s", exc)
    else:
        if launch:
            once()
        else:
            print(f"[schedule] no pass at launch: the last one started at {last_started}, "
                  f"within {interval}h (--run-now runs one)", flush=True)

    def tick():
        # The hourly trigger's job. The interval is read at every tick, so a change in
        # the web applies from the next hour with no restart; a skipped hour writes no
        # pass record. A slot right after a pass is skipped (`slot_taken`); a profile
        # confirmed since the last pass gets one at any tick (`catch_up_due`), and so does
        # an install with no counted pass yet (its launch pass failed `settings_invalid`
        # before the provider was set), and one with no posting stored and a board never
        # fetched that was added since the last counted pass started (a fetch, failed or
        # not, records it, and a pass killed before reaching it had it on its watchlist,
        # so once per board). The first fetch never waits for a slot. An off-slot pass
        # that would fail as the newest row already records (still no provider) is not
        # run: the failure is recorded once, and the slots still run. A fetch-only pass
        # counts against none of these in an evaluating daemon. A malformed stored time
        # runs no pass and is logged each hour (data integrity: fail loud).
        conn = db.connect(args.db)
        try:
            hours = pass_interval(conn, ignore_db=args.ignore_db_settings)
            last = db.last_pass_started(conn, count_fetch_only=args.fetch_only)
            confirmed = db.profile_confirmed_at(conn)
            try:
                catch_up = catch_up_due(confirmed, last)
                taken = slot_taken(last, _clock(), hours)
            except MalformedStoredTime as exc:
                logging.error("no pass this hour: %s", exc)
                return
            first_fetch = last is None or db.first_fetch_owed(
                conn, count_fetch_only=args.fetch_only)
            slot = slot_due(_local_hour(), hours)
            recorded = (catch_up or first_fetch) and not slot and _no_work_failure_recorded(
                conn, flags, fetch_only=args.fetch_only, ignore_db=args.ignore_db_settings)
        finally:
            conn.close()
        if recorded:
            print(f"[schedule] the last pass failed {recorded} and would again: no "
                  "off-slot pass", flush=True)
        elif catch_up:
            print(f"[schedule] the profile was confirmed at {confirmed}, after the last "
                  "pass: running one now", flush=True)
            once()
            return
        elif first_fetch:
            print("[schedule] the first fetch has not run yet: running a pass now", flush=True)
            once()
            return
        if not slot:
            return
        if taken:
            print(f"[schedule] slot skipped: a pass started at {last}, within "
                  f"min(1h, {hours}h/2)", flush=True)
            return
        once()

    _run_scheduler(tick, interval)


if __name__ == "__main__":
    main()
