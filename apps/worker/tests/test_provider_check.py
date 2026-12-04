"""Test connection (#253): one minimal call per stage through the adapter a pass uses,
reported as ok or a closed category. Every transport here is a fake: no provider call."""
from __future__ import annotations

import json
import time

import pytest

from ats_worker import db, provider_check, run
from ats_worker.requirements.errors import ModelResponseError
from ats_worker.settings import Flags
from tests._helpers import bootstrap_db

SENTINEL = "sk-SENTINEL-check-0123"


class _Resp:
    def __init__(self, status):
        self.status_code = status


class _HTTPError(Exception):
    def __init__(self, status):
        super().__init__(f"HTTP {status}")
        self.response = _Resp(status)


def _wrapped(inner):
    try:
        raise inner
    except Exception as exc:  # noqa: BLE001
        try:
            raise ModelResponseError("wrapped") from exc
        except ModelResponseError as outer:
            return outer


@pytest.mark.parametrize("exc, category", [
    (_HTTPError(401), "provider_auth"),
    (_HTTPError(403), "provider_auth"),
    (_HTTPError(404), "model_not_found"),
    (_wrapped(_HTTPError(404)), "model_not_found"),
    (_HTTPError(429), "quota_exhausted"),
    (ConnectionRefusedError(), "provider_unreachable"),
    (_wrapped(FileNotFoundError()), "provider_unreachable"),   # the CLI is not installed
    (type("ReadTimeout", (Exception,), {})(), "provider_unreachable"),
    (ModelResponseError("x", category="provider_auth"), "provider_auth"),
    (_HTTPError(500), "provider_error"),
    (ValueError("bad json"), "provider_error"),
])
def test_a_failure_maps_to_one_closed_category(exc, category):
    assert provider_check.classify(exc) == category
    assert category in provider_check.CATEGORIES


def test_each_stage_is_checked_once_and_a_shared_provider_is_called_once():
    calls = []

    def call(stage, provider):
        calls.append((stage, provider.backend))

    rows = provider_check.check({"provider_backend": "codex"}, Flags(), call=call)
    assert rows == [
        {"stage": "requirements", "backend": "codex", "model": "gpt-5.6-luna", "ok": True,
         "category": None},
        {"stage": "triage", "backend": "codex", "model": "gpt-5.6-luna", "ok": True,
         "category": None},
    ]
    assert calls == [("requirements", "codex")]


def test_a_stage_on_its_own_provider_is_called_and_reported_separately():
    def call(stage, provider):
        if provider.backend == "openrouter-native":
            raise _HTTPError(401)

    rows = provider_check.check({"provider_backend": "ollama",
                                 "triage_backend": "openrouter-native"}, Flags(), call=call)
    assert [(r["stage"], r["backend"], r["ok"], r["category"]) for r in rows] == [
        ("requirements", "ollama", True, None),
        ("triage", "openrouter-native", False, "provider_auth"),
    ]


def test_invalid_settings_are_reported_without_a_call():
    rows = provider_check.check({}, Flags(), call=lambda *_: pytest.fail("called"))
    assert rows == [{"stage": "settings", "backend": None, "model": None, "ok": False,
                     "category": "settings_invalid", "setting": "provider"}]


# --- the wiring in run.py: the adapter a pass uses, the stored key, the request table ---

class _FakeHTTP:
    """requests-shaped: records every call, answers with `status`."""

    def __init__(self, status=200, body=None):
        self.status, self.body, self.calls = status, body, []

    def _answer(self):
        status, body = self.status, self.body

        class R:
            status_code = status

            def json(self):
                return body

            def raise_for_status(self):
                if status >= 400:
                    raise _HTTPError(status)
        return R()

    def post(self, url, **kw):
        self.calls.append(("POST", url, kw.get("headers", {})))
        return self._answer()

    def get(self, url, **kw):
        self.calls.append(("GET", url, kw.get("headers", {})))
        return self._answer()


def _store(dbfile, settings_row, secrets=()):
    conn = db.connect(dbfile)
    cols = {"id": 1, **settings_row}
    conn.execute(f"INSERT INTO runtime_settings ({','.join(cols)}) "
                 f"VALUES ({','.join('?' * len(cols))})", tuple(cols.values()))
    for name, value, base_url in secrets:
        conn.execute("INSERT INTO runtime_secrets (name, value, base_url, updated_at) "
                     "VALUES (?, ?, ?, 'x')", (name, value, base_url))
    conn.commit()
    conn.close()


def _request(dbfile, requested_at):
    conn = db.connect(dbfile)
    conn.execute("INSERT INTO connection_tests (requested_at) VALUES (?)", (requested_at,))
    conn.commit()
    conn.close()


def _tests(dbfile):
    conn = db.connect(dbfile)
    rows = [dict(r) for r in conn.execute("SELECT * FROM connection_tests ORDER BY id")]
    conn.close()
    return rows


def test_the_api_check_goes_through_the_requirements_adapter_with_the_stored_key(tmp_path):
    dbfile = bootstrap_db(tmp_path / "a.db")
    _store(dbfile, {"provider_backend": "api", "provider_model": "m-1",
                    "provider_base_url": "https://llm.example/v1"},
           [("api", SENTINEL, "https://llm.example/v1")])
    http = _FakeHTTP(status=401)
    rows = run.check_providers(dbfile, env={}, flags=Flags(), http=http)
    assert [(r["stage"], r["category"]) for r in rows] == [
        ("requirements", "provider_auth"), ("triage", "provider_auth")]
    assert http.calls[0][1] == "https://llm.example/v1/chat/completions"
    assert http.calls[0][2]["Authorization"] == f"Bearer {SENTINEL}"
    assert SENTINEL not in json.dumps(rows)


def test_a_key_stored_for_another_base_url_is_not_sent_by_the_check(tmp_path):
    dbfile = bootstrap_db(tmp_path / "a.db")
    _store(dbfile, {"provider_backend": "api", "provider_model": "m-1",
                    "provider_base_url": "https://evil.example/v1"},
           [("api", SENTINEL, "https://llm.example/v1")])
    http = _FakeHTTP(status=401)
    run.check_providers(dbfile, env={}, flags=Flags(), http=http)
    assert all("Authorization" not in headers for _m, _u, headers in http.calls)


def test_the_openrouter_native_check_reads_the_key_endpoint(tmp_path):
    dbfile = bootstrap_db(tmp_path / "a.db")
    _store(dbfile, {"provider_backend": "ollama", "triage_backend": "openrouter-native"},
           [("openrouter", SENTINEL, "https://openrouter.ai/api/v1")])
    http = _FakeHTTP(status=200, body={"data": {"id": "typesafe/jev-1.13",
                                                "canonical_slug": "typesafe/jev-1.13-x"},
                                       "response": "{\"ok\": true}"})
    rows = run.check_providers(dbfile, env={}, flags=Flags(), http=http)
    triage = [c for c in http.calls if "openrouter.ai" in c[1]]
    assert triage[0][:2] == ("GET", "https://openrouter.ai/api/v1/key")
    assert triage[0][2]["Authorization"] == f"Bearer {SENTINEL}"
    assert rows[1] == {"stage": "triage", "backend": "openrouter-native", "model": None,
                       "ok": True, "category": None}


def test_openrouter_native_without_a_key_is_provider_auth_and_sends_nothing(tmp_path):
    dbfile = bootstrap_db(tmp_path / "a.db")
    _store(dbfile, {"provider_backend": "codex", "triage_backend": "openrouter-native"})
    http = _FakeHTTP()
    rows = run.check_providers(dbfile, env={}, flags=Flags(), http=http,
                               build=lambda *_a, **_k: (lambda prompt, schema: {"ok": True}))
    assert rows[1]["category"] == "provider_auth" and http.calls == []


def test_a_recent_request_is_answered_and_an_old_one_is_left(tmp_path):
    dbfile = bootstrap_db(tmp_path / "a.db")
    _store(dbfile, {"provider_backend": "codex"})
    now = time.time()
    fmt = lambda t: time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(t))  # noqa: E731
    _request(dbfile, fmt(now - 3600))
    _request(dbfile, fmt(now - 5))
    built = []

    def build(backend, **_k):
        built.append(backend)
        return lambda prompt, schema: {"ok": True}

    assert run.answer_connection_tests(dbfile, env={}, flags=Flags(), build=build,
                                       now=now) == 1
    old, recent = _tests(dbfile)
    assert old["finished_at"] is None and old["result_json"] is None
    assert recent["finished_at"] and json.loads(recent["result_json"])[0] == {
        "stage": "requirements", "backend": "codex", "model": "gpt-5.6-luna", "ok": True,
        "category": None}
    assert built == ["codex"]
    # Nothing pending: no settings read, no call.
    assert run.answer_connection_tests(dbfile, env={}, flags=Flags(), build=build,
                                       now=now) == 0
    assert built == ["codex"]


def test_a_result_that_cannot_be_written_is_not_retried(tmp_path, monkeypatch):
    # The requests are claimed before the provider call: a failed write must not send
    # them round again on the next poll (each round would spend a call).
    dbfile = bootstrap_db(tmp_path / "a.db")
    _store(dbfile, {"provider_backend": "codex"})
    now = time.time()
    _request(dbfile, time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(now - 5)))
    calls = []

    def build(backend, **_k):
        calls.append(backend)
        return lambda prompt, schema: {"ok": True}

    def locked(*_a, **_k):
        raise run.db.sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(run.db, "finish_connection_tests", locked)
    with pytest.raises(Exception, match="locked"):
        run.answer_connection_tests(dbfile, env={}, flags=Flags(), build=build, now=now)
    for _ in range(3):
        assert run.answer_connection_tests(dbfile, env={}, flags=Flags(), build=build,
                                           now=now) == 0
    assert calls == ["codex"]
    [row] = _tests(dbfile)
    assert row["finished_at"] and row["result_json"] is None


def test_requests_older_than_a_day_are_deleted(tmp_path):
    dbfile = bootstrap_db(tmp_path / "a.db")
    now = time.time()
    fmt = lambda t: time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(t))  # noqa: E731
    _request(dbfile, fmt(now - 2 * 86400))
    _request(dbfile, fmt(now - 3600))
    assert run.answer_connection_tests(dbfile, env={}, flags=Flags(), now=now) == 0
    assert [r["requested_at"] for r in _tests(dbfile)] == [fmt(now - 3600)]


def test_a_database_without_the_table_answers_nothing(tmp_path):
    dbfile = bootstrap_db(tmp_path / "a.db")
    conn = db.connect(dbfile)
    conn.execute("DROP TABLE connection_tests")
    conn.commit()
    conn.close()
    assert run.answer_connection_tests(dbfile, env={}, flags=Flags()) == 0


def test_the_daemon_poll_survives_a_failed_check(caplog):
    ticks, sleeps = [], []

    def tick():
        ticks.append(1)
        if len(ticks) == 1:
            raise RuntimeError("database is locked")

    run._check_loop(tick, sleep=sleeps.append, running=lambda: len(ticks) < 2)
    assert len(ticks) == 2 and sleeps == [run.CHECK_POLL_S] * 2
    assert "check poll failed" in caplog.text


def test_test_connection_on_the_command_line_prints_each_stage_and_exits(
        monkeypatch, tmp_path, capsys):
    seen = []

    def fake(db_path, *, env, flags, ignore_db):
        seen.append((flags.backend, ignore_db))
        return [{"stage": "requirements", "backend": "api", "model": "m", "ok": False,
                 "category": "provider_auth"},
                {"stage": "triage", "backend": "api", "model": "m", "ok": False,
                 "category": "provider_auth"}]

    monkeypatch.setattr(run, "check_providers", fake)
    argv = ["--test-connection", "--provider-backend", "api", "--provider-model", "m",
            "--db", str(tmp_path / "a.db"), "--env", str(tmp_path / "none.env")]
    with pytest.raises(SystemExit) as exc:
        run.main(argv)
    assert exc.value.code == 1 and seen == [("api", False)]
    assert "[no] requirements: api m: provider_auth" in capsys.readouterr().out


def test_the_daemon_starts_the_connection_test_and_board_check_polls(monkeypatch, tmp_path, check_loops):
    from tests.test_run import _daemon_harness
    _daemon_harness(monkeypatch)
    run.main(["--env", str(tmp_path / "none.env")])
    assert len(check_loops) == 2
    monkeypatch.setattr(run, "answer_connection_tests", lambda *a, **k: 3)
    monkeypatch.setattr(run, "answer_board_checks", lambda *a, **k: 4)
    assert [loop() for loop in check_loops] == [3, 4]
