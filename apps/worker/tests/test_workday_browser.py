"""#401: a Workday board whose list walls plain HTTP is read through its career page in
Chromium, with browser sources on: the page's own requests, the pacer's spacing, the stub
gate before each detail call, and the paged-board stop rules. No playwright: a fake page
stands in (test_browser's `_install_fake_playwright`)."""
from __future__ import annotations

import json
import sys
from contextlib import contextmanager

import pytest
import requests

from ats_worker import db, fetch, pipeline, run
from ats_worker.fetch import _pacing, browser, workday
from ats_worker.source_check import observation_error_category
from ats_worker.util import BotWall
from tests._helpers import NOW, insert_boards
from tests._walls import Clock, Resp, challenge
from tests.test_browser import _install_fake_playwright
from tests.test_bot_wall import Hosts, _board

ACME = "acme/wd5/Careers"
PAGE_URL = "https://acme.wd5.myworkdayjobs.com/Careers"
CXS = "https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Careers"


@pytest.fixture
def clock(monkeypatch):
    c = Clock()
    monkeypatch.setattr(_pacing, "PACER", _pacing.HostPacer(clock=c.now, sleep=c.sleep))
    monkeypatch.setitem(sys.modules, "playwright_stealth", None)   # hermetic: no real patching
    return c


class _PwResponse:
    """Playwright's Response, for what the fake page answers."""

    def __init__(self, url, method, resp):
        self.url, self.status = url, resp.status_code
        self.request = type("Req", (), {"method": method})()
        self._resp = resp

    def all_headers(self):
        return {k.lower(): v for k, v in self._resp.headers.items()}

    def text(self):
        return _body(self._resp)


def _body(resp):
    return resp.text or (json.dumps(resp._data) if resp._data is not None else "")


class _Expect:
    def __init__(self, page, ready):
        self._page, self._ready, self.value = page, ready, None

    def __enter__(self):
        return self

    def __exit__(self, exc_type, *_):
        if exc_type:
            return False
        if self._page.calls_list:
            got = _PwResponse(CXS + "/jobs", "POST", self._page.answer(
                "post", CXS + "/jobs", {"appliedFacets": {}, "limit": 20, "offset": 0, "searchText": ""}))
            if self._ready(got):
                self.value = got
                return False
        raise TimeoutError("Timeout 20000ms exceeded")


class CareerPage:
    """The career page in a fake Chromium: `hosts` (test_bot_wall.Hosts) answers what the page
    and its client ask, and records it. `calls_list` False: the page never makes its list
    call. `served`: the document the page is served; `lands`: where its navigation ends."""

    def __init__(self, hosts, *, calls_list=True, served=None, lands=None):
        self.hosts, self.calls_list = hosts, calls_list
        self.served, self.lands = served or Resp(200, text="<html></html>"), lands
        self.url, self.routes, self.evaluated, self.gone_to = "", [], [], []

    def answer(self, method, url, body=None):
        return self.hosts.post(url, json=body) if method == "post" else self.hosts.get(url)

    def route(self, pattern, handler):
        self.routes.append(handler)

    def goto(self, url, timeout=None, wait_until=None):
        self.gone_to.append(url)
        self.url = self.lands or url
        return _PwResponse(url, "GET", self.served)

    def expect_response(self, predicate, timeout=None):
        return _Expect(self, predicate)

    def evaluate(self, script, args):
        url, method, headers, body, ms = args
        self.evaluated.append((method, url, headers))
        if isinstance(self.hosts, dict):            # a scripted failure of fetch() itself
            return self.hosts
        resp = self.answer(method.lower(), url, json.loads(body) if body else None)
        return {"status": resp.status_code, "headers": dict(resp.headers), "text": _body(resp)}


def _walled_then(page_answer):
    """Plain HTTP meets the wall; the page's requests get `page_answer`."""
    return Hosts(acme=[challenge()]), Hosts(acme=page_answer)


def _gate(drop=()):
    seen = []

    def keep(stub):
        seen.append(stub["job_title"])
        return "drop" if stub["job_title"] in drop else "hydrate"
    return keep, seen


# --- the board --------------------------------------------------------------

def test_a_walled_board_is_read_through_its_career_page(clock, monkeypatch, capsys):
    plain, hosts = _walled_then(_board(45))
    page = CareerPage(hosts)
    _install_fake_playwright(monkeypatch, page)
    keep, seen = _gate(drop={"Engineer 1", "Engineer 30"})
    out = workday.fetch(ACME, "Acme", session=plain, keep=keep, browser=True)
    assert len(plain.sent) == 1                             # one plain request, the wall
    assert page.gone_to == [PAGE_URL] and page.routes == [browser._block_unsafe_navigation]
    assert len(out) == 43 and len(seen) == 45
    lists = [u for m, u, _ in page.evaluated if m == "POST"]
    details = [u for m, u, _ in page.evaluated if m == "GET"]
    assert lists == [CXS + "/jobs"] * 3
    # The gate ran before each detail call: a dropped stub costs none.
    assert len(details) == 43 and CXS + "/job/X/R1" not in details
    assert all(u.startswith(CXS) for _, u, _ in page.evaluated)
    assert "reading it through the career page" in capsys.readouterr().out


def test_off_unless_browser_sources_are_on(clock, monkeypatch):
    page = CareerPage(Hosts(acme=_board(3)))
    _install_fake_playwright(monkeypatch, page)
    with pytest.raises(BotWall):
        workday.fetch(ACME, "Acme", session=Hosts(acme=[challenge()]))
    assert page.gone_to == []


def test_the_page_requests_are_paced_as_the_plain_ones(clock, monkeypatch):
    plain, hosts = _walled_then(_board(3))
    _install_fake_playwright(monkeypatch, CareerPage(hosts))
    workday.fetch(ACME, "Acme", session=plain, browser=True)
    # The wall, the page, a list page and three details: spaced, one host.
    assert clock.slept == [_pacing.MIN_INTERVAL] * 5


def test_a_page_whose_requests_meet_the_wall_stays_walled(clock, monkeypatch):
    # The challenge did not clear: the page's own list call is the wall.
    plain, hosts = _walled_then([challenge(403)])
    page = CareerPage(hosts)
    _install_fake_playwright(monkeypatch, page)
    with pytest.raises(BotWall) as err:
        workday.fetch(ACME, "Acme", session=plain, browser=True)
    assert observation_error_category(err.value) == "bot_wall"
    assert page.evaluated == []


def test_an_interactive_challenge_stays_walled(clock, monkeypatch):
    # The page is served the challenge and never lists: nothing answers it.
    plain, hosts = _walled_then(_board(3))
    page = CareerPage(hosts, calls_list=False, served=challenge(403))
    _install_fake_playwright(monkeypatch, page)
    with pytest.raises(BotWall):
        workday.fetch(ACME, "Acme", session=plain, browser=True)
    assert page.evaluated == []


def test_a_page_that_never_lists_is_a_timeout(clock, monkeypatch):
    plain, hosts = _walled_then(_board(3))
    _install_fake_playwright(monkeypatch, CareerPage(hosts, calls_list=False))
    with pytest.raises(requests.Timeout):
        workday.fetch(ACME, "Acme", session=plain, browser=True)


def test_a_page_that_leads_to_an_internal_host_is_refused(clock, monkeypatch):
    plain, hosts = _walled_then(_board(3))
    page = CareerPage(hosts, lands="http://169.254.169.254/latest/meta-data/")
    _install_fake_playwright(monkeypatch, page)
    with pytest.raises(ValueError, match="unsafe"):
        workday.fetch(ACME, "Acme", session=plain, browser=True)
    assert page.evaluated == []


def test_a_wall_past_the_first_page_stops_the_board(clock, monkeypatch):
    plain, hosts = _walled_then(_board(45, wall_page=20))
    _install_fake_playwright(monkeypatch, CareerPage(hosts))
    stopped: list = []
    out = workday.fetch(ACME, "Acme", session=plain, browser=True, stopped=stopped)
    assert len(out) == 20 and [observation_error_category(e) for e in stopped] == ["bot_wall"]


def test_a_detail_endpoint_that_is_down_trips_the_board_breaker(clock, monkeypatch):
    def answer(method, path, body):
        return _board(10)(method, path, body) if method == "post" else Resp(500)
    plain, hosts = _walled_then(answer)
    _install_fake_playwright(monkeypatch, CareerPage(hosts))
    stopped: list = []
    assert workday.fetch(ACME, "Acme", session=plain, browser=True, stopped=stopped) == []
    assert [observation_error_category(e) for e in stopped] == ["detail_breaker"]


def test_a_wall_past_the_first_plain_page_is_read_on_through_the_browser(clock, monkeypatch):
    # From the walled page on: no page is asked for twice, and the gate sees each stub once.
    plain = Hosts(acme=_board(45, wall_page=20))
    page = CareerPage(Hosts(acme=_board(45)))
    _install_fake_playwright(monkeypatch, page)
    keep, seen = _gate()
    stopped: list = []
    out = workday.fetch(ACME, "Acme", session=plain, keep=keep, browser=True, stopped=stopped)
    assert len(out) == len({p["external_id"] for p in out}) == 45 and stopped == []
    assert len(seen) == len(set(seen)) == 45
    assert page.gone_to == [PAGE_URL]
    assert len([1 for m, _, _ in page.evaluated if m == "POST"]) == 2      # offsets 20 and 40


def test_a_wall_on_a_detail_call_is_read_on_through_the_browser(clock, monkeypatch):
    calls = []

    def answer(method, path, body):
        calls.append(method)
        return challenge() if len(calls) > 5 else _board(45)(method, path, body)
    page = CareerPage(Hosts(acme=_board(45)))
    _install_fake_playwright(monkeypatch, page)
    stopped: list = []
    out = workday.fetch(ACME, "Acme", session=Hosts(acme=answer), browser=True, stopped=stopped)
    assert len(out) == len({p["external_id"] for p in out}) == 45 and stopped == []
    assert page.gone_to == [PAGE_URL]


@pytest.mark.parametrize("page", [
    dict(calls_list=False), dict(calls_list=False, served=challenge(403)),
    dict(lands="http://169.254.169.254/latest/meta-data/")])
def test_a_page_that_does_not_open_keeps_what_plain_http_read(clock, monkeypatch, page):
    page = CareerPage(Hosts(acme=_board(45)), **page)
    _install_fake_playwright(monkeypatch, page)
    stopped: list = []
    out = workday.fetch(ACME, "Acme", session=Hosts(acme=_board(45, wall_page=20)), browser=True,
                        stopped=stopped)
    assert len(out) == 20 and [observation_error_category(e) for e in stopped] == ["bot_wall"]
    assert len(page.gone_to) == 1 and page.evaluated == []


@pytest.mark.parametrize("failure", [{"error": "AbortError"}, {"error": "TypeError"},
                                     {"status": 500, "headers": {}, "text": ""},
                                     {"status": 200, "headers": {}, "text": "not json"}])
def test_a_list_page_that_fails_in_the_browser_keeps_what_plain_http_read(clock, monkeypatch, failure):
    page = CareerPage(Hosts(acme=_board(45)))
    page.evaluate = lambda script, args: failure
    _install_fake_playwright(monkeypatch, page)
    stopped: list = []
    out = workday.fetch(ACME, "Acme", session=Hosts(acme=_board(45, wall_page=20)), browser=True,
                        stopped=stopped)
    assert len(out) == 20 and [observation_error_category(e) for e in stopped] == ["bot_wall"]


@pytest.mark.parametrize("answers", [_board(45), _board(45, wall_page=20)])
def test_the_browser_is_opened_and_closed_once_a_board(clock, monkeypatch, answers):
    opened, real = [], browser._chromium_page

    @contextmanager
    def counted():
        opened.append("open")
        with real() as page:
            yield page
        opened.append("closed")
    monkeypatch.setattr(browser, "_chromium_page", counted)
    plain, hosts = _walled_then(answers)
    _install_fake_playwright(monkeypatch, CareerPage(hosts))
    workday.fetch(ACME, "Acme", session=plain, browser=True, stopped=[])
    assert opened == ["open", "closed"]


def test_a_wall_past_the_first_page_with_browser_sources_off_stops_the_board(clock, monkeypatch):
    page = CareerPage(Hosts(acme=_board(45)))
    _install_fake_playwright(monkeypatch, page)
    stopped: list = []
    out = workday.fetch(ACME, "Acme", session=Hosts(acme=_board(45, wall_page=20)), stopped=stopped)
    assert len(out) == 20 and len(stopped) == 1 and page.gone_to == []


def test_the_board_total_is_read_off_the_first_page(clock):
    # Workday says `total: 0` on every page after the first.
    def answer(method, path, body):
        resp = _board(45)(method, path, body)
        if method == "post" and body["offset"]:
            resp._data["total"] = 0
        return resp
    http = Hosts(acme=answer)
    assert len(workday.fetch(ACME, "Acme", session=http)) == 45


# --- the page's client --------------------------------------------------------

def _client(monkeypatch, fails):
    page = CareerPage(Hosts(acme=_board(1)))
    _install_fake_playwright(monkeypatch, page)
    cm = browser.page_client(PAGE_URL, ready=lambda url, method: True, timeout=5)
    client = cm.__enter__()
    page.hosts = fails
    return client


def test_the_page_asks_its_own_origin_only(clock, monkeypatch):
    client = _client(monkeypatch, Hosts(acme=_board(1)))
    with pytest.raises(ValueError, match="own origin"):
        client.get("https://example.com/wday/cxs/x")
    assert client.post(CXS + "/jobs", json={"offset": 0}).json()["total"] == 1


@pytest.mark.parametrize("error, raised", [("AbortError", requests.Timeout),
                                           ("TypeError", requests.ConnectionError)])
def test_a_fetch_the_page_could_not_make_is_a_transport_error(clock, monkeypatch, error, raised):
    # `redirect: 'error'`: a redirect fails the fetch, so no hop is ever followed.
    client = _client(monkeypatch, {"error": error})
    with pytest.raises(raised):
        client.get(CXS + "/job/X/R1")


def test_the_wall_is_remembered_per_client_and_a_rate_limit_per_host(clock):
    walled = Hosts(acme=[challenge()])
    _pacing.PACER.pass_boundary(started=True)
    with pytest.raises(BotWall):
        _pacing.PACER.request(walled, "get", CXS + "/job/X/R1", timeout=5)
    ok = Hosts(acme=[Resp(200, {})])
    assert _pacing.PACER.request(ok, "get", CXS + "/job/X/R1", timeout=5, client="browser").status_code == 200
    with pytest.raises(BotWall) as err:
        _pacing.PACER.request(ok, "get", CXS + "/job/X/R1", timeout=5)
    assert err.value.remembered and len(ok.sent) == 1
    # A rate limit that lasted is the host's, whoever asks.
    throttled = Hosts(beta=[Resp(429, {})])
    url = "https://beta.wd1.myworkdayjobs.com/wday/cxs/beta/Jobs/jobs"
    assert _pacing.PACER.request(throttled, "get", url, timeout=5).status_code == 429
    assert _pacing.PACER.request(throttled, "get", url, timeout=5, client="browser").status_code == 429
    assert len(throttled.sent) == 1 + _pacing.RETRIES


# --- the pass -----------------------------------------------------------------

def test_browser_goes_only_to_the_sources_that_take_it(monkeypatch):
    assert fetch.WALLED_BY_BROWSER_SOURCES == {"workday"}
    got = {}
    for source in ("workday", "greenhouse"):
        monkeypatch.setattr(fetch.ADAPTERS[source], "fetch",
                            lambda *a, _s=source, **kw: got.update({_s: kw}) or [])
        fetch.fetch_company(source, "a/b/c", "Acme", browser=True)
    assert got == {"workday": {"browser": True}, "greenhouse": {}}


@pytest.mark.parametrize("stored_on, installed, expected", [
    (True, True, True), (True, False, False), (False, True, False)])
def test_a_pass_reads_walled_boards_through_the_browser_only_with_browser_sources_on(
        monkeypatch, db_path, stored_on, installed, expected):
    asked = []
    monkeypatch.setattr(run, "fetch_company",
                        lambda source, slug, name, **kw: asked.append(kw.get("browser")) or [])
    monkeypatch.setattr(run, "playwright_available", lambda: installed)
    conn = db.connect(db_path)
    insert_boards(conn, [{"source": "workday", "slug": ACME, "name": "Acme"}])
    conn.execute("INSERT INTO runtime_settings (id, browser_sources, provider_backend) "
                 "VALUES (1, ?, 'ollama')", (int(stored_on),))
    conn.commit()
    monkeypatch.setattr(run, "fetch_one_company", lambda *a, **k: None)
    run.run_once(db_path=db_path)
    assert asked == [expected]


def test_a_walled_board_read_through_the_page_is_stored_and_healthy(clock, monkeypatch, db_path):
    plain, hosts = _walled_then(_board(3))
    _install_fake_playwright(monkeypatch, CareerPage(hosts))
    conn = db.connect(db_path)
    board = {"source": "workday", "slug": ACME, "name": "Acme"}
    insert_boards(conn, [board])
    counts: dict = {}
    pipeline.run_fetch(conn, [board], None, now=NOW, counts=counts, fetch_fn=lambda *a, **kw:
                       fetch.fetch_company(*a, session=plain, browser=True, **kw))
    assert counts["inserted"] == 3 and counts["listed"] == 3
    row = conn.execute("SELECT last_fetch_status FROM watchlist WHERE slug=?", (ACME,)).fetchone()
    assert row[0] == "ok"


def test_a_tenant_written_in_capitals_is_read(clock, monkeypatch):
    # Chromium lowercases the host of the page's list call; the slug keeps its capitals.
    plain, hosts = Hosts(Acme=[challenge()]), Hosts(acme=_board(2))
    page = CareerPage(hosts)
    jobs = page.answer

    def lowered(method, url, body=None):
        return jobs(method, url.replace("://Acme.", "://acme."), body)
    page.answer = lowered
    _install_fake_playwright(monkeypatch, page)
    out = workday.fetch("Acme/wd5/Careers", "Acme", session=plain, browser=True)
    assert len(out) == 2 and page.gone_to == ["https://Acme.wd5.myworkdayjobs.com/Careers"]


def test_a_career_page_that_is_rate_limited_cools_the_host(clock, monkeypatch):
    # Served a 429 that is not the wall, and never listing: the rate limit it is.
    plain, hosts = _walled_then(_board(3))
    page = CareerPage(hosts, calls_list=False, served=Resp(429, {}))
    _install_fake_playwright(monkeypatch, page)
    with pytest.raises(requests.HTTPError) as err:
        workday.fetch(ACME, "Acme", session=plain, browser=True)
    assert observation_error_category(err.value) == "http_429"
    assert len(page.gone_to) == 1 + _pacing.RETRIES
    assert _pacing.PACER.request(Hosts(acme=[Resp(200, {})]), "get", CXS + "/jobs",
                                 timeout=5, client="browser").status_code == 429  # cooled
