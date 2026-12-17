"""Shared paged-list -> per-item-detail skeleton for board adapters.

workday/smartrecruiters/phenom all drive a paged list endpoint into per-item
detail fetches to build canonical postings; they differ only in list verb,
total key, and detail-failure policy — which the caller supplies via
`fetch_page`/`build_row`.
"""
from __future__ import annotations

from typing import Callable

import requests

from ats_worker.util import BotWall


def paged_details(
    session,
    *,
    fetch_page: Callable,
    build_row: Callable,
    label: str = "",
    stopped: list | None = None,
) -> list[dict]:
    """Drive a paged list endpoint -> per-item detail into canonical postings.

    Owns http = session or requests, the page loop, the empty-id skip, len-based
    offset advance, and termination on an empty page OR a reached honest total.
    `fetch_page(http, offset) -> (items, total|None)`; `build_row(http, item) ->
    posting dict | None` (None or empty external_id is skipped).

    A `BotWall` from either ends the board. Once a page was read, the postings walked
    before it are returned and it goes to `stopped`, when given, for the board's health
    (`label` names the board in the log line); else it raises.
    """
    http = session or requests
    out: list[dict] = []
    offset, listed = 0, False
    try:
        while True:
            items, total = fetch_page(http, offset)
            listed = True
            for item in items:
                row = build_row(http, item)
                if row and row["external_id"]:
                    out.append(row)
            offset += len(items)
            if not items or (isinstance(total, int) and offset >= total):
                break
    except BotWall as wall:
        if stopped is None or not listed:
            raise
        stopped.append(wall)
        print(f"[fetch] {label}: {wall}; this board STOPPED for this pass: the postings "
              "already walked are kept, the rest is left for a later pass")
    return out
