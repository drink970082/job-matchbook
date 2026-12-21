""""Run a pass now" (#551): the web inserts a `pass_requests` row, the daemon's poll claims it
and runs the pass under the pass lock. The interval rule (`schedule.pass_due`), the 15 minutes,
the 40 s, and a requested pass that fails."""
from __future__ import annotations

import logging
import sqlite3
import time
from datetime import datetime, timedelta, timezone

import pytest

from ats_worker import db, polls, run, schedule
from tests._helpers import bootstrap_db

T0 = datetime(2026, 12, 4, 0, tzinfo=timezone.utc)      # midnight, a daily pass's hour


def _at(hours: float) -> str:
    return (T0 + timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def _epoch(hours: float) -> float:
    return (T0 + timedelta(hours=hours)).timestamp()


def _db(tmp_path, passes=()):
    """A database whose pass records are `passes`: (hours after T0, trigger[, status, category])."""
    dbfile = bootstrap_db(tmp_path / "applications.db")
    conn = db.connect(dbfile)
    for hours, trigger, *rest in passes:
        status, category = rest or ("ok", None)
        conn.execute('INSERT INTO pass_records (started_at, status, error_category, config_json, '
                     'counts_json, "trigger") VALUES (?, ?, ?, ?, ?, ?)',
                     (_at(hours), status, category, '{}', '{}', trigger))
    conn.commit()
    conn.close()
    return dbfile


def _due(tmp_path, passes, at_hours, **state):
    conn = db.connect(_db(tmp_path, passes))
    try:
        last, since = schedule.last_counted_start(conn), schedule.interval_start(conn)
    finally:
        conn.close()
    return schedule.pass_due(_epoch(at_hours), 24, last_started=last, interval_from=since,
                             tz=timezone.utc, **state)


# --- the interval rule ---------------------------------------------------------------

@pytest.mark.parametrize("passes,at,due", [
    # Scheduled at midnight, requested at 15:00: the next daily pass is at midnight, not 15:00.
    ([(0, None), (15, "requested")], 23, False),
    ([(0, None), (15, "requested")], 24, True),
    # Requested before the scheduled one: the interval counts from the scheduled one.
    ([(-3, "requested"), (0, None)], 23, False),
    ([(-3, "requested"), (0, None)], 24, True),
    # Between two scheduled ones.
    ([(-24, None), (-9, "requested"), (0, None), (15, "requested")], 24, True),
    ([(-24, None), (-9, "requested"), (0, None), (15, "requested")], 23, False),
    # Only requested passes: from the first one, so a second click moves nothing.
    ([(15, "requested")], 30, False),
    ([(15, "requested"), (20, "requested")], 39, True),
    # A requested pass that failed before any work counts for nothing.
    ([(0, None), (15, "requested", "failed", "settings_invalid")], 23, False),
    ([(15, "requested", "failed", "settings_invalid")], 16, True),
    # One killed half way counts as any pass does.
    ([(0, None), (15, "requested", "failed", "abandoned")], 24, True),
    ([(15, "requested", "running", None)], 30, False),
])
def test_a_requested_pass_leaves_the_interval_where_it_was(tmp_path, passes, at, due):
    assert _due(tmp_path, passes, at)[0] is due


def test_a_requested_pass_counts_for_the_one_time_rules(tmp_path):
    # The first pass of an install, and the catch-up after the confirmation, ran already.
    for name, passes, confirmed, due in [
            ("a", [(15, "requested")], None, False),
            ("b", [(0, None), (15, "requested")], _at(14.9), False),
            ("c", [(0, None), (15, "requested")], _at(15.5), True)]:
        (tmp_path / name).mkdir()
        assert _due(tmp_path / name, passes, 16, confirmed_at=confirmed)[0] is due, name


def test_a_daily_pass_keeps_its_hour_through_a_month_of_clicks():
    starts, requested = [], []
    for hour in range(1, 30 * 24):
        now = _epoch(hour)
        if hour % 24 == 15:
            requested.append(now)
        scheduled = [t for t in starts]
        last = max(scheduled + requested) if scheduled + requested else None
        since = max(scheduled) if scheduled else (min(requested) if requested else None)
        stamp = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime(  # noqa: E731
            "%Y-%m-%dT%H:%M:%S.000Z") if t else None
        if schedule.pass_due(now + 5, 24, last_started=stamp(last), interval_from=stamp(since),
                             tz=timezone.utc)[0]:
            starts.append(now + 5)
    assert {datetime.fromtimestamp(t, timezone.utc).hour for t in starts} == {1}
    assert len(starts) == 30


# --- the 15 minutes ------------------------------------------------------------------

NOW = _epoch(10)


@pytest.mark.parametrize("newest,due,waits", [
    (None, False, False),
    ((_at(10 - 6 / 60), "ok", None), False, True),
    ((_at(10 - 6 / 60), "running", None), False, True),       # one killed half way, too
    ((_at(10 - 6 / 60), "failed", "crashed"), False, True),
    ((_at(10 - 16 / 60), "ok", None), False, False),
    # The two exceptions: a failure before any work, and a pass due anyway.
    ((_at(10 - 6 / 60), "failed", "settings_invalid"), False, False),
    ((_at(10 - 6 / 60), "failed", "profile_invalid"), False, False),
    ((_at(10 - 6 / 60), "ok", None), True, False),
])
def test_a_repeat_waits_fifteen_minutes_except_twice(newest, due, waits):
    assert schedule.requested_pass_waits(NOW, newest=newest, due=due) is waits


def test_a_newest_start_that_does_not_parse_raises():
    with pytest.raises(schedule.UnusableStoredTime):
        schedule.requested_pass_waits(NOW, newest=("x", "ok", None), due=False)


# --- the poll ------------------------------------------------------------------------

def _request(dbfile, requested_at):
    with sqlite3.connect(dbfile) as conn:
        return conn.execute("INSERT INTO pass_requests (requested_at) VALUES (?)",
                            (requested_at,)).lastrowid


def _requests(dbfile):
    with sqlite3.connect(dbfile) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute("SELECT * FROM pass_requests ORDER BY id")]


def _stamp(t: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(t))


def test_a_request_older_than_40_s_or_from_ahead_of_the_clock_is_never_run(tmp_path):
    dbfile = _db(tmp_path)
    now = time.time()
    fresh = _request(dbfile, _stamp(now - 30))
    _request(dbfile, _stamp(now - 41))                  # nobody waits for it any more
    _request(dbfile, _stamp(now + 3600))                # a clock that was wrong
    _request(dbfile, _stamp(now - 2 * 86400))           # deleted
    started = []
    assert polls.answer_pass_requests(dbfile, start=started.append, now=now) == 1
    assert started == [fresh]
    rows = _requests(dbfile)
    assert len(rows) == 3 and [r["claimed_at"] is not None for r in rows] == [True, False, False]
    # A claimed one is not started again, and the late one never is.
    assert polls.answer_pass_requests(dbfile, start=started.append, now=now + 60) == 0
    assert started == [fresh]


def test_a_database_without_the_table_answers_nothing(tmp_path):
    dbfile = _db(tmp_path)
    with sqlite3.connect(dbfile) as conn:
        conn.execute("DROP TABLE pass_requests")
    assert polls.answer_pass_requests(dbfile, start=pytest.fail) == 0


def test_the_poll_outlives_a_pass_that_refuses_its_schema():
    ticks = []

    def tick():
        ticks.append(1)
        raise SystemExit("the schema is not this worker's")
    polls._check_loop(tick, sleep=lambda s: None, running=lambda: len(ticks) < 3)
    assert len(ticks) == 3


# --- the daemon ----------------------------------------------------------------------

class _SyncThread:
    """The pass a request starts, run at start() so the test sees its end."""
    def __init__(self, target, args=(), kwargs=None, **_):
        self.run = lambda: target(*args, **(kwargs or {}))

    def start(self):
        self.run()


@pytest.fixture
def daemon(monkeypatch, tmp_path, check_loops):
    """Start the daemon on a database with a provider and no pass due; return (dbfile, poll,
    passes, clock). `passes` records each run_once's trigger and writes its row."""
    dbfile = _db(tmp_path, [(9, None)])
    with sqlite3.connect(dbfile) as conn:
        conn.execute("INSERT INTO runtime_settings (id, provider_backend, pass_interval_hours) "
                     "VALUES (1, 'ollama', 24)")
    clock = {"now": NOW}
    passes: list = []

    def fake_run_once(*, db_path, trigger=None, **_):
        passes.append(trigger)
        conn = db.connect(db_path)
        db.finish_pass(conn, db.start_pass(conn, now=_stamp(clock["now"]), config={},
                                           trigger=trigger), now=_stamp(clock["now"]), counts={})
        conn.close()
    monkeypatch.setattr(run, "run_once", fake_run_once)
    monkeypatch.setattr(run, "_clock", lambda: clock["now"])
    monkeypatch.setattr(run, "_run_scheduler", lambda job: None)
    monkeypatch.setattr(run.threading, "Thread", _SyncThread)
    run.main(["--db", dbfile, "--env", str(tmp_path / "none.env")])
    assert passes == []                                 # 1h into 24h: no launch pass
    poll = lambda: check_loops[2]()                     # noqa: E731 - polls.answer_pass_requests
    return dbfile, poll, passes, clock


def _ask(dbfile):
    return _request(dbfile, _stamp(time.time()))


def _outcomes(dbfile):
    return [r["outcome"] for r in _requests(dbfile)]


def test_a_request_runs_one_pass_marked_requested(daemon):
    dbfile, poll, passes, _ = daemon
    _ask(dbfile)
    poll()
    assert passes == ["requested"] and _outcomes(dbfile) == ["started"]
    with sqlite3.connect(dbfile) as conn:
        assert conn.execute('SELECT "trigger" FROM pass_records ORDER BY id').fetchall() == [
            (None,), ("requested",)]


def test_a_repeat_within_15_minutes_is_refused_and_after_them_runs(daemon):
    dbfile, poll, passes, clock = daemon
    _ask(dbfile)
    poll()
    clock["now"] += 6 * 60
    _ask(dbfile)
    poll()
    assert passes == ["requested"] and _outcomes(dbfile) == ["started", "too_soon"]
    clock["now"] += 10 * 60
    _ask(dbfile)
    poll()
    assert passes == ["requested", "requested"]


def test_a_pass_due_anyway_is_never_refused(daemon):
    dbfile, poll, passes, clock = daemon
    _ask(dbfile)
    poll()
    with sqlite3.connect(dbfile) as conn:                # confirmed after that pass
        conn.execute("INSERT INTO candidate_profile (id, actor, updated_at, confirmed_at) "
                     "VALUES (1, 'web', 'x', ?)", (_stamp(clock["now"] + 60),))
    clock["now"] += 2 * 60
    _ask(dbfile)
    poll()
    assert passes == ["requested", "requested"]


def test_a_held_lock_answers_already_running_and_nothing_queues(daemon):
    dbfile, poll, passes, _ = daemon
    _ask(dbfile)
    with run.pass_lock(db_path=dbfile):
        poll()
    assert passes == [] and _outcomes(dbfile) == ["already_running"]
    poll()                                              # the lock is free now: nothing waits
    assert passes == []


def test_a_requested_pass_that_crashes_is_logged_and_the_polls_go_on(daemon, monkeypatch, caplog):
    dbfile, poll, passes, clock = daemon

    def crash(**_):
        raise RuntimeError("boom")
    monkeypatch.setattr(run, "run_once", crash)
    _ask(dbfile)
    with caplog.at_level(logging.ERROR):
        assert poll() == 1
    assert "the requested pass failed" in caplog.text and "boom" in caplog.text
    _ask(dbfile)                                        # the next request is still answered
    assert poll() == 1


@pytest.mark.parametrize("exc", [SystemExit("the schema is not this worker's"),
                                 run.settings_mod.SettingsInvalid("provider_backend", "not set")])
def test_a_requested_pass_that_refuses_to_run_never_stops_the_daemon(daemon, monkeypatch, exc):
    dbfile, poll, passes, clock = daemon

    def refuse(**_):
        raise exc
    monkeypatch.setattr(run, "run_once", refuse)
    _ask(dbfile)
    assert poll() == 1 and _outcomes(dbfile) == ["started"]


def test_a_stored_time_that_cannot_be_used_leaves_the_request_unanswered(daemon, caplog):
    dbfile, poll, passes, clock = daemon
    with sqlite3.connect(dbfile) as conn:
        conn.execute("UPDATE pass_records SET started_at='not a time'")
    _ask(dbfile)
    poll()
    assert passes == [] and _outcomes(dbfile) == [None]
    assert "no requested pass" in caplog.text


def test_a_pass_killed_with_its_daemon_is_marked_abandoned_at_the_next_start(
        monkeypatch, tmp_path):
    # Its row would stay `running` until the next pass, a day away, and the web offers no
    # "Run a pass now" while a pass runs.
    dbfile = _db(tmp_path, [(9, "requested", "running", None)])
    monkeypatch.setattr(run, "_clock", lambda: NOW)
    monkeypatch.setattr(run, "_run_scheduler", lambda job: None)
    monkeypatch.setattr(run, "run_once", lambda **_: pytest.fail("no pass is due"))
    with run.pass_lock(db_path=dbfile):                 # a live pass: left alone
        run.main(["--db", dbfile, "--env", str(tmp_path / "none.env")])
    with sqlite3.connect(dbfile) as conn:
        assert conn.execute("SELECT status FROM pass_records").fetchall() == [("running",)]
    run.main(["--db", dbfile, "--env", str(tmp_path / "none.env")])
    with sqlite3.connect(dbfile) as conn:
        assert conn.execute("SELECT status, error_category FROM pass_records").fetchall() == [
            ("failed", "abandoned")]
