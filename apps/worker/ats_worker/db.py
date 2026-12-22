"""SQLite access for the worker.

Prisma OWNS the schema — this module never issues DDL. It only opens a
connection with the right pragmas for safe co-writing with the Next.js app
(WAL + busy_timeout), and reads and writes rows: `job_postings` (the bulk of it),
`requirements_verdicts`, `triage_verdicts`, `watchlist`, `pass_records`,
`connection_tests`, `board_checks` and `pass_requests`. It only reads `candidate_profile`,
`runtime_settings` and `overrides`.

All mutators take an explicit `now` (ISO-8601 string) so timestamps match the
String columns Prisma uses and so callers/tests stay deterministic.
"""
from __future__ import annotations

import json
import sqlite3
from itertools import zip_longest

from .config import RECIPE_SOURCES
from .requirements.errors import PROVIDER_ERROR_CATEGORIES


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
     source_state, source_last_seen_at)
VALUES
    (:source, :external_id, :company_slug, :company_name, :job_title, :location, :job_url,
     :description, :posted_at, :created_at,
     'available', :created_at)
ON CONFLICT(source, external_id) DO NOTHING
"""


# The backend recorded on a requirements result no provider produced: the fetch-time
# deterministic gate (location, internship, contract title).
DETERMINISTIC_BACKEND = "deterministic"


def upsert_postings(conn: sqlite3.Connection, postings, *, now: str,
                    same=lambda _row, _slug, _name: True) -> int:
    """Insert new postings (verdict `in_progress`), ignoring any whose (source, external_id)
    already exists. Returns the number of rows actually inserted. Existing content and
    verdict stay untouched; a repeated exact identity advances only its positive
    source-seen timestamp/state, and that only when `same(row, slug, name)` says that the
    id of another board means the same posting.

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
                # Date-only, and NULL when the source gives none: created_at says when the
                # posting was first seen, and a reader that needs one day takes that (#472).
                "posted_at": (p.get("posted_at") or "")[:10] or None,
                "created_at": now,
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
            row = conn.execute("SELECT source,company_slug,company_name FROM job_postings WHERE source=? "
                               "AND external_id=?", (p["source"], p["external_id"])).fetchone()
            slug = p.get("company_slug") or ""
            if row["company_slug"] != slug and not same(row, slug, p["company_name"]):
                continue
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

# Every closure at the source is dated and conclusive; the two values are the time.
_CLOSED = ("source_state='closed',source_last_check_attempted_at=?,source_last_checked_at=?,"
           "source_last_check_outcome='confirmed_closed',source_last_check_error_category=NULL")


def record_board_listing(conn: sqlite3.Connection, source: str, slug: str, listed_ids,
                         *, now: str, count_absence: bool, also_listed=(),
                         same=lambda _row: True) -> int:
    """Apply one successful board list to the stored rows of `(source, slug)`.

    Both halves are scoped to the board `(source, company_slug)`, so a second board that
    lists the same id (overlapping custom boards) does not stamp the first board's row. It does
    end that row's run of absences, when `same(row)` says that the id means the same posting.
    Every listed id stored under this board is a positive observation: available, seen now,
    absence count reset. With `count_absence` and a non-empty list, every other open row of
    the board counts one absence and closes at ABSENT_LISTS_TO_CLOSE. An empty
    list proves nothing and only stamps. `also_listed` are ids on the list that did not
    come back (dropped by a filter, a detail that failed or says closed): not seen, and not
    absent, so their run of absences ends too. Returns the rows closed by this call.
    """
    ids = {str(i) for i in listed_ids if i}
    on_list = ids | {str(i) for i in also_listed if i}
    if not on_list:
        return 0
    listed = json.dumps(sorted(ids))   # one bound parameter, however long the board is
    conn.execute(
        "UPDATE job_postings SET source_state='available',source_last_seen_at=?,"
        "source_absent_count=0 WHERE source=? AND company_slug=? "
        "AND external_id IN (SELECT value FROM json_each(?))", (now, source, slug, listed))
    listed = json.dumps(sorted(on_list))
    counting = conn.execute(
        "SELECT id,source,company_slug,company_name FROM job_postings WHERE source=? AND source_absent_count>0 "
        "AND external_id IN (SELECT value FROM json_each(?))", (source, listed)).fetchall()
    conn.executemany("UPDATE job_postings SET source_absent_count=0 WHERE id=?",
                     [(row["id"],) for row in counting if row["company_slug"] == slug or same(row)])
    closed = 0
    if count_absence:
        absent = ("source=? AND company_slug=? AND source_state<>'closed' "
                  "AND external_id NOT IN (SELECT value FROM json_each(?))")
        conn.execute("UPDATE job_postings SET source_absent_count=source_absent_count+1 "
                     f"WHERE {absent}", (source, slug, listed))
        closed = conn.execute(
            f"UPDATE job_postings SET {_CLOSED} WHERE {absent} "
            "AND source_absent_count>=?", (now, now, source, slug, listed, ABSENT_LISTS_TO_CLOSE)).rowcount
    conn.commit()
    return closed


def postings_off_the_watchlist(conn: sqlite3.Connection, source: str, slug: str) -> list[sqlite3.Row]:
    """The stored postings of `source` whose board is not on the watchlist, for the board
    `slug` to take over; none when `slug` is not on it either (removed while the pass ran)."""
    return conn.execute(
        "SELECT p.id,p.source,p.external_id,p.company_slug,p.company_name FROM job_postings p WHERE p.source=? "
        "AND EXISTS (SELECT 1 FROM watchlist w WHERE w.source=p.source AND w.slug=?) "
        "AND NOT EXISTS (SELECT 1 FROM watchlist w WHERE w.source=p.source AND w.slug=p.company_slug)",
        (source, slug)).fetchall()


def move_postings(conn: sqlite3.Connection, ids, slug: str) -> None:
    """Give the postings the slug of the board that lists them now; absences start again."""
    conn.executemany("UPDATE job_postings SET company_slug=?,source_absent_count=0 WHERE id=?",
                     [(slug, i) for i in ids])
    conn.commit()


def postings_of(conn: sqlite3.Connection, source: str) -> list[sqlite3.Row]:
    """Every stored posting of the source, with what tells which board's list names it."""
    return conn.execute("SELECT id,source,external_id,company_slug,company_name,job_url,source_state "
                        "FROM job_postings WHERE source=?", (source,)).fetchall()


def open_external_ids(conn: sqlite3.Connection, source: str, slug: str) -> set[str]:
    """The external ids of the board's stored postings that are not closed."""
    return {r[0] for r in conn.execute(
        "SELECT external_id FROM job_postings WHERE source=? AND company_slug=? "
        "AND source_state<>'closed'", (source, slug))}


def record_seen(conn: sqlite3.Connection, ids, *, now: str) -> None:
    """A list names these postings: available, and seen now."""
    conn.executemany("UPDATE job_postings SET source_state='available',source_last_seen_at=? WHERE id=?",
                     [(now, i) for i in ids])
    conn.commit()


# --- watchlist ------------------------------------------------------------
# The watchlist is DB-owned (table `watchlist`): the web and MCP manage it, and the
# worker reads it and writes only each board's last-pass record.

def get_watchlist(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute(
        "SELECT source, slug, name, recipe FROM watchlist ORDER BY id ASC"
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


BOARD_HEALTH_FIGURES = ("fetched", "stored", "new", "bodyless", "detail_failed", "desc_median",
                        "dropped_title", "dropped_age", "cut", "inactive")

# A stored median description SHORTER than this is a teaser, not a job description. Not a
# gate (nothing is dropped on it), only the threshold of the health line and of
# onboard-board's recipe check. Healthy boards measure 1,900-2,200 median chars; the boards that turned out
# to be serving a summary measured 250-850, and the gap between them is empty. The web's
# `teaser` state holds the same number (lib/board-health.ts), pinned by
# tests/test_source_enums_sync.py.
TEASER_MEDIAN_CHARS = 1500


def record_board_health(conn: sqlite3.Connection, source: str, slug: str, *, now: str,
                        status: str, figures: dict | None = None) -> None:
    """Overwrite a watchlist row's last-pass record (#231): `status` is `ok`, `disabled` or a closed
    error category; `figures` (BOARD_HEALTH_FIGURES) is None for a failed fetch, so a
    failure never shows the previous pass's counts. A board no longer on the
    watchlist (removed while the pass ran) updates nothing.

    `last_ok_at` and `ever_listed` outlive a pass (#556). The previous record fills them on a row
    written before they existed; what it does not say stays NULL, not known. A database not yet
    pushed to them gets the record without them. In an UPDATE a
    column read on the right is the value before it."""
    f = figures or {}
    if not has_column(conn, "watchlist", "last_ok_at"):
        # The database before #556's `make db-push`: the columns it has, until the push.
        conn.execute(
            "UPDATE watchlist SET last_fetched_at=?, last_fetch_status=?, "
            + ", ".join(f"last_{k}=?" for k in BOARD_HEALTH_FIGURES[:6])
            + " WHERE source=? AND slug=?",
            (now, status, *(f.get(k) for k in BOARD_HEALTH_FIGURES[:6]), source, slug))
        conn.commit()
        return
    conn.execute(
        "UPDATE watchlist SET "
        "last_ok_at = CASE WHEN ?='ok' THEN ? WHEN last_fetch_status='ok' THEN last_fetched_at "
        "ELSE last_ok_at END, "
        "ever_listed = CASE WHEN ?>0 OR last_fetched>0 THEN 1 WHEN last_fetch_status IS NULL THEN 0 "
        "ELSE ever_listed END, last_fetched_at=?, last_fetch_status=?, "
        + ", ".join(f"last_{k}=?" for k in BOARD_HEALTH_FIGURES)
        + " WHERE source=? AND slug=?",
        (status, now, f.get("fetched"), now, status,
         *(f.get(k) for k in BOARD_HEALTH_FIGURES), source, slug))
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
    """The unanswered board checks worth a fetch. First MCP add_source's (#257) made at or
    after `since`: it waits for the answer, and stopped waiting for an older one. Then those of
    boards added in the web (#415), which carry the watchlist row's `created_at`: the
    row shows the answer until a pass fetches the board. They are pruned after a day."""
    if not has_table(conn, "board_checks"):
        return []
    return conn.execute(
        "SELECT c.id, c.source, c.slug, c.name FROM board_checks c LEFT JOIN watchlist w "
        "ON w.source=c.source AND w.slug=c.slug AND w.created_at=c.requested_at "
        "WHERE c.claimed_at IS NULL AND (w.id IS NULL AND c.requested_at >= ? "
        "OR w.id IS NOT NULL AND w.last_fetch_status IS NULL) "
        "ORDER BY w.id IS NOT NULL, c.id", (since,)).fetchall()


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


def pending_pass_requests(conn: sqlite3.Connection, *, since: str, until: str) -> list[int]:
    """The web's unclaimed "Run a pass now" requests made from `since` to `until`, oldest
    first. A database whose schema predates the table has none."""
    if not has_table(conn, "pass_requests"):
        return []
    return [r[0] for r in conn.execute(
        "SELECT id FROM pass_requests WHERE claimed_at IS NULL AND requested_at >= ? "
        "AND requested_at <= ? ORDER BY id", (since, until))]


def claim_pass_request(conn: sqlite3.Connection, request_id: int, *, now: str) -> bool:
    """Claim a request; False when it was claimed already."""
    claimed = conn.execute("UPDATE pass_requests SET claimed_at=? WHERE id=? AND claimed_at IS NULL",
                           (now, request_id)).rowcount
    conn.commit()
    return claimed == 1


def answer_pass_request(conn: sqlite3.Connection, request_id: int, outcome: str) -> None:
    """`started`, `already_running` or `too_soon` (`expired`: expire_pass_requests)."""
    conn.execute("UPDATE pass_requests SET outcome=? WHERE id=?", (outcome, request_id))
    conn.commit()


def expire_pass_requests(conn: sqlite3.Connection, *, since: str, until: str, now: str) -> int:
    """Claim, as `expired` and with no pass, every unclaimed request made before `since` or after
    `until`: nobody waits for it, now or once the clock reaches it."""
    if not has_table(conn, "pass_requests"):
        return 0
    count = conn.execute("UPDATE pass_requests SET claimed_at=?, outcome='expired' "
                         "WHERE claimed_at IS NULL AND (requested_at < ? OR requested_at > ?)",
                         (now, since, until)).rowcount
    conn.commit()
    return count


def prune_pass_requests(conn: sqlite3.Connection, *, before: str) -> None:
    if has_table(conn, "pass_requests"):
        conn.execute("DELETE FROM pass_requests WHERE requested_at < ?", (before,))
        conn.commit()


def prune_board_checks(conn: sqlite3.Connection, *, before: str) -> None:
    """Delete the checks requested before `before`: nobody reads an old answer."""
    if has_table(conn, "board_checks"):
        conn.execute("DELETE FROM board_checks WHERE requested_at < ?", (before,))
        conn.commit()


# --- feed ---------------------------------------------------------------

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


# --- a rescued posting with no description --------------------------------
# The stub gate cuts a posting from its board's list and stores it with no description; a
# rescue then keeps a posting nobody can read (#441).

def rescued_without_description(conn: sqlite3.Connection, source: str, slug: str) -> dict[str, int]:
    """The board's rescued postings with no description, for fetch to ask for: external_id -> id.
    One whose detail was answered with no text since it was rescued is not asked for again.

    It reads `overrides`, and no stage decides from that: what is fetched fills an empty
    description, never a verdict."""
    return {r["external_id"]: r["id"] for r in conn.execute(
        "SELECT p.external_id, p.id FROM job_postings p JOIN overrides o ON o.job_posting_id=p.id "
        "WHERE p.source=? AND p.company_slug=? AND o.decision='kept' AND trim(p.description)='' "
        "AND NOT (p.source_last_check_outcome='inconclusive' "
        "AND COALESCE(p.source_last_check_error_category,'')='incomplete_content' "
        "AND COALESCE(p.source_last_check_attempted_at,'')>=o.created_at)", (source, slug))}


def fill_description(conn: sqlite3.Connection, posting_id: int, description: str, *, now: str) -> bool:
    """Store the description of a posting that has none. A stored one is never replaced, and
    the verdict is left alone. The source
    served the posting, so that is its latest check, in place of a failed one: nothing else
    checks these sources again."""
    filled = conn.execute(
        "UPDATE job_postings SET description=?,source_last_check_attempted_at=?,"
        "source_last_checked_at=?,source_last_check_outcome='found',"
        "source_last_check_error_category=NULL WHERE id=? AND trim(description)=''",
        (description, now, now, posting_id)).rowcount
    conn.commit()
    return filled == 1


# --- queries --------------------------------------------------------------

# What this worker needs of the schema; it refuses a database without it.
REQUIRED_SCHEMA = {
    "requirements_verdicts": ("failed_attempts", "failure_pending", "failure_candidate_hash"),
    "triage_verdicts": ("failed_attempts",),
    "watchlist": ("last_stored",),
    "pass_records": ("trigger",),
    "candidate_profile": ("max_required_years", "min_base_salary"),
}


def schema_problem(conn: sqlite3.Connection) -> str | None:
    """What makes this database unusable by this worker, or None. The worker issues no
    DDL: the fix is the operator's. For a database from before v2.0.0 that is not
    `prisma db push`, which would drop its verdict tables: they have other names there. The
    same holds for the watchlist and the pass records of one from before #389."""
    for table, cols in REQUIRED_SCHEMA.items():
        if not has_table(conn, table):
            if table in ("watchlist", "pass_records"):
                return (f"it has no {table} table: an older version made it. Do not push the "
                        "schema, which would drop the old table and its rows. Follow "
                        'CHANGELOG.md, "Upgrading past the never-evaluated postings"')
            return (f"it has no {table} table. A database from before v2.0.0 must go to v2.0.0 "
                    'first (docs/SETUP.md, "Upgrading"): a schema push here would drop its '
                    "verdicts. For any other database, a new one included, run `make db-push`")
        for col in cols:
            if not has_column(conn, table, col):
                return f"it has no {table}.{col}: run `make db-push`"
    return None


# A stage's result is stored while this holds: _PENDING without its closed clause. A pass
# writes closures (fetch, the closure re-check) before both stages, so no posting closes during
# a call; one that had would still keep the result its call paid for, for when its source
# lists it again.
_SAVABLE = "p.application_id IS NULL AND p.verdict='in_progress'"

# Still waiting for a stage: verdict in_progress, no application, not closed at the source.
# The worker's own "in progress", beside the web's posting state (posting-state.mjs): no stage
# decides from `overrides`, so a posting the human cut or kept while in progress is still
# checked and judged, its state the override's. Only the requirements recheck and the waiting
# count leave it out. tests/fixtures/posting-state-cases.json pins both sides.
_PENDING = f"{_SAVABLE} AND p.source_state<>'closed'"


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
    """Return eligible requirements work under the candidate `candidate_hash` identifies.

    First the postings waiting for triage whose result was checked against another candidate
    (#470) and that have not failed a recheck since, oldest check first. Then the postings
    whose last check failed (a failed recheck, or a provider error), oldest attempt first,
    taking turns with the postings never checked, the latest stored first (highest id): one
    failed, one new, and so on (#471). The group that leads changes after each pass that made a call
    (`REQUIREMENTS_LEAD_KEY`), a failed one first: so under any call cap, 1 included, neither
    group holds the other back for good, whatever the failures are.

    Any other completed result is never re-queued, an overridden posting is not re-checked
    (its provider error is still retried), and a posting closed at the source is never
    checked.
    """
    outdated = (f"SELECT p.* FROM job_postings p JOIN requirements_verdicts s ON s.job_posting_id=p.id "
                f"WHERE {_WAITING} AND {_CHECKED_HASH} IS NOT ? AND NOT {_OVERRIDDEN} ")
    rechecks = conn.execute(outdated + "AND s.error_category IS NULL "
                            "ORDER BY s.last_attempted_at ASC, p.id ASC", (candidate_hash,)).fetchall()
    failed = conn.execute(
        f"SELECT f.* FROM ({outdated} AND s.error_category IS NOT NULL "
        "UNION ALL SELECT p.* FROM job_postings p "
        "JOIN requirements_verdicts s ON s.job_posting_id=p.id "
        f"WHERE {_PENDING} AND s.state='provider_error') f "
        "JOIN requirements_verdicts t ON t.job_posting_id=f.id "
        "ORDER BY t.last_attempted_at ASC, f.id ASC", (candidate_hash,)).fetchall()
    fresh = conn.execute(
        "SELECT p.* FROM job_postings p "
        "LEFT JOIN requirements_verdicts s ON s.job_posting_id=p.id "
        f"WHERE {_PENDING} AND s.id IS NULL ORDER BY p.id DESC"
    ).fetchall()
    lead, follow = (fresh, failed) if requirements_lead(conn) == "new" else (failed, fresh)
    turns = [row for pair in zip_longest(lead, follow) for row in pair if row is not None]
    return [dict(row) for row in (*rechecks, *turns)]


# The `app_settings` row that says which group leads the requirements turns on the next pass:
# `failed` (the default) or `new`. The worker's own state, not a setting.
REQUIREMENTS_LEAD_KEY = "requirements_lead"


def requirements_lead(conn: sqlite3.Connection) -> str:
    row = conn.execute("SELECT value FROM app_settings WHERE key=?", (REQUIREMENTS_LEAD_KEY,)).fetchone()
    return "new" if row and row[0] == "new" else "failed"


def pass_requirements_lead(conn: sqlite3.Connection, *, now: str) -> None:
    """After a pass that made a call: the other group leads the next one."""
    after = "failed" if requirements_lead(conn) == "new" else "new"
    conn.execute("INSERT INTO app_settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) "
                 "DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                 (REQUIREMENTS_LEAD_KEY, after, now))
    conn.commit()


def _settle(conn: sqlite3.Connection, posting_id: int, verdict: str, *, now: str) -> None:
    """Write a posting's final verdict; a verdict once set never changes."""
    conn.execute("UPDATE job_postings SET verdict=?,verdict_at=? "
                 "WHERE id=? AND verdict='in_progress'", (verdict, now, posting_id))


def save_requirements(conn: sqlite3.Connection, posting_id: int, *, state: str,
                   result: dict | None, error_category: str | None, backend: str,
                   model: str | None, effort: str | None,
                   evaluator_version: str, now: str, profile_version: int | None = None) -> bool:
    """Persist one requirements result if the posting is still savable (_SAVABLE), with the profile
    version it ran under. A completed disqualification sets the verdict `cut`; a
    completed pass leaves the posting in progress for triage, and clears the failed attempts.
    A failed recheck keeps the complete result it rechecks, so the posting still waits for
    triage: only its category and attempt time are stored.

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
    failed = "check" if safe_category == "requirements_error" else "provider"
    error_message = (f"The requirements {failed} failed; retry is pending."
                     if state == "provider_error" else None)
    try:
        conn.execute("BEGIN IMMEDIATE")
        eligible = conn.execute(f"SELECT 1 FROM job_postings p WHERE id=? AND {_SAVABLE}",
                                (posting_id,)).fetchone()
        if eligible is None:
            conn.rollback()
            return False
        if state == "provider_error" and conn.execute(
                "SELECT 1 FROM requirements_verdicts WHERE job_posting_id=? AND state='complete'",
                (posting_id,)).fetchone():
            conn.execute("UPDATE requirements_verdicts SET error_category=?,last_attempted_at=?,"
                         "updated_at=? WHERE job_posting_id=?", (safe_category, now, now, posting_id))
            conn.commit()
            return True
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
            "failed_attempts=CASE WHEN excluded.state='complete' THEN 0 ELSE failed_attempts END,"
            "failure_pending=CASE WHEN excluded.state='complete' THEN 0 ELSE failure_pending END,"
            "failure_candidate_hash=CASE WHEN excluded.state='complete' THEN NULL "
            "ELSE failure_candidate_hash END,"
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


def mark_requirements_failure(conn: sqlite3.Connection, posting_id: int, candidate_hash: str) -> None:
    """A failure that can be the posting's own: it counts at the stage's next answer
    (count_requirements_failures). The count made under another candidate is dropped."""
    conn.execute("UPDATE requirements_verdicts SET failure_pending=1,failed_attempts=CASE "
                 "WHEN failure_candidate_hash IS ? THEN failed_attempts ELSE 0 END,"
                 "failure_candidate_hash=? WHERE job_posting_id=?",
                 (candidate_hash, candidate_hash, posting_id))
    conn.commit()


def void_requirements_failures(conn: sqlite3.Connection) -> None:
    """An outage failure or a breaker trip: the failures still waiting for an answer may be
    the provider's, and none of them counts."""
    conn.execute("UPDATE requirements_verdicts SET failure_pending=0 WHERE failure_pending")
    conn.commit()


def count_requirements_failures(conn: sqlite3.Connection, *, max_attempts: int, candidate_hash: str,
                                posting_ids=None) -> list[int]:
    """Count the failures waiting for an answer (of `posting_ids` only, when given), one
    attempt each; one made under another candidate is dropped, not counted. Returns the
    postings still in progress whose last check failed and that reached `max_attempts` under
    this candidate: the caller gives up on them (pipeline.run_requirements)."""
    only = ""
    args: tuple = ()
    if posting_ids is not None:
        ids = [int(i) for i in posting_ids]
        if not ids:
            return []
        only, args = f" AND job_posting_id IN ({','.join('?' * len(ids))})", tuple(ids)
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("UPDATE requirements_verdicts SET failure_pending=0 WHERE failure_pending "
                     "AND failure_candidate_hash IS NOT ?", (candidate_hash,))
        counted = [r[0] for r in conn.execute(
            f"SELECT job_posting_id FROM requirements_verdicts WHERE failure_pending{only}", args)]
        conn.execute("UPDATE requirements_verdicts SET failed_attempts=failed_attempts+1,"
                     f"failure_pending=0 WHERE failure_pending{only}", args)
        done = [r[0] for r in conn.execute(
            "SELECT p.id FROM job_postings p JOIN requirements_verdicts s ON s.job_posting_id=p.id "
            "WHERE (s.state='provider_error' OR s.error_category IS NOT NULL) AND s.failed_attempts>=? "
            f"AND s.failure_candidate_hash IS ? AND {_PENDING} ORDER BY p.id", (max_attempts, candidate_hash))
            if r[0] in set(counted)]
        conn.commit()
        return done
    except Exception:
        conn.rollback()
        raise


def settle_undone_rechecks(conn: sqlite3.Connection, candidate_hash: str) -> None:
    """A failed recheck whose result is for the current candidate again (the edit was
    undone) is no failed recheck any more: its category and failure count are cleared."""
    conn.execute("UPDATE requirements_verdicts SET error_category=NULL,failed_attempts=0,"
                 "failure_pending=0,failure_candidate_hash=NULL WHERE state='complete' "
                 "AND error_category IS NOT NULL AND json_valid(result_json) "
                 "AND json_extract(result_json,'$.candidate_hash') IS ?", (candidate_hash,))
    conn.commit()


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

    Never-attempted postings first, the latest stored first (highest id); then provider errors,
    oldest attempt first.
    A completed verdict or a `given_up` is never re-queued, whatever changes afterwards.
    """
    fresh = conn.execute(
        "SELECT p.* FROM job_postings p JOIN requirements_verdicts s ON s.job_posting_id=p.id "
        "LEFT JOIN triage_verdicts j ON j.job_posting_id=p.id "
        f"WHERE {_TRIAGE_ELIGIBLE} AND j.id IS NULL "
        "ORDER BY p.id DESC", (candidate_hash,)).fetchall()
    errors = conn.execute(
        "SELECT p.* FROM job_postings p JOIN requirements_verdicts s ON s.job_posting_id=p.id "
        "JOIN triage_verdicts j ON j.job_posting_id=p.id "
        f"WHERE {_TRIAGE_ELIGIBLE} AND j.state='provider_error' "
        "ORDER BY j.last_attempted_at ASC, p.id ASC", (candidate_hash,)).fetchall()
    return [dict(row) for row in (*fresh, *errors)]


def save_triage(conn: sqlite3.Connection, posting_id: int, *, state: str, verdict: str | None,
             reasons: list[str] | None, result: dict | None, error_category: str | None,
             model: str | None, cost_usd: str | None, now: str,
             profile_version: int | None = None) -> bool:
    """Persist one posting's triage result if it is still savable (_SAVABLE), with the profile
    version it ran under. A completed `kept` or `cut` is the posting's final verdict.
    `given_up` (triage failed for good, `error_category` says why) keeps the posting with
    the `reasons` given and counts the attempt.

    Like save_requirements: provider errors store only a closed category, never provider
    output, and the eligibility check shares the transaction. A provider error leaves
    `failed_attempts` alone: count_triage_failures counts it once the pass shows triage
    ran.
    """
    if state not in {"complete", "provider_error", "given_up"}:
        raise ValueError(f"invalid triage state: {state!r}")
    if state == "complete" and verdict not in {"kept", "cut"}:
        raise ValueError("a completed triage verdict requires kept or cut")
    if state != "complete" and (verdict is not None or result is not None):
        raise ValueError("a triage failure cannot carry a verdict")
    if state == "given_up" and not (error_category and reasons):
        raise ValueError("a given_up triage row requires the error category and the reasons")
    dump = lambda v: json.dumps(v, ensure_ascii=False, separators=(",", ":")) if v is not None else None
    try:
        conn.execute("BEGIN IMMEDIATE")
        eligible = conn.execute(f"SELECT 1 FROM job_postings p WHERE id=? AND {_SAVABLE}",
                                (posting_id,)).fetchone()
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


def count_triage_failures(conn: sqlite3.Connection, posting_ids, *, max_attempts: int,
                          reasons: list[str], now: str) -> int:
    """Count one failed attempt on each posting (the caller decides which failures count).
    A posting that reaches `max_attempts` is `given_up` and kept with `reasons`; its last
    error category stays. Returns how many were kept."""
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
            (max_attempts, *(i for (i,) in ids)))]
        for pid in done:
            conn.execute(
                "UPDATE triage_verdicts SET state='given_up',reasons_json=?,completed_at=?,"
                "updated_at=? WHERE job_posting_id=?",
                (json.dumps(reasons), now, now, pid))
            _settle(conn, pid, "kept", now=now)
        conn.commit()
        return len(done)
    except Exception:
        conn.rollback()
        raise


# A posting whose closure the user would see: its state (posting-state.mjs) is kept or in
# progress. Closing a cut one changes nothing anybody reads.
_DECIDED = ("COALESCE((SELECT o.decision FROM overrides o WHERE o.job_posting_id=p.id "
            "AND o.decision IN ('kept','cut')),p.verdict)")
_READ = f"p.application_id IS NULL AND {_DECIDED} IN ('kept','in_progress')"
_CLOSABLE = f"{_READ} AND p.source_state<>'closed'"


def get_recheck_candidates(conn: sqlite3.Connection, sources) -> list[dict]:
    """The kept and in-progress postings of the per-listing sources, the expiry re-check
    queue, whole: every kept one before any in progress, and in each group never checked
    first, then oldest attempt, each by id. pipeline.run_expire takes its batch from the head and passes over a
    walled host's rows, which it tells by their category. A check stamps
    source_last_check_attempted_at, so the queue rotates itself."""
    sources = list(sources)
    if not sources:
        return []
    placeholders = ",".join("?" for _ in sources)
    rows = conn.execute(
        "SELECT id,source,external_id,company_name,company_slug,job_url,"
        "source_last_check_attempted_at,source_last_check_error_category FROM job_postings p "
        f"WHERE {_CLOSABLE} AND source IN ({placeholders}) "
        f"ORDER BY {_DECIDED}='in_progress',COALESCE(source_last_check_attempted_at,'') ASC, id ASC",
        sources,
    ).fetchall()
    return [dict(row) for row in rows]


def boards_off_the_watchlist(conn: sqlite3.Connection, sources, *, closed_since: str) -> list[dict]:
    """The boards of `sources` that no watchlist row lists and that have a kept or
    in-progress posting (a feed stored it, or its board was removed): source, slug, name.
    One closed at its source, which only a list reopens, counts while it closed at
    `closed_since` or later; one closed without a date, while its board last listed it then."""
    sources = list(sources)
    if not sources:
        return []
    return [dict(row) for row in conn.execute(
        "SELECT p.source,p.company_slug AS slug,MIN(p.company_name) AS name FROM job_postings p "
        f"WHERE {_READ} AND (p.source_state<>'closed' OR COALESCE(p.source_last_checked_at,p.source_last_seen_at)>=?) "
        f"AND p.source IN ({','.join('?' * len(sources))}) "
        "AND COALESCE(p.company_slug,'')<>'' AND NOT EXISTS (SELECT 1 FROM watchlist w "
        "WHERE w.source=p.source AND w.slug=p.company_slug) "
        "GROUP BY p.source,p.company_slug ORDER BY p.source,p.company_slug", (closed_since, *sources))]


# --- state transitions ----------------------------------------------------


def mark_source_closed(conn, posting_id: int, *, now: str) -> None:
    """The listing's detail endpoint answered 404/410: the posting is closed at the
    source. The verdict is left alone; closure is source state, and a
    later list observation reopens it (upsert_postings / record_board_listing)."""
    conn.execute(
        f"UPDATE job_postings SET {_CLOSED} WHERE id=?", (now, now, posting_id))
    conn.commit()


def close_inactive(conn, source: str, slug: str, external_ids, *, now: str) -> int:
    """The board still lists these, and their own detail says they are closed: the same
    closure as `mark_source_closed`, for its stored open rows. Returns the rows closed."""
    closed = conn.execute(
        f"UPDATE job_postings SET {_CLOSED} WHERE source=? AND company_slug=? "
        "AND source_state<>'closed' AND external_id IN (SELECT value FROM json_each(?))",
        (now, now, source, slug, json.dumps([str(i) for i in external_ids]))).rowcount
    conn.commit()
    return closed


def record_check_inconclusive(conn, posting_id: int, *, now: str, category: str) -> None:
    """A detail check that proved nothing (transient error, no usable key, or the
    adapter declined with None): stamp the attempt and an allow-listed error category
    (source_check.SOURCE_ERROR_CATEGORIES) so the row rotates to the back of
    get_recheck_candidates' queue. Never 'found', never closed; source_state is left
    alone."""
    conn.execute(
        "UPDATE job_postings SET source_last_check_attempted_at=?,"
        "source_last_check_outcome='inconclusive',source_last_check_error_category=? "
        "WHERE id=?", (now, category, posting_id))
    conn.commit()


def mark_walled(conn, posting_ids) -> None:
    """The postings passed over because their site is behind the bot wall, in the re-check or
    when fetch asked for a missing description: their latest check says so, in place of an
    older cause. The time of the last attempt stays, and with it each one's place in the queue."""
    conn.executemany(
        "UPDATE job_postings SET source_last_check_outcome='inconclusive',"
        "source_last_check_error_category='bot_wall' WHERE id=?", [(i,) for i in posting_ids])
    conn.commit()


def record_check_found(conn, posting_id: int, *, now: str) -> None:
    """The listing's detail endpoint served the posting: a conclusive `found` check,
    clearing any earlier inconclusive category, and the row rotates to the back of
    get_recheck_candidates' queue. source_state and the content are left alone."""
    conn.execute(
        "UPDATE job_postings SET source_last_check_attempted_at=?,source_last_checked_at=?,"
        "source_last_check_outcome='found',source_last_check_error_category=NULL "
        "WHERE id=?", (now, now, posting_id))
    conn.commit()


# --- pass record (pass_records) ---------------------------------------------

def _json(value) -> str:
    # default=str: run_triage's spend is a Decimal.
    return json.dumps(value, sort_keys=True, separators=(",", ":"), default=str)


def has_table(conn: sqlite3.Connection, name: str) -> bool:
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
                        (name,)).fetchone() is not None


def has_column(conn: sqlite3.Connection, table: str, column: str) -> bool:
    return any(row[1] == column for row in conn.execute(f"PRAGMA table_info({table})"))


def abandon_dead_passes(conn: sqlite3.Connection) -> int:
    """Mark every row still `running` `failed`/`abandoned`, with finished_at left NULL (the
    death time is unknown). Only under the pass lock: then no other pass is live, and such a
    row is a pass that died. Returns how many."""
    count = conn.execute("UPDATE pass_records SET status='failed', error_category='abandoned' "
                         "WHERE status='running'").rowcount
    conn.commit()
    return count


def start_pass(conn: sqlite3.Connection, *, now: str, config: dict,
               trigger: str | None = None) -> int:
    """Insert this pass's `running` row and return its id, first abandoning a pass that
    died (`abandon_dead_passes`: the caller holds the pass lock). `config` is the effective
    runtime config and must carry no secret. `trigger` is `requested` for a pass the web
    asked for, else None."""
    abandon_dead_passes(conn)
    cur = conn.execute(
        'INSERT INTO pass_records (started_at, status, config_json, counts_json, "trigger") '
        "VALUES (?, 'running', ?, '{}', ?)", (now, _json(config), trigger))
    conn.commit()
    return int(cur.lastrowid)


def newest_pass(conn: sqlite3.Connection) -> sqlite3.Row | None:
    """The newest pass row (`started_at`, `status`, `error_category`), or None."""
    return conn.execute("SELECT started_at, status, error_category FROM pass_records "
                        "ORDER BY id DESC LIMIT 1").fetchone()


def has_running_pass(conn: sqlite3.Connection) -> bool:
    return conn.execute("SELECT 1 FROM pass_records WHERE status='running' LIMIT 1").fetchone() \
        is not None


def latest_pass_failure(conn: sqlite3.Connection) -> str | None:
    """The error category of the newest pass row when that row is `failed`, else None
    (no row, or the newest one is `running` or `ok`)."""
    row = conn.execute("SELECT status, error_category FROM pass_records "
                       "ORDER BY id DESC LIMIT 1").fetchone()
    return row[1] if row and row[0] == "failed" else None


def last_pass_started(conn: sqlite3.Connection, *, except_failures) -> str | None:
    """The newest `started_at`, not counting a pass `failed` with a category in
    `except_failures`. None with no such row."""
    return conn.execute(
        f"SELECT MAX(started_at) FROM pass_records WHERE {_counted(except_failures)}",
        tuple(except_failures)).fetchone()[0]


def interval_start(conn: sqlite3.Connection, *, except_failures) -> str | None:
    """Where the pass interval counts from: the newest start of a counted pass the web did not
    ask for (`last_pass_started`'s rows), else the first start of a requested one. None with
    neither."""
    return conn.execute(
        f'SELECT COALESCE(MAX(CASE WHEN "trigger" IS NULL THEN started_at END), MIN(started_at)) '
        f"FROM pass_records WHERE {_counted(except_failures)}", tuple(except_failures)).fetchone()[0]


def _counted(except_failures) -> str:
    return ("NOT (status='failed' AND "
            f"COALESCE(error_category, '') IN ({','.join('?' * len(except_failures))}))")


def profile_confirmed_at(conn: sqlite3.Connection) -> str | None:
    """When the operator confirmed the stored profile; None if never."""
    row = get_candidate_profile(conn)
    return row["confirmed_at"] if row else None


def has_postings(conn: sqlite3.Connection) -> bool:
    """Whether any posting is stored."""
    return conn.execute("SELECT 1 FROM job_postings LIMIT 1").fetchone() is not None


def unfetched_boards(conn: sqlite3.Connection, *, added_since: str) -> set[tuple[str, str]]:
    """(source, slug) of the watchlist rows with no fetch record, added at `added_since` or
    later. The stored times are compared as text."""
    return {(r["source"], r["slug"]) for r in conn.execute(
        "SELECT source, slug FROM watchlist WHERE last_fetch_status IS NULL "
        "AND created_at >= ?", (added_since,))}


def update_pass_config(conn: sqlite3.Connection, run_id: int, config: dict) -> None:
    """Replace the recorded config once the pass has resolved it (the profile's scope,
    the requirements model): the row is inserted before anything that can raise, so it starts
    with what is known without reading the database."""
    conn.execute("UPDATE pass_records SET config_json=? WHERE id=?", (_json(config), run_id))
    conn.commit()


def update_pass_counts(conn: sqlite3.Connection, run_id: int, counts: dict) -> None:
    """Store the stage tallies so far, so a pass that dies keeps what it finished."""
    conn.execute("UPDATE pass_records SET counts_json=? WHERE id=?", (_json(counts), run_id))
    conn.commit()


def finish_pass(conn: sqlite3.Connection, run_id: int, *, now: str, counts: dict) -> None:
    conn.execute("UPDATE pass_records SET status='ok', finished_at=?, counts_json=? "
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
    conn.execute("UPDATE pass_records SET status='failed', error_category=?, "
                 "finished_at=? WHERE id=? AND status='running'", (category, now, run_id))
    conn.commit()


