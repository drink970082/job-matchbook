"""A logged-out CLI is published with the command that logs it in again, and is told apart
from an outage (`ats_worker.usage`). Both backends. No real network, no real home."""
import json
import time
import urllib.error

import pytest

from ats_worker import usage

BACKENDS = {
    "codex": ("CODEX_HOME", "auth.json", {"tokens": {"access_token": "fake", "account_id": "fake"}},
              "codex login --device-auth",
              {"rate_limit": {"primary_window": {"used_percent": 43}}}),
    "claude-code": ("CLAUDE_CONFIG_DIR", ".credentials.json",
                    {"claudeAiOauth": {"accessToken": "fake"}}, "claude auth login",
                    {"five_hour": {"utilization": 43}}),
}
both = pytest.mark.parametrize("backend", list(BACKENDS))


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    for name in usage._CLAUDE_ENV_LOGINS:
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
        raise urllib.error.HTTPError("https://x", code, "reason", {}, None)
    monkeypatch.setattr(usage.urllib.request, "urlopen", refuse)


def _capture(home, backend):
    path = home / "quota.json"
    written = usage.capture_usage(str(path), backend)
    return written, json.loads(path.read_text())[backend] if path.exists() else None


@both
def test_a_missing_login_publishes_the_notice(backend, home, monkeypatch, capsys):
    variable, *_, command, _ = BACKENDS[backend]
    monkeypatch.setenv(variable, str(home / "missing"))
    written, entry = _capture(home, backend)
    assert written and entry.pop("as_of")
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
