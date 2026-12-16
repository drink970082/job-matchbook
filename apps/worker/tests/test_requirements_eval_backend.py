"""tools/requirements_eval.py names its backend explicitly: there is no default (#252)."""
import importlib.util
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
    monkeypatch.setattr(requirements_eval.run, "make_extractor", stop)
    for name, value in {"REQUIREMENTS_EVAL_BACKEND": "api", "REQUIREMENTS_EVAL_MODEL": "m",
                        "REQUIREMENTS_EVAL_OLLAMA_MODEL": "q:1", "PROVIDER_API_KEY": "k"}.items():
        monkeypatch.setenv(name, value)
    for backend, model in (("api", "m"), ("ollama", "q:1")):
        monkeypatch.setenv("REQUIREMENTS_EVAL_BACKEND", backend)
        with pytest.raises(InterruptedError):
            requirements_eval.run_live()
        assert (seen["backend"], seen["model"], seen["env"]["PROVIDER_API_KEY"]) == (backend, model, "k")
