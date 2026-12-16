"""The evaluation model (A16, #317) as a transition table: what one stored posting is after
some confirmed passes, for every way the requirements stage and triage can go.

  (a) triage runs on every confirmed pass and its keep or skip is the verdict;
  (b) triage cannot run on a pass (stage skipped, dead provider, a provider outage for
      part of the pass, caps, an uncountable charge): the posting stays in progress, and
      the pass counts no attempt;
  (c) triage fails for good: a deterministic failure at once, or three counted failed
      attempts. The posting is kept, its triage row `given_up` with the reason.

A requirements cut is final and never reaches triage; a posting closed at the source is
not evaluated while it stays closed. The provider is a fake: no call leaves the process.
"""
from __future__ import annotations

from decimal import Decimal

import pytest

from ats_worker import db, pipeline
from ats_worker.triage import TriageError
from tests._helpers import bootstrap_db, make_posting

FAILS = {"provider_error", "provider_unavailable", "invalid_response", "request_too_large",
         "unknown_charge"}
# Modes that need a backlog behind the target posting (extra postings stored with it).
BACKLOG = {"once then fails": 4, "down then recovers": 2}


def _pass(conn, i: int, *, triage: str, cut: bool, calls: list, limit=None,
          tail: bool = True) -> dict | None:
    """One confirmed pass at the stage level. A fresh posting (`ctl<i>`) is stored on
    every pass and triage answers it keep, so a pass with a live provider lands a verdict.
    `triage` is what happens to the target posting `p`: keep, skip, a TriageError
    category, `dead` (every call fails), `skipped` (the stage does not run), `once then
    fails` (the pass's first call succeeds, every later one fails on the request) or `down
    then recovers` (the provider is down for the pass's first two calls).

    With `tail`, a retried posting (`tail<i>`) is queued last and triage answers it keep:
    a verdict after `p`, so a failure of `p`'s own request is proven to be its own."""
    now = f"2026-06-{i + 4:02d}T08:00:00.000Z"
    db.upsert_postings(conn, [make_posting(f"ctl{i}")] + ([make_posting(f"tail{i}")] if tail else []),
                       now=now)
    pipeline.run_requirements(
        conn, now=now, extract=None, backend="codex", model="m", effort="medium", limit=None,
        requirements_fn=lambda p: {"requirements": {}, "disqualified": cut and p["external_id"] == "p"})
    if triage == "skipped":
        return None
    if tail:  # a retry attempted last far ahead: the error queue serves it after `p`
        tid = conn.execute("SELECT id FROM job_postings WHERE external_id=?",
                           (f"tail{i}",)).fetchone()[0]
        db.save_triage(conn, tid, state="provider_error", verdict=None, reasons=None,
                       result=None, error_category="provider_unavailable", model="m",
                       cost_usd="0", now="2099-01-01T00:00:00.000Z")

    n = len(calls)

    def assess(posting):
        ext = posting["external_id"]
        calls.append(ext)
        if triage == "once then fails" and len(calls) > n + 1:
            raise TriageError("provider_error")
        if triage == "down then recovers" and len(calls) <= n + 2:
            raise TriageError("provider_unavailable")
        if triage == "dead" or (ext == "p" and triage in FAILS):
            raise TriageError("provider_error" if triage == "dead" else triage)
        verdict = "cut" if ext == "p" and triage == "skip" else "kept"
        return {"verdict": verdict, "reasons": [], "result": {}, "cost_usd": "0"}
    return pipeline.run_triage(conn, now=now, triage_fn=assess, model="m", limit=limit,
                               max_usd=Decimal("Infinity"), candidate=None)


def _target(conn) -> tuple:
    row = conn.execute(
        "SELECT p.verdict, j.state, j.failed_attempts, j.error_category, j.reasons_json "
        "FROM job_postings p LEFT JOIN triage_verdicts j ON j.job_posting_id=p.id "
        "WHERE p.external_id='p'").fetchone()
    return tuple(row)


@pytest.mark.parametrize("name,triage,passes,cut,closed,expected,p_calls", [
    # (a) triage runs and its verdict is final.
    ("a keep", "keep", 1, False, False, ("kept", "complete", 0, None, "[]"), 1),
    ("a skip", "skip", 1, False, False, ("cut", "complete", 0, None, "[]"), 1),
    ("a is final", "keep", 3, False, False, ("kept", "complete", 0, None, "[]"), 1),
    # (b) triage could not run: in progress, no attempt counted, however many passes.
    ("b stage skipped", "skipped", 4, False, False, ("in_progress", None, None, None, None), 0),
    ("b dead provider", "dead", 4, False, False,
     ("in_progress", "provider_error", 0, "provider_error", None), 4),
    ("b unknown charge", "unknown_charge", 4, False, False,
     ("in_progress", "provider_error", 0, "unknown_charge", None), 4),
    # (b) the provider's fault while other postings get verdicts: never an attempt.
    ("b provider unavailable", "provider_unavailable", 4, False, False,
     ("in_progress", "provider_error", 0, "provider_unavailable", None), 4),
    ("b down then recovers", "down then recovers", 4, False, False,
     ("in_progress", "provider_error", 0, "provider_unavailable", None), 4),
    # (b) one verdict, then a run of failures as long as the breaker: a dead backend.
    ("b succeeds once, then fails", "once then fails", 4, False, False,
     ("in_progress", "provider_error", 0, "provider_error", None), 4),
    # (c) a deterministic failure keeps the posting at once, with the reason.
    ("c too large", "request_too_large", 1, False, False,
     ("kept", "given_up", 1, "request_too_large", '["triage_given_up"]'), 1),
    # (c) the same posting failing on three passes where triage ran.
    ("c two failures wait", "provider_error", 2, False, False,
     ("in_progress", "provider_error", 2, "provider_error", None), 2),
    ("c three failures keep", "provider_error", 3, False, False,
     ("kept", "given_up", 3, "provider_error", '["triage_given_up"]'), 3),
    ("c invalid answers", "invalid_response", 3, False, False,
     ("kept", "given_up", 3, "invalid_response", '["triage_given_up"]'), 3),
    ("c is final", "provider_error", 5, False, False,
     ("kept", "given_up", 3, "provider_error", '["triage_given_up"]'), 3),
    # A requirements cut is final and never reaches triage.
    ("requirements cut", "keep", 2, True, False, ("cut", None, None, None, None), 0),
    # Closed at the source before it was evaluated: not evaluated while it stays closed.
    ("closed", "keep", 2, False, True, ("in_progress", None, None, None, None), 0),
])
def test_transition_table(tmp_path, name, triage, passes, cut, closed, expected, p_calls):
    conn = db.connect(bootstrap_db(tmp_path / "e.db"))
    # The backlog first: `p` is queued right after the pass's fresh posting.
    db.upsert_postings(conn, [make_posting(f"q{j}") for j in range(BACKLOG.get(triage, 0))]
                       + [make_posting("p")],
        now="2026-06-04T07:00:00.000Z")
    if closed:
        conn.execute("UPDATE job_postings SET source_state='closed' WHERE external_id='p'")
        conn.commit()
    calls: list = []
    for i in range(passes):
        _pass(conn, i, triage=triage, cut=cut, calls=calls)
    assert _target(conn) == expected, name
    assert calls.count("p") == p_calls, name


def test_a_requirements_pass_alone_is_never_a_verdict(tmp_path):
    """Keep without triage is gone: passing the requirements leaves the posting in
    progress until triage judges it."""
    conn = db.connect(bootstrap_db(tmp_path / "e.db"))
    _pass(conn, 0, triage="skipped", cut=False, calls=[])
    assert conn.execute("SELECT verdict FROM job_postings").fetchone()[0] == "in_progress"


def test_a_closed_posting_that_reopens_is_evaluated(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "e.db"))
    db.upsert_postings(conn, [make_posting("p")], now="2026-06-04T07:00:00.000Z")
    conn.execute("UPDATE job_postings SET source_state='closed' WHERE external_id='p'")
    conn.commit()
    _pass(conn, 0, triage="keep", cut=False, calls=[])
    db.upsert_postings(conn, [make_posting("p")], now="2026-06-05T07:00:00.000Z")  # listed again
    _pass(conn, 1, triage="keep", cut=False, calls=[])
    assert _target(conn)[:2] == ("kept", "complete")


def test_an_old_posting_is_evaluated(tmp_path):
    """No evaluation window: a posting dated years back is judged like any other."""
    conn = db.connect(bootstrap_db(tmp_path / "e.db"))
    db.upsert_postings(conn, [make_posting("p", posted_at="2020-01-01")],
                       now="2026-06-04T07:00:00.000Z")
    _pass(conn, 0, triage="skip", cut=False, calls=[])
    assert _target(conn)[:2] == ("cut", "complete")


def test_a_deferred_posting_counts_no_attempt(tmp_path):
    """A cap that stops the stage before the posting is reached is case (b)."""
    conn = db.connect(bootstrap_db(tmp_path / "e.db"))
    db.upsert_postings(conn, [make_posting("p")], now="2026-06-04T07:00:00.000Z")
    for i in range(4):
        # The newest posting is first in the queue: ctl<i> takes the one slot.
        tally = _pass(conn, i, triage="provider_error", cut=False, calls=[], limit=1)
        assert tally["deferred"] >= 1
    assert _target(conn)[:3] == ("in_progress", None, None)


def test_the_tally_names_what_waits(tmp_path):
    conn = db.connect(bootstrap_db(tmp_path / "e.db"))
    db.upsert_postings(conn, [make_posting("p"), make_posting("q")],
                       now="2026-06-04T07:00:00.000Z")
    calls: list = []
    tally = _pass(conn, 0, triage="provider_error", cut=False, calls=calls)
    assert (tally["kept"], tally["errors"], tally["given_up"], tally["waiting"]) == (3, 1, 0, 1)


def test_a_failure_run_as_long_as_the_breaker_stops_the_stage_after_a_verdict(tmp_path):
    """The breaker trips on consecutive failures whatever succeeded earlier, and the
    run that tripped it counts no attempt."""
    conn = db.connect(bootstrap_db(tmp_path / "e.db"))
    db.upsert_postings(conn, [make_posting(f"q{j}") for j in range(9)],
                       now="2026-06-04T07:00:00.000Z")
    calls: list = []
    tally = _pass(conn, 0, triage="once then fails", cut=False, calls=calls, tail=False)
    assert (tally["kept"], tally["errors"], tally["stopped"]) == (1, pipeline._BREAKER_LIMIT,
                                                                  "breaker")
    assert tally["deferred"] == 10 - 1 - pipeline._BREAKER_LIMIT
    assert conn.execute("SELECT max(failed_attempts) FROM triage_verdicts").fetchone()[0] == 0


def test_a_short_failure_run_between_verdicts_counts(tmp_path):
    """Request failures with a verdict after them are the postings' own: counted."""
    conn = db.connect(bootstrap_db(tmp_path / "e.db"))
    db.upsert_postings(conn, [make_posting("p")], now="2026-06-04T07:00:00.000Z")
    _pass(conn, 0, triage="provider_error", cut=False, calls=[])
    assert _target(conn)[2] == 1


def test_a_lone_failure_at_the_tail_counts_nothing_and_waits(tmp_path):
    """No verdict after it proves the provider was alive: retried on every pass (one call
    each), never given up, shown waiting."""
    conn = db.connect(bootstrap_db(tmp_path / "e.db"))
    db.upsert_postings(conn, [make_posting("p")], now="2026-06-04T07:00:00.000Z")
    calls: list = []
    for i in range(4):
        tally = _pass(conn, i, triage="provider_error", cut=False, calls=calls, tail=False)
        assert tally["waiting"] == 1
    assert _target(conn) == ("in_progress", "provider_error", 0, "provider_error", None)
    assert calls.count("p") == 4
