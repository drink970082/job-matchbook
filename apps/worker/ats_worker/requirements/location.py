"""Location gazetteer: deterministic country/US-state/subdivision/city resolution backing
the LOCATION requirements gate (`location_verdict`) — no LLM. Country and
subdivision data comes from pycountry (countries at import, subdivisions lazily); the city
index (geonamescache) is a heavier payload and also stays lazy, built on first use.

**Evidence tiers, not first-match.** Every token is classified once, then the verdict is
read off the strongest evidence present:

  TIER A — a token that NAMES a country (including informal spellings: "UK", "England",
           "Great Britain") or a US state. Self-corroborating: one such token decides,
           and it outranks the remote hint.
  TIER B — a foreign subdivision ("Telangana", "Ontario") or a gazetteer city
           ("Montreal"). Weaker: a city name is ambiguous across countries, so Tier B
           discards only when CORROBORATED (see `location_verdict`). It still KEEPS on
           its own — allowed evidence is allowed evidence whatever tier found it.
           Subdivision outranks city within the tier, which is what makes "Ontario" read
           as the Canadian province rather than Ontario, California.
  neither — no verdict is recorded at all. The gate stays silent rather than guessing, and
           the posting keeps.

The tiering is what fixes the 2026-07-29 leak survey's six mechanical failure classes at
once: informal country names, the remote hint firing before resolution, city-derived US
evidence outvoting a named country, ASCII-vs-diacritic city misses, unknown foreign
subdivisions, and region acronyms resolving to same-named villages.
"""
from __future__ import annotations

import json
import re
import unicodedata
from collections import defaultdict
from functools import lru_cache

import pycountry

# The 4B model tends to invent remote=true out of silence. We only honour that guess
# when the LOCATION STRING actually says remote (see location_verdict); this can only
# DOWNGRADE an unsupported guess, so it never causes a wrong discard.
_REMOTE_HINTS = ("remote", "work from home", "work-from-home", "wfh", "work from anywhere",
                 "fully remote", "remotely", "location independent", "location-independent")


def _fold(value) -> str:
    """Canonical comparison key: NFKD-decompose, drop combining marks, lowercase, drop
    dots, collapse whitespace. ONE folding function for every index and every lookup —
    boards write "Montreal"/"Sao Paulo"/"Zurich" while geonamescache stores "Montréal"/
    "São Paulo"/"Zürich", and 6,449 of its 30,699 city keys carry non-ASCII, so an
    unfolded index leaves a fifth of the world unreachable."""
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    return " ".join(text.replace(".", "").lower().split())


# Informal country spellings -> ISO alpha-2. Keyed by FOLDED phrase and consulted by
# `_country_code`, so both the candidate's allowed list and the posting's tokens resolve
# through it. Before 2026-07-30 this map existed but was read only when comparing against
# the allowed list, never when resolving a token — which is why `UK` (116 rows) sailed
# through: pycountry knows "GB", not "UK". It also silently broke the other direction,
# `locations: ["UK", "USA"]` yielding allowed_codes {"US"} and discarding every UK role.
# Seeded from the spellings actually observed in the live corpus, not from imagination.
_COUNTRY_ALIASES = {
    "us": "US", "usa": "US", "america": "US", "united states": "US",
    "united states of america": "US", "the united states": "US",
    "uk": "GB", "gb": "GB", "gbr": "GB", "united kingdom": "GB", "britain": "GB",
    "great britain": "GB", "england": "GB", "scotland": "GB", "wales": "GB",
    "northern ireland": "GB", "greater london": "GB", "ldn": "GB",
    "uae": "AE", "emirates": "AE",
    "republic of korea": "KR", "south korea": "KR",
}

# Region acronyms, work-arrangement words and placeholders. These name no country, so
# they must resolve to NOTHING rather than to a same-named village — `APAC` is a town in
# Uganda (pop 67,700) and used to discard "APAC - India - Pune" as a Ugandan posting.
# A population floor cannot fix that class: Apac UG outranks Zug CH (30,542), so any
# floor that kills the acronym also kills legitimate small European cities. A stoplist can.
# Distinct from an UNKNOWN token: a vague token is knowingly uninformative, so it never
# blocks corroboration, whereas an unknown one does.
_VAGUE_TOKENS = frozenset({
    "remote", "hybrid", "on-site", "onsite", "in-office", "flexible", "anywhere",
    "worldwide", "global", "international", "multiple locations", "multiple cities",
    "various", "various locations", "other", "tbd", "n/a", "hq", "headquarters",
    "emea", "apac", "apj", "latam", "anz", "mena", "eu", "europe", "asia",
    "asia pacific",
})

# Regions that CONTAIN the United States. They name no single country, but they are not
# uninformative either: "Remote, Americas; Remote, Canada; Remote, United Kingdom" is
# US-eligible, and treating "Americas" as empty let the named Canada/UK discard it. So
# they contribute US as weak evidence — err toward keep (PRINCIPLES 3). The cost is
# accepted and one-directional: "AMER - Canada - Ontario - Toronto" now keeps too, which
# is one triage call rather than a silently deleted job. LATAM is deliberately NOT
# here: it excludes the US.
# ("NA" is deliberately absent: it is Namibia's ISO code and appears in no live string.)
_US_INCLUSIVE_REGIONS = frozenset({
    "americas", "amer", "amers", "nam", "namer", "north america",
})

# The countries each of those regions contains (#206): with no country assumed, a
# region keeps for a user who listed any member ("Remote - North America" for Canada).
_NORTH_AMERICA = frozenset({"US", "CA", "MX"})
_AMERICAS = _NORTH_AMERICA | frozenset({
    "AR", "BO", "BR", "BZ", "CL", "CO", "CR", "CU", "DO", "EC", "GT", "GY", "HN", "HT",
    "JM", "NI", "PA", "PE", "PR", "PY", "SR", "SV", "TT", "UY", "VE", "BS", "BB",
})
_REGION_MEMBERS = {"north america": _NORTH_AMERICA, "nam": _NORTH_AMERICA,
                   "namer": _NORTH_AMERICA, "americas": _AMERICAS, "amer": _AMERICAS,
                   "amers": _AMERICAS}

# US subdivisions (states + territories), built once at import. Used to KEEP a US
# role whose location string names only a state ("New York, New York", "Austin, TX")
# and to win the state/country name collision ("Atlanta, Georgia": Georgia is a US
# state AND a country — the state reading wins, see `_classify_token`'s ordering).
_US_STATE_NAMES = {_fold(s.name) for s in pycountry.subdivisions if s.country_code == "US"}
_US_STATE_CODES = {s.code.split("-")[1] for s in pycountry.subdivisions if s.country_code == "US"}


def _mentions(description: str, hints: tuple[str, ...]) -> bool:
    """True if `description` contains any of `hints`.

    Its one caller, `location_verdict`, passes the LOCATION STRING (not the JD) to test it
    for remote wording."""
    t = (description or "").lower()
    return any(h in t for h in hints)


def _norm_loc(value) -> str:
    """Normalise a location entry for direct comparison against the allowed list.
    Country spellings fold together (United States == USA == US) via `_country_code`,
    so an allowed "UK" matches a token "United Kingdom"."""
    folded = _fold(value)
    code = _country_code(folded)
    return code or folded


def _is_us_state(token: str) -> bool:
    """True if `token` is a US state/territory name ('California') or 2-letter code ('CA')."""
    return _fold(token) in _US_STATE_NAMES or str(token).strip().upper() in _US_STATE_CODES


def _country_code(token: str) -> str | None:
    """ISO alpha-2 for a country name/code token ('China'->'CN', 'USA'->'US', 'UK'->'GB'),
    else None. Consults the informal-alias table BEFORE pycountry, which knows only the
    official names."""
    folded = _fold(token)
    if not folded:
        return None
    alias = _COUNTRY_ALIASES.get(folded)
    if alias:
        return alias
    try:
        return pycountry.countries.lookup(str(token).strip()).alpha_2
    except LookupError:
        return None


_SUBDIVISION_INDEX: dict[str, str] | None = None


def _subdivision_index() -> dict[str, str]:
    """Lazy index: folded FOREIGN subdivision name -> ISO alpha-2. A name is admitted only
    when it is unambiguous (maps to exactly one country) and is not a US state name, so
    'Florida'/'Maryland'/'Montana' — US states that are also foreign subdivisions — keep
    their US reading. Gives the gate 'Telangana', 'Haryana', 'Ontario', 'British Columbia',
    'New South Wales', which the city gazetteer does not carry.

    2-letter subdivision CODES are deliberately excluded: 51 of them collide with US state
    codes, and 'ON' alone is ambiguous across Canada, Namibia and Nigeria. That is why
    'London, ON' stays uncorroborated (and therefore kept) — by choice, not by accident."""
    global _SUBDIVISION_INDEX
    if _SUBDIVISION_INDEX is None:
        by_name: dict[str, set] = {}
        for sub in pycountry.subdivisions:
            if sub.country_code == "US":
                continue
            folded = _fold(sub.name)
            if not folded or folded in _US_STATE_NAMES:
                continue
            by_name.setdefault(folded, set()).add(sub.country_code)
        _SUBDIVISION_INDEX = {k: next(iter(v)) for k, v in by_name.items() if len(v) == 1}
    return _SUBDIVISION_INDEX


_CITY_INDEX: dict[str, str] | None = None


def _city_index() -> dict[str, str]:
    """Lazy geonamescache index: FOLDED city name -> ISO alpha-2 of the HIGHEST-POPULATION
    city with that name. Built once (~31k cities) on first use — fine for the batch worker.
    Folding is what lets a board's ASCII "Montreal"/"Sao Paulo"/"Zurich" reach the stored
    "Montréal"/"São Paulo"/"Zürich". No US bias: a tiny US namesake (Paris TX, Amsterdam
    NY) must NOT override the world city it shares a name with, or clearly-foreign postings
    would leak through the gate."""
    global _CITY_INDEX
    if _CITY_INDEX is None:
        import geonamescache  # heavy data payload — deferred to first location gate
        idx: dict[str, str] = {}
        best: dict[str, int] = {}
        for c in geonamescache.GeonamesCache().get_cities().values():
            name = _fold(c["name"])
            pop = c.get("population") or 0
            if name not in best or pop > best[name]:
                best[name] = pop
                idx[name] = c["countrycode"]
        _CITY_INDEX = idx
    return _CITY_INDEX


_ALIAS_INDEX: dict[str, str] | None = None


def _alias_index() -> dict[str, str]:
    """Lazy index of geonamescache's `alternatenames` — the endonyms, abbreviations and
    former names boards actually write: `NYC`, `Bangalore` (indexed as Bengaluru),
    `Gurgaon` (Gurugram), `Frankfurt` (Frankfurt am Main), `Bombay`. 141k keys the
    primary index throws away, and the single largest remaining source of unresolved
    strings after the 2026-07-30 rebuild.

    Same highest-population-wins policy as `_city_index`, and consulted only AFTER it,
    so an alias can never override a primary name. ASCII-only and 3+ characters: the
    alternatenames list is full of non-Latin scripts and 2-letter stubs that would
    collide with country and US-state codes.

    SHORT aliases additionally need a big city behind them. A 3-4 character alias is
    mostly noise — `MOD` is an alternate name for some small US place, and it made
    `Sanand - 303A - AT/SSD/MOD, India` keep as US-eligible despite naming India twice.
    Requiring a million people for those keeps the ones boards actually write (`NYC` ->
    New York) and drops the facility-code collisions; longer aliases (`Bangalore`,
    `Gurgaon`, `Frankfurt`) carry enough signal on their own."""
    global _ALIAS_INDEX
    if _ALIAS_INDEX is None:
        import geonamescache
        idx: dict[str, str] = {}
        best: dict[str, int] = {}
        for c in geonamescache.GeonamesCache().get_cities().values():
            pop = c.get("population") or 0
            for alt in (c.get("alternatenames") or []):
                name = _fold(alt)
                if len(name) < 3 or not name.isascii():
                    continue
                if len(name) <= 4 and pop < 1_000_000:
                    continue
                if name not in best or pop > best[name]:
                    best[name] = pop
                    idx[name] = c["countrycode"]
        _ALIAS_INDEX = idx
    return _ALIAS_INDEX


# Site/facility nouns boards append to a real place name ("San Francisco HQ", "London
# Office", "San Francisco Bay Area"). Stripped only as a LAST resort, after the token
# failed every index, so a real place called "... Office" is never shadowed.
_SITE_SUFFIXES = ("bay area", "metro area", "metropolitan area", "greater area", "area",
                  "headquarters", "head office", "office", "hq", "campus", "site",
                  "location", "region")


def _strip_site_suffix(folded: str) -> str:
    """'san francisco hq' -> 'san francisco'. Returns the input unchanged when nothing
    strips, so callers can test for a change."""
    for suffix in _SITE_SUFFIXES:
        if folded.endswith(" " + suffix):
            return folded[: -(len(suffix) + 1)].strip()
    return folded


def _classify_token(token: str) -> tuple[str, str | None]:
    """Classify one location token as (kind, ISO alpha-2 or None). Kinds:
    'vague' | 'country' | 'us_state' | 'subdivision' | 'city' | 'unknown'.

    ORDER IS LOAD-BEARING:
      1. vague     — a stoplist hit names no place at all (kills the APAC->Uganda class).
      2. us_state  — before country so 'Georgia' reads as the state, not the country;
                     before subdivision so 'Florida'/'Maryland'/'Montana' stay US.
      3. country   — alias table, then pycountry.
      4. subdivision — foreign, unambiguous, name-only.
      5. city      — folded gazetteer, highest population wins.
      6. alias     — geonamescache alternatenames ('NYC', 'Bangalore', 'Frankfurt'),
                     after the primary index so it can only ADD resolutions.
      7. site-noun strip — one retry with a trailing facility word removed
                     ('San Francisco HQ' -> 'San Francisco'), last so a real place is
                     never shadowed by it.
      8. unknown   — resolves to nothing AND is not knowingly uninformative, so it
                     withholds corroboration from a lone city reading.
    """
    raw = str(token or "").strip()
    folded = _fold(raw)
    if not folded:
        return "unknown", None
    if folded in _VAGUE_TOKENS:
        return "vague", None
    if folded in _US_INCLUSIVE_REGIONS:
        return "region", "US"
    if _is_us_state(raw):
        return "us_state", "US"
    code = _country_code(raw)
    if code:
        return "country", code
    sub = _subdivision_index().get(folded)
    if sub:
        return "subdivision", sub
    city = _city_index().get(folded) or _alias_index().get(folded)
    if city:
        return "city", city
    stripped = _strip_site_suffix(folded)
    if stripped != folded and stripped:
        kind, code = _classify_token(stripped)
        if kind != "unknown":
            return kind, code
    return "unknown", None


def _weak_readings(token: str) -> set[str]:
    """EVERY Tier-B country a token could denote — its subdivision reading AND its city
    reading, not just the winning one.

    A fixed precedence between the two cannot work, and both directions have a live
    counter-example: 'Ontario' must read as the Canadian province (so 'Toronto, Ontario'
    discards) while 'Charlotte' must read as the US city (it is also a parish of Saint
    Vincent and the Grenadines, and preferring the subdivision discarded 4 live US rows as
    Saint Vincent and the Grenadines; 'Fontana' is the same story via Malta).
    So a token votes for both, and `location_verdict` lets the SUPPORTING-TOKEN COUNT
    settle it: 'Toronto, Ontario' gives Canada two votes to America's one, while a bare
    'Charlotte' ties 1-1 and the US reading keeps it."""
    folded = _fold(token)
    if not folded or folded in _VAGUE_TOKENS:
        return set()
    if folded in _US_INCLUSIVE_REGIONS:
        return {"US"}
    out = set()
    sub = _subdivision_index().get(folded)
    if sub:
        out.add(sub)
    for index in (_city_index(), _alias_index()):
        city = index.get(folded)
        if city:
            out.add(city)
            break
    if not out:
        stripped = _strip_site_suffix(folded)
        if stripped != folded and stripped:
            return _weak_readings(stripped)
    return out


def _token_country(token: str) -> str | None:
    """ISO alpha-2 for a single location token, or None if it names no place. Thin wrapper
    over `_classify_token` kept for callers that only want the code."""
    return _classify_token(token)[1]


def _country_name(code: str) -> str:
    """Human country name for an ISO alpha-2 code (used in the discard reason)."""
    c = pycountry.countries.get(alpha_2=code)
    return c.name if c else code


_PHRASE_RE: re.Pattern | None = None


def _phrase_countries(location_str) -> list[tuple[str, str]]:
    """Country names appearing as whole words ANYWHERE in the string, in order — for the
    boards that use no separator the tokenizer recognises: "Remote Canada", "Remote
    Poland", "India-Pune", "MX-Mexico-Remote", "Glasgow, UK (ZUK118)". Tokenizing alone
    left 40+ live rows unresolved because a bare space or hyphen is not a separator (and
    must not become one — "Winston-Salem" and "Trinidad and Tobago" depend on that).

    Only names of 4+ characters and the explicit alias spellings are scanned, so short
    ISO codes ("CA", "IN", "OR") can never fire here — those stay a token-level decision
    where the US-state reading wins."""
    global _PHRASE_RE
    if _PHRASE_RE is None:
        names = {k for k in _COUNTRY_ALIASES if len(k) >= 2}
        for country in pycountry.countries:
            for attr in ("name", "common_name", "official_name"):
                value = getattr(country, attr, None)
                if value and len(value) >= 4 and "," not in value:
                    names.add(_fold(value))
        # A US state name must never be read as a foreign country by a free-text scan:
        # "885 GEORGIA ST W:VANCOUVER" is a street address, and matching the country
        # Georgia in it produced a discard reason naming the wrong continent. The
        # state/country collision stays a TOKEN-level decision, where us_state wins.
        names -= _US_STATE_NAMES
        ordered = sorted(names, key=len, reverse=True)
        _PHRASE_RE = re.compile(r"(?<![a-z])(" + "|".join(re.escape(n) for n in ordered)
                                + r")(?![a-z])")
    folded = _fold(location_str)
    out = []
    for match in _PHRASE_RE.finditer(folded):
        code = _country_code(match.group(1))
        if code:
            out.append((match.group(1), code))
    return out


# The punctuation the primary tokenizer deliberately ignores, used ONLY to retry a token
# that already resolved to nothing. Splitting on these up front would shred
# "Winston-Salem"; splitting only on failure cannot, because "Winston-Salem" resolves.
_SUBPART_RE = re.compile(r"[-–—./\\]+")


def _expand_unresolved(classified: list) -> list:
    """Give every token that named nothing one more chance, split on `- . /` — the
    site-code formats boards use with no separator the splitter recognises:
    `PL-Warsaw-Lixa C`, `FR-Paris`, `NO-Oslo-MSO`, `USA.VA.Reston`, `IN-Pune`.

    Sub-parts are appended as ordinary tokens, so the normal tiering decides: an
    unambiguous country prefix (`FR`, `NO`, `PL`, `AU`) becomes Tier A and discards.
    A prefix that collides with a US state code is read as the COUNTRY only when a
    later part corroborates it — `DE-Germany-Remote` and `CO-Colombia-Remote` name their
    country twice, and `CA-Toronto` has Toronto to vouch for Canada, while `USA.VA.Reston`
    keeps Virginia because nothing there points at the Holy See. Uncorroborated, the
    state reading wins and the row keeps: err toward keep, no worse than the unresolved
    status quo.

    A token whose parts all still fail keeps its original `unknown` classification, so
    it goes on withholding corroboration."""
    out = []
    for entry in classified:
        token, kind, _code = entry
        if kind != "unknown":
            out.append(entry)
            continue
        parts = [p for p in _SUBPART_RE.split(str(token)) if p.strip()]
        if len(parts) < 2:
            out.append(entry)
            continue
        resolved = [(p, *_classify_token(p)) for p in parts]
        # Corroborated country prefix: a part read as a US state whose 2-letter code is
        # ALSO a country code that another part independently names.
        others = {c for _, k, c in resolved if c and k != "us_state"}
        resolved = [
            (p, "country", _country_code(p))
            if k == "us_state" and len(p.strip()) == 2 and _country_code(p) in others
            else (p, k, c)
            for p, k, c in resolved
        ]
        resolved = [r for r in resolved if r[1] != "unknown"]
        out.extend(resolved or [entry])
    return out


def _allowed_entry_codes(entry) -> set[str]:
    """The countries a STORED entry that is not a country or a US state names (#569: the web
    and MCP refuse such an entry now, and Settings flags one stored before): read as before,
    classified exactly as a posting's tokens are (`_classify_token`: a US state wins over the
    country sharing its code, so "Boston, MA" is the US, not Morocco): countries, US states,
    a region's members, a country inside a phrase ("US Remote"). A city/area reading counts
    only when it names exactly one country; an ambiguous one ("Bay Area") adds nothing, and
    such an entry still keeps postings that name it through the direct match."""
    text = str(entry)
    codes: set[str] = set()
    weak: list[set[str]] = []
    for t in dict.fromkeys([text, *_tokenize(text)]):
        kind, code = _classify_token(t)
        if kind == "region":
            codes |= _REGION_MEMBERS.get(_fold(t), {"US"})
        elif kind in ("country", "us_state") and code:
            codes.add(code)
            if kind == "us_state" and len(t.strip()) > 2 and _country_code(t):
                codes.add(_country_code(t))
        elif kind in ("city", "subdivision"):
            weak.append(_weak_readings(t))
    if not codes and weak:
        codes |= set().union(*(w for w in weak if len(w) == 1))
    if not codes:  # last resort: a country named inside a phrase ("US Remote")
        codes |= {c for _, c in _phrase_countries(text)}
    return codes


# Country spellings an ENTRY may use beyond pycountry's names and `_COUNTRY_ALIASES`. Read
# only for the candidate's list, never for a posting's tokens, so they move no posting verdict
# the corpus tests pin.
_ENTRY_COUNTRY_ALIASES = {
    "russia": "RU", "turkey": "TR", "brunei": "BN", "ivory coast": "CI", "cape verde": "CV",
    "macau": "MO", "vatican": "VA", "vatican city": "VA", "burma": "MM", "holland": "NL",
    "the netherlands": "NL", "swaziland": "SZ",
}
_ENTRY_STATE_ALIASES = {"washington dc": "DC"}


@lru_cache(maxsize=None)
def _entry_index() -> dict[str, tuple[frozenset, frozenset]]:
    """Folded entry -> (the countries it names, the US states it names) (#569). The only
    entries a profile takes, besides `remote`: a country's name, ISO code or alias, a
    region of countries (`North America`), a US state's name or two-letter code. A state
    code wins over the country sharing it, as in `_classify_token` (`CA` is California,
    `IN` Indiana); a name that is both, such as `Georgia`, names both. The web validates
    against the keys (apps/web/src/lib/location-entries.json, checked by test_location)."""
    countries: dict[str, set] = defaultdict(set)
    states: dict[str, set] = defaultdict(set)
    prefixes: dict[str, set] = defaultdict(set)
    for c in pycountry.countries:
        for attr in ("alpha_2", "alpha_3", "name", "official_name", "common_name"):
            value = getattr(c, attr, None)
            if value:
                countries[_fold(value)].add(c.alpha_2)
                if ", " in value:  # "Iran, Islamic Republic of" -> "Iran", when only one has it
                    prefixes[_fold(value.split(",")[0])].add(c.alpha_2)
    for name, codes in prefixes.items():
        if len(codes) == 1 and name not in countries:
            countries[name] |= codes
    for table in (_COUNTRY_ALIASES, _ENTRY_COUNTRY_ALIASES):
        for name, code in table.items():
            countries[name].add(code)
    for name, members in _REGION_MEMBERS.items():  # "NAM" is North America, as a token reads it
        countries[name] = set(members)
    for sub in pycountry.subdivisions:
        if sub.country_code == "US":
            code = sub.code.split("-")[1]
            states[_fold(sub.name)].add(code)
            countries.pop(code.lower(), None)
            states[code.lower()].add(code)
    for name, code in _ENTRY_STATE_ALIASES.items():
        states[name].add(code)
    return {k: (frozenset(countries.get(k, ())), frozenset(states.get(k, ())))
            for k in set(countries) | set(states) if k}


def location_entries() -> list[str]:
    """Every folded entry a profile takes, sorted: the content of location-entries.json."""
    return sorted(_entry_index())


def location_entry(entry) -> tuple[frozenset, frozenset] | None:
    """(countries, US states) an allowed entry names, or None when it is neither a country
    nor a US state (a city, an area, `Europe`). `remote` is a work arrangement: ((), ())."""
    folded = _fold(entry)
    if folded == "remote":
        return frozenset(), frozenset()
    return _entry_index().get(folded)


_US_STATE_BY_NAME = {_fold(s.name): s.code.split("-")[1]
                     for s in pycountry.subdivisions if s.country_code == "US"}


def _state_code(token) -> str | None:
    """'Texas', 'TX' or 'D.C.' -> the state's code."""
    folded = _fold(token)
    return _US_STATE_BY_NAME.get(folded) or (folded.upper() if folded.upper() in _US_STATE_CODES else None)


@lru_cache(maxsize=None)
def _us_city_states() -> dict[str, str]:
    """Folded city name or alias -> its US state, for the names whose reading in
    `_city_index`/`_alias_index` is a US city and whose every US namesake is in one state:
    'Boston' is Massachusetts, 'Cambridge' (England's) is none, and 'Springfield' and 'Kansas
    City', in several states, are none."""
    import geonamescache
    primary: dict[str, set] = defaultdict(set)
    alias: dict[str, set] = defaultdict(set)
    for c in geonamescache.GeonamesCache().get_cities().values():
        if c["countrycode"] != "US":
            continue
        primary[_fold(c["name"])].add(c["admin1code"])
        for name in map(_fold, c.get("alternatenames") or []):
            alias[name].add(c["admin1code"])
    cities, aliases = _city_index(), _alias_index()
    one = lambda table, keep: {n: next(iter(s)) for n, s in table.items() if len(s) == 1 and keep(n)}
    return (one(alias, lambda n: n not in cities and aliases.get(n) == "US")
            | one(primary, lambda n: cities.get(n) == "US"))


def _us_evidence(location_str) -> tuple[list[str], list[str], bool]:
    """What a posting's location string says of US states (#569): (the states its tokens name,
    in order; the states its US cities are in; whether a token names the US itself or a state).
    A state token ('TX', 'Texas', 'D.C.') names its state, with two exceptions:
    'Washington' is the state or the District, so it names a state only beside nothing, as
    'Washington, DC' is DC alone; and a name that is a country's too ('Georgia') counts only
    beside another US sign, so 'Tbilisi, Georgia' names no state. A city counts only when
    every US namesake is in one state (`_us_city_states`)."""
    classified = _expand_unresolved([(t, *_classify_token(t)) for t in _tokenize(location_str)])
    codes = [(_state_code(t) if kind in ("us_state", "unknown") else None) for t, kind, _c in classified]
    dual = [kind == "us_state" and len(t.strip()) > 2 and bool(_country_code(t))
            for t, kind, _c in classified]
    us_city = [kind == "city" and code == "US" for _t, kind, code in classified]
    us_country = any(kind == "country" and code == "US" for _t, kind, code in classified)
    states = []
    for i, (token, _kind, _code) in enumerate(classified):
        code = codes[i]
        if not code:
            continue
        if _fold(token) == "washington":
            continue  # WA or DC: a 'D.C.' beside it names DC; a city beside it names WA
        if dual[i] and not (us_country or any(us_city)
                            or any(c and not dual[j] for j, c in enumerate(codes) if j != i)):
            continue
        states.append(code)
    cities = [_us_city_states().get(_fold(t)) or _us_city_states().get(_strip_site_suffix(_fold(t)))
              for (t, _k, _c), is_city in zip(classified, us_city) if is_city]
    named_us = us_country or any(c and not d for c, d in zip(codes, dual)) or any(
        _fold(t) == "washington" for t, _k, _c in classified)
    return list(dict.fromkeys(states)), list(dict.fromkeys(c for c in cities if c)), named_us or bool(states)


def _state_name(code: str) -> str:
    sub = pycountry.subdivisions.get(code=f"US-{code}")
    return sub.name if sub else code


@lru_cache(maxsize=None)
def _place_names() -> dict[str, set[str]]:
    """Country code -> folded names of its every city (alternate names included) and
    subdivision, whatever the size: the indexes above keep only the largest namesake."""
    import geonamescache
    names: dict[str, set[str]] = defaultdict(set)
    for c in geonamescache.GeonamesCache().get_cities().values():
        names[c["countrycode"]].update(map(_fold, (c["name"], *(c.get("alternatenames") or []))))
    for sub in pycountry.subdivisions:
        names[sub.country_code].add(_fold(sub.name))
    return dict(names)


def _cut_country(evidence: list, location_str) -> str:
    """The country a cut's note names: where the string's first place is. Decides no cut.

    A city reads as its largest namesake, which is a guess: "Santiago, Chile" is not in the
    Dominican Republic. So a later token that names a country (or a state or province, hence
    its country) the place can be in decides; failing that, a country named right after it
    and a comma, for a place the gazetteer lacks ("Caesarea, Israel")."""
    first, kind, own = evidence[0]
    if kind not in ("city", "subdivision"):
        return own
    later = []
    for token, kind, code in evidence[1:]:
        if kind in ("country", "us_state", "subdivision"):
            later.append(code)
            # "Tbilisi, Georgia", "Berlin, DE": a state's name or code that is a country's too.
            if kind == "us_state" and _country_code(token):
                later.append(_country_code(token))
    if own in later:
        return own
    folded = _fold(first)
    for code in later:
        if not {folded, _strip_site_suffix(folded)}.isdisjoint(_place_names().get(code, ())):
            return code
    if len(evidence) > 1:
        token, kind, code = evidence[1]
        pair = re.escape(str(first).strip()) + r"\s*,\s*" + re.escape(str(token).strip())
        # A city-state is as likely the next place of a list: "London, Singapore".
        if (kind in ("country", "us_state") and _city_index().get(_fold(token)) != code
                and re.search(pair, str(location_str))):
            return code
    return own


def _tokenize(location_str) -> list[str]:
    """Split a board location string on its separators: commas, slashes, semicolons,
    pipes, the word ' or ', and a SPACE-PADDED dash (en/em too). A bare hyphen is NOT a
    separator, so 'Winston-Salem' survives intact. ' and ' is deliberately not a
    separator either — it would shred 'Trinidad and Tobago'."""
    return [t for t in re.split(r"[,/;|]| or | +[-–—]+ +", str(location_str), flags=re.I)
            if t.strip()]


def names_a_place_outside_the_us(location_str) -> bool:
    """Whether a board's location string names any place outside the US, beside US ones too.
    The minimum-salary check asks it before it takes a bare "$" for US dollars, so a guess
    falls on "outside": a lone "Toronto" counts, "Paris, TX" does not, and "Toronto, CA" does,
    since the state code is also the country the city is in."""
    tokens = _expand_unresolved([(t, *_classify_token(t)) for t in _tokenize(location_str or "")])
    for i, (token, kind, code) in enumerate(tokens):
        if kind == "country" and code != "US":
            return True
        if kind in ("city", "subdivision"):
            readings = _weak_readings(token)
            after, after_kind, _code = tokens[i + 1] if i + 1 < len(tokens) else ("", "", None)
            in_a_state = after_kind == "us_state" and _country_code(after) not in readings
            if "US" not in readings and not in_a_state:
                return True
    return any(code != "US" for _, code in _phrase_countries(location_str or ""))


def location_verdict(location_str, allowed_locations) -> tuple[bool, str] | None:
    """Keep/cut a posting by its board `location` string against the candidate's
    `allowed_locations` (#569): countries and regions at country level (`_country_verdict`),
    a US state at state level. A state-only entry does not allow the whole US: a posting the
    US would keep is matched on the states it names (`_us_evidence`). One that names none
    ('United States', 'Remote - US') gives no evidence either way: no verdict, or a keep
    noted "remote" when the user takes remote work and the string says remote. A cut names
    the state ("located in Texas") unless the first place is outside the US."""
    if not location_str or not str(location_str).strip():
        return True, ""
    entries = [a for a in allowed_locations if str(a).strip()]
    states: set[str] = set()
    by_country = []
    for a in entries:
        read = location_entry(a)
        if read is not None:
            states |= read[1]
        if read is None or read[0] or not read[1]:
            by_country.append(a)
    verdict = _country_verdict(location_str, by_country)
    if not states or (verdict is not None and verdict[0]):
        return verdict
    in_us = _country_verdict(location_str, [*by_country, "US"])
    if in_us is None or not in_us[0]:
        return verdict
    named, city_states, names_us = _us_evidence(location_str)
    us_cut = verdict == (False, f"located in {_country_name('US')}")
    # A US city counts only where the country reading is a corroborated US one: 'San Jose,
    # Costa Rica' and 'Richmond, BC' are not California or Virginia. A state token keeps
    # beside a foreign place too ('London, UK; Boston, MA'): any listed place keeps.
    if not named and us_cut:
        named = city_states
    if states.intersection(named):
        return in_us
    if not named:
        if verdict is not None and not us_cut and not names_us:
            return verdict
        return in_us if in_us[1] == "remote" else None
    if verdict is not None and not us_cut:
        return verdict
    return False, f"located in {_state_name(named[0])}"


def _country_verdict(location_str, allowed_locations) -> tuple[bool, str] | None:
    """Decide keep/discard for a posting's board `location` string against the candidate's
    `allowed_locations`, in CODE (no LLM). Returns `(keep, note)`, the note being "remote",
    or "located in <Country>" on a discard: where the first place named is (`_cut_country`).
    It says nothing of the work arrangement, since a remote or hybrid posting is cut by place
    too.

    None means the string gives no evidence either way. The posting keeps by policy (err
    toward keep), but that is not a passed check, so the caller records none.

    Rule order (the order itself is the fix for three of the nine leak classes):

      (A) missing location -> keep.
      (B) direct match: an allowed entry equals a token, country-aliased, so allowed
          "USA" matches token "United States". The literal "remote" allow-entry is
          EXCLUDED here — it is a work arrangement, not a place, and matching it as one
          is how "Remote - India" used to keep before its country was ever looked at.
      (C) TIER A decides alone. Keep if any named country / US state is allowed;
          otherwise discard, naming the first foreign one. Runs BEFORE the remote check
          so "Remote - India" discards while "Remote - US" keeps.
      (D) remote: only now, and only off the LOCATION STRING (not JD prose, so a JD
          that merely says "not remote" can't false-match).
      (E) TIER B decides only when corroborated — either every token resolved, or the
          winning country has two supporting tokens. Uncorroborated city evidence keeps:
          only US subdivisions are in the gazetteer, so 'London, ON' would otherwise drop
          its unresolvable 'ON' and be judged by 'London' alone as the United Kingdom —
          discarding a Canadian posting under a reason naming the wrong country.
      (F) nothing resolved -> no verdict.

    Multi-country strings keep by construction: the test is `any(code allowed)`, never
    `all`, so "London, UK / New York, NY" survives. That single choice is what preserves
    the zero-false-discard invariant across the whole redesign.
    """
    if not location_str or not str(location_str).strip():
        return True, ""

    allowed_norm = {_norm_loc(a) for a in allowed_locations if str(a).strip()}
    remote_allowed = any(_fold(a) == "remote" for a in allowed_locations)
    allowed_codes = set().union(*(
        read[0] if (read := location_entry(a)) is not None else _allowed_entry_codes(a)
        for a in allowed_locations if str(a).strip() and _fold(a) != "remote"))
    # Only the places the user listed count (#206): no country is assumed, so a user who
    # will work in the US must list it.
    keep_codes = allowed_codes

    tokens = _tokenize(location_str)
    classified = _expand_unresolved([(t, *_classify_token(t)) for t in tokens])
    # Whether the STRING says remote (not the JD prose, so a JD that merely says "not
    # remote" can't false-match). Computed up front because it only ever decorates the
    # note on a keep — it must never be what DECIDES a keep, which was the old bug.
    said_remote = remote_allowed and _mentions(str(location_str), _REMOTE_HINTS)

    # (B) direct match — geography only; "remote" is handled at (D), never as a place.
    geo_allowed = allowed_norm - {"remote"}
    if geo_allowed & {_norm_loc(t) for t in tokens}:
        return True, "remote" if said_remote else ""

    # A region keeps when it contains any listed country.
    if any(keep_codes & _REGION_MEMBERS.get(_fold(t), frozenset()) for t in tokens):
        return True, "remote" if said_remote else ""

    strong = [(t, c) for t, kind, c in classified if kind in ("country", "us_state") and c]
    # A country named inside an unsplittable token still counts as Tier A evidence.
    phrase_only = [(t, c) for t, c in _phrase_countries(location_str)
                   if c not in {code for _, code in strong}]
    strong += phrase_only
    # Evidence in TOKEN ORDER, so a discard names where the first place a human reading the
    # string would see is ("London, Montreal, Singapore" -> United Kingdom, not Singapore).
    # Phrase-only hits are appended last: they exist precisely because nothing tokenized.
    evidence = [(t, kind, c) for t, kind, c in classified
                if kind in ("country", "us_state", "subdivision", "city", "region") and c]
    evidence += [(t, "country", c) for t, c in phrase_only]
    weak = [(t, c) for t, kind, c in classified if kind in ("subdivision", "city", "region") and c]
    unknown = [t for t, kind, _c in classified if kind == "unknown"]

    # TIER B is settled by SUPPORTING-TOKEN COUNT over every reading each token allows
    # (see `_weak_readings`): the countries with the most agreeing tokens win, so
    # "Toronto, Ontario" reads Canada 2-1 while a bare "Charlotte" ties and keeps its US
    # reading. Ties keep every winner, which is what makes the tie fall the safe way.
    tally: dict[str, int] = {}
    for token, kind, _c in classified:
        if kind not in ("subdivision", "city", "region"):
            continue
        for code in _weak_readings(token):
            tally[code] = tally.get(code, 0) + 1
    winners = [c for c, n in tally.items() if n == max(tally.values())] if tally else []

    # ANY allowed evidence keeps, whatever tier found it. Tier A outranks Tier B for the
    # discard REASON, never as a veto over Tier B's keep-evidence — "Singapore" is a
    # country AND a city, so a Tier-A-decides-alone rule discarded
    # "New York City, London, Singapore" despite New York City resolving US.
    if any(c in keep_codes for _, c in strong) or any(c in keep_codes for c in winners):
        return True, "remote" if said_remote else ""

    # (C) TIER A — a named country / US state is self-corroborating, so it discards on its
    # own, and it does so BEFORE the remote check: that ordering is the whole fix for
    # "Remote - India" (85 rows), while "Remote - US" keeps above.
    if strong:
        return False, f"located in {_country_name(_cut_country(evidence, location_str))}"

    # (D) remote — reached only when nothing named a country.
    if said_remote:
        return True, "remote"

    # (E) TIER B — city/subdivision evidence discards only when CORROBORATED: either every
    # token resolved, or two tokens agree. A lone city beside an unresolvable token stays
    # unresolved ("London, ON" -> ON is in no gazetteer, and London alone would name the
    # wrong country for a Canadian posting).
    if weak:
        if unknown and len(weak) < 2:
            return None
        return False, f"located in {_country_name(_cut_country(evidence, location_str))}"

    # (F) no evidence at all.
    return None


def location_entries_json() -> str:
    """apps/web/src/lib/location-entries.json, as `python3 -m ats_worker.requirements.location`
    prints it (test_location fails when the file differs)."""
    return json.dumps({"_comment": "Generated: cd apps/worker && PYTHONPATH=. python3 -m "
                       "ats_worker.requirements.location > ../web/src/lib/location-entries.json. "
                       "Every location entry a profile takes besides remote, folded (#569).",
                       "entries": location_entries()}, indent=0) + "\n"


if __name__ == "__main__":
    print(location_entries_json(), end="")
