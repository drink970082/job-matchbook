"""settings.resolve: the runtime settings row beats a flag, a flag beats the default (#252)."""
from __future__ import annotations

import json
from decimal import Decimal
from pathlib import Path

import pytest

from ats_worker import settings
from ats_worker.settings import Flags, SettingsInvalid, resolve

OPENROUTER = settings.OPENROUTER_BASE_URL


def _resolve(row=None, flags=Flags(), *, requirements=True, triage=False):
    return resolve(row, flags, requirements=requirements, triage=triage)


def test_a_db_value_beats_a_typed_flag_and_clearing_it_falls_back():
    flags = Flags(backend="ollama", requirements_call_cap=40)
    row = {"provider_backend": "codex", "requirements_call_cap": 7}
    s = _resolve(row, flags)
    assert (s.requirements.backend, s.requirements_call_cap) == ("codex", 7)
    assert s.sources["provider"] == "db" and s.sources["requirements_call_cap"] == "db"
    assert set(s.overridden) == {"provider", "requirements_call_cap"}

    s = _resolve({"provider_backend": None, "requirements_call_cap": None}, flags)
    assert (s.requirements.backend, s.requirements_call_cap) == ("ollama", 40)
    assert s.sources["provider"] == "flag" and s.overridden == ()


def test_neither_db_nor_flag_gives_the_default_and_a_cap_defaults_to_none():
    s = _resolve(None, Flags(backend="ollama"))
    assert s.requirements_call_cap is None and s.triage_limit is None
    assert s.triage_spend_cap_usd is None and s.requirements_workers == 1
    assert s.sources["requirements_call_cap"] == "default"


def test_no_default_provider_anywhere_is_settings_invalid():
    with pytest.raises(SettingsInvalid) as exc:
        _resolve(None, Flags())
    assert exc.value.setting == "provider"


def test_a_fetch_only_pass_needs_no_provider():
    s = _resolve(None, Flags(), requirements=False)
    assert s.requirements is None and s.triage is None


def test_a_db_provider_resolves_as_one_unit_and_ignores_flag_model():
    flags = Flags(backend="api", model="flag-model", api_base_url="https://flag.example/v1")
    s = _resolve({"provider_backend": "codex"}, flags)
    assert s.requirements.backend == "codex"
    assert s.requirements.model == "gpt-5.6-luna"       # the provider's default, not the flag
    assert s.requirements.effort == "medium"
    assert s.requirements.base_url is None


def test_flag_provider_takes_the_env_base_urls():
    s = _resolve(None, Flags(backend="api", model="m", api_base_url="https://x.example/v1/"))
    assert s.requirements.base_url == "https://x.example/v1"
    s = _resolve(None, Flags(backend="ollama", ollama_model="q:1", ollama_host="http://h:1"))
    assert (s.requirements.model, s.requirements.base_url) == ("q:1", "http://h:1")


def test_a_stage_provider_beats_the_default_provider():
    row = {"provider_backend": "codex", "requirements_backend": "ollama",
           "triage_backend": "openrouter-native"}
    s = _resolve(row, triage=True)
    assert s.requirements.backend == "ollama" and s.triage.backend == "openrouter-native"
    assert s.triage.base_url == OPENROUTER
    assert s.sources["requirements_provider"] == "db"


def test_triage_without_its_own_provider_uses_the_default_provider():
    s = _resolve({"provider_backend": "codex"}, triage=True)
    assert s.triage == s.requirements
    s = _resolve(None, Flags(backend="codex", triage_backend="extract"), triage=True)
    assert s.triage.backend == "codex"
    s = _resolve(None, Flags(backend="codex", triage_backend="openrouter-native"), triage=True)
    assert s.triage.backend == "openrouter-native"


@pytest.mark.parametrize("row,flags,setting", [
    ({"provider_backend": "api"}, Flags(), "provider.model"),
    ({"provider_backend": "nope"}, Flags(), "provider.backend"),
    ({"provider_backend": "codex", "provider_effort": "loud"}, Flags(), "provider.effort"),
    ({"provider_backend": "codex", "requirements_call_cap": 0}, Flags(), "requirements_call_cap"),
    ({"provider_backend": "codex", "requirements_workers": 0}, Flags(), "requirements_workers"),
    ({"provider_backend": "codex", "pass_interval_hours": 5}, Flags(), "pass_interval_hours"),
    (None, Flags(backend="api"), "provider.model"),
])
def test_invalid_values_name_the_setting(row, flags, setting):
    with pytest.raises(SettingsInvalid) as exc:
        _resolve(row, flags)
    assert exc.value.setting == setting


@pytest.mark.parametrize("row,flags,setting", [
    ({"provider_backend": "codex", "triage_backend": "none"}, Flags(), "triage_provider"),
    ({"provider_backend": "codex", "triage_spend_cap_usd": 0.1}, Flags(), "triage_spend_cap_usd"),
    (None, Flags(backend="codex", triage_backend="extract",
                 triage_spend_cap_usd=Decimal("1")), "triage_spend_cap_usd"),
    ({"provider_backend": "codex", "triage_backend": "openrouter-native",
      "triage_spend_cap_usd": 0}, Flags(), "triage_spend_cap_usd"),
    ({"provider_backend": "codex", "triage_limit": -1}, Flags(), "triage_limit"),
    (None, Flags(backend="codex", triage_backend="bogus"), "triage_provider.backend"),
])
def test_invalid_triage_combinations(row, flags, setting):
    with pytest.raises(SettingsInvalid) as exc:
        _resolve(row, flags, triage=True)
    assert exc.value.setting == setting


def test_a_default_provider_of_none_leaves_triage_without_a_provider():
    # Tests and development run on `none`: triage is skipped and its postings wait
    # (DEC-2 (a)), instead of the whole pass failing before it fetches.
    assert _resolve({"provider_backend": "none"}, triage=True).triage is None


def test_triage_settings_are_not_checked_when_triage_does_not_run():
    s = _resolve({"provider_backend": "codex", "triage_spend_cap_usd": 0.1})
    assert s.triage is None


def test_openrouter_spend_cap_is_kept_as_a_decimal():
    s = _resolve({"provider_backend": "codex", "triage_backend": "openrouter-native",
                  "triage_spend_cap_usd": 0.1, "triage_limit": 300}, triage=True)
    assert s.triage_spend_cap_usd == Decimal("0.1") and s.triage_limit == 300


def test_ignore_db_uses_only_the_flags():
    flags = Flags(backend="ollama")
    s = resolve({"provider_backend": "codex"}, flags, requirements=True, triage=False,
                ignore_db=True)
    assert s.requirements.backend == "ollama" and s.overridden == ()


def test_feeds_browser_and_interval_are_stored_or_default():
    # No flag layer for these three (#252, decision A3): stored, else the default.
    flags = Flags(backend="ollama")
    s = _resolve({"browser_sources": True, "feeds_enabled": True, "pass_interval_hours": 4,
                  "feed_categories": '["Software"]'}, flags)
    assert s.browser_sources and s.pass_interval_hours == 4
    assert [(f.name, f.enabled, f.categories) for f in s.feeds] == [("simplify", True, ["Software"])]
    s = _resolve({"feeds_enabled": True}, flags)
    assert [(f.enabled, f.categories) for f in s.feeds] == [
        (True, ["Software", "AI/ML/Data", "Quant"])]
    s = _resolve(None, flags)
    assert not s.browser_sources and s.feeds == () and s.pass_interval_hours == 24
    assert s.sources["feeds"] == s.sources["pass_interval_hours"] == "default"
    with pytest.raises(SettingsInvalid):
        _resolve({"feed_categories": "not json"}, flags)


# --- keys -----------------------------------------------------------------

def test_openrouter_native_and_api_at_openrouter_share_one_key():
    assert settings.secret_name("openrouter-native", OPENROUTER) == "openrouter"
    assert settings.secret_name("api", OPENROUTER + "/") == "openrouter"
    assert settings.secret_name("api", "https://api.openai.com/v1") == "api"
    assert settings.secret_name("codex", None) is None


def _stage(row, flags=Flags(), **kw):
    return _resolve(row, flags, triage=True, **kw)


def test_both_stages_on_one_provider_read_the_one_stored_key():
    row = {"provider_backend": "api", "provider_model": "m", "provider_base_url": OPENROUTER,
           "triage_backend": "openrouter-native"}
    s = _stage(row)
    secrets = {"openrouter": {"value": "sk-or", "base_url": OPENROUTER}}
    assert settings.stage_env({}, s.requirements, secrets)["PROVIDER_API_KEY"] == "sk-or"
    assert settings.stage_env({}, s.triage, secrets)["OPENROUTER_API_KEY"] == "sk-or"


def test_a_stage_on_another_provider_reads_that_providers_key():
    row = {"provider_backend": "api", "provider_model": "m",
           "provider_base_url": "https://api.openai.com/v1",
           "triage_backend": "openrouter-native"}
    s = _stage(row)
    secrets = {"openrouter": {"value": "sk-or", "base_url": OPENROUTER},
               "api": {"value": "sk-oa", "base_url": "https://api.openai.com/v1"}}
    assert settings.stage_env({}, s.requirements, secrets)["PROVIDER_API_KEY"] == "sk-oa"
    assert settings.stage_env({}, s.triage, secrets)["OPENROUTER_API_KEY"] == "sk-or"


def test_a_key_stored_for_another_base_url_is_not_sent():
    row = {"provider_backend": "api", "provider_model": "m",
           "provider_base_url": "https://evil.example/v1"}
    s = _resolve(row)
    secrets = {"api": {"value": "sk-oa", "base_url": "https://api.openai.com/v1"}}
    env = {"PROVIDER_API_KEY": "env-key"}
    out = settings.stage_env(env, s.requirements, secrets)
    # neither the stored key (another URL) nor the .env key (a DB-set URL) goes there
    assert "PROVIDER_API_KEY" not in out
    assert out["PROVIDER_API_BASE_URL"] == "https://evil.example/v1"


def test_a_flag_provider_still_reads_the_env_key():
    s = _resolve(None, Flags(backend="api", model="m", api_base_url="https://x.example/v1"))
    out = settings.stage_env({"PROVIDER_API_KEY": "env-key"}, s.requirements, {})
    assert out["PROVIDER_API_KEY"] == "env-key"


def test_the_record_carries_no_secret_and_names_sources():
    row = {"provider_backend": "api", "provider_model": "m",
           "provider_base_url": "https://u:pw@x.example/v1?key=zzz"}
    rec = _resolve(row).record()
    text = repr(rec)
    assert "pw" not in text and "zzz" not in text
    assert rec["sources"]["provider"] == "db"


# --- a paid provider with no cap is named every pass ---------------------------

@pytest.mark.parametrize("row,flags,triage,expected", [
    ({"provider_backend": "api", "provider_model": "m"}, Flags(), False,
     ["requirements_call_cap"]),
    ({"provider_backend": "api", "provider_model": "m", "requirements_call_cap": 40},
     Flags(), False, []),
    ({"provider_backend": "codex"}, Flags(), False, []),     # a subscription, not metered
    ({"provider_backend": "codex", "triage_backend": "openrouter-native"}, Flags(), True,
     ["triage_spend_cap_usd"]),
    (None, Flags(backend="codex", triage_backend="openrouter-native",
                 triage_spend_cap_usd=Decimal("0.1")), True, []),
    ({"provider_backend": "api", "provider_model": "m", "requirements_call_cap": 4},
     Flags(), True, ["triage_limit"]),                      # extract through api
])
def test_a_paid_stage_without_a_cap_is_named(row, flags, triage, expected):
    s = _resolve(row, flags, triage=triage)
    assert list(s.uncapped) == expected
    assert s.record()["uncapped"] == expected


def test_an_override_names_the_provider_when_only_a_flag_model_is_dropped():
    s = _resolve({"provider_backend": "codex"}, Flags(model="flag-model"))
    assert s.overridden == ("provider",)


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
    resolve(case["row"], Flags(), requirements=True, triage=True)


@pytest.mark.parametrize("case", CASES["invalid"], ids=lambda c: c["name"])
def test_a_row_the_web_refuses_fails_the_pass_naming_the_same_setting(case):
    with pytest.raises(SettingsInvalid) as exc:
        resolve(case["row"], Flags(), requirements=True, triage=True)
    assert exc.value.setting == case["setting"]


def _sources_row(case) -> dict:
    """A source case as the stored row: a provider, and the categories as JSON text."""
    row = {"provider_backend": "codex", **case["row"]}
    if "feed_categories" in row:
        row["feed_categories"] = json.dumps(row["feed_categories"])
    return row


@pytest.mark.parametrize("case", CASES["sources_valid"], ids=lambda c: c["name"])
def test_a_source_row_the_web_saves_resolves_as_the_case_says(case):
    st = resolve(_sources_row(case), Flags(), requirements=False, triage=False)
    feeds = [{"enabled": f.enabled, "categories": f.categories} for f in st.feeds]
    assert feeds == ([case["feeds"]] if case["feeds"] else [])
    assert st.pass_interval_hours == case["interval"]
    assert st.browser_sources is bool(case["row"].get("browser_sources"))


@pytest.mark.parametrize("case", CASES["sources_invalid"], ids=lambda c: c["name"])
def test_a_source_row_the_web_refuses_fails_the_pass_naming_the_same_setting(case):
    with pytest.raises(SettingsInvalid) as exc:
        resolve(_sources_row(case), Flags(), requirements=False, triage=False)
    assert exc.value.setting == case["setting"]
