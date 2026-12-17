"""The requirements-stage provider registry: invariants the rest of the worker relies on."""
import subprocess
import sys
from pathlib import Path

import pytest

from ats_worker import requirements, usage
from ats_worker.providers import PROVIDERS, make_extractor


def test_registry_imports_stdlib_only():
    # doctor lists the rows on a checkout with missing deps, so importing the registry
    # must not pull in any adapter dependency.
    code = ("import sys, ats_worker.providers; "
            "bad = {'requests', 'pycountry', 'bs4', 'yaml'} & set(sys.modules); "
            "assert not bad, bad")
    subprocess.run([sys.executable, "-c", code], check=True, cwd=Path(__file__).parents[1])


def test_quota_rows_have_a_usage_fetcher():
    assert {n for n, p in PROVIDERS.items() if p.quota} == set(usage._FETCHERS)


def test_only_the_api_backend_is_metered():
    assert [n for n, p in PROVIDERS.items() if p.paid] == ["api"]


# --- make_extractor: the registry's one way to an adapter ---------------------------

def test_make_extractor_none_returns_no_extract():
    # The provider `none` must produce NO callable at all — evaluate_requirements then runs
    # the deterministic gates only and never attempts a provider call.
    assert make_extractor("none", env={}, http=None) is None


def test_make_extractor_ollama_builds_a_working_extract(monkeypatch):
    calls = []

    class FakeHttp:
        def post(self, url, json=None, timeout=None):
            calls.append(url)

            class R:
                status_code = 200

                @staticmethod
                def raise_for_status():
                    pass

                @staticmethod
                def json():
                    return {"response": '{"requirements": {}}'}
            return R()

    extract = make_extractor("ollama", env={"OLLAMA_HOST": "http://x:11434"},
                                http=FakeHttp(), model="m")
    assert extract("prompt", {}) == {"requirements": {}}
    assert calls == ["http://x:11434/api/generate"]


def test_make_extractor_codex_wires_model(monkeypatch):
    # Same dispatch pattern as the HTTP backends: the seam only needs to pass the
    # right model through, so the real (subprocess-shelling) adapter is faked out.
    monkeypatch.setattr(requirements, "make_codex_extract", lambda model: ("codex", model))
    assert make_extractor("codex", env={}, http=None) == (
        "codex", "gpt-5.6-luna")
    assert make_extractor("codex", env={}, http=None,
                             model="gpt-5.6-mini") == ("codex", "gpt-5.6-mini")


def test_make_extractor_codex_wires_reasoning_effort(monkeypatch):
    monkeypatch.setattr(requirements, "make_codex_extract",
        lambda model, reasoning_effort=None: ("codex", model, reasoning_effort))
    assert make_extractor("codex", env={}, http=None,
                             model="gpt-5.6-luna", effort="medium") == (
        "codex", "gpt-5.6-luna", "medium")


def test_make_extractor_claude_code_wires_model(monkeypatch):
    # Same dispatch pattern. model=None (the default) must pass through as
    # None rather than a hard-coded default — make_claude_code_extract's own
    # `model=None` picks the CLI's default model in that case.
    monkeypatch.setattr(requirements, "make_claude_code_extract", lambda model: ("claude-code", model))
    assert make_extractor("claude-code", env={}, http=None) == ("claude-code", None)
    assert make_extractor("claude-code", env={}, http=None,
                             model="claude-opus-4-8") == (
        "claude-code", "claude-opus-4-8")


def test_make_extractor_api_wires_base_url_key_and_model(monkeypatch):
    seen = {}
    monkeypatch.setattr(requirements, "make_api_extract",
                        lambda **kw: seen.update(kw) or "X")
    env = {"PROVIDER_API_BASE_URL": "https://openrouter.ai/api/v1/", "PROVIDER_API_KEY": "k"}
    assert make_extractor("api", env=env, http="H", model="vendor/m") == "X"
    assert seen == {"base_url": "https://openrouter.ai/api/v1", "api_key": "k",
                    "model": "vendor/m", "http": "H"}
    make_extractor("api", env={}, model="m")
    assert seen["base_url"] == "https://api.openai.com/v1" and seen["api_key"] is None


def test_make_extractor_api_requires_a_model():
    with pytest.raises(ValueError, match="needs a model"):
        make_extractor("api", env={"PROVIDER_API_KEY": "k"})


def test_make_extractor_rejects_unknown_backend():
    with pytest.raises(ValueError, match="unknown provider backend"):
        make_extractor("gpt9", env={}, http=None)
