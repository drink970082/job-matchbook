"""Integration: the real run_once over a real temp SQLite.

Only the external seams are faked: fetch (board APIs) and the provider call.
Everything else is real: run_once's wiring, the pipeline stages and the SQLite DB.
"""
from __future__ import annotations

import json

import pytest

from ats_worker import db as dbmod
from ats_worker import run
from tests._helpers import bootstrap_db, make_posting, run_pass, write_profile

pytestmark = pytest.mark.integration


def test_a_pass_settles_new_postings_with_one_provider_and_one_call_each(monkeypatch, tmp_path):
    dbfile = bootstrap_db(str(tmp_path / "applications.db"))
    postings = [make_posting("keep"), make_posting("phd", description="A PhD is required."),
                make_posting("intern", job_title="Software Intern")]
    monkeypatch.setattr(run.pipeline, "run_fetch",
                        lambda conn, companies, title_filter, *, now, **_:
                            dbmod.upsert_postings(conn, postings, now=now))
    monkeypatch.setattr(run.pipeline, "run_expire", lambda *a, **k: 0)

    asked = []

    def extract(prompt, schema):
        asked.append(sorted(schema["properties"]))
        return {"degree": "phd" if "A PhD is required." in prompt else "none", "preference": "strong"}
    monkeypatch.setattr(run, "make_extractor", lambda *_a, **_k: extract)
    conn = dbmod.connect(dbfile)
    write_profile(conn, education=[{"degree": "master's", "field": ""}], exclude_internships=True,
                  target_roles=["Software engineer"])
    conn.close()

    run_pass(dbfile, provider_backend="ollama")

    conn = dbmod.connect(dbfile)
    rows = conn.execute(
        "SELECT p.external_id, p.verdict, s.result_json, t.state FROM job_postings p "
        "JOIN requirements_verdicts s ON s.job_posting_id = p.id "
        "LEFT JOIN triage_verdicts t ON t.job_posting_id = p.id ORDER BY p.external_id"
    ).fetchall()
    assert [(r["external_id"], r["verdict"], r["state"], json.loads(r["result_json"])["disqualification_reason"])
            for r in rows] == [
        ("intern", "cut", None, "internship/co-op role"),   # code alone: no call
        ("keep", "kept", "complete", ""), ("phd", "cut", "complete", "degree: requires phd")]
    assert asked == [["degree", "preference"]] * 2                       # one call per posting
    conn.close()
