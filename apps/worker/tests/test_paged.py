"""#397: a detail endpoint that fails for every posting ends a paged board after six calls, and a
few bad postings do not, through the three real adapters and run_fetch. What was not read is not stored, not counted
and not absent; a later pass reads it whole."""
from __future__ import annotations

import pytest

from ats_worker import db, pipeline
from ats_worker.fetch import _pacing, fetch_company
from ats_worker.util import DetailBreakerTripped
from tests._helpers import NOW, insert_boards, make_posting
from tests._walls import Clock, Resp, challenge, json_429

PASSES = [f"2026-12-{d:02}T08:00:00.000Z" for d in range(1, 9)]
JD = "Build things in Python. " * 20
SLUGS = {"workday": "acme/wd5/Careers", "smartrecruiters": "acme", "phenom": "jobs.example.com/acme",
         "oracle": "acme.fa.example.oraclecloud.com/CX_1"}


class Board:
    """`total` postings on one platform, "Engineer 0" on. `refuse(n)` gives the response
    that answers posting n's detail call instead, or None."""

    def __init__(self, source, total, refuse=lambda n: None):
        self.source, self.total, self.refuse, self.details = source, total, refuse, []

    def _page(self, at, size, item):
        return [item(n) for n in range(at, min(at + size, self.total))]

    def _detail(self, n, data):
        self.details.append(n)
        return self.refuse(n) or Resp(data=data)

    def post(self, url, json=None, **kw):
        return Resp(data={"total": self.total, "jobPostings": self._page(
            json["offset"], 20, lambda n: {"title": f"Engineer {n}", "externalPath": f"/job/X/R{n}"})})

    def get(self, url, params=None, **kw):
        if self.source == "workday":
            n = int(url.rsplit("R", 1)[1])
            return self._detail(n, {"jobPostingInfo": {"id": f"{n}", "title": f"Engineer {n}", "jobDescription": JD}})
        if self.source == "smartrecruiters":
            if url.endswith("/postings"):
                return Resp(data={"totalFound": self.total, "content": self._page(
                    params["offset"], 100, lambda n: {"id": f"p{n}", "name": f"Engineer {n}"})})
            n = int(url.rsplit("/p", 1)[1])
            return self._detail(n, {"id": f"p{n}", "name": f"Engineer {n}",
                                    "jobAd": {"sections": {"jobDescription": {"text": JD}}}})
        if self.source == "oracle":
            if url.endswith("/recruitingCEJobRequisitions"):
                finder = dict(p.split("=") for p in params["finder"].split(";")[1].split(","))
                return Resp(data={"items": [{"TotalJobsCount": self.total, "requisitionList": self._page(
                    int(finder["offset"]), int(finder["limit"]), lambda n: {"Id": f"{n}", "Title": f"Engineer {n}"})}]})
            n = int(url.rsplit("/", 1)[1])
            return self._detail(n, {"items": [{"Title": f"Engineer {n}", "ExternalDescriptionStr": JD}]})
        if url.endswith("/search"):
            return Resp(data={"status": 200, "data": {"count": self.total, "positions": self._page(
                params["start"], 10, lambda n: {"id": n + 1, "name": f"Engineer {n}"})}})
        return self._detail(int(params["position_id"]) - 1, {"status": 200, "data": {"jobDescription": JD}})


def _pass(conn, board, now, **kw):
    counts: dict = {}
    pipeline.run_fetch(conn, [{"source": board.source, "slug": SLUGS[board.source], "name": "Acme"}], None,
                       now=now, counts=counts, fetch_fn=lambda *a, **k: fetch_company(*a, session=board, **k), **kw)
    return counts


def _health(conn):
    return dict(conn.execute("SELECT * FROM watchlist").fetchone())


def _titles(conn):
    return {int(r["job_title"].split()[1]): r["description"] for r in conn.execute("SELECT * FROM job_postings")}


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    c = Clock()
    monkeypatch.setattr(_pacing, "PACER", _pacing.HostPacer(clock=c.now, sleep=c.sleep))
    return c


@pytest.fixture
def conn(db_path):
    return db.connect(db_path)


@pytest.fixture(params=sorted(SLUGS))
def source(request, conn):
    insert_boards(conn, [{"source": request.param, "slug": SLUGS[request.param], "name": "Acme"}])
    return request.param


DOWN = {"503": lambda: Resp(503), "429": json_429, "403": lambda: Resp(403),
        "a page instead of JSON": lambda: Resp(text="<html>Maintenance</html>")}


@pytest.mark.parametrize("answer", DOWN)
def test_a_dead_detail_endpoint_stops_the_board_and_a_later_pass_completes_it(conn, source, answer, capsys, clock):
    db.upsert_postings(conn, [make_posting("tail", source=source, company_slug=SLUGS[source],
                                           job_title="Engineer 999")], now=NOW)
    board = Board(source, 250, lambda n: DOWN[answer]() if n >= 30 else None)
    for now in PASSES[:4]:
        board.details.clear()
        clock.t += 3600                                      # a rate limit's cooldown is over
        counts = _pass(conn, board, now)
        assert len(set(board.details)) <= 36                 # 30 answered, 3 failed, 3 probes
    out = capsys.readouterr().out
    assert out.count("STOPPED for this pass after 36 of 250 postings (6 detail calls failed in a row") == 4
    health = _health(conn)
    assert (health["last_fetch_status"], health["last_fetched"], health["last_stored"]) == (
        "http_429" if answer == "429" else "detail_breaker", 36, 30)
    assert counts["listed"] == 36 == counts["already_stored"] + counts["detail_failed"] + counts["bodyless"]
    stored = _titles(conn)
    assert set(stored) == {*range(30), 999} and all(stored.values())
    tail = conn.execute("SELECT * FROM job_postings WHERE external_id='tail'").fetchone()
    assert (tail["source_state"], tail["source_absent_count"], tail["source_last_seen_at"]) == ("available", 0, NOW)

    board.refuse = lambda n: None
    clock.t += 3600
    _pass(conn, board, PASSES[4])
    assert _health(conn)["last_fetch_status"] == "ok"
    stored = _titles(conn)
    assert set(stored) == {*range(250), 999} and all(stored.values())


def test_scattered_detail_failures_do_not_stop_the_board(conn, source):
    bad = {0, 1, 5, 6, 40, 100, 101, 119}       # never three calls in a row, over page edges
    board = Board(source, 120, lambda n: Resp(503) if n in bad else None)
    counts = _pass(conn, board, PASSES[0])
    assert sorted(set(board.details)) == list(range(120))
    assert (_health(conn)["last_fetch_status"], counts["listed"], counts["inserted"]) == ("ok", 120, 112)
    board.refuse = lambda n: None
    _pass(conn, board, PASSES[1])
    assert set(_titles(conn)) == set(range(120)) and all(_titles(conn).values())


@pytest.mark.parametrize("bad", [{10, 11, 12}, {8, 9, 10}, {0, 1, 2}, {127, 128, 129}, {40, 41, 42, 43, 44, 129},
                                 {n for n in range(130) if n % 20 in (5, 6, 7)},
                                 {n for n in range(130) if n % 20 in (0, 1, 2, 19)}], ids=str)
def test_a_few_bad_neighbours_hide_nothing_of_a_healthy_board(conn, source, bad):
    # On every pass, and at no cost: the postings probed further on are not asked twice.
    board = Board(source, 130, lambda n: Resp(503) if n in bad else None)
    for now in PASSES[:3]:
        board.details.clear()
        counts = _pass(conn, board, now)
        assert sorted(board.details) == list(range(130))
        assert (_health(conn)["last_fetch_status"], counts["listed"], counts["detail_failed"] + counts["bodyless"]) == (
            "ok", 130, len(bad))
    assert set(_titles(conn)) == set(range(130)) - bad and all(_titles(conn).values())
    ids = [r["job_title"] for r in conn.execute("SELECT job_title FROM job_postings ORDER BY id")]
    assert ids == sorted(ids, key=lambda t: int(t.split()[1]))          # still in list order


def test_an_endpoint_that_dies_after_a_probe_was_answered_keeps_that_posting(conn, source):
    board = Board(source, 100, lambda n: Resp(503) if len(board.details) not in (4, 5) else None)
    counts = _pass(conn, board, PASSES[0])
    assert len(board.details) == 11                     # 3, an answered probe, one more; then 6
    assert (_health(conn)["last_fetch_status"], counts["listed"], counts["inserted"]) == ("detail_breaker", 11, 2)


def test_a_short_board_with_no_answered_detail_is_named(conn, source):
    board = Board(source, 4, lambda n: Resp(503))
    counts = _pass(conn, board, PASSES[0])
    assert (_health(conn)["last_fetch_status"], counts["listed"], len(board.details)) == ("detail_breaker", 4, 4)


@pytest.mark.parametrize("source, empty", [
    ("workday", {"jobPostingInfo": None}), ("phenom", {"status": 404, "data": None})])
def test_an_answered_but_empty_detail_is_not_a_failure(conn, source, empty):
    insert_boards(conn, [{"source": source, "slug": SLUGS[source], "name": "Acme"}])
    board = Board(source, 40, lambda n: Resp(data=empty) if n < 30 else None)
    _pass(conn, board, PASSES[0])
    assert (_health(conn)["last_fetch_status"], len(board.details)) == ("ok", 40)
    assert set(_titles(conn)) == set(range(30, 40))


@pytest.mark.parametrize("status", [404, 410])
def test_a_run_of_removed_postings_does_not_stop_the_board(conn, source, status):
    # The list still shows them; the endpoint answers, so the board is healthy.
    board = Board(source, 40, lambda n: Resp(status) if n < 10 else None)
    _pass(conn, board, PASSES[0])
    assert _health(conn)["last_fetch_status"] == "ok"
    assert set(_titles(conn)) == set(range(10, 40))


def test_a_dropped_posting_between_two_failures_does_not_break_the_row(conn, source):
    # It makes no detail call: the failed calls are still consecutive.
    board = Board(source, 40, lambda n: Resp(503))
    _pass(conn, board, PASSES[0], title_exclude=["Engineer 1", "Engineer 3"])
    assert board.details[:3] == [0, 2, 4] and len(board.details) == 6
    assert not {1, 3} & set(board.details)
    assert _health(conn)["last_fetch_status"] == "detail_breaker"


def test_a_wall_on_a_detail_call_stops_the_board_at_once(conn, source):
    board = Board(source, 40, lambda n: challenge(403) if n >= 25 else None)
    _pass(conn, board, PASSES[0])
    assert board.details[-1] == 25 and board.details.count(25) == 1
    assert _health(conn)["last_fetch_status"] == "bot_wall"
    assert set(_titles(conn)) == set(range(25)) and all(_titles(conn).values())


def test_with_nothing_to_report_into_a_stopped_board_raises(source):
    # A short list returned as the whole board would read as postings gone from it.
    with pytest.raises(DetailBreakerTripped):
        fetch_company(source, SLUGS[source], "Acme", session=Board(source, 5, lambda n: Resp(503)))


class Throttled(Board):
    """Refuses every detail call for `seconds` of the pacer's clock, from the first call of
    posting `at` on."""

    def __init__(self, source, total, clock, *, seconds, at=30, answer=json_429):
        super().__init__(source, total, self._answer)
        self.clock, self.seconds, self.at, self.answer, self.until = clock, seconds, at, answer, None

    def _answer(self, n):
        if n >= self.at and self.until is None:
            self.until = self.clock.t + self.seconds
        return self.answer() if self.until is not None and self.clock.t < self.until else None


@pytest.mark.parametrize("source, status", [("phenom", 429), ("phenom", 403), ("smartrecruiters", 429)])
@pytest.mark.parametrize("seconds", [3, 8, 20])
def test_a_short_rate_limit_on_details_does_not_stop_the_board(conn, clock, source, status, seconds):
    insert_boards(conn, [{"source": source, "slug": SLUGS[source], "name": "Acme"}])
    board = Throttled(source, 250, clock, seconds=seconds, answer=lambda: Resp(status))
    _pass(conn, board, PASSES[0])
    assert (_health(conn)["last_fetch_status"], len(board.details)) == ("ok", 250)
    stored = _titles(conn)
    assert len([d for d in stored.values() if d]) >= 244     # the three failed, and up to three probes


def _waits(clock):
    return [s for s in clock.slept if s > _pacing.MIN_INTERVAL]


@pytest.mark.parametrize("source", ["phenom", "smartrecruiters"])
@pytest.mark.parametrize("after, waits, calls", [(None, [4, 8, 16], 36), ("7", [7, 7, 7], 36), ("0", [4, 8, 16], 36),
                                                 ("31", [], 33), ("soon", [], 33)])
def test_a_lasting_rate_limit_on_details_is_waited_on_then_stops_the_board(conn, clock, source, after, waits, calls):
    insert_boards(conn, [{"source": source, "slug": SLUGS[source], "name": "Acme"}])
    headers = {} if after is None else {"Retry-After": after}
    board = Board(source, 250, lambda n: json_429(**headers) if n >= 30 else None)
    _pass(conn, board, PASSES[0])
    assert (_waits(clock), len(board.details)) == (waits, calls)
    assert _health(conn)["last_fetch_status"] == "http_429"


def test_a_dead_endpoint_that_is_no_rate_limit_is_not_waited_on(conn, source, clock):
    _pass(conn, Board(source, 40, lambda n: Resp(503)), PASSES[0])
    assert _waits(clock) == []


def test_the_waits_of_one_board_are_bounded(conn, clock):
    # Three refused and one answered, over and over: never a dead endpoint, always a wait.
    insert_boards(conn, [{"source": "smartrecruiters", "slug": "acme", "name": "Acme"}])
    board = Board("smartrecruiters", 400, lambda n: json_429() if len(board.details) % 4 else None)
    _pass(conn, board, PASSES[0])
    assert len(board.details) == 400 and sum(_waits(clock)) == 120
