"""TDD for pipeline.run_feed — the feed discovery stage.

Exercises the whole chain with fakes (no network): prefilter -> resolve ->
record-unresolved, then board-fetch keeping ONLY the surfaced ids, with the
skip-already-ingested optimisation and per-board failure isolation.
"""
from __future__ import annotations

import json

import pytest

from ats_worker import db, pipeline
from ats_worker.fetch import fetch_company, fetch_one_company
from tests._helpers import NOW, FIXTURES, all_postings, make_posting as _posting

# Boards the fake adapter "serves": each returns the surfaced id + an extra one
# the feed did NOT surface, to prove we keep only what the feed asked for.
BOARD = {
    ("ashby", "acme"): ["aaaa-1111", "ashby-extra"],
    ("lever", "foobar"): ["bbbb-2222", "lever-extra"],
    ("greenhouse", "acmegh"): ["3333", "9999"],
    ("smartrecruiters", "Acme"): ["12345", "sr-extra"],
    # the fixture's listing labelled "Does Not Offer Sponsorship"
    ("ashby", "nospon"): ["ns-1"],
}


def _listings():
    return json.loads((FIXTURES / "simplify_listings.json").read_text())


def _make_fetch_fn(calls, raise_for=None):
    def fetch_fn(source, slug, name):
        calls.append((source, slug, name))
        if raise_for and source == raise_for:
            raise RuntimeError("board down")
        return [_posting(i, source=source) for i in BOARD.get((source, slug), [])]
    return fetch_fn


def _detail_serves(source, slug, external_id, name):
    """Fake per-listing fetch: every surfaced id resolves to a valid posting.
    SmartRecruiters AND Workday are feed DETAIL sources now (fetch only the surfaced
    ids, not the whole board), so the board tests route them through here."""
    return _posting(external_id, source=source)


def test_run_feed_keeps_only_surfaced_ids_and_records_unresolved(db_path):
    conn = db.connect(db_path)
    calls: list = []
    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=_listings, keep_categories=["Software", "AI/ML/Data", "Quant"],
        fetch_fn=_make_fetch_fn(calls), detail_fetch_fn=_detail_serves,
    )

    # 6 resolvable survivors ingested (two ashby, lever, greenhouse, smartrecruiters,
    # workday); each board's extra/decoy postings are NOT kept.
    assert inserted == 6
    rows = all_postings(conn)
    got = {(r["source"], r["external_id"]) for r in rows}
    assert got == {
        ("ashby", "aaaa-1111"), ("lever", "bbbb-2222"), ("greenhouse", "3333"),
        ("ashby", "ns-1"),  # the feed's no-sponsorship label is not a cut
        # smartrecruiters + workday are fetched per-id (detail route); the fake echoes
        # the surfaced id — workday surfaces the job's externalPath.
        ("smartrecruiters", "12345"),
        ("workday", "/job/Boston/Engineer_R123"),
    }

    # only the embedded-greenhouse survivor stays unresolved now (workday +
    # smartrecruiters resolve); it's recorded, never dropped.
    unresolved = conn.execute("SELECT reason FROM feed_unresolved").fetchall()
    assert {r["reason"] for r in unresolved} == {"embedded_greenhouse"}
    # inactive / Hardware listings never reach here.
    assert conn.execute("SELECT COUNT(*) FROM feed_unresolved").fetchone()[0] == 1


def test_run_feed_workday_fetches_by_external_path_not_whole_board(db_path):
    # Workday is a feed DETAIL source: the feed surfaces the job's externalPath and
    # fetch_one pulls ONLY that job (never the whole N+1 board). The adapter emits the
    # GUID as external_id, so it dedups with the watchlist.
    conn = db.connect(db_path)
    calls: list = []

    def detail(source, slug, external_id, name):
        if source == "workday":
            calls.append((slug, external_id))
            # mimic the adapter: in == externalPath, out external_id == the GUID
            return _posting("GUID-123", source="workday",
                            job_url=f"https://acme.wd5.myworkdayjobs.com/External{external_id}")
        return _posting(external_id, source=source)

    pipeline.run_feed(
        conn, now=NOW, feed_fn=_listings, keep_categories=["Software", "AI/ML/Data", "Quant"],
        fetch_fn=_make_fetch_fn([]), detail_fetch_fn=detail,
    )
    # exactly one workday fetch, by the surfaced externalPath
    assert calls == [("acme/wd5/External", "/job/Boston/Engineer_R123")]
    wd = conn.execute(
        "SELECT external_id FROM job_postings WHERE source='workday'").fetchall()
    assert len(wd) == 1 and wd[0]["external_id"] == "GUID-123"  # the GUID, not the path


def test_run_feed_persists_company_slug(db_path):
    # The resolved group slug is stamped onto each ingested posting before upsert.
    conn = db.connect(db_path)
    pipeline.run_feed(
        conn, now=NOW, feed_fn=_listings,
        keep_categories=["Software", "AI/ML/Data", "Quant"], fetch_fn=_make_fetch_fn([]),
        detail_fetch_fn=_detail_serves,
    )
    slugs = dict(conn.execute(
        "SELECT source, company_slug FROM job_postings WHERE external_id != 'ns-1'"
    ).fetchall())
    assert slugs["ashby"] == "acme"
    assert slugs["lever"] == "foobar"
    assert slugs["greenhouse"] == "acmegh"
    assert slugs["smartrecruiters"] == "Acme"
    assert slugs["workday"] == "acme/wd5/External"  # the resolved tenant/dc/site
    # every ingested row carries a non-null slug
    assert all(v is not None for v in slugs.values())


def test_run_feed_skips_boards_whose_surfaced_ids_already_exist(db_path):
    conn = db.connect(db_path)
    # Pre-ingest the only ashby id the feed surfaces.
    db.upsert_postings(conn, [_posting("aaaa-1111", source="ashby")], now=NOW)

    calls: list = []
    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=_listings, keep_categories=["Software", "AI/ML/Data", "Quant"],
        fetch_fn=_make_fetch_fn(calls), detail_fetch_fn=_detail_serves,
    )

    fetched_sources = {c[0] for c in calls}
    assert ("ashby", "acme") not in {c[:2] for c in calls}  # fully satisfied -> skipped
    # smartrecruiters + workday are now feed DETAIL sources (per-id), not board fetches.
    assert {"lever", "greenhouse"} <= fetched_sources
    assert not ({"smartrecruiters", "workday"} & fetched_sources)
    # lever + greenhouse + ashby/nospon + smartrecruiters(detail) + workday(detail)
    assert inserted == 5


def test_run_feed_isolates_a_failing_board(db_path):
    conn = db.connect(db_path)
    calls: list = []
    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=_listings, keep_categories=["Software", "AI/ML/Data", "Quant"],
        fetch_fn=_make_fetch_fn(calls, raise_for="greenhouse"), detail_fetch_fn=_detail_serves,
    )
    # greenhouse aborts; both ashby + lever + smartrecruiters + workday still ingest.
    assert inserted == 5
    rows = all_postings(conn)
    assert {r["source"] for r in rows} == {"ashby", "lever", "smartrecruiters", "workday"}

    # greenhouse's list fetch RAISED: its surfaced id is recorded, not dropped.
    n = conn.execute(
        "SELECT COUNT(*) FROM feed_unresolved WHERE reason='list_fetch_failed'"
    ).fetchone()[0]
    assert n == 1


def test_run_feed_record_unresolved_upserts_on_repeat(db_path):
    conn = db.connect(db_path)
    calls: list = []
    for _ in range(2):
        pipeline.run_feed(
            conn, now=NOW, feed_fn=_listings,
            keep_categories=["Software", "AI/ML/Data", "Quant"],
            fetch_fn=_make_fetch_fn(calls), detail_fetch_fn=_detail_serves,
        )
    # url is the upsert key -> still exactly 1 row after two passes (only the
    # embedded-greenhouse listing stays unresolved now).
    assert conn.execute("SELECT COUNT(*) FROM feed_unresolved").fetchone()[0] == 1


def test_run_feed_clears_stale_unresolved_row_on_successful_reingest(db_path):
    # A prior pass failed to resolve/fetch this URL and left a feed_unresolved
    # row for it. THIS pass resolves + fetches it successfully — the stale row
    # must be cleared, not left to permanently pollute the Unresolved tab.
    conn = db.connect(db_path)
    url = "https://jobs.ashbyhq.com/acme/aaaa-1111"
    db.record_unresolved(conn, feed="simplify", url=url, company_name="Acme",
                         job_title="Software Engineer", host="jobs.ashbyhq.com",
                         reason="list_fetch_failed", now=NOW)
    assert conn.execute("SELECT COUNT(*) FROM feed_unresolved").fetchone()[0] == 1

    listings = [{
        "url": url, "company_name": "Acme", "title": "Software Engineer",
        "category": "Software", "sponsorship": "Other", "active": True,
    }]
    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: listings, keep_categories=["Software"],
        fetch_fn=_make_fetch_fn([]), detail_fetch_fn=_detail_serves,
    )
    assert inserted == 1
    assert {(r["source"], r["external_id"]) for r in all_postings(conn)} == {
        ("ashby", "aaaa-1111")}
    assert conn.execute("SELECT COUNT(*) FROM feed_unresolved").fetchone()[0] == 0


def test_run_feed_detail_source_fetches_each_surfaced_id(db_path):
    # Oracle is a detail-fetch source (no board-list endpoint): run_feed must call
    # detail_fetch_fn per surfaced id and stamp the resolved slug, no keep-filter.
    conn = db.connect(db_path)
    listings = [{
        "url": ("https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/"
                "en/sites/CX_1001/job/210706680"),
        "company_name": "JPMC", "title": "Quant Researcher",
        "category": "Quant", "sponsorship": "Other", "active": True,
    }]
    calls: list = []

    def detail_fetch_fn(source, slug, external_id, name):
        calls.append((source, slug, external_id, name))
        return _posting(external_id, source=source, job_url=f"https://x/{external_id}")

    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: listings, keep_categories=["Quant"],
        fetch_fn=_make_fetch_fn([]), detail_fetch_fn=detail_fetch_fn,
    )
    assert inserted == 1
    assert calls == [("oracle", "jpmc.fa.oraclecloud.com/CX_1001", "210706680", "JPMC")]
    row = all_postings(conn)[0]
    assert (row["source"], row["external_id"]) == ("oracle", "210706680")
    assert row["company_slug"] == "jpmc.fa.oraclecloud.com/CX_1001"


def test_run_feed_detail_isolates_a_bad_listing(db_path):
    conn = db.connect(db_path)
    listings = [
        {"url": f"https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/{i}",
         "company_name": "JPMC", "title": "Quant", "category": "Quant",
         "sponsorship": "Other", "active": True}
        for i in ("good", "bad")
    ]

    def detail_fetch_fn(source, slug, external_id, name):
        if external_id == "bad":
            raise RuntimeError("listing down")
        return _posting(external_id, source=source)

    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: listings, keep_categories=["Quant"],
        fetch_fn=_make_fetch_fn([]), detail_fetch_fn=detail_fetch_fn,
    )
    assert inserted == 1
    assert {r["external_id"] for r in all_postings(conn)} == {"good"}
    # the bad listing is recorded on the unresolved board, not silently dropped.
    rows = conn.execute("SELECT host, reason FROM feed_unresolved").fetchall()
    assert [(r["host"], r["reason"]) for r in rows] == [
        ("jpmc.fa.oraclecloud.com", "detail_fetch_failed")]


def test_run_feed_detail_skips_none_result(db_path):
    conn = db.connect(db_path)
    listings = [{
        "url": "https://jobs.jobvite.com/acme/job/xyz", "company_name": "Acme",
        "title": "SWE", "category": "Software", "sponsorship": "Other", "active": True,
    }]
    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: listings, keep_categories=["Software"],
        fetch_fn=_make_fetch_fn([]), detail_fetch_fn=lambda *a: None,
    )
    assert inserted == 0
    assert all_postings(conn) == []
    # a None result is a failure now — recorded on the board, not vanished.
    rows = conn.execute("SELECT host, reason FROM feed_unresolved").fetchall()
    assert [(r["host"], r["reason"]) for r in rows] == [
        ("jobs.jobvite.com", "detail_fetch_failed")]


def test_run_feed_does_not_insert_smartrecruiters_explicitly_inactive_detail(db_path):
    class Response:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {
                "id": "inactive-1",
                "name": "Software Engineer",
                "active": False,
                "jobAd": {"sections": {
                    "jobDescription": {"text": "Build production software."},
                }},
            }

    class Session:
        def __init__(self):
            self.gets = []

        def get(self, url, **kwargs):
            self.gets.append(url)
            return Response()

    conn = db.connect(db_path)
    session = Session()
    listing = {
        "url": "https://jobs.smartrecruiters.com/Acme/inactive-1",
        "company_name": "Acme", "title": "Software Engineer",
        "category": "Software", "sponsorship": "Other", "active": True,
    }
    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: [listing], keep_categories=["Software"],
        fetch_fn=_make_fetch_fn([]),
        detail_fetch_fn=lambda source, slug, external_id, name: fetch_one_company(
            source, slug, external_id, name, session=session),
    )

    assert inserted == 0
    assert conn.execute("SELECT COUNT(*) FROM job_postings").fetchone()[0] == 0
    assert session.gets == [
        "https://api.smartrecruiters.com/v1/companies/Acme/postings/inactive-1"
    ]


def test_run_fetch_does_not_reopen_closed_smartrecruiters_row_from_inactive_detail(db_path):
    class Response:
        status_code = 200

        def __init__(self, payload):
            self.payload = payload

        def raise_for_status(self):
            return None

        def json(self):
            return self.payload

    class Session:
        def __init__(self):
            self.gets = []

        def get(self, url, params=None, **kwargs):
            self.gets.append(url)
            base = "https://api.smartrecruiters.com/v1/companies/Acme/postings"
            if url == base:
                if (params or {}).get("offset", 0) == 0:
                    return Response({"totalFound": 1, "content": [{"id": "inactive-1"}]})
                return Response({"totalFound": 1, "content": []})
            return Response({
                "id": "inactive-1",
                "name": "Software Engineer",
                "active": False,
                "jobAd": {"sections": {
                    "jobDescription": {"text": "Build production software."},
                }},
            })

    conn = db.connect(db_path)
    # company_slug matches the board, so the board-scoped listing UPDATE can reach it.
    db.upsert_postings(conn, [_posting("inactive-1", source="smartrecruiters", company_slug="Acme")],
                       now=NOW)
    conn.execute(
        "UPDATE job_postings SET source_state='closed', source_last_seen_at=? "
        "WHERE source='smartrecruiters' AND external_id='inactive-1'",
        ("2026-10-20T08:00:00Z",),
    )
    session = Session()
    inserted = pipeline.run_fetch(
        conn, [{"source": "smartrecruiters", "slug": "Acme", "name": "Acme Corp"}],
        None, now=NOW,
        fetch_fn=lambda source, slug, name, **kwargs: fetch_company(
            source, slug, name, session=session, **kwargs),
    )

    row = conn.execute(
        "SELECT source_state, source_last_seen_at FROM job_postings "
        "WHERE source='smartrecruiters' AND external_id='inactive-1'"
    ).fetchone()
    assert inserted == 0
    assert tuple(row) == ("closed", "2026-10-20T08:00:00Z")
    assert session.gets == [
        "https://api.smartrecruiters.com/v1/companies/Acme/postings",
        "https://api.smartrecruiters.com/v1/companies/Acme/postings/inactive-1",
    ]


def test_run_feed_detail_records_invalid_posting(db_path):
    # A scraper that returns a posting with NO description silently lost the JD; it must
    # be rejected (not inserted) and recorded as `empty_description` — NOT
    # `detail_fetch_failed`. The two diagnoses are opposite: a raise/None is usually a
    # dead req (the feed surfaces an externalPath the board no longer serves — normal),
    # while a body that came back and does not parse is a broken scraper. Filing both
    # under one string is why the "may be broken" warning could not say which, six times
    # a day. `empty_description` is the same string the watchlist path uses for the same
    # condition, so ONE query over feed_unresolved covers both paths.
    conn = db.connect(db_path)
    listings = [{
        "url": "https://jobs.jobvite.com/acme/job/xyz", "company_name": "Acme",
        "title": "SWE", "category": "Software", "sponsorship": "Other", "active": True,
    }]
    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: listings, keep_categories=["Software"],
        fetch_fn=_make_fetch_fn([]),
        detail_fetch_fn=lambda s, sl, ext, n: _posting(ext, source=s, description=""),
    )
    assert inserted == 0
    assert all_postings(conn) == []
    assert conn.execute(
        "SELECT reason FROM feed_unresolved").fetchone()["reason"] == "empty_description"


def test_the_collapse_warning_names_which_failure_it_saw(db_path, capsys):
    # The warning repeats every pass forever (workday's existing_external_ids prune
    # never matches the feed's externalPath), so it has to be self-diagnosing or it gets
    # tuned out. Two collapses, same count, opposite meanings.
    listing = {"url": "https://jobs.jobvite.com/acme/job/xyz", "company_name": "Acme",
               "title": "SWE", "category": "Software", "sponsorship": "Other",
               "active": True}

    def collapse(detail_fetch_fn):
        conn = db.connect(db_path)
        pipeline.run_feed(conn, now=NOW, feed_fn=lambda: [listing],
                          keep_categories=["Software"], fetch_fn=_make_fetch_fn([]),
                          detail_fetch_fn=detail_fetch_fn)
        return capsys.readouterr().out

    dead = collapse(lambda *a: None)
    assert "dead req" in dead and "unparseable" not in dead.split("dead req")[0]
    broken = collapse(
        lambda s, sl, ext, n: _posting(ext, source=s, description=""))
    assert "1 unparseable" in broken and "scraper may be broken" in broken


def test_run_feed_detail_collapse_warns(db_path, capsys):
    # Every surfaced id fails -> a collapse line is printed (the live "scraper
    # broke" signal), distinct from a board that genuinely had 0 new jobs.
    conn = db.connect(db_path)
    listings = [
        {"url": f"https://jobs.jobvite.com/acme/job/{i}", "company_name": "Acme",
         "title": "SWE", "category": "Software", "sponsorship": "Other", "active": True}
        for i in ("a", "b")
    ]
    pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: listings, keep_categories=["Software"],
        fetch_fn=_make_fetch_fn([]), detail_fetch_fn=lambda *a: None,
    )
    out = capsys.readouterr().out
    assert "detail-fetch collapse" in out and "jobvite" in out


def test_valid_posting_requires_id_title_description():
    good = _posting("1")
    assert pipeline._valid_posting(good)
    for blank in ("external_id", "job_title", "description"):
        assert not pipeline._valid_posting({**good, blank: ""})
        assert not pipeline._valid_posting({**good, blank: None})


def test_run_feed_embedded_greenhouse_fallback_resolves(db_path):
    # An embedded-greenhouse listing can't resolve purely; the injected I/O resolver
    # recovers the board token, and it ingests via the normal greenhouse list path.
    conn = db.connect(db_path)
    listings = [{
        "url": "https://steelpoint-llc.com/careers/?gh_jid=7453484003",
        "company_name": "Steel Point", "title": "Software Engineer",
        "category": "Software", "sponsorship": "Other", "active": True,
    }]

    def fetch_fn(source, slug, name):
        assert (source, slug) == ("greenhouse", "steelpointsolutions")
        return [_posting("7453484003", source="greenhouse"),
                _posting("decoy", source="greenhouse")]  # decoy is dropped

    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: listings, keep_categories=["Software"],
        fetch_fn=fetch_fn,
        resolve_embedded_fn=lambda url: ("greenhouse", "steelpointsolutions", "7453484003"),
    )
    assert inserted == 1
    assert {(r["source"], r["external_id"]) for r in all_postings(conn)} == {
        ("greenhouse", "7453484003")}
    # resolved -> nothing left on the unresolved board
    assert conn.execute("SELECT COUNT(*) FROM feed_unresolved").fetchone()[0] == 0


def test_run_feed_embedded_greenhouse_none_stays_unresolved(db_path):
    # The resolver returns None (token JS-injected) -> recorded as embedded_greenhouse.
    conn = db.connect(db_path)
    listings = [{
        "url": "https://nuro.ai/careersitem?gh_jid=7351066", "company_name": "Nuro",
        "title": "SWE", "category": "Software", "sponsorship": "Other", "active": True,
    }]
    pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: listings, keep_categories=["Software"],
        fetch_fn=_make_fetch_fn([]), resolve_embedded_fn=lambda url: None,
    )
    assert conn.execute(
        "SELECT reason FROM feed_unresolved").fetchone()["reason"] == "embedded_greenhouse"


def test_run_feed_embedded_greenhouse_resolver_error_is_isolated(db_path):
    # A failing company-page fetch never aborts the feed; the listing just stays
    # unresolved (recorded as embedded_greenhouse), like any unresolvable URL.
    conn = db.connect(db_path)
    listings = [{
        "url": "https://x.com/careers?gh_jid=999", "company_name": "X", "title": "SWE",
        "category": "Software", "sponsorship": "Other", "active": True,
    }]

    def boom(url):
        raise RuntimeError("company page down")

    pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: listings, keep_categories=["Software"],
        fetch_fn=_make_fetch_fn([]), resolve_embedded_fn=boom,
    )
    assert conn.execute(
        "SELECT reason FROM feed_unresolved").fetchone()["reason"] == "embedded_greenhouse"


def test_run_feed_skips_listing_without_url(db_path):
    conn = db.connect(db_path)
    pipeline.run_feed(
        conn, now=NOW,
        feed_fn=lambda: [{"category": "Software", "active": True, "sponsorship": "Other"}],
        keep_categories=["Software"], fetch_fn=_make_fetch_fn([]),
    )
    assert conn.execute("SELECT COUNT(*) FROM feed_unresolved").fetchone()[0] == 0
    assert all_postings(conn) == []


# --- the operator's coarse filters, applied at the feed --------------------
#
# run_fetch has always run title_filter / title_exclude / max_age_days over what it
# fetches; run_feed did not, so none of the three applied to a feed-discovered
# posting. These pin the shared rule AND the two silent-failure modes of the key
# translation the feed needs (title vs job_title, epoch vs ISO date).

def _listing(title, *, date_posted=None,
             url="https://jobs.ashbyhq.com/acme/aaaa-1111"):
    return {"url": url, "company_name": "Acme", "title": title,
            "category": "Software", "sponsorship": "Other", "active": True,
            "date_posted": date_posted}


# NOW is 2026-06-04, so 1780272000 is 3 days old and 1767225600 is ~155 days old.
RECENT_EPOCH = 1780272000
STALE_EPOCH = 1767225600


def test_run_feed_drops_a_title_excluded_listing_before_it_costs_anything(db_path):
    # The cost claim: a refused listing must be dropped BEFORE the resolve, because
    # past that line it also buys a board detail fetch and a requirements call, every pass.
    conn = db.connect(db_path)
    resolves: list = []

    def resolve_fn(url):
        resolves.append(url)
        return ("ashby", "acme", "aaaa-1111")

    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: [_listing("Staff Software Engineer")],
        keep_categories=["Software"], fetch_fn=_make_fetch_fn([]),
        resolve_fn=resolve_fn, title_exclude=["staff"],
    )
    assert inserted == 0
    assert resolves == []
    # Not an unresolved-backlog item: the operator's own config refused it.
    assert conn.execute("SELECT COUNT(*) FROM feed_unresolved").fetchone()[0] == 0


def test_run_feed_age_gates_on_the_feeds_epoch_date(db_path):
    # The feed publishes date_posted as a Unix epoch int; _too_old parses an ISO
    # date. Hand the raw int through and it is unparseable -> kept -> max_age_days
    # silently never fires, which is the LARGER half of what these filters catch.
    conn = db.connect(db_path)
    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: [_listing("Software Engineer",
                                                 date_posted=STALE_EPOCH)],
        keep_categories=["Software"], fetch_fn=_make_fetch_fn([]),
        detail_fetch_fn=_detail_serves, max_age_days=30,
    )
    assert inserted == 0
    assert all_postings(conn) == []


def test_run_feed_keeps_a_listing_inside_the_age_window(db_path):
    conn = db.connect(db_path)
    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: [_listing("Software Engineer",
                                                 date_posted=RECENT_EPOCH)],
        keep_categories=["Software"], fetch_fn=_make_fetch_fn([]),
        detail_fetch_fn=_detail_serves, max_age_days=30,
    )
    assert inserted == 1


def test_run_feed_re_gates_on_the_boards_date_not_the_feeds(db_path):
    # The feed says fresh; the board's own posted_at is 13 months old (evergreen
    # greenhouse reqs Simplify re-lists). The stored date is the board's, so it is
    # the one that must be judged — else the gate passes and the DB holds a row
    # older than max_age_days, which the watchlist path never does.
    conn = db.connect(db_path)
    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: [_listing("Software Engineer",
                                                 date_posted=RECENT_EPOCH)],
        keep_categories=["Software"], max_age_days=30,
        fetch_fn=lambda s, sl, n: [_posting("aaaa-1111", source=s,
                                            posted_at="2025-06-16")],
    )
    assert inserted == 0
    assert all_postings(conn) == []


# What the feed may put in `date_posted`, and the day it states (None: no date). Read by
# util.to_iso_date alone, the reader of every board date.
FEED_DATES = [
    (RECENT_EPOCH, "2026-06-01"), (float(RECENT_EPOCH), "2026-06-01"),
    (RECENT_EPOCH * 1000, "2026-06-01"),                  # milliseconds
    (STALE_EPOCH, "2026-01-01"), (STALE_EPOCH * 1000, "2026-01-01"),
    ("2026-06-01", "2026-06-01"), ("2026-01-01T09:30:00Z", "2026-01-01"),
    ("January 1, 2026", "2026-01-01"), (946684800, "2000-01-01"),
    # No date: a placeholder, a misread number, or text that is not a date.
    (0, None), (-1, None), (-62135596800, None), (946684799, None), (20260101, None),
    (True, None), (10 ** 18, None), (float("nan"), None),
    (None, None), ("", None), ("not-a-date", None), ("0001-01-01", None),
    (str(STALE_EPOCH), None), ("0", None), ([], None), ({}, None),
]


@pytest.mark.parametrize("value, day", FEED_DATES, ids=lambda v: repr(v))
def test_run_feed_judges_age_on_the_date_to_iso_date_reads(db_path, value, day):
    # One value per database: a second listing of the same id would be a no-op upsert.
    conn = db.connect(db_path)
    counts: dict = {}
    pipeline.run_feed(
        conn, now=NOW, keep_categories=["Software"], max_age_days=30, counts=counts,
        fetch_fn=lambda s, sl, n: [_posting("aaaa-1111", source=s, posted_at="2026-05-30")],
        feed_fn=lambda: [_listing("Software Engineer", date_posted=value)],
    )
    too_old = day is not None and day < "2026-05-05"
    assert (counts["dropped_age"], counts["inserted"]) == ((1, 0) if too_old else (0, 1))
    # The stored date is the board's, whatever the feed said.
    assert [r["posted_at"] for r in all_postings(conn)] == ([] if too_old else ["2026-05-30"])


def test_run_feed_keeps_a_listing_with_no_date_field(db_path):
    conn = db.connect(db_path)
    listing = _listing("Software Engineer")
    del listing["date_posted"]
    inserted = pipeline.run_feed(
        conn, now=NOW, keep_categories=["Software"], fetch_fn=_make_fetch_fn([]),
        max_age_days=30, feed_fn=lambda: [listing])
    assert inserted == 1


def test_run_feed_reads_the_feeds_title_key_not_job_title(db_path):
    # The feed keys the title as `title`; prefilter_postings reads `job_title`. Skip
    # the translation and a non-empty title_filter matches NOTHING — the feed goes
    # silently to zero rows rather than erroring.
    conn = db.connect(db_path)
    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: [_listing("Software Engineer")],
        keep_categories=["Software"], fetch_fn=_make_fetch_fn([]),
        detail_fetch_fn=_detail_serves, title_filter=["engineer"],
    )
    assert inserted == 1


def test_run_feed_title_filter_still_refuses_an_off_target_role(db_path):
    conn = db.connect(db_path)
    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: [_listing("Recruiting Coordinator")],
        keep_categories=["Software"], fetch_fn=_make_fetch_fn([]),
        detail_fetch_fn=_detail_serves, title_filter=["engineer"],
    )
    assert inserted == 0


def _stored(conn):
    """Everything a reader sees of a stored posting and its requirements result, minus
    the row ids."""
    return [tuple(r) for r in conn.execute(
        "SELECT p.application_id, p.verdict, p.verdict_at, s.state, "
        "s.result_json, s.backend, s.model, s.effort, s.evaluator_version, s.profile_version, "
        "s.completed_at FROM job_postings p LEFT JOIN requirements_verdicts s "
        "ON s.job_posting_id=p.id")]


def test_a_watchlist_and_a_feed_location_miss_are_stored_identically(tmp_path):
    from tests._helpers import bootstrap_db
    cand = {"locations": ["remote", "USA"]}
    miss = _posting("aaaa-1111", source="ashby", location="Shanghai, China")

    watch = db.connect(bootstrap_db(tmp_path / "watch.db"))
    pipeline.run_fetch(watch, [{"source": "ashby", "slug": "acme", "name": "Acme"}],
                       None, now=NOW, fetch_fn=lambda s, sl, n: [dict(miss)],
                       candidate=cand, profile_version=4)

    feed = db.connect(bootstrap_db(tmp_path / "feed.db"))
    pipeline.run_feed(feed, now=NOW, feed_fn=lambda: [_listing("Engineer")],
                      keep_categories=["Software"], fetch_fn=lambda s, sl, n: [dict(miss)],
                      detail_fetch_fn=_detail_serves, candidate=cand, profile_version=4)

    assert _stored(watch) == _stored(feed)
    assert _stored(feed)[0][:2] == (None, "cut")


def test_a_listing_labelled_no_sponsorship_is_stored_and_reaches_the_requirements_stage(
        db_path):
    # The feed's sponsorship label is not a cut. The listing is resolved and stored
    # like any other, and the requirements stage judges it from the posting's text,
    # storing the reason the human can overrule.
    conn = db.connect(db_path)
    labelled = {**_listing("Software Engineer"), "sponsorship": "Does Not Offer Sponsorship"}
    jd = "We do not sponsor work visas for this role."
    counts: dict = {}
    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: [labelled], keep_categories=["Software"],
        fetch_fn=lambda s, sl, n: [_posting("aaaa-1111", source=s, description=jd)],
        detail_fetch_fn=_detail_serves, counts=counts,
    )
    assert inserted == 1 and counts["prefilter_dropped"] == 0

    seen: list = []

    def requirements_fn(posting):
        seen.append(posting["external_id"])
        return {"requirements": {"authorization": {"pass": False, "note": "no sponsorship"}},
                "disqualified": True, "disqualification_reason": "no sponsorship"}

    pipeline.run_requirements(
        conn, now=NOW, requirements_fn=requirements_fn, extract=object(),
        candidate={"work_authorization": "needs visa sponsorship"},
        backend="codex", model="gpt-5.6-luna", effort="medium")
    assert seen == ["aaaa-1111"]
    row = conn.execute(
        "SELECT p.verdict, s.result_json FROM job_postings p "
        "JOIN requirements_verdicts s ON s.job_posting_id=p.id").fetchone()
    assert row["verdict"] == "cut"
    assert json.loads(row["result_json"])["disqualification_reason"] == "no sponsorship"
