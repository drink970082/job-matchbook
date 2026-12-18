"""Browser recipe executor: pure CSS extraction over rendered-DOM fixtures.

The browser-driving `fetch` glue is not unit-tested against a live Chromium
(like other adapters' network I/O); the extraction logic all lives in the pure
`parse_jobs` / `apply_detail`, tested here against captured Citadel HTML.

The SSRF guards on the scraped detail URL and the pagination URL (inside
`fetch`'s `with sync_playwright()` block) ARE exercised here, though, by
registering a fake `playwright.sync_api` in sys.modules (see
`_install_fake_playwright`) implementing just enough of the
Page/BrowserContext/Browser surface for `fetch` to drive — no real browser and
no installed `playwright` needed, so these run in the hermetic suite / CI.
"""
from __future__ import annotations

import sys
import types
from pathlib import Path

import pytest

from bs4 import BeautifulSoup

from ats_worker import db, fetch, pipeline
from ats_worker.fetch import _detail, _recipe, browser
from ats_worker.source_check import observation_error_category
from ats_worker.util import POSTING_FIELDS, BotWall
from tests._helpers import NOW, FakeSession, bootstrap_db, insert_boards
from tests._walls import CHALLENGE_HTML

FIXTURES = Path(__file__).parent / "fixtures"
CITADEL_LIST = (FIXTURES / "citadel.html").read_text(encoding="utf-8")
CITADEL_DETAIL = (FIXTURES / "citadel_detail.html").read_text(encoding="utf-8")

CITADEL_RECIPE = {
    "url": "https://www.citadelsecurities.com/careers/open-opportunities/",
    "mode": "html-css",
    "item": "a[data-career-card]",
    "page": {"type": "url",
             "template": "https://www.citadelsecurities.com/careers/open-opportunities/?page={n}",
             "start": 2},
    "fields": {
        "title": "h3",
        "location": "[data-career-card-content] p",
        "url": {"attr": "href"},
        "external_id": {"attr": "href", "extract": "details/([^/]+)/"},
    },
    "detail": {"url_field": "job_url",
               "fields": {"description": "[data-career-details-description]"}},
}

# Citadel (hedge fund): the same site build as Citadel Securities, different host.
CITADEL_COM_LIST = (FIXTURES / "citadel_com.html").read_text(encoding="utf-8")
CITADEL_COM_DETAIL = (FIXTURES / "citadel_com_detail.html").read_text(encoding="utf-8")
CITADEL_COM_RECIPE = {
    **CITADEL_RECIPE,
    "url": "https://www.citadel.com/careers/open-opportunities/",
    "page": {"type": "url",
             "template": "https://www.citadel.com/careers/open-opportunities/?page={n}", "start": 2},
}

# Renaissance (rentec): self-hosted Struts; the job title is the anchor's OWN text
# (`{"selector": None}` = the item node itself), external_id is a query param.
RENTEC_LIST = (FIXTURES / "rentec.html").read_text(encoding="utf-8")
RENTEC_DETAIL = (FIXTURES / "rentec_detail.html").read_text(encoding="utf-8")
RENTEC_RECIPE = {
    "url": "https://www.rentec.com/Careers.action?jobs=true",
    "mode": "html-css",
    "item": "a[href*='selectedPosition=']",
    "page": {"type": "none"},
    "fields": {
        "title": {"selector": None},
        "url": {"attr": "href"},
        "external_id": {"attr": "href", "extract": "selectedPosition=([^&]+)"},
    },
    "detail": {"url_field": "job_url", "fields": {"description": ".Body_content"}},
}


# --- SSRF guard -----------------------------------------------------------

def test_browser_fetch_refuses_internal_url():
    with pytest.raises(ValueError):
        browser.fetch("slug", "Acme", {"url": "http://169.254.169.254/", "item": ".job"})


class _FakeRequest:
    def __init__(self, url):
        self.url = url


class _FakeRoute:
    """Fake Playwright `Route`: records whether continue_()/abort() was called."""

    def __init__(self, url):
        self.request = _FakeRequest(url)
        self.continued = False
        self.aborted = False

    def continue_(self):
        self.continued = True

    def abort(self):
        self.aborted = True


def test_block_unsafe_navigation_aborts_internal_target():
    # This is the redirect backstop: a 302 issued mid-navigation (initial nav,
    # pagination, or detail) re-enters the router with the Location as the new
    # request URL, so blocking here closes the redirect-to-internal SSRF gap
    # regardless of which navigation triggered it.
    route = _FakeRoute("http://169.254.169.254/latest/meta-data/")
    browser._block_unsafe_navigation(route)
    assert route.aborted is True
    assert route.continued is False


def test_block_unsafe_navigation_continues_public_target():
    route = _FakeRoute("https://example.com/careers")
    browser._block_unsafe_navigation(route)
    assert route.continued is True
    assert route.aborted is False


class _FakePage:
    """Just enough of Playwright's Page surface for `fetch` to drive: goto()
    records the requested URL and switches content() to whatever `content_map`
    has for it (missing -> ''), wait_for_selector is a no-op.

    `final_url_map` (requested url -> landed url) models a server-side redirect:
    Playwright's real `page.url` reflects the URL the browser actually landed on
    after following any 3xx, not the one passed to goto(). Omitting it (the
    default, `None`) leaves `self.url` equal to the requested URL — the existing
    no-redirect tests are unaffected."""

    def __init__(self, content_map: dict[str, str], final_url_map: dict[str, str] | None = None,
                 rendered_map: dict[str, str] | None = None):
        self.goto_calls: list[str] = []
        self._content_map = content_map
        self._final_url_map = final_url_map or {}
        self._rendered_map = rendered_map or {}
        self._current = ""
        self._waited = 0
        self.url = ""

    def goto(self, url, timeout=None, wait_until=None):
        self.goto_calls.append(url)
        self._waited = 0
        self.url = self._final_url_map.get(url, url)
        self._current = self._content_map.get(self.url, "")

    def wait_for_selector(self, *a, **kw):
        pass

    def wait_for_timeout(self, ms, *a, **kw):
        """`rendered_map` (url -> html) models a page the client re-renders 1.8s after it
        loaded, later than the slowest swap measured on Citadel (1.3s) plus the executor's
        final 0.5s wait: until then content() is the server's HTML."""
        self._waited += ms
        if self._waited >= 1800:
            self._current = self._rendered_map.get(self.url, self._current)

    def eval_on_selector_all(self, selector, expression):
        """The executor's one use: the matched nodes' outer HTML, joined."""
        return "".join(str(n) for n in BeautifulSoup(self._current, "html.parser").select(selector))

    def content(self):
        return self._current

    def route(self, pattern, handler):
        """No-op: the SSRF route-interceptor registration itself isn't under
        test here (see the direct _block_unsafe_navigation tests below) — this
        just lets `fetch()` call `page.route(...)` without erroring."""


class _FakeContext:
    def __init__(self, page):
        self._page = page

    def new_page(self):
        return self._page


class _FakeBrowser:
    def __init__(self, page):
        self._page = page
        self.closed = False

    def new_context(self, **kwargs):
        return _FakeContext(self._page)

    def close(self):
        self.closed = True


class _FakeChromium:
    def __init__(self, page):
        self._page = page

    def launch(self, **kwargs):
        return _FakeBrowser(self._page)


class _FakePlaywright:
    def __init__(self, page):
        self.chromium = _FakeChromium(page)


class _FakeSyncPlaywright:
    """Stands in for `playwright.sync_api.sync_playwright()`'s context manager."""

    def __init__(self, page):
        self._page = page

    def __enter__(self):
        return _FakePlaywright(self._page)

    def __exit__(self, *exc):
        return False


def _install_fake_playwright(monkeypatch, page):
    """Register a fake `playwright.sync_api` in sys.modules so `fetch`'s lazy
    `from playwright.sync_api import sync_playwright` resolves to the stub —
    exercising the guards with NO playwright installed (it's an optional extra
    absent from the hermetic test env / CI worker job). A string-target
    monkeypatch.setattr would instead `__import__("playwright")` and ERROR."""
    sync_api = types.ModuleType("playwright.sync_api")
    sync_api.sync_playwright = lambda: _FakeSyncPlaywright(page)
    pkg = types.ModuleType("playwright")
    pkg.sync_api = sync_api
    monkeypatch.setitem(sys.modules, "playwright", pkg)
    monkeypatch.setitem(sys.modules, "playwright.sync_api", sync_api)


_GUARD_RECIPE_BASE = {
    "url": "https://example.com/careers",
    "item": "a.job",
    "fields": {
        "title": {"selector": None},
        "url": {"attr": "href"},
        "external_id": {"attr": "href"},
    },
}


def test_browser_fetch_skips_unsafe_detail_url(monkeypatch):
    """A detail href scraped from third-party listing HTML that resolves to an
    internal target (the real SSRF vector: a compromised/malicious board embeds
    e.g. the cloud metadata IP as a job's href) must never be rendered — the
    posting is kept, just description-less, same as a failed render."""
    listing_html = (
        '<div>'
        '<a class="job" href="https://example.com/job/1">Job One</a>'
        '<a class="job" href="http://169.254.169.254/secret">Job Two</a>'
        '</div>'
    )
    detail_html = "<div class='jd'>Real description</div>"
    page = _FakePage({
        "https://example.com/careers": listing_html,
        "https://example.com/job/1": detail_html,
        # deliberately no entry for the internal URL: if it's ever goto()'d the
        # assertion on goto_calls below catches it regardless of what content()
        # would have returned.
    })
    _install_fake_playwright(monkeypatch, page)

    recipe = {
        **_GUARD_RECIPE_BASE,
        "page": {"type": "none"},
        "detail": {"url_field": "job_url", "fields": {"description": ".jd"}},
    }
    postings = browser.fetch("slug", "Acme", recipe)

    assert page.goto_calls == ["https://example.com/careers", "https://example.com/job/1"]
    assert len(postings) == 2
    safe = next(p for p in postings if p["job_url"] == "https://example.com/job/1")
    unsafe = next(p for p in postings if p["job_url"] == "http://169.254.169.254/secret")
    assert "Real description" in safe["description"]
    assert unsafe["description"] == ""


def test_browser_fetch_discards_detail_page_that_redirects_to_internal_target(monkeypatch):
    """A detail href that itself passes `is_safe_public_url` (it's a public URL)
    but server-side 302s to an internal target (e.g. 169.254.169.254) must not
    leak the internal response into the posting's description.

    Playwright's own `page.route` interceptor does NOT catch this: per the
    Playwright docs, the route handler fires only for a navigation's INITIAL
    URL — a 3xx redirect is followed by Chromium without re-invoking the
    handler for the Location target. So the only backstop is inspecting
    `page.url` (the URL actually landed on) AFTER goto() returns, which is
    what `render()` now does. Before that change this test fails RED: the
    internal page's body ends up in `description`."""
    listing_html = (
        '<div><a class="job" href="https://example.com/job/1">Job One</a></div>'
    )
    internal_detail_html = "<div class='jd'>SECRET METADATA</div>"
    page = _FakePage(
        content_map={
            "https://example.com/careers": listing_html,
            "http://169.254.169.254/secret": internal_detail_html,
        },
        final_url_map={
            # the requested (public, guard-passing) detail URL lands on the
            # internal target after a server-side redirect Playwright follows
            # transparently — page.url reflects the LANDED url, not the one
            # passed to goto().
            "https://example.com/job/1": "http://169.254.169.254/secret",
        },
    )
    _install_fake_playwright(monkeypatch, page)

    recipe = {
        **_GUARD_RECIPE_BASE,
        "page": {"type": "none"},
        "detail": {"url_field": "job_url", "fields": {"description": ".jd"}},
    }
    postings = browser.fetch("slug", "Acme", recipe)

    # the redirect IS followed (goto is called with the public href — this is
    # the residual single read-only GET, accepted) but its response is discarded.
    assert page.goto_calls == ["https://example.com/careers", "https://example.com/job/1"]
    [posting] = postings
    assert posting["description"] == ""
    assert "SECRET" not in posting["description"]


def test_browser_fetch_raises_on_unsafe_pagination_url(monkeypatch):
    """The pagination template is operator-authored (lower risk than the scraped
    detail href), but an unsafe rendered page URL must fail loudly — same as an
    unsafe recipe.url — not silently return page-1 as success (which would hide a
    broken template and permanently drop pages 2+). The listing page is rendered
    first, then the guard raises before the bad page is ever goto()'d."""
    listing_html = '<div><a class="job" href="https://example.com/job/1">Job One</a></div>'
    page = _FakePage({"https://example.com/careers": listing_html})
    _install_fake_playwright(monkeypatch, page)

    recipe = {
        **_GUARD_RECIPE_BASE,
        "page": {"type": "url", "template": "http://169.254.169.254/page/{n}", "start": 2},
    }
    with pytest.raises(ValueError):
        browser.fetch("slug", "Acme", recipe)

    assert page.goto_calls == ["https://example.com/careers"]  # paginated url never rendered


def test_parse_jobs_extracts_cards():
    jobs = browser.parse_jobs([CITADEL_LIST], CITADEL_RECIPE, "Citadel Securities")
    assert len(jobs) == 2
    j = jobs[0]
    assert set(j) == set(POSTING_FIELDS)
    assert j["source"] == "browser"
    assert j["external_id"] == "client-execution-trading"     # regex-extracted from href
    assert j["job_title"] == "Client Execution Trading"
    assert j["location"] == "Dublin, London, New York"
    assert j["job_url"] == (
        "https://www.citadelsecurities.com/careers/details/client-execution-trading/"
    )
    assert j["description"] == ""      # description comes from the detail page
    assert j["posted_at"] is None
    assert jobs[1]["external_id"] == "reg-reporting-software-engineer"
    assert jobs[1]["location"] == "Hong Kong, Singapore"


def test_browser_fetch_reads_a_page_after_the_client_renders_it(monkeypatch):
    """Citadel's server renders page 1's cards for any `?page=N` and the client swaps in
    page N a moment later: read at once, page 2 repeats page 1 and pagination stops at
    page 1. A list page is read once its cards held still."""
    page2 = CITADEL_LIST.replace("client-execution-trading", "kdb-q-engineer").replace(
        "reg-reporting-software-engineer", "rates-trading-intern-europe")
    url2 = "https://www.citadelsecurities.com/careers/open-opportunities/?page=2"
    page = _FakePage({CITADEL_RECIPE["url"]: CITADEL_LIST, url2: CITADEL_LIST},
                     rendered_map={url2: page2})
    _install_fake_playwright(monkeypatch, page)
    recipe = {k: v for k, v in CITADEL_RECIPE.items() if k != "detail"}
    jobs = browser.fetch("citadelsecurities.com", "Citadel Securities", recipe)
    assert [j["external_id"] for j in jobs] == [
        "client-execution-trading", "reg-reporting-software-engineer",
        "kdb-q-engineer", "rates-trading-intern-europe"]


def test_cards_that_never_hold_still_are_read_at_most_15_times(monkeypatch):
    class Restless(_FakePage):
        reads = 0

        def eval_on_selector_all(self, selector, expression):
            Restless.reads += 1
            return str(Restless.reads)      # a counter in a card: never the same twice
    page = Restless({_GUARD_RECIPE_BASE["url"]: '<a class="job" href="https://example.com/job/1">One</a>'})
    _install_fake_playwright(monkeypatch, page)
    assert len(browser.fetch("slug", "Acme", _GUARD_RECIPE_BASE)) == 1
    assert Restless.reads == 15


def test_parse_jobs_dedups_across_pages():
    # the same page served twice (a board that clamps pagination) must not double
    out = browser.parse_jobs([CITADEL_LIST, CITADEL_LIST], CITADEL_RECIPE, "Citadel Securities")
    assert len(out) == 2


def test_parse_jobs_requires_item_selector():
    with pytest.raises(ValueError):
        browser.parse_jobs([CITADEL_LIST], {"fields": {}}, "X")


def test_parse_jobs_no_matches_returns_empty():
    recipe = {**CITADEL_RECIPE, "item": "div.nonexistent-card"}
    assert browser.parse_jobs([CITADEL_LIST], recipe, "X") == []


# A Balyasny-shape board: the id lives in a data-* attr, routing is JS-side, so the
# card carries no href — job_url can only be built by templating an extracted field.
_TEMPLATE_URL_LIST = """
<html><body>
  <div class="job" data-id="Quant_REQ8036">
    <span class="t">Quantitative Researcher</span>
    <span class="loc">New York</span>
  </div>
</body></html>
"""

_TEMPLATE_URL_RECIPE = {
    "url": "https://careers.bamfunds.com/careers",
    "item": "div.job",
    "fields": {
        "title": ".t",
        "location": ".loc",
        "external_id": {"attr": "data-id"},
        "url": "/s/details?jobReq={external_id}",
    },
}


def test_parse_jobs_url_template_interpolates_an_extracted_field():
    [job] = browser.parse_jobs([_TEMPLATE_URL_LIST], _TEMPLATE_URL_RECIPE, "Balyasny")
    assert job["external_id"] == "Quant_REQ8036"
    # `{external_id}` filled from the extracted field, then resolved against base_url.
    assert job["job_url"] == "https://careers.bamfunds.com/s/details?jobReq=Quant_REQ8036"


def _detailed(job, html, recipe):
    """Detail merging moved to the shared stage (`_detail.apply_detail`), which takes a
    PARSED document and the `detail` block rather than raw HTML and the whole recipe —
    the transport is the caller's business now. These fixtures still pin the real
    selectors against real saved pages."""
    return _detail.apply_detail(job, BeautifulSoup(html or "", "html.parser"),
                                recipe.get("detail") or {})


def test_apply_detail_merges_description():
    [job] = browser.parse_jobs([CITADEL_LIST], CITADEL_RECIPE, "Citadel Securities")[:1]
    assert job["description"] == ""
    _detailed(job, CITADEL_DETAIL, CITADEL_RECIPE)
    assert "Role Overview" in job["description"]
    assert "Responsibilities" in job["description"]
    assert len(job["description"]) > 1500                     # the full text, not a summary


def test_apply_detail_no_detail_block_is_noop():
    job = {"description": "keep me"}
    _detailed(job, CITADEL_DETAIL, {"item": "x"})              # no `detail` in recipe
    assert job["description"] == "keep me"


def test_parse_jobs_citadel_com():
    jobs = browser.parse_jobs([CITADEL_COM_LIST], CITADEL_COM_RECIPE, "Citadel")
    assert len(jobs) == 2
    j = jobs[0]
    assert set(j) == set(POSTING_FIELDS)
    assert j["external_id"] == "global-quantitative-strategies-gqs-quantitative-research-engineer"
    assert j["job_title"] == (
        "Global Quantitative Strategies (GQS) | Quantitative Research Engineer")
    assert j["location"] == "Hong Kong, New York, Singapore"
    assert j["job_url"] == ("https://www.citadel.com/careers/details/"
                            "global-quantitative-strategies-gqs-quantitative-research-engineer/")
    assert j["description"] == ""                             # comes from the detail page


def test_apply_detail_citadel_com():
    [job] = browser.parse_jobs([CITADEL_COM_LIST], CITADEL_COM_RECIPE, "Citadel")[:1]
    _detailed(job, CITADEL_COM_DETAIL, CITADEL_COM_RECIPE)
    assert "About Global Quantitative Strategies" in job["description"]
    assert len(job["description"]) > 1500


def test_parse_jobs_rentec_self_text_title():
    jobs = browser.parse_jobs([RENTEC_LIST], RENTEC_RECIPE, "Renaissance Technologies")
    assert len(jobs) == 2
    j = jobs[0]
    assert set(j) == set(POSTING_FIELDS)
    assert j["external_id"] == "dataCenterSpecialist"
    assert j["job_title"] == "Data Center Specialist"        # {"selector": None} = the anchor's own text
    assert j["job_url"].endswith("selectedPosition=dataCenterSpecialist")


def test_apply_detail_rentec():
    [job] = browser.parse_jobs([RENTEC_LIST], RENTEC_RECIPE, "Renaissance Technologies")[:1]
    _detailed(job, RENTEC_DETAIL, RENTEC_RECIPE)
    assert "responsib" in job["description"].lower()


# --- `url` as a template over other extracted CSS fields -------------------
#
# Some boards route client-side: the card carries NO href, the id lives in a
# `data-*` attribute, and the real posting URL is a fixed shape around that id.
# `custom` recipes already express this (`url` may be a "template with
# {dotted.field}" placeholders, see test_interpolate_url_template in
# test_custom.py); these pin the same capability for `browser` recipes, where
# the placeholders name OTHER FIELDS of the same recipe's `fields` map.

TEMPLATE_LIST = """
<div class="results">
  <div class="job-card" data-id="a1b2c3_REQ8036">
    <h3>Quantitative Researcher</h3><span class="loc">New York</span>
  </div>
  <div class="job-card" data-id="d4e5f6_REQ9042">
    <h3>Data Engineer</h3><span class="loc">London</span>
  </div>
</div>
"""

TEMPLATE_RECIPE = {
    "url": "https://boards.example.com/careers/open-roles",
    "mode": "html-css",
    "item": "div.job-card",
    "page": {"type": "none"},
    "fields": {
        "title": "h3",
        "location": ".loc",
        "external_id": {"attr": "data-id"},
        "url": "/s/details?jobReq={external_id}",   # template, not a selector
    },
}


def test_parse_jobs_url_template_from_data_attribute():
    """A card with no href at all: `url` is a template interpolated from the
    id extracted out of `data-id`, resolved against the recipe's base url."""
    jobs = browser.parse_jobs([TEMPLATE_LIST], TEMPLATE_RECIPE, "Acme")
    assert len(jobs) == 2
    j = jobs[0]
    assert set(j) == set(POSTING_FIELDS)
    assert j["external_id"] == "a1b2c3_REQ8036"
    assert j["job_title"] == "Quantitative Researcher"
    assert j["location"] == "New York"
    assert j["job_url"] == "https://boards.example.com/s/details?jobReq=a1b2c3_REQ8036"
    assert jobs[1]["job_url"] == "https://boards.example.com/s/details?jobReq=d4e5f6_REQ9042"


def test_parse_jobs_url_template_can_name_a_non_posting_field():
    """Placeholders name entries of the recipe's own `fields` map, so an
    operator can carry a helper field (here `req`) that is not one of the
    canonical posting fields purely to build the url."""
    recipe = {
        **TEMPLATE_RECIPE,
        "fields": {
            **TEMPLATE_RECIPE["fields"],
            "req": {"attr": "data-id", "extract": r"_(REQ\d+)$"},
            "url": "/s/details?jobReq={req}",
        },
    }
    [j, _] = browser.parse_jobs([TEMPLATE_LIST], recipe, "Acme")
    assert j["job_url"] == "https://boards.example.com/s/details?jobReq=REQ8036"
    assert j["external_id"] == "a1b2c3_REQ8036"   # helper field is url-only


def test_parse_jobs_url_template_absolute_is_left_alone():
    recipe = {**TEMPLATE_RECIPE,
              "fields": {**TEMPLATE_RECIPE["fields"],
                         "url": "https://apply.example.org/j/{external_id}"}}
    [j, _] = browser.parse_jobs([TEMPLATE_LIST], recipe, "Acme")
    assert j["job_url"] == "https://apply.example.org/j/a1b2c3_REQ8036"


def test_parse_jobs_url_template_missing_field_interpolates_empty():
    """A placeholder naming a field the recipe does not define substitutes the
    empty string — exactly what the `custom` path does (no raise), so a broken
    template degrades the same way on both executors."""
    recipe = {**TEMPLATE_RECIPE,
              "fields": {**TEMPLATE_RECIPE["fields"], "url": "/s/details?jobReq={nope}"}}
    [j, _] = browser.parse_jobs([TEMPLATE_LIST], recipe, "Acme")
    assert j["job_url"] == "https://boards.example.com/s/details?jobReq="
    # same shape as the plain-HTTP executor's miss (dotted_get -> None -> "")
    custom_posting = _recipe.apply_fields(
        {"id": "x"}, {"url": "https://boards.example.com/s/details?jobReq={nope}"},
        "Acme", "custom")
    assert custom_posting["job_url"] == "https://boards.example.com/s/details?jobReq="


def test_parse_jobs_url_selector_still_wins_when_not_a_template():
    """No braces = the old behavior (CSS selector / {attr,extract} dict)."""
    jobs = browser.parse_jobs([CITADEL_LIST], CITADEL_RECIPE, "Citadel Securities")
    assert jobs[0]["job_url"].endswith("/careers/details/client-execution-trading/")


def test_browser_fetch_renders_detail_of_a_templated_url(monkeypatch):
    """End to end through `fetch`: a templated job_url is what the detail
    enrich loop navigates to, so the capability really reaches the browser."""
    listing = '<div><div class="job-card" data-id="REQ1"><h3>One</h3></div></div>'
    page = _FakePage({
        "https://boards.example.com/careers/open-roles": listing,
        "https://boards.example.com/s/details?jobReq=REQ1": "<div class='jd'>Real description</div>",
    })
    _install_fake_playwright(monkeypatch, page)

    recipe = {
        **TEMPLATE_RECIPE,
        "detail": {"url_field": "job_url", "fields": {"description": ".jd"}},
    }
    [posting] = browser.fetch("slug", "Acme", recipe)
    assert page.goto_calls == ["https://boards.example.com/careers/open-roles",
                               "https://boards.example.com/s/details?jobReq=REQ1"]
    assert posting["job_url"] == "https://boards.example.com/s/details?jobReq=REQ1"
    assert "Real description" in posting["description"]


def test_browser_fetch_skips_templated_url_that_resolves_internal(monkeypatch):
    """The interpolated url lands on the SAME side of the SSRF boundary as a
    scraped href: `fetch`'s per-detail `is_safe_public_url` check still runs on
    it, so a template (or a card whose data-* smuggles an internal host into
    one) can never open a new unchecked fetch path."""
    listing = ('<div><div class="job-card" data-id="169.254.169.254">'
               '<h3>One</h3></div></div>')
    page = _FakePage({
        "https://boards.example.com/careers/open-roles": listing,
        "http://169.254.169.254/secret": "<div class='jd'>SECRET METADATA</div>",
    })
    _install_fake_playwright(monkeypatch, page)

    recipe = {
        **TEMPLATE_RECIPE,
        "fields": {**TEMPLATE_RECIPE["fields"], "url": "http://{external_id}/secret"},
        "detail": {"url_field": "job_url", "fields": {"description": ".jd"}},
    }
    [posting] = browser.fetch("slug", "Acme", recipe)
    assert posting["job_url"] == "http://169.254.169.254/secret"
    assert page.goto_calls == ["https://boards.example.com/careers/open-roles"]
    assert posting["description"] == ""


# --- the detail transport is independent of the LIST transport ------------
#
# Plenty of boards need Chromium only to ENUMERATE: the listing is a JS app but each
# job page is server-rendered. An `http-html`/`http-json` detail mode hydrates those
# over plain `requests`, turning one ~15s render per posting into one cheap GET.
# Google is the case in point at 817 rows.

_MIXED_LISTING = (
    '<div>'
    '<a class="job" href="https://example.com/job/1">Job One</a>'
    '<a class="job" href="https://example.com/job/2">Job Two</a>'
    '</div>'
)


def _mixed_recipe(mode="http-html", fields=None):
    return {
        **_GUARD_RECIPE_BASE,
        "page": {"type": "none"},
        "detail": {"mode": mode, "url_field": "job_url",
                   "fields": fields or {"description": ".jd"}},
    }


def test_http_detail_mode_hydrates_without_a_second_render(monkeypatch):
    page = _FakePage({"https://example.com/careers": _MIXED_LISTING})
    _install_fake_playwright(monkeypatch, page)
    sess = FakeSession(text="<div class='jd'>server rendered JD</div>")

    postings = browser.fetch("slug", "Acme", _mixed_recipe(), session=sess)

    assert page.goto_calls == ["https://example.com/careers"], \
        "Chromium must render the LISTING only; details go over plain HTTP"
    assert len(sess.calls) == 2
    assert all("server rendered JD" in p["description"] for p in postings)


def test_http_json_detail_mode_reads_dotted_paths(monkeypatch):
    page = _FakePage({"https://example.com/careers": _MIXED_LISTING})
    _install_fake_playwright(monkeypatch, page)
    sess = FakeSession(payload={"res": {"body": "json JD"}})

    postings = browser.fetch(
        "slug", "Acme",
        _mixed_recipe("http-json", {"description": "res.body"}), session=sess)

    assert page.goto_calls == ["https://example.com/careers"]
    assert all(p["description"] == "json JD" for p in postings)


def test_the_stub_gate_skips_detail_renders_for_doomed_postings(monkeypatch):
    """The cost lever: `browser` hydrated EVERY parsed posting before any gate ran."""
    page = _FakePage({
        "https://example.com/careers": _MIXED_LISTING,
        "https://example.com/job/1": "<div class='jd'>one</div>",
        "https://example.com/job/2": "<div class='jd'>two</div>",
    })
    _install_fake_playwright(monkeypatch, page)
    recipe = {**_GUARD_RECIPE_BASE, "page": {"type": "none"},
              "detail": {"url_field": "job_url", "fields": {"description": ".jd"}}}

    keep = lambda p: "hydrate" if p["job_url"].endswith("/1") else "drop"  # noqa: E731
    postings = browser.fetch("slug", "Acme", recipe, keep=keep)

    assert page.goto_calls == ["https://example.com/careers", "https://example.com/job/1"]
    assert [p["job_url"] for p in postings] == ["https://example.com/job/1"]


# --- a render that lists nothing, and a missing stealth extra (#402) --------

_STEALTH_LINE = "playwright-stealth is missing"
_PAGED = {**_GUARD_RECIPE_BASE, "page": {"type": "url", "template": "https://example.com/careers/{n}"}}
_EMPTY, _ONE_JOB = "<div>No card here</div>", '<a class="job" href="https://example.com/job/1">One</a>'


@pytest.mark.parametrize("second", ["", CHALLENGE_HTML])
def test_a_listing_that_is_a_challenge_is_the_bot_wall_not_an_empty_list(second, monkeypatch):
    _install_fake_playwright(monkeypatch, _FakePage({
        "https://example.com/careers": CHALLENGE_HTML, "https://example.com/careers/2": second}))
    with pytest.raises(BotWall, match="example.com answers the browser with a Cloudflare challenge") as err:
        browser.fetch("slug", "Acme", _PAGED)
    assert observation_error_category(err.value) == "bot_wall"


@pytest.mark.parametrize("first, second, listed, reported", [
    (_EMPTY, "", 0, []),                  # the recipe matches nothing: an answer, with no posting
    (_EMPTY, CHALLENGE_HTML, 0, []),      # also when the page after it is walled
    (_ONE_JOB, CHALLENGE_HTML, 1, []),
    (CHALLENGE_HTML, _ONE_JOB, 1, ["bot_wall"]),    # the first page's postings are missing
    (_ONE_JOB + CHALLENGE_HTML, "", 1, [])])
def test_any_other_listing_is_returned(first, second, listed, reported, monkeypatch):
    _install_fake_playwright(monkeypatch, _FakePage({
        "https://example.com/careers": first, "https://example.com/careers/2": second}))
    stopped: list = []
    assert len(browser.fetch("slug", "Acme", _PAGED, stopped=stopped)) == listed
    assert [observation_error_category(e) for e in stopped] == reported


@pytest.mark.parametrize("first, listed, reported", [
    (_ONE_JOB.replace("/1", "/0"), ["0", "1"], []),     # the list's first page comes back
    (_ONE_JOB, ["1"], []),                              # the template had asked for it already
    ("", ["1"], ["bot_wall"]),                          # neither a list nor a challenge
    (TimeoutError("goto"), ["1"], ["bot_wall"])])
def test_a_walled_first_page_is_asked_for_once_more(first, listed, reported, monkeypatch):
    class Page(_FakePage):
        loads = 0

        def content(self):
            if self.url != _PAGED["url"]:
                return super().content()
            self.loads += 1
            if self.loads > 1 and isinstance(first, Exception):
                raise first
            return CHALLENGE_HTML if self.loads == 1 else first
    _install_fake_playwright(monkeypatch, Page({"https://example.com/careers/2": _ONE_JOB}))
    stopped: list = []
    out = browser.fetch("slug", "Acme", _PAGED, stopped=stopped)
    assert [p["external_id"][-1] for p in out] == listed
    assert [observation_error_category(e) for e in stopped] == reported


def test_a_page_that_adds_nothing_is_asked_for_once_more(monkeypatch):
    """Citadel Securities refuses the scripts of the second page load a pass makes (403 on
    its chunks), so `?page=2` keeps the server's page-1 cards and adds nothing; asked
    again, it renders page 2. A page that adds nothing twice ends the list."""
    class Page(_FakePage):
        def content(self):
            if self.url == "https://example.com/careers/2" and self.goto_calls.count(self.url) == 1:
                return _ONE_JOB                                   # page 1's cards again
            return super().content()
    page = Page({"https://example.com/careers": _ONE_JOB,
                 "https://example.com/careers/2": _ONE_JOB.replace("/1", "/2")})
    _install_fake_playwright(monkeypatch, page)
    out = browser.fetch("slug", "Acme", _PAGED)
    assert [p["external_id"][-1] for p in out] == ["1", "2"]
    assert page.goto_calls == ["https://example.com/careers"] + [
        f"https://example.com/careers/{n}" for n in (2, 2, 3, 3)]


def test_a_missing_stealth_extra_is_said_once_a_pass(monkeypatch, tmp_path, capsys):
    _install_fake_playwright(monkeypatch, _FakePage({"https://example.com/careers": _ONE_JOB}))
    monkeypatch.setitem(sys.modules, "playwright_stealth", None)      # its import raises
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    boards = [{"source": "browser", "slug": s, "name": s, "recipe": _GUARD_RECIPE_BASE} for s in "ab"]
    for _ in range(2):
        pipeline.run_fetch(conn, boards, [], now=NOW, fetch_fn=fetch.fetch_company)
        out = capsys.readouterr().out
        assert out.count(_STEALTH_LINE) == 1 and out.count("fetched=1") == 2


def test_an_installed_stealth_extra_patches_the_context_and_says_nothing(monkeypatch, capsys):
    _install_fake_playwright(monkeypatch, _FakePage({"https://example.com/careers": _ONE_JOB}))
    patched = []
    extra = types.ModuleType("playwright_stealth")
    extra.Stealth = lambda: types.SimpleNamespace(use_sync=lambda ctx: patched.append(ctx) or ctx)
    monkeypatch.setitem(sys.modules, "playwright_stealth", extra)
    browser.pass_boundary()
    assert len(browser.fetch("slug", "Acme", _GUARD_RECIPE_BASE)) == 1
    assert len(patched) == 1 and _STEALTH_LINE not in capsys.readouterr().out


def test_the_board_health_of_a_challenged_listing_is_bot_wall(monkeypatch, tmp_path):
    _install_fake_playwright(monkeypatch, _FakePage({"https://example.com/careers": CHALLENGE_HTML}))
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    board = {"source": "browser", "slug": "a", "name": "A", "recipe": _GUARD_RECIPE_BASE}
    insert_boards(conn, [board])
    pipeline.run_fetch(conn, [board], [], now=NOW, fetch_fn=fetch.fetch_company)
    row = conn.execute("SELECT last_fetch_status, last_fetched FROM watchlist").fetchone()
    assert tuple(row) == ("bot_wall", None)
