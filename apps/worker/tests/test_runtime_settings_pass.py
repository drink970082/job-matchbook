"""The runtime settings store in a real pass (#252, #417): read at every pass start, the
only source of the provider, caps and keys; an invalid or missing provider fails the pass as
`settings_invalid` before anything is fetched, and a stored key reaches only its provider."""
from __future__ import annotations

import json
import os

import pytest

from ats_worker import db, run, settings
from tests._helpers import bootstrap_db, insert_boards, make_posting


def _boot(path) -> str:
    """A database with one watchlist board, greenhouse/a."""
    dbfile = bootstrap_db(path)
    conn = db.connect(dbfile)
    insert_boards(conn, [{"source": "greenhouse", "slug": "a", "name": "A"}])
    conn.close()
    return dbfile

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
def extractor(monkeypatch):
    built = []

    def make(backend, **kw):
        built.append((backend, kw))
        return None
    monkeypatch.setattr(run, "make_extractor", make)
    return built


def _confirm_profile(dbfile):
    _exec(dbfile, "INSERT INTO candidate_profile (id, target_roles, actor, updated_at, "
                  "confirmed_at) VALUES (1, '[\"Software Engineer\"]', 'web', "
                  "'2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z')")


def test_a_pass_runs_on_the_row_stored_when_it_starts(tmp_path, offline, extractor):
    dbfile = _boot(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _store(dbfile, provider_backend="codex", requirements_call_cap=3, triage_limit=5)
    run.run_once(db_path=dbfile, env={})
    # The same process, the row changed between passes: no restart. A cleared cap is no
    # cap, as the form says of an empty field.
    _store(dbfile, provider_backend="ollama", requirements_call_cap=None)
    run.run_once(db_path=dbfile, env={})
    first, second = (json.loads(r["config_json"]) for r in _runs(dbfile))
    assert first["requirements"] == {"backend": "codex", "model": "gpt-5.6-luna",
                                     "effort": "medium", "limit": 3, "workers": 1}
    assert (first["triage"]["provider"], first["triage"]["limit"]) == ("codex", 5)
    assert (second["requirements"]["backend"], second["requirements"]["limit"]) == ("ollama", None)
    assert (second["triage"]["provider"], second["triage"]["limit"]) == ("ollama", None)
    assert [b for b, _ in extractor] == ["codex", "ollama"]


# Every name an earlier version read a provider, a model, a cap, a base URL or a key from.
OLD_ENV = {"PROVIDER_API_KEY": "sk-ENV", "PROVIDER_API_BASE_URL": "https://env.example/v1",
           "OPENROUTER_API_KEY": "sk-ENV", "OLLAMA_HOST": "http://env.example:1",
           "SCREEN_BACKEND": "api", "SCREEN_MODEL": "env-model", "SCREEN_EFFORT": "max",
           "SCREEN_LIMIT": "1", "SCREEN_WORKERS": "9", "OLLAMA_MODEL": "env-model",
           "JEV_BACKEND": "extract", "SCREEN_API_KEY": "sk-ENV",
           "SCREEN_API_BASE_URL": "https://env.example/v1"}


def _main_once(tmp_path, monkeypatch, dbfile):
    """`--once` with OLD_ENV both in .env and in the process environment."""
    env_file = tmp_path / ".env"
    env_file.write_text("".join(f"{k}={v}\n" for k, v in OLD_ENV.items()))
    for k, v in OLD_ENV.items():
        monkeypatch.setenv(k, v)
    run.main(["--once", "--env", str(env_file), "--db", dbfile])


def test_a_key_or_provider_in_the_environment_is_never_used(
        tmp_path, offline, extractor, monkeypatch, capsys):
    # Nothing stored: the environment names no provider, so no pass runs on one.
    dbfile = _boot(tmp_path / "a.db")
    _confirm_profile(dbfile)
    with pytest.raises(SystemExit, match="provider: no default provider"):
        _main_once(tmp_path, monkeypatch, dbfile)
    assert offline == [] and extractor == []
    # A paid provider stored with no key: the requirements adapter gets the stored URL and
    # no key, and triage is skipped, not run on the environment's key.
    _store(dbfile, provider_backend="api", provider_model="m", triage_backend="openrouter-native",
           provider_base_url="https://stored.example/v1")
    monkeypatch.setattr(run.triage, "OpenRouterClient", lambda *_a: pytest.fail("called OpenRouter"))
    _main_once(tmp_path, monkeypatch, dbfile)
    [(backend, kw)] = extractor
    assert (backend, kw["env"]) == ("api", {"PROVIDER_API_BASE_URL": "https://stored.example/v1"})
    assert json.loads(_runs(dbfile)[-1]["counts_json"])["triage"]["skipped"] == "no_api_key"
    # Ollama: the default base URL, not OLLAMA_HOST.
    _store(dbfile, provider_backend="ollama")
    _main_once(tmp_path, monkeypatch, dbfile)
    assert extractor[-1][1]["env"] == {"OLLAMA_HOST": "http://localhost:11434"}
    assert "sk-ENV" not in capsys.readouterr().out + json.dumps(_runs(dbfile))


def test_an_old_environment_name_starts_the_worker_and_changes_no_setting(
        tmp_path, offline, extractor, monkeypatch):
    # #418: an old name is ignored like any unknown one, in .env and in the process.
    dbfile = _boot(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _store(dbfile, provider_backend="ollama", requirements_call_cap=3)
    run.main(["--once", "--env", str(tmp_path / "none.env"), "--db", dbfile])
    _main_once(tmp_path, monkeypatch, dbfile)
    clean, old = _runs(dbfile)
    assert clean["status"] == old["status"] == "ok"
    assert clean["config_json"] == old["config_json"] and "env-model" not in old["config_json"]
    assert extractor[0] == extractor[1]


def test_the_connection_test_uses_no_key_from_the_environment(tmp_path, monkeypatch):
    dbfile = _boot(tmp_path / "a.db")
    _store(dbfile, provider_backend="codex", triage_backend="openrouter-native")
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-ENV")
    monkeypatch.setattr(run.triage, "OpenRouterClient", lambda *_a: pytest.fail("called OpenRouter"))
    rows = run.check_providers(dbfile, env=OLD_ENV, build=lambda *_a, **_k: lambda *_x: {"ok": True})
    assert [(r["stage"], r["category"]) for r in rows] == [
        ("requirements", None), ("triage", "provider_auth")]


@pytest.mark.parametrize("stored", [{}, {"provider_backend": "api"}, {"provider_backend": "none"},
                                    {"provider_backend": "codex", "requirements_call_cap": 0}])
def test_no_or_an_invalid_provider_fails_the_pass_before_any_fetch_or_call(
        tmp_path, offline, extractor, stored):
    dbfile = _boot(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _store(dbfile, **stored)
    with pytest.raises(settings.SettingsInvalid):
        run.run_once(db_path=dbfile, env={})
    [row] = _runs(dbfile)
    assert (row["status"], row["error_category"]) == ("failed", "settings_invalid")
    assert offline == [] and extractor == []


def test_a_hand_run_without_a_provider_exits_naming_the_setting(tmp_path, monkeypatch, offline):
    dbfile = _boot(tmp_path / "a.db")
    env_file = tmp_path / ".env"
    env_file.write_text("")
    with pytest.raises(SystemExit, match="provider: no default provider"):
        run.main(["--once", "--env", str(env_file), "--db", dbfile])
    assert _runs(dbfile)[0]["error_category"] == "settings_invalid"


def test_a_daemon_slot_without_a_provider_logs_and_carries_on(tmp_path, monkeypatch, capsys):
    dbfile = _boot(tmp_path / "a.db")
    monkeypatch.setattr(run, "run_once", lambda *_a, **_k: (_ for _ in ()).throw(
        settings.SettingsInvalid("provider", "no default provider is set")))
    slots = []
    monkeypatch.setattr(run, "_run_scheduler", lambda job, _h: slots.append(job()))
    monkeypatch.setattr(run, "_local_hour", lambda: 0)   # a slot of the default 24h
    env_file = tmp_path / ".env"
    env_file.write_text("")
    run.main(["--env", str(env_file), "--db", dbfile])
    assert slots == [None]
    assert "[settings] the pass did not run: provider" in capsys.readouterr().out


@pytest.mark.parametrize("stored,expected", [
    ({"pass_interval_hours": 6}, 6), ({}, 24), ({"pass_interval_hours": 5}, 24)])
def test_the_daemon_schedules_on_the_stored_interval(tmp_path, stored, expected):
    dbfile = _boot(tmp_path / "a.db")
    _store(dbfile, **stored)
    conn = db.connect(dbfile)
    assert run.pass_interval(conn) == expected
    conn.close()


def test_a_fetch_only_pass_needs_no_provider(tmp_path, offline):
    dbfile = _boot(tmp_path / "a.db")
    run.run_once(db_path=dbfile, env={}, fetch_only=True)
    assert _runs(dbfile)[0]["status"] == "ok" and offline == ["a"]


def test_a_database_without_the_tables_has_no_provider(tmp_path, offline, extractor):
    dbfile = _boot(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _exec(dbfile, "DROP TABLE runtime_settings")
    _exec(dbfile, "DROP TABLE runtime_secrets")
    with pytest.raises(settings.SettingsInvalid):
        run.run_once(db_path=dbfile, env={})
    assert offline == [] and extractor == []


# --- keys --------------------------------------------------------------------

def _store_key(dbfile, name, value, base_url):
    _exec(dbfile, "INSERT INTO runtime_secrets (name, value, base_url, updated_at) "
                  "VALUES (?, ?, ?, '2026-12-03T00:00:00Z')", (name, value, base_url))


def test_both_stages_on_one_provider_read_the_one_stored_key_and_never_os_environ(
        tmp_path, offline, monkeypatch):
    dbfile = _boot(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _store(dbfile, provider_backend="api", provider_model="m",
           provider_base_url=settings.OPENROUTER_BASE_URL, triage_backend="openrouter-native")
    _store_key(dbfile, "openrouter", SENTINEL, settings.OPENROUTER_BASE_URL)
    seen = {}

    def make(backend, *, env, **_kw):
        seen["requirements_key"] = env.get("PROVIDER_API_KEY")
        seen["in_os_environ"] = any(SENTINEL in v for v in os.environ.values())
        return None
    monkeypatch.setattr(run, "make_extractor", make)
    monkeypatch.setattr(run, "_run_triage", lambda conn, prof, *, key, **_k: (
        seen.update(triage_key=key) or {"skipped": "no_api_key"}))
    run.run_once(db_path=dbfile, env={})
    assert seen == {"requirements_key": SENTINEL, "in_os_environ": False, "triage_key": SENTINEL}
    assert SENTINEL not in json.dumps(_runs(dbfile))


def test_a_stage_on_another_provider_reads_that_providers_key(tmp_path, offline, monkeypatch):
    dbfile = _boot(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _store(dbfile, provider_backend="api", provider_model="m",
           provider_base_url="https://api.openai.com/v1", triage_backend="openrouter-native")
    _store_key(dbfile, "api", "sk-openai", "https://api.openai.com/v1")
    _store_key(dbfile, "openrouter", "sk-or", settings.OPENROUTER_BASE_URL)
    seen = {}
    monkeypatch.setattr(run, "make_extractor", lambda backend, *, env, **_k: seen.update(
        requirements_key=env.get("PROVIDER_API_KEY")))
    monkeypatch.setattr(run, "_run_triage", lambda conn, prof, *, key, **_k: (
        seen.update(triage_key=key) or {"skipped": "no_api_key"}))
    run.run_once(db_path=dbfile, env={})
    assert seen == {"requirements_key": "sk-openai", "triage_key": "sk-or"}


def test_a_triage_provider_of_its_own_gets_its_own_extractor(tmp_path, offline, extractor):
    dbfile = _boot(tmp_path / "a.db")
    _confirm_profile(dbfile)
    # One backend for both, so only the model and the effort tell the stages apart.
    _store(dbfile, provider_backend="codex", provider_model="m-default", provider_effort="low",
           triage_backend="codex", triage_model="m-triage", triage_effort="high")
    run.run_once(db_path=dbfile, env={})
    assert [(b, kw["model"], kw["effort"]) for b, kw in extractor] == [
        ("codex", "m-default", "low"), ("codex", "m-triage", "high")]


# --- a secret appears in no read path ------------------------------------------

def test_a_metered_stage_without_a_cap_warns_every_pass_and_is_recorded(
        tmp_path, offline, extractor, capsys):
    dbfile = _boot(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _store(dbfile, provider_backend="api", provider_model="m")
    run.run_once(db_path=dbfile, env={})
    _store(dbfile, provider_backend="api", provider_model="m", requirements_call_cap=40,
           triage_limit=300)
    run.run_once(db_path=dbfile, env={})
    out = capsys.readouterr().out
    assert out.count("[settings] WARNING requirements_call_cap is unset") == 1
    first, second = (json.loads(r["config_json"]) for r in _runs(dbfile))
    # Triage runs on every confirmed pass (#317), here through the same metered provider.
    assert first["uncapped"] == ["requirements_call_cap", "triage_limit"]
    assert second["uncapped"] == []


def test_a_stored_key_appears_in_no_pass_or_audit_row(
        tmp_path, offline, monkeypatch, capsys):
    # audit_log is empty here: nothing writes the secrets table yet. The sweep is the
    # check #253's writes must keep passing. MCP reads are swept by the web's
    # provider-settings.int.test.ts.
    dbfile = _boot(tmp_path / "a.db")
    _confirm_profile(dbfile)
    _store(dbfile, provider_backend="api", provider_model="m",
           provider_base_url=settings.OPENROUTER_BASE_URL)
    _store_key(dbfile, "openrouter", SENTINEL, settings.OPENROUTER_BASE_URL)
    _exec(dbfile, "INSERT INTO app_settings (key, value) VALUES ('categories', '[\"x\"]')")
    monkeypatch.setattr(run, "make_extractor", lambda *_a, **_k: None)
    run.run_once(db_path=dbfile, env={})
    out = capsys.readouterr()
    assert SENTINEL not in out.out + out.err

    conn = db.connect(dbfile)
    for table in ("worker_runs", "audit_log", "app_settings"):
        rows = [dict(r) for r in conn.execute(f"SELECT * FROM {table}")]
        assert SENTINEL not in json.dumps(rows), table
    conn.close()
