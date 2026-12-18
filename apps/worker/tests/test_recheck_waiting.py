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
    """One board with two postings, and a fake provider that records (stage, posting)."""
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
    picks = {"preference": "strong", "required_yoe_for_candidate": "within_max"}

    def extract(prompt, schema):
        stage = "requirements" if "requirements" in schema["properties"] else "triage"
        w.calls.append((stage, "wait" if "Waiting Engineer" in prompt else "next"))
        if stage == "requirements":
            return {"requirements": {"degree": {"degree_levels": ["bachelor's"], "degree_required": True}}}
        if w.triage_down:
            raise ConnectionError("down")
        return {k: picks.get(k, next(iter(v.get("enum", [0])))) for k, v in schema["properties"].items()}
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
    assert world.calls.count(("requirements", "wait")) == 1
    assert world.state("wait") == ("in_progress", 1, None)
    assert world.state("next")[0] == ("kept" if reason == "triage limit" else "in_progress")


@pytest.mark.parametrize("reason", ["no target role", "provider outage", "triage limit"])
@pytest.mark.parametrize("edit,checks,verdict", [
    # Tightened so that it fails: cut by code, no call of either stage.
    (dict(locations=["USA"]), 0, "cut"),
    (dict(locations=["Canada", "USA", "Japan"]), 1, "kept"),       # loosened
    (dict(security_clearance="none"), 1, "kept"),                  # a requirement added
    (dict(min_base_salary=100000), 1, "kept"),                     # a minimum salary: no pay stated
    (dict(locations=[]), 1, "kept"),                               # one removed, degree left
    (dict(locations=[], education=[]), 0, "kept"),                 # all removed: no call
    # Only fields no requirement reads (the degree's subject is one): the result stands.
    (dict(target_roles=["Data engineer"], open_to=["Remote"], not_interested=["Sales"],
          education=[{"degree": "master's", "field": "Maths"}], title_exclude=["sales"], max_required_years=0,
          experience=[{"title": "SWE", "company": "A", "years": 3}], max_age_days=9000), None, "kept"),
])
def test_a_requirement_edit_rechecks_the_waiting_posting_before_triage(
        world, reason, edit, checks, verdict):
    _first_pass(world, reason)
    judged = world.state("next")
    world.edit(**{"target_roles": PROFILE["target_roles"], **edit})
    world.one_pass()

    assert world.calls.count(("requirements", "wait")) == (checks or 0)
    assert world.state("wait") == (verdict, 1 if checks is None else 2, None if verdict == "cut" else 2)
    if verdict == "cut":
        assert ("triage", "wait") not in world.calls
    if reason == "triage limit":   # `next` was kept before the edit: not judged again
        assert world.state("next") == judged
        assert "next" not in [posting for _, posting in world.calls]
    # Everything is settled: another requirement edit judges nothing again.
    settled = world.state("wait"), world.state("next")
    world.edit(locations=["Japan"])
    world.one_pass()
    assert world.calls == []
    assert (world.state("wait"), world.state("next")) == settled


def test_a_capped_recheck_waits_is_counted_and_is_served_first_on_the_next_pass(world):
    _first_pass(world, "no target role")
    world.edit(target_roles=["Backend engineer"], locations=["Canada", "USA", "Japan"])
    world.one_pass(requirements_call_cap=1)
    assert world.calls.count(("requirements", "wait")) == 1
    assert ("triage", "next") not in world.calls
    assert world.state("wait") == ("kept", 2, 2) and world.state("next") == ("in_progress", 1, None)
    assert (world.counts()["requirements"]["uncalled"], world.counts()["triage"]["waiting"]) == (1, 1)
    world.one_pass(requirements_call_cap=1)
    assert world.state("next") == ("kept", 2, 2)
    assert world.counts()["triage"]["waiting"] == 0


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

DEGREE_OK = {"requirements": {"degree": {"degree_levels": ["bachelor's"], "degree_required": True}}}


def _seed(conn, *ids, **over):
    db.upsert_postings(conn, [make_posting(i, location="Toronto, Canada", **over) for i in ids], now=NOW)


def _check(conn, candidate, *, limit=None, down=(), fail=None):
    """One requirements stage with the real engine. Returns the postings a provider call
    was made for; the ones in `down` (or all, "all") fail as an outage, the ones `fail` maps
    raise what it maps them to."""
    calls = []

    def requirements_fn(posting):
        def extract(_prompt, _schema):
            calls.append(posting["external_id"])
            if down == "all" or posting["external_id"] in down:
                raise ConnectionError("down")
            if posting["external_id"] in (fail or {}):
                raise fail[posting["external_id"]]
            return DEGREE_OK
        return requirements.evaluate_requirements(posting, extract=extract, candidate=candidate)
    tally = pipeline.run_requirements(conn, now=NOW, requirements_fn=requirements_fn, extract=object(),
                                      candidate=candidate, backend="ollama", model="m", effort=None,
                                      limit=limit)
    return calls, tally


def _triage(conn, candidate, *, down=False):
    """One triage stage. Returns the postings it judged and the tally."""
    calls = []

    def judge(posting):
        calls.append(posting["external_id"])
        if down:
            raise TriageError("provider_unavailable")
        return {"verdict": "kept", "reasons": [], "result": {}, "cost_usd": "0"}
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


def test_a_failed_recheck_never_reaches_triage_waits_and_is_retried(conn):
    _seed(conn, "a")
    _check(conn, CANDIDATE)
    checked = json.loads(_rows(conn)["a"]["result_json"])
    assert _check(conn, WIDER, down="all")[0] == ["a"]
    # It keeps the result it rechecks (#471): still waiting, and counted so.
    row = _rows(conn)["a"]
    assert (row["state"], json.loads(row["result_json"]), row["error_category"]) == (
        "complete", checked, "provider_unreachable")
    calls, tally = _triage(conn, WIDER)
    assert (calls, tally["waiting"]) == ([], 1)
    assert _check(conn, WIDER)[0] == ["a"]
    assert _rows(conn)["a"]["error_category"] is None
    assert _triage(conn, WIDER)[0] == ["a"]


def test_a_failed_recheck_of_an_edit_undone_goes_to_triage_with_no_call(conn):
    _seed(conn, "a")
    _check(conn, CANDIDATE)
    _check(conn, WIDER, fail={"a": ValueError()})
    assert _rows(conn)["a"]["error_category"] == "provider_error"
    assert _check(conn, CANDIDATE)[0] == []
    row = _rows(conn)["a"]
    assert (row["error_category"], row["failed_attempts"], row["failure_pending"]) == (None, 0, 0)
    assert _triage(conn, CANDIDATE)[0] == ["a"]


def test_a_tripped_breaker_leaves_rechecks_for_the_next_pass_and_loses_none(conn):
    ids = [f"p{i}" for i in range(8)]
    _seed(conn, *ids)
    _check(conn, CANDIDATE)
    calls, tally = _check(conn, WIDER, down="all")
    assert (len(calls), tally["uncalled"]) == (pipeline._BREAKER_LIMIT, 3)
    assert _triage(conn, WIDER)[0] == []
    calls, tally = _check(conn, WIDER)
    assert sorted(calls) == ids and calls[:3] == ["p5", "p6", "p7"]   # rechecks, then errors
    assert sorted(_triage(conn, WIDER)[0]) == ids
    assert _check(conn, USA_ONLY)[0] == [] and _triage(conn, USA_ONLY)[0] == []


def test_postings_whose_check_always_fails_do_not_block_the_rechecks_behind_them(conn):
    bad = [f"bad{i}" for i in range(pipeline._BREAKER_LIMIT)]
    _seed(conn, *bad, "good")
    _check(conn, CANDIDATE)
    assert _check(conn, WIDER, down=bad)[0] == bad
    assert _check(conn, WIDER, down=bad)[0][0] == "good"
    assert _triage(conn, WIDER)[0] == ["good"]


def test_rechecks_take_the_call_cap_before_new_postings_and_a_free_cut_takes_none(conn):
    _seed(conn, "w1", "w2", "w3")
    _seed(conn, "intern", job_title="Software Intern")
    _check(conn, CANDIDATE)
    _seed(conn, "new1", "new2")
    edited = {**CANDIDATE, "exclude_internships": True}
    calls, tally = _check(conn, edited, limit=2)
    assert (calls, tally["attempted"], tally["uncalled"]) == (["w1", "w2"], 2, 3)
    assert _rows(conn)["intern"]["verdict"] == "cut"
    assert sorted(_triage(conn, edited)[0]) == ["w1", "w2"]
    assert _check(conn, edited, limit=2)[0] == ["w3", "new2"]
    assert _check(conn, edited, limit=2)[0] == ["new1"]


def test_a_free_cut_is_made_past_a_tripped_breaker(conn):
    _seed(conn, *[f"p{i}" for i in range(6)])
    _seed(conn, "intern", job_title="Software Intern")
    _check(conn, CANDIDATE)
    _check(conn, {**CANDIDATE, "exclude_internships": True}, down="all")
    assert _rows(conn)["intern"]["verdict"] == "cut"


def test_a_waiting_posting_without_a_hash_is_checked_once(conn):
    """Every waiting posting, on the first pass after the upgrade: at most one call each."""
    _seed(conn, "a", "b", "c")
    _check(conn, CANDIDATE)
    conn.execute("UPDATE requirements_verdicts SET result_json=json_remove(result_json,'$.candidate_hash')")
    conn.commit()
    assert _triage(conn, CANDIDATE)[0] == []
    assert sorted(_check(conn, CANDIDATE)[0]) == ["a", "b", "c"]
    assert _check(conn, CANDIDATE)[0] == []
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
    calls, tally = _check(conn, CANDIDATE)
    assert (calls, tally["passed"], _rows(conn)) == ([], 0, before)
    assert sorted(_triage(conn, CANDIDATE)[0]) == ["new", "old"]


def test_a_posting_whose_only_check_gave_no_evidence_counts_as_unknown_and_goes_to_triage(conn):
    _seed(conn, "a", "b")
    conn.execute("UPDATE job_postings SET location='EMEA' WHERE external_id='a'")
    conn.commit()
    only_places = {**CANDIDATE, "highest_degree": ""}
    calls, tally = _check(conn, only_places)
    assert (calls, tally["passed"], tally["unknown"], tally["cut"]) == ([], 1, 1, 0)
    assert sorted(_triage(conn, only_places)[0]) == ["a", "b"]


def test_an_edit_undone_before_the_next_pass_costs_nothing(conn):
    _seed(conn, "a")
    _check(conn, CANDIDATE)
    assert _check(conn, {**CANDIDATE, "locations": ["USA", "Canada"]})[0] == []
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
    for candidate in (USA_ONLY, WIDER):   # a free cut and a provider call
        assert _check(conn, candidate)[0] == []
        calls, tally = _triage(conn, candidate)
        assert (calls, tally["waiting"]) == ([], 0)
        assert _rows(conn) == before

    # Back in progress (listed again, or the override cleared): checked before triage.
    conn.execute("UPDATE job_postings SET source_state='available', application_id=NULL")
    conn.execute("DELETE FROM overrides")
    conn.commit()
    assert _triage(conn, WIDER)[0] == []
    assert _check(conn, WIDER)[0] == ["a"] and _triage(conn, WIDER)[0] == ["a"]


def test_an_error_is_retried_once_and_an_empty_result_is_rechecked_like_any_other(conn):
    _seed(conn, "error")
    _check(conn, CANDIDATE, down="all")
    _seed(conn, "empty")
    # A completed result that checked nothing (no requirement was set).
    _check(conn, None, down="all")
    conn.execute("UPDATE requirements_verdicts SET state='provider_error', result_json=NULL, "
                 "error_category='timeout' WHERE job_posting_id=1")
    conn.commit()
    assert json.loads(_rows(conn)["empty"]["result_json"])["requirements"] == {}
    assert _check(conn, CANDIDATE)[0] == ["empty", "error"]
    assert _check(conn, CANDIDATE)[0] == []


def test_the_dry_run_counts_a_waiting_posting_the_requirements_would_now_cut(conn):
    _seed(conn, "a")
    _check(conn, CANDIDATE)
    before = _rows(conn)
    assert pipeline.preview_gate(conn, now=NOW, candidate=CANDIDATE)["checked"] == 0
    assert pipeline.preview_gate(conn, now=NOW, candidate=USA_ONLY) == {
        "checked": 1, "would_cut": 1, "would_cut_by_reason": {"location": 1}}
    assert _rows(conn) == before


# --- a check that keeps failing (#471) -------------------------------------------

def _req(conn, external_id):
    row = _rows(conn)[external_id]
    return row["state"], row["failed_attempts"], row["result_json"] and json.loads(row["result_json"])


def _lead(conn, group):
    conn.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)", (db.REQUIREMENTS_LEAD_KEY, group))
    conn.commit()


def _stuck(conn, external_id, *, attempts=0, pending=False, candidate=CANDIDATE, category="provider_error"):
    """A posting whose last check failed, with `attempts` counted under `candidate`."""
    _seed(conn, external_id)
    conn.execute("INSERT INTO requirements_verdicts (job_posting_id, state, error_category, failed_attempts, "
                 "failure_pending, failure_candidate_hash, backend, evaluator_version, last_attempted_at, "
                 "created_at) SELECT id, 'provider_error', ?, ?, ?, ?, 'ollama', 'requirements-v2', ?, ? "
                 "FROM job_postings WHERE external_id=?",
                 (category, attempts, int(pending), requirements.candidate_hash(candidate), NOW, NOW, external_id))
    conn.commit()


def _passes_until_given_up(conn, external_id, *, candidate=CANDIDATE, exc=None, most=8, **kw):
    """Passes with a new posting each, `external_id` failing; the attempts after each."""
    seen = []
    for i in range(most):
        _seed(conn, f"new{len(seen)}-{external_id}")
        _check(conn, candidate, fail={external_id: exc or ValueError("no cause")}, **kw)
        state, attempts, result = _req(conn, external_id)
        seen.append(attempts)
        if state == "complete":
            return seen, result
    return seen, None


def test_the_third_counted_failure_gives_up_and_the_posting_goes_to_triage_unchecked(conn):
    _stuck(conn, "bad")
    # A failure counts at the next answer; one leads and one follows the new posting in turn.
    seen, result = _passes_until_given_up(conn, "bad")
    assert seen == [1, 1, 2, 2, 0]
    row = _rows(conn)["bad"]
    assert (row["state"], row["failed_attempts"], row["failure_pending"], row["backend"], row["model"],
            row["error_category"]) == ("complete", 0, 0, "deterministic", None, None)
    assert result == {"requirements": {"location": {"pass": True, "note": ""}}, "disqualified": False,
                      "disqualification_reason": "", "given_up": True,
                      "candidate_hash": requirements.candidate_hash(CANDIDATE)}
    assert row["verdict"] == "in_progress"
    assert "bad" in _triage(conn, CANDIDATE)[0]
    assert _check(conn, CANDIDATE)[0] == []


@pytest.mark.parametrize("exc,counts", [
    (ValueError("no cause"), True),                              # provider_error
    (TimeoutError(), True),                                      # timeout
    (ConnectionError("down"), False),                            # provider_unreachable
    (requirements.ModelResponseError("x", category="provider_auth"), False),
    (requirements.ModelResponseError("x", category="quota_exhausted"), False),
    (FileNotFoundError("codex"), False),                         # executable_missing
])
def test_only_a_failure_that_can_be_the_postings_own_counts(conn, exc, counts):
    _stuck(conn, "bad")
    seen, result = _passes_until_given_up(conn, "bad", exc=exc)
    assert (result is not None) == counts
    assert counts or set(seen) == {0}


def test_the_stages_own_failure_counts(conn):
    _stuck(conn, "bad")

    def requirements_fn(posting):
        if posting["external_id"] == "bad":
            raise RuntimeError("our own bug")
        return requirements.evaluate_requirements(posting, extract=lambda *_: DEGREE_OK, candidate=CANDIDATE)
    for i in range(5):
        _seed(conn, f"new{i}")
        pipeline.run_requirements(conn, now=NOW, requirements_fn=requirements_fn, extract=object(),
                                  candidate=CANDIDATE, backend="ollama", model="m", effort=None, limit=None)
    assert _req(conn, "bad")[2]["given_up"] is True


def test_the_stages_own_failure_with_no_call_counts_at_once(conn, monkeypatch):
    """No provider is involved, so no answer is needed to make it the posting's own."""
    _seed(conn, "bad")
    real = requirements.requirements_need_provider

    def raises_on_bad(posting, **kw):
        if posting["external_id"] == "bad":
            raise RuntimeError("our own bug")
        return real(posting, **kw)
    monkeypatch.setattr(requirements, "requirements_need_provider", raises_on_bad)
    for attempts in (1, 2):
        calls, tally = _check(conn, CANDIDATE)
        assert (calls, tally["errors_by_category"]) == ([], {"requirements_error": 1})
        assert _req(conn, "bad")[:2] == ("provider_error", attempts)
    assert _check(conn, CANDIDATE)[1]["given_up"] == 1
    assert _req(conn, "bad")[2]["given_up"] is True
    assert _triage(conn, CANDIDATE)[0] == ["bad"]


def test_a_pass_in_which_no_call_answered_counts_nothing(conn):
    """The review's case: at a cap of 2, a pass whose every call fails, then a pass with one answer,
    three times. Every call failing is an outage as far as the stage can tell."""
    _stuck(conn, "bad", attempts=2)
    for r in range(3):
        _seed(conn, f"x{r}")
        calls, _ = _check(conn, CANDIDATE, limit=2, fail={i: ValueError() for i in ("bad", "x0", "x1", "x2")})
        assert len(calls) == 2 and "bad" in calls
        assert {r["failure_pending"] for r in _rows(conn).values()} == {0}
        _seed(conn, f"good{r}")
        assert _check(conn, CANDIDATE, limit=1)[0] == [f"good{r}"]      # the new postings lead
    assert _req(conn, "bad")[:2] == ("provider_error", 2)


def test_a_failure_alone_in_its_pass_never_counts(conn):
    _stuck(conn, "bad")
    for _ in range(4):
        assert _check(conn, CANDIDATE, fail={"bad": ValueError()})[0] == ["bad"]
    assert (_req(conn, "bad")[:2], _rows(conn)["bad"]["failure_pending"]) == (("provider_error", 0), 0)


@pytest.mark.parametrize("exc", [ValueError("no cause"),
                                 requirements.ModelResponseError("x", category="quota_exhausted")])
def test_at_a_call_cap_of_1_new_postings_get_every_other_call(conn, exc):
    """Whatever the failure: a quota answer to an oversized request is no failure of its own."""
    _stuck(conn, "bad")
    called = []
    for i in range(6):
        _seed(conn, f"n{i}")
        called += _check(conn, CANDIDATE, limit=1, fail={"bad": exc})[0]
    assert called == ["bad", "n1", "bad", "n3", "bad", "n5"]
    # Nothing answers after it in its pass, so at this cap it is never given up.
    assert _req(conn, "bad")[:2] == ("provider_error", 0)


def test_an_outage_before_the_next_answer_voids_a_waiting_failure(conn):
    _stuck(conn, "bad", pending=True)
    _seed(conn, "new")
    _seed(conn, "out")      # newest: it leads, and its outage comes before any answer
    _lead(conn, "new")
    calls, _ = _check(conn, CANDIDATE, down=["out"], fail={"bad": ValueError()}, limit=1)
    assert calls == ["out"]
    assert (_req(conn, "bad")[1], _rows(conn)["bad"]["failure_pending"]) == (0, 0)


def test_a_failure_waiting_under_other_requirements_is_dropped_and_gives_nothing_up(conn):
    """The review's case: two counted and one waiting, then the user edits the requirements."""
    _stuck(conn, "bad", attempts=2, pending=True)
    _seed(conn, "new")
    _lead(conn, "new")
    assert _check(conn, WIDER, limit=1)[0] == ["new"]
    row = _rows(conn)["bad"]
    assert (row["state"], row["failure_pending"], row["failed_attempts"]) == ("provider_error", 0, 2)
    # Its next failure is under the new requirements: the count starts again.
    _seed(conn, "new2")
    _check(conn, WIDER, fail={"bad": ValueError()})
    row = _rows(conn)["bad"]
    assert (row["failed_attempts"], row["failure_candidate_hash"]) == (1, requirements.candidate_hash(WIDER))


def test_the_run_that_trips_the_breaker_counts_nothing(conn):
    bad = [f"bad{i}" for i in range(pipeline._BREAKER_LIMIT)]
    _seed(conn, "late")
    _seed(conn, *bad)
    _seed(conn, "good")
    calls, tally = _check(conn, CANDIDATE, fail={b: ValueError() for b in bad})
    assert (calls[0], tally["uncalled"], tally["stopped"]) == ("good", 1, "breaker")
    assert {(*_req(conn, b)[:2], _rows(conn)[b]["failure_pending"]) for b in bad} == {("provider_error", 0, 0)}


def test_a_completed_check_clears_the_failed_attempts(conn):
    _stuck(conn, "bad", attempts=2, pending=True)
    _check(conn, CANDIDATE)
    row = _rows(conn)["bad"]
    assert (row["state"], row["failed_attempts"], row["failure_pending"], row["failure_candidate_hash"]) == (
        "complete", 0, 0, None)
    assert "given_up" not in json.loads(row["result_json"])


def test_giving_up_never_cuts_on_the_sponsorship_phrases(conn):
    """The phrase floor is blunt, and with no model labels nothing overrules it."""
    authorized = {**CANDIDATE, "work_authorization": "needs visa sponsorship"}
    refuses = "We do not sponsor work visas for this role. " * 20
    # A check that answered, with no labels, cuts it on the phrase.
    assert requirements.evaluate_requirements(
        make_posting("x", location="Toronto, Canada", description=refuses),
        extract=lambda *_: DEGREE_OK, candidate=authorized)["disqualified"]
    _seed(conn, "bad", description=refuses)
    _, result = _passes_until_given_up(conn, "bad", candidate=authorized)
    assert (result["given_up"], result["disqualified"], "authorization" in result["requirements"]) == (
        True, False, False)
    assert _rows(conn)["bad"]["verdict"] == "in_progress"


def test_a_failed_recheck_under_a_cap_new_postings_use_up_is_retried_and_given_up(conn):
    """The review's case: a call cap of 2, two new postings on every pass."""
    _seed(conn, "w")
    _check(conn, CANDIDATE)
    for i in range(8):
        _seed(conn, f"a{i}", f"b{i}")
        calls, tally = _check(conn, WIDER, limit=2, fail={"w": ValueError()})
        assert "w" in calls and tally["uncalled"] >= 1
        assert db.count_waiting(conn) == tally["passed"] + 1     # it still waits, and is counted
        _triage(conn, WIDER)
        if _req(conn, "w")[0] == "complete" and _req(conn, "w")[2].get("given_up"):
            break
    state, attempts, result = _req(conn, "w")
    assert (state, attempts, result["given_up"], result["candidate_hash"]) == (
        "complete", 0, True, requirements.candidate_hash(WIDER))


def test_a_failed_new_posting_takes_turns_with_newer_ones_under_the_cap(conn):
    _seed(conn, "old")
    _check(conn, CANDIDATE, down="all")
    _seed(conn, "n1", "n2", "n3")
    # The pass before made a call, so a new posting leads this one; a failed one the next.
    assert _check(conn, CANDIDATE, limit=2)[0] == ["n3", "old"]
    assert _check(conn, CANDIDATE, limit=2)[0] == ["n2", "n1"]


def test_with_two_workers_a_timeout_that_completes_last_counts_at_the_next_answer(conn):
    import threading
    _seed(conn, "slow")
    _seed(conn, "fast")
    answered = threading.Event()

    def requirements_fn(posting):
        def extract(_prompt, _schema):
            if posting["external_id"] == "slow":
                answered.wait(5)
                raise TimeoutError
            return DEGREE_OK
        out = requirements.evaluate_requirements(posting, extract=extract, candidate=CANDIDATE)
        if posting["external_id"] != "slow":
            answered.set()
        return out
    pipeline.run_requirements(conn, now=NOW, requirements_fn=requirements_fn, extract=object(),
                              candidate=CANDIDATE, backend="ollama", model="m", effort=None, limit=None,
                              requirements_workers=2)
    assert (_req(conn, "slow")[:2], _rows(conn)["slow"]["failure_pending"]) == (("provider_error", 0), 1)
    _seed(conn, "new")
    _check(conn, CANDIDATE, fail={"slow": TimeoutError()})
    assert _req(conn, "slow")[1] == 1
