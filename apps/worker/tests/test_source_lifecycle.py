from __future__ import annotations

from ats_worker import db
from ats_worker.source_lifecycle import assessment_input_hash
from tests._helpers import NOW, make_posting

LATER = "2026-06-04T09:00:00.000Z"


def _insert(conn, external_id, *, source="smartrecruiters"):
    db.upsert_postings(conn, [make_posting(external_id, source=source)], now=NOW)
    return conn.execute("SELECT * FROM job_postings WHERE external_id=?", (external_id,)).fetchone()


def test_ingest_versions_complete_content_and_duplicate_only_refreshes_seen(db_path):
    conn = db.connect(db_path)
    first = make_posting("sr-1", source="smartrecruiters")
    assert db.upsert_postings(conn, [first], now=NOW) == 1
    row = conn.execute("SELECT * FROM job_postings").fetchone()
    original_hash = assessment_input_hash(first)
    assert row["source_state"] == "available"
    assert row["source_last_seen_at"] == NOW
    assert row["source_content_hash"] == original_hash
    assert row["source_content_revision"] == 1

    duplicate = {**first, "job_title": "Changed from listing path"}
    assert db.upsert_postings(conn, [duplicate], now=LATER) == 0
    row = conn.execute("SELECT * FROM job_postings").fetchone()
    assert row["job_title"] == first["job_title"]
    assert row["source_content_hash"] == original_hash
    assert row["source_content_revision"] == 1
    assert row["source_last_seen_at"] == LATER


def test_completed_screening_captures_posting_revision(db_path):
    conn = db.connect(db_path)
    row = _insert(conn, "versioned")
    db.save_screening(conn, row["id"], state="complete", result={"screen": {}},
                      error_category=None, backend="test", model=None, effort=None,
                      evaluator_version="test-v1", now=NOW)
    captured = conn.execute("SELECT source_content_revision FROM job_screenings "
                            "WHERE job_posting_id=?", (row["id"],)).fetchone()[0]
    assert captured == 1


def test_error_categories_match_the_web_allow_list():
    # Both readers drop an unknown category; a value one side writes and the other
    # lacks silently vanishes from the web detail modal or from MCP.
    import re
    from pathlib import Path

    from ats_worker.source_lifecycle import SOURCE_ERROR_CATEGORIES
    ts = (Path(__file__).resolve().parents[2] / "web/src/lib/source-lifecycle.ts").read_text()
    block = re.search(r"const ERROR_CATEGORIES = new Set\(\[(.*?)\]\)", ts, re.S).group(1)
    assert set(re.findall(r"'([a-z0-9_]+)'", block)) == SOURCE_ERROR_CATEGORIES
    assert "no_recheck_key" in SOURCE_ERROR_CATEGORIES


def test_verify_board_points_a_recipe_board_at_onboard_board_without_fetching():
    from ats_worker.source_lifecycle import verify_board

    def never(*_a):
        raise AssertionError("a recipe board is not fetched")

    reason = verify_board(never, "custom", "acme", "Acme")
    assert "onboard-board" in reason and "try again" not in reason
