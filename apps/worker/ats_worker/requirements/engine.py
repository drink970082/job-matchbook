"""Provider-neutral active requirements stage engine."""
from __future__ import annotations

import hashlib
import json
import re

from ..profile_vocabulary import DEGREE_RANK, NEEDS_SPONSORSHIP
from .location import location_verdict
from .salary import check_salary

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


def _needs_sponsorship(candidate: dict | None) -> bool:
    return bool(candidate) and candidate.get("work_authorization") == NEEDS_SPONSORSHIP


def evaluate_requirements(posting: dict, *, candidate: dict | None = None) -> dict:
    """The requirements stage: what CODE alone can decide about `posting`, with no model.

    The title gates and the location gate, then sponsorship and citizenship where the
    posting's wording is plain and no other sentence is left to read (`split_evidence`). What
    needs reading (degree, clearance, pay, any other sentence about sponsorship) is asked in the
    triage call, and `check_answers` decides it there.

    Returns `{"requirements": {...}, "disqualified": bool, "disqualification_reason": str}`.
    """
    result = deterministic_gate(posting, candidate)
    if result["disqualified"] or not _needs_sponsorship(candidate):
        return result
    evidence = split_evidence(str(posting.get("description") or ""))
    if not evidence["asked"] and not evidence["citizenship"]:
        _record(result, "authorization", *_authorization({}, evidence))
    return result


def _record(result: dict, key: str, passed: bool, note: str) -> None:
    result["requirements"][key] = {"pass": passed, "note": note}
    if not passed:
        prior = result["disqualification_reason"]
        reason = f"{key}: {note}" if note else key
        result["disqualified"] = True
        result["disqualification_reason"] = f"{prior}; {reason}" if prior else reason


def check_answers(answers: dict, *, posting: dict, candidate: dict, evidence: dict,
                  salary_range: tuple[int, int] | None) -> dict:
    """The requirements the triage call answered facts for, in the shape of
    `evaluate_requirements`. The model says what the posting states; CODE compares it with the
    candidate, and every doubt the text itself raises turns a cut into a keep.

    `answers` holds only what was asked: `degree` (a rank word), `clearance`,
    `sponsorship` (one label per `evidence["asked"]`), `citizenship`, and `salary_range`, the
    stated range the model picked (None: no range is the pay)."""
    result = {"requirements": {}, "disqualified": False, "disqualification_reason": ""}
    text = f"{posting.get('description') or ''}\n{posting.get('job_title') or ''}"
    if "degree" in answers:
        _record(result, "degree", *_check_degree(answers["degree"], candidate["highest_degree"], text))
    if _needs_sponsorship(candidate):
        _record(result, "authorization", *_authorization(answers, evidence))
    if "clearance" in answers:
        needed = answers["clearance"] == "required"
        _record(result, "clearance", not needed, "requires security clearance" if needed else "")
    if salary_range is not None:
        pay = check_salary(*salary_range, candidate["min_base_salary"], text, posting.get("location"))
        if pay is not None:     # else the text leaves a doubt: no verdict on salary
            _record(result, "salary", *pay)
    return result


def _authorization(answers: dict, evidence: dict) -> tuple[bool, str]:
    """A refusal of sponsorship, else a bar on citizenship. An offer anywhere outranks both: the
    two only co-occur when the posting says whom it can sponsor."""
    asked = evidence["asked"]
    labels = answers.get("sponsorship", [])
    if ("offers" in labels or len(labels) != len(asked)
            or any(_offers_sponsorship(s.lower()) for s in asked)):
        return True, ""
    if evidence["refused"]:
        return False, _NO_SPONSORSHIP_NOTE + _BY_PHRASE
    if any(label == "refuses" and not _not_really_a_refusal(s.lower())
           for label, s in zip(labels, asked)):
        return False, _NO_SPONSORSHIP_NOTE
    if evidence["citizens_only"]:
        return False, _CITIZENS_ONLY_NOTE + _BY_PHRASE
    if answers.get("citizenship") == "yes":
        return False, _CITIZENS_ONLY_NOTE
    return True, ""


# "or equivalent (experience)", "in lieu of a degree": the posting takes a person without it.
_DEGREE_OR_EXPERIENCE = re.compile(
    r"(?:ph\.?\s?d|doctora|master|bachelor|\bB\.?[AS]\b|\bM\.?S\b|degree|diploma)[^;\n]{0,80}?"
    r"(?:\bor\s+(?:an?\s+)?(?:\w+\s+){0,2}equivalent\b(?!\s+(?:degree|ph|doctor))"
    r"|\bin\s+lieu\s+of"
    r"|\bor\s+(?:\w+\s+){0,2}(?:industry|practical|work|professional|relevant)\s+experience)",
    re.IGNORECASE)


# The degree question's answers, by rank (profile_vocabulary.DEGREE_RANK).
DEGREE_ANSWERS = ("none", "high_school", "associate", "bachelor", "master", "phd")
_RANK_OF = {degree: rank for rank, degree in DEGREE_RANK.items()}


def _check_degree(required: str, held: str, text: str) -> tuple[bool, str]:
    """Fail only when the lowest degree the posting accepts is above the one held, and no
    sentence takes experience in its place."""
    rank = DEGREE_ANSWERS.index(required)
    if rank <= _RANK_OF[held] or any(_DEGREE_OR_EXPERIENCE.search(s) for s in _line_sentences(text)):
        return True, ""
    return False, f"requires {DEGREE_RANK[rank]}"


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
    r"|\bmay(?:,?\s+but\s+(?:is|are)\s+not\s+obligated\s+to,?"
    r"|\s+(?!not\b|need|requir)\w+)?\s+sponsor",
    re.IGNORECASE)
_NEGATION = re.compile(r"\b(?:not|never|cannot|can't|won't|unable|no)\b|n't", re.IGNORECASE)
_PREFERENCE_ONLY = re.compile(
    r"(?:prioritiz\w*|prefer\w*|ideally)[^.]{0,80}"
    r"(?:sponsor|visa|right to work|work authoriz|work authoris)",
    re.IGNORECASE)
# "may not be able to support H-1B sponsorship", "applicants may inquire about sponsorship": not a no.
_LEFT_OPEN = re.compile(r"\bmay\s+not\s+be\s+able\s+to\b|\binquire\s+about\s+(?:visa\s+)?sponsorship",
                        re.IGNORECASE)
_NO_SPONSORSHIP_NOTE = "no visa sponsorship offered"
_CITIZENS_ONLY_NOTE = "open to U.S. citizens or permanent residents only"
# Every cut code makes by a plain wording says so: counting them is the watch on the wordings.
_BY_PHRASE = " (matched by phrase)"
# A `sponsor` sentence is about a visa only with such wording within one sentence of it (#576).
# Without it the word is an executive sponsor, a sponsored event or a plan sponsor, and the
# local model labelled some of those `refuses`. "V isa" is a broken word seen on live boards.
_VISA_CONTEXT = re.compile(
    r"(?i:\bv\s?isas?\b|immigra|\bh-?1-?b\b|work(?:ing)?\s+(?:authori[sz]|permit|eligib|rights?\b)"
    r"|employment\s+(?:authori[sz]|eligib|based)"
    r"|authori[sz](?:ed|ation)\s+to\s+(?:work|be employed)"
    r"|(?:eligib\w*|able|right|permitted|legally|lawfully)\s+to\s+work|green[\s-]?card|citizen"
    r"|permanent\s+residen|work\s+in\s+the\s+(?:u\.?s|united states))"
    r"|\b(?:OPT|CPT)\b")
# Code decides a sentence only when the WHOLE sentence, normalised by `_whole`, is one of
# these templates (#576), each a shape the refusals and bars of the 26,853-posting pool take.
# Every slot is a closed word list; there is no free gap. Anything else, however plain it looks,
# is the model's: a search anywhere in the sentence cut hedges, offers and refusals scoped to a
# group, and every exclusion added to it left another hole. Recall is the price.
_USA = r"(?:u\.?s\.?a?|united\s+states)"
_ROLE = r"(?:this|the)\s+(?:role|position|posting|job|opening)"
_FOR_ROLE = r"(?:\s+for\s+" + _ROLE + r")?"
_AT_THIS_TIME = r"(?:\s+at\s+this\s+time)?"
_NOW_OR_LATER = (r"(?:,?\s+(?:now\s+or\s+in\s+the\s+future|(?:now|current(?:ly)?)\s+or\s+"
                 r"(?:in\s+the\s+)?future))?")
_KIND = r"(?:(?:visa|immigration|work\s+visa|employment\s+visa)\s+)?"
_SPONSOR_IT = (r"(?:(?:offer|provide)\s+" + _KIND + r"sponsorship|sponsor(?:\s+(?:work\s+)?visas)?)"
               + _FOR_ROLE + _AT_THIS_TIME + _NOW_OR_LATER)
_REFUSAL_TEMPLATES = re.compile(
    r"(?:please\s+note(?:\s+that)?,?\s+)?(?:unfortunately,?\s+)?(?:"
    r"(?:visa|immigration)\s+sponsorship\s+is\s+(?:currently\s+)?not\s+"
    r"(?:available|offered|provided)"
    + _FOR_ROLE + _AT_THIS_TIME
    + r"|no\s+(?:visa|immigration)\s+sponsorship\s+is\s+(?:available|offered|provided)" + _FOR_ROLE
    + r"|" + _ROLE + r"\s+(?:is\s+not\s+eligible\s+for|does\s+not\s+(?:offer|provide))\s+" + _KIND
    + r"sponsorship"
    + r"|(?:we\s+are|we're)\s+(?:currently\s+)?(?:unable|not\s+(?:currently\s+)?able)\s+to\s+"
    + _SPONSOR_IT
    + r"|(?:we|the\s+company|this\s+employer)\s+(?:(?:do|does|will|can)\s+not"
    r"|don't|doesn't|won't|can't|cannot)\s+(?:currently\s+)?" + _SPONSOR_IT
    + r"|(?:(?:applicants|candidates)\s+)?(?:must\s+be\s+)?(?:legally\s+)?"
    r"authori[sz]ed\s+to\s+work\s+in\s+"
    r"(?:the\s+" + _USA + r"|job\s+location)(?:\s+on\s+a\s+continuing\s+and\s+permanent\s+basis)?"
    r"\s+without\s+(?:the\s+need\s+for\s+)?"
    r"(?:(?:visa|employer|company|immigration)\s+)?"
    r"sponsorship" + _NOW_OR_LATER
    + r")",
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
_CLEARANCE_TOO = (r"(?:,?\s+and\s+(?:be\s+)?(?:eligible|able)\s+to\s+(?:apply\s+for|obtain)"
                  r"(?:\s+and\s+(?:maintain|hold))?\s+an?\s+(?:active\s+)?(?:u\.?s\.?\s+)?"
                  r"(?:government\s+)?"
                  r"(?:(?:top\s+)?secret\s+|ts/sci\s+)?(?:security\s+)?clearance)?")
_BECAUSE = (r"(?:,?\s+(?:due\s+to|pursuant\s+to)\s+"
            r"(?:program\s+requirements?|contractual\s+obligations"
            r"|federal\s+compliance\s+obligations))?")
_CITIZENSHIP_TEMPLATES = re.compile(
    r"(?:due\s+to\s+(?:the\s+nature\s+of\s+the\s+work|program\s+requirements),?\s+)?" + _USA
    + r"\s+citizen(?:ship)?\s+(?:is\s+)?(?:required|mandatory)" + _FOR_ROLE + _BECAUSE
    + r"|(?:(?:applicants|candidates?)\s+)?must\s+be\s+(?:an?\s+)?" + _USA
    + r"\s+(?:citizens?|persons?)"
    r"(?:\s+or\s+(?:an?\s+)?(?:(?:lawful\s+)?permanent\s+residents?|green\s+card\s+holders?))?"
    r"(?:\s+as\s+defined\s+by\s+itar)?" + _CLEARANCE_TOO
    + r"|(?:this\s+(?:role|position)\s+)?requires\s+" + _USA + r"\s+citizenship"
    + r"|" + _USA + r"\s+citizens\s+only",
    re.IGNORECASE)
_CITIZENSHIP_LEFT_OPEN = re.compile(
    r"\bif\b|\bunless\b|\bmay\b|\bmight\b|\bcertain\b|\bsome\b|\bprefer|\bplus\b|\bideal|\bdepend"
    r"|\bnot\b|n't|\bno\b|\b(?:positions?|roles?)\s+(?:that|which|requiring)|\bencourag|\bwelcome"
    r"|\bconsider|\bsponsor|\bvisa|\bauthori[sz]|\bpermit\b",
    re.IGNORECASE)
def _sentences(text) -> list[str]:
    """Split `text` into sentences without letting a known abbreviation end one."""
    t = " ".join(str(text or "").split())
    for a in _ABBREVS:                    # mask the dots so they can't end a sentence
        t = t.replace(a, a.replace(".", "\0"))
    return [s.replace("\0", ".") for s in _SENTENCE_END.split(t) if s.strip()]

# What in the sentence before or after may narrow, undo or add to it, so that code leaves it to
# the model: an exception ("That said, exceptional candidates can be considered"), any wording
# about authorization ("H-1B transfers are welcome", "Green card holders also qualify"), an
# opening ("also", "accept", "apply", "this applies"), a scope ("Cleared roles have these extra
# requirements", "For PhD candidates, we can"). A heading of requirements alone is no neighbour.
_NARROWING = re.compile(
    r"\bexcept|\bconsider|that\s+said|\bhowever\b|\bunless\b|\bonly\b|\bsome\b|\bcertain\b"
    r"|following|\balso\b|\baccept|\bqualif|\beligib|\bwelcome|\bappl(?:y|ies)\b"
    r"|\b(?:requirements?|extra|additional)\b|^\W*for\b[^,]*,"
    r"|sponsor|h-?1-?b|\b(?:TN|OPT|CPT|EAD)\b|transfer|green[\s-]?card|permanent\s+residen"
    r"|foreign\s+nationals?|\bholders?\b|export\s+licen|u\.?s\.?\s+persons?",
    re.IGNORECASE)

def _narrows(neighbour: str) -> bool:
    """May this neighbouring sentence or line narrow, undo or add to a template sentence?"""
    if _REQUIRED_HEADING.fullmatch(neighbour.strip(_BULLET).rstrip(": ")):
        return False
    return bool(_NARROWING.search(neighbour) or _VISA_CONTEXT.search(neighbour)
                or _CITIZENSHIP.search(neighbour))

_BULLET = " \t*#-\u2022\u00b7>"

def _narrowed(text) -> list[bool]:
    """For each sentence of `_line_sentences(text)`: may something around it narrow it to some
    roles, so that code must leave it to the model? True when the sentence before or after it
    may narrow, undo or add to it (`_narrows`), or the line above it is a label ("Interns", "Visa
    sponsorship:", a line of six words or fewer with no full stop) and not a heading of
    requirements, or the line above or the last colon heading names a scope."""
    marks, prev, heading = [], "", ""
    for line in str(text or "").splitlines():
        if not line.strip():
            continue
        head = prev.strip(_BULLET).rstrip()
        label = (bool(head) and not _REQUIRED_HEADING.fullmatch(head.rstrip(": "))
                 and (head.endswith(":") or (len(head.split()) <= 6 and head[-1] not in ".!?")))
        scoped = label or _narrows(prev) or _narrows(heading)
        marks += [scoped] * len(_sentences(line))
        prev = line
        if line.rstrip(" \t*").endswith(":"):
            heading = line
    sents = _line_sentences(text)
    return [m or any(_narrows(n) for n in sents[max(0, i - 1):i] + sents[i + 1:i + 2])
            for i, m in enumerate(marks)]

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
    """(centre sentence, window, narrowed by `_narrowed`) per retrieved `sponsor` sentence.
    Retrieved only with visa, immigration or work-authorization wording in the window (#576),
    or a plain offer, so an unrelated sense never reaches the model, and
    no offer is lost."""
    sents, scopes = _line_sentences(description), _narrowed(description)
    hits = []
    for i, s in enumerate(sents):
        if not _SPONSOR.search(s):
            continue
        window = " ".join(sents[max(0, i - 1):i + 2])
        if _VISA_CONTEXT.search(window) or _offers_sponsorship(s.lower()):
            hits.append((s, window, scopes[i]))
    return hits

def _whole(sentence: str) -> str:
    """The sentence a template must match whole: no bullet, no full stop, one space."""
    return " ".join(sentence.replace("\u2019", "'").strip(_BULLET).rstrip(" .;!").split())

def _refused_by_code(sentence: str, window: str, narrowed: bool = False) -> bool:
    """Is this sentence, whole, a plain refusal with nothing around it that may narrow it? The
    two keep-direction vetoes read the window, as they do over a `refuses` label."""
    return (not narrowed and bool(_REFUSAL_TEMPLATES.fullmatch(_whole(sentence)))
            and not _not_really_a_refusal(window.lower().replace("\u2019", "'")))

def _citizens_only_by_code(sentence: str, following: str = "", narrowed: bool = False) -> bool:
    """Is this sentence, whole, a U.S. status stated as a hard condition, with nothing around
    it that may narrow it? The sentence after it may also undo it ("This is not required")."""
    return (not narrowed and bool(_CITIZENSHIP_TEMPLATES.fullmatch(_whole(sentence)))
            and not _CITIZENSHIP_LEFT_OPEN.search(following.replace("\u2019", "'")))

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
    """(centre sentence, window, narrowed by `_narrowed`) per retrieved citizenship sentence; see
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
    scopes = _narrowed(description)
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

def _not_really_a_refusal(text: str) -> bool:
    """Keep-direction vetoes over a snippet the model labelled `refuses`.

    Both can only overturn a refusal, never create one, so a wrong veto sends a posting on
    to triage while the error it prevents silently deletes a job.
    """
    return bool(_offers_sponsorship(text) or _PREFERENCE_ONLY.search(text) or _LEFT_OPEN.search(text))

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
