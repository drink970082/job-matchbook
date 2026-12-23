"""Provider-neutral active requirements stage engine."""
from __future__ import annotations

import hashlib
import json
import re

from ..profile_vocabulary import DEGREE_RANK, NEEDS_SPONSORSHIP, NO_CLEARANCE
from .errors import ModelResponseError
from .errors import provider_failure_category

from .location import location_verdict
from .prompts import candidate_block, header_and_schema, job_block
from .salary import check_salary

NO_SPONSOR_PHRASES = (
    "will not sponsor", "does not sponsor", "do not sponsor", "cannot sponsor",
    "unable to sponsor", "not able to sponsor", "no visa sponsorship", "no sponsorship",
    "without sponsorship", "not provide sponsorship", "no immigration sponsorship",
    "must be authorized to work without sponsorship",
)

CLEARANCE_TOKENS = re.compile(
    r"clearance|top secret|\bsecret\b|\bts[.\s/-]?sci|polygraph", re.IGNORECASE)

_INTERN_TITLE = re.compile(r"\bintern(ship)?s?\b|\bco[\s-]?op\b", re.IGNORECASE)

# Contract / part-time / temporary in the TITLE (#206; job_postings stores no
# employment-type field). A requirements cut errs toward keep, so only the
# unambiguous shapes count: a bracket or a trailing segment that IS the qualifier
# ("(Contract)", "- 6 Month Contract", ", Part-Time"), or a title leading with
# "Part-Time" / "Contract-to-Hire". Words inside a role ("Smart Contract Engineer",
# "Seasonal Forecasting Scientist", "(Contract Compliance)") keep; so does "full-time".
_QUALIFIER = (r"(?:\d+[\s-]*(?:months?|mos?|weeks?)\s+)?"
              r"(?:contract(?:[\s-]to[\s-]hire)?|contractor|part[\s-]?time|temporary|temp|"
              r"fixed[\s-]?term|seasonal|freelance|per[\s-]?diem)"
              r"(?:\s+(?:role|position|assignment|basis|opportunity|only))?")
_FULL_TIME = re.compile(r"\bfull[\s-]?time\b", re.IGNORECASE)
_QUALIFIER_BRACKET = re.compile(r"[(\[]\s*" + _QUALIFIER + r"\s*[)\]]", re.IGNORECASE)
# Trailing: only after a " - " / "|" / ":" separator, and only for the words that are not
# also a market or client group ("Account Executive, Contract", "Buyer - Seasonal",
# "Territory Manager - Contractor" are full-time jobs).
_QUALIFIER_TRAILING = re.compile(
    r"(?:\s[-\u2013\u2014]|[|:]|\s-(?=\S))\s*(?:\d+[\s-]*(?:months?|mos?|weeks?)\s+)?"
    r"(?:contract(?:[\s-]to[\s-]hire)?|part[\s-]?time|temporary|temp|fixed[\s-]?term|per[\s-]?diem)"
    r"(?:\s+(?:role|position|assignment|basis|opportunity|only))?\s*(?:[(\[][^)\]]*[)\]])?\s*$",
    re.IGNORECASE)
# After a comma only the words no market or client group uses ("Analyst, Part-Time").
_QUALIFIER_AFTER_COMMA = re.compile(
    r",\s*(?:part[\s-]?time|temporary|fixed[\s-]?term|per[\s-]?diem)\s*$", re.IGNORECASE)
_QUALIFIER_LEADING = re.compile(r"^(?:part[\s-]?time|contract[\s-]to[\s-]hire)\b", re.IGNORECASE)

def candidate_hash(candidate: dict | None) -> str:
    """Identifies the candidate a requirements result was checked against (#470), stored in
    it as `candidate_hash`. Covers every key `requirements_candidate()` returns; neither key
    order nor list order counts, since a list (`locations`) is matched as a set. A change of
    this function, or of the keys, re-checks every posting waiting for triage once."""
    canonical = {k: sorted(set(v)) if isinstance(v, (list, tuple)) else v
                 for k, v in candidate.items()} if candidate else None
    return hashlib.sha256(json.dumps(canonical, sort_keys=True).encode()).hexdigest()


def deterministic_requirements(result: dict, posting: dict, candidate: dict | None) -> dict:
    """Apply the three CODE-only requirements gates — intern/co-op title, contract/part-time
    title, and location string (location_verdict off posting['location']) — merging their verdicts into `result`
    in place. Shared by evaluate_requirements (after the LLM call, preserving prior
    degree/auth/clearance reasons) and the fetch-time gate (fresh empty result). No
    LLM. Returns `result`."""
    if candidate and candidate.get("exclude_internships") and _is_internship(
        str(posting.get("job_title") or "")
    ):
        result.setdefault("requirements", {})["internships"] = {"pass": False, "note": "internship/co-op role"}
        prior = result.get("disqualification_reason") or ""
        result["disqualified"] = True
        result["disqualification_reason"] = (
            f"{prior}; internship/co-op role" if prior else "internship/co-op role"
        )
    if candidate and candidate.get("exclude_contract") and _is_non_fulltime(
        str(posting.get("job_title") or "")
    ):
        result.setdefault("requirements", {})["employment_type"] = {
            "pass": False, "note": "contract/part-time/temporary role"}
        prior = result.get("disqualification_reason") or ""
        reason = "contract/part-time/temporary role"
        result["disqualified"] = True
        result["disqualification_reason"] = f"{prior}; {reason}" if prior else reason
    if candidate and candidate.get("locations"):
        verdict = location_verdict(posting.get("location"), candidate["locations"])
        if verdict is not None:   # no evidence either way: the posting keeps, with no entry
            passed, note = verdict
            result.setdefault("requirements", {})["location"] = {"pass": passed, "note": note}
            if not passed:
                prior = result.get("disqualification_reason") or ""
                reason = f"location: {note}" if note else "location"
                result["disqualified"] = True
                result["disqualification_reason"] = f"{prior}; {reason}" if prior else reason
    return result

def deterministic_gate(posting: dict, candidate: dict | None) -> dict:
    """The deterministic requirements gate on its own: `deterministic_requirements` over a
    fresh empty result. What the fetch-time gate, the dry run before confirmation and a
    given-up posting store; no LLM."""
    return deterministic_requirements(
        {"requirements": {}, "disqualified": False, "disqualification_reason": ""},
        posting, candidate)


def requirements_need_provider(posting: dict, *, extract, candidate: dict | None) -> bool:
    """Return whether ``evaluate_requirements`` will invoke its extraction provider.

    The requirements queue uses this pure preflight to reserve its per-pass provider-call
    budget. Keep it aligned with the deterministic short-circuit and checklist gate in
    ``evaluate_requirements``; rows that need only code checks remain eligible after the hosted
    call cap is reached.
    """
    if extract is None:
        return False
    gated = deterministic_gate(posting, candidate)
    if gated["disqualified"]:
        return False
    evidence = split_evidence(str(posting.get("description") or ""))
    return bool(candidate_block(candidate, evidence["asked"], evidence["citizenship"]))

def evaluate_requirements(posting: dict, *, extract=None, candidate: dict | None = None) -> dict:
    """Check `posting` against the candidate's requirements — a cheap pass
    (no résumé, no profile). Combines three signals into one verdict:

      1. The LLM extraction call (`extract`) reports structured JOB facts (required
         degree, sponsorship, clearance, pay) for whatever the candidate configured; CODE
         (`_requirements_verdict`) applies the candidate's constraint. Skipped entirely when
         no candidate constraints are configured OR when `extract` is None
         (the provider `none`). A failure errs toward KEEP, never toward discard.
      2. A deterministic intern/co-op title check, gated by `exclude_internships`.
      3. A deterministic pycountry LOCATION gate (`location_verdict`), gated by
         `candidate["locations"]`, matched against the board's location string.

    2 and 3 run BEFORE 1 and short-circuit it: they are free and their verdict is
    terminal, so a row they disqualify never reaches the model.

    `extract(prompt, schema) -> dict` is the ENTIRE backend contract — the one step
    that differs between the providers (registry: `ats_worker.providers`). The adapters are
    in `requirements.backends`; run.py wires one. The provider `none` has no `extract`.

    Returns `{"requirements": {...}, "disqualified": bool, "disqualification_reason": str}`.
    """
    # The two CODE-only gates run FIRST, and a disqualification here returns before the
    # model call. They cost 0.26 ms, need no provider, and their verdict already stands
    # whatever the model says (see below), so calling the model first only bought a
    # ~1.5s GPU round trip for a row that was already dead — 37% of the requirements queue on
    # 2026-07-31. What is given up is the model's degree/authorization/clearance detail
    # on a row nobody will look at, which is the same trade `run_fetch`'s pre-filter
    # already makes by dropping bodyless rows before any call.
    gated = deterministic_gate(posting, candidate)
    if gated["disqualified"]:
        return gated

    job = job_block(posting)
    description = str(posting.get("description") or "")
    # CODE retrieves the sponsorship evidence before the call and hands it to the model
    # to LABEL. The model is never asked to find it — see `_check_authorization`. What code
    # decides by a plain wording is not sent (`split_evidence`).
    evidence = split_evidence(description)
    citizenship = evidence["citizenship"]
    checklist = candidate_block(candidate, evidence["asked"], citizenship)
    result = {"requirements": {}, "disqualified": False, "disqualification_reason": ""}
    provider_error = False
    provider_error_category = None
    if checklist and extract is not None:
        try:
            header, schema = header_and_schema(candidate, citizenship)
            data = extract(header + checklist + "\n" + job, schema)
            # A BLIND response is a provider failure, not a verdict. The adapters only check
            # that a dict came back, so a wrong model tag or a non-instruct model returns
            # valid JSON carrying nothing. Degree and clearance then self-suppress on absent data and the
            # sponsorship phrase floor becomes the ONLY live check — a blunt substring
            # scan discarding JDs the model never condemned, while the breaker records a
            # success and the degraded backend walks the whole backlog. Raising routes it
            # through the one path that already handles a dead provider correctly.
            # `verdict_block` decides what counts as an answer, and the SAME function
            # supplies `_requirements_verdict`'s reader — they cannot drift apart. It accepts the
            # flat shape the 4B emits about 1 call in 100, which is a real verdict and must
            # not be discarded as silence. An empty `requirements` dict, `sponsorship_labels:
            # null` and `[]` are answers too and stay on the floor, so a JD that literally
            # says "we do not sponsor work visas" is still caught with no model data (the
            # four tests pinning the floor hand back a well-formed `requirements` dict, and a
            # broader check would contradict them).
            if verdict_block(data) is None:
                raise ModelResponseError(f"blind response, no usable verdict: {data!r:.200}")
        except Exception as exc:  # noqa: BLE001 — exception may contain JD text
            print("[requirements] provider error, keeping posting unchecked")
            provider_error = True
            provider_error_category = provider_failure_category(exc)
        else:
            # Outside the `try`: what our own checks raise is not the provider's failure.
            result = _requirements_verdict(data, candidate or {}, description,
                                     str(posting.get("job_title") or ""), evidence,
                                     posting.get("location"))

    # Deterministic CODE gates (intern title + location string), hoisted into a
    # shared helper so the fetch-time pre-filter applies the SAME verdict. No LLM.
    # This second call can no longer CHANGE `disqualified`: anything these gates kill
    # returned at the top. It runs to record the PASSING `location`/`internships`
    # entries into the result's `requirements` dict, which the UI and the fallback merge read.
    out = deterministic_requirements(result, posting, candidate)
    # `authorization` must ALWAYS record a verdict when the candidate configured it —
    # even when nothing was retrieved, so no clause was asked and no LLM call was made
    # at all. An absent key reads as "not checked", and a second model vote on a
    # disqualification would double the false-positive surface on the one check where
    # a false positive silently deletes a real job. With no labels this is the closed-list floor, which is deterministic and cannot
    # invent evidence — the same reason the location gate's verdict stands here too.
    #
    # NOT on a provider error, though. The floor is deterministic in the sense that the
    # same JD gives the same answer, but it is BLUNT: a substring scan of the whole
    # description that matches `without sponsorship` inside *"or are eligible to work
    # without sponsorship, we encourage you to apply"* — an invitation. On a working
    # backend the model's labels overrule it; on a dead one nothing does, so an Ollama
    # outage would terminally discard exactly the postings this check was rebuilt to
    # stop discarding. Keeping the key ABSENT here costs nothing: a provider_error row
    # stays in progress, and the next pass checks it properly. The docstring's "a failure errs toward KEEP, never toward discard" and
    # docs/STAGES.md section 3.8 both say this out loud.
    if candidate and str(candidate.get("work_authorization") or "").strip() \
            and not provider_error \
            and "authorization" not in out.get("requirements", {}):
        passed, note = _authorization(candidate.get("work_authorization"), {}, evidence)
        out.setdefault("requirements", {})["authorization"] = {"pass": passed, "note": note}
        if not passed:
            prior = out.get("disqualification_reason") or ""
            reason = f"authorization: {note}"
            out["disqualified"] = True
            out["disqualification_reason"] = f"{prior}; {reason}" if prior else reason
    # Record that this posting was never actually checked. Keeping it is still the
    # right per-item call (one flaky provider must not discard the queue), but the
    # CALLER needs to tell "checked and clean" from "never checked": run_requirements reads
    # this to store the provider error for a later retry and to detect a dead provider.
    if provider_error:
        out["provider_error"] = True
        # Closed categories only; never expose provider exception text, which can echo
        # the untrusted posting or request context.
        out["provider_error_category"] = provider_error_category
    return out

def _degree_stated(value) -> bool:
    """Did the model actually name a degree? Enumerates the DATA values, not the
    no-data ones.

    The "I don't know" spellings ("unknown", "n/a", "not stated", "TBD", ...) are no
    closed set, and `_degree_rank` returns 0 for ANY unrecognized string, so treating
    everything outside such a list as data would record a degree check from an extraction
    that said nothing. The recognized-degree set IS closed (it is the enum
    `requirements_stage.txt` gives the model), so testing membership in that is the only form of
    this check that cannot rot.

    Note `none` counts as DATA: `requirements_stage.txt`'s degree clause says "Use 'none' if no
    specific degree is required", so it is a real answer, not a shrug.
    """
    if value is None:
        return False  # `_norm_simple(None)` is the STRING "none" — a real answer here
    t = _norm_simple(value)
    if not t:
        return False
    return (t == "none" or "no degree" in t
            or any(k in t for k in ("phd", "ph d", "doctora", "master", "bachelor",
                                    "associate", "high school", "diploma", "ged")))

_REQUIREMENT_KEYS = ("degree", "authorization", "citizenship", "clearance", "salary")

def verdict_block(data) -> dict | None:
    """The requirement dict inside a requirements response, or None if there isn't one.

    Accepts BOTH shapes, and the second one is not hypothetical: the local 4B drops the
    `requirements` wrapper on roughly 1 call in 100 and returns the requirement keys at the top
    level, carrying a complete and correct verdict. Treating that as no-answer threw a good
    verdict away and — once a blind response became a `provider_error` — aborted
    `make eval-requirements` outright on the first occurrence.

      {"requirements": {"degree": {...}, ...}}   the schema shape
      {"degree": {...}, "clearance": {...}}  the flat shape, same content

    None means genuinely nothing usable came back: not a dict, or a dict carrying neither a
    `requirements` object nor any requirement key. An EMPTY `requirements` dict is an answer (the model
    said nothing about anything), so it returns `{}` — falsy, but not None. Callers that
    care about the difference must test `is None`.
    """
    if not isinstance(data, dict):
        return None
    if isinstance(data.get("requirements"), dict):
        return data["requirements"]
    if any(isinstance(data.get(k), dict) for k in _REQUIREMENT_KEYS):
        return data
    return None

def _authorization(cand_auth, block: dict, evidence: dict) -> tuple[bool, str]:
    """The authorization check: a refusal of sponsorship, else a bar on citizenship that no
    offer of sponsorship outranks. `block` is the model's requirement dict ({} with no call)."""
    entry = lambda k: block.get(k) if isinstance(block.get(k), dict) else {}
    passed, note = _check_authorization(cand_auth, entry("authorization"), evidence)
    if passed and cand_auth == NEEDS_SPONSORSHIP \
            and not _may_offer_sponsorship(entry("authorization"), evidence):
        cut, cut_note = _limited_to_citizens(evidence, entry("citizenship"))
        if cut:
            return False, cut_note
    return passed, note

def _requirements_verdict(data: dict, candidate: dict, description: str = "",
                    title: str = "", evidence: dict | None = None, location=None) -> dict:
    """Decide disqualification from the requirements call's extracted JOB facts.

    For each configured structured requirement the LLM only EXTRACTED a fact about
    the job; here CODE applies the candidate's constraint (degree rank, sponsorship,
    clearance). This takes the unreliable pass/fail judgment off a 4B model entirely.
    (Location is NOT gated here — it is a deterministic pycountry gate applied
    in `evaluate_requirements`; see `location_verdict`.) A requirement the candidate didn't
    configure is skipped, and a key the model invents (e.g. "skills") is ignored, so a
    skill gap can never disqualify. On missing/garbled extraction each checker errs
    toward PASS (don't discard on absent data).

    `title` joins `description` as the clearance check's EVIDENCE. Both are needed:
    the 2026-07-27 repro matched over both, and the two grounded `degree` discards
    the same query found (Jump Trading, "Campus AI Researcher, PhD/Postdoc") state
    their bar in the TITLE and nowhere else.
    """
    result = verdict_block(data) or {}
    clean: dict = {}
    failures: list[str] = []

    def gate(key, configured, passed, note):
        if not configured:
            return
        clean[key] = {"pass": passed, "note": note}
        if not passed:
            failures.append(f"{key}: {note}" if note else key)

    entry = lambda k: result.get(k) if isinstance(result.get(k), dict) else {}

    # degree/clearance are gated on the model ACTUALLY returning a VALUE, not just on
    # the candidate configuring the check. Both err toward pass on absent data, so
    # materializing the key anyway makes a ran-but-blind check byte-identical to a
    # genuinely-passed one, and the gap becomes invisible downstream.
    # The test is the value, not the entry dict: under a strict schema the model must
    # emit every key, so `{"degree_required": null}` is a non-empty dict that says
    # NOTHING. Reading the dict's truthiness here would hide every blind extraction
    # the moment the schema became strict.
    # `authorization` deliberately still writes its key on an empty entry: it has an
    # independent signal (NO_SPONSOR_PHRASES over the JD) and produces a real verdict
    # with no model data at all.
    gate("degree", bool(str(candidate.get("highest_degree") or "").strip())
         and _degree_extracted(entry("degree")),
         *_check_degree(entry("degree"), candidate.get("highest_degree")))
    authorization = _authorization(candidate.get("work_authorization"), result,
                                   split_evidence(description) if evidence is None else evidence)
    gate("authorization", bool(str(candidate.get("work_authorization") or "").strip()),
         *authorization)
    gate("clearance", bool(str(candidate.get("security_clearance") or "").strip())
         and isinstance(entry("clearance").get("requires_clearance"), bool),
         *_check_clearance(entry("clearance"), candidate.get("security_clearance"),
                           f"{description}\n{title}"))

    minimum = candidate.get("min_base_salary")
    salary = (None if minimum is None else
              check_salary(entry("salary"), minimum, f"{description}\n{title}", location))
    if salary is not None:   # else the posting keeps, with no entry
        gate("salary", True, *salary)

    return {
        "requirements": clean,
        "disqualified": bool(failures),
        "disqualification_reason": "; ".join(failures),
    }

def _check_degree(entry: dict, cand_degree) -> tuple[bool, str]:
    """Fail only when the role requires a higher degree than the candidate holds.

    The model EXTRACTS which levels the posting names and whether any of them is
    actually required; CODE takes the LOWEST and compares. It used to be handed one
    "minimum" the model had chosen — a judgment, and `make eval-requirements` measured the 4B
    getting it wrong on 9 of 38 live discards ("PhD, or Master's degree" and "PhD
    strongly preferred" both read as a hard PhD bar). Picking the smallest number out of
    a list is arithmetic; asking a 4B for it was the mistake.
    """
    if not _flag(entry.get("degree_required")):
        return True, ""      # preferred / desirable / equivalence accepted -> no bar
    ranks = [_degree_rank(v) for v in _as_str_list(entry.get("degree_levels"))
             if _degree_stated(v)]
    if not ranks:
        return True, ""
    req_rank = min(ranks)
    if req_rank > _degree_rank(cand_degree):
        return False, f"requires {DEGREE_RANK.get(req_rank, 'a higher degree')}"
    return True, ""

def _degree_extracted(entry: dict) -> bool:
    """Did the model actually ANSWER the degree question?

    A blind extraction must record no verdict at all, so the gap stays visible —
    materializing a pass badge from an extraction that said nothing
    is the original 2026-07-23 defect. `degree_required` must be a real bool (the same
    closed test `clearance` uses); when it says a degree IS required, at least one
    RECOGNIZED level has to come with it, or there is nothing to compare against.
    `degree_required: false` needs no levels — "no degree required" is a real answer.
    """
    required = entry.get("degree_required")
    if not isinstance(required, bool):
        return False
    return (not required
            or any(_degree_stated(v) for v in _as_str_list(entry.get("degree_levels"))))

# Rules used to retrieve and classify sponsorship evidence.
_ABBREVS = ("U.S.C.", "C.F.R.", "U.S.A.", "U.S.", "U.K.", "Inc.", "Ltd.", "Corp.", "Co.", "Ph.D.", "e.g.",
            "i.e.", "etc.", "Mr.", "Mrs.", "Ms.", "Dr.", "Jr.", "Sr.", "vs.", "No.",
            "St.", "approx.")
_SENTENCE_END = re.compile(r"(?<=[.!?])\s+")
_SPONSOR = re.compile(r"sponsor", re.IGNORECASE)
_OFFERS_SPONSORSHIP = re.compile(
    r"sponsor\w*\s+(?:is|are)\s+(?:available|offered|provided|possible)"
    r"|sponsorship available"
    r"|\b(?:we|they)\s+(?:can|will|do|are happy to|are willing to|are able to|"
    r"are pleased to)\s+sponsor"
    r"|\b(?:offers?|offering|provides?|providing)\s+(?:full\s+|uk\s+|us\s+)?"
    r"(?:visa\s+|immigration\s+)?sponsorship"
    r"|open to sponsor|eligible for sponsorship|will consider sponsor|\bwe sponsor\b"
    # "may but is not obligated to sponsor" leaves it open (#576); "may not sponsor" does not.
    r"|\bmay(?:,?\s+but\s+(?:is|are)\s+not\s+obligated\s+to,?|\s+(?!not\b|need|requir)\w+)?\s+sponsor",
    re.IGNORECASE)
_NEGATION = re.compile(r"\b(?:not|never|cannot|can't|won't|unable|no)\b|n't", re.IGNORECASE)
_PREFERENCE_ONLY = re.compile(
    r"(?:prioritiz\w*|prefer\w*|ideally)[^.]{0,80}"
    r"(?:sponsor|visa|right to work|work authoriz|work authoris)",
    re.IGNORECASE)
_SPONSORSHIP_LABELS = ("refuses", "offers", "neither")
_NO_SPONSORSHIP_NOTE = "no visa sponsorship offered"
_CITIZENS_ONLY_NOTE = "open to U.S. citizens or permanent residents only"
# Every cut code makes by a plain wording says so: counting them is the watch on the wordings.
_BY_PHRASE = " (matched by phrase)"
# A `sponsor` sentence is about a visa only with such wording within one sentence of it (#576).
# Without it the word is an executive sponsor, a sponsored event or a plan sponsor, and the
# local model labelled some of those `refuses`. "V isa" is a broken word seen on live boards.
_VISA_CONTEXT = re.compile(
    r"(?i:\bv\s?isas?\b|immigra|\bh-?1-?b\b|work(?:ing)?\s+(?:authori[sz]|permit|eligib|rights?\b)"
    r"|employment\s+(?:authori[sz]|eligib|based)|authori[sz](?:ed|ation)\s+to\s+(?:work|be employed)"
    r"|(?:eligib\w*|able|right|permitted|legally|lawfully)\s+to\s+work|green[\s-]?card|citizen"
    r"|permanent\s+residen|work\s+in\s+the\s+(?:u\.?s|united states))"
    r"|\b(?:OPT|CPT)\b")
# A refusal code decides without the model (#576), in a few plain wordings. Each is read in the
# centre sentence, which `_DECIDED_ELSEWHERE` must not touch. The verb comes right after the
# negation ("we do not sponsor", "unable to provide visa sponsorship"), so a hedge ("cannot
# always", "do not typically", "can't guarantee") or another verb ("never hesitate", "do not
# charge") is the model's. Anything that may narrow it (a named visa type, a "for <group>", a
# contrast, a fee) is the model's too: a wrong cut is the worse error.
_REFUSES_SPONSORSHIP = re.compile(
    r"(?:\bnot\b|n't|\bunable to\b|\bcannot\b|\bnever\b)\s+(?:currently\s+)?(?:be\s+)?(?:able\s+to\s+)?"
    r"(?:anticipate\s+)?(?:sponsor|(?:offer|provid|support)\w*\s+(?:(?:visa|immigration|work|employment)\s+)?"
    r"(?:visa\s+)?sponsor)"
    r"|\bnot\s+eligible\s+for\s+(?:(?:visa|immigration)\s+)?sponsorship"
    r"|^\W*(?:please\s+note\s+(?:that\s+)?)?(?:unfortunately,?\s+)?(?:(?:visa|immigration|work\s+visa)\s+)?"
    r"sponsorship\s+(?:is|will)\s+not\s+(?:be\s+)?(?:available|offered|provided)\b"
    r"|^\W*(?:visa|immigration)\s+sponsorship\s+is\s+unavailable"
    r"|^\W*no\s+(?:visa|immigration)\s+sponsorship\b"
    r"|\b(?:must|required to|need to|needs to|will need to)\s+(?:[\w/.,'-]+\s+){0,14}?without\s+"
    r"(?:[\w/-]+\s+){0,7}?sponsor\w*\W*$"
    # A requirement bullet: "Authorization to work in the U.S. without visa sponsorship".
    r"|^\W*(?:\w+\s+){0,2}?authori[sz](?:ation|ed)\s+to\s+work\s+(?:[\w/.,'-]+\s+){0,10}?without\s+"
    r"(?:[\w/-]+\s+){0,7}?sponsor\w*\W*$",
    re.IGNORECASE)
_DECIDED_ELSEWHERE = re.compile(
    r"\bif\b|\bunless\b|\bexcept|\bthough\b|\bencourag|\bwelcome|\binvit|\bprefer|priorit|\bideal|\bmay\b"
    r"|\bmight\b|\bcertain\b|\bsome\b|\bwhether\b|case[\s-]by[\s-]case|\bdepend|\bhowever\b|\bbut\b"
    r"|\bnationals?\b|\bcitizens of\b|\bor\b|\?|guarantee|charge|\bfees?\b|\bcosts?\b|hesitat|\bwait"
    r"|\balways\b|typical|usual|general|necessar"
    # A named visa type or route narrows it: TN, OPT, STEM, E-3, F-1, a transfer, a new H-1B.
    r"|\bTN\b|\bOPT\b|\bCPT\b|\bSTEM\b|\bE-?3\b|\b[FJLO]-?1\b|transfer|\bnew\b|extension|program|abroad"
    # "for <group>": only this role itself may follow "for".
    r"|\bfor\s+(?!(?:this|the|these)\s+(?:specific\s+)?(?:role|position|posting|job|opening)s?\b"
    r"|(?:(?:visa|immigration|employer|company|employment)\s+)?sponsorship\b)",
    re.IGNORECASE)

# Rules used to retrieve and classify a bar on citizenship (#572). Only a named national
# status counts: bare `citizen` retrieves "senior citizens" and "a good citizen in our
# monorepo" (STAGES 5.2). `U.S. person` is matched by case, or "help us personally" would be one.
_CITIZENSHIP = re.compile(
    r"(?i:\b(?:u\.?s\.?a?\.?|united states|american)[\s-]+(?:national\s+or\s+)?citizen(?:s|ship)?\b"
    r"|\bcitizen(?:s|ship)?\s+of\s+the\s+(?:u\.s\.|usa?\b|united states)"
    r"|\b(?:u\.?s\.?|united states)\s+nationals\b|\bunited states persons?\b"
    # "of Canada", "in one of the following states" is residence in another place.
    r"|\bpermanent residen(?:ts?|cy)\b(?!\s+(?:in|of)\s+(?!(?:the\s+)?(?:u\.?s|united states)))"
    r"|\bgreen[\s-]?card\b)"
    r"|\bU\.?S\.? [Pp](?:erson|ERSON)s?\b")
# By case: "work with us" is not the country.
_US = re.compile(r"\bU\.?S\b|\bUSA\b|(?i:united states|american|green[\s-]?card)")
_OTHER_COUNTRY = re.compile(
    r"\b(?:(?i:Canad\w+|Singapore\w*|Australia\w*|New Zealand|U\.?K\b|Ireland|Europe\w*|EU\b|Hong Kong"
    r"|Japan|India|Germany|Malaysia|Switzerland|Swiss|German|Thai|Dutch|French|Greek|Filipino|Israeli)"
    r"|[A-Z][a-z]+(?:ese|ish|ian|ean|ani|shi))\b")
_EQUAL_OPPORTUNITY = re.compile(
    r"regard to|regardless of|discriminat|equal[\s-](?:employment\s+)?opportunity|national origin",
    re.IGNORECASE)
_CITIZENSHIP_ONLY_PREFERRED = re.compile(
    r"prefer|\ba plus\b|\bbonus\b|nice to have|desir(?:ed|able)|advantage", re.IGNORECASE)
_CITIZENSHIP_NOT_REQUIRED = re.compile(
    r"(?:\bnot|n't) (?:be )?(?:an? )?(?:required?|requirement|necessary|needed)\b"
    r"|(?:\bnot|n't) (?:need|have) to be\b"
    r"|\bno\b[^;]{0,30}citizenship require", re.IGNORECASE)
_CITIZENSHIP_CONDITIONAL = re.compile(
    r"citizen\w*[^;()]{0,60}\bmay\b|\bmay\b[^;()]{0,120}citizen"
    r"|(?:eligible|able|ability|qualif(?:y|ies)) (?:to (?:obtain|receive|get|acquire)|for)[^;]{0,60}(?:authoriz|licen[sc]e)",
    re.IGNORECASE)
# A line that starts a list of optional items, and one that ends it. Anything else leaves the
# list open: headings are free text, and an open list can only keep a posting.
_OPTIONAL_HEADING = re.compile(
    r"prefer|(?:nice|good|great)[ -]to[ -]have|\bbonus|\bplus(?:es)?\b|desir(?:ed|able)|optional"
    r"|sets? you apart|stand out|advantage|great if|extra credit|\bideal", re.IGNORECASE)
# "Python preferred" is an item of the list it stands in, not a heading.
_OPTIONAL_ITEM = re.compile(
    r"(?!.*(?:qualif|skill|experience|requirement)).+ (?:preferred|desired|(?:a|is a) plus)", re.IGNORECASE)
_REQUIRED_HEADING = re.compile(
    r"(?:(?:basic|minimum|required|key|job|additional|other|general|position|security|citizenship|"
    r"clearance|eligibility|legal|export|control|itar|work|authorization|and|&) )*"
    r"(?:requirements?|qualifications?|required|must[ -]haves?)", re.IGNORECASE)
_STATED_AS_REQUIRED = re.compile(r"\bmust\b|\brequir|\bonly\b|restricted|limited to", re.IGNORECASE)
# A bar on citizenship code decides without the model (#576): a U.S. status stated as a hard
# condition, in plain wordings. Read in the centre sentence, which `_CITIZENSHIP_LEFT_OPEN`
# must not touch, and only after `citizenship_snippets` found the sentence no bar by its words.
_US_STATUS = (r"(?:u\.?s\.?a?\.?|united\s+states)[\s-]+(?:citizens?(?:hip)?|persons?|nationals?)\b"
              r"|(?:lawful\s+)?permanent\s+residen(?:ts?|cy)\s+of\s+the\s+(?:u\.?s\.?a?\.?|united\s+states)"
              r"|citizens?(?:hip)?\s+of\s+the\s+(?:u\.?s\.?a?\.?|united\s+states)")
_CITIZENS_ONLY = re.compile(
    r"\b(?:must|shall)\s+(?:be|hold|have|possess|maintain)\s+(?:an?\s+)?(?:active\s+|current\s+)?(?:"
    + _US_STATUS + r")"
    r"|(?:" + _US_STATUS + r")\s+(?:is\s+|are\s+)?(?:required|mandatory|only)\b"
    r"|\brequires?\s+(?:(?:an?|active)\s+)?(?:" + _US_STATUS + r")"
    r"|\b(?:open|available|limited|restricted)\s+(?:only\s+)?to\s+(?:" + _US_STATUS + r")"
    r"|\bonly\s+(?:" + _US_STATUS + r")",
    re.IGNORECASE)
# A line of a list of requirements that starts with the status: "US Citizen", "Be a US citizen",
# "U.S. citizenship and an active TS/SCI clearance". A list of optional items is already left out.
_STATUS_LINE = re.compile(
    r"^\W*(?:(?:be|are)\s+an?\s+)?(?:" + _US_STATUS + r")(?:\W*$|\s*[(,]|\s+(?:and|with|due\s+to|which)\b)",
    re.IGNORECASE)
_CITIZENSHIP_LEFT_OPEN = re.compile(
    r"\bif\b|\bunless\b|\bmay\b|\bmight\b|\bcertain\b|\bsome\b|\bprefer|\bplus\b|\bideal|\bdepend"
    r"|\bnot\b|n't|\bno\b|\b(?:positions?|roles?)\s+(?:that|which|requiring)|\bencourag|\bwelcome"
    r"|\bconsider|\bsponsor|\bvisa|\bauthori[sz]|\bpermit\b",
    re.IGNORECASE)
# What a line that starts with the status may also be: the agency, or the people a team serves.
_STATUS_LINE_OTHER = re.compile(
    r"immigra|services|customers?\b|clients?\b|users?\b|\bserv|\blaw\b|experience|knowledge", re.IGNORECASE)
# "and" may add another U.S. status, never a person who is none ("and foreign nationals").
_AND_ANOTHER = re.compile(
    r"\band\s+(?:\w+\s+){0,2}?(?:foreign|non[\s-]?u\.?s|international|nationals?\b|visa|other\s+countr)",
    re.IGNORECASE)
# A scope in brackets on the line: "(for the cleared track only)".
_BRACKET_SCOPE = re.compile(r"\([^)]*\b(?:for|only|if|when|track|team|program)\b[^)]*\)", re.IGNORECASE)
# "or" may add another U.S. status, never another kind of person.
_OR_ANOTHER = re.compile(
    r"\bor\b(?!\s+(?:an?\s+)?(?:(?:lawful\s+)?permanent|green|u\.?s|united|american|national|citizen))",
    re.IGNORECASE)

def _sentences(text) -> list[str]:
    """Split `text` into sentences without letting a known abbreviation end one."""
    t = " ".join(str(text or "").split())
    for a in _ABBREVS:                    # mask the dots so they can't end a sentence
        t = t.replace(a, a.replace(".", "\0"))
    return [s.replace("\0", ".") for s in _SENTENCE_END.split(t) if s.strip()]

# A list a sentence stands in that names only some roles: "Except for the following roles:".
_SCOPE_WORDS = re.compile(
    r"\bexcept|\bsome\b|\bcertain\b|following|\bfor\s+(?!this\b|the\s+role\b)[^:]*\b(?:roles?|positions?|teams?|tracks?)\b",
    re.IGNORECASE)

def _line_scopes(text) -> list[bool]:
    """For each sentence of `_line_sentences(text)`: may a line above it narrow it to some roles?
    True after a line ending with ":" that is not a heading of requirements ("Visa sponsorship:",
    "Some positions:"), or when the line before it or the last such heading names a scope. Code
    then leaves the sentence to the model."""
    scopes, prev, heading = [], "", ""
    for line in str(text or "").splitlines():
        if not line.strip():
            continue
        head = prev.strip(" \t*#-\u2022\u00b7").rstrip()
        scoped = ((head.endswith(":") and not _REQUIRED_HEADING.fullmatch(head.rstrip(": ")))
                  or bool(_SCOPE_WORDS.search(prev) or _SCOPE_WORDS.search(heading)))
        scopes += [scoped] * len(_sentences(line))
        prev = line
        if line.rstrip(" \t*").endswith(":"):
            heading = line
    return scopes

def _line_sentences(text) -> list[str]:
    """`_sentences` per line: a line break ends a sentence too, since a list item often has no
    full stop, and as one sentence a whole list would share one item's "may" or "but"."""
    return [s for line in str(text or "").splitlines() for s in _sentences(line)]

def sponsorship_snippets(description) -> list[str]:
    """Every sentence naming `sponsor`, plus one neighbour each side.

    The window is +/-1 sentence, NOT the paragraph and not the whole JD. A bare sentence
    loses its antecedent ("Sponsorship is not among them.") while "paragraph" is
    unbounded and degenerates to the whole JD on exactly the postings where scoping would
    have helped. +/-1 is ~400 chars and gives a pronoun its referent.

    ONE SNIPPET PER `sponsor` SENTENCE, and overlapping windows are allowed to repeat a
    shared neighbour. An earlier version merged adjacent hits to avoid the repetition,
    and that was a real defect: the label is about the CENTRE sentence, so merging two
    hits forces the model to answer for both at once. Live rows 465/490 are the proof —
    one IMC paragraph refuses sponsorship for three named nationalities *and* offers it
    to Ukrainian applicants, and merged it could only come back `refuses`, silently
    deleting a posting the candidate can apply to. Per-sentence labels let "any `offers`
    keeps" see the offer. Repeating a neighbour costs a few hundred prompt chars.
    """
    return [window for _, window, _ in _sponsorship_hits(description)]

def _sponsorship_hits(description) -> list[tuple[str, str, bool]]:
    """(centre sentence, window, scoped by a line above) per retrieved `sponsor` sentence. Retrieved only with visa,
    immigration or work-authorization wording in the window (#576), or a plain offer, so an
    unrelated sense never reaches the model nor the phrase floor, and no offer is lost."""
    sents, scopes = _line_sentences(description), _line_scopes(description)
    hits = []
    for i, s in enumerate(sents):
        if not _SPONSOR.search(s):
            continue
        window = " ".join(sents[max(0, i - 1):i + 2])
        if _VISA_CONTEXT.search(window) or _offers_sponsorship(s.lower()):
            hits.append((s, window, scopes[i]))
    return hits

_NOW_OR_LATER = re.compile(r"\b(?:now\s+or\s+in\s+the\s+future|(?:current|now)\s+or\s+future)\b\s*",
                           re.IGNORECASE)

def _refused_by_code(sentence: str, window: str, scoped: bool = False) -> bool:
    """Is this sentence a plain refusal that nothing in it or above it can narrow? The
    two keep-direction vetoes read the window, as they do over a `refuses` label."""
    # "now or in the future" is no alternative: it says the refusal lasts.
    sentence = _NOW_OR_LATER.sub("", sentence.replace("\u2019", "'"))
    return (not scoped and not _BRACKET_SCOPE.search(sentence) and bool(_REFUSES_SPONSORSHIP.search(sentence)) and not _DECIDED_ELSEWHERE.search(sentence)
            and not _EQUAL_OPPORTUNITY.search(sentence)
            and not (_OTHER_COUNTRY.search(sentence) and not _US.search(sentence))
            and not _not_really_a_refusal(window.lower().replace("\u2019", "'")))

def _citizens_only_by_code(sentence: str, following: str = "", scoped: bool = False) -> bool:
    """Does this sentence state a U.S. status as a hard condition, in a plain wording? A line
    that only starts with the status is read with the sentence after it, which may undo it."""
    sentence, following = sentence.replace("\u2019", "'"), following.replace("\u2019", "'")
    if (scoped or _CITIZENSHIP_LEFT_OPEN.search(sentence) or _OR_ANOTHER.search(sentence)
            or _AND_ANOTHER.search(sentence) or _STATUS_LINE_OTHER.search(sentence)
            or _BRACKET_SCOPE.search(sentence)):
        return False
    if _CITIZENS_ONLY.search(sentence):
        return True
    return bool(_STATUS_LINE.search(sentence)) and not _CITIZENSHIP_LEFT_OPEN.search(following)

def split_evidence(description) -> dict:
    """What code retrieved from `description`, and what of it code decides (#576).

    `refused`: the sponsorship windows whose sentence refuses in a plain wording; `asked`: the
    other sponsorship windows, which the model labels. `citizens_only`: a sentence states a U.S.
    status as a hard condition; then the model is asked nothing about citizenship
    (`citizenship` empty), since one bar is enough. Else `citizenship` holds the windows the
    model is asked about."""
    refused, asked = [], []
    for sentence, window, scoped in _sponsorship_hits(description):
        (refused if _refused_by_code(sentence, window, scoped) else asked).append(window)
    hits = _citizenship_hits(description)
    citizens_only = any(_citizens_only_by_code(sentence, window.partition(sentence)[2], scoped)
                        for sentence, window, scoped in hits)
    return {"refused": refused, "asked": asked, "citizens_only": citizens_only,
            "citizenship": [] if citizens_only else list(dict.fromkeys(w for _, w, _ in hits))}

def citizenship_snippets(description) -> list[str]:
    """Every sentence naming U.S. citizenship, permanent residence or a "U.S. person", with
    the +/-1 window of `sponsorship_snippets`.

    A line break ends a sentence here: the bar is often a bullet with no full stop, and as one
    sentence the whole list would share one bullet's "preferred". A bare "US citizenship" in a
    list of optional items is left out by code: the window may not reach the list's heading."""
    return list(dict.fromkeys(window for _, window, _ in _citizenship_hits(description)))

def _citizenship_hits(description) -> list[tuple[str, str, bool]]:
    """(centre sentence, window, scoped by a line above) per retrieved citizenship sentence; see
    `citizenship_snippets`."""
    sents, optional, in_optional = [], [], False
    for line in str(description or "").splitlines():
        head = line.strip(" \t*#-\u2022\u00b7:")
        # A line with a colon at its end is a heading at any length; another must look like one.
        colon = line.rstrip(" \t*").endswith(":")
        if ((colon or (len(head.split()) <= 6 and not re.search("[,;]", head)))
                and not _CITIZENSHIP.search(head)):
            if _OPTIONAL_HEADING.search(head) and (colon or not _OPTIONAL_ITEM.fullmatch(head)):
                in_optional = True
            elif (_REQUIRED_HEADING.fullmatch(head)
                  or colon and re.search(r"(?:requirement|qualification)s?$", head, re.IGNORECASE)):
                in_optional = False
        for s in _sentences(line):
            sents.append(s)
            optional.append(in_optional)
    scopes = _line_scopes(description)
    return [(s, " ".join(sents[max(0, i - 1):i + 2]), scopes[i]) for i, s in enumerate(sents)
            if _CITIZENSHIP.search(s) and not _no_citizenship_bar(s, "".join(sents[i + 1:i + 2]))
            and not (optional[i] and not _STATED_AS_REQUIRED.search(s))]

def _no_citizenship_bar(sentence: str, following: str) -> bool:
    """Is this sentence no bar by its own words? Every test here can only keep a posting.

    It reads the sentence and not the window, or a neighbour's "preferred" would hide a real
    bar. A preference counts only in the clause that names the status, or before a colon."""
    if re.search(r"(?:\b(?:is|are|be|not|or|and)|,)$", sentence):     # a hard-wrapped line
        sentence = f"{sentence} {following}"
    sentence = sentence.replace("\u2019", "'")
    if _EQUAL_OPPORTUNITY.search(sentence) or _CITIZENSHIP_CONDITIONAL.search(sentence):
        return True
    if _OTHER_COUNTRY.search(sentence) and not _US.search(sentence):
        return True
    clauses = [c for c in sentence.split(";") if _CITIZENSHIP.search(c)]
    clauses.append(sentence.partition(":")[0] if ":" in sentence else "")
    wrapped = f"{sentence} {following}" if following[:1].islower() and sentence[-1:] not in ".!?" else ""
    return any(_CITIZENSHIP_ONLY_PREFERRED.search(c) or _CITIZENSHIP_NOT_REQUIRED.search(c)
               for c in clauses) or bool(_CITIZENSHIP_NOT_REQUIRED.search(wrapped))

def _may_offer_sponsorship(entry: dict, evidence: dict) -> bool:
    """Does the posting offer sponsorship, or did the model leave that open?

    An offer anywhere outranks a citizenship bar, as it does a refusal. A label count that does
    not match means nobody read those sentences, so an offer cannot be ruled out: keep."""
    asked = list(evidence.get("asked") or [])
    labels = [str(v).strip().lower() for v in _as_str_list((entry or {}).get("sponsorship_labels"))]
    return ((bool(asked) and len(labels) != len(asked)) or "offers" in labels
            or any(_offers_sponsorship(s.lower()) for s in asked))

def _limited_to_citizens(evidence: dict, entry: dict) -> tuple[bool, str]:
    """Does the posting take only U.S. citizens, permanent residents or U.S. persons, and who
    said so: code (a plain wording, `split_evidence`) or the model?

    The model answers one question over all the snippets, since one bar is enough and nothing
    in them can outrank it; the local model gave one label for several. A person who needs
    sponsorship is none of the three ("U.S. person" adds refugees and asylees, who need none).
    Only a real `true` over retrieved text cuts, so no answer keeps; there is no phrase floor
    beyond the plain wordings.
    """
    if evidence.get("citizens_only"):
        return True, _CITIZENS_ONLY_NOTE + _BY_PHRASE
    if entry.get("citizens_only") is True and evidence.get("citizenship"):
        return True, _CITIZENS_ONLY_NOTE
    return False, ""

def _not_really_a_refusal(text: str) -> bool:
    """Keep-direction vetoes over a snippet the model labelled `refuses`.

    Both can only overturn a refusal, never create one, so a wrong veto sends a posting on
    to triage while the error it prevents silently deletes a job.
    """
    return _offers_sponsorship(text) or bool(_PREFERENCE_ONLY.search(text))

def _offers_sponsorship(text: str) -> bool:
    """Does this snippet affirmatively OFFER sponsorship?

    A negation IMMEDIATELY before the offer verb makes it a refusal ("we do not PROVIDE
    immigration sponsorship"). Scoped to the 14 chars before the match, not to the
    sentence: offers routinely carry a negation elsewhere ("available for candidates who
    do not already have the right to work"). Negation is evidence of a negation, not of
    a refusal.
    """
    offer = _OFFERS_SPONSORSHIP.search(text)
    if not offer:
        return False
    return not _NEGATION.search(text[max(0, offer.start() - 14):offer.start()])

def _check_authorization(cand_auth, entry: dict | None = None,
                         evidence: dict | None = None) -> tuple[bool, str]:
    """Fail only when the candidate needs sponsorship AND the JD refuses it.

    RETRIEVE-THEN-CLASSIFY (2026-07-28). CODE retrieved the `sponsor` sentences
    (`sponsorship_snippets`) and put them in the prompt; the model returned one label per
    snippet; CODE decides here. Any `offers` KEEPS — an offer anywhere outranks a refusal,
    because the two only co-occur when the posting is describing who it can sponsor.
    Otherwise any `refuses` discards. Silence keeps.

    **Hallucination is structurally impossible, not verified against.** The model labels
    text the code handed it; it never supplies text. That retires `_quote_in` rather than
    strengthening it, and `_OFF_TOPIC_QUOTE` with it — an EEO line is simply `neither` to
    a classifier, so no pattern has to anticipate every innocent sentence in English.

    Two regex vetoes survive, both DEMOTED to keep-direction only (`_not_really_a_refusal`):
    a `refuses` label on a snippet that plainly OFFERS, or that is only a PREFERENCE, is
    overruled. Neither can create a disqualification. The design note expected all three
    old vetoes to become unnecessary once a classifier read the sentence; `_OFF_TOPIC_QUOTE`
    did, and these two did not — measured, not assumed.

    Every uncertainty resolves toward KEEP, because a discarded row is reviewed by nobody
    while a miss reaches the human: a label count that does
    not match the snippet count means the model answered a different question, so the
    check is dropped.

    Code decides a refusal in a plain wording (#576, `split_evidence`): such a snippet is not
    sent, and counts as a `refuses` label that no veto overrules, so an `offers` label on another
    snippet still keeps. The model labels the rest (`asked`).

    Floor: `NO_SPONSOR_PHRASES` runs only when there is no answer to read — the provider
    `none`, `sponsorship_labels` null or missing, or no snippet retrieved. A provider error
    skips it: `evaluate_requirements` then never calls this function (STAGES 3.8). Silence
    and a miscounted answer are deliberately NOT the same thing: a model that returned
    labels answered the question, and letting a bad *count* fall through to a blunt
    substring scan is where BOTH long-standing IMC false
    positives came from (`without sponsorship` matching inside *"or are eligible to work
    without sponsorship, we encourage you to apply"* — an invitation). The floor reads the
    retrieved snippets, not the description: a `sponsor` sentence with no visa wording near it
    is no refusal (#576). It can only ever ADD a disqualification, never veto a model pass.
    """
    if cand_auth != NEEDS_SPONSORSHIP:
        return True, ""
    evidence = evidence or {}
    asked = list(evidence.get("asked") or [])
    refused = list(evidence.get("refused") or [])
    raw = (entry or {}).get("sponsorship_labels")
    labels = [str(v).strip().lower() for v in _as_str_list(raw)]
    # "The model answered" is NOT the same as "labels is non-empty". `sponsorship_labels`
    # is `["array", "null"]` in REQUIREMENTS_SCHEMA, so `[]` is a legal answer and a very
    # plausible 4B one ("none of these are about sponsorship") — and it is a COUNT
    # MISMATCH whenever a snippet was asked about, not silence. Reading it as silence sent
    # it to the floor, which is the one path the whole retrieve-then-classify design
    # exists to close.
    answered = bool(labels) or isinstance(raw, list)
    if asked and labels and len(labels) == len(asked) and all(
            v in _SPONSORSHIP_LABELS for v in labels):
        pairs = list(zip(labels, asked))
        if any(v == "offers" for v, _ in pairs) or any(_offers_sponsorship(s.lower()) for s in asked):
            return True, ""
        if refused:
            return False, _NO_SPONSORSHIP_NOTE + _BY_PHRASE
        refusals = [s for v, s in pairs if v == "refuses"]
        if refusals and not all(_not_really_a_refusal(s.lower()) for s in refusals):
            return False, _NO_SPONSORSHIP_NOTE
        return True, ""
    if answered and asked:
        # The model DID answer, just not in a usable shape (wrong count, off-vocabulary,
        # or an empty array against a non-empty snippet list). That is not the same as
        # silence, and it must not fall through to the floor: both long-standing IMC
        # false positives came from exactly this path, where a miscounted answer let the
        # closed list match "without sponsorship" inside an invitation to apply. Nor does a
        # refusal code decided cut here: an offer among the unread snippets is not ruled out.
        # `and asked` is load-bearing: with nothing asked there is no question to have
        # answered, so `[]` is the correct empty answer.
        return True, ""
    if any(_offers_sponsorship(s.lower()) for s in asked):
        return True, ""
    if refused:
        return False, _NO_SPONSORSHIP_NOTE + _BY_PHRASE
    # The floor (STAGES 3.9): a live reply with no labels (`sponsorship_labels` null or
    # missing) reaches it and can cut, and is not a `provider_error`. It is an independent
    # deterministic signal, like the location gate. Every phrase contains "sponsor", and it
    # reads only the retrieved snippets, so it can match only when a snippet was asked about
    # and no label came back, or with the provider `none`.
    text = " ".join(" ".join(asked).lower().split())
    if any(phrase in text for phrase in NO_SPONSOR_PHRASES):
        # Its own note: the count of these cuts is the only watch on the phrase list.
        return False, _NO_SPONSORSHIP_NOTE + _BY_PHRASE
    return True, ""

def _check_clearance(entry: dict, cand_clearance, evidence: str = "") -> tuple[bool, str]:
    """Fail only when the candidate has no clearance, the role requires one, AND the
    JD text actually says so.

    `evidence` is the JD description plus the job title, and the `CLEARANCE_TOKENS`
    check over it is the EVIDENCE FLOOR: a bare `requires_clearance: true` with no
    clearance word anywhere in the posting is the model conflating the engineering
    domain ("security") with the government credential, measured at 20 of 24 live
    discards. Defaults to `""` so an un-threaded caller KEEPS rather than discards --
    this guard can only turn a discard into a keep, never the reverse.
    """
    if cand_clearance != NO_CLEARANCE:
        return True, ""  # candidate holds a clearance -> assume sufficient
    if _flag(entry.get("requires_clearance")) and CLEARANCE_TOKENS.search(evidence or ""):
        return False, "requires security clearance"
    return True, ""

def _is_non_fulltime(title: str) -> bool:
    """Contract/part-time/temporary named as the title's employment type (see above)."""
    t = str(title or "").strip()
    if not t or _FULL_TIME.search(t):
        return False
    return bool(_QUALIFIER_BRACKET.search(t) or _QUALIFIER_TRAILING.search(t) or _QUALIFIER_AFTER_COMMA.search(t)
                or _QUALIFIER_LEADING.search(t))

def _is_internship(title: str) -> bool:
    """Whole-word intern/internship/co-op match on the job title."""
    return bool(_INTERN_TITLE.search(title or ""))

def _norm_simple(value) -> str:
    """Lowercase, drop punctuation, collapse spaces — for loose token matching."""
    return " ".join(str(value).strip().lower().replace("-", " ").replace(".", " ").split())

def _degree_rank(value) -> int:
    """Rank a degree name (substring match, so 'Bachelor's or higher' -> 3)."""
    t = _norm_simple(value)
    if not t or "none" in t or "no degree" in t:
        return 0
    if "phd" in t or "ph d" in t or "doctora" in t:
        return 5
    if "master" in t:
        return 4
    if "bachelor" in t:
        return 3
    if "associate" in t:
        return 2
    if "high school" in t or "diploma" in t or "ged" in t:
        return 1
    return 0

# Shared shape coercion for the model's list fields (degree levels, sponsorship labels).
def _as_str_list(value) -> list[str]:
    """Coerce the model's keyword field to a flat list of strings.

    Tolerates a bare string (wrapped) and one level of nesting (flattened) so a
    slightly-off shape doesn't silently drop keywords that the UI
    relies on.
    """
    if value is None:
        return []
    if isinstance(value, str):
        return [value] if value.strip() else []
    if not isinstance(value, list):
        return []
    out: list[str] = []
    for v in value:
        if isinstance(v, list):
            out += [str(x) for x in v]
        else:
            out.append(str(v))
    return out

def _flag(value) -> bool:
    """Truthy for real bools, 1/0, and the strings true/yes/1/required."""
    if value is None:
        return False
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    if isinstance(value, str):
        return value.strip().lower() in {"true", "yes", "1", "required"}
    return False
