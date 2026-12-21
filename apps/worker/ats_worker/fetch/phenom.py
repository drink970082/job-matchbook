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

from urllib.parse import urljoin, urlparse

import requests

from ats_worker.fetch import _detail, _pacing
from ats_worker.fetch._capabilities import Capabilities, StubGate
from ats_worker.fetch._paged import paged_details
from ats_worker.util import html_to_text, slug_url, to_iso_date

SOURCE = "phenom"
CAPABILITIES = Capabilities(
    stub_gate=StubGate(honours=frozenset({"drop", "discard"}), observes=True),
    reports_stop=True,
    reports_textless=True,
    moves_by_id="company",   # nothing says that two companies never share a position id
    # A search page can come back empty before the end, so the list can be short without
    # raising. run_expire's per-id check closes these rows.
    absence_closes=False)

# What `_pacing.PACER` retries on the SEARCH. A real pass (2026-07-22) lost a whole board to a
# 429 at deep pagination (start=930), so past the first page the pages already walked are
# kept: after the bounded retries, or at once when Retry-After asks for more than a pass
# gives one board (retrying sooner is not compliance), which goes to `stopped`.
#
# 403 joins 429, measured 2026-07-31. `careers.qualcomm.com` fails EVERY live pass with a
# 403 deep in pagination at a VARYING offset (start=990 / 1060 / 1220), so the board is
# lost six times a day and the salvage this block exists for never runs. Probed cold
# from one fresh session, those exact offsets return **200** — the offset is not the
# trigger and the answer is not "this page does not exist"; it is a WAF tripping on the
# pass's cumulative request volume (the board reports count=1896, so ~190 search pages
# plus a detail call per hydrated position). That is a throttle wearing a different
# status code, so it takes the throttle path. A 403 on the FIRST page still raises:
# nothing to salvage, and a board that refuses from the start is a block, not a
# throttle. (A 403 that is a Cloudflare challenge is neither: the pacer raises `BotWall`.)
THROTTLE_STATUSES = (429, 403)


def _parts(slug: str):
    """(base url, domain) of a "host/domain" slug. The host part IS the request host."""
    host, _, domain = slug.partition("/")
    if not host or not domain:
        raise ValueError(f"phenom slug must be 'host/domain', got {slug!r}")
    return slug_url("https://{host}", host=host), domain


def tenant(slug: str) -> str:
    """The company's domain, the same when its host changes."""
    return slug.partition("/")[2].lower()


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


def detail_host(slug: str) -> str:
    return urlparse(_parts(slug)[0]).hostname


def fetch_one(slug: str, external_id: str, company_name: str,
              session: requests.Session | None = None, timeout: int = 20) -> dict | None:
    """Fetch ONE position by id, for the re-check: no feed surfaces phenom. A position that
    is gone answers HTTP 404 with `status: 404` in the API's own envelope, and only that
    raises as a 404: any other 404 (a moved host, a changed path) says nothing about the
    position, and neither does a 200 without a description. Both are None."""
    if not external_id:
        return None
    base_url, domain = _parts(slug)
    resp = _pacing.PACER.request(session or requests, "get", f"{base_url}/api/pcsx/position_details",
                                 throttle=(), timeout=timeout,
                                 params={"domain": domain, "position_id": external_id})
    if resp.status_code == 404:
        try:
            env = resp.json()
        except ValueError:
            return None
        if not isinstance(env, dict) or env.get("status") != 404:
            return None
    resp.raise_for_status()
    data = _require_ok(resp.json())
    if not data.get("jobDescription"):
        return None
    return parse_position(data, company_name, data["jobDescription"], base_url=base_url)


def fetch(slug: str, company_name: str, session: requests.Session | None = None,
          timeout: int = 20, keep=None,
          stopped: list | None = None, textless: list | None = None) -> list[dict]:
    """List a phenom board. `keep(stub) -> 'drop' | 'discard' | 'hydrate'` is an
    OPTIONAL fetch-cost optimization: the search stub already carries the title and
    location, which is everything the deterministic gates read, so a rejected
    posting can skip its detail GET (the dominant cost — one per position). 'drop'
    omits the posting entirely, 'discard' returns it un-hydrated (empty
    description) so the caller can still record it, 'hydrate' is the normal path.
    'last' hydrates after the whole board was walked, so a detail that fails on every pass
    cannot stop the walk. Any other value hydrates: a broken predicate must cost requests, never
    postings. keep=None disables the gate entirely.

    `stopped`, when given, receives the HTTPError of a search page past the first that stays
    throttled, or what ended the board in `_paged.paged_details`, and the postings walked
    before it are returned. Without it, a page whose Retry-After asks for more than the pacer
    waits raises; one still throttled after the retries only ends the board.

    `textless`, when given, receives the id of each 'last' position whose detail was answered,
    a 404 included, and has no description."""
    base_url, domain = _parts(slug)
    search_url = f"{base_url}/api/pcsx/search"
    detail_url = f"{base_url}/api/pcsx/position_details"

    def _page(http, start):
        resp = _pacing.PACER.request(http, "get", search_url, throttle=THROTTLE_STATUSES,
                                     timeout=timeout, params={"domain": domain, "start": start})
        throttled = resp.status_code in THROTTLE_STATUSES
        if throttled and _pacing.PACER.over_cap(resp):
            # The server asked for a longer wait than a pass gives one board, or for
            # one it did not state legibly. Retrying sooner is not compliance,
            # so the board stops paginating for this pass. Past the first page the
            # pages already walked are kept and the error goes to `stopped`, whose
            # category (http_429 / http_403) run_fetch records as board health; on
            # the first page, or with no `stopped` to report into, it raises.
            asked = (getattr(resp, "headers", None) or {}).get("Retry-After")
            print(f"[fetch] {SOURCE}/{slug}: Retry-After {asked!r} at start={start} "
                  f"asks for more than {_pacing.MAX_DELAY:.0f}s; this board stops for "
                  "this pass")
            try:
                resp.raise_for_status()
            except requests.HTTPError as exc:
                if start == 0 or stopped is None:
                    raise
                stopped.append(exc)
            return [], None
        if throttled and start > 0:
            # Still throttled after the bounded retries, but earlier pages are
            # already collected: report an empty page so paged_details ends the
            # board with what it has, instead of raising and losing all of it.
            # SAY SO, in the log and through `stopped` as the board's health: a salvaged
            # board otherwise reads as a complete one on every pass (990 of 1,896 as the
            # whole board). PRINCIPLES: fail loud into something visible.
            print(f"[fetch] {SOURCE}/{slug}: throttled at start={start} "
                  f"(HTTP {resp.status_code}) after "
                  f"{_pacing.RETRIES} retries — keeping the pages already walked; "
                  "this board is TRUNCATED for this pass")
            if stopped is not None:
                stopped.append(requests.HTTPError(
                    f"{resp.status_code} throttled at start={start}", response=resp))
            return [], None
        # start == 0 falls through: nothing to salvage, so fail loudly (the
        # pipeline's per-company try/except isolates it) rather than report a
        # rate-limited board as an empty one.
        resp.raise_for_status()
        data = _require_ok(resp.json())
        return data.get("positions") or [], data.get("count")

    def _text(http, pid):
        """The position's description; None when it has none or is not there (status 404)."""
        # Spaced like the search, but not retried: one throttled detail costs its
        # description. When several in a row fail, `paged_details` waits.
        resp = _pacing.PACER.request(http, "get", detail_url, throttle=(), timeout=timeout,
                                     params={"domain": domain, "position_id": pid})
        resp.raise_for_status()
        env = resp.json()
        if isinstance(env, dict) and env.get("status") == 404:
            return None   # answered: this posting is not there
        return _require_ok(env).get("jobDescription")

    later: list[dict] = []        # the stubs the gate put last

    def _row(http, pos, detail):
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

            if verdict == "last":
                later.append(stub)
                return stub       # its detail is read after the walk
        # One bad detail: keep the posting (the search has title/loc/url), no description.
        return parse_position(pos, company_name, detail(lambda: _text(http, pid)) or "", base_url=base_url)

    postings = paged_details(session, fetch_page=_page, build_row=_row,
                             label=f"{SOURCE}/{slug}", stopped=stopped, throttle=THROTTLE_STATUSES)
    if later and not stopped:
        _detail.hydrate(
            later, {"fields": {"description": "text"}}, label=f"{SOURCE}/{slug}",
            detail_url=lambda p: f"{detail_url}?position_id={p['external_id']}",
            fetch_doc=lambda url: {"text": html_to_text(
                _text(session or requests, url.rpartition("=")[2]) or "")},
            textless=textless, stopped=stopped)
    return postings
