"""The requirements stage: extraction seam, code-decided verdicts, sponsorship
retrieval, location. No real network (injected http)."""
from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import Mock
import pytest
import requests
from ats_worker.requirements import engine as requirements_engine
from ats_worker.requirements import prompts as requirements_prompts
from ats_worker import profile, requirements
from ats_worker.requirements.errors import ModelResponseError


class FakeResponse:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        pass

    def json(self):
        return self._payload


class FakeHttp:
    """Records each POST and returns canned Ollama envelopes, in order.

    evaluate_requirements makes at most ONE Ollama call per posting: the requirements call (only
    when a candidate is configured). Pass one
    response (reused for every call) or several if a test drives more than
    one call.
    """

    def __init__(self, *responses):
        self._responses = list(responses)
        self.calls = []

    def post(self, url, **kwargs):
        self.calls.append((url, kwargs))
        idx = min(len(self.calls) - 1, len(self._responses) - 1)
        return FakeResponse({"response": self._responses[idx]})


def _ollama(http, **kw):
    """Build the Ollama extract for tests that assert on the HTTP request shape."""
    kw.setdefault("ollama_host", "h")
    kw.setdefault("model", "m")
    return requirements.make_ollama_extract(http=http, **kw)


POSTING = {
    "job_title": "Senior Python Engineer",
    "company_name": "Acme",
    "description": "We need Python, Django, and AWS experience.",
}


# A posting whose JD ACTUALLY states a clearance bar. `_check_clearance` needs one:
# a bare `requires_clearance: true` over a JD with no clearance word is the 2026-07-27
# defect (20 of 24 live discards), and the floor now keeps such a posting. The wording
# is the real Microsoft `CTJ - Poly` shape the 4 true positives all carried.
CLEARED_POSTING = {
    **POSTING,
    "description": ("We need Python, Django, and AWS experience. Other Requirements: "
                    "Security Clearance Requirements: an active TS/SCI clearance."),
}


RESUME = "Experienced Python and Django developer."


def test_evaluate_requirements_disqualifies_on_a_clearance_requirement():
    http = FakeHttp(json.dumps({"requirements": {"clearance": {"requires_clearance": True}}}))
    out = requirements_engine.evaluate_requirements(CLEARED_POSTING, extract=_ollama(http),
                               candidate={"security_clearance": "none"})
    assert out["disqualified"] is True
    assert "requirements" in out
    assert out["disqualification_reason"] == "clearance: requires security clearance"


def test_requirements_parse_failure_falls_back_to_scored_not_checked():
    # A garbled requirements response must NOT discard the posting: the design errs toward
    # keep on garbled extraction — not disqualified, and the requirements verdict is empty.
    http = FakeHttp("this is not json {{{")
    out = requirements_engine.evaluate_requirements(
        POSTING, extract=_ollama(http),
        candidate={"highest_degree": "Master's"},
    )
    assert out["disqualified"] is False
    assert out["disqualification_reason"] == ""
    assert out["requirements"] == {}
    assert len(http.calls) == 1                    # the (failed) requirements call


def test_evaluate_requirements_uses_injected_extract():
    # The requirements stage's only backend-specific step is "give me JSON from this prompt".
    seen = {}

    def extract(prompt, schema):
        seen["prompt"] = prompt
        return {"requirements": {"clearance": {"requires_clearance": True}}}

    out = requirements_engine.evaluate_requirements(CLEARED_POSTING, extract=extract,
                               candidate={"security_clearance": "none"})
    assert out["disqualified"] is True
    assert out["disqualification_reason"] == "clearance: requires security clearance"
    assert "=== JOB:" in seen["prompt"]


def test_evaluate_requirements_without_extract_runs_deterministic_gates_only():
    # The provider `none`: no LLM call, but the intern/location gates still fire.
    posting = dict(POSTING, job_title="Software Engineering Intern")
    out = requirements_engine.evaluate_requirements(posting, extract=None,
                               candidate={"exclude_internships": True,
                                          "security_clearance": "none"})
    assert out["disqualified"] is True
    assert "internship" in out["disqualification_reason"]


def test_extract_failure_errs_toward_keep():
    # A broken provider must NEVER discard the queue.
    def extract(prompt, schema):
        raise ModelResponseError("provider down")

    out = requirements_engine.evaluate_requirements(POSTING, extract=extract,
                               candidate={"highest_degree": "Master's"})
    assert out["disqualified"] is False
    assert out["requirements"] == {}


def test_extract_failure_is_flagged_provider_error():
    # Keeping the posting is right for ONE flaky call; it is wrong to then treat it
    # as though it had been checked. The verdict carries the fact, so
    # the caller can tell "checked and clean" from "never actually checked".
    def extract(prompt, schema):
        raise ModelResponseError("provider down")

    out = requirements_engine.evaluate_requirements(POSTING, extract=extract,
                               candidate={"highest_degree": "Master's"})
    assert out["provider_error"] is True


def test_working_extract_sets_no_provider_error():
    out = requirements_engine.evaluate_requirements(POSTING, extract=lambda p, s: {"requirements": {}},
                               candidate={"highest_degree": "Master's"})
    assert "provider_error" not in out


@pytest.mark.parametrize("blind", [
    {"nonsense": 1},                    # valid JSON, no verdict anywhere
    {"requirements": "pass"},                 # `requirements` present but not an object
    {"requirements": None},                   # the schema-legal way to say nothing
    ["requirements"],                         # not even a dict
    "requirements",
])
def test_a_blind_response_is_a_provider_error_not_a_verdict(blind):
    # A backend that answers with no usable verdict looks HEALTHY: degree and clearance
    # suppress themselves on absent data, so the sponsorship phrase floor is the only
    # surviving check and it discards on a substring the model never condemned — while
    # the breaker records a success, so the degraded mode never trips it and walks the
    # whole backlog. Realistic trigger is a wrong model tag or a non-instruct model.
    jd = ("If you are eligible to work without sponsorship, we encourage you to apply. "
          "We build low-latency trading systems.")
    out = requirements_engine.evaluate_requirements({**POSTING, "description": jd},
                               extract=lambda p, s: blind,
                               candidate={"work_authorization": "needs visa sponsorship"})
    assert out["provider_error"] is True
    assert out["disqualified"] is False
    assert "authorization" not in out["requirements"]


def test_the_flat_shape_is_a_verdict_and_is_honoured():
    # OBSERVED, not hypothetical: `make eval-requirements` hit this on a live qwen3.5:4b run
    # (2026-07-29), roughly 1 call in 100 -- the model drops the `requirements` wrapper and
    # returns the requirement keys at the top level, carrying a COMPLETE and correct
    # verdict. Reading it as silence threw that verdict away, and once a blind response
    # became a provider_error it aborted the eval outright on the first occurrence.
    # A SOLE PhD bar, because `degree_levels` takes min(rank): the response actually seen
    # was `["phd", "master's"]`, which correctly does NOT bar a Master's candidate.
    flat = {"degree": {"degree_levels": ["phd"], "degree_required": True},
            "clearance": {"requires_clearance": False}}
    out = requirements_engine.evaluate_requirements(POSTING, extract=lambda p, s: flat,
                               candidate={"highest_degree": "Master's",
                                          "security_clearance": "none"})
    assert "provider_error" not in out
    # The verdict is USED, not merely tolerated: a PhD bar disqualifies a Master's.
    assert out["disqualified"] is True
    assert out["requirements"]["degree"]["pass"] is False
    assert out["requirements"]["clearance"]["pass"] is True


def test_the_observed_flat_response_is_kept_not_discarded():
    # The exact payload from the 2026-07-29 eval run. `["phd", "master's"]` under min(rank)
    # is a master's bar, so a Master's candidate passes -- and the point is that the row is
    # CHECKED and kept, rather than deferred as a provider error.
    seen = {"degree": {"degree_levels": ["phd", "master's"], "degree_required": True},
            "clearance": {"requires_clearance": False}}
    out = requirements_engine.evaluate_requirements(POSTING, extract=lambda p, s: seen,
                               candidate={"highest_degree": "Master's",
                                          "security_clearance": "none"})
    assert "provider_error" not in out
    assert out["disqualified"] is False
    assert out["requirements"]["degree"]["pass"] is True


def test_the_flat_shape_and_the_schema_shape_agree():
    # One reader for both shapes, so they cannot drift apart.
    inner = {"degree": {"degree_levels": ["phd"], "degree_required": True}}
    candidate = {"highest_degree": "Master's"}
    flat = requirements_engine.evaluate_requirements(POSTING, extract=lambda p, s: inner, candidate=candidate)
    nested = requirements_engine.evaluate_requirements(POSTING, extract=lambda p, s: {"requirements": inner},
                                 candidate=candidate)
    assert flat == nested


def test_an_empty_requirements_object_is_a_verdict_and_keeps_the_floor():
    # The deliberate residual, and the line the narrow scope is drawn on: a well-formed
    # but empty `requirements` dict is a backend that ANSWERED. The floor still runs, so a JD
    # that says so outright is caught with no model data. Widening the blind check to
    # cover this would contradict the four tests that pin the floor.
    jd = "We will not sponsor visas for this position."
    out = requirements_engine.evaluate_requirements({**POSTING, "description": jd},
                               extract=lambda p, s: {"requirements": {}},
                               candidate={"work_authorization": "needs visa sponsorship"})
    assert "provider_error" not in out
    assert out["disqualified"] is True


def test_provider_backend_none_is_not_a_provider_error():
    # The provider `none` has nothing to fail: the deterministic gates run alone
    # and the row is legitimately checked, exactly as documented. It must not be
    # mistaken for an outage.
    out = requirements_engine.evaluate_requirements(POSTING, extract=None,
                               candidate={"highest_degree": "Master's"})
    assert "provider_error" not in out


def test_a_deterministically_disqualified_row_never_reaches_the_provider():
    # The location/intern gates are CODE, cost nothing, and their verdict is terminal —
    # so they run FIRST and the model is never called. A provider outage cannot
    # resurrect a posting they disqualified, because the provider is not consulted.
    # This is also the cost fix: 37% of the live `new` queue died on these gates, and
    # each one first bought a ~1.5s GPU call for nothing (2026-07-31).
    calls = []

    def extract(prompt, schema):
        calls.append(prompt)
        raise ModelResponseError("provider down")

    out = requirements_engine.evaluate_requirements({**POSTING, "location": "Shanghai, China"},
                               extract=extract,
                               candidate={"highest_degree": "Master's",
                                          "locations": ["remote", "USA"]})
    assert calls == []                          # the whole point: no model call
    assert out["disqualified"] is True          # deterministic gate still wins
    assert "provider_error" not in out          # nothing was attempted, nothing failed


def test_a_provider_error_never_disqualifies_on_the_sponsorship_phrase_floor():
    # The "authorization always records a verdict" block runs the closed-list floor when
    # no labels arrived — correct for the provider `none`, WRONG on a dead provider. The
    # floor is a substring scan of the whole description that matches "without
    # sponsorship" inside *"or are eligible to work without sponsorship, we encourage you
    # to apply"* — an invitation. On a working backend the model's labels overrule it; on
    # a dead one nothing does, so an Ollama outage would TERMINALLY discard exactly the
    # postings retrieve-then-classify was built to stop discarding (a disqualification
    # is honoured even on the provider_error path, and stored as `discarded`).
    # The docstring's "a failure errs toward KEEP, never toward discard" and docs/STAGES.md
    # both say so; the code did not.
    def extract(prompt, schema):
        raise ModelResponseError("provider down")

    jd = ("If you are eligible to work without sponsorship, we encourage you to apply. "
          "We build low-latency trading systems.")
    out = requirements_engine.evaluate_requirements({**POSTING, "description": jd}, extract=extract,
                               candidate={"work_authorization": "needs visa sponsorship"})
    assert out["provider_error"] is True
    assert out["disqualified"] is False
    # The key stays ABSENT rather than recording a pass: the row is left `new`, so
    # nothing downstream reads it and the next pass checks it properly.
    assert "authorization" not in out["requirements"]


def test_provider_backend_none_still_records_the_authorization_floor_verdict():
    # The counterpart the fix must not break. With no provider there is no outage — the
    # floor IS the intended whole verdict, and dropping it here would silently retire
    # the only sponsorship signal the provider `none` has.
    jd = "We will not sponsor visas for this position."
    out = requirements_engine.evaluate_requirements({**POSTING, "description": jd}, extract=None,
                               candidate={"work_authorization": "needs visa sponsorship"})
    assert "provider_error" not in out
    assert out["disqualified"] is True
    assert out["requirements"]["authorization"]["pass"] is False


def test_requirements_request_sends_deterministic_options():
    http = FakeHttp(_requirements_resp({}))
    requirements_engine.evaluate_requirements(POSTING, extract=_ollama(http, seed=7, num_ctx=4096),
                         candidate={"highest_degree": "Master's"})
    opts = http.calls[0][1]["json"]["options"]
    assert opts["temperature"] == 0          # deterministic by default
    assert opts["seed"] == 7
    assert opts["num_ctx"] == 4096


def test_structured_candidate_renders_extraction_clauses_in_requirements_call():
    # locations is deliberately omitted: it's a code gate now (location_verdict off
    # posting["location"]), so it renders no extraction clause in the requirements prompt.
    http = FakeHttp(json.dumps({"requirements": {}}))
    # The authorization clause only renders when CODE retrieved something to classify,
    # so the JD has to mention sponsorship for all three clauses to appear.
    posting = dict(POSTING, description="We need Python. We cannot sponsor visas.")
    requirements_engine.evaluate_requirements(
        posting, extract=_ollama(http),
        candidate={
            "highest_degree": "Master's",
            "work_authorization": "needs visa sponsorship",
            "security_clearance": "none",
        },
    )
    prompt = http.calls[0][1]["json"]["prompt"]                # the requirements call
    # each structured requirement asks the model to EXTRACT a job fact — degree asks for
    # the LEVELS the posting names plus a required/preferred bool, never for a "minimum",
    # which is a judgment CODE makes by taking the lowest rank.
    assert "degree_levels" in prompt
    assert "degree_required" in prompt
    assert "sponsorship_labels" in prompt
    assert "requires_clearance" in prompt
    assert '"requirements"' in prompt
    assert RESUME not in prompt                               # no résumé in the requirements call


def test_empty_candidate_fields_render_no_requirements_call():
    # No candidate at all, or a candidate with only blank/empty fields configured —
    # either way there's no checklist to check against, so no Ollama call is made
    # and nothing is disqualified.
    for candidate in (None, {"highest_degree": "", "locations": []}):
        http = FakeHttp()
        out = requirements_engine.evaluate_requirements(POSTING, extract=_ollama(http),
                                   candidate=candidate)
        assert len(http.calls) == 0, candidate
        assert out["disqualified"] is False, candidate


def _requirements_resp(checks):
    return json.dumps({"requirements": checks})


# location: gated in CODE off posting["location"] (pycountry), not the LLM call
def test_foreign_location_disqualifies_from_board_string():
    posting = {**POSTING, "location": "Shanghai, China"}
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(FakeHttp()),
                               candidate={"locations": ["remote", "USA"]})
    assert out["disqualified"] is True
    assert out["disqualification_reason"] == "location: located in China"
    assert out["requirements"]["location"]["pass"] is False


def test_us_state_only_location_kept():
    posting = {**POSTING, "location": "New York, New York"}
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(FakeHttp()),
                               candidate={"locations": ["remote", "USA"]})
    assert out["disqualified"] is False
    assert out["requirements"]["location"]["pass"] is True


def test_an_unresolved_location_keeps_and_leaves_no_location_entry():
    posting = {**POSTING, "location": "London, ON"}
    candidate = {"locations": ["remote", "USA"], "highest_degree": "Master's"}
    http = FakeHttp(_requirements_resp({"degree": {"degree_levels": ["phd"], "degree_required": False}}))
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(http), candidate=candidate)
    assert out == {"requirements": {"degree": {"pass": True, "note": ""}},
                   "disqualified": False, "disqualification_reason": ""}
    # The fetch-time gate reads no entry the same way.
    assert requirements_engine.deterministic_requirements({}, posting, candidate) == {}


def test_locations_only_candidate_makes_no_ollama_call():
    posting = {**POSTING, "location": "Sydney, Australia"}
    http = FakeHttp()
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(http),
                               candidate={"locations": ["remote", "USA"]})
    assert len(http.calls) == 0                               # location needs no LLM
    assert out["disqualified"] is True


def test_missing_board_location_is_kept():
    posting = {**POSTING, "location": None}
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(FakeHttp()),
                               candidate={"locations": ["remote", "USA"]})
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


# degree: the LLM extracts which levels the posting NAMES plus a required/preferred
# bool; CODE takes the lowest rank and compares.
def _degree_requirements(levels, required, cand="Master's"):
    http = FakeHttp(_requirements_resp(
        {"degree": {"degree_levels": levels, "degree_required": required}}))
    return requirements_engine.evaluate_requirements(POSTING, extract=_ollama(http),
                                candidate={"highest_degree": cand})


def test_degree_levels_take_the_lowest_not_the_highest():
    # THE DEFECT, pinned. `make eval-requirements` measured 9 of 38 live degree discards wrong
    # because the model was asked for "the minimum" and returned the highest level it
    # saw. It now lists the levels and CODE takes the lowest, so every one of these
    # keeps a candidate holding a Master's.
    for levels in (["phd", "master's"],                       # "PhD, or Master's degree"
                   ["master's", "phd"],                       # "Ms or PhD" — order-free
                   ["phd", "master's", "bachelor's"],         # Microsoft's ladder
                   ["phd", "none"]):                          # "PhD or equivalent"
        assert _degree_requirements(levels, True)["disqualified"] is False, levels
    # A genuine sole-PhD bar still disqualifies — the fix must not gut the check.
    out = _degree_requirements(["phd"], True)
    assert out["disqualified"] is True
    assert out["disqualification_reason"] == "degree: requires phd"


def test_a_required_degree_up_to_the_candidates_own_passes():
    # The equal level pins `>`, not `>=`.
    for level in ("master's", "bachelor's", "none"):
        out = _degree_requirements([level], True)
        assert out["disqualified"] is False, level
        assert out["requirements"]["degree"]["pass"] is True, level


def test_a_merely_preferred_degree_is_not_a_bar():
    # "PhD strongly preferred" / "DESIRABLE CANDIDATES: Ph.D. candidates" — the posting
    # names a level but does not require it, so there is nothing to disqualify on.
    out = _degree_requirements(["phd"], False)
    assert out["disqualified"] is False
    assert out["requirements"]["degree"]["pass"] is True


def test_unrecognized_degree_levels_are_dropped_not_ranked():
    # `_degree_rank` returns 0 for any unrecognized string, so counting one as a level
    # would silently read as "none required" — a pass badge from a shrug. They are
    # dropped; a list with nothing recognized in it leaves no bar at all.
    assert _degree_requirements(["phd", "unknown"], True)["disqualified"] is True
    assert _degree_requirements(["TBD", "not stated"], True)["disqualified"] is False


def test_blind_degree_levels_leave_a_gap_for_the_fallback():
    # The new shape has two ways to say nothing, and both must record NO verdict so
    # merge_fallback_requirements still sees the gap: a null/garbled `degree_required`, and a
    # `degree_required: true` with no recognized level to compare against.
    cand = {"highest_degree": "Master's"}
    for entry in ({"degree_levels": ["phd"], "degree_required": None},
                  {"degree_levels": None, "degree_required": "yes-ish"},
                  {"degree_levels": [], "degree_required": True},
                  {"degree_levels": ["unclear"], "degree_required": True},
                  {"required_degree": "phd"}):           # a key the prompt does not ask for
        out = requirements_engine._requirements_verdict({"requirements": {"degree": entry}}, cand, "JD")
        assert "degree" not in out["requirements"], entry
    # "no degree required" needs no levels — it is a real answer, not a gap.
    out = requirements_engine._requirements_verdict(
        {"requirements": {"degree": {"degree_levels": [], "degree_required": False}}}, cand, "JD")
    assert out["requirements"]["degree"]["pass"] is True


# authorization: these exercise the NO_SPONSOR_PHRASES floor specifically — the model's
# response carries no "authorization" key, so `_quote_in` sees no quote and the verdict
# falls through to the phrase floor. The quote-grounded PRIMARY path (and the
# no-quote/silent-JD -> kept invariant) has its own "quote-grounded sponsorship" section
# further below.
def test_no_sponsorship_disqualifies_when_jd_says_so():
    posting = {**POSTING, "description": "We will not sponsor visas for this role."}
    http = FakeHttp(_requirements_resp({"authorization": {}}))
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(http),
                               candidate={"work_authorization": "needs visa sponsorship"})
    assert out["disqualified"] is True


def test_citizen_never_fails_authorization():
    http = FakeHttp(_requirements_resp({"authorization": {"no_sponsorship_quote": "We do not sponsor."}}))
    out = requirements_engine.evaluate_requirements(POSTING, extract=_ollama(http),
                               candidate={"work_authorization": "citizen"})
    assert out["disqualified"] is False


def test_authorization_ignores_sponsor_boilerplate():
    # D1 repro: a JD mentioning 'sponsor'/'citizen' only in boilerplate must NOT
    # disqualify. Tower matched "sponsor" in "company-sponsored sports teams" (id=986);
    # WorldQuant matched "citizen" in the EEO line (id=1071). Neither the phrase floor
    # nor a (here-absent) quote should fire on boilerplate mentions.
    for desc in (
        "We field company-sponsored sports teams and a great engineering culture.",
        "EEO: we do not discriminate on citizenship, national origin, disability, or age.",
    ):
        posting = {**POSTING, "description": desc}
        http = FakeHttp(_requirements_resp({"authorization": {}}))
        out = requirements_engine.evaluate_requirements(posting, extract=_ollama(http),
                                   candidate={"work_authorization": "needs visa sponsorship"})
        assert out["disqualified"] is False, desc


def test_authorization_fails_only_on_explicit_no_sponsorship_phrase():
    # D1: an explicit floor phrase disqualifies even with no quote from the model — the
    # floor, not model trust, decides here.
    posting = {**POSTING, "description": "Strong team. This position offers no visa sponsorship."}
    http = FakeHttp(_requirements_resp({"authorization": {}}))
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(http),
                               candidate={"work_authorization": "needs visa sponsorship"})
    assert out["disqualified"] is True


# clearance: LLM extracts requires_clearance, code checks — and CODE also requires the
# JD to actually SAY so (the evidence floor; see the CLEARANCE_TOKENS block below).
def test_clearance_required_disqualifies():
    http = FakeHttp(_requirements_resp({"clearance": {"requires_clearance": True}}))
    out = requirements_engine.evaluate_requirements(CLEARED_POSTING, extract=_ollama(http),
                               candidate={"security_clearance": "none"})
    assert out["disqualified"] is True


def test_clearance_not_required_passes():
    http = FakeHttp(_requirements_resp({"clearance": {"requires_clearance": False}}))
    out = requirements_engine.evaluate_requirements(CLEARED_POSTING, extract=_ollama(http),
                               candidate={"security_clearance": "none"})
    assert out["disqualified"] is False


def test_ungrounded_clearance_claim_keeps_the_posting():
    # THE DEFECT, pinned. Every one of the 20 wrong discards looked exactly like this:
    # "security" all over the JD, `requires_clearance: true`, and not one clearance word.
    posting = dict(POSTING, job_title="Senior Security Researcher",
                   description=("Join our security team. You will work on Azure "
                                "security, application security reviews, and secure "
                                "coding practices across the platform."))
    http = FakeHttp(_requirements_resp({"clearance": {"requires_clearance": True}}))
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(http),
                               candidate={"security_clearance": "none"})
    assert out["disqualified"] is False
    assert out["requirements"]["clearance"]["pass"] is True


def test_clearance_grounded_in_the_title_alone_disqualifies():
    # Evidence is title OR description: the two grounded `degree` discards the same
    # 2026-07-27 query found state their bar in the title and nowhere else, so the
    # clearance floor reads both rather than the description only.
    posting = dict(POSTING, job_title="TS/SCI Cleared Systems Engineer")
    http = FakeHttp(_requirements_resp({"clearance": {"requires_clearance": True}}))
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(http),
                               candidate={"security_clearance": "none"})
    assert out["disqualified"] is True
    assert out["disqualification_reason"] == "clearance: requires security clearance"


@pytest.mark.parametrize("text", [
    "You will join our data science team and ship models.",
    "BS in Computer Science or equivalent experience required.",
    "Our Chief Scientist leads the research group.",
    # The three phrasings above all happen to put a non-`ts` word before "sci". These
    # three do not, and every one of them matched `ts[.\s/-]?sci` before the `\b`:
    # the separator is optional, so the pattern spanned the word gap in "supporTS
    # SCIentific". One live posting (id 4899, "how OpenAI supports scientists and life
    # sciences organizations") was grounding a clearance claim on it.
    "The platform supports scientific computing at scale.",
    "Microsoft and its scientific partners collaborate on this.",
    "You will work with our products scientists every week.",
])
def test_science_words_do_not_ground_a_clearance_claim(text):
    # The `sci` trap: a bare `sci` token would match science/scientist/Science and
    # re-open the exact false-discard direction this floor exists to close. The set
    # spells the abbreviation as `ts/sci`, so these three keep.
    posting = dict(POSTING, description=text)
    http = FakeHttp(_requirements_resp({"clearance": {"requires_clearance": True}}))
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(http),
                               candidate={"security_clearance": "none"})
    assert out["disqualified"] is False


# internships/co-op: decided deterministically from the title via the
# exclude_internships flag (a structured constraint), not by the 4B model.
def test_exclude_internships_disqualifies_intern_title():
    posting = {**POSTING, "job_title": "Software Engineer Intern"}
    http = FakeHttp(_requirements_resp({}))
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(http),
                               candidate={"exclude_internships": True})
    assert out["disqualified"] is True
    assert "internship/co-op role" in out["disqualification_reason"]


def test_exclude_internships_passes_non_intern_title():
    http = FakeHttp(_requirements_resp({}))
    out = requirements_engine.evaluate_requirements(POSTING, extract=_ollama(http),
                               candidate={"exclude_internships": True})
    assert out["disqualified"] is False


def test_intern_title_not_excluded_without_the_flag():
    # No exclude_internships -> an intern title is not auto-disqualified.
    posting = {**POSTING, "job_title": "Software Engineer Intern"}
    http = FakeHttp(_requirements_resp({}))
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(http),
                               candidate={"highest_degree": "Master's"})
    assert out["disqualified"] is False


def test_exclude_internships_only_makes_no_requirements_call():
    # The flag is deterministic (title-only), so a candidate that sets ONLY it does
    # not trigger a requirements Ollama call.
    posting = {**POSTING, "job_title": "Backend Intern"}
    http = FakeHttp()
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(http),
                               candidate={"exclude_internships": True})
    assert len(http.calls) == 0
    assert out["disqualified"] is True


def test_is_internship_whole_word_matching():
    # Real intern/co-op titles match; "internal"/"international" must not.
    assert requirements_engine._is_internship("Software Engineer Intern")
    assert requirements_engine._is_internship("2026 Summer Internship")
    assert requirements_engine._is_internship("Data Science Co-op")
    assert not requirements_engine._is_internship("Internal Tools Engineer")
    assert not requirements_engine._is_internship("International Sales Lead")


def test_skill_gap_and_unknown_keys_do_not_disqualify():
    # An invented key (skills) is ignored; a passing configured gate doesn't fail.
    http = FakeHttp(_requirements_resp({"skills": {"pass": False, "note": "no C++"},
                                  "degree": {"degree_levels": ["bachelor's"], "degree_required": True}}))
    out = requirements_engine.evaluate_requirements(POSTING, extract=_ollama(http),
                               candidate={"highest_degree": "Master's"})
    assert out["disqualified"] is False
    assert "skills" not in out["requirements"]


def test_unconfigured_requirement_is_not_checked():
    # Candidate sets only degree; a stray clearance extraction must be ignored.
    http = FakeHttp(_requirements_resp({"clearance": {"requires_clearance": True},
                                  "degree": {"degree_levels": ["bachelor's"], "degree_required": True}}))
    out = requirements_engine.evaluate_requirements(POSTING, extract=_ollama(http),
                               candidate={"highest_degree": "Master's"})
    assert out["disqualified"] is False
    assert "clearance" not in out["requirements"]


def _raw_http(envelope=None, *, raise_exc=None):
    """An http stub whose POST returns a RAW Ollama envelope (or raises), so the
    requirements call's transport branch is exercised (FakeHttp always wraps in a valid
    {"response": ...} and never raises)."""
    resp = Mock()
    resp.raise_for_status.side_effect = raise_exc
    resp.json.return_value = envelope
    http = Mock()
    http.post.return_value = resp
    return http


def test_requirements_transport_failure_errs_toward_keep():
    # A transport-level failure on the real Ollama-backed extract (e.g. Ollama
    # unreachable) must ALSO err toward keep, same as a parse failure — evaluate_requirements
    # catches ANY extract failure, not just ModelResponseError (see
    # test_extract_failure_errs_toward_keep for the same invariant via a hand-rolled
    # extract). Before the extract seam this propagated instead; now the backend
    # contract is "extract raised", full stop — evaluate_requirements doesn't distinguish
    # transport failures from parse failures, so neither can discard the posting.
    http = _raw_http(raise_exc=requests.HTTPError("ollama 500"))
    out = requirements_engine.evaluate_requirements(POSTING, extract=_ollama(http),
                               candidate={"highest_degree": "Master's"})
    assert out["disqualified"] is False
    assert out["requirements"] == {}


@pytest.mark.parametrize("gate,candidate", [
    ("degree", {"highest_degree": "Master's"}),
    ("authorization", {"work_authorization": "needs visa sponsorship"}),
    ("clearance", {"security_clearance": "none"}),
])
def test_empty_extraction_per_gate_never_disqualifies(gate, candidate):
    # Each gate is CONFIGURED, but the model returns an empty fact for it. The
    # design never discards on absent data, so disqualified must be False.
    http = FakeHttp(_requirements_resp({gate: {}}))
    out = requirements_engine.evaluate_requirements(POSTING, extract=_ollama(http),
                               candidate=candidate)
    assert out["disqualified"] is False, gate


def test_non_dict_gate_entry_is_treated_as_empty():
    # A garbled (non-dict) extraction for a configured gate must not crash or fail.
    http = FakeHttp(_requirements_resp({"degree": "nonsense"}))
    out = requirements_engine.evaluate_requirements(POSTING, extract=_ollama(http),
                               candidate={"highest_degree": "Master's"})
    assert out["disqualified"] is False


def test_candidate_not_needing_sponsorship_passes_even_if_jd_says_no():
    posting = {**POSTING, "description": "We do not offer visa sponsorship."}
    http = FakeHttp(_requirements_resp(
        {"authorization": {"no_sponsorship_quote": "We do not offer visa sponsorship."}}))
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(http),
                               candidate={"work_authorization": "authorized-no-sponsorship"})
    assert out["disqualified"] is False


def test_candidate_holding_clearance_passes_when_role_requires_one():
    # CLEARED_POSTING so the evidence floor is SATISFIED — this pins the holder
    # short-circuit, not the floor keeping an ungrounded row by accident.
    http = FakeHttp(_requirements_resp({"clearance": {"requires_clearance": True}}))
    out = requirements_engine.evaluate_requirements(CLEARED_POSTING, extract=_ollama(http),
                               candidate={"security_clearance": "Secret"})
    assert out["disqualified"] is False


_NEEDS_VISA = {"work_authorization": "needs visa sponsorship"}


def _requirements_labels(labels, description):
    """Check `description` with the model returning `labels`, one per retrieved snippet."""
    http = FakeHttp(json.dumps({"requirements": {"authorization": {"sponsorship_labels": labels}}}))
    posting = dict(POSTING, description=description)
    return requirements_engine.evaluate_requirements(posting, extract=_ollama(http), candidate=_NEEDS_VISA)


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


@pytest.mark.parametrize("labels", [
    [],                       # model said nothing
    ["refuses", "refuses"],   # more labels than snippets
    ["yes"],                  # off-vocabulary
    None,                     # key absent entirely
])
def test_unusable_labels_drop_the_check_rather_than_guessing(labels):
    # A count or vocabulary mismatch means the model answered a different question. The
    # check is dropped and the posting KEPT — the phrasing here is a genuine refusal the
    # closed-list floor does NOT carry, so nothing else can rescue it. That is the
    # intended trade: a miss goes on to triage, a false cut costs the job.
    jd = _sponsor_jd("Sponsorship for this role is unavailable.")
    assert _requirements_labels(labels, jd)["disqualified"] is False, labels


def test_label_case_and_whitespace_are_normalized():
    jd = _sponsor_jd("We will not sponsor visas for this role.")
    assert _requirements_labels(["  Refuses "], jd)["disqualified"] is True


def test_a_miscounted_answer_does_not_fall_through_to_the_floor():
    # Both long-standing IMC false positives (ids 465/490) came from exactly this path:
    # the 4B returned ONE label for three snippets, the check was dropped, the closed
    # list then scanned the WHOLE description, and "without sponsorship" matched inside
    # an invitation to apply. A model that returned labels answered the question — a bad
    # count is not silence, and must not re-enable the ungated gate this design replaces.
    jd = _sponsor_jd("If you are eligible to work without sponsorship, we encourage you "
                     "to apply. We also sponsor conferences.")
    assert len(requirements_engine.sponsorship_snippets(jd)) == 2
    assert "without sponsorship" in jd                    # the floor WOULD match
    assert _requirements_labels(["neither"], jd)["disqualified"] is False   # 1 label, 2 snippets
    assert _requirements_labels(["yes", "yes"], jd)["disqualified"] is False  # off-vocabulary


def test_an_empty_label_array_against_retrieved_snippets_is_a_bad_count_not_silence():
    # `sponsorship_labels` is `["array", "null"]` in REQUIREMENTS_SCHEMA, so `[]` is a legal
    # answer and a plausible 4B one. It was read as silence because `[]` is falsy, which
    # sent it to the closed-list floor — re-opening the exact IMC false positive the
    # design closes, on a JD the floor matches for the wrong reason. `test_unusable_
    # labels_drop_the_check_rather_than_guessing` covers `[]` too but on a JD carrying NO
    # floor phrase, so it passed either way; this one pins the direction that costs a job.
    jd = _sponsor_jd("If you are eligible to work without sponsorship, we encourage you "
                     "to apply. We also sponsor conferences.")
    assert len(requirements_engine.sponsorship_snippets(jd)) == 2       # a question WAS asked...
    assert "without sponsorship" in jd                    # ...and the floor WOULD match
    assert _requirements_labels([], jd)["disqualified"] is False


def test_an_empty_label_array_with_nothing_asked_does_not_block_a_refusal_code_decided():
    # The other side of the same line, and why the guard is `answered AND asked` rather
    # than bare `answered`. With nothing asked there was no question to answer, so `[]` is
    # the correct empty answer, and a refusal code decided (#576) still cuts.
    # Called directly because this check is not re-exported.
    jd = "We will not sponsor visas for this position."
    evidence = requirements_engine.split_evidence(jd)
    assert evidence["asked"] == [] and len(evidence["refused"]) == 1
    assert requirements_engine._check_authorization(
        "needs visa sponsorship", {"sponsorship_labels": []}, evidence) \
        == (False, "no visa sponsorship offered (matched by phrase)")


def test_hallucination_cannot_disqualify_because_the_model_supplies_no_text():
    # THE security property, now structural. The model returns a label over a snippet
    # CODE retrieved; there is no channel for invented text to reach the decision.
    jd = "Great role. We welcome applicants from all backgrounds."
    assert requirements_engine.sponsorship_snippets(jd) == []          # nothing retrieved...
    assert _requirements_labels(["refuses"], jd)["disqualified"] is False   # ...so nothing to act on


def test_the_phrase_floor_runs_only_when_no_labels_arrived():
    # the provider `none` or a garbled response.
    jd = "This employer does not sponsor applicants for work visas."
    assert _requirements_labels(None, jd)["disqualified"] is True


def test_an_authorization_cut_says_whether_the_labels_or_the_phrase_list_made_it():
    """Same check key, so the web and the funnel count both under `authorization` (#425).
    A refusal code decides (#576) is a phrase too, whatever the model says."""
    by_code = "This employer does not sponsor work visas."
    by_model = "Sponsorship of work visas is something this team cannot offer."
    by_floor = "Sponsorship depends on the team, and we will not sponsor work visas."
    for jd, labels, note in ((by_model, ["refuses"], "no visa sponsorship offered"),
                             (by_code, ["neither"], "no visa sponsorship offered (matched by phrase)"),
                             (by_code, None, "no visa sponsorship offered (matched by phrase)"),
                             (by_floor, None, "no visa sponsorship offered (matched by phrase)")):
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


def test_candidate_not_needing_sponsorship_is_never_gated():
    http = FakeHttp(json.dumps(
        {"requirements": {"authorization": {"sponsorship_labels": ["refuses"]}}}))
    posting = dict(POSTING, description="We will not sponsor.")
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(http),
                               candidate={"work_authorization": "citizen"})
    assert out["disqualified"] is False


def test_the_authorization_clause_is_omitted_when_nothing_was_retrieved():
    # No snippets -> no clause -> the model is never asked a question about text that is
    # not there. But the VERDICT is still recorded, so the check is never left without
    # one.
    http = FakeHttp(_requirements_resp({}))
    posting = dict(POSTING, description="A normal JD with no mention of immigration.")
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(http),
                               candidate={**_NEEDS_VISA, "highest_degree": "Master's"})
    prompt = http.calls[0][1]["json"]["prompt"]
    # Assert on the CLAUSE, not the key: the header's worked example names every key.
    assert "- authorization:" not in prompt        # nothing to classify, so nothing asked
    assert "- degree:" in prompt                   # the other clauses are unaffected
    assert out["requirements"]["authorization"]["pass"] is True


def test_authorization_records_a_verdict_even_with_no_llm_call_at_all():
    # Sponsorship is the ONLY configured requirement and the JD never says "sponsor", so
    # the checklist is empty and no call is made. The verdict must still be recorded.
    posting = dict(POSTING, description="A normal JD with no mention of immigration.")
    out = requirements_engine.evaluate_requirements(posting, extract=lambda p, s: pytest.fail("no call"),
                               candidate=_NEEDS_VISA)
    assert out["requirements"]["authorization"]["pass"] is True
    assert out["disqualified"] is False
    # ...and the floor still stands on that no-call path.
    blunt = dict(POSTING, description="This employer does not sponsor work visas.")
    out = requirements_engine.evaluate_requirements(blunt, extract=None, candidate=_NEEDS_VISA)
    assert out["disqualified"] is True
    assert out["disqualification_reason"] == \
        "authorization: no visa sponsorship offered (matched by phrase)"


def test_the_retrieved_snippets_are_numbered_into_the_prompt():
    http = FakeHttp(_requirements_resp({}))
    posting = dict(POSTING, description=_sponsor_jd("Visa sponsorship depends on the team."))
    requirements_engine.evaluate_requirements(posting, extract=_ollama(http), candidate=_NEEDS_VISA)
    prompt = http.calls[0][1]["json"]["prompt"]
    assert "sponsorship_labels" in prompt
    assert "1. About the role. Visa sponsorship depends on the team. Join us." in prompt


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
    out = requirements_engine.evaluate_requirements(posting, extract=None,
                               candidate={"locations": ["USA"],
                                          "exclude_internships": True})
    assert out["disqualified"] is True
    reason = out["disqualification_reason"]
    assert "internship" in reason and "location" in reason
    assert "; " in reason  # joined, not a single failure


def test_a_deterministic_gate_short_circuits_the_model_reason():
    # A row failing BOTH a deterministic gate and a model-derived one now reports only
    # the deterministic reason, because the model was never asked. The outcome for the
    # row is identical (discarded); what is given up is extra detail on a dead row.
    posting = {**POSTING, "location": "Singapore"}
    http = FakeHttp(_requirements_resp(
        {"degree": {"degree_levels": ["phd"], "degree_required": True}}))
    out = requirements_engine.evaluate_requirements(posting, extract=_ollama(http),
                               candidate={"highest_degree": "Master's",
                                          "locations": ["USA"]})
    assert out["disqualified"] is True
    assert out["disqualification_reason"] == "location: located in Singapore"
    assert http.calls == []          # no GPU call bought for an already-dead row


@pytest.mark.parametrize("value", ["true", "yes", "1", "required", "TRUE", 1, True, 2.5])
def test_flag_truthy_tokens(value):
    assert requirements_engine._flag(value) is True


@pytest.mark.parametrize("value", ["no", "false", "maybe", "", None, 0, False, "remote"])
def test_flag_falsy_tokens(value):
    assert requirements_engine._flag(value) is False


@pytest.mark.parametrize("text,rank", [
    ("none", 0), ("no degree", 0), ("", 0),
    ("High School Diploma", 1), ("GED", 1),
    ("Associate", 2), ("Bachelor's or higher", 3),
    ("Master's", 4), ("PhD", 5), ("Doctorate", 5),
])
def test_degree_rank_ladder(text, rank):
    assert requirements_engine._degree_rank(text) == rank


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


def test_truncate_boundary_and_disabled():
    assert requirements_prompts.truncate("abcde", 5) == "abcde"          # exact length: not cut
    assert "truncated" in requirements_prompts.truncate("abcdef", 5)     # one over: cut
    assert requirements_prompts.truncate("abcdef", 0) == "abcdef"        # max_chars<=0: disabled


def test_job_block_carries_the_location_line():
    posting = {**POSTING, "location": "Chicago, IL"}
    assert "Location: Chicago, IL" in requirements_prompts.job_block(posting)
    assert "Location: (not specified)" in requirements_prompts.job_block({**POSTING, "location": None})


def test_the_stage_cuts_a_long_description_at_its_own_limit():
    http = FakeHttp(_requirements_resp({}))
    limit = requirements_prompts.MAX_DESCRIPTION_CHARS
    assert limit == 16384
    for length, cut in ((limit, False), (limit + 1, True)):
        requirements_engine.evaluate_requirements(
            {**POSTING, "description": "y" * length}, extract=_ollama(http),
            candidate={"highest_degree": "Master's"})
        prompt = http.calls[-1][1]["json"]["prompt"]
        assert ("y" * limit in prompt, "truncated to fit context" in prompt) == (True, cut)
    # Ollama's own window is another constant: a change to one moves no other.
    assert http.calls[-1][1]["json"]["options"]["num_ctx"] == 8192


def test_blind_requirements_entry_still_leaves_a_gap_for_the_fallback():
    # Under the strict schema the model MUST emit every key, so a blind check arrives
    # as {"degree_required": None} -- a non-empty dict that says nothing. Gating on the
    # dict's truthiness would mark it "passed" and silently retire the Stage 4 fallback.
    cand = {"highest_degree": "bachelors", "security_clearance": "none"}
    # null, blank AND "unknown" all mean the model said nothing. requirements_stage.txt instructs it
    # to answer "unknown" for an unstated fact, and _check_degree/_degree_rank already
    # treat blank and "unknown" as no-data -- so a gate testing only `is not None` would
    # record them as a genuine PASS and retire the fallback through a different empty
    # value than the one it was written for.
    # The no-data spellings are OPEN-ENDED, which is why the check enumerates the
    # recognized DEGREE values instead. `_degree_rank` returns 0 for every string below,
    # so a gate that accepted them as data would materialize a pass from a shrug.
    blanks = [{"degree_levels": None, "degree_required": None}] + [
        {"degree_levels": [spelling], "degree_required": True}
        for spelling in ("", "   ", "unknown", "not specified", "N/A", "N.A.", "not stated",
                         "not mentioned", "unclear", "TBD", "varies", "?")]
    for blank in blanks:
        data = {"requirements": {"degree": blank, "clearance": {"requires_clearance": None}}}
        out = requirements_engine._requirements_verdict(data, cand, "JD text")
        assert "degree" not in out["requirements"], f"blind degree materialized for {blank!r}"
        assert "clearance" not in out["requirements"]
        assert out["disqualified"] is False

    # A real answer still materializes -- including `False`, which is a fact, not a gap.
    out = requirements_engine._requirements_verdict(
        {"requirements": {"degree": {"degree_levels": ["phd"], "degree_required": True},
                    "clearance": {"requires_clearance": False}}}, cand, "JD text")
    assert out["requirements"]["clearance"]["pass"] is True
    assert out["requirements"]["degree"]["pass"] is False   # bachelors < phd
    assert out["disqualified"] is True


def test_authorization_still_ruled_when_the_model_returns_no_entry():
    # The carve-out: unlike degree/clearance, authorization has an independent signal
    # (NO_SPONSOR_PHRASES over the JD), so it produces a real verdict with no model
    # data and must keep writing its key.
    posting = dict(POSTING, description="We do not sponsor work visas.")
    out = requirements_engine.evaluate_requirements(posting, extract=lambda p, s: {"requirements": {}},
                               candidate={"work_authorization": "needs visa sponsorship"})
    assert out["requirements"]["authorization"]["pass"] is False
    assert out["disqualified"] is True


def _strict_mode_violations(node, path="$"):
    """Every object in a schema sent to OpenAI-style structured output must list EVERY key
    of `properties` in `required` and set additionalProperties:false, or the API rejects
    the whole request with a 400 before the model runs. Yields the offenders."""
    if isinstance(node, list):
        for i, item in enumerate(node):
            yield from _strict_mode_violations(item, f"{path}[{i}]")
        return
    if not isinstance(node, dict):
        return
    props = node.get("properties")
    if isinstance(props, dict):
        missing = set(props) - set(node.get("required") or [])
        if missing:
            yield f"{path}: properties {sorted(missing)} not in required"
        if node.get("additionalProperties") is not False:
            yield f"{path}: object without additionalProperties: false"
    for key, value in node.items():
        yield from _strict_mode_violations(value, f"{path}.{key}")


def test_requirements_schema_is_strict_mode_valid():
    # REQUIREMENTS_SCHEMA reaches `codex exec --output-schema` and the api backend's
    # strict json_schema; a missing `required` key 400s every call on those backends.
    for name in ("REQUIREMENTS_SCHEMA", "REQUIREMENTS_SCHEMA_WITH_SALARY"):
        bad = list(_strict_mode_violations(getattr(requirements_prompts, name), name))
        assert not bad, "strict-mode violations:\n" + "\n".join(bad)


# --- the minimum salary (#491) --------------------------------------------------

PAY = {"minimum": 80000, "maximum": 95000, "period": "year", "currency": "USD", "pay": "base"}
PAY_TEXT = "We need Python. Base salary: $80,000 - $95,000 per year."


def _salary(text=PAY_TEXT, **answer):
    return requirements_engine.evaluate_requirements(
        {**POSTING, "description": text}, candidate={"min_base_salary": 100000},
        extract=lambda _p, _s: {"requirements": {"salary": {**PAY, **answer}}})


def test_a_stated_range_below_the_minimum_cuts_with_both_numbers_in_the_note():
    out = _salary()
    note = "stated maximum USD 95,000 is below 100,000"
    assert out == {"requirements": {"salary": {"pass": False, "note": note}},
                   "disqualified": True, "disqualification_reason": f"salary: {note}"}


@pytest.mark.parametrize("text,low,top", [
    ("Salary: $90,000 - $120,000", 90000, 120000),       # across
    ("Salary: $150,000 - $200,000", 150000, 200000),     # above
    ("Salary: $80,000 - $100,000", 80000, 100000),       # a maximum equal to the minimum
    ("Salary: $80-100K", 80000, 100000.0),
])
def test_a_stated_range_that_reaches_the_minimum_passes(text, low, top):
    out = _salary(text, minimum=low, maximum=top)
    assert out["requirements"]["salary"] == {"pass": True, "note": ""}
    assert out["disqualified"] is False


@pytest.mark.parametrize("text", ["$80,000.00 to $95,000.00", "80k-95k", "$80 - 95K a year", "USD 80000 - 95000"])
def test_the_written_forms_of_a_figure_count_as_stated(text):
    assert _salary(text)["disqualified"] is True


@pytest.mark.parametrize("why,text,answer", [
    ("no salary", "We need Python.", dict(minimum=None, maximum=None, period="unknown", currency="unknown", pay="unknown")),
    ("hourly", "Pay: $38 - $45 per hour", dict(minimum=38, maximum=45, period="hour")),
    ("hourly, read as a year", "Pay: $38 - $45 per hour", dict(minimum=38, maximum=45)),
    ("monthly, read as a year", "Pay: $7,000 - $8,000 monthly", dict(minimum=7000, maximum=8000)),
    ("total compensation", PAY_TEXT, dict(pay="total")),
    ("maybe total compensation", PAY_TEXT, dict(pay="unknown")),
    ("another currency", "Salary: CAD 80,000 - 95,000", dict(currency="CAD")),
    ("currency not stated", PAY_TEXT, dict(currency="unknown")),
    ("period not stated", PAY_TEXT, dict(period="unknown")),
    ("only a bottom", "From $95,000", dict(minimum=95000, maximum=None)),
    ("only a top", "Up to $95,000", dict(minimum=None)),
    ("one figure twice", "Salary: $95,000", dict(minimum=95000)),
    ("ends swapped", PAY_TEXT, dict(minimum=95000, maximum=80000)),
    ("a figure the posting does not state", "Pay: $38 - $45 per hour", {}),
    ("an off-shape figure", PAY_TEXT, dict(maximum="95,000")),
    ("a bool for a figure", PAY_TEXT, dict(maximum=True)),
    ("no number", PAY_TEXT, dict(maximum=float("nan"))),
    ("an endless number", PAY_TEXT, dict(maximum=float("inf"))),
])
def test_what_is_no_annual_base_range_in_usd_keeps_and_leaves_no_salary_entry(why, text, answer):
    out = _salary(text, **answer)
    assert out["disqualified"] is False and "salary" not in out["requirements"], why


@pytest.mark.parametrize("answer", [{}, {"salary": None}, {"salary": "95,000"}, {"salary": {}}])
def test_a_missing_salary_answer_keeps(answer):
    out = requirements_engine.evaluate_requirements(
        {**POSTING, "description": PAY_TEXT}, candidate={"min_base_salary": 100000},
        extract=lambda _p, _s: {"requirements": answer})
    assert out == {"requirements": {}, "disqualified": False, "disqualification_reason": ""}


def test_pay_is_asked_about_only_with_a_minimum_and_in_the_call_the_posting_already_gets():
    calls = []

    def extract(prompt, schema):
        calls.append((prompt, schema["properties"]["requirements"]))
        return {"requirements": {"salary": PAY}}

    posting = {**POSTING, "description": "We need Python."}
    for candidate in ({"security_clearance": "none"}, {"security_clearance": "none", "min_base_salary": None}):
        out = requirements_engine.evaluate_requirements(posting, extract=extract, candidate=candidate)
        prompt, facts = calls.pop()
        assert calls == [] and "salary" not in prompt.lower()
        assert "salary" not in facts["properties"] and "salary" not in facts["required"]
        assert "salary" not in out["requirements"]   # an answer nobody asked for is ignored

    both = {"security_clearance": "none", "min_base_salary": 100000}
    requirements_engine.evaluate_requirements(posting, extract=extract, candidate=both)
    [(prompt, facts)] = calls
    assert "- clearance:" in prompt and "- salary:" in prompt and "100000" not in prompt
    example = next(line for line in prompt.splitlines() if line.startswith('{"requirements"'))
    assert set(json.loads(example)["requirements"]) == set(facts["properties"]) == set(facts["required"])


def test_a_minimum_alone_needs_the_provider_unless_code_cut_the_posting():
    need = requirements_engine.requirements_need_provider
    assert need(POSTING, extract=print, candidate={"min_base_salary": 100000}) is True
    assert need({**POSTING, "job_title": "Intern"}, extract=print,
                candidate={"min_base_salary": 100000, "exclude_internships": True}) is False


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
    http = FakeHttp()
    out = requirements_engine.evaluate_requirements({**POSTING, "job_title": "Engineer (Contract)"},
                                       extract=_ollama(http), candidate={"exclude_contract": True})
    assert len(http.calls) == 0
    assert out["disqualified"] is True
    assert "contract/part-time/temporary role" in out["disqualification_reason"]


def test_contract_title_kept_without_the_flag():
    out = requirements_engine.deterministic_requirements(
        {"requirements": {}, "disqualified": False, "disqualification_reason": ""},
        {**POSTING, "job_title": "Engineer (Contract)"}, {"exclude_internships": True})
    assert out["disqualified"] is False


# ---- a bar on citizenship that never says "sponsor" (#572) ----


def _citizenship(description, answer, sponsorship=None, candidate=_NEEDS_VISA):
    http = FakeHttp(json.dumps({"requirements": {
        "authorization": {"sponsorship_labels": sponsorship},
        "citizenship": {"citizens_only": answer}}}))
    return requirements_engine.evaluate_requirements(
        dict(POSTING, description=description), extract=_ollama(http), candidate=candidate)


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
    assert requirements_engine.requirements_need_provider(
        dict(POSTING, description=text), extract=lambda *_: {}, candidate=_NEEDS_VISA) is False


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


@pytest.mark.parametrize("answer", [None, [], "true", 1])
def test_an_unusable_citizenship_answer_keeps(answer):
    assert _citizenship("Applicants must hold U.S. Permanent Residency.", answer)["disqualified"] is False


def test_a_citizenship_bar_does_not_touch_a_person_who_needs_no_sponsorship():
    out = _citizenship("US citizens only.", True,
                              candidate={"work_authorization": "permanent resident"})
    assert out["disqualified"] is False


def test_the_citizenship_question_is_asked_only_where_the_posting_names_it():
    from ats_worker.requirements.prompts import (
        REQUIREMENTS_SCHEMA, candidate_block, header_and_schema)
    header, schema = header_and_schema(_NEEDS_VISA)
    assert schema is REQUIREMENTS_SCHEMA and "citizenship" not in header and "_example" not in header
    snippets = ["US citizens only."]
    facts = header_and_schema(_NEEDS_VISA, snippets)[1]["properties"]["requirements"]
    # The local model copies the example answer: a key missing there is never answered.
    assert '"citizenship": {"citizens_only"' in header_and_schema(_NEEDS_VISA, snippets)[0]
    assert "citizenship" in facts["properties"] and "citizenship" in facts["required"]
    assert "citizens_only" in candidate_block(_NEEDS_VISA, (), snippets)
    assert "citizenship" not in candidate_block(_NEEDS_VISA, ["We do not sponsor."])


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


def test_the_stage_sends_the_citizenship_question_and_its_schema():
    sent = {}
    def extract(*args, **kwargs):
        sent["text"], sent["schemas"] = repr((args, kwargs)), [
            v for v in (*args, *kwargs.values()) if isinstance(v, dict)]
        return {"requirements": {"citizenship": {"citizens_only": True}}}
    job = {"job_title": "Engineer", "company_name": "Acme",
           "description": "Applicants must hold U.S. Permanent Residency."}
    assert requirements_engine.evaluate_requirements(job, extract=extract, candidate=_NEEDS_VISA)["disqualified"] is True
    assert "- citizenship: report" in sent["text"] and "1. Applicants must hold U.S. Permanent Residency." in sent["text"]
    assert any("citizenship" in s.get("properties", {}).get("requirements", {}).get("properties", {})
               for s in sent["schemas"])


def test_a_citizenship_sentence_alone_needs_the_provider():
    assert requirements_engine.requirements_need_provider(
        {"job_title": "Engineer", "company_name": "Acme",
         "description": "Applicants must hold U.S. Permanent Residency."},
        extract=lambda *a: {}, candidate=_NEEDS_VISA) is True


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
    out = requirements_engine.evaluate_requirements(dict(POSTING, description=text), extract=None,
                                                    candidate=_NEEDS_VISA)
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
    # Not sent: a posting whose only question code answered needs no call...
    assert requirements_engine.requirements_need_provider(
        dict(POSTING, description=jd), extract=lambda *_: {}, candidate=_NEEDS_VISA) is False
    out = requirements_engine.evaluate_requirements(
        dict(POSTING, description=jd), extract=lambda *_: pytest.fail("no call"), candidate=_NEEDS_VISA)
    assert out["disqualification_reason"] == \
        "authorization: no visa sponsorship offered (matched by phrase)"
    # ...and a model's label on another question cannot undo it.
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
        dict(POSTING, description=jd), extract=lambda *_: pytest.fail("no call"), candidate=_NEEDS_VISA)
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
