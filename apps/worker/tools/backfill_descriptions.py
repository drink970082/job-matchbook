"""Re-hydrate stored postings whose description is a teaser.

`db.upsert_postings` is ON CONFLICT DO NOTHING, so every fetch-layer improvement helps
only postings fetched AFTER it. The rows already in the table keep the teaser they were
stored with — 1,615 of them, 14% of the corpus, at 250-850 chars against the 1,900-2,200
that a healthy board produces.

This re-runs the now-capable fetch for a board and UPDATEs `description` where the fresh
one is materially longer, with the content hash and revision that cover it. Dry-run by
default.

**It never re-evaluates, and never touches `pipeline_status` or the stored verdict.** A
row evaluated before the backfill keeps the verdict computed from its teaser; this reports
what changed and stops.

    python3 tools/backfill_descriptions.py --slug ibm
    python3 tools/backfill_descriptions.py --slug ibm --apply
    python3 tools/backfill_descriptions.py --all --apply
    python3 tools/backfill_descriptions.py --ids 723,738,964 --apply

`--ids` is the eval-corpus case. The golden sets are label-only and key on
`job_postings.id`, carrying no description snapshot, so an eval reads whatever the row
holds NOW — a corpus row on a teaser board was being labelled against 250-850 characters.
Restricting to those ids also keeps the labelling stable: rows nobody is grading are left
exactly as they are.
"""
import argparse
import json
import sqlite3
import statistics
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from ats_worker.fetch import fetch_company  # noqa: E402
from ats_worker.source_lifecycle import assessment_input_hash  # noqa: E402

DEFAULT_DB = str(Path(__file__).resolve().parents[2] / "web" / "prisma" / "applications.db")
# Below this, a stored description is a teaser rather than a JD — the same threshold
# `pipeline._log_board_health` marks boards with. Healthy boards sit at 1,900-2,200.
TEASER_MEDIAN_CHARS = 1500


def _boards(conn, slug):
    q = "SELECT source, slug, name, recipe FROM watched_companies"
    rows = conn.execute(q + (" WHERE slug = ?" if slug else ""),
                        (slug,) if slug else ()).fetchall()
    return [dict(r) for r in rows]


def _teaser_boards(conn):
    """Boards whose STORED rows read as teasers — the ones worth re-fetching."""
    out = []
    for r in conn.execute(
            "SELECT company_slug, COUNT(*) n, AVG(LENGTH(COALESCE(description,''))) a "
            "FROM job_postings GROUP BY 1 HAVING n > 0"):
        if r["a"] < TEASER_MEDIAN_CHARS:
            out.append(r["company_slug"])
    return out


def backfill(conn, board, *, apply_changes, min_gain, only_ids=None):
    """Returns (examined, improved, chars_before, chars_after).

    `only_ids` restricts the work to those `job_postings.id`s. The board's LIST call
    still happens (there is no fetch-one for a watchlist source), but the wanted rows
    are turned into a `keep` verdict so the DETAIL calls — the expensive part, one per
    posting — collapse to just them. On Apple that is 59 requests instead of 360.
    """
    where = "WHERE company_slug = ?"
    params = [board["slug"]]
    if only_ids:
        where += f" AND id IN ({','.join('?' * len(only_ids))})"
        params += list(only_ids)
    stored = conn.execute(
        "SELECT id, source, external_id, company_name, job_title, location, "
        "LENGTH(COALESCE(description,'')) n "
        "FROM job_postings " + where, params).fetchall()
    if not stored:
        return 0, 0, [], []

    keep = None
    if only_ids:
        wanted = {r["external_id"] for r in stored}
        # The stub gate, used for exactly what it is for: skip the detail call for a
        # posting we are not going to write.
        def keep(posting):                                    # noqa: E306
            return "hydrate" if posting.get("external_id") in wanted else "drop"

    recipe = json.loads(board["recipe"]) if board["recipe"] else None
    fresh = fetch_company(board["source"], board["slug"], board["name"],
                          recipe=recipe, keep=keep)
    # Same key `upsert_postings` dedups on, so a match here is the row that would have
    # been written had the board been capable at the time.
    by_id = {(p["source"], p["external_id"]): p for p in fresh}

    examined = improved = 0
    before, after = [], []
    for row in stored:
        p = by_id.get((row["source"], row["external_id"]))
        if p is None:
            continue          # posting is gone from the board; leave the row alone
        examined += 1
        new = p.get("description") or ""
        # `min_gain` guards against churning a row for a few characters of whitespace
        # difference, and against a board that transiently serves a SHORTER body.
        if not new or len(new) < max(row["n"] * min_gain, row["n"] + 1):
            continue
        improved += 1
        before.append(row["n"])
        after.append(len(new))
        if apply_changes:
            # The content hash covers the description, so it and the revision move with
            # it; a requirements result captured on the teaser then reads `stale`. pipeline_status and
            # the stored verdict are deliberately untouched: re-evaluating is a quota
            # decision, not this tool's call.
            content_hash = assessment_input_hash({**row, "description": new})
            conn.execute(
                "UPDATE job_postings SET description = ?, source_content_hash = ?, "
                "source_content_revision = CASE WHEN ? IS NULL "
                "THEN source_content_revision "
                "ELSE COALESCE(source_content_revision, 0) + 1 END WHERE id = ?",
                (new, content_hash, content_hash, row["id"]))
    if apply_changes:
        conn.commit()
    return examined, improved, before, after


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--slug", help="one watchlist slug")
    g.add_argument("--all", action="store_true",
                   help="every board whose stored rows read as teasers")
    g.add_argument("--ids", metavar="CSV",
                   help="only these job_postings ids, on whichever boards own them "
                        "(e.g. the rows an eval corpus references)")
    ap.add_argument("--apply", action="store_true",
                    help="write the UPDATEs (default is a dry run)")
    ap.add_argument("--min-gain", type=float, default=1.2,
                    help="only replace when the fresh body is this many times longer")
    ap.add_argument("--db", default=DEFAULT_DB)
    args = ap.parse_args()

    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row

    only_ids = None
    if args.ids:
        only_ids = [int(x) for x in args.ids.replace("\n", ",").split(",") if x.strip()]
        rows = conn.execute(
            "SELECT DISTINCT company_slug FROM job_postings WHERE id IN "
            f"({','.join('?' * len(only_ids))})", only_ids).fetchall()
        slugs = [r["company_slug"] for r in rows]
    else:
        slugs = _teaser_boards(conn) if args.all else [args.slug]
    boards = [b for b in _boards(conn, None) if b["slug"] in slugs]
    if not boards:
        print(f"no watchlist board matched {slugs}")
        return 1

    scope = f"{len(only_ids)} target id(s)" if only_ids else f"{len(boards)} board(s)"
    print(f"{'DRY RUN — nothing written' if not args.apply else 'APPLYING'}"
          f"   {scope}   min-gain={args.min_gain}x   db={args.db}\n")
    print(f"{'board':<24} {'examined':>8} {'improved':>8} {'median before':>14} {'after':>8}")
    total = 0
    for b in boards:
        try:
            examined, improved, before, after = backfill(
                conn, b, apply_changes=args.apply, min_gain=args.min_gain,
                only_ids=only_ids)
        except Exception as exc:  # noqa: BLE001 — one bad board must not stop the rest
            print(f"{b['slug']:<24} SKIPPED: {type(exc).__name__}: {str(exc)[:60]}")
            continue
        total += improved
        mb = f"{statistics.median(before):.0f}" if before else "-"
        ma = f"{statistics.median(after):.0f}" if after else "-"
        print(f"{b['slug']:<24} {examined:>8} {improved:>8} {mb:>14} {ma:>8}")

    print(f"\n{total} row(s) {'updated' if args.apply else 'would be updated'}.")
    if total and not args.apply:
        print("Re-run with --apply to write.")
    if total and args.apply:
        print("\nNOTE: `pipeline_status` and stored verdicts were NOT touched.\n"
              "Rows already evaluated keep the verdict computed from the teaser.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
