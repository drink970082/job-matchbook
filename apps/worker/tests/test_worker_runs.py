"""TDD for the worker_runs pass record (#247): one row per pass, stage counts, the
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
        rows = [dict(r) for r in conn.execute("SELECT * FROM worker_runs ORDER BY id")]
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
    dbfile = _boot(tmp_path / "a.db")
    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    run_pass(dbfile, provider_backend="ollama")
    [row] = _runs(dbfile)
    assert row["status"] == "ok" and row["error_category"] is None
    assert row["finished_at"] and row["started_at"]
    assert row["fetch_only"] == 0 and row["triage_enabled"] == 1  # triage runs on every pass
    assert row["counts"]["fetch"]["inserted"] == 2
    tally = row["counts"]["requirements"]
    assert tally["errors"] == 2 and tally["attempted"] == 2
    assert tally["errors_by_category"] == {"provider_unreachable": 2}


def test_a_pass_raising_midway_is_marked_failed_crashed_at_once(
        monkeypatch, tmp_path, offline):
    dbfile = _boot(tmp_path / "a.db")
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
    dbfile = _boot(tmp_path / "a.db")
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


def test_a_fetch_only_pass_records_its_mode_and_no_requirements(monkeypatch, tmp_path, offline):
    dbfile = _boot(tmp_path / "a.db")
    run.run_once(db_path=dbfile, env={}, fetch_only=True)
    [row] = _runs(dbfile)
    assert row["status"] == "ok" and row["fetch_only"] == 1
    assert set(row["counts"]) == {"fetch", "feed", "expire"}


def test_the_recorded_config_is_the_effective_one_and_never_a_secret(
        monkeypatch, tmp_path, offline):
    dbfile = _boot(tmp_path / "a.db", {"education": _MASTERS, "max_age_days": 14})
    monkeypatch.setattr(run, "make_extractor", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "_run_triage", lambda *_a, **_k: {"skipped": "no_profile"})
    monkeypatch.setattr(run, "in_container", lambda: True)
    env = {"PROVIDER_API_KEY": "sk-SECRET-screen", "OPENROUTER_API_KEY": "or-SECRET-jev",
           "PROVIDER_API_BASE_URL": "https://user:pw-SECRET@example.test/v1"}
    monkeypatch.setattr(run, "playwright_available", lambda: False)
    conn = db.connect(dbfile)
    conn.execute("INSERT INTO runtime_settings (id, browser_sources, pass_interval_hours, "
                 "feeds_enabled) VALUES (1, 1, 6, 0)")
    conn.commit()
    conn.close()
    run_pass(dbfile, env=env, provider_backend="api", provider_model="m-1",
             provider_base_url="https://llm-SECRET.example/v1",
             requirements_call_cap=7, requirements_workers=2, triage_limit=9,
             triage_spend_cap_usd=0.25, triage_backend="openrouter-native")
    [row] = _runs(dbfile)
    assert "SECRET" not in json.dumps(row)
    assert row["config"] == {
        "requirements": {"backend": "api", "model": "m-1", "effort": None, "limit": 7,
                   "workers": 2},
        "triage": {"backend": "openrouter-native", "limit": 9, "max_usd": "0.25"},
        "feeds": [], "browser_sources": True, "playwright": False, "max_age_days": 14,
        "schedule_hours": 6,
        "container": True,
        "uncapped": [],
    }
    assert row["triage_enabled"] == 1
    # The two postings that passed the requirements wait for triage, counted.
    assert row["counts"]["triage"] == {"skipped": "no_profile", "waiting": 2}


def test_the_recorded_max_age_days_is_the_profiles(monkeypatch, tmp_path, offline):
    dbfile = _boot(tmp_path / "a.db", False)
    conn = db.connect(dbfile)
    conn.execute("INSERT INTO candidate_profile (id, max_age_days, actor, updated_at) "
                 "VALUES (1, 3, 'web', '2026-11-20T00:00:00Z')")
    conn.commit()
    conn.close()
    run.run_once(db_path=dbfile, env={}, fetch_only=True)
    [row] = _runs(dbfile)
    assert row["config"]["max_age_days"] == 3


def test_triage_skip_reasons_follow_the_profile(monkeypatch):
    from ats_worker import profile
    assert run._run_triage_extract(None, None, extract=None, limit=1, model="m", now="x") == {
        "skipped": "no_profile"}
    no_role = profile.CandidateProfile()
    assert run._run_triage(None, no_role, key="k", limit=1,
                        max_usd=Decimal("1"), now="x") == {"skipped": "no_profile"}
    bad = profile.CandidateProfile(target_roles=("SWE",),
                                   custom_packs={"preference_pack": "{}", "yoe_pack": "{}"})
    assert run._run_triage_extract(None, bad, extract=None, limit=1, model="m", now="x") == {
        "skipped": "invalid_packs"}


def test_start_pass_abandons_only_running_rows(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    first = db.start_pass(conn, now=NOW, fetch_only=False, triage_enabled=False, config={})
    db.finish_pass(conn, first, now=NOW, counts={"fetch": {}})
    second = db.start_pass(conn, now=NOW, fetch_only=False, triage_enabled=False, config={})
    third = db.start_pass(conn, now=NOW, fetch_only=True, triage_enabled=False, config={})
    rows = {r["id"]: (r["status"], r["error_category"])
            for r in conn.execute("SELECT * FROM worker_runs")}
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
    killed = db.start_pass(conn, now=NOW, fetch_only=False, triage_enabled=False, config={})
    conn.close()
    _store_profile(dbfile, title_include="[1]")
    with pytest.raises(run.profile.ProfileError, match="title_include"):
        run_pass(dbfile, provider_backend="ollama")
    old, new = _runs(dbfile)
    assert old["id"] == killed and (old["status"], old["error_category"]) == (
        "failed", "abandoned")
    assert (new["status"], new["error_category"]) == ("failed", "profile_invalid")
    assert new["finished_at"] is not None and new["counts"] == {}
    assert new["config"]["requirements"] is None and new["config"]["max_age_days"] is None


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
    args = type("Args", (), {"db": dbfile, "fetch_only": False})()
    conn = db.connect(dbfile)
    bad = run.settings_mod.SettingsInvalid("pass_interval_hours", "must divide 24")
    run._record_startup_failure(conn, args, run.profile.ProfileError("bad"))
    run._record_startup_failure(conn, args, bad)
    db.finish_pass(conn, db.start_pass(conn, now=NOW, fetch_only=False, triage_enabled=False,
                                       config={}), now=NOW, counts={})
    run._record_startup_failure(conn, args, bad)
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
    assert db.last_pass_started(conn) is None
    old = db.start_pass(conn, now="2026-12-03T05:00:00.000Z", fetch_only=False,
                        triage_enabled=False, config={})
    db.finish_pass(conn, old, now="2026-12-03T05:10:00.000Z", counts={})
    new = db.start_pass(conn, now="2026-12-04T05:00:00.000Z", fetch_only=False,
                        triage_enabled=False, config={})
    db.fail_pass(conn, new, now="2026-12-04T05:00:01.000Z")
    assert db.last_pass_started(conn) == "2026-12-04T05:00:00.000Z"
    conn.close()


@pytest.mark.parametrize("category", ["settings_invalid", "profile_invalid"])
def test_a_pass_that_failed_before_any_work_is_not_counted(tmp_path, category):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    ok = db.start_pass(conn, now="2026-12-03T05:00:00.000Z", fetch_only=False,
                       triage_enabled=False, config={})
    db.finish_pass(conn, ok, now="2026-12-03T05:10:00.000Z", counts={})
    bad = db.start_pass(conn, now="2026-12-04T05:00:00.000Z", fetch_only=False,
                        triage_enabled=False, config={})
    db.fail_pass(conn, bad, now="2026-12-04T05:00:00.000Z", category=category)
    assert db.last_pass_started(conn) == "2026-12-03T05:00:00.000Z"
    conn.close()


def test_a_fetch_only_pass_counts_only_when_asked(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    run_id = db.start_pass(conn, now="2026-12-04T05:00:00.000Z", fetch_only=True,
                           triage_enabled=False, config={})
    db.finish_pass(conn, run_id, now="2026-12-04T05:01:00.000Z", counts={})
    assert db.last_pass_started(conn) == "2026-12-04T05:00:00.000Z"
    assert db.last_pass_started(conn, count_fetch_only=False) is None
    conn.close()


_NOW_EPOCH = 1796360400.0   # 2026-12-04T05:00:00Z, 00:00 America/New_York


def _daemon(monkeypatch, dbfile, tmp_path, clock):
    """Start the daemon on `dbfile` with the clock `clock["now"]`; return its tick."""
    ticks = []
    monkeypatch.setattr(run, "_run_scheduler", lambda job, hours: ticks.append(job))
    monkeypatch.setattr(run, "_clock", lambda: clock["now"])
    run.main(["--db", dbfile, "--env", str(tmp_path / "none.env")])
    return ticks[0]


def test_a_settings_invalid_launch_pass_does_not_skip_the_next_slot(monkeypatch, tmp_path):
    # A Docker install starts the worker before the provider is set: the launch pass
    # fails settings_invalid before any fetch. Five minutes later the 00:00 slot runs.
    dbfile = _boot(tmp_path / "a.db", profile=False)
    clock = {"now": _NOW_EPOCH - 300}
    tick = _daemon(monkeypatch, dbfile, tmp_path, clock)
    assert [r["error_category"] for r in _runs(dbfile)] == ["settings_invalid"]
    clock["now"] = _NOW_EPOCH
    monkeypatch.setattr(run, "_local_hour", lambda: 0)
    tick()
    assert [r["error_category"] for r in _runs(dbfile)] == ["settings_invalid"] * 2


def test_a_tick_runs_a_pass_until_the_first_counted_one(monkeypatch, tmp_path, offline):
    # A Docker install starts the worker before the provider is set, so its launch pass
    # fails settings_invalid. The off-slot ticks after it add no row and fetch nothing;
    # the first tick after the provider is set fetches, and once that pass is counted an
    # off-slot tick runs none.
    dbfile = _boot(tmp_path / "a.db", profile=False)
    fetched = []
    monkeypatch.setattr(run, "fetch_company", lambda *a, **_k: fetched.append(a) or [])
    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    monkeypatch.setattr(run, "_local_hour", lambda: 3)          # not a slot of 24h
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
    # The setup checklist sets the provider before the board: the first counted pass can
    # run on an empty watchlist. With no posting stored, the next tick fetches the board
    # once; the tick after runs none.
    dbfile = bootstrap_db(tmp_path / "a.db")
    _provider_set(dbfile)
    fetched = []
    monkeypatch.setattr(run, "fetch_company", lambda *a, **_k: fetched.append(a) or [])
    monkeypatch.setattr(run, "capture_usage", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    monkeypatch.setattr(run, "_local_hour", lambda: 3)          # not a slot of 24h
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
    # Past the first fetch, a newly added board waits for its slot like any other.
    conn = db.connect(_boot(tmp_path / "a.db", profile=False))
    assert db.first_fetch_owed(conn) is True
    db.upsert_postings(conn, [make_posting("1")], now=NOW)
    assert db.first_fetch_owed(conn) is False
    conn.close()


def test_a_board_whose_first_fetch_fails_is_not_retried_hourly(monkeypatch, tmp_path):
    dbfile = _boot(tmp_path / "a.db", profile=False)
    _provider_set(dbfile)

    def down(*_a, **_k):
        raise ConnectionError("board is down")

    monkeypatch.setattr(run, "fetch_company", down)
    monkeypatch.setattr(run, "capture_usage", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    monkeypatch.setattr(run, "_local_hour", lambda: 3)          # not a slot of 24h
    tick = _daemon(monkeypatch, dbfile, tmp_path, {"now": _NOW_EPOCH})
    assert len(_runs(dbfile)) == 1                              # the launch pass
    tick()
    tick()
    assert len(_runs(dbfile)) == 1


def test_a_pass_killed_mid_fetch_does_not_rerun_the_first_fetch_hourly(monkeypatch, tmp_path):
    # A pass started after the board was added and was killed before reaching it: no
    # posting is stored and the board has no fetch record, but that pass was the board's
    # first fetch. The board waits for its slot; it is not fetched at every tick.
    dbfile = _boot(tmp_path / "a.db", profile=False)
    _provider_set(dbfile)
    conn = db.connect(dbfile)
    db.start_pass(conn, now="2026-12-04T04:30:00.000Z", fetch_only=False,
                  triage_enabled=True, config={})               # killed: still `running`
    conn.close()
    fetched = []
    monkeypatch.setattr(run, "fetch_company", lambda *a, **_k: fetched.append(a) or [])
    monkeypatch.setattr(run, "capture_usage", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    monkeypatch.setattr(run, "_local_hour", lambda: 3)          # not a slot of 24h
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
    conn.execute("INSERT INTO worker_runs (started_at, status, config_json, counts_json) "
                 "VALUES ('not a time', 'ok', '{}', '{}')")
    conn.commit()
    conn.close()
    loops = []
    monkeypatch.setattr(run, "_start_check_loop", loops.append)
    monkeypatch.setattr(run, "run_once", lambda **_: pytest.fail("no pass may run"))
    monkeypatch.setattr(run, "_local_hour", lambda: 0)          # a slot
    tick = _daemon(monkeypatch, dbfile, tmp_path, {"now": _NOW_EPOCH})
    assert len(loops) == 2                                      # checks still answered
    assert "no pass at launch" in caplog.text and "not a time" in caplog.text
    caplog.clear()
    tick()
    assert "not a time" in caplog.text


@pytest.mark.parametrize("table,column", [("worker_runs", "started_at"),
                                          ("candidate_profile", "confirmed_at")])
def test_a_malformed_stored_time_at_a_tick_runs_no_pass_and_says_so(
        monkeypatch, tmp_path, caplog, table, column):
    dbfile = _boot(tmp_path / "a.db")
    conn = db.connect(dbfile)
    db.finish_pass(conn, db.start_pass(conn, now="2026-12-04T04:00:00.000Z", fetch_only=False,
                                       triage_enabled=True, config={}),
                   now="2026-12-04T04:01:00.000Z", counts={})
    db.record_board_health(conn, "greenhouse", "a", now="2026-12-04T04:00:30.000Z",
                           status="ok")
    conn.close()
    monkeypatch.setattr(run, "run_once", lambda **_: pytest.fail("no pass may run"))
    monkeypatch.setattr(run, "_local_hour", lambda: 0)          # a slot
    tick = _daemon(monkeypatch, dbfile, tmp_path, {"now": _NOW_EPOCH})
    conn = db.connect(dbfile)
    conn.execute(f"UPDATE {table} SET {column}='not a time'")
    conn.commit()
    conn.close()
    tick()
    assert "not a time" in caplog.text


def test_a_tick_records_a_repeated_settings_failure_once(monkeypatch, tmp_path, capsys):
    # No provider: the launch pass fails settings_invalid. The off-slot ticks after it
    # (the first fetch is owed, the profile is confirmed) do not add a row an hour; a
    # slot still runs and records it; the first tick after the provider is set runs.
    dbfile = _boot(tmp_path / "a.db")
    monkeypatch.setattr(run, "fetch_company", lambda *_a, **_k: [])
    monkeypatch.setattr(run, "capture_usage", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "make_extractor", _dead_backend)
    monkeypatch.setattr(run, "_local_hour", lambda: 3)          # not a slot of 24h
    tick = _daemon(monkeypatch, dbfile, tmp_path, {"now": _NOW_EPOCH})
    tick()
    tick()
    assert [r["error_category"] for r in _runs(dbfile)] == ["settings_invalid"]
    capsys.readouterr()
    monkeypatch.setattr(run, "_local_hour", lambda: 0)          # the slot
    tick()
    assert [r["error_category"] for r in _runs(dbfile)] == ["settings_invalid"] * 2
    assert "no off-slot pass" not in capsys.readouterr().out
    monkeypatch.setattr(run, "_local_hour", lambda: 3)
    _provider_set(dbfile)
    tick()
    assert [r["status"] for r in _runs(dbfile)] == ["failed", "failed", "ok"]


def test_a_tick_records_a_repeated_profile_failure_once(monkeypatch, tmp_path):
    # Provider set, the stored profile malformed: the newest row is profile_invalid and an
    # off-slot tick that would fail the same way adds none; fixing the profile runs one.
    dbfile = _boot(tmp_path / "a.db", profile=False)
    _provider_set(dbfile)
    _store_profile(dbfile, title_include="[1]")
    conn = db.connect(dbfile)
    db.fail_pass(conn, db.start_pass(conn, now="2026-12-04T04:00:00.000Z", fetch_only=False,
                                     triage_enabled=True, config={}),
                 now="2026-12-04T04:00:00.000Z", category="profile_invalid")
    conn.close()
    passes = []
    monkeypatch.setattr(run, "run_once", lambda **_: passes.append(1))   # the launch pass
    monkeypatch.setattr(run, "_local_hour", lambda: 3)          # not a slot of 24h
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
    db.finish_pass(conn, db.start_pass(conn, now="2026-12-04T04:00:00.000Z", fetch_only=False,
                                       triage_enabled=False, config={}),
                   now="2026-12-04T04:01:00.000Z", counts={})
    db.record_board_health(conn, "greenhouse", "a", now="2026-12-04T04:00:30.000Z",
                           status="ok")                         # that pass fetched it
    conn.close()
    passes = []

    def fake_run_once(*, db_path, **_):
        c = db.connect(db_path)
        db.finish_pass(c, db.start_pass(c, now=run._now(), fetch_only=False,
                                        triage_enabled=True, config={}),
                       now=run._now(), counts={})
        c.close()
        passes.append(1)

    monkeypatch.setattr(run, "run_once", fake_run_once)
    monkeypatch.setattr(run, "_local_hour", lambda: 3)          # not a slot of 24h
    clock = {"now": _NOW_EPOCH}
    tick = _daemon(monkeypatch, dbfile, tmp_path, clock)
    assert passes == []                                         # a pass 1h ago, unconfirmed
    tick()
    assert passes == []
    conn = db.connect(dbfile)
    conn.execute("UPDATE candidate_profile SET confirmed_at='2026-12-04T05:30:00.000Z'")
    conn.commit()
    conn.close()
    monkeypatch.setattr(run, "_now", lambda: "2026-12-04T06:00:00.000Z")  # the pass starts
    tick()
    assert passes == [1]
    tick()
    assert passes == [1]


def test_an_unknown_failure_category_is_stored_as_crashed(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    run_id = db.start_pass(conn, now=NOW, fetch_only=False, triage_enabled=False, config={})
    db.fail_pass(conn, run_id, now=NOW, category="something else")
    assert conn.execute("SELECT error_category FROM worker_runs").fetchone()[0] == "crashed"


def test_the_pass_record_is_written_under_the_pass_lock(monkeypatch, tmp_path, offline):
    # Moving the insert earlier keeps it inside the lock main() holds for the whole
    # pass: a second pass started while the row is written is refused.
    dbfile = _boot(tmp_path / "a.db")
    real_start = db.start_pass
    seen: list = []

    def start_pass(conn, **kw):
        with pytest.raises(run.PassInProgress):
            with run.pass_lock(db_path=dbfile):
                pass
        seen.append(True)
        return real_start(conn, **kw)

    monkeypatch.setattr(run.db, "start_pass", start_pass)
    run.main(["--once", "--fetch-only", "--db", dbfile, "--env", str(tmp_path / "none.env")])
    assert seen == [True]
    [row] = _runs(dbfile)
    assert row["status"] == "ok"


# --- the feed download is wrapped (#323) -------------------------------------

def test_a_failed_feed_download_is_recorded_and_the_pass_goes_on(
        monkeypatch, tmp_path, offline):
    dbfile = _boot(tmp_path / "a.db")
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
    assert {"expire", "requirements", "triage"} <= set(row["counts"])  # and the rest of the pass


def test_a_pass_records_itself_only_under_the_lock_and_abandons_a_dead_pass(
        monkeypatch, tmp_path, offline):
    # Two passes never overlap (F66): the lock is taken in main() only, and start_pass
    # marks every `running` row abandoned on that assumption. Drive a real pass through
    # main(): start_pass must find the lock for this db already held, and the row a
    # killed pass left `running` must come out abandoned.
    dbfile = _boot(tmp_path / "applications.db")
    conn = db.connect(dbfile)
    dead = db.start_pass(conn, now=NOW, fetch_only=True, triage_enabled=False, config={})
    conn.close()
    real_start_pass = db.start_pass
    held: list = []

    def start_pass_under_the_lock(conn, **kw):
        with pytest.raises(run.PassInProgress):
            with run.pass_lock(db_path=dbfile):
                pass
        held.append(True)
        return real_start_pass(conn, **kw)

    monkeypatch.setattr(run.db, "start_pass", start_pass_under_the_lock)
    run.main(["--once", "--fetch-only", "--db", dbfile, "--env", str(tmp_path / "none.env")])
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
    dbfile = _boot(tmp_path / "a.db")
    _feed_on(dbfile, '["Software"]')
    run.run_once(db_path=dbfile, env={}, fetch_only=True)
    boards["a"].append("4")                       # a second pass inserts one more
    run.run_once(db_path=dbfile, env={}, fetch_only=True)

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
        "boards_attempted": 2, "boards_failed": 1, "listed": 5, "dropped_title": 1,
        "dropped_age": 1, "cut": 1, "cut_by_reason": {"location": 1},
        "bodyless": 1, "detail_failed": 0, "inactive": 0, "already_stored": 0,
        "closed_by_absence": 0, "inserted": 2,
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

    def fetch_fn(source, slug, name, *, keep, now):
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
        health = conn.execute("SELECT last_fetch_status, last_bodyless FROM watched_companies")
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
    assert counts == {"checked": 2, "closed": 1, "inconclusive": 0}


def test_run_requirements_counts_disqualifications_by_check(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    db.upsert_postings(conn, [make_posting("a"), make_posting("b")], now=NOW)

    def requirements_fn(posting):
        if posting["external_id"] == "a":
            return {"disqualified": True, "disqualification_reason": "x",
                    "requirements": {"degree": {"pass": False}, "location": {"pass": False}}}
        return {"disqualified": False, "requirements": {"degree": {"pass": True}}}

    tally = pipeline.run_requirements(conn, now=NOW, requirements_fn=requirements_fn, extract=None,
                                backend="none", model=None, effort=None)
    assert tally["disqualified_by_reason"] == {"degree": 1, "location": 1}
    assert tally["errors_by_category"] == {}


def test_run_triage_counts_errors_by_category(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    db.upsert_postings(conn, [make_posting("a", posted_at=NOW[:10])], now=NOW)
    pid = conn.execute("SELECT id FROM job_postings").fetchone()[0]
    db.save_requirements(conn, pid, state="complete", result={"requirements": {}, "candidate_hash": candidate_hash(None)},
                      error_category=None, backend="none", model=None, effort=None,
                      evaluator_version="v", now=NOW)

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
    (_HTTPError(500), "provider_error"),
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


@pytest.mark.parametrize("stderr,category", [
    ("Error: Not logged in. Run `codex login`.", "provider_auth"),
    ("401 Unauthorized: token expired", "provider_auth"),
    ("You've hit your usage limit. Try again later.", "quota_exhausted"),
    ("rate limit exceeded", "quota_exhausted"),
    ("error: unexpected status 429 Too Many Requests", "quota_exhausted"),
    ("HTTP/1.1 401", "provider_auth"),
    ("segfault", None),
    # JD text echoed into stderr must not read as a cause.
    ("Benefits: 401(k) match, sales quota attainment, login to our portal", None),
    ("We offer a 401k and 429 days of PTO", None),
    # Only the last lines count: an early echo of the prompt is ignored.
    ("not logged in\n" + "context\n" * 6 + "segfault", None),
])
def test_cli_failures_are_categorized_from_stderr(stderr, category):
    def runner(cmd, **_):
        return subprocess.CompletedProcess(cmd, 1, stdout="", stderr=stderr)
    with pytest.raises(ModelResponseError) as info:
        backends._run_cli(runner, ["codex"], "prompt", 5, "codex extract")
    assert info.value.category == category


def test_a_categorized_requirements_failure_is_stored_on_the_requirements(tmp_path):
    from ats_worker.requirements import evaluate_requirements
    posting = make_posting("a")

    def extract(prompt, schema):
        raise _HTTPError(401)

    out = evaluate_requirements(posting, extract=extract, candidate={"highest_degree": "Master's"})
    assert out["provider_error_category"] == "provider_auth"
    conn = db.connect(bootstrap_db(tmp_path / "a.db"))
    db.upsert_postings(conn, [posting], now=NOW)
    pid = conn.execute("SELECT id FROM job_postings").fetchone()[0]
    db.save_requirements(conn, pid, state="provider_error", result=None,
                      error_category="provider_auth", backend="api", model="m",
                      effort=None, evaluator_version="v", now=NOW)


# --- daemon startup -----------------------------------------------------------

@pytest.mark.parametrize("has_table,drop,fix", [
    (True, None, None),
    (False, "DROP TABLE worker_runs", "make db-push"),    # a DB pushed before #247
    (False, "ALTER TABLE triage_verdicts DROP COLUMN failed_attempts", "make db-push"),  # #317
])
def test_the_daemon_refuses_to_start_on_a_schema_it_does_not_write(
        has_table, drop, fix, monkeypatch, tmp_path):
    import sqlite3
    dbfile = _boot(tmp_path / "a.db")
    if drop:
        with sqlite3.connect(dbfile) as raw:
            raw.execute(drop)
    started = []
    monkeypatch.setattr(run, "_run_scheduler", lambda job, hours: started.append(hours))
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


def test_a_pass_on_a_schema_it_does_not_write_writes_nothing(tmp_path):
    """A database the schema push has not reached fails the pass before its first write: no
    pass record, no fetch."""
    import sqlite3
    dbfile = _boot(tmp_path / "a.db")
    with sqlite3.connect(dbfile) as raw:
        raw.execute("ALTER TABLE triage_verdicts DROP COLUMN failed_attempts")
    with pytest.raises(SystemExit, match="make db-push"):
        run.run_once(db_path=dbfile, env={}, fetch_only=True)
    conn = db.connect(dbfile)
    assert conn.execute("SELECT COUNT(*) FROM worker_runs").fetchone()[0] == 0
    assert conn.execute("SELECT COUNT(*) FROM job_postings").fetchone()[0] == 0
