"""Each adapter declares once what it can do (fetch/_capabilities.py), and the declaration
matches what its `fetch` takes and does. `fetch/__init__.py` derives the sets the pipeline
selects by from it, so a wrong declaration sends a board a kwarg it rejects, or leaves one
it needs unsent."""
from __future__ import annotations

import inspect

import pytest

from ats_worker import fetch
from ats_worker.fetch._capabilities import STUB_VERDICTS, Capabilities, StubGate
from tests._helpers import FakeResponse
from tests.test_browser import _FakePage, _install_fake_playwright

GATED = sorted(s for s, m in fetch.ADAPTERS.items() if m.CAPABILITIES.stub_gate)


@pytest.mark.parametrize("source", sorted(fetch.ADAPTERS))
def test_a_declaration_names_exactly_the_optional_kwargs_fetch_takes(source):
    adapter = fetch.ADAPTERS[source]
    can = adapter.CAPABILITIES
    assert isinstance(can, Capabilities)
    takes = set(inspect.signature(adapter.fetch).parameters) if hasattr(adapter, "fetch") else set()
    declared = {"keep": bool(can.stub_gate), "now": bool(can.stub_gate and can.stub_gate.needs_now),
                "inactive": can.reports_inactive, "stopped": can.reports_stop,
                "textless": can.reports_textless, "complete": can.reports_complete, "browser": can.walled_by_browser}
    assert {k for k, yes in declared.items() if yes} == takes & set(declared)


def test_a_source_with_no_list_never_closes_by_absence():
    feed_only = {s for s, m in fetch.ADAPTERS.items() if not hasattr(m, "fetch")}
    assert feed_only and not feed_only & fetch.ABSENCE_CLOSURE_SOURCES


def test_an_adapter_without_a_declaration_fails(monkeypatch):
    monkeypatch.delattr(fetch.greenhouse, "CAPABILITIES")
    with pytest.raises(AttributeError, match="greenhouse.*CAPABILITIES"):
        fetch._sources(lambda c: c.absence_closes)


@pytest.mark.parametrize("declare, error", [
    (lambda: Capabilities(), TypeError),                                  # absence unstated
    (lambda: Capabilities(absence_closes=True, sorts=True), TypeError),   # no such capability
    (lambda: StubGate(honours=frozenset({"drop"})), TypeError),           # observes unstated
    (lambda: StubGate(honours=frozenset({"skip"}), observes=True), ValueError),
    (lambda: StubGate(honours=frozenset(), observes=True), ValueError),
])
def test_an_incomplete_or_unknown_capability_is_refused(declare, error):
    with pytest.raises(error):
        declare()


# One board per gated source, listing one posting: slug, recipe, the list response.
ONE_POSTING = {
    "workday": ("acme/wd1/Careers", None, {"total": 1, "jobPostings": [
        {"title": "Engineer", "externalPath": "/job/X/J_1"}]}),
    "smartrecruiters": ("acme", None, {"totalFound": 1, "content": [{"id": "1", "name": "Engineer"}]}),
    "oracle": ("acme.fa.em3.oraclecloud.com/CX_1", None, {"items": [{"TotalJobsCount": 1, "requisitionList": [
        {"Id": "1", "Title": "Engineer"}]}]}),
    "phenom": ("jobs.example.com/acme", None, {"status": 200, "data": {
        "count": 1, "positions": [{"id": 1, "name": "Engineer"}]}}),
    "icims": ("careers-acme", None, '<li class="iCIMS_JobCardItem"><div class="title">'
              '<a href="https://careers-acme.icims.com/jobs/1/x/job">Engineer</a></div></li>'),
    "custom": ("acme", {"url": "https://jobs.example.com/list", "fields": {"title": "t", "external_id": "id"},
                        "detail": {"url": "https://jobs.example.com/job/{id}", "fields": {"description": "d"}}},
               [{"id": "1", "t": "Engineer"}]),
    "browser": ("acme", {"url": "https://jobs.example.com/list", "item": "a", "fields": {
        "title": {"selector": None}, "url": {"attr": "href"}, "external_id": {"attr": "href"}},
        "detail": {"url_field": "job_url", "mode": "http-html", "fields": {"description": "p"}}},
        '<a href="/job/1">Engineer</a>'),
}


class _Board:
    """Answers the list requests and counts every other one: the detail calls."""

    def __init__(self, listing):
        self.listing, self.details = listing, 0

    def get(self, url, params=None, **kw):
        if not url.endswith(("/postings", "/search", "/list", "/recruitingCEJobRequisitions")):
            self.details += 1
            return FakeResponse({}, text="")
        past_the_end = (params or {}).get("pr")   # icims asks until a page is empty
        return FakeResponse(self.listing, text="" if past_the_end else str(self.listing))

    def post(self, url, **kw):
        return FakeResponse(self.listing)


def test_every_gated_source_has_a_board_here():
    assert sorted(ONE_POSTING) == GATED


@pytest.mark.parametrize("verdict", [*sorted(STUB_VERDICTS), "hydrate"])
@pytest.mark.parametrize("source", GATED)
def test_a_stub_gate_honours_exactly_the_declared_verdicts(source, verdict, monkeypatch):
    slug, recipe, listing = ONE_POSTING[source]
    _install_fake_playwright(monkeypatch, _FakePage({"https://jobs.example.com/list": str(listing)}))
    board, stubs = _Board(listing), []
    out = fetch.fetch_company(source, slug, "Acme", recipe=recipe, session=board,
                              keep=lambda stub: stubs.append(stub) or verdict)
    assert len(stubs) == 1
    honoured = verdict in fetch.ADAPTERS[source].CAPABILITIES.stub_gate.honours
    assert board.details == (0 if honoured else 1)
    if honoured:
        assert [p["description"] for p in out] == ([] if verdict == "drop" else [""])
