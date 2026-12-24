""""Run a pass now" (#551): the web inserts a `pass_requests` row, the daemon's poll claims it
and runs the pass under the pass lock. The interval rule (`schedule.pass_due`), the 15 minutes,
the 40 s, and a requested pass that fails."""
from __future__ import annotations

import json
import logging
import sqlite3
import time
from datetime import datetime, timedelta, timezone

import pytest

from ats_worker import db, polls, run, schedule
from tests._helpers import bootstrap_db, insert_boards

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


def test_a_new_fetch_is_owed_in_setup_after_other_words_or_a_new_board(tmp_path):
    # What the setup page shows would be of another profile or watchlist (#603).
    with db.connect(bootstrap_db(tmp_path / "a.db")) as conn:
        conn.execute("INSERT INTO candidate_profile (id,title_include,actor,updated_at) VALUES (1,'[\"eng\"]','web','x')")
        assert not schedule.refetch_owed(conn)                      # nothing fetched yet
        conn.execute("INSERT INTO pass_records (started_at,status,counts_json,config_json) VALUES "
                     "('2026-01-01T00:00:00.000Z','ok','{}',?)", (json.dumps({"title_include": ["eng"], "title_exclude": []}),))
        assert not schedule.refetch_owed(conn)
        conn.execute("UPDATE candidate_profile SET title_exclude='[\"senior\"]'")
        assert schedule.refetch_owed(conn)
        conn.execute("UPDATE candidate_profile SET title_exclude='[]'")
        insert_boards(conn, [{"source": "greenhouse", "slug": "a", "name": "A"}])
        assert schedule.refetch_owed(conn)
        conn.execute("UPDATE candidate_profile SET confirmed_at='2026-01-02T00:00:00.000Z'")
        assert not schedule.refetch_owed(conn)                      # judging costs: the wait holds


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
    assert started == [[fresh]]
    rows = _requests(dbfile)
    # Both late ones are claimed as expired: no pass, now or later, and the web reads no answer.
    assert len(rows) == 3 and all(r["claimed_at"] for r in rows)
    assert [r["outcome"] for r in rows] == [None, "expired", "expired"]
    # The one from ahead of the clock, once the clock reaches it, starts nothing either.
    assert polls.answer_pass_requests(dbfile, start=started.append, now=now + 3600) == 0
    assert started == [[fresh]]


def test_a_flood_of_requests_is_one_attempt(tmp_path):
    dbfile = _db(tmp_path)
    now = time.time()
    ids = [_request(dbfile, _stamp(now - 1)) for _ in range(500)]
    started = []
    assert polls.answer_pass_requests(dbfile, start=started.append, now=now) == 500
    assert started == [ids]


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

class _Daemon(tuple):
    """(dbfile, poll, passes, clock, check_loops), with `during` and `ticks`."""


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
    during: list = []      # what happens while the next pass runs

    def fake_run_once(*, db_path, trigger=None, on_start=None, **_):
        passes.append(trigger)
        conn = db.connect(db_path)
        run_id = db.start_pass(conn, now=_stamp(clock["now"]), config={}, trigger=trigger)
        if on_start:
            on_start(run_id)
        if during:
            during.pop(0)()
        db.finish_pass(conn, run_id, now=_stamp(clock["now"]), counts={})
        conn.close()
    monkeypatch.setattr(run, "run_once", fake_run_once)
    monkeypatch.setattr(run, "_clock", lambda: clock["now"])
    ticks: list = []
    monkeypatch.setattr(run, "_run_scheduler", ticks.append)
    monkeypatch.setattr(run.threading, "Thread", _SyncThread)
    run.main(["--db", dbfile, "--env", str(tmp_path / "none.env")])
    assert passes == []                                 # 1h into 24h: no launch pass
    poll = lambda: check_loops[2]()                     # noqa: E731 - polls.answer_pass_requests
    out = _Daemon((dbfile, poll, passes, clock, check_loops))
    out.during, out.ticks = during, ticks
    return out


def _ask(dbfile):
    return _request(dbfile, _stamp(time.time()))


def _outcomes(dbfile):
    return [r["outcome"] for r in _requests(dbfile)]


def test_a_request_runs_one_pass_marked_requested(daemon):
    dbfile, poll, passes, *_ = daemon
    _ask(dbfile)
    poll()
    assert passes == ["requested"] and _outcomes(dbfile) == ["started"]
    with sqlite3.connect(dbfile) as conn:
        assert conn.execute('SELECT "trigger" FROM pass_records ORDER BY id').fetchall() == [
            (None,), ("requested",)]


def test_a_repeat_within_15_minutes_is_refused_and_after_them_runs(daemon):
    dbfile, poll, passes, clock, _ = daemon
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
    dbfile, poll, passes, clock, _ = daemon
    _ask(dbfile)
    poll()
    with sqlite3.connect(dbfile) as conn:                # confirmed after that pass
        conn.execute("INSERT INTO candidate_profile (id, actor, updated_at, confirmed_at) "
                     "VALUES (1, 'web', 'x', ?)", (_stamp(clock["now"] + 60),))
    clock["now"] += 2 * 60
    _ask(dbfile)
    poll()
    # Due anyway: the pass the confirmation owes, so not a requested one.
    assert passes == ["requested", None]


def test_a_held_lock_answers_already_running_and_nothing_queues(daemon):
    dbfile, poll, passes, *_ = daemon
    _ask(dbfile)
    with run.pass_lock(db_path=dbfile):
        poll()
    assert passes == [] and _outcomes(dbfile) == ["already_running"]
    poll()                                              # the lock is free now: nothing waits
    assert passes == []


def test_a_requested_pass_that_crashes_is_logged_and_the_polls_go_on(daemon, monkeypatch, caplog):
    dbfile, poll, passes, clock, _ = daemon

    def crash(**_):
        raise RuntimeError("boom")
    monkeypatch.setattr(run, "run_once", crash)
    _ask(dbfile)
    with caplog.at_level(logging.ERROR):
        assert poll() == 1
    assert "the requested pass failed" in caplog.text and "boom" in caplog.text
    _ask(dbfile)                                        # the next request is still answered
    assert poll() == 1


@pytest.mark.parametrize("exc,row,outcome", [
    (SystemExit("the schema is not this worker's"), False, None),     # before its row: not started
    (run.settings_mod.SettingsInvalid("provider_backend", "not set"), True, "started")])
def test_a_requested_pass_that_refuses_to_run_never_stops_the_daemon(daemon, monkeypatch, exc, row,
                                                                     outcome):
    dbfile, poll, passes, clock, _ = daemon

    def refuse(*, on_start=None, **_):
        if row:
            on_start(0)
        raise exc
    monkeypatch.setattr(run, "run_once", refuse)
    _ask(dbfile)
    assert poll() == 1 and _outcomes(dbfile) == [outcome]
    _ask(dbfile)
    assert poll() == 1                                  # still answering


def test_a_stored_time_that_cannot_be_used_leaves_the_request_unanswered(daemon, caplog):
    dbfile, poll, passes, clock, _ = daemon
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


def _triggers(dbfile):
    with sqlite3.connect(dbfile) as conn:
        return [r[0] for r in conn.execute('SELECT "trigger" FROM pass_records ORDER BY id')]


def test_started_is_answered_once_the_running_row_exists(daemon):
    dbfile, poll, passes, clock, _ = daemon
    seen = []
    daemon.during.append(lambda: seen.append((_outcomes(dbfile), _triggers(dbfile))))
    _ask(dbfile)
    poll()
    assert seen == [(["started"], [None, "requested"])]


def test_a_request_when_a_pass_is_due_anyway_is_the_scheduled_pass(daemon):
    # The midnight tick misfired; the click at 00:55 is that pass, early: the 01:00 tick runs none.
    dbfile, poll, passes, clock, _ = daemon
    clock["now"] = _epoch(34) - 5 * 60                   # 09:55 next day: due since 09:00
    _ask(dbfile)
    poll()
    assert passes == [None] and _outcomes(dbfile) == ["started"]
    clock["now"] = _epoch(34)                            # the 10:00 tick
    daemon.ticks[0]()
    assert passes == [None]


def test_a_request_polled_before_the_launch_pass_is_that_pass(monkeypatch, tmp_path):
    dbfile = _db(tmp_path, [(-30, None)])                # due at launch
    with sqlite3.connect(dbfile) as conn:
        conn.execute("INSERT INTO runtime_settings (id, provider_backend) VALUES (1, 'ollama')")
    _request(dbfile, _stamp(time.time()))
    passes = []
    monkeypatch.setattr(run, "run_once", lambda *, db_path, trigger=None, on_start=None, **_: (
        passes.append(trigger), _fake_pass(db_path, trigger, on_start)))
    monkeypatch.setattr(run, "_clock", lambda: NOW)
    monkeypatch.setattr(run, "_run_scheduler", lambda job: None)
    monkeypatch.setattr(run.threading, "Thread", _SyncThread)
    monkeypatch.setattr(run, "_start_check_loop", lambda tick: tick())   # each poll fires at once
    run.main(["--db", dbfile, "--env", str(tmp_path / "none.env")])
    assert passes == [None] and _outcomes(dbfile) == ["started"]


def _fake_pass(db_path, trigger, on_start):
    conn = db.connect(db_path)
    run_id = db.start_pass(conn, now=_stamp(NOW), config={}, trigger=trigger)
    if on_start:
        on_start(run_id)
    db.finish_pass(conn, run_id, now=_stamp(NOW), counts={})
    conn.close()


def test_a_tick_skipped_by_a_requested_pass_runs_once_it_is_over_and_keeps_the_hour(daemon):
    # Daily at 09:00. A click at 08:50 the next day runs past 09:00, so that tick is skipped; the
    # scheduled pass runs when the requested one ends, and the one after is at 09:00 again.
    dbfile, poll, passes, clock, _ = daemon
    clock["now"] = _epoch(33) - 10 * 60
    tick = daemon.ticks[0]

    def the_0900_tick():
        clock["now"] = _epoch(33)
        tick()
    daemon.during.append(the_0900_tick)
    _ask(dbfile)
    poll()
    assert passes == ["requested", None]
    conn = db.connect(dbfile)
    try:
        state = {"last_started": schedule.last_counted_start(conn),
                 "interval_from": schedule.interval_start(conn)}
    finally:
        conn.close()
    nxt = schedule.next_pass_at(clock["now"], 24, tz=timezone.utc, **state)
    assert datetime.fromtimestamp(nxt, timezone.utc) == T0 + timedelta(hours=57)


def test_a_tick_skipped_by_a_hand_run_owes_nothing(daemon):
    dbfile, poll, passes, clock, _ = daemon
    clock["now"] = _epoch(33)
    with run.pass_lock(db_path=dbfile):
        daemon.ticks[0]()
    assert passes == []                                 # skipped, and nothing owed to a hand run
    _ask(dbfile)
    clock["now"] += 20 * 60
    poll()
    assert passes == [None]                             # the click is that pass, still due


@pytest.mark.parametrize("last,outcome,want", [
    # 5 minutes before launch: the request is refused, so the forced launch pass runs after it.
    (10 - 5 / 60, "too_soon", [None]),
    # 30 h before: the request is the scheduled pass, due anyway; the launch forces no second one.
    (10 - 30, "started", [None]),
    # 1 h before: the request runs its pass; the launch forces no second one.
    (10 - 1, "started", ["requested"]),
])
def test_a_launch_tick_skipped_by_a_request_forces_its_run_now_pass_only_if_none_ran(
        monkeypatch, tmp_path, last, outcome, want):
    # --run-now, and a request that takes the lock before the launch tick.
    import threading
    dbfile = _db(tmp_path, [(last, None)])
    with sqlite3.connect(dbfile) as conn:
        conn.execute("INSERT INTO runtime_settings (id, provider_backend) VALUES (1, 'ollama')")
    _request(dbfile, _stamp(time.time()))
    passes = []
    monkeypatch.setattr(run, "run_once", lambda *, db_path, trigger=None, on_start=None, **_: (
        passes.append(trigger), _fake_pass(db_path, trigger, on_start)))
    monkeypatch.setattr(run, "_clock", lambda: NOW)
    has_lock, launch_tried, threads = threading.Event(), threading.Event(), []
    waits = run.requested_pass_waits

    def held(*a, **k):                                  # the request holds the lock till then
        has_lock.set()
        assert launch_tried.wait(10)
        return waits(*a, **k)
    monkeypatch.setattr(run, "requested_pass_waits", held)
    monkeypatch.setattr(run, "_run_scheduler", lambda job: launch_tried.set())

    class _Thread(threading.Thread):
        def start(self):
            threads.append(self)
            super().start()
            assert has_lock.wait(10)                    # the launch tick comes after it
    monkeypatch.setattr(run.threading, "Thread", _Thread)
    monkeypatch.setattr(run, "_start_check_loop", lambda tick: tick())   # each poll fires at once
    run.main(["--db", dbfile, "--env", str(tmp_path / "none.env"), "--run-now"])
    threads[0].join(10)
    assert _outcomes(dbfile) == [outcome] and passes == want


def test_a_failed_started_answer_is_logged_and_the_pass_goes_on(monkeypatch, tmp_path, caplog):
    for stage in ("run_fetch", "run_requirements"):
        monkeypatch.setattr(run.pipeline, stage, lambda *a, **k: 0)
    dbfile = _db(tmp_path)

    def broken(_run_id):
        raise sqlite3.OperationalError("database is locked")
    with caplog.at_level(logging.ERROR):
        run.run_once(db_path=dbfile, trigger="requested", on_start=broken)
    assert "could not record that the pass started" in caplog.text
    with sqlite3.connect(dbfile) as conn:
        assert conn.execute("SELECT status FROM pass_records").fetchall() == [("ok",)]
