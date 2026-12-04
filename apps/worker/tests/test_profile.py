"""The candidate profile (#224): derived fields and row validation."""
from __future__ import annotations

import json

import pytest

from ats_worker import profile
from ats_worker.screening.engine import _degree_rank
from tests._helpers import FIXTURES, bootstrap_db, write_profile
from ats_worker import db

CASES = json.loads((FIXTURES / "candidate-profile-cases.json").read_text())


@pytest.mark.parametrize("case", CASES["derived"], ids=lambda c: c["name"])
def test_derived_fields_match_the_shared_fixture(case):
    assert profile.highest_degree(case["education"]) == case["highest_degree"]
    assert profile.total_years(case["experience"]) == case["total_years"]


@pytest.mark.parametrize("case", CASES["setup"], ids=lambda c: c["name"])
def test_setup_steps_match_the_shared_fixture(case):
    from ats_worker.mcp.read_repository import setup_steps
    assert setup_steps(case["row"], sources=case["sources"],
                       has_posting=case["has_posting"],
                       provider=case["provider"]) == case["steps"]


@pytest.mark.parametrize("case", CASES["invalid"], ids=lambda c: c["name"])
def test_from_row_refuses_what_the_web_refuses(case):
    value = case["value"] if isinstance(case["value"], str) else json.dumps(case["value"])
    with pytest.raises(profile.ProfileError, match=case["error"]):
        profile.from_row({case["field"]: value})


def test_degree_vocabulary_is_the_screen_ranking():
    # The derived degree is compared by the screen's own matcher, so every DEGREES value
    # must rank at its position; the web offers the same list (constants.ts DEGREES).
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
    # canonical lowercase form (the screen matches it by substring).
    conn = db.connect(bootstrap_db(tmp_path / "applications.db"))
    write_profile(conn, work_authorization=stored)
    assert profile.load(conn).work_authorization == loaded


def test_screen_candidate_is_none_until_a_requirement_is_set():
    assert profile.CandidateProfile(target_roles=("x",), title_include=("eng",)).screen_candidate() is None
    cand = profile.from_row({"education": '[{"degree":"master\'s","field":""}]'}).screen_candidate()
    assert cand == {"highest_degree": "master's", "work_authorization": "", "security_clearance": "",
                    "locations": [], "exclude_internships": False, "exclude_contract": False}


def test_triage_needs_a_target_role_or_a_custom_context():
    assert profile.CandidateProfile(locations=("USA",)).triage_texts() is None
    custom = profile.CandidateProfile(custom_triage_context={"profile_text": "{}", "yoe_context": "c"})
    assert custom.triage_texts()["profile_text"] == "{}"


def test_render_matches_the_206_form_bytes():
    # The exact bytes apps/web renderJevProfile wrote (#206) for the same form.
    p = profile.CandidateProfile(target_roles=("Backend",), open_to=(), not_interested=("Sales",),
                                 education=({"degree": "master's", "field": "CS"},),
                                 experience=({"title": "SWE", "company": "Acme", "years": 2.0},))
    out = profile.render_triage_context(p)
    assert out["profile_text"] == (
        '{\n  "target_roles": [\n    "Backend"\n  ],\n  "open_to": [],\n  "not_interested": [\n'
        '    "Sales"\n  ],\n  "education": [\n    {\n      "degree": "master\'s",\n      "field": "CS"\n'
        '    }\n  ],\n  "experience": [\n    {\n      "title": "SWE",\n      "company": "Acme",\n'
        '      "years": 2\n    }\n  ]\n}')
    assert out["yoe_context"] == ("Education: master's in CS.\nExperience: SWE at Acme, 2 years.\n"
                                  "Total years of experience: 2.")


@pytest.mark.parametrize("column,value,message", [
    ("education", "not json", "not valid JSON"),
    ("education", '{"degree": "phd"}', "list of objects"),
    ("experience", '[{"years": "2"}]', "years"),
    ("custom_packs", '{"preference_pack": 1}', "custom_packs"),
    ("custom_triage_context", '{"profile_text": "x"}', "custom_triage_context"),
])
def test_from_row_refuses_malformed_json_columns(column, value, message):
    with pytest.raises(profile.ProfileError, match=message):
        profile.from_row({column: value})
