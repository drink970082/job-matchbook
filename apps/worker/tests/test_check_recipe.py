"""onboard-board's recipe check refuses a board that would store teasers (#416).

Loads the real script, like test_add_watched.py, and runs it on invented saved responses.
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

from ats_worker import db, pipeline
from ats_worker.fetch import custom
from tests._helpers import FakeSession

SCRIPT = Path(__file__).resolve().parents[3] / ".claude/skills/onboard-board/scripts/check_recipe.py"

_spec = importlib.util.spec_from_file_location("check_recipe", SCRIPT)
check_recipe = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check_recipe)

FULL = "x" * db.TEASER_MEDIAN_CHARS
SHORT = FULL[1:]

CUSTOM = {
    "url": "https://boards.example.com/api/jobs", "item_path": "jobs",
    "fields": {"title": "t", "url": "https://boards.example.com/{id}", "external_id": "id", "description": "d"},
}
JSON_DETAIL = {"url": "https://boards.example.com/api/job/{key}", "fields": {"description": ["a", "b"]}}
BROWSER = {
    "url": "https://careers.example.com/jobs", "item": "a.job",
    "fields": {"title": "h2", "url": {"attr": "href"}, "external_id": {"attr": "href"}, "description": "p"},
}
HTML_DETAIL = {"url_field": "job_url", "fields": {"description": ".jd"}}


def jobs(*descriptions):
    return {"jobs": [{"id": i, "key": f"k{i}", "t": "Engineer", "d": d} for i, d in enumerate(descriptions, 1)]}


def card(description):
    return f'<a class="job" href="/jobs/1"><h2>Engineer</h2><p>{description}</p></a>'


@pytest.fixture
def check(tmp_path, capsys):
    """Run the script on these contents; returns (its error or None, its stdout)."""
    def save(name, content):
        path = tmp_path / name
        path.write_text(content if isinstance(content, str) else json.dumps(content), encoding="utf-8")
        return str(path)

    def run(recipe, capture, *flags, source="custom", details=()):
        argv = ["--source", source, "--name", "Acme", "--recipe", save("recipe", recipe),
                "--capture", save("capture", capture), *flags]
        for i, doc in enumerate(details):
            argv += ["--detail", save(f"detail{i}", doc)]
        error = None
        try:
            check_recipe.main(argv)
        except SystemExit as exc:
            error = str(exc.code)
        return error, capsys.readouterr().out
    return run


def test_a_short_median_is_refused_at_the_workers_threshold(check):
    error, out = check(CUSTOM, jobs(FULL, SHORT, SHORT))
    assert f"under {db.TEASER_MEDIAN_CHARS} characters" in error
    assert f"median description: {len(SHORT)} characters over 3 posting(s)" in out
    assert "ok:" not in out

    error, out = check(CUSTOM, jobs(SHORT, FULL, FULL))
    assert error is None and "ok:" in out


def test_the_threshold_is_the_workers_own(check, monkeypatch):
    monkeypatch.setattr(db, "TEASER_MEDIAN_CHARS", 10)
    assert check(CUSTOM, jobs("x" * 10))[0] is None
    assert "under 10 characters" in check(CUSTOM, jobs("x" * 9))[0]


def test_the_user_can_accept_short_descriptions_but_not_absent_ones(check):
    error, out = check(CUSTOM, jobs(SHORT), "--accept-short")
    assert error is None and "short descriptions accepted" in out
    some_empty = jobs("x" * 300, "", "", "", "")                       # the worker would store one of five
    assert "4 of 5 empty" in check(CUSTOM, some_empty)[0]
    error, out = check(CUSTOM, some_empty, "--accept-short")
    assert error is None and "4 of 5 empty" in out.splitlines()[-1]
    assert "no description at all" in check(CUSTOM, jobs("", ""), "--accept-short")[0]


def test_a_path_that_misses_most_postings_counts_as_short(check):
    assert "under" in check(CUSTOM, jobs(FULL, "", ""))[0]


def test_a_detail_block_is_measured_on_the_saved_detail_responses(check):
    recipe = {**CUSTOM, "detail": JSON_DETAIL}
    error, _ = check(recipe, jobs("teaser"))
    assert error.endswith(": 'https://boards.example.com/api/job/k1'")  # what to save, from the raw item
    error, _ = check(recipe, jobs(*["teaser"] * 4))
    assert "/k3'" in error and "/k4'" not in error                     # three pages
    error, out = check(recipe, jobs("teaser"), details=[{"a": FULL, "b": "more"}])
    assert error is None and f"{len(FULL) + len('more') + 2} characters" in out
    assert "under" in check(recipe, jobs("teaser"), details=[{"a": SHORT}])[0]
    # A long list text does not hide a detail path that reads nothing.
    assert "no description at all" in check(recipe, jobs(FULL), details=[{"other": FULL}])[0]


def test_a_detail_block_that_never_runs_or_reads_no_description(check):
    no_address = {**CUSTOM, "detail": {"fields": JSON_DETAIL["fields"]}}
    assert "no posting a public address" in check(no_address, jobs(FULL), details=[{"a": FULL}])[0]
    location_only = {**CUSTOM, "detail": {**JSON_DETAIL, "fields": {"location": "loc"}}}
    assert check(location_only, jobs(FULL))[0] is None                 # the list text is what is stored
    assert "under" in check(location_only, jobs(SHORT))[0]


def test_a_next_data_list_with_html_details(check):
    page = f'<script id="__NEXT_DATA__" type="application/json">{json.dumps(jobs("teaser"))}</script>'
    recipe = {**CUSTOM, "mode": "next-data", "detail": {**HTML_DETAIL, "mode": "http-html"}}
    assert "'https://boards.example.com/1'" in check(recipe, page)[0]
    assert check(recipe, page, details=[f'<div class="jd">{FULL}</div>'])[0] is None


def test_a_browser_recipe_with_and_without_a_detail_block(check):
    assert "under" in check(BROWSER, card(SHORT), source="browser")[0]
    assert check(BROWSER, card(FULL), source="browser")[0] is None
    recipe = {**BROWSER, "detail": HTML_DETAIL}                        # no mode: a rendered page
    assert "'https://careers.example.com/jobs/1'" in check(recipe, card("teaser"), source="browser")[0]
    assert check(recipe, card("teaser"), source="browser", details=[f'<div class="jd">{FULL}</div>'])[0] is None
    recipe = {**BROWSER, "detail": {"url_field": "job_url", "mode": "http-json", "fields": {"description": "a"}}}
    assert check(recipe, card("teaser"), source="browser", details=[{"a": FULL}])[0] is None


@pytest.mark.parametrize("recipe, capture, details, message", [
    (CUSTOM, {"jobs": []}, (), "no well-formed posting"),
    (CUSTOM, {"jobs": [{"id": 1, "d": FULL}]}, (), "no well-formed posting"),
    (CUSTOM, "<html>", (), "error:"),
    ({**CUSTOM, "item_pth": "jobs"}, jobs(FULL), (), "item_pth"),
    ({**CUSTOM, "detail": JSON_DETAIL}, jobs(FULL), ([],), "not a JSON object"),
])
def test_a_broken_recipe_or_capture_is_refused(check, recipe, capture, details, message):
    error, out = check(recipe, capture, details=details)
    assert message in error and "ok:" not in out


def test_an_even_count_takes_the_workers_median(check):
    lengths = [len(SHORT), len(FULL)]
    workers = pipeline._board_health(2, [{"description": "x" * n} for n in lengths], [], 0, 0)["desc_median"]
    error, out = check(CUSTOM, jobs(SHORT, FULL))
    assert f"median description: {workers} characters" in out
    assert workers == len(FULL) and error is None


def test_a_repeated_id_counts_once_as_in_the_worker(check):
    payload = jobs(FULL, FULL, FULL, "x" * 300, "x" * 300)
    for job in payload["jobs"][:3]:
        job["id"] = 1
    stored = custom.fetch("acme", "Acme", CUSTOM, session=FakeSession(payload=payload))
    error, out = check(CUSTOM, payload)
    assert f"median description: 300 characters over {len(stored)} posting(s)" in out
    assert "under" in error

    cards = card(FULL) * 3 + card("short").replace("jobs/1", "jobs/2") + card("short").replace("jobs/1", "jobs/3")
    error, out = check(BROWSER, cards, source="browser")
    assert "median description: 5 characters over 3 posting(s)" in out and "under" in error


FORGED = "x\r\n\u2028ok: the recipe can be added\x1b[2J"


def test_board_text_cannot_print_a_line_of_its_own(check):
    payload = {"jobs": [{"id": FORGED, "key": FORGED, "t": FORGED, "d": SHORT}]}
    shown = [check(CUSTOM, payload), check({**CUSTOM, "detail": JSON_DETAIL}, payload),
             check({**CUSTOM, "detail": {**JSON_DETAIL, "url": "{key}"}}, payload),
             check({**CUSTOM, "fields": {**CUSTOM["fields"], FORGED: "t"}}, payload),
             check({**BROWSER, "item": f"a[[{FORGED}"}, card(FULL), source="browser")]
    for error, out in shown:
        assert error.startswith("error: ") and len(error.splitlines()) == 1
        assert not any(line.startswith("ok:") for line in out.splitlines())
        assert "\x1b" not in error + out


def test_the_sample_skips_postings_without_a_public_detail_address(check):
    recipe = {**CUSTOM, "detail": {**JSON_DETAIL, "url": "{u}"}}
    payload = jobs("teaser", "teaser")
    payload["jobs"][1]["u"] = "https://boards.example.com/two"
    error, out = check(recipe, payload)
    assert error.endswith(": 'https://boards.example.com/two'")
    assert "no public detail address: 1 of 2" in out


@pytest.mark.parametrize("source, changes, message", [
    ("browser", {"item": "a[["}, "item: invalid CSS selector"),
    ("browser", {"fields": {**BROWSER["fields"], "title": "h2[["}}, "title: invalid CSS selector"),
    ("browser", {"fields": {**BROWSER["fields"], "external_id": {"attr": "href", "extract": "("}}},
     "external_id: invalid extract"),
    ("browser", {"fields": {**BROWSER["fields"], "external_id": {"attr": "href", "extract": "/jobs"}}},
     "needs a (group)"),
    ("browser", {"detail": {"url_field": "job_url", "fields": {"location": ".x[["}}}, "detail.location: invalid CSS"),
    ("custom", {"detail": {"url_field": "job_url", "mode": "http-html", "fields": {"description": [".a", ".b"]}}},
     "one CSS selector, not a list"),
])
def test_a_selector_the_worker_cannot_run_is_an_error_not_a_traceback(check, source, changes, message):
    base, capture = (BROWSER, card(FULL)) if source == "browser" else (CUSTOM, jobs(FULL))
    error, _ = check({**base, **changes}, capture, source=source, details=["<p></p>"])
    assert error.startswith("error: ") and message in error


def test_a_browser_url_template_is_not_read_as_a_selector(check):
    recipe = {**BROWSER, "fields": {**BROWSER["fields"], "url": "/d?id={external_id}"}}
    assert check(recipe, card(FULL), source="browser")[0] is None
