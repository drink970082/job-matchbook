"""Standalone requirements prompt resources and rendering; no legacy fit prompt imports."""
from __future__ import annotations

import re
from pathlib import Path

_DIR = Path(__file__).resolve().parents[1] / "prompts"
_SECTION = re.compile(r"^@@ +(\w+)\s*$", re.MULTILINE)

def _sections(filename: str) -> dict[str, str]:
    text = (_DIR / filename).read_text(encoding="utf-8")
    marks = list(_SECTION.finditer(text))
    out: dict[str, str] = {}
    for i, mark in enumerate(marks):
        end = marks[i + 1].start() if i + 1 < len(marks) else len(text)
        out[mark.group(1)] = text[mark.end():end].strip("\n")
    return out

_prompt = _sections("requirements_stage.txt")
# The example answer names `salary` only when the candidate has a minimum: without one the
# prompt and the schema ask nothing about pay (#491).
_HEADER = _prompt["requirements_header"] + "\n"
REQUIREMENTS_HEADER: str = _HEADER.replace("{salary_example}", "")
REQUIREMENTS_HEADER_WITH_SALARY: str = _HEADER.replace("{salary_example}", _prompt["salary_example"])
REQUIREMENTS_LIST_HEADER: str = _prompt["requirements_list_header"]
REQUIREMENTS_C_DEGREE: str = _prompt["c_degree"]
REQUIREMENTS_C_AUTHORIZATION: str = _prompt["c_authorization"]
REQUIREMENTS_C_CLEARANCE: str = _prompt["c_clearance"]
REQUIREMENTS_C_SALARY: str = _prompt["c_salary"]
REQUIREMENTS_FOOTER: str = _prompt["requirements_footer"]

# The most of a description the requirements stage sends, on every provider.
MAX_DESCRIPTION_CHARS = 16384

def truncate(text: str, max_chars: int, label: str = "description") -> str:
    """Cap a blob so it can't blow the context window.

    Ollama silently drops tokens past its context window; a visible marker is better than a
    half-read JD (or résumé) judged as if complete. `label` names what was cut so a
    truncated résumé and a truncated JD are distinguishable in the prompt.
    """
    if max_chars > 0 and len(text) > max_chars:
        return text[:max_chars] + f"\n\n…[{label} truncated to fit context]"
    return text

def job_block(posting: dict) -> str:
    """The JOB section of the requirements prompt: title, company, location, description."""
    description = truncate(str(posting.get("description", "")), MAX_DESCRIPTION_CHARS)
    header = f"=== JOB: {posting.get('job_title', '')} at {posting.get('company_name', '')} ===\n"
    location = str(posting.get("location") or "").strip() or "(not specified)"
    return f"{header}Location: {location}\n{description}\n"

def candidate_block(candidate, sponsorship_snippets=()) -> str:
    """Render the hard-requirement checklist for the requirements call, or '' if nothing
    is configured. Each configured structured field becomes one clause keyed to a
    "requirements" key the model returns a fact under (prose lives in prompts/requirements_stage.txt).
    Only control flow + layout live here.

    `sponsorship_snippets` are the `sponsor` sentences CODE already retrieved from the
    JD. They are rendered numbered under the authorization clause, and the model labels
    them — it is never asked to find them. With **no snippets the clause is omitted
    entirely**: there is nothing to classify, so asking would only invite an answer
    about text that is not there.
    """
    if not candidate:
        return ""
    degree = str(candidate.get("highest_degree") or "").strip()
    auth = str(candidate.get("work_authorization") or "").strip()
    clearance = str(candidate.get("security_clearance") or "").strip()

    # The structured clauses are pure extraction instructions (the model reports a
    # JOB fact; code compares it to the candidate config), so they carry no {value}.
    clauses: list[str] = []
    if degree:
        clauses.append(REQUIREMENTS_C_DEGREE)
    if auth and sponsorship_snippets:
        numbered = "\n".join(f"  {n}. {s}"
                             for n, s in enumerate(sponsorship_snippets, 1))
        clauses.append(REQUIREMENTS_C_AUTHORIZATION + "\n" + numbered)
    if clearance:
        clauses.append(REQUIREMENTS_C_CLEARANCE)
    if candidate.get("min_base_salary") is not None:
        clauses.append(REQUIREMENTS_C_SALARY)

    if not clauses:
        return ""
    lines = ["", REQUIREMENTS_LIST_HEADER, *clauses, REQUIREMENTS_FOOTER]
    return "\n".join(lines) + "\n"

REQUIREMENTS_SCHEMA = {
    "type": "object",
    "properties": {
        "requirements": {
            "type": "object",
            "properties": {
                "degree": {
                    "type": "object",
                    "properties": {
                        "degree_levels": {"type": ["array", "null"],
                                          "items": {"type": "string"}},
                        "degree_required": {"type": ["boolean", "null"]},
                    },
                    "required": ["degree_levels", "degree_required"],
                    "additionalProperties": False,
                },
                "authorization": {
                    "type": "object",
                    "properties": {
                        # One label per numbered snippet CODE supplied, in order. The
                        # enum is enforced in `_check_authorization` rather than here:
                        # the ollama adapter ignores the schema entirely, so a
                        # code-side check is the only one that holds on every backend.
                        "sponsorship_labels": {"type": ["array", "null"],
                                               "items": {"type": "string",
                                                         "enum": ["refuses", "offers",
                                                                  "neither"]}},
                    },
                    "required": ["sponsorship_labels"],
                    "additionalProperties": False,
                },
                "clearance": {
                    "type": "object",
                    "properties": {"requires_clearance": {"type": ["boolean", "null"]}},
                    "required": ["requires_clearance"],
                    "additionalProperties": False,
                },
            },
            "required": ["degree", "authorization", "clearance"],
            "additionalProperties": False,
        },
    },
    "required": ["requirements"],
    "additionalProperties": False,
}

# The words are enforced in `salary.stated_range` too, as the authorization labels are.
_SALARY_FACTS = {
    "type": "object",
    "properties": {
        "minimum": {"type": ["number", "null"]},
        "maximum": {"type": ["number", "null"]},
        "period": {"type": "string", "enum": ["year", "month", "week", "day", "hour", "unknown"]},
        "currency": {"type": "string"},
        "pay": {"type": "string", "enum": ["base", "total", "unknown"]},
    },
    "required": ["minimum", "maximum", "period", "currency", "pay"],
    "additionalProperties": False,
}
_facts = REQUIREMENTS_SCHEMA["properties"]["requirements"]
REQUIREMENTS_SCHEMA_WITH_SALARY = {**REQUIREMENTS_SCHEMA, "properties": {"requirements": {
    **_facts, "properties": {**_facts["properties"], "salary": _SALARY_FACTS},
    "required": [*_facts["required"], "salary"]}}}

def header_and_schema(candidate) -> tuple[str, dict]:
    """The prompt header and the response schema for this candidate."""
    if (candidate or {}).get("min_base_salary") is None:
        return REQUIREMENTS_HEADER, REQUIREMENTS_SCHEMA
    return REQUIREMENTS_HEADER_WITH_SALARY, REQUIREMENTS_SCHEMA_WITH_SALARY
