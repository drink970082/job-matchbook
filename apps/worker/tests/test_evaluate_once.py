"""Evaluate once (#225), through whole passes: each posting is checked and triaged at
most once, whatever its age, and the stored verdict never moves afterwards. A posting
stays in progress until triage judges it (#317)."""
from __future__ import annotations

import json
from dataclasses import replace

import pytest

from ats_worker import db, profile, run, schedule, settings
from tests._helpers import bootstrap_db, insert_boards, make_posting, run_pass, store_settings


def _boot(path) -> str:
    """A database with one watchlist board, greenhouse/a."""
    dbfile = bootstrap_db(path)
    conn = db.connect(dbfile)
    insert_boards(conn, [{"source": "greenhouse", "slug": "a", "name": "A"}])
    conn.close()
    return dbfile

PROFILE = dict(target_roles='["Backend engineer"]',
               education='[{"degree":"master\'s","field":"CS"}]',
               locations='["remote","USA"]', max_required_years=2)


@pytest.fixture
def board(monkeypatch):
    """The board lists whatever the test puts here; nothing is re-checked."""
    listed = [make_posting("1"), make_posting("2", job_title="Data Engineer")]
    monkeypatch.setattr(run, "fetch_company", lambda *_a, **_k: [dict(p) for p in listed])
    monkeypatch.setattr(run, "fetch_one_company", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "capture_usage", lambda *_a, **_k: None)
    return listed


@pytest.fixture
def provider(monkeypatch):
    """One fake extract serving both the requirements stage and the triage packs; records calls."""
    calls = []
    picks = {"preference": "strong", "required_yoe_for_candidate": "within_max"}

    def extract(prompt, schema):
        stage = "requirements" if "requirements" in schema["properties"] else "triage"
        calls.append(stage)
        if stage == "requirements":
            return {"requirements": {}}
        return {k: picks.get(k, next(iter(v.get("enum", [0])))) for k, v in schema["properties"].items()}
    monkeypatch.setattr(run, "make_extractor", lambda *_a, **_k: extract)
    return calls


def _profile(dbfile, **cols):
    conn = db.connect(dbfile)
    cols = {"actor": "web", "updated_at": "2026-11-20T00:00:00.000Z", **PROFILE, **cols}
    conn.execute(f"INSERT INTO candidate_profile (id, {', '.join(cols)}) "
                 f"VALUES (1, {', '.join('?' * len(cols))})", tuple(cols.values()))
    conn.commit()
    conn.close()


def _state(dbfile) -> dict:
    conn = db.connect(dbfile)
    try:
        return {r["external_id"]: (r["verdict"], r["requirements_version"], r["triage_version"])
                for r in conn.execute(
                    "SELECT p.external_id, p.verdict, s.profile_version AS requirements_version, "
                    "j.profile_version AS triage_version FROM job_postings p "
                    "LEFT JOIN requirements_verdicts s ON s.job_posting_id=p.id "
                    "LEFT JOIN triage_verdicts j ON j.job_posting_id=p.id ORDER BY p.id")}
    finally:
        conn.close()


def _pass(dbfile, **kw):
    # No triage provider of its own: triage answers on the default one (`extract`).
    run_pass(dbfile, provider_backend="ollama", triage_backend=None, **kw)


def test_editing_the_profile_requeues_nothing(tmp_path, board, provider):
    dbfile = _boot(tmp_path / "a.db")
    _profile(dbfile, confirmed_at="2026-11-25T00:00:00.000Z")
    _pass(dbfile)
    first = _state(dbfile)
    assert {v[0] for v in first.values()} <= {"kept", "cut"}
    assert first["1"][1:] == (1, 1)
    calls_before = len(provider)

    # The operator edits every section the stages read: requirements, background,
    # preferences.
    conn = db.connect(dbfile)
    conn.execute("UPDATE candidate_profile SET version=2, target_roles='[\"Data engineer\"]', "
                 "education='[{\"degree\":\"phd\",\"field\":\"Math\"}]', "
                 "work_authorization='needs visa sponsorship', max_required_years=0, changed_at='2026-11-21T00:00:00.000Z'")
    conn.commit()
    conn.close()
    board.append(make_posting("3"))
    _pass(dbfile)

    after = _state(dbfile)
    # The old verdicts and their recorded versions stand; only the new posting ran, under v2.
    assert {k: after[k] for k in first} == first
    assert after["3"][1:] == (2, 2)
    # One posting, two triage packs: nothing old was asked again.
    assert provider[calls_before:].count("triage") == 2


def _last_counts(dbfile) -> dict:
    conn = db.connect(dbfile)
    try:
        return json.loads(conn.execute(
            "SELECT counts_json FROM pass_records ORDER BY id DESC LIMIT 1").fetchone()[0])
    finally:
        conn.close()


def test_a_pass_whose_triage_cannot_run_keeps_nothing_and_counts_the_wait(
        tmp_path, board, provider):
    # Nothing to judge against (no target role): passing the requirements is no verdict.
    # The postings wait in progress, counted, and the first pass that can triage them does.
    dbfile = _boot(tmp_path / "a.db")
    _profile(dbfile, target_roles="[]", confirmed_at="2026-11-25T00:00:00.000Z")
    _pass(dbfile)
    assert {k: v[0] for k, v in _state(dbfile).items()} == {"1": "in_progress", "2": "in_progress"}
    assert "triage" not in provider
    assert _last_counts(dbfile)["triage"] == {"skipped": "no_profile", "waiting": 2}
    conn = db.connect(dbfile)
    assert conn.execute("SELECT count(*) FROM triage_verdicts").fetchone()[0] == 0  # no attempt, nothing given up
    conn.execute("UPDATE candidate_profile SET target_roles='[\"Backend engineer\"]'")
    conn.commit()
    conn.close()
    _pass(dbfile)
    assert {v[0] for v in _state(dbfile).values()} <= {"kept", "cut"}
    assert _last_counts(dbfile)["triage"]["waiting"] == 0


def test_a_broken_committed_pack_fails_the_pass_and_decides_nothing(tmp_path, board, provider, monkeypatch):
    # It can only be a defect of the installed version, so the pass record says `crashed`
    # instead of a skip nobody can repair in Settings. The fixed version judges the postings.
    packs = tmp_path / "packs"
    packs.mkdir()
    (packs / "preference-pack.json").write_text('{"version": "x", "questions": []}')
    (packs / "yoe-pack.json").write_text("{}")
    dbfile = _boot(tmp_path / "a.db")
    _profile(dbfile, confirmed_at="2026-11-25T00:00:00.000Z")
    with monkeypatch.context() as broken:
        broken.setattr(profile, "PACKS_DIR", packs)
        with pytest.raises(ValueError):
            _pass(dbfile)
    assert {v[0] for v in _state(dbfile).values()} == {"in_progress"}
    assert "triage" not in provider
    conn = db.connect(dbfile)
    assert conn.execute("SELECT count(*) FROM triage_verdicts").fetchone()[0] == 0
    assert tuple(conn.execute("SELECT status, error_category FROM pass_records").fetchone()) == ("failed", "crashed")
    conn.close()
    _pass(dbfile)
    assert {v[0] for v in _state(dbfile).values()} == {"kept"}


def test_a_pass_on_the_provider_none_still_collects_and_leaves_triage_waiting(
        tmp_path, board, provider):
    dbfile = _boot(tmp_path / "a.db")
    _profile(dbfile, confirmed_at="2026-11-25T00:00:00.000Z")
    run.run_once(db_path=dbfile, settings=replace(
        settings.resolve({"provider_backend": "codex"}, requirements=True, triage=True),
        requirements=settings.StageProvider("none", None, None, None), triage=None))
    assert {v[0] for v in _state(dbfile).values()} == {"in_progress"}
    assert _last_counts(dbfile)["triage"] == {"skipped": "no_provider", "waiting": 2}


def test_a_fetch_discard_is_final_and_counted(tmp_path, board, provider):
    dbfile = _boot(tmp_path / "a.db")
    _profile(dbfile, confirmed_at="2026-11-25T00:00:00.000Z")
    board.append(make_posting("far", location="Shanghai, China"))
    _pass(dbfile)
    assert _state(dbfile)["far"] == ("cut", 1, None)
    _pass(dbfile)
    assert _state(dbfile)["far"] == ("cut", 1, None)


def test_an_old_posting_is_evaluated_and_nothing_ages_out(tmp_path, board, provider):
    # One age setting (the profile's max_age_days, at fetch): no evaluation window.
    dbfile = _boot(tmp_path / "a.db")
    _profile(dbfile)
    _pass(dbfile)                                               # collects and stops
    assert {v[0] for v in _state(dbfile).values()} == {"in_progress"}
    conn = db.connect(dbfile)
    conn.execute("UPDATE job_postings SET posted_at='2020-01-01' WHERE external_id='1'")
    conn.execute("UPDATE candidate_profile SET confirmed_at='2026-11-25T00:00:00.000Z'")
    conn.commit()
    conn.close()
    _pass(dbfile)
    assert {v[0] for v in _state(dbfile).values()} <= {"kept", "cut"}
    assert "verdict" not in _last_counts(dbfile)


def test_nothing_is_spent_before_the_profile_is_confirmed(tmp_path, board, provider, monkeypatch):
    # #227: a fresh install fetches and runs the free gates, but no model stage is built
    # or called until the operator confirms; the first confirmed pass then evaluates the
    # pending postings once.
    monkeypatch.setattr(run, "_run_triage", lambda *_a, **_k: pytest.fail("paid triage before confirmation"))
    dbfile = _boot(tmp_path / "a.db")
    _profile(dbfile)  # confirmed_at NULL, as the web form and set_candidate_profile write it
    _pass(dbfile)
    run_pass(dbfile, provider_backend="ollama", triage_backend="openrouter-native")
    assert provider == []
    assert {v[0] for v in _state(dbfile).values()} == {"in_progress"}
    conn = db.connect(dbfile)
    counts = json.loads(conn.execute(
        "SELECT counts_json FROM pass_records ORDER BY id DESC LIMIT 1").fetchone()[0])
    assert counts["triage"] == {"skipped": "profile not confirmed"}
    assert counts["requirements"]["skipped"] == "profile not confirmed"
    conn.execute("UPDATE candidate_profile SET confirmed_at='2026-11-25T00:00:00.000Z'")
    conn.commit()
    conn.close()

    _pass(dbfile)
    assert provider.count("requirements") == 2 and "triage" in provider
    assert {v[0] for v in _state(dbfile).values()} <= {"kept", "cut"}
    spent = len(provider)
    _pass(dbfile)
    assert len(provider) == spent


@pytest.mark.parametrize("before", [
    {"education": "[]", "locations": "[]"},                     # no requirement yet
    {"education": "[]", "locations": '["Canada", "USA"]'},      # an earlier requirement
])
def test_confirming_during_fetch_waits_for_the_catch_up_pass(
        tmp_path, board, provider, monkeypatch, before):
    # #469: the profile and its confirmation are one read. An edit confirmed while the pass
    # fetches is not what that pass loaded, so it calls no provider and stores no result.
    clock = {"now": "2026-12-04T10:00:00.000Z"}
    monkeypatch.setattr(run, "_now", lambda: clock["now"])
    dbfile = _boot(tmp_path / "a.db")
    _profile(dbfile, **before)

    def edit_and_confirm_while_fetching(*_a, **_k):
        conn = db.connect(dbfile)
        conn.execute("UPDATE candidate_profile SET version=2, locations='[\"Canada\"]', "
                     "confirmed_at='2026-12-04T10:05:00.000Z' WHERE confirmed_at IS NULL")
        conn.commit()
        conn.close()
        return [dict(p) for p in board]
    board[:] = [make_posting("1", location="Toronto, Canada"),
                make_posting("2", location="New York, NY, USA")]
    monkeypatch.setattr(run, "fetch_company", edit_and_confirm_while_fetching)
    _pass(dbfile)
    assert provider == []
    assert _state(dbfile) == {"1": ("in_progress", None, None), "2": ("in_progress", None, None)}

    conn = db.connect(dbfile)
    assert schedule.pass_due(schedule._epoch("2026-12-04T11:00:00.000Z"), 24,
                        last_started=run.last_counted_start(conn),
                        confirmed_at=db.profile_confirmed_at(conn))[0]
    conn.close()
    clock["now"] = "2026-12-04T11:00:00.000Z"
    _pass(dbfile)
    after = _state(dbfile)
    assert after["1"][0] in ("kept", "cut") and after["1"][1:] == (2, 2)
    assert after["2"] == ("cut", 2, None)


def test_before_confirmation_a_fetched_requirement_miss_is_stored_in_progress(
        tmp_path, board, provider):
    # #446: nothing is cut before the profile is confirmed, at fetch either. The miss
    # is stored in progress and counted in the dry run; the first confirmed pass cuts it
    # without a provider call. Scope drops apply throughout.
    board[:] = [make_posting("far", location="Shanghai, China"),
                make_posting("off", job_title="Accountant")]
    dbfile = _boot(tmp_path / "a.db")
    _profile(dbfile, title_include='["engineer"]')
    _pass(dbfile)
    assert _state(dbfile) == {"far": ("in_progress", None, None)}
    board.append(make_posting("far2", location="Shanghai, China"))
    _pass(dbfile)
    assert _state(dbfile) == {"far": ("in_progress", None, None), "far2": ("in_progress", None, None)}
    counts = _last_counts(dbfile)
    assert (counts["fetch"]["cut"], counts["fetch"]["dropped_title"]) == (0, 1)
    assert (counts["requirements"]["checked"], counts["requirements"]["would_cut"],
            counts["requirements"]["would_cut_by_reason"]) == (2, 2, {"location": 2})

    conn = db.connect(dbfile)
    conn.execute("UPDATE candidate_profile SET confirmed_at='2026-11-25T00:00:00.000Z'")
    conn.commit()
    conn.close()
    _pass(dbfile)
    assert _state(dbfile) == {"far": ("cut", 1, None), "far2": ("cut", 1, None)}
    assert provider == []


@pytest.mark.parametrize("confirmed_at,far", [(None, "hydrate"),
                                              ("2026-11-25T00:00:00.000Z", "discard")])
def test_the_stub_gate_judges_requirements_only_once_confirmed(
        tmp_path, board, provider, monkeypatch, confirmed_at, far):
    # #446: a stub gate that skipped the detail call would store the miss as a cut.
    verdicts = []

    def phenom(_source, _slug, _name, *, keep, **_k):
        verdicts.extend(keep(dict(make_posting("x"), **stub)) for stub in (
            {"location": "Shanghai, China"}, {"job_title": "Accountant"}))
        return []
    monkeypatch.setattr(run, "fetch_company", phenom)
    dbfile = bootstrap_db(tmp_path / "a.db")
    conn = db.connect(dbfile)
    insert_boards(conn, [{"source": "phenom", "slug": "a", "name": "A"}])
    conn.close()
    _profile(dbfile, title_include='["engineer"]', confirmed_at=confirmed_at)
    _pass(dbfile)
    assert verdicts == [far, "drop"]


@pytest.mark.parametrize("confirmed_at,gated", [(None, False), ("2026-11-25T00:00:00.000Z", True)])
def test_the_feed_gets_the_requirements_only_once_confirmed(
        tmp_path, board, provider, monkeypatch, confirmed_at, gated):
    seen = {}
    monkeypatch.setattr(run.pipeline, "run_feed", lambda *_a, **k: seen.update(k) or 0)
    dbfile = _boot(tmp_path / "a.db")
    store_settings(dbfile, feeds_enabled=1)
    _profile(dbfile, title_include='["engineer"]', confirmed_at=confirmed_at)
    _pass(dbfile)
    assert (seen["candidate"] is not None) is gated
    assert seen["title_filter"] == ["engineer"]


def test_before_confirmation_the_gate_is_previewed_not_applied(tmp_path, board, monkeypatch):
    # Boards watched before the profile existed: the first fetch gated nothing. A
    # requirement tried out during the review is counted, not applied: an intermediate
    # profile discards nothing. Nothing is built or called - not even codex's quota GET.
    # The first confirmed pass then applies the gate under the confirmed profile.
    monkeypatch.setattr(run, "make_extractor", lambda *_a, **_k: pytest.fail("extractor built"))
    monkeypatch.setattr(run, "capture_usage", lambda *_a, **_k: pytest.fail("quota GET"))
    board.append(make_posting("3", job_title="Software Engineering Intern"))
    dbfile = _boot(tmp_path / "a.db")

    def gated_pass():
        run_pass(dbfile, provider_backend="codex")
    gated_pass()
    _profile(dbfile, exclude_internships=1)
    gated_pass()
    assert {v[0] for v in _state(dbfile).values()} == {"in_progress"}
    conn = db.connect(dbfile)
    tally = json.loads(conn.execute(
        "SELECT counts_json FROM pass_records ORDER BY id DESC LIMIT 1").fetchone()[0])["requirements"]
    assert conn.execute("SELECT COUNT(*) FROM requirements_verdicts").fetchone()[0] == 0
    assert (tally["checked"], tally["would_cut"], tally["would_cut_by_reason"]) == (
        3, 1, {"internships": 1})
    conn.execute("UPDATE candidate_profile SET confirmed_at='2026-11-25T00:00:00.000Z'")
    conn.commit()
    conn.close()

    monkeypatch.setattr(run, "make_extractor", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "capture_usage", lambda *_a, **_k: None)
    gated_pass()
    assert _state(dbfile)["3"][0] == "cut"
