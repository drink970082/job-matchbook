from __future__ import annotations

import json

import threading

import pytest

from ats_worker import db, pipeline
from ats_worker.requirements import engine as requirements_engine
from ats_worker.requirements.errors import PROVIDER_ERROR_CATEGORIES, ModelResponseError
from tests._helpers import NOW, bootstrap_db, make_posting


def _requirements_result(*, disqualified=False):
    return {
        "requirements": {"degree": {"pass": True, "note": ""}},
        "disqualified": disqualified,
        "disqualification_reason": "test" if disqualified else "",
    }


def _run(conn, requirements_fn, *, now=NOW, candidate=None, limit=40, extract=object(), clock=None,
         workers=1):
    return pipeline.run_requirements(
        conn, now=now, requirements_fn=requirements_fn, extract=extract, candidate=candidate,
        backend="codex", model="gpt-5.6-luna", effort="medium", limit=limit,
        requirements_workers=workers, clock=clock,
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
            return {"requirements": {}}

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

        _run(conn, requirements_fn, candidate={"highest_degree": "bachelor"})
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
        assert stored == ("requirements_error", "The requirements check failed; retry is pending.", None)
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
        assert first["attempted"] == 45 and first["passed"] + first["unknown"] == 45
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


# --- failure words and the breaker (#442) ------------------------------------

DEGREE = {"highest_degree": "bachelor"}


class _HTTPError(Exception):
    def __init__(self, status):
        self.response = type("R", (), {"status_code": status})()


def _raiser(exc):
    def extract(_prompt, _schema):
        raise exc
    return extract


def _engine(extract):
    return lambda p: requirements_engine.evaluate_requirements(p, extract=extract, candidate=DEGREE)


def _stage_raises(_posting):
    raise TimeoutError("the stage's own code, whatever the exception's type")


FAILURES = [
    ("no cause named", _engine(_raiser(RuntimeError("x"))), "provider_error"),
    ("HTTP 500", _engine(_raiser(_HTTPError(500))), "provider_error"),
    ("a blind answer", _engine(lambda _p, _s: {"other": 1}), "provider_error"),
    ("no category on the flag", lambda _p: {"provider_error": True}, "provider_error"),
    ("login", _engine(_raiser(_HTTPError(401))), "provider_auth"),
    ("quota", _engine(_raiser(_HTTPError(429))), "quota_exhausted"),
    ("CLI quota", _engine(_raiser(ModelResponseError("x", category="quota_exhausted"))), "quota_exhausted"),
    ("unreachable", _engine(_raiser(ConnectionRefusedError())), "provider_unreachable"),
    ("timeout", _engine(_raiser(TimeoutError())), "timeout"),
    ("no executable", _engine(_raiser(FileNotFoundError())), "executable_missing"),
    ("the stage raises", _stage_raises, "requirements_error"),
    ("the stage returns no object", lambda _p: None, "requirements_error"),
]


@pytest.mark.parametrize("fail,category", [f[1:] for f in FAILURES], ids=[f[0] for f in FAILURES])
def test_each_failure_kind_has_one_word_and_counts_to_the_breaker(db_path, fail, category):
    conn = db.connect(db_path)
    db.upsert_postings(conn, [make_posting(str(i)) for i in range(8)], now=NOW)
    tally = _run(conn, fail, candidate=DEGREE)
    assert (tally["attempted"], tally["errors"], tally["uncalled"], tally["stopped"]) == (5, 5, 3, "breaker")
    assert tally["errors_by_category"] == {category: 5}
    assert [tuple(r) for r in conn.execute("SELECT DISTINCT state,error_category,result_json "
                                           "FROM requirements_verdicts")] == [("provider_error", category, None)]
    conn.close()


@pytest.mark.parametrize("check", ["_check_degree", "_check_authorization", "_check_clearance"])
@pytest.mark.parametrize("exc", [RuntimeError, TimeoutError])
def test_an_exception_in_a_check_after_a_good_answer_is_the_stages_own(db_path, monkeypatch, capsys, check, exc):
    """Through the real engine: the provider answered, our code raised."""
    def broken(*_a, **_k):
        raise exc("job text")
    monkeypatch.setattr(requirements_engine, check, broken)
    conn = db.connect(db_path)
    db.upsert_postings(conn, [make_posting("a", description="We will not sponsor visas.")], now=NOW)
    tally = _run(conn, _engine(lambda _p, _s: {"requirements": {}}), candidate=DEGREE)
    assert (tally["attempted"], tally["errors_by_category"]) == (1, {"requirements_error": 1})
    assert tuple(conn.execute("SELECT error_category,error_message FROM requirements_verdicts").fetchone()) == (
        "requirements_error", "The requirements check failed; retry is pending.")
    out = capsys.readouterr().out
    assert f"own code failed: {exc.__name__}" in out and "job text" not in out
    conn.close()


def test_a_preflight_failure_is_the_stages_own_and_no_failed_call(db_path, monkeypatch):
    conn = db.connect(db_path)
    db.upsert_postings(conn, [make_posting(str(i)) for i in range(8)], now=NOW)

    def broken(*_a, **_k):
        raise ConnectionError("not the provider's")
    monkeypatch.setattr(pipeline.requirements, "requirements_need_provider", broken)
    tally = _run(conn, _stage_raises, candidate=DEGREE)
    assert (tally["attempted"], tally["errors_by_category"], tally["stopped"]) == (
        0, {"requirements_error": 8}, None)
    conn.close()


def _failing(*bad):
    """A check that fails for `bad`, with the calls it got."""
    calls = []

    def fn(posting):
        calls.append(posting["external_id"])
        return {"provider_error": True} if posting["external_id"] in bad else _requirements_result()
    return fn, calls


def test_a_provider_that_dies_after_a_success_is_not_called_for_every_posting_left(db_path):
    conn = db.connect(db_path)
    ids = [f"{i:02d}" for i in range(20)]
    db.upsert_postings(conn, [make_posting(i) for i in ids], now=NOW)   # newest first: 19, 18, ...
    fn, calls = _failing(*ids[:19])
    tally = _run(conn, fn, candidate=DEGREE)
    assert calls == ["19", "18", "17", "16", "15", "14"]
    assert (tally["passed"], tally["errors"], tally["uncalled"], tally["stopped"]) == (1, 5, 14, "breaker")
    # The postings not called stay in the queue with no attempt stored, newest first; the
    # failed ones take turns with them, oldest attempt first, and after a pass that made a
    # call the other group leads (#471).
    assert conn.execute("SELECT COUNT(*) FROM requirements_verdicts").fetchone()[0] == 6
    fn, calls = _failing()
    assert _run(conn, fn, candidate=DEGREE)["stopped"] is None
    assert calls[:10] == ["13", "14", "12", "15", "11", "16", "10", "17", "09", "18"]
    assert calls[10:] == ids[8::-1]
    conn.close()


def test_a_success_ends_the_run_of_failures(db_path):
    conn = db.connect(db_path)
    db.upsert_postings(conn, [make_posting(f"{i:02d}") for i in range(15)], now=NOW)
    fn, calls = _failing(*[f"{i:02d}" for i in range(15) if i % 5])      # runs of four
    tally = _run(conn, fn, candidate=DEGREE)
    assert (len(calls), tally["errors"], tally["uncalled"], tally["stopped"]) == (15, 12, 0, None)
    conn.close()


def test_failures_are_consecutive_in_the_order_the_calls_complete(db_path):
    """With two workers one call succeeds only after five others failed. The breaker has
    tripped by then and stays tripped; the late result is stored."""
    conn = db.connect(db_path)
    db.upsert_postings(conn, [make_posting(str(i)) for i in range(9)], now=NOW)   # 8 is called first
    five_saved = threading.Event()
    saves = []

    def fn(posting):
        if posting["external_id"] == "7":
            assert five_saved.wait(20)
            return _requirements_result()
        return {"provider_error": True}

    def clock():
        saves.append(True)
        if len(saves) == 5:
            five_saved.set()
        return NOW
    tally = _run(conn, fn, candidate=DEGREE, workers=2, clock=clock)
    assert (tally["attempted"], tally["errors"], tally["passed"]) == (6, 5, 1)
    assert (tally["uncalled"], tally["stopped"]) == (3, "breaker")
    conn.close()


def test_postings_that_always_fail_stop_no_other_and_take_turns(db_path):
    conn = db.connect(db_path)
    bad = [f"bad{i}" for i in range(7)]
    db.upsert_postings(conn, [make_posting(i) for i in (*bad, "good1", "good2")], now=NOW)
    seen = set()
    for day in range(1, 4):
        fn, calls = _failing(*bad)
        _run(conn, fn, candidate=DEGREE, now=f"2026-07-0{day}T10:00:00.000Z")
        seen.update(calls)
    assert seen == {*bad, "good1", "good2"}
    assert {r[0] for r in conn.execute("SELECT external_id FROM job_postings p JOIN requirements_verdicts s "
                                       "ON s.job_posting_id=p.id WHERE s.state='complete'")} == {"good1", "good2"}
    conn.close()


def test_a_stop_names_what_first_held_a_posting_back(db_path):
    conn = db.connect(db_path)
    db.upsert_postings(conn, [make_posting(str(i)) for i in range(8)], now=NOW)
    tally = _run(conn, _failing()[0], candidate=DEGREE, limit=3)
    assert (tally["attempted"], tally["uncalled"], tally["stopped"]) == (3, 5, "limit")
    conn.close()


@pytest.mark.parametrize("category", sorted(PROVIDER_ERROR_CATEGORIES))
def test_a_stored_failure_of_any_category_is_retried(db_path, category):
    """Rows stored before #442 use `requirements_error` for a provider failure too."""
    conn = db.connect(db_path)
    db.upsert_postings(conn, [make_posting("a")], now=NOW)
    conn.execute("INSERT INTO requirements_verdicts (job_posting_id,state,error_category,backend,"
                 "evaluator_version,last_attempted_at,created_at,updated_at) "
                 "VALUES (1,'provider_error',?,'codex','v',?,?,?)", (category, NOW, NOW, NOW))
    conn.commit()
    assert _run(conn, _failing()[0], candidate=DEGREE)["passed"] == 1
    assert tuple(conn.execute("SELECT state,error_category,error_message FROM requirements_verdicts"
                              ).fetchone()) == ("complete", None, None)
    conn.close()
