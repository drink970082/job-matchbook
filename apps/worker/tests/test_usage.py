"""Subscription quota telemetry (`ats_worker.usage`). No real network."""
from __future__ import annotations

import json
import socket
import ssl
import threading
import urllib.error
from datetime import datetime

import pytest

from ats_worker import usage
from ats_worker.usage import LoginRequired


class _FakeResp:
    """Minimal stand-in for urlopen's context-managed response."""

    status = 200

    def __init__(self, body: str):
        self._body = body.encode("utf-8")

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


CODEX_USAGE_BODY = {
    "plan_type": "plus",
    "rate_limit": {
        "primary_window": {"used_percent": 11, "limit_window_seconds": 604800,
                           "reset_at": 1785905532},
        "secondary_window": None,
    },
}


# The live shape: BOTH the flat named buckets and the richer `limits[]`
# array, with a model-scoped weekly row beside the pooled one.
CLAUDE_USAGE_BODY = {
    "five_hour": {"utilization": 2.0, "resets_at": "2026-07-29T19:59:59.561596+00:00"},
    "seven_day": {"utilization": 72.0, "resets_at": "2026-08-02T12:00:00.561620+00:00"},
    "seven_day_opus": None,
    "limits": [
        {"kind": "session", "group": "session", "percent": 2,
         "resets_at": "2026-07-29T19:59:59.561596+00:00", "scope": None},
        {"kind": "weekly_all", "group": "weekly", "percent": 72,
         "resets_at": "2026-08-02T12:00:00.561620+00:00", "scope": None},
        {"kind": "weekly_scoped", "group": "weekly", "percent": 2,
         "resets_at": "2026-08-02T11:59:59.561861+00:00",
         "scope": {"model": {"id": None, "display_name": "Fable"}}},
    ],
}


@pytest.fixture
def codex_login(tmp_path, monkeypatch):
    """A logged-in codex home (CODEX_HOME is codex's own override)."""
    home = tmp_path / "codex"
    home.mkdir()
    (home / "auth.json").write_text(json.dumps(
        {"tokens": {"access_token": "tok", "account_id": "acct"}}))
    monkeypatch.setenv("CODEX_HOME", str(home))
    return home


@pytest.fixture
def claude_login(tmp_path, monkeypatch):
    home = tmp_path / "claude"
    home.mkdir()
    (home / ".credentials.json").write_text(json.dumps(
        {"claudeAiOauth": {"accessToken": "tok"}}))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(home))
    return home


def test_fetch_codex_usage_normalizes_the_window(codex_login, monkeypatch):
    seen = {}

    def get_json(url, headers):
        seen["url"], seen["headers"] = url, headers
        return CODEX_USAGE_BODY

    monkeypatch.setattr(usage, "_get_json", get_json)
    snap = usage.fetch_codex_usage()
    assert snap == {"backend": "codex", "plan_type": "plus", "limits": [
        {"key": "primary", "used_percent": 11, "window_minutes": 10080,
         "resets_at": 1785905532}]}
    # limit_window_seconds -> minutes, so the web's windowLabel reads it as "weekly".
    assert snap["limits"][0]["window_minutes"] == 10080
    assert seen["url"] == usage.CODEX_USAGE_URL
    assert seen["headers"]["chatgpt-account-id"] == "acct"


def _http_error(code):
    return urllib.error.HTTPError("https://x/usage", code, "reason", {}, None)


@pytest.mark.parametrize("code,retryable", [
    (403, True),    # the intermittent one: no verdict on the login or the quota
    (429, True),
    (500, True),
    (404, False),
])
def test_which_statuses_are_worth_retrying(code, retryable, monkeypatch):
    # Through urlopen: the real status -> retryable mapping.
    def boom(req, timeout=None):
        raise _http_error(code)
    monkeypatch.setattr(usage.urllib.request, "urlopen", boom)
    assert usage._get_json_once("https://x/usage", {}) == (None, retryable)


def test_a_retryable_failure_is_retried_and_the_recovery_is_kept(monkeypatch):
    calls = []

    def flaky(req, timeout=None):
        calls.append(1)
        if len(calls) == 1:
            raise _http_error(403)
        return _FakeResp(json.dumps({"ok": True}))

    monkeypatch.setattr(usage.urllib.request, "urlopen", flaky)
    assert usage._get_json("https://x/usage", {}, sleep=lambda _s: None) == {"ok": True}
    assert len(calls) == 2


def test_a_401_is_a_logout_and_is_not_retried(monkeypatch):
    calls = []

    def denied(req, timeout=None):
        calls.append(1)
        raise _http_error(401)

    monkeypatch.setattr(usage.urllib.request, "urlopen", denied)
    with pytest.raises(LoginRequired):
        usage._get_json("https://x/usage", {}, sleep=lambda _s: None)
    assert len(calls) == 1


def test_the_attempt_bound_and_the_sleep_schedule_are_the_module_defaults(monkeypatch):
    # The defaults themselves, not an argument the test supplies.
    calls, slept = [], []
    monkeypatch.setattr(usage.urllib.request,
                        "urlopen", lambda req, timeout=None: calls.append(1) or
                        (_ for _ in ()).throw(_http_error(403)))
    monkeypatch.setattr(usage.time, "sleep", slept.append)
    assert usage._get_json("https://x/usage", {}) is None
    assert len(calls) == usage._ATTEMPTS
    assert (len(calls), slept) == (4, [2.0, 8.0, 20.0])     # none after the last attempt


def test_codex_usage_sends_a_non_default_user_agent(codex_login, monkeypatch):
    # chatgpt.com is behind Cloudflare, which 403s urllib's default Python-urllib/3.x.
    seen = {}
    monkeypatch.setattr(usage, "_get_json",
                        lambda url, headers: seen.update(headers) or CODEX_USAGE_BODY)
    usage.fetch_codex_usage()
    assert seen["User-Agent"] and not seen["User-Agent"].startswith("Python-urllib")


def test_fetch_codex_usage_requests_login_when_not_logged_in(tmp_path, monkeypatch):
    monkeypatch.setenv("CODEX_HOME", str(tmp_path / "absent"))
    monkeypatch.setattr(usage, "_get_json",
                        lambda *a, **k: pytest.fail("must not call out without auth"))
    with pytest.raises(LoginRequired):
        usage.fetch_codex_usage()


def test_fetch_claude_usage_prefers_the_limits_array_and_keeps_the_model_scope(
        claude_login, monkeypatch):
    monkeypatch.setattr(usage, "_get_json", lambda url, headers: CLAUDE_USAGE_BODY)
    snap = usage.fetch_claude_usage()
    assert snap["backend"] == "claude-code"
    # The scoped weekly row must stay distinguishable from the pooled one — both are
    # "weekly", and 72% beside 2% under one label reads as a contradiction.
    assert [(l["key"], l["used_percent"], l["window_minutes"]) for l in snap["limits"]] == [
        ("session", 2, 300),
        ("weekly_all", 72, 10080),
        ("weekly_scoped (Fable)", 2, 10080),
    ]


def test_claude_usage_falls_back_to_the_flat_buckets(claude_login, monkeypatch):
    # An account on the other side of the limits[] migration must still render.
    body = {k: v for k, v in CLAUDE_USAGE_BODY.items() if k != "limits"}
    monkeypatch.setattr(usage, "_get_json", lambda url, headers: body)
    snap = usage.fetch_claude_usage()
    assert [(l["key"], l["used_percent"]) for l in snap["limits"]] == [
        ("five_hour", 2.0), ("seven_day", 72.0)]      # the null seven_day_opus is skipped


def test_claude_usage_parses_iso_resets_into_epoch_seconds(claude_login, monkeypatch):
    # Codex sends an int, Claude an ISO string; the web reads one epoch field.
    monkeypatch.setattr(usage, "_get_json", lambda url, headers: CLAUDE_USAGE_BODY)
    resets = usage.fetch_claude_usage()["limits"][0]["resets_at"]
    assert isinstance(resets, int)
    assert resets == int(datetime.fromisoformat(
        "2026-07-29T19:59:59.561596+00:00").timestamp())


def test_epoch_tolerates_a_z_suffix_and_junk():
    assert usage._epoch(1785905532) == 1785905532
    assert usage._epoch("2026-07-29T19:59:59Z") == usage._epoch("2026-07-29T19:59:59+00:00")
    assert usage._epoch("not-a-date") is None
    assert usage._epoch(None) is None


def test_capture_usage_writes_atomically_and_leaves_no_tmp(codex_login, tmp_path,
                                                           monkeypatch):
    monkeypatch.setattr(usage, "_get_json", lambda url, headers: CODEX_USAGE_BODY)
    path = str(tmp_path / "quota.json")
    assert usage.capture_usage(path, "codex") is True
    assert json.loads((tmp_path / "quota.json").read_text())["codex"]["backend"] == "codex"
    assert not list(tmp_path.glob("quota.json*.tmp"))


def test_capture_usage_stamps_as_of_so_a_stale_reading_is_legible(codex_login, tmp_path,
                                                                  monkeypatch):
    monkeypatch.setattr(usage, "_get_json", lambda url, headers: CODEX_USAGE_BODY)
    path = tmp_path / "quota.json"
    assert usage.capture_usage(str(path), "codex") is True
    stamped = json.loads(path.read_text())["codex"]["as_of"]
    assert datetime.fromisoformat(stamped).tzinfo is not None   # local time, offset-aware


def test_capture_usage_keeps_the_last_good_snapshot_when_the_fetch_fails(
        codex_login, tmp_path, monkeypatch):
    path = tmp_path / "quota.json"
    monkeypatch.setattr(usage, "_get_json", lambda url, headers: CODEX_USAGE_BODY)
    usage.capture_usage(str(path), "codex")
    before = path.read_text()
    monkeypatch.setattr(usage, "_get_json", lambda url, headers: None)
    assert usage.capture_usage(str(path), "codex") is False
    assert path.read_text() == before


def test_capture_usage_never_raises(tmp_path, monkeypatch):
    monkeypatch.setenv("CODEX_HOME", str(tmp_path / "absent"))
    assert usage.capture_usage("/nonexistent-dir/deep/none.json", "codex") is False
    assert usage.capture_usage(str(tmp_path / "u.json"), "gemini") is False   # unknown backend


def test_get_json_names_the_http_status_when_the_provider_raises(capsys):
    import urllib.error

    def raising(req, timeout=None):
        raise urllib.error.HTTPError(req.full_url, 429, "Too Many Requests", {}, None)

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(usage.urllib.request, "urlopen", raising)
        assert usage._get_json("https://x/usage", {}, attempts=1) is None
    out = capsys.readouterr().out
    assert "429" in out and "https://x/usage" in out


def test_get_json_names_the_exception_when_the_connection_fails(capsys):
    import urllib.error

    def raising(req, timeout=None):
        raise urllib.error.URLError("name resolution failed")

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(usage.urllib.request, "urlopen", raising)
        assert usage._get_json("https://x/usage", {}, attempts=1) is None
    assert "URLError" in capsys.readouterr().out


def test_an_unanticipated_failure_cannot_colour_the_pass_and_still_says_why(
        codex_login, tmp_path, capsys):
    # The no-raise guarantee lives in capture_usage, not in _get_json -- that catch is
    # narrow on purpose. But narrow is only defensible if the blanket catch SPEAKS:
    # otherwise an exception type the fetchers do not anticipate produces silence, which
    # is worse than one more 403. (The codex_login fixture is load-bearing: without it
    # _codex_auth returns None and urlopen is never reached, so the test would pass
    # while asserting nothing.)
    def raising(req, timeout=None):
        raise RuntimeError("something nobody anticipated")

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(usage.urllib.request, "urlopen", raising)
        assert usage.capture_usage(str(tmp_path / "u.json"), "codex") is False
    assert "RuntimeError" in capsys.readouterr().out


def test_a_200_with_no_usable_window_says_so_instead_of_going_quiet(codex_login, capsys):
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(usage, "_get_json",
                   lambda url, headers: {"rate_limit": {"primary_window":
                                                        {"used_percent": None}}})
        assert usage.fetch_codex_usage() is None
    assert "no usable window" in capsys.readouterr().out


def test_a_200_that_is_not_the_expected_shape_says_so(codex_login, capsys):
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(usage, "_get_json", lambda url, headers: {"unexpected": 1})
        assert usage.fetch_codex_usage() is None
    assert "no rate_limit object" in capsys.readouterr().out


def test_a_truncated_body_is_caught_and_named(capsys):
    # IncompleteRead and BadStatusLine subclass neither OSError nor ValueError.
    import http.client

    def raising(req, timeout=None):
        raise http.client.IncompleteRead(b"partial")

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(usage.urllib.request, "urlopen", raising)
        assert usage._get_json("https://x/usage", {}, attempts=1) is None
    assert "IncompleteRead" in capsys.readouterr().out


def test_a_200_whose_body_is_not_an_object_says_so(codex_login, capsys):
    for body in ([], "nonsense", 3):
        with pytest.MonkeyPatch.context() as mp:
            mp.setattr(usage, "_get_json", lambda url, headers, b=body: b)
            assert usage.fetch_codex_usage() is None
        assert "not an object" in capsys.readouterr().out


# --- quota.json: one entry per backend ---------------------------------------------------

def _stored(path):
    return json.loads(path.read_text())


@pytest.fixture
def bodies(codex_login, claude_login, monkeypatch):
    """Both CLIs logged in and both endpoints faked; a test replaces a body, or puts an
    exception to raise."""
    out = {usage.CODEX_USAGE_URL: CODEX_USAGE_BODY, usage.CLAUDE_USAGE_URL: CLAUDE_USAGE_BODY}

    def urlopen(req, timeout=None):
        body = out[req.full_url]
        if isinstance(body, Exception):
            raise body
        return _FakeResp(json.dumps(body))
    monkeypatch.setattr(usage.urllib.request, "urlopen", urlopen)
    return out


def test_a_capture_replaces_its_own_entry_and_keeps_the_other(bodies, tmp_path):
    path = tmp_path / "quota.json"
    assert usage.capture_usage(str(path), "codex") and usage.capture_usage(str(path), "claude-code")
    first = _stored(path)
    assert {k: v["backend"] for k, v in first.items()} == {
        "codex": "codex", "claude-code": "claude-code"}
    bodies[usage.CODEX_USAGE_URL] = {
        "rate_limit": {"primary_window": {"used_percent": 50, "limit_window_seconds": 604800}}}
    assert usage.capture_usage(str(path), "codex")
    second = _stored(path)
    assert second["codex"]["limits"][0]["used_percent"] == 50
    assert second["claude-code"] == first["claude-code"]


@pytest.mark.parametrize("content", [
    b'{"backend": "codex", "plan_type": "plus", "limits": [], "as_of": "2026-01-01T00:00:00Z"}',
    b'{"codex": {"backend": "cod',          # cut off half way
    b"", b"[1, 2]", b"\xff\xfe\x00",
    b'{"codex": 3, "claude-code": null}',
])
def test_a_file_that_is_no_map_of_snapshots_is_replaced(content, bodies, tmp_path):
    path = tmp_path / "quota.json"
    path.write_bytes(content)
    assert usage.capture_usage(str(path), "claude-code") is True
    assert list(_stored(path)) == ["claude-code"]


def test_a_write_that_fails_half_way_leaves_the_stored_file_and_no_other(bodies, tmp_path,
                                                                        monkeypatch, capsys):
    path = tmp_path / "quota.json"
    usage.capture_usage(str(path), "codex")
    before = path.read_bytes()

    def full_disk(_obj, fh):
        fh.write('{"codex": {"ba')
        raise OSError(28, "No space left on device")
    monkeypatch.setattr(usage.json, "dump", full_disk)
    assert usage.capture_usage(str(path), "claude-code") is False
    assert "No space left" in capsys.readouterr().out
    assert path.read_bytes() == before and not list(tmp_path.glob("*.tmp"))


def test_two_captures_at_the_same_time_both_keep_their_entry(bodies, tmp_path, monkeypatch):
    # Both have read the endpoint before either writes, and each write is held open: without
    # the lock the second one replaces the file from a copy that lacks the first one's entry.
    path, ready, real = tmp_path / "quota.json", threading.Barrier(2), usage._read_object
    store = usage._store

    def together(*args):
        ready.wait(5)
        store(*args)

    def slow_read(p):
        data = real(p)
        if p == str(path):
            threading.Event().wait(0.1)
        return data
    monkeypatch.setattr(usage, "_store", together)
    monkeypatch.setattr(usage, "_read_object", slow_read)
    threads = [threading.Thread(target=usage.capture_usage, args=(str(path), b))
               for b in ("codex", "claude-code")]
    for t in threads:
        t.start()
    for t in threads:
        t.join(10)
    assert sorted(_stored(path)) == ["claude-code", "codex"]


def test_a_capture_that_cannot_get_the_lock_gives_up_and_says_so(bodies, tmp_path, monkeypatch,
                                                                capsys):
    monkeypatch.setattr(usage, "_LOCK_WAIT", 0.05)
    with usage._locked(str(tmp_path)):
        assert usage.capture_usage(str(tmp_path / "quota.json"), "codex") is False
    assert "another capture holds" in capsys.readouterr().out
    assert usage.capture_usage(str(tmp_path / "quota.json"), "codex") is True


@pytest.mark.parametrize("bad", ["NaN", "Infinity", "-Infinity", "1e999", "[" * 200_000])
def test_json_the_web_could_not_read_back_is_refused(bad, bodies, tmp_path, monkeypatch, capsys):
    # In the stored file it counts as broken; in an answer, as a failed request.
    path = tmp_path / "quota.json"
    path.write_text('{"claude-code": {"limits": [{"used_percent": %s}]}}' % bad)
    assert usage.capture_usage(str(path), "codex") is True
    assert list(_stored(path)) == ["codex"]
    before = path.read_bytes()
    monkeypatch.setattr(usage, "_ATTEMPTS", 1)
    monkeypatch.setattr(usage.urllib.request, "urlopen", lambda *_a, **_k: _FakeResp(
        '{"rate_limit": {"primary_window": {"used_percent": %s}}}' % bad))
    assert usage.capture_usage(str(path), "codex") is False
    assert path.read_bytes() == before and "failed: ValueError" in capsys.readouterr().out


@pytest.mark.parametrize("exc,text", [
    (OSError(28, "secret"), "OSError: No space left on device"),
    (urllib.error.URLError(ConnectionRefusedError(111, "secret")),
     "URLError (ConnectionRefusedError: Connection refused)"),
    (urllib.error.URLError("secret"), "URLError"),
    (ssl.SSLCertVerificationError(1, "secret"), "SSLCertVerificationError"),
    (socket.gaierror(-2, "secret"), "gaierror"), (ValueError("secret"), "ValueError"),
])
def test_the_log_names_a_cause_without_its_message(exc, text):
    assert usage._cause(exc) == text
