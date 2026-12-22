"""The Oracle Recruiting Cloud adapter: one requisition by id (the feed and the re-check), and a
career site's paged list as a watchlist board (#581). Synthetic responses in the shape the public
endpoints answer with; no network."""
from __future__ import annotations

import re

import pytest
import requests

from ats_worker import db, pipeline
from ats_worker.fetch import board_has_listings, fetch_company, oracle
from ats_worker.util import POSTING_FIELDS
from tests._helpers import FakeSession, insert_boards
from tests._walls import Resp, challenge

# The detail body's internal RequisitionId DIFFERS from the URL req id on purpose:
# the adapter must key on the URL id (what the resolver surfaced), not the body's.
DETAIL = {
    "Title": "Equity Quant Researcher",
    "RequisitionId": 300082384493036,
    "PrimaryLocation": "London",
    "ExternalDescriptionStr": "<p>Build <strong>quant</strong> models.</p>",
    "ExternalResponsibilitiesStr": "<ul><li>Research markets</li></ul>",
    "ExternalQualificationsStr": "<p>PhD preferred.</p>",
}

SLUG_ONE = "acme.fa.oraclecloud.com/CX_1001"


def test_parse_job_builds_canonical():
    p = oracle.parse_job(DETAIL, slug=SLUG_ONE, external_id="210706680", company_name="Acme")
    assert set(p.keys()) == set(POSTING_FIELDS)
    assert p["source"] == "oracle"
    # external_id is the URL req id, NOT the payload's internal RequisitionId.
    assert p["external_id"] == "210706680"
    assert p["company_name"] == "Acme"
    assert p["job_title"] == "Equity Quant Researcher"
    assert p["location"] == "London"
    assert p["job_url"] == ("https://acme.fa.oraclecloud.com/hcmUI/CandidateExperience/"
                            "en/sites/CX_1001/job/210706680")
    # all three sections stitched + flattened to readable text
    assert "quant" in p["description"]
    assert "Research markets" in p["description"]
    assert "PhD" in p["description"]
    assert "<" not in p["description"] and ">" not in p["description"]


@pytest.mark.parametrize("dates,posted_at", [
    ({"ExternalPostedStartDate": "2026-05-04T11:08:14+00:00",
      "ExternalPostedEndDate": "2026-06-30T00:00:00+00:00"}, "2026-05-04"),
    ({"ExternalPostedStartDate": None, "ExternalPostedEndDate": "2026-06-30T00:00:00+00:00"}, None),
])
def test_the_posted_date_is_the_start_never_the_end(dates, posted_at):
    p = oracle.parse_job({**DETAIL, **dates}, slug=SLUG_ONE, external_id="1", company_name="Co")
    assert p["posted_at"] == posted_at


def test_parse_job_handles_items_wrapper_and_empty_fields():
    p = oracle.parse_job({"items": [{"Title": "Role"}]}, slug=SLUG_ONE,
                         external_id="1", company_name="Co")
    assert p["job_title"] == "Role"
    assert p["location"] is None
    assert p["description"] == ""


def test_fetch_one_hits_detail_endpoint():
    sess = FakeSession(payload=DETAIL)
    p = oracle.fetch_one(SLUG_ONE, "210706680", "Acme", session=sess, timeout=20)
    method, url, kwargs = sess.calls[0]
    assert method == "GET"
    assert url == ("https://acme.fa.oraclecloud.com/hcmRestApi/resources/latest/"
                   "recruitingCEJobRequisitionDetails/210706680")
    assert p["external_id"] == "210706680"
    assert p["job_title"] == "Equity Quant Researcher"


def test_fetch_one_missing_host_or_id_returns_none():
    sess = FakeSession(payload=DETAIL)
    assert oracle.fetch_one("", "1", "Co", session=sess) is None
    assert oracle.fetch_one(SLUG_ONE, "", "Co", session=sess) is None


def test_fetch_one_propagates_http_error():
    sess = FakeSession(payload={}, raise_exc=requests.HTTPError("500"))
    with pytest.raises(requests.HTTPError):
        oracle.fetch_one(SLUG_ONE, "1", "Co", session=sess)


# --- the career site's list (#581) ---------------------------------------------

SLUG = "acme.fa.em3.oraclecloud.com/CX_1"
LIST = "https://acme.fa.em3.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitions"
JD = "<p>Build things in Python.</p>" * 20


def _finder(params):
    name, _, rest = params["finder"].partition(";")
    assert name == "findReqs"
    return dict(p.split("=", 1) for p in rest.split(","))


class Site:
    """`ids` listed newest first; `total` the TotalJobsCount each page states (default: len)."""

    def __init__(self, ids, *, total=len, details=None, then=None, page_answer=None):
        self.ids, self.total, self.then, self.page_answer = list(ids), total, then, page_answer
        self.details_of = details or {}
        self.lists, self.details = [], []

    def get(self, url, params=None, **kw):
        if url == LIST:
            f = _finder(params)
            self.lists.append(f)
            refused = self.page_answer and self.page_answer(int(f["offset"]))
            if refused:
                return refused
            at, size = int(f["offset"]), min(int(f["limit"]), 200)
            ids = self.ids[at:at + size]
            total = len(self.ids) if self.total is len else self.total
            if self.then:                # the site changes after this page
                self.ids, self.then = self.then, None
            return Resp(data={"items": [{"TotalJobsCount": total, "requisitionList": [
                {"Id": i, "Title": f"Engineer {i}", "PrimaryLocation": "Austin, TX, United States",
                 "PostedDate": "2026-12-20"} for i in ids]}]})
        rid = url.rsplit("/", 1)[1]
        self.details.append(rid)
        if rid in self.details_of:
            return self.details_of[rid]
        return Resp(data={"items": [{
            "Id": rid, "Title": f"Engineer {rid}", "PrimaryLocation": "Austin, TX, United States",
            "ExternalPostedStartDate": "2026-12-20T10:00:00+00:00", "ExternalDescriptionStr": JD}]})


def test_the_list_is_read_to_its_total_newest_first_without_facets():
    site = Site([str(n) for n in range(250)])
    complete: set = set()
    out = oracle.fetch(SLUG, "Acme", session=site, complete=complete)
    assert [(f["offset"], f["limit"]) for f in site.lists] == [("0", "100"), ("100", "100"), ("200", "100")]
    assert {(f["siteNumber"], f["facetsList"], f["sortBy"]) for f in site.lists} == {
        ("CX_1", "NONE", "POSTING_DATES_DESC")}
    assert len(out) == 250 and complete == {str(n) for n in range(250)}
    p = out[0]
    assert (p["source"], p["external_id"], p["job_title"], p["posted_at"]) == ("oracle", "0", "Engineer 0", "2026-12-20")
    assert p["job_url"] == "https://acme.fa.em3.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/0"
    assert p["description"].startswith("Build things")


@pytest.mark.parametrize("site", [
    # A posting added under the walk pushes one onto the next page, which is read twice.
    Site([str(n) for n in range(150)], then=["new"] + [str(n) for n in range(150)]),
    # The same, and the total is read before the change only: still one short.
    Site([str(n) for n in range(150)], then=["new"] + [str(n) for n in range(150)], total=151),
    Site([str(n) for n in range(150)], total=151),     # the total says one more than was listed
], ids=["shifted", "shifted-one-total", "short"])
def test_a_list_that_does_not_add_up_proves_no_absence(site):
    complete: set = set()
    oracle.fetch(SLUG, "Acme", session=site, complete=complete)
    assert complete == set()


def test_the_stub_gate_drops_before_the_detail_call_and_sees_the_list_fields():
    site, seen = Site(["1", "2"]), []

    def keep(stub):
        seen.append(stub)
        return "drop" if stub["external_id"] == "1" else "hydrate"
    complete: set = set()
    out = oracle.fetch(SLUG, "Acme", session=site, keep=keep, complete=complete)
    assert site.details == ["2"] and [p["external_id"] for p in out] == ["2"]
    assert (seen[0]["job_title"], seen[0]["location"], seen[0]["posted_at"]) == (
        "Engineer 1", "Austin, TX, United States", "2026-12-20")
    assert complete == {"1", "2"}   # a dropped posting is still on the list


def test_a_detail_with_no_requisition_or_a_failure_skips_that_posting_only():
    site = Site(["1", "2", "3"], details={"1": Resp(data={"items": [], "count": 0}), "2": Resp(503)})
    complete: set = set()
    out = oracle.fetch(SLUG, "Acme", session=site, complete=complete)
    assert [p["external_id"] for p in out] == ["3"] and complete == {"1", "2", "3"}


@pytest.mark.parametrize("slug", ["acme.fa.em3.oraclecloud.com", "acme.fa.em3.oraclecloud.com/",
                                  "acme.fa.em3.oraclecloud.com/CX_1,limit=1", "acme.fa.em3.oraclecloud.com/CX;1",
                                  "/CX_1", "10.0.0.5/CX_1"])
def test_a_slug_that_is_no_host_and_site_raises_before_any_request(slug):
    site = Site(["1"])
    with pytest.raises(ValueError):
        oracle.fetch(slug, "Acme", session=site)
    with pytest.raises(ValueError):
        oracle.has_listings(slug, session=site)
    assert site.lists == []


@pytest.mark.parametrize("data", [{}, {"items": []}, {"items": "x"}, []])
def test_a_list_answer_without_the_search_item_is_malformed(data):
    class Odd:
        def get(self, url, **kw):
            return Resp(data=data)
    with pytest.raises(ValueError):
        oracle.fetch(SLUG, "Acme", session=Odd())


def test_the_board_check_reads_one_posting_of_the_list_and_no_detail():
    site = Site([str(n) for n in range(500)])
    assert board_has_listings("oracle", SLUG, "Acme", session=site) is True
    assert [(f["offset"], f["limit"]) for f in site.lists] == [("0", "1")] and site.details == []
    assert board_has_listings("oracle", SLUG, "Acme", session=Site([])) is False


def test_the_tenant_is_the_host():
    assert oracle.tenant("Acme.fa.em3.oraclecloud.com/CX_1") == oracle.tenant(
        "acme.fa.em3.oraclecloud.com/CX_2") == "acme.fa.em3.oraclecloud.com"


PASSES = ["2026-12-20T08:00:00.000Z", "2026-12-21T08:00:00.000Z", "2026-12-22T08:00:00.000Z",
          "2026-12-23T08:00:00.000Z"]


def _pass(conn, site, now):
    pipeline.run_fetch(conn, [{"source": "oracle", "slug": SLUG, "name": "Acme"}], None, now=now,
                       fetch_fn=lambda *a, **k: fetch_company(*a, session=site, **k))


def _open(conn):
    return {r["external_id"] for r in conn.execute(
        "SELECT external_id FROM job_postings WHERE source_state IS NOT 'closed'")}


def test_a_posting_gone_from_whole_lists_closes_and_a_short_list_closes_nothing(db_path):
    conn = db.connect(db_path)
    insert_boards(conn, [{"source": "oracle", "slug": SLUG, "name": "Acme"}])
    _pass(conn, Site(["1", "2", "3"]), PASSES[0])
    assert _open(conn) == {"1", "2", "3"}
    for now in PASSES[1:3]:      # lists that do not add up: no absence is counted
        _pass(conn, Site(["1", "2"], total=3), now)
    assert _open(conn) == {"1", "2", "3"}
    for now in PASSES[1:]:
        _pass(conn, Site(["1", "2"]), now)
    assert _open(conn) == {"1", "2"}


def test_a_posting_the_feed_stored_is_the_same_row_from_the_board(db_path):
    conn = db.connect(db_path)
    insert_boards(conn, [{"source": "oracle", "slug": SLUG, "name": "Acme"}])
    feed_row = oracle.fetch_one(SLUG, "7", "Acme", session=Site([]))
    _pass(conn, Site(["7"]), PASSES[0])
    rows = conn.execute("SELECT external_id, company_slug, job_url FROM job_postings").fetchall()
    assert [tuple(r) for r in rows] == [("7", SLUG, feed_row["job_url"])]


@pytest.mark.parametrize("total", ["150", None, 150.0, True])
def test_a_list_without_a_whole_number_total_is_malformed(total):
    site = Site([str(n) for n in range(150)], total=total)
    with pytest.raises(ValueError, match="whole-number total"):
        oracle.fetch(SLUG, "Acme", session=site)
    assert len(site.lists) == 1 and site.details == []


def test_a_host_that_ignores_the_offset_stops_at_the_first_repeated_page():
    site = Site([str(n) for n in range(300)])

    class Stuck:
        def get(self, url, params=None, **kw):
            if url == LIST:
                params = {**params, "finder": re.sub(r"offset=\d+", "offset=0", params["finder"])}
            return site.get(url, params=params, **kw)
    with pytest.raises(ValueError, match="no new posting"):
        oracle.fetch(SLUG, "Acme", session=Stuck())
    assert len(site.lists) == 2 and len(site.details) == 100   # the first page's, once


def _stored(conn, ids):
    _pass(conn, Site(ids), PASSES[0])
    assert _open(conn) == set(ids)


@pytest.mark.parametrize("answer", [lambda: Resp(503), lambda: challenge(403)], ids=["503", "bot wall"])
def test_a_list_that_fails_after_its_first_page_closes_nothing(db_path, answer):
    conn = db.connect(db_path)
    insert_boards(conn, [{"source": "oracle", "slug": SLUG, "name": "Acme"}])
    ids = [str(n) for n in range(150)]
    _stored(conn, ids)
    for now in PASSES[1:]:       # page 2 fails on every later pass; the second half is unread
        _pass(conn, Site(ids[:100] + ["new"], page_answer=lambda at: at and answer()), now)
    assert _open(conn) >= set(ids)
    # The adapter itself: a 503 raises (the board failed); the wall ends the walk through
    # `stopped`. Neither fills `complete`.
    complete, stopped = set(), []
    site = Site(ids, page_answer=lambda at: at and answer())
    try:
        oracle.fetch(SLUG, "Acme", session=site, complete=complete, stopped=stopped)
    except requests.HTTPError:
        assert answer().status_code == 503
    else:
        assert len(stopped) == 1
    assert complete == set()


@pytest.mark.parametrize("answer", [Resp(404), Resp(data={"items": [], "count": 0})], ids=["404", "no item"])
def test_a_removed_requisition_raises_the_404_the_re_check_closes(answer):
    class Removed:
        def get(self, url, **kw):
            return answer
    with pytest.raises(requests.HTTPError) as exc:
        oracle.fetch_one(SLUG, "7", "Acme", session=Removed())
    assert exc.value.response.status_code == 404
