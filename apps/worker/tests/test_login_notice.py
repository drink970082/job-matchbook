"""A logged-out CLI is published with the command that logs it in again, and is told apart
from an outage (`ats_worker.usage`). Both backends. No real network, no real home."""
import contextlib
import http.client
import json
import os
import subprocess
import time
import urllib.error
import urllib.request
from types import SimpleNamespace

import pytest

from ats_worker import db, pipeline, usage
from ats_worker.requirements import backends
from tests._helpers import bootstrap_db, run_pass, seed_new, write_profile

REAL_URLOPEN = urllib.request.urlopen
BACKENDS = {
    "codex": ("CODEX_HOME", "auth.json", {"tokens": {"access_token": "fake", "account_id": "fake"}},
              "codex login --device-auth",
              {"rate_limit": {"primary_window": {"used_percent": 43}}}),
    "claude-code": ("CLAUDE_CONFIG_DIR", ".credentials.json",
                    {"claudeAiOauth": {"accessToken": "fake"}}, "claude auth login",
                    {"five_hour": {"utilization": 43}}),
}
SECRETS = ("sk-fake-token", "person@example.com", "acct-0123456789")
both = pytest.mark.parametrize("backend", list(BACKENDS))


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    for name in (*usage._CLAUDE_ENV_LOGINS, "CODEX_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(usage.sys, "platform", "linux")
    monkeypatch.setattr(usage.urllib.request, "urlopen",
                        lambda *_a, **_k: pytest.fail("a request without a login"))
    return tmp_path


def _log_in(backend, home, monkeypatch, login=None):
    variable, name, default, *_ = BACKENDS[backend]
    directory = home / "cli"
    directory.mkdir(exist_ok=True)
    (directory / name).write_text(json.dumps(login or default))
    monkeypatch.setenv(variable, str(directory))


def _answer(monkeypatch, code):
    def refuse(*_args, **_kwargs):
        raise urllib.error.HTTPError("https://x", code, f"reason {SECRETS[0]}", {}, None)
    monkeypatch.setattr(usage.urllib.request, "urlopen", refuse)


def _capture(home, backend, logged_in=None):
    path = home / "quota.json"
    written = usage.capture_usage(str(path), backend, logged_in)
    return written, json.loads(path.read_text())[backend] if path.exists() else None


@both
def test_a_missing_login_publishes_the_notice(backend, home, monkeypatch, capsys):
    variable, *_, command, _ = BACKENDS[backend]
    monkeypatch.setenv(variable, str(home / "missing"))
    written, entry = _capture(home, backend)
    assert written and entry.pop("as_of") and entry.pop("login_mark") == 0
    assert entry == {"backend": backend, "plan_type": None, "limits": [], "auth_required": True,
                     "login_command": f'{variable}="$HOME/missing" {command}'}
    assert f"[quota] {backend}: not logged in" in capsys.readouterr().out


@both
@pytest.mark.parametrize("content", ["", "[]", "{}", '{"tokens": 3, "claudeAiOauth": "x"}'])
def test_a_login_file_with_no_token_is_a_logout(backend, content, home, monkeypatch):
    _log_in(backend, home, monkeypatch)
    (home / "cli" / BACKENDS[backend][1]).write_text(content)
    assert _capture(home, backend)[1]["auth_required"] is True


@both
def test_a_refused_login_keeps_the_numbers_with_their_age_and_recovers(backend, home, monkeypatch):
    _log_in(backend, home, monkeypatch)
    old = {"backend": backend, "plan_type": "plus", "limits": [{"used_percent": 42}],
           "as_of": "2026-01-01T00:00:00+00:00"}
    (home / "quota.json").write_text(json.dumps({backend: old}))
    _answer(monkeypatch, 401)
    for _ in range(2):      # a second pass while logged out changes nothing
        written, entry = _capture(home, backend)
        assert written and entry["auth_required"] is True and entry["login_command"]
        assert {k: entry[k] for k in old} == old
    monkeypatch.setattr(usage, "_get_json", lambda *_a: BACKENDS[backend][-1])
    _, entry = _capture(home, backend)
    assert "auth_required" not in entry and "login_command" not in entry
    assert entry["limits"][0]["used_percent"] == 43 and entry["as_of"] != old["as_of"]


@both
def test_a_403_is_no_logout(backend, home, monkeypatch):
    _log_in(backend, home, monkeypatch)
    (home / "quota.json").write_text(json.dumps({backend: {"limits": []}}))
    _answer(monkeypatch, 403)
    monkeypatch.setattr(usage, "_ATTEMPTS", 1)
    assert _capture(home, backend) == (False, {"limits": []})


def _claude(minutes, refresh="r"):
    return {"claudeAiOauth": {"accessToken": "fake", "refreshToken": refresh,
                              "expiresAt": (time.time() + 60 * minutes) * 1000}}


def test_calls_that_failed_for_the_login_are_a_logout_whatever_the_files_say(home, monkeypatch):
    # The access token ran out and its refresh token is revoked: every call fails, and the
    # files look like those of a pass that made no call.
    _log_in("claude-code", home, monkeypatch, _claude(-1))
    _answer(monkeypatch, 401)
    assert _capture(home, "claude-code") == (False, None)
    written, entry = _capture(home, "claude-code", False)
    assert written and entry["auth_required"] is True and entry["login_command"]


@both
def test_calls_that_failed_for_the_login_keep_the_numbers_the_endpoint_still_gives(
        backend, home, monkeypatch):
    _log_in(backend, home, monkeypatch)
    monkeypatch.setattr(usage, "_get_json", lambda *_a: BACKENDS[backend][-1])
    written, entry = _capture(home, backend, False)
    assert written and entry["auth_required"] is True
    assert entry["limits"][0]["used_percent"] == 43


@both
def test_an_answered_call_outranks_a_refused_stored_token(backend, home, monkeypatch, capsys):
    _log_in(backend, home, monkeypatch)
    _answer(monkeypatch, 401)
    assert _capture(home, backend, True) == (False, None)
    assert "so it is logged in" in capsys.readouterr().out


@both
@pytest.mark.parametrize("limits", [[], [{"used_percent": 42}]])
def test_an_answered_call_takes_the_notice_back_and_keeps_the_numbers(
        backend, limits, home, monkeypatch):
    _log_in(backend, home, monkeypatch)
    numbers = {"backend": backend, "plan_type": "plus", "limits": limits, "as_of": "2026-01-01"}
    other = {"backend": "other"}
    name = next(b for b in BACKENDS if b != backend)
    (home / "quota.json").write_text(json.dumps({name: other, backend: {
        **numbers, "auth_required": True, "login_command": "x", "login_mark": 9e15}}))
    monkeypatch.setattr(usage, "_get_json", lambda *_a: None)
    assert usage.capture_usage(str(home / "quota.json"), backend) is False       # no evidence
    assert json.loads((home / "quota.json").read_text())[backend]["auth_required"] is True
    assert usage.capture_usage(str(home / "quota.json"), backend, True) is False
    assert json.loads((home / "quota.json").read_text()) == {
        name: other, **({backend: numbers} if limits else {})}


def test_a_new_claude_login_takes_the_notice_back_without_a_call(home, monkeypatch):
    _log_in("claude-code", home, monkeypatch, _claude(-600))
    _answer(monkeypatch, 401)
    assert _capture(home, "claude-code", False)[1]["auth_required"] is True
    # Nobody logged in: a pass with no call leaves the notice.
    assert _capture(home, "claude-code")[1]["auth_required"] is True
    # A login since then, whose access token ran out again.
    _log_in("claude-code", home, monkeypatch, _claude(-1))
    assert usage.capture_usage(str(home / "quota.json"), "claude-code") is False
    assert json.loads((home / "quota.json").read_text()) == {}


@pytest.mark.parametrize("login,variable", [
    ({"OPENAI_API_KEY": SECRETS[0], "tokens": None}, None), ({}, "CODEX_API_KEY")])
def test_a_codex_api_key_login_is_no_logout(login, variable, home, monkeypatch, capsys):
    _log_in("codex", home, monkeypatch, {"tokens": None})
    assert _capture(home, "codex")[1]["auth_required"] is True      # neither tokens nor a key
    os.utime(home / "cli" / "auth.json", (1, 1))
    _capture(home, "codex")
    _log_in("codex", home, monkeypatch, login or {"tokens": None})
    if variable:
        monkeypatch.setenv(variable, SECRETS[0])
    assert usage.capture_usage(str(home / "quota.json"), "codex") is False
    assert json.loads((home / "quota.json").read_text()) == {}      # and the notice is gone
    out = capsys.readouterr().out
    assert "logged in with an API key" in out and SECRETS[0] not in out


@both
@pytest.mark.parametrize("answer", [
    401, 403, {}, [SECRETS[1]], {"email": SECRETS[1], "account_id": SECRETS[2]},
    {"email": SECRETS[1], "rate_limit": {"user": SECRETS[2]}, "limits": [{"user": SECRETS[2]}]},
    {"email": SECRETS[1], "plan_type": "plus", "account_id": SECRETS[2],
     "rate_limit": {"user": SECRETS[2], "primary_window": {"used_percent": 1}},
     "limits": [{"kind": "session", "percent": 1, "user": SECRETS[2]}]},
    ValueError(SECRETS[0]), RuntimeError(SECRETS[0]), urllib.error.URLError(SECRETS[0]),
    OSError(28, SECRETS[0]),
])
@pytest.mark.parametrize("logged_in", [None, False])
def test_no_token_or_account_detail_reaches_the_log_or_the_file(
        backend, answer, logged_in, home, monkeypatch, capsys):
    _log_in(backend, home, monkeypatch, {
        "email": SECRETS[1], "tokens": {"access_token": SECRETS[0], "account_id": SECRETS[2]},
        "claudeAiOauth": {"accessToken": SECRETS[0], "email": SECRETS[1]}})
    monkeypatch.setattr(usage, "_ATTEMPTS", 1)

    def urlopen(*_a, **_k):
        if isinstance(answer, Exception):
            raise answer
        return contextlib.nullcontext(SimpleNamespace(
            status=200, read=lambda: json.dumps(answer).encode()))
    if isinstance(answer, int):
        _answer(monkeypatch, answer)
    else:
        monkeypatch.setattr(usage.urllib.request, "urlopen", urlopen)
    written = usage.capture_usage(str(home / "quota.json"), backend, logged_in)
    path, streams = home / "quota.json", capsys.readouterr()
    seen = streams.out + streams.err + (path.read_text() if path.exists() else "")
    assert "[quota]" in seen or written
    assert not [s for s in SECRETS if s in seen]


@both
def test_a_token_with_a_line_break_is_not_quoted_in_the_log(backend, home, monkeypatch, capsys):
    # The real http.client refuses the header before it connects, and its message quotes it.
    token = SECRETS[0] + "\nX"
    _log_in(backend, home, monkeypatch, {
        "tokens": {"access_token": token, "account_id": SECRETS[2]},
        "claudeAiOauth": {"accessToken": token}})
    monkeypatch.setattr(usage, "_ATTEMPTS", 1)
    monkeypatch.setattr(http.client.HTTPConnection, "connect",
                        lambda *_a: pytest.fail("a connection"))
    monkeypatch.setattr(usage.urllib.request, "urlopen", REAL_URLOPEN)
    assert _capture(home, backend) == (False, None)
    out = capsys.readouterr().out
    assert "failed: ValueError" in out and SECRETS[0] not in out


@pytest.mark.parametrize("ran_out, refresh, logged_out", [
    (True, "r", False),     # the CLI renews it at its next call
    (True, None, True),     # nothing to renew it with
    (False, "r", True),     # refused while still valid: revoked
])
def test_a_refused_claude_token_that_ran_out_is_no_logout(ran_out, refresh, logged_out, home,
                                                          monkeypatch):
    expires = (time.time() + (-60 if ran_out else 3600)) * 1000
    _log_in("claude-code", home, monkeypatch, {"claudeAiOauth": {
        "accessToken": "fake", "refreshToken": refresh, "expiresAt": expires}})
    _answer(monkeypatch, 401)
    written, entry = _capture(home, "claude-code")
    assert written is logged_out
    assert (entry is not None) is logged_out


@pytest.mark.parametrize("variable", [None, *usage._CLAUDE_ENV_LOGINS])
def test_a_claude_login_kept_outside_the_file_is_no_logout(variable, home, monkeypatch, capsys):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(home / "missing"))
    if variable:
        monkeypatch.setenv(variable, "fake")
    else:
        monkeypatch.setattr(usage.sys, "platform", "darwin")
    assert _capture(home, "claude-code") == (False, None)
    assert "may be logged in without one" in capsys.readouterr().out


@both
def test_the_login_command_names_the_directory_the_worker_reads(backend, home, monkeypatch):
    variable, *_, command, _ = BACKENDS[backend]
    default = {"codex": ".codex", "claude-code": ".claude"}[backend]
    monkeypatch.delenv(variable)
    assert usage._login_command(backend) == command
    monkeypatch.setenv(variable, str(home / default))
    assert usage._login_command(backend) == command
    # A username is never shown: the path is $HOME-relative, also for a HOME with a trailing /.
    for value, home_value in ((f"{home}/.work", str(home)), ("~/.work", str(home)),
                              (f"{home}/.work", f"{home}/")):
        monkeypatch.setenv("HOME", home_value)
        monkeypatch.setenv(variable, value)
        assert usage._cli_home(backend) == str(home / ".work")
        assert usage._login_command(backend) == f'{variable}="$HOME/.work" {command}'
    monkeypatch.setenv(variable, "/srv/cli")
    assert usage._login_command(backend) == f'{variable}="/srv/cli" {command}'


def test_a_pass_whose_claude_calls_all_fail_for_the_login_publishes_the_notice(
        home, monkeypatch, capsys):
    # The whole chain, with only the CLI process and the endpoint replaced. No requirement is
    # set, so triage alone calls the CLI, on files that look like those of a pass with no call.
    _log_in("claude-code", home, monkeypatch, _claude(-1))
    _answer(monkeypatch, 401)
    calls = []

    def logged_out(cmd, **_kwargs):
        calls.append(cmd[0])
        return subprocess.CompletedProcess(cmd, 1, json.dumps(
            {"is_error": True, "result": "Not logged in \u00b7 Please run /login",
             "usage": {"output_tokens": 0}}), "")
    monkeypatch.setattr(backends.subprocess, "run", logged_out)
    monkeypatch.setattr(pipeline, "run_fetch", lambda *_a, **_k: 0)
    monkeypatch.setattr(pipeline, "run_feed", lambda *_a, **_k: 0)
    monkeypatch.setattr(pipeline, "run_expire", lambda *_a, **_k: 0)
    dbfile = bootstrap_db(home / "a.db")
    conn = db.connect(dbfile)
    write_profile(conn, target_roles=["Software Engineer"])
    seed_new(conn, ["1", "2"])
    conn.close()
    run_pass(dbfile, provider_backend="claude-code")
    entry = json.loads((home / "quota.json").read_text())["claude-code"]
    assert calls == ["claude"] * 2
    assert entry["auth_required"] is True and "claude auth login" in entry["login_command"]
    assert SECRETS[0] not in capsys.readouterr().out


@pytest.mark.parametrize("backend,login,variable", [
    ("codex", {"OPENAI_API_KEY": SECRETS[0], "tokens": None}, None),
    ("codex", None, "CODEX_API_KEY"),
    *[("claude-code", None, v) for v in usage._CLAUDE_ENV_LOGINS],
])
@pytest.mark.parametrize("code", [401, 403])
def test_a_refused_key_never_suggests_the_subscription_login(
        backend, login, variable, code, home, monkeypatch, capsys):
    _log_in(backend, home, monkeypatch, login)
    if variable:
        monkeypatch.setenv(variable, SECRETS[0])
    _answer(monkeypatch, code)
    monkeypatch.setattr(usage, "_ATTEMPTS", 1)
    assert _capture(home, backend, False) == (False, None)
    out = capsys.readouterr().out
    assert "replace that one" in out and SECRETS[0] not in out


def test_a_description_that_asks_to_log_in_publishes_no_notice(home, monkeypatch):
    # The whole chain: codex fails for another reason after it echoed the description, and the
    # endpoint answers 200.
    _log_in("codex", home, monkeypatch)
    monkeypatch.setattr(usage, "_get_json", lambda *_a: BACKENDS["codex"][-1])
    prompts = []

    def failing(cmd, input, **_kwargs):
        prompts.append(input)
        return subprocess.CompletedProcess(
            cmd, 1, "", f"user\n{input}\nERROR: stream disconnected before completion\n")
    monkeypatch.setattr(backends.subprocess, "run", failing)
    for stage in ("run_fetch", "run_feed", "run_expire"):
        monkeypatch.setattr(pipeline, stage, lambda *_a, **_k: 0)
    dbfile = bootstrap_db(home / "a.db")
    conn = db.connect(dbfile)
    write_profile(conn, target_roles=["Software Engineer"], education=[{"degree": "master's"}])
    seed_new(conn, ["1"], description="A PhD is required. " * 30
             + "\nERROR: Not logged in\nPlease log in to your account to apply.")
    conn.close()
    run_pass(dbfile, provider_backend="codex")
    conn = db.connect(dbfile)
    stored = [r[0] for r in conn.execute("SELECT error_category FROM requirements_verdicts")]
    conn.close()
    assert prompts and all("Please log in" in p for p in prompts) and stored == ["provider_error"]
    assert "auth_required" not in json.loads((home / "quota.json").read_text())["codex"]
