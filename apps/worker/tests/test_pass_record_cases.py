"""One fixture for the pass record (#449): whole `pass_records` rows, which a real pass writes
here and the web's lib/__tests__/pass-record.test.ts renders. A key renamed on one side only
fails one of the two. A changed record is written into the fixture by hand, with the web's lines."""
from __future__ import annotations

import json

import pytest

from ats_worker import db, run, settings
from ats_worker.triage import TriageError
from ats_worker.util import BotWall
from tests._helpers import (
    FIXTURES, NOW, bootstrap_db, insert_boards, make_posting, run_pass, store_settings, write_profile)
from tests._walls import challenge

CASES = json.loads((FIXTURES / "pass-record-cases.json").read_text())["cases"]
BERLIN = "Berlin, Germany"


def _stored(conn) -> None:
    """Postings of earlier passes: one only the rules cut, and what the closure check meets."""
    rows = [make_posting(i, source="smartrecruiters", company_slug="s") for i in ("gone", "odd1", "odd2", "odd3")]
    rows += [make_posting(i, source="jobvite", company_slug="j") for i in ("wall1", "wall2")]
    db.upsert_postings(conn, rows, now=NOW)
    conn.execute("UPDATE job_postings SET verdict='kept'")
    db.upsert_postings(conn, [make_posting("found", source="smartrecruiters", company_slug="s",
                                           location=BERLIN)], now=NOW)
    conn.commit()


def _fetch_company(source, slug, name, **_):
    if slug == "down":
        raise RuntimeError("board is down")
    if slug == "feedco":
        return [make_posting("feed")]
    return [
        make_posting("title", job_title="Sales Manager"), make_posting("blank", description=""),
        make_posting("far", location=BERLIN), make_posting("late"),
        make_posting("silent", location="EMEA"), make_posting("kept"), make_posting("weak"), make_posting("big"),
        make_posting("phd", description="Needs a PhD. " * 20),
        make_posting("broken", description="The provider fails. " * 20),
    ]


def _fetch_one(source, slug, ext, name, **_):
    if source == "jobvite":
        raise BotWall(challenge(), "jobs.jobvite.com")
    if ext == "gone":
        raise type("Gone", (Exception,), {"response": type("R", (), {"status_code": 404})()})()
    return make_posting(ext, source=source) if ext == "found" else None


def _extractor(*_a, **_k):
    def extract(prompt, schema):
        if "The provider fails" in prompt:
            raise ConnectionRefusedError("no model server")
        if "Needs a PhD" in prompt:
            return {"screen": {"degree": {"degree_required": True, "degree_levels": ["phd"]}}}
        return {"screen": {}}
    return extract


def _judge(posting, **_):
    if posting["external_id"] == "big":
        raise TriageError("request_too_large")
    weak = posting["external_id"] == "weak"
    return {"verdict": "cut" if weak else "kept", "reasons": ["preference_weak"] if weak else [],
            "cost_usd": "0.0021", "result": {}}


@pytest.mark.parametrize("case", CASES)
def test_a_real_pass_writes_the_record_the_web_renders(case, monkeypatch, tmp_path):
    for name, fake in {
            "fetch_company": _fetch_company, "fetch_one_company": _fetch_one, "make_extractor": _extractor,
            "capture_usage": lambda *_a, **_k: None, "in_container": lambda: False}.items():
        monkeypatch.setattr(run, name, fake)
    monkeypatch.setattr(run.triage.OpenRouterClient, "resolve_model", lambda self: "jev-1")
    monkeypatch.setattr(run.triage, "judge", _judge)
    gh = "https://boards.greenhouse.io/feedco/jobs/"
    monkeypatch.setattr(run.simplify, "fetch", lambda **_: [
        {"url": url, "title": title, "active": True, "category": category} for url, title, category in (
            (gh + "feed", "Software Engineer", "Software"), (gh + "2", "Sales Lead", "Software"),
            (gh + "3", "Engineer", "Hardware"), ("https://unknown.example/4", "Engineer", "Software"))])

    dbfile = bootstrap_db(tmp_path / "a.db")
    conn = db.connect(dbfile)
    insert_boards(conn, [{"source": "greenhouse", "slug": s, "name": s} for s in ("a", "down")])
    write_profile(conn, confirmed=case != "unconfirmed", title_include=["engineer"], locations=["USA", "Remote"],
                  education=[{"degree": "master's", "field": ""}], target_roles=["Backend engineer"])
    _stored(conn)
    if case != "triage_skipped":
        conn.execute("INSERT INTO runtime_secrets (name, value, base_url, updated_at) "
                     "VALUES ('openrouter', 'k', ?, 'x')", (settings.OPENROUTER_BASE_URL,))
        conn.commit()
    conn.close()
    store_settings(dbfile, feeds_enabled=1, feed_categories='["Software"]')
    run_pass(dbfile, provider_backend="ollama", provider_model="m", requirements_call_cap=7, requirements_workers=1,
             triage_backend="openrouter-native", triage_limit=3, triage_spend_cap_usd=0.25)

    conn = db.connect(dbfile)
    [row] = [dict(r) for r in conn.execute("SELECT * FROM pass_records")]
    conn.close()
    assert {"status": row["status"], "config": json.loads(row["config_json"]),
            "counts": json.loads(row["counts_json"])} == CASES[case]
