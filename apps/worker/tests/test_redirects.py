"""A board that redirects to an internal address, over real HTTP on loopback.

`requests` is the real one. Only its transport is replaced: a request to a public host
goes to a local server, which answers as the board, and one to any other address goes
where it says. So a redirect that is followed unchecked does reach the internal page."""
from __future__ import annotations

import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

import pytest
import requests

from ats_worker.fetch import ADAPTERS, board_has_listings, fetch_company, fetch_one_company
from ats_worker.util import get_redirect_safe

BOARDS = [
    ("phenom", "jobs.acme.com/acme.com", fetch_company),
    ("phenom", "jobs.acme.com/acme.com", board_has_listings),
    ("icims", "careers-acme", fetch_company),
    ("icims", "careers-acme", board_has_listings),
    ("pinpoint", "acme", fetch_company),
    ("workday", "acme/wd5/Site", fetch_company),
    ("workday", "acme/wd5/Site", fetch_one_company),
    ("oracle", "acme.oraclecloud.com/CX_1", fetch_one_company),
]


@pytest.fixture
def server(monkeypatch):
    """`.seen`: (method, host asked for, path, Cookie) per request; `.answer(handler)`
    sets what the board does."""
    seen, board = [], {}

    class Handler(BaseHTTPRequestHandler):
        def _serve(self):
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            host = self.headers.get("X-Board") or "internal"
            seen.append((self.command, host, self.path, self.headers.get("Cookie")))
            httpd.headers.append(self.headers)
            status, headers = (200, {}) if host == "internal" else board["answer"](self.path)
            self.send_response(status)
            for name, values in headers.items():
                for value in values if isinstance(values, list) else [values]:
                    self.send_header(name, value)
            body = b"{}" if status == 200 else b""
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        do_GET = do_POST = _serve

        def log_message(self, *_args):
            pass

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=httpd.serve_forever, args=(0.01,))
    thread.start()
    httpd.address = f"127.0.0.1:{httpd.server_port}"

    class Transport(requests.adapters.HTTPAdapter):
        def send(self, request, **kwargs):
            self.asked, parts = request.url, urlsplit(request.url)
            request.headers.pop("X-Board", None)   # a followed redirect copies the headers
            if parts.hostname != "127.0.0.1":
                request.headers["X-Board"] = parts.hostname
                query = f"?{parts.query}" if parts.query else ""
                request.url = f"http://{httpd.address}{parts.path}{query}"
            return super().send(request, **{**kwargs, "proxies": {}})

        def build_response(self, req, resp):
            req.url = self.asked   # the response and its cookies belong to the host asked for
            return super().build_response(req, resp)

    monkeypatch.setattr(requests.Session, "get_adapter", lambda self, url: Transport())
    httpd.headers = []
    httpd.seen, httpd.answer = seen, lambda fn: board.update(answer=fn)
    yield httpd
    httpd.shutdown()
    thread.join()
    httpd.server_close()


def _call(entry, source, slug, session):
    if entry is fetch_one_company:
        return entry(source, slug, "/job/x/R1" if source == "workday" else "1", "Acme", session=session)
    return entry(source, slug, "Acme", session=session)


def test_every_source_with_the_slug_in_the_host_is_covered():
    assert {s for s, _, _ in BOARDS} == {"phenom", "icims", "pinpoint", "workday", "oracle"} <= set(ADAPTERS)


@pytest.mark.parametrize("with_session", [True, False])
@pytest.mark.parametrize("status", [302, 307])
@pytest.mark.parametrize("source,slug,entry", BOARDS)
def test_a_board_cannot_redirect_the_worker_to_an_internal_address(server, source, slug, entry, status, with_session):
    server.answer(lambda path: (status, {"Location": f"http://{server.address}/secret"}))
    with pytest.raises(ValueError, match="unsafe url"):
        _call(entry, source, slug, requests.Session() if with_session else None)
    assert len(server.seen) == 1 and server.seen[0][1] != "internal"


def test_the_transport_does_reach_the_internal_page_when_nothing_checks(server):
    server.answer(lambda path: (302, {"Location": f"http://{server.address}/secret"}))
    requests.get("https://jobs.acme.com/x", timeout=5)
    assert [(host, path) for _, host, path, _ in server.seen] == [("jobs.acme.com", "/x"), ("internal", "/secret")]


def test_a_public_redirect_is_followed_with_the_cookies_set_on_the_way(server):
    server.answer(lambda path: (200, {}) if path.startswith("/b") else
                  (302, {"Location": "/b?p=1", "Set-Cookie": "k=v; Path=/"}))
    resp = get_redirect_safe(requests, "https://jobs.acme.com/a", params={"p": 1}, timeout=5)
    assert (resp.status_code, resp.url) == (200, "https://jobs.acme.com/b?p=1")
    assert server.seen == [("GET", "jobs.acme.com", "/a?p=1", None), ("GET", "jobs.acme.com", "/b?p=1", "k=v")]


def _guarded(method, url, **kwargs):
    return get_redirect_safe(requests, url, method=method, timeout=5, **kwargs)


def _followed_by_requests(method, url, **kwargs):
    return requests.request(method, url, timeout=5, **kwargs)


def _sent(server, call, method, url, answers, **kwargs):
    """Every request as it arrived: line, host, and the headers a redirect can change."""
    server.seen.clear()
    server.headers.clear()
    queue = list(answers)
    server.answer(lambda path: queue.pop(0) if queue else (200, {}))
    call(method, url, **kwargs)
    names = ("Authorization", "Cookie", "Content-Type", "Content-Length", "X-Kept")
    return [(*seen[:3], {n: h[n] for n in names if h[n] is not None})
            for seen, h in zip(server.seen, server.headers)]


@pytest.mark.parametrize("method", ["get", "post"])
@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
@pytest.mark.parametrize("url,location,kept", [
    ("https://jobs.acme.com/a", "/b", True),
    ("https://jobs.acme.com/a", "https://jobs.acme.com:443/b", True),
    ("http://jobs.acme.com/a", "https://jobs.acme.com/b", True),
    ("https://jobs.acme.com/a", "https://other.example/b", False),
    ("https://jobs.acme.com/a", "https://acme.com/b", False),
    ("https://jobs.acme.com/a", "http://jobs.acme.com/b", False),
    ("https://jobs.acme.com/a", "https://jobs.acme.com:8443/b", False),
])
def test_a_hop_carries_the_headers_and_body_requests_would(server, method, status, url, location, kept):
    kwargs = {"headers": {"authorization": "Bearer t", "content-type": "application/json", "X-Kept": "1"},
              **({"json": {"a": 1}} if method == "post" else {})}
    answers = [(status, {"Location": location})]
    sent = _sent(server, _guarded, method, url, answers, **kwargs)
    assert sent == _sent(server, _followed_by_requests, method, url, answers, **kwargs)
    assert ("Authorization" in sent[1][3]) is kept
    assert ("Content-Type" in sent[1][3]) is (status in (307, 308))


def test_credentials_do_not_come_back_after_a_hop_through_another_host(server):
    answers = [(302, {"Location": "https://other.example/b"}), (302, {"Location": "https://jobs.acme.com/c"})]
    kwargs = {"headers": {"Authorization": "Bearer t", "Cookie": "c=1", "Proxy-Authorization": "p"}}
    sent = _sent(server, _guarded, "get", "https://jobs.acme.com/a", answers, **kwargs)
    assert sent == _sent(server, _followed_by_requests, "get", "https://jobs.acme.com/a", answers, **kwargs)
    assert [h for *_, h in sent[1:]] == [{}, {}]


@pytest.mark.parametrize("location,path", [
    ("/caf\u00e9/\u6c42?q=\u00fc", "/caf%C3%A9/%E6%B1%82?q=%C3%BC"),
    ("/caf%C3%A9?q=a%20b", "/caf%C3%A9?q=a%20b"),
    ("/a b/%7Ex", "/a%20b/~x"),
    ("https://other.example/\u00e9", "/%C3%A9"),
])
def test_a_location_is_sent_as_requests_sends_it(server, location, path):
    # http.server writes headers as latin-1, so this puts the UTF-8 bytes on the wire.
    answers = [(302, {"Location": location.encode("utf-8").decode("latin-1")})]
    sent = _sent(server, _guarded, "get", "https://jobs.acme.com/a", answers)
    assert sent == _sent(server, _followed_by_requests, "get", "https://jobs.acme.com/a", answers)
    assert sent[1][2] == path


@pytest.mark.parametrize("with_session", [True, False])
def test_the_url_that_is_checked_is_the_url_that_is_sent(server, monkeypatch, with_session):
    from ats_worker import util
    checked, sent = [], []
    real = util.is_safe_public_url
    monkeypatch.setattr(util, "is_safe_public_url", lambda url: checked.append(url) or real(url))
    server.answer(lambda path: (200, {}) if path != "/a" else
                  (302, {"Location": "/caf\u00e9".encode().decode("latin-1")}))
    http = requests.Session() if with_session else requests
    get = http.get
    monkeypatch.setattr(http, "get", lambda url, **kw: sent.append(url) or get(url, **kw))
    get_redirect_safe(http, "https://jobs.acme.com/a", timeout=5)
    assert checked == sent == ["https://jobs.acme.com/a", "https://jobs.acme.com/caf\u00e9"]


@pytest.mark.parametrize("with_session", [True, False])
def test_cookies_between_hops_are_those_requests_sends(server, with_session):
    answers = [
        (302, {"Location": "/b", "Set-Cookie": ["k=1; Path=/", "gone=1; Path=/", "deep=1; Path=/z"]}),
        (302, {"Location": "/c", "Set-Cookie": ["gone=; Path=/; Max-Age=0", "k=2; Path=/"]}),
        (302, {"Location": "https://other.example/d"}),
        (302, {"Location": "https://jobs.acme.com/z", "Set-Cookie": "o=1; Path=/"}),
    ]
    url = "https://jobs.acme.com/a"
    session = requests.Session()
    sent = _sent(server, (lambda m, u: get_redirect_safe(session, u, timeout=5)) if with_session else _guarded,
                 "get", url, answers)
    cookies = [set((h.get("Cookie") or "").split("; ")) - {""} for *_, h in sent]
    theirs = _sent(server, _followed_by_requests, "get", url, answers)
    assert cookies == [set((h.get("Cookie") or "").split("; ")) - {""} for *_, h in theirs]
    assert cookies == [set(), {"k=1", "gone=1"}, {"k=2"}, set(), {"k=2", "deep=1"}]
