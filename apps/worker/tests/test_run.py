"""TDD for the entrypoint: --once runs the three stages in order, env plumbing."""
from __future__ import annotations

import errno
import os
import sqlite3
import time

import pytest

from ats_worker import db as dbmod
from ats_worker import run
from ats_worker import requirements as requirements_mod
from tests._helpers import (
    bootstrap_confirmed_db, bootstrap_db, insert_boards, make_posting, write_profile)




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
    """For tests that run run_once over a FakeConn: the worker_runs writes are no-ops."""
    monkeypatch.setattr(run.db, "schema_problem", lambda conn: None)
    monkeypatch.setattr(run.db, "start_pass", lambda conn, **_: 1)
    monkeypatch.setattr(run.db, "update_pass_config", lambda *_a, **_k: None)
    monkeypatch.setattr(run.db, "update_pass_counts", lambda *_a, **_k: None)
    monkeypatch.setattr(run.db, "finish_pass", lambda *_a, **_k: None)
    monkeypatch.setattr(run.db, "get_triage_candidates", lambda conn: [])
    monkeypatch.setattr(run.db, "get_runtime_settings", lambda conn: None)
    monkeypatch.setattr(run, "_read_secrets", lambda conn: {})


def test_run_once_fetch_only_stops_before_the_requirements(monkeypatch):
    # --fetch-only must return BEFORE any requirements call (a quota-free board refresh).
    order = []
    for stage, ret in (("run_fetch", 0), ("run_expire", 0), ("run_requirements", None)):
        monkeypatch.setattr(run.pipeline, stage,
                            lambda *a, _s=stage, **k: order.append(_s))

    class FakeConn:
        def close(self):
            pass

    monkeypatch.setattr(run.db, "connect", lambda path: FakeConn())
    _stub_pass_record(monkeypatch)
    monkeypatch.setattr(run.db, "get_candidate_profile", lambda conn: None)
    monkeypatch.setattr(run.db, "get_watchlist",
                        lambda conn: [{"source": "greenhouse", "slug": "a", "name": "A"}])
    monkeypatch.setattr(run.db, "count_in_progress", lambda conn: 0)

    run.run_once(db_path=":memory:", env=_ENV,
                 fetch_only=True)
    assert order == ["run_fetch", "run_expire"]  # no requirements stage


def test_run_once_defaults_codex_to_luna_medium(monkeypatch, tmp_path):
    dbfile = bootstrap_confirmed_db(tmp_path / "codex-requirements.db")
    captured = {}
    extract = lambda *_args: {"screen": {}}
    monkeypatch.setattr(run.pipeline, "run_fetch", lambda *_args, **_kwargs: 0)
    monkeypatch.setattr(run.pipeline, "run_expire", lambda *_args, **_kwargs: 0)
    monkeypatch.setattr(run, "make_extractor", lambda *args, **kwargs: (
        captured.update(make_extractor=(args, kwargs)) or extract))
    monkeypatch.setattr(run.pipeline, "run_requirements", lambda *_args, **kwargs:
                        captured.update(run_requirements=kwargs))

    monkeypatch.setattr(run, "capture_usage", lambda path, backend:
                        captured.update(usage=(path, backend)) or True)

    run.run_once(db_path=str(dbfile), env={}, provider_backend="codex")

    assert captured["make_extractor"][1]["provider_model"] == "gpt-5.6-luna"
    assert captured["make_extractor"][1]["provider_effort"] == "medium"
    assert captured["run_requirements"]["model"] == "gpt-5.6-luna"
    assert captured["run_requirements"]["effort"] == "medium"
    assert captured["run_requirements"]["limit"] is None   # no cap unless one is set (#252)
    assert captured["run_requirements"]["requirements_workers"] == 1
    assert captured["run_requirements"]["clock"] is run._now
    assert captured["usage"] == (str(tmp_path / "quota.json"), "codex")


@pytest.mark.parametrize("backend,captures", [("claude-code", True), ("api", False),
                                                ("ollama", False)])
def test_run_once_captures_quota_only_for_subscription_backends(
        backend, captures, monkeypatch, tmp_path):
    dbfile = bootstrap_confirmed_db(tmp_path / "q.db")
    seen = []
    monkeypatch.setattr(run.pipeline, "run_fetch", lambda *_a, **_k: 0)
    monkeypatch.setattr(run.pipeline, "run_expire", lambda *_a, **_k: 0)
    monkeypatch.setattr(run, "make_extractor", lambda *_a, **_k: None)
    monkeypatch.setattr(run.pipeline, "run_requirements", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "capture_usage", lambda path, b: seen.append((path, b)))
    run.run_once(db_path=str(dbfile), env={},
                 provider_backend=backend, provider_model="m")
    assert seen == ([(str(tmp_path / "quota.json"), backend)] if captures else [])


# --- watchlist bootstrap + feed wiring ------------------------------------

_ENV = {"ANTHROPIC_API_KEY": "k", "TELEGRAM_BOT_TOKEN": "t",
        "TELEGRAM_CHAT_ID": "c", "OLLAMA_HOST": "h"}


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
    run.main(["--once", "--db", dbfile, "--provider-backend", "ollama"])
    conn = dbmod.connect(dbfile)
    assert seen == [[]]
    assert conn.execute("SELECT COUNT(*) FROM watched_companies").fetchone()[0] == 0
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
    run.run_once(db_path=str(dbfile), env=_ENV, provider_backend="ollama")
    assert "browser" not in seen["sources"] and "greenhouse" in seen["sources"]
    # The skipped row says why it has no fetch record, rather than reading never fetched.
    row = dbmod.connect(str(dbfile)).execute(
        "SELECT * FROM watched_companies WHERE source='browser'").fetchone()
    assert (row["last_fetch_status"], dbmod.board_health(row)) == ("disabled", "disabled")

    # browser sources stored on: they pass through
    conn = dbmod.connect(str(dbfile))
    conn.execute("INSERT INTO runtime_settings (id, browser_sources) VALUES (1, 1)")
    conn.commit()
    conn.close()
    run.run_once(db_path=str(dbfile), env=_ENV, provider_backend="ollama")
    assert "browser" in seen["sources"]


def test_browser_sources_on_without_playwright_are_reported(monkeypatch, tmp_path, capsys):
    # #254: turning browser sources on where the worker lacks Playwright is said in the
    # pass output and the pass record (the web reads `playwright`), not skipped silently.
    _stub_stages(monkeypatch)
    monkeypatch.setattr(run, "playwright_available", lambda: False)
    monkeypatch.setattr(run.pipeline, "run_fetch", lambda *a, **k: 0)
    dbfile = bootstrap_db(tmp_path / "applications.db")
    conn = dbmod.connect(dbfile)
    conn.execute("INSERT INTO runtime_settings (id, browser_sources) VALUES (1, 1)")
    conn.commit()
    run.run_once(db_path=dbfile, env=_ENV, fetch_only=True)
    # No browser board on the watchlist: nothing would fail, so nothing is said.
    assert "no Playwright" not in capsys.readouterr().out
    insert_boards(conn, [{"source": "browser", "slug": "b", "name": "B",
                          "recipe": {"url": "https://example.com/jobs"}}])
    run.run_once(db_path=dbfile, env=_ENV, fetch_only=True)
    assert "browser sources are on, but this worker has no Playwright" in capsys.readouterr().out
    config = conn.execute("SELECT config_json FROM worker_runs ORDER BY id DESC").fetchone()[0]
    assert '"playwright":false' in config
    conn.execute("UPDATE runtime_settings SET browser_sources=0")
    conn.commit()
    run.run_once(db_path=dbfile, env=_ENV, fetch_only=True)
    config = conn.execute("SELECT config_json FROM worker_runs ORDER BY id DESC").fetchone()[0]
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
    run.run_once(db_path=str(dbfile), env=_ENV, provider_backend="ollama")
    assert seen == {"fetched": True}


def test_run_once_runs_enabled_feed_and_skips_disabled(monkeypatch, tmp_path):
    _stub_stages(monkeypatch)
    calls = []
    monkeypatch.setattr(run.pipeline, "run_feed",
                        lambda conn, *, now, feed_fn, keep_categories, feed_name, **k:
                        calls.append((feed_name, keep_categories)) or 0)
    dbfile = tmp_path / "applications.db"
    bootstrap_db(str(dbfile))

    def store(sql):
        conn = dbmod.connect(str(dbfile))
        conn.execute(sql)
        conn.commit()
        conn.close()

    store("INSERT INTO runtime_settings (id, feeds_enabled, feed_categories) "
          "VALUES (1, 1, '[\"Software\"]')")
    run.run_once(db_path=str(dbfile), env=_ENV, provider_backend="ollama")
    assert calls == [("simplify", ["Software"])]

    calls.clear()
    store("UPDATE runtime_settings SET feeds_enabled=0")
    run.run_once(db_path=str(dbfile), env=_ENV, provider_backend="ollama")
    assert calls == []


@pytest.mark.parametrize("name,new", sorted(run.RETIRED_ENV.items()))
@pytest.mark.parametrize("where", ["env_file", "process"])
def test_a_retired_environment_name_refuses_startup_and_names_the_new_one(
        monkeypatch, tmp_path, name, new, where):
    # #316: SCREEN_BACKEND (or any retired name) still set after the upgrade must not be
    # ignored: the stage would run on another provider and store its verdict once. No
    # pass starts, and nothing reads the old name as a fallback.
    import os as _os
    monkeypatch.setattr(_os, "environ", {k: v for k, v in _os.environ.items()
                                         if k not in run.RETIRED_ENV})
    env_file = tmp_path / ".env"
    env_file.write_text(f"{name}=x\n" if where == "env_file" else "")
    if where == "process":
        _os.environ[name] = "x"
    monkeypatch.setattr(run, "run_once", lambda **kw: pytest.fail("a pass started"))
    with pytest.raises(SystemExit) as exc:
        run.main(["--once", "--env", str(env_file), "--db", str(tmp_path / "db.sqlite")])
    assert f"{name} is no longer read: use {new}" in str(exc.value.code)


def test_a_current_name_that_shares_a_prefix_with_a_retired_one_starts_the_worker(
        monkeypatch, tmp_path):
    # Whole names only: OLLAMA_HOST is not OLLAMA_MODEL, PROVIDER_API_KEY is the new name.
    import os as _os
    monkeypatch.setattr(_os, "environ", {k: v for k, v in _os.environ.items()
                                         if k not in run.RETIRED_ENV})
    _os.environ["OLLAMA_HOST"] = "http://localhost:11434"
    env_file = tmp_path / ".env"
    env_file.write_text("PROVIDER_API_KEY=k\nPROVIDER_API_BASE_URL=http://x\n"
                        "REQUIREMENTS_EVAL_BACKEND=ollama\n")
    started = []
    monkeypatch.setattr(run, "run_once", lambda **kw: started.append(kw))
    run.main(["--once", "--env", str(env_file), "--db", str(tmp_path / "db.sqlite")])
    assert len(started) == 1


def test_run_once_provider_backend_none_makes_no_provider_call(monkeypatch, tmp_path):
    # A GPU-less user: the pass must complete with zero requirements calls.
    _stub_stages(monkeypatch)
    seen = {}
    monkeypatch.setattr(run, "make_extractor",
                        lambda backend, **kw: seen.setdefault("backend", backend))
    dbfile = tmp_path / "applications.db"
    bootstrap_confirmed_db(str(dbfile))
    run.run_once(db_path=str(dbfile), env=_ENV, provider_backend="none")
    assert seen["backend"] == "none"


def test_run_once_uses_provider_model_override(monkeypatch, tmp_path):
    # --provider-model must reach the hosted adapter's build call.
    # make_extractor itself already threads provider_model per-call (Task 5); the gap
    # this closes is run_once accepting and forwarding it at all.
    _stub_stages(monkeypatch)
    seen = {}
    monkeypatch.setattr(
        requirements_mod, "make_api_extract",
        lambda **kw: seen.update(model=kw["model"]) or (lambda p, s: {}))
    dbfile = tmp_path / "applications.db"
    bootstrap_confirmed_db(str(dbfile))
    run.run_once(db_path=str(dbfile), env=_ENV, provider_backend="api",
                 provider_model="claude-sonnet-5")
    assert seen["model"] == "claude-sonnet-5"


# --- run_once builds the candidate + plumbs Ollama env (the real wiring) ---

def _run_once_capturing_requirements(monkeypatch, tmp_path, env, **profile_fields):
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

    run.run_once(db_path=str(dbfile), env=env, provider_backend="ollama")
    return captured


def test_run_once_builds_candidate_and_honors_num_ctx(monkeypatch, tmp_path):
    env = {"OLLAMA_NUM_CTX": "4096", "OLLAMA_HOST": "http://ol:11434",
           "ANTHROPIC_API_KEY": "k", "TELEGRAM_BOT_TOKEN": "t", "TELEGRAM_CHAT_ID": "c"}
    captured = _run_once_capturing_requirements(
        monkeypatch, tmp_path, env, education=[{"degree": "master's", "field": ""}],
        locations=["remote", "USA"])
    kw = captured["kwargs"]
    cand = kw["candidate"]
    assert cand["highest_degree"] == "master's"  # the derived DEGREES value
    assert cand["locations"] == ["remote", "USA"]
    assert cand["exclude_internships"] is False        # defaults off; plumbed through
    assert kw["num_ctx"] == 4096                       # OLLAMA_NUM_CTX honored
    assert captured["extract_kwargs"]["ollama_host"] == "http://ol:11434"






def test_make_extractor_none_returns_no_extract():
    # --provider-backend none must produce NO callable at all — evaluate_requirements then runs
    # the deterministic gates only and never attempts a provider call.
    assert run.make_extractor("none", env={}, http=None) is None


def test_make_extractor_ollama_builds_a_working_extract(monkeypatch):
    calls = []

    class FakeHttp:
        def post(self, url, json=None, timeout=None):
            calls.append(url)

            class R:
                status_code = 200

                @staticmethod
                def raise_for_status():
                    pass

                @staticmethod
                def json():
                    return {"response": '{"screen": {}}'}
            return R()

    extract = run.make_extractor("ollama", env={"OLLAMA_HOST": "http://x:11434"},
                                http=FakeHttp(), model="m")
    assert extract("prompt", {}) == {"screen": {}}
    assert calls == ["http://x:11434/api/generate"]


def test_make_extractor_codex_wires_model(monkeypatch):
    # Same dispatch pattern as the HTTP backends: the seam only needs to pass the
    # right model through, so the real (subprocess-shelling) adapter is faked out.
    monkeypatch.setattr(requirements_mod, "make_codex_extract", lambda model: ("codex", model))
    assert run.make_extractor("codex", env={}, http=None) == (
        "codex", "gpt-5.6-luna")
    assert run.make_extractor("codex", env={}, http=None,
                             provider_model="gpt-5.6-luna") == ("codex", "gpt-5.6-luna")


def test_make_extractor_codex_wires_reasoning_effort(monkeypatch):
    monkeypatch.setattr(requirements_mod, "make_codex_extract",
        lambda model, reasoning_effort=None: ("codex", model, reasoning_effort))
    assert run.make_extractor("codex", env={}, http=None,
                             provider_model="gpt-5.6-luna",
                             provider_effort="medium") == (
        "codex", "gpt-5.6-luna", "medium")


@pytest.mark.parametrize("flag", ["--screen-only", "--refresh-unscored",
                                  "--screen-unlimited"])
def test_retired_mode_flags_are_gone(flag, tmp_path, capsys):
    # A service file that still passes one must fail loudly, not run a different pass.
    with pytest.raises(SystemExit):
        run.main(["--once", flag,
                  "--db", str(tmp_path / "db.sqlite")])
    assert f"unrecognized arguments: {flag}" in capsys.readouterr().err


@pytest.mark.parametrize("mode_args", [
    ["--requirements-call-cap", "0"],
])
def test_invalid_requirements_combinations_fail_before_config_or_db(
        mode_args, tmp_path, monkeypatch):
    env_file = tmp_path / ".env"
    env_file.write_text("")
    with pytest.raises(SystemExit):
        run.main([*mode_args, "--once",
                  "--env", str(env_file), "--db", str(tmp_path / "db.sqlite")])


def test_rescreen_screened_is_gone(tmp_path, capsys):
    # Each posting is evaluated once (#225): there is no re-run flag to clear results.
    with pytest.raises(SystemExit):
        run.main(["--once", "--rescreen-screened",
                  "--db", str(tmp_path / "db.sqlite")])
    assert "unrecognized arguments: --rescreen-screened" in capsys.readouterr().err


@pytest.mark.parametrize("old,new", sorted(run.RETIRED_FLAGS.items()))
def test_a_renamed_flag_is_refused_and_names_its_new_name(tmp_path, capsys, old, new):
    # #316: no old flag is kept for compatibility; startup names the new one.
    with pytest.raises(SystemExit) as exc:
        run.main(["--once", f"{old}=1", "--db", str(tmp_path / "db.sqlite")])
    assert exc.value.code == 2
    assert f"{old} was renamed: use {new}" in capsys.readouterr().err


def test_make_extractor_claude_code_wires_model(monkeypatch):
    # Same dispatch pattern. provider_model=None (the default) must pass through as
    # None rather than a hard-coded default — make_claude_code_extract's own
    # `model=None` picks the CLI's default model in that case.
    monkeypatch.setattr(requirements_mod, "make_claude_code_extract", lambda model: ("claude-code", model))
    assert run.make_extractor("claude-code", env={}, http=None) == ("claude-code", None)
    assert run.make_extractor("claude-code", env={}, http=None,
                             provider_model="claude-opus-4-8") == (
        "claude-code", "claude-opus-4-8")


def test_make_extractor_api_wires_base_url_key_and_model(monkeypatch):
    seen = {}
    monkeypatch.setattr(requirements_mod, "make_api_extract",
                        lambda **kw: seen.update(kw) or "X")
    env = {"PROVIDER_API_BASE_URL": "https://openrouter.ai/api/v1/", "PROVIDER_API_KEY": "k"}
    assert run.make_extractor("api", env=env, http="H", provider_model="vendor/m") == "X"
    assert seen == {"base_url": "https://openrouter.ai/api/v1", "api_key": "k",
                    "model": "vendor/m", "http": "H"}
    run.make_extractor("api", env={}, provider_model="m")
    assert seen["base_url"] == "https://api.openai.com/v1" and seen["api_key"] is None


def test_make_extractor_api_requires_a_model():
    with pytest.raises(ValueError, match="needs a model"):
        run.make_extractor("api", env={"PROVIDER_API_KEY": "k"})


def test_ollama_ignores_a_leftover_provider_model():
    assert run.provider_model_for("ollama", provider_model="gpt-5.6-luna",
                                ollama_model="custom:1b") == "custom:1b"
    assert run.provider_model_for("ollama", provider_model="gpt-5.6-luna") == "qwen3.5:4b"


def test_main_rejects_api_without_a_model_before_any_work(tmp_path, monkeypatch, capsys):
    env_file = tmp_path / ".env"
    env_file.write_text("")
    monkeypatch.setattr(run, "run_once", lambda *a, **k: pytest.fail("must not run"))
    with pytest.raises(SystemExit):
        run.main(["--once", "--provider-backend", "api", "--env", str(env_file),
                  "--db", str(tmp_path / "d.db")])
    assert "needs --provider-model" in capsys.readouterr().err


@pytest.mark.parametrize("retired", ["openai-api", "claude-api"])
def test_main_rejects_retired_backends_before_any_work(retired, tmp_path, monkeypatch, capsys):
    env_file = tmp_path / ".env"
    env_file.write_text("")
    monkeypatch.setattr(run, "run_once", lambda *a, **k: pytest.fail("must not run"))
    with pytest.raises(SystemExit):
        run.main(["--once", "--provider-backend", retired, "--env", str(env_file),
                  "--db", str(tmp_path / "d.db")])
    assert "use --provider-backend api" in capsys.readouterr().err


def test_make_extractor_rejects_unknown_backend():
    with pytest.raises(ValueError, match="unknown provider backend"):
        run.make_extractor("gpt9", env={}, http=None)


def test_there_is_no_default_provider_backend(tmp_path, monkeypatch):
    # "Auto-detection must never select a paid backend" is satisfied BY CONSTRUCTION:
    # there is no auto-detection and no default (#252). With no provider stored and
    # none given, the flag layer is empty and the pass fails settings_invalid.
    env_file = tmp_path / ".env"
    env_file.write_text("")
    seen = {}
    monkeypatch.setattr(run, "run_once", lambda **kw: seen.update(kw))
    run.main(["--once", "--env", str(env_file), "--db", str(tmp_path / "d.db")])
    assert seen["provider_backend"] is None
    assert not hasattr(run, "DEFAULT_PROVIDER_BACKEND")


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

    run.run_once(db_path=":memory:", env=_ENV, provider_backend="ollama")
    assert captured["max_age_days"] == 30
    assert captured["title_exclude"] == ["intern"]
    assert captured["candidate"]["locations"] == ["USA"]


def test_run_once_empty_candidate_skips_requirements(monkeypatch, tmp_path):
    env = {"OLLAMA_HOST": "h", "ANTHROPIC_API_KEY": "k",
           "TELEGRAM_BOT_TOKEN": "t", "TELEGRAM_CHAT_ID": "c"}
    kw = _run_once_capturing_requirements(monkeypatch, tmp_path, env)["kwargs"]
    assert kw["candidate"] is None                     # is_empty() -> no requirements call
    assert kw["num_ctx"] == 8192                        # default when env omits it



# --- main() honors .env for argparse defaults -------------------------------

def test_main_reads_only_db_path_from_the_env_file(monkeypatch, tmp_path):
    # DB_PATH in .env reaches run_once (the bug where load_env's dict was never merged
    # into os.environ). No runtime setting is read from .env (#252, decision A3).
    import os as _os
    monkeypatch.setattr(_os, "environ", dict(_os.environ))
    _os.environ.pop("DB_PATH", None)

    envfile = tmp_path / ".env"
    envfile.write_text(
        "DB_PATH=/tmp/from-env.db\n"
        "ANTHROPIC_API_KEY=k\n"
    )

    captured = {}
    monkeypatch.setattr(run, "run_once", lambda **kw: captured.update(kw))

    run.main(["--once", "--env", str(envfile)])

    assert captured["provider_backend"] is None
    assert captured["ollama_model"] is None
    assert captured["db_path"] == "/tmp/from-env.db"
    assert captured["provider_model"] is None
    assert captured["env"]["ANTHROPIC_API_KEY"] == "k"   # dict still plumbed to run_once


def test_main_env_merge_excludes_secrets(monkeypatch, tmp_path):
    # Regression guard for the secret-scoping regression: main() must only promote
    # the argparse-read config keys from .env into os.environ, never secrets — a
    # leaked os.environ secret would be inherited by the codex CLI subprocess.
    import os as _os
    monkeypatch.setattr(_os, "environ", dict(_os.environ))
    for k in ("DB_PATH", "SCORE_BACKEND", "CODEX_SCORE_MODEL",
              "ANTHROPIC_SCORE_MODEL", "CODEX_BATCH_SIZE",
              "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "PROVIDER_API_KEY",
              "OPENAI_API_KEY"):
        _os.environ.pop(k, None)

    envfile = tmp_path / ".env"
    envfile.write_text(
        "DB_PATH=/tmp/from-env.db\n"
        "SCORE_BACKEND=claude-api\n"
        "CODEX_SCORE_MODEL=gpt-from-env\n"
        "ANTHROPIC_SCORE_MODEL=claude-from-env\n"
        "CODEX_BATCH_SIZE=3\n"
        "TELEGRAM_BOT_TOKEN=secret-tok\n"
        "TELEGRAM_CHAT_ID=c\n"
        "PROVIDER_API_KEY=secret-key\n"
        "OPENAI_API_KEY=secret-openai-key\n"
    )

    captured = {}
    monkeypatch.setattr(run, "run_once", lambda **kw: captured.update(kw))

    run.main(["--once", "--env", str(envfile)])

    # DB_PATH, the one argparse-read key, is promoted into os.environ.
    assert _os.environ["DB_PATH"] == "/tmp/from-env.db"
    # Retired fit-scorer keys are no longer argparse defaults, so they stay out too.
    for retired in ("SCORE_BACKEND", "CODEX_SCORE_MODEL", "ANTHROPIC_SCORE_MODEL",
                    "CODEX_BATCH_SIZE"):
        assert retired not in _os.environ

    # Secrets must never be promoted into os.environ (would leak to codex subprocess).
    assert "TELEGRAM_BOT_TOKEN" not in _os.environ
    assert "TELEGRAM_CHAT_ID" not in _os.environ
    assert "PROVIDER_API_KEY" not in _os.environ
    assert "OPENAI_API_KEY" not in _os.environ

    # ... but secrets must still reach run_once via the in-process env dict.
    assert captured["env"]["TELEGRAM_BOT_TOKEN"] == "secret-tok"
    assert captured["env"]["TELEGRAM_CHAT_ID"] == "c"
    assert captured["env"]["PROVIDER_API_KEY"] == "secret-key"
    assert captured["env"]["OPENAI_API_KEY"] == "secret-openai-key"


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
    with run.pass_lock(db_path=db):
        with pytest.raises(SystemExit) as exc:
            run.main(["--once", "--db", db, "--env", str(tmp_path / "none.env")])
    assert "already running" in str(exc.value)
    assert calls == []


def test_a_scheduled_pass_skips_the_slot_instead_of_dying(monkeypatch, tmp_path, caplog):
    # Daemon side of the refusal: a scheduled firing that finds the lock held must skip
    # THIS slot and leave the daemon scheduled. A hand run raises SystemExit instead, and
    # conflating the two would take the daemon down whenever an operator ran a pass by
    # hand — which wall-clock slots make MORE likely, not less, because a habitual 08:00
    # hand run now collides with the 08:00 slot every single day.
    fired: list = []

    def fake_scheduler(job, schedule_hours):
        # Fire the registered job once, the way a real slot would, then return instead
        # of blocking. Discarding the callable would leave nothing under test.
        fired.append(schedule_hours)
        job()

    monkeypatch.setattr(run, "_run_scheduler", fake_scheduler)
    calls: list = []
    monkeypatch.setattr(run, "run_once", lambda **kw: calls.append(kw))
    monkeypatch.setattr(run.db, "connect", lambda path: type("C", (), {"close": lambda self: None})())
    monkeypatch.setattr(run.db, "schema_problem", lambda conn: None)
    monkeypatch.setattr(run.db, "get_runtime_settings", lambda conn: None)
    monkeypatch.setattr(run.db, "last_pass_started", lambda conn, **_: None)  # launch pass too
    monkeypatch.setattr(run.db, "profile_confirmed_at", lambda conn: None)
    monkeypatch.setattr(run.db, "first_fetch_owed", lambda conn, **_: False)
    monkeypatch.setattr(run.db, "latest_pass_failure", lambda conn: None)
    monkeypatch.setattr(run, "_local_hour", lambda: 0)

    db = str(tmp_path / "applications.db")
    with run.pass_lock(db_path=db):
        run.main(["--db", db, "--env", str(tmp_path / "none.env")])

    assert calls == []                                   # the pass did not run
    # WARNING on the logging stream, not stdout: "a pass did not run" is the same signal
    # APScheduler emits for a misfire or a max-instances skip, and an operator reading
    # journald needs the two interleaved rather than split across stdout and stderr.
    assert "skipping this pass" in caplog.text
    assert {r.levelname for r in caplog.records} == {"WARNING"}
    assert fired == [24]                                 # ... but the daemon lives on


def test_main_once_takes_the_lock_and_gives_it_back(monkeypatch, tmp_path):
    # The lock is held for one pass, not for the process lifetime — otherwise a
    # daemon would hold it across its whole run and block every hand-run pass.
    calls: list = []
    monkeypatch.setattr(run, "run_once", lambda **kw: calls.append(kw))

    db = str(tmp_path / "applications.db")
    run.main(["--once", "--db", db, "--env", str(tmp_path / "none.env")])
    assert len(calls) == 1
    with run.pass_lock(db_path=db):                # free again
        pass


# --- wall-clock schedule ---------------------------------------------------

@pytest.mark.parametrize("hours,expected", [
    (1, "0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23"),
    (2, "0,2,4,6,8,10,12,14,16,18,20,22"),
    (3, "0,3,6,9,12,15,18,21"),
    (4, "0,4,8,12,16,20"),
    (6, "0,6,12,18"),
    (8, "0,8,16"),
    (12, "0,12"),
])
def test_the_schedule_is_evenly_spaced_wall_clock_slots(hours, expected):
    # The behavior change this replaces: `add_job(once, "interval", hours=h)` fired at
    # LAUNCH TIME + h, so starting the worker at 09:47 put passes at 09:47/13:47/17:47 and
    # a restart silently re-phased the whole day. Slots are now absolute, so a restart
    # cannot move them and two hosts agree on when a pass happens.
    assert run.cron_hours(hours) == expected


def test_a_daily_schedule_is_one_midnight_slot_and_not_an_empty_list():
    # The off-by-one that would be invisible: `range(0, 24, 24)` is `[0]`, but a `<`-vs-
    # `<=` slip gives `[]`, which APScheduler accepts as a trigger that NEVER FIRES. The
    # daemon would start clean, print a schedule, and sit dead forever — and 24 was the
    # shipped default, so this is the path most installs take.
    assert run.cron_hours(24) == "0"
    assert run.cron_hours(24).split(",") == ["0"]


# The daemon's injected clock: 2026-12-04T05:00:00Z, 00:00 America/New_York.
NOW = 1796360400.0


def _stamp(epoch: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(epoch))


def _daemon_harness(monkeypatch, schedule_hours=4, with_ticks=False, last_started="recent"):
    """Wire `main` for a daemon run with no apscheduler and no pipeline.

    `started` and `passes` append into a shared `order` list as well, so a test can
    assert SEQUENCE and not just counts — the stub returns instead of blocking, which
    hides the one thing that matters about `--run-now` (see the ordering test).
    The clock is `NOW`; by default the last pass started a minute short of one interval
    ago, so there is no launch pass and the next slot is not taken.
    """
    order: list = []
    started: list = []
    passes: list = []
    ticks: list = []

    def fake_scheduler(job, hours):
        started.append(hours)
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
        last_started = _stamp(NOW - schedule_hours * 3600 + 60)
    monkeypatch.setattr(run.db, "last_pass_started", lambda conn, **_: last_started)
    monkeypatch.setattr(run.db, "profile_confirmed_at", lambda conn: None)
    monkeypatch.setattr(run.db, "first_fetch_owed", lambda conn, **_: False)
    monkeypatch.setattr(run.db, "latest_pass_failure", lambda conn: None)
    monkeypatch.setattr(run, "_clock", lambda: NOW)
    if with_ticks:
        return started, passes, order, ticks, stored
    return started, passes, order


@pytest.mark.parametrize("hour,hours,due", [(0, 24, True), (6, 24, False), (8, 4, True),
                                            (9, 4, False), (13, 1, True)])
def test_a_tick_is_due_on_the_slots_of_the_interval(hour, hours, due):
    assert run.slot_due(hour, hours) is due


def test_the_hourly_tick_reads_the_stored_interval_at_every_firing(monkeypatch, tmp_path):
    # Design note fork 6: the trigger fires hourly and the job returns unless
    # `hour % pass_interval_hours == 0`, so an interval changed in the web applies from
    # the next hour with no restart. A skipped hour runs no pass and writes no record.
    started, passes, order, ticks, stored = _daemon_harness(monkeypatch, 24, with_ticks=True)
    run.main(["--env", str(tmp_path / "none.env")])
    (tick,) = ticks
    hour = {"now": 6}
    monkeypatch.setattr(run, "_local_hour", lambda: hour["now"])
    tick()
    assert passes == []                    # 06:00 is not a slot of every 24h
    stored["pass_interval_hours"] = 6      # changed in the web, no restart
    tick()
    assert len(passes) == 1                # 06:00 is a slot of every 6h
    hour["now"] = 7
    tick()
    assert len(passes) == 1


def test_an_interval_that_is_not_a_whole_number_cannot_crash_the_daemon(monkeypatch, tmp_path, capsys):
    # A hand-written 1.5 divides 24 but is no slot: `cron_hours` would raise in `range()`
    # before the scheduler starts. `resolve` refuses it, so the daemon starts on the
    # default, says why once, and every tick stays on the 24h slots.
    monkeypatch.setattr(run, "_last_schedule_problem", [None])
    started, passes, order, ticks, stored = _daemon_harness(monkeypatch, 1.5, with_ticks=True)
    run.main(["--env", str(tmp_path / "none.env")])
    assert started == [24]
    assert run.cron_hours(started[0]) == "0"
    (tick,) = ticks
    monkeypatch.setattr(run, "_local_hour", lambda: 3)
    tick()
    tick()
    assert passes == []                    # 03:00 is a slot of 1.5h, not of 24h
    assert capsys.readouterr().out.count("[schedule] pass_interval_hours") == 1


def test_a_daemon_start_with_no_pass_record_runs_a_pass_at_launch(monkeypatch, tmp_path):
    # A new install judges postings without a second command (#324).
    started, passes, order = _daemon_harness(monkeypatch, last_started=None)
    run.main(["--env", str(tmp_path / "none.env")])
    assert order == ["pass", "scheduler"]


def test_a_daemon_start_an_interval_after_the_last_pass_runs_one(monkeypatch, tmp_path):
    started, passes, order = _daemon_harness(monkeypatch, 4, last_started=_stamp(NOW - 4 * 3600))
    run.main(["--env", str(tmp_path / "none.env")])
    assert len(passes) == 1


def test_a_daemon_start_soon_after_a_pass_waits_for_the_slots(monkeypatch, tmp_path, capsys):
    # A crash loop must not become a pass loop: a container restarting every few seconds
    # would otherwise start a pass, with its provider calls and board requests, each time.
    started, passes, order = _daemon_harness(monkeypatch, 24, last_started=_stamp(NOW - 30))
    for _ in range(3):
        run.main(["--env", str(tmp_path / "none.env")])
    assert passes == [] and started == [24, 24, 24]
    assert "no pass at launch" in capsys.readouterr().out


@pytest.mark.parametrize("ago_h,hours,due", [
    (None, 24, True), (24, 24, True), (23.9, 24, False), (0, 24, False),
    (1, 1, True), (0.5, 1, False)])
def test_the_launch_rule_runs_a_pass_when_none_started_within_an_interval(ago_h, hours, due):
    started = None if ago_h is None else _stamp(NOW - ago_h * 3600)
    assert run.launch_due(started, NOW, hours) is due


@pytest.mark.parametrize("ago_h,hours,taken", [
    (None, 24, False), (24, 24, False), (11.9, 24, False), (1, 24, False),
    (59 / 60, 24, True), (5 / 60, 24, True), (1, 1, False), (31 / 60, 1, False),
    (29 / 60, 1, True), (5 / 60, 1, True)])
def test_a_slot_is_taken_by_a_pass_started_within_min_of_an_hour_and_half_an_interval(
        ago_h, hours, taken):
    # At most an hour, so the longest gap is the interval + 1h, inside the web's alarm.
    started = None if ago_h is None else _stamp(NOW - ago_h * 3600)
    assert run.slot_taken(started, NOW, hours) is taken


@pytest.mark.parametrize("confirmed,started,due", [
    (None, None, False), (None, "2026-12-04T05:00:00.000Z", False),
    ("2026-12-04T05:00:00.000Z", None, True),
    ("2026-12-04T06:00:00.123Z", "2026-12-04T05:00:00.000Z", True),
    ("2026-12-04T05:00:00.000Z", "2026-12-04T06:00:00.000Z", False)])
def test_a_confirmation_after_the_last_pass_is_due_a_catch_up(confirmed, started, due):
    assert run.catch_up_due(confirmed, started) is due


def test_a_malformed_stored_time_raises_instead_of_reading_as_absent():
    for check in (lambda: run.launch_due("not a time", NOW, 24),
                  lambda: run.slot_taken("not a time", NOW, 24),
                  lambda: run.catch_up_due("not a time", None)):
        with pytest.raises(run.MalformedStoredTime, match="not a time"):
            check()


def test_an_off_slot_tick_runs_a_pass_only_while_no_counted_pass_exists(
        monkeypatch, tmp_path, capsys):
    started, passes, order, ticks, _ = _daemon_harness(
        monkeypatch, 24, with_ticks=True, last_started=None)
    monkeypatch.setattr(run, "_local_hour", lambda: 3)          # not a slot of 24h
    run.main(["--env", str(tmp_path / "none.env")])
    (tick,) = ticks
    tick()
    assert len(passes) == 2 and "first fetch has not run yet" in capsys.readouterr().out
    monkeypatch.setattr(run.db, "last_pass_started", lambda conn, **_: _stamp(NOW - 60))
    tick()
    assert len(passes) == 2


def test_a_launch_just_before_a_slot_runs_one_pass_not_two(monkeypatch, tmp_path, capsys):
    # Started at 23:55 with the last pass more than a day ago: the launch pass runs at
    # 23:55, and the 00:00 slot five minutes later is skipped, not a second pass.
    started, passes, order, ticks, _ = _daemon_harness(
        monkeypatch, 24, with_ticks=True, last_started=_stamp(NOW - 30 * 3600))
    launch = NOW - 300
    monkeypatch.setattr(run, "_clock", lambda: launch)
    run.main(["--env", str(tmp_path / "none.env")])
    assert len(passes) == 1
    monkeypatch.setattr(run.db, "last_pass_started", lambda conn, **_: _stamp(launch))
    monkeypatch.setattr(run, "_clock", lambda: NOW)
    monkeypatch.setattr(run, "_local_hour", lambda: 0)
    (tick,) = ticks
    tick()
    assert len(passes) == 1 and "slot skipped" in capsys.readouterr().out
    # The next day's slot runs: the launch pass is an interval and five minutes old.
    monkeypatch.setattr(run, "_clock", lambda: NOW + 24 * 3600)
    tick()
    assert len(passes) == 2


def test_run_now_runs_exactly_one_pass_before_the_scheduler_takes_over(monkeypatch, tmp_path):
    # `--run-now` forces the launch pass after a recent one. Exactly one, and BEFORE the
    # scheduler blocks — a second pass here would double the startup cost of the paid stages,
    # and running it after `_run_scheduler` would never happen at all, since that call
    # blocks for the life of the daemon.
    started, passes, order = _daemon_harness(monkeypatch)
    run.main(["--run-now", "--env", str(tmp_path / "none.env")])
    assert len(passes) == 1
    assert started == [4]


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
    # `--run-now` is documented as "run one pass immediately, THEN keep the wall-clock
    # schedule". A hand pass holding the lock must therefore cost the startup pass, not
    # the daemon: exiting here would mean a worker that refuses to come up for as long as
    # an operator's `--once` is running — and wall-clock slots make that collision MORE
    # likely, since hand runs cluster on the hour. Only a foreground `--once` exits.
    started, passes, order = _daemon_harness(monkeypatch)
    db = str(tmp_path / "applications.db")
    with run.pass_lock(db_path=db):
        run.main(["--run-now", "--db", db, "--env", str(tmp_path / "none.env")])
    assert passes == []                 # the startup pass was refused...
    assert started == [4]               # ...and the daemon came up anyway
    assert "skipping this pass" in caplog.text


# --- the scheduler wiring itself -------------------------------------------
# `_run_scheduler` is `# pragma: no cover` because CI installs requirements-dev.txt only,
# which excludes apscheduler. That is an install choice, not a hard constraint: apscheduler
# IS a declared runtime dependency, so where it is importable these run and close the gap
# that pragma leaves. Without them, replacing the CronTrigger with the old interval trigger
# — reverting the entire feature — keeps the suite green.

def test_the_daemon_registers_an_hourly_cron_trigger(monkeypatch):
    # The wiring assertion: an hourly wall-clock tick (the job decides whether the hour is
    # a slot). An `interval` trigger would still fire hourly while silently reintroducing
    # launch-relative drift.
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

    run._run_scheduler(lambda: None, 4)

    trigger = captured["trigger"]
    assert type(trigger).__name__ == "CronTrigger"
    assert str(trigger) == "cron[minute='0']"
    assert captured["started"] is True


def test_the_daemon_sets_the_misfire_grace_that_apscheduler_defaults_to_one_second(monkeypatch):
    # The only non-default of the three. APScheduler drops a missed slot after ONE SECOND
    # otherwise, and the deleted eager pass used to hide that by always running at startup.
    pytest.importorskip("apscheduler")
    captured = {}

    class FakeScheduler:
        def add_job(self, job, trigger, **kw): captured.update(kw)
        def start(self): pass

    import apscheduler.schedulers.blocking as blocking
    monkeypatch.setattr(blocking, "BlockingScheduler", FakeScheduler)

    # Just under an hour whatever the interval: a late tick still runs inside its own
    # hour, so `slot_due` judges the slot it was scheduled for.
    for hours in (1, 4, 24):
        run._run_scheduler(lambda: None, hours)
        assert captured["misfire_grace_time"] == 3599 < 3600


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
        run._run_scheduler(lambda: None, 4)
        assert root.handlers, "the daemon installed no handler"
        assert "%(asctime)s" in root.handlers[0].formatter._fmt
    finally:
        root.handlers = saved


@pytest.mark.parametrize("typed,expected", [([], None), (["--requirements-call-cap", "7"], 7)])
def test_the_requirements_call_cap_is_the_typed_value_or_no_cap(tmp_path, monkeypatch, typed, expected):
    # An empty cap is no cap (#252): without a typed --requirements-call-cap the flag layer passes
    # None, and the pass falls to the stored value or none.
    env_file = tmp_path / ".env"
    env_file.write_text("")
    captured = {}
    monkeypatch.setattr(run, "run_once", lambda **kw: captured.update(kw))
    run.main(["--once", *typed, "--env", str(env_file), "--db", str(tmp_path / "db.sqlite")])
    assert captured["requirements_call_cap"] == expected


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
    run.run_once(db_path=str(dbfile), env=_ENV, provider_backend="ollama")
    assert seen["candidate"] is None and seen["title_filter"] == []
    assert dbmod.get_candidate_profile(dbmod.connect(str(dbfile))) is None

    # Configured only through the form / set_candidate_profile: the row drives the scope
    # and the requirements stage, with the degree derived from the education rows.
    _set(dbfile, "INSERT INTO candidate_profile (id, title_include, education, actor, "
                 "updated_at, confirmed_at) VALUES (1, '[\"engineer\"]', '[{\"degree\":\"bachelor''s\",\"field\":\"CS\"},"
                 "{\"degree\":\"phd\",\"field\":\"Math\"}]', 'web', '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z')")
    run.run_once(db_path=str(dbfile), env=_ENV, provider_backend="ollama")
    assert seen["title_filter"] == ["engineer"]
    assert seen["candidate"]["highest_degree"] == "phd"


def test_run_once_rejects_an_off_vocabulary_stored_value(monkeypatch, tmp_path):
    _capture_fetch(monkeypatch)
    dbfile = tmp_path / "applications.db"
    bootstrap_db(str(dbfile))
    _set(dbfile, "INSERT INTO candidate_profile (id, work_authorization, actor, updated_at) "
                 "VALUES (1, 'F-1 OPT', 'mcp', '2026-11-18T00:00:00Z')")
    with pytest.raises(run.profile.ProfileError, match="work_authorization"):
        run.run_once(db_path=str(dbfile), env=_ENV, provider_backend="ollama")
