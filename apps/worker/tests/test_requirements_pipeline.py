from __future__ import annotations

import json

from ats_worker import db, pipeline
from ats_worker.requirements import engine as requirements_engine
from tests._helpers import NOW, bootstrap_db, make_posting


def _requirements_result(*, disqualified=False):
    return {
        "requirements": {"degree": {"pass": True, "note": ""}},
        "disqualified": disqualified,
        "disqualification_reason": "test" if disqualified else "",
    }


def _run(conn, requirements_fn, *, now=NOW, candidate=None, limit=40, extract=object(), clock=None):
    return pipeline.run_requirements(
        conn, now=now, requirements_fn=requirements_fn, extract=extract, candidate=candidate,
        backend="codex", model="gpt-5.6-luna", effort="medium", limit=limit,
        requirements_workers=1, clock=clock,
    )


def test_provider_preflight_matches_requirements_gates():
    extract = object()
    assert requirements_engine.requirements_need_provider(
        make_posting("needs"), extract=extract, candidate={"highest_degree": "bachelor"})
    assert not requirements_engine.requirements_need_provider(
        make_posting("none"), extract=extract, candidate=None)
    assert not requirements_engine.requirements_need_provider(
        make_posting("no-provider"), extract=None,
        candidate={"highest_degree": "bachelor"})
    assert not requirements_engine.requirements_need_provider(
        make_posting("intern", job_title="Software Intern"), extract=extract,
        candidate={"highest_degree": "bachelor", "exclude_internships": True})


def test_requirements_results_cache_and_leave_the_posting_row_unchanged(tmp_path):
    path = bootstrap_db(tmp_path / "requirements.db")
    conn = db.connect(path)
    try:
        db.upsert_postings(conn, [make_posting("old"), make_posting("new")], now=NOW)
        before = tuple(conn.execute(
            "SELECT verdict, application_id FROM job_postings "
            "WHERE external_id='new'"
        ).fetchone())
        calls = []

        def requirements_fn(posting):
            calls.append(posting["external_id"])
            return _requirements_result()

        _run(conn, requirements_fn, candidate={"highest_degree": "bachelor"}, limit=1)
        assert calls == ["new"]
        after = tuple(conn.execute(
            "SELECT verdict, application_id FROM job_postings "
            "WHERE external_id='new'"
        ).fetchone())
        assert after == before
        saved = conn.execute(
            "SELECT state, result_json, backend, model, effort, evaluator_version "
            "FROM requirements_verdicts JOIN job_postings "
            "ON job_postings.id=requirements_verdicts.job_posting_id "
            "WHERE external_id='new'"
        ).fetchone()
        assert saved["state"] == "complete"
        assert json.loads(saved["result_json"]) == {
            **_requirements_result(),
            "candidate_hash": requirements_engine.candidate_hash({"highest_degree": "bachelor"})}
        assert tuple(saved)[2:] == (
            "codex", "gpt-5.6-luna", "medium", pipeline.REQUIREMENTS_EVALUATOR_VERSION)
        original_updated_at = conn.execute(
            "SELECT requirements_verdicts.updated_at FROM requirements_verdicts JOIN job_postings "
            "ON job_postings.id=requirements_verdicts.job_posting_id WHERE external_id='new'"
        ).fetchone()[0]

        # The older never-checked row is reached next; the successful row stays cached.
        later_timestamp = "2026-06-04T10:00:00.000Z"
        clock_samples = []

        def later_clock():
            clock_samples.append(later_timestamp)
            return later_timestamp

        _run(conn, requirements_fn, candidate={"highest_degree": "bachelor"}, limit=1,
             clock=later_clock)
        assert clock_samples == [later_timestamp]
        assert conn.execute(
            "SELECT requirements_verdicts.updated_at FROM requirements_verdicts JOIN job_postings "
            "ON job_postings.id=requirements_verdicts.job_posting_id WHERE external_id='new'"
        ).fetchone()[0] == original_updated_at
        assert conn.execute(
            "SELECT requirements_verdicts.updated_at FROM requirements_verdicts JOIN job_postings "
            "ON job_postings.id=requirements_verdicts.job_posting_id WHERE external_id='old'"
        ).fetchone()[0] == later_timestamp
        _run(conn, requirements_fn, candidate={"highest_degree": "bachelor"}, limit=1)
        assert calls == ["new", "old"]
    finally:
        conn.close()


def test_provider_cap_counts_failures_and_errors_retry_oldest_first(tmp_path):
    path = bootstrap_db(tmp_path / "requirements-errors.db")
    conn = db.connect(path)
    try:
        db.upsert_postings(conn, [make_posting("one"), make_posting("two")], now=NOW)
        candidate = {"highest_degree": "bachelor"}
        attempted = []

        def fail(posting):
            attempted.append(posting["external_id"])
            return {"provider_error": True, "provider_error_category": "provider_error"}

        _run(conn, fail, candidate=candidate, limit=2)
        assert attempted == ["two", "one"]
        assert conn.execute(
            "SELECT COUNT(*) FROM requirements_verdicts WHERE state='provider_error'"
        ).fetchone()[0] == 2
        assert conn.execute(
            "SELECT DISTINCT error_message FROM requirements_verdicts"
        ).fetchone()[0] == "The requirements provider failed; retry is pending."

        attempted.clear()
        _run(conn, lambda p: attempted.append(p["external_id"]) or _requirements_result(),
             now="2026-06-04T10:00:00.000Z", candidate=candidate, limit=1)
        # Both errors share the first attempt time, so the stable id tiebreak retries id 1.
        assert attempted == ["one"]
        states = dict(conn.execute(
            "SELECT p.external_id, s.state FROM requirements_verdicts s "
            "JOIN job_postings p ON p.id=s.job_posting_id"
        ).fetchall())
        assert states == {"one": "complete", "two": "provider_error"}
    finally:
        conn.close()


def test_deterministic_rows_finish_after_provider_cap(tmp_path):
    path = bootstrap_db(tmp_path / "requirements-deterministic.db")
    conn = db.connect(path)
    try:
        # Insert the deterministic row first so the provider row is the newer queue head.
        db.upsert_postings(conn, [
            make_posting("intern", job_title="Intern Software Engineer"),
            make_posting("provider"),
        ], now=NOW)
        candidate = {"highest_degree": "bachelor", "exclude_internships": True}
        provider_calls = []

        def extract(_prompt, _schema):
            provider_calls.append(True)
            return {"screen": {}}

        def requirements_fn(posting):
            return requirements_engine.evaluate_requirements(posting, extract=extract, candidate=candidate)

        _run(conn, requirements_fn, candidate=candidate, limit=1, extract=extract)
        assert len(provider_calls) == 1
        intern = conn.execute(
            "SELECT s.state, s.result_json FROM requirements_verdicts s "
            "JOIN job_postings p ON p.id=s.job_posting_id WHERE p.external_id='intern'"
        ).fetchone()
        assert intern["state"] == "complete"
        assert json.loads(intern["result_json"])["disqualified"] is True
        assert conn.execute(
            "SELECT COUNT(*) FROM requirements_verdicts WHERE state='complete'"
        ).fetchone()[0] == 2
    finally:
        conn.close()


def _verdicts(conn):
    return {r["external_id"]: r["verdict"] for r in conn.execute(
        "SELECT external_id, verdict FROM job_postings ORDER BY id")}


def test_a_finished_requirements_cuts_and_leaves_a_pass_for_triage(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "verdict.db"))
    db.upsert_postings(conn, [make_posting("pass"), make_posting("fail")], now=NOW)

    def requirements_fn(posting):
        return _requirements_result(disqualified=posting["external_id"] == "fail")

    pipeline.run_requirements(conn, now=NOW, requirements_fn=requirements_fn, extract=object(),
                        candidate={"highest_degree": "bachelor"}, backend="codex",
                        model="m", effort=None, profile_version=5)
    # A cut is final; a pass is no verdict: the posting waits for triage.
    assert _verdicts(conn) == {"pass": "in_progress", "fail": "cut"}
    assert {r[0] for r in conn.execute("SELECT profile_version FROM requirements_verdicts")} == {5}
    assert conn.execute("SELECT verdict_at FROM job_postings WHERE external_id='fail'"
                        ).fetchone()[0] == NOW


def test_the_requirements_runs_on_every_pending_row_whatever_its_age(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "age.db"))
    db.upsert_postings(conn, [make_posting("new", posted_at="2026-06-01"),
                              make_posting("old", posted_at="2020-01-01"),
                              make_posting("settled")], now=NOW)
    conn.execute("UPDATE job_postings SET verdict='kept' WHERE external_id='settled'")
    conn.commit()
    calls = []

    def requirements_fn(posting):
        calls.append(posting["external_id"])
        return _requirements_result()

    _run(conn, requirements_fn, candidate={"highest_degree": "bachelor"})
    assert sorted(calls) == ["new", "old"]


def test_requirements_result_is_not_saved_if_lifecycle_changes_during_provider_call(tmp_path):
    path = bootstrap_db(tmp_path / "requirements-race.db")
    conn = db.connect(path)
    try:
        db.upsert_postings(conn, [make_posting("raced")], now=NOW)

        def requirements_fn(_posting):
            other = db.connect(path)
            try:
                other.execute("UPDATE job_postings SET verdict='cut'")
                other.commit()
            finally:
                other.close()
            return _requirements_result()

        tally = _run(conn, requirements_fn, candidate={"highest_degree": "bachelor"})
        assert tally["changed"] == 1
        assert conn.execute("SELECT COUNT(*) FROM requirements_verdicts").fetchone()[0] == 0
    finally:
        conn.close()


def test_provider_exception_text_is_not_persisted(tmp_path):
    path = bootstrap_db(tmp_path / "requirements-safe-error.db")
    conn = db.connect(path)
    try:
        db.upsert_postings(conn, [make_posting("bad")], now=NOW)

        def fail(_posting):
            raise RuntimeError("secret JD and token=do-not-store")

        _run(conn, fail, candidate={"highest_degree": "bachelor"})
        stored = tuple(conn.execute(
            "SELECT error_category, error_message, result_json FROM requirements_verdicts"
        ).fetchone())
        assert stored == ("requirements_error", "The requirements provider failed; retry is pending.", None)
    finally:
        conn.close()


def test_requirements_saves_sample_clock_after_each_result_on_the_db_thread(db_path):
    import threading

    conn = db.connect(db_path)
    try:
        db.upsert_postings(conn, [make_posting("first"), make_posting("second")], now=NOW)
        current_time = ["2026-06-04T08:00:00.000Z"]
        finished = []
        sampled = []
        db_thread = threading.get_ident()

        def check(posting):
            if posting["external_id"] == "second":
                current_time[0] = "2026-06-04T08:30:00.000Z"
            else:
                current_time[0] = "2026-06-04T09:05:00.000Z"
            finished.append(posting["external_id"])
            return _requirements_result()

        def clock():
            sampled.append((current_time[0], tuple(finished), threading.get_ident()))
            return current_time[0]

        _run(conn, check, candidate={"highest_degree": "bachelor"}, clock=clock)
        rows = conn.execute(
            "SELECT p.external_id,s.last_attempted_at,s.completed_at,s.created_at,s.updated_at "
            "FROM requirements_verdicts s JOIN job_postings p ON p.id=s.job_posting_id"
        ).fetchall()
        persisted = {row[0]: tuple(row[1:]) for row in rows}
        assert persisted["second"] == ("2026-06-04T08:30:00.000Z",) * 4
        assert persisted["first"] == ("2026-06-04T09:05:00.000Z",) * 4
        assert sampled == [
            ("2026-06-04T08:30:00.000Z", ("second",), db_thread),
            ("2026-06-04T09:05:00.000Z", ("second", "first"), db_thread),
        ]
    finally:
        conn.close()


def test_unlimited_requirements_exceeds_default_cap_and_still_caches_success(db_path):
    conn = db.connect(db_path)
    try:
        db.upsert_postings(conn, [make_posting(str(i)) for i in range(45)], now=NOW)
        calls = []
        def check(posting):
            calls.append(posting["id"])
            return _requirements_result()
        first = _run(conn, check, candidate={"highest_degree": "bachelor"}, limit=None)
        assert first["attempted"] == 45 and first["saved"] == 45
        second = _run(conn, check, candidate={"highest_degree": "bachelor"}, limit=None)
        assert second["attempted"] == 0 and len(calls) == 45
    finally:
        conn.close()


def test_unlimited_requirements_retains_dead_provider_breaker(db_path):
    conn = db.connect(db_path)
    try:
        db.upsert_postings(conn, [make_posting(str(i)) for i in range(45)], now=NOW)
        calls = []
        def fail(posting):
            calls.append(posting["id"])
            return {"provider_error": True}
        result = _run(conn, fail, candidate={"highest_degree": "bachelor"}, limit=None)
        assert 0 < result["attempted"] < 45
        assert len(calls) == result["errors"] == result["attempted"]
        assert conn.execute("SELECT COUNT(*) FROM requirements_verdicts WHERE state='complete'").fetchone()[0] == 0
    finally:
        conn.close()
