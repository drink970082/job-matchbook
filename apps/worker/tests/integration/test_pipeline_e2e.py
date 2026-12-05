"""Integration: the real run_once requirements pass over a real temp SQLite.

Only the external seams are faked: fetch (board APIs) and the requirements-stage provider call.
Everything else is real: run_once's wiring, the pipeline stages and the SQLite DB.
"""
from __future__ import annotations

import pytest

from ats_worker import db as dbmod
from ats_worker import run
from tests._helpers import bootstrap_db, make_posting, write_profile

pytestmark = pytest.mark.integration


def test_a_pass_checks_new_rows_and_leaves_their_lifecycle_alone(monkeypatch, tmp_path):
    dbfile = bootstrap_db(str(tmp_path / "applications.db"))
    postings = [make_posting("keep"), make_posting("dq")]
    monkeypatch.setattr(run.pipeline, "run_fetch",
                        lambda conn, companies, title_filter, *, now, **_:
                            dbmod.upsert_postings(conn, postings, now=now))
    monkeypatch.setattr(run.pipeline, "run_expire", lambda *a, **k: 0)

    def fake_evaluate_requirements(posting, **_):
        if posting["external_id"] == "dq":
            return {"disqualified": True, "disqualification_reason": "degree: PhD",
                    "requirements": {"degree": {"pass": False, "note": "PhD"}}}
        return {"disqualified": False, "disqualification_reason": "",
                "requirements": {"degree": {"pass": True, "note": ""}}}

    monkeypatch.setattr(run, "evaluate_requirements", fake_evaluate_requirements)
    conn = dbmod.connect(dbfile)
    write_profile(conn, education=[{"degree": "master's", "field": ""}])
    conn.close()

    run.run_once(db_path=dbfile, env={"OLLAMA_HOST": "h"}, provider_backend="ollama")

    conn = dbmod.connect(dbfile)
    rows = conn.execute(
        "SELECT p.external_id, p.verdict, s.state FROM job_postings p "
        "JOIN requirements_verdicts s ON s.job_posting_id = p.id ORDER BY p.external_id"
    ).fetchall()
    assert [(r["external_id"], r["verdict"], r["state"]) for r in rows] == [
        ("dq", "cut", "complete"), ("keep", "in_progress", "complete")]
