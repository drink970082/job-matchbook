"""The daemon's schedule: whether a pass is due (`pass_due`), when the next one is
(`next_pass_at`), the interval it is counted in, and the hourly trigger. `main` in run.py
asks it at launch and at every tick.

APScheduler is imported lazily inside `_run_scheduler`, so `--once` runs on an install
without it.
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, tzinfo

from . import config as config_mod
from . import db, profile
from . import settings as settings_mod

# A pass that fails one of these stops before any fetch or provider call.
NO_WORK_FAILURES = ("settings_invalid", "profile_invalid")


class UnusableStoredTime(ValueError):
    """A stored time the schedule cannot decide on: it does not parse, or the last pass
    started in the future."""


def _epoch(stamp: str | None) -> float | None:
    """Epoch seconds of a stored ISO-8601 stamp; None when absent. A malformed one raises
    (data integrity: fail loud): read as absent it would mean "no pass ever ran", and run a
    pass at every tick."""
    if stamp is None:
        return None
    try:
        return datetime.fromisoformat(stamp).timestamp()
    except (TypeError, ValueError):
        raise UnusableStoredTime(
            f"a stored time does not parse: {stamp!r} (pass_records.started_at or "
            "candidate_profile.confirmed_at); correct or delete that row") from None


def _interval_passed(last: float, now: float, hours: int, tz: tzinfo | None) -> bool:
    """Whether `now` is in a clock hour at least `hours` after the one the last pass started
    in. Whole clock hours, because the ticks are hourly: a pass that started seconds (or,
    after a suspend, minutes) past its tick is due again at that same hour, so no delay adds
    up. Hours of the local clock, so a daily pass keeps its hour and each date gets one
    across a daylight saving change. A next tick that is in a later clock hour can still be
    too near (an interval of 1h after a launch at 09:55, or 2h in the night the clock goes
    forward), so half the interval must have passed as well."""
    def hour(t: float) -> datetime:
        return datetime.fromtimestamp(t, tz).replace(minute=0, second=0, microsecond=0,
                                                     tzinfo=None)
    return (hour(now) - hour(last) >= timedelta(hours=hours)
            and now - last >= hours * 3600 / 2)


def last_counted_start(conn) -> str | None:
    """When the newest pass that may have done work started: a pass that failed with a
    `NO_WORK_FAILURES` category does not count. None with no such pass."""
    return db.last_pass_started(conn, except_failures=NO_WORK_FAILURES)


def first_fetch_owed(conn) -> bool:
    """No posting is stored and a board the next pass would fetch (`db.get_watchlist`) has
    no fetch record yet and was added no earlier than the newest counted pass started
    (`last_counted_start`). A fetch writes
    `last_fetch_status` whether it succeeds or fails, and a pass that started after the
    board was added had it on its watchlist even if it was killed before reaching it, so
    each added board is owed at most one pass. Both times are UTC ISO strings compared as
    text: canonical `...T..:..:..sssZ`, and a legacy `+00:00` row orders the same to the
    second (only within one second can the two forms compare out of order)."""
    if db.has_postings(conn):
        return False
    unfetched = db.unfetched_boards(conn, added_since=last_counted_start(conn) or "")
    return bool(unfetched) and any(
        (c["source"], c["slug"]) in unfetched for c in db.get_watchlist(conn))


def refetch_owed(conn) -> bool:
    """During setup, the figures the setup page shows are of a fetch made under other title
    words, or without a board added since (the web's `stale`, setup-actions.ts). A pass before the
    confirmation calls no model, so one that is asked for then does not wait."""
    try:
        prof = profile.load(conn)
    except profile.ProfileError:
        return False        # the pass itself says so
    if prof is None or prof.confirmed_at is not None:
        return False
    last = db.newest_ok_config(conn)
    if not last:
        return False
    unfetched = db.unfetched_boards(conn, added_since="")
    words = (last.get("title_include"), last.get("title_exclude"))
    return (None not in words and words != (list(prof.title_include), list(prof.title_exclude))
            or any((c["source"], c["slug"]) in unfetched for c in db.get_watchlist(conn)))


def interval_start(conn) -> str | None:
    """Where the interval counts from (`db.interval_start`): a pass the web asked for does not
    move it, so a daily pass keeps its hour; with only those, from the first one."""
    return db.interval_start(conn, except_failures=NO_WORK_FAILURES)


def pass_due(now: float, hours: int, *, last_started: str | None,
             confirmed_at: str | None = None, first_fetch_owed: bool = False,
             recorded_failure: str | None = None, run_now: bool = False,
             interval_from: str | None = None, tz: tzinfo | None = None) -> tuple[bool, str]:
    """Whether the daemon runs a pass at `now`, and why. The one schedule rule, asked at
    launch and at every hourly tick; the first line that applies decides.

    `last_started` is the newest counted pass (`last_counted_start`), whatever became of
    it, so a pass that crashed or was killed waits out the interval too. `recorded_failure`
    is the category a pass would fail with before any work when the newest row already
    records it. `interval_from` is where the interval counts from (`interval_start`), when it is
    not the last start: a requested pass counts for the one-time rules, not for the interval.
    `tz` is the zone the hours are counted in, None for the process's."""
    if run_now:
        return True, "--run-now"
    last, confirmed = _epoch(last_started), _epoch(confirmed_at)
    since = last if interval_from is None else _epoch(interval_from)
    if last is not None and last > now:
        # No interval can be measured from it, and a pass run now would leave it the newest
        # start: every later tick would run one more.
        raise UnusableStoredTime(
            f"the last pass started in the future ({last_started}): the clock was wrong then "
            "or is wrong now. No pass runs before that time, and the interval counts from it; "
            "to run one sooner, correct the clock, or correct or delete that pass_records row")
    if recorded_failure:
        return False, f"the last pass failed {recorded_failure} and the next one would too"
    if last is None:
        return True, "no pass has run yet"
    # A confirmation in the future waits: no pass can start after it, so it would be due at
    # every tick.
    if confirmed is not None and last < confirmed <= now:
        return True, f"the profile was confirmed at {confirmed_at}, after the last pass"
    if first_fetch_owed:
        return True, "a board is waiting for its first fetch"
    counted = last_started if interval_from is None else interval_from
    if _interval_passed(since, now, hours, tz):
        return True, f"the last one started at {counted} and the interval is {hours}h"
    return False, f"the last one started at {counted}, within the {hours}h interval"


def next_pass_at(now: float, hours: int, *, tz: tzinfo | None = None, **state) -> float | None:
    """When the first hourly tick after `now` that runs a pass is, if nothing changes; None
    when no tick will (a recorded failure). `state` is `pass_due`'s. No pass runs before a
    last start in the future, so the ticks are asked from there."""
    t = int(max(now, _epoch(state["last_started"]) or now))
    for _ in range(48):         # past the longest wait: a day, and an hour for a clock change
        local = datetime.fromtimestamp(t, tz)
        t += 3600 - local.minute * 60 - local.second
        if datetime.fromtimestamp(t, tz).minute:
            continue            # a half-hour clock change: the next :00 is another step away
        if pass_due(t, hours, tz=tz, **state)[0]:
            return t
    return None


# A requested pass ("Run a pass now") waits this long after the last pass started: one pass asks
# every board, and spends.
REPEAT_WAIT_S = 15 * 60


def requested_pass_waits(now: float, *, newest: tuple[str, str, str | None] | None,
                         due: bool) -> bool:
    """Whether a requested pass is refused: the newest pass (`started_at`, `status`,
    `error_category`) started under `REPEAT_WAIT_S` ago. Never when a pass is due anyway or setup
    owes a new fetch (`refetch_owed`), or the newest one failed before any work. A start that
    does not parse raises."""
    if due or newest is None or (newest[1] == "failed" and newest[2] in NO_WORK_FAILURES):
        return False
    return now - _epoch(newest[0]) < REPEAT_WAIT_S


_last_schedule_problem: list = [None]


def pass_interval(conn) -> int:
    """The pass interval the daemon schedules on, read at every tick: the stored value,
    else the default. A stored row the pass would refuse, on any setting (the interval
    or another, such as a provider), leaves the default; the next pass then fails
    `settings_invalid` naming it. The fallback is printed once per distinct problem,
    not at every hourly tick."""
    try:
        hours = settings_mod.resolve(
            db.get_runtime_settings(conn), provider_required=False).pass_interval_hours
        _last_schedule_problem[0] = None
        return hours
    except settings_mod.SettingsInvalid as exc:
        if str(exc) != _last_schedule_problem[0]:
            _last_schedule_problem[0] = str(exc)
            print(f"[schedule] {exc}; scheduling every "
                  f"{config_mod.DEFAULT_SCHEDULE_HOURS}h", flush=True)
        return config_mod.DEFAULT_SCHEDULE_HOURS


# The most a tick may start late (a suspend, a busy host) and still run. A later one is
# dropped; the next is under an hour away.
MISFIRE_GRACE_S = 3599


def _run_scheduler(job) -> None:
    """Block on the hourly scheduler. Deliberately thin: the schedule rule, the tick and
    the `--run-now` sequencing are tested through `pass_due`, `pass_interval` and `main`;
    what is left here is wiring, tested against a fake `BlockingScheduler`.
    `job` (main's tick) decides at every firing whether a pass runs.
    """
    from apscheduler.schedulers.blocking import BlockingScheduler
    from apscheduler.triggers.cron import CronTrigger

    # Every hour, on the hour. `minute=0` is set EXPLICITLY: CronTrigger's default for a
    # field below the most significant one supplied happens to be 0, but that is a
    # field-ordering rule, not something readable at this call site, and the failure if
    # it ever changed is 60 ticks an hour.
    trigger = CronTrigger(minute=0)

    # basicConfig HERE, in the daemon branch only, so importing this module still
    # installs nothing. Without it APScheduler's misfire warnings, max-instances skips
    # and job tracebacks all fall to `logging.lastResort`: message only, level prefix, no
    # TIMESTAMP and no logger name. This is the handler the pass-skip warning wants.
    # It does NOT unify the streams: `lastResort` and a default `basicConfig` are both
    # StreamHandlers on stderr, and the pipeline still `print()`s to stdout. What this
    # buys is timestamps and provenance, which is what journald needs to interleave them.
    logging.basicConfig(level=logging.INFO,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    scheduler = BlockingScheduler()
    scheduler.add_job(
        job, trigger,
        # `max_instances` and `coalesce` are BOTH already APScheduler's defaults
        # (`BaseScheduler._configure`: `max_instances=1`, `coalesce=True`). They are
        # restated because each carries a cost if it ever silently changed — a second
        # concurrent pass re-spends paid quota, and un-coalesced catch-up would fire one
        # queued tick per missed hour after a suspend. Neither line changes behavior today.
        max_instances=1,
        coalesce=True,
        # THIS is the only non-default here. APScheduler's is ONE SECOND, so any tick the
        # host was busy through is dropped silently. After a suspend the missed ticks
        # coalesce into the newest, which is under an hour old, so one pass runs.
        misfire_grace_time=MISFIRE_GRACE_S,
    )

    scheduler.start()
