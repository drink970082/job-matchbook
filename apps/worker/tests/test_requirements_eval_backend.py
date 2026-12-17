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


@pytest.fixture
def live(monkeypatch, tmp_path):
    """Runs the tool over a synthetic corpus; `answer` is the provider's. Returns (exit code,
    report, prompts)."""
    rows = [{"_readme": "x"},
            {"id": 1, "drawn_for": "clearance", "facts": {"requires_clearance": False},
             "excerpt": "Salary: $80,000 - $95,000 per year."},
            {"id": 2, "drawn_for": "salary", "facts": {"salary_top": 95000},
             "excerpt": "Salary: $80,000 - $95,000 per year."}]
    corpus = tmp_path / "golden.jsonl"
    prompts = []

    def extract(prompt, _schema):
        prompts.append(prompt)
        return {"requirements": {"clearance": {"requires_clearance": False}, "salary": {
            "minimum": 80000, "maximum": 95000, "period": "year", "currency": "USD", "pay": "base"}}}

    def run(minimum, label=...):
        facts = rows[1]["facts"]
        facts.pop("salary_top", None)
        if label is not ...:
            facts["salary_top"] = label
        corpus.write_text("\n".join(json.dumps(r if "_readme" in r else {
            "company": "c", "title": f"t{r['id']}", "gate": True, "note": "", **r}) for r in rows))
        prompts.clear()
        monkeypatch.setenv("REQUIREMENTS_EVAL_MIN_SALARY", minimum)
        return requirements_eval.run_live(), (tmp_path / "out.md").read_text(), list(prompts)
    monkeypatch.setenv("REQUIREMENTS_EVAL_BACKEND", "ollama")
    monkeypatch.setattr(requirements_eval, "make_extractor", lambda *_a, **_k: extract)
    monkeypatch.setattr(requirements_eval, "GOLDEN", corpus)
    monkeypatch.setattr(requirements_eval, "OUT", tmp_path / "out.md")
    return run


def test_without_a_minimum_the_eval_asks_nothing_about_pay_and_skips_salary_rows(live):
    code, report, prompts = live("")
    assert (code, len(prompts)) == (0, 3) and "- salary:" not in prompts[0]
    assert "1 salary rows skipped" in report


def test_with_a_minimum_every_row_is_asked_about_pay_and_a_wrong_cut_fails(live):
    # Row 1 is drawn for clearance; its range is labelled, so its salary cut is judged as well.
    code, report, prompts = live("100000", label=95000)
    assert (code, len(prompts)) == (0, 6) and all("- salary:" in p for p in prompts)
    assert "salary 2/2" in report
    code, report, _ = live("100000", label=None)
    assert code == 1 and "**false disqualification: 1" in report


def test_a_salary_cut_on_an_unlabelled_row_fails_and_names_what_the_model_read(live):
    code, report, _ = live("100000")
    assert code == 1 and "stated maximum USD 95,000 is below 100,000" in report
    assert live("90000")[0] == 0   # nothing cut: nothing to label


@pytest.mark.parametrize("minimum", ["100k", "100"])
def test_a_minimum_the_profile_would_refuse_exits_2_before_any_call(minimum, monkeypatch, capsys):
    monkeypatch.setenv("REQUIREMENTS_EVAL_BACKEND", "ollama")
    monkeypatch.setenv("REQUIREMENTS_EVAL_MIN_SALARY", minimum)
    assert requirements_eval.run_live() == 2
    assert "REQUIREMENTS_EVAL_MIN_SALARY" in capsys.readouterr().err
