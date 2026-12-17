"""The worker's source lists (config.py)."""
from __future__ import annotations

from ats_worker import config


def test_feed_only_sources_are_not_watchlist_valid():
    # oracle/jobvite are per-listing (no board to enumerate) so they must NOT be
    # accepted as a watchlist company source.
    for src in ("oracle", "jobvite"):
        assert src not in config.VALID_SOURCES
