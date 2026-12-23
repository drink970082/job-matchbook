"""settings.resolve: the stored runtime settings row, else the default (#252, #417)."""
from __future__ import annotations

import json
from decimal import Decimal
from pathlib import Path

import pytest

from ats_worker import settings
from ats_worker.settings import SettingsInvalid, resolve

OPENROUTER = settings.OPENROUTER_BASE_URL


# What each column resolves to when it is stored, and otherwise: NULL means what the form
# shows for an empty field, the default, and no cap for a cap.
FIELDS = {
    "triage_limit": (9, 9, None), "triage_spend_cap_usd": (0.25, Decimal("0.25"), None),
    "browser_sources": (1, True, False), "pass_interval_hours": (6, 6, 24),
}


@pytest.mark.parametrize("name", FIELDS)
def test_a_field_is_its_stored_value_or_its_default(name):
    stored, resolved, default = FIELDS[name]
    base = {"provider_backend": "openrouter-native"}
    assert getattr(resolve({**base, name: stored}), name) == resolved
    assert getattr(resolve({**base, name: None}), name) == default
    # No row: no provider, so only a pass that calls no model resolves.
    assert getattr(resolve(None, provider_required=False), name) == default


@pytest.mark.parametrize("backend,model,effort,base_url", [
    ("ollama", "qwen3.5:4b", None, "http://localhost:11434"), ("codex", "gpt-5.6-luna", "medium", None),
    ("claude-code", None, None, None), ("openrouter-native", None, None, OPENROUTER)])
def test_a_null_model_effort_and_base_url_are_the_backends_defaults(backend, model, effort, base_url):
    p = resolve({"provider_backend": backend, "provider_model": None, "provider_effort": None,
                 "provider_base_url": None}).provider
    assert (p.model, p.effort, p.base_url) == (model, effort, base_url)


@pytest.mark.parametrize("row", [None, {}, {"provider_backend": None, "triage_limit": 5}])
def test_no_stored_provider_is_settings_invalid_only_when_one_is_needed(row):
    with pytest.raises(SettingsInvalid) as exc:
        resolve(row)
    assert exc.value.setting == "provider"
    assert resolve(row, provider_required=False).provider is None


def test_a_spend_cap_left_from_another_provider_is_refused():
    # Also before the confirmation, when no provider is needed: the web would refuse it too.
    for row in ({"provider_backend": "codex", "triage_spend_cap_usd": 0.1}, {"triage_spend_cap_usd": 0.1}):
        with pytest.raises(SettingsInvalid) as exc:
            resolve(row, provider_required=False)
        assert exc.value.setting == "triage_spend_cap_usd"


def test_feeds_browser_and_interval_are_stored_or_default():
    ollama = {"provider_backend": "ollama"}
    s = resolve({"browser_sources": True, "feeds_enabled": True, "pass_interval_hours": 4,
                  "feed_categories": '["Software"]', **ollama})
    assert s.browser_sources and s.pass_interval_hours == 4
    assert [(f.name, f.enabled, f.categories) for f in s.feeds] == [("simplify", True, ["Software"])]
    s = resolve({"feeds_enabled": True, **ollama})
    assert [(f.enabled, f.categories) for f in s.feeds] == [
        (True, ["Software", "AI/ML/Data", "Quant"])]
    s = resolve(ollama)
    assert not s.browser_sources and s.feeds == () and s.pass_interval_hours == 24
    with pytest.raises(SettingsInvalid):
        resolve({"feed_categories": "not json", **ollama})


# --- keys -----------------------------------------------------------------

def test_openrouter_native_and_api_at_openrouter_share_one_key():
    assert settings.secret_name("openrouter-native", OPENROUTER) == "openrouter"
    assert settings.secret_name("api", OPENROUTER + "/") == "openrouter"
    assert settings.secret_name("api", "https://api.openai.com/v1") == "api"
    assert settings.secret_name("codex", None) is None


@pytest.mark.parametrize("row,name", [
    ({"provider_backend": "api", "provider_model": "m", "provider_base_url": OPENROUTER}, "PROVIDER_API_KEY"),
    ({"provider_backend": "openrouter-native"}, "OPENROUTER_API_KEY")])
def test_both_ways_to_openrouter_send_the_one_stored_key(row, name):
    secrets = {"openrouter": {"value": "sk-or", "base_url": OPENROUTER},
               "api": {"value": "sk-oa", "base_url": "https://api.openai.com/v1"}}
    assert settings.provider_env(resolve(row).provider, secrets)[name] == "sk-or"


def test_a_key_stored_for_another_base_url_is_not_sent():
    row = {"provider_backend": "api", "provider_model": "m",
           "provider_base_url": "https://evil.example/v1"}
    secrets = {"api": {"value": "sk-oa", "base_url": "https://api.openai.com/v1"}}
    assert settings.provider_env(resolve(row).provider, secrets) == {
        "PROVIDER_API_BASE_URL": "https://evil.example/v1"}


# --- a paid provider with no cap is named every pass ---------------------------

API = {"provider_backend": "api", "provider_model": "m"}


@pytest.mark.parametrize("row,expected", [
    (None, []), (API, ["triage_limit"]), ({**API, "triage_limit": 40}, []),
    ({"provider_backend": "codex"}, []),     # a subscription, not metered
    ({"provider_backend": "openrouter-native"}, ["triage_spend_cap_usd"]),
    ({"provider_backend": "openrouter-native", "triage_spend_cap_usd": 0.1}, []),
])
def test_a_paid_provider_without_a_cap_is_named(row, expected):
    assert list(resolve(row, provider_required=False).uncapped) == expected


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
    resolve(case["row"])


@pytest.mark.parametrize("case", CASES["invalid"], ids=lambda c: c["name"])
def test_a_row_the_web_refuses_fails_the_pass_naming_the_same_setting(case):
    with pytest.raises(SettingsInvalid) as exc:
        resolve(case["row"])
    assert exc.value.setting == case["setting"]


def _sources_row(case) -> dict:
    """A source case as the stored row: a provider, and the categories as JSON text."""
    row = {"provider_backend": "codex", **case["row"]}
    if "feed_categories" in row:
        row["feed_categories"] = json.dumps(row["feed_categories"])
    return row


@pytest.mark.parametrize("case", CASES["sources_valid"], ids=lambda c: c["name"])
def test_a_source_row_the_web_saves_resolves_as_the_case_says(case):
    st = resolve(_sources_row(case))
    feeds = [{"enabled": f.enabled, "categories": f.categories} for f in st.feeds]
    assert feeds == ([case["feeds"]] if case["feeds"] else [])
    assert st.pass_interval_hours == case["interval"]
    assert st.browser_sources is bool(case["row"].get("browser_sources"))


@pytest.mark.parametrize("case", CASES["sources_invalid"], ids=lambda c: c["name"])
def test_a_source_row_the_web_refuses_fails_the_pass_naming_the_same_setting(case):
    with pytest.raises(SettingsInvalid) as exc:
        resolve(_sources_row(case))
    assert exc.value.setting == case["setting"]
