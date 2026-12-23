"""tools/requirements_eval.py names its backend explicitly: there is no default (#252)."""
import importlib.util
import json
from pathlib import Path

import pytest


_SPEC = importlib.util.spec_from_file_location(
    "requirements_eval", Path(__file__).parents[1] / "tools" / "requirements_eval.py")
requirements_eval = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(requirements_eval)


def test_an_unset_backend_exits_2_before_any_call(monkeypatch, capsys):
    monkeypatch.delenv("REQUIREMENTS_EVAL_BACKEND", raising=False)
    assert requirements_eval.run_live() == 2
    assert "set REQUIREMENTS_EVAL_BACKEND" in capsys.readouterr().err


def test_an_unknown_backend_exits_2_before_any_call(monkeypatch, capsys):
    monkeypatch.setenv("REQUIREMENTS_EVAL_BACKEND", "codx")
    assert requirements_eval.run_live() == 2
    assert "must be one of" in capsys.readouterr().err


def test_the_tool_takes_its_own_provider_model_and_key_from_its_environment(monkeypatch):
    # The worker reads none of these (#417); the eval keeps its own arguments.
    seen = {}

    def stop(backend, **kw):
        seen.update(kw, backend=backend)
        raise InterruptedError
    monkeypatch.setattr(requirements_eval, "make_extractor", stop)
    for name, value in {"REQUIREMENTS_EVAL_BACKEND": "api", "REQUIREMENTS_EVAL_MODEL": "m",
                        "REQUIREMENTS_EVAL_OLLAMA_MODEL": "q:1", "PROVIDER_API_KEY": "k"}.items():
        monkeypatch.setenv(name, value)
    for backend, model in (("api", "m"), ("ollama", "q:1")):
        monkeypatch.setenv("REQUIREMENTS_EVAL_BACKEND", backend)
        with pytest.raises(InterruptedError):
            requirements_eval.run_live()
        assert (seen["backend"], seen["model"], seen["env"]["PROVIDER_API_KEY"]) == (backend, model, "k")


@pytest.mark.parametrize("backend, asked, effort", [
    ("codex", None, "medium"), ("codex", "high", "high"), ("claude-code", None, None), ("claude-code", "low", "low"), ("ollama", "high", None)])
def test_the_eval_runs_at_the_workers_effort_not_the_clis(monkeypatch, backend, asked, effort):
    seen = {}

    def stop(_backend, **kw):
        seen.update(kw)
        raise InterruptedError
    monkeypatch.setattr(requirements_eval, "make_extractor", stop)
    monkeypatch.setenv("REQUIREMENTS_EVAL_BACKEND", backend)
    monkeypatch.delenv("REQUIREMENTS_EVAL_EFFORT", raising=False)
    if asked:
        monkeypatch.setenv("REQUIREMENTS_EVAL_EFFORT", asked)
    with pytest.raises(InterruptedError):
        requirements_eval.run_live()
    assert seen["effort"] == effort


def test_an_unknown_effort_exits_2_before_any_call(monkeypatch, capsys):
    monkeypatch.setattr(requirements_eval, "make_extractor", lambda *_a, **_k: pytest.fail("built"))
    monkeypatch.setenv("REQUIREMENTS_EVAL_BACKEND", "codex")
    monkeypatch.setenv("REQUIREMENTS_EVAL_EFFORT", "hard")
    assert requirements_eval.run_live() == 2
    assert "REQUIREMENTS_EVAL_EFFORT must be" in capsys.readouterr().err


PAY = "Salary: $80,000 - $95,000 per year."


@pytest.fixture
def live(monkeypatch, tmp_path):
    """Runs the tool over a one-row corpus and one synthetic salary row. `label` is the corpus
    row's `salary_top` (absent by default); the provider picks `pick` as the base pay.
    Returns (exit code, report, prompts)."""
    corpus, cases, prompts = tmp_path / "golden.jsonl", tmp_path / "cases.jsonl", []
    base = {"company": "c", "title": "t", "gate": True, "note": ""}

    def run(minimum, label=..., pick="range_1", excerpt=PAY, case_top=95000):
        facts = {"requires_clearance": False} | ({} if label is ... else {"salary_top": label})
        corpus.write_text('{"_readme": "x"}\n' + json.dumps(
            {**base, "id": 1, "drawn_for": "clearance", "facts": facts, "excerpt": excerpt}))
        cases.write_text(json.dumps({**base, "id": "cut01", "drawn_for": "salary", "location": "Austin, TX",
                                     "facts": {"salary_top": case_top}, "excerpt": PAY}))
        prompts.clear()

        def extract(prompt, schema):
            prompts.append(prompt)
            asked = schema["properties"]
            return {name: pick if name == "salary" else {"preference": "strong"}.get(name, "none")
                    for name in asked}
        monkeypatch.setattr(requirements_eval, "make_extractor", lambda *_a, **_k: extract)
        monkeypatch.setenv("REQUIREMENTS_EVAL_MIN_SALARY", minimum)
        return requirements_eval.run_live(), (tmp_path / "out.md").read_text(), list(prompts)
    monkeypatch.setenv("REQUIREMENTS_EVAL_BACKEND", "ollama")
    monkeypatch.setattr(requirements_eval, "GOLDEN", corpus)
    monkeypatch.setattr(requirements_eval, "SALARY_CASES", cases)
    monkeypatch.setattr(requirements_eval, "OUT", tmp_path / "out.md")
    return run


def test_without_a_minimum_the_eval_asks_nothing_about_pay_and_runs_no_salary_row(live):
    code, report, prompts = live("")
    assert (code, len(prompts)) == (0, 3) and "- salary (" not in prompts[0]
    assert report.startswith("# requirements eval \u2014 PASS")


def test_with_a_minimum_the_synthetic_rows_run_too_and_the_report_counts_what_could_be_cut(live):
    code, report, prompts = live("100000", label=95000)
    assert (code, len(prompts)) == (0, 6) and all("- salary (" in p for p in prompts)
    assert "2 rows could be cut on salary, 2 were; 0 may not be, 0 were; 0 misread" in report
    assert "salary 2/2" in report


def test_a_run_that_cut_nothing_on_salary_is_never_a_pass(live):
    code, report, _ = live("20000", label=95000)
    assert code == 2 and report.startswith("# requirements eval \u2014 NOT MEASURED")
    assert "0 rows could be cut on salary, 0 were; 2 may not be" in report
    assert "- salary not measured: no row could be cut on salary at this minimum" in report
    code, report, _ = live("100000", label=95000, pick="none")     # a provider that never sees pay
    assert code == 2 and report.startswith("# requirements eval \u2014 NOT MEASURED")
    assert "- salary not measured: none of the rows that could be cut on salary was" in report


def test_a_row_keeps_its_own_location_and_is_remote_without_one(live):
    prompts = live("100000", label=95000)[2]
    assert ["Location: Remote" in p for p in prompts] == [True] * 3 + [False] * 3
    assert "Location: Austin, TX" in prompts[-1]


def test_a_false_salary_cut_fails(live):
    code, report, _ = live("100000", label=None)
    assert code == 1 and "**false disqualification: 1" in report and "FAIL" in report


def test_a_row_that_names_pay_without_a_label_is_never_a_pass(live):
    code, report, _ = live("100000")
    assert code == 2 and report.startswith("# requirements eval \u2014 NOT MEASURED")
    assert "- 1: stated maximum USD 95,000 is below 100,000" in report
    code, report, _ = live("90000", pick="none")  # no cut: the missing label still counts
    assert code == 2 and "- 1\n" in report
    assert live("100000", excerpt="We need Python. 401k match.")[0] == 0   # names no pay: needs none
    assert live("100000", case_top=None)[0] == 1  # a false cut outranks it


@pytest.mark.parametrize("excerpt", ["Salary 80,000 to 95,000", "Pay: 80-95K", "Salary: 80000 to 95000",
                                     "\u20ac80", "USD"])
def test_pay_without_a_currency_sign_needs_a_label_too(excerpt, live):
    code, report, _ = live("100000", excerpt=excerpt, pick="none")
    assert code == 2 and "\n- 1\n" in report


def test_a_picked_range_that_is_not_the_base_pay_is_reported(live):
    text = "Senior: $150,000 - $190,000. Bonus target: $80,000 - $95,000 per year."
    code, report, _ = live("100000", label=190000, pick="range_2", excerpt=text)
    assert "1 misread" in report and "| 1 | 190000 | 95000, 95000, 95000 |" in report


def test_an_unusable_answer_keeps_the_posting_and_a_dead_provider_ends_the_run(live, monkeypatch):
    code, report, _ = live("100000", label=95000, pick="range_9")
    assert code == 2 and "unusable answer, each kept: 6" in report

    def refused(*_a, **_k):
        raise ConnectionRefusedError
    monkeypatch.setattr(requirements_eval, "make_extractor", lambda *_a, **_k: refused)
    assert requirements_eval.run_live() == 2


@pytest.mark.parametrize("minimum", ["100k", "100"])
def test_a_minimum_the_profile_would_refuse_exits_2_before_any_call(minimum, monkeypatch, capsys):
    monkeypatch.setenv("REQUIREMENTS_EVAL_BACKEND", "ollama")
    monkeypatch.setenv("REQUIREMENTS_EVAL_MIN_SALARY", minimum)
    assert requirements_eval.run_live() == 2
    assert "REQUIREMENTS_EVAL_MIN_SALARY" in capsys.readouterr().err
