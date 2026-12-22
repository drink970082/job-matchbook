"""TDD for the SmartRecruiters two-step board adapter.

Mirrors tests/test_fetch_new.py's workday style: a cheap paged list endpoint +
an N+1 detail call per posting (the list payload carries only stubs). Exercised
with an injected fake session so there's no network.
"""
from __future__ import annotations

import pytest
import requests

from ats_worker import db, pipeline
from ats_worker.fetch import smartrecruiters as sr
from ats_worker.util import POSTING_FIELDS

# --- canonical inline payloads --------------------------------------------

LIST_PAGE = {
    "totalFound": 2,
    "limit": 100,
    "offset": 0,
    "content": [
        {
            "id": "abc-111",
            "name": "Software Engineer",
            "location": {"city": "London", "region": "England", "country": "uk", "remote": False},
            "ref": "https://api.smartrecruiters.com/v1/companies/Acme/postings/abc-111",
        },
        {
            "id": "def-222",
            "name": "Data Scientist",
            "location": {"city": "Remote", "country": "us", "remote": True},
            "ref": "https://api.smartrecruiters.com/v1/companies/Acme/postings/def-222",
        },
    ],
}

DETAIL = {
    "abc-111": {
        "id": "abc-111",
        "name": "Software Engineer",
        "location": {"city": "London", "region": "England", "country": "uk"},
        "jobAd": {"sections": {
            "jobDescription": {"title": "Job Description",
                               "text": "<p>Build <strong>Python</strong> services.</p>"},
            "qualifications": {"title": "Qualifications",
                               "text": "<ul><li>5 years experience</li></ul>"},
            "additionalInformation": {"title": "More", "text": "<p>Visa sponsorship.</p>"},
        }},
    },
    "def-222": {
        "id": "def-222",
        "name": "Data Scientist",
        "location": {"city": "Remote", "country": "us"},
        "jobAd": {"sections": {
            "jobDescription": {"title": "Job Description", "text": "<p>Model things.</p>"},
        }},
    },
}


class _Resp:
    def __init__(self, data, *, raise_exc=None, status_code=None):
        self._data = data
        self._raise_exc = raise_exc
        self.status_code = status_code

    def raise_for_status(self):
        if self._raise_exc is not None:
            raise self._raise_exc

    def json(self):
        return self._data


class _FakeSession:
    """First GET (no /{id} suffix) returns the list page; the page-2 GET (offset
    advanced past totalFound) returns an empty page; detail GETs are keyed by id.
    `bad_ids` makes that posting's detail GET raise (failure isolation)."""

    def __init__(self, *, bad_ids=(), inactive_ids=()):
        self._bad = set(bad_ids)
        self._inactive = set(inactive_ids)
        self.gets = []

    def get(self, url, params=None, timeout=None):
        self.gets.append((url, params))
        base = "https://api.smartrecruiters.com/v1/companies/Acme/postings"
        if url == base:  # list endpoint
            if (params or {}).get("offset", 0) == 0:
                return _Resp(LIST_PAGE)
            return _Resp({"totalFound": 2, "limit": 100, "offset": 100, "content": []})
        pid = url.rsplit("/", 1)[-1]  # detail endpoint
        if pid in self._bad:
            return _Resp(None, raise_exc=requests.HTTPError("boom"))
        payload = DETAIL[pid]
        if pid in self._inactive:
            payload = {**payload, "active": False}
        return _Resp(payload)


# --- stub gate (#231) -------------------------------------------------------

def test_fetch_skips_the_detail_get_of_a_dropped_stub_and_hydrates_the_rest():
    session = _FakeSession()
    seen = []

    def keep(stub):
        seen.append((stub["external_id"], stub["job_title"], stub["location"]))
        return "drop" if stub["job_title"] == "Data Scientist" else "discard"   # discard still hydrates

    out = sr.fetch("Acme", "Acme Corp", session=session, keep=keep)
    assert seen == [("abc-111", "Software Engineer", "London, England, uk"),
                    ("def-222", "Data Scientist", "Remote, us")]
    assert [p["external_id"] for p in out] == ["abc-111"]
    assert [u for u, _ in session.gets if u.endswith("def-222")] == [], "no detail GET for the drop"


def test_the_list_dates_a_posting_so_an_old_one_costs_no_detail_get(db_path, monkeypatch):
    """#557: the age limit judges `releasedDate` on the stub, through run_fetch as a pass runs it."""
    dated = {"abc-111": "2026-05-20T09:30:00.000Z", "def-222": "2024-01-16T09:30:00.000Z"}
    page = {**LIST_PAGE, "content": [{**s, "releasedDate": dated[s["id"]]} for s in LIST_PAGE["content"]]}
    monkeypatch.setitem(globals(), "LIST_PAGE", page)
    for pid, at in dated.items():
        monkeypatch.setitem(DETAIL, pid, {**DETAIL[pid], "releasedDate": at})
    session, counts = _FakeSession(), {}
    conn = db.connect(db_path)
    pipeline.run_fetch(conn, [{"source": "smartrecruiters", "slug": "Acme", "name": "Acme"}], None,
                       now="2026-06-01T00:00:00.000Z", max_age_days=30, counts=counts,
                       fetch_fn=lambda source, slug, name, **kw: sr.fetch(slug, name, session=session, **kw))
    assert [tuple(r) for r in conn.execute("SELECT external_id, posted_at FROM job_postings")] == [
        ("abc-111", "2026-05-20")]
    assert (counts["listed"], counts["dropped_age"], counts["detail_failed"]) == (2, 1, 0)
    assert not [u for u, _ in session.gets if u.endswith("def-222")]


def test_a_stored_posting_the_age_limit_drops_stays_seen_and_still_closes(db_path, monkeypatch):
    """#557: a stored open posting whose list entry is now too old still gets its detail call, so
    the list keeps it seen and an inactive one closes; a closed one is not asked for or reopened."""
    old = "2024-01-16T09:30:00.000Z"
    page = {**LIST_PAGE, "content": [{**s, "releasedDate": old} for s in LIST_PAGE["content"]]
            + [{"id": "ghi-333", "name": "Analyst", "releasedDate": old}]}
    monkeypatch.setitem(globals(), "LIST_PAGE", page)
    monkeypatch.setitem(DETAIL, "ghi-333", {"id": "ghi-333", "name": "Analyst", "jobAd": {}})
    monkeypatch.setitem(DETAIL, "abc-111", {**DETAIL["abc-111"], "releasedDate": old})
    conn = db.connect(db_path)
    before, now = "2026-05-01T00:00:00.000Z", "2026-06-01T00:00:00.000Z"
    db.upsert_postings(conn, [{"source": "smartrecruiters", "external_id": i, "company_slug": "Acme",
                               "company_name": "Acme", "job_title": "Role", "job_url": f"https://x/{i}",
                               "description": "text"} for i in ("abc-111", "def-222", "ghi-333")], now=before)
    db.record_seen(conn, [r[0] for r in conn.execute("SELECT id FROM job_postings")], now=before)
    conn.execute("UPDATE job_postings SET source_state='closed' WHERE external_id='ghi-333'")
    conn.commit()
    session, counts = _FakeSession(inactive_ids={"def-222"}), {}
    pipeline.run_fetch(conn, [{"source": "smartrecruiters", "slug": "Acme", "name": "Acme"}], None,
                       now=now, max_age_days=30, counts=counts,
                       fetch_fn=lambda source, slug, name, **kw: sr.fetch(slug, name, session=session, **kw))
    rows = {r["external_id"]: (r["source_state"], r["source_last_seen_at"]) for r in conn.execute(
        "SELECT external_id, source_state, source_last_seen_at FROM job_postings")}
    assert rows["abc-111"] == ("available", now)
    assert rows["def-222"][0] == "closed"
    assert rows["ghi-333"] == ("closed", before)
    assert not [u for u, _ in session.gets if u.endswith("ghi-333")]
    assert (counts["listed"], counts["dropped_age"], counts["inactive"], counts["detail_failed"]) == (3, 2, 1, 0)


# --- parse_listing --------------------------------------------------------

def test_parse_listing_extracts_stubs():
    stubs = sr.parse_listing(LIST_PAGE)
    assert len(stubs) == 2
    assert stubs[0]["id"] == "abc-111"


def test_parse_listing_handles_non_dict():
    assert sr.parse_listing(None) == []
    assert sr.parse_listing([]) == []


# --- parse_job ------------------------------------------------------------

def test_parse_job_builds_canonical():
    p = sr.parse_job(DETAIL["abc-111"], slug="Acme", company_name="Acme Corp")
    assert set(p.keys()) == set(POSTING_FIELDS)
    assert p["source"] == "smartrecruiters"
    assert p["external_id"] == "abc-111"
    assert p["company_name"] == "Acme Corp"
    assert p["job_title"] == "Software Engineer"
    # location assembled as "city, region, country"
    assert p["location"] == "London, England, uk"
    # canonical apply URL is the public jobs host, NOT the api host
    assert p["job_url"] == "https://jobs.smartrecruiters.com/Acme/abc-111"
    # description concatenates the available sections, flattened to text
    assert "Python" in p["description"]
    assert "5 years experience" in p["description"]
    assert "Visa sponsorship" in p["description"]
    assert "<" not in p["description"] and ">" not in p["description"]


def test_parse_job_partial_location_and_sections():
    p = sr.parse_job(DETAIL["def-222"], slug="Acme", company_name="Acme")
    # only city + country present -> "city, country"
    assert p["location"] == "Remote, us"
    assert p["description"] == "Model things."


def test_parse_job_empty_location_is_none():
    p = sr.parse_job({"id": "x", "name": "Role", "jobAd": {"sections": {}}},
                     slug="Acme", company_name="Acme")
    assert p["location"] is None
    assert p["description"] == ""
    assert p["job_url"] == "https://jobs.smartrecruiters.com/Acme/x"


# --- fetch_one (feed path: only the surfaced id, never the whole board) ----

def test_fetch_one_fetches_only_the_surfaced_posting():
    sess = _FakeSession()
    p = sr.fetch_one("Acme", "abc-111", "Acme Corp", session=sess)
    assert p["external_id"] == "abc-111"
    assert p["job_title"] == "Software Engineer"
    assert "Python" in p["description"]
    # exactly ONE detail GET — the list endpoint (the N+1 whole-board cost) is never hit
    assert sess.gets == [
        ("https://api.smartrecruiters.com/v1/companies/Acme/postings/abc-111", None)]


def test_fetch_one_missing_id_returns_none_without_fetching():
    sess = _FakeSession()
    assert sr.fetch_one("Acme", "", "Acme Corp", session=sess) is None
    assert sess.gets == []


def test_fetch_one_raises_an_explicitly_inactive_detail_as_a_404():
    # What the re-check closes a posting on (#329): nobody can apply to it.
    sess = _FakeSession(inactive_ids=["abc-111"])
    with pytest.raises(requests.HTTPError) as exc:
        sr.fetch_one("Acme", "abc-111", "Acme Corp", session=sess)
    assert exc.value.response.status_code == 404
    assert len(sess.gets) == 1


# --- fetch (two-step) -----------------------------------------------------

def test_fetch_pages_and_enriches_via_detail():
    sess = _FakeSession()
    out = sr.fetch("Acme", "Acme Corp", session=sess)

    assert len(out) == 2
    assert all(set(p.keys()) == set(POSTING_FIELDS) for p in out)
    ids = {p["external_id"] for p in out}
    assert ids == {"abc-111", "def-222"}
    urls = {p["job_url"] for p in out}
    assert "https://jobs.smartrecruiters.com/Acme/abc-111" in urls
    # first GET is the list endpoint with limit/offset params
    assert sess.gets[0][0] == "https://api.smartrecruiters.com/v1/companies/Acme/postings"
    assert sess.gets[0][1] == {"limit": 100, "offset": 0}
    # a detail GET was made per posting
    detail_gets = [u for (u, _) in sess.gets if u.endswith(("abc-111", "def-222"))]
    assert len(detail_gets) == 2


def test_fetch_skips_explicitly_inactive_detail_but_keeps_missing_active_compatibility():
    sess = _FakeSession(inactive_ids=["abc-111"])
    out = sr.fetch("Acme", "Acme Corp", session=sess)

    assert [posting["external_id"] for posting in out] == ["def-222"]
    assert set(out[0]) == set(POSTING_FIELDS)


def test_fetch_isolates_a_bad_detail():
    sess = _FakeSession(bad_ids=["def-222"])
    out = sr.fetch("Acme", "Acme Corp", session=sess)
    # the good posting survives the bad detail GET
    assert len(out) == 1
    assert out[0]["external_id"] == "abc-111"


def test_fetch_terminates_on_empty_content():
    """A list page with empty content stops pagination immediately."""
    class _EmptySession:
        def __init__(self):
            self.gets = []

        def get(self, url, params=None, timeout=None):
            self.gets.append(url)
            return _Resp({"totalFound": 0, "limit": 100, "offset": 0, "content": []})

    sess = _EmptySession()
    out = sr.fetch("Acme", "Acme Corp", session=sess)
    assert out == []
    assert len(sess.gets) == 1  # only the one list GET; no details


def test_fetch_skips_stub_without_id():
    class _Sess:
        def __init__(self):
            self.gets = []

        def get(self, url, params=None, timeout=None):
            self.gets.append(url)
            base = "https://api.smartrecruiters.com/v1/companies/Acme/postings"
            if url == base and (params or {}).get("offset", 0) == 0:
                return _Resp({"totalFound": 2, "limit": 100, "offset": 0, "content": [
                    {"id": "", "name": "No Id"},
                    {"id": "ok-1", "name": "Has Id", "jobAd": {"sections": {}}},
                ]})
            if url == base:
                return _Resp({"totalFound": 2, "content": []})
            return _Resp({"id": "ok-1", "name": "Has Id",
                          "location": {"city": "NYC"}, "jobAd": {"sections": {}}})

    sess = _Sess()
    out = sr.fetch("Acme", "Acme", session=sess)
    assert len(out) == 1
    assert out[0]["external_id"] == "ok-1"
    # no detail GET was made for the id-less stub (only list + the ok-1 detail)
    detail_gets = [u for u in sess.gets if u.endswith("ok-1")]
    assert len(detail_gets) == 1


# --- the whole list (#329) --------------------------------------------------

@pytest.mark.parametrize("pages, whole", [
    ([(2, ["a", "b"]), (2, [])], {"a", "b"}),
    ([(3, ["a", "b"]), (3, ["c"])], {"a", "b", "c"}),
    ([(3, ["a", "b"]), (3, [])], set()),               # ended before its total
    ([(3, ["a", "b"]), (3, ["b"])], set()),            # a repeated posting hides a missing one
    ([(3, ["a", "b"]), (2, ["c"])], set()),            # the total moved under the walk
    ([(2, ["a", ""])], set()),                         # a posting with no id
    ([(None, ["a"]), (None, [])], set()),              # no total
    ([(0, [])], set()),
])
def test_complete_holds_the_list_only_when_it_adds_up_to_its_total(pages, whole):
    class Board:
        left = list(pages)

        def get(self, url, params=None, timeout=None):
            if params is None:
                return _Resp(None, raise_exc=requests.HTTPError("a lost detail"))   # still listed
            total, ids = self.left.pop(0)
            return _Resp({"totalFound": total, "content": [{"id": i, "name": "x"} for i in ids]})

    complete: set = set()
    assert sr.fetch("Acme", "Acme Corp", session=Board(), stopped=[], complete=complete) == []
    assert complete == whole
