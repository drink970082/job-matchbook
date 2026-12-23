"""Workday public "CXS" job board adapter.

Two-step, unlike the other adapters: a cheap paged list endpoint, then ONE
detail call per posting for the description (the list payload carries none). The
config `slug` packs the three identifiers Workday needs as "tenant/dc/site",
e.g. "arrowstreetcapital/wd5/Campus_Careers".

  list:   POST {host}/wday/cxs/{tenant}/{site}/jobs   body {appliedFacets,limit,offset,searchText}
  detail: GET  {host}/wday/cxs/{tenant}/{site}{externalPath}
  host:   https://{tenant}.{dc}.myworkdayjobs.com
  page:   {host}/{site}, the career page, which makes the same list and detail calls

Most tenants answer this client with the bot wall. With browser sources on (`browser=True`),
a board that meets the wall is read on through Chromium from there: the career page is
opened, and the same calls go out as the page's own requests (`browser.page_client`), under
the same pacing, gate and stop rules.
"""
from __future__ import annotations

import re
from contextlib import ExitStack
from datetime import date, timedelta
from urllib.parse import urlparse

import requests

from ats_worker.fetch import _pacing
from ats_worker.fetch import browser as chromium
from ats_worker.fetch._capabilities import Capabilities, StubGate
from ats_worker.fetch._paged import paged_details
from ats_worker.util import BotWall, html_to_text, slug_url, to_iso_date

SOURCE = "workday"
CAPABILITIES = Capabilities(
    stub_gate=StubGate(
        # ONLY 'drop': the list stub carries no GUID, so a STORED stub would key on
        # jobReqId and could double-insert, but a dropped one is never stored, so it has
        # no id to reconcile.
        honours=frozenset({"drop"}),
        # The stub carries no id, so it observes nothing either way.
        observes=True,
        # The list stub dates itself in relative prose ("Posted 30+ Days Ago"), so
        # parse_stub needs the clock to turn it into a date the max-age gate can read.
        needs_now=True),
    reports_stop=True,   # a bot wall past the first list page, or the detail breaker
    # Stubs carry jobReqId, not the stored GUID, and a failed detail drops the row.
    # run_expire's per-id check still closes these rows (through `recheck_id`: fetch_one
    # takes the job path).
    absence_closes=False,
    walled_by_browser=True,
    # The GUID is unique, but a detail without one is stored under its jobReqId, and a stub is
    # matched by its `/job/...` path: both are one tenant's.
    id_scope="company")
_CXS = "https://{tenant}.{dc}.myworkdayjobs.com/wday/cxs/{tenant}/{site}"
_JSON = {"Content-Type": "application/json"}
PAGE = 20  # Workday hard-caps the list page size at 20
# Every request goes through `_pacing.PACER`: most tenants answer this client with a
# Cloudflare challenge (a bot wall, not a rate limit), which is named and left alone.

# The list stub's only date is prose: "Posted 30+ Days Ago" / "Posted 5 Days Ago".
# Match just that English "N[+] Day(s) Ago" form; the number is a LOWER bound on age
# ("30+" means at least 30). Anything else (Today/Yesterday, other locales/wording)
# yields no age, so posted_at stays None and the max-age gate keeps the posting —
# a mis-parse can never silently drop a good one.
_AGE_DAYS = re.compile(r"(\d+)\s*\+?\s*days?\s+ago", re.I)


def _stub_age_days(prose) -> int | None:
    m = _AGE_DAYS.search(prose or "")
    return int(m.group(1)) if m else None


def _cxs(slug: str) -> str:
    """The board's CXS base URL from its "tenant/dc/site" slug."""
    bits = slug.split("/")
    if len(bits) != 3 or not all(bits):
        raise ValueError(f"workday slug must be 'tenant/datacenter/site', got {slug!r}")
    return slug_url(_CXS, tenant=bits[0], dc=bits[1], site=bits[2])


def parse_listing(payload: dict) -> list[dict]:
    """The job stubs from a CXS list response (description NOT present here)."""
    return payload.get("jobPostings", []) if isinstance(payload, dict) else []


def parse_stub(stub: dict, company_name: str, now=None) -> dict:
    """A PARTIAL posting from a list stub — only what the deterministic fetch-cost
    gate reads (title + location + date). Deliberately carries no `external_id`: the
    GUID lives in the detail payload, so this shape must never be stored as a row.
    `recheck_id` is what `recheck_id(row)` gives for the posting's stored row.

    `postedOn` is relative prose ("Posted 30+ Days Ago"). Given `now` (the injected
    clock), a parseable age becomes an ISO date `now - age` so the max-age gate can
    drop a stale stub before its detail call. Unparseable prose (or no `now`) leaves
    posted_at None, which the gate keeps — so a mis-parse never drops a good posting."""
    age = _stub_age_days(stub.get("postedOn"))
    posted_at = None
    if now is not None and age is not None:
        posted_at = (date.fromisoformat(str(now)[:10]) - timedelta(days=age)).isoformat()
    return {
        "source": SOURCE,
        "company_name": company_name,
        "job_title": (stub.get("title") or "").strip(),
        "location": stub.get("locationsText") or None,
        "posted_at": posted_at,
        "recheck_id": stub.get("externalPath") or None,
    }


def parse_job(detail_payload: dict, company_name: str) -> dict:
    """Build one canonical posting from a CXS detail response."""
    info = (detail_payload or {}).get("jobPostingInfo", {})
    return {
        "source": SOURCE,
        # GUID, not the per-tenant jobReqId: dedup is by (source, external_id),
        # so the id must be unique across all workday tenants.
        "external_id": str(info.get("id") or info.get("jobReqId") or ""),
        "company_name": company_name,
        "job_title": (info.get("title") or "").strip(),
        "location": info.get("location") or None,
        "job_url": info.get("externalUrl", ""),
        "description": html_to_text(info.get("jobDescription")),
        "posted_at": to_iso_date(info.get("startDate")),
    }


def recheck_id(row) -> str | None:
    """The key run_expire hands fetch_one for a STORED row: the `/job/...` external
    path, read off the stored job_url (the detail's `externalUrl`, which ends in the
    same path the list stub's `externalPath` carries). The stored external_id is the
    GUID, a different id space that fetch_one cannot use. None when the url has no
    `/job/<something>` on a Workday host — the row is then skipped, never guessed."""
    url = urlparse(row["job_url"] or "")
    host = (url.hostname or "").lower()
    if not host.endswith((".myworkdayjobs.com", ".myworkdaysite.com")):
        return None
    parts = url.path.split("/")
    if "job" not in parts:
        return None
    tail = [p for p in parts[parts.index("job") + 1:] if p]
    if not tail or any(p in (".", "..") for p in tail):
        return None   # a dot segment would resolve to another endpoint on the host
    return "/job/" + "/".join(tail)


def career_page(slug: str) -> str:
    """The board's career page, the one a visitor opens: `{host}/{site}`."""
    cxs = _cxs(slug)
    return cxs.split("/wday/cxs/", 1)[0] + "/" + slug.split("/")[2]


def _same_url(seen: str, want: str) -> bool:
    """Whether Chromium's `seen` is `want`: Chromium lowercases the host, and a slug's tenant
    may be written in capitals."""
    a, b = urlparse(seen), urlparse(want)
    return (a.scheme, (a.hostname or ""), a.path.lower()) == (b.scheme, (b.hostname or ""), b.path.lower())


def tenant(slug: str) -> str:
    """The company's name on Workday, the same on each of its sites."""
    return slug.partition("/")[0].lower()


def detail_host(slug: str) -> str:
    return urlparse(_cxs(slug)).hostname


def fetch_one(slug: str, external_id: str, company_name: str,
              session: requests.Session | None = None,
              timeout: int = 20) -> dict | None:
    """Fetch ONE job by its external path (the `/job/...` segment the feed URL
    carries; for a stored row, `recheck_id`). The feed routes Workday here so it pulls only the surfaced jobs —
    listing the whole board (N+1, sometimes thousands of jobs) just to keep the
    1-2 the feed wants is the dominant feed cost. parse_job emits the GUID as the
    external_id, so it still dedups with the watchlist. fetch() lists the board."""
    if not slug or not external_id:
        return None
    if not external_id.startswith("/job/"):
        # A GUID (the stored external_id) would build "<cxs><guid>", which serves the
        # HTML career page with a 200 — a check that can never say "gone" (#266).
        raise ValueError(f"workday fetch_one takes an external path '/job/...', "
                         f"got {external_id!r}")
    cxs = _cxs(slug)
    http = session or requests
    resp = _pacing.PACER.request(http, "get", cxs + external_id, headers=_JSON, timeout=timeout)
    resp.raise_for_status()
    return parse_job(resp.json(), company_name)


def fetch(slug: str, company_name: str, session: requests.Session | None = None,
          timeout: int = 20, keep=None, now=None,
          stopped: list | None = None, browser: bool = False) -> list[dict]:
    """List a workday board. `keep(stub) -> 'drop' | ...` is an OPTIONAL fetch-cost
    gate: the list stub already carries the title, so a title/age-rejected posting
    can skip its detail GET (the dominant cost — one per posting on boards that run
    to thousands).

    Unlike phenom, ONLY 'drop' is honoured. 'discard' would store an un-hydrated
    stub, but a workday stub has no GUID — `parse_job` takes external_id from the
    detail payload — so the row would key on jobReqId and a later hydration would
    insert a SECOND row under the GUID. Every non-'drop' verdict therefore falls
    through and hydrates, which is also the fail-open path for a broken predicate.

    `stopped`: see `_paged.paged_details`.

    `browser`: a request that meets the bot wall is made again through the career page in
    Chromium (the module docstring), and the rest of the board is read there, from the page
    or posting that was walled on: the gate sees each stub once. The next pass starts over
    HTTP."""
    cxs = _cxs(slug)
    total = None
    with _Client(slug, session or requests, timeout, browser) as client:

        def _page(_http, offset):
            nonlocal total
            try:
                resp = client.request(
                    "post", cxs + "/jobs",
                    json={"appliedFacets": {}, "limit": PAGE, "offset": offset, "searchText": ""},
                    headers=_JSON, timeout=timeout,
                )
                resp.raise_for_status()
                data = resp.json()
            except BotWall:
                raise
            except Exception as exc:
                if client.wall is None:
                    raise
                # Plain HTTP read postings before the wall. A list page the browser cannot
                # read ends the board on that wall, which keeps them.
                print(f"[fetch] {SOURCE}/{slug}: a list page failed in the browser: {exc}")
                raise client.wall from exc
            # The board's total is on the first page alone: the later ones say 0.
            if offset == 0:
                total = data.get("total")
            return parse_listing(data), total

        def _row(_http, stub, detail):
            # (m3: an empty external_id — no id, no jobReqId — is skipped by paged_details.)
            if keep is not None and keep(parse_stub(stub, company_name, now)) == "drop":
                return None       # never stored, no detail call, no id to reconcile
            if not stub.get("externalPath"):
                return None       # nothing to ask for

            def job():
                resp = client.request("get", cxs + stub["externalPath"],
                                      headers=_JSON, timeout=timeout)
                resp.raise_for_status()
                payload = resp.json()
                if payload.get("jobPostingInfo") is None:
                    return None   # answered: this posting is not there
                return parse_job(payload, company_name)
            return detail(job)    # m1: None skips one bad posting

        return paged_details(session, fetch_page=_page, build_row=_row,
                             label=f"{SOURCE}/{slug}", stopped=stopped)


class _Client:
    """What a board's requests go through: plain HTTP, and from its first bot wall on, with
    `browser`, the career page in Chromium. A wall there ends the board."""

    def __init__(self, slug, http, timeout, browser):
        self._slug, self._http, self._timeout, self._browser = slug, http, timeout, browser
        self._name = ""       # the pacer's name for the client
        self._answered = False
        self.wall = None      # the wall that ended plain HTTP after it had answered
        self._open = ExitStack()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return self._open.__exit__(*exc)

    def request(self, method, url, **kwargs):
        try:
            resp = _pacing.PACER.request(self._http, method, url, client=self._name, **kwargs)
            self._answered = True
            return resp
        except BotWall as wall:
            if not self._browser:
                raise
            self._browser = False     # opened once a board
            self.wall = wall if self._answered else None
            self._to_browser(wall)
        return self.request(method, url, **kwargs)

    def _to_browser(self, wall):
        print(f"[fetch] {SOURCE}/{self._slug}: behind the bot wall; reading it through "
              "the career page in the browser")
        page = chromium.page_client(
            career_page(self._slug), timeout=self._timeout,
            ready=lambda url, method: method == "POST" and _same_url(url, _cxs(self._slug) + "/jobs"))
        try:
            self._http = self._open.enter_context(page)
        except Exception as exc:
            if self.wall is None:
                raise
            # Postings were read already: end the board on the wall, which keeps them.
            print(f"[fetch] {SOURCE}/{self._slug}: the career page did not open: {exc}")
            raise wall from exc
        self._name = chromium.SOURCE
