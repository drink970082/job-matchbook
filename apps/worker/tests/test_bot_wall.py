"""#400: the Cloudflare challenge is named a bot wall, met once per host per pass, and says
nothing about a posting. What looks like it, a rate limit above all, is not taken for it."""
from __future__ import annotations

import calendar
import time

import pytest
import requests

from ats_worker import db, pipeline, polls
from ats_worker.fetch import (DETAIL_SOURCES, _pacing, board_has_listings, detail_host,
                              fetch_company, fetch_one_company, greenhouse, workday)
from ats_worker.source_check import observation_error_category, verify_board
from ats_worker.util import BotWall, is_bot_wall
from tests._helpers import NOW, insert_boards, make_posting, run_pass
from tests._walls import (BLOCKED_HTML, CF_HTML, CHALLENGE_HTML, ORIGIN_403_HTML, RATE_LIMITED_HTML,
                          Clock, Resp, challenge, json_429)

ACME, BETA = "acme/wd5/Careers", "beta/wd1/Jobs"
PASSES = [f"2026-12-{d:02}T08:00:00.000Z" for d in range(1, 9)]


@pytest.fixture
def clock(monkeypatch):
    c = Clock()
    monkeypatch.setattr(_pacing, "PACER", _pacing.HostPacer(clock=c.now, sleep=c.sleep))
    return c


# --- what is the wall ------------------------------------------------------

@pytest.mark.parametrize("resp", [
    challenge(429), challenge(403),
    Resp(403, text="<html></html>", headers={**CF_HTML, "cf-mitigated": "challenge"}),
    Resp(429, text=CHALLENGE_HTML, headers={k.lower(): v for k, v in CF_HTML.items()}),
])
def test_a_cloudflare_challenge_is_the_wall(resp):
    assert is_bot_wall(resp)


@pytest.mark.parametrize("resp", [
    json_429(), json_429(**{"Retry-After": "7"}), Resp(429), Resp(403),
    # Cloudflare's own rate limit and block pages: every fact but the challenge itself.
    Resp(429, text=RATE_LIMITED_HTML, headers=CF_HTML),
    Resp(429, text=RATE_LIMITED_HTML, headers={**CF_HTML, "Retry-After": "60"}),
    Resp(403, text=BLOCKED_HTML, headers=CF_HTML),
    Resp(403, text=ORIGIN_403_HTML, headers=CF_HTML),
    # A stated wait is a rate limit, whatever the page.
    challenge(429, **{"Retry-After": "30"}),
    # Another server's page, another status, another content type.
    challenge(403, Server="AkamaiGHost"), challenge(200), challenge(503), challenge(404),
    challenge(429, **{"Content-Type": "application/json"}),
])
def test_what_is_not_the_wall(resp):
    assert not is_bot_wall(resp)


# --- the host --------------------------------------------------------------

class Hosts:
    """Answers per tenant from a script of responses (the last repeats), or a function of
    (method, path, body); records every request sent as (tenant, path)."""

    def __init__(self, **scripts):
        self.scripts, self.sent = scripts, []

    def _answer(self, method, url, body=None):
        host, path = url.split("/")[2].split(".")[0], "/" + url.split("/", 3)[3]
        self.sent.append((host, path))
        script = self.scripts[host]
        if callable(script):
            return script(method, path, body)
        return script.pop(0) if len(script) > 1 else script[0]

    def get(self, url, **kw):
        return self._answer("get", url)

    def post(self, url, json=None, **kw):
        return self._answer("post", url, json)


def _detail(n):
    return Resp(data={"jobPostingInfo": {
        "id": f"guid-{n}", "title": f"Engineer {n}", "jobDescription": "Build things. " * 30,
        "externalUrl": f"https://acme.wd5.myworkdayjobs.com/Careers/job/X/R{n}"}})


def _board(total, *, wall_page=None, wall_detail=None, status=429):
    """A tenant listing `total` postings, with the wall from list offset `wall_page` or from
    posting `wall_detail` on."""
    def answer(method, path, body):
        if method == "post":
            at = body["offset"]
            if wall_page is not None and at >= wall_page:
                return challenge(status)
            return Resp(data={"total": total, "jobPostings": [
                {"title": f"Engineer {n}", "externalPath": f"/job/X/R{n}"}
                for n in range(at, min(at + workday.PAGE, total))]})
        n = int(path.rsplit("R", 1)[1])
        return challenge(status) if wall_detail is not None and n >= wall_detail else _detail(n)
    return answer


@pytest.mark.parametrize("status", [429, 403])
def test_the_wall_costs_one_request_and_no_wait(clock, status):
    http = Hosts(acme=[challenge(status)])
    with pytest.raises(BotWall) as err:
        workday.fetch(ACME, "Acme", session=http)
    assert len(http.sent) == 1 and clock.slept == []
    assert observation_error_category(err.value) == "bot_wall"
    assert not err.value.remembered


def test_a_rate_limit_is_still_waited_out_and_retried(clock):
    http = Hosts(acme=[json_429(), json_429(**{"Retry-After": "7"}), _detail(1)])
    assert workday.fetch_one(ACME, "/job/X/R1", "Acme", session=http)["external_id"] == "guid-1"
    assert clock.slept == [2.0, 7.0]
    http = Hosts(beta=[Resp(429, text=RATE_LIMITED_HTML, headers=CF_HTML)])
    with pytest.raises(requests.HTTPError) as err:
        workday.fetch_one(BETA, "/job/X/R1", "Beta", session=http)
    assert len(http.sent) == 1 + _pacing.RETRIES
    assert observation_error_category(err.value) == "http_429"


def test_a_wall_met_on_a_retry_ends_the_retries(clock):
    http = Hosts(acme=[json_429(), challenge()])
    with pytest.raises(BotWall):
        workday.fetch_one(ACME, "/job/X/R1", "Acme", session=http)
    assert len(http.sent) == 2


def test_a_403_that_is_not_the_wall_is_neither_retried_nor_remembered(clock):
    http = Hosts(acme=[Resp(403, text=BLOCKED_HTML, headers=CF_HTML)])
    for _ in range(2):
        with pytest.raises(requests.HTTPError) as err:
            workday.fetch_one(ACME, "/job/X/R1", "Acme", session=http)
        assert observation_error_category(err.value) == "http_403"
    assert len(http.sent) == 2


def test_a_walled_host_is_left_alone_until_the_pass_ends_and_asked_by_the_next(clock):
    http = Hosts(acme=[challenge()], beta=[_detail(1)])
    _pacing.PACER.pass_boundary(started=True)
    for _ in range(3):
        with pytest.raises(BotWall) as err:
            workday.fetch_one(ACME, "/job/X/R1", "Acme", session=http)
        clock.t += 10 * _pacing.MAX_COOLDOWN
    assert err.value.remembered
    assert workday.fetch_one(BETA, "/job/X/R1", "Beta", session=http)
    assert [h for h, _ in http.sent] == ["acme", "beta"]
    _pacing.PACER.pass_boundary(started=True)
    with pytest.raises(BotWall):
        workday.fetch_one(ACME, "/job/X/R1", "Acme", session=http)
    assert len(http.sent) == 3


def test_outside_a_pass_the_wall_is_remembered_for_the_cooldown_only(clock):
    # The add-a-board check runs between passes too.
    http = Hosts(acme=[challenge(), _board(1)("post", "", {"offset": 0})])
    listed = []
    for wait in (0, _pacing.COOLDOWN - 1, 2):
        clock.t += wait
        listed.append(verify_board(lambda *a: board_has_listings(*a, session=http),
                                   "workday", ACME, "Acme"))
    assert "bot wall" in listed[0] and listed[1] == listed[0] and listed[2] is None


def test_a_pass_that_dies_ends_the_memory_of_a_wall(clock, db_path, monkeypatch):
    # Else the daemon's add-a-board check would be refused until the next pass.
    http = Hosts(acme=[challenge(), _detail(1)])

    def dies(*_a, **_k):
        _pacing.PACER.pass_boundary(started=True)
        with pytest.raises(BotWall):
            workday.fetch_one(ACME, "/job/X/R1", "Acme", session=http)
        raise RuntimeError("mid-pass")
    monkeypatch.setattr(pipeline, "run_fetch", dies)
    with pytest.raises(RuntimeError, match="mid-pass"):
        run_pass(db_path, provider_backend="ollama")
    clock.t += _pacing.COOLDOWN + 1
    assert workday.fetch_one(ACME, "/job/X/R1", "Acme", session=http)


def test_a_board_added_in_the_web_behind_a_wall_is_answered_so_and_shares_the_pacer(clock, db_path):
    """The daemon's check thread and a pass use one pacer: whichever met the wall first."""
    http = Hosts(acme=[challenge()], beta=[challenge()])
    conn = db.connect(db_path)

    def check(slug):
        conn.execute("INSERT INTO board_checks(source,slug,name,requested_at) VALUES('workday',?,'A',?)", (slug, PASSES[0]))
        conn.commit()
        now = calendar.timegm(time.strptime(PASSES[0], "%Y-%m-%dT%H:%M:%S.000Z"))
        assert polls.answer_board_checks(db_path, now=now, has_listings=lambda *a: board_has_listings(*a, session=http)) == 1
        return conn.execute("SELECT reason FROM board_checks ORDER BY id DESC").fetchone()[0]
    _pacing.PACER.pass_boundary(started=True)
    with pytest.raises(BotWall):
        workday.fetch(ACME, "Acme", session=http)
    reason = check(ACME)
    assert reason == ("could not verify the board: its site blocks the worker with a bot wall (a Cloudflare "
                      "challenge). That is not a wrong slug")
    assert check(BETA) == reason
    with pytest.raises(BotWall) as err:                  # the pass comes to the board the check met
        workday.fetch(BETA, "Beta", session=http)
    assert err.value.remembered and [h for h, _ in http.sent] == ["acme", "beta"]


def test_the_next_pass_does_not_forget_a_rate_limit(clock):
    http = Hosts(acme=[json_429(**{"Retry-After": "600"})])
    for _ in range(2):
        _pacing.PACER.pass_boundary(started=True)
        with pytest.raises(requests.HTTPError):
            workday.fetch_one(ACME, "/job/X/R1", "Acme", session=http)
    assert len(http.sent) == 1


def test_a_late_rate_limit_does_not_forget_the_wall(clock):
    # Two threads on one host: the wall answers one while the other's 429 is on its way.
    def answer(method, path, body):
        if path.endswith("R1"):
            with pytest.raises(BotWall):
                workday.fetch_one(ACME, "/job/X/R2", "Acme", session=http)
            return json_429(**{"Retry-After": "600"})
        return challenge()
    http = Hosts(acme=answer)
    with pytest.raises(requests.HTTPError):
        workday.fetch_one(ACME, "/job/X/R1", "Acme", session=http)
    with pytest.raises(BotWall) as err:
        workday.fetch_one(ACME, "/job/X/R3", "Acme", session=http)
    assert err.value.remembered and len(http.sent) == 2


# --- a whole pass ----------------------------------------------------------

def _run_pass(conn, http, now, *, boards=(ACME,), surfaced=(), limit=50, meanwhile=lambda: None):
    """Fetch, feed, re-check: the stages that ask a board, through the real adapters.
    `meanwhile` runs between the first two."""
    counts = {"fetch": {}, "feed": {}, "closures": {}}
    pipeline.run_fetch(conn, [{"source": "workday", "slug": s, "name": s.split("/")[0]} for s in boards],
                       None, now=now, counts=counts["fetch"],
                       fetch_fn=lambda *a, **kw: fetch_company(*a, session=http, **kw))
    one = lambda s, sl, e, n: fetch_one_company(s, sl, e, n, session=http)  # noqa: E731
    meanwhile()
    pipeline.run_feed(conn, now=now, feed_fn=lambda: [{"url": u, "title": "Engineer"} for u in surfaced],
                      keep_categories=None, prefilter_fn=lambda rows, _c: rows, detail_fetch_fn=one,
                      counts=counts["feed"], max_workers=2)
    pipeline.run_expire(conn, now=now, detail_fetch_fn=one, limit=limit, counts=counts["closures"])
    return counts


def _health(conn, slug=ACME):
    return tuple(conn.execute("SELECT last_fetch_status, last_fetched, last_stored, last_detail_failed "
                              "FROM watchlist WHERE slug=?", (slug,)).fetchone())


def _stored(conn):
    return {r["external_id"]: r for r in conn.execute("SELECT * FROM job_postings")}


def _watch(conn, *slugs):
    insert_boards(conn, [{"source": "workday", "slug": s, "name": s} for s in slugs])


def _store(conn, slug, *ids, now=NOW):
    tenant, dc, site = slug.split("/")
    db.upsert_postings(conn, [make_posting(
        i, source="workday", company_slug=slug,
        job_url=f"https://{tenant}.{dc}.myworkdayjobs.com/{site}/job/X/{i}") for i in ids], now=now)


def test_one_wall_costs_a_pass_one_request_over_its_three_stages(clock, db_path):
    conn = db.connect(db_path)
    _watch(conn, ACME, "acme/wd5/Interns")
    _store(conn, ACME, "R1", "R2", "R3")
    db.record_check_inconclusive(conn, _stored(conn)["R2"]["id"], now=NOW, category="http_429")
    before, queue = _stored(conn), db.get_recheck_candidates(conn, ["workday"])
    http = Hosts(acme=[challenge()])
    feed = [f"https://acme.wd5.myworkdayjobs.com/Other/job/X/R{n}" for n in (7, 8)]
    def hours():                  # a pass can outlast any cooldown
        clock.t += 7200
    counts = _run_pass(conn, http, PASSES[0], boards=(ACME, "acme/wd5/Interns"), surfaced=feed,
                       meanwhile=hours)
    assert len(http.sent) == 1
    assert _health(conn)[0] == _health(conn, "acme/wd5/Interns")[0] == "bot_wall"
    assert counts["feed"]["unresolved_by_reason"] == {"detail_fetch_failed": 2}
    assert counts["closures"] == {"checked": 0, "closed": 0, "inconclusive": 0, "walled": 3, "company_unread": 0}
    # Nothing was asked about them, yet each says why it was not checked, not an old 429.
    check = {"source_last_check_outcome": "inconclusive", "source_last_check_error_category": "bot_wall"}
    assert {i: dict(r) for i, r in _stored(conn).items()} == {i: {**dict(r), **check} for i, r in before.items()}
    assert [r["id"] for r in db.get_recheck_candidates(conn, ["workday"])] == [r["id"] for r in queue]


def test_the_batch_goes_to_the_boards_that_answer(clock, db_path, capsys):
    conn = db.connect(db_path)
    _store(conn, ACME, *[f"R{n}" for n in range(10)])        # ahead in the queue
    _store(conn, BETA, "R20", "R21", "R22")
    http = Hosts(acme=[challenge()], beta=lambda m, path, b:
                 Resp(404, {}) if path.endswith("R20") else _detail(1))
    counts = _run_pass(conn, http, PASSES[0], boards=(), limit=2)["closures"]
    assert [h for h, _ in http.sent] == ["acme", "beta", "beta"]
    assert counts == {"checked": 3, "closed": 1, "inconclusive": 1, "walled": 9, "company_unread": 0}
    assert "9 posting(s) behind a bot wall passed over" in capsys.readouterr().out
    rows = _stored(conn)
    assert {(rows[f"R{n}"]["source_last_check_outcome"], rows[f"R{n}"]["source_last_check_error_category"])
            for n in range(10)} == {("inconclusive", "bot_wall")}
    assert {r["source_state"] for i, r in rows.items() if i != "R20"} == {"available"}
    # Every posting passed over stands where it stood; the one that asked has had its turn.
    queue = [r["external_id"] for r in db.get_recheck_candidates(conn, ["workday"])]
    assert queue == [f"R{n}" for n in range(1, 10)] + ["R22", "R0", "R21"]
    # The wall is gone on the next pass: the same postings are checked, and for real.
    http.scripts["acme"] = [_detail(1)]
    assert _run_pass(conn, http, PASSES[1], boards=(), limit=2)["closures"]["inconclusive"] == 0
    assert http.sent[-2:] == [("acme", "/wday/cxs/acme/Careers/job/X/R1"),
                              ("acme", "/wday/cxs/acme/Careers/job/X/R2")]


def _tenants(n):
    return [f"t{i}/wd1/Jobs" for i in range(n)]


def test_the_re_check_asks_a_bounded_number_of_walled_hosts(clock, db_path):
    """400 walled tenants off the watchlist, ahead in the queue of one that answers."""
    conn = db.connect(db_path)
    for i, slug in enumerate(_tenants(400)):
        _store(conn, slug, f"R{i}", f"S{i}")
    _store(conn, BETA, *[f"B{n}" for n in range(60)], now="2026-12-01T00:00:00.000Z")
    http = Hosts(beta=[_detail(1)], **{f"t{i}": [challenge()] for i in range(400)})
    most = 50 + pipeline.WALL_ASKS
    asked = []
    for day in range(1, 13):
        http.sent.clear()
        counts = _run_pass(conn, http, f"2026-12-{day:02}T08:00:00.000Z", boards=())["closures"]
        assert len(http.sent) == counts["checked"] <= most
        assert counts["checked"] == counts["inconclusive"] + sum(h == "beta" for h, _ in http.sent)
        asked.append([h for h, _ in http.sent])
    # The first passes meet 50 tenants new to them, and ask 10 known ones again.
    assert len(asked[0]) == most and len({h for p in asked[:6] for h in p}) == most + 5 * 50
    # All known: the batch is the answering board's, and the walled ones take turns.
    assert [p.count("beta") for p in asked[-3:]] == [50] * 3
    turns = [h for p in asked[-3:] for h in p if h != "beta"]
    assert len(turns) == len(set(turns)) == 3 * pipeline.WALL_ASKS
    assert counts["walled"] == 800 - pipeline.WALL_ASKS
    assert {r["source_state"] for r in _stored(conn).values()} == {"available"}


def test_a_wall_that_came_down_is_found_again(clock, db_path):
    conn = db.connect(db_path)
    for i, slug in enumerate(_tenants(40)):      # several postings each: no host asks twice in a row
        _store(conn, slug, *[f"R{i}-{n}" for n in range(5)])
    http = Hosts(**{f"t{i}": [challenge()] for i in range(40)})
    _run_pass(conn, http, PASSES[0], boards=())
    http.scripts["t39"] = [Resp(404)]
    for now in PASSES[1:5]:
        _run_pass(conn, http, now, boards=())
    assert [i for i, r in _stored(conn).items() if r["source_state"] == "closed"] == [f"R39-{n}" for n in range(5)]


def test_walls_the_fetch_met_take_no_turn(clock, db_path):
    """15 walled watchlist tenants, remembered by the pacer, and 12 walled ones off it."""
    conn = db.connect(db_path)
    slugs = _tenants(27)
    for i, slug in enumerate(slugs):
        _store(conn, slug, f"R{i}", f"S{i}")
    http = Hosts(**{f"t{i}": [challenge()] for i in range(27)})
    for now in PASSES[:4]:
        http.sent.clear()
        counts = _run_pass(conn, http, now, boards=slugs[:15])["closures"]
        off = {h for h, _ in http.sent[15:]}
    assert len(http.sent) == 15 + pipeline.WALL_ASKS and len(off) == counts["checked"] == pipeline.WALL_ASKS
    assert not off & {f"t{i}" for i in range(15)}


class Companies:
    """smartrecruiters: every company on one host. `answer(company, posting)` is a response."""

    def __init__(self, conn, per_company, answer):
        self.conn, self.answer, self.sent = conn, answer, []
        n = 0
        for c, count in enumerate(per_company):
            db.upsert_postings(conn, [make_posting(f"{n + i}", source="smartrecruiters", company_slug=f"c{c}")
                                      for i in range(count)], now=NOW)
            n += count

    def get(self, url, **kw):
        company, _, posting = url.split("/companies/")[1].split("/")
        self.sent.append((company, posting))
        return self.answer(company, posting)

    def passes(self, days):
        for day in range(1, days + 1):
            self.sent.clear()
            counts: dict = {}
            pipeline.run_expire(self.conn, now=f"2027-{1 + day // 28:02}-{1 + day % 28:02}T08:00:00.000Z", counts=counts,
                                detail_fetch_fn=lambda *a: fetch_one_company(*a, session=self))
            assert len(self.sent) == counts["checked"] <= 60
            yield counts

    def open(self):
        return {r["company_slug"] for r in self.conn.execute(
            "SELECT company_slug FROM job_postings WHERE source_state<>'closed'")}


def _alive(posting):
    return Resp(data={"id": posting, "name": "Engineer", "jobAd": {"sections": {"jobDescription": {"text": "Build."}}}})


@pytest.mark.parametrize("challenged", [{"c0"}, {"c0", "c1", "c2"}, {"c0", "c1", "c2", "c3", "c5"}])
def test_challenged_companies_do_not_stop_the_others_on_their_host(db_path, challenged):
    # The challenged ones are ahead in the queue; of the rest, c4 is gone and c6 is open.
    http = Companies(db.connect(db_path), [18, 17, 17, 17, 18, 17, 17], lambda c, p: challenge(403)
                     if c in challenged else Resp(404) if c != "c6" else _alive(p))
    counts = list(http.passes(30))
    assert http.open() == challenged | {"c6"}
    marked = {r["company_slug"] for r in http.conn.execute(
        "SELECT company_slug FROM job_postings WHERE source_last_check_error_category='bot_wall'")}
    assert marked >= challenged
    if challenged == {"c0"}:
        # Closed at the pace of the batch, and only the challenged company is said to be walled.
        assert [c["closed"] for c in counts[:3]] == [50, 36, 0]
        assert marked == {"c0"} and all(c["walled"] == 17 for c in counts)


def test_one_posting_that_is_always_challenged_does_not_stop_its_own_board(db_path):
    http = Companies(db.connect(db_path), [5], lambda c, p: challenge(403) if p == "0" else Resp(404))
    list(http.passes(3))
    assert [r["external_id"] for r in http.conn.execute(
        "SELECT external_id FROM job_postings WHERE source_state<>'closed'")] == ["0"]


def test_a_wholly_walled_shared_host_costs_three_requests_then_one_a_pass(db_path):
    walls = [True]
    http = Companies(db.connect(db_path), [2] * 100,
                     lambda c, p: challenge(403) if walls[0] else Resp(404))
    db.upsert_postings(http.conn, [make_posting(f"o{n}", source="oracle", company_slug="h/CX") for n in range(60)],
                       now="2026-12-30T00:00:00.000Z")
    real, other = http.get, []
    http.get = lambda url, **kw: real(url) if "smartrecruiters" in url else (other.append(url), http.sent.append(("h", url)), Resp(503))[2]
    shared = []
    for counts in http.passes(30):
        shared.append(sum(c != "h" for c, _ in http.sent))
        assert len(http.sent) - shared[-1] == 50              # the batch is the other board's
        assert counts["walled"] == 200 - shared[-1]
    assert shared == [pipeline.HOST_WALLS] + [1] * 29
    walls[0] = False                                           # and it is found again
    list(http.passes(12))
    assert http.open() == {"h/CX"}


def test_boards_behind_one_walled_host_cost_three_requests(db_path):
    # smartrecruiters serves every company from one host, and does not go through the pacer.
    conn = db.connect(db_path)
    db.upsert_postings(conn, [make_posting(str(n), source="smartrecruiters", company_slug=f"co{n}")
                              for n in range(300)], now=NOW)

    class Walled:
        sent = 0

        def get(self, url, **kw):
            self.sent += 1
            return challenge(403)
    http, counts = Walled(), {}
    pipeline.run_expire(conn, now=PASSES[0], counts=counts, detail_fetch_fn=lambda s, sl, e, n:
                        fetch_one_company(s, sl, e, n, session=http))
    assert http.sent == pipeline.HOST_WALLS
    assert counts == {"checked": 3, "closed": 0, "inconclusive": 3, "walled": 297, "company_unread": 0}


@pytest.mark.parametrize("source, slug, key", [
    ("workday", ACME, "/job/X/R1"), ("smartrecruiters", "acme", "1"), ("jobvite", "acme", "1"),
    ("oracle", "acme.fa.oraclecloud.com/CX", "1"), ("phenom", "jobs.example.com/acme.com", "1")])
def test_detail_host_is_the_host_fetch_one_asks(clock, source, slug, key):
    hosts = []

    class Session:
        def get(self, url, **kw):
            hosts.append(url.split("/")[2])
            return Resp(503)
    with pytest.raises(requests.HTTPError):
        fetch_one_company(source, slug, key, "Acme", session=Session())
    assert hosts == [detail_host(source, slug)]


def test_every_per_listing_source_names_its_detail_host():
    assert DETAIL_SOURCES == {"workday", "smartrecruiters", "jobvite", "oracle", "phenom"}   # the cases above
    assert detail_host("workday", "not a slug") == "workday/not a slug"


def test_a_wall_met_on_another_source_is_asked_once_per_board(db_path):
    # Their fetch_one does not go through the pacer: the re-check remembers the board.
    conn = db.connect(db_path)
    db.upsert_postings(conn, [make_posting(str(n), source="oracle", company_slug="h/CX") for n in range(5)],
                       now=NOW)
    asked = []

    def fetch_one(source, slug, ext, name):
        asked.append(ext)
        challenge(403).raise_for_status()
    pipeline.run_expire(conn, now=PASSES[0], detail_fetch_fn=fetch_one)
    assert asked == ["0"]
    assert {r["source_state"] for r in _stored(conn).values()} == {"available"}


@pytest.mark.parametrize("wall", [{"wall_page": 20}, {"wall_detail": 25}], ids=["list", "details"])
def test_a_wall_in_the_middle_of_a_board_keeps_what_was_walked_and_a_later_pass_completes_it(
        clock, db_path, capsys, wall):
    conn = db.connect(db_path)
    _watch(conn, ACME)
    _store(conn, ACME, "guid-39")     # on the part the wall hides
    http = Hosts(acme=_board(40, **wall))
    for now in PASSES[:4]:
        _run_pass(conn, http, now)
    walked = 20 if "wall_page" in wall else 25
    assert _health(conn) == ("bot_wall", walked + ("wall_detail" in wall), walked, int("wall_detail" in wall))
    assert capsys.readouterr().out.count("STOPPED for this pass") == 4
    rows = _stored(conn)
    assert len(rows) == walked + 1 and all(r["description"] for r in rows.values())
    assert (rows["guid-39"]["source_state"], rows["guid-39"]["source_absent_count"]) == ("available", 0)
    http.scripts["acme"] = _board(40)
    _run_pass(conn, http, PASSES[4])
    assert _health(conn) == ("ok", 40, 40, 0)
    rows = _stored(conn)
    assert len(rows) == 40 and all(r["description"] for r in rows.values())


def test_a_wall_on_every_detail_call_names_the_wall_and_stores_nothing(clock, db_path):
    conn = db.connect(db_path)
    _watch(conn, ACME)
    http = Hosts(acme=_board(40, wall_detail=0))
    _run_pass(conn, http, PASSES[0])
    assert _health(conn) == ("bot_wall", 1, 0, 1) and len(http.sent) == 2
    assert _stored(conn) == {}


def test_a_walled_board_that_closes_by_absence_closes_nothing(db_path):
    conn = db.connect(db_path)
    insert_boards(conn, [{"source": "greenhouse", "slug": "acme", "name": "Acme"}])
    db.upsert_postings(conn, [make_posting("1", company_slug="acme")], now=NOW)

    class Walled:
        def get(self, url, **kw):
            return challenge(403)
    for now in PASSES[:5]:
        pipeline.run_fetch(conn, [{"source": "greenhouse", "slug": "acme", "name": "Acme"}], None, now=now,
                           fetch_fn=lambda s, sl, n: greenhouse.fetch(sl, n, session=Walled()))
    [row] = _stored(conn).values()
    assert (row["source_state"], row["source_absent_count"]) == ("available", 0)
    assert _health(conn, "acme")[:2] == ("bot_wall", None)
