"""Discovery feeds: ingest a broad listing stream, resolve each to a board.

A *feed* is a transport, never a `job_postings.source` — it surfaces (company,
apply-URL) pairs which `resolve` maps back to the underlying board so dedup on
(source, external_id) holds across the feed and the watchlist. Pipeline glue
lives in pipeline.run_feed; this package is the parts it is wired with:

  - simplify  — fetch the raw listings.json
  - prefilter — cheap metadata gate (active / category)
  - resolve   — URL -> (source, slug, external_id) | None  (+ classify_reason); pure
  - embedded_gh — fetch a company page for the Greenhouse board token its URL lacks
"""
from __future__ import annotations

from . import prefilter, resolve, simplify

__all__ = ["simplify", "prefilter", "resolve"]
