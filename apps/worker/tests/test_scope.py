"""The scope rule (scope.py): the title keep-list, the title exclude-list, the maximum age."""
from __future__ import annotations

import json
from pathlib import Path

from ats_worker.fetch import ashby, greenhouse
from ats_worker.scope import filter_postings, prefilter_postings

FIXTURES = Path(__file__).parent / "fixtures"


def load(name: str):
    return json.loads((FIXTURES / name).read_text())


# --- filter_postings (title keep-list) ------------------------------------------------------------

def test_filter_by_keyword_matches_title():
    postings = greenhouse.parse_jobs(load("greenhouse.json"), company_name="Acme")
    kept = filter_postings(postings, ["engineer"])
    assert [p["job_title"] for p in kept] == ["Senior Software Engineer, Backend"]


def test_filter_keyword_ignores_description():
    postings = ashby.parse_jobs(load("ashby.json"), company_name="Acme")
    # "pytorch" appears only in the description of the ML role, never in a title,
    # so a title-only filter must NOT keep it.
    kept = filter_postings(postings, ["pytorch"])
    assert kept == []


def test_filter_no_criteria_keeps_all():
    postings = ashby.parse_jobs(load("ashby.json"), company_name="Acme")
    assert filter_postings(postings, None) == postings
    assert filter_postings(postings, []) == postings


def test_filter_keywords_are_case_insensitive_and_any_match():
    postings = greenhouse.parse_jobs(load("greenhouse.json"), company_name="Acme")
    kept = filter_postings(postings, ["ENGINEER", "manager"])
    assert len(kept) == 2  # "Senior Software Engineer, Backend" + "Office Manager" titles


def test_filter_drops_empty_keyword():
    # An empty-string keyword must NOT match every title (it would filter nothing).
    postings = greenhouse.parse_jobs(load("greenhouse.json"), company_name="Acme")
    assert filter_postings(postings, ["", "manager"]) == filter_postings(postings, ["manager"])


def test_filter_tolerates_none_title():
    posts = [{"job_title": None}, {"job_title": "Engineer"}]
    assert filter_postings(posts, ["engineer"]) == [{"job_title": "Engineer"}]


# --- prefilter_postings (title_exclude + max-age drop) ----------------------

def test_prefilter_drops_title_exclude():
    posts = [{"job_title": "Software Engineer", "posted_at": None},
             {"job_title": "Sales Engineer", "posted_at": None}]
    kept = prefilter_postings(posts, title_exclude=["sales"], now="2026-06-04")
    assert [p["job_title"] for p in kept] == ["Software Engineer"]


def test_prefilter_drops_stale_keeps_fresh_and_dateless():
    posts = [{"job_title": "A", "posted_at": "2026-01-01"},   # ~5 months old
             {"job_title": "B", "posted_at": "2026-06-01"},   # 3 days old
             {"job_title": "C", "posted_at": None}]           # dateless -> keep
    kept = prefilter_postings(posts, max_age_days=30, now="2026-06-04")
    assert [p["job_title"] for p in kept] == ["B", "C"]


def test_prefilter_zero_max_age_keeps_old_dates():
    posts = [{"job_title": "A", "posted_at": "2020-01-01"}]
    assert prefilter_postings(posts, max_age_days=0, now="2026-06-04") == posts


def test_prefilter_unparseable_date_is_kept():
    posts = [{"job_title": "A", "posted_at": "not-a-date"}]
    assert prefilter_postings(posts, max_age_days=30, now="2026-06-04") == posts


def test_prefilter_age_boundary_exactly_max_age_is_kept():
    # posted exactly max_age_days before now -> (today-posted).days == max_age_days,
    # strict `>` keeps it.
    posts = [{"job_title": "A", "posted_at": "2026-05-05"}]  # 30 days before 2026-06-04
    assert prefilter_postings(posts, max_age_days=30, now="2026-06-04") == posts


def test_prefilter_age_boundary_one_day_over_is_dropped():
    posts = [{"job_title": "A", "posted_at": "2026-05-04"}]  # 31 days before 2026-06-04
    assert prefilter_postings(posts, max_age_days=30, now="2026-06-04") == []


def test_prefilter_future_posted_at_is_kept():
    # negative age is never "too old"
    posts = [{"job_title": "A", "posted_at": "2026-12-01"}]
    assert prefilter_postings(posts, max_age_days=30, now="2026-06-04") == posts


def test_prefilter_exclude_is_word_matched_not_substring():
    # The asymmetry this pins: `filter_postings` (keep-list) is SUBSTRING so that
    # "quant" reaches "Quantitative"; `title_exclude` is WHOLE-WORD so that "intern"
    # does not eat "Internal Compute Frameworks". Both directions asserted here — a
    # regression that unified them would otherwise pass every other test in this file.
    posts = [{"job_title": "Software Developer - Internal Compute Frameworks (Python)"},
             {"job_title": "International Sector Analyst"},
             {"job_title": "Software Engineering Intern"}]
    kept = prefilter_postings(posts, title_exclude=["intern"], now="2026-06-04")
    assert [p["job_title"] for p in kept] == [
        "Software Developer - Internal Compute Frameworks (Python)",
        "International Sector Analyst"]
    # ... and the keep-list still stems.
    assert len(filter_postings([{"job_title": "Quantitative Developer"}], ["quant"])) == 1


def test_prefilter_exclude_carries_short_tokens_safely():
    # `sr`, `ios` and `ii` are the tokens a substring rule could not carry: they would
    # have hit SRAM/SRE, BIOS/Biosciences and any word containing "ii".
    posts = [{"job_title": "Sr. Software Engineer"},      # dropped
             {"job_title": "iOS Engineer"},               # dropped
             {"job_title": "Software Engineer II"},       # dropped
             {"job_title": "CPU SRAM Design Engineer"},   # kept: SRAM is not `sr`
             {"job_title": "AI Support Engineer, Biosciences"}]  # kept: not `ios`
    kept = prefilter_postings(posts, title_exclude=["sr", "ios", "ii"], now="2026-06-04")
    assert [p["job_title"] for p in kept] == ["CPU SRAM Design Engineer",
                                              "AI Support Engineer, Biosciences"]


def test_prefilter_exclude_key_ending_in_punctuation_still_matches():
    # Lookarounds, not \b: there is no word boundary after the last "+", so a trailing \b
    # would never fire on it.
    posts = [{"job_title": "C++ Engineer"}, {"job_title": "Software Engineer"}]
    kept = prefilter_postings(posts, title_exclude=["c++"], now="2026-06-04")
    assert [p["job_title"] for p in kept] == ["Software Engineer"]


def test_prefilter_composes_keep_then_exclude():
    posts = [{"job_title": "Senior Engineer", "posted_at": None},
             {"job_title": "Sales Engineer", "posted_at": None},
             {"job_title": "Designer", "posted_at": None}]
    kept = prefilter_postings(posts, title_filter=["engineer"],
                              title_exclude=["sales"], now="2026-06-04")
    assert [p["job_title"] for p in kept] == ["Senior Engineer"]
