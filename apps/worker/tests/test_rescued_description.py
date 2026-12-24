"""A rescued posting with no description is fetched (#441): the stub gate cut it from its
board's list, so its detail was never asked for. Whole board fetches, through the real
adapters of the four sources that store such a cut."""
from __future__ import annotations

import functools
import json
import re
from pathlib import Path

import pytest
import requests

from ats_worker import db, fetch, pipeline
from ats_worker.fetch import _detail
from tests._helpers import FakeResponse, all_postings, bootstrap_db, insert_boards
from tests._walls import challenge
from tests.test_browser import _FakePage, _install_fake_playwright
from tests.test_capabilities import ONE_POSTING

T1, RESCUED, T2, T3, T4 = (f"2026-06-0{d}T08:00:00.000Z" for d in range(1, 6))
NO_INTERNS = {"exclude_internships": True}      # cuts the one posting of each board
TEXT = "The full job description."
CHALLENGE = "<html><title>Just a moment...</title><script>window._cf_chl_opt={}</script></html>"
SOURCES = sorted(fetch.REPORTS_TEXTLESS_SOURCES)


def test_the_sources_are_the_ones_that_store_a_cut_with_no_description():
    assert SOURCES == sorted(s for s in fetch.STUB_GATE_SOURCES
                             if "discard" in fetch.ADAPTERS[s].CAPABILITIES.stub_gate.honours)


def _answer(source, text):
    """The detail response of `source` that carries `text`."""
    return {"phenom": lambda: FakeResponse({"status": 200, "data": {"jobDescription": text}}),
            "icims": lambda: FakeResponse(text=f'<div class="iCIMS_JobContent">{text}</div>'),
            "custom": lambda: FakeResponse({"d": text}),
            "browser": lambda: FakeResponse(text=f"<p>{text}</p>")}[source]()


def _failed(status):
    response = FakeResponse(status_code=status)
    response._raise_exc = requests.HTTPError(str(status), response=response)
    return response


class _Session:
    """The board's list, and `detail()` for each detail call, which it counts."""

    def __init__(self, listing):
        self.listing, self.detail, self.details = listing, None, 0

    def get(self, url, params=None, **kw):
        if not url.endswith(("/search", "/list")):
            self.details += 1
            return self.detail()
        params = params or {}
        if params.get("pr"):                     # icims asks until a page is empty
            return FakeResponse(text="")
        return FakeResponse(self.listing, text=str(self.listing))


def _found(now):
    return {"source_last_check_attempted_at": now, "source_last_checked_at": now,
            "source_last_check_outcome": "found", "source_last_check_error_category": None}


class Board:
    def __init__(self, tmp_path, source, monkeypatch):
        slug, recipe, listing = ONE_POSTING[source]
        listing = (listing.replace("Engineer", "Engineer Intern") if isinstance(listing, str)
                   else json.loads(json.dumps(listing).replace("Engineer", "Engineer Intern")))
        _install_fake_playwright(monkeypatch, _FakePage({"https://jobs.example.com/list": str(listing)}))
        self.conn = db.connect(bootstrap_db(tmp_path / "a.db"))
        self.source, self.session = source, _Session(listing)
        self.company = {"source": source, "slug": slug, "name": "Acme", "recipe": recipe}

    def run(self, now, detail=None, candidate=NO_INTERNS, **scope) -> tuple[int, dict]:
        """One fetch of the board: the detail calls it made, and its tally."""
        def never():
            raise AssertionError("a detail call")
        self.session.detail, self.session.details = detail or never, 0
        counts: dict = {}
        pipeline.run_fetch(self.conn, [self.company], scope.pop("title_filter", None), now=now, counts=counts,
                           candidate=candidate, profile_version=1, **scope,
                           fetch_fn=functools.partial(fetch.fetch_company, session=self.session))
        assert counts["boards_failed"] == 0
        assert counts["listed"] == sum(counts[k] for k in (
            "dropped_title", "dropped_age", "bodyless", "detail_failed", "inactive",
            "already_stored", "inserted"))
        return self.session.details, counts

    def override(self, decision, at=RESCUED):
        self.conn.execute("INSERT OR REPLACE INTO overrides (job_posting_id, decision, actor, created_at) "
                          "VALUES (1, ?, 'web', ?)", (decision, at))
        self.conn.commit()

    def row(self):
        [row] = all_postings(self.conn)
        return dict(row)

    def verdicts(self):
        return [tuple(r) for r in self.conn.execute("SELECT * FROM requirements_verdicts")]


@pytest.fixture(params=SOURCES)
def board(request, tmp_path, monkeypatch):
    b = Board(tmp_path, request.param, monkeypatch)
    assert b.run(T1)[0] == 0                     # cut from the list: no detail call
    assert (b.row()["verdict"], b.row()["description"]) == ("cut", "")
    return b


def test_a_rescued_posting_gets_its_description_on_the_next_fetch_and_nothing_else_changes(board):
    board.override("kept")
    before, verdicts = board.row(), board.verdicts()
    calls, counts = board.run(T2, lambda: _answer(board.source, TEXT))
    assert (calls, counts["already_stored"], counts["inserted"]) == (1, 1, 0)
    assert board.row() == {**before, "description": TEXT, "source_last_seen_at": T2, **_found(T2)}
    assert board.verdicts() == verdicts
    assert board.run(T3)[0] == 0                 # it has one now: cut from the list again


@pytest.mark.parametrize("decision", [None, "cut"])
def test_a_cut_posting_that_is_not_rescued_costs_no_detail_call(board, decision):
    if decision:
        board.override(decision)
    assert board.run(T2)[0] == 0
    assert board.row()["description"] == ""


def test_a_rescue_outweighs_the_title_filter_and_counts_the_posting_once(board):
    board.override("kept")
    calls, counts = board.run(T2, lambda: _answer(board.source, TEXT), title_filter=["sales"])
    assert (calls, counts["listed"], counts["dropped_title"]) == (1, 1, 1)
    assert board.row()["description"] == TEXT


def test_a_stored_description_is_never_overwritten(board):
    board.override("kept")
    board.conn.execute("UPDATE job_postings SET description='stored before'")
    board.conn.commit()
    assert board.run(T2)[0] == 0
    # Nor when the detail is read anyway, as of any posting the gate passes.
    board.run(T3, lambda: _answer(board.source, TEXT), candidate=None)
    assert board.row()["description"] == "stored before"
    assert db.fill_description(board.conn, 1, TEXT, now=T3) is False
    assert board.row()["description"] == "stored before"


@pytest.mark.parametrize("answer", ["", 404, 410])
def test_a_detail_with_no_text_is_asked_for_once_per_rescue(board, answer):
    board.override("kept")
    detail = (lambda: _failed(answer)) if answer else (lambda: _answer(board.source, ""))
    before = board.row()
    assert board.run(T2, detail)[0] == 1
    assert board.row() == {**before, "source_last_seen_at": T2, "source_last_check_attempted_at": T2,
                           "source_last_check_outcome": "inconclusive",
                           "source_last_check_error_category": "incomplete_content"}
    assert board.run(T3)[0] == 0
    board.override("kept", at=T3)                # rescued again
    assert board.run(T4, lambda: _answer(board.source, TEXT))[0] == 1
    assert board.row()["description"] == TEXT


@pytest.mark.parametrize("detail", [lambda: _failed(403), lambda: _failed(429), lambda: _failed(500),
                                    lambda: 1 / 0])
def test_a_detail_call_that_failed_is_made_again_on_the_next_pass(board, detail):
    board.override("kept")
    before = board.row()
    assert board.run(T2, detail)[0] == 1
    assert board.row() == {**before, "source_last_seen_at": T2}
    assert board.run(T3, lambda: _answer(board.source, TEXT))[0] == 1
    assert board.row()["description"] == TEXT


WALLED = {"source_last_check_outcome": "inconclusive", "source_last_check_error_category": "bot_wall"}


def _health(conn, slug):
    return conn.execute("SELECT last_fetch_status FROM watchlist WHERE slug=?", (slug,)).fetchone()[0]


@pytest.mark.parametrize("status", [403, 429])
def test_a_bot_wall_is_named_and_the_next_pass_asks_again(board, status):
    insert_boards(board.conn, [board.company])
    board.override("kept")
    before = board.row()
    assert board.run(T2, lambda: challenge(status))[0] == 1
    assert board.row() == {**before, "source_last_seen_at": T2, **WALLED}
    assert _health(board.conn, board.company["slug"]) == "bot_wall"
    assert board.run(T3, lambda: _answer(board.source, TEXT))[0] == 1
    # The check of the pass that got the text takes the wall's place: nothing else would.
    assert board.row() == {**before, "source_last_seen_at": T3, "description": TEXT, **_found(T3)}


@pytest.mark.parametrize("source", ["browser", "icims"])
def test_a_challenge_served_as_a_200_is_no_answer_and_no_description(source, tmp_path, monkeypatch):
    b = Board(tmp_path, source, monkeypatch)
    b.run(T1)
    b.override("kept")
    before = b.row()
    # The sentence sits where the board's description would be read from.
    page = f'<div class="iCIMS_JobContent"><p>Enable JavaScript and cookies to continue</p></div>{CHALLENGE}'
    for now in (T2, T3):
        assert b.run(now, lambda: FakeResponse(text=page))[0] == 1
        assert b.row() == {**before, "source_last_seen_at": now}


SENTENCE = "Enable JavaScript and cookies to continue"


@pytest.mark.parametrize("page", [
    f"<div class='iCIMS_JobContent'>You will debug '{SENTENCE}' pages.</div>",
    f"<noscript>{SENTENCE}</noscript><div class='iCIMS_JobContent'>A real job.</div>",
    "<script>a.src='/cdn-cgi/challenge-platform/scripts/jsd/main.js'</script><div class='iCIMS_JobContent'>A real job.</div>",
    "<div class='iCIMS_JobContent'>You will set window._cf_chl_opt = {} by hand.</div>",
    '<script type="application/ld+json">{"description": "window._cf_chl_opt = {}"}</script>'
    "<div class='iCIMS_JobContent'>A real job.</div>",
])
def test_a_page_that_quotes_the_challenge_is_an_ordinary_page(page, tmp_path, monkeypatch):
    b = Board(tmp_path, "icims", monkeypatch)
    b.session.listing = "".join(
        f'<li class="iCIMS_JobCardItem"><div class="title"><a href="https://careers-acme.icims.com/jobs/{i}/x/job">'
        "Engineer</a></div></li>" for i in range(4))
    insert_boards(b.conn, [b.company])
    assert b.run(T1, lambda: FakeResponse(text=page))[0] == 4
    assert len(all_postings(b.conn)) == 4 and _health(b.conn, b.company["slug"]) == "ok"


LIST_URL, JOB = "https://jobs.example.com/list", "https://jobs.example.com/job/"


def _rendered(tmp_path, monkeypatch):
    """A browser board whose job pages are rendered too."""
    b = Board(tmp_path, "browser", monkeypatch)
    b.company["recipe"] = {**b.company["recipe"], "detail": {"url_field": "job_url", "fields": {"description": "p"}}}

    def serve(pages, **kw):
        _install_fake_playwright(monkeypatch, _FakePage({LIST_URL: str(b.session.listing), **pages}, **kw))
    return b, serve


def test_a_challenged_render_is_one_failure_and_the_board_goes_on(tmp_path, monkeypatch):
    b, serve = _rendered(tmp_path, monkeypatch)
    insert_boards(b.conn, [b.company])
    b.session.listing = "".join(f'<a href="/job/{i}">Engineer</a>' for i in (1, 2, 3))
    serve({JOB + "1": f"<p>{SENTENCE}</p>{CHALLENGE}", JOB + "2": "<p>Two</p>", JOB + "3": "<p>Three</p>"})
    b.run(T1, candidate=None)
    assert [r["description"] for r in all_postings(b.conn)] == ["Two", "Three"]
    assert _health(b.conn, b.company["slug"]) == "ok"


@pytest.mark.parametrize("pages, redirects", [
    ({JOB + "1": "<div id=root>Loading...</div>"}, {}),             # the wait for the text ran out
    ({JOB + "1": CHALLENGE}, {}),
    ({"http://127.0.0.1/": "<p>internal</p>"}, {JOB + "1": "http://127.0.0.1/"}),
])
def test_a_render_that_did_not_finish_is_no_answer(pages, redirects, tmp_path, monkeypatch):
    b, serve = _rendered(tmp_path, monkeypatch)
    b.run(T1)
    b.override("kept")
    before = b.row()
    serve(pages, final_url_map=redirects)
    b.run(T2)
    assert b.row() == {**before, "source_last_seen_at": T2}
    serve({JOB + "1": f"<p>{TEXT}</p>"})
    b.run(T3)
    assert b.row()["description"] == TEXT


def test_a_render_with_an_empty_description_is_an_answer(tmp_path, monkeypatch):
    b, serve = _rendered(tmp_path, monkeypatch)
    b.run(T1)
    b.override("kept")
    serve({JOB + "1": "<p></p>"})
    b.run(T2)
    assert b.row()["source_last_check_error_category"] == "incomplete_content"


@pytest.mark.parametrize("source", ["custom", "phenom"])
def test_rescued_postings_that_always_fail_keep_no_new_posting_out(source, tmp_path, monkeypatch):
    b = Board(tmp_path, source, monkeypatch)

    def listing(*rows):
        if source == "custom":
            b.session.listing = [{"id": i, "t": title} for i, title in rows]
        else:
            b.session.listing["data"] = {"count": len(rows), "positions": [{"id": i, "name": title} for i, title in rows]}
    interns = [(str(i), "Engineer Intern") for i in range(7)]
    listing(*interns)
    b.run(T1)
    b.conn.execute("INSERT INTO overrides (job_posting_id, decision, actor, created_at) "
                   "SELECT id, 'kept', 'web', ? FROM job_postings", (RESCUED,))
    b.conn.commit()
    listing(*interns, ("9", "Engineer"))
    asked, get = [], b.session.get

    def only_9_answers(url, params=None, **kw):
        if url.endswith(("/search", "/list")):
            return get(url, params, **kw)
        asked.append(str((params or {}).get("position_id") or url.rpartition("/")[2]))
        return _answer(source, TEXT) if asked[-1] == "9" else _failed(500)
    b.session.get = only_9_answers
    b.run(T2)
    assert {r["external_id"]: r["description"] for r in all_postings(b.conn)}["9"] == TEXT
    assert asked == ["9", "0", "1", "2"]         # then the breaker ends the rescued ones


def test_a_walled_host_gets_one_detail_call_in_a_pass_whatever_the_boards_and_postings(tmp_path, monkeypatch):
    b = Board(tmp_path, "custom", monkeypatch)
    other = {**b.company, "slug": "acme-interns"}
    b.session.listing = [{"id": str(i), "t": "Engineer Intern"} for i in range(3)]
    b.run(T1)
    b.session.listing = [{"id": str(i), "t": "Engineer Intern"} for i in range(3, 6)]
    first, b.company = b.company, other
    b.run(T1)
    b.conn.execute("INSERT INTO overrides (job_posting_id, decision, actor, created_at) "
                   "SELECT id, 'kept', 'web', ? FROM job_postings", (RESCUED,))
    b.conn.commit()
    b.session.listing = [{"id": str(i), "t": "Engineer Intern"} for i in range(6)]
    fetch_fn = functools.partial(fetch.fetch_company, session=b.session)

    def one_pass(now, detail):
        b.session.detail, b.session.details = detail, 0
        pipeline.run_fetch(b.conn, [first, other], None, now=now, candidate=NO_INTERNS,
                           profile_version=1, fetch_fn=fetch_fn)
        return b.session.details

    assert one_pass(T2, challenge) == 1
    assert {r["source_last_check_error_category"] for r in all_postings(b.conn)} == {"bot_wall"}
    # The re-check is the pass's last stage: it ends the memory, as the next pass's fetch does.
    pipeline.run_expire(b.conn, now=T2, detail_fetch_fn=None)
    doc = _detail.http_doc(b.session, timeout=5)
    b.session.detail = lambda: _answer("custom", TEXT)
    assert doc("https://jobs.example.com/job/1") == {"d": TEXT}
    assert one_pass(T3, lambda: _answer("custom", TEXT)) == 6
    assert {r["description"] for r in all_postings(b.conn)} == {TEXT}


def test_the_wall_is_recorded_only_on_postings_the_board_listed(tmp_path, monkeypatch):
    b = Board(tmp_path, "custom", monkeypatch)
    b.session.listing = [{"id": str(i), "t": "Engineer Intern"} for i in range(2)]
    b.run(T1)
    b.conn.execute("INSERT INTO overrides (job_posting_id, decision, actor, created_at) "
                   "SELECT id, 'kept', 'web', ? FROM job_postings", (RESCUED,))
    b.conn.commit()
    b.session.listing = b.session.listing[:1]
    b.run(T2, challenge)
    assert [r["source_last_check_outcome"] for r in all_postings(b.conn)] == ["inconclusive", "not_checked"]


def test_a_rescued_posting_after_the_breaker_is_left_for_the_next_pass(tmp_path, monkeypatch):
    b = Board(tmp_path, "custom", monkeypatch)
    b.session.listing = [{"id": str(i), "t": "Engineer Intern"} for i in range(5)]
    b.run(T1)
    b.conn.execute("INSERT INTO overrides (job_posting_id, decision, actor, created_at) "
                   "SELECT id, 'kept', 'web', ? FROM job_postings", (RESCUED,))
    b.conn.commit()
    assert b.run(T2, lambda: _failed(500))[0] == 3
    assert b.run(T3, lambda: _answer("custom", TEXT))[0] == 5
    assert {r["description"] for r in all_postings(b.conn)} == {TEXT}


def test_a_posting_listed_twice_costs_one_detail_call(tmp_path, monkeypatch):
    b = Board(tmp_path, "phenom", monkeypatch)
    b.session.listing["data"]["count"] = 2
    b.session.listing["data"]["positions"] *= 2
    b.run(T1)
    b.override("kept")
    assert b.run(T2, lambda: _answer("phenom", TEXT))[0] == 1
    assert b.row()["description"] == TEXT


def test_a_rescued_posting_no_longer_listed_stays_without_a_description(tmp_path, monkeypatch):
    b = Board(tmp_path, "custom", monkeypatch)
    b.run(T1)
    b.override("kept")
    b.session.listing = []
    assert b.run(T2)[0] == 0
    assert b.row()["description"] == ""


def test_overrides_is_read_in_five_places_and_only_in_db():
    """No stage decides a verdict from `overrides`. `_OVERRIDDEN` is the waiting count's and the
    recheck's condition, and keeps a posting the human decided out of `undecided_postings`; the other reads are rescued_without_description and `_DECIDED`, which
    postings a closure is worth a request for."""
    package = Path(db.__file__).parent
    reads = {str(f.relative_to(package)): n for f in package.rglob("*.py")
             if (n := len(re.findall(r"(?:FROM|JOIN) overrides", f.read_text(encoding="utf8"))))}
    assert reads == {"db.py": 3}
    assert len(re.findall(r"\b_OVERRIDDEN\b", (package / "db.py").read_text(encoding="utf8"))) == 4
