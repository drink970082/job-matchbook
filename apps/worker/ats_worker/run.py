"""Entrypoint: wire real adapters and run the pipeline once or on a schedule.

WHY the env/adapter wiring lives only here: every other module is pure and
injected, so this is the single place that knows about secrets and external
services. `run_once` reads the stored settings, profile and watchlist, and builds the
worker callables from them, calling the pipeline stages in order (fetch, feed, expire,
requirements, triage).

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
import re
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, tzinfo
from decimal import Decimal
from pathlib import Path

import requests

from . import config as config_mod
from . import db, triage, pipeline, profile, provider_check
from . import settings as settings_mod
from .fetch import board_has_listings, fetch_company, fetch_one_company, pass_boundary
from .feed import embedded_gh, simplify
from .providers import PROVIDERS, make_extractor
from .requirements import evaluate_requirements
from .requirements.errors import ModelResponseError, provider_failure_category
from .source_check import verify_board


def capture_usage(*args, **kwargs):
    from .usage import capture_usage as capture
    return capture(*args, **kwargs)


# The subscription quota snapshot, next to the shared DB; the web's /api/quota reads it.
QUOTA_FILE = "quota.json"


def _watch_login(extract, backend: str, logins: dict):
    """`extract`, with what its calls say about the login of a subscription CLI kept in
    `logins[backend]`: True after an answer, False after a failure for the login. The last
    word stands; any other failure says nothing, nor does a 403, which can be about the plan.
    Any other provider's is returned as it is."""
    if extract is None or not PROVIDERS[backend].quota:
        return extract

    def watched(*args, **kwargs):
        try:
            out = extract(*args, **kwargs)
        except Exception as exc:
            if provider_failure_category(exc) == "provider_auth" \
                    and not getattr(exc, "forbidden", False):
                logins[backend] = False
            raise
        logins[backend] = True
        return out
    return watched


def _capture_quota(db_path, backend: str, logged_in: bool | None) -> None:
    """Refresh the quota bar (and its re-login notice) for a subscription the pass used:
    one free GET, best effort by contract. No-op for any other provider."""
    if backend in PROVIDERS and PROVIDERS[backend].quota:
        capture_usage(os.path.join(os.path.dirname(os.path.realpath(db_path)), QUOTA_FILE),
                      backend, logged_in)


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
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(_clock()))


def run_once(*, db_path, settings: settings_mod.Settings | None = None) -> None:
    """Run fetch -> feed -> expire -> requirements -> triage exactly once (both stages run
    once the profile is confirmed). The requirements stage never sees the résumé or profile;
    triage through `extract` sends the triage profile and the highest degree to its provider.

    The runtime settings are the stored `runtime_settings` row, read at the start of this
    pass, else the defaults (settings.resolve). No stored provider, or an invalid
    combination, fails the pass as `settings_invalid` before anything is fetched.
    `settings` replaces the row: only tests pass it, for the provider `none`.

    Each posting is evaluated once (#225), whatever its age: the stages take only pending
    postings, each result records the profile version, and a profile edit re-queues
    only a posting still waiting for triage, when it changed a requirement (#470). A posting stays in progress until triage judges it or fails for good on it
    (#317); a pass on which triage cannot run leaves it waiting, counted in the pass record."""
    conn = db.connect(db_path)
    run_id = uncaptured = None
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
        run_id = db.start_pass(conn, now=now,
                               config=_pass_config(None, requirements=None, triage=None))
        st = settings or settings_mod.resolve(
            db.get_runtime_settings(conn), requirements=True, triage=True)
        for name in st.uncapped:
            print(f"[settings] WARNING {name} is unset: a metered provider runs with no "
                  "cap this pass (set the cap in the web)")
        req = st.requirements
        requirements_cfg = {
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
                    feed_fn=simplify.fetch,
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
        closure_counts: dict = {}
        gone = pipeline.run_expire(
            conn, now=now, counts=closure_counts,
            detail_fetch_fn=lambda s, sl, e, n: fetch_one_company(
                s, sl, e, n, session=_feed_session(), timeout=_FEED_TIMEOUT))
        record("closures", closure_counts)
        if gone:
            print(f"expired {gone} dead posting(s)")

        # The confirmation gate (#227): until the operator confirms the profile (the web
        # setup checklist, after reading the intake summary), a pass fetches and applies the
        # scope only. No model stage is built or called; the postings stay in progress, and
        # the first confirmed pass evaluates them. The pass records what the current
        # requirements would cut among them (a dry run). The confirmation is the one
        # read with the profile at the start: a profile confirmed since then waits for the
        # catch-up pass (`pass_due`), which reads it.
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
        logins: dict[str, bool] = {}
        requirements_extract = _watch_login(make_extractor(
            req.backend, env=settings_mod.stage_env(req, secrets), http=requests,
            model=req.model, effort=req.effort), req.backend, logins)

        def requirements_only_fn(posting):
            return evaluate_requirements(posting, extract=requirements_extract,
                                         candidate=candidate)

        record("requirements", pipeline.run_requirements(
            conn, now=now, requirements_fn=requirements_only_fn, extract=requirements_extract,
            candidate=candidate, backend=req.backend, model=req.model,
            effort=req.effort, limit=st.requirements_call_cap,
            requirements_workers=st.requirements_workers, clock=_now,
            profile_version=version))
        # One capture for each subscription, after the last stage that calls it: only a call
        # renews the claude token, and only calls tell a logout from a token that ran out.
        shared = tri is not None and tri.backend == req.backend
        if shared:
            uncaptured = req.backend
        else:
            _capture_quota(db_path, req.backend, logins.get(req.backend))
        # Triage runs on every confirmed pass (#317). When it cannot (nothing in the profile
        # to judge against, no key, a dead endpoint), the stage is skipped
        # with its reason, and the postings it would judge wait, counted.
        max_usd = (Decimal("Infinity") if st.triage_spend_cap_usd is None
                   else st.triage_spend_cap_usd)
        if tri is None:
            print("[triage] no provider; skipping triage this pass")
            triaged = {"skipped": "no_provider"}
        elif native:
            key = settings_mod.stage_env(tri, secrets).get("OPENROUTER_API_KEY", "")
            triaged = _run_triage(conn, prof, key=key, limit=st.triage_limit,
                               max_usd=max_usd, now=now)
        else:
            extract = requirements_extract if tri == req else _watch_login(make_extractor(
                tri.backend, env=settings_mod.stage_env(tri, secrets), http=requests,
                model=tri.model, effort=tri.effort), tri.backend, logins)
            triaged = _run_triage_extract(
                conn, prof, extract=extract, limit=st.triage_limit, now=now,
                model=f"extract:{triage.EXTRACT_PROMPT_VERSION}:{tri.backend}:"
                      f"{tri.model}:{tri.effort}:jd{triage.MAX_DESCRIPTION_CHARS}")
        record("triage", _waiting(conn, triaged))
        # A skipped triage stage used no provider; the requirements stage did use a shared one.
        uncaptured = None
        if shared or (tri is not None and "skipped" not in triaged):
            _capture_quota(db_path, tri.backend, logins.get(tri.backend))
        db.finish_pass(conn, run_id, now=_now(), counts=counts)
    except BaseException as exc:
        if run_id is not None:
            try:
                db.fail_pass(conn, run_id, now=_now(), category=_pass_failure_category(exc))
            except Exception:  # noqa: BLE001 - the original error matters more
                pass  # the row stays `running`; the next pass marks it abandoned
        if uncaptured and isinstance(exc, Exception):       # triage raised; not on Ctrl-C
            _capture_quota(db_path, uncaptured, logins.get(uncaptured))
        raise
    finally:
        pass_boundary(started=False)   # also when the pass died before run_expire said so
        conn.close()


GATE_SKIPPED = "profile not confirmed"

# A pass that fails one of these stops before any fetch or provider call.
NO_WORK_FAILURES = ("settings_invalid", "profile_invalid")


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
        print("[triage] no OpenRouter key is stored (set it in the web: Settings, AI "
              "provider, Keys); skipping the triage stage this pass")
        return {"skipped": "no_api_key"}
    inputs = _triage_inputs(prof)
    if inputs is None:
        return {"skipped": "no_profile"}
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
        triage_fn=lambda posting: triage.judge(posting, inputs=inputs, post=client.post,
                                               resolved_model=resolved))
    return {**tally, "model": resolved}


def _run_triage_extract(conn, prof, *, extract, limit: int | None, model: str, now: str) -> dict:
    """`extract`: the packs through a requirements-stage provider. `model` names the
    backend, model and effort and is recorded on each verdict (provenance, never compared).
    The seam reports no cost: the triage limit is the only cap (unset = none)."""
    inputs = _triage_inputs(prof)
    if inputs is None:
        return {"skipped": "no_profile"}
    if _context_too_large(inputs, extract=True):
        return {"skipped": "context_too_large"}
    print(f"[triage] backend {model} (UNVALIDATED; no cost reported, the triage limit caps "
          "postings)")
    tally = pipeline.run_triage(
        conn, now=now, model=model, limit=limit, max_usd=Decimal("Infinity"), clock=_now,
        profile_version=prof.version if prof else None,
        candidate=prof.requirements_candidate() if prof else None,
        triage_fn=lambda posting: triage.judge_extract(posting, inputs=inputs, extract=extract))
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


def _triage_inputs(prof):
    """The triage inputs from the candidate profile, or None (logged, skipped `no_profile`)
    when triage has nothing to judge against."""
    texts = prof.triage_texts() if prof else None
    if texts is None:
        print("[triage] the candidate profile has no target role; skipping triage this pass, "
              "its postings wait (set one in Settings or with set_candidate_profile)")
        return None
    return triage.inputs_from_texts(texts)


def _record_startup_failure(conn, db_path, exc: BaseException) -> None:
    """The daemon's startup check failed: write a pass record and fail it with the
    category, under the pass lock (so start_pass may abandon a killed pass's row, as a
    pass does). Best effort: a held lock means a live pass, which records its own.

    A restart loop (systemd `Restart=always`) repeats the same failure every few
    seconds, so it is recorded once: nothing is written while the newest row is
    already `failed` with this category. A different category, or a pass in between,
    records again."""
    category = _pass_failure_category(exc)
    try:
        with pass_lock(db_path=db_path):
            if db.latest_pass_failure(conn) == category:
                print(f"[startup] failed again ({category}); already in the pass record",
                      flush=True)
                return
            run_id = db.start_pass(conn, now=_now(),
                                   config=_pass_config(None, requirements=None, triage=None))
            db.fail_pass(conn, run_id, now=_now(), category=category)
    except Exception as rec:  # noqa: BLE001 - the startup error is the one to raise
        print(f"[startup] the failure was not recorded in the pass record: {rec}", flush=True)


def _no_work_failure_recorded(conn) -> str | None:
    """The category a pass would fail with before any work (`settings_invalid`,
    `profile_invalid`), when the newest pass row already records that failure; else
    None. Checks the settings and the profile as `run_once` reads them."""
    latest = db.latest_pass_failure(conn)
    if latest not in NO_WORK_FAILURES:
        return None
    try:
        settings_mod.resolve(db.get_runtime_settings(conn), requirements=True, triage=True)
        profile.load(conn)
    except (settings_mod.SettingsInvalid, profile.ProfileError) as exc:
        category = _pass_failure_category(exc)
        return category if category == latest else None
    return None


def _pass_config(scope, *, requirements: dict | None, triage: dict | None,
                 settings=None) -> dict:
    """The effective runtime config a pass records (pass_records.config_json). Built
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
            # The caps a metered stage ran without.
            "uncapped": list(settings.uncapped)}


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


def check_providers(db_path, *, http=requests, build=None) -> list[dict]:
    """Test connection (#253): one minimal call per stage under the settings a pass
    would resolve, through the adapter a pass builds (`make_extractor`, or the
    OpenRouter transport for `openrouter-native`) and with the key a pass would send."""
    conn = db.connect(db_path)
    try:
        row = db.get_runtime_settings(conn)
        secrets = _read_secrets(conn)
    finally:
        conn.close()
    build = build or make_extractor

    def call(_stage, provider):
        if provider.backend == settings_mod.OPENROUTER_NATIVE:
            key = settings_mod.stage_env(provider, secrets).get("OPENROUTER_API_KEY", "")
            if not key:
                raise ModelResponseError("no OpenRouter key", category="provider_auth")
            client = triage.OpenRouterClient(http, key)
            client.check_key()
            client.resolve_model()
            return
        extract = build(provider.backend, env=settings_mod.stage_env(provider, secrets),
                        http=http, model=provider.model, effort=provider.effort)
        extract(provider_check.PROMPT, provider_check.SCHEMA)

    return provider_check.check(row, call=call)


# A request older than this is left unanswered: the web stops waiting after two minutes.
CHECK_WINDOW_S = 120
CHECK_POLL_S = 5
# Requests older than this are deleted.
CHECK_KEEP_S = 86400


def answer_connection_tests(db_path, *, http=requests, build=None, now=None) -> int:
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
        result = check_providers(db_path, http=http, build=build)
        db.finish_connection_tests(conn, ids, result, now=_now())
        return len(ids)
    finally:
        conn.close()


# The web's add_source waits 40 s for an answer (apps/web/src/lib/board-check.ts).
BOARD_CHECK_WINDOW_S = 40


def answer_board_checks(db_path, *, has_listings=None, now=None) -> int:
    """Answer the pending board checks of the web's MCP add_source and Sources tab (#231,
    #257, #415): read each board's list once through its adapter
    (`source_check.verify_board`, no detail call) and store why it must not be added, None
    when it lists a posting. Returns how many were answered. Each is claimed before its
    fetch, so an answer that cannot be written is not fetched again; checks older than a
    day are deleted. The queue is read again after each answer: add_source may be waiting
    on a request that came meanwhile."""
    clock = time.time if now is None else lambda: now
    stamp = lambda t: time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(t))  # noqa: E731
    has_listings = has_listings or board_has_listings
    conn = db.connect(db_path)
    try:
        db.prune_board_checks(conn, before=stamp(clock() - CHECK_KEEP_S))
        answered = 0
        while rows := db.pending_board_checks(conn, since=stamp(clock() - BOARD_CHECK_WINDOW_S)):
            row = rows[0]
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


class UnusableStoredTime(ValueError):
    """A stored time the schedule cannot decide on: it does not parse, or the last pass
    started in the future."""


def _epoch(stamp: str | None) -> float | None:
    """Epoch seconds of a stored ISO-8601 stamp; None when absent. A malformed one raises
    (data integrity: fail loud): read as absent it would mean "no pass ever ran", and run a
    pass at every tick."""
    if stamp is None:
        return None
    try:
        return datetime.fromisoformat(stamp).timestamp()
    except (TypeError, ValueError):
        raise UnusableStoredTime(
            f"a stored time does not parse: {stamp!r} (pass_records.started_at or "
            "candidate_profile.confirmed_at); correct or delete that row") from None


def _interval_passed(last: float, now: float, hours: int, tz: tzinfo | None) -> bool:
    """Whether `now` is in a clock hour at least `hours` after the one the last pass started
    in. Whole clock hours, because the ticks are hourly: a pass that started seconds (or,
    after a suspend, minutes) past its tick is due again at that same hour, so no delay adds
    up. Hours of the local clock, so a daily pass keeps its hour and each date gets one
    across a daylight saving change. A next tick that is in a later clock hour can still be
    too near (an interval of 1h after a launch at 09:55, or 2h in the night the clock goes
    forward), so half the interval must have passed as well."""
    def hour(t: float) -> datetime:
        return datetime.fromtimestamp(t, tz).replace(minute=0, second=0, microsecond=0,
                                                     tzinfo=None)
    return (hour(now) - hour(last) >= timedelta(hours=hours)
            and now - last >= hours * 3600 / 2)


def last_counted_start(conn) -> str | None:
    """When the newest pass that may have done work started: a pass that failed with a
    `NO_WORK_FAILURES` category does not count. None with no such pass."""
    return db.last_pass_started(conn, except_failures=NO_WORK_FAILURES)


def first_fetch_owed(conn) -> bool:
    """No posting is stored and a board the next pass would fetch (`db.get_watchlist`) has
    no fetch record yet and was added no earlier than the newest counted pass started
    (`last_counted_start`). A fetch writes
    `last_fetch_status` whether it succeeds or fails, and a pass that started after the
    board was added had it on its watchlist even if it was killed before reaching it, so
    each added board is owed at most one pass. Both times are UTC ISO strings compared as
    text: canonical `...T..:..:..sssZ`, and a legacy `+00:00` row orders the same to the
    second (only within one second can the two forms compare out of order)."""
    if db.has_postings(conn):
        return False
    unfetched = db.unfetched_boards(conn, added_since=last_counted_start(conn) or "")
    return bool(unfetched) and any(
        (c["source"], c["slug"]) in unfetched for c in db.get_watchlist(conn))


def pass_due(now: float, hours: int, *, last_started: str | None,
             confirmed_at: str | None = None, first_fetch_owed: bool = False,
             recorded_failure: str | None = None, run_now: bool = False,
             tz: tzinfo | None = None) -> tuple[bool, str]:
    """Whether the daemon runs a pass at `now`, and why. The one schedule rule, asked at
    launch and at every hourly tick; the first line that applies decides.

    `last_started` is the newest counted pass (`last_counted_start`), whatever became of
    it, so a pass that crashed or was killed waits out the interval too. `recorded_failure`
    is the category a pass would fail with before any work when the newest row already
    records it. `tz` is the zone the hours are counted in, None for the process's."""
    if run_now:
        return True, "--run-now"
    last, confirmed = _epoch(last_started), _epoch(confirmed_at)
    if last is not None and last > now:
        # No interval can be measured from it, and a pass run now would leave it the newest
        # start: every later tick would run one more.
        raise UnusableStoredTime(
            f"the last pass started in the future ({last_started}): the clock was wrong then "
            "or is wrong now. No pass runs before that time, and the interval counts from it; "
            "to run one sooner, correct the clock, or correct or delete that pass_records row")
    if recorded_failure:
        return False, f"the last pass failed {recorded_failure} and the next one would too"
    if last is None:
        return True, "no pass has run yet"
    # A confirmation in the future waits: no pass can start after it, so it would be due at
    # every tick.
    if confirmed is not None and last < confirmed <= now:
        return True, f"the profile was confirmed at {confirmed_at}, after the last pass"
    if first_fetch_owed:
        return True, "a board is waiting for its first fetch"
    if _interval_passed(last, now, hours, tz):
        return True, f"the last one started at {last_started} and the interval is {hours}h"
    return False, f"the last one started at {last_started}, within the {hours}h interval"


def next_pass_at(now: float, hours: int, *, tz: tzinfo | None = None, **state) -> float | None:
    """When the first hourly tick after `now` that runs a pass is, if nothing changes; None
    when no tick will (a recorded failure). `state` is `pass_due`'s. No pass runs before a
    last start in the future, so the ticks are asked from there."""
    t = int(max(now, _epoch(state["last_started"]) or now))
    for _ in range(48):         # past the longest wait: a day, and an hour for a clock change
        local = datetime.fromtimestamp(t, tz)
        t += 3600 - local.minute * 60 - local.second
        if datetime.fromtimestamp(t, tz).minute:
            continue            # a half-hour clock change: the next :00 is another step away
        if pass_due(t, hours, tz=tz, **state)[0]:
            return t
    return None


def _clock() -> float:
    """Epoch seconds; the daemon's clock, replaced in tests."""
    return time.time()


_last_schedule_problem: list = [None]


def pass_interval(conn) -> int:
    """The pass interval the daemon schedules on, read at every tick: the stored value,
    else the default. A stored row the pass would refuse, on any setting (the interval
    or another, such as a provider), leaves the default; the next pass then fails
    `settings_invalid` naming it. The fallback is printed once per distinct problem,
    not at every hourly tick."""
    try:
        hours = settings_mod.resolve(
            db.get_runtime_settings(conn), requirements=False, triage=False).pass_interval_hours
        _last_schedule_problem[0] = None
        return hours
    except settings_mod.SettingsInvalid as exc:
        if str(exc) != _last_schedule_problem[0]:
            _last_schedule_problem[0] = str(exc)
            print(f"[schedule] {exc}; scheduling every "
                  f"{config_mod.DEFAULT_SCHEDULE_HOURS}h", flush=True)
        return config_mod.DEFAULT_SCHEDULE_HOURS


# The most a tick may start late (a suspend, a busy host) and still run. A later one is
# dropped; the next is under an hour away.
MISFIRE_GRACE_S = 3599


def _run_scheduler(job) -> None:  # pragma: no cover
    """Block on the hourly scheduler. Not covered, and deliberately thin.

    `requirements-dev.txt` excludes apscheduler by design and CI installs only the dev
    requirements, so the suite cannot import this. Everything decidable without
    apscheduler — the schedule rule, the tick, the `--run-now` sequencing — is tested
    through `pass_due`, `pass_interval` and `main` instead; what is left here is wiring.
    `job` (main's tick) decides at every firing whether a pass runs.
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
        # host was busy through is dropped silently. After a suspend the missed ticks
        # coalesce into the newest, which is under an hour old, so one pass runs.
        misfire_grace_time=MISFIRE_GRACE_S,
    )

    scheduler.start()


def main(argv=None) -> None:
    # --env is read first: the file gives --db its default. DB_PATH is the only name read
    # from it, and nothing from it enters os.environ, which the CLI providers inherit.
    pre = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    pre.add_argument("--env", default=".env")
    env_file = load_env(pre.parse_known_args(argv)[0].env)

    # allow_abbrev=False: an abbreviation is an unknown flag too, never read as another one.
    # exit_on_error=False: argparse's own message quotes the value in `--once=<value>`.
    parser = argparse.ArgumentParser(
        description="Job-hunt pipeline worker. The AI provider, models, keys, caps and "
                    "sources are set in the web (Settings), not here.",
        allow_abbrev=False, exit_on_error=False)
    parser.add_argument("--once", action="store_true", help="run a single pass and exit")
    parser.add_argument("--run-now", action="store_true",
                        help="daemon mode only: run one pass at launch even when none "
                             "is due, then one every interval from there")
    parser.add_argument("--test-connection", action="store_true",
                        help="check the providers a pass would use (stored in the web) "
                             "with one minimal call per stage, print ok or a closed "
                             "category per stage, and exit (non-zero on a failure). "
                             "Makes real provider calls")
    parser.add_argument("--env", default=".env")
    parser.add_argument("--db", default=os.environ.get("DB_PATH") or env_file.get("DB_PATH"),
                        help="the database the web uses; without it DB_PATH, from the "
                             "environment or else the --env file. There is no other default")
    try:
        args, unknown = parser.parse_known_args(argv)
    except argparse.ArgumentError as e:
        parser.error(f"{e.argument_name}: wrong use of this flag: it has a value it does not "
                     "take, or lacks the one it needs")
    if unknown:
        # A command line from before #417 still names a provider or a cap: refuse it, so no
        # pass runs on settings other than the ones it asks for. Only `--flag` words are
        # named: anything else may be a value, and a value may be a key.
        flags = [name for a in unknown
                 if re.fullmatch(r"--[A-Za-z][\w-]*", name := a.split("=", 1)[0])]
        parser.error(f"unrecognized arguments: {' '.join(flags) or 'a word that is no --flag'}. "
                     "The AI provider, models, effort, keys and caps are set in the web "
                     "(Settings, AI provider): remove these from the command line or the "
                     "service unit")
    if not args.db:
        # Before anything is opened: SQLite creates a file that is not there.
        parser.error("no database is named: set DB_PATH in apps/worker/.env or the "
                     "environment, or pass --db, to the path of the database the web uses")
    if not os.path.isfile(args.db):
        # Only the web creates the database (Prisma owns the schema).
        parser.error(f"there is no database file at {args.db}: name the one the web uses, or "
                     "create it first (`make db-push`)")
    # `--run-now` forces the daemon's launch pass; `--once` runs a pass and exits. Asking
    # for both is asking for two different programs, and the likely intent (just run one
    # pass) is exactly `--once`. Fail rather than silently picking one.
    if args.run_now and args.once:
        parser.error("--run-now is for daemon mode: it runs one pass and then STAYS on "
                     "the schedule. For a single pass that exits, use --once alone.")

    if args.test_connection:
        print("test connection: one minimal call per stage")
        if not _print_check(check_providers(args.db)):
            raise SystemExit(1)
        return

    def once(foreground: bool = False):
        # The predicate is "does a refused pass kill the caller", and it is passed
        # EXPLICITLY rather than inferred from `args.once`, because `--run-now` is neither
        # a hand run nor a scheduled firing and inference gets it wrong in the expensive
        # direction. Only a FOREGROUND `--once` exits non-zero, so a wrapper script sees
        # the refusal. Everything in daemon mode — the `--run-now` startup pass and every
        # scheduled one — logs and carries on, because a daemon that dies because someone
        # happened to be running a pass by hand is worse than a daemon that skips one.
        # A whole pass runs under the lock for THIS db. APScheduler's max_instances=1 stops
        # the scheduler overlapping ITSELF, but not a hand-run pass landing inside a
        # scheduled one — likelier the higher the cadence, and a duplicated pass
        # re-spends provider quota.
        try:
            with pass_lock(db_path=args.db):
                run_once(db_path=args.db)
        except settings_mod.SettingsInvalid as exc:
            # The pass record already says `failed / settings_invalid`. A hand run exits
            # non-zero with the setting named; the daemon logs it and checks every hour
            # whether the web has fixed it.
            message = f"[settings] the pass did not run: {exc}"
            if foreground:
                raise SystemExit(message) from None
            print(message, flush=True)
        except PassInProgress as exc:
            # A hand run exits non-zero so a wrapper script sees the refusal; a
            # scheduled firing skips this tick; the next one decides again. Neither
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
        # A schema this worker does not write (no pass_records, no failed_attempts, a
        # database from before v2.0.0) would fail each pass while the daemon looked alive, or pay for a
        # triage call it then cannot store. Refuse to start instead.
        problem = db.schema_problem(conn)
        if problem:
            raise SystemExit(f"{args.db}: the schema is not this worker's: {problem}. "
                             "Then restart.")
        try:
            pass_interval(conn)
        except Exception as exc:
            # An unattended daemon that dies here would otherwise leave only "no pass
            # started": record it as a failed pass with its category first.
            _record_startup_failure(conn, args.db, exc)
            raise
    finally:
        conn.close()

    # The web's "Test connection" requests and its board checks are answered
    # within seconds, beside the pass schedule (a pass need not be running), each on its
    # own thread so a slow board never holds a connection test.
    _start_check_loop(lambda: answer_connection_tests(args.db))
    _start_check_loop(lambda: answer_board_checks(args.db))

    def schedule() -> tuple[int, dict]:
        # Read at every tick, so a change in the web applies from the next hour, no restart.
        conn = db.connect(args.db)
        try:
            return pass_interval(conn), {
                "last_started": last_counted_start(conn),
                "confirmed_at": db.profile_confirmed_at(conn),
                "first_fetch_owed": first_fetch_owed(conn),
                "recorded_failure": _no_work_failure_recorded(conn)}
        finally:
            conn.close()

    def tick(launch: bool = False):
        # The hourly trigger's job, and the launch check. An unusable stored time runs no
        # pass and is logged each hour; the daemon stays up, so connection tests and board
        # checks are still answered.
        when = "at launch" if launch else "this hour"
        hours, state = schedule()
        try:
            due, why = pass_due(_clock(), hours, run_now=launch and args.run_now, **state)
        except UnusableStoredTime as exc:
            logging.error("no pass %s: %s", when, exc)
            return
        if due:
            print(f"[schedule] running a pass {when}: {why}", flush=True)
            once()
        elif launch or state["recorded_failure"]:
            print(f"[schedule] no pass {when}: {why}", flush=True)

    tick(launch=True)

    # Say when the next pass is: a daemon that waits is otherwise indistinguishable from a
    # hung one for up to a day.
    hours, state = schedule()
    try:
        at = next_pass_at(_clock(), hours, **state)
    except UnusableStoredTime:
        at = None                       # logged above, and again every hour
    expected = (time.strftime("next pass expected at %Y-%m-%d %H:%M %Z", time.localtime(at))
                if at else "no pass is expected until the problem above is fixed")
    print(f"[schedule] {expected} (every {hours}h; checked every hour on the hour)", flush=True)
    _run_scheduler(tick)


if __name__ == "__main__":
    main()
