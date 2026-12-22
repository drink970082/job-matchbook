"""The daemon's polls beside the pass schedule: the answers to the web's connection
tests, board checks and requests to run a pass. Each runs on its own thread every `CHECK_POLL_S`, whether or not a
pass is running."""
from __future__ import annotations

import logging
import threading
import time

from . import db
from .fetch import board_has_listings
from .source_check import verify_board


# A request older than this is left unanswered: the web stops waiting after two minutes.
CHECK_WINDOW_S = 120
CHECK_POLL_S = 5
# Requests older than this are deleted.
CHECK_KEEP_S = 86400


def _stamp(t: float) -> str:
    """ISO-8601 UTC, as the web writes its request times."""
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(t))


def answer_connection_tests(db_path, *, check, now=None) -> int:
    """Answer the web's pending "Test connection" requests with one `check()` (run.py's
    `check_providers`, which returns the rows); returns how many were answered. Nothing
    pending reads no settings and calls nothing. The requests are claimed before the
    provider calls, so a result that cannot be written is not retried (each retry would
    spend a call); requests older than a day are deleted."""
    now = time.time() if now is None else now
    conn = db.connect(db_path)
    try:
        db.prune_connection_tests(conn, before=_stamp(now - CHECK_KEEP_S))
        ids = db.pending_connection_tests(conn, since=_stamp(now - CHECK_WINDOW_S))
        if not ids:
            return 0
        db.claim_connection_tests(conn, ids, now=_stamp(time.time()))
        result = check()
        db.finish_connection_tests(conn, ids, result, now=_stamp(time.time()))
        return len(ids)
    finally:
        conn.close()


# The web's add_source waits 40 s for an answer (apps/web/src/lib/board-check.ts).
BOARD_CHECK_WINDOW_S = 40


def answer_board_checks(db_path, *, has_listings=None, now=None) -> int:
    """Answer the pending board checks of the web's MCP add_source and Sources tab (#231,
    #257, #415): read each board's list once through its adapter
    (`source_check.verify_board`, no detail call) and store why it must not be added, None
    when it lists a posting. Returns how many were answered. Each is claimed before its
    fetch, so an answer that cannot be written is not fetched again; checks older than a
    day are deleted. The queue is read again after each answer: add_source may be waiting
    on a request that came meanwhile."""
    clock = time.time if now is None else lambda: now
    has_listings = has_listings or board_has_listings
    conn = db.connect(db_path)
    try:
        db.prune_board_checks(conn, before=_stamp(clock() - CHECK_KEEP_S))
        answered = 0
        while rows := db.pending_board_checks(conn, since=_stamp(clock() - BOARD_CHECK_WINDOW_S)):
            row = rows[0]
            if not db.claim_board_check(conn, row["id"], now=_stamp(time.time())):
                continue
            reason = verify_board(has_listings, row["source"], row["slug"], row["name"])
            db.finish_board_check(conn, row["id"], reason, now=_stamp(time.time()))
            answered += 1
        return answered
    finally:
        conn.close()


# The web waits 40 s for the answer to "Run a pass now"; a request older than that, or one
# whose time is ahead of this clock by more, is never run: nobody waits for the pass it starts.
PASS_REQUEST_WINDOW_S = 40


def answer_pass_requests(db_path, *, start, now=None) -> int:
    """Claim the fresh "Run a pass now" requests of the web and hand their ids to `start` (run.py,
    which makes one attempt for all of them on a thread of its own, under the pass lock, and gives
    each the same outcome), so this poll goes on answering while the pass runs: at most one
    attempt per poll, however many requests came. Every unclaimed request outside the window is
    claimed as `expired` with no pass, so none runs later. Returns how many were handed on; requests older
    than a day are deleted."""
    clock = time.time if now is None else lambda: now
    conn = db.connect(db_path)
    try:
        db.prune_pass_requests(conn, before=_stamp(clock() - CHECK_KEEP_S))
        since = _stamp(clock() - PASS_REQUEST_WINDOW_S)
        until = _stamp(clock() + PASS_REQUEST_WINDOW_S)
        db.expire_pass_requests(conn, since=since, until=until, now=_stamp(time.time()))
        ids = [i for i in db.pending_pass_requests(conn, since=since, until=until)
               if db.claim_pass_request(conn, i, now=_stamp(time.time()))]
        if ids:
            start(ids)
        return len(ids)
    finally:
        conn.close()


def _check_loop(tick, *, sleep=time.sleep, running=lambda: True) -> None:
    """A daemon poll beside the pass schedule (connection tests, board checks, pass
    requests): a failure is logged and the loop goes on. SystemExit too: it is how a pass
    refuses a schema it does not write, and it must not end this thread."""
    while running():
        try:
            tick()
        except (Exception, SystemExit):  # noqa: BLE001 - the loop must outlive one bad check
            logging.exception("check poll failed")
        sleep(CHECK_POLL_S)


def _start_check_loop(tick) -> None:  # pragma: no cover - a thread around _check_loop
    threading.Thread(target=_check_loop, args=(tick,), daemon=True,
                     name="check-poll").start()
