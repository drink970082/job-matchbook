"""Responses as a board's host sends them when it refuses: the Cloudflare challenge page,
and the refusals that look like it. Bodies are cut to the parts a reader can tell them by."""
from __future__ import annotations

import requests

CHALLENGE_HTML = """<!DOCTYPE html><html lang="en-US"><head><title>Security Check</title>
<meta name="robots" content="noindex,nofollow"></head><body><noscript>
<div class="h2"><span id="challenge-error-text">Enable JavaScript and cookies to continue</span></div>
</noscript><script>(function(){window._cf_chl_opt = {cvId: '3', cType: 'managed'};
var a = document.createElement('script');
a.src = '/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1?ray=0';}());</script></body></html>"""
# Cloudflare's own rate limit (error 1015) and firewall block (error 1020).
RATE_LIMITED_HTML = """<!DOCTYPE html><html><head><title>Access denied | acme.example used Cloudflare
to restrict access</title></head><body><h1>Error 1015</h1><h2>You are being rate limited</h2>
<p>The owner of this website has banned you temporarily from accessing this website.</p></body></html>"""
BLOCKED_HTML = """<!DOCTYPE html><html><head><title>Attention Required! | Cloudflare</title></head>
<body><div class="cf-alert">Please enable cookies.</div><h1>Sorry, you have been blocked</h1></body></html>"""
# A site's own 403 page behind Cloudflare, which adds its detection script to ordinary pages.
ORIGIN_403_HTML = """<html><body><h1>Forbidden</h1><p>You do not have permission.</p><script>
d.innerHTML="a.src='/cdn-cgi/challenge-platform/scripts/jsd/main.js'";</script></body></html>"""

CF_HTML = {"Server": "cloudflare", "Content-Type": "text/html; charset=UTF-8", "CF-RAY": "0-X"}
CF_JSON = {"Server": "cloudflare", "Content-Type": "application/json"}


class Resp:
    is_redirect = False
    request = raw = None

    def __init__(self, status=200, data=None, text="", headers=None):
        self.status_code, self._data, self.text = status, data, text
        self.headers = headers or {}

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code}", response=self)

    def json(self):
        if self._data is None:
            raise requests.JSONDecodeError("Expecting value", self.text, 0)
        return self._data


def challenge(status=429, **headers):
    return Resp(status, text=CHALLENGE_HTML, headers={**CF_HTML, **headers})


def json_429(**headers):
    return Resp(429, {"error": "Too Many Requests"}, headers={**CF_JSON, **headers})


class Clock:
    """A pacer's clock and sleep: time passes only by sleeping."""

    def __init__(self):
        self.t, self.slept = 1000.0, []

    def now(self):
        return self.t

    def sleep(self, s):
        self.slept.append(s)
        self.t += s
