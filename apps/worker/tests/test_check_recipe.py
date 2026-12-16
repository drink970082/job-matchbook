"""onboard-board's recipe check refuses a board that would store teasers (#416).

Loads the real script, like test_add_watched.py, and runs it on invented saved responses.
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

from ats_worker import db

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
    assert "no description at all" in check(CUSTOM, jobs("", ""), "--accept-short")[0]


def test_a_path_that_misses_most_postings_counts_as_short(check):
    assert "under" in check(CUSTOM, jobs(FULL, "", ""))[0]


def test_a_detail_block_is_measured_on_the_saved_detail_responses(check):
    recipe = {**CUSTOM, "detail": JSON_DETAIL}
    error, _ = check(recipe, jobs("teaser"))
    assert "save https://boards.example.com/api/job/k1 " in error      # what to save, from the raw item
    error, out = check(recipe, jobs("teaser"), details=[{"a": FULL, "b": "more"}])
    assert error is None and f"{len(FULL) + len('more') + 2} characters" in out
    assert "under" in check(recipe, jobs("teaser"), details=[{"a": SHORT}])[0]
    # A long list text does not hide a detail path that reads nothing.
    assert "no description at all" in check(recipe, jobs(FULL), details=[{"other": FULL}])[0]


def test_a_detail_block_that_never_runs_or_reads_no_description(check):
    no_address = {**CUSTOM, "detail": {"fields": JSON_DETAIL["fields"]}}
    assert "no public address" in check(no_address, jobs(FULL), details=[{"a": FULL}])[0]
    location_only = {**CUSTOM, "detail": {**JSON_DETAIL, "fields": {"location": "loc"}}}
    assert check(location_only, jobs(FULL))[0] is None                 # the list text is what is stored
    assert "under" in check(location_only, jobs(SHORT))[0]


def test_a_next_data_list_with_html_details(check):
    page = f'<script id="__NEXT_DATA__" type="application/json">{json.dumps(jobs("teaser"))}</script>'
    recipe = {**CUSTOM, "mode": "next-data", "detail": {**HTML_DETAIL, "mode": "http-html"}}
    assert "save https://boards.example.com/1 " in check(recipe, page)[0]
    assert check(recipe, page, details=[f'<div class="jd">{FULL}</div>'])[0] is None


def test_a_browser_recipe_with_and_without_a_detail_block(check):
    assert "under" in check(BROWSER, card(SHORT), source="browser")[0]
    assert check(BROWSER, card(FULL), source="browser")[0] is None
    recipe = {**BROWSER, "detail": HTML_DETAIL}                        # no mode: a rendered page
    assert "save https://careers.example.com/jobs/1 " in check(recipe, card("teaser"), source="browser")[0]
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
