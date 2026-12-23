"""The worker's source lists (config.py)."""
from __future__ import annotations

from ats_worker import config


def test_feed_only_sources_are_not_watchlist_valid():
    # jobvite is per-listing (no board to enumerate) so it must NOT be accepted as a
    # watchlist company source.
    assert "jobvite" not in config.VALID_SOURCES
