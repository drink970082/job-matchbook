"""A posting that passed the requirements stage and waits for triage is checked again when
the requirements changed since (#470). Whole passes first, then the two stages alone. The
provider is a fake: no call leaves the process."""
from __future__ import annotations

import json
from dataclasses import replace
from decimal import Decimal

import pytest

from ats_worker import db, pipeline, profile, requirements, run
from ats_worker.triage import TriageError
from tests._helpers import (NOW, bootstrap_db, insert_boards, link_application, make_posting,
                            run_pass, write_profile)

CANDIDATE = {"highest_degree": "master's", "work_authorization": "", "security_clearance": "",
             "locations": ["Canada", "USA"], "exclude_internships": False,
             "exclude_contract": False, "min_base_salary": None}
USA_ONLY = {**CANDIDATE, "locations": ["USA"]}
WIDER = {**CANDIDATE, "locations": ["Canada", "USA", "Japan"]}


# --- whole passes: why a posting waits, times what the edit changes ------------

PROFILE = dict(target_roles=["Backend engineer"], locations=["Canada", "USA"],
               education=[{"degree": "master's", "field": "CS"}])


@pytest.fixture
def world(monkeypatch, tmp_path):
    """One board with two postings, and a fake provider that records the posting asked about."""
    listed = [make_posting("wait", job_title="Waiting Engineer", location="Toronto, Canada"),
              make_posting("next", job_title="Next Engineer", location="New York, NY, USA")]
    monkeypatch.setattr(run, "fetch_company", lambda *_a, **_k: [dict(p) for p in listed])
    monkeypatch.setattr(run, "fetch_one_company", lambda *_a, **_k: None)
    monkeypatch.setattr(run, "capture_usage", lambda *_a, **_k: None)

    class World:
        dbfile = bootstrap_db(tmp_path / "a.db")
        calls: list = []
        triage_down = False

        def one_pass(self, **kw):
            self.calls = []
            run_pass(self.dbfile, provider_backend="ollama", **kw)

        def edit(self, **cols):
            conn = db.connect(self.dbfile)
            sets = {k: json.dumps(v) if isinstance(v, list) else v for k, v in cols.items()}
            conn.execute(f"UPDATE candidate_profile SET version=version+1, "
                         f"{', '.join(f'{k}=?' for k in sets)}", tuple(sets.values()))
            conn.commit()
            conn.close()

        def state(self, external_id):
            """(verdict, the requirements result's profile version, triage's)"""
            conn = db.connect(self.dbfile)
            row = conn.execute(
                "SELECT p.verdict, s.profile_version, CASE WHEN j.state='complete' THEN "
                "j.profile_version END FROM job_postings p "
                "LEFT JOIN requirements_verdicts s ON s.job_posting_id=p.id "
                "LEFT JOIN triage_verdicts j ON j.job_posting_id=p.id WHERE external_id=?",
                (external_id,)).fetchone()
            conn.close()
            return tuple(row)

        def counts(self):
            conn = db.connect(self.dbfile)
            raw = conn.execute("SELECT counts_json FROM pass_records ORDER BY id DESC").fetchone()[0]
            conn.close()
            return json.loads(raw)

    w = World()
    picks = {"preference": "strong", "degree": "bachelor", "years": "not_stated"}

    def extract(prompt, schema):
        w.calls.append("wait" if "Waiting Engineer" in prompt else "next")
        if w.triage_down:
            raise ConnectionError("down")
        return {k: picks[k] for k in schema["properties"]}
    monkeypatch.setattr(run, "make_extractor", lambda *_a, **_k: extract)
    conn = db.connect(w.dbfile)
    insert_boards(conn, [{"source": "greenhouse", "slug": "a", "name": "A"}])
    conn.close()
    return w


def _first_pass(world, reason):
    """A confirmed pass that leaves `wait` waiting for triage; only under the triage limit
    is `next` judged."""
    conn = db.connect(world.dbfile)
    write_profile(conn, **{**PROFILE, **({"target_roles": []} if reason == "no target role" else {})})
    conn.close()
    world.triage_down = reason == "provider outage"
    world.one_pass(**({"triage_limit": 1} if reason == "triage limit" else {}))
    world.triage_down = False
    assert world.state("wait") == ("in_progress", 1, None)
    assert world.state("next")[0] == ("kept" if reason == "triage limit" else "in_progress")


@pytest.mark.parametrize("reason", ["no target role", "provider outage", "triage limit"])
@pytest.mark.parametrize("edit,rechecked,verdict", [
    # Tightened so that it fails: cut by code, no call.
    (dict(locations=["USA"]), True, "cut"),
    (dict(locations=["Canada", "USA", "Japan"]), True, "kept"),    # loosened
    (dict(security_clearance="none"), True, "kept"),               # a requirement added
    (dict(min_base_salary=100000), True, "kept"),                  # a minimum salary: no pay stated
    (dict(locations=[], education=[]), True, "kept"),              # all removed
    # Only fields no requirement reads (the degree's subject is one): the result stands.
    (dict(target_roles=["Data engineer"], open_to=["Remote"], not_interested=["Sales"],
          education=[{"degree": "master's", "field": "Maths"}], title_exclude=["sales"], max_required_years=0,
          experience=[{"title": "SWE", "company": "A", "years": 3}], max_age_days=9000), False, "kept"),
])
def test_a_requirement_edit_rechecks_the_waiting_posting_before_triage(
        world, reason, edit, rechecked, verdict):
    _first_pass(world, reason)
    judged = world.state("next")
    world.edit(**{"target_roles": PROFILE["target_roles"], **edit})
    world.one_pass()

    assert world.state("wait") == (verdict, 2 if rechecked else 1, None if verdict == "cut" else 2)
    assert world.calls.count("wait") == (verdict == "kept")
    if reason == "triage limit":   # `next` was kept before the edit: not judged again
        assert world.state("next") == judged and "next" not in world.calls
    # Everything is settled: another requirement edit judges nothing again.
    settled = world.state("wait"), world.state("next")
    world.edit(locations=["Japan"])
    world.one_pass()
    assert world.calls == []
    assert (world.state("wait"), world.state("next")) == settled


# --- the hash ------------------------------------------------------------------

def test_the_candidate_hash_is_pinned_and_ignores_order():
    # A literal, so a change of the function (or a value that varies by process) shows here:
    # every waiting posting would be checked again.
    assert requirements.candidate_hash(CANDIDATE) == "fc3d3b1f54cc9d21a0182447662e968d219d57f5fd63d46600fe4bb3e5fca6bd"
    assert requirements.candidate_hash(None) == "74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b"
    shuffled = dict(reversed(CANDIDATE.items()), locations=["USA", "Canada", "USA"])
    assert requirements.candidate_hash(shuffled) == requirements.candidate_hash(CANDIDATE)


BASE = profile.CandidateProfile(locations=("Canada", "USA"),
                                education=({"degree": "master's", "field": "CS"},))


@pytest.mark.parametrize("field,value,changes", [
    ("locations", ("USA",), True), ("work_authorization", "citizen", True),
    ("security_clearance", "none", True), ("exclude_internships", True, True),
    ("min_base_salary", 100000, True), ("exclude_contract", True, True), ("education", ({"degree": "phd", "field": "CS"},), True),
    ("education", ({"degree": "master's", "field": "Art"}, {"degree": "none", "field": ""}), False),
    ("title_include", ("x",), False), ("title_exclude", ("x",), False), ("max_age_days", 3, False),
    ("experience", ({"title": "x", "company": "", "years": 9},), False),
    ("max_required_years", 0, False), ("max_required_years", 5, False),
    ("target_roles", ("x",), False), ("open_to", ("x",), False), ("not_interested", ("x",), False),
    ("version", 9, False), ("confirmed_at", NOW, False),
])
def test_the_hash_changes_with_the_requirements_and_nothing_else(field, value, changes):
    edited = replace(BASE, **{field: value})
    differs = (requirements.candidate_hash(edited.requirements_candidate())
               != requirements.candidate_hash(BASE.requirements_candidate()))
    assert differs is changes


@pytest.mark.parametrize("key", [*CANDIDATE, "a_requirement_added_later"])
def test_the_hash_covers_every_key_of_the_candidate(key):
    assert requirements.candidate_hash({**CANDIDATE, key: "other"}) != requirements.candidate_hash(CANDIDATE)


# --- the two stages alone --------------------------------------------------------

def _seed(conn, *ids, **over):
    db.upsert_postings(conn, [make_posting(i, location="Toronto, Canada", **over) for i in ids], now=NOW)


def _check(conn, candidate):
    """One requirements stage with the real checks. Returns the postings it checked, in order."""
    checked = []

    def requirements_fn(posting, *, candidate):
        checked.append(posting["external_id"])
        return requirements.evaluate_requirements(posting, candidate=candidate)
    pipeline.run_requirements(conn, now=NOW, requirements_fn=requirements_fn, candidate=candidate)
    return checked


def _triage(conn, candidate, *, down=False):
    """One triage stage. Returns the postings it judged and the tally."""
    calls = []

    def judge(posting):
        calls.append(posting["external_id"])
        if down:
            raise TriageError("provider_unavailable")
        return {"verdict": "kept", "reasons": [], "result": {}, "requirements": None, "cost_usd": "0"}
    tally = pipeline.run_triage(conn, now=NOW, triage_fn=judge, model="m", limit=None,
                                max_usd=Decimal("Infinity"), candidate=candidate)
    return calls, tally


def _rows(conn, table="requirements_verdicts"):
    return {r["external_id"]: {k: r[k] for k in r.keys() if k != "external_id"} for r in conn.execute(
        f"SELECT p.external_id, p.verdict, s.* FROM job_postings p JOIN {table} s ON s.job_posting_id=p.id")}


@pytest.fixture
def conn(db_path):
    conn = db.connect(db_path)
    yield conn
    conn.close()


def test_rechecks_come_before_new_postings_and_the_waiting_ones_wait_for_theirs(conn):
    _seed(conn, "w1", "w2")
    _check(conn, CANDIDATE)
    _seed(conn, "new")
    calls, tally = _triage(conn, WIDER)      # passed under another candidate
    assert (calls, tally["waiting"]) == ([], 2)
    assert _check(conn, WIDER) == ["w2", "w1", "new"]
    assert sorted(_triage(conn, WIDER)[0]) == ["new", "w1", "w2"]


def test_a_waiting_posting_without_a_hash_is_checked_once(conn):
    """Every waiting posting, on the first pass after an upgrade."""
    _seed(conn, "a", "b", "c")
    _check(conn, CANDIDATE)
    conn.execute("UPDATE requirements_verdicts SET result_json=json_remove(result_json,'$.candidate_hash')")
    conn.commit()
    assert _triage(conn, CANDIDATE)[0] == []
    assert sorted(_check(conn, CANDIDATE)) == ["a", "b", "c"]
    assert _check(conn, CANDIDATE) == []
    assert sorted(_triage(conn, CANDIDATE)[0]) == ["a", "b", "c"]


def test_a_location_entry_present_or_absent_makes_no_recheck_and_stops_no_triage(conn):
    """A result stored before #428 holds a passing entry for a location that gave no
    evidence; one stored since holds none. Neither is a failure nor an outdated check."""
    _seed(conn, "old", "new")
    conn.execute("UPDATE job_postings SET location='London, ON'")
    conn.commit()
    _check(conn, CANDIDATE)
    assert "location" not in json.loads(_rows(conn)["new"]["result_json"])["requirements"]
    conn.execute("UPDATE requirements_verdicts SET result_json=json_set(result_json, "
                 "'$.requirements.location', json('{\"pass\":true,\"note\":\"\"}')) WHERE job_posting_id=1")
    conn.commit()
    before = _rows(conn)
    assert (_check(conn, CANDIDATE), _rows(conn)) == ([], before)
    assert sorted(_triage(conn, CANDIDATE)[0]) == ["new", "old"]


def test_an_edit_undone_before_the_next_pass_costs_nothing(conn):
    _seed(conn, "a")
    _check(conn, CANDIDATE)
    assert _check(conn, {**CANDIDATE, "locations": ["USA", "Canada"]}) == []
    assert _triage(conn, CANDIDATE)[0] == ["a"]


def test_a_recheck_keeps_the_failed_triage_attempts(conn):
    _seed(conn, "a")
    _check(conn, CANDIDATE)
    _triage(conn, CANDIDATE, down=True)
    conn.execute("UPDATE triage_verdicts SET failed_attempts=2")
    conn.commit()
    before = _rows(conn, "triage_verdicts")
    _check(conn, WIDER)
    assert _rows(conn, "triage_verdicts") == before


@pytest.mark.parametrize("decision", ["closed", "applied", "kept", "cut"])
def test_a_closed_applied_or_overridden_posting_is_left_alone(conn, decision):
    _seed(conn, "a")
    _check(conn, CANDIDATE)
    pid = conn.execute("SELECT id FROM job_postings").fetchone()[0]
    if decision == "closed":
        conn.execute("UPDATE job_postings SET source_state='closed'")
    elif decision == "applied":
        link_application(conn, pid)
    else:
        conn.execute("INSERT INTO overrides (job_posting_id, decision, actor, created_at) "
                     "VALUES (?, ?, 'web', ?)", (pid, decision, NOW))
    conn.commit()
    before = _rows(conn)
    for candidate in (USA_ONLY, WIDER):   # a cut and a pass
        assert _check(conn, candidate) == []
        calls, tally = _triage(conn, candidate)
        assert (calls, tally["waiting"]) == ([], 0)
        assert _rows(conn) == before

    # Back in progress (listed again, or the override cleared): checked before triage.
    conn.execute("UPDATE job_postings SET source_state='available', application_id=NULL")
    conn.execute("DELETE FROM overrides")
    conn.commit()
    assert _triage(conn, WIDER)[0] == []
    assert _check(conn, WIDER) == ["a"] and _triage(conn, WIDER)[0] == ["a"]


def test_the_dry_run_counts_a_waiting_posting_the_requirements_would_now_cut(conn):
    _seed(conn, "a")
    _check(conn, CANDIDATE)
    before = _rows(conn)
    assert pipeline.preview_gate(conn, now=NOW, candidate=CANDIDATE)["checked"] == 0
    assert pipeline.preview_gate(conn, now=NOW, candidate=USA_ONLY) == {
        "checked": 1, "would_cut": 1, "would_cut_by_reason": {"location": 1}}
    assert _rows(conn) == before
