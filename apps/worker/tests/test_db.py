"""TDD for the worker's SQLite layer: WAL pragmas, dedup upsert, state writes."""
from __future__ import annotations

import ast
import json
import re
from pathlib import Path

import pytest

from ats_worker import db
from tests._helpers import LATER, NOW, all_postings, link_application, make_posting as posting


# --- connection / pragmas -------------------------------------------------

def test_connect_enables_wal_and_busy_timeout(db_path):
    conn = db.connect(db_path)
    assert conn.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"
    assert conn.execute("PRAGMA busy_timeout").fetchone()[0] >= 1000
    assert conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1


# --- upsert / dedup -------------------------------------------------------

def test_upsert_inserts_new_rows_in_progress(db_path):
    conn = db.connect(db_path)
    inserted = db.upsert_postings(conn, [posting("1"), posting("2")], now=NOW)
    assert inserted == 2
    rows = all_postings(conn)
    assert {r["external_id"] for r in rows} == {"1", "2"}
    assert all(r["verdict"] == "in_progress" and r["application_id"] is None for r in rows)
    assert all(r["created_at"] == NOW for r in rows)


def test_upsert_dedupes_on_source_external_id(db_path):
    conn = db.connect(db_path)
    db.upsert_postings(conn, [posting("1", job_title="Original")], now=NOW)
    # same (source, external_id), different title — must NOT insert or overwrite
    inserted = db.upsert_postings(conn, [posting("1", job_title="Changed")], now=LATER)
    assert inserted == 0
    rows = all_postings(conn)
    assert len(rows) == 1
    assert rows[0]["job_title"] == "Original"


def test_upsert_same_external_id_different_source_are_distinct(db_path):
    conn = db.connect(db_path)
    inserted = db.upsert_postings(
        conn, [posting("1", source="greenhouse"), posting("1", source="lever")], now=NOW
    )
    assert inserted == 2


# --- state transitions ----------------------------------------------------

def _one(conn, external_id="1"):
    return conn.execute(
        "SELECT * FROM job_postings WHERE external_id=?", (external_id,)
    ).fetchone()


EVEN_LATER = "2026-06-04T10:00:00.000Z"


# --- the dedup invariant: a re-fetch must not clobber an in-flight posting --

def test_refetch_does_not_clobber_a_judged_applied_posting(db_path):
    conn = db.connect(db_path)
    db.upsert_postings(conn, [posting("1", job_title="Original")], now=NOW)
    pid = _one(conn)["id"]
    conn.execute("UPDATE job_postings SET verdict='kept' WHERE id=?", (pid,))
    app = link_application(conn, pid)
    # The fetcher sees the same (source, external_id) again next run.
    inserted = db.upsert_postings(conn, [posting("1", job_title="Changed")], now=EVEN_LATER)
    row = _one(conn)
    assert inserted == 0
    assert (row["verdict"], row["application_id"]) == ("kept", app)   # not reset
    assert row["job_title"] == "Original"        # not overwritten
    assert row["created_at"] == NOW              # original insert time kept


def test_null_location_round_trips(db_path):
    conn = db.connect(db_path)
    db.upsert_postings(conn, [posting("1", location=None)], now=NOW)
    assert _one(conn)["location"] is None


# --- mutator field isolation ---------------------------------------------


def test_upsert_stores_board_posted_at(db_path):
    conn = db.connect(db_path)
    db.upsert_postings(conn, [posting("1", posted_at="2026-04-17")], now=NOW)
    row = all_postings(conn)[0]
    assert row["posted_at"] == "2026-04-17"


def test_upsert_stores_no_posted_at_when_the_source_gives_none(db_path):
    conn = db.connect(db_path)
    db.upsert_postings(conn, [posting("2"), posting("3", posted_at=None), posting("4", posted_at="")], now=NOW)
    assert [(r["posted_at"], r["created_at"]) for r in all_postings(conn)] == [(None, NOW)] * 3


# --- get_notifiable (verdict-based notify gate) ---------------------------

# A realistic-length JD.
LONG_DESC = "Build backend services in Python and Go across data pipelines. " * 4


# --- upsert with a fetch-time requirements discard ------------------------

def test_upsert_stores_a_requirements_discard_only_on_insert(db_path):
    conn = db.connect(db_path)
    db.upsert_postings(conn, [posting("1")], now=NOW)
    discard = {"result": {"requirements": {"location": {"pass": False, "note": "x"}},
                          "disqualified": True, "disqualification_reason": "location: x"},
               "evaluator_version": "requirements-v1", "profile_version": 2}
    db.upsert_postings(conn, [posting("1", requirements=discard),
                              posting("2", requirements=discard)], now=NOW)
    rows = {r["external_id"]: r["verdict"] for r in conn.execute(
        "SELECT external_id, verdict FROM job_postings")}
    # The already-stored row stays in progress and gets no result.
    assert rows == {"1": "in_progress", "2": "cut"}
    assert conn.execute("SELECT COUNT(*) FROM requirements_verdicts").fetchone()[0] == 1


def test_upsert_defaults_to_in_progress(db_path):
    conn = db.connect(db_path)
    db.upsert_postings(conn, [posting("2")], now=NOW)
    row = all_postings(conn)[0]
    assert row["verdict"] == "in_progress"
    assert row["external_id"] == "2"


# --- the verdict vocabulary -----------------------------------------------

def _strings(path):
    """Every string in a module as Python joins it; an f-string's expressions read `{}`."""
    for node in ast.walk(ast.parse(path.read_text())):
        if isinstance(node, ast.JoinedStr):
            yield "".join(v.value if isinstance(v, ast.Constant) else "{}" for v in node.values)
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            yield node.value


def test_the_worker_writes_only_the_three_verdicts(db_path):
    """`in_progress`, `kept` and `cut` are the only values that reach job_postings.verdict:
    every statement that sets it is listed here, and every path through them is driven with
    a trigger recording what was stored."""
    module = Path(db.__file__)
    assert "verdict" not in db._INSERT      # a new row takes the schema's default
    writes = re.compile(r"(UPDATE|INTO)\s+job_postings\b", re.I)
    setters = {s for s in _strings(module) if writes.search(s) and "verdict" in s}
    assert setters == {"UPDATE job_postings SET verdict='cut',verdict_at=? WHERE id=?",
                       "UPDATE job_postings SET verdict=?,verdict_at=? WHERE id=? AND verdict='in_progress'"}
    settled = re.findall(r"(?<!def )_settle\(conn, \w+, ([^,]+),", module.read_text())
    assert sorted(settled) == ['"cut"', '"kept"', '"kept"', "verdict"]
    for other in module.parent.rglob("*.py"):
        if other != module:
            assert not any(writes.search(s) for s in _strings(other)), other

    conn = db.connect(db_path)
    conn.executescript("""
        CREATE TEMP TABLE written (verdict TEXT);
        CREATE TEMP TRIGGER ins AFTER INSERT ON main.job_postings
            BEGIN INSERT INTO written VALUES (NEW.verdict); END;
        CREATE TEMP TRIGGER upd AFTER UPDATE OF verdict ON main.job_postings
            BEGIN INSERT INTO written VALUES (NEW.verdict); END;
    """)

    def written():
        rows = [r[0] for r in conn.execute("SELECT verdict FROM written ORDER BY rowid")]
        conn.execute("DELETE FROM written")
        conn.commit()
        return rows

    gate_miss = {"result": {"disqualified": True}, "evaluator_version": "v"}
    db.upsert_postings(conn, [posting(str(i)) for i in range(6)] + [posting("gate", requirements=gate_miss)],
                       now=NOW)
    assert written() == ["in_progress"] * 7 + ["cut"]
    ids = [r["id"] for r in all_postings(conn)]

    def requirements(pid, disqualified):
        db.save_requirements(conn, pid, state="complete", result={"disqualified": disqualified},
                             error_category=None, backend="api", model="m", effort=None,
                             evaluator_version="v", now=NOW)

    def triage(pid, state, verdict=None, error=None, reasons=None):
        db.save_triage(conn, pid, state=state, verdict=verdict, reasons=reasons, result=None,
                       error_category=error, model="m", cost_usd=None, now=NOW)

    requirements(ids[0], True)
    requirements(ids[1], False)
    assert written() == ["cut"]
    triage(ids[1], "complete", "kept")
    triage(ids[2], "complete", "cut")
    triage(ids[3], "given_up", error="request_too_large", reasons=["why"])
    assert written() == ["kept", "cut", "kept"]
    triage(ids[4], "provider_error", error="provider_error")
    assert written() == []
    for _ in range(2):
        db.count_triage_failures(conn, [ids[4]], max_attempts=2, reasons=["why"], now=LATER)
    assert written() == ["kept"]
    with pytest.raises(ValueError):
        triage(ids[5], "complete", "in_progress")
    assert written() == []


def test_the_failed_attempts_that_end_triage_are_the_callers_number(db_path):
    # db.py counts and stores; how many attempts are enough, and the reason, are triage's.
    conn = db.connect(db_path)
    db.upsert_postings(conn, [posting("1")], now=NOW)
    pid = all_postings(conn)[0]["id"]
    db.save_triage(conn, pid, state="provider_error", verdict=None, reasons=None, result=None,
                   error_category="provider_error", model="m", cost_usd=None, now=NOW)

    def count(max_attempts):
        return db.count_triage_failures(conn, [pid], max_attempts=max_attempts,
                                        reasons=["why"], now=LATER)

    def stored():
        return tuple(conn.execute(
            "SELECT state, failed_attempts, reasons_json, error_category FROM triage_verdicts"
        ).fetchone())

    assert count(5) == 0 and stored() == ("provider_error", 1, None, "provider_error")
    assert count(2) == 1 and stored() == ("given_up", 2, '["why"]', "provider_error")
    assert all_postings(conn)[0]["verdict"] == "kept"


def test_the_work_queues_return_dicts(db_path):
    conn = db.connect(db_path)
    db.upsert_postings(conn, [posting("1", source="smartrecruiters")], now=NOW)
    [recheck] = db.get_recheck_candidates(conn, ["smartrecruiters"])
    [requirements] = db.get_requirements_candidates(conn, "hash")
    assert type(recheck) is type(requirements) is dict and recheck["id"] == requirements["id"]
    assert db.get_recheck_candidates(conn, []) == []


def test_the_stage_queues_take_new_postings_highest_id_first(db_path):
    # Id order, whatever the posted or stored dates say (#387).
    conn = db.connect(db_path)
    db.upsert_postings(conn, [posting("a", posted_at="2026-06-03"), posting("b", posted_at="2026-05-01"),
                              posting("c", posted_at="2026-05-20")], now=NOW)
    conn.execute("UPDATE job_postings SET created_at=? WHERE external_id='a'", (LATER,))
    conn.commit()
    order = lambda rows: [r["external_id"] for r in rows]
    assert order(db.get_requirements_candidates(conn, "hash")) == ["c", "b", "a"]
    for p in all_postings(conn):
        db.save_requirements(conn, p["id"], state="complete", result={"candidate_hash": "hash"},
                             error_category=None, backend="t", model=None, effort=None,
                             evaluator_version="v", now=NOW)
    assert order(db.get_triage_candidates(conn, "hash")) == ["c", "b", "a"]
