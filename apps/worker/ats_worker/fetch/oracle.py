"""Oracle Recruiting Cloud (Oracle Cloud HCM / Fusion) adapter.

Two-step, like smartrecruiters: a paged public list of the career site's postings, then one
detail call per posting for its text (the list carries title, location and posted date, and a
one-line summary only). No auth.

  list:   GET https://{host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions
              ?onlyData=true&expand=requisitionList
              &finder=findReqs;siteNumber={site},facetsList=NONE,limit=100,offset=N,
                      sortBy=POSTING_DATES_DESC
  detail: GET https://{host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails/{id}

The list answers {items: [{TotalJobsCount, requisitionList: [{Id, Title, PrimaryLocation,
PostedDate}]}]}. A page holds 200 postings at most, whatever `limit` asks; a page past the end
is empty. Newest first, so a posting added under the walk repeats one on the next page and the
ids fall short of the total: `complete` is then left empty (`_paged.whole_list`).

The slug packs "{host}/{site}", the career site's address
(https://{host}/hcmUI/CandidateExperience/{lang}/sites/{site}). The feed stores the same slug and
the same id (feed/resolve.py), so a posting from both is one row. The detail's three HTML fields
are stitched and flattened to text.
"""
from __future__ import annotations

import re

import requests

from ats_worker.fetch._capabilities import Capabilities, StubGate
from ats_worker.fetch._paged import paged_details, whole_list
from ats_worker.util import get_redirect_safe, gone, html_to_text, slug_url, to_iso_date

SOURCE = "oracle"
CAPABILITIES = Capabilities(
    stub_gate=StubGate(
        # ONLY 'drop': a stored stub would carry no description.
        honours=frozenset({"drop"}),
        # The list is the career site's own search: what it shows can be applied to.
        observes=True),
    reports_stop=True,   # a bot wall past the first list page, or the detail breaker
    # A failed detail drops the row, so what came back is not the board. The ids of the list
    # itself are, once they add up to its TotalJobsCount; run_expire's per-id check closes the
    # rest.
    absence_closes=False,
    reports_complete=True,
    # Requisition ids are numbered per Oracle tenant: two hosts can share one.
    id_scope="company")
_BASE = "https://{host}/hcmRestApi/resources/latest/"
LIST = _BASE + "recruitingCEJobRequisitions"
API = _BASE + "recruitingCEJobRequisitionDetails/{req_id}"
# The list caps a page at 200. At 100 the breaker's probes (_paged.paged_details), which spread
# over one page, stay as spread as on the other paged boards.
PAGE = 100
# The site goes into the finder, where a ',' or ';' would add a parameter of its own.
_SITE = re.compile(r"[A-Za-z0-9._-]+")
# JD sections in display order; ExternalDescriptionStr is the main body.
_SECTIONS = (
    "ExternalDescriptionStr",
    "ExternalResponsibilitiesStr",
    "ExternalQualificationsStr",
)


def _split_slug(slug: str) -> tuple[str, str]:
    """slug is "{host}/{site}". Returns (host, site); site may be empty."""
    host, _, site = (slug or "").partition("/")
    return host, site


def _job_url(host: str, site: str, external_id: str) -> str:
    return f"https://{host}/hcmUI/CandidateExperience/en/sites/{site}/job/{external_id}"


def parse_job(detail_payload: dict, slug: str, external_id: str,
              company_name: str) -> dict:
    """Build one canonical posting from a requisition-detail response.

    external_id is the URL's requisition id (what the resolver surfaced and what
    we fetched by) — NOT the payload's internal RequisitionId — so dedup and
    keep-only-surfaced hold.
    """
    p = detail_payload or {}
    # The detail resource is sometimes wrapped as {items:[{...}]}.
    if isinstance(p.get("items"), list) and p["items"]:
        p = p["items"][0]
    host, site = _split_slug(slug)
    blobs = [str(p[k]) for k in _SECTIONS if p.get(k) and str(p[k]).strip()]
    return {
        "source": SOURCE,
        "external_id": str(external_id),
        "company_name": company_name,
        "job_title": (p.get("Title") or "").strip(),
        "location": (p.get("PrimaryLocation") or None),
        "job_url": _job_url(host, site, external_id),
        "description": html_to_text("\n\n".join(blobs)),
        "posted_at": to_iso_date(p.get("ExternalPostedStartDate")),
    }


def detail_host(slug: str) -> str:
    return _split_slug(slug)[0]


def tenant(slug: str) -> str:
    """The Oracle tenant: the host, which every site of one company shares."""
    return _split_slug(slug)[0].lower()


def fetch_one(slug: str, external_id: str, company_name: str,
              session: requests.Session | None = None,
              timeout: int = 20) -> dict | None:
    """Fetch ONE Oracle requisition by id. Returns a canonical posting or None. A requisition
    no longer posted answers 404 (seen 2026-12-22); one that answers with no item raises as
    the 404 it amounts to, so the re-check closes it."""
    http = session or requests
    host, _ = _split_slug(slug)
    if not host or not external_id:
        return None
    resp = get_redirect_safe(http, slug_url(API, host=host, req_id=external_id),
                             timeout=timeout)
    resp.raise_for_status()
    payload = resp.json()
    if _no_requisition(payload):
        raise gone("oracle requisition answered with no item")
    return parse_job(payload, slug, external_id, company_name)


def _no_requisition(payload) -> bool:
    return isinstance(payload, dict) and payload.get("items") == []


def _list_url(slug: str) -> tuple[str, str]:
    """(list URL, site) of a "{host}/{site}" slug, or ValueError before any request."""
    host, site = _split_slug(slug)
    if not host or not _SITE.fullmatch(site):
        raise ValueError(f"oracle slug must be 'host/site', got {slug!r}")
    return slug_url(LIST, host=host), site


def _list_page(http, url: str, site: str, offset: int, limit: int, timeout: int):
    """(postings, TotalJobsCount) of one list page. A response without the search item, or
    without a whole-number total, is malformed, not an empty board."""
    finder = (f"findReqs;siteNumber={site},facetsList=NONE,limit={limit},offset={offset},"
              "sortBy=POSTING_DATES_DESC")
    resp = get_redirect_safe(http, url, timeout=timeout, params={
        "onlyData": "true", "expand": "requisitionList", "finder": finder})
    resp.raise_for_status()
    data = resp.json()
    items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(items, list) or not items or not isinstance(items[0], dict):
        raise ValueError("oracle list answered without its search item")
    total = items[0].get("TotalJobsCount")
    if type(total) is not int:
        raise ValueError(f"oracle list answered without a whole-number total: {total!r}")
    return items[0].get("requisitionList") or [], total


def has_listings(slug: str, session: requests.Session | None = None,
                 timeout: int = 20) -> bool:
    """Whether the career site lists any posting, from one list page (verify-on-add, #231):
    `fetch` would make a detail GET per posting."""
    url, site = _list_url(slug)
    return bool(_list_page(session or requests, url, site, 0, 1, timeout)[0])


def parse_stub(stub: dict, slug: str, company_name: str) -> dict:
    """The list entry as a posting the stub gate can judge: id, title, location, date, no
    description (that needs the detail GET)."""
    host, site = _split_slug(slug)
    pid = str(stub.get("Id") or "")
    return {"source": SOURCE, "external_id": pid, "company_name": company_name,
            "job_title": (stub.get("Title") or "").strip(),
            "location": stub.get("PrimaryLocation") or None,
            "job_url": _job_url(host, site, pid), "description": "",
            "posted_at": to_iso_date(stub.get("PostedDate"))}


def fetch(slug: str, company_name: str, session: requests.Session | None = None,
          timeout: int = 20, keep=None, stopped: list | None = None,
          complete: set | None = None) -> list[dict]:
    """List a career site, then one detail GET per posting. `keep(stub)` is the optional stub
    gate: only 'drop' is honoured, skipping that detail GET. A failed detail, or one that
    answers with no requisition, returns nothing for that posting. `stopped`: see
    `_paged.paged_details`. `complete` gets the id of every listed posting when the ids read
    add up to the TotalJobsCount every page stated."""
    url, site = _list_url(slug)
    host, _ = _split_slug(slug)
    listed: set[str] = set()
    totals: list = []

    def _page(http, offset):
        stubs, total = _list_page(http, url, site, offset, PAGE, timeout)
        if stubs:                # a page past the end states nothing
            ids = {str(s["Id"]) for s in stubs if s.get("Id")}
            if not ids - listed:
                # A host that ignores the offset would be walked, and its details asked, forever.
                raise ValueError(f"oracle list page at offset {offset} lists no new posting")
            listed.update(ids)
            totals.append(total)
        return stubs, total

    def _row(http, stub, detail):
        pid = str(stub.get("Id") or "")
        if not pid:
            return None  # id-less entry: no detail GET
        if keep is not None and keep(parse_stub(stub, slug, company_name)) == "drop":
            return None  # never stored, no detail call

        def job():
            resp = get_redirect_safe(http, slug_url(API, host=host, req_id=pid), timeout=timeout)
            resp.raise_for_status()
            payload = resp.json()
            if _no_requisition(payload):
                return None      # answered: no such requisition now
            return parse_job(payload, slug, pid, company_name)
        return detail(job)   # None skips one bad posting

    postings = paged_details(session, fetch_page=_page, build_row=_row,
                             label=f"{SOURCE}/{slug}", stopped=stopped, throttle=(429,))
    if complete is not None and whole_list(listed, totals):
        complete |= listed
    return postings
