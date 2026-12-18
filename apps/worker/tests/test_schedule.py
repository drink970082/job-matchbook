"""The schedule rule (`schedule.pass_due`, #439): every state it decides, and simulations of the
hourly ticks over weeks of jitter, suspends, restarts and both daylight saving changes."""
from __future__ import annotations

import random
from collections import Counter
from datetime import datetime, timedelta, timezone
from itertools import pairwise
from zoneinfo import ZoneInfo

import pytest

from ats_worker import db, run, schedule
from tests._helpers import bootstrap_db

INTERVALS = (1, 2, 3, 4, 6, 8, 12, 24)
NEW_YORK = ZoneInfo("America/New_York")
ADELAIDE = ZoneInfo("Australia/Adelaide")       # UTC+9:30, +10:30 in summer
LORD_HOWE = ZoneInfo("Australia/Lord_Howe")     # UTC+10:30, +11 in summer: a half-hour change
NOW = datetime(2026, 12, 4, 5, tzinfo=timezone.utc).timestamp()


def _stamp(epoch: float) -> str:
    """As `run._now` writes it: whole seconds."""
    return datetime.fromtimestamp(int(epoch), timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def _ago(hours: float) -> str:
    return _stamp(NOW - hours * 3600)


# --- the states ----------------------------------------------------------------------

@pytest.mark.parametrize("state,due,why", [
    ({"last_started": None}, True, "no pass has run yet"),
    # Counted whatever became of it (ok, crashed, abandoned, running): the caller reads them.
    ({"last_started": _ago(23)}, False, "within the 24h interval"),
    ({"last_started": _ago(24)}, True, "the interval is 24h"),
    ({"last_started": _ago(24 * 30)}, True, "the interval is 24h"),
    # A failure before any work, already recorded: not repeated, whatever else is owed.
    ({"last_started": None, "recorded_failure": "settings_invalid"}, False, "settings_invalid"),
    ({"last_started": _ago(90), "recorded_failure": "profile_invalid", "first_fetch_owed": True,
      "confirmed_at": _ago(1)}, False, "profile_invalid"),
    # A confirmation after the last pass, before it, and in the future.
    ({"last_started": _ago(2), "confirmed_at": _ago(1)}, True, "confirmed"),
    ({"last_started": _ago(1), "confirmed_at": _ago(2)}, False, "within"),
    ({"last_started": _ago(1), "confirmed_at": _ago(1)}, False, "within"),
    ({"last_started": _ago(1), "confirmed_at": _ago(-1)}, False, "within"),
    # A first fetch owed does not wait for the interval.
    ({"last_started": _ago(1), "first_fetch_owed": True}, True, "first fetch"),
    # --run-now runs one whatever the rest says.
    ({"last_started": _ago(1), "run_now": True}, True, "--run-now"),
    ({"last_started": "not a time", "run_now": True}, True, "--run-now"),
    ({"last_started": _ago(1), "recorded_failure": "settings_invalid", "run_now": True}, True,
     "--run-now"),
])
def test_each_state_has_one_answer_and_says_why(state, due, why):
    got, text = schedule.pass_due(NOW, 24, **state)
    assert got is due and why in text


@pytest.mark.parametrize("state,why", [
    ({"last_started": "not a time"}, "does not parse: 'not a time'"),
    ({"last_started": _ago(48), "confirmed_at": "not a time"}, "does not parse: 'not a time'"),
    ({"last_started": None, "confirmed_at": "not a time"}, "does not parse: 'not a time'"),
    ({"last_started": _ago(-300)}, "started in the future"),
    ({"last_started": _ago(-300), "first_fetch_owed": True}, "started in the future"),
])
def test_a_stored_time_that_cannot_be_used_raises(state, why):
    with pytest.raises(schedule.UnusableStoredTime, match=why):
        schedule.pass_due(NOW, 24, **state)


def test_the_schedule_goes_on_once_a_future_start_is_past():
    assert schedule.pass_due(NOW + 34 * 3600, 24, last_started=_ago(-10))[0]


def test_a_pass_late_in_its_hour_is_due_at_that_hour_the_next_day():
    # 14:59 (a launch, or a tick held up by a suspend): the next one is at 14:00, so the
    # next date is never missed, even from 23:59.
    last = _stamp(NOW + 59 * 60)
    assert not schedule.pass_due(NOW + 23 * 3600, 24, last_started=last)[0]
    assert schedule.pass_due(NOW + 24 * 3600, 24, last_started=last)[0]


def test_a_launch_just_before_the_hour_runs_one_pass_not_two():
    # Every hour, launched five minutes before a tick: that tick is too soon.
    launch = _stamp(NOW - 300)
    assert not schedule.pass_due(NOW, 1, last_started=launch)[0]
    assert schedule.pass_due(NOW + 3600, 1, last_started=launch)[0]


@pytest.mark.parametrize("status,category", [
    ("ok", None), ("running", None), ("failed", "crashed"), ("failed", "abandoned")])
def test_a_pass_that_may_have_done_work_waits_out_the_interval_whatever_became_of_it(
        tmp_path, status, category):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    db.start_pass(conn, now=_ago(1), config={})
    conn.execute("UPDATE pass_records SET status=?, error_category=?", (status, category))
    last = schedule.last_counted_start(conn)
    conn.close()
    assert not schedule.pass_due(NOW, 24, last_started=last)[0]
    assert schedule.pass_due(NOW + 23 * 3600, 24, last_started=last)[0]


def test_the_next_pass_is_none_while_a_recorded_failure_stands():
    assert schedule.next_pass_at(NOW, 24, last_started=_ago(90),
                            recorded_failure="settings_invalid") is None
    assert schedule.next_pass_at(NOW + 120, 24, last_started=_ago(90)) == NOW + 3600


# --- simulations ---------------------------------------------------------------------

def _ticks(start: datetime, days: int):
    """Every instant whose local clock reads :00, as the hourly trigger fires."""
    t = int(start.timestamp())
    end = t + days * 86400
    t += -t % 1800
    while t < end:
        if datetime.fromtimestamp(t, start.tzinfo).minute == 0:
            yield t
        t += 1800


def _simulate(start: datetime, days: int, hours, *, seed=1, jitter=20.0, asleep=None):
    """The start of every pass. `hours` is the interval, or a function of the time. A tick
    runs up to `jitter` seconds late, and its pass starts a little later still. The next
    pass a startup line would promise after each one must be the tick that then runs."""
    rng = random.Random(seed)
    starts: list[float] = []
    promised = None
    for tick in _ticks(start, days):
        if asleep and asleep(tick):
            continue
        interval = hours(tick) if callable(hours) else hours
        now = tick + rng.uniform(0, jitter)
        last = _stamp(starts[-1]) if starts else None
        if not schedule.pass_due(now, interval, last_started=last, tz=start.tzinfo)[0]:
            continue
        if promised is not None and not asleep and not callable(hours) and jitter < 1800:
            assert tick == promised
        starts.append(now + rng.uniform(0, 3))
        promised = schedule.next_pass_at(starts[-1], interval, last_started=_stamp(starts[-1]),
                                    tz=start.tzinfo)
    return starts


def _local(starts, tz):
    return [datetime.fromtimestamp(t, tz) for t in starts]


@pytest.mark.parametrize("hours", INTERVALS)
@pytest.mark.parametrize("jitter", [0.0, 20.0, 3599.0])
def test_ninety_days_of_jitter_run_the_right_number_of_passes_at_the_same_hours(hours, jitter):
    # A tick runs up to MISFIRE_GRACE_S late. Hourly passes are the exception at that
    # extreme: the next tick can be under half an hour away, and is then too soon.
    start = datetime(2026, 5, 1, 10, tzinfo=NEW_YORK)        # no clock change in the window
    starts = _simulate(start, 90, hours, jitter=jitter)
    if hours == 1 and jitter > 1800:
        assert 90 * 24 * 0.6 < len(starts) < 90 * 24
        assert max(b - a for a, b in pairwise(starts)) < 2.5 * 3600
        return
    assert len(starts) == 90 * 24 // hours
    if jitter < 3600 - 3:
        assert {d.hour for d in _local(starts, NEW_YORK)} == {
            (10 + k) % 24 for k in range(0, 24, hours)}


@pytest.mark.parametrize("tz,change", [
    (NEW_YORK, datetime(2027, 3, 14)), (NEW_YORK, datetime(2027, 11, 7)),
    (ADELAIDE, datetime(2027, 4, 4)), (ADELAIDE, datetime(2027, 10, 3)),
    (LORD_HOWE, datetime(2027, 4, 4)), (LORD_HOWE, datetime(2027, 10, 3))])
def test_a_daily_pass_runs_once_on_every_date_across_a_clock_change(tz, change):
    for hour in range(24):
        first = (change - timedelta(days=30)).replace(hour=hour, tzinfo=tz)
        starts = _local(_simulate(first, 60, 24), tz)
        days = Counter(d.date() for d in starts)
        wanted = {first.date() + timedelta(days=k) for k in range(60)}
        # The window is 60 x 24h, so an hour at its end may hold one pass more or less.
        assert set(days.values()) == {1} and wanted - set(days) <= {max(wanted)}
        # The hour stays, unless the change removes it: 02:00 becomes 03:00 from then on.
        assert len({d.hour for d in starts}) <= 2
        assert {(d.hour - hour) % 24 for d in starts} <= {0, 1}


@pytest.mark.parametrize("hours", INTERVALS)
@pytest.mark.parametrize("tz,change,length", [
    (NEW_YORK, datetime(2027, 3, 14), 23), (NEW_YORK, datetime(2027, 11, 7), 25),
    (ADELAIDE, datetime(2027, 4, 4), 25), (ADELAIDE, datetime(2027, 10, 3), 23)])
def test_every_interval_keeps_its_count_and_the_webs_limit_across_a_clock_change(
        hours, tz, change, length):
    starts = _simulate((change - timedelta(days=3)).replace(tzinfo=tz), 7, hours)
    days = Counter(d.date() for d in _local(starts, tz))
    full = 24 // hours
    on_the_day = days.pop(change.date())
    days.pop(max(days))                 # 7 x 24h: the last date may hold an hour alone
    assert full - 1 <= on_the_day <= full and (hours < 24 or on_the_day == 1)
    assert all(n >= full - 1 for n in days.values())
    # The web calls the worker overdue an hour past the interval (pass-record.ts); the
    # seconds are this tick's delay.
    assert max(b - a for a, b in pairwise(starts)) <= (hours + 1) * 3600 + 30


def test_the_simulated_ticks_are_the_ones_the_trigger_fires():
    pytest.importorskip("apscheduler")
    from apscheduler.triggers.cron import CronTrigger
    for tz, change in ((NEW_YORK, datetime(2027, 3, 14)), (NEW_YORK, datetime(2027, 11, 7)),
                       (ADELAIDE, datetime(2027, 4, 4)), (ADELAIDE, datetime(2027, 10, 3)),
                       (LORD_HOWE, datetime(2027, 4, 4)), (LORD_HOWE, datetime(2027, 10, 3))):
        start = (change - timedelta(days=1)).replace(tzinfo=tz)
        trigger, now, fired = CronTrigger(minute=0, timezone=tz), start, []
        for tick in _ticks(start, 3):
            at = trigger.get_next_fire_time(None, now)
            fired.append((int(at.timestamp()), tick))
            now = datetime.fromtimestamp(at.timestamp() + 1, tz)
        assert [f for f, _ in fired] == [t for _, t in fired]


def test_a_worker_down_over_several_due_times_runs_one_pass_when_it_is_back():
    start = datetime(2026, 5, 1, 10, tzinfo=timezone.utc)
    down = (start + timedelta(days=2, hours=1)).timestamp()
    back = (start + timedelta(days=5, hours=9)).timestamp()
    starts = _simulate(start, 10, 6, asleep=lambda t: down <= t < back)
    after = [t for t in starts if t >= back]
    assert after[0] - back < 60 and after[1] - after[0] > 5.9 * 3600


@pytest.mark.parametrize("hours", INTERVALS)
def test_restarts_at_any_minute_add_no_pass(hours):
    # The daemon restarts every seven minutes for ten days: the launch check runs each time,
    # the ticks in between. One pass per interval, never two within half of it.
    start = datetime(2026, 5, 1, 10, tzinfo=timezone.utc).timestamp()
    starts: list[float] = []
    for minute in range(10 * 24 * 60):
        if minute % 7 and minute % 60:
            continue
        now = start + minute * 60
        if schedule.pass_due(now, hours, last_started=_stamp(starts[-1]) if starts else None)[0]:
            starts.append(now)
    assert len(starts) == 10 * 24 // hours
    assert min(b - a for a, b in pairwise(starts)) >= hours * 3600 / 2


def test_an_interval_changed_while_the_daemon_runs_applies_at_the_next_tick():
    start = datetime(2026, 5, 1, 10, tzinfo=timezone.utc)
    t0 = start.timestamp()
    # 24h, then 6h from hour 32 (8h after the second pass), then 24h from hour 45.
    hours = lambda t: 24 if t < t0 + 32 * 3600 or t >= t0 + 45 * 3600 else 6  # noqa: E731
    starts = _simulate(start, 4, hours)
    assert [int((t - t0) // 3600) for t in starts] == [0, 24, 32, 38, 44, 68, 92]


def test_the_daemon_itself_runs_one_pass_per_interval(monkeypatch, tmp_path):
    # The same through `main`: its tick, the pass record it reads and the clock it stamps.
    dbfile = bootstrap_db(tmp_path / "a.db")
    conn = db.connect(dbfile)
    conn.execute("INSERT INTO runtime_settings (id, provider_backend, pass_interval_hours) "
                 "VALUES (1, 'ollama', 6)")
    conn.commit()
    conn.close()
    clock, ticks, rng = {"now": NOW + 1200}, [], random.Random(1)

    def fake_run_once(*, db_path, **_):
        c = db.connect(db_path)
        db.finish_pass(c, db.start_pass(c, now=run._now(),
                                        config={}), now=run._now(), counts={})
        c.close()
    monkeypatch.setattr(run, "run_once", fake_run_once)
    monkeypatch.setattr(run, "_clock", lambda: clock["now"])
    monkeypatch.setattr(run, "_run_scheduler", ticks.append)
    run.main(["--db", dbfile, "--env", str(tmp_path / "none.env")])     # 05:20, the launch
    for hour in range(1, 5 * 24):
        clock["now"] = NOW + hour * 3600 + rng.uniform(0, 20)
        ticks[0]()
    conn = db.connect(dbfile)
    hours = [r[0][11:13] for r in conn.execute("SELECT started_at FROM pass_records ORDER BY id")]
    conn.close()
    assert hours == ["05", "11", "17", "23"] * 5


# --- the scheduler wiring itself -------------------------------------------
# `_run_scheduler` is `# pragma: no cover` because CI installs requirements-dev.txt only,
# which excludes apscheduler. That is an install choice, not a hard constraint: apscheduler
# IS a declared runtime dependency, so where it is importable these run and close the gap
# that pragma leaves. Without them, replacing the CronTrigger with the old interval trigger
# — reverting the entire feature — keeps the suite green.

def test_the_daemon_registers_an_hourly_cron_trigger(monkeypatch):
    # The wiring assertion: a tick on the hour (the job decides whether a pass is due). An
    # `interval` trigger would fire hourly from the launch minute instead.
    pytest.importorskip("apscheduler")
    captured = {}

    class FakeScheduler:
        def add_job(self, job, trigger, **kw):
            captured["trigger"] = trigger
            captured["kw"] = kw

        def start(self):
            captured["started"] = True

    import apscheduler.schedulers.blocking as blocking
    monkeypatch.setattr(blocking, "BlockingScheduler", FakeScheduler)

    schedule._run_scheduler(lambda: None)

    trigger = captured["trigger"]
    assert type(trigger).__name__ == "CronTrigger"
    assert str(trigger) == "cron[minute='0']"
    assert captured["started"] is True


def test_the_daemon_sets_the_misfire_grace_that_apscheduler_defaults_to_one_second(monkeypatch):
    # The only non-default of the three. APScheduler drops a missed tick after ONE SECOND
    # otherwise, and the deleted eager pass used to hide that by always running at startup.
    pytest.importorskip("apscheduler")
    captured = {}

    class FakeScheduler:
        def add_job(self, job, trigger, **kw): captured.update(kw)
        def start(self): pass

    import apscheduler.schedulers.blocking as blocking
    monkeypatch.setattr(blocking, "BlockingScheduler", FakeScheduler)

    # Ticks missed in a suspend coalesce into the newest, which is under an hour old.
    schedule._run_scheduler(lambda: None)
    assert captured["misfire_grace_time"] == 3599 and captured["coalesce"] is True


def test_the_daemon_installs_a_timestamped_logging_handler(monkeypatch):
    # Without this the scheduler's misfire warnings and job tracebacks fall to
    # logging.lastResort: message and level only, no timestamp and no logger name, which
    # is exactly what makes a journald log unreadable next to the pipeline's own output.
    pytest.importorskip("apscheduler")
    import logging as _logging

    class FakeScheduler:
        def add_job(self, job, trigger, **kw): pass
        def start(self): pass

    import apscheduler.schedulers.blocking as blocking
    monkeypatch.setattr(blocking, "BlockingScheduler", FakeScheduler)

    root = _logging.getLogger()
    saved = root.handlers[:]
    try:
        root.handlers = []
        schedule._run_scheduler(lambda: None)
        assert root.handlers, "the daemon installed no handler"
        assert "%(asctime)s" in root.handlers[0].formatter._fmt
    finally:
        root.handlers = saved
