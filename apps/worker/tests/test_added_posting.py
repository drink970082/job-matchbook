"""A posting an AI client added (add_posting, #570). The web stores it in progress with
added_by='mcp' and source_state 'unknown', under its board's key when its URL carries one, else
under the source `client`. The worker has no code of its own for it: these hold that the board,
the feed, closure and both stages treat it as they treat any stored posting."""
from __future__ import annotations

from ats_worker import db
from ats_worker.fetch import ABSENCE_CLOSURE_SOURCES, DETAIL_SOURCES
from tests._helpers import NOW, make_posting

LATER = "2026-06-05T08:00:00.000Z"


def _added(conn, source, external_id, slug):
    cur = conn.execute(
        "INSERT INTO job_postings (source,external_id,company_slug,company_name,job_title,location,"
        "job_url,description,created_at,added_by) VALUES (?,?,?,'Acme','Platform Engineer','Remote',"
        "'https://example.com/added','The text the client read.',?,'mcp')",
        (source, external_id, slug, NOW))
    conn.commit()
    return cur.lastrowid


def test_a_later_board_collection_meets_the_added_row_and_changes_only_what_it_saw(db_path):
    conn = db.connect(db_path)
    pid = _added(conn, "greenhouse", "4012345", "acme")
    listed = make_posting("4012345", company_slug="acme", job_title="Listed title", description="Board text.")
    assert db.upsert_postings(conn, [listed], now=LATER) == 0
    row = conn.execute("SELECT * FROM job_postings").fetchall()
    assert [r["id"] for r in row] == [pid]
    assert (row[0]["job_title"], row[0]["description"], row[0]["added_by"]) == (
        "Platform Engineer", "The text the client read.", "mcp")
    assert (row[0]["source_state"], row[0]["source_last_seen_at"]) == ("available", LATER)


def test_closure_reads_an_added_board_posting_and_never_a_client_one(db_path):
    conn = db.connect(db_path)
    _added(conn, "greenhouse", "4012345", "acme")
    detail = _added(conn, "smartrecruiters", "744000012345678", "Acme")
    client = _added(conn, "client", "careers.acme.com/jobs/77?", None)
    assert {(b["source"], b["slug"]) for b in db.boards_off_the_watchlist(
        conn, sorted(ABSENCE_CLOSURE_SOURCES), closed_since=NOW)} == {("greenhouse", "acme")}
    queue = [r["id"] for r in db.get_recheck_candidates(conn, sorted(DETAIL_SOURCES))]
    assert detail in queue and client not in queue
    assert "client" not in ABSENCE_CLOSURE_SOURCES | DETAIL_SOURCES


def test_both_stages_take_an_added_posting_as_any_in_progress_one(db_path):
    conn = db.connect(db_path)
    ids = {_added(conn, "greenhouse", "4012345", "acme"), _added(conn, "client", "careers.acme.com/jobs/77?", None)}
    assert ids <= {r["id"] for r in db.get_requirements_candidates(conn, "candidate-hash")}
