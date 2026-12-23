#!/usr/bin/env python
"""Accuracy eval for the requirement questions triage asks — READ-ONLY, never writes the DB.

The gate `triage_packs/questions.json` needs. A clause shipped on inspection alone ran a clearance
check 83% wrong for four days (2026-07-27): a wrong cut stores an ordinary verdict, so
nothing but an eval surfaces it.

Reuses the production path (`triage.judge` for openrouter-native, `triage.judge_extract` for a
language model), so each row is one call with every question a pass would ask it, the preference
one included. Draws each golden row K=3x, and judges the MAJORITY verdict for the
requirement that row was drawn for against a hand-labeled JD FACT. An answer the provider got
wrong in form keeps the posting, as in a pass, and is counted in the report.

WHAT IT GATES, and only this: **zero false disqualification.** A row whose golden fact
carries no bar for the eval candidate must never come back disqualified — in any draw,
not just the majority. That direction is the expensive one: a discarded posting is
reviewed by nobody, while a MISS stays in front of the human. So
**recall is reported, never gated**, and so is flip rate.

Rows with `gate: false` are drawn and reported but excluded from the gate — their label
is genuinely ambiguous (see the corpus `_readme`), and a gate is worthless if it is
argued with.

The gate is meaningful only when eval-model == production-model, so the backend is
`REQUIREMENTS_EVAL_BACKEND` (and `REQUIREMENTS_EVAL_MODEL` /
`REQUIREMENTS_EVAL_OLLAMA_MODEL`), set to what production runs; an `api` backend also reads
`PROVIDER_API_BASE_URL` and `PROVIDER_API_KEY`, `openrouter-native` reads `OPENROUTER_API_KEY`,
and `ollama` reads `OLLAMA_HOST`, from this tool's environment (the worker reads none of them). There is no default
backend (#252): unset, the tool exits 2. The reasoning effort is the worker's default unless
`REQUIREMENTS_EVAL_EFFORT` names another, never the CLI's own. `REQUIREMENTS_EVAL_BACKEND=ollama` is free.

The salary check (#491) runs only with `REQUIREMENTS_EVAL_MIN_SALARY` set, as it does for a
profile with a minimum: without it nothing is asked about pay and rows drawn for `salary`
are skipped, so a change of the salary question owes a run with it and one without. With it every
row that writes a pay range below the minimum is asked about pay, whatever it was drawn for. Its label is `salary_top` in the row's
`facts`: the top of the annual base pay in USD the excerpt states over every level and place, or
null when it states none that may cut (no salary, one figure, an open upper end, hourly pay,
total compensation, another currency). The synthetic rows of tests/fixtures/salary_cases.jsonl
run beside the corpus, through the same provider.

A run with a minimum is NOT MEASURED (exit 2), never a pass, when no row could be cut on salary or
none of those was, and while a corpus row names pay or was cut on salary and has no such label. The report says how many rows could have been cut on
salary and were, and lists each range the model misread, also where the code's checks of the
text kept the posting anyway.

Corpus: apps/worker/eval/screen_golden.jsonl — real postings, EXCERPTS only (the repo is
public). Its `_readme` carries the rebuild query and the labeling rules.

Run:  REQUIREMENTS_EVAL_BACKEND=ollama PYTHONPATH=. python3 tools/requirements_eval.py  # LIVE (free: local Ollama)
      PYTHONPATH=. python3 tools/requirements_eval.py --selftest # free, hermetic gate-logic check
      make eval-requirements
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections import Counter
from dataclasses import replace
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "apps" / "worker"))
from ats_worker import profile, triage  # noqa: E402
from ats_worker.providers import PROVIDERS, make_extractor  # noqa: E402
from ats_worker.requirements import engine as requirements_engine  # noqa: E402  (needs apps/worker on the path)
from ats_worker.requirements import salary  # noqa: E402
from ats_worker.settings import DEFAULT_EFFORT, EFFORT_VALUES  # noqa: E402

K = 3
GOLDEN = ROOT / "apps/worker/eval/screen_golden.jsonl"
SALARY_CASES = ROOT / "apps/worker/tests/fixtures/salary_cases.jsonl"
_CURRENCY = re.compile(r"[$\u20ac\u00a3]\s?\d|\bUSD\b")
# Overridable so two backends can be A/B'd CONCURRENTLY. They otherwise race on one file:
# on 2026-07-31 two runs of this tool overwrote each other's report, and a third process
# read the survivor as its own result. A backend comparison is the normal use of this
# tool, so the shared default path is a footgun rather than a convenience.
OUT = Path(os.environ.get("REQUIREMENTS_EVAL_OUT") or ROOT / "apps/worker/eval/last_screen_run.md")

# The eval candidate. FIXED here rather than read from the stored profile: the golden labels are
# JD facts, and turning a fact into a verdict needs a stable constraint to compare against
# — reading the operator's live profile would make the gate's meaning drift with it.
# `exclude_internships` is deliberately OFF: several corpus rows are intern postings, and
# the deterministic title gate would disqualify them before the requirement under test
# ever ran. `location` is likewise neutralized by the synthetic posting below.
CANDIDATE = profile.CandidateProfile(
    target_roles=("Software engineer",), open_to=("Data engineer",), not_interested=("Sales",),
    education=({"degree": "master's", "field": "Computer Science"},),
    work_authorization="needs visa sponsorship", security_clearance="none")
# The location of a row that has none. CANDIDATE lists no places, so no location is gated; a
# row's own one reaches the prompt and the salary check, which read a bare "$" by it.
LOCATION = "Remote"


# --- turning a labeled JD FACT into "is this a bar for CANDIDATE?" ---------

def fact_is_a_bar(drawn_for: str, facts: dict, minimum: int | None = None) -> bool | None:
    """Does the labeled fact disqualify CANDIDATE, with `minimum` as its minimum salary?
    None = not assertable."""
    if drawn_for == "salary":
        if minimum is None or "salary_top" not in facts:
            return None
        return facts["salary_top"] is not None and facts["salary_top"] < minimum
    if drawn_for == "clearance":
        return bool(facts.get("requires_clearance"))
    if drawn_for == "degree":
        required = facts.get("required_degree")
        if required in (None, "unclear"):
            return None
        return profile.DEGREES.index(required) > profile.DEGREES.index(CANDIDATE.highest_degree)
    if drawn_for == "sponsorship":
        label = facts.get("sponsorship")
        if label is None:
            return None
        return label == "refuses"
    return None


# The requirements verdict key each requirement lands under in `out["requirements"]`.
VERDICT_KEY = {"clearance": "clearance", "degree": "degree",
               "sponsorship": "authorization", "salary": "salary"}

# The vocabulary a row labeled as a BAR must contain for that label to be supportable by
# the text handed to the model. Checked in `--selftest`, and it is a check on the CORPUS,
# not on the model: a row whose excerpt cannot support its own label is a guaranteed miss
# for any model or prompt, so every recall figure computed over it is meaningless. Four
# IMC rows were exactly that — golden `refuses`, excerpts truncated at the `_readme` cap
# before the refusal sentence, no sponsorship word anywhere in them.
#
# Only the BAR direction is asserted. A `no bar` row legitimately contains nothing: for
# clearance and sponsorship, absence of the vocabulary IS the evidence of no bar.
#
# `clearance` reuses the production floor's own tokens (`requirements.CLEARANCE_TOKENS`) because
# that regex is what decides whether the check may fire at all. The other two are stated
# here rather than borrowed: the sponsorship set is deliberately WIDER than the production
# retrieval vocabulary (`sponsor` alone), since a bar phrased without that word is a
# pinned, accepted recall loss — a corpus premise the eval measures, not a corpus defect.
BAR_VOCAB = {
    "clearance": requirements_engine.CLEARANCE_TOKENS,
    "sponsorship": re.compile(
        r"sponsor|visa|citizen|authoriz|right to work|immigration|work permit|"
        r"green card|permanent resident|\bh-?1b\b|\bead\b|opt\b", re.IGNORECASE),
    # A bar for CANDIDATE (Master's) means a doctorate is required, so "degree" or
    # "bachelor's" alone cannot support the label — it has to name the doctorate.
    "degree": re.compile(r"ph\.?\s?d|doctora|d\.?phil", re.IGNORECASE),
}


def unsupportable_bars(rows: list[dict]) -> list[tuple]:
    """Corpus rows labeled as a bar whose own text carries none of that requirement's
    vocabulary. Returns `(id, drawn_for, excerpt_len)` for each — a corpus defect."""
    bad = []
    for r in rows:
        if fact_is_a_bar(r["drawn_for"], r["facts"]) is not True:
            continue
        if not r.get("gate", True):
            continue
        evidence = f"{r.get('title') or ''} {r.get('excerpt') or ''}"
        if not BAR_VOCAB[r["drawn_for"]].search(evidence):
            bad.append((r["id"], r["drawn_for"], len(r.get("excerpt") or "")))
    return bad


def measured_bar(checked: dict, drawn_for: str) -> bool:
    """Did the requirements stage disqualify on THIS requirement? A requirement that recorded no
    verdict at all is not a disqualification — it is a miss."""
    entry = (checked.get("requirements") or {}).get(VERDICT_KEY[drawn_for])
    if not isinstance(entry, dict) or "pass" not in entry:
        return False
    return not entry["pass"]


def names_pay(text: str) -> bool:
    """Whether a row needs a `salary_top` label: a currency sign with a figure, or a figure the size
    of a year's pay written as money ("Salary 80,000 to 95,000", "80-95K")."""
    return bool(_CURRENCY.search(text)) or any(
        salary.LOWEST_ANNUAL_SALARY <= value <= 1_000_000 and salary._is_money(m, text)
        for value, m in salary._figures(text))


def picked_top(out: dict, posting: dict) -> int | None:
    """The top of the written range the model picked as the base pay; None when it picked none."""
    n = out["result"].get("salary", "").removeprefix("range_")
    return salary.written_ranges(posting["description"])[int(n) - 1][1] if n.isdigit() else None


def posting_of(row: dict) -> dict:
    return {"job_title": row["title"], "company_name": row["company"],
            "description": row["excerpt"], "location": row.get("location") or LOCATION}


# --- judging ---------------------------------------------------------------

def judge(row: dict, draws: list[bool], minimum: int | None = None) -> dict:
    """One row's result. `false_disq` is the gate: golden says no bar, and AT LEAST ONE
    draw disqualified. Any-draw, not majority — a check that discards a good posting one
    time in three is not a passing check."""
    golden = fact_is_a_bar(row["drawn_for"], row["facts"], minimum)
    majority = sum(draws) > len(draws) / 2
    return {
        "id": row["id"], "drawn_for": row["drawn_for"], "company": row["company"],
        "title": row["title"], "gate": bool(row.get("gate", True)),
        "golden": golden, "draws": draws, "majority": majority,
        "flipped": len(set(draws)) > 1,
        "false_disq": golden is False and any(draws),
        "miss": golden is True and not majority,
        "note": row.get("note", ""),
    }


def summarize(results: list[dict]) -> dict:
    gated = [r for r in results if r["gate"] and r["golden"] is not None]
    false_disq = [r for r in gated if r["false_disq"]]
    bars = [r for r in gated if r["golden"] is True]
    hit = [r for r in bars if r["majority"]]
    salary_rows = [r for r in gated if r["drawn_for"] == "salary"]
    recall_by: dict[str, list[bool]] = {}
    for r in bars:
        recall_by.setdefault(r["drawn_for"], []).append(r["majority"])
    return {
        "rows": len(results), "gated": len(gated),
        "false_disq": false_disq,
        "salary_bars": [r for r in salary_rows if r["golden"]],
        "salary_kept": [r for r in salary_rows if not r["golden"]],
        "recall_n": len(hit), "recall_d": len(bars), "recall_by": recall_by,
        "flips": [r for r in results if r["flipped"]],
        "salary_cut": sum(r["majority"] for r in salary_rows if r["golden"]),
        "passed": not false_disq,
    }


# --- report ----------------------------------------------------------------

def not_measured(summary: dict, meta: dict) -> list[str]:
    """Why a run with a minimum proves nothing about salary: no false cut is no result when nothing
    was cut that should be, or when a row has no label to judge it by."""
    if meta.get("minimum") is None:
        return []
    why = []
    if not summary["salary_bars"]:
        why.append("no row could be cut on salary at this minimum")
    elif not summary["salary_cut"]:
        why.append("none of the rows that could be cut on salary was")
    if meta.get("unlabelled"):
        why.append("rows with pay and no `salary_top` label, listed below")
    return why


def render(results: list[dict], summary: dict, meta: dict) -> str:
    why = not_measured(summary, meta)
    verdict = "FAIL" if not summary["passed"] else "NOT MEASURED" if why else "PASS"
    recall = (f"{summary['recall_n']}/{summary['recall_d']} "
              f"({100 * summary['recall_n'] / summary['recall_d']:.0f}%)"
              if summary["recall_d"] else "n/a")
    lines = [
        f"# requirements eval — {verdict}",
        "",
        f"- backend `{meta['backend']}` model `{meta['model']}`" + (f" effort `{meta['effort']}`" if meta.get("effort") else "") + f", K={K}",
        (f"- minimum salary {meta['minimum']:,}: {len(summary['salary_bars'])} rows could be cut on "
         f"salary, {summary['salary_cut']} were; "
         f"{len(summary['salary_kept'])} may not be, {sum(any(r['draws']) for r in summary['salary_kept'])} "
         f"were; {len(meta['misreads'])} misread by the model"
         if meta.get("minimum") is not None else
         f"- no minimum salary: pay is not asked about, {meta.get('skipped', 0)} salary rows skipped"),
        *(f"- salary not measured: {reason}" for reason in why),
        f"- {summary['rows']} results, {summary['gated']} gate-eligible",
        f"- **false disqualification: {len(summary['false_disq'])} — this is the gate**",
        f"- recall (reported, NOT gated): {recall}" + "".join(
            f"; {k} {sum(hits)}/{len(hits)}" for k, hits in sorted(summary["recall_by"].items())),
        f"- flip (any draw disagreed): {len(summary['flips'])}",
        f"- draws with an unusable answer, each kept: {meta.get('unusable', 0)}",
        "",
    ]
    if summary["false_disq"]:
        lines += ["## False disqualifications — every one of these deletes a real job", ""]
        lines += ["| id | req | company | title | draws | golden fact | note |",
                  "|---|---|---|---|---|---|---|"]
        for r in summary["false_disq"]:
            lines.append(f"| {r['id']} | {r['drawn_for']} | {r['company']} | "
                         f"{r['title'][:44]} | {''.join('X' if d else '.' for d in r['draws'])} "
                         f"| no bar | {r['note'][:60]} |")
        lines.append("")
    if meta.get("unlabelled"):
        lines += ["## Rows that name pay, or were cut on salary, with no `salary_top` "
                  "label", ""]
        lines += [f"- {row_id}{': ' + note if note else ''}" for row_id, note in meta["unlabelled"]]
        lines.append("")
    if meta.get("misreads"):
        lines += ["## Salary misread by the model - reported, not gated (a cut it caused is above)",
                  "", "| id | labelled top | top read, per draw |", "|---|---|---|"]
        lines += [f"| {row_id} | {want} | {', '.join(map(str, read))} |"
                  for row_id, want, read in meta["misreads"]]
        lines.append("")
    misses = [r for r in results if r["miss"] and r["gate"]]
    if misses:
        lines += ["## Misses — reported, not gated (each stays in front of the human)", ""]
        lines += ["| id | req | company | title | note |", "|---|---|---|---|---|"]
        for r in misses:
            lines.append(f"| {r['id']} | {r['drawn_for']} | {r['company']} | "
                         f"{r['title'][:44]} | {r['note'][:60]} |")
        lines.append("")
    lines += ["## Every row", "",
              "| id | req | gate | golden | draws | maj | company | title |",
              "|---|---|---|---|---|---|---|---|"]
    for r in results:
        golden = {True: "bar", False: "no bar", None: "—"}[r["golden"]]
        lines.append(
            f"| {r['id']} | {r['drawn_for']} | {'y' if r['gate'] else 'n'} | {golden} "
            f"| {''.join('X' if d else '.' for d in r['draws'])} "
            f"| {'X' if r['majority'] else '.'} | {r['company']} | {r['title'][:44]} |")
    return "\n".join(lines) + "\n"


# --- live run --------------------------------------------------------------

def load_golden(path: Path | None = None) -> list[dict]:
    rows = []
    for line in (path or GOLDEN).read_text().splitlines():
        if not line.strip():
            continue
        d = json.loads(line)
        if "_readme" in d:
            continue
        rows.append(d)
    return rows


def salary_minimum(raw: str | None) -> int | None:
    """REQUIREMENTS_EVAL_MIN_SALARY as the profile takes it; unset or blank is no minimum."""
    return profile.from_row({"min_base_salary": int(raw)}).min_base_salary if (raw or "").strip() else None


def run_live() -> int:
    backend = os.environ.get("REQUIREMENTS_EVAL_BACKEND")
    if not backend:
        print("set REQUIREMENTS_EVAL_BACKEND to the backend production runs (there is no default; "
              "REQUIREMENTS_EVAL_BACKEND=ollama is free and local).", file=sys.stderr)
        return 2
    native = backend == "openrouter-native"
    if backend not in PROVIDERS and not native:
        print(f"REQUIREMENTS_EVAL_BACKEND must be one of {', '.join([*PROVIDERS, 'openrouter-native'])}",
              file=sys.stderr)
        return 2
    try:
        minimum = salary_minimum(os.environ.get("REQUIREMENTS_EVAL_MIN_SALARY"))
    except ValueError as exc:   # ProfileError is one
        print(f"REQUIREMENTS_EVAL_MIN_SALARY: {exc}", file=sys.stderr)
        return 2
    inputs = replace(CANDIDATE, min_base_salary=minimum).triage_inputs()
    import requests
    # This tool takes its provider, model and key from its own environment, never from the
    # stored settings: the model default is the one a pass uses (PROVIDERS), so
    # eval-model == production-model holds when the two names agree.
    model = os.environ.get("REQUIREMENTS_EVAL_OLLAMA_MODEL" if backend == "ollama"
                           else "REQUIREMENTS_EVAL_MODEL") or None
    effort = ((os.environ.get("REQUIREMENTS_EVAL_EFFORT") or DEFAULT_EFFORT)
              if not native and PROVIDERS[backend].effort else None)
    if effort is not None and effort not in EFFORT_VALUES:
        print(f"REQUIREMENTS_EVAL_EFFORT must be one of {', '.join(EFFORT_VALUES)}", file=sys.stderr)
        return 2
    if native:
        client = triage.OpenRouterClient(requests, os.environ.get("OPENROUTER_API_KEY", ""))
        model = client.resolve_model()

        def judge_posting(posting):
            return triage.judge(posting, inputs=inputs, post=client.post, resolved_model=model)
    else:
        extract = make_extractor(backend, env=dict(os.environ), http=requests, model=model, effort=effort)

        def judge_posting(posting):
            return triage.judge_extract(posting, inputs=inputs, extract=extract)
    # Name the model the run will ACTUALLY use. "{backend} default" is what a reader
    # diffs across A/B runs, and it names nothing.
    model = model or PROVIDERS[backend].default_model or f"{backend} default"

    corpus = load_golden()
    rows = ([r for r in corpus if r["drawn_for"] != "salary"] if minimum is None
            else corpus + load_golden(SALARY_CASES))
    results = []
    misreads, unlabelled, unusable = [], [], 0
    for n, row in enumerate(rows, 1):
        posting = posting_of(row)
        draws = []
        salary_draws, salary_note, tops = [], "", []
        for _ in range(K):
            try:
                out = judge_posting(posting)
            except triage.TriageError as exc:
                if exc.category != "invalid_response":
                    print(f"\n{exc.category} on row {row['id']} — a run against a dead provider "
                          "proves nothing.", file=sys.stderr)
                    return 2
                unusable += 1
                out = {"requirements": None, "result": {}}
            checked = out["requirements"] or {}
            draws.append(measured_bar(checked, row["drawn_for"]))
            salary_draws.append(measured_bar(checked, "salary"))
            tops.append(picked_top(out, posting))
            if salary_draws[-1]:
                salary_note = checked["requirements"]["salary"]["note"]
        results.append(judge(row, draws, minimum))
        # Every row answers the salary question too. Its own `gate` is about its own label.
        if minimum is None:
            pass
        elif "salary_top" not in row["facts"]:
            if any(salary_draws) or names_pay(row["excerpt"]):
                unlabelled.append((row["id"], salary_note))
        elif any(top not in (None, row["facts"]["salary_top"]) for top in tops):
            misreads.append((row["id"], row["facts"]["salary_top"], tops))
        if minimum is not None and row["drawn_for"] != "salary" and "salary_top" in row["facts"]:
            results.append(judge({**row, "drawn_for": "salary", "gate": True, "note": salary_note},
                                 salary_draws, minimum))
        print(f"\r{n}/{len(rows)} rows", end="", file=sys.stderr)
    print(file=sys.stderr)

    summary = summarize(results)
    meta = {"backend": backend, "model": model, "effort": effort, "minimum": minimum, "skipped": len(corpus) - len(rows),
            "misreads": misreads, "unlabelled": unlabelled, "unusable": unusable}
    report = render(results, summary, meta)
    print(report)
    # Write AFTER printing and tolerate an out-of-repo / missing-parent OUT: the path is
    # operator-supplied now, and relative_to() raises ValueError outside ROOT while
    # write_text() raises FileNotFoundError for a missing dir. Either would replace the
    # PASS/FAIL exit code with a traceback after the whole run had completed.
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(report)
    try:
        shown = OUT.relative_to(ROOT)
    except ValueError:
        shown = OUT
    print(f"(report written to {shown})")
    return 1 if not summary["passed"] else 2 if not_measured(summary, meta) else 0


# --- selftest: free, hermetic, no Ollama and no network --------------------

def selftest() -> int:
    assert fact_is_a_bar("clearance", {"requires_clearance": True}) is True
    assert fact_is_a_bar("clearance", {"requires_clearance": False}) is False
    # CANDIDATE holds a Master's: phd bars, master's/bachelor's/none do not.
    assert fact_is_a_bar("degree", {"required_degree": "phd"}) is True
    assert fact_is_a_bar("degree", {"required_degree": "master's"}) is False
    assert fact_is_a_bar("degree", {"required_degree": "bachelor's"}) is False
    assert fact_is_a_bar("degree", {"required_degree": "none"}) is False
    assert fact_is_a_bar("degree", {"required_degree": "unclear"}) is None
    assert fact_is_a_bar("sponsorship", {"sponsorship": "refuses"}) is True
    assert fact_is_a_bar("sponsorship", {"sponsorship": "offers"}) is False
    assert fact_is_a_bar("sponsorship", {"sponsorship": "neither"}) is False

    # The salary label is the stated top, so the same corpus serves any minimum.
    for top, bar in ((95000, True), (100000, False), (150000, False), (None, False)):
        assert fact_is_a_bar("salary", {"salary_top": top}, 100000) is bar
    assert fact_is_a_bar("salary", {}, 100000) is None
    assert fact_is_a_bar("salary", {"salary_top": 95000}) is None   # no minimum, no check

    # A requirement with no recorded verdict is a MISS, never a disqualification —
    # the distinction the 2026-07-23 pass/unknown fix exists to preserve.
    assert measured_bar({"requirements": {}}, "degree") is False
    assert measured_bar({"requirements": {"degree": {"pass": True}}}, "degree") is False
    assert measured_bar({"requirements": {"degree": {"pass": False}}}, "degree") is True
    assert measured_bar({"requirements": {"clearance": {"pass": False}}}, "sponsorship") is False

    row = {"id": 1, "drawn_for": "clearance", "company": "c", "title": "t",
           "facts": {"requires_clearance": False}, "gate": True, "note": ""}
    # ONE bad draw out of three is a false disqualification. Majority would hide it.
    assert judge(row, [False, True, False])["false_disq"] is True
    assert judge(row, [False, False, False])["false_disq"] is False
    bar = {**row, "facts": {"requires_clearance": True}}
    assert judge(bar, [True, False, False])["miss"] is True
    assert judge(bar, [True, True, False])["miss"] is False
    assert judge(bar, [True, True, False])["flipped"] is True

    # The gate is one-directional: misses never fail it, false disqualifications always do.
    only_misses = [judge(bar, [False, False, False])]
    assert summarize(only_misses)["passed"] is True
    assert summarize([judge(row, [True, True, True])])["passed"] is False
    # An ungated row cannot fail the gate however wrong it is.
    ungated = {**row, "gate": False}
    assert summarize([judge(ungated, [True, True, True])])["passed"] is True
    # Nor can a row whose label is not assertable.
    unclear = {**row, "drawn_for": "degree", "facts": {"required_degree": "unclear"}}
    assert summarize([judge(unclear, [True, True, True])])["passed"] is True

    # The corpus itself must be loadable and labeled the way the gate assumes.
    rows = load_golden()
    assert rows, "golden set is empty"
    kinds = Counter(r["drawn_for"] for r in rows)
    assert set(kinds) - {"salary"} == {"clearance", "degree", "sponsorship"}, kinds
    for r in rows:
        assert r["excerpt"].strip(), f"row {r['id']} has an empty excerpt"
        top = r["facts"].get("salary_top")
        assert top is None or top in {v for v, _ in salary._figures(
            f"{r['excerpt']}\n{r['title']}")}, f"row {r['id']}: its salary_top is not in its text"
        assert fact_is_a_bar(r["drawn_for"], r["facts"], 100000) is not None or not r.get("gate", True), \
            f"row {r['id']} is gated but its label is not assertable"

    # The invariants above check that a label is ASSERTABLE; this one checks the excerpt
    # could actually support it. They are different failures, and only the second one
    # catches a truncated excerpt — a guaranteed miss that silently deflates recall.
    assert unsupportable_bars([{"id": 1, "drawn_for": "sponsorship", "gate": True,
                                "title": "t", "excerpt": "no vocabulary here",
                                "facts": {"sponsorship": "refuses"}}])
    assert not unsupportable_bars([{"id": 1, "drawn_for": "sponsorship", "gate": True,
                                    "title": "t", "excerpt": "we do not sponsor visas",
                                    "facts": {"sponsorship": "refuses"}}])
    # A `no bar` row needs no vocabulary — its absence is the evidence.
    assert not unsupportable_bars([{"id": 1, "drawn_for": "clearance", "gate": True,
                                    "title": "t", "excerpt": "nothing relevant",
                                    "facts": {"requires_clearance": False}}])
    bad = unsupportable_bars(rows)
    assert not bad, (
        "corpus rows labeled as a bar whose excerpt carries none of that requirement's "
        f"vocabulary — guaranteed misses, so any recall figure over them is meaningless: {bad}")

    print(f"selftest ok — {len(rows)} corpus rows "
          + ", ".join(f"{k} {v}" for k, v in sorted(kinds.items())))
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(
        description="Accuracy eval for the requirement questions.")
    ap.add_argument("--selftest", action="store_true",
                    help="free, hermetic gate-logic check — no Ollama, no network")
    args = ap.parse_args()
    return selftest() if args.selftest else run_live()


if __name__ == "__main__":
    raise SystemExit(main())
