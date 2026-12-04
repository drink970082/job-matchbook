"""Cheap metadata pre-filter for feed listings, run BEFORE any JD fetch or requirements call.

A discovery feed is a firehose (~18k Simplify listings). The feed hands us
structured metadata for free, so we drop what is out of scope here, before
spending a board fetch or an LLM requirements call on it:
  - active:   keep only live postings (most of the firehose is filled/expired).
  - category: keep only the role families you want (drops Product / Hardware).

The feed's `sponsorship` label is not read. A requirement cut belongs to the
requirements stage, made from the posting's own text with a stored reason.
"""
from __future__ import annotations


def prefilter(listings, keep_categories) -> list[dict]:
    """Keep listings that are active and in `keep_categories`. Pure, no I/O."""
    keep = set(keep_categories or [])
    return [x for x in listings if x.get("active") and x.get("category") in keep]
