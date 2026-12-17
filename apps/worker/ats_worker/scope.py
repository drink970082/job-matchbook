"""The scope rule: which fetched postings are dropped by title or age.

A posting outside the scope is dropped: never stored, and counted per pass
(docs/GLOSSARY.md "scope", "drop"). Deterministic, no model call. Both ingestion paths,
the watchlist and the feed, apply it through `prefilter_postings`, so the rule is one.
"""
from __future__ import annotations

import re
from datetime import date


def filter_postings(postings: list[dict], title_filter: list[str] | None) -> list[dict]:
    """Keep postings whose TITLE contains ANY keyword (case-insensitive).
    None/empty keeps everything.

    Cheap and coarse: it spares the pass postings whose title is plainly out of scope.
    Whether one in scope suits the candidate is the triage stage's judgment. Title-only
    (not description) on purpose: matching the description makes common words like
    "engineer" match almost every JD, which filters nothing. Location is a requirement,
    checked by the requirements stage's location gate, not here.
    """
    kws = [k.lower() for k in (title_filter or []) if k]
    if not kws:
        return list(postings)
    return [
        p for p in postings
        if any(k in (p.get("job_title") or "").lower() for k in kws)
    ]


def _too_old(posted_at, now, max_age_days: int) -> bool:
    """True only when posted_at is a parseable date strictly older than max_age_days.
    A null/empty/unparseable date or max_age_days<=0 is never 'too old' (err toward keep)."""
    if not max_age_days or not posted_at:
        return False
    try:
        posted = date.fromisoformat(str(posted_at)[:10])
        today = date.fromisoformat(str(now)[:10])
    except ValueError:
        return False  # unparseable -> keep
    return (today - posted).days > max_age_days


def exclude_matcher(title_exclude):
    """WORD-boundary matcher for `title_exclude`, or None when the list is empty.

    Deliberately NOT the substring rule `filter_postings` uses, and the asymmetry is
    measured (11,675 titles, 2026-08-02). The keep-list needs substring as a stemmer:
    `quant` catches 436 titles where a word match catches 40, and the 396
    "Quantitative ..." rows a word match loses are the whole point of the key
    ("research" -> "Researcher" is 265 more, "engineer" -> "Engineering" 747). The
    EXCLUDE list needs the opposite, precision: as a substring `intern` eats
    "International Sector Analyst" and "Software Developer - Internal Compute Frameworks
    (Python)". Word matching also carries the short tokens a substring rule cannot:
    `sr` (else SRAM, SRE), `ios` (BIOS, Biosciences, Portfolios), `ii`, `vp`, `lead`
    (Leadership).

    The trade: a key does not stem, so an operator wanting "robotics" must say
    "robotics" and not rely on "robot", and internships need both `intern` and
    `internship`. That is the intended direction: an exclude that over-reaches is
    invisible, because the posting it wrongly ate never appears anywhere to be noticed.

    Lookarounds rather than `\\b`: a key ending in punctuation ("c++", "r&d (ml)") has no
    word boundary after its final character, so `\\b` would never match it at all.
    """
    keys = [k.strip().lower() for k in (title_exclude or []) if k and k.strip()]
    if not keys:
        return None
    return re.compile(r"(?<!\w)(?:" + "|".join(re.escape(k) for k in keys) + r")(?!\w)",
                      re.IGNORECASE)


def prefilter_postings(postings, *, title_filter=None, title_exclude=None,
                       max_age_days=0, now=None):
    """Fetch-time coarse pre-filter (deterministic, no LLM). Drops a posting when it
    fails the positive title keep-list, its title carries a title_exclude keyword as a
    WHOLE WORD (see `exclude_matcher` — the keep-list is substring, this is not), or its
    posted_at is older than max_age_days (null/unparseable posted_at kept). Title
    matching is case-insensitive and title-only, like filter_postings."""
    kept = filter_postings(postings, title_filter)
    excl = exclude_matcher(title_exclude)
    out = []
    for p in kept:
        title = p.get("job_title") or ""
        if excl is not None and excl.search(title):
            continue
        if _too_old(p.get("posted_at"), now, max_age_days):
            continue
        out.append(p)
    return out
