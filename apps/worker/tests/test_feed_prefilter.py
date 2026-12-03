"""Unit tests for feed/prefilter.py — the cheap active/category gate."""
from __future__ import annotations

from ats_worker.feed.prefilter import prefilter

KEEP = ["Software", "AI/ML/Data", "Quant"]


def _listing(**over):
    base = {"active": True, "category": "Software", "sponsorship": "Other"}
    base.update(over)
    return base


def test_keeps_active_in_category():
    kept = prefilter([_listing()], KEEP)
    assert len(kept) == 1


def test_drops_inactive():
    assert prefilter([_listing(active=False)], KEEP) == []


def test_drops_missing_active():
    assert prefilter([_listing(active=None)], KEEP) == []


def test_drops_category_not_in_keeplist():
    assert prefilter([_listing(category="Hardware")], KEEP) == []
    assert prefilter([_listing(category="Product")], KEEP) == []


def test_keeps_every_sponsorship_label():
    # The feed's label is not a cut: the requirements stage decides from the JD.
    for label in ("Other", "Offers Sponsorship", "Does Not Offer Sponsorship",
                  "U.S. Citizenship is Required"):
        assert len(prefilter([_listing(sponsorship=label)], KEEP)) == 1, label


def test_keeps_each_category_in_list():
    items = [_listing(category=c) for c in KEEP]
    assert len(prefilter(items, KEEP)) == 3
