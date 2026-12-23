"""One fixture for the pass record (#449): whole `pass_records` rows, which a real pass writes
here and the web's lib/__tests__/pass-record.test.ts reads into the stage lines and the intake
funnel. Every tally key is pinned on this side; on the web's, every key the web reads, so each of
those is above 0 in some record here. SPEC section 9 "Pass record" lists the keys with no reader."""
from __future__ import annotations

import json

import pytest

from ats_worker import db, profile, requirements, run, settings
from ats_worker.triage import TriageError
from ats_worker.util import BotWall
from tests._helpers import (
    FIXTURES, NOW, bootstrap_db, insert_boards, make_posting, run_pass, store_settings, write_profile)
from tests._walls import challenge

CASES = json.loads((FIXTURES / "pass-record-cases.json").read_text())["cases"]
BERLIN = "Berlin, Germany"
OLD = "2020-01-01"      # outside the profile's maximum posting age
WORKDAY_JOB = "https://acme.wd1.myworkdayjobs.com/Careers/job/Remote/Engineer_R1"


def _stored(conn) -> None:
    """Postings of earlier passes: one only the rules cut, and what the closure check meets."""
    rows = [make_posting(i, source="smartrecruiters", company_slug="s") for i in ("gone", "odd1", "odd2", "odd3")]
    rows += [make_posting(i, source="jobvite", company_slug="j") for i in ("wall1", "wall2")]
    rows += [make_posting("seen", company_slug="a"),
             make_posting("guid", source="workday", company_slug="acme.wd1/Careers", job_url=WORKDAY_JOB),
             # The fetch closes two: one absent for the third time, one whose detail says inactive.
             make_posting("dropped", company_slug="a"), make_posting("inactive", source="smartrecruiters", company_slug="sr"),
             # Its company's watched board, "srdown", is not read: held.
             make_posting("held", source="smartrecruiters", company_slug="was", company_name="srdown"),
             # Two boards off the watchlist: one lists without "vanished" for the third time.
             make_posting("vanished", company_slug="off"), make_posting("offdown", company_slug="offdown")]
    db.upsert_postings(conn, rows, now=NOW)
    conn.execute("UPDATE job_postings SET verdict='kept'")
    conn.execute("UPDATE job_postings SET source_absent_count=2 WHERE external_id IN ('vanished','dropped')")
    db.upsert_postings(conn, [make_posting("found", source="smartrecruiters", company_slug="s",
                                           location=BERLIN)], now=NOW)
    conn.commit()


def _fetch_company(source, slug, name, *, keep=None, inactive=None, **_):
    if slug == "off":
        return [make_posting("another")]
    if slug in ("down", "offdown", "srdown"):
        raise RuntimeError("board is down")
    if slug == "feedco":
        return [make_posting("feed"), make_posting("stale", posted_at=OLD)]
    if source == "smartrecruiters":     # three pass the stub gate; one lost its detail, one is closed
        listed = [make_posting(i, source=source) for i in ("sr", "lost", "inactive")]
        assert [keep(p) for p in listed] == ["hydrate"] * 3
        inactive.append("inactive")
        return listed[:1]
    return [
        make_posting("seen"), make_posting("old", posted_at=OLD),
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
    if source == "workday":     # its feed URL holds a path, its stored row a GUID
        return make_posting("guid", source=source, job_url=WORKDAY_JOB)
    return make_posting(ext, source=source) if ext == "found" else None


def _judge(posting, **_):
    ext = posting["external_id"]
    if ext in ("big", "broken"):
        raise TriageError("request_too_large" if ext == "big" else "provider_unavailable")
    checked = {"requirements": {"degree": {"pass": ext != "phd", "note": "requires phd" if ext == "phd" else ""}},
               "disqualified": ext == "phd", "disqualification_reason": "degree: requires phd" if ext == "phd" else ""}
    return {"verdict": "cut" if ext in ("weak", "phd") else "kept",
            "reasons": ["preference_weak"] if ext == "weak" else [], "cost_usd": "0.0021", "result": {},
            "requirements": checked}


def _listings():
    """One listing for every way out of the feed."""
    gh = "https://boards.greenhouse.io/feedco/jobs/"
    listing = {"title": "Software Engineer", "active": True, "category": "Software"}
    return [{**listing, **over} for over in (
        {"url": gh + "feed"}, {"url": gh + "feed"}, {"url": gh + "stale"}, {"url": gh + "unlisted"},
        {"url": gh + "2", "title": "Sales Lead"}, {"url": gh + "3", "category": "Hardware"},
        {"url": gh + "4", "date_posted": 1577836800}, {"url": ""}, {"url": "https://unknown.example/5"},
        {"url": "https://boards.greenhouse.io/a/jobs/seen"}, {"url": WORKDAY_JOB})]


def _dead_feed():
    raise TimeoutError


@pytest.mark.parametrize("case", CASES)
def test_a_real_pass_writes_the_record_the_web_renders(case, monkeypatch, tmp_path):
    for name, fake in {
            "fetch_company": _fetch_company, "fetch_one_company": _fetch_one,
            "capture_usage": lambda *_a, **_k: None, "in_container": lambda: False}.items():
        monkeypatch.setattr(run, name, fake)
    monkeypatch.setattr(run.triage.OpenRouterClient, "resolve_model", lambda self: "jev-1")
    monkeypatch.setattr(run.triage, "judge", _judge)
    monkeypatch.setattr(run.simplify, "fetch", lambda **_: (
        _dead_feed if case == "triage_skipped" else _listings)())

    dbfile = bootstrap_db(tmp_path / "a.db")
    conn = db.connect(dbfile)
    insert_boards(conn, [{"source": source, "slug": slug, "name": slug} for source, slug in (
        ("greenhouse", "a"), ("greenhouse", "down"), ("smartrecruiters", "sr"), ("smartrecruiters", "srdown"))])
    write_profile(conn, confirmed=case != "unconfirmed", title_include=["engineer"], max_age_days=30, locations=["USA", "Remote"],
                  education=[{"degree": "master's", "field": ""}], target_roles=["Backend engineer"])
    _stored(conn)
    if case != "triage_skipped":
        conn.execute("INSERT INTO runtime_secrets (name, value, base_url, updated_at) "
                     "VALUES ('openrouter', 'k', ?, 'x')", (settings.OPENROUTER_BASE_URL,))
        conn.commit()
    conn.close()
    store_settings(dbfile, feeds_enabled=1, feed_categories='["Software"]')
    run_pass(dbfile, provider_backend="openrouter-native", triage_limit=8, triage_spend_cap_usd=0.25)

    conn = db.connect(dbfile)
    [row] = [dict(r) for r in conn.execute("SELECT * FROM pass_records")]
    conn.close()
    assert {"status": row["status"], "config": json.loads(row["config_json"]),
            "counts": json.loads(row["counts_json"])} == CASES[case]
