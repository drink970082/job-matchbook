"""Phenom adapter: map search positions + two-step description hydration."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
import requests

from ats_worker import db, pipeline
from ats_worker.fetch import _pacing, phenom
from ats_worker.source_check import observation_error_category
from ats_worker.util import POSTING_FIELDS, BotWall
from tests._walls import Clock, challenge

FIXTURES = Path(__file__).parent / "fixtures"
SEARCH = json.loads((FIXTURES / "phenom_search.json").read_text())
DETAIL = json.loads((FIXTURES / "phenom_detail.json").read_text())
SLUG = "apply.careers.microsoft.com/microsoft.com"


class _Resp:
    """Mimics requests' contract: raise_for_status() raises for a >=400 status_code
    (with the response attached), and headers are readable off the response."""

    is_redirect = False

    def __init__(self, data, *, raise_exc=None, status_code=None, headers=None):
        self._data = data
        self._raise_exc = raise_exc
        self.status_code = status_code
        self.headers = headers or {}

    def raise_for_status(self):
        if self._raise_exc is not None:
            raise self._raise_exc
        if self.status_code is not None and self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code} error", response=self)

    def json(self):
        return self._data


class _FakeSession:
    """Search returns the fixture page for start=0, an empty page afterwards; each
    position_details GET returns the detail fixture. `bad_ids` makes that detail
    GET raise (failure isolation)."""

    def __init__(self, *, bad_ids=()):
        self._bad = {str(i) for i in bad_ids}
        self.gets: list[tuple] = []

    def get(self, url, params=None, timeout=None, **_kw):
        self.gets.append((url, params))
        params = params or {}
        if url.endswith("/search"):
            if params.get("start", 0) == 0:
                return _Resp(SEARCH)
            return _Resp({"status": 200, "data": {"count": SEARCH["data"]["count"], "positions": []}})
        pid = str(params.get("position_id"))
        if pid in self._bad:
            return _Resp(None, raise_exc=requests.HTTPError("boom"))
        return _Resp(DETAIL)


def test_parse_position_maps_canonical_fields():
    pos = SEARCH["data"]["positions"][0]
    p = phenom.parse_position(pos, "Microsoft", DETAIL["data"]["jobDescription"])
    assert set(p) == set(POSTING_FIELDS)
    assert p["source"] == "phenom"
    assert p["external_id"] == str(pos["id"])
    assert p["job_title"] == pos["name"].strip()
    assert p["location"] == ", ".join(pos["locations"])
    assert p["posted_at"] and p["posted_at"].startswith("20")  # epoch-seconds -> ISO
    assert "microsoft" in p["description"].lower()


def test_parse_position_without_description():
    pos = SEARCH["data"]["positions"][0]
    assert phenom.parse_position(pos, "Microsoft")["description"] == ""


def test_require_ok_rejects_bad_tenant():
    with pytest.raises(ValueError):
        phenom._require_ok({"status": 500, "data": None})
    with pytest.raises(ValueError):
        phenom._require_ok({"status": 200, "data": None})


def test_bad_slug_raises():
    with pytest.raises(ValueError):
        phenom.fetch("no-domain", "X", session=_FakeSession())


@pytest.mark.parametrize("slug", [
    "127.0.0.1/microsoft.com",      # loopback
    "169.254.169.254/x",            # cloud metadata
    "10.0.0.5/x",                   # private
    "2130706433/x",                 # decimal-notation loopback
])
def test_internal_host_slug_rejected(slug):
    # The slug's first segment IS the request host and the charset check can't tell
    # a public hostname from an internal IP literal — so the host itself is guarded.
    with pytest.raises(ValueError):
        phenom.fetch(slug, "X", session=_FakeSession())


def test_fetch_two_step_hydrates_and_paginates():
    sess = _FakeSession()
    out = phenom.fetch(SLUG, "Microsoft", session=sess, timeout=20)
    assert len(out) == 2
    assert all(o["description"] for o in out)          # each hydrated from detail
    search_starts = [(p or {}).get("start") for u, p in sess.gets if u.endswith("/search")]
    assert search_starts == [0, 2]                     # advance by rows, then empty page
    detail_pids = [(p or {}).get("position_id") for u, p in sess.gets if u.endswith("/position_details")]
    assert len(detail_pids) == 2
    assert all("apply.careers.microsoft.com" in u for u, _ in sess.gets)
    assert all((p or {}).get("domain") == "microsoft.com" for _, p in sess.gets)


def test_fetch_keeps_posting_when_detail_fails():
    pid0 = str(SEARCH["data"]["positions"][0]["id"])
    out = phenom.fetch(SLUG, "Microsoft", session=_FakeSession(bad_ids=[pid0]))
    assert len(out) == 2                               # not dropped despite failed detail
    kept = next(o for o in out if o["external_id"] == pid0)
    assert kept["description"] == ""


def test_fetch_propagates_search_http_error():
    class _BoomSession:
        def get(self, url, **kw):
            return _Resp(None, raise_exc=requests.HTTPError("500"))

    with pytest.raises(requests.HTTPError):
        phenom.fetch(SLUG, "Microsoft", session=_BoomSession())


# --- stub-gate: skip the detail GET for postings the gates already reject ----

_GATE_SEARCH = {"status": 200, "data": {"count": 3, "positions": [
    {"id": 11, "name": "Sales Manager", "locations": ["United States, Washington, Redmond"],
     "postedTs": 1784386514, "positionUrl": "/careers/job/11"},
    {"id": 22, "name": "Software Engineer II", "locations": ["India, Telangana, Hyderabad"],
     "postedTs": 1784386514, "positionUrl": "/careers/job/22"},
    {"id": 33, "name": "Software Engineer, AI", "locations": ["United States, Washington, Redmond"],
     "postedTs": 1784386514, "positionUrl": "/careers/job/33"},
]}}


class _GateSession:
    """Serves _GATE_SEARCH on the first page, an empty page after, and the detail
    fixture for any position. Records every detail position_id it is asked for."""

    def __init__(self):
        self.detail_ids: list[str] = []

    def get(self, url, params=None, timeout=None, **_kw):
        params = params or {}
        if url.endswith("/search"):
            if params.get("start", 0) == 0:
                return _Resp(_GATE_SEARCH)
            return _Resp({"status": 200, "data": {"count": 3, "positions": []}})
        self.detail_ids.append(str(params.get("position_id")))
        return _Resp(DETAIL)


def _gate(stub):
    """Title miss -> drop; India on-site -> discard; otherwise hydrate."""
    if "engineer" not in (stub["job_title"] or "").lower():
        return "drop"
    if "India" in (stub["location"] or ""):
        return "discard"
    return "hydrate"


def test_stub_gate_hydrates_only_the_survivor():
    sess = _GateSession()
    out = phenom.fetch(SLUG, "Microsoft", session=sess, keep=_gate)

    assert sess.detail_ids == ["33"]                       # exactly ONE detail GET
    assert sorted(o["external_id"] for o in out) == ["22", "33"]
    dropped = [o for o in out if o["external_id"] == "11"]
    assert dropped == []                                   # title miss never returned
    discarded = next(o for o in out if o["external_id"] == "22")
    assert discarded["description"] == ""                  # stored, never hydrated
    assert discarded["job_title"] == "Software Engineer II"
    assert discarded["location"] == "India, Telangana, Hyderabad"
    hydrated = next(o for o in out if o["external_id"] == "33")
    assert hydrated["description"]                          # JD fetched


def test_stub_gate_row_ids_match_the_hydrated_ids():
    # A stub row and a hydrated row for the same position must carry the same
    # (source, external_id) dedup key, or a later pass double-inserts.
    ungated = phenom.fetch(SLUG, "Microsoft", session=_GateSession())
    gated = phenom.fetch(SLUG, "Microsoft", session=_GateSession(), keep=_gate)
    ungated_by_id = {o["external_id"]: o for o in ungated}
    for row in gated:
        assert row["external_id"] in ungated_by_id
        assert row["job_title"] == ungated_by_id[row["external_id"]]["job_title"]


def test_stub_gate_fails_open_on_an_unknown_verdict():
    sess = _GateSession()
    out = phenom.fetch(SLUG, "Microsoft", session=sess, keep=lambda stub: "nonsense")
    assert len(out) == 3                       # nothing lost
    assert sorted(sess.detail_ids) == ["11", "22", "33"]   # all hydrated


def test_no_keep_is_todays_behavior():
    sess = _GateSession()
    out = phenom.fetch(SLUG, "Microsoft", session=sess)
    assert len(out) == 3
    assert sorted(sess.detail_ids) == ["11", "22", "33"]
    assert all(o["description"] for o in out)


# --- job_url must be absolute: a discarded (un-hydrated) row's compensating -----
# --- control ("it still has a clickable link") only works if the link resolves. -

def test_fetch_builds_absolute_job_url_from_slug_host():
    # Every position in phenom_search.json carries only a relative positionUrl
    # ("/careers/job/<id>") — no publicUrl. Absolutized against the slug's host.
    sess = _FakeSession()
    out = phenom.fetch(SLUG, "Microsoft", session=sess)
    assert len(out) == 2
    for o in out:
        assert o["job_url"].startswith("https://apply.careers.microsoft.com/")


def test_fetch_keeps_an_already_absolute_public_url_unchanged():
    class _AbsSession:
        def get(self, url, params=None, timeout=None, **_kw):
            params = params or {}
            if url.endswith("/search"):
                if params.get("start", 0) == 0:
                    return _Resp({"status": 200, "data": {"count": 1, "positions": [
                        {"id": 99, "name": "Some Role", "locations": ["Remote"],
                         "postedTs": 1784386514,
                         "publicUrl": "https://careers.microsoft.com/us/en/job/99"},
                    ]}})
                return _Resp({"status": 200, "data": {"count": 1, "positions": []}})
            return _Resp(DETAIL)

    out = phenom.fetch(SLUG, "Microsoft", session=_AbsSession())
    assert len(out) == 1
    assert out[0]["job_url"] == "https://careers.microsoft.com/us/en/job/99"


# --- stub-gate against the REAL captured fixture (19-digit ids, positionUrl- -----
# --- only, standardizedLocations, workLocationOption) — not the hand-written --
# --- synthetic _GATE_SEARCH payload above. -------------------------------------

# --- HTTP 429 mid-pagination: retry, then salvage the pages already collected ---
# The 2026-07-22 watchlist pass lost careers.qualcomm.com entirely to a 429 at
# start=930: the search raised, the exception unwound the whole page loop, and the
# board yielded NOTHING instead of the ~93 pages it had already walked.

_PAGE1 = {"status": 200, "data": {"count": SEARCH["data"]["count"], "positions": [
    {"id": 4242, "name": "Second Page Role", "locations": ["United States, Remote"],
     "postedTs": 1784386514, "positionUrl": "/careers/job/4242"},
]}}


# Wall clock 2026-07-24T00:00:00Z; an HTTP-date Retry-After is read against it.
_WALL = 1784851200.0


@pytest.fixture
def waits(monkeypatch):
    """The pacer's waits, in order, without its spacing (test_requests_to_one_host_are_spaced)."""
    slept: list[float] = []
    monkeypatch.setattr(_pacing, "MIN_INTERVAL", 0.0)
    monkeypatch.setattr(_pacing, "PACER", _pacing.HostPacer(
        clock=lambda: sum(slept), sleep=slept.append, wall=lambda: _WALL))
    return slept


class _ThrottledSearchSession:
    """Search: start=0 serves the fixture page (2 positions); the NEXT page answers
    429 `throttles` times before serving _PAGE1 and then an empty page. Details
    always succeed. Records every search `start` asked for, in order."""

    def __init__(self, *, throttles, retry_after=None, throttle_first_page=False,
                 status=429):
        self._throttles = throttles
        self._retry_after = retry_after
        self._throttle_first = throttle_first_page
        self._status = status
        self.rate_limited = 0        # throttle responses served
        self.starts: list[int] = []  # every search start requested, in order

    def _throttle(self):
        self.rate_limited += 1
        headers = {} if self._retry_after is None else {"Retry-After": self._retry_after}
        return _Resp(None, status_code=self._status, headers=headers)

    def get(self, url, params=None, timeout=None, **_kw):
        params = params or {}
        if not url.endswith("/search"):
            return _Resp(DETAIL)
        start = params.get("start", 0)
        self.starts.append(start)
        if self.rate_limited < self._throttles and (start > 0 or self._throttle_first):
            return self._throttle()
        if start == 0:
            return _Resp(SEARCH)
        if start == 2:
            return _Resp(_PAGE1)
        return _Resp({"status": 200, "data": {"count": SEARCH["data"]["count"], "positions": []}})


def test_search_429_is_retried_and_pagination_resumes(waits):
    sess = _ThrottledSearchSession(throttles=1)
    out = phenom.fetch(SLUG, "Microsoft", session=sess)

    assert len(out) == 3                      # 2 from page 0 + 1 from the retried page
    assert sess.starts == [0, 2, 2, 3]        # the 429'd page is re-requested, not skipped
    assert waits == [_pacing.BACKOFF]  # backed off exactly once


def test_persistent_429_mid_pagination_keeps_the_pages_already_collected(waits):
    sess = _ThrottledSearchSession(throttles=99)
    out = phenom.fetch(SLUG, "Microsoft", session=sess)

    assert len(out) == 2                                    # page 0 survives; board not lost
    assert all(o["description"] for o in out)               # and is fully hydrated
    assert sess.rate_limited == _pacing.RETRIES + 1   # bounded: one try + N retries
    assert len(waits) == _pacing.RETRIES              # then it gives up, no hang
    assert all(w <= _pacing.MAX_DELAY for w in waits)


def test_retry_after_header_is_honored_over_the_default_backoff(waits):
    sess = _ThrottledSearchSession(throttles=1, retry_after="7")
    out = phenom.fetch(SLUG, "Microsoft", session=sess)

    assert waits == [7.0]
    assert len(out) == 3


@pytest.mark.parametrize("header", ["", "-5"])
def test_an_empty_or_past_retry_after_falls_back_to_the_backoff(header, waits):
    # Nothing to honor: no wait was stated, or its time has passed.
    sess = _ThrottledSearchSession(throttles=1, retry_after=header)
    out = phenom.fetch(SLUG, "Microsoft", session=sess)

    assert waits == [_pacing.BACKOFF]
    assert len(out) == 3


def test_a_date_form_retry_after_within_the_cap_is_waited_and_retried(waits):
    sess = _ThrottledSearchSession(throttles=1, retry_after="Fri, 24 Jul 2026 00:00:20 GMT")
    out = phenom.fetch(SLUG, "Microsoft", session=sess)

    assert waits == [20.0]
    assert len(out) == 3


@pytest.mark.parametrize("header", ["3600", "Fri, 24 Jul 2026 01:00:00 GMT", "soon", "nan"])
@pytest.mark.parametrize("throttle_first_page", [False, True])
def test_a_retry_after_over_the_cap_or_unreadable_stops_the_board(header, throttle_first_page, waits):
    # Retrying sooner than the server asked is not compliance: no clamped
    # retry - the board stops for this pass, loudly. With no `stopped` list to report
    # into (or on the first page, with nothing to keep) the raise carries the status
    # the board-health record categorizes.
    sess = _ThrottledSearchSession(throttles=99, retry_after=header,
                                   throttle_first_page=throttle_first_page)
    with pytest.raises(requests.HTTPError) as err:
        phenom.fetch(SLUG, "Microsoft", session=sess)

    assert waits == []
    assert sess.rate_limited == 1
    assert err.value.response.status_code == 429


@pytest.mark.parametrize("header", ["3600", "soon"])
def test_a_retry_after_over_the_cap_keeps_the_pages_already_walked(header, waits):
    # Page 0 succeeds, the next page answers 429 with a wait the pass will not give:
    # the board stops paginating but returns what it walked, and reports the
    # stopping error into `stopped` for board health.
    stopped: list = []
    sess = _ThrottledSearchSession(throttles=99, retry_after=header)
    out = phenom.fetch(SLUG, "Microsoft", session=sess, stopped=stopped)

    assert [o["external_id"] for o in out] == [str(p["id"]) for p in SEARCH["data"]["positions"]]
    assert all(o["description"] for o in out)
    assert waits == [] and sess.starts == [0, 2]
    assert len(stopped) == 1 and stopped[0].response.status_code == 429


def test_a_retry_after_over_the_cap_on_the_first_page_still_raises():
    # Nothing walked yet: a raise, not an empty board reported as stopped.
    stopped: list = []
    sess = _ThrottledSearchSession(throttles=99, retry_after="3600", throttle_first_page=True)
    with pytest.raises(requests.HTTPError):
        phenom.fetch(SLUG, "Microsoft", session=sess, stopped=stopped)
    assert stopped == []


def test_a_long_retry_after_keeps_the_walked_pages_and_records_the_error(db_path):
    conn = db.connect(db_path)
    for source, slug in (("phenom", SLUG), ("greenhouse", "fine")):
        conn.execute("INSERT INTO watchlist (source, slug, name, created_at) "
                     "VALUES (?, ?, ?, ?)", (source, slug, slug, "2026-07-24T00:00:00Z"))
    conn.commit()
    sess = _ThrottledSearchSession(throttles=99, retry_after="3600")
    fine = {**phenom.parse_position(SEARCH["data"]["positions"][0], "Fine", "body " * 50,
                                    base_url="https://x"),
            "source": "greenhouse", "external_id": "g1"}

    def fetch_fn(source, slug, name, **kw):
        if source == "phenom":
            return phenom.fetch(slug, name, session=sess, **kw)
        return [fine]

    pipeline.run_fetch(conn, [{"source": "phenom", "slug": SLUG, "name": "Microsoft"},
                              {"source": "greenhouse", "slug": "fine", "name": "Fine"}],
                       None, now="2026-07-24T00:00:00Z", fetch_fn=fetch_fn)
    status = dict(conn.execute("SELECT source, last_fetch_status FROM watchlist"))
    assert status == {"phenom": "http_429", "greenhouse": "ok"}
    fetched = conn.execute("SELECT last_fetched FROM watchlist "
                           "WHERE source='phenom'").fetchone()[0]
    assert fetched == len(SEARCH["data"]["positions"])
    stored = {r[0] for r in conn.execute("SELECT external_id FROM job_postings")}
    assert stored == {"g1", *(str(p["id"]) for p in SEARCH["data"]["positions"])}


def test_persistent_429_on_the_very_first_page_raises_and_terminates(waits):
    # Nothing collected yet, so there is nothing to salvage: fail loudly (the
    # pipeline's per-company try/except isolates it) rather than report an empty
    # board. Still bounded - it must not retry forever.
    sess = _ThrottledSearchSession(throttles=99, throttle_first_page=True)
    with pytest.raises(requests.HTTPError):
        phenom.fetch(SLUG, "Microsoft", session=sess)

    assert sess.rate_limited == _pacing.RETRIES + 1
    assert len(waits) == _pacing.RETRIES


# --- HTTP 403 mid-pagination: the SAME throttle, wearing a different status code ---
# `careers.qualcomm.com` fails every live pass with a 403 deep in pagination, at a
# VARYING offset (start=990 / 1060 / 1220), so the board is lost six times a day.
# Probed cold on 2026-07-31, those exact offsets return 200 — so it is not the offset
# and not a missing page; it is a WAF tripping on the pass's cumulative request volume.

def test_search_403_mid_pagination_is_retried_like_a_429(waits):
    sess = _ThrottledSearchSession(throttles=1, status=403)
    out = phenom.fetch(SLUG, "Microsoft", session=sess)

    assert len(out) == 3
    assert sess.starts == [0, 2, 2, 3]        # re-requested, not skipped
    assert waits == [_pacing.BACKOFF]


def test_persistent_403_mid_pagination_keeps_the_pages_already_collected(waits):
    # The whole point: before this, a 403 raised and the board yielded NOTHING.
    sess = _ThrottledSearchSession(throttles=99, status=403)
    out = phenom.fetch(SLUG, "Microsoft", session=sess)

    assert len(out) == 2                                    # page 0 survives
    assert sess.rate_limited == _pacing.RETRIES + 1   # bounded
    assert len(waits) == _pacing.RETRIES


def test_a_403_on_the_first_page_still_raises(waits):
    # Nothing to salvage, and a board that refuses from the very first request is a
    # block, not a throttle — it must not be reported as an empty board. The retry
    # budget is pinned here too: a permanently-403 board must cost a BOUNDED amount of
    # the serial fetch loop before it gives up, never an open-ended one.
    sess = _ThrottledSearchSession(throttles=99, throttle_first_page=True, status=403)
    with pytest.raises(requests.HTTPError):
        phenom.fetch(SLUG, "Microsoft", session=sess)

    assert sess.rate_limited == _pacing.RETRIES + 1
    assert len(waits) == _pacing.RETRIES
    assert all(w <= _pacing.MAX_DELAY for w in waits)


@pytest.mark.parametrize("status", [429, 403])
def test_a_page_still_throttled_past_the_first_goes_to_stopped(waits, status):
    # Read as the end of the board, it left the board's health `ok` (#329).
    stopped: list = []
    out = phenom.fetch(SLUG, "Microsoft", session=_ThrottledSearchSession(throttles=99, status=status),
                       stopped=stopped)
    assert len(out) == 2
    assert [observation_error_category(e) for e in stopped] == [f"http_{status}"]


def test_a_salvaged_board_says_so(capsys):
    # A salvaged board is otherwise indistinguishable from a complete one: the
    # paginator just stops and run_fetch logs only on an exception. Silence would turn
    # a loud failure every pass into a silent truncation every pass.
    sess = _ThrottledSearchSession(throttles=99, status=403)
    phenom.fetch(SLUG, "Microsoft", session=sess)

    out = capsys.readouterr().out
    assert out.count("TRUNCATED") == 1        # once per board per pass, never per page
    assert f"phenom/{SLUG}" in out            # same {source}/{slug} shape run_fetch logs
    assert "start=2" in out and "HTTP 403" in out


def test_non_429_search_error_is_not_retried(waits):
    class _ServerErrorSession:
        def __init__(self):
            self.calls = 0

        def get(self, url, params=None, timeout=None, **_kw):
            self.calls += 1
            return _Resp(None, status_code=500)

    sess = _ServerErrorSession()
    with pytest.raises(requests.HTTPError):
        phenom.fetch(SLUG, "Microsoft", session=sess)
    assert sess.calls == 1                     # no backoff budget spent on a 500
    assert waits == []


def test_requests_to_one_host_are_spaced_and_a_throttled_detail_is_not_retried(monkeypatch):
    clock = Clock()
    monkeypatch.setattr(_pacing, "PACER", _pacing.HostPacer(clock=clock.now, sleep=clock.sleep))
    sent = []

    class Session(_ThrottledSearchSession):
        def get(self, url, params=None, **kw):
            sent.append((clock.t, url.rsplit("/", 1)[1]))
            if url.endswith("_details") and len(sent) == 2:
                return _Resp(None, status_code=429)
            return super().get(url, params=params, **kw)

    out = phenom.fetch(SLUG, "Microsoft", session=Session(throttles=0))
    assert [bool(o["description"]) for o in out] == [False, True, True]
    assert [u for _, u in sent] == ["search", "position_details", "position_details",
                                    "search", "position_details", "search"]
    assert {round(b - a, 3) for (a, _), (b, _) in zip(sent, sent[1:])} == {_pacing.MIN_INTERVAL}


class _WalledSession(_ThrottledSearchSession):
    """The challenge page from search page `page` on, or on every detail call."""

    def __init__(self, page=None):
        super().__init__(throttles=0)
        self.page, self.sent = page, 0

    def get(self, url, params=None, **kw):
        self.sent += 1
        if (params.get("start", -1) >= self.page) if self.page is not None else url.endswith("_details"):
            return challenge(403)
        return super().get(url, params=params, **kw)


@pytest.mark.parametrize("page, kept, sent", [(2, 2, 4), (None, 0, 2)], ids=["search", "details"])
def test_a_bot_wall_past_the_first_page_is_not_retried_and_goes_to_stopped(waits, page, kept, sent, capsys):
    stopped: list = []
    sess = _WalledSession(page)
    out = phenom.fetch(SLUG, "Microsoft", session=sess, stopped=stopped)
    assert (len(out), sess.sent, waits) == (kept, sent, [])
    assert all(o["description"] for o in out)
    assert [observation_error_category(e) for e in stopped] == ["bot_wall"]
    assert f"[fetch] phenom/{SLUG}: bot wall" in capsys.readouterr().out
    _pacing.PACER.pass_boundary(started=True)   # with nothing to report into, it raises
    with pytest.raises(BotWall):
        phenom.fetch(SLUG, "Microsoft", session=_WalledSession(page))


def _keep_india(stub):
    if "India" in (stub["location"] or ""):
        return "discard"
    return "hydrate"


def test_stub_gate_against_real_fixture_discards_india_positions():
    sess = _FakeSession()
    out = phenom.fetch(SLUG, "Microsoft", session=sess, keep=_keep_india)

    fixture_positions = SEARCH["data"]["positions"]
    assert len(out) == len(fixture_positions)              # both India -> discard, not drop
    detail_gets = [p for u, p in sess.gets if u.endswith("/position_details")]
    assert detail_gets == []                                # no detail GET for either
    by_id = {o["external_id"]: o for o in out}
    for pos in fixture_positions:
        row = by_id[str(pos["id"])]
        assert row["description"] == ""
        assert row["job_url"].startswith("https://apply.careers.microsoft.com/")


# --- fetch_one: the re-check (#329) -------------------------------------------

def _one(response):
    asked = []

    class Session:
        def get(self, url, params=None, timeout=None, **_kw):
            asked.append((url, params))
            return response
    return asked, lambda: phenom.fetch_one(SLUG, "1970393556915125", "Microsoft", session=Session())


def test_fetch_one_reads_one_position():
    asked, fetch_one = _one(_Resp(DETAIL, status_code=200))
    p = fetch_one()
    assert p["external_id"] == "1970393556915125" and p["description"]
    assert asked == [("https://apply.careers.microsoft.com/api/pcsx/position_details",
                      {"domain": "microsoft.com", "position_id": "1970393556915125"})]


def test_fetch_one_raises_the_404_of_a_position_that_is_gone():
    _, fetch_one = _one(_Resp({"status": 404, "data": None}, status_code=404))
    with pytest.raises(requests.HTTPError) as exc:
        fetch_one()
    assert exc.value.response.status_code == 404


class _NotJson(_Resp):
    def json(self):
        raise ValueError("an HTML page")


@pytest.mark.parametrize("response", [
    _NotJson(None, status_code=404),                                         # the host moved
    _Resp({"message": "no such route"}, status_code=404),                    # the path changed
    _Resp({"status": 200, "data": {"id": 1}}, status_code=200),              # no description
])
def test_fetch_one_says_nothing_about_a_position_it_could_not_read(response):
    assert _one(response)[1]() is None


@pytest.mark.parametrize("response, error", [
    (_Resp(None, status_code=429), requests.HTTPError),
    (_Resp({"status": 404, "data": None}, status_code=200), ValueError),     # a bad tenant answers so too
])
def test_fetch_one_raises_what_never_closes(response, error):
    with pytest.raises(error) as exc:
        _one(response)[1]()
    assert not pipeline._gone(exc.value)
