"""The candidate profile (#224): one `candidate_profile` row, the only candidate input.

Every stage reads its slice through `CandidateProfile`:

- fetch:   `title_include`, `title_exclude`, `max_age_days` (the search scope)
- requirements: `requirements_candidate()` (hard requirements + the derived highest degree)
- triage:  `triage_texts()` (background + preferences, and the committed question packs; the
           experience question is rendered with `max_required_years` and not asked without it)

The highest degree is DERIVED from the education rows (`highest_degree`); the web derives
it with the same rule (apps/web/src/lib/candidate-profile.ts), and both sides run
tests/fixtures/candidate-profile-cases.json.

The row is written only by the web (Settings, onboarding) and MCP's
set_candidate_profile; the worker never creates it.

Pure: no DB access here except `load`, which only reads the row via `db`.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

from . import db
from .profile_vocabulary import (DEGREE_RANK, LOWEST_ANNUAL_SALARY, VALID_SECURITY_CLEARANCE,
                                 VALID_WORK_AUTHORIZATION)

# Ranked lowest first; the vocabulary the web form offers (candidate-profile.ts DEGREES).
DEGREES = tuple(DEGREE_RANK[i] for i in sorted(DEGREE_RANK))

PACKS_DIR = Path(__file__).resolve().parent / "triage_packs"
# Where yoe-pack.json takes the user's maximum; the text may use it any number of times.
MAX_YEARS_SLOT = "{max_years}"
MAX_REQUIRED_YEARS = 60  # the field's upper bound (web: candidate-profile.ts MAX_YEARS)
MAX_BASE_SALARY = 10_000_000  # the field's upper bound (web: candidate-profile.ts MAX_SALARY)
LIST_FIELDS = ("title_include", "title_exclude", "locations", "target_roles", "open_to",
               "not_interested")
JSON_FIELDS = LIST_FIELDS + ("education", "experience")


class ProfileError(ValueError):
    """The stored row is malformed; the pass fails loudly rather than guessing."""


# --- derived fields ------------------------------------------------------------

def highest_degree(education) -> str:
    """The highest DEGREES value over the education rows; '' when there are none
    (the requirements stage then does not check degree)."""
    ranks = [DEGREES.index(e["degree"]) for e in education if e.get("degree") in DEGREES]
    return DEGREES[max(ranks)] if ranks else ""


def _js_number(x):
    x = float(x)
    return int(x) if x.is_integer() else x


# --- the row -------------------------------------------------------------------

@dataclass(frozen=True)
class CandidateProfile:
    title_include: tuple[str, ...] = ()
    title_exclude: tuple[str, ...] = ()
    max_age_days: int = 0
    locations: tuple[str, ...] = ()
    work_authorization: str = ""
    security_clearance: str = ""
    exclude_internships: bool = False
    exclude_contract: bool = False
    # The lowest annual base salary to accept, in USD. None = no salary check.
    min_base_salary: int | None = None
    education: tuple[dict, ...] = ()
    experience: tuple[dict, ...] = ()
    # The most years of experience a posting may require. None = no experience cut; 0 is a
    # real value: any required years are too many.
    max_required_years: int | None = None
    target_roles: tuple[str, ...] = ()
    open_to: tuple[str, ...] = ()
    not_interested: tuple[str, ...] = ()
    version: int = 1
    # The confirmation, from the same row read as the fields (#469): an edit confirmed
    # later does not confirm the profile a pass already loaded.
    confirmed_at: str | None = None

    @property
    def highest_degree(self) -> str:
        return highest_degree(self.education)

    def requirements_candidate(self) -> dict | None:
        """The requirements the user set, or None when none is set: the requirements stage
        then has nothing to check. Every key is always there; an unset one is blank, empty,
        False or None, and a text of spaces only counts as unset."""
        candidate = {"highest_degree": self.highest_degree,
                     "work_authorization": self.work_authorization,
                     "security_clearance": self.security_clearance,
                     "locations": list(self.locations),
                     "exclude_internships": self.exclude_internships,
                     "exclude_contract": self.exclude_contract,
                     "min_base_salary": self.min_base_salary}
        is_set = any(v.strip() if isinstance(v, str) else v for v in candidate.values())
        return candidate if is_set else None

    def triage_texts(self) -> dict | None:
        """The triage.INPUT_TEXTS (validated by triage.inputs_from_texts), or None when
        triage has nothing to judge against (no target role).
        `yoe_pack` is None when the experience question is not asked."""
        if not self.target_roles:
            return None
        packs = committed_packs(self.max_required_years)
        return {"profile_text": render_profile_text(self), "preference_pack": packs["preference_pack"],
                "yoe_pack": packs["yoe_pack"],
                "degree_text": f"Highest degree: {self.highest_degree or 'not stated'}."}


def committed_packs(max_required_years: int | None) -> dict:
    """The question packs, the same for every install (STAGES section 4.1).
    The experience pack holds the user's maximum, and is None without one."""
    def text(name):
        return (PACKS_DIR / name).read_text(encoding="utf-8")
    return {"preference_pack": text("preference-pack.json"),
            "yoe_pack": None if max_required_years is None else
            text("yoe-pack.json").replace(MAX_YEARS_SLOT, str(max_required_years))}


def render_profile_text(p: CandidateProfile) -> str:
    """The context the preference question reads: the profile's fields as JSON. The question
    names target_roles, open_to and not_interested, so each is there when it is empty too."""
    education = [{"degree": e["degree"], "field": e.get("field", "")} for e in p.education]
    experience = [{"title": e.get("title", ""), "company": e.get("company", ""),
                   "years": _js_number(e.get("years") or 0)} for e in p.experience]
    return json.dumps({"target_roles": list(p.target_roles), "open_to": list(p.open_to),
                       "not_interested": list(p.not_interested),
                       "education": education, "experience": experience},
                      indent=2, ensure_ascii=False)


def _str_list(value, name: str) -> tuple[str, ...]:
    if not isinstance(value, list) or not all(isinstance(x, str) for x in value):
        raise ProfileError(f"candidate_profile.{name} must be a JSON list of strings")
    return tuple(x for x in (s.strip() for s in value) if x)


def _rows(value, name: str) -> list[dict]:
    if not isinstance(value, list) or not all(isinstance(x, dict) for x in value):
        raise ProfileError(f"candidate_profile.{name} must be a JSON list of objects")
    return value


def _json(raw, name: str):
    try:
        return json.loads(raw) if isinstance(raw, str) else raw
    except ValueError:
        raise ProfileError(f"candidate_profile.{name} is not valid JSON") from None


def _only_keys(entry: dict, field: str, keys: tuple[str, ...]) -> None:
    extra = sorted(set(entry) - set(keys))
    if extra:
        raise ProfileError(f"candidate_profile.{field}: an entry takes only {', '.join(keys)} "
                           f"(got {', '.join(extra)})")


def _word(row: dict, name: str, words: tuple[str, ...]) -> str:
    value = str(row.get(name) or "").strip().lower()
    if value and value not in words:
        raise ProfileError(f"candidate_profile.{name} {value!r} is not one of {words}")
    return value


def from_row(row: dict) -> CandidateProfile:
    """Parse and validate a stored row (a sqlite3.Row as dict). Raises ProfileError on a
    malformed or off-vocabulary value: the requirements stage compares work authorization and
    clearance with one value each and the degree by rank, so a bad value must fail the pass,
    not disable a check. The two are trimmed and lowercased here, so every reader gets the
    exact word."""
    lists = {k: _str_list(_json(row.get(k, "[]"), k), k) for k in LIST_FIELDS}
    education = []
    for e in _rows(_json(row.get("education", "[]"), "education"), "education"):
        _only_keys(e, "education", ("degree", "field"))
        if e.get("degree") not in DEGREES:
            raise ProfileError(f"candidate_profile.education degree {e.get('degree')!r} is not "
                               f"one of {DEGREES}")
        education.append({"degree": e["degree"], "field": str(e.get("field") or "")})
    experience = []
    for e in _rows(_json(row.get("experience", "[]"), "experience"), "experience"):
        _only_keys(e, "experience", ("title", "company", "years"))
        years = e.get("years", 0)
        if isinstance(years, bool) or not isinstance(years, (int, float)) or not 0 <= years <= 60:
            raise ProfileError("candidate_profile.experience years must be a number from 0 to 60")
        experience.append({"title": str(e.get("title") or ""), "company": str(e.get("company") or ""),
                           "years": years})
    max_years = row.get("max_required_years")
    if max_years is not None and (isinstance(max_years, bool) or not isinstance(max_years, int)
                                  or not 0 <= max_years <= MAX_REQUIRED_YEARS):
        raise ProfileError("candidate_profile.max_required_years must be empty or a whole number "
                           f"from 0 to {MAX_REQUIRED_YEARS}")
    min_salary = row.get("min_base_salary")
    if min_salary is not None and (isinstance(min_salary, bool) or not isinstance(min_salary, int)
                                   or not LOWEST_ANNUAL_SALARY <= min_salary <= MAX_BASE_SALARY):
        raise ProfileError("candidate_profile.min_base_salary must be empty or a whole number "
                           f"from {LOWEST_ANNUAL_SALARY} to {MAX_BASE_SALARY}")
    return CandidateProfile(
        **lists, max_age_days=int(row.get("max_age_days") or 0),
        work_authorization=_word(row, "work_authorization", VALID_WORK_AUTHORIZATION),
        security_clearance=_word(row, "security_clearance", VALID_SECURITY_CLEARANCE),
        exclude_internships=bool(row.get("exclude_internships")),
        exclude_contract=bool(row.get("exclude_contract")), min_base_salary=min_salary,
        education=tuple(education), experience=tuple(experience),
        max_required_years=max_years, version=int(row.get("version") or 1),
        confirmed_at=row.get("confirmed_at") or None)


def load(conn) -> CandidateProfile | None:
    row = db.get_candidate_profile(conn)
    return None if row is None else from_row(row)
