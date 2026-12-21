"""Shared paged-list -> per-item-detail skeleton for board adapters.

workday/smartrecruiters/phenom all drive a paged list endpoint into per-item
detail fetches to build canonical postings; they differ only in list verb,
total key, and what a posting keeps when its detail call failed — which the caller
supplies via `fetch_page`/`build_row`.
"""
from __future__ import annotations

from typing import Callable

import requests

from ats_worker.fetch import _pacing
from ats_worker.fetch._detail import DEFAULT_BREAKER
from ats_worker.util import DetailBreakerTripped, is_bot_wall

# Postings read from further on before a board is given up.
PROBES = 3
# Seconds of waiting for a rate limit to pass after which one board's probes wait no more.
MAX_WAIT = 120.0


def whole_list(listed: set[str], totals: list) -> bool:
    """Whether the ids read are the board's whole list: every page stated the same total, a
    whole number, and exactly that many different ids came back. A capped page, a repeated
    page, a posting with no id and a total that moved all fail this. A list that lost one
    posting and gained another under the walk can pass while missing one, which is one more
    reason a single list closes nothing."""
    return bool(listed) and bool(totals) and all(
        type(t) is int and t == len(listed) for t in totals)


def paged_details(
    session,
    *,
    fetch_page: Callable,
    build_row: Callable,
    label: str = "",
    stopped: list | None = None,
    throttle: tuple = (),
) -> list[dict]:
    """Drive a paged list endpoint -> per-item detail into canonical postings.

    Owns http = session or requests, the page loop, the empty-id skip, len-based
    offset advance, and termination on an empty page OR a reached honest total.
    `fetch_page(http, offset) -> (items, total|None)`; `build_row(http, item, detail) ->
    posting dict | None` (None or empty external_id is skipped). `build_row` makes its
    detail call as `detail(call)`, which returns `call()`, or None when it raised: one bad
    detail never ends the board.

    Two things do, because they fail every posting alike: a bot wall, on the list or on a
    detail, and a detail endpoint that is down. DEFAULT_BREAKER detail calls failed in a row
    only raise the suspicion, since a few neighbours can be bad on a healthy board: before
    the next posting is read, up to PROBES postings from further on in the list are. One
    answered call clears it and the walk goes on, with the probed postings in their places
    and no request spent twice; all failed, the board ends. So a dead endpoint costs a board
    DEFAULT_BREAKER + PROBES detail calls from the first failure on. A 404 or 410 is an
    answer, about that one posting, and so is a `call` that returns None. A list that ends
    first was read whole; it still counts as a dead endpoint when no call was answered.

    `throttle`: the statuses of a detail call that mean a rate limit, for a board whose detail
    calls are not retried by the pacer. Then the suspicion may be a host that refuses for a
    few seconds, which every posting meets alike, so each probe waits first: `Retry-After`,
    else 4, 8, then 16 seconds. A `Retry-After` above the pacer's cap ends the board at once.
    After MAX_WAIT seconds in all, the board's later probes do not wait.

    Once a page was read, the postings walked before the end are returned, the rest is
    neither stored nor counted, and the error goes to `stopped`, when given, for the board's
    health (`label` names the board in the log line). With no `stopped`, or on the first
    page, it raises.
    """
    http = session or requests
    out: list[dict] = []
    offset = read = failures = probed = 0
    waited = 0.0
    listed, answered, total, last = False, False, None, None
    rows: dict[int, dict | None] = {}     # the page's postings read ahead of the walk

    def walked(row):
        nonlocal read
        read += 1
        if row and row["external_id"]:
            out.append(row)

    def detail(call):
        nonlocal failures, probed, answered, last, waited
        resp = getattr(last, "response", None)
        if (failures >= DEFAULT_BREAKER and waited < MAX_WAIT
                and getattr(resp, "status_code", None) in throttle):
            wait = _pacing.PACER.back_off(resp, _pacing.BACKOFF * 2 ** (probed + 1))
            if wait is None:
                trip()
            waited += wait
        try:
            got = call()
        except Exception as exc:  # noqa: BLE001 - one bad detail must not lose the board
            resp = getattr(exc, "response", None)
            if is_bot_wall(resp):
                raise
            if getattr(resp, "status_code", None) not in (404, 410):
                probed += failures >= DEFAULT_BREAKER
                failures, last = failures + 1, exc
                return None
            got = None
        failures = probed = 0
        answered = True
        return got

    def trip():
        error = DetailBreakerTripped(f"{failures} detail calls failed in a row, the last: {last}")
        resp = getattr(last, "response", None)
        if getattr(resp, "status_code", None) == 429:
            error.response = resp
        raise error from last

    def probe(items, start):
        """Read postings from `start` on, spread and the farthest first, until a detail call
        is answered. One the gate skips makes no call, so the next is tried."""
        ahead = [i for i in range(len(items) - 1, start - 1, -1) if i not in rows]
        step = max(1, len(ahead) // PROBES)
        for i in (i for shift in range(step) for i in ahead[shift::step]):
            rows[i] = build_row(http, items[i], detail)
            if failures < DEFAULT_BREAKER:
                return
            if probed >= PROBES:
                trip()

    try:
        while True:
            items, total = fetch_page(http, offset)
            listed = True
            for i, item in enumerate(items):
                if failures >= DEFAULT_BREAKER:
                    probe(items, i)
                walked(rows.pop(i) if i in rows else build_row(http, item, detail))
            offset += len(items)
            if not items or (isinstance(total, int) and offset >= total):
                break
        if failures >= DEFAULT_BREAKER and not answered:
            trip()
    except (requests.HTTPError, DetailBreakerTripped) as exc:
        wall = is_bot_wall(getattr(exc, "response", None))
        if stopped is None or not listed or not (wall or isinstance(exc, DetailBreakerTripped)):
            raise
        for i in sorted(rows):       # read already, so not left for a later pass
            walked(rows[i])
        stopped.append(exc)
        print(f"[fetch] {label}: {'bot wall' if wall else 'detail calls failing'}, this board "
              f"STOPPED for this pass after {read} of {'?' if total is None else total} postings ({exc}); the postings already "
              "walked are kept, the rest is left for a later pass")
    return out
