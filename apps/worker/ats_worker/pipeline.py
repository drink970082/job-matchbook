"""Orchestration: fetch postings, check them against the candidate's requirements,
triage them, and expire dead ones.

WHY a per-stage, per-item try/except: each stage talks to a flaky external
(board API, requirements-stage provider). ONE bad posting must never abort the whole batch — on any
exception we record it and move on. Stages are pure functions over a db connection with
injected worker callables and an explicit `now`, so the whole machine is deterministic
and testable without network.

Stage gating:
  run_fetch  -> inserts brand-new postings (in progress, no verdict); code-only gates
                store a requirements cut at ingest (run_feed applies the same gate)
  run_expire -> re-checks a capped batch of live rows from per-listing sources and
                marks the 404/410 ones source_state='closed'
  run_requirements -> requirements stage of postings in progress, once each, and again for one
                that still waits for triage when the requirements changed
  run_triage    -> triage (keep or cut) of pending rows that passed, once each

Each posting is evaluated once, whatever its age; the stage that finishes it writes
job_postings.verdict. A posting stays in progress until then: a requirements pass is not
a verdict, and triage that cannot run on a pass is retried on the next (run_triage).
"""
from __future__ import annotations

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from decimal import Decimal
from queue import SimpleQueue

from . import db, requirements
from .requirements.errors import OWN_FAILURE_CATEGORIES
from .triage import TRIAGE_ATTEMPTS, TRIAGE_GIVEN_UP, TriageError
from .fetch import (ABSENCE_CLOSURE_SOURCES, DETAIL_SOURCES, REPORTS_COMPLETE_SOURCES,
                    REPORTS_INACTIVE_SOURCES, REPORTS_STOP_SOURCES, REPORTS_TEXTLESS_SOURCES,
                    STUB_GATE_NOW_SOURCES, STUB_GATE_SOURCES, STUB_OBSERVES_SOURCES,
                    detail_host, pass_boundary, recheck_id, same_company, same_posting)
from .feed import prefilter as _prefilter
from .feed import resolve as _resolve
from .scope import prefilter_postings
from .source_check import observation_error_category
from .util import BotWall, to_iso_date


# --- fetch ----------------------------------------------------------------

def _take_over(conn, board, ids: set) -> None:
    """A watchlist board of a source closed by absence lists stored postings of a slug that is
    not on the watchlist: the board moved, or was removed and added again. They take its slug,
    else run_off_watchlist asks the old address, whose list closes what the new one lists."""
    moved = [row["id"] for row in db.postings_off_the_watchlist(conn, board["source"], board["slug"])
             if row["external_id"] in ids and same_posting(row, board["slug"], board["name"])]
    if moved:
        db.move_postings(conn, moved, board["slug"])
        print(f"[fetch] {board['source']}/{board['slug']}: took over {len(moved)} stored posting(s) "
              "of an address off the watchlist")


class BoardLists:
    """What the watchlist's boards of the re-checked sources listed this pass. run_fetch fills
    it and run_expire reads it: a list that names a posting is fresher proof than the 404 of the
    address the posting is stored under, which its board may have left."""

    def __init__(self):
        self._listed: dict[tuple, list] = {}   # (source, id or recheck id) -> (slug, name, live)
        self._read: set[tuple] = set()         # the boards whose list was read, and held any
        self._unread: list[dict] = []          # the others: failed, stopped early, or empty

    def add(self, board, returned, stubs, *, whole: bool) -> None:
        """`returned` and `stubs`: ids, and for a stub without one its recheck id."""
        if board["source"] not in DETAIL_SOURCES:
            return
        live = board["source"] in STUB_OBSERVES_SOURCES
        for key in returned | stubs:
            self._listed.setdefault((board["source"], key), []).append(
                (board["slug"], board["name"], live or key in returned))
        if whole and (returned or stubs):
            self._read.add((board["source"], board["slug"]))
        else:
            self._unread.append(board)

    def names(self, row, *, live: bool = False) -> bool:
        """Whether a watchlist board listed the stored posting. A stub that does not prove it
        live (smartrecruiters lists paused ones) counts only from another board than its own,
        whose address is good to ask, and with `live` not at all."""
        return any((proof if live or slug == row["company_slug"] else True)
                   and (slug == row["company_slug"] or same_posting(row, slug, name))
                   for key in {row["external_id"], recheck_id(row)}
                   for slug, name, proof in self._listed.get((row["source"], key), ()))

    def company_unread(self, row) -> bool:
        """Whether a watchlist board of the row's company was not read this pass, so that it may
        list the posting now. Not for a row whose own board was read; nor does a board stand
        for its own address."""
        own = (row["source"], row["company_slug"])
        return own not in self._read and any(
            b["source"] == row["source"] and b["slug"] != row["company_slug"]
            and same_company(row, b["slug"], b["name"]) for b in self._unread)

    def record_seen(self, conn, *, now) -> None:
        """Stamp what a list proves live, also when the posting is stored under another address,
        or came as a stub alone. A posting closed at its old address reopens."""
        for source in sorted({source for source, _key in self._listed}):
            rows = db.postings_of(conn, source)
            db.record_seen(conn, [r["id"] for r in rows if self.names(r, live=True)
                                  or r["source_state"] != "closed" and self.names(r)], now=now)


def run_fetch(conn, companies, title_filter, *, now, fetch_fn=None,
              title_exclude=None, max_age_days=0, candidate=None,
              profile_version: int | None = None,
              counts: dict | None = None, lists: BoardLists | None = None) -> int:
    """Fetch every company, pre-filter (title keep/exclude + max-age), tag any
    deterministic disqualification (intern/contract/location) so it is stored with its
    requirements result and verdict `cut` WITHOUT a model call (`_gate_discard`),
    then upsert. Returns rows inserted.

    A failing company is logged-and-skipped (no posting to mark failed yet —
    nothing is in the db), so the remaining companies still ingest. Each board's result
    is written to its watchlist row (`db.record_board_health`): `ok` with the health-line
    figures, or the failure's error category.

    Before any filter, every id the board listed — returned, or seen only by the stub
    gate — is recorded as observed (`db.record_board_listing`), and in `lists` for run_expire. For a source in
    `ABSENCE_CLOSURE_SOURCES` a stored posting missing from that complete list counts
    one absence, and so for one in `REPORTS_COMPLETE_SOURCES` on a pass whose list the
    adapter knows to be whole; a raising fetch records nothing, and an empty list counts
    nothing. A listed posting whose detail says it is closed is closed at once.
    A board that reports it stopped early (`REPORTS_STOP_SOURCES`) is ingested as
    listed, counts no absence, and records the stopping error's category as its health.

    A stored posting a human rescued that has no description, because the stub gate cut it
    from the list, is let through the gate whatever the filters say, so the adapter makes
    its detail call, after those of all other postings: a rescued one that fails on every
    pass must not keep a new one out. The text is stored on the row (#441).

    `counts`, when given, is filled with this pass's tallies for the pass record:
    listings by drop cause, gate cuts by failed check (`cut`, `cut_by_reason`),
    inserted. Listings are counted every pass, including ones already stored: listed =
    dropped_title + dropped_age + bodyless + detail_failed + inactive + already_stored +
    inserted, and a failed board adds nothing to any of them.
    """
    if fetch_fn is None:
        raise ValueError("run_fetch requires an injected fetch_fn (wired in run.py)")
    pass_boundary(started=True)   # the pass's first stage that asks a board
    lists = lists if lists is not None else BoardLists()
    tally = counts if counts is not None else {}
    tally.update({"boards_attempted": 0, "boards_failed": 0, "listed": 0,
                  "dropped_title": 0, "dropped_age": 0, "cut": 0,
                  "cut_by_reason": {}, "bodyless": 0, "detail_failed": 0,
                  "inactive": 0, "already_stored": 0, "closed_by_absence": 0,
                  "closed_inactive": 0,
                  "inserted": 0})

    def _coarse(postings):
        """The title keep/exclude + max-age prefilter, split so each drop is counted
        under its cause. Same result as one prefilter_postings call."""
        titled = prefilter_postings(postings, title_filter=title_filter,
                                    title_exclude=title_exclude, now=now)
        fresh = prefilter_postings(titled, max_age_days=max_age_days, now=now)
        tally["dropped_title"] += len(postings) - len(titled)
        tally["dropped_age"] += len(titled) - len(fresh)
        return fresh

    def _keep(stub):
        """Fetch-cost gate handed to the two-step adapters: decide from the search
        stub alone (title + location) whether a posting is worth its detail call.
        The loop below still re-runs both filters over whatever comes back and owns
        every status decision. Where the stub carries the title, location and date its
        detail would, a verdict here only costs or saves HTTP requests; a recipe whose
        `detail.fields` overwrites `job_title`, `location` or `posted_at` is judged on
        the list value, since a drop or discard is never hydrated."""
        if not _coarse([stub]):
            return "drop"
        if candidate:
            verdict = requirements.deterministic_gate(stub, candidate)
            if verdict.get("disqualified"):
                return "discard"
        return "hydrate"

    for c in companies:
        tally["boards_attempted"] += 1
        before = {**tally, "cut_by_reason": dict(tally["cut_by_reason"])}
        try:
            # Pass recipe only for recipe-driven rows so a plain 3-arg fetch_fn
            # (and every non-recipe adapter) is called exactly as before.
            kw = {"recipe": c["recipe"]} if c.get("recipe") is not None else {}
            gated: set[str] = set()   # ids the stub gate saw, including dropped ones
            stubs: set[str] = set()   # the same, also where a stub does not prove a posting live;
            #                           for a stub without an id, its recheck id
            # Stub-gate verdicts, counted per call rather than per id: a workday stub
            # carries no external_id, so `gated` cannot count what was listed.
            verdicts = {"calls": 0, "drop": 0}
            inactive: list[str] = []  # listed ids whose detail says closed
            if c["source"] in REPORTS_INACTIVE_SOURCES:
                kw["inactive"] = inactive
            complete: set[str] = set()  # every id on the list, when it is known to be whole
            if c["source"] in REPORTS_COMPLETE_SOURCES:
                kw["complete"] = complete
            stopped: list[Exception] = []  # the error that ended the board early, if any
            if c["source"] in REPORTS_STOP_SOURCES:
                kw["stopped"] = stopped
            rescued = (db.rescued_without_description(conn, c["source"], c["slug"])
                       if c["source"] in REPORTS_TEXTLESS_SOURCES else {})
            textless: list[str] = []  # listed ids whose detail answered with no text
            if rescued:
                kw["textless"] = textless
            if c["source"] in STUB_GATE_SOURCES:
                observes = c["source"] in STUB_OBSERVES_SOURCES
                # Where only a posting that came back is seen, a stored open one the filters drop
                # still gets its detail call: its list entry keeps it seen, and a detail that says
                # it is closed closes it. A closed one is not asked for, so nothing reopens it.
                stored = set() if observes else db.open_external_ids(conn, c["source"], c["slug"])

                def _observed_keep(stub, _gated=gated, _v=verdicts, _obs=observes,
                                   _ask=set(rescued), _stubs=stubs, _stored=stored):
                    ext = str(stub.get("external_id") or "")
                    _stubs.add(ext or stub.get("recheck_id") or "")
                    if _obs and ext:
                        _gated.add(ext)
                    if ext in _ask:
                        _ask.remove(ext)     # one detail call, however often it is listed
                        verdict = "last"
                    elif ext in _stored:
                        verdict = "hydrate"  # judged and counted once it comes back
                    else:
                        verdict = _keep(stub)
                    _v["calls"] += 1
                    _v["drop"] += verdict == "drop"
                    return verdict
                kw["keep"] = _observed_keep
                if c["source"] in STUB_GATE_NOW_SOURCES:
                    # Relative-prose stub dates need the injected clock to become a
                    # date the age gate can read; the other stub-gate adapters'
                    # fetch takes no `now`. Which sources those are is the fetch
                    # layer's to know, not ours.
                    kw["now"] = now
            try:
                postings = fetch_fn(c["source"], c["slug"], c["name"], **kw)
            except Exception:
                lists.add(c, set(), set(), whole=False)
                raise
            returned = {str(p.get("external_id") or "") for p in postings}
            detail_failed = 0
            if verdicts["calls"]:
                # Every stub the gate passed should come back; one that did not lost its
                # detail call (workday and smartrecruiters return None on a failed or
                # throttled detail GET), unless its detail reported it closed.
                listed = verdicts["calls"]
                detail_failed = max(0, verdicts["calls"] - verdicts["drop"] - len(postings)
                                    - len(inactive))
            else:
                listed = len(postings)
            tally["listed"] += listed
            tally["detail_failed"] += detail_failed
            tally["inactive"] += len(inactive)
            gone = {"", *map(str, inactive)}
            lists.add(c, returned - gone, stubs - gone, whole=not stopped)
            if c["source"] in ABSENCE_CLOSURE_SOURCES:
                _take_over(conn, c, returned)
            closed = db.record_board_listing(
                conn, c["source"], c["slug"], gated | returned, now=now, also_listed=complete,
                same=lambda row, _c=c: same_posting(row, _c["slug"], _c["name"]),
                count_absence=not stopped and (
                    c["source"] in ABSENCE_CLOSURE_SOURCES or bool(complete)))
            tally["closed_by_absence"] += closed
            if closed:
                print(f"[fetch] {c['source']}/{c['slug']}: closed {closed} posting(s) "
                      f"absent from {db.ABSENT_LISTS_TO_CLOSE} consecutive lists")
            ended = db.close_inactive(conn, c["source"], c["slug"], inactive, now=now) if inactive else 0
            tally["closed_inactive"] += ended
            if ended:
                print(f"[fetch] {c['source']}/{c['slug']}: closed {ended} listed posting(s) "
                      "whose detail says they are closed")
            status = observation_error_category(stopped[0]) if stopped else "ok"
            if rescued:
                _store_rescued(conn, c, rescued, postings, textless, now=now,
                               walled=gated | returned if status == "bot_wall" else set())
            kept = _coarse(postings)
            for p in kept:
                p["company_slug"] = c["slug"]
                if _gate_discard(p, candidate, profile_version):
                    tally["cut"] += 1
                    _count_failed_checks(tally["cut_by_reason"],
                                         p["requirements"]["result"])
            # A bodyless row is permanent (upsert is ON CONFLICT DO NOTHING) and would
            # be checked and triaged blind. Drop it instead: a board whose
            # list endpoint carries no JD simply yields nothing this cycle. Dropping
            # (not storing it as a cut) keeps the id re-fetchable, so the board
            # self-heals if a later cycle returns the body. The count goes on the pass
            # record and on the board's health record, so a silently-broken scraper shows
            # on the Sources tab and in MCP list_sources. Gate discards are exempt: the
            # stub gate returns them deliberately un-hydrated and they never reach the
            # requirements stage.
            bodyless = [p for p in kept
                        if not p.get("requirements") and not _valid_posting(p)]
            tally["bodyless"] += len(bodyless)
            if bodyless:
                print(f"[fetch] {c['source']}/{c['slug']}: dropped {len(bodyless)} "
                      f"posting(s) with no description")
                drop_ids = {id(p) for p in bodyless}
                kept = [p for p in kept if id(p) not in drop_ids]
            # Health counts no gate discard as "stored": it is stored, but as a
            # requirements miss, and a stub-gate adapter returns it un-hydrated.
            hydrated = [p for p in kept if not p.get("requirements")]
            discards = [p for p in kept if p.get("requirements")]
            new = db.upsert_postings(conn, hydrated, now=now, same=same_posting)
            added = new + db.upsert_postings(conn, discards, now=now, same=same_posting)
            tally["inserted"] += added
            tally["already_stored"] += len(kept) - added
            # The rest of what it listed, as this pass tallied it for the pass record (#556).
            figures = {**_board_health(listed, hydrated, bodyless, new, detail_failed),
                       **{k: tally[k] - before[k]
                          for k in ("dropped_title", "dropped_age", "cut", "inactive")}}
            _log_board_health(c, figures)
            record_health(conn, c, now=now, status=status, figures=figures)
        except Exception as exc:  # noqa: BLE001 — one bad board must not abort the rest
            # Its stub gate counted drops before it failed, and its listings were never
            # counted: take the board back out of the tally (closures did happen). Rows it
            # stored before failing stay stored, and the intake funnel counts them as
            # listed, rather than dropping good postings.
            tally.update({**before, "closed_by_absence": tally["closed_by_absence"],
                          "closed_inactive": tally["closed_inactive"],
                          "boards_failed": before["boards_failed"] + 1})
            print(f"[fetch] {c.get('source')}/{c.get('slug')}: skipped after error: {exc}")
            record_health(conn, c, now=now, status=observation_error_category(exc))
            continue
    lists.record_seen(conn, now=now)
    return tally["inserted"]


def _store_rescued(conn, company, rescued: dict[str, int], postings, textless, *, now,
                   walled: set[str]) -> None:
    """Store what the board answered for its rescued postings with no description: the text,
    or that it has none, which ends the asking. Any other is asked for again on the next pass;
    `walled`, the ids a board listed before it met the bot wall, have that as their latest
    check. One the board no longer lists is left alone."""
    filled = {p["external_id"] for p in postings
              if p.get("external_id") in rescued and (p.get("description") or "").strip()
              and db.fill_description(conn, rescued[p["external_id"]], p["description"], now=now)}
    none = rescued.keys() & set(textless)
    for ext in none:
        db.record_check_inconclusive(conn, rescued[ext], now=now, category="incomplete_content")
    db.mark_walled(conn, [rescued[ext] for ext in (rescued.keys() & walled) - filled - none])
    print(f"[fetch] {company['source']}/{company['slug']}: {len(rescued)} rescued posting(s) with "
          f"no description, {len(filled)} filled")


def _gate_discard(posting: dict, candidate, profile_version: int | None) -> bool:
    """The fetch-time requirements gate, shared by the watchlist and the feed so the
    same miss is stored identically. A deterministic disqualification attaches the
    requirements result `db.upsert_postings` stores with verdict `cut`."""
    if not candidate:
        return False
    verdict = requirements.deterministic_gate(posting, candidate)
    if not verdict.get("disqualified"):
        return False
    posting["requirements"] = {"result": verdict, "evaluator_version": REQUIREMENTS_EVALUATOR_VERSION,
                               "profile_version": profile_version}
    return True


def _count_failed_checks(by_reason: dict, verdict: dict) -> None:
    """Count a disqualification under each requirements check it failed (the check names
    are a closed set; the free-text reason is not). One posting can fail several."""
    for check, result in (verdict.get("requirements") or {}).items():
        if isinstance(result, dict) and result.get("pass") is False:
            by_reason[check] = by_reason.get(check, 0) + 1


# --- feed (discovery) -----------------------------------------------------

# A scraped posting is only usable if it carries an id, a title, AND a body. An
# empty description means the scrape silently lost the JD (a moved selector) —
# the #1 way a detail/scraping adapter breaks without raising. Applied on EVERY
# insert path: the feed's detail fetch and its per-board fetch (each counts the id under
# `empty_description`) and run_fetch's board path (logs, drops and counts it).
_REQUIRED_FIELDS = ("external_id", "job_title", "description")


def _valid_posting(p: dict) -> bool:
    return all(str((p or {}).get(k) or "").strip() for k in _REQUIRED_FIELDS)


def record_health(conn, company, *, now, status: str, figures: dict | None = None) -> None:
    """Write a board's last-pass record, logging instead of raising: a failed write (a
    locked database) neither stops the pass nor turns a fetched board into a failure."""
    try:
        db.record_board_health(conn, company.get("source"), company.get("slug"), now=now,
                               status=status, figures=figures)
    except Exception as exc:  # noqa: BLE001 — the record is diagnostics; the pass goes on
        print(f"[fetch] {company.get('source')}/{company.get('slug')}: "
              f"health not recorded: {exc}")


def _board_health(listed: int, hydrated, bodyless, new: int, detail_failed: int) -> dict:
    """One board's hydration figures for this pass (of db.BOARD_HEALTH_FIGURES): what it listed, how
    many postings were stored with a description (gate discards and bodyless
    excluded), how many of those were new, how many came back with no description, how
    many lost their detail call, and the stored postings' median description length (None
    when none was stored: nothing measured)."""
    lengths = sorted(len(p.get("description") or "") for p in hydrated)
    return {"fetched": listed, "stored": len(hydrated), "new": new, "bodyless": len(bodyless),
            "detail_failed": detail_failed,
            "desc_median": lengths[len(lengths) // 2] if lengths else None}


def _log_board_health(company, h: dict) -> None:
    """One line per board per pass: what it returned and how much JD came with it.

    `_valid_posting` already catches a description that is EMPTY, which is how a moved
    selector announces itself. It cannot catch a board that serves a 250-character
    summary — that reads as a healthy fetch and silently starves the requirements and triage stages, which
    is why finding it took a manual query over the stored rows rather than a log. The
    median is the cheapest thing that would have said so. The same figures are stored on
    the watchlist row (db.record_board_health) for the Sources page and list_sources.
    """
    median = h["desc_median"]
    teaser = median is not None and median < db.TEASER_MEDIAN_CHARS
    note = " TEASER? (board may need a detail step)" if teaser else ""
    print(f"[fetch] {company['source']}/{company['slug']}: fetched={h['fetched']} "
          f"stored={h['stored']} new={h['new']} bodyless={h['bodyless']} "
          f"detail_failed={h['detail_failed']} "
          f"desc_median={'-' if median is None else median}{note}")


def _detail_fetch(detail_fetch_fn, source: str, slug: str, ids,
                  name: str) -> tuple[list[dict], list[tuple[str, str]]]:
    """Fetch each surfaced id one at a time, for sources with no board-list endpoint.
    Returns (kept, failures) where each failure is `(external_id, reason)`. One bad
    listing is isolated, mirroring the list adapters' per-item resilience.

    The two failures are DIFFERENT diagnoses and are counted under different reasons,
    so the collapse warning can say which happened:

      `detail_fetch_failed` — a raise or a None. The endpoint did not serve the id,
        which for a feed-surfaced `externalPath` is usually a dead req: normal and
        harmless.
      `empty_description` — a posting came back but is missing a required field. That
        is a scraper parsing a shape it does not understand, and it is the one worth
        acting on.
    """
    kept: list[dict] = []
    failed: list[tuple[str, str]] = []
    for ext in ids:
        try:
            posting = detail_fetch_fn(source, slug, ext, name)
        except Exception:  # noqa: BLE001 — skip one bad listing, keep the rest
            failed.append((ext, "detail_fetch_failed"))
            continue
        if posting and _valid_posting(posting):
            kept.append(posting)
        elif posting:
            failed.append((ext, "empty_description"))
        else:
            failed.append((ext, "detail_fetch_failed"))
    return kept, failed


def _safe_call(fn, *args):
    """Call fn, swallowing any exception to None — one bad fetch never aborts the
    batch. Used to run injected I/O fns inside a worker thread."""
    try:
        return fn(*args)
    except Exception:  # noqa: BLE001
        return None


def _fetch_group(source, slug, name, missing, *, detail_fetch_fn, fetch_fn,
                 detail_sources) -> tuple[list[dict], list[tuple[str, str]]]:
    """Network-only: fetch one (source, slug) group, returning (keep, failed_ids).
    NO DB access — this runs in a worker thread (SQLite stays on the main thread).
    Per-item isolation is preserved so one bad board/listing never aborts the rest."""
    if source in detail_sources:
        # No board-list endpoint (or a per-job feed route like smartrecruiters/
        # workday): fetch each surfaced id directly — external_id is exactly what we
        # fetched, so no keep-filter; _detail_fetch isolates per id.
        return _detail_fetch(detail_fetch_fn, source, slug, missing, name)
    # Board source: list the whole board, keep only the feed-surfaced ids. A raise
    # (None) is a real failure — return the surfaced ids as failed so run_feed
    # counts them, rather than silently dropping the feed-surfaced postings.
    postings = _safe_call(fetch_fn, source, slug, name)
    if postings is None:
        return [], [(m, "list_fetch_failed") for m in missing]
    surfaced = [p for p in postings if p.get("external_id") in missing]
    # The same validator as run_fetch's board path and the detail path: a surfaced
    # posting the board returned without a body is not stored, and is counted.
    return ([p for p in surfaced if _valid_posting(p)],
            [(p["external_id"], "empty_description") for p in surfaced
             if not _valid_posting(p)])


def _feed_posting_view(listing: dict) -> dict:
    """A feed listing in the shape `prefilter_postings` reads.

    The translation is load-bearing, not cosmetic, and it fails SILENTLY in both
    directions if skipped: the feed publishes `title` where the filter reads
    `job_title` (so a non-empty title_filter would match nothing and the feed would
    ingest ZERO rows), and it publishes `date_posted` as a Unix epoch int where
    `_too_old` parses an ISO date (so max_age_days would quietly never fire — and
    stale listings are the larger half of what the filters catch here).

    `to_iso_date` alone decides what is a date, as for the boards. Anything else is None,
    which `_too_old` keeps.
    """
    return {"job_title": listing.get("title") or "",
            "posted_at": to_iso_date(listing.get("date_posted"))}


def run_feed(conn, *, now, feed_fn, keep_categories, feed_name="simplify",
             prefilter_fn=_prefilter.prefilter, resolve_fn=_resolve.resolve_url,
             classify_fn=_resolve.classify_reason, fetch_fn=None,
             detail_fetch_fn=None, detail_sources=DETAIL_SOURCES,
             resolve_embedded_fn=None, max_workers: int = 12,
             title_filter=None, title_exclude=None, max_age_days: int = 0,
             candidate=None, profile_version: int | None = None,
             counts: dict | None = None) -> int:
    """Ingest a discovery feed: prefilter cheaply, resolve each apply URL back to
    its board, then REUSE the board adapters to fetch the JD — keeping ONLY the
    feed-surfaced postings. Returns rows inserted.

    A feed is a transport, not a source: resolved postings carry the underlying
    board's (source, external_id), so they dedup against the watchlist and across
    feeds. A listing we can't resolve or fetch is counted by reason
    (`unresolved_by_reason`), never silently dropped, and tried again on every pass that
    lists it: nothing else remembers it. Mirrors run_fetch's resilience:
    one bad board never aborts the batch. A feed download that raises ingests nothing
    and records its category (`observation_error_category`, the closed set a failed
    board records) as `download_failed`
    in `counts`; the pass goes on.

    `title_filter`/`title_exclude`/`max_age_days` are the operator's coarse filters,
    the same ones `run_fetch` applies and through the same `prefilter_postings`, so
    the rule cannot drift apart between the two paths. They run before the resolve,
    the earliest point that saves anything. The feed's own `prefilter_fn` gate is a
    different thing and still runs first: it covers active/category,
    which the board path has no equivalent for.

    `candidate` drives the same fetch-time requirements gate as `run_fetch`
    (`_gate_discard`), so a feed miss is stored exactly like a watchlist miss.

    The age gate runs TWICE, on two different dates, and both are needed. Before the
    resolve it judges the FEED's `date_posted` — a proxy, but the only date available
    while the fetch is still avoidable, so that is where the cost is saved. Before the
    upsert it re-judges the `posted_at` the board itself returned, which is the date
    actually stored. Without the second pass a feed row could sit in the DB dated older
    than `max_age_days` whenever the two dates disagreed (evergreen greenhouse reqs
    Simplify re-lists as fresh); with it, both paths make the same guarantee.

    `counts`, when given, is filled with the pass-record tallies. The buckets do not
    overlap: listings = prefilter_dropped + dropped_title + dropped_age + no_url +
    sum(unresolved_by_reason) + duplicate + already_stored + not_on_board + resolved,
    where `resolved` counts postings actually fetched from their board (a list or
    detail failure is under unresolved_by_reason instead), and resolved =
    dropped_age_board + inserted (+ any the upsert finds already stored). `cut`
    counts the fetched postings the requirements gate cut (a subset of resolved).
    """
    tally = counts if counts is not None else {}
    tally.update({"listings": 0, "prefilter_dropped": 0, "dropped_title": 0,
                  "dropped_age": 0, "no_url": 0, "unresolved_by_reason": {},
                  "duplicate": 0, "already_stored": 0, "not_on_board": 0,
                  "resolved": 0, "dropped_age_board": 0, "cut": 0, "inserted": 0})
    unresolved = tally["unresolved_by_reason"]
    # The feed is I/O-bound: hundreds of board/listing fetches dominate the runtime.
    # So network work is run CONCURRENTLY (ThreadPoolExecutor) while every DB call
    # stays on this thread — SQLite connections are not safe across threads. Pattern
    # throughout: read (serial) -> fetch (parallel) -> write (serial).

    # 1. cheap metadata gate + resolve. resolve_url is pure; embedded greenhouse
    #    needs an I/O page-fetch, so those are collected and resolved concurrently.
    wanted: dict[tuple[str, str], dict[str, str]] = {}  # board -> id -> company name
    pending_embedded: list[tuple[str, dict]] = []  # (url, listing)

    def _stash(r, listing):
        source, slug, external_id = r
        group = wanted.setdefault((source, slug), {})
        tally["duplicate"] += external_id in group
        group.setdefault(external_id, listing.get("company_name") or "")

    def _count(reason):
        unresolved[reason] = unresolved.get(reason, 0) + 1

    try:
        listings = list(feed_fn())
    except Exception as exc:  # noqa: BLE001 — a dead feed must not cost the pass
        # Recorded on the pass record under the closed board categories; the next pass
        # downloads it again. The rest of the pass (boards, expiry, requirements) goes on.
        tally["download_failed"] = observation_error_category(exc)
        print(f"[feed] {feed_name}: download failed ({tally['download_failed']}): {exc}")
        return 0
    gated = list(prefilter_fn(listings, keep_categories))
    tally["listings"] = len(listings)
    tally["prefilter_dropped"] = len(listings) - len(gated)
    for x in gated:
        # Same one-listing call shape as run_fetch's `_keep` stub gate. Dropping here
        # rather than at the ingest tail is the whole point: past this line the listing
        # costs a resolve, a board detail fetch and a requirements call. Be exact about the
        # recurrence, because it is easy to overstate — a listing that INGESTS pays
        # those once (`existing_external_ids` prunes it afterwards and the requirements stage checks
        # a posting once), so the win there is one-time and large. What recurs every pass
        # is the resolve for anything that never lands: an unresolvable URL, a board
        # that stops serving the id. A drop here is not counted as unresolved: the
        # operator's own config refused it.
        view = [_feed_posting_view(x)]
        if not prefilter_postings(view, title_filter=title_filter,
                                  title_exclude=title_exclude, now=now):
            tally["dropped_title"] += 1
            continue
        if not prefilter_postings(view, max_age_days=max_age_days, now=now):
            tally["dropped_age"] += 1
            continue
        url = x.get("url")
        if not url:
            tally["no_url"] += 1
            continue
        r = resolve_fn(url)
        if r is not None:
            _stash(r, x)
            continue
        reason = classify_fn(url)
        # Embedded greenhouse: the board token isn't in the URL but may be in the
        # company page's HTML — an injected I/O resolver (real only in run.py) can
        # recover it. Defer to the concurrent pass below; else count it.
        if reason == "embedded_greenhouse" and resolve_embedded_fn is not None:
            pending_embedded.append((url, x))
        else:
            _count(reason)

    # 1b. resolve embedded-greenhouse pages concurrently (each is one slow fetch).
    if pending_embedded:
        with ThreadPoolExecutor(max_workers=max_workers) as ex:
            resolved = list(ex.map(
                lambda t: _safe_call(resolve_embedded_fn, t[0]), pending_embedded))
        for (_url, x), r in zip(pending_embedded, resolved):
            if r is not None:
                _stash(r, x)
            else:
                _count("embedded_greenhouse")

    # 2. per group: prune already-ingested ids (DB, serial), fetch the boards
    #    (network, CONCURRENT — the bulk of the runtime), then write (DB, serial).
    work: list[tuple] = []  # (source, slug, name, missing)
    for (source, slug), names in wanted.items():
        ids = set(names)
        # existing_external_ids prunes groups already fully ingested. It is a no-op
        # for workday (the feed surfaces the job's externalPath, the DB stores the
        # GUID — different id spaces — so it never matches and re-fetches each run;
        # but that's now ONE cheap per-job CXS call, not the whole board, and upsert
        # dedups the row).
        missing = ids - db.existing_external_ids(conn, source, ids)
        tally["already_stored"] += len(ids) - len(missing)
        if missing:
            name = next(iter(names.values())) or slug
            work.append((source, slug, name, missing))

    with ThreadPoolExecutor(max_workers=max_workers) as ex:
        fetched = list(ex.map(
            lambda w: _fetch_group(w[0], w[1], w[2], w[3],
                                   detail_fetch_fn=detail_fetch_fn, fetch_fn=fetch_fn,
                                   detail_sources=detail_sources),
            work))

    for (source, slug, name, missing), (keep, failed) in zip(work, fetched):
        tally["resolved"] += len(keep)
        # A board list that answered but no longer carries a surfaced id is its own count.
        tally["not_on_board"] += max(0, len(missing) - len(keep) - len(failed))
        for _ext, reason in failed:
            _count(reason)
        # A detail source that resolved ids but kept NONE = the scraper likely broke
        # (a genuinely-empty board never reaches here — missing is non-empty).
        # The warning names WHICH failure, because the two have opposite meanings and
        # this line repeats every pass: dead reqs are normal (the feed surfaces an
        # externalPath the board no longer serves), unparseable bodies are not. Without
        # the split, "may be broken" six times a day is the signal that gets tuned out.
        if source in detail_sources and not keep:
            unparseable = sum(1 for _, r in failed if r == "empty_description")
            diagnosis = (f"{unparseable} unparseable — scraper may be broken"
                         if unparseable else f"{len(failed)} dead req(s), none unparseable")
            print(f"[feed] {source}: detail-fetch collapse — "
                  f"0/{len(missing)} resolved ({diagnosis})")
        for p in keep:
            p["company_slug"] = slug
        # Re-run the age gate over the date the BOARD returned, which is the one
        # about to be stored — the gate above judged the feed's proxy date. Same
        # guarantee run_fetch makes. Age only: the title filters already passed on
        # the feed's title, and the collapse check above must see the unfiltered
        # keep (an all-stale board is not a broken scraper).
        fresh = prefilter_postings(keep, max_age_days=max_age_days, now=now)
        tally["dropped_age_board"] += len(keep) - len(fresh)
        tally["cut"] += sum(_gate_discard(p, candidate, profile_version) for p in fresh)
        tally["inserted"] += db.upsert_postings(conn, fresh, now=now, same=same_posting)
    return tally["inserted"]


# --- expire ---------------------------------------------------------------

# Per-pass re-check budget — one detail fetch each, so this is the only knob that
# bounds the extra network the closures re-check costs. Fixed cap, no config
# key; raise it here if a backlog ever needs draining faster.
EXPIRE_BATCH = 50
# How many walls a pass meets before they cost the batch, and before no more known walled
# hosts are asked. Hosts whose wall came down are found at this rate per pass.
WALL_ASKS = 10
# How many boards of one host meet the wall, with nothing answered, before the whole host
# is taken as walled. Some sources serve every company from one host.
HOST_WALLS = 3


def _gone(exc) -> bool:
    """True ONLY for an unambiguous 'this listing no longer exists' HTTP status.
    Duck-typed off the exception's response so this module stays import-pure (no
    requests here). Everything else — timeout, 403 bot wall, 5xx, a parse error —
    is transient and must never expire a live posting."""
    return getattr(getattr(exc, "response", None), "status_code", None) in (404, 410)


# How long after it closed a posting still keeps a board off the watchlist asked, so that it
# can reopen.
REOPEN_DAYS = 14


def run_off_watchlist(conn, *, now, fetch_fn, fetched=(), sources=ABSENCE_CLOSURE_SOURCES,
                      max_workers: int = 12, counts: dict | None = None) -> int:
    """List each board of `sources` that is not on the watchlist and has a kept or
    in-progress posting, once, and apply the rule of a watchlist board to its stored ones: a posting
    missing from ABSENT_LISTS_TO_CLOSE lists in a row closes. Nothing the board lists is
    stored: it was never asked for. Returns rows closed. A board whose postings all closed is
    listed until REOPEN_DAYS after the last of them closed, and a listed one reopens.
    `fetched` are the boards run_fetch took this pass: one that left the watchlist since then
    is not listed again, or it would count two absences in one pass.

    Only `ABSENCE_CLOSURE_SOURCES`, whose list is one call that is whole or raises. A
    failed list counts nothing, whatever the error, a 404 of the whole board included; an
    empty one neither. The calls run in a thread pool like the feed's, and every database call stays on
    this thread. `counts`, when given, gets `boards_listed`, `boards_failed` and
    `closed_by_absence`."""
    since = (datetime.fromisoformat(now) - timedelta(days=REOPEN_DAYS)).date().isoformat()
    taken = {(c["source"], c["slug"]) for c in fetched}
    boards = [b for b in db.boards_off_the_watchlist(conn, sorted(sources), closed_since=since)
              if (b["source"], b["slug"]) not in taken]

    def listing(board):
        try:
            return fetch_fn(board["source"], board["slug"], board["name"]), None
        except Exception as exc:  # noqa: BLE001 — one bad board must not abort the rest
            return None, exc

    closed = failed = 0
    with ThreadPoolExecutor(max_workers=max_workers) as ex:
        for board, (postings, exc) in zip(boards, ex.map(listing, boards)):
            if exc is not None:
                failed += 1
                print(f"[closures] {board['source']}/{board['slug']}: list failed "
                      f"({observation_error_category(exc)})")
                continue
            closed += db.record_board_listing(
                conn, board["source"], board["slug"],
                [p.get("external_id") for p in postings], now=now, count_absence=True,
                same=lambda row, _b=board: same_posting(row, _b["slug"], _b["name"]))
    if boards:
        print(f"[closures] {len(boards)} board(s) off the watchlist: {failed} failed, "
              f"{closed} posting(s) closed")
    if counts is not None:
        counts.update({"boards_listed": len(boards) - failed, "boards_failed": failed,
                       "closed_by_absence": closed})
    return closed


def run_expire(conn, *, now, detail_fetch_fn, detail_sources=DETAIL_SOURCES,
               limit=EXPIRE_BATCH, recheck_id_fn=recheck_id, lists: BoardLists | None = None,
               counts: dict | None = None) -> int:
    """Re-fetch the least-recently-checked live postings, the kept ones before those in
    progress, and mark the dead ones source_state='closed', so a closed req stops sitting
    in the remaining set as a dead link. A cut posting is never asked about. Returns rows closed.

    A posting that a watchlist board listed this pass (`lists`) is not asked about either. Nor is
    one of a company with a watchlist board that was not read this pass, unless the posting's own
    board was: the company may have moved there. A board that is never read holds them for good.

    Per-LISTING sources only: they already have a per-job endpoint, so the check is
    one honest request with a real status. Board sources would need an invented one.
    A bot wall is a fact about a site, not the posting. The board whose posting met it is
    asked nothing more this pass. Its whole host (`detail_host`) is taken as walled when the
    pacer remembers the wall, or when HOST_WALLS of its boards met it and nothing on it
    answered: one company that is always challenged does not stop the others it shares a
    host with. The postings passed over keep their place in the queue and are marked
    `bot_wall`; the one that was asked rotates like any other, so a single posting that is
    always challenged does not stand for its board twice.
    A host whose open postings are all marked is known to be walled. It is asked through one
    posting, of the board asked longest ago, and one more wall confirms it. Those turns come
    first, the host asked longest ago ahead, while walls are within WALL_ASKS; a host without
    a turn waits for a later pass.
    The first WALL_ASKS walls met come on top of `limit`, so the batch goes to boards that
    answer; any more count toward it. A call therefore sends at most `limit` + WALL_ASKS
    checks, however many hosts are walled. A wall the pacer remembers sends and costs nothing.
    `recheck_id_fn(row)` gives the key fetch_one takes (workday: the job path, not the
    stored GUID); a row with none is skipped, recorded inconclusive.
    Err toward alive — only a 404/410 closes a row (`_gone`). Any other error is
    recorded inconclusive, and so is an adapter's None; a served posting is `found`.
    Every outcome rotates the row to the back of the queue, so a row that always
    errors cannot pin the head of it; wrongly expiring a live match costs
    the operator a job while a missed dead link costs one stale row.
    `counts`, when given, gets the pass-record tallies: checked, closed, inconclusive,
    `walled`, the postings passed over, and `company_unread`, those held for a board not read.
    """
    queue = db.get_recheck_candidates(conn, sorted(detail_sources))
    held = 0
    if lists is not None:
        queue = [row for row in queue if not lists.names(row)]
        due = [row for row in queue if not lists.company_unread(row)]
        held, queue = len(queue) - len(due), due
    hosts: dict[str, list[dict]] = {}
    last_asked: dict[tuple, str] = {}        # board -> its latest check
    for row in queue:
        row["board"] = (row["source"], row["company_slug"] or "")
        row["host"] = detail_host(*row["board"])
        hosts.setdefault(row["host"], []).append(row)
        last_asked[row["board"]] = max(last_asked.get(row["board"], ""),
                                       row["source_last_check_attempted_at"] or "")
    known = {host: rows for host, rows in hosts.items()
             if all(r["source_last_check_error_category"] == "bot_wall" for r in rows)}
    turns = [min(rows, key=lambda r: last_asked[r["board"]]) for rows in sorted(
        known.values(), key=lambda rows: max(last_asked[r["board"]] for r in rows))]
    waiting = set(known)                     # known to be walled, and not asked yet this pass
    walled: set = set()                      # the boards, and the hosts, taken as walled
    met: dict[str, int] = {}                 # host -> its boards that met the wall
    answered: set[str] = set()               # hosts
    asked: set[int] = set()
    expired = skipped = found = met_wall = 0
    left = limit
    for n, row in enumerate([*turns, *queue]):
        host, board = row["host"], row["board"]
        if left <= 0:
            break
        if row["id"] in asked or board in walled or host in walled:
            continue
        if n < len(turns) and met_wall < WALL_ASKS:
            waiting.remove(host)
        elif host in waiting:
            continue
        left -= 1
        asked.add(row["id"])
        key = recheck_id_fn(row)
        if not key:
            db.record_check_inconclusive(conn, row["id"], now=now, category="no_recheck_key")
            skipped += 1
            continue
        try:
            posting = detail_fetch_fn(row["source"], row["company_slug"] or "", key,
                                      row["company_name"])
        except Exception as exc:  # noqa: BLE001 — one bad check never aborts the pass
            if _gone(exc):
                db.mark_source_closed(conn, row["id"], now=now)
                answered.add(host)
                expired += 1
                continue
            if observation_error_category(exc) == "bot_wall":
                remembered = isinstance(exc, BotWall) and exc.remembered
                met[host] = met.get(host, 0) + 1
                walled.add(board)
                if remembered or host not in answered and (
                        host in known or met[host] >= HOST_WALLS):
                    walled.add(host)
                if remembered:               # nothing was sent
                    asked.remove(row["id"])
                    left += 1
                    continue
                met_wall += 1
                left += met_wall <= WALL_ASKS
            else:
                answered.add(host)
            db.record_check_inconclusive(conn, row["id"], now=now,
                                         category=observation_error_category(exc))
            continue
        answered.add(host)
        if posting is None:
            # The adapter declined (no usable payload): alive by default, but the
            # check proved nothing, so it must not read as a found posting.
            db.record_check_inconclusive(conn, row["id"], now=now,
                                         category="incomplete_content")
        else:
            db.record_check_found(conn, row["id"], now=now)
            found += 1
    if skipped:
        print(f"[expire] skipped {skipped} row(s) with no recheck key")
    behind = [r["id"] for r in queue if r["id"] not in asked and (
        r["host"] in waiting or r["host"] in walled or r["board"] in walled)]
    db.mark_walled(conn, behind)
    if behind:
        print(f"[expire] {len(behind)} posting(s) behind a bot wall passed over, still in the queue")
    pass_boundary(started=False)   # the pass's last stage that asks a board
    if counts is not None:
        counts.update({"checked": len(asked), "closed": expired,
                       "inconclusive": len(asked) - expired - found, "walled": len(behind),
                       "company_unread": held})
    return expired


# --- requirements ---------------------------------------------------------------


# Consecutive failed calls that stop a stage for the rest of the pass. A dead provider
# fails in a run; one bad posting fails alone among successes. See docs/PRINCIPLES.md
# "the four kinds of uncertainty" (circuit break).
_BREAKER_LIMIT = 5


class _Breaker:
    """The one rule both stages stop on: `_BREAKER_LIMIT` consecutive failed calls, in the
    order the calls completed, whatever succeeded before them. One per stage and pass; once
    tripped it stays tripped, also when a call already under way then succeeds.

    A failure that points at the posting's own request names the posting. `own_failures`
    lists those a later success proved to be the posting's: the run that tripped the breaker,
    and a run no success ended, may be the provider's failure and are never listed.
    """

    def __init__(self) -> None:
        self.tripped = False
        self.own_failures: list[int] = []
        self._run: list[int | None] = []   # failures since the last success

    def failure(self, posting_id: int | None = None) -> None:
        self._run.append(posting_id)
        if len(self._run) >= _BREAKER_LIMIT:
            self.tripped = True

    def success(self) -> None:
        if not self.tripped:
            self.own_failures += [pid for pid in self._run if pid is not None]
            self._run = []


# Counted failures of a posting's own check after which the requirements stage gives up on it
# (#471): no model checks its requirements, the deterministic gates do, and it goes to triage.
REQUIREMENTS_ATTEMPTS = 3


# Names the prompt and the checks a stored result came from. Provenance only: nothing compares it,
# so a new value re-checks nothing. v2: the minimum salary, and the answer's `requirements` key (#491).
REQUIREMENTS_EVALUATOR_VERSION = "requirements-v4"


def run_triage(conn, *, now: str, triage_fn, model: str, limit: int | None, max_usd,
            candidate: dict | None,
            clock: Callable[[], str] | None = None,
            profile_version: int | None = None) -> dict:
    """Triage each pending, checked, not-disqualified posting once; a completed keep or cut
    is its final verdict and records `profile_version`. `candidate` is the one this pass's
    requirements stage checked against: a posting whose result is for another is not taken
    (its recheck was deferred or failed) and waits.

    Sequential, no retries within a pass. Stops at `limit` postings (None = no cap) or once
    settled spend reaches `max_usd` (a Decimal). An unknown charge stops the stage outright:
    spend that cannot be counted must not keep spending. `_BREAKER_LIMIT` consecutive
    failures stop it too, whatever succeeded earlier: the backend died mid-stage.

    A failure is kept for good (`given_up`, the posting kept with the reason) when it is
    deterministic (`request_too_large`: the same posting is always too large), or on the
    third pass its request fails (`provider_error`, `invalid_response`) and a later verdict
    in the same pass ends its run of failures. Every failure is stored and retried next
    pass. No attempt is counted for the provider's fault (`provider_unavailable`), for a
    run no later verdict ends (the tail of the queue, a pass with no verdict, the run that
    tripped the breaker), for `unknown_charge` (the charge, not
    the posting, is what failed) or for a posting the caps never reached.
    """
    if limit is not None and limit <= 0:
        raise ValueError("triage limit must be positive")
    rows = db.get_triage_candidates(conn, requirements.candidate_hash(candidate))
    tally = {"attempted": 0, "kept": 0, "cut": 0, "errors": 0, "given_up": 0, "deferred": 0,
             "spent_usd": Decimal(0), "stopped": None, "errors_by_category": {}}
    breaker = _Breaker()
    for row in rows:
        if breaker.tripped:
            tally["stopped"] = "breaker"
        elif limit is not None and tally["attempted"] >= limit:
            tally["stopped"] = "limit"
        elif tally["spent_usd"] >= max_usd:
            tally["stopped"] = "max_usd"
        if tally["stopped"]:
            tally["deferred"] = len(rows) - tally["attempted"]
            break
        tally["attempted"] += 1
        saved_at = clock() if clock is not None else now
        try:
            out = triage_fn(dict(row))
        except TriageError as exc:
            tally["spent_usd"] += exc.cost
            tally["errors"] += 1
            by = tally["errors_by_category"]
            by[exc.category] = by.get(exc.category, 0) + 1
            deterministic = exc.category == "request_too_large"
            db.save_triage(conn, int(row["id"]), state="given_up" if deterministic else "provider_error",
                        verdict=None, reasons=[TRIAGE_GIVEN_UP] if deterministic else None,
                        result=None, error_category=exc.category,
                        model=model, cost_usd=str(exc.cost), now=saved_at,
                        profile_version=profile_version)
            if deterministic:
                tally["given_up"] += 1
            elif exc.category == "unknown_charge":
                tally["stopped"] = "unknown_charge"
                tally["deferred"] = len(rows) - tally["attempted"]
                break
            else:
                breaker.failure(None if exc.category == "provider_unavailable" else int(row["id"]))
            continue
        breaker.success()
        tally["spent_usd"] += Decimal(out["cost_usd"])
        tally["kept" if out["verdict"] == "kept" else "cut"] += 1
        db.save_triage(conn, int(row["id"]), state="complete", verdict=out["verdict"],
                    reasons=out["reasons"], result=out["result"], error_category=None,
                    model=model, cost_usd=out["cost_usd"], now=saved_at,
                    profile_version=profile_version)
    if breaker.own_failures:
        tally["given_up"] += db.count_triage_failures(
            conn, breaker.own_failures, max_attempts=TRIAGE_ATTEMPTS, reasons=[TRIAGE_GIVEN_UP],
            now=clock() if clock is not None else now)
    tally["waiting"] = db.count_waiting(conn)
    print(f"[triage] {tally['attempted']} attempted: {tally['kept']} kept, {tally['cut']} cut, "
          f"{tally['errors']} error(s), {tally['given_up']} given up (kept), "
          f"{tally['deferred']} deferred, {tally['waiting']} waiting, USD {tally['spent_usd']}"
          + (f", stopped: {tally['stopped']}" if tally["stopped"] else ""))
    return tally


def preview_gate(conn, *, now: str, candidate) -> dict:
    """For a pass before the profile is confirmed (#227): what the free deterministic gate
    would cut among the postings in progress not yet checked under it. A dry run: nothing
    is written. It is the gate's only use before confirmation (#446): run_fetch and run_feed
    get no candidate until then, so newly fetched misses are among these postings. The
    first confirmed pass applies the gate for real (run_requirements)."""
    tally = {"checked": 0, "would_cut": 0, "would_cut_by_reason": {}}
    if not candidate:
        return tally
    for row in db.get_requirements_candidates(conn, requirements.candidate_hash(candidate)):
        tally["checked"] += 1
        verdict = requirements.deterministic_gate(row, candidate)
        if verdict["disqualified"]:
            tally["would_cut"] += 1
            _count_failed_checks(tally["would_cut_by_reason"], verdict)
    return tally


def run_requirements(conn, *, now: str, requirements_fn, extract, candidate=None, backend: str,
               model: str | None, effort: str | None, limit: int | None = 40,
               requirements_workers: int = 1, clock: Callable[[], str] | None = None,
               profile_version: int | None = None) -> dict:
    """Check each posting in progress once, and again while it waits for triage if
    `candidate` changed since (#470).

    Those rechecks run first. Then postings whose last check failed, oldest attempt first,
    take turns with the fresh ones, newest first (db.get_requirements_candidates); no other
    completed result is re-run. Each completed
    result stores the hash of `candidate` and records `profile_version`; a disqualification
    is the final verdict `cut`, and a pass leaves the posting in progress for triage. ``limit`` reserves
    only actual extraction-provider calls; deterministic-only checks continue after the
    cap. ``None`` explicitly removes that cap while retaining the breaker. DB reads/writes
    stay on this thread while provider work may overlap; results are saved as calls complete.

    A failed provider call is stored under the category `evaluate_requirements` gives it
    (`provider_error` when it names no cause); the stage's own failure, on any path, is
    `requirements_error`. A failed recheck keeps the result it rechecks. Every provider call
    that ends without a result is a failure to the breaker. Once it trips, no posting that
    needs a call gets one: they are counted `uncalled` and stay as they were, with no attempt
    stored. `stopped` in the tally names what first held a posting back, `limit` or `breaker`.

    A failure in `OWN_FAILURE_CATEGORIES` waits (`failure_pending`) and counts one attempt at
    the stage's next answer, in this pass or a later one, unless an outage failure or a
    breaker trip comes first: then it may be the provider's, and counts nothing. The stage's
    own failure on a posting that needs no call involves no provider and counts at once. At
    `REQUIREMENTS_ATTEMPTS` under one candidate the stage gives up on the posting: its result
    is the deterministic gates' alone, marked `given_up`, and it goes to triage (`given_up` in
    the tally); it gets no call after that in the pass.
    """
    if limit is not None and limit <= 0:
        raise ValueError("requirements-stage provider-call limit must be positive")
    if requirements_fn is None:
        raise ValueError("run_requirements requires an injected requirements_fn")
    candidate_hash = requirements.candidate_hash(candidate)
    db.settle_undone_rechecks(conn, candidate_hash)
    rows = db.get_requirements_candidates(conn, candidate_hash)
    by_id = {int(row["id"]): row for row in rows}
    gave_up: set[int] = set()
    cached = conn.execute(
        "SELECT COUNT(*) FROM requirements_verdicts s JOIN job_postings p "
        "ON p.id=s.job_posting_id WHERE p.application_id IS NULL AND s.state='complete'"
    ).fetchone()[0]
    tally = {"attempted": 0, "passed": 0, "cut": 0, "unknown": 0,
             "errors": 0, "given_up": 0, "uncalled": 0, "stopped": None,
             "cut_by_reason": {}, "errors_by_category": {}}
    breaker = _Breaker()
    workers = max(1, int(requirements_workers))

    def own_failure(exc):
        print(f"[requirements] the stage's own code failed: {type(exc).__name__}")
        return None, "requirements_error"

    def check(posting):
        """(result, None), or (None, the error category). Exception text can hold job text,
        so only the type is printed."""
        try:
            result = requirements_fn(posting)
        except Exception as exc:  # noqa: BLE001 — isolate one row
            return own_failure(exc)
        if not isinstance(result, dict):
            return None, "requirements_error"
        if result.get("provider_error"):
            return None, result.get("provider_error_category") or "provider_error"
        return result, None

    def persist(row, result, category):
        if category is not None:
            tally["errors"] += 1
            by = tally["errors_by_category"]
            by[category] = by.get(category, 0) + 1
        elif result.get("disqualified"):
            tally["cut"] += 1
            _count_failed_checks(tally["cut_by_reason"], result)
        else:
            checks = (result.get("requirements") or {}).values()
            has_verdict = any(isinstance(c, dict) and "pass" in c for c in checks)
            tally["passed" if has_verdict else "unknown"] += 1
        db.save_requirements(
            conn, int(row["id"]), state="complete" if category is None else "provider_error",
            result={**result, "candidate_hash": candidate_hash} if category is None else None,
            error_category=category, backend=backend, model=model, effort=effort,
            evaluator_version=REQUIREMENTS_EVALUATOR_VERSION,
            now=clock() if clock is not None else now, profile_version=profile_version,
        )

    def give_up(posting_ids):
        for posting_id in posting_ids:
            posting = by_id.get(posting_id)
            if posting is None:     # out of the queue (an overridden recheck): on its next turn
                continue
            # Uncertainty keeps: the phrase floor, which a model's labels overrule, does not run.
            # Gates that raise on the posting leave no entry; the posting is still not cut.
            try:
                result = requirements.deterministic_gate(posting, candidate)
            except Exception:  # noqa: BLE001
                result = {"requirements": {}, "disqualified": False, "disqualification_reason": ""}
            if db.save_requirements(
                    conn, posting_id, state="complete",
                    result={**result, "given_up": True, "candidate_hash": candidate_hash},
                    error_category=None, backend="deterministic", model=None, effort=None,
                    evaluator_version=REQUIREMENTS_EVALUATOR_VERSION,
                    now=clock() if clock is not None else now, profile_version=profile_version):
                tally["given_up"] += 1
                gave_up.add(posting_id)

    answered = False

    def failed_without_a_call(row, category):
        """No provider was involved: the stage's own failure is the posting's, counted now."""
        persist(row, None, category)
        if category in OWN_FAILURE_CATEGORIES:
            db.mark_requirements_failure(conn, int(row["id"]), candidate_hash)
            give_up(db.count_requirements_failures(
                conn, max_attempts=REQUIREMENTS_ATTEMPTS, candidate_hash=candidate_hash,
                posting_ids=[int(row["id"])]))

    with ThreadPoolExecutor(max_workers=workers) as executor:
        completed: SimpleQueue = SimpleQueue()   # (row, future), in completion order
        in_flight = 0
        cursor = 0
        while cursor < len(rows) or in_flight:
            while cursor < len(rows) and in_flight < workers:
                row = rows[cursor]
                cursor += 1
                if int(row["id"]) in gave_up:
                    continue
                try:
                    needs_provider = requirements.requirements_need_provider(
                        row, extract=extract, candidate=candidate)
                except Exception as exc:  # noqa: BLE001 — fail this item visibly
                    failed_without_a_call(row, own_failure(exc)[1])
                    continue
                if not needs_provider:
                    result, category = check(row)
                    if category is None:
                        persist(row, result, None)
                    else:
                        failed_without_a_call(row, category)
                    continue
                held = ("breaker" if breaker.tripped else
                        "limit" if limit is not None and tally["attempted"] >= limit else None)
                if held:
                    tally["stopped"] = tally["stopped"] or held
                    tally["uncalled"] += 1
                    continue
                tally["attempted"] += 1
                in_flight += 1
                executor.submit(check, row).add_done_callback(
                    lambda future, row=row: completed.put((row, future)))

            if in_flight:
                row, future = completed.get()
                in_flight -= 1
                result, category = future.result()
                if category is not None and int(row["id"]) in gave_up:
                    continue        # given up while its call ran: that stands
                tripped = breaker.tripped
                if category is None:
                    breaker.success()
                else:
                    breaker.failure()
                persist(row, result, category)
                if tripped:
                    continue        # a call under way when the breaker tripped proves nothing
                if category is None:
                    answered = True
                    give_up(db.count_requirements_failures(conn, max_attempts=REQUIREMENTS_ATTEMPTS,
                                                           candidate_hash=candidate_hash))
                elif breaker.tripped or category not in OWN_FAILURE_CATEGORIES:
                    db.void_requirements_failures(conn)
                else:
                    db.mark_requirements_failure(conn, int(row["id"]), candidate_hash)

    if tally["attempted"]:
        if not answered:    # every call failed: an outage, as far as the stage can tell
            db.void_requirements_failures(conn)
        db.pass_requirements_lead(conn, now=now)
    remaining = len(db.get_requirements_candidates(conn, candidate_hash))
    print(f"[requirements] {tally['attempted']} provider call(s), {cached} cached, "
          f"{tally['passed']} pass, {tally['cut']} cut, "
          f"{tally['unknown']} unknown, {tally['errors']} error(s), "
          f"{tally['given_up']} given up (no model check), "
          f"{tally['uncalled']} provider call(s) deferred, {remaining} still eligible"
          + (f", stopped: {tally['stopped']}" if tally["stopped"] else ""))
    return tally


