"""Evaluate once (#225), through whole passes: each posting is checked and triaged at
most once, whatever its age, and the stored verdict never moves afterwards. A posting
stays in progress until triage judges it (#317)."""
from __future__ import annotations

import json

import pytest

from ats_worker import db, run, schedule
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
    """A fake extract; records the questions of each call."""
    calls = []
    picks = {"preference": "strong", "years": "not_stated", "degree": "none"}

    def extract(prompt, schema):
        calls.append(sorted(schema["properties"]))
        return {k: picks[k] for k in schema["properties"]}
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
    run_pass(dbfile, provider_backend="ollama", **kw)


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
    # One posting, one call: nothing old was asked again.
    assert provider[calls_before:] == [["degree", "preference", "years"]]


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
    assert provider == []
    assert _last_counts(dbfile)["triage"] == {"skipped": "no_profile", "waiting": 2}
    conn = db.connect(dbfile)
    assert conn.execute("SELECT count(*) FROM triage_verdicts").fetchone()[0] == 0  # no attempt, nothing given up
    conn.execute("UPDATE candidate_profile SET target_roles='[\"Backend engineer\"]'")
    conn.commit()
    conn.close()
    _pass(dbfile)
    assert {v[0] for v in _state(dbfile).values()} <= {"kept", "cut"}
    assert _last_counts(dbfile)["triage"]["waiting"] == 0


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
    run_pass(dbfile, provider_backend="openrouter-native")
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
    assert len(provider) == 2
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


def _set_profile(dbfile, **cols):
    conn = db.connect(dbfile)
    conn.execute(f"UPDATE candidate_profile SET {', '.join(f'{c}=?' for c in cols)}", tuple(cols.values()))
    conn.commit()
    conn.close()


def test_the_age_and_words_chosen_after_the_first_fetch_apply_to_what_it_stored(tmp_path, board, provider):
    # The setup page says how many postings "Start judging" judges (#603): the first fetch, under a
    # wider age, stored more than that.
    today = run._now()[:10]
    board[:] = [make_posting("new", posted_at=today), make_posting("old", posted_at="2025-01-01"),
                make_posting("word", job_title="Data Engineer", posted_at=today),
                make_posting("undated", posted_at=None)]
    dbfile = _boot(tmp_path / "a.db")
    _profile(dbfile, confirmed_at=None)
    _pass(dbfile)
    assert set(_state(dbfile)) == {"new", "old", "word", "undated"}
    conn = db.connect(dbfile)
    first = conn.execute("SELECT started_at FROM pass_records").fetchone()[0]
    # The user's own decisions stay, whatever the filters say.
    for ext, sql in (("mine", "UPDATE job_postings SET added_by='mcp' WHERE external_id='mine'"),
                     ("saved", "INSERT INTO overrides (job_posting_id,decision,actor,created_at) "
                               "SELECT id,'kept','web','x' FROM job_postings WHERE external_id='saved'")):
        db.upsert_postings(conn, [make_posting(ext, posted_at="2025-01-01")], now=run._now())
        conn.execute(sql)
    conn.commit()
    conn.close()
    _set_profile(dbfile, max_age_days=14, title_exclude='["data"]', confirmed_at=first)
    _pass(dbfile)
    assert set(_state(dbfile)) == {"new", "undated", "mine", "saved"}


def test_once_a_pass_has_judged_a_narrower_age_drops_nothing_stored(tmp_path, board, provider, monkeypatch):
    dbfile = _boot(tmp_path / "a.db")
    _profile(dbfile, confirmed_at="2026-01-01T00:00:00.000Z", target_roles="[]")   # triage cannot run: they wait
    board[:] = [make_posting("old", posted_at="2025-01-01")]
    _pass(dbfile)
    _set_profile(dbfile, max_age_days=14)
    _pass(dbfile)
    assert _state(dbfile)["old"][0] == "in_progress"


def test_a_posting_decided_after_it_was_read_is_not_dropped(tmp_path):
    conn = db.connect(_boot(tmp_path / "a.db"))
    db.upsert_postings(conn, [make_posting("a"), make_posting("b")], now=run._now())
    ids = [p["id"] for p in db.undecided_postings(conn)]
    conn.execute("INSERT INTO overrides (job_posting_id,decision,actor,created_at) VALUES (?,'kept','web','x')", (ids[0],))
    assert db.drop_postings(conn, ids) == 1
    assert [r["id"] for r in conn.execute("SELECT id FROM job_postings")] == [ids[0]]
    assert conn.execute("SELECT count(*) FROM overrides").fetchone()[0] == 1
    conn.close()
