"""The requirements stage over the database: what it stores, and what it never touches. No
model and no network."""
from __future__ import annotations

import json

import pytest

from ats_worker import db, pipeline
from ats_worker.requirements import candidate_hash
from tests._helpers import NOW, bootstrap_db, make_posting

CANDIDATE = {"highest_degree": "bachelor's", "exclude_internships": True}
LATER = "2026-06-04T10:00:00.000Z"


def _run(conn, *, now=NOW, **kw):
    return pipeline.run_requirements(conn, now=now, candidate=CANDIDATE, **kw)


@pytest.fixture
def conn(db_path):
    conn = db.connect(db_path)
    yield conn
    conn.close()


def _verdicts(conn):
    return {r["external_id"]: r["verdict"] for r in conn.execute("SELECT external_id, verdict FROM job_postings")}


def test_a_cut_is_final_and_a_pass_leaves_the_posting_for_triage(conn):
    db.upsert_postings(conn, [make_posting("pass"), make_posting("fail", job_title="Software Intern")], now=NOW)
    tally = _run(conn, profile_version=5)
    assert tally == {"checked": 2, "passed": 1, "cut": 1, "given_up": 0, "cut_by_reason": {"internships": 1}}
    assert _verdicts(conn) == {"pass": "in_progress", "fail": "cut"}
    assert conn.execute("SELECT verdict_at FROM job_postings WHERE external_id='fail'").fetchone()[0] == NOW
    row = dict(conn.execute("SELECT s.* FROM requirements_verdicts s JOIN job_postings p ON p.id=s.job_posting_id "
                            "WHERE external_id='pass'").fetchone())
    assert json.loads(row["result_json"])["candidate_hash"] == candidate_hash(CANDIDATE)
    assert (row["state"], row["backend"], row["model"], row["effort"], row["evaluator_version"], row["profile_version"]) == (
        "complete", "deterministic", None, None, pipeline.REQUIREMENTS_EVALUATOR_VERSION, 5)
    # Checked once: the next pass writes nothing.
    assert _run(conn, now=LATER)["checked"] == 0
    assert {r[0] for r in conn.execute("SELECT updated_at FROM requirements_verdicts")} == {NOW}


def test_every_posting_in_progress_is_checked_whatever_its_age(conn):
    db.upsert_postings(conn, [make_posting("new", posted_at="2026-06-01"), make_posting("old", posted_at="2020-01-01"),
                              make_posting("settled"), *(make_posting(str(i)) for i in range(60))], now=NOW)
    conn.execute("UPDATE job_postings SET verdict='kept' WHERE external_id='settled'")
    conn.commit()
    assert _run(conn)["checked"] == 62


def test_a_result_is_not_saved_if_the_posting_was_settled_meanwhile(tmp_path):
    path = bootstrap_db(tmp_path / "race.db")
    conn = db.connect(path)
    db.upsert_postings(conn, [make_posting("raced")], now=NOW)

    def settled_meanwhile(_posting, *, candidate):
        other = db.connect(path)
        other.execute("UPDATE job_postings SET verdict='cut'")
        other.commit()
        other.close()
        return {"requirements": {}, "disqualified": False, "disqualification_reason": ""}
    _run(conn, requirements_fn=settled_meanwhile)
    assert conn.execute("SELECT COUNT(*) FROM requirements_verdicts").fetchone()[0] == 0
    conn.close()


def test_a_posting_the_checks_raise_on_goes_to_triage_and_is_marked(conn, capsys):
    db.upsert_postings(conn, [make_posting("good"), make_posting("bad")], now=NOW)

    def broken(posting, *, candidate):
        if posting["external_id"] == "bad":
            raise ValueError("secret JD text")
        return {"requirements": {}, "disqualified": False, "disqualification_reason": ""}
    tally = _run(conn, requirements_fn=broken)
    assert (tally["passed"], tally["given_up"], tally["cut"]) == (2, 1, 0)
    stored = {r["external_id"]: json.loads(r["result_json"]) for r in conn.execute(
        "SELECT external_id, result_json FROM requirements_verdicts s JOIN job_postings p ON p.id=s.job_posting_id")}
    assert stored["bad"].get("given_up") is True and "given_up" not in stored["good"]
    assert "ValueError" in (out := capsys.readouterr().out) and "secret" not in out
    waiting = db.get_triage_candidates(conn, candidate_hash(CANDIDATE))
    assert {r["external_id"] for r in waiting} == {"good", "bad"}
    # Checked again while it waits: a mark an earlier version left, or a mended check, goes.
    assert _run(conn)["checked"] == 1
    assert "given_up" not in conn.execute("SELECT group_concat(result_json) FROM requirements_verdicts").fetchone()[0]


def test_a_failure_an_older_version_stored_is_checked_again(conn):
    db.upsert_postings(conn, [make_posting("a")], now=NOW)
    conn.execute("INSERT INTO requirements_verdicts (job_posting_id, state, error_category, backend, evaluator_version, "
                 "last_attempted_at, created_at) VALUES (1, 'provider_error', 'timeout', 'codex', 'v4', 'x', 'x')")
    conn.commit()
    assert _run(conn)["checked"] == 1
    row = conn.execute("SELECT state, error_category, backend FROM requirements_verdicts").fetchone()
    assert tuple(row) == ("complete", None, "deterministic")
