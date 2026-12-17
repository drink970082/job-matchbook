"""TDD for the entrypoint: --once runs the three stages in order, env plumbing."""
from __future__ import annotations

import errno
import os
import sqlite3
import time
from contextlib import suppress

import pytest

from ats_worker import db as dbmod
from ats_worker import run
from ats_worker import requirements as requirements_mod
from ats_worker.requirements.errors import ModelResponseError
from tests._helpers import (
    bootstrap_confirmed_db, bootstrap_db, insert_boards, make_posting, run_pass,
    store_settings, write_profile)




def test_feed_session_is_per_thread():
    # The concurrent feed fetch needs ONE requests.Session per worker thread (Session
    # is not safe to share). Same thread reuses; different threads get distinct ones.
    import threading

    a1, a2 = run._feed_session(), run._feed_session()
    assert a1 is a2  # reused within a thread

    other: list = []
    t = threading.Thread(target=lambda: other.append(run._feed_session()))
    t.start(); t.join()
    assert other[0] is not a1  # a different thread gets its own


def test_load_env_reads_file(tmp_path):
    env = tmp_path / ".env"
    env.write_text(
        "ANTHROPIC_API_KEY=sk-abc\n"
        "TELEGRAM_BOT_TOKEN=123:xyz\n"
        "# a comment\n"
        "\n"
        'TELEGRAM_CHAT_ID="555"\n'
        "OLLAMA_HOST=http://ollama:11434\n"
    )
    out = run.load_env(str(env))
    assert out["ANTHROPIC_API_KEY"] == "sk-abc"
    assert out["TELEGRAM_BOT_TOKEN"] == "123:xyz"
    assert out["TELEGRAM_CHAT_ID"] == "555"  # quotes stripped
    assert out["OLLAMA_HOST"] == "http://ollama:11434"


def test_load_env_on_a_directory_returns_empty_not_crash(tmp_path):
    # docker-compose bind-mounting a non-existent .env source creates an empty
    # DIRECTORY at the target; load_env must tolerate that (IsADirectoryError)
    # the same way it tolerates a missing file, not blow up the worker.
    d = tmp_path / "as_dir"
    d.mkdir()
    assert run.load_env(str(d)) == {}


def _stub_pass_record(monkeypatch):
    """For tests that run run_once over a FakeConn: the pass_records writes are no-ops."""
    monkeypatch.setattr(run.db, "schema_problem", lambda conn: None)
    monkeypatch.setattr(run.db, "start_pass", lambda conn, **_: 1)
    monkeypatch.setattr(run.db, "update_pass_config", lambda *_a, **_k: None)
    monkeypatch.setattr(run.db, "update_pass_counts", lambda *_a, **_k: None)
    monkeypatch.setattr(run.db, "finish_pass", lambda *_a, **_k: None)
    monkeypatch.setattr(run.db, "count_waiting", lambda conn: 0)
    monkeypatch.setattr(run.db, "get_runtime_settings", lambda conn: None)
    monkeypatch.setattr(run, "_read_secrets", lambda conn: {})


def test_run_once_defaults_codex_to_luna_medium(monkeypatch, tmp_path):
    dbfile = bootstrap_confirmed_db(tmp_path / "codex-requirements.db")
    captured = {}
    extract = lambda *_args: {"requirements": {}}
    monkeypatch.setattr(run.pipeline, "run_fetch", lambda *_args, **_kwargs: 0)
    monkeypatch.setattr(run.pipeline, "run_expire", lambda *_args, **_kwargs: 0)
    monkeypatch.setattr(run, "make_extractor", lambda *args, **kwargs: (
        captured.update(make_extractor=(args, kwargs)) or extract))
    monkeypatch.setattr(run.pipeline, "run_requirements", lambda *_args, **kwargs:
                        captured.update(run_requirements=kwargs))

    monkeypatch.setattr(run, "capture_usage", lambda path, backend, logged_in:
                        captured.update(usage=(path, backend)) or True)

    run_pass(dbfile, provider_backend="codex")

    assert captured["make_extractor"][1]["model"] == "gpt-5.6-luna"
    assert captured["make_extractor"][1]["effort"] == "medium"
    assert captured["run_requirements"]["model"] == "gpt-5.6-luna"
    assert captured["run_requirements"]["effort"] == "medium"
    assert captured["run_requirements"]["limit"] is None   # no cap unless one is set (#252)
    assert captured["run_requirements"]["requirements_workers"] == 1
    assert captured["run_requirements"]["clock"] is run._now
    assert captured["usage"] == (str(tmp_path / "quota.json"), "codex")


@pytest.mark.parametrize("default,triage_backend,captured", [
    ("codex", None, ["codex"]),                         # one provider for both: one capture
    ("claude-code", None, ["claude-code"]),
    ("codex", "claude-code", ["codex", "claude-code"]),
    ("claude-code", "codex", ["claude-code", "codex"]),
    ("codex", "openrouter-native", ["codex"]),
    ("ollama", "codex", ["codex"]),
    ("api", "claude-code", ["claude-code"]),
    ("codex", "ollama", ["codex"]),
    ("api", None, []), ("ollama", "openrouter-native", []),
])
@pytest.mark.parametrize("skipped", [False, True])
def test_quota_is_captured_once_for_each_subscription_the_pass_used(
        default, triage_backend, captured, skipped, monkeypatch, tmp_path):
    dbfile = bootstrap_confirmed_db(tmp_path / "q.db")
    seen = []
    monkeypatch.setattr(run.pipeline, "run_fetch", lambda *_a, **_k: 0)
    monkeypatch.setattr(run.pipeline, "run_expire", lambda *_a, **_k: 0)
    monkeypatch.setattr(run, "make_extractor", lambda *_a, **_k: None)
    monkeypatch.setattr(run.pipeline, "run_requirements", lambda *_a, **_k: seen.append("requirements"))
    for name in ("_run_triage", "_run_triage_extract"):
        monkeypatch.setattr(run, name, lambda *_a, **_k: seen.append("triage") or (
            {"skipped": "no_profile"} if skipped else {"attempted": 0}))
    monkeypatch.setattr(run, "capture_usage", lambda path, b, _l: seen.append((path, b)))
    run_pass(dbfile, provider_backend=default, provider_model="m", triage_backend=triage_backend)
    # Each after the last stage that uses it. A skipped triage stage used no provider.
    quota = str(tmp_path / "quota.json")
    shared = triage_backend is None
    first = [(quota, default)] if default in captured else []
    second = [(quota, b) for b in captured if b != default and not skipped]
    assert seen == (["requirements", "triage", *first] if shared else
                    ["requirements", *first, "triage", *second])


def _answered(*_a):
    return {}


def _refused(*_a):
    raise ModelResponseError("x", category="provider_auth")


def _forbidden(*_a):
    raise ModelResponseError("x", category="provider_auth", forbidden=True)


def _down(*_a):
    raise ModelResponseError("x", category="provider_unreachable")


@pytest.mark.parametrize("backend", ["codex", "claude-code"])
@pytest.mark.parametrize("stage", ["requirements", "triage"])
@pytest.mark.parametrize("calls,logged_in", [
    ([], None), ([_down], None), ([_forbidden], None), ([_answered], True), ([_refused], False),
    ([_refused, _answered], True), ([_answered, _refused, _down], False),   # the last word
])
def test_the_capture_learns_what_the_calls_said_about_the_login(
        backend, stage, calls, logged_in, monkeypatch, tmp_path):
    # The stages are replaced by ones that make these calls through the extractor they get.
    dbfile = bootstrap_confirmed_db(tmp_path / "q.db")
    seen, left = [], list(calls)

    def run_stage(extract):
        while left:
            with suppress(ModelResponseError):
                extract("p", {})
        return {"attempted": 0}
    monkeypatch.setattr(run.pipeline, "run_fetch", lambda *_a, **_k: 0)
    monkeypatch.setattr(run.pipeline, "run_expire", lambda *_a, **_k: 0)
    monkeypatch.setattr(run, "make_extractor", lambda *_a, **_k: lambda *a: left.pop(0)(*a))
    monkeypatch.setattr(run.pipeline, "run_requirements", lambda *_a, extract, **_k:
                        run_stage(extract) if stage == "requirements" else {})
    monkeypatch.setattr(run, "_run_triage_extract", lambda *_a, extract, **_k:
                        run_stage(extract) if stage == "triage" else {"attempted": 0})
    monkeypatch.setattr(run, "capture_usage", lambda _p, b, login: seen.append((b, login)))
    run_pass(dbfile, provider_backend=backend, provider_model="m")
    assert seen == [(backend, logged_in)]


@pytest.mark.parametrize("triage_backend", [None, "ollama"])
@pytest.mark.parametrize("error,captured", [(RuntimeError, True), (KeyboardInterrupt, False)])
def test_a_pass_that_raises_in_triage_still_captures_a_shared_subscription(
        triage_backend, error, captured, monkeypatch, tmp_path):
    dbfile = bootstrap_confirmed_db(tmp_path / "q.db")
    seen = []
    monkeypatch.setattr(run.pipeline, "run_fetch", lambda *_a, **_k: 0)
    monkeypatch.setattr(run.pipeline, "run_expire", lambda *_a, **_k: 0)
    monkeypatch.setattr(run.pipeline, "run_requirements", lambda *_a, extract, **_k:
                        extract("p", {}) and {})
    monkeypatch.setattr(run, "make_extractor", lambda *_a, **_k: lambda *_a: {"a": 1})

    def broken(*_a, **_k):
        raise error("x")
    monkeypatch.setattr(run, "_run_triage_extract", broken)
    monkeypatch.setattr(run, "capture_usage", lambda _p, b, login: seen.append((b, login)))
    with pytest.raises(error):
        run_pass(dbfile, provider_backend="codex", triage_backend=triage_backend)
    # With another triage provider, the capture ran before triage.
    assert seen == ([("codex", True)] if captured or triage_backend else [])


# --- watchlist bootstrap + feed wiring ------------------------------------



def _stub_stages(monkeypatch):
    for stage in ("run_fetch", "run_requirements"):
        monkeypatch.setattr(run.pipeline, stage, lambda *a, **k: 0)


def test_a_config_yaml_beside_the_worker_seeds_nothing(monkeypatch, tmp_path, capsys):
    # A13: the worker reads no config file. An operator who removed their last board
    # keeps an empty watchlist, and no profile appears from the file: the pass waits at
    # the confirmation gate, visibly, instead of crashing.
    seen = []
    monkeypatch.setattr(run.pipeline, "run_fetch",
                        lambda conn, companies, *a, **k: seen.append(companies) or 0)
    monkeypatch.setattr(run.pipeline, "run_requirements", lambda *a, **k: pytest.fail("checked"))
    monkeypatch.chdir(tmp_path)
    (tmp_path / "config.yaml").write_text(
        "companies:\n  - { source: greenhouse, slug: a, name: A }\n"
        "candidate: { locations: [USA] }\nfeeds: { simplify: { enabled: true } }\n")
    dbfile = bootstrap_db(tmp_path / "applications.db")
    store_settings(dbfile, provider_backend="ollama")
    run.main(["--once", "--db", dbfile])
    conn = dbmod.connect(dbfile)
    assert seen == [[]]
    assert conn.execute("SELECT COUNT(*) FROM watchlist").fetchone()[0] == 0
    assert dbmod.get_candidate_profile(conn) is None
    assert "[gate] no candidate profile is stored" in capsys.readouterr().out


def test_nothing_in_the_worker_names_config_yaml():
    from pathlib import Path
    root = Path(run.__file__).parent
    hits = [str(p.relative_to(root)) for p in root.rglob("*.py")
            if "config.yaml" in p.read_text(encoding="utf-8")]
    assert hits == []


def test_run_once_gates_browser_sources(monkeypatch, tmp_path):
    _stub_stages(monkeypatch)
    seen: dict = {}
    monkeypatch.setattr(run.pipeline, "run_fetch",
                        lambda conn, companies, tf, *, now, **k:
                        seen.__setitem__("sources", [c["source"] for c in companies]) or 0)
    dbfile = tmp_path / "applications.db"
    bootstrap_db(str(dbfile))
    conn = dbmod.connect(str(dbfile))
    insert_boards(conn, [
        {"source": "greenhouse", "slug": "a", "name": "A", "recipe": None},
        {"source": "browser", "slug": "cs", "name": "CS", "recipe": {"url": "x", "item": "a"}},
    ])
    conn.close()

    # default: browser rows filtered out of the fetch
    run_pass(dbfile, provider_backend="ollama")
    assert "browser" not in seen["sources"] and "greenhouse" in seen["sources"]
    # The skipped row says why it has no fetch record, rather than reading never fetched.
    row = dbmod.connect(str(dbfile)).execute(
        "SELECT * FROM watchlist WHERE source='browser'").fetchone()
    assert row["last_fetch_status"] == "disabled"

    # browser sources stored on: they pass through
    run_pass(dbfile, browser_sources=1)
    assert "browser" in seen["sources"]


def test_browser_sources_on_without_playwright_are_reported(monkeypatch, tmp_path, capsys):
    # #254: turning browser sources on where the worker lacks Playwright is said in the
    # pass output and the pass record (the web reads `playwright`), not skipped silently.
    _stub_stages(monkeypatch)
    monkeypatch.setattr(run, "playwright_available", lambda: False)
    monkeypatch.setattr(run.pipeline, "run_fetch", lambda *a, **k: 0)
    dbfile = bootstrap_db(tmp_path / "applications.db")
    conn = dbmod.connect(dbfile)
    conn.execute("INSERT INTO runtime_settings (id, browser_sources, provider_backend) "
                 "VALUES (1, 1, 'ollama')")
    conn.commit()
    run.run_once(db_path=dbfile)
    # No browser board on the watchlist: nothing would fail, so nothing is said.
    assert "no Playwright" not in capsys.readouterr().out
    insert_boards(conn, [{"source": "browser", "slug": "b", "name": "B",
                          "recipe": {"url": "https://example.com/jobs"}}])
    run.run_once(db_path=dbfile)
    assert "browser sources are on, but this worker has no Playwright" in capsys.readouterr().out
    config = conn.execute("SELECT config_json FROM pass_records ORDER BY id DESC").fetchone()[0]
    assert '"playwright":false' in config
    conn.execute("UPDATE runtime_settings SET browser_sources=0")
    conn.commit()
    run.run_once(db_path=dbfile)
    config = conn.execute("SELECT config_json FROM pass_records ORDER BY id DESC").fetchone()[0]
    assert '"playwright":null' in config        # not checked while browser sources are off
    assert isinstance(run.playwright_available(), bool)


def test_a_failed_disabled_write_does_not_stop_the_pass(monkeypatch, tmp_path):
    _stub_stages(monkeypatch)
    seen: dict = {}
    monkeypatch.setattr(run.pipeline, "run_fetch",
                        lambda conn, companies, tf, *, now, **k: seen.setdefault("fetched", True) and 0)

    def locked(*a, **kw):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(dbmod, "record_board_health", locked)
    dbfile = tmp_path / "applications.db"
    bootstrap_db(str(dbfile))
    conn = dbmod.connect(str(dbfile))
    insert_boards(conn, [
        {"source": "browser", "slug": "cs", "name": "CS", "recipe": {"url": "x", "item": "a"}},
    ])
    conn.close()
    run_pass(dbfile, provider_backend="ollama")
    assert seen == {"fetched": True}


def test_run_once_runs_enabled_feed_and_skips_disabled(monkeypatch, tmp_path):
    _stub_stages(monkeypatch)
    calls = []
    monkeypatch.setattr(run.pipeline, "run_feed",
                        lambda conn, *, now, feed_fn, keep_categories, feed_name, **k:
                        calls.append((feed_name, keep_categories)) or 0)
    dbfile = tmp_path / "applications.db"
    bootstrap_db(str(dbfile))

    run_pass(dbfile, provider_backend="ollama", feeds_enabled=1,
             feed_categories='["Software"]')
    assert calls == [("simplify", ["Software"])]

    calls.clear()
    run_pass(dbfile, feeds_enabled=0)
    assert calls == []


def test_run_once_uses_the_stored_model(monkeypatch, tmp_path):
    _stub_stages(monkeypatch)
    seen = {}
    monkeypatch.setattr(
        requirements_mod, "make_api_extract",
        lambda **kw: seen.update(model=kw["model"]) or (lambda p, s: {}))
    dbfile = tmp_path / "applications.db"
    bootstrap_confirmed_db(str(dbfile))
    run_pass(dbfile, provider_backend="api", provider_model="claude-sonnet-5")
    assert seen["model"] == "claude-sonnet-5"


# --- run_once builds the candidate + plumbs Ollama env (the real wiring) ---

def _run_once_capturing_requirements(monkeypatch, tmp_path, **profile_fields):
    """Run run_once with the requirements stage feeding one posting to the wired requirements_fn,
    capturing the kwargs it passes to evaluate_requirements, plus the kwargs the REAL
    make_extractor (not mocked here) passes on to make_ollama_extract — that is where
    OLLAMA_HOST lands, since it is not a evaluate_requirements kwarg."""
    captured = {}

    def fake_evaluate_requirements(posting, **kwargs):
        captured["kwargs"] = kwargs
        captured["posting"] = posting
        return {"disqualified": False}

    def fake_make_ollama_extract(**kwargs):
        captured["extract_kwargs"] = kwargs
        return lambda prompt, schema: {}

    monkeypatch.setattr(run, "evaluate_requirements", fake_evaluate_requirements)
    monkeypatch.setattr(requirements_mod, "make_ollama_extract", fake_make_ollama_extract)
    monkeypatch.setattr(run.pipeline, "run_fetch", lambda *a, **k: 0)
    monkeypatch.setattr(run.pipeline, "run_requirements",
                        lambda conn, *, requirements_fn, **k: requirements_fn(make_posting("1")))

    dbfile = tmp_path / "applications.db"
    bootstrap_db(str(dbfile))
    conn = dbmod.connect(str(dbfile))
    dbmod.upsert_postings(conn, [make_posting("1")], now="2026-01-01T00:00:00.000Z")
    write_profile(conn, **profile_fields)
    conn.close()

    run_pass(dbfile, provider_backend="ollama")
    return captured


def test_run_once_builds_candidate_and_reads_no_ollama_variable(monkeypatch, tmp_path):
    # The stored base URL (here unset) and the constant context window decide.
    monkeypatch.setenv("OLLAMA_NUM_CTX", "4096")
    monkeypatch.setenv("OLLAMA_HOST", "http://ol:11434")
    captured = _run_once_capturing_requirements(
        monkeypatch, tmp_path, education=[{"degree": "master's", "field": ""}],
        locations=["remote", "USA"])
    kw = captured["kwargs"]
    cand = kw["candidate"]
    assert cand["highest_degree"] == "master's"  # the derived DEGREES value
    assert cand["locations"] == ["remote", "USA"]
    assert cand["exclude_internships"] is False        # defaults off; plumbed through
    assert captured["extract_kwargs"]["ollama_host"] == "http://localhost:11434"
    assert "num_ctx" not in captured["extract_kwargs"]  # the adapter's own constant


@pytest.mark.parametrize("flag", ["--screen-only", "--refresh-unscored",
                                  "--screen-unlimited"])
def test_retired_mode_flags_are_gone(flag, tmp_path, capsys):
    # A service file that still passes one must fail loudly, not run a different pass.
    with pytest.raises(SystemExit):
        run.main(["--once", flag,
                  "--db", str(tmp_path / "db.sqlite")])
    assert f"unrecognized arguments: {flag}" in capsys.readouterr().err


def test_rescreen_screened_is_gone(tmp_path, capsys):
    # Each posting is evaluated once (#225): there is no re-run flag to clear results.
    with pytest.raises(SystemExit):
        run.main(["--once", "--rescreen-screened",
                  "--db", str(tmp_path / "db.sqlite")])
    assert "unrecognized arguments: --rescreen-screened" in capsys.readouterr().err


# Every provider and cap flag the worker took until #417, the names before #316 and #317,
# and abbreviations of each, which argparse would otherwise complete; `--fetch-only` (#440).
GONE_FLAGS = [
    "--fetch-only", "--fetch",
    "--ignore-db-settings", "--model=q:1", "--provider-backend=ollama", "--provider-model=m",
    "--provider-effort=high", "--requirements-call-cap=7", "--requirements-workers=2",
    "--triage-backend=extract", "--triage-limit=9", "--triage-spend-cap-usd=0.1",
    "--provider-b=ollama", "--requirements-call=7", "--triage-l=9", "--ignore", "--mod=q:1",
    "--screen-backend=codex", "--screen-limit=1", "--jev-max-usd=1", "--triage", "--jev"]


@pytest.mark.parametrize("flag", GONE_FLAGS)
@pytest.mark.parametrize("mode", [["--once"], [], ["--test-connection"]], ids=["once", "daemon", "test"])
def test_a_removed_flag_or_its_abbreviation_refuses_the_start(
        monkeypatch, tmp_path, capsys, flag, mode):
    # #417: a service unit that still names a provider or a cap must not run passes that
    # ignore it. Nothing opens the database, schedules or calls a provider.
    for name in ("run_once", "_run_scheduler", "check_providers"):
        monkeypatch.setattr(run, name, lambda *_a, _n=name, **_k: pytest.fail(_n))
    monkeypatch.setattr(run.db, "connect", lambda *_a: pytest.fail("the database was opened"))
    with pytest.raises(SystemExit) as exc:
        run.main([*mode, flag, "--db", str(tmp_path / "db.sqlite")])
    assert exc.value.code == 2
    err = capsys.readouterr().err
    assert f"unrecognized arguments: {flag.split('=')[0]}. " in err
    assert "set in the web (Settings, AI provider)" in err and "service unit" in err


@pytest.mark.parametrize("flag", ["--run", "--on", "--test", "--en=x"])
def test_an_abbreviation_of_a_kept_flag_is_refused_too(tmp_path, flag):
    with pytest.raises(SystemExit) as exc:
        run.main([flag, "--db", str(tmp_path / "db.sqlite")])
    assert exc.value.code == 2


@pytest.mark.parametrize("argv,named", [
    (["--api-key", "sk-SECRET"], "--api-key"), (["--api-key=sk-SECRET"], "--api-key"),
    (["--api-key", "-sk-SECRET"], "--api-key"), (["sk-SECRET"], "no --flag"),
    (["-sk-SECRET"], "no --flag"), (["--=sk-SECRET"], "no --flag"),
    (["--once=sk-SECRET"], "--once")])
def test_a_refused_command_line_never_echoes_a_value(tmp_path, capsys, argv, named):
    with pytest.raises(SystemExit) as exc:
        run.main(["--once", *argv, "--db", str(tmp_path / "db.sqlite")])
    out, err = capsys.readouterr()
    assert exc.value.code == 2 and named in err.split("error: ")[1]
    assert "SECRET" not in out + err


def test_a_kept_flag_without_its_value_is_refused_by_name(capsys):
    with pytest.raises(SystemExit) as exc:
        run.main(["--once", "--db"])
    assert exc.value.code == 2 and "--db: wrong use" in capsys.readouterr().err


def test_run_once_threads_fetch_filters(monkeypatch):
    captured = {}
    monkeypatch.setattr(run.pipeline, "run_fetch",
                        lambda *a, **k: captured.update(k) or 0)
    for stage in ("run_expire", "run_requirements"):
        monkeypatch.setattr(run.pipeline, stage, lambda *a, **k: 0)

    class FakeConn:
        def close(self):
            pass

    monkeypatch.setattr(run.db, "connect", lambda path: FakeConn())
    _stub_pass_record(monkeypatch)
    stored = {"confirmed_at": "x", "max_age_days": 30, "title_exclude": '["intern"]', "locations": '["USA"]'}
    monkeypatch.setattr(run.db, "get_candidate_profile", lambda conn: dict(stored))
    monkeypatch.setattr(run.db, "get_watchlist",
                        lambda conn: [{"source": "greenhouse", "slug": "a", "name": "A"}])

    monkeypatch.setattr(run.db, "get_runtime_settings", lambda conn: {"provider_backend": "ollama"})
    run.run_once(db_path=":memory:")
    assert captured["max_age_days"] == 30
    assert captured["title_exclude"] == ["intern"]
    assert captured["candidate"]["locations"] == ["USA"]


def test_run_once_empty_candidate_skips_requirements(monkeypatch, tmp_path):
    kw = _run_once_capturing_requirements(monkeypatch, tmp_path)["kwargs"]
    assert kw["candidate"] is None                     # no requirement set -> no requirements call



# --- which database main() opens ----------------------------------------------

def test_a_database_that_is_not_there_is_refused_and_not_created(monkeypatch, tmp_path, capsys):
    missing = tmp_path / "typo.db"
    for name in ("run_once", "check_providers", "_run_scheduler", "pass_lock"):
        monkeypatch.setattr(run, name, lambda *_a, **_k: pytest.fail("the worker went on"))
    for mode in (["--once"], [], ["--run-now"], ["--test-connection"]):
        for path in (missing, tmp_path):                        # a directory is no database
            with pytest.raises(SystemExit) as exc:
                run.main([*mode, "--db", str(path)])
            assert exc.value.code == 2 and f"no database file at {path}" in capsys.readouterr().err
    assert not missing.exists()


def _database_opened(monkeypatch, argv) -> str:
    captured = {}
    monkeypatch.setattr(run, "run_once", lambda **kw: captured.update(kw))
    run.main(["--once", *argv])
    assert list(captured) == ["db_path"]        # nothing else of .env reaches a pass
    return captured["db_path"]


def test_the_flag_beats_the_environment_and_the_environment_the_env_file(monkeypatch, tmp_path):
    envfile = tmp_path / ".env"
    paths = {n: str(tmp_path / f"{n}.db") for n in ("file", "process", "flag")}
    for path in paths.values():
        open(path, "w").close()
    envfile.write_text(f"DB_PATH={paths['file']}\nOPENAI_API_KEY=secret\nTELEGRAM_CHAT_ID=c\n")
    argv = ["--env", str(envfile)]
    monkeypatch.setenv("DB_PATH", paths["process"])
    assert _database_opened(monkeypatch, [*argv, "--db", paths["flag"]]) == paths["flag"]
    assert _database_opened(monkeypatch, argv) == paths["process"]
    monkeypatch.setenv("DB_PATH", "")           # set to nothing is not set
    assert _database_opened(monkeypatch, argv) == paths["file"]
    monkeypatch.delenv("DB_PATH")
    before = dict(os.environ)
    assert _database_opened(monkeypatch, argv) == paths["file"]
    # The codex CLI inherits os.environ: nothing from .env, a key least of all, may enter it.
    assert dict(os.environ) == before


@pytest.mark.parametrize("mode", [["--once"], [], ["--run-now"], ["--test-connection"]])
@pytest.mark.parametrize("given", ["nothing", "an empty DB_PATH", "an empty .env value", "an empty --db"])
def test_without_a_database_the_worker_stops_before_it_opens_or_creates_one(
        mode, given, tmp_path, monkeypatch, capsys):
    cwd = tmp_path / "apps" / "worker"
    cwd.mkdir(parents=True)
    (tmp_path / "apps" / "web" / "prisma").mkdir(parents=True)     # where the old default was
    monkeypatch.chdir(cwd)
    monkeypatch.delenv("DB_PATH")
    if given == "an empty DB_PATH":
        monkeypatch.setenv("DB_PATH", "")
    if given == "an empty .env value":
        (cwd / ".env").write_text("DB_PATH=\n")
    files = sorted(tmp_path.rglob("*"))
    for name in ("run_once", "check_providers", "_run_scheduler", "pass_lock"):
        monkeypatch.setattr(run, name, lambda *_a, **_k: pytest.fail("the worker went on"))
    monkeypatch.setattr(run.db, "connect", lambda *_a: pytest.fail("a database was opened"))
    with pytest.raises(SystemExit) as exc:
        run.main([*mode, *(["--db", ""] if given == "an empty --db" else [])])
    assert exc.value.code == 2 and "DB_PATH" in capsys.readouterr().err
    assert sorted(tmp_path.rglob("*")) == files


# --- one pass at a time (the host pass lock) ---------------------------------

def test_a_second_pass_is_refused_while_the_first_holds_the_lock(tmp_path):
    # The real race: a hand-run pass landing inside a scheduled one. The second
    # acquisition must fail IMMEDIATELY (no blocking, no queueing) and name the holder.
    # Two fds on one file conflict under flock even inside one process, so this needs
    # no subprocess.
    lock = tmp_path / "pass.lock"
    with run.pass_lock(lock):
        with pytest.raises(run.PassInProgress) as exc:
            with run.pass_lock(lock):
                pytest.fail("a second pass acquired a lock the first one holds")
    assert str(os.getpid()) in str(exc.value)      # says WHICH process holds it
    assert "quota" in str(exc.value)               # and why a duplicate pass matters

    with run.pass_lock(lock):                      # released on normal exit
        pass


def test_a_stale_lockfile_does_not_wedge_the_pipeline(tmp_path):
    # Host killed mid-pass: the file survives with a dead pid in it, but the kernel
    # dropped the flock with the process. The next pass must take it with no operator
    # deleting anything by hand.
    #
    # This has to be a REAL subprocess that is REALLY killed. Writing a dead pid into a
    # file nobody ever flocked would pass against a plain PID-file implementation too,
    # and kernel-release-on-death is the entire reason flock was chosen over one.
    import subprocess
    import sys
    lock = tmp_path / "pass.lock"
    holder = subprocess.Popen(
        [sys.executable, "-c",
         "import fcntl,os,sys\n"
         "fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT, 0o644)\n"
         "fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)\n"
         "os.ftruncate(fd, 0); os.write(fd, f'{os.getpid()}\\n'.encode())\n"
         "print('held', flush=True)\n"
         "sys.stdin.read()\n",
         str(lock)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        assert holder.stdout.readline().strip() == "held"
        with pytest.raises(run.PassInProgress):     # genuinely held by another process
            with run.pass_lock(lock):
                pytest.fail("took a lock another process holds")
        holder.kill()                               # SIGKILL: no cleanup can run
        holder.wait(timeout=10)
    finally:
        if holder.poll() is None:
            holder.kill()
            holder.wait(timeout=10)

    assert lock.exists()                            # nothing unlinked it
    assert lock.read_text().strip() == str(holder.pid)   # ... and it still names the dead pid
    with run.pass_lock(lock):                       # taken anyway, no manual cleanup
        assert lock.read_text().strip() == str(os.getpid())


def test_an_unopenable_lock_is_not_reported_as_contention(tmp_path):
    # A root-owned leftover from one sudo run, a 0600 file, a missing TMPDIR: each makes
    # os.open fail forever, and "never unlinked" means nothing self-heals. The one thing
    # it must NOT do is claim a pass is already running, which would send the operator
    # hunting a process that does not exist.
    lock = tmp_path / "missing-dir" / "pass.lock"
    with pytest.raises(RuntimeError) as exc:
        with run.pass_lock(lock):
            pytest.fail("opened a lock under a directory that does not exist")
    assert not isinstance(exc.value, run.PassInProgress)
    assert str(lock) in str(exc.value)              # names the path to fix
    assert "--db" in str(exc.value)


def test_an_unwritable_lock_still_guards_the_pass(tmp_path, capsys):
    # The expensive shape of the same failure: one accidental `sudo python -m
    # ats_worker.run` leaves a root-owned lock file that is never unlinked. flock needs
    # no write access, so refusing here would trade a WORKING guard for a daemon that
    # stays `active (running)`, reports a healthy schedule and never completes a pass —
    # the RuntimeError would be raised inside the APScheduler job, where the executor
    # catches and logs it. Degrade to a read-only hold instead.
    lock = tmp_path / "pass.lock"
    lock.write_text("999\n")
    lock.chmod(0o444)
    with run.pass_lock(lock):
        # still exclusive: a second pass is refused, which is the whole point
        with pytest.raises(run.PassInProgress):
            with run.pass_lock(lock):
                pytest.fail("two passes held an unwritable lock at once")
    out = capsys.readouterr().out
    assert "read-only" in out                    # the degradation is announced,
    assert "NOT recorded" in out                 # and so is the lost pid diagnostic


def test_an_unreadable_lock_fails_loud_instead_of_degrading(tmp_path, monkeypatch):
    # The read-only fallback exists for a lock we can still READ. One we cannot open at
    # all has nothing to degrade to, so it must fail loud like any other unopenable
    # lock — never silently proceed without a guard, and never claim contention.
    lock = tmp_path / "pass.lock"
    lock.write_text("1\n")
    real_open = os.open

    def denied(p, flags, *a, **kw):     # both modes refused, as for a 0600 file
        if str(p) == str(lock):         # owned by another user
            raise PermissionError(errno.EACCES, "Permission denied")
        return real_open(p, flags, *a, **kw)

    monkeypatch.setattr(run.os, "open", denied)
    with pytest.raises(RuntimeError) as exc:
        with run.pass_lock(lock):
            pytest.fail("held a lock that could not be opened in either mode")
    assert not isinstance(exc.value, run.PassInProgress)
    assert str(lock) in str(exc.value)
    assert "--db" in str(exc.value)


def test_a_contender_never_names_a_dead_pid_as_the_holder(tmp_path):
    # The lock file is never unlinked, so its pid outlives the process that wrote it.
    # A read-only holder cannot overwrite it at all, and even a writable one has a
    # window between taking the flock and writing — so the bytes alone would make a
    # contender report a corpse as the running pass and send the operator hunting a
    # process that does not exist. That is the very "is this pid the same process"
    # guessing game flock exists to avoid.
    lock = tmp_path / "pass.lock"
    lock.write_text("999999\n")                  # a pid that is not running
    lock.chmod(0o444)                            # force the read-only hold
    with run.pass_lock(lock):
        with pytest.raises(run.PassInProgress) as exc:
            with run.pass_lock(lock):
                pytest.fail("two passes held the lock at once")
    assert "pid unknown" in str(exc.value)
    assert "999999" not in str(exc.value)


def test_a_contender_names_the_holder_when_the_pid_is_live(tmp_path):
    # The diagnostic still works in the normal case — the liveness check must not
    # turn every contention message into a useless "unknown".
    lock = tmp_path / "pass.lock"
    with run.pass_lock(lock):
        with pytest.raises(run.PassInProgress) as exc:
            with run.pass_lock(lock):
                pytest.fail("two passes held the lock at once")
    assert f"pid {os.getpid()}" in str(exc.value)


def test_a_filesystem_without_flock_is_not_reported_as_contention(monkeypatch, tmp_path):
    # NFS without lockd, some FUSE mounts: flock raises ENOLCK/ENOSYS rather than
    # EWOULDBLOCK. Reporting that as contention refuses EVERY pass forever while telling
    # the operator one is already running — a permanent silent outage.
    def no_locks(fd, op):
        raise OSError(errno.ENOLCK, "No locks available")
    monkeypatch.setattr(run.fcntl, "flock", no_locks)
    with pytest.raises(RuntimeError) as exc:
        with run.pass_lock(tmp_path / "pass.lock"):
            pytest.fail("took a lock on a filesystem that cannot lock")
    assert not isinstance(exc.value, run.PassInProgress)
    assert "not contention" in str(exc.value)


def test_the_lock_is_keyed_on_the_db_not_on_the_temp_dir(tmp_path, monkeypatch):
    # THE MONEY CASE. A systemd unit with PrivateTmp=yes, or a cron job with a sanitized
    # env, resolves a different temp dir than an interactive shell that exports TMPDIR.
    # Keyed on the temp dir, both passes acquired and both checked the same rows on
    # the paid backend. Keyed on the db, the second one is refused however TMPDIR moves.
    db = tmp_path / "applications.db"
    db.touch()
    with run.pass_lock(db_path=db):
        monkeypatch.setattr(run, "_LOCK_PATH", tmp_path / "some-other-tmp" / "pass.lock")
        with pytest.raises(run.PassInProgress):
            with run.pass_lock(db_path=str(db)):   # str vs Path, and a moved TMPDIR
                pytest.fail("two passes acquired the same db — quota spent twice")

    # ...and a relative path naming the same file is still the same lock.
    monkeypatch.chdir(tmp_path)
    with run.pass_lock(db_path=db):
        with pytest.raises(run.PassInProgress):
            with run.pass_lock(db_path="applications.db"):
                pytest.fail("a relative --db dodged the guard")

    # Two checkouts pointed at two DBs are genuinely independent and must NOT block.
    other = tmp_path / "other" / "applications.db"
    other.parent.mkdir()
    other.touch()
    with run.pass_lock(db_path=db):
        with run.pass_lock(db_path=other):
            pass

    assert run._lock_path_for(db) == tmp_path / "applications.db.pass.lock"


def test_the_lock_is_released_when_the_pass_raises(tmp_path):
    lock = tmp_path / "pass.lock"
    with pytest.raises(ValueError):
        with run.pass_lock(lock):
            raise ValueError("boom")
    with run.pass_lock(lock):
        pass


def test_main_once_refuses_to_start_inside_another_pass(monkeypatch, tmp_path):
    # End of the wiring: a refused pass runs NOTHING (no fetch, no paid score) and
    # exits non-zero with a readable message rather than waiting for the lock.
    calls: list = []
    monkeypatch.setattr(run, "run_once", lambda **kw: calls.append(kw))

    # Hold the lock for the SAME db main() will resolve — that is what the lock is keyed
    # on, so a test naming a different db would contend with nothing and pass vacuously.
    db = str(tmp_path / "applications.db")
    open(db, "w").close()
    with run.pass_lock(db_path=db):
        with pytest.raises(SystemExit) as exc:
            run.main(["--once", "--db", db, "--env", str(tmp_path / "none.env")])
    assert "already running" in str(exc.value)
    assert calls == []


def test_a_scheduled_pass_is_skipped_instead_of_dying(monkeypatch, tmp_path, caplog):
    # Daemon side of the refusal: a scheduled firing that finds the lock held must skip
    # THIS pass and leave the daemon scheduled. A hand run raises SystemExit instead, and
    # conflating the two would take the daemon down whenever an operator ran a pass by
    # hand.
    fired: list = []

    def fake_scheduler(job):
        # Fire the registered job once, the way a real tick would, then return instead
        # of blocking. Discarding the callable would leave nothing under test.
        fired.append(job)
        job()

    monkeypatch.setattr(run, "_run_scheduler", fake_scheduler)
    calls: list = []
    monkeypatch.setattr(run, "run_once", lambda **kw: calls.append(kw))
    monkeypatch.setattr(run.db, "connect", lambda path: type("C", (), {"close": lambda self: None})())
    monkeypatch.setattr(run.db, "schema_problem", lambda conn: None)
    monkeypatch.setattr(run.db, "get_runtime_settings", lambda conn: None)
    monkeypatch.setattr(run, "last_counted_start", lambda conn, **_: None)  # launch pass too
    monkeypatch.setattr(run.db, "profile_confirmed_at", lambda conn: None)
    monkeypatch.setattr(run, "first_fetch_owed", lambda conn, **_: False)
    monkeypatch.setattr(run.db, "latest_pass_failure", lambda conn: None)

    db = str(tmp_path / "applications.db")
    open(db, "w").close()
    with run.pass_lock(db_path=db):
        run.main(["--db", db, "--env", str(tmp_path / "none.env")])

    assert calls == []                                   # the pass did not run
    # WARNING on the logging stream, not stdout: "a pass did not run" is the same signal
    # APScheduler emits for a misfire or a max-instances skip, and an operator reading
    # journald needs the two interleaved rather than split across stdout and stderr.
    assert "skipping this pass" in caplog.text
    assert {r.levelname for r in caplog.records} == {"WARNING"}
    assert len(fired) == 1                               # ... but the daemon lives on


def test_main_once_takes_the_lock_and_gives_it_back(monkeypatch, tmp_path):
    # The lock is held for one pass, not for the process lifetime — otherwise a
    # daemon would hold it across its whole run and block every hand-run pass.
    calls: list = []
    monkeypatch.setattr(run, "run_once", lambda **kw: calls.append(kw))

    db = str(tmp_path / "applications.db")
    open(db, "w").close()
    run.main(["--once", "--db", db, "--env", str(tmp_path / "none.env")])
    assert len(calls) == 1
    with run.pass_lock(db_path=db):                # free again
        pass


# --- the daemon: launch and hourly ticks (the rule itself: test_schedule.py) -------------

# The daemon's injected clock: 2026-12-04T05:00:00Z, 00:00 America/New_York.
NOW = 1796360400.0


def _stamp(epoch: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(epoch))


def _daemon_harness(monkeypatch, schedule_hours=4, with_ticks=False, last_started="recent"):
    """Wire `main` for a daemon run with no apscheduler and no pipeline.

    `started` and `passes` append into a shared `order` list as well, so a test can
    assert SEQUENCE and not just counts — the stub returns instead of blocking, which
    hides the one thing that matters about `--run-now` (see the ordering test).
    The clock is `NOW`; by default the last pass started an hour short of one interval
    ago, so there is no launch pass.
    """
    order: list = []
    started: list = []
    passes: list = []
    ticks: list = []

    def fake_scheduler(job):
        started.append(1)
        order.append("scheduler")
        ticks.append(job)

    def fake_run_once(**kw):
        passes.append(kw)
        order.append("pass")

    monkeypatch.setattr(run, "_run_scheduler", fake_scheduler)
    monkeypatch.setattr(run, "run_once", fake_run_once)
    monkeypatch.setattr(run.db, "connect", lambda path: type("C", (), {"close": lambda self: None})())
    monkeypatch.setattr(run.db, "schema_problem", lambda conn: None)
    # The pass interval is a stored runtime setting (#252), read at every tick.
    stored = {"pass_interval_hours": schedule_hours}
    monkeypatch.setattr(run.db, "get_runtime_settings", lambda conn: dict(stored))
    if last_started == "recent":
        last_started = _stamp(NOW - (schedule_hours - 1) * 3600)
    monkeypatch.setattr(run, "last_counted_start", lambda conn, **_: last_started)
    monkeypatch.setattr(run.db, "profile_confirmed_at", lambda conn: None)
    monkeypatch.setattr(run, "first_fetch_owed", lambda conn, **_: False)
    monkeypatch.setattr(run.db, "latest_pass_failure", lambda conn: None)
    monkeypatch.setattr(run, "_clock", lambda: NOW)
    if with_ticks:
        return started, passes, order, ticks, stored
    return started, passes, order


def test_the_hourly_tick_reads_the_stored_interval_at_every_firing(monkeypatch, tmp_path):
    # An interval changed in the web, shorter or longer, applies from the next tick with no
    # restart.
    started, passes, order, ticks, stored = _daemon_harness(
        monkeypatch, 24, with_ticks=True, last_started=_stamp(NOW - 8 * 3600))
    run.main(["--env", str(tmp_path / "none.env")])
    (tick,) = ticks
    tick()
    assert passes == []                    # 8h into 24h
    stored["pass_interval_hours"] = 6      # shorter: overdue at once
    tick()
    assert len(passes) == 1
    stored["pass_interval_hours"] = 12     # longer than the 8h gone by
    tick()
    assert len(passes) == 1


def test_an_interval_that_is_not_a_whole_number_cannot_crash_the_daemon(monkeypatch, tmp_path, capsys):
    # A hand-written 1.5 divides 24. `resolve` refuses it, so the daemon starts on the
    # default, says why once, and every tick stays on 24h.
    monkeypatch.setattr(run, "_last_schedule_problem", [None])
    started, passes, order, ticks, stored = _daemon_harness(
        monkeypatch, 1.5, with_ticks=True, last_started=_stamp(NOW - 3 * 3600))
    run.main(["--env", str(tmp_path / "none.env")])
    (tick,) = ticks
    tick()
    tick()
    assert passes == []                    # 3h is due at 1.5h, not at 24h
    out = capsys.readouterr().out
    assert out.count("[schedule] pass_interval_hours") == 1 and "(every 24h;" in out


def test_a_daemon_start_with_no_pass_record_runs_a_pass_at_launch(monkeypatch, tmp_path):
    # A new install judges postings without a second command (#324).
    started, passes, order = _daemon_harness(monkeypatch, last_started=None)
    run.main(["--env", str(tmp_path / "none.env")])
    assert order == ["pass", "scheduler"]


def test_a_daemon_start_an_interval_after_the_last_pass_runs_one(monkeypatch, tmp_path):
    started, passes, order = _daemon_harness(monkeypatch, 4, last_started=_stamp(NOW - 4 * 3600))
    run.main(["--env", str(tmp_path / "none.env")])
    assert len(passes) == 1


def test_a_daemon_start_soon_after_a_pass_waits_and_says_until_when(monkeypatch, tmp_path, capsys):
    # A crash loop must not become a pass loop: a container restarting every few seconds
    # would otherwise start a pass, with its provider calls and board requests, each time.
    started, passes, order = _daemon_harness(monkeypatch, 24, last_started=_stamp(NOW - 30))
    for _ in range(3):
        run.main(["--env", str(tmp_path / "none.env")])
    assert passes == [] and len(started) == 3
    out = capsys.readouterr().out
    assert "no pass at launch: the last one started at 2026-12-04T04:59:30.000Z" in out
    # NOW is 05:00 and that pass started in the hour from 04:00.
    assert "next pass expected at 2026-12-05 04:00 UTC (every 24h;" in out


def test_the_startup_line_names_the_tick_that_runs_the_next_pass(monkeypatch, tmp_path, capsys):
    # After a launch pass the line counts from that pass, not from the one before it.
    started, passes, order = _daemon_harness(monkeypatch, 6, last_started=None)

    def record(**kw):
        passes.append(kw)
        monkeypatch.setattr(run, "last_counted_start", lambda conn, **_: _stamp(NOW))
    monkeypatch.setattr(run, "run_once", record)
    monkeypatch.setattr(run, "_clock", lambda: NOW + 120)
    run.main(["--env", str(tmp_path / "none.env")])
    out = capsys.readouterr().out
    assert len(passes) == 1 and "running a pass at launch: no pass has run yet" in out
    assert "next pass expected at 2026-12-04 11:00 UTC (every 6h;" in out


def test_run_now_runs_exactly_one_pass_before_the_scheduler_takes_over(monkeypatch, tmp_path):
    # `--run-now` forces the launch pass after a recent one. Exactly one, and BEFORE the
    # scheduler blocks — a second pass here would double the startup cost of the paid stages,
    # and running it after `_run_scheduler` would never happen at all, since that call
    # blocks for the life of the daemon.
    started, passes, order = _daemon_harness(monkeypatch)
    run.main(["--run-now", "--env", str(tmp_path / "none.env")])
    assert len(passes) == 1
    assert started == [1]


def test_run_now_forces_the_launch_pass_only_never_an_hourly_tick(monkeypatch, tmp_path):
    # Forced at every tick, it would run a pass, and spend provider quota, every hour.
    started, passes, order, ticks, _ = _daemon_harness(monkeypatch, 24, with_ticks=True)
    launch = _stamp(NOW)
    run.main(["--run-now", "--env", str(tmp_path / "none.env")])
    monkeypatch.setattr(run, "last_counted_start", lambda conn, **_: launch)
    for hour in range(1, 24):
        monkeypatch.setattr(run, "_clock", lambda: NOW + hour * 3600)
        ticks[0]()
    assert len(passes) == 1
    monkeypatch.setattr(run, "_clock", lambda: NOW + 24 * 3600)
    ticks[0]()
    assert len(passes) == 2


def test_the_startup_line_says_when_a_last_pass_in_the_future_stops_holding_passes_back(
        monkeypatch, tmp_path, capsys, caplog):
    started, passes, order = _daemon_harness(monkeypatch, 6, last_started=_stamp(NOW + 30 * 3600))
    run.main(["--env", str(tmp_path / "none.env")])
    assert passes == [] and "started in the future (2026-12-05T11:00:00.000Z)" in caplog.text
    assert "next pass expected at 2026-12-05 17:00 UTC (every 6h;" in capsys.readouterr().out
    _daemon_harness(monkeypatch, 6, last_started="not a time")
    run.main(["--env", str(tmp_path / "none.env")])
    assert "no pass is expected until the problem above is fixed" in capsys.readouterr().out


def test_run_now_and_once_together_are_a_parser_error(monkeypatch, tmp_path):
    # They are two different programs: --once runs a pass and EXITS, --run-now runs a pass
    # and then stays on the schedule forever. Silently picking one would either strand an
    # operator's foreground shell or exit a daemon they meant to leave running.
    _daemon_harness(monkeypatch)
    with pytest.raises(SystemExit) as exc:
        run.main(["--run-now", "--once", "--env", str(tmp_path / "none.env")])
    assert exc.value.code == 2


def test_run_now_runs_its_pass_BEFORE_the_scheduler_starts(monkeypatch, tmp_path):
    # Sequence, not count — and the count-only assertion above cannot see this. In
    # production `_run_scheduler` BLOCKS for the daemon's lifetime, so if the two calls
    # were the other way round `--run-now` would never run a pass at all, and every test
    # that stubs the scheduler with a returning lambda would still pass.
    started, passes, order = _daemon_harness(monkeypatch)
    run.main(["--run-now", "--env", str(tmp_path / "none.env")])
    assert order == ["pass", "scheduler"]


def test_a_contended_run_now_logs_and_still_starts_the_scheduler(monkeypatch, tmp_path,
                                                                 caplog):
    # `--run-now` is documented as "run one pass immediately, THEN keep the
    # schedule". A hand pass holding the lock must therefore cost the startup pass, not
    # the daemon: exiting here would mean a worker that refuses to come up for as long as
    # an operator's `--once` is running. Only a foreground `--once` exits.
    started, passes, order = _daemon_harness(monkeypatch)
    db = str(tmp_path / "applications.db")
    open(db, "w").close()
    with run.pass_lock(db_path=db):
        run.main(["--run-now", "--db", db, "--env", str(tmp_path / "none.env")])
    assert passes == []                 # the startup pass was refused...
    assert started == [1]               # ...and the daemon came up anyway
    assert "skipping this pass" in caplog.text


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

    run._run_scheduler(lambda: None)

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
    run._run_scheduler(lambda: None)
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
        run._run_scheduler(lambda: None)
        assert root.handlers, "the daemon installed no handler"
        assert "%(asctime)s" in root.handlers[0].formatter._fmt
    finally:
        root.handlers = saved


# --- candidate profile (#224): the stored row is the only candidate input -----------


def _capture_fetch(monkeypatch) -> dict:
    _stub_stages(monkeypatch)
    seen: dict = {}

    def run_fetch(conn, companies, title_filter, *, candidate=None, **k):
        seen.update(k, title_filter=title_filter, candidate=candidate)
        return 0
    monkeypatch.setattr(run.pipeline, "run_fetch", run_fetch)
    return seen


def _set(dbfile, sql):
    conn = dbmod.connect(str(dbfile))
    conn.execute(sql)
    conn.commit()
    conn.close()


def test_a_fresh_install_is_configured_by_the_row_alone(monkeypatch, tmp_path):
    seen = _capture_fetch(monkeypatch)
    dbfile = tmp_path / "applications.db"
    bootstrap_db(str(dbfile))
    run_pass(dbfile, provider_backend="ollama")
    assert seen["candidate"] is None and seen["title_filter"] == []
    assert dbmod.get_candidate_profile(dbmod.connect(str(dbfile))) is None

    # Configured only through the form / set_candidate_profile: the row drives the scope
    # and the requirements stage, with the degree derived from the education rows.
    _set(dbfile, "INSERT INTO candidate_profile (id, title_include, education, actor, "
                 "updated_at, confirmed_at) VALUES (1, '[\"engineer\"]', '[{\"degree\":\"bachelor''s\",\"field\":\"CS\"},"
                 "{\"degree\":\"phd\",\"field\":\"Math\"}]', 'web', '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z')")
    run_pass(dbfile, provider_backend="ollama")
    assert seen["title_filter"] == ["engineer"]
    assert seen["candidate"]["highest_degree"] == "phd"


def test_run_once_rejects_an_off_vocabulary_stored_value(monkeypatch, tmp_path):
    _capture_fetch(monkeypatch)
    dbfile = tmp_path / "applications.db"
    bootstrap_db(str(dbfile))
    _set(dbfile, "INSERT INTO candidate_profile (id, work_authorization, actor, updated_at) "
                 "VALUES (1, 'F-1 OPT', 'mcp', '2026-11-18T00:00:00Z')")
    with pytest.raises(run.profile.ProfileError, match="work_authorization"):
        run_pass(dbfile, provider_backend="ollama")
