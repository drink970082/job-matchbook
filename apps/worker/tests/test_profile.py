"""The candidate profile (#224): derived fields and row validation."""
from __future__ import annotations

import json

import pytest

from ats_worker import profile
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


def test_degree_vocabulary_is_the_requirements_ranking():
    # The derived degree is compared by the requirements stage's own matcher, so every DEGREES value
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
    # canonical lowercase form (the requirements stage matches it by substring).
    conn = db.connect(bootstrap_db(tmp_path / "applications.db"))
    write_profile(conn, work_authorization=stored)
    assert profile.load(conn).work_authorization == loaded


def test_requirements_candidate_is_none_until_a_requirement_is_set():
    assert profile.CandidateProfile(target_roles=("x",), title_include=("eng",)).requirements_candidate() is None
    cand = profile.from_row({"education": '[{"degree":"master\'s","field":""}]'}).requirements_candidate()
    assert cand == {"highest_degree": "master's", "work_authorization": "", "security_clearance": "",
                    "locations": [], "exclude_internships": False, "exclude_contract": False}


def test_triage_needs_a_target_role_or_a_custom_context():
    assert profile.CandidateProfile(locations=("USA",)).triage_texts() is None
    custom = profile.CandidateProfile(custom_triage_context={"profile_text": "{}", "yoe_context": "c"})
    assert custom.triage_texts()["profile_text"] == "{}"


@pytest.mark.parametrize("packs", [None, {"preference_pack": "p", "yoe_pack": "y"}])
def test_a_stored_custom_context_sends_its_own_text_with_the_experience_question(packs):
    """Until #433: verbatim, not the degree or the rows of the profile."""
    p = profile.CandidateProfile(
        target_roles=("x",), education=({"degree": "phd", "field": "CS"},), max_required_years=2,
        custom_packs=packs, custom_triage_context={"profile_text": "{}", "yoe_context": "MS, as written."})
    assert p.triage_texts()["degree_text"] == "MS, as written."


@pytest.mark.parametrize("stored", [None, 0, 2, 60])
def test_the_maximum_required_years_loads_as_stored_and_unset_is_not_zero(tmp_path, stored):
    conn = db.connect(bootstrap_db(tmp_path / "applications.db"))
    write_profile(conn, target_roles=["x"], max_required_years=stored)
    loaded = profile.load(conn)
    assert loaded.max_required_years == stored and (loaded.max_required_years is None) == (stored is None)
    assert (loaded.triage_texts()["yoe_pack"] is None) == (stored is None)


def test_no_committed_pack_sends_an_unfilled_slot():
    """A mistyped slot is not replaced, and the model would read the braces."""
    packs = profile.default_packs(2)
    assert len(packs) == len(list(profile.DEFAULT_PACKS_DIR.glob("*.json")))
    for text in packs.values():
        for question in json.loads(text)["questions"]:
            for sent in (question["instructions"], *question["criteria"].values()):
                assert "{" not in sent and "}" not in sent


def test_the_committed_experience_pack_is_rendered_with_the_maximum():
    committed = (profile.DEFAULT_PACKS_DIR / "yoe-pack.json").read_text(encoding="utf-8")
    assert committed.count(profile.MAX_YEARS_SLOT) > 1   # both criteria that compare name it
    rendered = profile.default_packs(47)["yoe_pack"]
    assert profile.MAX_YEARS_SLOT not in rendered
    assert rendered.count("47") == committed.count(profile.MAX_YEARS_SLOT)
    assert "more than 0 years" in profile.default_packs(0)["yoe_pack"]
    assert profile.default_packs(None)["yoe_pack"] is None


@pytest.mark.parametrize("education,degree", [
    ((), "not stated"), (({"degree": "none", "field": ""},), "none"),
    (({"degree": "bachelor's", "field": "Math"}, {"degree": "master's", "field": "CS"}), "master's"),
])
def test_the_experience_question_reads_the_highest_degree_and_no_years(education, degree):
    p = profile.CandidateProfile(target_roles=("x",), education=education, max_required_years=2,
                                 experience=({"title": "SWE", "company": "Acme", "years": 9},))
    assert p.triage_texts()["degree_text"] == f"Highest degree: {degree}."


def test_a_stored_custom_pack_is_sent_as_stored_whatever_the_maximum():
    """Until #433 deletes custom packs: the field is ignored, and the background a pack may
    compare with is still sent."""
    packs = {"preference_pack": "p", "yoe_pack": "asks about {max_years} as written"}
    for maximum in (None, 0, 2):
        p = profile.CandidateProfile(target_roles=("x",), custom_packs=packs, max_required_years=maximum,
                                     education=({"degree": "master's", "field": "CS"},),
                                     experience=({"title": "SWE", "company": "Acme", "years": 2.0},))
        texts = p.triage_texts()
        assert (texts["c_pack"], texts["yoe_pack"]) == ("p", packs["yoe_pack"])
        assert texts["degree_text"] == "Education: master's in CS.\nExperience: SWE at Acme, 2 years."


def test_render_matches_the_206_form_bytes():
    # The exact bytes apps/web renderTriageProfile wrote (#206) for the same form.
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
    ("custom_packs", '{"preference_pack": 1}', "custom_packs"),
    ("custom_triage_context", '{"profile_text": "x"}', "custom_triage_context"),
])
def test_from_row_refuses_malformed_json_columns(column, value, message):
    with pytest.raises(profile.ProfileError, match=message):
        profile.from_row({column: value})
