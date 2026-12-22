"""The location gate's own tier: `location_verdict` unit cases, plus
the committed live corpus that gates the one-directional invariant.

Stage-level wiring (does the gate reach `evaluate_requirements`, does it cost an Ollama call)
stays in `test_score.py` — this file tests the resolver, not its callers.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from ats_worker.requirements import location as loc

ALLOWED = ["remote", "USA"]   # frozen: the corpus was measured under exactly this


def _gate(location, allowed=ALLOWED):
    """What the gate does with the posting: no verdict keeps it."""
    return loc.location_verdict(location, allowed) or (True, "")


# --- the committed live corpus -------------------------------------------
#
# Labels come from an INDEPENDENT oracle, never from location_verdict — see the
# fixture's `_readme`. A corpus labeled by the code under test only asserts that the
# code agrees with itself.

CORPUS_PATH = Path(__file__).parent / "fixtures" / "location_corpus.jsonl"

# Rows the gate still keeps despite the oracle naming only foreign countries. PINNED
# EXACTLY, not `<=`: this is the size of an accepted trade, and it must not drift in
# either direction unnoticed. An unexplained IMPROVEMENT matters too — on this gate,
# "more aggressive" is the dangerous direction.
#
# Every one is the same shape: a foreign country IS named, but an ambiguous token also
# reads as a US city ("Central" in Singapore, "Geneva" in Switzerland, "Ontario" in
# Canada), and allowed evidence keeps whatever tier found it. Tightening that rule is
# what would let "New York City, London, Singapore" discard, so the leak is the price of
# the invariant, deliberately paid.
LEAK_CEILING_STRINGS = 6
LEAK_CEILING_ROWS = 14


def _corpus():
    rows = []
    with open(CORPUS_PATH, encoding="utf-8") as fh:
        for line in fh:
            row = json.loads(line)
            if "_readme" in row:
                continue
            rows.append(row)
    return rows


def test_the_corpus_is_labeled_the_way_the_gate_assumes():
    rows = _corpus()
    assert len(rows) > 1500, "corpus looks truncated"
    assert {r["expect"] for r in rows} == {"keep", "discard", "either"}
    assert all(r["n"] >= 1 for r in rows)
    assert len({r["s"] for r in rows}) == len(rows), "duplicate location strings"
    # The oracle's two decidable labels must actually be decidable.
    assert all(r["us"] and not r["foreign"] for r in rows if r["expect"] == "keep")
    assert all(r["foreign"] and not r["us"] for r in rows if r["expect"] == "discard")


def test_no_us_eligible_string_is_ever_discarded():
    """THE gate. Zero tolerance, no `<=`.

    A discarded posting is reviewed by nobody; a leaked one goes on to triage
    and still reaches the human. That asymmetry is why the whole gate errs toward keep,
    and it is the one property that must survive every future widening of the resolver.
    """
    offenders = [(r["s"], r["n"], _gate(r["s"])[1])
                 for r in _corpus() if r["expect"] == "keep" and not _gate(r["s"])[0]]
    assert not offenders, (
        f"{sum(n for _, n, _ in offenders)} live rows would be silently deleted: "
        f"{offenders[:10]}")


def test_the_leak_set_is_pinned_exactly():
    leaks = [(r["s"], r["n"]) for r in _corpus() if r["expect"] == "discard"
             and _gate(r["s"])[0]]
    rows = sum(n for _, n in leaks)
    assert (len(leaks), rows) == (LEAK_CEILING_STRINGS, LEAK_CEILING_ROWS), (
        f"leak set moved to {len(leaks)} strings / {rows} rows: {sorted(leaks)}")


def test_a_discard_always_names_a_country_the_string_actually_mentions():
    """The APAC->Uganda class, as a corpus-wide invariant rather than one table row: a
    right verdict under a WRONG country name is still a bug in the audit trail.

    Scoped to SINGLE-TOKEN strings, which is where the claim is well founded. On a
    multi-token string the oracle sees only full country names while the gate also reads
    cities, so "London, Montreal, Singapore" legitimately names the United Kingdom where
    the oracle recorded only Singapore — a disagreement about which of several real
    countries to name first, not a wrong one."""
    import pycountry
    wrong = []
    for r in _corpus():
        if r["expect"] != "discard" or len(r["foreign"]) != 1:
            continue
        if len(loc._tokenize(r["s"])) != 1:
            continue
        keep, note = _gate(r["s"])
        if keep:
            continue
        want = pycountry.countries.get(alpha_2=r["foreign"][0])
        if want and want.name not in note:
            wrong.append((r["s"], note, want.name))
    assert not wrong, f"discard reason names the wrong country: {wrong[:10]}"


# --- unit table ----------------------------------------------------------

@pytest.mark.parametrize("location,allowed,want_keep,want_note", [
    # --- 2026-07-30 rebuild. The 2026-07-29 survey (9,633 rows / 1,611 distinct strings)
    # measured 317 rows kept that were clearly non-US, against a CLEAN discard side (0
    # false discards). Each block below is one of the nine failure classes it named, with
    # the string that actually leaked and the row count it cost.

    # (1) informal country names — 116 rows. pycountry knows "GB", not "UK"; the alias
    # table existed but was consulted only for the ALLOWED list, never for a token.
    ("UK", ["remote", "USA"], False, "located in United Kingdom"),
    ("LDN", ["remote", "USA"], False, "located in United Kingdom"),
    ("Great Britain - London", ["remote", "USA"], False, "located in United Kingdom"),
    ("Edinburgh, Scotland", ["remote", "USA"], False, "located in United Kingdom"),
    ("Dubai, UAE", ["remote", "USA"], False, "located in United Arab Emirates"),
    # ...and the same table fixes the mirror bug: an operator who allows "UK" used to get
    # allowed_codes {"US"} and had every UK role discarded.
    ("London", ["UK", "USA"], True, ""),

    # (2) the remote hint fired BEFORE any country resolved — 85 rows.
    ("Remote - India", ["remote", "USA"], False, "located in India"),
    ("Remote - Canada", ["remote", "USA"], False, "located in Canada"),
    ("France, Remote", ["remote", "USA"], False, "located in France"),
    ("Remote - US", ["remote", "USA"], True, "remote"),
    ("Remote", ["remote", "USA"], True, "remote"),

    # (3) US-namesake collision — 53 rows. `Ontario` resolved to Ontario, California.
    ("Toronto, Ontario, CAN", ["remote", "USA"], False, "located in Canada"),
    ("Toronto, Ontario", ["remote", "USA"], False, "located in Canada"),
    ("Ottawa, Ontario, Canada", ["remote", "USA"], False, "located in Canada"),
    ("Ontario, CA", ["remote", "USA"], True, ""),   # ...and Ontario, California still keeps

    # (4) diacritics — 32 rows. The gazetteer stores Montréal/São Paulo/Zürich; boards
    # write ASCII. 6,449 of 30,699 city keys carry non-ASCII.
    ("Montreal", ["remote", "USA"], False, "located in Canada"),
    ("Sao Paulo", ["remote", "USA"], False, "located in Brazil"),
    ("Zurich", ["remote", "USA"], False, "located in Switzerland"),
    ("Mexico City, México", ["remote", "USA"], False, "located in Mexico"),

    # (5) foreign subdivisions the city gazetteer does not carry — 25 rows.
    ("Gurugram, Haryana", ["remote", "USA"], False, "located in India"),
    ("Hyderabad, Telangana", ["remote", "USA"], False, "located in India"),
    ("Bengaluru, Karnataka", ["remote", "USA"], False, "located in India"),

    # (6) no separator at all — the tokenizer never split these, so nothing resolved.
    # A bare space/hyphen must NOT become a separator ("Winston-Salem", "Trinidad and
    # Tobago"), so a phrase-level scan catches them instead.
    ("Remote Canada", ["remote", "USA"], False, "located in Canada"),
    ("Remote Poland", ["remote", "USA"], False, "located in Poland"),
    ("India-Pune", ["remote", "USA"], False, "located in India"),
    ("Winston-Salem, NC", ["remote", "USA"], True, ""),

    # (7) region acronyms resolving to same-named villages. Right verdict, WRONG country:
    # `APAC` is a town in Uganda. A population floor cannot fix this (Apac UG 67,700 >
    # Zug CH 30,542) — only a stoplist can.
    ("APAC - India - Pune", ["remote", "USA"], False, "located in India"),
    ("EMEA", ["remote", "USA"], True, ""),
    ("Multiple Locations", ["remote", "USA"], True, ""),
    # A region that CONTAINS the US is not vague — it is weak US evidence (err toward keep).
    ("Remote, Americas; Remote, Canada; Remote, United Kingdom", ["remote", "USA"], True, "remote"),

    # (8) a foreign subdivision/parish must not outrank a major US city. `Charlotte` is a
    # parish of Saint Vincent and the Grenadines, `Fontana` a locality of Malta — reading
    # those first discarded 6 live US rows.
    ("Charlotte", ["remote", "USA"], True, ""),
    ("Fontana", ["remote", "USA"], True, ""),

    # (9) multi-country strings keep by construction — the test is `any allowed`, never
    # `all`. This single choice is what preserves the zero-false-discard invariant.
    ("New York City, London, Singapore", ["remote", "USA"], True, ""),
    ("London, Montreal, Singapore", ["remote", "USA"], False, "located in United Kingdom"),

    # --- tier 1.5 (2026-07-30, same day): three deterministic passes that took the
    # escalation set from 3.1% of rows to 1.0% without moving the leak ceiling. Built
    # after measuring that 197 of the 296 escalating rows were gazetteer gaps, not
    # judgement — a model tier would have been paying per posting for a lookup table.

    # (10) geonamescache `alternatenames` — 141k keys the primary index discarded.
    ("NYC", ["remote", "USA"], True, ""),
    ("Bangalore", ["remote", "USA"], False, "located in India"),
    ("Gurgaon", ["remote", "USA"], False, "located in India"),
    ("Frankfurt", ["remote", "USA"], False, "located in Germany"),
    # ...but a SHORT alias needs a big city behind it, or facility codes collide: `MOD`
    # is an alternate name for a small US place, and it made this row keep as US-eligible
    # while naming India twice.
    ("Sanand - 303A - AT/SSD/MOD, India", ["remote", "USA"], False, "located in India"),

    # (11) site-code formats with no separator the tokenizer recognises. Splitting on
    # `- . /` up front would shred "Winston-Salem", so it only retries a token that
    # already resolved to nothing.
    ("FR-Paris", ["remote", "USA"], False, "located in France"),
    ("PL-Warsaw-Lixa C", ["remote", "USA"], False, "located in Poland"),
    ("NO-Oslo-MSO", ["remote", "USA"], False, "located in Norway"),
    # A 2-letter prefix that is BOTH a US state code and a country code reads as the
    # country only when another part corroborates it...
    ("DE-Germany-Remote", ["remote", "USA"], False, "located in Germany"),
    ("CO-Colombia-Remote", ["remote", "USA"], False, "located in Colombia"),
    ("CA-Toronto-York St 24/25", ["remote", "USA"], False, "located in Canada"),
    # ...and stays the STATE when nothing does: VA is Virginia here, not the Holy See.
    ("USA.VA.Reston", ["remote", "USA"], True, ""),

    # (12) trailing facility nouns, stripped only after every index missed.
    ("San Francisco HQ", ["remote", "USA"], True, ""),
    ("New York City Office", ["remote", "USA"], True, ""),
    ("London Office", ["remote", "USA"], False, "located in United Kingdom"),

    # --- preserved: cases earlier eras paid for, which the rebuild must not break.
    ("London, ON", ["Canada", "USA", "remote"], True, ""),      # D8: Canadian London
    ("Hyderabad, TS", ["Canada", "USA", "remote"], True, ""),   # accepted miss, now escalated
    ("Atlanta, Georgia", ["remote", "USA"], True, ""),          # state beats country
    ("885 GEORGIA ST W:VANCOUVER", ["remote", "USA"], True, ""),  # ...and in free text too
    ("Chicago, IL", ["USA"], True, ""),                    # US postal code, not Israel
    # #206: no country is assumed - only listed places count.
    ("New York, NY", ["Canada"], False, "located in United States"),
    ("New York, NY", ["remote"], False, "located in United States"),
    # A listed state keeps a posting in it (#569: and only there, see the state cases below).
    # A stored city or area entry, which the web refuses now, reads as before (#206 review).
    ("San Francisco, CA", ["California"], True, ""),
    ("Austin, TX", ["Texas"], True, ""),
    ("Brooklyn, NY", ["New York"], True, ""),
    ("Boston, MA", ["Boston, MA"], True, ""),
    ("Seattle, Washington, United States", ["Seattle, WA"], True, ""),
    ("Bangalore, India", ["California"], False, "located in India"),
    # A region keeps when it contains a listed country.
    ("Remote - North America", ["Canada", "remote"], True, "remote"),
    ("Americas", ["Mexico"], True, ""),
    ("Atlanta, GA", ["Georgia"], True, ""),             # state AND country: both count
    ("Toronto, Ontario, Canada", ["North America"], True, ""),
    ("San Francisco, CA", ["Bay Area"], False, "located in United States"),  # no guessed country
    ("Manila, Philippines", ["Bay Area"], False, "located in Philippines"),
    ("Austin, TX", ["Ontario"], False, "located in United States"),
    ("Austin, TX", ["US Remote"], True, ""),
    ("Washington, D.C.", ["Washington D.C."], True, ""),
    ("Arlington, VA", ["Washington, DC"], True, ""),
    ("Casablanca, Morocco", ["Boston, MA"], False, "located in Morocco"),
    ("Bangalore, India", ["Indianapolis, IN"], False, "located in India"),
    ("Sydney, NSW, Australia", ["New South Wales"], True, ""),
    ("London, UK", ["New South Wales"], False, "located in United Kingdom"),
    ("Sacramento, CA", ["USA"], True, ""),                 # CA=California, not Canada
    ("", ["remote", "USA"], True, ""),
    (None, ["remote", "USA"], True, ""),
])
def test_location_verdict(location, allowed, want_keep, want_note):
    passed, note = _gate(location, allowed)
    assert passed is want_keep, (location, allowed)
    assert note == want_note, (location, allowed)


@pytest.mark.parametrize("location,allowed,country", [
    ("Santiago, Chile", ALLOWED, "Chile"),
    ("Santiago / Chile", ALLOWED, "Chile"),
    ("Santiago, Valparaíso", ALLOWED, "Chile"),
    ("Caesarea, Israel", ALLOWED, "Israel"),                     # not in the gazetteer
    ("Portland, OR, USA", ["Canada"], "United States"),
    ("London, Ontario, Canada", ["Japan"], "Canada"),
    ("Tbilisi, Georgia", ["Canada"], "Georgia"),                 # reads as the US state too
    ("Berlin, DE", ["Canada"], "Germany"),                       # so does Delaware's code
    ("London, Montreal, Singapore", ALLOWED, "United Kingdom"),  # London is in neither
    ("London, Singapore", ALLOWED, "United Kingdom"),
])
def test_a_cut_names_the_country_the_first_place_is_in(location, allowed, country):
    assert loc.location_verdict(location, allowed) == (False, f"located in {country}")


# --- no verdict ----------------------------------------------------------

@pytest.mark.parametrize("location,want", [
    ("Bangalore, India", (False, "located in India")),   # Tier A
    ("Sunnyvale, CA, USA", (True, "")),                  # Tier A
    ("Montreal", (False, "located in Canada")),          # Tier B, corroborated
    ("Remote", (True, "remote")),                        # vague, but the remote rule decides
    ("NYC", (True, "")),                                 # the alias index
    ("", (True, "")),
    ("EMEA", None),
    ("London, ON", None),                                # lone city + unresolvable region
    # Bangalore resolves, but "Bagmane Tridib" does not, so corroboration still withholds
    # — the SAME rule that protects "London, ON". Exempting unambiguous city names was
    # measured (26 rows) and REJECTED: it discarded "1067 Energy, Coast, and Environment
    # Building" as Tanzania (via "Coast") and an Israeli site as Italy. A rule that gains
    # 26 rows by inventing false discards is not a gain.
    ("Bangalore - Bagmane Tridib", None),
    ("Penn State University Park", None),
])
def test_a_location_with_no_evidence_gets_no_verdict(location, want):
    assert loc.location_verdict(location, ALLOWED) == want, location


def test_few_live_strings_are_left_with_no_verdict():
    """The share of live rows the gazetteer cannot read, counted in rows."""
    rows = _corpus()
    silent = sum(r["n"] for r in rows if loc.location_verdict(r["s"], ALLOWED) is None)
    assert silent / sum(r["n"] for r in rows) < 0.03, silent


def test_token_country_resolves_states_countries_and_cities():
    assert loc._token_country("London") == "GB"           # foreign city (no US namesake)
    assert loc._token_country("New York City") == "US"     # US city
    assert loc._token_country("Chicago") == "US"
    assert loc._token_country("CA") == "US"                # US state code, NOT Canada
    assert loc._token_country("Georgia") == "US"           # US state, NOT the country
    assert loc._token_country("China") == "CN"             # country name
    assert loc._token_country("UK") == "GB"                # informal spelling
    assert loc._token_country("Montreal") == "CA"          # diacritic-folded
    assert loc._token_country("Telangana") == "IN"         # foreign subdivision
    assert loc._token_country("EMEA") is None              # region, not a place
    assert loc._token_country("Nowhereville") is None      # unresolved


def test_folding_is_the_same_function_everywhere():
    assert loc._fold("Montréal") == loc._fold("Montreal") == "montreal"
    assert loc._fold("  ZÜRICH  ") == "zurich"
    assert loc._fold("U.S.A.") == "usa"


# --- #569: a US state entry is matched at state level ---------------------------

@pytest.mark.parametrize("location,allowed,want", [
    ("Boston, MA", ["MA"], (True, "")),
    ("Boston, MA", ["Massachusetts"], (True, "")),
    ("Cambridge, MA", ["massachusetts"], (True, "")),
    ("Boston", ["MA"], (True, "")),                          # a US city reads as its state
    ("San Francisco Bay Area", ["CA"], (True, "")),
    ("NYC", ["New York"], (True, "")),
    ("Washington, D.C.", ["DC"], (True, "")),
    ("Austin, TX", ["MA"], (False, "located in Texas")),     # not the whole US
    ("Austin, TX", ["Massachusetts"], (False, "located in Texas")),
    ("Portland, ME", ["OR"], (False, "located in Maine")),   # the named state beats the city
    ("Cambridge", ["MA"], (False, "located in United Kingdom")),
    ("London, UK; Austin, TX", ["MA"], (False, "located in United Kingdom")),
    ("Austin, TX; Boston, MA", ["MA"], (True, "")),          # any, never all
    ("Toronto, Canada", ["CA"], (False, "located in Canada")),  # CA is California
    # A posting in the US that names no state: no evidence, the #428 rule.
    ("United States", ["MA"], None),
    ("Remote - US", ["MA"], None),
    ("Remote - US", ["MA", "remote"], (True, "remote")),
    ("Remote - India", ["MA", "remote"], (False, "located in India")),
    ("Remote", ["MA", "remote"], (True, "remote")),
    ("EMEA", ["MA"], None),
    # Beside a country entry, the country matches as before.
    ("Austin, TX", ["MA", "USA"], (True, "")),
    ("Toronto", ["Texas", "Canada"], (True, "")),
    ("Austin, TX", ["Texas", "Canada"], (True, "")),
    ("Denver, CO", ["Texas", "Canada"], (False, "located in Colorado")),
    # Georgia is a state and a country: it names both, and no other state.
    ("Atlanta, GA", ["Georgia"], (True, "")),
    ("Tbilisi, Georgia", ["Georgia"], (True, "")),
    ("Austin, TX", ["Georgia"], (False, "located in Texas")),
    # A US city reading never outvotes a foreign country named beside it (#589 review)...
    ("San Jose, Costa Rica", ["CA"], (False, "located in Costa Rica")),
    ("San Jose, Costa Rica", ["TX"], (False, "located in Costa Rica")),
    ("Toledo, Spain", ["OH"], (False, "located in Spain")),
    ("Richmond, BC", ["VA"], None),                          # uncorroborated, as at country level
    ("Vancouver, BC", ["WA"], None),
    # ...while a state token keeps beside one: any listed place keeps.
    ("London, UK; Boston, MA", ["MA"], (True, "")),
    ("San Jose, CA", ["CA"], (True, "")),
    # Washington is the state or the District.
    ("Washington, DC", ["WA"], (False, "located in District of Columbia")),
    ("Washington, D.C.", ["Washington"], (False, "located in District of Columbia")),
    ("Washington, District of Columbia", ["WA"], (False, "located in District of Columbia")),
    ("Washington, DC", ["DC"], (True, "")),
    ("Washington", ["WA"], None),
    ("Seattle, Washington", ["WA"], (True, "")),
    # A name that is a country's too is a state only beside another US sign.
    ("Tbilisi, Georgia", ["GA"], (False, "located in Georgia")),
    ("Georgia", ["GA"], None),
    ("Atlanta, Georgia", ["GA"], (True, "")),
    # A city whose US namesakes are in several states names none.
    ("Springfield", ["IL"], None),
    ("Kansas City", ["KS"], None),
    ("Kansas City, MO", ["KS"], (False, "located in Missouri")),
    ("Kansas City, MO", ["MO"], (True, "")),
])
def test_a_state_entry_keeps_the_postings_in_that_state(location, allowed, want):
    assert loc.location_verdict(location, allowed) == want, (location, allowed)


@pytest.mark.parametrize("entry,read", [
    ("MA", (set(), {"MA"})), ("massachusetts", (set(), {"MA"})), ("CA", (set(), {"CA"})),
    ("IN", (set(), {"IN"})), ("Georgia", ({"GE"}, {"GA"})), ("Washington D.C.", (set(), {"DC"})),
    ("USA", ({"US"}, set())), ("United Kingdom", ({"GB"}, set())), ("Deutschland", None),
    ("Iran", ({"IR"}, set())), ("Russia", ({"RU"}, set())), ("North America", ({"US", "CA", "MX"}, set())),
    ("NAM", ({"US", "CA", "MX"}, set())),  # the region, as a posting token reads it, not Namibia
    ("remote", (set(), set())), ("Boston", None), ("Bay Area", None), ("Europe", None),
    ("Boston, MA", None), ("840", None),
])
def test_an_entry_names_countries_or_us_states(entry, read):
    got = loc.location_entry(entry)
    assert (got if got is None else (set(got[0]), set(got[1]))) == read, entry


def test_a_stored_city_entry_still_reads_as_before():
    """The web and MCP refuse a city or an area now; one stored before #569 is flagged in
    Settings and reads as it did: its country, or only postings that name it."""
    assert loc.location_entry("Boston") is None
    assert loc.location_verdict("Austin, TX", ["Boston"]) == (True, "")
    assert loc.location_verdict("San Francisco, CA", ["Bay Area"]) == (False, "located in United States")
    assert loc.location_verdict("Bay Area", ["Bay Area"]) == (True, "")


def test_the_web_validates_against_the_same_entries():
    web = Path(__file__).resolve().parents[2] / "web" / "src" / "lib" / "location-entries.json"
    assert web.read_text(encoding="utf-8") == loc.location_entries_json(), (
        "regenerate: cd apps/worker && PYTHONPATH=. python3 -m ats_worker.requirements.location "
        "> ../web/src/lib/location-entries.json")
