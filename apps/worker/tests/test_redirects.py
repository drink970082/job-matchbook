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
            status, headers = (200, {}) if host == "internal" else board["answer"](self.path)
            self.send_response(status)
            for name, value in headers.items():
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
