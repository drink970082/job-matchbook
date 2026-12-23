"""The minimum-salary check against the posting's own text (#491): what a wrong or a right
answer may still cut. The synthetic cases are shared with tools/requirements_eval.py."""
import json
from pathlib import Path

import pytest

from ats_worker.requirements import salary
from ats_worker.requirements.location import names_a_place_outside_the_us

LINES = (Path(__file__).parent / "fixtures" / "salary_cases.jsonl").read_text().splitlines()
CASES = [json.loads(line) for line in LINES][1:]
AT = 160000   # the one minimum every case is made for


def _cut(text, low=80000, top=95000, minimum=100000, location="Remote, US", title="Engineer"):
    checked = salary.check_salary(low, top, minimum, f"{text}\n{title}", location)
    return checked is not None and not checked[0]


@pytest.mark.parametrize("case", CASES, ids=lambda c: f"{c['id']} {c['note']}")
def test_each_synthetic_case_does_what_its_kind_says(case):
    kind, top = case["id"][:-2], case["facts"]["salary_top"]
    at = dict(minimum=AT, location=case["location"], title=case["title"])
    if kind == "cut":
        # A table with no "-" between its columns offers no range: a miss, never a wrong cut.
        cuts = [_cut(case["excerpt"], *r, **at) for r in salary.written_ranges(case["excerpt"])]
        assert top < AT and any(cuts) is (case["id"] != "cut04")
    else:
        assert top is None or top >= AT
        # A model that answers `misread` cuts only where the code has nothing to hold against it.
        if tuple(case["misread"]) in salary.written_ranges(case["excerpt"]):
            assert _cut(case["excerpt"], *case["misread"], **at) is (kind == "model")
        assert case["text_guard"] is (kind == "keep")


RANGE = "Base salary: $80,000 - $95,000"


@pytest.mark.parametrize("text", [
    f"{RANGE}, and up to $130,000 in New York.",
    "Colorado: $80,000 - $95,000. New York: from $110,000.",
    "Remote: $80,000 - $95,000. SF: $125,000+",
    "Engineer I: $80,000 - $95,000. Engineer II: $120,000.",
    "Zone 2 Minimum: $80,000 Maximum: $95,000\nZone 1 Minimum: $100,000 Maximum: $130,000",
    "Zone A | $80,000 | $95,000\nZone B | $105,000 | $130,000",
    "CO: 80000 - 95000 USD. NY: 100000 - 130000 USD",
    *(f"L1 $80,000 {sep} $95,000; L2 $100,000 {sep} $130,000" for sep in ("~", "\u2212", "/", "through", "to")),
    "L1 80-95K, L2 100-130K", "L1 $80K-$95K. L2 $130 K", "L1 $80,000 - $95,000. L2 $130 000",
    "L1 $80,000 - $95,000. L2: USD 130000", "L1 $80,000 - $95,000. L2 $130.000",
    f"{RANGE}, and life insurance up to $500,000.",       # the price: a benefit counts too
])
def test_more_money_than_the_top_anywhere_in_the_text_keeps(text):
    assert _cut(text) is False


def test_more_money_than_the_top_keeps_also_below_the_minimum():
    # "from $110,000" has no upper end, so a minimum of 160,000 cannot rule it out.
    assert _cut("Ohio: $80,000 - $95,000. New York: from $110,000.", minimum=160000) is False


@pytest.mark.parametrize("text", [
    f"{RANGE} per year.", f"{RANGE}", "Salary: 80000 - 95000 USD", "$80,000.00 to $95,000.00 a year",
    "Salary 80-95K", "Salary 80\u221295K", "80k\u201395k base", "$80,000/yr - $95,000/yr", "US$80,000 - US$95,000",
    "Level I $70,000 - $85,000, Level II $80,000 - $95,000",
    # Not pay, and told apart: too large, an ID away from any word of pay, small numbers.
    f"{RANGE}. We raised $25,000,000 and make $2,500,000,000 a year.",
    f"{RANGE}. Our team works on the billing platform. Job 123456, posted 2026, 401(k) match.",
    f"{RANGE}. Pay code 000120000771.",
    *(f"{RANGE}. Benefits: {plan} match, dental." for plan in ("401k", "401K", "401 k", "401(k)")),
    f"{RANGE} - 401k, dental",
    # An addition, not an open end.
    f"{RANGE} + bonus", f"{RANGE}, and up to $5,000 for moving",
    # Other pay in another sentence is not the range's.
    f"{RANGE}. Total rewards include a bonus. We meet weekly.", f"{RANGE}; OTE is discussed later.",
])
def test_a_plain_range_below_the_minimum_is_cut(text):
    assert _cut(text) is True


@pytest.mark.parametrize("text", [
    "Salary: CA$80,000 - CA$95,000", "Salary: A$80,000 - A$95,000", "Salary: $80,000 - $95,000 CAD",
    "Salary (AUD): $80,000 - $95,000", "Salary: \u00a380,000 - \u00a395,000", "Salary: \u20b980,000 - \u20b995,000",
    f"{RANGE}. All figures in CAD.",
])
def test_a_foreign_currency_in_the_text_keeps(text):
    assert _cut(text) is False


@pytest.mark.parametrize("location,cut", [
    ("Toronto", False), ("Toronto, ON", False), ("Remote - Canada", False), ("Sydney", False),
    ("New York, NY; Toronto", False), ("New York, NY", True), ("Remote", True), ("", True), (None, True)])
def test_a_bare_dollar_sign_outside_the_us_keeps_and_a_named_usd_does_not(location, cut):
    assert _cut(RANGE, location=location) is cut
    assert _cut(f"{RANGE} USD", location=location) is True


@pytest.mark.parametrize("text,cut", [
    ("We raised USD 50 million. Salary: $80,000 - $95,000", False),
    ("We raised USD 50 million\nSalary: $80,000 - $95,000", False),
    ("Salary: USD 80,000 - 95,000", True), ("Salary: US$80,000-95,000", True),
    ("Minimum: USD 80,000\nMaximum: USD 95,000", True),
    ("Salary in US dollars: $80,000 - $95,000", True)])
def test_usd_tells_the_currency_only_beside_the_range(text, cut):
    assert _cut(text, location="Toronto, Canada") is cut


@pytest.mark.parametrize("location,outside", [
    ("Toronto, CA", True), ("Hyderabad, IN", True), ("Paris, TX", False), ("Dublin, CA", False),
    ("Cambridge, MA", False), ("Ontario, CA", False), ("Charlotte", False), ("Remote, Americas", False),
    ("Vancouver, BC", True), ("India-Pune", True)])
def test_a_place_outside_the_us_is_told_from_its_us_namesake(location, outside):
    assert names_a_place_outside_the_us(location) is outside


@pytest.mark.parametrize("text", [
    "$80,000 - $95,000 per month", "$80,000 - $95,000 / month", "$80,000 - $95,000 every six months",
    "$80,000 - $95,000 biweekly", "$80,000 - $95,000 bi-weekly", "$80,000 - $95,000 semimonthly",
    "$80,000 - $95,000 per quarter", "$80,000 - $95,000 per fortnight", "$80,000 - $95,000 per pay period", "$80,000 - $95,000 per semester", "$80,000 - $95,000 a semester",
    "$80,000 - $95,000 a week", "Monthly pay: $80,000 - $95,000", "Weekly rate $80,000 - $95,000",
    "OTE: $80,000 - $95,000", "$80,000 - $95,000 OTE", "On-target earnings of $80,000 - $95,000",
    "Total compensation\n$80,000 - $95,000", "Total cash compensation: $80,000 - $95,000",
])
def test_other_pay_wording_in_the_ranges_sentence_keeps(text):
    assert _cut(text) is False


@pytest.mark.parametrize("text,cut", [
    (f"Open to people in Canada. {RANGE}", False), (f"{RANGE}. Our Australian office", False),
    (f"Offices in Singapore. {RANGE}", False), (f"Offices in Mexico. {RANGE}", False),
    (f"Open to candidates in Toronto. {RANGE}", False), (f"Teams in Montr\u00e9al. {RANGE}", False),
    (f"Offices in Sydney and Chile. {RANGE}", False), (f"Office in Vancouver, WA. {RANGE}", True),
    (f"Open to people in Canada. {RANGE} USD", True), (f"Santa Fe, New Mexico. {RANGE}", True),
    (f"Offices in London and Paris. {RANGE}", True)])   # their money is not written "$"
def test_a_dollar_place_in_the_text_keeps_unless_the_range_says_usd(text, cut):
    assert _cut(text) is cut


@pytest.mark.parametrize("text,cut", [
    ("The compensation range is $80,000 - $95,000.", False), ("Compensation\n$80,000 - $95,000", False),
    ("Compensation: $80,000 - $95,000 per year", False),
    ("Compensation: base of $80,000 - $95,000", True), ("Compensation\nSalary: $80,000 - $95,000", True),
    (f"{RANGE}. Compensation is reviewed each year.", True)])
def test_compensation_alone_does_not_say_base_pay(text, cut):
    assert _cut(text) is cut


@pytest.mark.parametrize("text,cut", [
    ("up to $0.13M", False), ("up to $.13 million", False), ("USD 0.13MM", False),
    ("a $0.05M budget", True), ("we raised $1.5M", True), ("0.5 million users", True)])
def test_part_of_a_million_above_the_top_keeps(text, cut):
    assert _cut(f"{RANGE}. Staff: {text}.") is cut


def test_both_ends_have_to_be_written():
    assert _cut("Salary: up to $95,000") is False              # the lower one made up
    assert _cut("$40 - $45.67 per hour, $95,000", 83200, 95000) is False


@pytest.mark.parametrize("end", [
    "+", " +", "/yr+", " or greater", " and beyond", " base+", " +DOE", " base salary or more", " per year +", " USD or more", " or more", ", or more", " and up", " and above",
    " annually and up", " a year or higher"])
def test_an_open_upper_end_keeps(end):
    assert _cut(f"{RANGE}{end}") is False
    assert _cut(f"{RANGE}{end}, depending on experience.") is False


@pytest.mark.parametrize("text,cut", [
    ("Ohio: $80,000 - $95,000. New York: from $110,000.", False),
    ("Ohio: $80,000 - $95,000. New York: starting at $110,000.", False),
    ("Ohio: $80,000 - $95,000. New York: minimum of 110K.", False),
    ("Minimum: $80,000 Maximum: $110,000", True), ("From $80,000 to $110,000", True)])
def test_a_top_that_is_another_places_lower_bound_keeps(text, cut):
    # A model that joins one place's range to another's "from" figure reads 80,000 - 110,000.
    assert _cut(text, 80000, 110000, minimum=160000) is cut


def test_a_figure_too_small_for_a_year_keeps():
    assert _cut("Pay: $7,000 - $8,000", 7000, 8000) is False


@pytest.mark.parametrize("run", ["9" * 400, "9" * 5000, "1," + ",".join(["999"] * 3000), "$" + "9" * 400 + "k"], ids=["400", "5000", "grouped", "dollar-k"])
def test_an_endless_run_of_digits_is_no_figure_and_raises_nothing(run):
    assert _cut(f"{RANGE}. {run}") is True


@pytest.mark.parametrize("text,ranges", [
    ("Salary: $80,000 - $95,000", [(80000, 95000)]), ("80k-95k USD", [(80000, 95000)]),
    ("Remote: $80,000 to $95,000. SF: $100,000 to $125,000", [(80000, 95000), (100000, 125000)]),
    ("$80,000 - $95,000, again $80,000 - $95,000", [(80000, 95000)]),
    ("Pay: $38 - $45 per hour", []), ("Up to $95,000", []), ("Founded 2015 - 2020", []),
    ("We raised $20,000,000 - $30,000,000", []), ("", [])])
def test_the_ranges_a_model_may_choose_from_are_the_written_ones(text, ranges):
    assert salary.written_ranges(text) == ranges


def test_the_number_of_ranges_to_choose_from_is_bounded():
    text = "\n".join(f"Level {n}: ${n + 50},000 - ${n + 60},000" for n in range(40))
    assert len(salary.written_ranges(text)) == salary.MAX_RANGES
