"""Shared paged-list -> per-item-detail skeleton for board adapters.

workday/smartrecruiters/phenom all drive a paged list endpoint into per-item
detail fetches to build canonical postings; they differ only in list verb,
total key, and what a posting keeps when its detail call failed — which the caller
supplies via `fetch_page`/`build_row`.
"""
from __future__ import annotations

from typing import Callable

import requests

from ats_worker.fetch._detail import DEFAULT_BREAKER
from ats_worker.util import DetailBreakerTripped, is_bot_wall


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
    `fetch_page(http, offset) -> (items, total|None)`; `build_row(http, item, detail) ->
    posting dict | None` (None or empty external_id is skipped). `build_row` makes its
    detail call as `detail(call)`, which returns `call()`, or None when it raised: one bad
    detail never ends the board.

    Two things do, because they fail every posting alike: a bot wall, on the list or on a
    detail, and DEFAULT_BREAKER detail calls failed in a row. A 404 or 410 is not such a
    failure: the endpoint answered, about that one posting. Once a page was read, the
    postings walked before the end are returned, the rest is neither stored nor counted,
    and the error goes to `stopped`, when given, for the board's health (`label` names the
    board in the log line). With no `stopped`, or on the first page, it raises.
    """
    http = session or requests
    out: list[dict] = []
    offset = read = failures = 0
    listed, total = False, None

    def detail(call):
        nonlocal failures
        try:
            got = call()
        except Exception as exc:  # noqa: BLE001 - one bad detail must not lose the board
            resp = getattr(exc, "response", None)
            if is_bot_wall(resp):
                raise
            failures = 0 if getattr(resp, "status_code", None) in (404, 410) else failures + 1
            if failures == DEFAULT_BREAKER:
                raise DetailBreakerTripped(
                    f"{failures} consecutive detail failures, the last: {exc}") from exc
            return None
        failures = 0
        return got

    try:
        while True:
            items, total = fetch_page(http, offset)
            listed = True
            for item in items:
                read += 1
                row = build_row(http, item, detail)
                if row and row["external_id"]:
                    out.append(row)
            offset += len(items)
            if not items or (isinstance(total, int) and offset >= total):
                break
    except (requests.HTTPError, DetailBreakerTripped) as exc:
        wall = is_bot_wall(getattr(exc, "response", None))
        if stopped is None or not listed or not (wall or isinstance(exc, DetailBreakerTripped)):
            raise
        stopped.append(exc)
        print(f"[fetch] {label}: {'bot wall' if wall else 'detail calls failing'}, this board "
              f"STOPPED for this pass after {read} of {'?' if total is None else total} postings ({exc}); the postings already "
              "walked are kept, the rest is left for a later pass")
    return out
