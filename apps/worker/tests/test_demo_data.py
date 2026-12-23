"""The demo's invented postings (apps/web/prisma/demo-data.json) carry the verdicts the
requirements stage itself gives them, so the demo never shows a cut the product would not make."""
import json
from pathlib import Path

import pytest

from ats_worker.requirements import engine

DEMO = json.loads((Path(__file__).resolve().parents[2] / "web/prisma/demo-data.json").read_text(encoding="utf-8"))
PROFILE = DEMO["profile"]
CANDIDATE = {"highest_degree": "master's", "work_authorization": PROFILE["work_authorization"],
             "security_clearance": PROFILE["security_clearance"], "locations": PROFILE["locations"],
             "exclude_internships": False, "exclude_contract": False, "min_base_salary": PROFILE["min_base_salary"]}


def _check(posting):
    return (posting.get("cut") or {}).get("check")


@pytest.mark.parametrize("posting", DEMO["postings"], ids=lambda p: f"{p['company']}: {p['title']}")
def test_the_rules_that_need_no_model_agree(posting):
    result = engine.evaluate_requirements(
        {"job_title": posting["title"], "location": posting["location"], "description": posting["need"]},
        candidate=CANDIDATE)
    failed = {k: v["note"] for k, v in result["requirements"].items() if not v["pass"]}
    if _check(posting) == "location":
        assert failed["location"] == posting["cut"]["note"]
    elif _check(posting) == "authorization" and failed:
        assert set(failed) == {"authorization"}
        assert failed["authorization"].startswith(posting["cut"]["note"])
    elif _check(posting) == "authorization":
        # The wording is the model's to read: labelled a refusal, code gives the stored note.
        evidence = engine.split_evidence(posting["need"])
        assert evidence["asked"]
        verdict = engine.check_answers(
            {"sponsorship": ["refuses"] * len(evidence["asked"])},
            posting={"job_title": posting["title"], "description": posting["need"]},
            candidate=CANDIDATE, evidence=evidence, salary_range=None)
        assert verdict["requirements"]["authorization"] == {"pass": False, "note": posting["cut"]["note"]}
    else:
        assert failed == {}


def test_the_facts_a_model_answers_give_the_stored_notes():
    """Clearance, degree and salary need the triage call to read the fact; code decides and words the note."""
    by_check = {_check(p): p for p in DEMO["postings"] if _check(p)}
    asked = {
        "clearance": ({"clearance": "required"}, None),
        "degree": ({"degree": "phd"}, None),
        "salary": ({}, (68000, 82000)),
    }
    for check, (answers, salary_range) in asked.items():
        posting = by_check[check]
        verdict = engine.check_answers(
            answers, posting={"job_title": posting["title"], "location": posting["location"],
                              "description": posting["need"]},
            candidate=CANDIDATE, evidence={"asked": [], "refused": False, "citizens_only": False},
            salary_range=salary_range)
        assert verdict["requirements"][check] == {"pass": False, "note": posting["cut"]["note"]}, check
