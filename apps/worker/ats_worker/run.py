"""Entrypoint: wire real adapters and run the pipeline once or on a schedule.

WHY the env/adapter wiring lives only here: every other module is pure and
injected, so this is the single place that knows about secrets and external
services. `run_once` reads the stored settings, profile and watchlist, and builds the
worker callables from them, calling the pipeline stages in order (fetch, feed, expire,
requirements, triage). `main` is the command line and the daemon; the schedule rule is
in schedule.py, the pass lock in lock.py, and the polls beside the schedule in polls.py.
"""
from __future__ import annotations

import argparse
import contextlib
import importlib.util
import logging
import os
import re
import sys
import threading
import time
from decimal import Decimal

import requests

from . import db, triage, pipeline, profile, provider_check, stealth
from . import settings as settings_mod
from .fetch import WALLED_BY_BROWSER_SOURCES, fetch_company, fetch_one_company, pass_boundary
from .feed import embedded_gh, simplify
from .lock import PassInProgress, pass_lock
from .polls import _start_check_loop, answer_board_checks, answer_connection_tests, answer_pass_requests
from .providers import PROVIDERS, make_extractor
from .requirements import evaluate_requirements
from .requirements.errors import ModelResponseError, provider_failure_category
from .schedule import (NO_WORK_FAILURES, UnusableStoredTime, _run_scheduler, first_fetch_owed,
                       interval_start, last_counted_start, next_pass_at, pass_due, pass_interval,
                       requested_pass_waits)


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


def run_once(*, db_path, settings: settings_mod.Settings | None = None,
             trigger: str | None = None, on_start=None) -> None:
    """Run fetch -> feed -> expire -> requirements -> triage exactly once (both stages run
    once the profile is confirmed). The requirements stage never sees the résumé or profile;
    triage through `extract` sends the triage profile and the highest degree to its provider.

    The runtime settings are the stored `runtime_settings` row, read at the start of this
    pass, else the defaults (settings.resolve). An invalid combination, or no stored
    provider once the profile is confirmed, fails the pass as `settings_invalid` before
    anything is fetched.
    `settings` replaces the row: only tests pass it, for the provider `none`. `trigger` is
    recorded on the pass record: `requested` for "Run a pass now". `on_start(run_id)` is called
    once the pass's `running` row exists; one that raises is logged and the pass goes on.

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
        run_id = db.start_pass(conn, now=now, trigger=trigger,
                               config=_pass_config(None, requirements=None, triage=None))
        if on_start is not None:
            try:
                on_start(run_id)
            except Exception:  # noqa: BLE001 - an answer to the web is not the pass
                logging.exception("could not record that the pass started")
        # The profile first: whether it is confirmed says whether a provider is needed.
        prof = profile.load(conn)
        st = settings or _resolve_settings(conn, prof)
        for name in st.uncapped:
            print(f"[settings] WARNING {name} is unset: a metered provider runs with no "
                  "cap this pass (set the cap in the web)")
        req = st.requirements
        requirements_cfg = None if req is None else {
            "backend": req.backend, "model": req.model, "effort": req.effort,
            "limit": st.requirements_call_cap, "workers": st.requirements_workers}
        tri = st.triage
        native = tri is not None and tri.backend == settings_mod.OPENROUTER_NATIVE
        triage_cfg = None if tri is None else {
            "backend": "openrouter-native" if native else "extract",
            **({} if native else {"provider": tri.backend, "model": tri.model}),
            "limit": st.triage_limit,
            "max_usd": None if st.triage_spend_cap_usd is None else str(st.triage_spend_cap_usd)}
        # The candidate profile, read once above: its search scope filters fetch, its
        # requirements drive the deterministic gate before the requirements stage and
        # that stage itself, and triage reads it below. No row or no requirement => no gate,
        # no requirements call. A malformed row raises here and fails the pass as `profile_invalid`.
        # Read only: the web and MCP write the row, the worker never creates it. With no
        # row the pass fetches unfiltered and the confirmation gate below stops it before
        # any model stage.
        candidate = prof.requirements_candidate() if prof else None
        scope = prof or profile.CandidateProfile()
        version = prof.version if prof else None
        confirmed = _confirmed(prof)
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
        elif (any(c["source"] == "browser" or c["source"] in WALLED_BY_BROWSER_SOURCES
                  for c in companies) and not playwright_available()):
            print("[browser] browser sources are on, but this worker has no Playwright: "
                  "every browser-source board fails this pass, and a board behind the bot "
                  f"wall stays there ({stealth.install_hint()})")
        # With browser sources on, a board that walls plain HTTP is read through its own page
        # in Chromium (`fetch.WALLED_BY_BROWSER_SOURCES`), where Playwright is installed.
        walled_by_browser = st.browser_sources and playwright_available()

        def fetch_board(source, slug, name, **kw):
            return fetch_company(source, slug, name, browser=walled_by_browser, **kw)

        fetch_counts: dict = {}
        lists = pipeline.BoardLists()
        pipeline.run_fetch(conn, companies, list(scope.title_include), now=now,
                           fetch_fn=fetch_board, title_exclude=list(scope.title_exclude),
                           max_age_days=scope.max_age_days, candidate=gate_candidate,
                           profile_version=version, counts=fetch_counts, lists=lists)
        record("fetch", fetch_counts)

        # Discovery feeds: broad listing streams resolved back to boards. Runs
        # before the requirements stage so the postings the feed stores are checked this same pass.
        feed_counts: dict = {}
        for feed in st.feeds:
            if not feed.enabled:
                continue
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
        pipeline.run_off_watchlist(
            conn, now=now, counts=closure_counts, fetched=companies,
            fetch_fn=lambda s, sl, n: fetch_company(
                s, sl, n, session=_feed_session(), timeout=_FEED_TIMEOUT))
        gone = pipeline.run_expire(
            conn, now=now, counts=closure_counts, lists=lists,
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


def _confirmed(prof) -> bool:
    return prof is not None and prof.confirmed_at is not None


def _resolve_settings(conn, prof) -> settings_mod.Settings:
    """The stored settings a pass under the profile `prof` runs on. Until the profile is
    confirmed the pass calls no model, so it needs no provider (#552)."""
    return settings_mod.resolve(db.get_runtime_settings(conn), requirements=True, triage=True,
                                provider_required=_confirmed(prof))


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
    the stage is skipped and no posting is charged an attempt."""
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
        _resolve_settings(conn, profile.load(conn))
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
    return stealth.in_container()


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


def _print_check(rows) -> bool:
    """`--test-connection`'s report; True when every stage is ok."""
    for r in rows:
        status = "ok" if r["ok"] else r["category"]
        what = r.get("setting") or f"{r['backend']} {r['model'] or '(default model)'}"
        print(f"  [{'ok' if r['ok'] else 'no'}] {r['stage']}: {what}: {status}")
    return all(r["ok"] for r in rows)


def _clock() -> float:
    """Epoch seconds; the daemon's clock, replaced in tests."""
    return time.time()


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

    def once(foreground: bool = False, requests: list[int] | None = None, launch: bool = False):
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
        # `requests`: the ids of the web's "Run a pass now" requests this one attempt answers
        # (polls.answer_pass_requests), under the lock: already running, too soon, or started.
        # Otherwise it is a tick (or `--run-now`, or a hand `--once`).
        #
        # A tick and a requested pass of this daemon take the lock under `tick_mutex`, and the
        # requested pass gives it back under it too. So a tick that is skipped because a requested
        # pass holds the lock is known to that pass, which then has the tick decide again once it
        # is over: the scheduled pass runs then, and the daily hour stays where it was. A skipped
        # launch tick is owed as the launch one (`--run-now` forces its pass) only when the
        # requested attempt started no pass; after one that did, it decides as any tick.
        stack = contextlib.ExitStack()
        owed = None
        ran = []                        # the requested attempt started a pass: its row exists
        try:
            with stack:
                if foreground:
                    stack.enter_context(pass_lock(db_path=args.db))
                else:
                    with tick_mutex:
                        try:
                            stack.enter_context(pass_lock(db_path=args.db))
                        except PassInProgress:
                            if requests is None and requested_running[0]:
                                tick_owed[0] = launch or bool(tick_owed[0])
                            raise
                        if requests is not None:
                            requested_running[0] = True
                try:
                    if requests is None:
                        run_once(db_path=args.db)
                    else:
                        trigger = requested_trigger(requests)
                        if trigger is not False:
                            run_once(db_path=args.db, trigger=trigger,
                                     on_start=lambda _run_id: (ran.append(True),
                                                               answer_request(requests, "started")))
                finally:
                    if requests is not None:
                        with tick_mutex:
                            owed, tick_owed[0], requested_running[0] = tick_owed[0], None, False
                            stack.close()
        except settings_mod.SettingsInvalid as exc:
            # The pass record already says `failed / settings_invalid`. A hand run exits
            # non-zero with the setting named; the daemon logs it and checks every hour
            # whether the web has fixed it.
            message = f"[settings] the pass did not run: {exc}"
            if foreground:
                raise SystemExit(message) from None
            print(message, flush=True)
        except profile.ProfileError as exc:
            # The same for a stored profile the pass cannot read (`profile_invalid`): read
            # before the settings, it can fail a new install's launch pass (#552).
            message = f"[profile] the pass did not run: {exc}"
            if foreground:
                raise SystemExit(message) from None
            print(message, flush=True)
        except PassInProgress as exc:
            # A hand run exits non-zero so a wrapper script sees the refusal; a
            # scheduled firing skips this tick; the next one decides again. Neither
            # queues, blocks, or runs a partial pass.
            if foreground:
                raise SystemExit(str(exc)) from None
            if requests is not None:
                answer_request(requests, "already_running")
            # `logging`, not `print`: this and APScheduler's own misfire and
            # max-instances warnings are the same signal — "a pass did not run" — and
            # APScheduler emits its half through `logging`, so one handler carries both.
            # `_run_scheduler` installs that handler; a bare import still installs none,
            # so calling this outside the daemon falls to `logging.lastResort`.
            logging.warning("skipping this pass: %s", exc)
        finally:
            if owed is not None:
                print("[schedule] a tick was skipped while the requested pass ran: deciding again",
                      flush=True)
                tick(launch=owed and not ran)

    tick_mutex = threading.Lock()
    requested_running = [False]
    tick_owed: list[bool | None] = [None]       # None: no tick owed; else whether it was the launch's

    def answer_request(requests: list[int], outcome: str) -> None:
        conn = db.connect(args.db)
        try:
            for request in requests:
                db.answer_pass_request(conn, request, outcome)
        finally:
            conn.close()

    def requested_trigger(requests: list[int]):
        # Under the pass lock: the trigger the pass runs with, or False for none. A pass due
        # anyway (a tick that misfired, the launch) is the scheduled one, early: no trigger, so the
        # next tick does not run a second one. Refused for REPEAT_WAIT_S after the last pass
        # started, unless one is due or that one failed before any work. A stored time that cannot
        # be used is logged and the requests are left with no outcome: the web says to read this log.
        hours, state = schedule()
        conn = db.connect(args.db)
        try:
            newest = db.newest_pass(conn)
        finally:
            conn.close()
        try:
            due, why = pass_due(_clock(), hours, **state)
            wait = requested_pass_waits(_clock(), newest=newest and tuple(newest), due=due)
        except UnusableStoredTime as exc:
            logging.error("no requested pass: %s", exc)
            return False
        if wait:
            print(f"[schedule] no requested pass: the last one started at {newest[0]}", flush=True)
            answer_request(requests, "too_soon")
            return False
        print(f"[schedule] running a requested pass{f', which is due anyway: {why}' if due else ''}",
              flush=True)
        return None if due else "requested"

    def requested(requests: list[int]) -> None:
        # As APScheduler treats a scheduled pass that raises: logged, and the daemon and its
        # polls go on. The pass record already says how it ended.
        try:
            once(requests=requests)
        except BaseException:  # noqa: BLE001 - a thread of its own: nothing above it to catch
            logging.exception("the requested pass failed")

    def start_requested(requests: list[int]) -> None:
        threading.Thread(target=requested, args=(requests,), daemon=True, name="requested-pass").start()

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
        # A pass killed with its daemon (a container stopped mid-pass) left its row `running`,
        # which the web reads as running and so offers no "Run a pass now". With the lock free,
        # no pass is live: mark it abandoned now, not at the next pass.
        if db.has_running_pass(conn):
            try:
                with pass_lock(db_path=args.db):
                    db.abandon_dead_passes(conn)
            except PassInProgress:
                pass
        try:
            pass_interval(conn)
        except Exception as exc:
            # An unattended daemon that dies here would otherwise leave only "no pass
            # started": record it as a failed pass with its category first.
            _record_startup_failure(conn, args.db, exc)
            raise
    finally:
        conn.close()

    def schedule() -> tuple[int, dict]:
        # Read at every tick, so a change in the web applies from the next hour, no restart.
        conn = db.connect(args.db)
        try:
            return pass_interval(conn), {
                "last_started": last_counted_start(conn),
                "interval_from": interval_start(conn),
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
            once(launch=launch)
        elif launch or state["recorded_failure"]:
            print(f"[schedule] no pass {when}: {why}", flush=True)

    # Started once `schedule` and `tick` exist, which a requested pass calls. The web's "Test
    # connection" requests, its board checks and its pass requests are answered
    # within seconds, beside the pass schedule (a pass need not be running), each on its
    # own thread so a slow board never holds a connection test.
    _start_check_loop(lambda: answer_connection_tests(
        args.db, check=lambda: check_providers(args.db)))
    _start_check_loop(lambda: answer_board_checks(args.db))
    _start_check_loop(lambda: answer_pass_requests(args.db, start=start_requested))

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
