"""SQLite access for the worker.

Prisma OWNS the schema — this module never issues DDL. It only opens a
connection with the right pragmas for safe co-writing with the Next.js app
(WAL + busy_timeout), and reads and writes the rows a pass needs: `job_postings`
(the bulk of it), `requirements_verdicts`, `triage_verdicts`, `candidate_profile`,
`watched_companies`, `feed_unresolved`, `worker_runs`, and `app_settings`.

All mutators take an explicit `now` (ISO-8601 string) so timestamps match the
String columns Prisma uses and so callers/tests stay deterministic.
"""
from __future__ import annotations

import json
import sqlite3

from .config import RECIPE_SOURCES
from .requirements.errors import PROVIDER_ERROR_CATEGORIES
from .source_lifecycle import assessment_input_hash

def connect(path: str, *, timeout: float = 5.0) -> sqlite3.Connection:
    """Open a connection configured for cross-process co-writing.

    WAL lets the Next.js reader and this writer proceed concurrently;
    busy_timeout makes brief lock contention block-and-retry instead of
    raising `database is locked`.
    """
    conn = sqlite3.connect(path, timeout=timeout)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=5000")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


# --- ingest ---------------------------------------------------------------

_INSERT = """
INSERT INTO job_postings
    (source, external_id, company_slug, company_name, job_title, location, job_url,
     description, posted_at, created_at,
     source_state, source_last_seen_at, source_content_hash)
VALUES
    (:source, :external_id, :company_slug, :company_name, :job_title, :location, :job_url,
     :description, :posted_at, :created_at,
     'available', :created_at, :source_content_hash)
ON CONFLICT(source, external_id) DO NOTHING
"""


# The backend recorded on a requirements result no provider produced: the fetch-time
# deterministic gate (location, internship, contract title).
DETERMINISTIC_BACKEND = "deterministic"


def upsert_postings(conn: sqlite3.Connection, postings, *, now: str) -> int:
    """Insert new postings (verdict `in_progress`), ignoring any whose (source, external_id)
    already exists. Returns the number of rows actually inserted. Existing content and
    verdict stay untouched; a repeated exact identity advances only its positive
    source-seen timestamp/state.

    A posting carrying `requirements` (`{"result", "evaluator_version",
    "profile_version"}`) is a fetch-time deterministic discard: on insert it also gets
    that completed requirements result (requirements_verdicts, backend `deterministic`) and
    the final verdict `cut`, the same shape a rule cut at the requirements stage has.
    """
    inserted = 0
    for p in postings:
        cur = conn.execute(
            _INSERT,
            {
                "source": p["source"],
                "external_id": p["external_id"],
                "company_slug": p.get("company_slug"),
                "company_name": p["company_name"],
                "job_title": p["job_title"],
                "location": p.get("location"),
                "job_url": p["job_url"],
                "description": p["description"],
                # posted_at is date-only; fall back to the scrape day so it's never null.
                "posted_at": (p.get("posted_at") or now)[:10],
                "created_at": now,
                "source_content_hash": assessment_input_hash(p),
            },
        )
        inserted += cur.rowcount
        if cur.rowcount and p.get("requirements"):
            req = p["requirements"]
            _insert_requirements(conn, cur.lastrowid, req["result"], now=now,
                                 evaluator_version=req["evaluator_version"],
                                 profile_version=req.get("profile_version"))
            conn.execute("UPDATE job_postings SET verdict='cut',verdict_at=? WHERE id=?",
                         (now, cur.lastrowid))
        if cur.rowcount == 0:
            # A repeated exact identity is a positive source observation; its stored
            # content is never replaced.
            conn.execute(
                "UPDATE job_postings SET source_state='available',source_last_seen_at=?,"
                "source_absent_count=CASE WHEN company_slug IS ? THEN 0 "
                "ELSE source_absent_count END WHERE source=? AND external_id=?",
                (now, p.get("company_slug"), p["source"], p["external_id"]),
            )
    conn.commit()
    return inserted


def _insert_requirements(conn, posting_id: int, result: dict, *, now: str,
                         evaluator_version: str, profile_version: int | None) -> None:
    conn.execute(
        "INSERT INTO requirements_verdicts (job_posting_id,state,result_json,backend,model,"
        "effort,evaluator_version,last_attempted_at,completed_at,profile_version,created_at,"
        "updated_at) VALUES (?,'complete',?,?,NULL,NULL,?,?,?,?,?,?)",
        (posting_id, json.dumps(result, ensure_ascii=False, separators=(",", ":")),
         DETERMINISTIC_BACKEND, evaluator_version, now, now, profile_version, now, now))


# A posting absent from this many consecutive successful, non-empty lists of its
# board is closed at the source.
ABSENT_LISTS_TO_CLOSE = 3


def record_board_listing(conn: sqlite3.Connection, source: str, slug: str, listed_ids,
                         *, now: str, count_absence: bool) -> int:
    """Apply one successful board list to the stored rows of `(source, slug)`.

    Both halves are scoped to the board `(source, company_slug)`, so a second board that
    lists the same id (overlapping custom boards) neither stamps nor resets the first
    board's row. Every listed id stored under this board is a positive observation:
    available, seen now, absence count reset. With `count_absence` and a non-empty list, every other open
    row of the board counts one absence and closes at ABSENT_LISTS_TO_CLOSE. An empty
    list proves nothing and only stamps. Returns the rows closed by this call.
    """
    ids = sorted({str(i) for i in listed_ids if i})
    if not ids:
        return 0
    listed = json.dumps(ids)   # one bound parameter, however long the board is
    conn.execute(
        "UPDATE job_postings SET source_state='available',source_last_seen_at=?,"
        "source_absent_count=0 WHERE source=? AND company_slug=? "
        "AND external_id IN (SELECT value FROM json_each(?))", (now, source, slug, listed))
    closed = 0
    if count_absence:
        absent = ("source=? AND company_slug=? AND source_state<>'closed' "
                  "AND external_id NOT IN (SELECT value FROM json_each(?))")
        conn.execute("UPDATE job_postings SET source_absent_count=source_absent_count+1 "
                     f"WHERE {absent}", (source, slug, listed))
        closed = conn.execute(
            f"UPDATE job_postings SET source_state='closed' WHERE {absent} "
            "AND source_absent_count>=?", (source, slug, listed, ABSENT_LISTS_TO_CLOSE)).rowcount
    conn.commit()
    return closed


# --- watchlist ------------------------------------------------------------
# The watchlist is DB-owned (table `watched_companies`), so the web UI manages it
# and a future promotion step can append to it. The worker only reads it.

def get_watchlist(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute(
        "SELECT source, slug, name, recipe FROM watched_companies ORDER BY id ASC"
    ).fetchall()
    out: list[dict] = []
    for r in rows:
        try:
            recipe = json.loads(r["recipe"]) if r["recipe"] else None
        except json.JSONDecodeError:
            # One malformed recipe must not abort the whole read (the pass would then
            # fetch nothing). Only RECIPE_SOURCES (custom/browser) actually need a
            # recipe to fetch — skip those loudly; a platform row fetches fine
            # without one, so keep it with recipe=None instead of dropping it.
            if r["source"] in RECIPE_SOURCES:
                print(f"[watchlist] {r['source']}/{r['slug']}: skipping row with "
                      f"malformed recipe JSON")
                continue
            print(f"[watchlist] {r['source']}/{r['slug']}: ignoring malformed "
                  f"recipe JSON (platform source needs none)")
            recipe = None
        out.append({"source": r["source"], "slug": r["slug"], "name": r["name"],
                    "recipe": recipe})
    return out


BOARD_HEALTH_FIGURES = ("fetched", "kept", "new", "bodyless", "detail_failed", "desc_median")

# A kept median description SHORTER than this is a teaser, not a job description. Not a
# gate (nothing is dropped on it), only the threshold the health line and the `teaser`
# state use. Healthy boards measure 1,900-2,200 median chars; the boards that turned out
# to be serving a summary measured 250-850, and the gap between them is empty. The web
# Sources page holds the same number (lib/board-health.ts), pinned by
# tests/fixtures/board-health-cases.json.
TEASER_MEDIAN_CHARS = 1500


def board_health(row) -> str:
    """The state a watchlist row's last-pass record reads as (#231), first match wins:
    never_fetched; disabled (a browser row skipped while browser sources are off);
    fetch_failed; empty (listed nothing); with nothing kept, details_failed (detail
    calls failed), bodyless (postings came back with no description) or kept_zero (the
    filters kept none); with some kept, details_failed or bodyless when that cause is a
    majority of the postings that reached hydration (kept + bodyless + detail_failed);
    teaser (a measured median under the threshold; NULL = nothing measured); else ok.
    `row` is a mapping of the watched_companies last_* columns."""
    status = row["last_fetch_status"]
    if not status:
        return "never_fetched"
    if status == "disabled":
        return "disabled"
    if status != "ok":
        return "fetch_failed"
    if not row["last_fetched"]:
        return "empty"
    kept, bodyless = row["last_kept"] or 0, row["last_bodyless"] or 0
    failed = row["last_detail_failed"] or 0
    if not kept:
        return "details_failed" if failed else "bodyless" if bodyless else "kept_zero"
    reached = kept + bodyless + failed
    if failed * 2 > reached:
        return "details_failed"
    if bodyless * 2 > reached:
        return "bodyless"
    median = row["last_desc_median"]
    if median is not None and median < TEASER_MEDIAN_CHARS:
        return "teaser"
    return "ok"


def record_board_health(conn: sqlite3.Connection, source: str, slug: str, *, now: str,
                        status: str, figures: dict | None = None) -> None:
    """Overwrite a watchlist row's last-pass record (#231): `status` is `ok`, `disabled` or a closed
    error category; `figures` (BOARD_HEALTH_FIGURES) is None for a failed fetch, so a
    failure never shows the previous pass's counts. A board not on the watchlist (a
    config-only company) updates nothing."""
    f = figures or {}
    conn.execute(
        "UPDATE watched_companies SET last_fetched_at=?, last_fetch_status=?, "
        + ", ".join(f"last_{k}=?" for k in BOARD_HEALTH_FIGURES)
        + " WHERE source=? AND slug=?",
        (now, status, *(f.get(k) for k in BOARD_HEALTH_FIGURES), source, slug))
    conn.commit()


# --- candidate profile --------------------------------------------------------
# The one candidate input (#224): one `candidate_profile` row, id=1, written by the web
# API / MCP. Parsed and derived by ats_worker/profile.py; the worker never writes it.

def get_candidate_profile(conn: sqlite3.Connection) -> dict | None:
    """The stored row as a dict, or None when none exists yet."""
    row = conn.execute("SELECT * FROM candidate_profile WHERE id=1").fetchone()
    return dict(row) if row else None


def get_runtime_settings(conn: sqlite3.Connection) -> dict | None:
    """The `runtime_settings` row (#252) as a dict, or None when none is stored or the
    schema predates the table. Never `runtime_secrets`: run.py alone reads keys."""
    if not has_table(conn, "runtime_settings"):
        return None
    row = conn.execute("SELECT * FROM runtime_settings WHERE id=1").fetchone()
    return dict(row) if row else None


def pending_connection_tests(conn: sqlite3.Connection, *, since: str) -> list[int]:
    """The unanswered "Test connection" requests (#253) made at or after `since`. An
    older one is left: nobody is waiting for it, so it is not worth a provider call."""
    if not has_table(conn, "connection_tests"):
        return []
    return [r["id"] for r in conn.execute(
        "SELECT id FROM connection_tests WHERE finished_at IS NULL AND requested_at >= ? "
        "ORDER BY id", (since,))]


def claim_connection_tests(conn: sqlite3.Connection, ids: list[int], *, now: str) -> None:
    """Mark the requests `ids` taken before any provider call, so a result that cannot be
    written never sends them round again (a finished row with no result)."""
    conn.executemany("UPDATE connection_tests SET finished_at=? WHERE id=? AND finished_at IS NULL",
                     [(now, i) for i in ids])
    conn.commit()


def finish_connection_tests(conn: sqlite3.Connection, ids: list[int], result: list,
                            *, now: str) -> None:
    """Answer the requests `ids` with one result (no key, no base URL, no provider text)."""
    conn.executemany("UPDATE connection_tests SET finished_at=?, result_json=? WHERE id=?",
                     [(now, _json(result), i) for i in ids])
    conn.commit()


def prune_connection_tests(conn: sqlite3.Connection, *, before: str) -> None:
    """Delete the requests made before `before`: nobody reads an old answer."""
    if has_table(conn, "connection_tests"):
        conn.execute("DELETE FROM connection_tests WHERE requested_at < ?", (before,))
        conn.commit()


def pending_board_checks(conn: sqlite3.Connection, *, since: str) -> list[sqlite3.Row]:
    """The unanswered MCP add_source board checks (#257) made at or after `since`. An
    older one is left: the web stopped waiting for it, so it is not worth a fetch."""
    if not has_table(conn, "board_checks"):
        return []
    return conn.execute(
        "SELECT id, source, slug, name FROM board_checks WHERE claimed_at IS NULL "
        "AND requested_at >= ? ORDER BY id", (since,)).fetchall()


def claim_board_check(conn: sqlite3.Connection, check_id: int, *, now: str) -> bool:
    """Mark a check taken before its fetch, so an answer that cannot be written never
    sends it round again (a claimed row that never finishes). False when another worker
    on this database claimed it first: that one fetches."""
    claimed = conn.execute("UPDATE board_checks SET claimed_at=? WHERE id=? AND claimed_at IS NULL",
                           (now, check_id)).rowcount
    conn.commit()
    return claimed == 1


def finish_board_check(conn: sqlite3.Connection, check_id: int, reason: str | None,
                       *, now: str) -> None:
    """Answer a check: `reason` is why the board must not be added, None when it lists a
    posting."""
    conn.execute("UPDATE board_checks SET finished_at=?, reason=? WHERE id=?", (now, reason, check_id))
    conn.commit()


def prune_board_checks(conn: sqlite3.Connection, *, before: str) -> None:
    """Delete the checks requested before `before`: nobody reads an old answer."""
    if has_table(conn, "board_checks"):
        conn.execute("DELETE FROM board_checks WHERE requested_at < ?", (before,))
        conn.commit()


# --- app settings ---------------------------------------------------------
# A web-owned key-value preferences table (app_settings). The worker never reads
# it; this mutator seeds onboarding preferences (the category vocabulary).

def upsert_setting(conn: sqlite3.Connection, key: str, value: str, *, now: str) -> None:
    """Insert or overwrite one app_settings row. `value` is stored verbatim (the
    caller JSON-encodes structured values, mirroring watched_companies.recipe)."""
    conn.execute(
        "INSERT INTO app_settings (key, value, updated_at) "
        "VALUES (:key, :value, :now) "
        "ON CONFLICT(key) DO UPDATE SET value=:value, updated_at=:now",
        {"key": key, "value": value, "now": now},
    )
    conn.commit()


# --- feed bookkeeping -----------------------------------------------------

def record_unresolved(conn: sqlite3.Connection, *, feed: str, url: str,
                      company_name: str, job_title: str, host: str, reason: str,
                      now: str) -> None:
    """Record a feed listing whose URL couldn't be mapped to a supported board.
    Upsert on `url` so repeated passes refresh `updated_at` instead of piling up.

    One row per URL, so the writers rank: a watchlist finding (the board's own scraper
    returned no JD) takes the row over, and a feed never overwrites it. run_fetch writes
    before run_feed in a pass; without the rank the feed's reason landed on a watchlist
    row, which clear_empty_descriptions then never removed. Between two feeds the last
    writer wins, feed and reason together.
    """
    conn.execute(
        "INSERT INTO feed_unresolved "
        "(feed, url, company_name, job_title, host, reason, created_at) "
        "VALUES (:feed, :url, :company_name, :job_title, :host, :reason, :now) "
        "ON CONFLICT(url) DO UPDATE SET updated_at=excluded.created_at, "
        "feed=CASE WHEN feed='watchlist' THEN feed ELSE excluded.feed END, "
        "reason=CASE WHEN feed='watchlist' AND excluded.feed<>'watchlist' THEN reason "
        "ELSE excluded.reason END, "
        "host=CASE WHEN feed='watchlist' AND excluded.feed<>'watchlist' THEN host "
        "ELSE excluded.host END",
        {"feed": feed, "url": url, "company_name": company_name,
         "job_title": job_title, "host": host, "reason": reason, "now": now},
    )
    conn.commit()


def delete_unresolved(conn: sqlite3.Connection, url: str) -> None:
    """Clear a feed_unresolved row by its url (the table's only join key back to
    a posting). A no-op if the url isn't present — the caller doesn't know or
    care whether a row existed before a posting successfully (re-)ingests.
    """
    conn.execute("DELETE FROM feed_unresolved WHERE url = ?", (url,))
    conn.commit()


def clear_empty_descriptions(conn: sqlite3.Connection, urls) -> None:
    """Clear the rows of URLs the board returned with a body that the body disproves: any
    watchlist row, and any `empty_description`. A feed's unsupported_host row for the same
    URL is still true of the feed (it re-records it every pass), so it stays."""
    conn.executemany("DELETE FROM feed_unresolved WHERE url = ? "
                     "AND (feed='watchlist' OR reason='empty_description')",
                     [(u,) for u in urls])
    conn.commit()


def existing_external_ids(conn: sqlite3.Connection, source: str, ids) -> set[str]:
    """The subset of `ids` already present for `source` — lets run_feed skip a
    board fetch when every surfaced posting is already ingested."""
    ids = list(ids)
    if not ids:
        return set()
    placeholders = ",".join("?" * len(ids))
    rows = conn.execute(
        f"SELECT external_id FROM job_postings WHERE source=? AND external_id IN ({placeholders})",
        [source, *ids],
    ).fetchall()
    return {r["external_id"] for r in rows}


# --- queries --------------------------------------------------------------

# The schema this worker reads and writes (#318). A database in the old shape (tables
# job_screenings / job_jev_assessments, job_postings.pipeline_status) has not been
# migrated: the worker refuses it rather than write the old values.
REQUIRED_SCHEMA = {
    "requirements_verdicts": (),
    "triage_verdicts": ("failed_attempts",),
    "worker_runs": ("triage_enabled",),
}


def schema_problem(conn: sqlite3.Connection) -> str | None:
    """What makes this database unusable by this worker, or None. The worker issues no
    DDL: the fix is the operator's (the #318 migration, or `prisma db push`)."""
    if has_column(conn, "job_postings", "pipeline_status") or has_table(conn, "job_screenings"):
        return ("it is in the shape before #318 (job_postings.pipeline_status, job_screenings): "
                "run apps/web/prisma/migrate-one-state-318.mjs (CHANGELOG upgrade note), "
                "then `prisma db push`")
    for table, cols in REQUIRED_SCHEMA.items():
        if not has_table(conn, table):
            return f"it has no {table} table: run `make db-push`"
        for col in cols:
            if not has_column(conn, table, col):
                return f"it has no {table}.{col}: run `make db-push`"
    return None


def count_in_progress(conn: sqlite3.Connection) -> int:
    """Postings still in progress (verdict `in_progress`, no application, not closed)."""
    return conn.execute(f"SELECT COUNT(*) FROM job_postings p WHERE {_PENDING}").fetchone()[0]


# Still waiting for a stage: verdict in_progress, no application, not closed at the source.
_PENDING = "p.application_id IS NULL AND p.verdict='in_progress' AND p.source_state<>'closed'"


# Waiting for triage: the requirements stage passed the posting and triage has not judged it.
_WAITING = (
    f"{_PENDING} AND s.state='complete' AND json_valid(s.result_json) "
    "AND COALESCE(json_extract(s.result_json,'$.disqualified'),0)=0"
)
# The candidate that result was checked against (requirements.candidate_hash); NULL on a
# result stored before #470.
_CHECKED_HASH = "json_extract(s.result_json,'$.candidate_hash')"
# The human decided it: its state is kept or cut, whatever the stored verdict.
_OVERRIDDEN = "EXISTS (SELECT 1 FROM overrides o WHERE o.job_posting_id=p.id)"


def get_requirements_candidates(conn: sqlite3.Connection, candidate_hash: str) -> list[dict]:
    """Return eligible requirements work under the candidate `candidate_hash` identifies:
    postings waiting for triage whose result was checked against another one (#470),
    oldest check first; then pending rows with no result, newest-first; then provider
    errors, oldest attempt first. Any other completed result is never re-queued, an
    overridden posting is not re-checked (its provider error is still retried), and a posting closed at the source is never
    checked.
    """
    # First, so that new postings using up the call cap every pass do not hold them back. That
    # lasts until a recheck fails: it is then a provider error in the last group, behind the
    # new postings, and under such a cap can wait there indefinitely (#471).
    outdated = conn.execute(
        "SELECT p.* FROM job_postings p "
        "JOIN requirements_verdicts s ON s.job_posting_id=p.id "
        f"WHERE {_WAITING} AND {_CHECKED_HASH} IS NOT ? AND NOT {_OVERRIDDEN} "
        "ORDER BY s.last_attempted_at ASC, p.id ASC", (candidate_hash,)
    ).fetchall()
    fresh = conn.execute(
        "SELECT p.* FROM job_postings p "
        "LEFT JOIN requirements_verdicts s ON s.job_posting_id=p.id "
        f"WHERE {_PENDING} AND s.id IS NULL "
        "ORDER BY COALESCE(p.updated_at,'') DESC, p.id DESC"
    ).fetchall()
    errors = conn.execute(
        "SELECT p.* FROM job_postings p "
        "JOIN requirements_verdicts s ON s.job_posting_id=p.id "
        f"WHERE {_PENDING} AND s.state='provider_error' "
        "ORDER BY s.last_attempted_at ASC, p.id ASC"
    ).fetchall()
    return [dict(row) for row in (*outdated, *fresh, *errors)]


def _settle(conn: sqlite3.Connection, posting_id: int, verdict: str, *, now: str) -> None:
    """Write a posting's final verdict; a verdict once set never changes."""
    conn.execute("UPDATE job_postings SET verdict=?,verdict_at=? "
                 "WHERE id=? AND verdict='in_progress'", (verdict, now, posting_id))


def save_requirements(conn: sqlite3.Connection, posting_id: int, *, state: str,
                   result: dict | None, error_category: str | None, backend: str,
                   model: str | None, effort: str | None,
                   evaluator_version: str, now: str, profile_version: int | None = None) -> bool:
    """Persist one requirements result if the posting is still pending, with the profile
    version it ran under. A completed disqualification sets the verdict `cut`; a
    completed pass leaves the posting in progress for triage.

    The result, the verdict and the eligibility check share a short transaction. Provider errors
    deliberately carry only a fixed message and a closed category; raw provider output
    can contain job text or credentials and is never persisted here.
    """
    if state not in {"complete", "provider_error"}:
        raise ValueError(f"invalid requirements state: {state!r}")
    if state == "complete" and result is None:
        raise ValueError("a completed requirements row requires a result")
    if state == "provider_error" and result is not None:
        raise ValueError("provider errors cannot be cached as successful results")
    safe_category = error_category if state == "provider_error" else None
    if safe_category is not None and safe_category not in PROVIDER_ERROR_CATEGORIES:
        raise ValueError("invalid requirements error category")
    result_json = (json.dumps(result, ensure_ascii=False, separators=(",", ":"))
                   if result is not None else None)
    error_message = ("The requirements provider failed; retry is pending."
                     if state == "provider_error" else None)
    try:
        conn.execute("BEGIN IMMEDIATE")
        eligible = conn.execute(
            "SELECT 1 FROM job_postings WHERE id=? AND application_id IS NULL "
            "AND verdict='in_progress'", (posting_id,)).fetchone()
        if eligible is None:
            conn.rollback()
            return False
        conn.execute(
            "INSERT INTO requirements_verdicts "
            "(job_posting_id,state,result_json,error_category,error_message,backend,model,"
            "effort,evaluator_version,last_attempted_at,completed_at,"
            "profile_version,created_at,updated_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) "
            "ON CONFLICT(job_posting_id) DO UPDATE SET "
            "state=excluded.state,result_json=excluded.result_json,"
            "error_category=excluded.error_category,error_message=excluded.error_message,"
            "backend=excluded.backend,model=excluded.model,effort=excluded.effort,"
            "evaluator_version=excluded.evaluator_version,"
            "last_attempted_at=excluded.last_attempted_at,"
            "completed_at=excluded.completed_at,"
            "profile_version=excluded.profile_version,"
            "updated_at=excluded.updated_at",
            (posting_id, state, result_json, safe_category, error_message, backend, model,
             effort, evaluator_version, now, now if state == "complete" else None,
             profile_version, now, now),
        )
        if state == "complete" and result.get("disqualified"):
            _settle(conn, posting_id, "cut", now=now)
        conn.commit()
        return True
    except Exception:
        conn.rollback()
        raise


_TRIAGE_ELIGIBLE = f"{_WAITING} AND {_CHECKED_HASH} IS ?"


def count_waiting(conn: sqlite3.Connection) -> int:
    """Postings waiting for triage, the ones owed another requirements check included. An
    overridden posting is kept or cut, not waiting."""
    return conn.execute(
        "SELECT COUNT(*) FROM job_postings p JOIN requirements_verdicts s "
        f"ON s.job_posting_id=p.id WHERE {_WAITING} AND NOT {_OVERRIDDEN}").fetchone()[0]


def get_triage_candidates(conn: sqlite3.Connection, candidate_hash: str) -> list[dict]:
    """Pending postings with no final triage result that passed the requirements stage under
    the candidate `candidate_hash` identifies; one that passed under another waits for its
    recheck (get_requirements_candidates).

    Unassessed postings first, newest-first; then provider errors, oldest attempt first.
    A completed verdict or a `given_up` is never re-queued, whatever changes afterwards.
    """
    fresh = conn.execute(
        "SELECT p.* FROM job_postings p JOIN requirements_verdicts s ON s.job_posting_id=p.id "
        "LEFT JOIN triage_verdicts j ON j.job_posting_id=p.id "
        f"WHERE {_TRIAGE_ELIGIBLE} AND j.id IS NULL "
        "ORDER BY COALESCE(p.updated_at,'') DESC, p.id DESC", (candidate_hash,)).fetchall()
    errors = conn.execute(
        "SELECT p.* FROM job_postings p JOIN requirements_verdicts s ON s.job_posting_id=p.id "
        "JOIN triage_verdicts j ON j.job_posting_id=p.id "
        f"WHERE {_TRIAGE_ELIGIBLE} AND j.state='provider_error' "
        "ORDER BY j.last_attempted_at ASC, p.id ASC", (candidate_hash,)).fetchall()
    return [dict(row) for row in (*fresh, *errors)]


# DEC-2 (c): the same posting failing on this many passes where triage ran is kept.
TRIAGE_ATTEMPTS = 3
# The reason code a posting kept without a triage verdict carries.
TRIAGE_GIVEN_UP = "triage_given_up"


def save_triage(conn: sqlite3.Connection, posting_id: int, *, state: str, verdict: str | None,
             reasons: list[str] | None, result: dict | None, error_category: str | None,
             model: str | None, cost_usd: str | None, now: str,
             profile_version: int | None = None) -> bool:
    """Persist one posting's triage result if it is still in progress, with the profile
    version it ran under. A completed `kept` or `cut` is the posting's final verdict.
    `given_up` (triage failed for good, `error_category` says why) keeps the posting with
    the reason `triage_given_up` and counts the attempt.

    Like save_requirements: provider errors store only a closed category, never provider
    output, and the eligibility check shares the transaction. A provider error leaves
    `failed_attempts` alone: count_triage_failures counts it once the pass shows triage
    ran.
    """
    if state not in {"complete", "provider_error", "given_up"}:
        raise ValueError(f"invalid triage state: {state!r}")
    if state == "complete" and verdict not in {"kept", "cut"}:
        raise ValueError("a completed triage assessment requires kept or cut")
    if state != "complete" and (verdict is not None or result is not None):
        raise ValueError("a triage failure cannot carry a verdict")
    if state == "given_up":
        if not error_category:
            raise ValueError("a given_up triage row requires the reason")
        reasons = [TRIAGE_GIVEN_UP]
    dump = lambda v: json.dumps(v, ensure_ascii=False, separators=(",", ":")) if v is not None else None
    try:
        conn.execute("BEGIN IMMEDIATE")
        eligible = conn.execute(
            "SELECT 1 FROM job_postings WHERE id=? AND application_id IS NULL "
            "AND verdict='in_progress'", (posting_id,)).fetchone()
        if eligible is None:
            conn.rollback()
            return False
        conn.execute(
            "INSERT INTO triage_verdicts (job_posting_id,state,verdict,reasons_json,result_json,"
            "error_category,failed_attempts,model,profile_version,"
            "cost_usd,last_attempted_at,completed_at,created_at,updated_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) "
            "ON CONFLICT(job_posting_id) DO UPDATE SET state=excluded.state,"
            "verdict=excluded.verdict,reasons_json=excluded.reasons_json,"
            "result_json=excluded.result_json,error_category=excluded.error_category,"
            "failed_attempts=failed_attempts+excluded.failed_attempts,"
            "model=excluded.model,"
            "profile_version=excluded.profile_version,cost_usd=excluded.cost_usd,"
            "last_attempted_at=excluded.last_attempted_at,completed_at=excluded.completed_at,"
            "updated_at=excluded.updated_at",
            (posting_id, state, verdict, dump(reasons), dump(result),
             error_category if state != "complete" else None, 1 if state == "given_up" else 0,
             model, profile_version, cost_usd, now,
             now if state != "provider_error" else None, now, now))
        if state == "complete":
            _settle(conn, posting_id, verdict, now=now)
        elif state == "given_up":
            _settle(conn, posting_id, "kept", now=now)
        conn.commit()
        return True
    except Exception:
        conn.rollback()
        raise


def count_triage_failures(conn: sqlite3.Connection, posting_ids, *, now: str) -> int:
    """Count one failed attempt on each posting (a pass on which triage landed at least
    one verdict, so the failure was the posting's, not the provider's). A posting that
    reaches TRIAGE_ATTEMPTS is `given_up` and kept, its last error the reason. Returns how
    many were kept."""
    ids = [(int(i),) for i in posting_ids]
    if not ids:
        return 0
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.executemany(
            "UPDATE triage_verdicts SET failed_attempts=failed_attempts+1 "
            "WHERE job_posting_id=? AND state='provider_error'", ids)
        done = [r[0] for r in conn.execute(
            "SELECT j.job_posting_id FROM triage_verdicts j "
            "JOIN job_postings p ON p.id=j.job_posting_id "
            f"WHERE j.state='provider_error' AND j.failed_attempts>=? AND {_PENDING} "
            f"AND j.job_posting_id IN ({','.join('?' * len(ids))})",
            (TRIAGE_ATTEMPTS, *(i for (i,) in ids)))]
        for pid in done:
            conn.execute(
                "UPDATE triage_verdicts SET state='given_up',reasons_json=?,completed_at=?,"
                "updated_at=? WHERE job_posting_id=?",
                (json.dumps([TRIAGE_GIVEN_UP]), now, now, pid))
            _settle(conn, pid, "kept", now=now)
        conn.commit()
        return len(done)
    except Exception:
        conn.rollback()
        raise


def get_recheck_candidates(conn: sqlite3.Connection, sources, limit: int):
    """Open postings with no application from per-listing sources, least-recently
    checked first — the expiry re-check queue (pipeline.run_expire). A live check
    stamps source_last_check_attempted_at (`touch`), so the queue rotates itself
    without touching updated_at, which orders the requirements and triage queues."""
    sources = list(sources)
    if not sources or limit <= 0:
        return []
    placeholders = ",".join("?" for _ in sources)
    return conn.execute(
        "SELECT * FROM job_postings WHERE application_id IS NULL "
        f"AND source_state<>'closed' AND source IN ({placeholders}) "
        "ORDER BY COALESCE(source_last_check_attempted_at,updated_at,'') ASC, id ASC LIMIT ?",
        [*sources, limit],
    ).fetchall()


# --- state transitions ----------------------------------------------------


def mark_source_closed(conn, posting_id: int, *, now: str) -> None:
    """The listing's detail endpoint answered 404/410: the posting is closed at the
    source. Lifecycle and updated_at are left alone; closure is source state, and a
    later list observation reopens it (upsert_postings / record_board_listing)."""
    conn.execute(
        "UPDATE job_postings SET source_state='closed',source_last_check_attempted_at=?,"
        "source_last_checked_at=?,source_last_check_outcome='confirmed_closed',"
        "source_last_check_error_category=NULL WHERE id=?", (now, now, posting_id))
    conn.commit()


def record_check_inconclusive(conn, posting_id: int, *, now: str, category: str) -> None:
    """A detail check that proved nothing (transient error, no usable key, or the
    adapter declined with None): stamp the attempt and an allow-listed error category
    (SOURCE_ERROR_CATEGORIES) so the row rotates to the back of
    get_recheck_candidates' queue. Never 'found', never closed; source_state and
    updated_at are left alone."""
    conn.execute(
        "UPDATE job_postings SET source_last_check_attempted_at=?,"
        "source_last_check_outcome='inconclusive',source_last_check_error_category=? "
        "WHERE id=?", (now, category, posting_id))
    conn.commit()


def record_check_found(conn, posting_id: int, *, now: str) -> None:
    """The listing's detail endpoint served the posting: a conclusive `found` check,
    clearing any earlier inconclusive category, and the row rotates to the back of
    get_recheck_candidates' queue. source_state, the content and updated_at are left
    alone — bumping updated_at would move a `new` row to the front of the requirements/triage
    queues."""
    conn.execute(
        "UPDATE job_postings SET source_last_check_attempted_at=?,source_last_checked_at=?,"
        "source_last_check_outcome='found',source_last_check_error_category=NULL "
        "WHERE id=?", (now, now, posting_id))
    conn.commit()


# --- pass record (worker_runs) ---------------------------------------------

def _json(value) -> str:
    # default=str: run_triage's spend is a Decimal.
    return json.dumps(value, sort_keys=True, separators=(",", ":"), default=str)


def has_table(conn: sqlite3.Connection, name: str) -> bool:
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
                        (name,)).fetchone() is not None


def has_column(conn: sqlite3.Connection, table: str, column: str) -> bool:
    return any(row[1] == column for row in conn.execute(f"PRAGMA table_info({table})"))


def start_pass(conn: sqlite3.Connection, *, now: str, fetch_only: bool,
               triage_enabled: bool, config: dict) -> int:
    """Insert this pass's `running` row and return its id. Any row still `running` is
    a pass that died: the caller holds the pass lock, so no other pass is live. It is
    marked `failed`/`abandoned` with finished_at left NULL (the death time is unknown).
    `config` is the effective runtime config and must carry no secret."""
    conn.execute("UPDATE worker_runs SET status='failed', error_category='abandoned' "
                 "WHERE status='running'")
    cur = conn.execute(
        "INSERT INTO worker_runs (started_at, status, fetch_only, triage_enabled, "
        "config_json, counts_json) VALUES (?, 'running', ?, ?, ?, '{}')",
        (now, bool(fetch_only), bool(triage_enabled), _json(config)))
    conn.commit()
    return int(cur.lastrowid)


def latest_pass_failure(conn: sqlite3.Connection) -> str | None:
    """The error category of the newest pass row when that row is `failed`, else None
    (no row, or the newest one is `running` or `ok`)."""
    row = conn.execute("SELECT status, error_category FROM worker_runs "
                       "ORDER BY id DESC LIMIT 1").fetchone()
    return row[1] if row and row[0] == "failed" else None


# A pass that fails one of these stops before any fetch or provider call.
NO_WORK_FAILURES = ("settings_invalid", "profile_invalid")


def last_pass_started(conn: sqlite3.Connection, *, count_fetch_only: bool = True) -> str | None:
    """The newest `started_at` of a pass that may have done work: a pass failed with a
    `NO_WORK_FAILURES` category does not count, nor, with `count_fetch_only=False`, a
    fetch-only pass. None with no such row."""
    sql = ("SELECT MAX(started_at) FROM worker_runs WHERE NOT (status='failed' AND "
           "COALESCE(error_category, '') IN (?, ?))")
    if not count_fetch_only:
        sql += " AND NOT fetch_only"
    return conn.execute(sql, NO_WORK_FAILURES).fetchone()[0]


def profile_confirmed_at(conn: sqlite3.Connection) -> str | None:
    """When the operator confirmed the stored profile; None if never."""
    row = get_candidate_profile(conn)
    return row["confirmed_at"] if row else None


def first_fetch_owed(conn: sqlite3.Connection, *, count_fetch_only: bool = True) -> bool:
    """No posting is stored and a board the next pass would fetch (`get_watchlist`) has
    no fetch record yet and was added no earlier than the newest counted pass started
    (`last_pass_started`, with the same `count_fetch_only` as the tick). A fetch writes
    `last_fetch_status` whether it succeeds or fails, and a pass that started after the
    board was added had it on its watchlist even if it was killed before reaching it, so
    each added board is owed at most one pass. Both times are UTC ISO strings compared as
    text: canonical `...T..:..:..sssZ`, and a legacy `+00:00` row orders the same to the
    second (only within one second can the two forms compare out of order)."""
    if conn.execute("SELECT 1 FROM job_postings LIMIT 1").fetchone():
        return False
    since = last_pass_started(conn, count_fetch_only=count_fetch_only) or ""
    unfetched = {(r[0], r[1]) for r in conn.execute(
        "SELECT source, slug FROM watched_companies WHERE last_fetch_status IS NULL "
        "AND created_at >= ?", (since,))}
    return bool(unfetched) and any(
        (c["source"], c["slug"]) in unfetched for c in get_watchlist(conn))


def update_pass_config(conn: sqlite3.Connection, run_id: int, config: dict) -> None:
    """Replace the recorded config once the pass has resolved it (the profile's scope,
    the requirements model): the row is inserted before anything that can raise, so it starts
    with what is known without reading the database."""
    conn.execute("UPDATE worker_runs SET config_json=? WHERE id=?", (_json(config), run_id))
    conn.commit()


def update_pass_counts(conn: sqlite3.Connection, run_id: int, counts: dict) -> None:
    """Store the stage tallies so far, so a pass that dies keeps what it finished."""
    conn.execute("UPDATE worker_runs SET counts_json=? WHERE id=?", (_json(counts), run_id))
    conn.commit()


def finish_pass(conn: sqlite3.Connection, run_id: int, *, now: str, counts: dict) -> None:
    conn.execute("UPDATE worker_runs SET status='ok', finished_at=?, counts_json=? "
                 "WHERE id=? AND status='running'", (now, _json(counts), run_id))
    conn.commit()


PASS_FAILURE_CATEGORIES = frozenset({"abandoned", "crashed", "profile_invalid",
                                     "settings_invalid"})


def fail_pass(conn: sqlite3.Connection, run_id: int, *, now: str,
              category: str = "crashed") -> None:
    """Mark a pass that raised `failed` with its category (`crashed` unless the caller
    names a closed one). The stage's uncommitted writes are rolled back first; the
    tallies already stored stay."""
    if category not in PASS_FAILURE_CATEGORIES:
        category = "crashed"
    conn.rollback()
    conn.execute("UPDATE worker_runs SET status='failed', error_category=?, "
                 "finished_at=? WHERE id=? AND status='running'", (category, now, run_id))
    conn.commit()


