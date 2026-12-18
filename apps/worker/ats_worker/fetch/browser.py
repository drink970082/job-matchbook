"""Browser recipe executor — the isolated phase-4 fallback.

For boards plain HTTP can't fetch (Cloudflare-blocked) or can't cleanly parse
(fragile shape). Recipe-driven like `custom`, but the transport is a headless
Playwright Chromium and extraction reads the RENDERED DOM via CSS selectors.

It also lends Chromium to a board adapter whose site walls plain HTTP: `page_client` opens
the site's own page and sends the adapter's requests as that page's (workday).

Walled off so the pure-`requests` core never touches Chromium: Playwright is
lazy-imported INSIDE `_chromium_page()` and ships as an optional extra
(requirements-browser.txt); importing this module needs only bs4. Detail merging
belongs to the shared stage (`_detail.py`) — which also means a board Chromium must
only ENUMERATE can hydrate over plain `requests` via an `http-html`/`http-json`
detail mode, instead of paying a render per posting. The pure `parse_jobs` is
unit-tested against saved HTML fixtures; the
`fetch` glue's SSRF guards (detail + pagination URLs) are exercised via a fake
`sync_playwright` (test_browser.py) with no real Chromium, but the live browser
I/O itself is not (same as other adapters' network I/O). The executor is also
gated off the default cycle in run.py (browser sources, a runtime setting).
"""
from __future__ import annotations

import json as _json
from contextlib import contextmanager
from urllib.parse import urlsplit

import requests
from bs4 import BeautifulSoup
from requests.structures import CaseInsensitiveDict

from ats_worker.fetch import _detail, _pacing
from ats_worker.fetch._capabilities import Capabilities, StubGate
from ats_worker.fetch._recipe import apply_css_fields
from ats_worker.stealth import stealth_class
from ats_worker.util import BROWSER_UA, BotWall, is_bot_wall, is_safe_public_url

SOURCE = "browser"
CAPABILITIES = Capabilities(
    stub_gate=StubGate(honours=frozenset({"drop", "discard"}), observes=True),
    # Pagination ends on a render that timed out or was walled.
    absence_closes=False,
    reports_stop=True,       # a bot wall on the first list page or on a detail page
    reports_textless=True)

_INSTALL_HINT = (
    "source 'browser' needs Playwright: "
    "pip install -r requirements-browser.txt && playwright install chromium"
)

# A realistic UA + headed-looking context + the automation-flag off lets Cloudflare's
# "Just a moment" JS interstitial auto-clear; the default headless-shell fingerprint
# gets stuck on it (0 cards) and leaks "HeadlessChrome". Shared with the `custom`
# executor's default header — see util.BROWSER_UA on why the version is not bumped.
_UA = BROWSER_UA


def _block_unsafe_navigation(route):
    """Playwright route handler: abort any request to a non-public host.
    Registered on every page and guards each request's OWN url — the initial
    nav/pagination/detail URL, and any subresource (img/css/xhr) the rendered
    page issues. It does NOT stop a navigation's redirect target: per the
    Playwright docs, the route handler fires only for a navigation's initial
    URL, so a 3xx Location is followed by Chromium without re-invoking this
    handler. Closing that gap is `render()`'s post-goto `page.url` check
    below, not this interceptor."""
    if is_safe_public_url(route.request.url):
        route.continue_()
    else:
        route.abort()


def parse_jobs(pages: list[str], recipe: dict, company_name: str) -> list[dict]:
    """Parse rendered listing-page HTML into postings (pure; no browser).
    De-dups by external_id across pages."""
    item_sel = recipe.get("item")
    if not item_sel:
        raise ValueError("browser recipe requires an `item` CSS selector")
    fields = recipe.get("fields") or {}
    base = recipe.get("url", "")
    out: list[dict] = []
    seen: set[str] = set()
    for html in pages:
        for node in BeautifulSoup(html or "", "html.parser").select(item_sel):
            posting = apply_css_fields(node, fields, company_name, SOURCE, base_url=base)
            if not posting["external_id"] or posting["external_id"] in seen:
                continue  # no id can't dedup; a repeated id means we looped
            seen.add(posting["external_id"])
            out.append(posting)
    return out


_unpatched_said = False


def pass_boundary() -> None:
    """A pass starts or ends: the next unpatched render says so again."""
    global _unpatched_said
    _unpatched_said = False


def _stealth_context(sync_playwright):
    """The playwright context manager, stealth-patched when the optional extra is
    installed.

    **Placement is the whole fix.** `Stealth().use_sync(sync_playwright())` patches at
    context creation and clears Citadel's Cloudflare wall — 3/3 detail pages at
    3.4-5.4k chars, with the SSRF route guard still installed. The obvious per-page form,
    `Stealth().apply_stealth_sync(page)`, silently under-patches and does NOT: six
    measured arms failed on it (with and without the route guard, with and without a UA
    override, with crawl4ai's full launch-flag set, with a 14s fixed dwell). crawl4ai's
    `enable_stealth=True` is this same library and nothing else, so it buys nothing a
    208 KB dependency does not.

    Absent (`stealth_class`), the un-patched context is returned and one line a pass says
    so: the extra stays optional and the core install, CI, and the no-network test gate
    stay Chromium-free.
    """
    global _unpatched_said
    stealth = stealth_class()
    if stealth is None:
        if not _unpatched_said:
            _unpatched_said = True
            print("[browser] playwright-stealth is missing or too old: browser-source boards "
                  "are rendered without it, and a site behind a bot wall may not answer "
                  "(pip install -r requirements-browser.txt)")
        return sync_playwright()
    return stealth().use_sync(sync_playwright())


@contextmanager
def _chromium_page():
    """One page in headless Chromium, stealth-patched and with the SSRF route guard: what
    every browser read here goes through. Playwright is imported here and nowhere else."""
    try:
        from playwright.sync_api import sync_playwright
    except ImportError as exc:  # pragma: no cover - env-dependent
        raise RuntimeError(_INSTALL_HINT) from exc
    with _stealth_context(sync_playwright) as pw:
        browser = pw.chromium.launch(
            headless=True, args=["--disable-blink-features=AutomationControlled"])
        try:
            page = browser.new_context(
                user_agent=_UA, viewport={"width": 1920, "height": 1080}).new_page()
            page.route("**/*", _block_unsafe_navigation)
            yield page
        finally:
            browser.close()


# The page's own fetch(), so a request carries what the page's do: its cookies, its TLS,
# its headers. `redirect: 'error'` follows no redirect at all, so no hop needs checking.
_FETCH = """async ([url, method, headers, body, ms]) => {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  try {
    const r = await fetch(url, {method, headers, body, redirect: 'error',
                                credentials: 'same-origin', signal: stop.signal});
    const h = {};
    r.headers.forEach((v, k) => { h[k] = v; });
    return {status: r.status, headers: h, text: await r.text()};
  } catch (e) {
    return {error: (e && e.name) || 'Error'};
  } finally {
    clearTimeout(timer);
  }
}"""


def _response(url: str, status: int, headers: dict, text: str) -> requests.Response:
    """What a page answered, as the `requests.Response` the adapters read."""
    resp = requests.Response()
    resp.url, resp.status_code, resp.encoding = url, status, "utf-8"
    resp.headers = CaseInsensitiveDict(headers or {})
    resp._content = (text or "").encode("utf-8")
    return resp


class PageClient:
    """A `requests`-shaped client whose requests are sent by a loaded page, as its own
    `fetch()`, to the page's own origin and nowhere else. The pacer takes it like a session
    (`_pacing.PACER.request(client, ..., client="browser")`), so its requests are spaced and
    a 429 is retried as any other."""

    def __init__(self, page, origin: str):
        self._page, self._origin = page, origin

    def get(self, url, **kwargs):
        return self._send("GET", url, **kwargs)

    def post(self, url, **kwargs):
        return self._send("POST", url, **kwargs)

    def _send(self, method, url, *, timeout=30, json=None, headers=None, **_):
        parts = urlsplit(url)
        if f"{parts.scheme}://{parts.netloc}" != self._origin:
            raise ValueError(f"the page sends requests to its own origin only, not {url!r}")
        body = None if json is None else _json.dumps(json)
        got = self._page.evaluate(_FETCH, [url, method, dict(headers or {}), body,
                                           int(timeout * 1000)])
        error = got.get("error")
        if error == "AbortError":
            raise requests.Timeout(f"{method} {url}: no answer in {timeout}s")
        if error:
            raise requests.ConnectionError(f"{method} {url}: the page's fetch failed ({error})")
        return _response(url, got["status"], got["headers"], got["text"])


class _Load:
    """Opening the page, as one request to the pacer: answered by the page's first request
    `ready` accepts, which says whether the page got past any wall."""

    def __init__(self, page, ready):
        self._page, self._ready = page, ready

    def get(self, url, *, timeout=30, **_):
        page, ms = self._page, timeout * 1000
        doc = None
        try:
            with page.expect_response(
                    lambda r: self._ready(r.url, r.request.method), timeout=ms) as info:
                doc = page.goto(url, timeout=ms, wait_until="domcontentloaded")
                if not is_safe_public_url(page.url):
                    # page.route does not see a navigation's redirect target.
                    raise ValueError(f"the page led to an unsafe url: {page.url!r}")
            got = info.value
            return _response(got.url, got.status, got.all_headers(), _text(got))
        except Exception as exc:  # noqa: BLE001 - only Playwright's timeout is an answer here
            if "Timeout" not in type(exc).__name__:
                raise
        # The page never made the call: what it served instead is the answer, when that is
        # the wall (a challenge that does not clear by itself) or another refusal, a 429
        # above all, which the pacer retries and cools the host for.
        if doc is not None:
            served = _response(url, doc.status, doc.all_headers(), _text(doc))
            if is_bot_wall(served) or served.status_code >= 400:
                return served
        raise requests.Timeout(f"{url}: the page made no request for its list in {timeout}s")


def _text(resp) -> str:
    try:
        return resp.text()
    except Exception:  # noqa: BLE001 - a body Chromium no longer holds is no text
        return ""


@contextmanager
def page_client(url: str, *, ready, timeout: int = 30):
    """Open `url` in Chromium and yield a `PageClient` on its origin.

    The page is the site's own: what it requests is what any visitor's browser does, and the
    client sends further requests of the same kind (a board's API, at its pacing). `ready(url,
    method)` picks the page's request that shows it was let in. Opening the page is one request
    to the pacer under the `browser` client: spaced, a 429 retried, and a Cloudflare challenge,
    on that request or on the page itself when the request never comes, raises `BotWall`. Nothing
    here answers a challenge: a passive one clears by itself in the stealth-patched context, and
    one that asks for more stays a wall."""
    if not is_safe_public_url(url):
        raise ValueError(f"not a safe public http(s) URL: {url!r}")
    parts = urlsplit(url)
    with _chromium_page() as page:
        _pacing.PACER.request(_Load(page, ready), "get", url, client=SOURCE,
                              timeout=timeout).raise_for_status()
        yield PageClient(page, f"{parts.scheme}://{parts.netloc}")


def fetch(slug: str, company_name: str, recipe: dict,
          session=None, timeout: int = 30, keep=None, textless: list | None = None,
          stopped: list | None = None) -> list[dict]:
    """Render the board in headless Chromium, paginate, optionally enrich each posting
    from its detail page.

    `session` is used ONLY by an `http-html`/`http-json` detail mode (a board Chromium
    must enumerate but whose job pages are server-rendered); the listing render never
    touches it. `keep` is the stub-gate predicate — see `phenom.fetch`. `textless` and
    `stopped`: see `_detail.hydrate`."""
    if not is_safe_public_url(recipe.get("url")):
        raise ValueError(f"browser recipe url is not a safe public http(s) URL: {recipe.get('url')!r}")

    page_cfg = recipe.get("page") or {"type": "none"}
    ptype = page_cfg.get("type", "none")
    detail = recipe.get("detail") or {}
    url_field = detail.get("url_field")

    item_sel = recipe.get("item")
    detail_desc = (detail.get("fields") or {}).get("description")
    detail_wait = detail_desc if isinstance(detail_desc, str) else None

    with _chromium_page() as page:
        def render(url: str, wait_sel: str | None = None, settle: bool = False) -> str:
            page.goto(url, timeout=timeout * 1000, wait_until="domcontentloaded")
            if not is_safe_public_url(page.url):
                # Redirect backstop for navigations: page.route fires only for a
                # nav's INITIAL url (Playwright follows a 3xx without re-invoking
                # the handler — see _block_unsafe_navigation's docstring), so a
                # public href that redirects to an internal host would otherwise
                # be scraped. Discard the response so an internal target's body
                # never reaches a posting's description. (Residual: the read-only
                # redirect GET still fires before we discard here, twice for a list
                # page, which is asked for again when it adds nothing — accepted;
                # browser sources are gated off by default.)
                return ""
            # A Cloudflare "Just a moment" JS challenge auto-clears in a few seconds;
            # wait for the expected element rather than a fixed sleep (a fixed 3s left
            # 0 cards). Fall through on timeout so a genuinely empty page still returns
            # whatever rendered. The clearance cookie persists, so later same-domain
            # renders (pages, details) don't re-challenge.
            if wait_sel:
                try:
                    page.wait_for_selector(wait_sel, timeout=15000)
                except Exception:  # noqa: BLE001 — empty/other page: return as-is
                    pass
            if settle and wait_sel:
                # The selector can match the server's cards before the client replaces them:
                # Citadel serves page 1's cards for any `?page=N` and swaps in page N about
                # 0.3 to 1.3s later, sometimes after `load`. Read too early, pagination stops
                # at page 1. So a list page is read once its cards held still for 2s, longer
                # than the slowest swap measured; at most 15 reads, so cards that never hold
                # still cost 30s, not a hang.
                last = None
                for _ in range(15):
                    try:
                        now = page.eval_on_selector_all(
                            wait_sel, "els => els.map(e => e.outerHTML).join('')")
                    except Exception:  # noqa: BLE001 — the page is read as it is
                        break
                    if now == last:
                        break
                    last = now
                    page.wait_for_timeout(2000)
            page.wait_for_timeout(500)
            return page.content()

        first = render(recipe["url"], item_sel, settle=True)
        postings = parse_jobs([first], recipe, company_name)
        # The first page alone says whether the recipe saw the board: a real page it matches
        # nothing on stays an empty list, whatever the page after it is.
        walled = not postings and _detail._is_challenge(BeautifulSoup(first, "html.parser"))
        seen = {p["external_id"] for p in postings}
        if ptype == "url":
            template, n = page_cfg["template"], page_cfg.get("start", 2)
            asked_again = False
            while True:
                page_url = template.format(n=n)
                if not is_safe_public_url(page_url):
                    # Operator-authored pagination template produced an unsafe URL —
                    # fail loudly like an unsafe recipe.url (pipeline logs + skips the
                    # board), not a silent break that would return page-1 as success
                    # and permanently drop pages 2+ on a broken template.
                    raise ValueError(
                        f"browser recipe pagination url is not a safe public http(s) URL: {page_url!r}")
                fresh = [p for p in parse_jobs([render(page_url, item_sel, settle=True)],
                                               recipe, company_name)
                         if p["external_id"] not in seen]
                if not fresh:
                    # Empty or all-seen twice -> past the end. Once is not enough: a page
                    # whose scripts the site refused shows the server's cards, which can be
                    # page 1's. Citadel Securities answers 403 to the scripts of a page load
                    # that comes within a few seconds of the first, and serves them again
                    # after a 3s pause.
                    if asked_again:
                        break
                    asked_again = True
                    page.wait_for_timeout(5000)
                    continue
                asked_again = False
                seen.update(p["external_id"] for p in fresh)
                postings.extend(fresh)
                n += 1
        elif ptype != "none":
            raise ValueError(f"browser recipe: unsupported page type {ptype!r}")
        if walled:
            wall = BotWall(None, urlsplit(recipe["url"]).hostname)
            if not postings:
                raise wall
            # A later page got past the wall, so the first one is asked for once more.
            try:
                again = parse_jobs([render(recipe["url"], item_sel, settle=True)], recipe,
                                   company_name)
            except Exception:  # noqa: BLE001 -- an extra request never costs what is listed
                again = []
            postings = [p for p in again if p["external_id"] not in seen] + postings
            if not again:       # whatever came back, the first page was never read
                print(f"[fetch] {company_name}: the first list page is behind a bot wall; "
                      "only the later pages' postings are stored")
                if stopped is not None:
                    stopped.append(wall)

        # Hydration through the shared stage, which owns the board-level breaker, the
        # stub gate and the SSRF re-check. A bot wall clears once for the listing but
        # re-challenges deep-link navigations, so a walled board's detail renders come
        # back description-less and the breaker ends them rather than burning a ~15s
        # render on every posting; `_stealth_context` is what stops the re-challenge.
        #
        # **The detail transport need not be the browser.** Plenty of boards need
        # Chromium only to ENUMERATE — the listing is a JS app but each job page is
        # server-rendered — and for those an `http-html`/`http-json` detail mode hydrates
        # over plain `requests`, turning one Chromium render per posting into one cheap
        # GET. Google is the case in point: 817 rows, SSR'd detail pages.
        if url_field:
            mode = detail.get("mode")
            plain = mode in ("http-html", "http-json")
            if plain:
                fetch_doc = _detail.http_doc(session or requests, timeout=timeout,
                                             html=mode == "http-html")
            else:
                def fetch_doc(url):
                    return BeautifulSoup(render(url, detail_wait), "html.parser")
            postings = _detail.hydrate(
                postings, detail, keep=keep, label=f"{SOURCE}/{slug}", textless=textless, stopped=stopped,
                rendered=not plain,
                detail_url=lambda p: p.get(url_field), fetch_doc=fetch_doc)
    return postings
