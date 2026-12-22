"""Fetch adapters for board APIs, and the dispatch to them."""
from __future__ import annotations

from ats_worker import recipe_schema
from ats_worker.config import RECIPE_SOURCES

from . import (_pacing, ashby, browser, custom, greenhouse, icims, jobvite, lever,
               oracle, phenom, pinpoint, smartrecruiters, workable, workday)

# source name -> adapter module. Per-BOARD adapters expose `fetch` (list a board);
# per-LISTING adapters expose `fetch_one` (one job by id, for boards with no public
# list endpoint). Some sources are feed-only (per-listing) and so stay out of
# config.VALID_SOURCES — they can't be enumerated as a watchlist company.
ADAPTERS = {
    greenhouse.SOURCE: greenhouse,
    lever.SOURCE: lever,
    ashby.SOURCE: ashby,
    workday.SOURCE: workday,
    pinpoint.SOURCE: pinpoint,
    smartrecruiters.SOURCE: smartrecruiters,
    workable.SOURCE: workable,
    icims.SOURCE: icims,
    phenom.SOURCE: phenom,
    custom.SOURCE: custom,
    browser.SOURCE: browser,
    oracle.SOURCE: oracle,
    jobvite.SOURCE: jobvite,
}

def _sources(can) -> frozenset[str]:
    """The sources whose declaration `can` accepts."""
    return frozenset(s for s, m in ADAPTERS.items() if can(m.CAPABILITIES))


# Derived from each adapter's CAPABILITIES; _capabilities.py says what each one means, and
# the adapter says why it has it or not. A kwarg goes only to the sources in its set:
# every other adapter's fetch would reject it.
STUB_GATE_SOURCES = _sources(lambda c: c.stub_gate)              # takes `keep`
STUB_OBSERVES_SOURCES = _sources(lambda c: c.stub_gate and c.stub_gate.observes)
STUB_GATE_NOW_SOURCES = _sources(lambda c: c.stub_gate and c.stub_gate.needs_now)  # `now`
REPORTS_INACTIVE_SOURCES = _sources(lambda c: c.reports_inactive)  # takes `inactive`
REPORTS_STOP_SOURCES = _sources(lambda c: c.reports_stop)        # takes `stopped`
REPORTS_TEXTLESS_SOURCES = _sources(lambda c: c.reports_textless)  # takes `textless`
ABSENCE_CLOSURE_SOURCES = _sources(lambda c: c.absence_closes)
REPORTS_COMPLETE_SOURCES = _sources(lambda c: c.reports_complete)  # takes `complete`
WALLED_BY_BROWSER_SOURCES = _sources(lambda c: c.walled_by_browser)  # takes `browser`
UNDATED_SOURCES = _sources(lambda c: not c.posted_dates)

# Sources fetched ONE job at a time (no public board-list endpoint), via
# adapter.fetch_one. The feed's detail-fetch path routes these.
DETAIL_SOURCES = frozenset(s for s, m in ADAPTERS.items() if hasattr(m, "fetch_one"))


def fetch_company(source: str, slug: str, company_name: str, *,
                  recipe: dict | None = None, keep=None, browser: bool = False,
                  **kwargs) -> list[dict]:
    """Dispatch to the per-board adapter for `source` (lists a whole board).

    `recipe` is forwarded only to the recipe-driven executors (custom/browser), `keep`
    only to the stub-gate adapters and `browser` (browser sources are on, and Playwright
    is installed) only to `WALLED_BY_BROWSER_SOURCES`; every other adapter accepts none of
    them, so each is dropped for it."""
    try:
        adapter = ADAPTERS[source]
    except KeyError:
        raise ValueError(f"unknown source: {source!r}")
    if keep is not None and source in STUB_GATE_SOURCES:
        kwargs["keep"] = keep
    if browser and source in WALLED_BY_BROWSER_SOURCES:
        kwargs["browser"] = True
    if source in RECIPE_SOURCES:
        # Before any request: an invalid stored recipe raises here, naming the key, and
        # run_fetch logs it and skips just this board.
        recipe_schema.check(source, recipe)
        return adapter.fetch(slug, company_name, recipe=recipe, **kwargs)
    return adapter.fetch(slug, company_name, **kwargs)


class _Listed(BaseException):
    """Raised by board_has_listings' stub gate at the first stub to stop the fetch.
    A BaseException so an adapter's per-item `except Exception` cannot swallow it."""


def board_has_listings(source: str, slug: str, company_name: str, **kwargs) -> bool:
    """Whether a board lists at least one posting, read from its list alone: the
    verify-on-add check (#231). Never makes a per-posting detail call.

    An adapter whose fetch would make more than its first list request before a stub
    could stop it answers itself (`has_listings(slug, **kwargs)`: smartrecruiters, which
    hydrates every posting, and icims, which walks every search page first). The other
    stub-gate boards (phenom, workday) call the gate per item of their first list page,
    and stop at its first stub. Every other adapter's fetch is one list call. Recipe
    boards (custom, browser) list every page before their gate and are not verified
    here: they are added with the onboard-board skill. Raises what the fetch raises (a
    404 for a wrong slug)."""
    try:
        adapter = ADAPTERS[source]
    except KeyError:
        raise ValueError(f"unknown source: {source!r}")
    if source in RECIPE_SOURCES:
        raise ValueError(f"{source} boards are verified by the onboard-board skill, not here")
    own = getattr(adapter, "has_listings", None)
    if own is not None:
        return own(slug, **kwargs)
    if source in STUB_GATE_SOURCES:
        def keep(_stub):
            raise _Listed
        try:
            return bool(fetch_company(source, slug, company_name, keep=keep, **kwargs))
        except _Listed:
            return True
    return bool(fetch_company(source, slug, company_name, **kwargs))


def fetch_one_company(source: str, slug: str, external_id: str,
                      company_name: str, **kwargs) -> dict | None:
    """Dispatch to the per-listing adapter for `source` (one job by id)."""
    try:
        adapter = ADAPTERS[source]
    except KeyError:
        raise ValueError(f"unknown source: {source!r}")
    if not hasattr(adapter, "fetch_one"):
        raise ValueError(f"source {source!r} has no per-listing fetch_one")
    return adapter.fetch_one(slug, external_id, company_name, **kwargs)


def recheck_id(row) -> str | None:
    """The id run_expire hands `fetch_one` for a stored row. The stored external_id,
    unless the adapter's fetch_one takes a different key and says so with its own
    `recheck_id(row)` (workday: the `/job/...` path, not the stored GUID). None means
    the row has no usable key and is skipped."""
    own = getattr(ADAPTERS.get(row["source"]), "recheck_id", None)
    return own(row) if own is not None else row["external_id"]


def same_company(row, slug: str, name: str) -> bool:
    """Whether a stored row and the board `slug` (named `name`) are one company's: the same
    name, or the same tenant in both slugs."""
    if row["company_name"].strip().lower() == name.strip().lower():
        return True
    tenant = getattr(ADAPTERS[row["source"]], "tenant", lambda _slug: "")
    return bool(tenant(slug)) and tenant(row["company_slug"] or "") == tenant(slug)


def same_posting(row, slug: str, name: str) -> bool:
    """Whether the board `slug` that lists a stored row's id lists that posting. An id that
    two companies can share needs evidence that they are one."""
    return ADAPTERS[row["source"]].CAPABILITIES.id_scope != "company" or same_company(row, slug, name)


def detail_host(source: str, slug: str) -> str:
    """The host `fetch_one` asks for a board's postings: every per-listing adapter's
    `detail_host(slug)`. Boards behind one host share its bot wall. A slug the adapter
    cannot read stands for itself, as its fetch_one then raises before any request."""
    own = getattr(ADAPTERS.get(source), "detail_host", None)
    try:
        return own(slug) if own is not None else f"{source}/{slug}"
    except ValueError:
        return f"{source}/{slug}"


def pass_boundary(*, started: bool) -> None:
    """Tell the fetch layer that a pass starts or has made its last board request: a host
    found behind the bot wall is left alone for exactly that long (_pacing.py), and the
    browser executor reports a missing stealth extra once in it."""
    _pacing.PACER.pass_boundary(started=started)
    browser.pass_boundary()


__all__ = [
    "ADAPTERS", "ABSENCE_CLOSURE_SOURCES", "DETAIL_SOURCES", "REPORTS_COMPLETE_SOURCES",
    "REPORTS_INACTIVE_SOURCES",
    "RECIPE_SOURCES", "REPORTS_STOP_SOURCES", "REPORTS_TEXTLESS_SOURCES",
    "STUB_GATE_SOURCES", "STUB_GATE_NOW_SOURCES", "STUB_OBSERVES_SOURCES",
    "UNDATED_SOURCES", "WALLED_BY_BROWSER_SOURCES",
    "board_has_listings", "detail_host", "fetch_company", "fetch_one_company", "pass_boundary",
    "recheck_id",
    "ashby", "greenhouse", "lever", "workday", "pinpoint", "smartrecruiters",
    "workable", "icims", "phenom", "custom", "browser", "oracle", "jobvite",
]
