"""tools/requirements_eval.py names its backend explicitly: there is no default (#252)."""
import importlib.util
from pathlib import Path

_SPEC = importlib.util.spec_from_file_location(
    "requirements_eval", Path(__file__).parents[1] / "tools" / "requirements_eval.py")
requirements_eval = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(requirements_eval)


def test_an_unset_backend_exits_2_before_any_call(monkeypatch, capsys):
    monkeypatch.delenv("REQUIREMENTS_EVAL_BACKEND", raising=False)
    assert requirements_eval.run_live() == 2
    assert "set REQUIREMENTS_EVAL_BACKEND" in capsys.readouterr().err
