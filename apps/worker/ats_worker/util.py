"""Shared helpers for the fetch adapters, plus the URL-safety pair
(`is_safe_public_url`, `get_redirect_safe`) the feed resolver imports."""
from __future__ import annotations

import html
import ipaddress
import re
import socket
from datetime import date, datetime, timezone
from urllib.parse import urljoin

import idna
from requests import HTTPError, Response
from requests.cookies import RequestsCookieJar, extract_cookies_to_jar
from requests.sessions import SessionRedirectMixin
from requests.structures import CaseInsensitiveDict

# The adapter contract: the keys of every posting dict an adapter returns, each a
# job_postings column. The worker and the stages write the other columns.
POSTING_FIELDS = (
    "source",
    "external_id",
    "company_name",
    "job_title",
    "location",
    "job_url",
    "description",
    "posted_at",
)

# One browser User-Agent for every outbound fetch that wants to look like a browser:
# the `browser` executor's Chromium context, and the default header for a `custom`
# recipe that sets none. It lived in four places (browser.py plus three hand-copied
# recipe `headers` blocks), which is three chances to drift.
#
# The version is DELIBERATELY not bumped to match the locally-installed Chromium. It
# reads stale next to a Chrome 151 binary, and a UA contradicting the `sec-ch-ua`
# client hints is a standard bot signal — but this exact string is part of the
# configuration measured to clear Citadel's wall, and dropping the override entirely
# leaks "HeadlessChrome". Changing it is its own experiment with its own measurement,
# not a tidy-up.
BROWSER_UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36")


def gone(message: str) -> HTTPError:
    """The 404 a board says in another way (a redirect, a field of a 200): raised by a
    `fetch_one`, it closes the stored posting in the re-check (pipeline.run_expire)."""
    resp = Response()
    resp.status_code = 404
    return HTTPError(message, response=resp)


def join_present(obj: dict, keys: tuple[str, ...]) -> str | None:
    """`", "`-join the non-blank values of `keys`, in order — or None if none are set.

    Three boards spell a location as flat sibling fields under different names, and
    each carried its own copy of this comprehension with only the key tuple differing:
    workable (city/state/country), smartrecruiters (city/region/country), and jobvite's
    JSON-LD address (addressLocality/addressRegion/addressCountry).

    Present-but-blank values are dropped rather than joined, so a record with an empty
    city yields "CA, US" and never ", CA, US". Everything is `str()`-coerced first —
    these are board JSON payloads, where a country can arrive as a number.
    """
    parts = [str(obj.get(k)).strip() for k in keys
             if obj.get(k) and str(obj.get(k)).strip()]
    return ", ".join(parts) or None


_ISO_PREFIX_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}(?![0-9])")
# No open posting is older: an earlier date is a board's "no date" placeholder (0,
# 0001-01-01) or a misread number (20260717 as epoch seconds). Returned as a date it
# would make the age rule drop a fresh posting.
_EARLIEST_POSTING = date(2000, 1, 1)


def to_iso_date(value) -> str | None:
    """A board's posting date as 'YYYY-MM-DD', or None when it does not state one.

    Reads a string that starts with a real ISO date (the rest, a time, is ignored),
    "July 17, 2026" / "Jul 17, 2026", and an epoch number: milliseconds from 1e12 up
    (2001-09-09 on), seconds below. Everything else is None, including a bool, a date
    that does not exist (2026-02-30) and any date before 2000-01-01."""
    day = _read_date(value)
    return day.isoformat() if day is not None and day >= _EARLIEST_POSTING else None


def _read_date(value) -> date | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        try:
            return datetime.fromtimestamp(value / 1000 if value >= 1e12 else value,
                                          tz=timezone.utc).date()
        except (OSError, ValueError, OverflowError):
            return None
    s = str(value).strip()
    if _ISO_PREFIX_RE.match(s):
        s, formats = s[:10], ("%Y-%m-%d",)
    else:
        formats = ("%B %d, %Y", "%b %d, %Y")
    for fmt in formats:
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            pass
    return None


_TAG_RE = re.compile(r"<[^>]+>")
# Include U+00A0 (the unescaped &nbsp;) so non-breaking spaces collapse to a
# normal space rather than leaking into descriptions.
_WS_RE = re.compile(r"[ \t\f\v\xa0]+")
_BLANKS_RE = re.compile(r"\n\s*\n\s*\n+")


def html_to_text(value: str | None) -> str:
    """Convert a (possibly entity-escaped) HTML blob to readable plain text.

    Greenhouse returns entity-escaped HTML in `content`; Ashby/Lever expose a
    `descriptionHtml`. The LLM only needs readable text, so unescape entities,
    drop tags, and collapse runaway whitespace while keeping paragraph breaks.
    """
    if not value:
        return ""
    text = html.unescape(value)
    # Turn block-ish tags into newlines before stripping the rest.
    text = re.sub(r"(?i)<\s*br\s*/?>", "\n", text)
    text = re.sub(r"(?i)</\s*(p|div|li|h[1-6]|tr)\s*>", "\n", text)
    text = _TAG_RE.sub("", text)
    text = html.unescape(text)  # entities that were themselves escaped twice
    text = _WS_RE.sub(" ", text)
    text = _BLANKS_RE.sub("\n\n", text)
    return text.strip()


# A host as the parsers of every HTTP client read it: dot-joined labels, nothing that ends
# or re-splits the authority ('/', '\\', '?', '#', '@', ':', '%', whitespace, non-ASCII).
_PLAIN_HOST_RE = re.compile(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*")
# The start of a URL, up to the end of its authority: an IPv6 literal (group 1) or a host
# (group 2), then at most a port. No user info.
_AUTHORITY_RE = re.compile(
    r"[ \t\r\n]*https?://(?:\[([0-9A-Fa-f:.]+)\]|([^\s/\\?#@:%\[\]]+))(?::[0-9]*)?(?:[/?#]|\Z)",
    re.IGNORECASE | re.ASCII)
# A host whose last label is a number. A browser reads it as an IPv4 address or refuses it;
# no DNS name ends so.
_NUMERIC_HOST_RE = re.compile(r"(?:.*\.)?(?:[0-9]+|0x[0-9a-f]*)")

# The only IPv6 range that holds public unicast addresses. Outside it are the forms that
# carry an IPv4 address (NAT64, mapped, translated, compatible), site-local and multicast,
# some of which `is_global` calls global.
_IPV6_UNICAST = ipaddress.ip_network("2000::/3")


def _is_public_unicast(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """Whether `ip` is the address of one public host. 6to4 is refused too: it carries an
    IPv4 address, and Python versions disagree on whether it is global."""
    if ip.version == 6 and (ip not in _IPV6_UNICAST or ip.sixtofour):
        return False
    return ip.is_global and not ip.is_multicast


def is_safe_public_url(url: str | None) -> bool:
    """True only for an http(s) URL whose host is a public target. Pure (no DNS).

    The host must be one that `urllib`, `requests` and a browser read the same way, since
    the one that makes the request is not the one that judges it here: the authority is
    matched on the raw text, and anything but a plain host or an IPv6 literal, with an
    optional port, is refused. A host outside ASCII is judged in the IDNA form `requests`
    sends; one that needs mapping first (full-width digits, other dots) is refused.

    Then it blocks `localhost` and every IP literal that is not a public unicast address,
    with the legacy IPv4 notations (decimal, octal, hex, short) that the OS resolver and
    browsers accept without a DNS query. A DNS name is allowed as it is (rebinding is out of
    scope; see SPEC section 11)."""
    m = _AUTHORITY_RE.match(url) if isinstance(url, str) else None
    if m is None:
        return False
    ipv6, host = m.groups()
    try:
        if ipv6:
            return _is_public_unicast(ipaddress.IPv6Address(ipv6))
        host = host.lower().removesuffix(".")
        if not host.isascii():
            host = idna.encode(host, strict=True, std3_rules=True).decode("ascii")
        if not _PLAIN_HOST_RE.fullmatch(host):
            return False
        if _NUMERIC_HOST_RE.fullmatch(host):
            return _is_public_unicast(ipaddress.IPv4Address(socket.inet_aton(host)))
    except (ValueError, OSError):   # idna.IDNAError is a ValueError
        return False
    return host != "localhost" and not host.endswith(".localhost")


def slug_url(template: str, **parts: str) -> str:
    """Fill `template` with parts of a board slug, for a template that puts one in the
    HOST, or raise ValueError when the result is not a safe public URL.

    Two checks. The template's host, once filled in, must be a plain host name: a part
    such as "evil.com/x" or "10.0.0.5\\" would end the authority early and drop the
    suffix the template fixes (".icims.com"), and URL parsers disagree on where. Then the
    URL must pass `is_safe_public_url`, which is what refuses an IP literal where the part
    is the whole host (phenom, oracle)."""
    host = template.split("/")[2].format(**parts)
    url = template.format(**parts)
    if not _PLAIN_HOST_RE.fullmatch(host) or not is_safe_public_url(url):
        raise ValueError(f"slug builds an unsafe host: {host!r}")
    return url


_REQUESTS_RULES = SessionRedirectMixin()   # how `requests` reads a redirect; holds no state


def get_redirect_safe(http, url, *, timeout, method="get", max_redirects=5, **kwargs):
    """GET/POST `url` via `http` (a `requests.Session` or the `requests` module),
    following redirects MANUALLY so every hop — the initial URL and each 3xx
    `Location` — is re-validated with `is_safe_public_url` before it is ever
    requested. `requests`' default `allow_redirects=True` (and a browser's
    `page.goto`) instead follow a redirect without re-checking, so a URL that
    passes the initial guard can still 302 into an internal target; this is
    what closes that gap for the plain-HTTP fetch paths.

    Otherwise a hop is what `requests` would send:
    - `Location` is read as UTF-8, and `params` are not added to it again;
    - 307 and 308 repeat the method and body; any other status becomes a GET without the
      body and the headers that describe it;
    - of `headers`, `Cookie` and `Proxy-Authorization` are never repeated, and
      `Authorization` only where `requests` keeps it (the same host, scheme and port, or
      http to https on the default ports). Credentials set on a `Session` itself are not
      covered: no caller sets any;
    - cookies set on the way are sent on and deleted ones are not, also when `http` is the
      `requests` module, which keeps none between two calls.

    Returns the final non-redirect `requests.Response`. Raises `ValueError` if
    any hop (initial or via a `Location`) fails `is_safe_public_url`, or if
    more than `max_redirects` hops are followed.
    """
    kwargs["allow_redirects"] = False
    cookies = RequestsCookieJar()
    m = method.lower()
    for _ in range(max_redirects + 1):
        if not is_safe_public_url(url):
            raise ValueError(f"unsafe url (initial or via redirect): {url!r}")
        resp = getattr(http, m)(url, timeout=timeout, **kwargs)
        location = _REQUESTS_RULES.get_redirect_target(resp)
        if not location:
            return resp
        previous, url = url, urljoin(url, location)
        headers = CaseInsensitiveDict(kwargs.get("headers") or {})
        dropped = ["Cookie", "Proxy-Authorization"]
        if _REQUESTS_RULES.should_strip_auth(previous, url):
            dropped.append("Authorization")
        if resp.status_code in (307, 308):
            kwargs.pop("params", None)
        else:
            m, kwargs = "get", {"allow_redirects": False}
            dropped += ["Content-Length", "Content-Type", "Transfer-Encoding"]
        for name in dropped:
            headers.pop(name, None)
        extract_cookies_to_jar(cookies, resp.request, resp.raw)
        kwargs.update(headers=headers, cookies=cookies)
    raise ValueError(f"too many redirects (> {max_redirects})")


# --- the bot wall ---------------------------------------------------------

# Text only a Cloudflare challenge page carries: its script's options, and what it tells a
# client that runs no script. Not `/cdn-cgi/challenge-platform/`: Cloudflare adds that script
# to ordinary pages too.
_CHALLENGE_MARKS = ("_cf_chl_opt", "enable javascript and cookies to continue")


def is_bot_wall(resp) -> bool:
    """Whether `resp` is a Cloudflare challenge: a page that asks the client to prove it is a
    browser. It is not a rate limit, though it can carry a 429: waiting does not answer it.

    Every fact must hold: status 403 or 429, sent by Cloudflare, as HTML, with no
    `Retry-After` (a stated wait is a rate limit, and is kept), and the challenge itself:
    the `cf-mitigated: challenge` header or a mark of the page. The last one tells it from
    Cloudflare's own rate-limit and block pages, which share all the others. A wall missed
    here costs a bounded retry; a rate limit taken for a wall would not be retried at all."""
    if getattr(resp, "status_code", None) not in (403, 429):
        return False
    headers = CaseInsensitiveDict(getattr(resp, "headers", None) or {})
    if (str(headers.get("Server", "")).strip().lower() != "cloudflare"
            or not str(headers.get("Content-Type", "")).strip().lower().startswith("text/html")
            or str(headers.get("Retry-After") or "").strip()):
        return False
    if str(headers.get("cf-mitigated", "")).strip().lower() == "challenge":
        return True
    body = str(getattr(resp, "text", None) or "").lower()
    return any(mark in body for mark in _CHALLENGE_MARKS)


class DetailBreakerTripped(RuntimeError):
    """A board's detail calls failed, so the rest of the board was left unread. `response`:
    the last failure's, when that was a rate limit, so the board's health names it."""
    response = None


class BotWall(HTTPError):
    """A host answered with the bot wall. `remembered`: the host did so earlier in this pass,
    and no request was sent this time. `resp` is None for a page that Chromium rendered."""

    def __init__(self, resp, host: str, *, remembered: bool = False):
        super().__init__(
            f"bot wall: {host} answers {f'HTTP {resp.status_code}' if resp is not None else 'the browser'} "
            "with a Cloudflare challenge "
            f"(not a rate limit, not retried{', not asked again this pass' if remembered else ''})",
            response=resp)
        self.remembered = remembered
