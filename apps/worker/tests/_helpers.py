"""Shared test utilities: posting builder, DB seed helpers, and HTTP fakes.

Consolidates the near-identical builders/fakes that were copy-pasted across
test_db.py, test_pipeline.py, and the fetch tests so unit + integration tiers
share one source of truth.
"""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from ats_worker import db, run

NOW = "2026-06-04T08:00:00.000Z"
LATER = "2026-06-04T09:00:00.000Z"

FIXTURES = Path(__file__).parent / "fixtures"

# A realistic-length JD for seeded rows.
LONG_DESC = "Build backend services in Python and Go across data pipelines. " * 4


# --- posting builder ------------------------------------------------------

def make_posting(external_id="1", source="greenhouse", **over):
    """A canonical posting dict (the adapter contract shape), override-able."""
    base = {
        "source": source,
        "external_id": external_id,
        "company_name": "Acme",
        "job_title": "Software Engineer",
        "location": "Remote",
        "job_url": f"https://example.com/jobs/{external_id}",
        "description": LONG_DESC,
    }
    base.update(over)
    return base


# --- DB bootstrap + seed helpers -----------------------------------------

def bootstrap_db(path) -> str:
    """Create a fresh SQLite file from the Prisma-mirrored fixture schema."""
    boot = sqlite3.connect(path)
    boot.executescript((FIXTURES / "schema.sql").read_text())
    boot.commit()
    boot.close()
    return str(path)


def insert_boards(conn, boards) -> None:
    """Write watchlist rows, as the web's Sources tab does: dicts of source, slug, name
    and an optional recipe mapping and `created_at` (else NOW)."""
    for b in boards:
        recipe = b.get("recipe")
        conn.execute(
            "INSERT INTO watched_companies (source, slug, name, recipe, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (b["source"], b["slug"], b["name"], json.dumps(recipe) if recipe else None,
             b.get("created_at", NOW)))
    conn.commit()


def write_profile(conn, *, confirmed: bool = True, **fields) -> None:
    """Write the candidate profile row, as the web and MCP do. `fields` are columns of
    candidate_profile; list and object values are stored as JSON."""
    cols = {"actor": "web", "updated_at": NOW, "confirmed_at": NOW if confirmed else None,
            **{k: json.dumps(v) if isinstance(v, (list, dict)) else
               (int(v) if isinstance(v, bool) else v) for k, v in fields.items()}}
    names = sorted(cols)
    conn.execute(f"INSERT INTO candidate_profile (id, version, {', '.join(names)}) "
                 f"VALUES (1, 1, {', '.join('?' for _ in names)})",
                 [cols[n] for n in names])
    conn.commit()


def bootstrap_confirmed_db(path) -> str:
    """A fresh database whose stored profile is confirmed and sets nothing: a pass over it
    runs both stages."""
    dbfile = bootstrap_db(path)
    conn = db.connect(dbfile)
    write_profile(conn)
    conn.close()
    return dbfile


def store_settings(dbfile, **columns) -> None:
    """Set columns of the one `runtime_settings` row, as the web does; the others stay."""
    conn = db.connect(str(dbfile))
    conn.execute("INSERT OR IGNORE INTO runtime_settings (id) VALUES (1)")
    for name, value in columns.items():
        conn.execute(f"UPDATE runtime_settings SET {name}=? WHERE id=1", (value,))
    conn.commit()
    conn.close()


def run_pass(dbfile, *, env=None, **columns) -> None:
    """One pass on the stored settings, after storing `columns` (a provider, a cap)."""
    store_settings(dbfile, **columns)
    run.run_once(db_path=str(dbfile), env=env or {})


def seed_new(conn, ids, *, description=None):
    over = {"description": description} if description is not None else {}
    db.upsert_postings(conn, [make_posting(i, **over) for i in ids], now=NOW)


def all_postings(conn):
    """Every stored posting, oldest first."""
    return conn.execute("SELECT * FROM job_postings ORDER BY id ASC").fetchall()


def link_application(conn, posting_id: int) -> int:
    """Link a new application to the posting, as Mark Applied does in the web."""
    app = conn.execute(
        "INSERT INTO applications (company_name, job_title, date_applied, status) "
        "VALUES ('Acme', 'Role', '2026-06-04', 'Applied')").lastrowid
    conn.execute("UPDATE job_postings SET application_id=? WHERE id=?", (app, posting_id))
    conn.commit()
    return app


# --- requests-style HTTP fakes (for adapter fetch() wrappers) -------------

class FakeResponse:
    """Mimics a requests.Response: json()/text + a raise_for_status that can
    raise an injected exception (to exercise error propagation). Also exposes
    the redirect-shaped surface (`status_code`, `headers`, `is_redirect`, and `request`/`raw` for cookies) that
    `util.get_redirect_safe` inspects, defaulted to a plain 200 non-redirect."""

    def __init__(self, payload=None, *, text="", raise_exc=None,
                 status_code=200, headers=None, is_redirect=False):
        self._payload = payload
        self.text = text
        self._raise_exc = raise_exc
        self.status_code = status_code
        self.headers = headers or {}
        self.is_redirect = is_redirect
        self.request = self.raw = None

    def raise_for_status(self):
        if self._raise_exc is not None:
            raise self._raise_exc

    def json(self):
        return self._payload


class FakeSession:
    """Records get/post calls and returns configured FakeResponse(s).

    Pass `payload`/`text` for the body, or `raise_exc` to make raise_for_status
    raise, for the common one-response case. For a redirect chain, pass
    `responses` — a list of FakeResponse to return in order, one per call
    (get_redirect_safe re-validates and re-requests per hop). Inspect `.calls`
    (list of (METHOD, url, kwargs)) to assert URL/params, e.g. to prove an
    unsafe redirect target was never requested.
    """

    def __init__(self, payload=None, *, text="", raise_exc=None, responses=None):
        self._payload = payload
        self._text = text
        self._raise_exc = raise_exc
        self._responses = list(responses) if responses is not None else None
        self.calls = []

    def _resp(self, method, url, kwargs):
        self.calls.append((method, url, kwargs))
        if self._responses is not None:
            return self._responses.pop(0)
        return FakeResponse(self._payload, text=self._text, raise_exc=self._raise_exc)

    def get(self, url, **kwargs):
        return self._resp("GET", url, kwargs)

    def post(self, url, **kwargs):
        return self._resp("POST", url, kwargs)
