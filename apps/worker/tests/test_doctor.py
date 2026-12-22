"""Preflight (`ats_worker.doctor`): status-line report, core-hard exit semantics."""
import sqlite3
import sys
import types

import pytest

from ats_worker import doctor
from ats_worker.fetch import browser


def _find_all(name):      # every dep present
    return object()


def _find_none(name):     # every dep missing
    return None


def _http_ok(url):
    return type("R", (), {"status_code": 200})()


def _http_raise(url):
    raise ConnectionError("refused")


def _by_label(checks):
    return {c.label: c for c in checks}


def _make_db(path, *, with_table=True, provider="codex", triage="openrouter-native",
             base_url=None, browser_sources=0, key=("openrouter", "https://openrouter.ai/api/v1")):
    conn = sqlite3.connect(path)
    if with_table:
        conn.execute("CREATE TABLE job_postings (id INTEGER PRIMARY KEY)")
        conn.execute("CREATE TABLE runtime_settings (id INTEGER PRIMARY KEY, "
                     "provider_backend TEXT, triage_backend TEXT, provider_model TEXT, "
                     "provider_base_url TEXT, browser_sources INTEGER)")
        conn.execute("CREATE TABLE runtime_secrets (name TEXT PRIMARY KEY, value TEXT, "
                     "base_url TEXT)")
        if provider:
            conn.execute("INSERT INTO runtime_settings VALUES (1, ?, ?, 'm', ?, ?)",
                         (provider, triage, base_url, browser_sources))
        if key:
            conn.execute("INSERT INTO runtime_secrets VALUES (?, 'sk-SECRET', ?)", key)
    conn.commit()
    conn.close()


def _run(**over):
    kw = dict(env={}, find_spec=_find_all, which=lambda c: f"/usr/bin/{c}",
              http_get=_http_ok, connect=sqlite3.connect, db_path=":memory:",
              run_cmd=lambda argv: (0, "active\n"), stealth=object)
    kw.update(over)
    # :memory: has no job_postings table, so default db_row is a miss unless overridden
    return doctor.run_checks(**kw)


def test_all_present_no_core_failure(tmp_path):
    db = tmp_path / "applications.db"
    _make_db(str(db))
    checks = _run(db_path=str(db),
                  env={"TELEGRAM_BOT_TOKEN": "t", "TELEGRAM_CHAT_ID": "c"})
    assert all(c.ok for c in checks)
    assert [c for c in checks if c.core and not c.ok] == []


def test_missing_dep_is_core_failure():
    row = _by_label(_run(find_spec=_find_none))["worker python deps"]
    assert row.core and not row.ok and "make setup" in row.detail


def test_missing_db_file_is_core_failure(tmp_path):
    row = _by_label(_run(db_path=str(tmp_path / "nope.db")))["database"]
    assert row.core and not row.ok and "make setup" in row.detail


def test_db_without_table_is_core_failure(tmp_path):
    db = tmp_path / "empty.db"
    _make_db(str(db), with_table=False)
    row = _by_label(_run(db_path=str(db)))["database"]
    assert row.core and not row.ok


def test_ollama_unreachable_is_soft(tmp_path):
    db = tmp_path / "applications.db"
    _make_db(str(db))
    row = _by_label(_run(db_path=str(db), http_get=_http_raise))["ollama"]
    assert not row.ok and not row.core  # provider row: never fails the exit code
    assert [c for c in _run(db_path=str(db), http_get=_http_raise)
            if c.core and not c.ok] == []


def test_main_exit_zero_when_core_ok(tmp_path, monkeypatch, capsys):
    db = tmp_path / "applications.db"
    _make_db(str(db))
    monkeypatch.chdir(tmp_path)              # no .env here -> {}
    monkeypatch.setenv("DB_PATH", str(db))
    assert doctor.main() == 0
    assert "[ok] worker python deps" in capsys.readouterr().out


def test_main_exit_one_when_db_missing(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("DB_PATH", str(tmp_path / "nope.db"))
    assert doctor.main() == 1


def test_the_daemon_row_reports_the_systemd_user_unit_but_never_fails_the_exit_code():
    # An unsupervised checkout is a legitimate way to use this — hand-run `--once` is
    # documented — so the row is informational like the other provider rows. It exists
    # because a daemon that is NOT running looks identical to one merely waiting for its
    # next pass: the pipeline prints nothing either way.
    [row] = [c for c in _run() if c.label == "worker daemon (systemd unit)"]
    assert row.ok is True and row.core is False
    assert "active" in row.detail

    [row] = [c for c in _run(run_cmd=lambda argv: (3, "inactive\n"))
             if c.label == "worker daemon (systemd unit)"]
    assert row.ok is False and row.core is False
    assert "inactive" in row.detail
    assert "ats-worker.service.example" in row.detail   # says where to go next


def test_the_daemon_row_asks_systemd_the_user_scoped_question():
    # `systemctl is-active ats-worker` without --user queries the SYSTEM manager, which
    # on a machine with no system-wide unit answers "inactive" — reporting a correctly
    # running user daemon as down.
    seen = []
    _run(run_cmd=lambda argv: (seen.append(argv), (0, "active"))[1])
    assert seen == [["systemctl", "--user", "is-active", "ats-worker"]]


def test_a_host_without_systemd_reports_the_daemon_row_soft_rather_than_crashing(
        monkeypatch, tmp_path, capsys):
    # doctor's whole job is diagnosing a broken checkout, so it must survive a host where
    # `systemctl` does not exist at all (a container, a non-systemd distro, WSL without
    # systemd enabled). This drives the REAL main(), not an injected fake: the mapping
    # from FileNotFoundError to a soft row lives in main()'s run_cmd closure, so injecting
    # `(1, "unavailable")` into run_checks would assert nothing about the code that has to
    # catch it — delete the except clause and an injected test still passes while
    # `make doctor` dies with a traceback.
    import subprocess
    real_run = subprocess.run

    def boom(argv, **kw):
        if argv and argv[0] == "systemctl":
            raise FileNotFoundError(2, "No such file or directory", "systemctl")
        return real_run(argv, **kw)

    monkeypatch.setattr(subprocess, "run", boom)
    monkeypatch.chdir(tmp_path)
    assert doctor.main([]) == 1          # core DB row fails in an empty dir, not a crash
    out = capsys.readouterr().out
    assert "worker daemon (systemd unit)" in out
    assert "unavailable" in out


def test_the_daemon_dep_row_flags_apscheduler_before_the_unit_crash_loops():
    # apscheduler is deliberately out of _WORKER_DEPS (`--once` never imports it), so an
    # install without it passes every other row and then
    # crash-loops as a systemd unit ~2.5 min after a clean `enable`. Soft, because a
    # hand-run workflow genuinely does not need it.
    [row] = [c for c in _run(find_spec=lambda n: None if n == "apscheduler" else object())
             if c.label == "daemon dep"]
    assert row.ok is False and row.core is False
    assert "crash-loop" in row.detail

    [row] = [c for c in _run() if c.label == "daemon dep"]
    assert row.ok is True


@pytest.mark.parametrize("absent, stealth, ok, says", [
    ((), object, True, "present"),
    ((), lambda: None, False, "playwright-stealth MISSING"),
    (("playwright",), lambda: None, False, "every browser-source board fails")])
def test_the_browser_extra_row_names_what_is_missing(tmp_path, absent, stealth, ok, says):
    path = tmp_path / "applications.db"
    _make_db(str(path), browser_sources=1)
    row = _by_label(_run(db_path=str(path), stealth=stealth,
                         find_spec=lambda n: None if n in absent else object()))["browser extra"]
    assert (row.ok, row.core) == (ok, False) and says in row.detail
    assert ("requirements-browser.txt" in row.detail) is not ok


def test_a_container_worker_is_told_to_use_the_browser_image(tmp_path, monkeypatch, capsys):
    # #553: pip installs nothing in the image; WORKER_TARGET picks the one with the extra.
    from ats_worker import run, stealth
    from ats_worker.fetch import browser
    monkeypatch.setattr(stealth, "in_container", lambda: True)
    path = tmp_path / "applications.db"
    _make_db(str(path), browser_sources=1)
    row = _by_label(_run(db_path=str(path), stealth=lambda: None,
                         find_spec=lambda n: None if n == "playwright" else object()))["browser extra"]
    assert run.in_container() is True
    for text in (row.detail, stealth.install_hint()):
        assert "WORKER_TARGET=worker-browser" in text and "docker compose up -d --build worker" in text
        assert "pip" not in text
    monkeypatch.setattr(browser, "stealth_class", lambda: None)
    monkeypatch.setattr(browser, "_unpatched_said", False)
    browser._stealth_context(lambda: None)
    assert "WORKER_TARGET=worker-browser" in capsys.readouterr().out


def test_doctor_and_a_pass_agree_on_an_old_stealth_extra(tmp_path, monkeypatch, capsys):
    # 1.x is found by find_spec and has no `Stealth`, so a pass renders without it.
    monkeypatch.setitem(sys.modules, "playwright_stealth", types.ModuleType("playwright_stealth"))
    path = tmp_path / "applications.db"
    _make_db(str(path), browser_sources=1)
    assert not _by_label(_run(db_path=str(path), stealth=doctor.stealth_class))["browser extra"].ok
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("DB_PATH", str(path))
    monkeypatch.setattr(doctor.importlib.util, "find_spec", _find_all)
    doctor.main()
    assert "playwright-stealth MISSING or too old" in capsys.readouterr().out
    browser.pass_boundary()
    assert browser._stealth_context(lambda: "unpatched") == "unpatched"
    assert "playwright-stealth is missing or too old" in capsys.readouterr().out


def test_the_browser_extra_is_checked_only_while_browser_sources_are_on(tmp_path):
    off, unset = tmp_path / "off.db", tmp_path / "unset.db"
    _make_db(str(off))
    assert "browser extra" not in _by_label(_run(db_path=str(off)))
    # Also when the settings do not resolve: the flag is stored whatever else is missing.
    _make_db(str(unset), provider="codex", browser_sources=1)
    conn = sqlite3.connect(unset)
    conn.execute("UPDATE runtime_settings SET provider_backend=NULL")
    conn.commit()
    conn.close()
    rows = _by_label(_run(db_path=str(unset)))
    assert not rows["settings"].ok and rows["browser extra"].ok


def test_backend_row_lists_the_registry_and_flags_an_unknown_value():
    row = _by_label(_run(env={}))["provider backend"]
    assert row.ok and "api (metered)" in row.detail and "Settings, AI provider" in row.detail
    assert "--" not in row.detail and "none (" not in row.detail


def test_the_settings_row_resolves_the_stored_row_like_a_pass(tmp_path):
    db = tmp_path / "applications.db"
    _make_db(str(db))
    row = _by_label(_run(db_path=str(db)))["settings"]
    assert row.ok and not row.core
    assert "requirements codex m" in row.detail
    assert "triage openrouter-native" in row.detail

    unset = tmp_path / "unset.db"
    _make_db(str(unset), provider=None)
    row = _by_label(_run(db_path=str(unset)))["settings"]
    assert not row.ok and not row.core and "no default provider" in row.detail
    assert "Settings, AI provider" in row.detail

    assert not _by_label(_run(db_path=str(tmp_path / "nope.db")))["settings"].ok
    bare = tmp_path / "bare.db"
    _make_db(str(bare), with_table=False)
    assert "no default provider" in _by_label(_run(db_path=str(bare)))["settings"].detail


API = "https://api.openai.com/v1"


@pytest.mark.parametrize("db,ok,says", [
    # openrouter-native and a known hosted URL always need a key; another server may not.
    (dict(key=None), False, "NO KEY is stored for the triage provider (openrouter-native): set it"),
    (dict(provider="api", triage=None, key=None), False, "for the requirements provider (api): set it"),
    (dict(provider="api", triage=None, key=("api", API)), True, None),
    (dict(provider="api", triage=None, key=("api", "https://other.example/v1")), False, "NO KEY"),
    (dict(provider="api", triage=None, key=None, base_url="http://localhost:1234/v1"), True,
     "which only a keyless server accepts"),
    (dict(provider="api", triage=None, base_url="https://openrouter.ai/api/v1"), True, None),
    (dict(provider="ollama", triage=None, key=None), True, None),
])
def test_the_settings_row_says_when_a_needed_key_is_missing(tmp_path, db, ok, says):
    path = tmp_path / "applications.db"
    _make_db(str(path), **db)
    # A key in the environment is not one the worker uses.
    checks = _run(db_path=str(path), env={"OPENROUTER_API_KEY": "sk-ENV", "PROVIDER_API_KEY": "sk-ENV"})
    row = _by_label(checks)["settings"]
    assert (row.ok, row.core) == (ok, False)
    assert (says in row.detail) if says else ("NO KEY" not in row.detail)
    report = doctor.format_report(checks)
    assert "SECRET" not in report and "sk-ENV" not in report
    assert not {"provider api", "openrouter api key"} & set(_by_label(checks))


@pytest.mark.parametrize("provider,base_url,probed", [
    ("ollama", "http://gpu.example:1", "http://gpu.example:1/api/tags"),
    ("codex", None, "http://localhost:11434/api/tags")])
def test_the_ollama_row_probes_the_server_a_pass_would_call(tmp_path, provider, base_url, probed):
    path = tmp_path / "applications.db"
    _make_db(str(path), provider=provider, base_url=base_url)
    seen = []
    _run(db_path=str(path), env={"OLLAMA_HOST": "http://env.example:1"},
         http_get=lambda url: seen.append(url) or _http_ok(url))
    assert seen == [probed]


def test_doctor_opens_the_database_the_worker_would(tmp_path, monkeypatch, capsys):
    # run.main lets the process environment win over .env; doctor must report that install.
    _make_db(str(tmp_path / "process.db"))
    (tmp_path / ".env").write_text(f"DB_PATH={tmp_path / 'file.db'}\n")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("DB_PATH", str(tmp_path / "process.db"))
    assert doctor.main() == 0
    assert "process.db" in capsys.readouterr().out


@pytest.mark.parametrize("env_file, process, opened", [
    (None, None, None), ("", None, None), (None, "", None),
    ("file", "", "file")])      # set to nothing is not set, as in run.main
def test_doctor_has_no_default_database_and_names_the_variable(
        env_file, process, opened, tmp_path, monkeypatch, capsys):
    monkeypatch.chdir(tmp_path)
    if opened:
        _make_db(str(tmp_path / "file.db"))
    if env_file is not None:
        (tmp_path / ".env").write_text(f"DB_PATH={env_file and tmp_path / 'file.db'}\n")
    monkeypatch.delenv("DB_PATH", raising=False)
    if process is not None:
        monkeypatch.setenv("DB_PATH", process)
    files = sorted(tmp_path.iterdir())
    assert doctor.main() == (0 if opened else 1)
    out = capsys.readouterr().out
    assert ("DB_PATH is not set" in out) is (opened is None)
    assert ("[no] settings" in out) is (opened is None)
    assert sorted(tmp_path.iterdir()) == files
