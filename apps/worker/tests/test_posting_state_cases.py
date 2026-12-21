"""One fixture for "in progress" on both sides (#391): the web derives each case's state
(apps/web/src/__tests__/posting-state.int.test.ts) and here the stage queues and the result
writes answer for the same rows. Changing db._PENDING, db._SAVABLE or posting-state.mjs alone
fails one of the two."""
from __future__ import annotations

import json

from ats_worker import db
from tests._helpers import FIXTURES, LATER, NOW, link_application, make_posting

CASES = json.loads((FIXTURES / "posting-state-cases.json").read_text())["cases"]
HASH = "candidate"


def _seed(conn) -> dict[int, dict]:
    db.upsert_postings(conn, [make_posting(c["name"]) for c in CASES], now=NOW)
    by_id = {}
    for c in CASES:
        pid = conn.execute("SELECT id FROM job_postings WHERE external_id=?", (c["name"],)).fetchone()[0]
        conn.execute("UPDATE job_postings SET verdict=?,source_state=? WHERE id=?",
                     (c["verdict"], c["source_state"], pid))
        if c["override"]:
            conn.execute("INSERT INTO overrides (job_posting_id,decision,actor,created_at) "
                         "VALUES (?,?,'web',?)", (pid, c["override"], NOW))
        conn.commit()
        if c["applied"]:
            link_application(conn, pid)
        by_id[pid] = c
    return by_id


def _passed(conn, pid: int) -> None:
    """A complete, passing requirements result under HASH, written past the save check."""
    conn.execute("INSERT INTO requirements_verdicts (job_posting_id,state,result_json,backend,"
                 "evaluator_version,last_attempted_at,completed_at,created_at) "
                 "VALUES (?,'complete',?,'t','v',?,?,?)",
                 (pid, json.dumps({"candidate_hash": HASH, "disqualified": False}), NOW, NOW, NOW))
    conn.commit()


def test_each_case_is_queued_and_saved_as_the_fixture_says(db_path):
    conn = db.connect(db_path)
    cases = _seed(conn)
    names = lambda rows: sorted(cases[r["id"]]["name"] for r in rows)
    queued = sorted(c["name"] for c in CASES if c["queued"])
    assert names(db.get_requirements_candidates(conn, HASH)) == queued

    saved = {}
    for pid, c in cases.items():
        stored = db.save_requirements(
            conn, pid, state="complete", result={"candidate_hash": HASH, "disqualified": False},
            error_category=None, backend="t", model=None, effort=None, evaluator_version="v", now=NOW)
        if not stored:
            _passed(conn, pid)
        saved[c["name"]] = [stored]
    assert names(db.get_triage_candidates(conn, HASH)) == queued

    for pid, c in cases.items():
        saved[c["name"]].append(db.save_triage(
            conn, pid, state="provider_error", verdict=None, reasons=None, result=None,
            error_category="provider_error", model=None, cost_usd=None, now=NOW))
    assert saved == {c["name"]: [c["saved"], c["saved"]] for c in CASES}


def test_a_closure_check_asks_about_the_kept_and_the_in_progress_postings_only(db_path):
    conn = db.connect(db_path)
    cases = _seed(conn)
    conn.execute("UPDATE job_postings SET company_slug=external_id")   # a board each
    states = [cases[r["id"]]["state"] for r in db.get_recheck_candidates(conn, ["greenhouse"])]
    assert states == sorted((c["state"] for c in CASES if c["state"] in ("kept", "in_progress")), reverse=True)
    assert {b["slug"] for b in db.boards_off_the_watchlist(conn, ["greenhouse"], closed_since=LATER)} == {
        c["name"] for c in CASES if c["state"] in ("kept", "in_progress")}


def test_the_two_sides_differ_only_where_the_fixture_says_why():
    # Every posting the web shows in progress is queued; one queued in another state is one the
    # human decided while it was in progress. A queued posting's result is stored; one stored
    # but not queued closed while in progress.
    for c in CASES:
        if c["state"] == "in_progress":
            assert c["queued"], c["name"]
        if c["queued"]:
            assert c["saved"] and (c["state"] == "in_progress" or c["override"]), c["name"]
        if c["saved"] and not c["queued"]:
            assert c["state"] == "closed" and c["verdict"] == "in_progress", c["name"]
    assert {c["state"] for c in CASES} == {"in_progress", "kept", "cut", "closed", None}
