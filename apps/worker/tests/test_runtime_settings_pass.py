"""The runtime settings store in a real pass (#252): read at every pass start, the stored
value beats a flag, an invalid or missing provider fails the pass as `settings_invalid`
before anything is fetched, and a stored key reaches only its provider."""
from __future__ import annotations

import inspect
import json
import os
from pathlib import Path

import pytest

from ats_worker import config as cfgmod
from ats_worker import db, run, settings
from ats_worker.mcp import read_repository
from ats_worker.mcp.read_repository import ReadOnlyATSRepository
from tests._helpers import bootstrap_db, make_posting

CFG = "companies:\n  - { source: greenhouse, slug: a, name: A }\n"
SENTINEL = "sk-SENTINEL-0123456789"


def _exec(dbfile, sql, params=()):
    conn = db.connect(dbfile)
    conn.execute(sql, params)
    conn.commit()
    conn.close()


def _store(dbfile, **columns):
    _exec(dbfile, "DELETE FROM runtime_settings")
    if columns:
        cols = {"id": 1, **columns}
        _exec(dbfile, f"INSERT INTO runtime_settings ({','.join(cols)}) "
                      f"VALUES ({','.join('?' * len(cols))})", tuple(cols.values()))


def _runs(dbfile):
    conn = db.connect(dbfile)
    rows = [dict(r) for r in conn.execute("SELECT * FROM worker_runs ORDER BY id")]
    conn.close()
    return rows


@pytest.fixture
def offline(monkeypatch):
    fetched = []
    monkeypatch.setattr(run, "fetch_company", lambda source, slug, name, **_: (
        fetched.append(slug) or [make_posting("1")]))
    monkeypatch.setattr(run, "fetch_one_company", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "capture_usage", lambda *_a, **_k: None)
    return fetched


@pytest.fixture
def screener(monkeypatch):
    built = []

    def make(backend, **kw):
        built.append((backend, kw))
        return None
    monkeypatch.setattr(run, "make_screener", make)
    return built


def _confirm_profile(dbfile):
    _exec(dbfile, "INSERT INTO candidate_profile (id, target_roles, actor, updated_at, "
                  "confirmed_at) VALUES (1, '[\"Software Engineer\"]', 'web', "
                  "'2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z')")


def test_a_stored_provider_beats_the_typed_flag_and_clearing_it_falls_back(
        tmp_path, offline, screener, capsys):
    dbfile = bootstrap_db(tmp_path / "a.db")
    _confirm_profile(dbfile)
    cfg = cfgmod.load_config(CFG)
    _store(dbfile, provider_backend="codex", requirements_call_cap=3)
    run.run_once(cfg, db_path=dbfile, env={}, screen_backend="ollama", screen_limit=40)
    out = capsys.readouterr().out
    assert "[settings] provider: the stored value overrides the flag" in out
    assert "[settings] requirements_call_cap: the stored value overrides" in out
    # The same process, the row cleared between passes: no restart, the flag is back.
    _store(dbfile)
    run.run_once(cfg, db_path=dbfile, env={}, screen_backend="ollama", screen_limit=40)
    assert "[settings]" not in capsys.readouterr().out
    first, second = (json.loads(r["config_json"]) for r in _runs(dbfile))
    assert (first["screen"]["backend"], first["screen"]["limit"]) == ("codex", 3)
    assert first["sources"]["provider"] == "db"
    assert (second["screen"]["backend"], second["screen"]["limit"]) == ("ollama", 40)
    assert second["sources"]["provider"] == "flag"
    assert [b for b, _ in screener] == ["codex", "ollama"]


def test_ignore_db_settings_runs_on_the_flags(tmp_path, offline, screener):
    dbfile = bootstrap_db(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _store(dbfile, provider_backend="codex")
    run.run_once(cfgmod.load_config(CFG), db_path=dbfile, env={}, screen_backend="ollama",
                 ignore_db_settings=True)
    assert [b for b, _ in screener] == ["ollama"]


def test_main_passes_ignore_db_settings_through(tmp_path, monkeypatch):
    seen = {}
    monkeypatch.setattr(run.config_mod, "load_config", lambda _path: cfgmod.Config())
    monkeypatch.setattr(run, "run_once", lambda cfg, **kw: seen.update(kw))
    env_file = tmp_path / ".env"
    env_file.write_text("")
    run.main(["--once", "--ignore-db-settings", "--screen-backend", "ollama",
              "--env", str(env_file), "--db", str(tmp_path / "d.db")])
    assert seen["ignore_db_settings"] is True


@pytest.mark.parametrize("stored", [{}, {"provider_backend": "api"},
                                    {"provider_backend": "codex", "requirements_call_cap": 0}])
def test_no_or_an_invalid_provider_fails_the_pass_before_any_fetch_or_call(
        tmp_path, offline, screener, stored):
    dbfile = bootstrap_db(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _store(dbfile, **stored)
    with pytest.raises(settings.SettingsInvalid):
        run.run_once(cfgmod.load_config(CFG), db_path=dbfile, env={})
    [row] = _runs(dbfile)
    assert (row["status"], row["error_category"]) == ("failed", "settings_invalid")
    assert offline == [] and screener == []


def test_a_hand_run_without_a_provider_exits_naming_the_setting(tmp_path, monkeypatch, offline):
    dbfile = bootstrap_db(tmp_path / "a.db")
    monkeypatch.delenv("SCREEN_BACKEND", raising=False)
    cfg = cfgmod.load_config(CFG)
    monkeypatch.setattr(run.config_mod, "load_config", lambda _path: cfg)
    env_file = tmp_path / ".env"
    env_file.write_text("")
    with pytest.raises(SystemExit, match="provider: no default provider"):
        run.main(["--once", "--env", str(env_file), "--db", dbfile])
    assert _runs(dbfile)[0]["error_category"] == "settings_invalid"


def test_a_daemon_slot_without_a_provider_logs_and_carries_on(tmp_path, monkeypatch, capsys):
    dbfile = bootstrap_db(tmp_path / "a.db")
    monkeypatch.delenv("SCREEN_BACKEND", raising=False)
    monkeypatch.setattr(run.config_mod, "load_config", lambda _path: cfgmod.Config())
    monkeypatch.setattr(run, "run_once", lambda *_a, **_k: (_ for _ in ()).throw(
        settings.SettingsInvalid("provider", "no default provider is set")))
    slots = []
    monkeypatch.setattr(run, "_run_scheduler", lambda job, _h: slots.append(job()))
    env_file = tmp_path / ".env"
    env_file.write_text("")
    run.main(["--env", str(env_file), "--db", dbfile])
    assert slots == [None]
    assert "[settings] the pass did not run: provider" in capsys.readouterr().out


@pytest.mark.parametrize("stored,ignore,expected", [
    ({"pass_interval_hours": 6}, False, 6), ({"pass_interval_hours": 6}, True, 24),
    ({}, False, 24), ({"pass_interval_hours": 5}, False, 24)])
def test_the_daemon_schedules_on_the_stored_interval(tmp_path, stored, ignore, expected):
    dbfile = bootstrap_db(tmp_path / "a.db")
    _store(dbfile, **stored)
    conn = db.connect(dbfile)
    # config.yaml's schedule_hours no longer applies (#252, decision A3): stored, else 24.
    cfg = cfgmod.load_config("companies: []\nschedule_hours: 12\n")
    assert run._daemon_interval(conn, cfg, ignore_db=ignore) == expected
    conn.close()


def test_a_fetch_only_pass_needs_no_provider(tmp_path, offline):
    dbfile = bootstrap_db(tmp_path / "a.db")
    run.run_once(cfgmod.load_config(CFG), db_path=dbfile, env={}, fetch_only=True)
    assert _runs(dbfile)[0]["status"] == "ok" and offline == ["a"]


def test_a_database_without_the_tables_runs_on_the_flags(tmp_path, offline, screener):
    dbfile = bootstrap_db(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _exec(dbfile, "DROP TABLE runtime_settings")
    _exec(dbfile, "DROP TABLE runtime_secrets")
    run.run_once(cfgmod.load_config(CFG), db_path=dbfile, env={}, screen_backend="ollama")
    assert [b for b, _ in screener] == ["ollama"]


# --- keys --------------------------------------------------------------------

def _store_key(dbfile, name, value, base_url):
    _exec(dbfile, "INSERT INTO runtime_secrets (name, value, base_url, updated_at) "
                  "VALUES (?, ?, ?, '2026-12-03T00:00:00Z')", (name, value, base_url))


def test_both_stages_on_one_provider_read_the_one_stored_key_and_never_os_environ(
        tmp_path, offline, monkeypatch):
    dbfile = bootstrap_db(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _store(dbfile, provider_backend="api", provider_model="m",
           provider_base_url=settings.OPENROUTER_BASE_URL, triage_backend="openrouter-native")
    _store_key(dbfile, "openrouter", SENTINEL, settings.OPENROUTER_BASE_URL)
    seen = {}

    def make(backend, *, env, **_kw):
        seen["screen_key"] = env.get("SCREEN_API_KEY")
        seen["in_os_environ"] = any(SENTINEL in v for v in os.environ.values())
        return None
    monkeypatch.setattr(run, "make_screener", make)
    monkeypatch.setattr(run, "_run_jev", lambda conn, prof, *, key, **_k: (
        seen.update(triage_key=key) or {"skipped": "no_api_key"}))
    run.run_once(cfgmod.load_config(CFG), db_path=dbfile, env={}, jev_enabled=True)
    assert seen == {"screen_key": SENTINEL, "in_os_environ": False, "triage_key": SENTINEL}
    assert SENTINEL not in json.dumps(_runs(dbfile))


def test_a_stage_on_another_provider_reads_that_providers_key(tmp_path, offline, monkeypatch):
    dbfile = bootstrap_db(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _store(dbfile, provider_backend="api", provider_model="m",
           provider_base_url="https://api.openai.com/v1", triage_backend="openrouter-native")
    _store_key(dbfile, "api", "sk-openai", "https://api.openai.com/v1")
    _store_key(dbfile, "openrouter", "sk-or", settings.OPENROUTER_BASE_URL)
    seen = {}
    monkeypatch.setattr(run, "make_screener", lambda backend, *, env, **_k: seen.update(
        screen_key=env.get("SCREEN_API_KEY")))
    monkeypatch.setattr(run, "_run_jev", lambda conn, prof, *, key, **_k: (
        seen.update(triage_key=key) or {"skipped": "no_api_key"}))
    run.run_once(cfgmod.load_config(CFG), db_path=dbfile, env={}, jev_enabled=True)
    assert seen == {"screen_key": "sk-openai", "triage_key": "sk-or"}


def test_a_triage_provider_of_its_own_gets_its_own_screener(tmp_path, offline, screener):
    dbfile = bootstrap_db(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _store(dbfile, provider_backend="ollama", triage_backend="codex")
    run.run_once(cfgmod.load_config(CFG), db_path=dbfile, env={}, jev_enabled=True)
    assert [b for b, _ in screener] == ["ollama", "codex"]


# --- a secret appears in no read path ------------------------------------------

def _public_methods(cls) -> set[str]:
    return {n for n, f in inspect.getmembers(cls, inspect.isfunction) if not n.startswith("_")}


def test_a_metered_stage_without_a_cap_warns_every_pass_and_is_recorded(
        tmp_path, offline, screener, capsys):
    dbfile = bootstrap_db(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _store(dbfile, provider_backend="api", provider_model="m")
    run.run_once(cfgmod.load_config(CFG), db_path=dbfile, env={})
    _store(dbfile, provider_backend="api", provider_model="m", requirements_call_cap=40)
    run.run_once(cfgmod.load_config(CFG), db_path=dbfile, env={})
    out = capsys.readouterr().out
    assert out.count("[settings] WARNING requirements_call_cap is unset") == 1
    first, second = (json.loads(r["config_json"]) for r in _runs(dbfile))
    assert first["uncapped"] == ["requirements_call_cap"] and second["uncapped"] == []


def test_a_stored_key_appears_in_no_mcp_read_and_no_pass_or_audit_row(
        tmp_path, offline, monkeypatch, capsys):
    # audit_log is empty here: nothing writes the secrets table yet. The sweep is the
    # check #253's writes must keep passing.
    dbfile = bootstrap_db(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _store(dbfile, provider_backend="api", provider_model="m",
           provider_base_url=settings.OPENROUTER_BASE_URL)
    _store_key(dbfile, "openrouter", SENTINEL, settings.OPENROUTER_BASE_URL)
    _exec(dbfile, "INSERT INTO app_settings (key, value) VALUES ('categories', '[\"x\"]')")
    _exec(dbfile, "INSERT INTO applications (company_name, job_title, date_applied, status, "
                  "notes) VALUES ('Acme', 'SWE', '2026-12-01', 'Applied', 'n')")
    monkeypatch.setattr(run, "make_screener", lambda *_a, **_k: None)
    run.run_once(cfgmod.load_config(CFG), db_path=dbfile, env={})
    out = capsys.readouterr()
    assert SENTINEL not in out.out + out.err

    repo = ReadOnlyATSRepository(dbfile)
    calls = {
        "list_sources": lambda: repo.list_sources(),
        "get_candidate_profile": lambda: repo.get_candidate_profile(),
        "get_setup_status": lambda: repo.get_setup_status(),
        "get_ats_overview": lambda: repo.get_ats_overview(),
        "list_jobs": lambda: repo.list_jobs(limit=100),
        "get_job": lambda: repo.get_job(1),
        "get_job_description": lambda: repo.get_job_description(1),
        "list_applications": lambda: repo.list_applications(),
        "get_application": lambda: repo.get_application(1),
        "get_application_notes": lambda: repo.get_application_notes(1),
        "list_application_history": lambda: repo.list_application_history(1),
        "list_ats_records": lambda: [repo.list_ats_records(e)
                                     for e in read_repository.ENTITY_KEYS],
        "get_ats_record": lambda: [repo.get_ats_record(e, k) for e, k in
                                   (("app_settings", "categories"), ("applications", "1"),
                                    ("job_postings", "1"))],
    }
    # A new read method fails here until it is added to the sweep.
    assert set(calls) == _public_methods(ReadOnlyATSRepository)
    assert not {"runtime_settings", "runtime_secrets"} & set(read_repository.ENTITY_KEYS)
    for name, call in calls.items():
        assert SENTINEL not in json.dumps(call(), default=str), name

    conn = db.connect(dbfile)
    for table in ("worker_runs", "audit_log", "app_settings"):
        rows = [dict(r) for r in conn.execute(f"SELECT * FROM {table}")]
        assert SENTINEL not in json.dumps(rows), table
    conn.close()


def test_no_web_code_reads_the_secrets_table():
    # The web has no reader of runtime_secrets yet (#253 adds set/replace/clear and a
    # status read of name and updated_at only). A new reference must come with its own
    # leak test; this trips until it does.
    web = Path(__file__).parents[3] / "apps" / "web" / "src"
    hits = [p for p in web.rglob("*.ts*") if "runtime_secrets" in p.read_text()]
    assert hits == []
