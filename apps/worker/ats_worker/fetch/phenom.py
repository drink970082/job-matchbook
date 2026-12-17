"""Phenom People careers-API adapter (JSON, plain HTTP).

Phenom powers many enterprise boards (Microsoft, Kraft Heinz, Mastercard, CVS…)
behind a shared JSON API. Two-step, like Workday: a paged search, then ONE detail
call per position for the description (the search payload carries none). The
config `slug` packs "{host}/{domain}" — the API host and the tenant's `domain`
param — e.g. "apply.careers.microsoft.com/microsoft.com", mirroring Workday's
multi-part slug so no schema change is needed.

  search: GET https://{host}/api/pcsx/search?domain={domain}&start={n}
          -> data.count (total), data.positions[] (10 per page)
  detail: GET https://{host}/api/pcsx/position_details?domain={domain}&position_id={id}
          -> data.jobDescription (HTML)
"""
from __future__ import annotations

import time
from urllib.parse import urljoin

import requests

from ats_worker.fetch._capabilities import Capabilities, StubGate
from ats_worker.fetch._pacing import retry_after
from ats_worker.fetch._paged import paged_details
from ats_worker.util import get_redirect_safe, html_to_text, slug_url, to_iso_date

SOURCE = "phenom"
CAPABILITIES = Capabilities(
    stub_gate=StubGate(honours=frozenset({"drop", "discard"}), observes=True),
    reports_stop=True,
    reports_textless=True,
    # A throttled board is salvaged as its first pages.
    absence_closes=False)

# HTTP 429 handling for the SEARCH pagination. A real pass (2026-07-22) lost a
# whole phenom board to a 429 at deep pagination (start=930): the raise unwound the
# page loop, so the board yielded nothing instead of the pages it had already
# walked. run_fetch iterates companies serially, so the budget below is what one
# throttled page may add to the pass: 3 retries backing off 2s -> 4s -> 8s (14s),
# or up to 3 x 30s when the board's Retry-After asks for that. Bounded on purpose -
# a board that keeps throttling must terminate, not stall the serial loop. A
# Retry-After above 30s, or one that cannot be read, is not clamped and retried
# sooner than asked (DEC-7): the board stops paginating for this pass, keeps the
# pages already walked, and reports the error through `stopped`.
RATE_LIMIT_STATUS = 429
# 403 joins it, measured 2026-07-31. `careers.qualcomm.com` fails EVERY live pass with a
# 403 deep in pagination at a VARYING offset (start=990 / 1060 / 1220), so the board is
# lost six times a day and the salvage this block exists for never runs. Probed cold
# from one fresh session, those exact offsets return **200** — the offset is not the
# trigger and the answer is not "this page does not exist"; it is a WAF tripping on the
# pass's cumulative request volume (the board reports count=1896, so ~190 search pages
# plus a detail call per hydrated position). That is a throttle wearing a different
# status code, so it takes the throttle path. A 403 on the FIRST page still raises:
# nothing to salvage, and a board that refuses from the start is a block, not a
# throttle.
THROTTLE_STATUSES = (RATE_LIMIT_STATUS, 403)
RETRY_ATTEMPTS = 3
RETRY_BASE_WAIT = 2.0
RETRY_MAX_WAIT = 30.0


def _parts(slug: str):
    """(base url, domain) of a "host/domain" slug. The host part IS the request host."""
    host, _, domain = slug.partition("/")
    if not host or not domain:
        raise ValueError(f"phenom slug must be 'host/domain', got {slug!r}")
    return slug_url("https://{host}", host=host), domain


def _require_ok(env: dict) -> dict:
    """Phenom answers HTTP 200 with status != 200 / data == null for a bad tenant
    ('Tenant not identified'); treat that as an error, not an empty board."""
    if not isinstance(env, dict) or env.get("status") != 200:
        raise ValueError(f"phenom error response: {str(env)[:200]}")
    data = env.get("data")
    if not isinstance(data, dict):
        raise ValueError("phenom response carried no data object")
    return data


def parse_position(pos: dict, company_name: str, description: str = "",
                    base_url: str = "") -> dict:
    """Build one canonical posting from a search position + its (optional) description.

    `base_url` (e.g. "https://{host}") absolutizes a relative `positionUrl` —
    every position in the real captured board carries only that, never
    `publicUrl`. `urljoin` leaves an already-absolute URL (a `publicUrl`)
    untouched, so one expression handles both cases. Defaults to "" so direct
    callers that don't pass it keep today's (possibly relative) behavior.
    """
    locs = pos.get("locations") or []
    raw_url = pos.get("publicUrl") or pos.get("positionUrl") or ""
    return {
        "source": SOURCE,
        "external_id": str(pos.get("id") or ""),
        "company_name": company_name,
        "job_title": (pos.get("name") or "").strip(),
        "location": ", ".join(locs) if locs else None,
        "job_url": urljoin(base_url, raw_url) if raw_url else "",
        "description": html_to_text(description),
        "posted_at": to_iso_date(pos.get("postedTs")),  # epoch seconds
    }


def fetch(slug: str, company_name: str, session: requests.Session | None = None,
          timeout: int = 20, keep=None, sleep=None, clock=None,
          stopped: list | None = None, textless: list | None = None) -> list[dict]:
    """List a phenom board. `keep(stub) -> 'drop' | 'discard' | 'hydrate'` is an
    OPTIONAL fetch-cost optimization: the search stub already carries the title and
    location, which is everything the deterministic gates read, so a rejected
    posting can skip its detail GET (the dominant cost — one per position). 'drop'
    omits the posting entirely, 'discard' returns it un-hydrated (empty
    description) so the caller can still record it, 'hydrate' is the normal path.
    Any other value hydrates: a broken predicate must cost requests, never
    postings. keep=None disables the gate entirely.

    `sleep(seconds)` is the wait mechanism for the 429 backoff, injected like
    `session` so tests drive it without wall-clock delay; None means real sleeping.
    `clock()` is the wall clock (epoch seconds) an HTTP-date Retry-After is read
    against; None means time.time.

    `stopped`, when given, receives the HTTPError of a search page past the first whose
    Retry-After asks for more than RETRY_MAX_WAIT, and the postings walked before it are
    returned. Without it that error raises.

    `textless`, when given, receives the id of each position whose detail was answered, a 404
    included, and has no description."""
    base_url, domain = _parts(slug)
    search_url = f"{base_url}/api/pcsx/search"
    detail_url = f"{base_url}/api/pcsx/position_details"
    wait_fn = sleep or time.sleep
    now_fn = clock or time.time

    def _search(http, start):
        """One search page, retrying a throttle (429 or 403) up to RETRY_ATTEMPTS
        times. Returns the LAST response (still throttled once the retries are spent)
        and whether the server asked for more than RETRY_MAX_WAIT: a Retry-After above
        the cap, or one that cannot be read, ends the retries at once. A throttle with
        no Retry-After backs off 2s -> 4s -> 8s. Any other status is returned untouched
        on the first try (a 500 is not a throttle; it must not spend the budget)."""
        wait = RETRY_BASE_WAIT
        resp = None
        for attempt in range(RETRY_ATTEMPTS + 1):
            resp = get_redirect_safe(http, search_url, timeout=timeout,
                                     params={"domain": domain, "start": start})
            if getattr(resp, "status_code", None) not in THROTTLE_STATUSES:
                return resp, False
            asked = retry_after(resp, now_fn())
            if asked is not None and asked > RETRY_MAX_WAIT:
                return resp, True
            if attempt == RETRY_ATTEMPTS:
                break
            wait_fn(asked if asked is not None and asked > 0 else wait)
            wait = min(wait * 2, RETRY_MAX_WAIT)
        return resp, False

    def _page(http, start):
        resp, refused = _search(http, start)
        if refused:
            # The server asked for a longer wait than a pass gives one board, or for
            # one it did not state legibly. Retrying sooner is not compliance (DEC-7),
            # so the board stops paginating for this pass. Past the first page the
            # pages already walked are kept and the error goes to `stopped`, whose
            # category (http_429 / http_403) run_fetch records as board health; on
            # the first page, or with no `stopped` to report into, it raises.
            asked = (getattr(resp, "headers", None) or {}).get("Retry-After")
            print(f"[fetch] {SOURCE}/{slug}: Retry-After {asked!r} at start={start} "
                  f"asks for more than {RETRY_MAX_WAIT:.0f}s; this board stops for "
                  "this pass")
            try:
                resp.raise_for_status()
            except requests.HTTPError as exc:
                if start == 0 or stopped is None:
                    raise
                stopped.append(exc)
            return [], None
        if getattr(resp, "status_code", None) in THROTTLE_STATUSES and start > 0:
            # Still throttled after the bounded retries, but earlier pages are
            # already collected: report an empty page so paged_details ends the
            # board with what it has, instead of raising and losing all of it.
            # SAY SO. A salvaged board is otherwise indistinguishable from a complete
            # one — `paged_details` just stops and `run_fetch` only logs on an
            # exception, so qualcomm would go from a loud failure every pass to a
            # SILENT truncation every pass (990 of 1,896 reading as the whole board).
            # PRINCIPLES: fail loud into something visible.
            print(f"[fetch] {SOURCE}/{slug}: throttled at start={start} "
                  f"(HTTP {getattr(resp, 'status_code', '?')}) after "
                  f"{RETRY_ATTEMPTS} retries — keeping the pages already walked; "
                  "this board is TRUNCATED for this pass")
            return [], None
        # start == 0 falls through: nothing to salvage, so fail loudly (the
        # pipeline's per-company try/except isolates it) rather than report a
        # rate-limited board as an empty one.
        resp.raise_for_status()
        data = _require_ok(resp.json())
        return data.get("positions") or [], data.get("count")

    def _row(http, pos):
        pid = str(pos.get("id") or "")
        if not pid:
            return None  # no id can't dedup under (source, external_id)
        stub = parse_position(pos, company_name, base_url=base_url)  # description="" until hydrated
        if keep is not None:
            verdict = keep(stub)
            if verdict == "drop":
                return None       # never stored, no detail call
            if verdict == "discard":
                return stub       # stored un-hydrated, no detail call
        description, answered = "", False
        try:
            detail = get_redirect_safe(http, detail_url, timeout=timeout,
                                       params={"domain": domain, "position_id": pid})
            answered = detail.status_code in (404, 410)
            detail.raise_for_status()
            env = detail.json()
            answered = isinstance(env, dict) and env.get("status") == 404
            description = _require_ok(env).get("jobDescription") or ""
            answered = True
        except Exception:
            pass  # one bad detail: keep the posting (search has title/loc/url), no desc
        posting = parse_position(pos, company_name, description, base_url=base_url)
        if textless is not None and answered and not posting["description"]:
            textless.append(pid)
        return posting

    return paged_details(session, fetch_page=_page, build_row=_row)
