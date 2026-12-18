"""The worker's side of the web's board check (#231, #257, #415): the web inserts a
`board_checks` row, the daemon's poll reads the board's list once and answers."""

from __future__ import annotations

import sqlite3
import time

import pytest
import requests

from ats_worker import db, polls
from tests._helpers import bootstrap_db

fmt = lambda t: time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(t))  # noqa: E731


def _request(path, requested_at, source="greenhouse", slug="acme", name="Acme"):
    with sqlite3.connect(path) as conn:
        conn.execute("INSERT INTO board_checks(source,slug,name,requested_at) VALUES(?,?,?,?)",
                     (source, slug, name, requested_at))


def _rows(path):
    with sqlite3.connect(path) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute("SELECT * FROM board_checks ORDER BY id")]


def _raises(status):
    def fetch(*_a):
        err = requests.HTTPError(str(status))
        err.response = type("R", (), {"status_code": status})()
        raise err
    return fetch


@pytest.mark.parametrize("fetch, reason", [
    (lambda *_a: True, None),
    (_raises(404), "board not found (HTTP 404): check the slug, or the company moved ATS"),
    (lambda *_a: False, "board lists no postings: check the slug, or the company moved ATS"),
    (_raises(503), "could not verify the board (http_5xx); try again later"),
], ids=["listed", "404", "empty", "5xx"])
def test_a_recent_request_is_answered_with_the_verify_board_reason(tmp_path, fetch, reason):
    path = bootstrap_db(tmp_path / "a.db")
    now = time.time()
    _request(path, fmt(now - 5))
    seen = []

    def has_listings(*a):
        seen.append(a)
        return fetch(*a)

    assert polls.answer_board_checks(path, has_listings=has_listings, now=now) == 1
    [row] = _rows(path)
    assert seen == [("greenhouse", "acme", "Acme")]
    assert row["claimed_at"] and row["finished_at"] and row["reason"] == reason
    # Answered once: the next poll has nothing to do.
    assert polls.answer_board_checks(path, has_listings=has_listings, now=now) == 0
    assert len(seen) == 1


def test_a_request_nobody_waits_for_is_left_and_a_day_old_one_deleted(tmp_path):
    path = bootstrap_db(tmp_path / "a.db")
    now = time.time()
    _request(path, fmt(now - 2 * 86400), slug="old")
    _request(path, fmt(now - polls.BOARD_CHECK_WINDOW_S - 5), slug="late")
    calls = []
    assert polls.answer_board_checks(path, has_listings=lambda *a: calls.append(a), now=now) == 0
    assert calls == []
    assert [(r["slug"], r["finished_at"]) for r in _rows(path)] == [("late", None)]


def test_an_answer_that_cannot_be_written_is_not_fetched_again(tmp_path, monkeypatch):
    path = bootstrap_db(tmp_path / "a.db")
    now = time.time()
    _request(path, fmt(now - 5))
    calls = []

    def locked(*_a, **_k):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(db, "finish_board_check", locked)
    with pytest.raises(sqlite3.OperationalError):
        polls.answer_board_checks(path, has_listings=lambda *a: calls.append(a) or True, now=now)
    assert polls.answer_board_checks(path, has_listings=lambda *a: calls.append(a) or True, now=now) == 0
    [row] = _rows(path)
    assert len(calls) == 1 and row["claimed_at"] and row["finished_at"] is None


def test_a_check_another_worker_claimed_is_not_fetched_twice(tmp_path, monkeypatch):
    path = bootstrap_db(tmp_path / "a.db")
    _request(path, fmt(time.time() - 5))
    pending = db.pending_board_checks

    def raced(conn, **kw):
        rows = pending(conn, **kw)
        conn.execute("UPDATE board_checks SET claimed_at='other'")  # the other worker won
        conn.commit()
        return rows

    monkeypatch.setattr(db, "pending_board_checks", raced)
    calls = []
    assert polls.answer_board_checks(path, has_listings=lambda *a: calls.append(a)) == 0
    assert calls == [] and _rows(path)[0]["finished_at"] is None


def test_a_recipe_board_is_refused_without_a_fetch(tmp_path):
    path = bootstrap_db(tmp_path / "a.db")
    _request(path, fmt(time.time() - 5), source="custom")
    calls = []
    polls.answer_board_checks(path, has_listings=lambda *a: calls.append(a))
    assert calls == [] and "onboard-board skill" in _rows(path)[0]["reason"]


def test_a_database_without_the_table_answers_nothing(tmp_path):
    path = bootstrap_db(tmp_path / "a.db")
    conn = db.connect(path)
    conn.execute("DROP TABLE board_checks")
    conn.commit()
    conn.close()
    assert polls.answer_board_checks(path, has_listings=lambda *a: True) == 0


def _watch(path, created_at, slug, status=None):
    with sqlite3.connect(path) as conn:
        conn.execute("INSERT INTO watchlist(source,slug,name,created_at,last_fetch_status) "
                     "VALUES('greenhouse',?,?,?,?)", (slug, slug, created_at, status))


def test_a_web_adds_check_is_answered_however_late_unless_a_pass_fetched_the_board(tmp_path):
    """Nobody waits on it: the row shows the answer whenever it comes (#415)."""
    path = bootstrap_db(tmp_path / "a.db")
    now = time.time()
    added, again = fmt(now - 3600), fmt(now - 1800)
    _watch(path, added, "waiting")
    _request(path, added, slug="waiting")
    _watch(path, added, "fetched", status="ok")
    _request(path, added, slug="fetched")
    _watch(path, again, "readded")             # removed and added again: the older check is nobody's
    _request(path, added, slug="readded")
    _request(path, added, slug="removed")
    seen = []
    polls.answer_board_checks(path, has_listings=lambda _s, slug, _n: seen.append(slug) or True, now=now)
    assert seen == ["waiting"]


def test_a_request_add_source_waits_on_goes_before_the_web_adds(tmp_path):
    path = bootstrap_db(tmp_path / "a.db")
    now = time.time()
    for slug in ("web1", "web2", "web3"):
        _watch(path, fmt(now - 100), slug)
        _request(path, fmt(now - 100), slug=slug)
    _request(path, fmt(now - 5), slug="mcp1")
    seen = []

    def has_listings(_source, slug, _name):
        seen.append(slug)
        if slug == "web1":                     # asked while a slow board is being read
            _request(path, fmt(now), slug="mcp2")
        return True

    assert polls.answer_board_checks(path, has_listings=has_listings, now=now) == 5
    assert seen == ["mcp1", "web1", "mcp2", "web2", "web3"]
