"""The worker's fixed vocabularies and `Candidate.is_empty` (config.py)."""
from __future__ import annotations

from ats_worker import config


def test_feed_only_sources_are_not_watchlist_valid():
    # oracle/jobvite are per-listing (no board to enumerate) so they must NOT be
    # accepted as a watchlist company source.
    for src in ("oracle", "jobvite"):
        assert src not in config.VALID_SOURCES


def test_is_empty_false_when_any_single_field_set():
    # run.py uses is_empty() to decide whether to build the requirements stage checklist at all,
    # so ANY one configured hard requirement must flip it to False (the requirements stage on).
    for kwargs in ({"highest_degree": "Bachelor's"}, {"work_authorization": "citizen"},
                   {"security_clearance": "Secret"}, {"locations": ["remote"]},
                   {"exclude_internships": True}, {"exclude_contract": True}):
        assert config.Candidate(**kwargs).is_empty() is False, kwargs


def test_is_empty_true_for_blank_and_whitespace_only_fields():
    # Whitespace-only strings and empty lists must NOT count as configured, so an
    # effectively-blank candidate still skips the requirements stage.
    assert config.Candidate(highest_degree="   ", work_authorization="",
                            locations=[]).is_empty() is True
