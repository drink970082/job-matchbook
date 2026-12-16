"""settings.resolve: the stored runtime settings row, else the default (#252, #417)."""
from __future__ import annotations

import json
from decimal import Decimal
from pathlib import Path

import pytest

from ats_worker import settings
from ats_worker.settings import SettingsInvalid, resolve

OPENROUTER = settings.OPENROUTER_BASE_URL


def _resolve(row=None, *, requirements=True, triage=False):
    return resolve(row, requirements=requirements, triage=triage)


# What each column resolves to when it is stored, when it is NULL in a stored row, and when
# no row is stored at all. NULL means what the form shows for an empty field: the default,
# and no cap for a cap.
FIELDS = {
    "requirements_call_cap": (7, 7, None), "requirements_workers": (3, 3, 1),
    "triage_limit": (9, 9, None), "triage_spend_cap_usd": (0.25, Decimal("0.25"), None),
    "browser_sources": (1, True, False), "pass_interval_hours": (6, 6, 24),
}


@pytest.mark.parametrize("name", FIELDS)
def test_a_field_is_its_stored_value_or_its_default(name):
    stored, resolved, default = FIELDS[name]
    base = {"provider_backend": "codex", "triage_backend": "openrouter-native"}
    assert getattr(_resolve({**base, name: stored}, triage=True), name) == resolved
    assert getattr(_resolve({**base, name: None}, triage=True), name) == default
    # No row: no provider, so only a pass that runs no stage resolves.
    assert getattr(_resolve(None, requirements=False), name) == default


@pytest.mark.parametrize("backend,model,effort,base_url", [
    ("ollama", "qwen3.5:4b", None, "http://localhost:11434"),
    ("codex", "gpt-5.6-luna", "medium", None), ("claude-code", None, None, None)])
def test_a_null_model_effort_and_base_url_are_the_backends_defaults(backend, model, effort, base_url):
    p = _resolve({"provider_backend": backend, "provider_model": None, "provider_effort": None,
                  "provider_base_url": None}).requirements
    assert (p.model, p.effort, p.base_url) == (model, effort, base_url)


@pytest.mark.parametrize("row", [None, {}, {"provider_backend": None, "requirements_call_cap": 5}])
def test_no_stored_default_provider_is_settings_invalid(row):
    for kw in ({}, {"requirements": False, "triage": True}):
        with pytest.raises(SettingsInvalid) as exc:
            _resolve(row, **kw)
        assert exc.value.setting == "provider"


def test_a_stage_that_does_not_run_needs_no_provider():
    s = _resolve(None, requirements=False)
    assert s.requirements is None and s.triage is None


def test_a_stage_provider_takes_nothing_from_the_default_provider():
    # A model or a base URL never pairs with another slot's backend.
    s = _resolve({"provider_backend": "api", "provider_model": "default-model",
                  "provider_base_url": "https://x.example/v1", "requirements_backend": "ollama",
                  "triage_backend": "codex"}, triage=True)
    assert (s.requirements.model, s.requirements.base_url) == ("qwen3.5:4b", "http://localhost:11434")
    assert (s.triage.model, s.triage.base_url) == ("gpt-5.6-luna", None)


def test_a_stage_provider_beats_the_default_provider():
    row = {"provider_backend": "codex", "requirements_backend": "ollama",
           "triage_backend": "openrouter-native"}
    s = _resolve(row, triage=True)
    assert s.requirements.backend == "ollama" and s.triage.backend == "openrouter-native"
    assert s.triage.base_url == OPENROUTER


def test_triage_without_its_own_provider_uses_the_default_provider():
    s = _resolve({"provider_backend": "codex"}, triage=True)
    assert s.triage == s.requirements


@pytest.mark.parametrize("row,setting", [
    ({"provider_backend": "api"}, "provider.model"),
    ({"provider_backend": "nope"}, "provider.backend"),
    ({"provider_backend": "codex", "provider_effort": "loud"}, "provider.effort"),
    ({"provider_backend": "codex", "requirements_call_cap": 0}, "requirements_call_cap"),
    ({"provider_backend": "codex", "requirements_workers": 0}, "requirements_workers"),
    ({"provider_backend": "codex", "pass_interval_hours": 5}, "pass_interval_hours"),
])
def test_invalid_values_name_the_setting(row, setting):
    with pytest.raises(SettingsInvalid) as exc:
        _resolve(row)
    assert exc.value.setting == setting


@pytest.mark.parametrize("row,setting", [
    ({"provider_backend": "codex", "triage_backend": "none"}, "triage_provider"),
    ({"provider_backend": "codex", "triage_spend_cap_usd": 0.1}, "triage_spend_cap_usd"),
    ({"provider_backend": "codex", "triage_backend": "openrouter-native",
      "triage_spend_cap_usd": 0}, "triage_spend_cap_usd"),
    ({"provider_backend": "codex", "triage_limit": -1}, "triage_limit"),
    ({"provider_backend": "codex", "triage_backend": "bogus"}, "triage_provider.backend"),
])
def test_invalid_triage_combinations(row, setting):
    with pytest.raises(SettingsInvalid) as exc:
        _resolve(row, triage=True)
    assert exc.value.setting == setting


def test_triage_settings_are_not_checked_when_triage_does_not_run():
    s = _resolve({"provider_backend": "codex", "triage_spend_cap_usd": 0.1})
    assert s.triage is None


def test_openrouter_spend_cap_is_kept_as_a_decimal():
    s = _resolve({"provider_backend": "codex", "triage_backend": "openrouter-native",
                  "triage_spend_cap_usd": 0.1, "triage_limit": 300}, triage=True)
    assert s.triage_spend_cap_usd == Decimal("0.1") and s.triage_limit == 300


def test_feeds_browser_and_interval_are_stored_or_default():
    ollama = {"provider_backend": "ollama"}
    s = _resolve({"browser_sources": True, "feeds_enabled": True, "pass_interval_hours": 4,
                  "feed_categories": '["Software"]', **ollama})
    assert s.browser_sources and s.pass_interval_hours == 4
    assert [(f.name, f.enabled, f.categories) for f in s.feeds] == [("simplify", True, ["Software"])]
    s = _resolve({"feeds_enabled": True, **ollama})
    assert [(f.enabled, f.categories) for f in s.feeds] == [
        (True, ["Software", "AI/ML/Data", "Quant"])]
    s = _resolve(ollama)
    assert not s.browser_sources and s.feeds == () and s.pass_interval_hours == 24
    with pytest.raises(SettingsInvalid):
        _resolve({"feed_categories": "not json", **ollama})


# --- keys -----------------------------------------------------------------

def test_openrouter_native_and_api_at_openrouter_share_one_key():
    assert settings.secret_name("openrouter-native", OPENROUTER) == "openrouter"
    assert settings.secret_name("api", OPENROUTER + "/") == "openrouter"
    assert settings.secret_name("api", "https://api.openai.com/v1") == "api"
    assert settings.secret_name("codex", None) is None


def _stage(row):
    return _resolve(row, triage=True)


def test_both_stages_on_one_provider_read_the_one_stored_key():
    row = {"provider_backend": "api", "provider_model": "m", "provider_base_url": OPENROUTER,
           "triage_backend": "openrouter-native"}
    s = _stage(row)
    secrets = {"openrouter": {"value": "sk-or", "base_url": OPENROUTER}}
    assert settings.stage_env(s.requirements, secrets)["PROVIDER_API_KEY"] == "sk-or"
    assert settings.stage_env(s.triage, secrets)["OPENROUTER_API_KEY"] == "sk-or"


def test_a_stage_on_another_provider_reads_that_providers_key():
    row = {"provider_backend": "api", "provider_model": "m",
           "provider_base_url": "https://api.openai.com/v1",
           "triage_backend": "openrouter-native"}
    s = _stage(row)
    secrets = {"openrouter": {"value": "sk-or", "base_url": OPENROUTER},
               "api": {"value": "sk-oa", "base_url": "https://api.openai.com/v1"}}
    assert settings.stage_env(s.requirements, secrets)["PROVIDER_API_KEY"] == "sk-oa"
    assert settings.stage_env(s.triage, secrets)["OPENROUTER_API_KEY"] == "sk-or"


def test_a_key_stored_for_another_base_url_is_not_sent():
    row = {"provider_backend": "api", "provider_model": "m",
           "provider_base_url": "https://evil.example/v1"}
    s = _resolve(row)
    secrets = {"api": {"value": "sk-oa", "base_url": "https://api.openai.com/v1"}}
    assert settings.stage_env(s.requirements, secrets) == {
        "PROVIDER_API_BASE_URL": "https://evil.example/v1"}


# --- a paid provider with no cap is named every pass ---------------------------

@pytest.mark.parametrize("row,triage,expected", [
    ({"provider_backend": "api", "provider_model": "m"}, False,
     ["requirements_call_cap"]),
    ({"provider_backend": "api", "provider_model": "m", "requirements_call_cap": 40},
     False, []),
    ({"provider_backend": "codex"}, False, []),     # a subscription, not metered
    ({"provider_backend": "codex", "triage_backend": "openrouter-native"}, True,
     ["triage_spend_cap_usd"]),
    ({"provider_backend": "codex", "triage_backend": "openrouter-native",
      "triage_spend_cap_usd": 0.1}, True, []),
    ({"provider_backend": "api", "provider_model": "m", "requirements_call_cap": 4},
     True, ["triage_limit"]),                      # extract through api
])
def test_a_paid_stage_without_a_cap_is_named(row, triage, expected):
    s = _resolve(row, triage=triage)
    assert list(s.uncapped) == expected


# The rules the web shares as the writer (#253): the same cases run in the web's
# lib/__tests__/provider-settings.test.ts.
CASES = json.loads((Path(__file__).parent / "fixtures" / "runtime-settings-cases.json")
                   .read_text())


@pytest.mark.parametrize("case", CASES["secret_name"],
                         ids=lambda c: f"{c['backend']}@{c['base_url']}")
def test_secret_name_matches_the_shared_cases(case):
    assert settings.secret_name(case["backend"], case["base_url"]) == case["name"]


@pytest.mark.parametrize("case", CASES["valid"], ids=lambda c: c["name"])
def test_a_row_the_web_saves_resolves(case):
    resolve(case["row"], requirements=True, triage=True)


@pytest.mark.parametrize("case", CASES["invalid"], ids=lambda c: c["name"])
def test_a_row_the_web_refuses_fails_the_pass_naming_the_same_setting(case):
    with pytest.raises(SettingsInvalid) as exc:
        resolve(case["row"], requirements=True, triage=True)
    assert exc.value.setting == case["setting"]


def _sources_row(case) -> dict:
    """A source case as the stored row: a provider, and the categories as JSON text."""
    row = {"provider_backend": "codex", **case["row"]}
    if "feed_categories" in row:
        row["feed_categories"] = json.dumps(row["feed_categories"])
    return row


@pytest.mark.parametrize("case", CASES["sources_valid"], ids=lambda c: c["name"])
def test_a_source_row_the_web_saves_resolves_as_the_case_says(case):
    st = resolve(_sources_row(case), requirements=False, triage=False)
    feeds = [{"enabled": f.enabled, "categories": f.categories} for f in st.feeds]
    assert feeds == ([case["feeds"]] if case["feeds"] else [])
    assert st.pass_interval_hours == case["interval"]
    assert st.browser_sources is bool(case["row"].get("browser_sources"))


@pytest.mark.parametrize("case", CASES["sources_invalid"], ids=lambda c: c["name"])
def test_a_source_row_the_web_refuses_fails_the_pass_naming_the_same_setting(case):
    with pytest.raises(SettingsInvalid) as exc:
        resolve(_sources_row(case), requirements=False, triage=False)
    assert exc.value.setting == case["setting"]
