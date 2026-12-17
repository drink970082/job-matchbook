"""TDD for the added board adapters: pinpoint and workday.

Mirrors tests/test_fetch.py's contract style. pinpoint follows the standard
single-payload `parse_jobs` contract; workday is two-step (a cheap list endpoint
+ an N+1 detail call per posting), so it's exercised separately.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest
import requests

from ats_worker.fetch import pinpoint, workday
from ats_worker.util import POSTING_FIELDS

FIXTURES = Path(__file__).parent / "fixtures"


def load(name: str):
    return json.loads((FIXTURES / name).read_text())


# --- shared shape contract (single-payload adapters) ----------------------

@pytest.mark.parametrize("module,fixture", [(pinpoint, "pinpoint.json")])
def test_adapter_emits_canonical_fields(module, fixture):
    postings = module.parse_jobs(load(fixture), company_name="Acme")
    assert len(postings) == 2
    for p in postings:
        assert set(p.keys()) == set(POSTING_FIELDS)
        assert p["company_name"] == "Acme"
        assert isinstance(p["external_id"], str) and p["external_id"]
        assert p["job_url"].startswith("http")
        assert p["description"].strip()
        assert "<" not in p["description"] and ">" not in p["description"]


# --- pinpoint -------------------------------------------------------------

def test_pinpoint_parsing():
    p = pinpoint.parse_jobs(load("pinpoint.json"), company_name="Wolverine")[0]
    assert p["source"] == "pinpoint"
    assert p["external_id"] == "445793"
    assert p["job_title"] == "Quantitative Analyst"
    assert p["location"] == "Chicago, IL"
    assert p["job_url"] == "https://careers.example.com/en/postings/71814bfd-aaaa"
    # description merges the JD sections (overview + responsibilities + skills)
    assert "systematic trading" in p["description"]
    assert "Backtest signals" in p["description"]
    assert "C++" in p["description"]


# --- workday (two-step: list then per-posting detail) ---------------------

def test_workday_parse_listing_extracts_stubs():
    stubs = workday.parse_listing(load("workday_list.json"))
    assert len(stubs) == 2
    assert stubs[0]["externalPath"] == "/job/Boston/Quantitative-Developer_R1433"


def test_workday_parse_job_builds_canonical():
    p = workday.parse_job(load("workday_detail.json"), company_name="Arrowstreet")
    assert set(p.keys()) == set(POSTING_FIELDS)
    assert p["source"] == "workday"
    # globally-unique GUID, not the per-tenant reqId (dedup is by (source, external_id))
    assert p["external_id"] == "11628fe60202100110ab9934d5870000"
    assert p["job_title"] == "Quantitative Developer"
    assert p["location"] == "Boston"
    assert p["job_url"].startswith("http")
    assert "quantitative developer" in p["description"]
    assert "<" not in p["description"]


def test_workday_parse_job_falls_back_to_reqid_when_no_guid():
    # No globally-unique `id` in the detail: fall back to jobReqId rather than
    # emitting an empty external_id (which would collide under dedup).
    detail = {"jobPostingInfo": {
        "jobReqId": "R999", "title": "X", "location": "NYC",
        "externalUrl": "https://x.wd5.myworkdayjobs.com/s/job/X_R999",
        "jobDescription": "<p>d</p>",
    }}
    assert workday.parse_job(detail, "Co")["external_id"] == "R999"


def test_pinpoint_location_string_or_null():
    payload = {"data": [
        {"id": "1", "title": "A", "url": "https://x/1", "description": "d", "location": "Remote"},
        {"id": "2", "title": "B", "url": "https://x/2", "description": "d", "location": None},
    ]}
    out = pinpoint.parse_jobs(payload, "Co")
    assert out[0]["location"] == "Remote"   # bare string passes through
    assert out[1]["location"] is None       # null -> None


def test_workday_slug_must_have_three_parts():
    with pytest.raises(ValueError):
        workday.fetch("justtenant", "X", session=object())


def test_workday_slug_building_an_unsafe_host_is_rejected():
    # '#' would truncate the hardcoded suffix. test_slug_host.py has the other shapes.
    with pytest.raises(ValueError):
        workday.fetch("127.0.0.1#/dc/site", "X", session=object())


def test_workday_fetch_pages_and_enriches_via_detail():
    # Inject a fake transport to exercise the real pagination + N+1 detail flow
    # without network (the adapter already takes a `session` for this).
    list_payload = load("workday_list.json")
    detail_payload = load("workday_detail.json")

    class FakeResp:
        is_redirect = False

        def __init__(self, data):
            self._data = data

        def raise_for_status(self):
            pass

        def json(self):
            return self._data

    class FakeSession:
        def __init__(self):
            self.posts = []
            self.gets = []

        def post(self, url, json=None, headers=None, timeout=None, **_kw):
            self.posts.append((url, json))
            if json["offset"] == 0:
                return FakeResp(list_payload)
            return FakeResp({"total": 2, "jobPostings": []})

        def get(self, url, headers=None, timeout=None, **_kw):
            self.gets.append(url)
            return FakeResp(detail_payload)

    sess = FakeSession()
    out = workday.fetch("arrowstreetcapital/wd5/Campus_Careers", "Arrowstreet", session=sess)

    assert len(out) == 2  # one canonical posting per listing row, enriched via detail
    assert all(set(p.keys()) == set(POSTING_FIELDS) for p in out)
    assert "arrowstreetcapital.wd5.myworkdayjobs.com" in sess.posts[0][0]
    assert sess.gets[0].endswith(
        "/wday/cxs/arrowstreetcapital/Campus_Careers/job/Boston/Quantitative-Developer_R1433"
    )


def test_workday_fetch_one_pulls_only_the_surfaced_job():
    # The feed routes workday here: ONE detail GET by externalPath, NO whole-board POST.
    detail_payload = load("workday_detail.json")

    class FakeResp:
        is_redirect = False

        def __init__(self, data):
            self._data = data

        def raise_for_status(self):
            pass

        def json(self):
            return self._data

    class FakeSession:
        def __init__(self):
            self.gets = []
            self.posts = []

        def get(self, url, headers=None, timeout=None, **_kw):
            self.gets.append(url)
            return FakeResp(detail_payload)

        def post(self, *a, **k):  # would be the list endpoint — must NEVER be called
            self.posts.append(a)
            return FakeResp({})

    sess = FakeSession()
    p = workday.fetch_one("arrowstreetcapital/wd5/Campus_Careers",
                          "/job/Boston/Quantitative-Developer_R1433", "Arrowstreet", session=sess)
    assert set(p.keys()) == set(POSTING_FIELDS) and p["source"] == "workday"
    assert sess.posts == []  # the whole-board list POST is never made
    assert sess.gets == [
        "https://arrowstreetcapital.wd5.myworkdayjobs.com/wday/cxs/arrowstreetcapital/"
        "Campus_Careers/job/Boston/Quantitative-Developer_R1433"]


@pytest.mark.parametrize("job_url, path", [
    ("https://arrowstreetcapital.wd5.myworkdayjobs.com/Campus_Careers/job/Boston/"
     "Quantitative-Developer_R1433", "/job/Boston/Quantitative-Developer_R1433"),
    # locale prefix, query string and fragment never reach the path
    ("https://relx.wd3.myworkdayjobs.com/en-US/relx/job/UK---London/SE-I_R100158-2"
     "?source=feed#top", "/job/UK---London/SE-I_R100158-2"),
    # the myworkdaysite.com career-site host stores the same /job/... tail
    ("https://wd1.myworkdaysite.com/recruiting/snapchat/snap/job/Bellevue-Washington/"
     "Software-Engineer_R0047198", "/job/Bellevue-Washington/Software-Engineer_R0047198"),
])
def test_workday_recheck_id_is_the_external_path_from_the_stored_job_url(job_url, path):
    assert workday.recheck_id({"job_url": job_url, "external_id": "guid"}) == path


@pytest.mark.parametrize("job_url", [
    "", None, "https://x.wd5.myworkdayjobs.com/site", "https://x.wd5.myworkdayjobs.com/site/job",
    "https://x.wd5.myworkdayjobs.com/site/job/", "https://example.com/site/job/X_R1",
    # dot segments would resolve to another endpoint on the host (a 404 there closes)
    "https://x.wd5.myworkdayjobs.com/site/job/../../../../jobs",
    "https://x.wd5.myworkdayjobs.com/site/job/./X_R1",
])
def test_workday_recheck_id_without_a_job_path_is_none(job_url):
    # No reliable path -> no key: run_expire skips the row instead of guessing a URL.
    assert workday.recheck_id({"job_url": job_url, "external_id": "guid"}) is None


def test_stored_workday_row_rechecks_at_a_well_formed_job_url():
    # The #266 regression: run_expire used to hand fetch_one the stored GUID, which
    # built ".../cxs/tenant/site<guid>" (no slash, no /job/ path) - a URL that serves
    # the HTML career page, never a 404. The stored row must reach the real endpoint.
    row = workday.parse_job(load("workday_detail.json"), company_name="Arrowstreet")
    gets = []

    class Sess:
        def get(self, url, headers=None, timeout=None, **_kw):
            gets.append(url)
            return _Resp(load("workday_detail.json"))

    got = workday.fetch_one("arrowstreetcapital/wd5/Campus_Careers", workday.recheck_id(row),
                            "Arrowstreet", session=Sess())
    assert gets == ["https://arrowstreetcapital.wd5.myworkdayjobs.com/wday/cxs/"
                    "arrowstreetcapital/Campus_Careers/job/Boston/Quantitative-Developer_R1433"]
    assert got["external_id"] == row["external_id"]


def test_workday_fetch_one_refuses_a_guid_instead_of_building_a_bad_url():
    # Fail loud: a GUID is a different id space from the /job/... path fetch_one takes.
    class NoNetwork:
        def get(self, *a, **k):
            raise AssertionError("no request may be built from a GUID")

    with pytest.raises(ValueError, match="external path"):
        workday.fetch_one("a/wd5/site", "0097a525e76e1001a94b5c05949c0000", "Co",
                          session=NoNetwork())


def test_workday_fetch_one_missing_args_returns_none():
    assert workday.fetch_one("", "/job/x", "Co", session=object()) is None
    assert workday.fetch_one("a/b/c", "", "Co", session=object()) is None


# --- workday pagination + failure-isolation fakes -------------------------
#
# A configurable fake transport for the multi-page tests. `pages` is the list
# of list-endpoint responses returned in order of POST (keyed by request order,
# not offset, so a test can model whatever total/stub combo it wants). Detail
# GETs are SYNTHESIZED per requested path so every posting carries a distinct,
# globally-unique `id` (otherwise dedup/count assertions would be meaningless).


class _Resp:
    is_redirect = False

    def __init__(self, data, *, raise_exc=None):
        self._data = data
        self._raise_exc = raise_exc

    def raise_for_status(self):
        if self._raise_exc is not None:
            raise self._raise_exc

    def json(self):
        return self._data


def _stubs(paths):
    """Build jobPostings stubs from a list of externalPath suffixes."""
    return [{"title": f"Job {p}", "externalPath": p, "locationsText": "Boston"} for p in paths]


class _PagedSession:
    """Returns the configured list `pages` in POST order; synthesizes details.

    `pages` is a list of (total, [externalPath, ...]) tuples. `bad_detail_paths`
    holds paths whose detail GET should raise (per-detail failure isolation).
    """

    def __init__(self, pages, *, bad_detail_paths=()):
        self._pages = pages
        self._bad = set(bad_detail_paths)
        self.posts = []
        self.gets = []

    def post(self, url, json=None, headers=None, timeout=None, **_kw):
        idx = len(self.posts)
        self.posts.append((url, json))
        total, paths = self._pages[idx] if idx < len(self._pages) else (0, [])
        return _Resp({"total": total, "jobPostings": _stubs(paths)})

    def get(self, url, headers=None, timeout=None, **_kw):
        self.gets.append(url)
        for p in self._bad:
            if url.endswith(p):
                return _Resp(None, raise_exc=requests.HTTPError("boom"))
        # Synthesize a distinct detail payload keyed off the requested path so
        # each posting's external_id (the GUID) is unique.
        return _Resp({
            "jobPostingInfo": {
                "id": f"guid{abs(hash(url)) % (10**12)}",
                "title": "Synthesized Role",
                "location": "Boston",
                "externalUrl": "https://x.wd5.myworkdayjobs.com" + url.split(".com")[-1],
                "jobDescription": "<p>role at " + url + "</p>",
            }
        })


def test_workday_fetch_paginates_two_full_pages():
    # M1+M2+M3: total=25; page 1 (offset=0) -> 20 stubs, page 2 (offset=20) -> 5.
    # The buggy terminator (`offset >= (total or 0)` after `offset += PAGE`) is
    # fine here only because total is a real int; the real regression this
    # guards is that the second POST happens at all (existing test never did 2
    # *full* list POSTs) and that all 25 rows are enriched.
    page1 = (25, [f"/job/a/Role-{i}" for i in range(20)])
    page2 = (25, [f"/job/b/Role-{i}" for i in range(20, 25)])
    sess = _PagedSession([page1, page2])

    out = workday.fetch("acme/wd5/Careers", "Acme", session=sess)

    assert len(out) == 25
    # exactly two list POSTs (page 1 full, page 2 the remainder)
    list_posts = [p for p in sess.posts]
    assert len(list_posts) == 2
    assert list_posts[0][1]["offset"] == 0
    assert list_posts[1][1]["offset"] == 20  # M2: offset advanced by stub count
    # every external_id distinct -> dedup-safe
    assert len({p["external_id"] for p in out}) == 25


def test_workday_fetch_continues_when_total_is_null():
    # M1: total absent/null must NOT stop after page 1. Terminate only on an
    # empty page. Page 1 returns 3 stubs (total=None), page 2 returns 0.
    page1 = (None, ["/job/a/R1", "/job/a/R2", "/job/a/R3"])
    page2 = (None, [])
    sess = _PagedSession([page1, page2])

    out = workday.fetch("acme/wd5/Careers", "Acme", session=sess)

    assert len(out) == 3  # all stubs fetched, not just page 1
    assert len(sess.posts) == 2  # second POST happened to discover the empty page


def test_workday_fetch_short_nonfinal_page_does_not_skip_rows():
    # M2: a short non-final page (pages of 15 with total=40) must not skip rows.
    # If offset advanced by PAGE(20) instead of len(stubs)(15), page 2 would
    # request offset=20 and silently skip rows 15-19.
    page1 = (40, [f"/job/a/R{i}" for i in range(15)])
    page2 = (40, [f"/job/b/R{i}" for i in range(15, 30)])
    page3 = (40, [f"/job/c/R{i}" for i in range(30, 40)])
    sess = _PagedSession([page1, page2, page3])

    out = workday.fetch("acme/wd5/Careers", "Acme", session=sess)

    assert len(out) == 40
    assert [p[1]["offset"] for p in sess.posts] == [0, 15, 30]


def test_workday_fetch_isolates_per_detail_failure():
    # m1: one posting's detail GET raising (404/500) must SKIP that posting and
    # still return the rest of the company (no whole-fetch abort).
    page1 = (2, ["/job/good/R1", "/job/bad/R2"])
    sess = _PagedSession([page1], bad_detail_paths=["/job/bad/R2"])

    out = workday.fetch("acme/wd5/Careers", "Acme", session=sess)

    assert len(out) == 1  # the good posting survives the bad one
    assert sess.gets[-1].endswith("/job/bad/R2")  # the bad detail was attempted


def test_workday_fetch_skips_empty_external_id():
    # m3: a parsed posting with empty external_id (no id, no jobReqId) must be
    # skipped so two such rows don't collide under (source, external_id) dedup.
    class _IdlessSession:
        def __init__(self):
            self.posts = []
            self.gets = []

        def post(self, url, json=None, headers=None, timeout=None, **_kw):
            self.posts.append((url, json))
            if json["offset"] == 0:
                return _Resp({"total": 2, "jobPostings": _stubs(["/job/a/R1", "/job/a/R2"])})
            return _Resp({"total": 2, "jobPostings": []})

        def get(self, url, headers=None, timeout=None, **_kw):
            self.gets.append(url)
            if url.endswith("/job/a/R1"):
                # has a real GUID
                return _Resp({"jobPostingInfo": {"id": "GUID1", "title": "Good",
                                                 "location": "Boston",
                                                 "externalUrl": "https://x.com/a",
                                                 "jobDescription": "<p>good</p>"}})
            # missing both id and jobReqId -> external_id == ""
            return _Resp({"jobPostingInfo": {"title": "Bad", "location": "Boston",
                                             "externalUrl": "https://x.com/b",
                                             "jobDescription": "<p>bad</p>"}})

    sess = _IdlessSession()
    out = workday.fetch("acme/wd5/Careers", "Acme", session=sess)

    assert len(out) == 1
    assert out[0]["external_id"] == "GUID1"
    assert all(p["external_id"] for p in out)  # none empty


# --- pinpoint linkless skip -----------------------------------------------

def test_pinpoint_skips_linkless_postings():
    # m2: a posting with no usable `url` violates the job_url contract (others
    # assert startswith http) and writes an unclickable record -> drop it.
    postings = pinpoint.parse_jobs(load("pinpoint_linkless.json"), company_name="Acme")
    assert len(postings) == 1  # only the linked posting kept
    assert all(p["job_url"].startswith("http") for p in postings)
    assert postings[0]["external_id"] == "100"


# --- workday posted_at capture --------------------------------------------

def test_workday_captures_posted_at():
    from ats_worker.fetch import workday
    info = {"jobPostingInfo": {"id": "g1", "title": "X", "externalUrl": "http://x",
                               "jobDescription": "y", "startDate": "2026-04-17"}}
    assert workday.parse_job(info, "Acme")["posted_at"] == "2026-04-17"


# --- workday stub gate (drop-only) ----------------------------------------
# workday shares phenom's N+1 shape but its list stub carries NO GUID (parse_job
# reads external_id from the DETAIL payload), so a stored stub would key on
# jobReqId and could double-insert. The gate therefore honours ONLY 'drop' —
# which stores nothing and so has no id at all. See the 2026-07-21 stub-gate
# design, §Scope.

class _WdGateSession:
    """Fake transport that records every detail GET, so a skipped N+1 is visible."""

    def __init__(self):
        self.gets = []

    class _Resp:
        is_redirect = False

        def __init__(self, data):
            self._data = data

        def raise_for_status(self):
            pass

        def json(self):
            return self._data

    def post(self, url, json=None, headers=None, timeout=None, **_kw):
        if json["offset"] == 0:
            return self._Resp(load("workday_list.json"))
        return self._Resp({"total": 2, "jobPostings": []})

    def get(self, url, headers=None, timeout=None, **_kw):
        self.gets.append(url)
        return self._Resp(load("workday_detail.json"))


SLUG_WD = "arrowstreetcapital/wd5/Campus_Careers"


def _drop_research(stub):
    return "drop" if "research" in (stub["job_title"] or "").lower() else "hydrate"


def test_workday_stub_gate_skips_the_dropped_detail_call():
    sess = _WdGateSession()
    out = workday.fetch(SLUG_WD, "Arrowstreet", session=sess, keep=_drop_research)
    assert len(sess.gets) == 1                       # Research Engineer never hydrated
    assert "Quantitative-Developer_R1433" in sess.gets[0]
    assert len(out) == 1


def test_workday_stub_gate_hydrates_a_discard_instead_of_storing_it():
    # THE safety property: 'discard' stores an un-hydrated stub on phenom, but a
    # workday stub has no GUID, so storing one risks a double-insert. workday must
    # fall through and hydrate instead — never emit a row keyed on jobReqId.
    sess = _WdGateSession()
    out = workday.fetch(SLUG_WD, "Arrowstreet", session=sess, keep=lambda stub: "discard")
    assert len(sess.gets) == 2                       # both hydrated, nothing short-circuited
    guid = "11628fe60202100110ab9934d5870000"
    assert all(p["external_id"] == guid for p in out)           # GUID, never jobReqId "R1433"
    assert all(p["description"] for p in out)


def test_workday_stub_gate_fails_open_on_an_unknown_verdict():
    sess = _WdGateSession()
    out = workday.fetch(SLUG_WD, "Arrowstreet", session=sess, keep=lambda stub: "nonsense")
    assert len(sess.gets) == 2 and len(out) == 2     # a broken predicate costs, never loses


def test_workday_no_keep_is_todays_behavior():
    sess = _WdGateSession()
    assert len(workday.fetch(SLUG_WD, "Arrowstreet", session=sess)) == 2
    assert len(sess.gets) == 2


def test_workday_parse_stub_carries_no_external_id():
    # The gate's stub is deliberately unstorable: it has the fields the
    # deterministic filters read and nothing that could be mistaken for a row.
    stub = workday.parse_stub(load("workday_list.json")["jobPostings"][0], "Arrowstreet")
    assert stub["job_title"] == "Quantitative Developer"
    assert stub["location"] == "Boston"
    assert stub["posted_at"] is None          # no `now` -> can't date relative prose
    assert "external_id" not in stub


def test_workday_parse_stub_dates_relative_prose_when_now_given():
    # "Posted 30+ Days Ago" is a lower-bound age; with `now` it becomes an ISO date
    # 30 days back, so the max_age gate can drop it before the detail call.
    raw = load("workday_list.json")["jobPostings"][0]
    assert raw["postedOn"] == "Posted 30+ Days Ago"
    stub = workday.parse_stub(raw, "Arrowstreet", now="2026-02-01")
    assert stub["posted_at"] == "2026-01-02"          # 2026-02-01 minus 30 days


@pytest.mark.parametrize("prose", [
    "Posted Today", "Posted Yesterday",               # too recent to ever be "too old"
    "Publie il y a 30+ jours", "Vor 30+ Tagen", "",   # unrecognized wording -> keep
    None,
])
def test_workday_parse_stub_keeps_unrecognized_or_recent_prose(prose):
    # The safety property: anything not a confidently-parsed "N+ Days Ago" leaves
    # posted_at None, which the age gate treats as keep. A mis-parse never drops.
    stub = workday.parse_stub({"title": "X", "postedOn": prose}, "Arrowstreet",
                              now="2026-02-01")
    assert stub["posted_at"] is None


def test_workday_fetch_threads_now_into_the_stub_gate():
    # `now` must reach parse_stub inside fetch so a posted_at-reading gate sees a date.
    sess = _WdGateSession()
    seen = {}

    def keep(stub):
        seen[stub["job_title"]] = stub["posted_at"]
        return "hydrate"

    workday.fetch(SLUG_WD, "Arrowstreet", session=sess, keep=keep, now="2026-02-01")
    assert seen["Quantitative Developer"] == "2026-01-02"   # dated, not None


def test_workday_is_wired_into_the_pipeline_stub_gate():
    from ats_worker.fetch import STUB_GATE_SOURCES
    assert "workday" in STUB_GATE_SOURCES
