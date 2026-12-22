"""SmartRecruiters public Posting API adapter.

Two-step, like workday: a cheap paged list endpoint, then ONE detail call per
posting for the description (the list payload carries only stubs). No auth.

  list:   GET https://api.smartrecruiters.com/v1/companies/{slug}/postings?limit=100&offset=N
  detail: GET https://api.smartrecruiters.com/v1/companies/{slug}/postings/{id}

The list response is {totalFound, limit, offset, content:[{id, name, location, releasedDate, ref}]};
the detail response carries jobAd.sections.{jobDescription,qualifications,
additionalInformation}.text (HTML), which we concatenate and run through
html_to_text. Both carry `releasedDate`, when the posting was published, so the stub gate drops an
old posting before its detail call. The canonical apply URL is jobs.smartrecruiters.com/{slug}/{id}.
"""
from __future__ import annotations

from urllib.parse import urlparse

import requests

from ats_worker.fetch._capabilities import Capabilities, StubGate
from ats_worker.fetch._paged import paged_details, whole_list
from ats_worker.util import gone, html_to_text, join_present, to_iso_date

SOURCE = "smartrecruiters"
CAPABILITIES = Capabilities(
    stub_gate=StubGate(
        # ONLY 'drop': a stored stub would carry no description.
        honours=frozenset({"drop"}),
        # The list keeps postings whose detail says `active: false`, so only a posting
        # that came back is seen (else a pass would reopen a row closed by run_expire).
        observes=False),
    reports_inactive=True,
    id_scope="platform",
    reports_stop=True,   # a bot wall past the first list page, or the detail breaker
    # A failed or inactive detail drops the row, so what came back is not the board. The ids
    # of the list itself are, once they add up to its `totalFound`.
    absence_closes=False,
    reports_complete=True)
API = "https://api.smartrecruiters.com/v1/companies/{slug}/postings"
PAGE = 100  # SmartRecruiters list page cap
# The JD sections we stitch together, in display order.
_SECTIONS = ("jobDescription", "qualifications", "additionalInformation")


def parse_listing(payload: dict) -> list[dict]:
    """The posting stubs from a list response (no description present here)."""
    return payload.get("content", []) if isinstance(payload, dict) else []


def _location(loc: dict | None) -> str | None:
    """Assemble "city, region, country" from the location object, or None."""
    return join_present(loc or {}, ("city", "region", "country"))


def _description(detail_payload: dict) -> str:
    """Concatenate the available jobAd.sections.*.text (HTML), blank-line joined,
    then flatten to readable text."""
    sections = ((detail_payload or {}).get("jobAd") or {}).get("sections") or {}
    blobs = []
    for key in _SECTIONS:
        sec = sections.get(key) or {}
        text = sec.get("text")
        if text and str(text).strip():
            blobs.append(str(text))
    return html_to_text("\n\n".join(blobs))


def parse_job(detail_payload: dict, slug: str, company_name: str) -> dict:
    """Build one canonical posting from a detail response.

    The apply URL is synthesized from (slug, id) — jobs.smartrecruiters.com is the
    public job page; api.smartrecruiters.com is the data endpoint.
    """
    p = detail_payload or {}
    pid = str(p.get("id") or "")
    return {
        "source": SOURCE,
        "external_id": pid,
        "company_name": company_name,
        "job_title": (p.get("name") or "").strip(),
        "location": _location(p.get("location")),
        "job_url": f"https://jobs.smartrecruiters.com/{slug}/{pid}",
        "description": _description(p),
        "posted_at": to_iso_date(p.get("releasedDate")),
    }


def _explicitly_inactive(detail_payload: object) -> bool:
    """Whether the detail response explicitly marks this posting inactive."""
    return isinstance(detail_payload, dict) and detail_payload.get("active") is False


def fetch_one(slug: str, external_id: str, company_name: str,
              session: requests.Session | None = None,
              timeout: int = 20) -> dict | None:
    """Fetch ONE posting by id. The feed routes SmartRecruiters here so it pulls
    only the surfaced jobs — a big board (e.g. 1500 postings) would otherwise cost
    a per-job detail call EACH (N+1) just to keep the 1-2 the feed wants. The
    watchlist still uses fetch() to enumerate the whole board. A posting whose detail says
    `active: false` (closed, or paused: nobody can apply) raises as the 404 it amounts to."""
    http = session or requests
    if not slug or not external_id:
        return None
    resp = http.get(f"{API.format(slug=slug)}/{external_id}", timeout=timeout)
    resp.raise_for_status()
    payload = resp.json()
    if _explicitly_inactive(payload):
        raise gone("smartrecruiters posting is inactive (active: false)")
    return parse_job(payload, slug, company_name)


def detail_host(slug: str) -> str:
    return urlparse(API).hostname


def has_listings(slug: str, session: requests.Session | None = None,
                 timeout: int = 20) -> bool:
    """Whether the board lists any posting, from one list page (verify-on-add, #231):
    `fetch` would make a detail GET per posting."""
    resp = (session or requests).get(API.format(slug=slug), params={"limit": PAGE, "offset": 0},
                                     timeout=timeout)
    resp.raise_for_status()
    return bool(parse_listing(resp.json()))


def parse_stub(stub: dict, slug: str, company_name: str) -> dict:
    """The list stub as a posting the stub gate can judge: id, title, location, date, no
    description (that needs the detail GET)."""
    pid = str(stub.get("id") or "")
    return {"source": SOURCE, "external_id": pid, "company_name": company_name,
            "job_title": (stub.get("name") or "").strip(), "location": _location(stub.get("location")),
            "job_url": f"https://jobs.smartrecruiters.com/{slug}/{pid}", "description": "",
            "posted_at": to_iso_date(stub.get("releasedDate"))}


def fetch(slug: str, company_name: str, session: requests.Session | None = None,
          timeout: int = 20, keep=None, inactive: list | None = None,
          stopped: list | None = None, complete: set | None = None) -> list[dict]:
    """List a board, then one detail GET per posting. `keep(stub)` is the optional stub
    gate (see `workday.fetch`): only 'drop' is honoured, skipping that detail GET. A
    stored stub would have no description, so every other verdict hydrates. A failed or
    inactive detail returns nothing for that posting, which the caller counts; an
    inactive one also appends its id to `inactive`, so it is not counted as failed.
    `stopped`: see `_paged.paged_details`. `complete` gets the id of every listed posting,
    whatever its detail said, when the list reached its `totalFound`."""
    base = API.format(slug=slug)
    listed: set[str] = set()
    totals: list = []

    def _page(http, offset):
        resp = http.get(base, params={"limit": PAGE, "offset": offset}, timeout=timeout)
        resp.raise_for_status()
        data = resp.json()
        stubs = parse_listing(data)
        if stubs:                # a page past the end states nothing
            listed.update(str(s["id"]) for s in stubs if s.get("id"))
            totals.append(data.get("totalFound"))
        return stubs, data.get("totalFound")

    def _row(http, stub, detail):
        pid = stub.get("id")
        if not pid:
            return None  # id-less stub: no detail GET
        if keep is not None and keep(parse_stub(stub, slug, company_name)) == "drop":
            return None  # never stored, no detail call

        def job():
            resp = http.get(f"{base}/{pid}", timeout=timeout)
            resp.raise_for_status()
            payload = resp.json()
            if _explicitly_inactive(payload):
                if inactive is not None:
                    inactive.append(str(pid))
                return None
            return parse_job(payload, slug, company_name)
        return detail(job)   # None skips one bad posting

    postings = paged_details(session, fetch_page=_page, build_row=_row,
                             label=f"{SOURCE}/{slug}", stopped=stopped, throttle=(429,))
    if complete is not None and whole_list(listed, totals):
        complete |= listed
    return postings
