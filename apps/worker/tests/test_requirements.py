"""What code decides about a posting: the requirements stage on its own, then the checks the
triage call's answers settle (`check_answers`); sponsorship and citizenship retrieval."""
from __future__ import annotations

import json
from pathlib import Path
import pytest
from ats_worker.requirements import engine as requirements_engine
from ats_worker import profile


POSTING = {
    "job_title": "Senior Python Engineer",
    "company_name": "Acme",
    "description": "We need Python, Django, and AWS experience.",
}


# A posting whose JD ACTUALLY states a clearance bar. `_check_clearance` needs one:
# a bare `requires_clearance: true` over a JD with no clearance word is the 2026-07-27
# defect (20 of 24 live discards), and the floor now keeps such a posting. The wording
# is the real Microsoft `CTJ - Poly` shape the 4 true positives all carried.




# location: gated in CODE off posting["location"] (pycountry), not the LLM call
def test_foreign_location_disqualifies_from_board_string():
    posting = {**POSTING, "location": "Shanghai, China"}
    out = requirements_engine.evaluate_requirements(posting, candidate={"locations": ["remote", "USA"]})
    assert out["disqualified"] is True
    assert out["disqualification_reason"] == "location: located in China"
    assert out["requirements"]["location"]["pass"] is False


def test_us_state_only_location_kept():
    posting = {**POSTING, "location": "New York, New York"}
    out = requirements_engine.evaluate_requirements(posting, candidate={"locations": ["remote", "USA"]})
    assert out["disqualified"] is False
    assert out["requirements"]["location"]["pass"] is True


def test_an_unresolved_location_keeps_and_leaves_no_location_entry():
    posting = {**POSTING, "location": "London, ON"}
    candidate = {"locations": ["remote", "USA"], "highest_degree": "master's"}
    out = _check(posting, candidate, degree="none")
    assert out == {"requirements": {"degree": {"pass": True, "note": ""}},
                   "disqualified": False, "disqualification_reason": ""}
    # The fetch-time gate reads no entry the same way.
    assert requirements_engine.deterministic_requirements({}, posting, candidate) == {}


def test_missing_board_location_is_kept():
    posting = {**POSTING, "location": None}
    out = requirements_engine.evaluate_requirements(posting, candidate={"locations": ["remote", "USA"]})
    assert out["disqualified"] is False                       # err toward keep


def test_deterministic_requirements_flags_intern_and_location():
    base = {"requirements": {}, "disqualified": False, "disqualification_reason": ""}
    posting = {"job_title": "Data Science Intern", "location": "Shanghai, China"}
    out = requirements_engine.deterministic_requirements(
        base, posting, {"exclude_internships": True, "locations": ["remote", "USA"]})
    assert out["disqualified"] is True
    assert out["requirements"]["internships"]["pass"] is False
    assert out["requirements"]["location"]["pass"] is False
    assert "internship/co-op role" in out["disqualification_reason"]
    assert "location: located in China" in out["disqualification_reason"]


def test_deterministic_requirements_passes_clean_row():
    base = {"requirements": {}, "disqualified": False, "disqualification_reason": ""}
    posting = {"job_title": "Software Engineer", "location": "New York, New York"}
    out = requirements_engine.deterministic_requirements(base, posting, {"locations": ["remote", "USA"]})
    assert out["disqualified"] is False


def test_deterministic_requirements_noop_without_candidate():
    base = {"requirements": {}, "disqualified": False, "disqualification_reason": ""}
    out = requirements_engine.deterministic_requirements(base, {"job_title": "Intern"}, None)
    assert out == {"requirements": {}, "disqualified": False, "disqualification_reason": ""}


# internships/co-op: decided deterministically from the title via the
# exclude_internships flag (a structured constraint), not by the 4B model.
def test_exclude_internships_disqualifies_intern_title():
    posting = {**POSTING, "job_title": "Software Engineer Intern"}
    out = requirements_engine.evaluate_requirements(posting, candidate={"exclude_internships": True})
    assert out["disqualified"] is True
    assert "internship/co-op role" in out["disqualification_reason"]


def test_exclude_internships_passes_non_intern_title():
    out = requirements_engine.evaluate_requirements(POSTING, candidate={"exclude_internships": True})
    assert out["disqualified"] is False


def test_intern_title_not_excluded_without_the_flag():
    # No exclude_internships -> an intern title is not auto-disqualified.
    posting = {**POSTING, "job_title": "Software Engineer Intern"}
    out = requirements_engine.evaluate_requirements(posting, candidate={"highest_degree": "master's"})
    assert out["disqualified"] is False


def test_is_internship_whole_word_matching():
    # Real intern/co-op titles match; "internal"/"international" must not.
    assert requirements_engine._is_internship("Software Engineer Intern")
    assert requirements_engine._is_internship("2026 Summer Internship")
    assert requirements_engine._is_internship("Data Science Co-op")
    assert not requirements_engine._is_internship("Internal Tools Engineer")
    assert not requirements_engine._is_internship("International Sales Lead")


_NEEDS_VISA = {"work_authorization": "needs visa sponsorship"}


def _check(posting, candidate, *, salary_range=None, **answers):
    """`posting` through both places code decides: the requirements stage, then, when that cuts
    nothing, the triage call's `answers` to what the stage left open."""
    out = requirements_engine.evaluate_requirements(posting, candidate=candidate)
    if out["disqualified"]:
        return out
    evidence = requirements_engine.split_evidence(posting["description"])
    for key, asked in (("sponsorship", "asked"), ("citizenship", "citizenship")):
        if not evidence[asked]:
            answers.pop(key, None)      # nothing retrieved: triage asks nothing
    return requirements_engine.check_answers(
        answers, posting=posting, candidate=candidate, salary_range=salary_range, evidence=evidence)


def _requirements_labels(labels, description):
    """Check `description` with the model answering `labels`, one per retrieved snippet."""
    return _check(dict(POSTING, description=description), _NEEDS_VISA, sponsorship=labels or [])


def _citizenship(description, answer, sponsorship=(), candidate=None):
    return _check(dict(POSTING, description=description), candidate or _NEEDS_VISA,
                  sponsorship=list(sponsorship or ()), citizenship="yes" if answer else "no")


# degree: the model names the lowest degree the posting accepts; CODE compares.
def _degree(required, held="master's", text="We need Python."):
    return _check(dict(POSTING, description=text), {"highest_degree": held}, degree=required)


@pytest.mark.parametrize("required,cut", [
    ("none", False), ("high_school", False), ("bachelor", False), ("master", False), ("phd", True)])
def test_a_degree_above_the_one_held_cuts_and_an_equal_one_passes(required, cut):
    out = _degree(required)
    assert out["disqualified"] is cut
    assert out["requirements"]["degree"] == {"pass": not cut, "note": "requires phd" if cut else ""}


@pytest.mark.parametrize("text,cut", [
    ("Bachelor's degree required.", True),
    ("Bachelor's degree or equivalent experience.", False),
    ("BS in Computer Science, or 5+ years of relevant experience", True),
    ("A degree, or relevant experience", False),
    ("Relevant experience in lieu of a degree", True),
    ("Bachelor's degree; experience in lieu of the degree is accepted", True),
    ("A Bachelor's in lieu of which experience counts", False),
    ("PhD or equivalent degree required.", True),
])
def test_a_sentence_that_takes_experience_for_the_degree_keeps(text, cut):
    assert _degree("bachelor", held="high school", text=text)["disqualified"] is cut


@pytest.mark.parametrize("answer,cut", [("required", True), ("not_required", False)])
def test_a_clearance_answer(answer, cut):
    out = _check(POSTING, {"security_clearance": "none"}, clearance=answer)
    assert out["disqualified"] is cut
    assert out["disqualification_reason"] == ("clearance: requires security clearance" if cut else "")


PAY = "We need Python. Base salary: $80,000 - $95,000 per year."


@pytest.mark.parametrize("picked,entry", [
    ((80000, 95000), {"pass": False, "note": "stated maximum USD 95,000 is below 100,000"}),
    ((80000, 120000), {"pass": True, "note": ""}),
    ((80000, 100000), {"pass": True, "note": ""}),      # a maximum equal to the minimum
    (None, None),                                       # no range is the pay
])
def test_the_picked_salary_range_is_compared_in_code(picked, entry):
    text = PAY if not picked else PAY.replace("95,000", f"{picked[1]:,}")
    out = _check(dict(POSTING, description=text), {"min_base_salary": 100000}, salary_range=picked)
    assert out["requirements"].get("salary") == entry
    assert out["disqualified"] is bool(entry and not entry["pass"])


def test_a_range_the_text_gives_a_reason_to_doubt_leaves_no_salary_entry():
    out = _check(dict(POSTING, description=f"{PAY} New York: from $110,000."),
                 {"min_base_salary": 100000}, salary_range=(80000, 95000))
    assert out == {"requirements": {}, "disqualified": False, "disqualification_reason": ""}


def test_the_stage_leaves_what_needs_reading_to_the_triage_call():
    candidate = {"highest_degree": "none", "security_clearance": "none", "min_base_salary": 200000}
    text = f"PhD required. Active TS/SCI clearance required. {PAY}"
    assert requirements_engine.evaluate_requirements(dict(POSTING, description=text), candidate=candidate) \
        == {"requirements": {}, "disqualified": False, "disqualification_reason": ""}
    # So does a sentence about sponsorship code cannot settle; one it can is decided here.
    for jd, entries in (("Visa sponsorship depends on the team.", {}),
                        ("A normal JD.", {"authorization": {"pass": True, "note": ""}})):
        out = requirements_engine.evaluate_requirements(dict(POSTING, description=jd), candidate=_NEEDS_VISA)
        assert out["requirements"] == entries


def test_fewer_labels_than_sentences_keeps():
    # More sentences than one request asks about: the unread ones may hold an offer.
    jd = _sponsor_jd("Our visa sponsorship depends. The visa sponsorship team decides.")
    assert len(requirements_engine.split_evidence(jd)["asked"]) == 2
    assert _requirements_labels(["refuses"], jd)["disqualified"] is False
    assert _requirements_labels(["refuses", "refuses"], jd)["disqualified"] is True


@pytest.mark.parametrize("text", [
    "We may not be able to support H-1B sponsorship for this role.",
    "Applicants may inquire about visa sponsorship during the interview."])
def test_a_soft_wording_overrules_a_refuses_label(text):
    assert _requirements_labels(["refuses"], _sponsor_jd(text))["disqualified"] is False


def _sponsor_jd(sentence):
    return f"About the role. {sentence} Join us."


def test_snippets_are_the_sponsor_sentence_plus_one_neighbour_each_side():
    jd = ("We build trading systems. The team is small. "
          "We do not offer visa sponsorship. You will own your work. Apply today.")
    snips = requirements_engine.sponsorship_snippets(jd)
    assert len(snips) == 1
    assert snips[0] == ("The team is small. We do not offer visa sponsorship. "
                        "You will own your work.")


def test_a_bare_sentence_would_lose_its_antecedent_so_the_window_carries_it():
    # The reason the window is +/-1 and not the sentence alone: "Sponsorship is not
    # among them" is unlabelable without the sentence before it.
    # The neighbour also carries the visa wording retrieval needs (#576).
    jd = "We offer relocation and help with work permits. Sponsorship is not among them."
    assert requirements_engine.sponsorship_snippets(jd) == [
        "We offer relocation and help with work permits. Sponsorship is not among them."]


def test_a_jd_that_never_says_sponsor_yields_no_snippets():
    # No snippets means no clause in the prompt and nothing to classify — the check
    # simply does not run, which is why silence keeps.
    assert requirements_engine.sponsorship_snippets(
        "A normal job description with no mention of immigration status.") == []


def test_one_snippet_per_sponsor_sentence_even_when_they_are_adjacent():
    # NOT merged, deliberately. The label is about the CENTRE sentence, so merging two
    # hits forces one answer for both — and an earlier version of this function did
    # exactly that, which made live IMC rows 465/490 come back `refuses` on a paragraph
    # that refuses three named nationalities AND offers sponsorship to Ukrainians.
    # Repeating a shared neighbour costs a few hundred prompt chars; merging cost a job.
    assert requirements_engine.sponsorship_snippets(
        "Intro. We sponsor visas. We also sponsor conferences. Outro.") == [
        "Intro. We sponsor visas. We also sponsor conferences.",
        "We sponsor visas. We also sponsor conferences. Outro."]
    jd = ("We sponsor a robotics team for visa holders. " + "Filler sentence. " * 5
          + "We cannot sponsor work visas. We are hiring now.")
    snips = requirements_engine.sponsorship_snippets(jd)
    assert len(snips) == 2
    assert "robotics" in snips[0] and "work visas" in snips[1]


def test_a_scoped_refusal_beside_an_offer_keeps_the_posting():
    # The shape that forced per-sentence snippets, reduced from IMC ids 465/490.
    jd = ("Apply today. We are unable to obtain visa sponsorship for candidates from certain "
          "countries. If you hold a biometric passport we can obtain visa sponsorship for you. "
          "Contact recruitment.")
    snips = requirements_engine.sponsorship_snippets(jd)
    assert len(snips) == 2
    assert _requirements_labels(["refuses", "offers"], jd)["disqualified"] is False


def test_the_abbreviation_trap_pr22_sprang_does_not_split_early():
    # PR #22's splitter stripped the dot from any single-letter token, merging
    # "based in the U.S. Citizenship is not required" into a fake citizenship bar.
    # Under this design a mis-split only widens the window — the model still reads the
    # words — but the guard is cheap and the case is a real posting.
    sents = requirements_engine._sentences("Roles are based in the U.S. Sponsorship is not required. Apply.")
    assert sents[0] == "Roles are based in the U.S. Sponsorship is not required."


def test_a_refuses_label_disqualifies():
    out = _requirements_labels(["refuses"], _sponsor_jd("We will not sponsor visas for this role."))
    assert out["disqualified"] is True
    assert "sponsorship" in out["disqualification_reason"]


@pytest.mark.parametrize("label", ["neither", "offers"])
def test_a_non_refusal_label_keeps(label):
    out = _requirements_labels([label], _sponsor_jd("Visa sponsorship is available for this role."))
    assert out["disqualified"] is False


def test_an_offer_anywhere_outranks_a_refusal():
    # The two only co-occur when a posting is describing WHO it can sponsor, and a
    # wrongly-deleted opportunity is the expensive error. Offer wins.
    jd = ("Intro. We sponsor Skilled Worker visas. " + "Filler. " * 4
          + "We do not sponsor visas for this role. Outro.")
    assert len(requirements_engine.sponsorship_snippets(jd)) == 2
    # Code decides the refusal (#576), so only the offer is asked about; it still wins, and so
    # does the offer code finds in it when the model labels it `neither`.
    evidence = requirements_engine.split_evidence(jd)
    assert (len(evidence["refused"]), len(evidence["asked"])) == (1, 1)
    assert _requirements_labels(["offers"], jd)["disqualified"] is False
    assert _requirements_labels(["neither"], jd)["disqualified"] is False
    # Without an offer in what was asked, the refusal code decided cuts.
    plain = jd.replace("We sponsor Skilled Worker visas.", "We value visa holders.")
    assert _requirements_labels(["neither"], plain)["disqualified"] is True


def test_the_offers_veto_overrules_a_refuses_label_but_never_creates_one():
    # _OFFERS_SPONSORSHIP survives DEMOTED: keep-direction only. A model that labels a
    # plain offer "refuses" is overruled...
    jd = _sponsor_jd("Visa sponsorship is available for this position.")
    assert _requirements_labels(["refuses"], jd)["disqualified"] is False
    # ...but the veto cannot invent a disqualification out of a "neither".
    assert _requirements_labels(["neither"], jd)["disqualified"] is False


def test_a_preference_is_vetoed_too_because_the_classifier_calls_it_a_refusal():
    # The design note predicted a classifier would make all three regex vetoes
    # unnecessary. Two of them, yes; this one no — `make eval-requirements` caught the 4B
    # labelling this exact TikTok sentence `refuses` on 3 live rows, all three draws.
    # A preference is not a bar: the candidate can still apply.
    jd = _sponsor_jd("Our Company will be prioritizing applicants who have a current "
                     "right to work in Singapore, and do not require sponsorship of a visa.")
    assert _requirements_labels(["refuses"], jd)["disqualified"] is False
    # It is keep-direction only: it cannot turn a real refusal into a keep just because
    # the word "prefer" appears far from the sponsorship clause.
    hard = _sponsor_jd("We prefer candidates based in London. We will not sponsor visas.")
    assert _requirements_labels(["refuses"] * len(requirements_engine.sponsorship_snippets(hard)),
                          hard)["disqualified"] is True


def test_a_refusal_is_not_vetoed_by_a_negated_offer_verb():
    # "we do not PROVIDE sponsorship" must not read as an offer just because it contains
    # the offer verb — the negation sits immediately before it.
    jd = _sponsor_jd("Please note that we do not provide immigration sponsorship for this position.")
    assert _requirements_labels(["refuses"], jd)["disqualified"] is True


def test_hallucination_cannot_disqualify_because_the_model_supplies_no_text():
    # THE security property, now structural. The model returns a label over a snippet
    # CODE retrieved; there is no channel for invented text to reach the decision.
    jd = "Great role. We welcome applicants from all backgrounds."
    assert requirements_engine.sponsorship_snippets(jd) == []          # nothing retrieved...
    assert _requirements_labels(["refuses"], jd)["disqualified"] is False   # ...so nothing to act on


def test_an_authorization_cut_says_whether_the_labels_or_the_phrase_list_made_it():
    """Same check key, so the web and the funnel count both under `authorization` (#425).
    A refusal code decides (#576) is a phrase too, whatever the model says."""
    by_code = "This employer does not sponsor work visas."
    by_model = "Sponsorship of work visas is something this team cannot offer."
    for jd, labels, note in ((by_model, ["refuses"], "no visa sponsorship offered"),
                             (by_code, ["neither"], "no visa sponsorship offered (matched by phrase)"),
                             (by_code, None, "no visa sponsorship offered (matched by phrase)")):
        out = _requirements_labels(labels, jd)
        assert out["requirements"] == {"authorization": {"pass": False, "note": note}}
        assert out["disqualification_reason"] == f"authorization: {note}"


def test_the_floor_never_vetoes_a_model_keep():
    # The floor can only ADD a disqualification. A blunt phrase the model labelled
    # "offers" must not be resurrected by the closed list.
    jd = "We can sponsor, but note we have no sponsorship for contract roles."
    assert _requirements_labels(["offers"], jd)["disqualified"] is False


def test_a_silent_jd_is_kept():
    out = _requirements_labels(None, "A normal job description with no mention of immigration status.")
    assert out["disqualified"] is False


def _corpus():
    return json.loads((Path(__file__).parent / "fixtures" /
                       "sponsorship_quotes.json").read_text())


def test_every_must_keep_sentence_survives_the_code_path():
    # A wrong answer here SILENTLY DISCARDS A REAL JOB, so it stays the direction that
    # matters. Under this design most must_keep sentences are never even retrieved (no
    # `sponsor` token); the rest reach the model as `neither`/`offers` and keep. The
    # adversarial case is a model that labels every one of them "refuses" — only the
    # keep-direction offers-veto stands between that and a deleted job, so that is what
    # this asserts.
    leaked = []
    for q in _corpus()["must_keep"]:
        jd = _sponsor_jd(q)
        n = len(requirements_engine.sponsorship_snippets(jd))
        if n and _requirements_labels(["refuses"] * n, jd)["disqualified"]:
            leaked.append(q)
    # The off-topic and EEO shapes are no longer code's problem — they carry no `sponsor`
    # token, or the model labels them `neither`. What must still hold is that a genuine
    # OFFER can never be turned into a discard by a mislabel.
    offers = [q for q in _corpus()["must_keep"] if requirements_engine._offers_sponsorship(q.lower())]
    assert len(offers) >= 8, "the offers-veto corpus shrank"
    assert not [q for q in offers if q in leaked], (
        "a genuine offer was disqualified:\n" + "\n".join(leaked))


def test_the_narrowed_vocabulary_names_exactly_which_bars_it_gives_up():
    # `sponsor` alone is the retrieval vocabulary, and that is a MEASURED narrowing: every
    # false positive on this path ever recorded came from `citizen`/`visa`/`authoriz`/
    # `right to work`. The cost is real and is stated here rather than hidden: a bar that
    # never says "sponsor" is not retrieved, so it is a MISS that goes on to triage, and the
    # posting reaches the human. This pins the SIZE of that trade so it cannot grow
    # silently, in either direction.
    flag = _corpus()["must_flag"]
    retrievable = [q for q in flag if requirements_engine.sponsorship_snippets(_sponsor_jd(q))]
    missed = [q for q in flag if q not in retrievable]
    # The citizenship question (#572) now asks about one of the seven.
    assert [q for q in missed if requirements_engine.citizenship_snippets(q)] == [
        "Applicants must hold U.S. Permanent Residency."]
    assert len(retrievable) == 6 and len(missed) == 7, (
        f"the recall trade moved: {len(retrievable)} retrievable, {len(missed)} missed\n"
        + "\n".join(missed))
    # Every retrievable one must actually disqualify when the model labels it refuses.
    not_flagged = [q for q in retrievable
                   if not _requirements_labels(["refuses"], _sponsor_jd(q))["disqualified"]]
    assert not not_flagged, "retrieved but not disqualified:\n" + "\n".join(not_flagged)


def test_multiple_failing_gates_join_reasons():
    # Both of these are deterministic, so both run before any model call and both
    # reasons are recorded. (A model-derived reason can no longer JOIN a deterministic
    # one: the deterministic gate short-circuits the call — see the test below.)
    posting = {**POSTING, "location": "Singapore",
               "job_title": "Software Engineering Intern"}
    out = requirements_engine.evaluate_requirements(posting, candidate={"locations": ["USA"],
                                          "exclude_internships": True})
    assert out["disqualified"] is True
    reason = out["disqualification_reason"]
    assert "internship" in reason and "location" in reason
    assert "; " in reason  # joined, not a single failure


@pytest.mark.parametrize("stored,cut", [
    ("", False), ("citizen", False), ("permanent resident", False),
    ("authorized-no-sponsorship", False), ("needs visa sponsorship", True),
    ("  Needs Visa Sponsorship ", True),
])
def test_only_the_value_that_needs_sponsorship_is_checked_for_it(stored, cut):
    candidate = profile.from_row({"work_authorization": stored}).requirements_candidate()
    out = requirements_engine.evaluate_requirements(
        {**POSTING, "description": "We do not sponsor work visas."}, candidate=candidate)
    assert out["disqualified"] is cut


# --- the minimum salary (#491) --------------------------------------------------



# #206: contract / part-time / temporary, decided from the title like internships.
@pytest.mark.parametrize("title,hit", [
    ("Software Engineer (Contract)", True),
    ("Backend Engineer - Contractor", False),   # "Contractor" is also a client group
    ("Part-Time Data Analyst", True),
    ("Part time Barista", True),
    ("Temporary Accountant", False),        # leading words other than Part-Time/C2H keep
    ("Contract-to-Hire QA Engineer", True),
    ("Data Analyst, Part-Time", True),
    ("QA Engineer - 6 Month Contract", True),
    ("Nurse (Per Diem)", True),
    ("Research Assistant (Fixed-Term)", True),
    ("Associate (Seasonal)", True),
    ("Engineer: Contract", True),
    ("Engineer -Contract", True),
    ("Engineer - Contract (6 months)", True),
    ("Engineer, Payments - Contract", True),
    ("Engineer | Contract", True),
    ("Designer [Temp]", True),
    # Err toward keep: jobs ABOUT contracts, and ambiguous leading words.
    ("Contract Manager", False),
    ("Contracts Specialist", False),
    ("Smart Contract Engineer", False),
    ("Solidity Smart Contract Auditor", False),
    ("Contract Negotiation Specialist", False),
    ("Contract Manufacturing Engineer", False),
    ("Contractor Relations Manager", False),
    ("Contractor Safety Coordinator", False),
    ("Temp Control Technician", False),
    ("Analyst (Contract Compliance)", False),
    ("Engineer (Contract Lifecycle Management)", False),
    ("Engineer (Temporary Housing)", False),
    ("Manager (Part-Time Programs)", False),
    ("Seasonal Forecasting Scientist", False),
    ("Freelance Platform Engineer", False),
    ("Fixed Term Contracts Analyst", False),
    ("Per Diem Program Manager", False),
    ("Account Executive, Contract", False),
    ("Territory Manager - Contractor", False),
    ("Director - Contractor", False),
    ("Buyer - Seasonal", False),
    ("Legal Counsel, Contract", False),
    ("Account Manager, Freelance", False),
    ("Full-time or Part-time Nurse", False),
    ("Software Engineer", False),
    ("Template Engineer", False),
    ("Full-Time Software Engineer", False),
    ("Senior Engineer - Platform", False),
])
def test_is_non_fulltime_title(title, hit):
    assert requirements_engine._is_non_fulltime(title) is hit


def test_exclude_contract_disqualifies_without_a_requirements_call():
    out = requirements_engine.evaluate_requirements({**POSTING, "job_title": "Engineer (Contract)"},
                                       candidate={"exclude_contract": True})
    assert out["disqualified"] is True
    assert "contract/part-time/temporary role" in out["disqualification_reason"]


def test_contract_title_kept_without_the_flag():
    out = requirements_engine.deterministic_requirements(
        {"requirements": {}, "disqualified": False, "disqualification_reason": ""},
        {**POSTING, "job_title": "Engineer (Contract)"}, {"exclude_internships": True})
    assert out["disqualified"] is False


# ---- a bar on citizenship that never says "sponsor" (#572) ----


@pytest.mark.parametrize("bar", [
    "This position is restricted to lawful permanent residents or citizens of the United States.",
    "Applicants must hold U.S. Permanent Residency.",
    "US citizenship or green card",
])
def test_a_citizenship_bar_cuts_with_a_reason_of_its_own(bar):
    jd = f"About the role\n{bar}\nApply now"
    assert len(requirements_engine.citizenship_snippets(jd)) == 1
    out = _citizenship(jd, True)
    assert out["disqualified"] is True
    assert out["disqualification_reason"] == (
        "authorization: open to U.S. citizens or permanent residents only")
    assert _citizenship(jd, False)["disqualified"] is False


@pytest.mark.parametrize("text", [
    "We hire without regard to citizenship status, U.S. citizenship or national origin.",
    "Be a good citizen in our monorepo.",
    "You will build services for senior citizens.",
    "Safety is a first-class citizen in every design discussion.",
    "Contact us personally, or meet us person to person.",
    "You will know the ITAR and EAR export rules.",
    "You must be a permanent resident in one of the following states: AZ, CA, NC.",
])
def test_text_that_names_no_national_status_is_never_asked_about(text):
    assert requirements_engine.citizenship_snippets(text) == []


@pytest.mark.parametrize("text", [
    "U.S. citizenship is not required.",
    "US citizens preferred.",
    "U.S. citizenship may be required for certain customer engagements.",
    "You may also do work that only a U.S. citizen can perform.",
    "Applicant must be a U.S. citizen, or be eligible to obtain the required authorizations "
    "from the U.S. Department of State.",
    "You must be a U.S. person as defined by 22 C.F.R. 120.62 or otherwise eligible for an "
    "export control license.",
])
def test_a_sentence_that_is_no_bar_is_not_asked_about_and_cannot_cut(text):
    assert requirements_engine.citizenship_snippets(text) == []
    assert _citizenship(text, True)["disqualified"] is False


def test_a_neighbouring_bullet_does_not_overrule_a_citizenship_bar():
    jd = "Preferred: a master's degree\nU.S. citizenship required\nNice to have: Rust"
    assert _citizenship(jd, True)["disqualified"] is True


def test_an_offer_of_sponsorship_outranks_a_citizenship_bar():
    jd = "We sponsor visas for this role.\nSome teams take U.S. citizens only."
    assert _citizenship(jd, True, ["offers"])["disqualified"] is False


def test_a_citizenship_bar_does_not_touch_a_person_who_needs_no_sponsorship():
    out = _citizenship("US citizens only.", True,
                              candidate={"work_authorization": "permanent resident"})
    assert out["disqualified"] is False


@pytest.mark.parametrize("labels", [["neither"], [], None, ["neither", "neither"]])
def test_an_offer_the_labels_do_not_report_still_outranks_a_citizenship_bar(labels):
    jd = ("We sponsor visas for this role. We also sponsor events.\n"
          "Some teams take U.S. citizens only.")
    assert _citizenship(jd, True, labels)["disqualified"] is False


def test_a_miscounted_sponsorship_answer_drops_the_citizenship_bar():
    jd = ("The team sponsors visa events.\nOur visa sponsors matter.\n"
          "Applicants must hold U.S. Permanent Residency.")
    assert _citizenship(jd, True, ["neither"])["disqualified"] is False
    assert _citizenship(jd, True, ["neither", "neither"])["disqualified"] is True
    # The same holds for a bar code decides: an offer among the unread sentences is open.
    coded = jd.replace("Applicants must hold U.S. Permanent Residency.", "We ship weekly.\nUS citizens only.")
    assert _citizenship(coded, None, ["neither"])["disqualified"] is False
    assert _citizenship(coded, None, ["neither", "neither"])["disqualified"] is True


@pytest.mark.parametrize("heading", [
    "Nice to have", "What would set you apart", "Preferred Skills and Experience", "Good to have:",
    "Nice-to-have skills", "Pluses", "**Nice to have**", "- Preferred Qualifications", "Bonus points:",
    "Preferred Skills, Experience and Education:", "Preferred Qualifications (not required, but helpful):",
    "Preferred qualifications for this role include the following:", "Extra credit:"])
def test_a_status_in_a_list_of_optional_items_is_not_asked_about(heading):
    snippets = requirements_engine.citizenship_snippets
    assert snippets(f"Requirements:\nRust\n{heading}\nTranslate business requirements\nGo\nUS citizenship") == []
    assert len(snippets(f"{heading}\nRust\nMinimum Qualifications\nGo\nUS citizenship")) == 1
    assert len(snippets(f"{heading}\nRust\nOther information\nGo\nMust be a US citizen")) == 1


def test_an_ordinary_item_neither_ends_nor_starts_a_list_of_optional_items():
    snippets = requirements_engine.citizenship_snippets
    for item in ("Security clearance", "- Clearance", "Work authorization"):
        assert snippets(f"Nice to have\nRust\n{item}\nPython\nUS citizenship") == []
    assert len(snippets("Nice to have\nRust\nSpecial Requirements:\nUS citizenship")) == 1
    for item in ("Python preferred", "Master's degree a plus"):
        assert len(snippets(f"Requirements\n{item}\nUS citizenship")) == 1


@pytest.mark.parametrize("text", [
    "U.S. citizenship isn't required.",
    "We do not require U.S. citizenship.",
    "U.S. citizenship is not a requirement.",
    "You do not need to be a U.S. citizen.",
    "U.S. citizenship is a bonus.",
    "U.S. citizenship would be advantageous.",
    "Must be a U.S. person or able to acquire an export license.",
    "U.S. citizenship is\nnot required for this role",
    "Must be a Canadian citizen or permanent resident of Canada.",
    "Applicants must be Singapore Citizens or Permanent Residents.",
    "You must be a permanent resident of Texas.",
    "Nice to have: Rust; Go; US citizenship",
    "Not required: a clearance; US citizenship.",
    "To work with us you must be a Canadian citizen or permanent resident.",
    "Candidates must be Israeli citizens or permanent residents.",
    "Must be a Thai national or permanent resident.",
    "U.S. citizenship isn\u2019t required.",
    "No U.S. citizenship requirement.",
    "U.S. citizenship is generally\nnot required for this role",
    "CANADIAN CITIZENS OR PERMANENT RESIDENTS ONLY",
    "U.S. citizens or permanent residents are\npreferred.",
])
def test_more_text_that_is_no_us_citizenship_bar_is_not_asked_about(text):
    assert requirements_engine.citizenship_snippets(text) == []


@pytest.mark.parametrize("text", [
    "U.S. nationals only.",
    "Must be a United States person under ITAR.",
    "US-citizens only",
    "Must be a citizen of the USA.",
    "Must be a permanent resident of the United States.",
    "Must hold US citizenship; Secret clearance preferred.",
])
def test_more_wordings_of_a_citizenship_bar_are_asked_about(text):
    assert len(requirements_engine.citizenship_snippets(text)) == 1


# ---- #576: unrelated senses are not retrieved; code decides plain wordings ----


@pytest.mark.parametrize("text", [
    "You will report to the executive sponsor of the platform program.",
    "Act as an executive sponsor on strategic pursuits. You will own the deal.",
    "Plan events with our sponsors and run sponsored content.",
    "Lead meetings with 401(k) plan sponsors and advisors.",
    "Please note that any offer may be conditioned on your authorization to receive technology "
    "under U.S. export laws without sponsorship for an export license.",
])
def test_a_sponsor_sentence_with_no_visa_wording_near_it_is_never_asked_about(text):
    assert requirements_engine.sponsorship_snippets(text) == []
    # Neither a model's `refuses` nor the phrase floor can cut on it.
    assert _requirements_labels(["refuses"], text)["disqualified"] is False
    assert _requirements_labels(None, text)["disqualified"] is False
    out = requirements_engine.evaluate_requirements(dict(POSTING, description=text), candidate=_NEEDS_VISA)
    assert out["disqualified"] is False


@pytest.mark.parametrize("text", [
    "The role is in Mexico City.\nV isa sponsorship is NOT provided for this position .",
    "Sponsorship is available for this position.",
    "We offer relocation and help with work permits. Sponsorship is not among them.",
    "Benefits\nH-1B transfers welcome\nSponsorship is reviewed case by case",
])
def test_visa_wording_in_the_window_or_a_plain_offer_is_retrieved(text):
    assert len(requirements_engine.sponsorship_snippets(text)) == 1


def test_a_line_break_ends_a_sponsorship_sentence():
    jd = ("Benefits include equity and a yearly bonus.\nPlease note that visa sponsorship is not "
          "available for this position.\nWe are hiring.")
    evidence = requirements_engine.split_evidence(jd)
    assert len(evidence["refused"]) == 1 and evidence["asked"] == []
    assert evidence["refused"][0] == jd.replace("\n", " ")


@pytest.mark.parametrize("refusal", [
    "Visa sponsorship is not available for this position.",
    "This role is not eligible for visa sponsorship.",
    "We are unable to provide visa sponsorship for this role.",
    "We do not sponsor visas for this position.",
    "We won't sponsor visas for this role.",
    "We are not currently able to sponsor visas.",
    "No visa sponsorship is available for this role.",
    "We do not sponsor visas.",
    "We are unable to sponsor visas for this role.",
    "Applicants must be authorized to work in the U.S. without sponsorship now or in the future.",
    "Must be legally authorized to work in the United States without the need for employer "
    "sponsorship now or in the future.",
    "- Unfortunately, visa sponsorship is not available for this role.",
])
def test_a_plain_refusal_is_decided_by_code(refusal):
    jd = _sponsor_jd(refusal)
    evidence = requirements_engine.split_evidence(jd)
    assert len(evidence["refused"]) == 1 and evidence["asked"] == []
    out = requirements_engine.evaluate_requirements(
        dict(POSTING, description=jd), candidate=_NEEDS_VISA)
    assert out["disqualification_reason"] == \
        "authorization: no visa sponsorship offered (matched by phrase)"
    # A model's label on another question cannot undo it.
    assert _requirements_labels(["neither"], jd)["disqualified"] is True


@pytest.mark.parametrize("text", [
    # docs/STAGES.md 5.2: "without sponsorship" inside an invitation to apply.
    "If you are eligible to work without sponsorship, we encourage you to apply.",
    "Or are eligible to work without visa sponsorship, we encourage you to apply.",
    "Candidates who do not require visa sponsorship are encouraged to apply.",
    "Candidates who will not now or in the future need visa sponsorship are welcome.",
    "Applicants must be able to work without visa sponsorship, or we will help you obtain it.",
    "We prefer candidates who will not need visa sponsorship.",
    "Visa sponsorship may not be available for this role.",
    "We cannot sponsor visas for candidates from certain countries.",
    "We are unable to sponsor visas for nationals of some countries.",
    "Benefits include, but are not limited to, visa sponsorship.",
    "Not only do we sponsor visas, we also cover relocation.",
    "We do not sponsor H-1B visas, but we can sponsor TN visas.",
    "We do not discriminate based on immigration or sponsorship status.",
    "Whether or not you need visa sponsorship, apply.",
    "We do not provide immigration sponsorship? Ask us.",
    "We cannot sponsor UK visas for this role in London.",
    "Is visa sponsorship not available? It is available.",
    # #576 review: a hedge, another verb, a fee, a named visa type, a group, a contrast.
    "We can't guarantee visa sponsorship.",
    "We cannot always sponsor visas.",
    "We do not typically sponsor visas.",
    "We never hesitate to sponsor visas for great candidates.",
    "We cannot wait to sponsor your work visa.",
    "Never let visa sponsorship hold you back from applying.",
    "We never charge fees for visa sponsorship or immigration processing.",
    "We do not charge candidates for visa sponsorship.",
    "No cost visa sponsorship for all hires.",
    "We do not sponsor TN visas.",
    "We do not sponsor STEM OPT extensions.",
    "Sponsorship is not available for OPT extensions.",
    "This position does not qualify for visa sponsorship under the E-3 program.",
    "We don't provide visa sponsorship for relocation from abroad.",
    "We do not sponsor new H-1B visas; H-1B transfers are supported.",
    "We do not currently sponsor H-1B visas for new hires, though we do support transfers.",
    "Candidates must be authorized to work in the US without sponsorship, or be eligible for "
    "transfer of an H-1B.",
    "Visa sponsorship isn't available for remote contractors, and employees get visa sponsorship.",
    "At this time, we are not able to offer new non-immigrant visa sponsorship or OPT hiring.",
    "Relocation assistance or visa sponsorship will not be provided for this role.",
    "Please note we are unable to provide relocation or visa sponsorship for this position.",
    "We do not sponsor visas for interns.",
    # #576 re-review: code decides a whole sentence of a template, never a match inside one.
    "Contractors are not eligible for visa sponsorship.",
    "Interns are not eligible for visa sponsorship.",
    "Part-time employees are not eligible for visa sponsorship.",
    "Visa sponsorship is not available to interns.",
    "Visa sponsorship is not available at the junior level.",
    "Visa sponsorship is not available in the first six months.",
    "No visa sponsorship at the associate level.",
    "We do not sponsor visas during the probation period.",
    "We do not sponsor visas in year one.",
    "We do not sponsor spouses' visas.",
    "We do not support visa sponsorship requests from current employees.",
    "Interns: we do not sponsor visas.",
    "Interns - we do not sponsor visas.",
    "Interns\n- We do not sponsor visas.",
    "No visa sponsorship required.",
    "No visa sponsorship needed.",
    "No visa sponsorship is required for this position.",
    "No immigration sponsorship needed to apply - we hire through an employer of record.",
    "We do not sponsor visas. Exceptions are made for PhD hires.",
    "We do not sponsor visas.\nThat said, exceptional candidates can be considered.",
    # Plain refusals outside the templates: the model's, at the price of recall.
    "Immigration sponsorship is unavailable for this role.",
    "Authorization to work in the United States without current or future visa sponsorship.",
    # #576 third review: a group named like a company is no company.
    "Our Federal Team does not sponsor visas.",
    "The Intern Program does not sponsor visas.",
    "Internship Program will not sponsor visas.",
    "Contract Roles will not sponsor visas.",
    "Part-Time Roles won't sponsor visas.",
    "New Grads won't sponsor visas",
    "Our London Office does not sponsor visas.",
    "Our Toronto Office will not sponsor work visas.",
    "Acme Canada does not sponsor visas.",
    "The UK Team will not sponsor visas.",
])
def test_a_refusal_with_a_condition_or_an_invitation_is_left_to_the_model(text):
    evidence = requirements_engine.split_evidence(_sponsor_jd(text))
    assert evidence["refused"] == [] and len(evidence["asked"]) == 1
    assert _requirements_labels(["neither"], _sponsor_jd(text))["disqualified"] is False


@pytest.mark.parametrize("bar", [
    "US citizens only.",
    "Must be a U.S. citizen.",
    "Must be a U.S. citizen or permanent resident.",
    "This position requires U.S. citizenship.",
    "U.S. citizenship is required for this role.",
    "US citizenship is required, due to program requirements.",
    "Must be a US Citizen or Green Card holder",
    "Must be a U.S. Person as defined by ITAR.",
    "Must be a U.S. citizen and able to obtain and hold a TS/SCI security clearance.",
    "- U.S. Citizenship required.",
])
def test_a_citizenship_bar_in_a_closed_wording_is_decided_by_code(bar):
    jd = f"Requirements\n{bar}\nPython"
    evidence = requirements_engine.split_evidence(jd)
    assert evidence["citizens_only"] is True and evidence["citizenship"] == []
    out = requirements_engine.evaluate_requirements(
        dict(POSTING, description=jd), candidate=_NEEDS_VISA)
    assert out["disqualification_reason"] == (
        "authorization: open to U.S. citizens or permanent residents only (matched by phrase)")
    # The model is not asked, so its answer cannot undo it.
    assert _citizenship(jd, False)["disqualified"] is True
    # Nor does it touch a person who needs no sponsorship.
    assert _citizenship(jd, None, candidate={"work_authorization": "permanent resident"})[
        "disqualified"] is False


@pytest.mark.parametrize("text", [
    "Must be a U.S. citizen or authorized to work in the U.S.",
    "Must be a U.S. citizen or permanent resident, or hold a valid work visa.",
    "Must be a U.S. citizen if working on the federal team.",
    "Must be a U.S. citizen, national, or resident under 8 U.S.C. 1101.",
    "Must be a U.S. person (citizen, permanent resident, or other status as required).",
    "U.S. Citizenship and Immigration Services casework experience",
    "U.S. citizens and their families are the users we serve",
    "US citizens and green card holders are encouraged to apply",
    "U.S. person defined as a U.S. citizen or lawful permanent resident",
    "Work authorization: U.S. citizenship and residency on U.S. soil required",
    "Positions that require a clearance must be filled by US citizens.",
    # #576 review
    "Requires knowledge of U.S. citizenship law.",
    "Requires 2 years U.S. citizen services experience.",
    "This role is open to U.S. persons and foreign nationals with an export license.",
    "Must be a U.S. citizen (for the cleared track only)",
    "Because this role supports our Public Sector customer base, the candidate must be a US citizen.",
    "U.S. Citizenship (required for clearance eligibility).",
    # #576 re-review
    "Must be a U.S. citizen for the government contract team",
    "For cleared work, must be a U.S. citizen",
    "Must be a U.S. citizen or a national of a NATO country",
    "Requires a U.S. citizen escort on site",
    "Requires a U.S. citizen point of contact",
    # Bars outside the templates: the model's, at the price of recall.
    "Due to ITAR, applicants must be U.S. persons.",
    "This position is restricted to US citizens or lawful permanent residents.",
    "This role requires U.S. citizenship and an active clearance.",
    "Be a US Citizen",
    "U.S. citizenship and the ability to obtain and maintain a U.S. security clearance.",
    "US citizenship with active Top Secret clearance",
    "U.S. citizenship is required, as only U.S. citizens are eligible for a security clearance.",
])
def test_a_citizenship_sentence_code_cannot_settle_is_left_to_the_model(text):
    evidence = requirements_engine.split_evidence(f"Requirements\n{text}\nPython")
    assert evidence["citizens_only"] is False
    assert _citizenship(f"Requirements\n{text}\nPython", False)["disqualified"] is False


def test_a_status_line_is_read_with_the_line_after_it():
    jd = "Requirements\nU.S. citizenship\nThis is not required for interns"
    assert requirements_engine.split_evidence(jd)["citizens_only"] is False


@pytest.mark.parametrize("text, offers", [
    ("Visa sponsorship: we may but are not obligated to sponsor employees for work visas.", True),
    ("We may sponsor visas for exceptional candidates.", True),
    ("We may not sponsor visas for this role.", False),
    ("Candidates who may need visa sponsorship should say so.", False),
])
def test_a_sponsorship_that_may_be_given_overrules_a_refuses_label(text, offers):
    # The local model labelled the first `refuses` on a profile with sponsorship alone (#576).
    assert requirements_engine._offers_sponsorship(text.lower()) is offers
    if offers:
        assert _requirements_labels(["refuses"], _sponsor_jd(text))["disqualified"] is False


@pytest.mark.parametrize("jd", [
    "Benefits\nExcept for the following roles:\n- we cannot sponsor visas\nApply",
    "Visa sponsorship:\n- We do not sponsor visas.\nApply",
    "For our hardware roles:\nWe do not sponsor visas.",
    "Interns\n- We do not sponsor visas.\nApply",
    "Hardware team\nWe do not sponsor visas.",
    "We do not sponsor visas.\nHowever, we consider exceptional PhD hires.",
])
def test_a_refusal_a_line_above_may_narrow_is_left_to_the_model(jd):
    evidence = requirements_engine.split_evidence(jd)
    assert evidence["refused"] == [] and evidence["asked"]


@pytest.mark.parametrize("jd", [
    "Some positions:\n- Must be a U.S. citizen\nPython",
    "Except for the following roles:\n- US citizens only\nPython",
    "Benefits:\nUS Citizen\nPython",
    # #576 third review: a status on a line alone may be one of a list of accepted statuses.
    "We hire people with a range of statuses\n- US Citizen\n- Green card holder\n- H-1B visa holder",
    "U.S. Citizenship\nCandidates on H-1B, OPT, or green cards can apply.",
    "U.S. Citizenship\nOur team helps families through the naturalization process.",
    "Nice to have but not needed for the role, as listed below by our recruiting team\n- US Citizen",
    "Requirements\nUS Citizen\nPython",
    # #576 fourth review
    "Requirements\nMust be a U.S. citizen.\nWe also accept H-1B holders.",
    "Requirements\nMust be a U.S. citizen.\nGreen card holders also qualify.",
    "Requirements\nMust be a US Citizen or Green Card holder\nTN and H-1B holders also qualify.",
    "Requirements\nMust be a U.S. person\nForeign nationals can be hired with an export license.",
    "Cleared roles have these extra requirements. Must be a U.S. citizen.",
    "Government contract team\nMust be a U.S. citizen.\nPython",
    "Requirements\nMust be a U.S. citizen.\nExceptions are made for some roles.",
])
def test_a_citizenship_bar_a_line_above_may_narrow_is_left_to_the_model(jd):
    evidence = requirements_engine.split_evidence(jd)
    assert evidence["citizens_only"] is False and evidence["citizenship"]


def test_a_requirements_heading_does_not_narrow_a_bar():
    for jd in ("Requirements:\n- Must be a U.S. citizen",
               "Minimum Qualifications:\nU.S. citizenship is required.",
               "Requirements:\nWe do not sponsor visas for this position."):
        evidence = requirements_engine.split_evidence(jd)
        assert evidence["citizens_only"] or evidence["refused"], jd


def test_an_offer_code_finds_keeps_beside_a_refusal_code_decided_whatever_the_label():
    # Two roles in one posting: code refuses one sentence, the other offers; the model's
    # `neither` on the offer must not let the refusal cut (#576 review).
    jd = ("About the role.\nWe do not sponsor visas for this position.\nWe ship weekly.\n"
          "We hire in teams.\nVisa sponsorship is available for our research roles.\nApply now.")
    evidence = requirements_engine.split_evidence(jd)
    assert len(evidence["refused"]) == 1 and len(evidence["asked"]) == 1
    assert _requirements_labels(["neither"], jd)["disqualified"] is False


@pytest.mark.parametrize("text", ["No visa sponsorship required.", "No visa sponsorship needed."])
def test_no_sponsorship_required_or_needed_goes_to_the_model(text):
    # It says the applicant needs none, or that none is offered: the model reads which (#576).
    evidence = requirements_engine.split_evidence(_sponsor_jd(text))
    assert evidence["refused"] == [] and len(evidence["asked"]) == 1
    assert _requirements_labels(["neither"], _sponsor_jd(text))["disqualified"] is False


# #576 fourth review: a neighbour that opens a path or scopes the refusal.
@pytest.mark.parametrize("text", [
    "We do not sponsor visas. H-1B transfers are welcome.",
    "We do not sponsor visas. TN visa holders may apply.",
    "We do not sponsor visas. Candidates on OPT are welcome.",
    "Legally authorized to work in the United States without company sponsorship.\n"
    "We also sponsor H-1B transfers.",
    "We are unable to sponsor visas.\nFor PhD candidates, we can.",
    "This applies to contractors. We do not sponsor visas.",
    "This applies to our internship program. We do not sponsor visas.",
    "We do not sponsor visas. This applies to the Canadian entity.",
])
def test_a_refusal_beside_a_sentence_that_may_add_to_it_is_left_to_the_model(text):
    evidence = requirements_engine.split_evidence(_sponsor_jd(text))
    assert evidence["refused"] == [] and evidence["asked"]
    labels = ["neither"] * len(evidence["asked"])
    assert _requirements_labels(labels, _sponsor_jd(text))["disqualified"] is False
