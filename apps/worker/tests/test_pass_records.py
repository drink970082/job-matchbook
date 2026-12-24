"""TDD for the pass_records pass record (#247): one row per pass, stage counts, the
effective runtime config without secrets, and closed provider-failure categories."""
from __future__ import annotations

import json
import subprocess
from decimal import Decimal

import pytest

from ats_worker import db, pipeline, run
from ats_worker.triage import TriageError
from ats_worker.requirements import backends, candidate_hash
from ats_worker.requirements.errors import ModelResponseError, provider_failure_category
from tests._helpers import (
    NOW, bootstrap_db, insert_boards, make_posting, run_pass, store_settings, write_profile)


def _boot(path, profile=None) -> str:
    """A database with one watchlist board (greenhouse/a) and a candidate profile with one
    requirement (a master's degree), or `profile`'s columns, or none when it is False."""
    dbfile = bootstrap_db(path)
    conn = db.connect(dbfile)
    insert_boards(conn, [{"source": "greenhouse", "slug": "a", "name": "A"}])
    if profile is not False:
        write_profile(conn, **(profile or {"education": _MASTERS}))
    conn.close()
    return dbfile


_MASTERS = [{"degree": "master's", "field": ""}]


def _feed_on(dbfile, categories=None) -> None:
    """The Simplify feed is a stored runtime setting (#252)."""
    store_settings(dbfile, feeds_enabled=1, feed_categories=categories)


def _runs(dbfile) -> list[dict]:
    conn = db.connect(dbfile)
    try:
        rows = [dict(r) for r in conn.execute("SELECT * FROM pass_records ORDER BY id")]
    finally:
        conn.close()
    for r in rows:
        r["config"] = json.loads(r["config_json"])
        r["counts"] = json.loads(r["counts_json"])
    return rows


@pytest.fixture
def offline(monkeypatch):
    """Fake every network seam run_once wires: boards list two postings, nothing is
    re-checked, quota capture is a no-op."""
    monkeypatch.setattr(run, "fetch_company", lambda source, slug, name, **_: [
        make_posting("1"), make_posting("2")])
    monkeypatch.setattr(run, "fetch_one_company", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "capture_usage", lambda *_a, **_k: None)


def _dead_backend(*_a, **_k):
    def extract(prompt, schema):
        raise ConnectionRefusedError("ollama is not running")
    return extract


def test_a_pass_with_a_failing_provider_backend_records_ok_with_errors_counted(
        monkeypatch, tmp_path, offline):
    dbfile = _boot(tmp_path / "a.db", {"target_roles": ["Engineer"]})
    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    run_pass(dbfile, provider_backend="ollama")
    [row] = _runs(dbfile)
    assert row["status"] == "ok" and row["error_category"] is None
    assert row["finished_at"] and row["started_at"]
    assert row["counts"]["fetch"]["inserted"] == 2
    tally = row["counts"]["triage"]
    assert tally["errors"] == 2 and tally["attempted"] == 2
    assert tally["errors_by_category"] == {"provider_unreachable": 2}


def test_a_pass_raising_midway_is_marked_failed_crashed_at_once(
        monkeypatch, tmp_path, offline):
    dbfile = _boot(tmp_path / "a.db", {"target_roles": ["Engineer"]})
    monkeypatch.setattr(run, "make_extractor", _dead_backend)

    def boom(*_a, **_k):
        raise RuntimeError("worker killed mid-pass")

    monkeypatch.setattr(run.pipeline, "run_expire", boom)
    with pytest.raises(RuntimeError, match="killed mid-pass"):
        run_pass(dbfile, provider_backend="ollama")
    [dead] = _runs(dbfile)
    assert (dead["status"], dead["error_category"]) == ("failed", "crashed")
    assert dead["finished_at"] is not None
    assert dead["counts"]["fetch"]["inserted"] == 2   # stages before the crash are kept


def test_a_pass_stopped_by_sigint_is_marked_failed_at_once(monkeypatch, tmp_path, offline):
    # The compose worker stops with SIGINT (docker-compose.yml stop_signal): Python raises
    # KeyboardInterrupt mid-pass, and the pass record closes instead of staying running.
    dbfile = _boot(tmp_path / "a.db", {"target_roles": ["Engineer"]})
    monkeypatch.setattr(run, "make_extractor", _dead_backend)

    def stop(*_a, **_k):
        raise KeyboardInterrupt

    monkeypatch.setattr(run.pipeline, "run_expire", stop)
    with pytest.raises(KeyboardInterrupt):
        run_pass(dbfile, provider_backend="ollama")
    [dead] = _runs(dbfile)
    assert (dead["status"], dead["error_category"]) == ("failed", "crashed")
    assert dead["finished_at"] is not None


def test_a_crash_that_cannot_mark_the_row_still_raises_the_original(
        monkeypatch, tmp_path, offline):
    dbfile = _boot(tmp_path / "a.db")

    def boom(*_a, **_k):
        raise RuntimeError("original")

    monkeypatch.setattr(run.pipeline, "run_expire", boom)
    monkeypatch.setattr(run.db, "fail_pass", lambda *_a, **_k: 1 / 0)
    with pytest.raises(RuntimeError, match="original"):
        run_pass(dbfile, provider_backend="ollama")
    [dead] = _runs(dbfile)
    assert dead["status"] == "running"   # the next pass marks it abandoned


def test_the_recorded_config_is_the_effective_one_and_never_a_secret(
        monkeypatch, tmp_path, offline):
    dbfile = _boot(tmp_path / "a.db", {"education": _MASTERS, "max_age_days": 14})
    monkeypatch.setattr(run, "make_extractor", lambda *_a, **_k: lambda *_: {})
    monkeypatch.setattr(run, "_run_triage_extract", lambda *_a, **_k: {"skipped": "no_profile"})
    monkeypatch.setattr(run, "in_container", lambda: True)
    for name, value in {"PROVIDER_API_KEY": "sk-SECRET-screen", "OPENROUTER_API_KEY": "or-SECRET-jev",
                        "PROVIDER_API_BASE_URL": "https://user:pw-SECRET@example.test/v1"}.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(run, "playwright_available", lambda: False)
    conn = db.connect(dbfile)
    conn.execute("INSERT INTO runtime_settings (id, browser_sources, pass_interval_hours, "
                 "feeds_enabled) VALUES (1, 1, 6, 0)")
    conn.commit()
    conn.close()
    run_pass(dbfile, provider_backend="api", provider_model="m-1",
             provider_base_url="https://llm-SECRET.example/v1", triage_limit=9)
    [row] = _runs(dbfile)
    assert "SECRET" not in json.dumps(row)
    assert row["config"] == {
        "triage": {"backend": "api", "model": "m-1", "effort": None, "limit": 9, "max_usd": None},
        "feeds": [], "browser_sources": True, "playwright": False, "max_age_days": 14, "title_include": [], "title_exclude": [],
        "schedule_hours": 6,
        "container": True,
        "uncapped": [],
    }
    # The two postings that passed the requirements wait for triage, counted.
    assert row["counts"]["triage"] == {"skipped": "no_profile", "waiting": 2}


def test_the_recorded_max_age_days_is_the_profiles(monkeypatch, tmp_path, offline):
    dbfile = _boot(tmp_path / "a.db", False)
    conn = db.connect(dbfile)
    conn.execute("INSERT INTO candidate_profile (id, max_age_days, actor, updated_at) "
                 "VALUES (1, 3, 'web', '2026-11-20T00:00:00Z')")
    conn.commit()
    conn.close()
    run_pass(dbfile, provider_backend="ollama")
    [row] = _runs(dbfile)
    assert row["config"]["max_age_days"] == 3


def test_triage_skip_reasons_follow_the_profile(monkeypatch):
    from ats_worker import profile
    no_role = profile.CandidateProfile()
    assert run._run_triage_extract(None, no_role, extract=None, limit=1, model="m", now="x") == {
        "skipped": "no_profile"}
    assert run._run_triage(None, no_role, key="k", limit=1,
                        max_usd=Decimal("1"), now="x") == {"skipped": "no_profile"}


def test_start_pass_abandons_only_running_rows(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    first = db.start_pass(conn, now=NOW, config={})
    db.finish_pass(conn, first, now=NOW, counts={"fetch": {}})
    second = db.start_pass(conn, now=NOW, config={})
    third = db.start_pass(conn, now=NOW, config={})
    rows = {r["id"]: (r["status"], r["error_category"])
            for r in conn.execute("SELECT * FROM pass_records")}
    assert rows == {first: ("ok", None), second: ("failed", "abandoned"),
                    third: ("running", None)}


# --- an early raise leaves a record (#323) -----------------------------------

def _store_profile(dbfile, **columns):
    conn = db.connect(dbfile)
    cols = {"id": 1, "actor": "web", "updated_at": "2026-11-20T00:00:00Z", **columns}
    conn.execute(f"INSERT INTO candidate_profile ({','.join(cols)}) "
                 f"VALUES ({','.join('?' * len(cols))})", tuple(cols.values()))
    conn.commit()
    conn.close()


def test_a_malformed_profile_fails_the_pass_on_its_record_and_still_abandons(
        monkeypatch, tmp_path, offline):
    # The profile is read before anything is fetched. The row is inserted before it, so a
    # broken profile is a `failed` row with its category, not a pass that left no trace;
    # start_pass still marks a killed pass's `running` row abandoned on the way.
    dbfile = _boot(tmp_path / "a.db", False)
    conn = db.connect(dbfile)
    killed = db.start_pass(conn, now=NOW, config={})
    conn.close()
    _store_profile(dbfile, title_include="[1]")
    with pytest.raises(run.profile.ProfileError, match="title_include"):
        run_pass(dbfile, provider_backend="ollama")
    old, new = _runs(dbfile)
    assert old["id"] == killed and (old["status"], old["error_category"]) == (
        "failed", "abandoned")
    assert (new["status"], new["error_category"]) == ("failed", "profile_invalid")
    assert new["finished_at"] is not None and new["counts"] == {}
    assert new["config"]["triage"] is None and new["config"]["max_age_days"] is None


def _start_daemon(monkeypatch, dbfile, tmp_path):
    monkeypatch.setattr(run, "_run_scheduler",
                        lambda *_a, **_k: pytest.fail("the daemon must not schedule"))
    run.main(["--db", dbfile, "--env", str(tmp_path / "none.env")])


def _bad_interval(monkeypatch):
    """A startup check that fails: the stored pass interval is unusable."""
    def fail(*_a, **_k):
        raise run.settings_mod.SettingsInvalid("pass_interval_hours", "must divide 24")
    monkeypatch.setattr(run, "pass_interval", fail)


def test_a_daemon_whose_startup_check_fails_leaves_a_failed_row(monkeypatch, tmp_path):
    dbfile = _boot(tmp_path / "a.db")
    _bad_interval(monkeypatch)
    monkeypatch.setattr(run, "in_container", lambda: True)
    with pytest.raises(run.settings_mod.SettingsInvalid):
        _start_daemon(monkeypatch, dbfile, tmp_path)
    [row] = _runs(dbfile)
    assert (row["status"], row["error_category"]) == ("failed", "settings_invalid")
    # Recorded before any setting resolves, so the web still hides the subscription CLIs.
    assert row["config"]["container"] is True


def test_a_daemon_restart_loop_records_its_startup_failure_once(monkeypatch, tmp_path):
    # systemd Restart=always repeats the same failure every 30 s: one row, not thousands.
    dbfile = _boot(tmp_path / "a.db")
    _bad_interval(monkeypatch)
    for _ in range(3):
        with pytest.raises(run.settings_mod.SettingsInvalid):
            _start_daemon(monkeypatch, dbfile, tmp_path)
    assert [(r["status"], r["error_category"]) for r in _runs(dbfile)] == [
        ("failed", "settings_invalid")]


def test_a_different_startup_failure_or_a_pass_in_between_records_again(
        monkeypatch, tmp_path):
    dbfile = _boot(tmp_path / "a.db")
    conn = db.connect(dbfile)
    bad = run.settings_mod.SettingsInvalid("pass_interval_hours", "must divide 24")
    run._record_startup_failure(conn, dbfile, run.profile.ProfileError("bad"))
    run._record_startup_failure(conn, dbfile, bad)
    db.finish_pass(conn, db.start_pass(conn, now=NOW, config={}), now=NOW, counts={})
    run._record_startup_failure(conn, dbfile, bad)
    conn.close()
    assert [(r["status"], r["error_category"]) for r in _runs(dbfile)] == [
        ("failed", "profile_invalid"), ("failed", "settings_invalid"), ("ok", None),
        ("failed", "settings_invalid")]


def test_a_daemon_startup_failure_is_not_recorded_while_a_pass_holds_the_lock(
        monkeypatch, tmp_path):
    # The live pass owns the record; the daemon still exits with its own error.
    dbfile = _boot(tmp_path / "a.db")
    _bad_interval(monkeypatch)
    with run.pass_lock(db_path=dbfile):
        with pytest.raises(run.settings_mod.SettingsInvalid):
            _start_daemon(monkeypatch, dbfile, tmp_path)
    assert _runs(dbfile) == []


def test_the_launch_rule_reads_the_newest_start_whatever_its_status(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    assert run.last_counted_start(conn) is None
    old = db.start_pass(conn, now="2026-12-03T05:00:00.000Z", config={})
    db.finish_pass(conn, old, now="2026-12-03T05:10:00.000Z", counts={})
    new = db.start_pass(conn, now="2026-12-04T05:00:00.000Z", config={})
    db.fail_pass(conn, new, now="2026-12-04T05:00:01.000Z")
    assert run.last_counted_start(conn) == "2026-12-04T05:00:00.000Z"
    conn.close()


@pytest.mark.parametrize("category", ["settings_invalid", "profile_invalid"])
def test_a_pass_that_failed_before_any_work_is_not_counted(tmp_path, category):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    ok = db.start_pass(conn, now="2026-12-03T05:00:00.000Z", config={})
    db.finish_pass(conn, ok, now="2026-12-03T05:10:00.000Z", counts={})
    bad = db.start_pass(conn, now="2026-12-04T05:00:00.000Z", config={})
    db.fail_pass(conn, bad, now="2026-12-04T05:00:00.000Z", category=category)
    assert run.last_counted_start(conn) == "2026-12-03T05:00:00.000Z"
    conn.close()


_NOW_EPOCH = 1796360400.0   # 2026-12-04T05:00:00Z, 00:00 America/New_York


def _daemon(monkeypatch, dbfile, tmp_path, clock):
    """Start the daemon on `dbfile` with the clock `clock["now"]`; return its tick."""
    ticks = []
    monkeypatch.setattr(run, "_run_scheduler", ticks.append)
    monkeypatch.setattr(run, "_clock", lambda: clock["now"])
    run.main(["--db", dbfile, "--env", str(tmp_path / "none.env")])
    return ticks[0]


def test_a_tick_runs_a_pass_until_the_first_counted_one(monkeypatch, tmp_path, offline):
    # The profile is confirmed and no provider is stored, so the launch pass fails
    # settings_invalid. The ticks after it add no row and fetch nothing; the first
    # tick after the provider is set fetches, and once that pass is counted a tick within
    # the interval runs none.
    dbfile = _boot(tmp_path / "a.db")
    fetched = []
    monkeypatch.setattr(run, "fetch_company", lambda *a, **_k: fetched.append(a) or [])
    monkeypatch.setattr(run, "capture_usage", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    tick = _daemon(monkeypatch, dbfile, tmp_path, {"now": _NOW_EPOCH})
    tick()
    tick()
    assert [r["error_category"] for r in _runs(dbfile)] == ["settings_invalid"]
    assert fetched == []
    conn = db.connect(dbfile)
    conn.execute("INSERT INTO runtime_settings (id, provider_backend) VALUES (1, 'ollama')")
    conn.commit()
    conn.close()
    tick()
    assert [r["status"] for r in _runs(dbfile)][1:] == ["ok"] and len(fetched) == 1
    tick()
    assert len(_runs(dbfile)) == 2


def _provider_set(dbfile) -> None:
    conn = db.connect(dbfile)
    conn.execute("INSERT INTO runtime_settings (id, provider_backend) VALUES (1, 'ollama')")
    conn.commit()
    conn.close()


def test_a_board_added_after_the_first_pass_is_fetched_at_the_next_tick(
        monkeypatch, tmp_path):
    # A new install, nothing set up and no provider (#552): the launch pass counts, on an
    # empty watchlist. With no posting stored, the next tick fetches the board once; the
    # tick after runs none.
    dbfile = bootstrap_db(tmp_path / "a.db")
    fetched = []
    monkeypatch.setattr(run, "fetch_company", lambda *a, **_k: fetched.append(a) or [])
    monkeypatch.setattr(run, "capture_usage", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    tick = _daemon(monkeypatch, dbfile, tmp_path, {"now": _NOW_EPOCH})
    tick()
    assert [r["status"] for r in _runs(dbfile)] == ["ok"] and fetched == []
    conn = db.connect(dbfile)
    insert_boards(conn, [{"source": "greenhouse", "slug": "a", "name": "A",
                          "created_at": run._now()}])
    conn.close()
    tick()
    assert len(_runs(dbfile)) == 2 and len(fetched) == 1
    tick()
    assert len(_runs(dbfile)) == 2


def test_a_stored_posting_ends_the_first_fetch_rule(tmp_path):
    # Past the first fetch, a newly added board waits for the interval like any other.
    conn = db.connect(_boot(tmp_path / "a.db", profile=False))
    assert run.first_fetch_owed(conn) is True
    db.upsert_postings(conn, [make_posting("1")], now=NOW)
    assert run.first_fetch_owed(conn) is False
    conn.close()


def test_a_board_whose_first_fetch_fails_is_not_retried_hourly(monkeypatch, tmp_path):
    dbfile = _boot(tmp_path / "a.db", profile=False)
    _provider_set(dbfile)

    def down(*_a, **_k):
        raise ConnectionError("board is down")

    monkeypatch.setattr(run, "fetch_company", down)
    monkeypatch.setattr(run, "capture_usage", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    tick = _daemon(monkeypatch, dbfile, tmp_path, {"now": _NOW_EPOCH})
    assert len(_runs(dbfile)) == 1                              # the launch pass
    tick()
    tick()
    assert len(_runs(dbfile)) == 1


def test_a_pass_killed_mid_fetch_does_not_rerun_the_first_fetch_hourly(monkeypatch, tmp_path):
    # A pass started after the board was added and was killed before reaching it: no
    # posting is stored and the board has no fetch record, but that pass was the board's
    # first fetch. The board waits for the interval; it is not fetched at every tick.
    dbfile = _boot(tmp_path / "a.db", profile=False)
    _provider_set(dbfile)
    conn = db.connect(dbfile)
    db.start_pass(conn, now="2026-12-04T04:30:00.000Z", config={})   # killed: still `running`
    conn.close()
    fetched = []
    monkeypatch.setattr(run, "fetch_company", lambda *a, **_k: fetched.append(a) or [])
    monkeypatch.setattr(run, "capture_usage", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    tick = _daemon(monkeypatch, dbfile, tmp_path, {"now": _NOW_EPOCH})
    tick()
    tick()
    assert len(_runs(dbfile)) == 1 and fetched == []


def test_a_malformed_pass_start_at_launch_runs_no_pass_and_the_daemon_stays_up(
        monkeypatch, tmp_path, caplog):
    # Data integrity: a start time that does not parse is not "no pass ever ran" (which
    # would run a pass at launch, and a catch-up at every tick while it sorts newest).
    # The daemon stays up (connection tests and board checks are still answered), runs
    # no pass, and logs the value at launch and at each tick.
    dbfile = _boot(tmp_path / "a.db")
    _provider_set(dbfile)
    conn = db.connect(dbfile)
    conn.execute("INSERT INTO pass_records (started_at, status, config_json, counts_json) "
                 "VALUES ('not a time', 'ok', '{}', '{}')")
    conn.commit()
    conn.close()
    loops = []
    monkeypatch.setattr(run, "_start_check_loop", loops.append)
    monkeypatch.setattr(run, "run_once", lambda **_: pytest.fail("no pass may run"))
    tick = _daemon(monkeypatch, dbfile, tmp_path, {"now": _NOW_EPOCH})
    assert len(loops) == 3                                      # checks still answered
    assert "no pass at launch" in caplog.text and "not a time" in caplog.text
    caplog.clear()
    tick()
    assert "not a time" in caplog.text


@pytest.mark.parametrize("table,column", [("pass_records", "started_at"),
                                          ("candidate_profile", "confirmed_at")])
def test_a_malformed_stored_time_at_a_tick_runs_no_pass_and_says_so(
        monkeypatch, tmp_path, caplog, table, column):
    dbfile = _boot(tmp_path / "a.db")
    conn = db.connect(dbfile)
    db.finish_pass(conn, db.start_pass(conn, now="2026-12-04T04:00:00.000Z", config={}),
                   now="2026-12-04T04:01:00.000Z", counts={})
    db.record_board_health(conn, "greenhouse", "a", now="2026-12-04T04:00:30.000Z",
                           status="ok")
    conn.close()
    monkeypatch.setattr(run, "run_once", lambda **_: pytest.fail("no pass may run"))
    tick = _daemon(monkeypatch, dbfile, tmp_path, {"now": _NOW_EPOCH})
    conn = db.connect(dbfile)
    conn.execute(f"UPDATE {table} SET {column}='not a time'")
    conn.commit()
    conn.close()
    tick()
    assert "not a time" in caplog.text


def test_a_repeated_settings_failure_is_recorded_once_and_ends_when_it_is_fixed(
        monkeypatch, tmp_path, capsys):
    # No provider: the launch pass fails settings_invalid. No tick and no restart after it
    # adds a row, past the interval either; the first tick after the provider is set runs.
    dbfile = _boot(tmp_path / "a.db")
    monkeypatch.setattr(run, "fetch_company", lambda *_a, **_k: [])
    monkeypatch.setattr(run, "capture_usage", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    clock = {"now": _NOW_EPOCH}
    _daemon(monkeypatch, dbfile, tmp_path, clock)
    assert "no pass is expected until the problem above is fixed" in capsys.readouterr().out
    tick = _daemon(monkeypatch, dbfile, tmp_path, clock)            # a restart
    for _ in range(30):
        clock["now"] += 3600
        tick()
    assert [r["error_category"] for r in _runs(dbfile)] == ["settings_invalid"]
    assert "the last pass failed settings_invalid and the next one would too" in \
        capsys.readouterr().out
    _provider_set(dbfile)
    tick()
    assert [r["status"] for r in _runs(dbfile)] == ["failed", "ok"]


def test_a_tick_records_a_repeated_profile_failure_once(monkeypatch, tmp_path):
    # Provider set, the stored profile malformed: the newest row is profile_invalid and an
    # tick that would fail the same way adds none; fixing the profile runs one.
    dbfile = _boot(tmp_path / "a.db", profile=False)
    _provider_set(dbfile)
    _store_profile(dbfile, title_include="[1]")
    conn = db.connect(dbfile)
    db.fail_pass(conn, db.start_pass(conn, now="2026-12-04T04:00:00.000Z", config={}),
                 now="2026-12-04T04:00:00.000Z", category="profile_invalid")
    conn.close()
    passes = []
    monkeypatch.setattr(run, "run_once", lambda **_: passes.append(1))   # the launch pass
    tick = _daemon(monkeypatch, dbfile, tmp_path, {"now": _NOW_EPOCH})
    passes.clear()
    tick()
    assert passes == []
    conn = db.connect(dbfile)
    conn.execute("UPDATE candidate_profile SET title_include='[]'")
    conn.commit()
    conn.close()
    tick()
    assert passes == [1]


def test_confirming_the_profile_runs_one_pass_at_the_next_tick(monkeypatch, tmp_path):
    dbfile = _boot(tmp_path / "a.db", profile=False)
    conn = db.connect(dbfile)
    write_profile(conn, confirmed=False, education=_MASTERS)
    db.finish_pass(conn, db.start_pass(conn, now="2026-12-04T04:00:00.000Z", config={}),
                   now="2026-12-04T04:01:00.000Z", counts={})
    db.record_board_health(conn, "greenhouse", "a", now="2026-12-04T04:00:30.000Z",
                           status="ok")                         # that pass fetched it
    conn.close()
    passes = []

    def fake_run_once(*, db_path, **_):
        c = db.connect(db_path)
        db.finish_pass(c, db.start_pass(c, now=run._now(), config={}),
                       now=run._now(), counts={})
        c.close()
        passes.append(1)

    monkeypatch.setattr(run, "run_once", fake_run_once)
    clock = {"now": _NOW_EPOCH}
    tick = _daemon(monkeypatch, dbfile, tmp_path, clock)
    assert passes == []                                         # a pass 1h ago, unconfirmed
    tick()
    assert passes == []
    conn = db.connect(dbfile)
    conn.execute("UPDATE candidate_profile SET confirmed_at='2026-12-04T05:30:00.000Z'")
    conn.commit()
    conn.close()
    clock["now"] += 3600                                        # 06:00, the next tick
    tick()
    assert passes == [1]
    tick()
    assert passes == [1]


def test_a_pass_before_confirmation_records_its_dry_run_and_the_next_tick_catches_up(
        monkeypatch, tmp_path, offline):
    # Through the daemon, with the real pass: before the confirmation it collects, records
    # both stages as skipped with the dry run, and counts for the schedule like any pass.
    dbfile = _boot(tmp_path / "a.db", profile=False)
    _provider_set(dbfile)
    conn = db.connect(dbfile)
    write_profile(conn, confirmed=False, education=_MASTERS, locations=["USA"], target_roles=["Engineer"])
    conn.close()
    monkeypatch.setattr(run, "make_extractor", lambda *_a, **_k: pytest.fail("a provider was built"))
    clock = {"now": _NOW_EPOCH}
    tick = _daemon(monkeypatch, dbfile, tmp_path, clock)
    clock["now"] += 3600
    tick()
    [row] = _runs(dbfile)                                       # the launch pass alone
    assert (row["status"], row["error_category"], row["started_at"]) == (
        "ok", None, "2026-12-04T05:00:00.000Z")
    assert row["finished_at"] is not None
    assert set(row["counts"]) == {"fetch", "feed", "closures", "requirements", "triage"}
    assert row["counts"]["fetch"]["inserted"] == 2
    assert row["counts"]["requirements"] == {
        "skipped": "profile not confirmed", "checked": 2, "would_cut": 0,
        "would_cut_by_reason": {}}
    assert row["counts"]["triage"] == {"skipped": "profile not confirmed"}
    # The provider triage would use is recorded, as on every pass.
    assert row["config"]["triage"]["backend"] == "ollama"

    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    conn = db.connect(dbfile)
    conn.execute("UPDATE candidate_profile SET confirmed_at='2026-12-04T06:30:00.000Z'")
    conn.commit()
    conn.close()
    clock["now"] += 3600
    tick()
    _, caught_up = _runs(dbfile)
    assert caught_up["started_at"] == "2026-12-04T07:00:00.000Z"
    assert caught_up["counts"]["triage"]["attempted"] == 2


def test_an_unknown_failure_category_is_stored_as_crashed(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    run_id = db.start_pass(conn, now=NOW, config={})
    db.fail_pass(conn, run_id, now=NOW, category="something else")
    assert conn.execute("SELECT error_category FROM pass_records").fetchone()[0] == "crashed"


def test_the_pass_record_is_written_under_the_pass_lock(monkeypatch, tmp_path, offline):
    # Moving the insert earlier keeps it inside the lock main() holds for the whole
    # pass: a second pass started while the row is written is refused.
    dbfile = _boot(tmp_path / "a.db")
    _provider_set(dbfile)
    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    real_start = db.start_pass
    seen: list = []

    def start_pass(conn, **kw):
        with pytest.raises(run.PassInProgress):
            with run.pass_lock(db_path=dbfile):
                pass
        seen.append(True)
        return real_start(conn, **kw)

    monkeypatch.setattr(run.db, "start_pass", start_pass)
    run.main(["--once", "--db", dbfile, "--env", str(tmp_path / "none.env")])
    assert seen == [True]
    [row] = _runs(dbfile)
    assert row["status"] == "ok"


# --- the feed download is wrapped (#323) -------------------------------------

def test_a_failed_feed_download_is_recorded_and_the_pass_goes_on(
        monkeypatch, tmp_path, offline):
    dbfile = _boot(tmp_path / "a.db", {"target_roles": ["Engineer"]})
    monkeypatch.setattr(run, "make_extractor", _dead_backend)

    class ReadTimeout(Exception):
        pass

    def dead_feed(**_):
        raise ReadTimeout("raw.githubusercontent.com timed out")

    monkeypatch.setattr(run.simplify, "fetch", dead_feed)
    _feed_on(dbfile)
    run_pass(dbfile, provider_backend="ollama")
    [row] = _runs(dbfile)
    assert (row["status"], row["error_category"]) == ("ok", None)
    assert row["counts"]["feed"]["simplify"]["download_failed"] == "timeout"
    assert row["counts"]["fetch"]["inserted"] == 2          # the boards ran
    assert {"closures", "requirements", "triage"} <= set(row["counts"])  # and the rest of the pass


def test_a_pass_records_itself_only_under_the_lock_and_abandons_a_dead_pass(
        monkeypatch, tmp_path, offline):
    # Two passes never overlap (F66): the lock is taken in main() only, and start_pass
    # marks every `running` row abandoned on that assumption. Drive a real pass through
    # main(): start_pass must find the lock for this db already held, and the row a
    # killed pass left `running` must come out abandoned.
    dbfile = _boot(tmp_path / "applications.db")
    conn = db.connect(dbfile)
    dead = db.start_pass(conn, now=NOW, config={})
    conn.close()
    _provider_set(dbfile)
    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    real_start_pass = db.start_pass
    held: list = []

    def start_pass_under_the_lock(conn, **kw):
        with pytest.raises(run.PassInProgress):
            with run.pass_lock(db_path=dbfile):
                pass
        held.append(True)
        return real_start_pass(conn, **kw)

    monkeypatch.setattr(run.db, "start_pass", start_pass_under_the_lock)
    run.main(["--once", "--db", dbfile, "--env", str(tmp_path / "none.env")])
    assert held == [True]
    rows = {r["id"]: (r["status"], r["error_category"]) for r in _runs(dbfile)}
    assert rows[dead] == ("failed", "abandoned")
    assert [v for k, v in rows.items() if k != dead] == [("ok", None)]


def test_every_posting_a_pass_inserts_carries_the_pass_started_at(
        monkeypatch, tmp_path, offline):
    # The intake funnel joins a pass to its postings on created_at = started_at (F67;
    # intake-funnel.ts). A clock that ticks on every read makes
    # any insert that takes its own timestamp land outside the join. Both insert paths
    # run: the watchlist board and the feed.
    ticks = iter(range(1, 3600))

    def tick() -> str:
        n = next(ticks)
        return f"2026-12-01T00:{n // 60:02d}:{n % 60:02d}.000Z"

    monkeypatch.setattr(run, "_now", tick)
    boards = {"a": ["1", "2"], "feedco": ["3"]}
    monkeypatch.setattr(run, "fetch_company", lambda source, slug, name, **_: [
        make_posting(i) for i in boards.get(slug, [])])
    listing = {"url": "https://boards.greenhouse.io/feedco/jobs/3",
               "title": "Software Engineer", "active": True, "category": "Software"}
    monkeypatch.setattr(run.simplify, "fetch", lambda **_: [listing])
    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    dbfile = _boot(tmp_path / "a.db")
    _feed_on(dbfile, '["Software"]')
    run_pass(dbfile, provider_backend="ollama")
    boards["a"].append("4")                       # a second pass inserts one more
    run_pass(dbfile)

    conn = db.connect(dbfile)
    created = [r[0] for r in conn.execute("SELECT created_at FROM job_postings")]
    conn.close()
    runs = _runs(dbfile)
    inserted = [r["counts"]["fetch"]["inserted"] + r["counts"]["feed"]["simplify"]["inserted"]
                for r in runs]
    assert inserted == [3, 1]                     # both paths inserted in pass one
    assert [created.count(r["started_at"]) for r in runs] == inserted
    assert len(created) == sum(inserted)


# --- stage tallies ---------------------------------------------------------

def test_run_fetch_counts_every_drop_by_cause(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    listing = [
        make_posting("ok"),
        make_posting("title", job_title="Sales Manager"),
        make_posting("old", posted_at="2020-01-01"),
        make_posting("far", location="Berlin, Germany"),
        make_posting("blank", description=""),
    ]

    def fetch_fn(source, slug, name, **_):
        if slug == "down":
            raise RuntimeError("board is down")
        return [dict(p) for p in listing]

    companies = [{"source": "greenhouse", "slug": "a", "name": "A"},
                 {"source": "greenhouse", "slug": "down", "name": "D"}]
    counts: dict = {}
    inserted = pipeline.run_fetch(
        conn, companies, ["engineer"], now=NOW, fetch_fn=fetch_fn, max_age_days=30,
        candidate={"locations": ["Remote"]}, counts=counts)
    assert inserted == 2   # ok + the location discard
    assert counts == {
        "boards_total": 2, "boards_attempted": 2, "boards_failed": 1, "listed": 5, "dropped_title": 1,
        "titled_within": {"14": 3, "30": 3, "60": 3}, "dropped_title_examples": ["Sales Manager"],
        "dropped_age": 1, "cut": 1, "cut_by_reason": {"location": 1},
        "bodyless": 1, "detail_failed": 0, "inactive": 0, "already_stored": 0,
        "closed_by_absence": 0, "closed_inactive": 0, "inserted": 2,
    }
    # The next pass lists the same two stored postings again.
    again: dict = {}
    pipeline.run_fetch(
        conn, companies, ["engineer"], now=NOW, fetch_fn=fetch_fn, max_age_days=30,
        candidate={"locations": ["Remote"]}, counts=again)
    assert (again["inserted"], again["already_stored"]) == (0, 2)
    for c in (counts, again):
        assert c["listed"] == sum(c[k] for k in (
            "dropped_title", "dropped_age", "bodyless", "detail_failed", "inactive",
            "already_stored", "inserted"))


def test_titled_within_counts_each_listing_once_whatever_the_age_limit(tmp_path):
    # The setup page offers 14, 30 and 60 days from the one fetch, made under any of them.
    ages = {"d1": "2026-06-30", "d20": "2026-06-11", "d50": "2026-05-12", "d90": "2026-04-02", "undated": None}
    listing = [make_posting(i, posted_at=at) for i, at in ages.items()] + [make_posting("t", job_title="Chef")]

    def stubs_first(source, slug, name, *, keep, **_):
        return [dict(p) for p in listing if keep(p) == "hydrate"]

    for source, fetch_fn in (("greenhouse", lambda *a, **_: [dict(p) for p in listing]),
                             ("smartrecruiters", stubs_first)):
        for limit in (14, 60, 0):
            conn = db.connect(bootstrap_db(tmp_path / f"{source}{limit}.db"))
            counts: dict = {}
            pipeline.run_fetch(conn, [{"source": source, "slug": "a", "name": "A"}], ["engineer"],
                               now="2026-07-01T00:00:00.000Z", fetch_fn=fetch_fn, max_age_days=limit, counts=counts)
            conn.close()
            assert counts["titled_within"] == {"14": 2, "30": 3, "60": 4}, (source, limit)
            assert counts["dropped_title_examples"] == ["Chef"]


def test_the_dropped_title_examples_put_first_what_an_exclude_word_dropped(tmp_path):
    titles = [f"Chef {n}" for n in range(6)] + ["Staff Engineer", "Engineer"]
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    counts: dict = {}
    pipeline.run_fetch(conn, [{"source": "greenhouse", "slug": "a", "name": "A"}], ["engineer"], now=NOW,
                       title_exclude=["staff"], counts=counts,
                       fetch_fn=lambda *a, **_: [make_posting(t, job_title=t) for t in titles])
    assert counts["dropped_title_examples"] == ["Staff Engineer", "Chef 0", "Chef 1", "Chef 2", "Chef 3"]


def test_run_fetch_reports_after_each_board_and_a_failed_one_leaves_nothing_behind(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    counts: dict = {}
    seen = []

    def fetch_fn(source, slug, name, *, keep, **_):
        keep(make_posting(slug, job_title=f"Chef {slug}"))
        if slug == "down":
            raise RuntimeError("board is down")
        return []

    pipeline.run_fetch(conn, [{"source": "smartrecruiters", "slug": s, "name": s} for s in ("a", "down", "b")],
                       ["engineer"], now=NOW, fetch_fn=fetch_fn, counts=counts,
                       progress=lambda: seen.append((counts["boards_attempted"], counts["boards_total"])))
    assert seen == [(1, 3), (2, 3), (3, 3)]
    assert counts["dropped_title_examples"] == ["Chef a", "Chef b"]


def test_a_board_that_fails_after_gating_stubs_leaves_no_partial_tally(tmp_path):
    # Its drops were counted by the stub gate, but its `listed` never was: without the
    # reset the intake funnel would drop more listings than it saw (#248).
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))

    def fetch_fn(source, slug, name, *, keep, **_):
        keep(make_posting("title", job_title="Sales Manager"))
        keep(make_posting("old", posted_at="2020-01-01"))
        raise RuntimeError("429 on the next page")

    counts: dict = {}
    pipeline.run_fetch(conn, [{"source": "smartrecruiters", "slug": "s", "name": "S"}],
                       ["engineer"], now=NOW, fetch_fn=fetch_fn, max_age_days=30,
                       counts=counts)
    assert (counts["boards_attempted"], counts["boards_failed"], counts["listed"],
            counts["dropped_title"], counts["dropped_age"]) == (1, 1, 0, 0, 0)


def test_closures_a_failing_board_already_made_stay_counted(tmp_path, monkeypatch):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    monkeypatch.setattr(db, "record_board_listing", lambda *_a, **_k: 4)
    monkeypatch.setattr(db, "upsert_postings", lambda *_a, **_k: 1 / 0)
    counts: dict = {}
    pipeline.run_fetch(conn, [{"source": "greenhouse", "slug": "a", "name": "A"}], ["engineer"],
                       now=NOW, candidate={"locations": ["Remote"]}, counts=counts,
                       fetch_fn=lambda *_a, **_k: [make_posting("1", location="Berlin, Germany")])
    assert (counts["closed_by_absence"], counts["listed"], counts["boards_failed"]) == (4, 0, 1)
    assert (counts["cut"], counts["cut_by_reason"]) == (0, {})


def test_run_fetch_counts_a_listed_posting_whose_detail_says_closed(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))

    def fetch_fn(source, slug, name, *, keep, inactive, **_):
        keep(make_posting("ok"))
        keep(make_posting("gone"))
        inactive.append("gone")
        return [make_posting("ok")]

    counts: dict = {}
    pipeline.run_fetch(conn, [{"source": "smartrecruiters", "slug": "s", "name": "S"}],
                       ["engineer"], now=NOW, fetch_fn=fetch_fn, counts=counts)
    assert (counts["listed"], counts["inactive"], counts["detail_failed"],
            counts["inserted"]) == (2, 1, 0, 1)


def test_run_fetch_counts_id_less_stubs_and_lost_details(tmp_path):
    # workday's parse_stub carries no external_id, so `listed` must count gate calls,
    # and a stub the gate passed whose detail GET failed comes back as nothing.
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    stubs = [{"job_title": "Software Engineer", "location": "Remote"},
             {"job_title": "Software Engineer II", "location": "Remote"},
             {"job_title": "Sales Manager", "location": "Remote"},
             {"job_title": "Account Executive", "location": "Remote"}]

    def fetch_fn(source, slug, name, *, keep, now, stopped):
        passed = [s for s in stubs if keep(s) != "drop"]
        return [make_posting("w1")] if passed else []   # the second detail GET failed

    counts: dict = {}
    pipeline.run_fetch(conn, [{"source": "workday", "slug": "t/d/s", "name": "W"}],
                       ["engineer"], now=NOW, fetch_fn=fetch_fn, counts=counts)
    assert (counts["listed"], counts["dropped_title"], counts["detail_failed"],
            counts["inserted"]) == (4, 2, 1, 1)


def test_run_fetch_counts_stub_gate_drops_by_cause(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    stubs = [make_posting("ok"), make_posting("title", job_title="Sales Manager"),
             make_posting("old", posted_at="2020-01-01")]

    def fetch_fn(source, slug, name, *, keep, **_):
        return [dict(s) for s in stubs if keep(s) != "drop"]

    from ats_worker.fetch import STUB_GATE_SOURCES
    source = sorted(STUB_GATE_SOURCES - {"browser"})[0]
    counts: dict = {}
    pipeline.run_fetch(conn, [{"source": source, "slug": "s", "name": "S"}], ["engineer"],
                       now=NOW, fetch_fn=fetch_fn, max_age_days=30, counts=counts)
    assert (counts["listed"], counts["dropped_title"], counts["dropped_age"],
            counts["inserted"]) == (3, 1, 1, 1)


def test_run_feed_counts_listings_drops_resolution_and_inserts(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    db.upsert_postings(conn, [make_posting("7")], now=NOW)
    gh = "https://boards.greenhouse.io/acme/jobs/"
    listings = [
        {"url": gh + "1", "title": "Software Engineer"},          # resolved + inserted
        {"url": gh + "2", "title": "Sales Lead"},                 # title
        {"url": "https://unknown.example/jobs/3", "title": "Data Engineer"},  # unresolved
        {"url": gh + "4", "title": "Engineer", "gate": "no"},     # feed's own gate
        {"url": "", "title": "Engineer"},                         # no url
        {"url": gh + "1", "title": "Software Engineer"},          # duplicate id
        {"url": gh + "7", "title": "Engineer"},                   # already stored
        {"url": gh + "8", "title": "Engineer"},                   # board no longer lists it
        {"url": "https://jobs.lever.co/x/9", "title": "Engineer"},  # list fetch fails
    ]

    def resolve(url):
        if "greenhouse" in url:
            return ("greenhouse", "acme", url.rsplit("/", 1)[1])
        if "lever" in url:
            return ("lever", "x", "9")
        return None

    def fetch_fn(source, slug, name):
        if source == "lever":
            raise RuntimeError("board down")
        return [make_posting("1"), make_posting("7")]

    counts: dict = {}
    inserted = pipeline.run_feed(
        conn, now=NOW, feed_fn=lambda: listings, keep_categories=[],
        prefilter_fn=lambda xs, _c: [x for x in xs if x.get("gate") != "no"],
        resolve_fn=resolve, classify_fn=lambda url: "unsupported_host",
        fetch_fn=fetch_fn, title_filter=["engineer"], counts=counts)
    assert inserted == 1
    assert counts == {
        "listings": 9, "prefilter_dropped": 1, "dropped_title": 1, "dropped_age": 0,
        "no_url": 1, "unresolved_by_reason": {"unsupported_host": 1, "list_fetch_failed": 1},
        "duplicate": 1, "already_stored": 1, "not_on_board": 1, "resolved": 1,
        "dropped_age_board": 0, "cut": 0, "inserted": 1}
    buckets = ("prefilter_dropped", "dropped_title", "dropped_age", "no_url", "duplicate",
               "already_stored", "not_on_board", "resolved")
    assert counts["listings"] == sum(counts[k] for k in buckets) + \
        sum(counts["unresolved_by_reason"].values())


def test_a_bodyless_feed_posting_is_rejected_like_a_board_one(tmp_path):
    # One validator on every insert path (#323): the feed's per-board fetch used to keep
    # every surfaced id it found, body or not, and store it to be checked blind.
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    blank = {**make_posting("1", description="  "),
             "job_url": "https://boards.greenhouse.io/acme/jobs/1"}
    fetch_fn = lambda *_a, **_k: [dict(blank), make_posting("2")]  # noqa: E731

    board: dict = {}
    pipeline.run_fetch(conn, [{"source": "greenhouse", "slug": "acme", "name": "Acme"}],
                       [], now=NOW, fetch_fn=fetch_fn, counts=board)
    conn.execute("DELETE FROM job_postings")
    feed: dict = {}
    gh = "https://boards.greenhouse.io/acme/jobs/"
    pipeline.run_feed(
        conn, now=NOW, keep_categories=[], prefilter_fn=lambda xs, _c: xs,
        feed_fn=lambda: [{"url": gh + "1", "title": "Engineer", "company_name": "Acme"},
                         {"url": gh + "2", "title": "Engineer", "company_name": "Acme"}],
        resolve_fn=lambda url: ("greenhouse", "acme", url.rsplit("/", 1)[1]),
        fetch_fn=fetch_fn, counts=feed)

    assert (board["bodyless"], board["inserted"]) == (1, 1)
    assert (feed["unresolved_by_reason"], feed["resolved"], feed["inserted"]) == (
        {"empty_description": 1}, 1, 1)
    assert [r[0] for r in conn.execute("SELECT external_id FROM job_postings")] == ["2"]


def test_every_kind_of_unresolved_listing_is_counted_and_tried_again_each_pass(tmp_path):
    # Nothing but the pass record remembers a listing that could not be read (#412): it is
    # counted on every pass, and stored on the first one that can read it.
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    listings = [{"url": url, "title": "Engineer", "company_name": "Acme"} for url in (
        "https://unknown.example/jobs/1",                      # no adapter
        "https://acme.wd5.myworkdayjobs.com/External",         # no job in the URL
        "https://acme.example/careers?gh_jid=3",               # no board token in the URL
        "https://jobs.lever.co/acme/4",                        # the board list fails
        "https://jobs.ashbyhq.com/acme/5",                     # listed without a description
        "https://jobs.jobvite.com/acme/job/6",                 # the detail call gives nothing
        "https://jobs.jobvite.com/acme/job/7",                 # the detail call raises
        "https://jobs.jobvite.com/acme/job/8",                 # a detail without a description
    )]
    healed = False

    def fetch_fn(source, slug, name):
        if source == "lever" and not healed:
            raise RuntimeError("board down")
        ext = {"lever": "4", "ashby": "5", "greenhouse": "3"}[source]
        return [make_posting(ext, source=source, description="a full description" if healed else "")]

    def detail_fetch_fn(source, slug, ext, name):
        if healed:
            return make_posting(ext, source=source)
        if ext == "7":
            raise RuntimeError("listing down")
        return make_posting(ext, source=source, description="") if ext == "8" else None

    def feed() -> dict:
        counts: dict = {}
        pipeline.run_feed(
            conn, now=NOW, keep_categories=[], prefilter_fn=lambda xs, _c: xs,
            feed_fn=lambda: listings, fetch_fn=fetch_fn, detail_fetch_fn=detail_fetch_fn,
            resolve_embedded_fn=lambda url: ("greenhouse", "acme", "3") if healed else None,
            counts=counts)
        return counts

    for _ in range(2):
        counts = feed()
        assert counts["unresolved_by_reason"] == {
            "unsupported_host": 2, "embedded_greenhouse": 1, "list_fetch_failed": 1,
            "empty_description": 2, "detail_fetch_failed": 2}
        assert (counts["listings"], counts["resolved"], counts["inserted"]) == (8, 0, 0)
    healed = True
    counts = feed()
    assert counts["unresolved_by_reason"] == {"unsupported_host": 2}
    assert (counts["listings"], counts["resolved"], counts["inserted"]) == (8, 6, 6)


def test_a_bodyless_board_posting_is_counted_each_pass_and_stored_once_it_has_a_body(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    insert_boards(conn, [{"source": "greenhouse", "slug": "acme", "name": "Acme"}])
    body = ""

    def fetch() -> dict:
        counts: dict = {}
        pipeline.run_fetch(
            conn, db.get_watchlist(conn), None, now=NOW, counts=counts,
            fetch_fn=lambda *_a, **_k: [make_posting("1", description=body),
                                        make_posting("2", description=body, job_url=""),
                                        make_posting("3")])
        health = conn.execute("SELECT last_fetch_status, last_bodyless FROM watchlist")
        assert tuple(health.fetchone()) == ("ok", counts["bodyless"])
        return {k: counts[k] for k in ("listed", "bodyless", "already_stored", "inserted")}

    assert fetch() == {"listed": 3, "bodyless": 2, "already_stored": 0, "inserted": 1}
    assert fetch() == {"listed": 3, "bodyless": 2, "already_stored": 1, "inserted": 0}
    body = "a full description"
    assert fetch() == {"listed": 3, "bodyless": 0, "already_stored": 1, "inserted": 2}


def test_run_expire_counts_checked_and_closed(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    db.upsert_postings(conn, [make_posting("a", source="smartrecruiters"),
                              make_posting("b", source="smartrecruiters")], now=NOW)

    class Gone(Exception):
        response = type("R", (), {"status_code": 404})()

    def detail(source, slug, ext, name):
        if ext == "a":
            raise Gone()
        return make_posting(ext)

    counts: dict = {}
    assert pipeline.run_expire(conn, now=NOW, detail_fetch_fn=detail, counts=counts) == 1
    assert counts == {"checked": 2, "closed": 1, "inconclusive": 0, "walled": 0, "company_unread": 0}


def test_run_requirements_counts_cuts_by_check(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    db.upsert_postings(conn, [make_posting("a"), make_posting("b")], now=NOW)

    def requirements_fn(posting, *, candidate):
        if posting["external_id"] == "a":
            return {"disqualified": True, "disqualification_reason": "x",
                    "requirements": {"degree": {"pass": False}, "location": {"pass": False}}}
        return {"disqualified": False, "requirements": {"degree": {"pass": True}}}

    tally = pipeline.run_requirements(conn, now=NOW, requirements_fn=requirements_fn)
    assert tally["cut_by_reason"] == {"degree": 1, "location": 1}


def test_run_triage_counts_errors_by_category(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    db.upsert_postings(conn, [make_posting("a", posted_at=NOW[:10])], now=NOW)
    pid = conn.execute("SELECT id FROM job_postings").fetchone()[0]
    db.save_requirements(conn, pid, result={"requirements": {}, "candidate_hash": candidate_hash(None)}, evaluator_version="v", now=NOW)

    def triage_fn(posting):
        raise TriageError("invalid_response")

    tally = pipeline.run_triage(conn, now=NOW, triage_fn=triage_fn, model="m",
                             limit=5, max_usd=Decimal("1"), candidate=None)
    assert tally["errors_by_category"] == {"invalid_response": 1}


# --- closed provider-failure categories --------------------------------------

class _HTTPError(Exception):
    def __init__(self, status):
        super().__init__(f"HTTP {status}")
        self.response = type("R", (), {"status_code": status})()


@pytest.mark.parametrize("exc,category", [
    (_HTTPError(401), "provider_auth"),
    (_HTTPError(403), "provider_auth"),
    (_HTTPError(429), "quota_exhausted"),
    (_HTTPError(500), "provider_unreachable"),
    (_HTTPError(400), "provider_error"),
    (ConnectionRefusedError(), "provider_unreachable"),
    (type("ConnectionError", (OSError,), {})(), "provider_unreachable"),  # requests'
    (TimeoutError(), "timeout"),
    (FileNotFoundError(), "executable_missing"),
    (ModelResponseError("x", category="quota_exhausted"), "quota_exhausted"),
    (ValueError("anything"), "provider_error"),
])
def test_provider_failure_category_names_the_cause(exc, category):
    assert provider_failure_category(exc) == category


def test_provider_failure_category_follows_the_cause_chain():
    try:
        try:
            raise ConnectionRefusedError()
        except ConnectionRefusedError as inner:
            raise ModelResponseError("wrapped") from inner
    except ModelResponseError as exc:
        assert provider_failure_category(exc) == "provider_unreachable"


def _codex_category(prompt, after, *, echo=None, code=1):
    """The category of a codex call that fails with the stderr codex-cli prints: a header, the
    prompt word for word, then `after`."""
    stderr = f"OpenAI Codex\n--------\nuser\n{prompt if echo is None else echo}\n{after}"
    with pytest.raises(ModelResponseError) as info:
        backends.make_codex_extract(runner=lambda cmd, **_: subprocess.CompletedProcess(
            cmd, code, stdout="", stderr=stderr))(prompt, {})
    return info.value.category


@pytest.mark.parametrize("error,category", [
    ("Not logged in. Run `codex login`.", "provider_auth"),
    ("Your refresh token was revoked. Please log out and sign in again.", "provider_auth"),
    # As codex prints them for a 401, a 403, a 429 and a 500.
    ("unexpected status 401 Unauthorized: x, url: http://x/v1/responses", "provider_auth"),
    ("unexpected status 403 Forbidden: please log in, url: http://x/v1/responses", None),
    ("exceeded retry limit, last status: 429 Too Many Requests", "quota_exhausted"),
    ("unexpected status 500 Internal Server Error: please log in", "provider_unreachable"),
    ("You've hit your usage limit. Try again later.", "quota_exhausted"),
    ("Reconnecting... 5/5", None),
])
def test_a_failed_codex_call_names_its_cause(error, category):
    log = "2026-12-17T06:16:29Z ERROR codex_api::endpoint: failed to connect\n"
    assert _codex_category("the prompt", f"{log}ERROR: Reconnecting... 1/5\nERROR: {error}\n") \
        == category


ECHOED = ["Please log in to your account to apply.", "ERROR: Not logged in",
          "ERROR: unexpected status 401 Unauthorized", "Login required", "HTTP 401",
          "You've hit your usage limit", "ERROR: rate limit exceeded", "quota exceeded",
          "ERROR: exceeded retry limit, last status: 429 Too Many Requests"]


@pytest.mark.parametrize("phrase", ECHOED)
@pytest.mark.parametrize("after", ["", "ERROR: stream disconnected before completion"])
def test_echoed_text_never_names_the_cause_of_a_codex_failure(phrase, after):
    # The job description ends the prompt, so it stands right before the error, or last.
    for prompt in (f"Judge this.\n{phrase}", f"Judge this.\r\n{phrase}\r\n \n", f"{phrase}\rmore"):
        assert _codex_category(prompt, after) is None
    # The model's text, which can repeat a description.
    assert _codex_category("p", f"codex\n{phrase}\n{after}") is None
    assert _codex_category("p", f"thinking\n{phrase}\n{after}") is None
    # An echo that is not word for word cannot be told from codex's own lines: no cause.
    assert _codex_category(f"a  b\n{phrase}", after, echo=f"a b\n{phrase}") is None
    # The prompt twice, by a retry or by the model, whose own lines then follow the second.
    prompt = f"Judge this.\n{phrase}"
    assert _codex_category(prompt, f"{prompt}\n{after}") is None
    assert _codex_category(prompt, f"codex\n{prompt}\n{phrase}\n{after}") is None


LOG = ("2026-12-17T08:07:02Z ERROR codex_login::auth::manager: Failed to refresh token: x\n"
       "2026-12-17T08:07:02.123456Z  WARN rmcp::transport::worker: worker quit\n")
REASONING = "**Looking**\n\nsome thought\nERROR: Not logged in\n"


# As codex-cli 0.167.2 ends for SIGTERM, SIGKILL and SIGINT: the summary has no marker line.
@pytest.mark.parametrize("code,after", [(-15, ""), (-9, ""), (1, "turn interrupted\n")])
def test_a_reasoning_summary_never_names_the_cause_of_a_stopped_codex(code, after):
    assert _codex_category("the prompt", REASONING + after, code=code) is None
    # Also with log lines last, of codex or imitated by the model.
    assert _codex_category("the prompt", REASONING + after + LOG, code=code) is None
    assert _codex_category("the prompt", REASONING + LOG + after, code=code) is None


@pytest.mark.parametrize("error,category", [
    ("Your access token could not be refreshed because your refresh token was already used. "
     "Please log out and sign in again.", "provider_auth"),
    ("You\u2019ve hit your usage limit. Try again later.", "quota_exhausted"),
    ("stream disconnected before completion", None),
])
def test_codex_log_lines_after_its_error_do_not_hide_the_cause(error, category):
    assert _codex_category("the prompt", f"{REASONING}{LOG}ERROR: {error}\n{LOG}") == category


def test_an_echoed_prompt_that_ends_in_a_log_line_names_no_cause():
    prompt = f"Judge this.\nERROR: Not logged in\n{LOG}"
    for after in ("", LOG, prompt, prompt + LOG):
        assert _codex_category(prompt, after) is None


def test_codex_own_last_line_names_the_cause_after_a_reasoning_summary():
    limit = "ERROR: You\u2019ve hit your usage limit. Try again later.\n"
    assert _codex_category("the prompt", REASONING + limit * 2) == "quota_exhausted"
    assert _codex_category("the prompt", f"the prompt\n{limit}") == "quota_exhausted"


@pytest.mark.parametrize("indent", [None, 2])
def test_a_400_that_quotes_the_prompt_names_no_cause(indent):
    # codex prints the endpoint's body, with no status.
    body = json.dumps({"error": {"message": "Invalid input: 'please log in'"}}, indent=indent)
    assert _codex_category("the prompt", f"ERROR: {body}\n" * 2) is None


# --- daemon startup -----------------------------------------------------------

@pytest.mark.parametrize("has_table,drop,fix", [
    (True, None, None),
    (False, "ALTER TABLE watchlist RENAME COLUMN last_stored TO last_health", "make db-push"),
    (False, "ALTER TABLE triage_verdicts DROP COLUMN failed_attempts", "make db-push"),  # #317
    (False, "ALTER TABLE candidate_profile DROP COLUMN max_required_years", "make db-push"),  # #432
    (False, "ALTER TABLE candidate_profile DROP COLUMN min_base_salary", "make db-push"),  # #491
])
def test_the_daemon_refuses_to_start_on_a_schema_it_does_not_write(
        has_table, drop, fix, monkeypatch, tmp_path):
    import sqlite3
    dbfile = _boot(tmp_path / "a.db")
    if drop:
        with sqlite3.connect(dbfile) as raw:
            raw.execute(drop)
    started = []
    monkeypatch.setattr(run, "_run_scheduler", started.append)
    monkeypatch.setattr(run, "run_once", lambda **_k: None)   # the launch pass
    argv = ["--db", dbfile, "--env", str(tmp_path / "none.env")]
    if has_table:
        run.main(argv)
        assert started
    else:
        with pytest.raises(SystemExit) as info:
            run.main(argv)
        assert fix in str(info.value.code) and started == []


def test_a_database_from_before_v2_is_sent_to_v2_not_to_the_schema_push(tmp_path):
    """Before v2.0.0 the verdict tables had other names, so `make db-push` would drop them:
    the message says that first. A new, empty database is told to push."""
    import sqlite3
    old = sqlite3.connect(_boot(tmp_path / "old.db"))
    old.execute("ALTER TABLE requirements_verdicts RENAME TO job_screenings")
    for conn in (old, sqlite3.connect(tmp_path / "empty.db")):
        problem = db.schema_problem(conn)
        warning, push = problem.split(" For any other database, a new one included, ")
        assert 'A database from before v2.0.0 must go to v2.0.0 first (docs/SETUP.md, "Upgrading")' in warning
        assert "would drop its verdicts" in warning and "make db-push" not in warning
        assert push == "run `make db-push`"


@pytest.mark.parametrize("table", ["watchlist", "pass_records"])
def test_a_database_with_the_old_table_names_is_sent_to_the_upgrade_list(table, tmp_path):
    """From v2.0.0 to #389 the two tables had other names, so a push would drop them: the worker
    names the upgrade list and no command, and a pass writes nothing."""
    import sqlite3
    dbfile = _boot(tmp_path / "a.db")
    with sqlite3.connect(dbfile) as raw:
        raw.execute(f"ALTER TABLE {table} RENAME TO old_name")
        before = list(raw.iterdump())
    with pytest.raises(SystemExit) as info:
        run.run_once(db_path=dbfile)
    said = str(info.value.code)
    assert f"it has no {table} table" in said and "Do not push the schema" in said
    assert 'CHANGELOG.md, "Upgrading past the never-evaluated postings"' in said
    assert "make db-push" not in said
    with sqlite3.connect(dbfile) as raw:
        assert list(raw.iterdump()) == before


def test_a_pass_on_a_schema_it_does_not_write_writes_nothing(tmp_path):
    """A database the schema push has not reached fails the pass before its first write: no
    pass record, no fetch."""
    import sqlite3
    dbfile = _boot(tmp_path / "a.db")
    with sqlite3.connect(dbfile) as raw:
        raw.execute("ALTER TABLE triage_verdicts DROP COLUMN failed_attempts")
    with pytest.raises(SystemExit, match="make db-push"):
        run.run_once(db_path=dbfile)
    conn = db.connect(dbfile)
    assert conn.execute("SELECT COUNT(*) FROM pass_records").fetchone()[0] == 0
    assert conn.execute("SELECT COUNT(*) FROM job_postings").fetchone()[0] == 0
