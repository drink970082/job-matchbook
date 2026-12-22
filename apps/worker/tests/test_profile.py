"""The candidate profile (#224): derived fields and row validation."""
from __future__ import annotations

import json

import pytest

from ats_worker import profile, requirements
from ats_worker.requirements.engine import _degree_rank
from tests._helpers import FIXTURES, bootstrap_db, write_profile
from ats_worker import db

CASES = json.loads((FIXTURES / "candidate-profile-cases.json").read_text())


@pytest.mark.parametrize("case", CASES["derived"], ids=lambda c: c["name"])
def test_derived_fields_match_the_shared_fixture(case):
    assert profile.highest_degree(case["education"]) == case["highest_degree"]


@pytest.mark.parametrize("case", CASES["invalid"], ids=lambda c: c["name"])
def test_from_row_refuses_what_the_web_refuses(case):
    value = json.dumps(case["value"]) if isinstance(case["value"], list) else case["value"]
    with pytest.raises(profile.ProfileError, match=case["error"]):
        profile.from_row({case["field"]: value})


@pytest.mark.parametrize("case", CASES["locations"], ids=lambda c: repr(c["given"]))
def test_a_location_entry_is_a_country_or_a_us_state(case):
    """The entries the web and MCP accept (#569). One they refuse, stored before, still loads:
    the worker reads it as before and Settings flags it."""
    assert (requirements.location.location_entry(case["given"]) is not None) is case["accepted"]
    stored = profile.from_row({"locations": json.dumps([case["given"]])})
    assert stored.locations == (case["given"].strip(),)


def test_degree_vocabulary_is_the_requirements_ranking():
    # The derived degree is compared by the requirements stage's own matcher, so every DEGREES value
    # must rank at its position; the web offers the same list (candidate-profile.ts DEGREES).
    assert [_degree_rank(d) for d in profile.DEGREES] == list(range(len(profile.DEGREES)))
    assert list(profile.DEGREES) == CASES["degrees"]


@pytest.mark.parametrize("stored,loaded", [
    ("citizen", "citizen"), ("permanent resident", "permanent resident"),
    ("authorized-no-sponsorship", "authorized-no-sponsorship"),
    ("needs visa sponsorship", "needs visa sponsorship"),
    ("Citizen", "citizen"), ("  Needs Visa Sponsorship ", "needs visa sponsorship"),
])
def test_load_accepts_each_work_authorization_value_case_insensitively(tmp_path, stored, loaded):
    # The closed vocabulary's accept side: every value loads, in any case, as its
    # canonical lowercase form (the requirements stage compares the exact word).
    conn = db.connect(bootstrap_db(tmp_path / "applications.db"))
    write_profile(conn, work_authorization=stored)
    assert profile.load(conn).work_authorization == loaded


@pytest.mark.parametrize("stored", ["needs  visa sponsorship", "needs-visa-sponsorship",
                                    "requires sponsorship", "F-1 OPT"])
def test_a_near_miss_of_a_work_authorization_value_fails_loud(stored):
    with pytest.raises(profile.ProfileError, match="work_authorization"):
        profile.from_row({"work_authorization": stored})


@pytest.mark.parametrize("case", CASES["clearance"], ids=lambda c: repr(c["given"]))
def test_a_stored_clearance_reads_and_cuts_as_it_did_when_it_was_free_text(tmp_path, case):
    conn = db.connect(bootstrap_db(tmp_path / "applications.db"))
    write_profile(conn, security_clearance=case["given"])
    loaded = profile.load(conn)
    assert loaded.security_clearance == case["read"]
    calls = []

    def extract(prompt, _schema):
        calls.append(prompt)
        return {"requirements": {"clearance": {"requires_clearance": True}}}
    out = requirements.evaluate_requirements(
        {"job_title": "Engineer", "description": "An active TS/SCI clearance is required."},
        extract=extract, candidate=loaded.requirements_candidate())
    assert out["disqualified"] is case["cuts"]
    assert ("clearance" in out["requirements"]) is bool(calls) is bool(case["read"])


def test_a_null_clearance_is_unset():
    # The column is NOT NULL; a row without the value reads as blank all the same.
    assert profile.from_row({"security_clearance": None}).security_clearance == ""
    assert profile.from_row({"security_clearance": None}).requirements_candidate() is None


def test_the_clearance_vocabulary_is_the_shared_one():
    assert list(profile.VALID_SECURITY_CLEARANCE) == CASES["security_clearances"]


def test_requirements_candidate_is_none_until_a_requirement_is_set():
    assert profile.CandidateProfile(target_roles=("x",), title_include=("eng",)).requirements_candidate() is None
    cand = profile.from_row({"education": '[{"degree":"master\'s","field":""}]'}).requirements_candidate()
    assert cand == {"highest_degree": "master's", "work_authorization": "", "security_clearance": "",
                    "locations": [], "exclude_internships": False, "exclude_contract": False,
                    "min_base_salary": None}


@pytest.mark.parametrize("field,value", [
    ("highest_degree", "none"), ("work_authorization", "citizen"), ("security_clearance", "Secret"),
    ("locations", ["remote"]), ("exclude_internships", True), ("exclude_contract", True),
    ("min_base_salary", 100000)])
def test_any_one_requirement_is_enough_for_a_candidate(field, value):
    kwargs = ({"education": ({"degree": value, "field": ""},)} if field == "highest_degree"
              else {field: tuple(value) if isinstance(value, list) else value})
    cand = profile.CandidateProfile(**kwargs).requirements_candidate()
    assert {k: v for k, v in cand.items() if v} == {field: value}


@pytest.mark.parametrize("case", [c for c in CASES["setup"] if c["row"] is not None],
                         ids=lambda c: c["name"])
def test_the_setup_steps_requirements_and_triage_are_the_worker_rule(case):
    """The web's setupSteps decides these two steps; the worker's halves agree on every case."""
    p = profile.from_row(case["row"])
    assert (p.requirements_candidate() is not None) == case["steps"]["requirements"]
    assert (p.triage_texts() is not None) == case["steps"]["triage"]


def test_spaces_only_is_no_requirement():
    assert profile.CandidateProfile(work_authorization="  ", security_clearance=" ").requirements_candidate() is None


def test_triage_needs_a_target_role():
    everything_else = profile.CandidateProfile(
        locations=("USA",), open_to=("x",), not_interested=("y",), max_required_years=2,
        education=({"degree": "phd", "field": ""},))
    assert everything_else.triage_texts() is None


def test_the_preference_question_reads_the_three_preference_lists_by_name_empty_or_not():
    """The question's text names these fields, so each is sent, an empty one too."""
    for open_to, not_interested in (((), ()), (("Data",), ("Sales",))):
        texts = profile.CandidateProfile(target_roles=("Backend",), open_to=open_to,
                                         not_interested=not_interested).triage_texts()
        sent = json.loads(texts["profile_text"])
        assert (sent["target_roles"], sent["open_to"], sent["not_interested"]) == (
            ["Backend"], list(open_to), list(not_interested))


@pytest.mark.parametrize("stored", [None, 0, 2, 60])
def test_the_maximum_required_years_loads_as_stored_and_unset_is_not_zero(tmp_path, stored):
    conn = db.connect(bootstrap_db(tmp_path / "applications.db"))
    write_profile(conn, target_roles=["x"], max_required_years=stored)
    loaded = profile.load(conn)
    assert loaded.max_required_years == stored and (loaded.max_required_years is None) == (stored is None)
    assert (loaded.triage_texts()["yoe_pack"] is None) == (stored is None)


@pytest.mark.parametrize("stored", CASES["min_base_salary"])
def test_the_minimum_salary_loads_as_stored(tmp_path, stored):
    conn = db.connect(bootstrap_db(tmp_path / "applications.db"))
    write_profile(conn, min_base_salary=stored)
    assert profile.load(conn).min_base_salary == stored


def test_no_committed_pack_sends_an_unfilled_slot():
    """A mistyped slot is not replaced, and the model would read the braces."""
    packs = profile.committed_packs(2)
    assert len(packs) == len(list(profile.PACKS_DIR.glob("*.json")))
    for text in packs.values():
        for question in json.loads(text)["questions"]:
            for sent in (question["instructions"], *question["criteria"].values()):
                assert "{" not in sent and "}" not in sent


def test_the_committed_experience_pack_is_rendered_with_the_maximum():
    committed = (profile.PACKS_DIR / "yoe-pack.json").read_text(encoding="utf-8")
    assert committed.count(profile.MAX_YEARS_SLOT) > 1   # both criteria that compare name it
    rendered = profile.committed_packs(47)["yoe_pack"]
    assert profile.MAX_YEARS_SLOT not in rendered
    assert rendered.count("47") == committed.count(profile.MAX_YEARS_SLOT)
    assert "more than 0 years" in profile.committed_packs(0)["yoe_pack"]
    assert profile.committed_packs(None)["yoe_pack"] is None


@pytest.mark.parametrize("education,degree", [
    ((), "not stated"), (({"degree": "none", "field": ""},), "none"),
    (({"degree": "bachelor's", "field": "Math"}, {"degree": "master's", "field": "CS"}), "master's"),
])
def test_the_experience_question_reads_the_highest_degree_and_no_years(education, degree):
    p = profile.CandidateProfile(target_roles=("x",), education=education, max_required_years=2,
                                 experience=({"title": "SWE", "company": "Acme", "years": 9},))
    assert p.triage_texts()["degree_text"] == f"Highest degree: {degree}."


def test_the_preference_context_is_the_fields_as_json():
    p = profile.CandidateProfile(target_roles=("Backend",), open_to=(), not_interested=("Sales",),
                                 education=({"degree": "master's", "field": "CS"},),
                                 experience=({"title": "SWE", "company": "Acme", "years": 2.0},))
    assert profile.render_profile_text(p) == (
        '{\n  "target_roles": [\n    "Backend"\n  ],\n  "open_to": [],\n  "not_interested": [\n'
        '    "Sales"\n  ],\n  "education": [\n    {\n      "degree": "master\'s",\n      "field": "CS"\n'
        '    }\n  ],\n  "experience": [\n    {\n      "title": "SWE",\n      "company": "Acme",\n'
        '      "years": 2\n    }\n  ]\n}')


@pytest.mark.parametrize("column,value,message", [
    ("education", "not json", "not valid JSON"),
    ("education", '{"degree": "phd"}', "list of objects"),
    ("experience", '[{"years": "2"}]', "years"),
])
def test_from_row_refuses_malformed_json_columns(column, value, message):
    with pytest.raises(profile.ProfileError, match=message):
        profile.from_row({column: value})
