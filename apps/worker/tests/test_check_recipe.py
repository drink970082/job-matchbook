"""onboard-board's recipe check refuses a board that would store teasers (#416).

Loads the real script, like test_add_watched.py, and runs it on invented saved responses.
"""
from __future__ import annotations

import importlib.util
import json
import random
import shlex
from pathlib import Path

import pytest

from ats_worker import db, pipeline
from ats_worker.fetch import browser, custom
from tests._helpers import FakeResponse, FakeSession
from tests.test_browser import _FakePage, _install_fake_playwright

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


def test_complete_list_needs_a_total_the_saved_page_does_not_contradict(check):
    board = {**jobs(FULL, FULL), "total": 2}
    def run(total_path, page, capture=board):
        recipe = {**CUSTOM, "complete_list": True, "page": {"type": page}}
        return check(recipe if total_path is None else {**recipe, "total_path": total_path}, capture)[0]
    assert run("total", "none") is None
    assert run("total", "offset", {**board, "total": 90}) is None        # the next pages hold the rest
    assert "count of one page" in run("total", "offset")                 # 2 held, 2 stated, no size known
    paged = {**CUSTOM, "complete_list": True, "total_path": "total"}
    assert "count of one page" in check({**paged, "page": {"type": "page", "size": 2}}, board)[0]
    assert "count of one page" in check({**paged, "page": {"type": "page", "size": 50}}, board)[0]   # capped below it
    assert "whole number" in run(None, "none")
    assert "whole number" in run("nowhere", "none")
    assert "states 90 postings and holds 2" in run("total", "none", {**board, "total": 90})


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
    assert error.endswith(": https://boards.example.com/api/job/k1")   # what to save, from the raw item
    error, _ = check(recipe, jobs(*["teaser"] * 4))
    assert error.endswith("/k1 https://boards.example.com/api/job/k2 https://boards.example.com/api/job/k3")                     # three pages
    error, out = check(recipe, jobs("teaser"), details=[{"a": FULL, "b": "more"}])
    assert error is None and f"{len(FULL) + len('more') + 2} characters" in out
    assert "under" in check(recipe, jobs("teaser"), details=[{"a": SHORT}])[0]
    # An empty page changes nothing, so the list's text is what is stored.
    assert "under" in check(recipe, jobs("teaser"), details=[{"other": FULL}])[0]
    assert check(recipe, jobs(FULL), details=[{"other": FULL}])[0] is None
    assert "no description at all" in check(recipe, jobs(""), details=[{"other": FULL}])[0]
    assert "2 --detail file(s) for 1" in check(recipe, jobs("teaser"), details=[{"a": FULL}] * 2)[0]


def test_a_detail_block_that_never_runs_or_reads_no_description(check):
    no_address = {**CUSTOM, "detail": {"fields": JSON_DETAIL["fields"]}}
    assert check(no_address, jobs(FULL))[0] is None                     # no page is ever read
    error, out = check(no_address, jobs("teaser"))
    assert "under" in error and "0 measured on saved detail pages, 0 estimated from them, 1 from the list" in out
    assert "1 --detail file(s) for 0" in check(no_address, jobs(FULL), details=[{"a": FULL}])[0]
    location_only = {**CUSTOM, "detail": {**JSON_DETAIL, "fields": {"location": "loc"}}}
    assert check(location_only, jobs(FULL))[0] is None                 # the list text is what is stored
    assert "under" in check(location_only, jobs(SHORT))[0]


def test_a_next_data_list_with_html_details(check):
    page = f'<script id="__NEXT_DATA__" type="application/json">{json.dumps(jobs("teaser"))}</script>'
    recipe = {**CUSTOM, "mode": "next-data", "detail": {**HTML_DETAIL, "mode": "http-html"}}
    assert check(recipe, page)[0].endswith(": https://boards.example.com/1")
    assert check(recipe, page, details=[f'<div class="jd">{FULL}</div>'])[0] is None


def test_a_browser_recipe_with_and_without_a_detail_block(check):
    assert "under" in check(BROWSER, card(SHORT), source="browser")[0]
    assert check(BROWSER, card(FULL), source="browser")[0] is None
    recipe = {**BROWSER, "detail": HTML_DETAIL}                        # no mode: a rendered page
    assert check(recipe, card("teaser"), source="browser")[0].endswith(": https://careers.example.com/jobs/1")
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


def test_postings_without_a_public_address_keep_the_lists_text_in_every_figure(check):
    recipe = {**CUSTOM, "detail": {**JSON_DETAIL, "url": "{u}"}}
    payload = jobs(*["teaser"] * 9, "")
    payload["jobs"][4]["u"] = "https://boards.example.com/five"
    payload["jobs"][5]["u"] = "http://127.0.0.1/six"
    assert check(recipe, payload)[0].endswith(": https://boards.example.com/five")
    error, out = check(recipe, payload, details=[{"a": FULL}])
    assert "under" in error and "1 of 10 empty" in error
    assert "1 measured on saved detail pages, 0 estimated from them, 9 from the list alone" in out
    assert "median description: 6 characters over 10 posting(s), 1 of 10 empty" in out
    error, out = check(recipe, payload, "--accept-short", details=[{"a": FULL}])
    assert error is None and "median 6, 1 of 10 empty" in out.splitlines()[-1]


def test_unsampled_postings_take_the_median_saved_page(check):
    recipe = {**CUSTOM, "detail": JSON_DETAIL}
    pages = [{"a": FULL}, {"a": "x" * 2000}, {"a": "x" * 300}]
    error, out = check(recipe, jobs(*["teaser"] * 10), details=pages)
    assert error is None and f"median description: {len(FULL)} characters over 10" in out
    assert "3 measured on saved detail pages, 7 estimated from them, 0 from the list alone" in out


def test_detail_addresses_are_safe_to_paste_into_a_shell(check):
    recipe = {**CUSTOM, "detail": {**JSON_DETAIL, "url": "https://boards.example.com/{key}"}}
    keys = ["it's?a=1&b=$(id)", "two words\nok: x", "\u2028`id`;é"]
    payload = jobs(*["teaser"] * 3)
    for job, key in zip(payload["jobs"], keys):
        job["key"] = key
    error, _ = check(recipe, payload)
    assert len(error.splitlines()) == 1 and error.isascii()
    addresses = shlex.split(error.split("in this order: ")[1])
    assert addresses == ["https://boards.example.com/it's?a=1&b=$(id)", "https://boards.example.com/two%20words%0Aok:%20x",
                         "https://boards.example.com/%E2%80%A8%60id%60;%C3%A9"]
    assert error.endswith(" ".join(map(shlex.quote, addresses)))


def test_the_first_of_a_repeated_id_is_kept(check):
    payload = jobs(FULL, "short")
    payload["jobs"][1].update(id=1, t="Second")
    error, out = check(CUSTOM, payload)
    assert error is None and "title='Engineer'" in out


def test_a_posting_with_no_job_url_counts_but_is_not_well_formed(check):
    recipe = {**CUSTOM, "fields": {**CUSTOM["fields"], "url": "u"}}
    payload = jobs(FULL, SHORT, SHORT)
    payload["jobs"][0]["u"] = "https://boards.example.com/1"
    error, out = check(recipe, payload)                                # the worker stores all three
    assert "well-formed: 1 of 3" in out and f"median description: {len(SHORT)} characters over 3" in out
    assert "under" in error
    payload["jobs"][0]["u"] = " "
    assert "no well-formed posting" in check(recipe, payload)[0]


def test_whitespace_is_empty(check):
    recipe = {**CUSTOM, "detail": JSON_DETAIL}
    assert "no description at all" in check(recipe, jobs("teaser"), details=[{"a": " \n "}])[0]
    payload = jobs(FULL, FULL, FULL)
    payload["jobs"][0]["id"] = " "                                     # an id the worker keeps, then drops
    payload["jobs"][1]["t"] = " "
    error, out = check(CUSTOM, payload)
    assert "2 of 3 empty" in error and "well-formed: 1 of 3" in out


def generated_board(rng):
    """(list payload, {address: detail page}): ids repeat, and any part can be missing."""
    texts = ["", " ", "teaser", "x" * 300, SHORT, FULL, "<p>" + "y" * 1600 + "</p>"]
    items, pages = [], {}
    same_page = rng.choice([None, {"a": rng.choice(texts)}])
    for _ in range(rng.randint(1, 12)):
        item = {"id": rng.choice(["", " ", *range(1, 15)]), "t": rng.choice(["Engineer"] * 6 + ["", " "]),
                "j": rng.choice(["https://boards.example.com/j", "", None]), "d": rng.choice([*texts, None]),
                "u": rng.choice([None, "", "http://10.0.0.1/x", "https://*.example.com/x", "/relative"]
                                + [f"https://boards.example.com/p{n}" for n in range(12)])}
        items.append(item)
        if str(item["u"]).startswith("https://boards"):
            pages.setdefault(item["u"], same_page or rng.choice(
                [{}, {"a": rng.choice(texts)}, {"a": rng.choice(texts), "b": "more", "title": rng.choice(["New", ""])}]))
    return {"jobs": items}, pages, same_page is not None


class BoardSession:
    def __init__(self, payload, pages):
        self.answers = {CUSTOM["url"]: payload, **pages}

    def get(self, url, **_kwargs):
        return FakeResponse(self.answers[url])  # KeyError: an address that cannot be requested


def test_the_estimate_is_what_the_worker_stores_on_generated_boards(check):
    """Every page saved: equal to custom.fetch. Every page alike: also with a smaller sample."""
    rng = random.Random(416)
    recipe = {**CUSTOM, "fields": {**CUSTOM["fields"], "url": "j"},
              "detail": {"url": "{u}", "fields": {**JSON_DETAIL["fields"], "job_title": "title"}}}
    compared = 0
    for _ in range(600):
        payload, pages, alike = generated_board(rng)
        fetched = custom.fetch("acme", "Acme", recipe, session=BoardSession(payload, pages))
        text = json.dumps(payload)
        addresses = check_recipe.estimate("custom", recipe, text, "Acme", []).addresses
        for size in {len(addresses), *([1, 3] if alike else [])}:
            if not 0 < size <= len(addresses):
                continue
            saved = [pages[a] for a in addresses[:size]]
            est = check_recipe.estimate("custom", recipe, text, "Acme", [json.dumps(p) for p in saved])
            assert est.postings == fetched
            compared += 1

            error, out = check(recipe, payload, "--accept-short", details=saved)
            stored = [p for p in fetched if pipeline._valid_posting(p)]
            dropped = [{"description": ""}] * (len(fetched) - len(stored))
            median = pipeline._board_health(0, stored + dropped, [], 0, 0)["desc_median"]
            if any(p["job_url"] and p["external_id"].strip() and p["job_title"].strip() for p in fetched):
                assert (f"median description: {median} characters over {len(fetched)} posting(s), "
                        f"{len(dropped)} of {len(fetched)} empty") in out
                assert (error is None) == bool(stored)
            else:
                assert "no well-formed posting" in error
    assert compared > 400


def test_the_browser_estimate_is_what_the_worker_stores(monkeypatch):
    rng = random.Random(405)
    recipe = {**BROWSER, "detail": HTML_DETAIL}
    for _ in range(60):
        texts = ["", "teaser", SHORT, FULL]
        html = "".join(card(rng.choice(texts)).replace("jobs/1", f"jobs/{rng.randint(1, 8)}") for _ in range(8))
        pages = {f"https://careers.example.com/jobs/{n}": f'<div class="jd">{rng.choice(texts)}</div>' for n in range(1, 9)}
        _install_fake_playwright(monkeypatch, _FakePage({recipe["url"]: html, **pages}))
        fetched = browser.fetch("acme", "Acme", recipe)
        addresses = check_recipe.estimate("browser", recipe, html, "Acme", []).addresses
        est = check_recipe.estimate("browser", recipe, html, "Acme", [pages[a] for a in addresses])
        assert est.postings == fetched


@pytest.mark.parametrize("source, changes, message", [
    ("browser", {"item": "a[["}, "item: invalid CSS selector"),
    ("browser", {"fields": {**BROWSER["fields"], "title": "h2[["}}, "title: invalid CSS selector"),
    ("browser", {"fields": {**BROWSER["fields"], "external_id": {"attr": "href", "extract": "("}}},
     "external_id: invalid extract"),
    ("browser", {"fields": {**BROWSER["fields"], "external_id": {"attr": "href", "extract": "/jobs"}}},
     "needs a (group)"),
    ("browser", {"fields": {**BROWSER["fields"], "title": {"attr": "class", "extract": "(j)"}}}, "title: attr 'class'"),
    ("browser", {"fields": {**BROWSER["fields"], "url": {"attr": "class"}}}, "url: attr 'class'"),
    ("browser", {"fields": {**BROWSER["fields"], "location": {"attr": "rel"}}}, "location: the recipe reads a list"),
    ("browser", {"fields": {**BROWSER["fields"], "url": {"attr": "rel"}}}, "TypeError"),
    ("custom", {"url": "http://127.0.0.1/jobs"}, "not a public"),
    ("browser", {"detail": {"url_field": "job_url", "fields": {"location": ".x[["}}}, "detail.location: invalid CSS"),
    ("custom", {"detail": {"url_field": "job_url", "mode": "http-html", "fields": {"description": [".a", ".b"]}}},
     "one CSS selector, not a list"),
])
def test_a_selector_the_worker_cannot_run_is_an_error_not_a_traceback(check, source, changes, message):
    base, capture = (BROWSER, card(FULL)) if source == "browser" else (CUSTOM, jobs(FULL))
    capture = capture.replace("<a ", '<a rel="x y" ') if source == "browser" else capture
    error, _ = check({**base, **changes}, capture, source=source, details=["<p></p>"] if "detail" in changes else ())
    assert error.startswith("error: ") and message in error


def test_a_browser_url_template_is_not_read_as_a_selector(check):
    recipe = {**BROWSER, "fields": {**BROWSER["fields"], "url": "/d?id={external_id}"}}
    assert check(recipe, card(FULL), source="browser")[0] is None


def test_very_deep_json_is_an_error_not_a_traceback(check):
    deep = "[" * 200_000 + "]" * 200_000
    assert check(CUSTOM, deep)[0].startswith("error: ")
    assert check(deep, jobs(FULL))[0].startswith("error: ")
    assert check({**CUSTOM, "detail": JSON_DETAIL}, jobs(FULL), details=[deep])[0].startswith("error: ")
