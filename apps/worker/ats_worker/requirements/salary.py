"""The minimum-salary check (#491): the model reads the stated pay range, code compares it.

A cut needs the model's answer AND the posting's own text (description and title). Every check
of the text can only turn a cut into a keep, and each is deliberately blunt: a kept posting
reaches a person, a cut one does not.
"""
from __future__ import annotations

import re
import unicodedata

from ..profile_vocabulary import LOWEST_ANNUAL_SALARY
from .location import names_a_place_outside_the_us

# A number as postings write one: "95,000", "95,000.00", "95 000", "95.000", "95000", "95K",
# and the 80 of "80-95K". At most 15 digits, so an endless run of them is no number. "401k" is the
# pension plan, never a figure.
_FIGURE = re.compile(r"""
    (?P<dollar>(?:\bUSD|\$)\s*)?
    (?<!\d)(?!401\s?k\b)(?:
        (?P<grouped>\d{1,3}(?P<sep>[,.' \u00a0\u202f])\d{3}(?:(?P=sep)\d{3}){0,3})
            (?:\.\d{1,2})?(?![,.']?\d)
      | (?P<plain>\d{1,9}(?:\.\d+)?)(?!\d)
    )
    (?P<k>\s?k\b|(?=\s?[-\u2010-\u2015\u2212]\s?\$?(?!401\s?k\b)\d+(?:\.\d+)?\s?k\b))?
    """, re.VERBOSE | re.IGNORECASE)
_MONEY_WORD = re.compile(r"\$|\bUSD\b|salary|\bpay\b|wage|compensation", re.IGNORECASE)

# Another country's money: a symbol that is no "$" is found by its Unicode class.
_FOREIGN = re.compile(r"(?<![A-Za-z])(?!USD?\$)[A-Z]{1,3}\$|\b(?:CAD|AUD|NZD|SGD|HKD|EUR|GBP)\b")
# Places whose own money is written with a bare "$" too: the countries, and the cities and
# provinces a posting names without one.
_DOLLAR_PLACE = re.compile(
    r"\b(?:Canad(?:a|ian)|Australian?|New Zealand|Singapore|Hong Kong|Taiwan|Chile|(?<!New )Mexico"
    r"|Toronto|Montr[e\u00e9]al|Vancouver(?!, WA)|Calgary|Ottawa|Ontario(?!, CA)|Quebec|Qu\u00e9bec|Alberta"
    r"|British Columbia|Sydney|Melbourne(?!, FL)|Brisbane|Auckland)\b", re.IGNORECASE)
_SAYS_USD = re.compile(r"\bUSD\b|\bUS\s?\$|\bU\.?S\.? dollars", re.IGNORECASE)

# A part of a million as pay: "$0.19M". From a whole million up it is funding or revenue.
_MILLIONS = re.compile(r"(?:\bUSD|\$)\s*(0?\.\d{1,6})\s?(?:M|MM|mil|million)\b", re.IGNORECASE)

# Pay that is not a year's base pay.
_OTHER_PAY = re.compile(
    r"(?:\bper|\bevery|\beach|/)\s*(?:\w+\s+)?(?:hour|hr|day|week|wk|fortnight|month|mo|quarter|semester|pay period)s?\b"
    r"|\ban? (?:hour|day|week|month|quarter|semester)\b|\b(?:hour|dai|(?:bi|semi)?(?:week|month))ly\b"
    r"|\bOTE\b|\bon[- ]target|\btotal (?:\w+ )?(?:comp|compensation|pay|cash|earnings|rewards)\b",
    re.IGNORECASE)
# "Compensation" alone does not say base or total.
_COMPENSATION = re.compile(r"\bcompensation\b", re.IGNORECASE)
_SAYS_BASE = re.compile(r"\bbase\b|\bsalar(?:y|ies)\b|\bwages?\b", re.IGNORECASE)
# No upper end, right after a figure: "+", "/yr+", "or more", "and up". A "+" that stands apart with a
# word after it adds something else ("$95,000 + bonus").
_OPEN_END = re.compile(
    r"(?:\s*USD\b)?(?:\s*(?:/|per|an?\b)\s*(?:yr|year|annum)\b|\s*(?:annually|yearly)\b)?(?:\s+base(?:\s+(?:salary|pay))?\b)?"
    r"(?:\+|\s+\+(?:(?![^\S\n]*\w)|\s*DOE\b)|[\s,(]+(?:or|and)\s+(?:more|up(?!\s+to\b)|above|over|higher|greater|beyond)\b)",
    re.IGNORECASE)
# No upper end, right before the figure read as the top: "from $110,000", "starting at 110K".
_OPEN_START = re.compile(
    r"\b(?:from|starting(?:\s+(?:at|from))?|at\s+least|no\s+less\s+than|minimum(?:\s+of)?|min\.?)"
    r"[\s:]*(?:USD\s*|US\$|\$)?\s*$", re.IGNORECASE)
_SENTENCE_END = re.compile(r"[.;!?]\s|\n")


def _figures(text: str) -> list[tuple[int, re.Match]]:
    """Every number in `text`, in full ("95K" is 95000), with its match."""
    out = []
    for m in _FIGURE.finditer(text):
        number = float(re.sub(r"\D", "", m["grouped"]) if m["grouped"] else m["plain"])
        out.append((round(number * (1000 if m["k"] is not None else 1)), m))
    return out


def _is_money(m: re.Match, text: str) -> bool:
    """A dollar sign or USD, a thousands separator or a "k" will do; a bare number of 5 or more
    digits needs a word of pay near it, or every job ID would count."""
    if m["dollar"] or m["grouped"] or m["k"] is not None:
        return True
    return (len(m["plain"].split(".")[0]) >= 5
            and bool(_MONEY_WORD.search(text[max(0, m.start() - 30):m.end() + 30])))


def _around(text: str, m: re.Match) -> str:
    """The figure with up to 60 characters on each side, within the sentence (a heading may stand
    on the line before)."""
    before = re.split(r"[.;!?]\s", text[max(0, m.start() - 60):m.start()])[-1]
    return f"{before}{m[0]}{_SENTENCE_END.split(text[m.end():m.end() + 60])[0]}"


def stated_range(entry: dict) -> tuple[int, int] | None:
    """The annual base pay range in USD the model read, or None for any other answer. Both
    ends have to be there: one figure ("from $95,000") is no range."""
    if [str(entry.get(k) or "").strip().lower() for k in ("period", "currency", "pay")] != [
            "year", "usd", "base"]:
        return None
    low, top = entry.get("minimum"), entry.get("maximum")
    if any(isinstance(v, bool) or not isinstance(v, (int, float)) for v in (low, top)):
        return None
    if not 0 < low < top < float("inf"):
        return None
    return round(low), round(top)


def check_salary(entry: dict, minimum: int, text: str = "", location=None) -> tuple[bool, str] | None:
    """Cut only when the top of the stated range is below `minimum`. None: no range to compare,
    or the text gives a reason to doubt that this is all the posting pays. The posting then
    keeps, with no verdict on salary."""
    answer = stated_range(entry)
    if answer is None:
        return None
    low, top = answer
    figures = _figures(text)
    # An hourly or monthly figure read as a year's; a figure the model computed or made up.
    if top < LOWEST_ANNUAL_SALARY or not {low, top} <= {value for value, _ in figures}:
        return None
    if top >= minimum:
        return True, ""
    ends = [m for value, m in figures if value in answer]
    # More money than the top is written somewhere: another level, another place, a total. Above
    # the cap it is funding or revenue.
    cap = max(1_000_000, 10 * minimum)
    if any(top < value <= cap and _is_money(m, text) for value, m in figures):
        return None
    if any(float(m[1]) * 1_000_000 > top for m in _MILLIONS.finditer(text)):
        return None
    if any(_OPEN_END.match(text, m.end()) for m in ends):
        return None
    if any(value == top and _OPEN_START.search(text[max(0, m.start() - 30):m.start()])
           for value, m in figures):
        return None
    if _FOREIGN.search(text) or any(unicodedata.category(c) == "Sc" and c != "$" for c in text):
        return None
    # USD counts on the range's own line only: "We raised USD 50 million" says nothing of the pay.
    if ((names_a_place_outside_the_us(location) or _DOLLAR_PLACE.search(text))
            and not any(_SAYS_USD.search(_around(text, m).split("\n")[-1]) for m in ends)):
        return None
    around = [_around(text, m) for m in ends]
    if any(_OTHER_PAY.search(a) for a in around):
        return None
    if any(_COMPENSATION.search(a) for a in around) and not any(_SAYS_BASE.search(a) for a in around):
        return None
    return False, f"stated maximum USD {top:,} is below {minimum:,}"
