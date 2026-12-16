"""Tests for the DB-backed watchlist reads + `existing_external_ids` in db.py."""
from __future__ import annotations

from ats_worker import db
from tests._helpers import NOW, insert_boards, make_posting as _posting

_COMPANIES = [
    {"source": "greenhouse", "slug": "acme", "name": "Acme", "recipe": None},
    {"source": "lever", "slug": "foobar", "name": "Foobar", "recipe": None},
]


def test_get_watchlist_reads_the_rows(db_path):
    conn = db.connect(db_path)
    insert_boards(conn, _COMPANIES)
    assert db.get_watchlist(conn) == _COMPANIES


def test_watchlist_recipe_round_trips_as_json(db_path):
    conn = db.connect(db_path)
    recipe = {"url": "https://x", "item_path": "jobs", "page": {"type": "offset"}}
    insert_boards(conn, [{"source": "custom", "slug": "acme", "name": "Acme", "recipe": recipe}])
    row = db.get_watchlist(conn)[0]
    assert row["recipe"] == recipe             # stored as JSON string, decoded on read


def test_existing_external_ids(db_path):
    conn = db.connect(db_path)
    db.upsert_postings(conn, [
        _posting("aaaa", source="ashby"),
        _posting("bbbb", source="ashby"),
        _posting("cccc", source="lever"),
    ], now=NOW)
    got = db.existing_external_ids(conn, "ashby", ["aaaa", "bbbb", "zzzz"])
    assert got == {"aaaa", "bbbb"}              # cccc is lever; zzzz absent
    assert db.existing_external_ids(conn, "ashby", []) == set()


def test_get_watchlist_skips_a_row_with_malformed_recipe(db_path, capsys):
    # One corrupt recipe must not abort the entire watchlist read (which would make
    # the pass fetch nothing) — violates the "one bad row never aborts the batch"
    # invariant. Insert a valid row + a deliberately-broken one straight into the
    # raw String recipe column (insert_boards always writes valid JSON).
    conn = db.connect(db_path)
    insert_boards(conn, [
        {"source": "custom", "slug": "good", "name": "Good",
         "recipe": {"url": "https://x", "item_path": "jobs"}},
    ])
    conn.execute(
        "INSERT INTO watched_companies (source, slug, name, recipe, created_at) "
        "VALUES ('custom', 'bad', 'Bad', '{not valid json', ?)",
        (NOW,),
    )
    conn.commit()

    got = db.get_watchlist(conn)
    assert [c["slug"] for c in got] == ["good"]   # bad row skipped, not fatal
    assert "custom/bad" in capsys.readouterr().out


def test_get_watchlist_keeps_platform_row_with_malformed_recipe(db_path, capsys):
    # A platform source (greenhouse/lever/workday/...) doesn't use a recipe at all,
    # so a corrupt recipe string must not drop the row from every pass — only
    # RECIPE_SOURCES (custom/browser) genuinely can't fetch without one.
    conn = db.connect(db_path)
    insert_boards(conn, [{"source": "greenhouse", "slug": "good", "name": "Good"}])
    conn.execute(
        "INSERT INTO watched_companies (source, slug, name, recipe, created_at) "
        "VALUES ('greenhouse', 'bad', 'Bad', '{not valid json', ?)",
        (NOW,),
    )
    conn.commit()

    got = db.get_watchlist(conn)
    assert [c["slug"] for c in got] == ["good", "bad"]  # bad row kept, not dropped
    bad = next(c for c in got if c["slug"] == "bad")
    assert bad["recipe"] is None                        # fetchable without one
    assert "greenhouse/bad" in capsys.readouterr().out
