"""Closure detection (#230): a posting its board stops listing becomes
source_state='closed' after 3 consecutive successful, non-empty list fetches.

PRINCIPLES 3: only a positive "the complete list does not contain it" closes. A failed
or empty fetch never counts, and a posting a local filter dropped is still listed.
"""
from __future__ import annotations

import pytest

from ats_worker import db, pipeline
from ats_worker.fetch import (ABSENCE_CLOSURE_SOURCES, REPORTS_COMPLETE_SOURCES, STUB_GATE_SOURCES,
                              fetch_company, fetch_one_company, same_posting, workday)
from ats_worker.requirements import candidate_hash
from tests._helpers import NOW, FakeResponse, insert_boards, make_posting

PASS_TIMES = [f"2026-06-0{d}T08:00:00.000Z" for d in range(5, 10)]


def _row(conn, ext, source="greenhouse"):
    return conn.execute("SELECT * FROM job_postings WHERE source=? AND external_id=?",
                        (source, ext)).fetchone()


def _board(source="greenhouse", slug="acme"):
    return [{"source": source, "slug": slug, "name": "Acme"}]


def _seed(conn, ids, source="greenhouse", slug="acme"):
    db.upsert_postings(conn, [make_posting(i, source=source, company_slug=slug)
                              for i in ids], now=NOW)


def _lister(listings):
    """fetch_fn serving one listing per pass; an Exception entry raises."""
    it = iter(listings)

    def fetch_fn(source, slug, name, **kw):
        nxt = next(it)
        if isinstance(nxt, Exception):
            raise nxt
        return [make_posting(i, source=source) for i in nxt]
    return fetch_fn


def _passes(conn, fetch_fn, n, *, board=None, title_filter=None, **kw):
    for now in PASS_TIMES[:n]:
        pipeline.run_fetch(conn, _board(**(board or {})), title_filter, now=now,
                           fetch_fn=fetch_fn, **kw)


def test_dropped_id_closes_after_third_successful_pass_not_second(db_path):
    conn = db.connect(db_path)
    _seed(conn, ["kept", "gone"])
    fetch_fn = _lister([["kept"]] * 3)

    _passes(conn, fetch_fn, 2)
    assert _row(conn, "gone")["source_state"] == "available"
    _passes(conn, fetch_fn, 1)
    assert _row(conn, "gone")["source_state"] == "closed"
    assert _row(conn, "kept")["source_state"] == "available"
    # Closure is source state, not the verdict.
    assert _row(conn, "gone")["verdict"] == "in_progress"


def test_failed_and_empty_fetches_do_not_advance_the_count(db_path):
    conn = db.connect(db_path)
    _seed(conn, ["kept", "gone"])
    fetch_fn = _lister([["kept"], RuntimeError("boom"), [], ["kept"], ["kept"]])

    _passes(conn, fetch_fn, 4)
    assert _row(conn, "gone")["source_state"] == "available"
    assert _row(conn, "gone")["source_absent_count"] == 2
    _passes(conn, fetch_fn, 1)
    assert _row(conn, "gone")["source_state"] == "closed"


def test_relisting_resets_the_count_and_reopens(db_path):
    conn = db.connect(db_path)
    _seed(conn, ["kept", "flaky"])
    fetch_fn = _lister([["kept"], ["kept"], ["kept", "flaky"], ["kept"], ["kept"]])

    _passes(conn, fetch_fn, 3)
    assert _row(conn, "flaky")["source_absent_count"] == 0
    _passes(conn, fetch_fn, 2)
    assert _row(conn, "flaky")["source_state"] == "available"

    conn.execute("UPDATE job_postings SET source_state='closed' WHERE external_id='flaky'")
    pipeline.run_fetch(conn, _board(), None, now=PASS_TIMES[4],
                       fetch_fn=lambda *a, **k: [make_posting("flaky")])
    row = _row(conn, "flaky")
    assert (row["source_state"], row["source_last_seen_at"]) == ("available", PASS_TIMES[4])


def test_other_boards_of_the_same_source_are_untouched(db_path):
    conn = db.connect(db_path)
    _seed(conn, ["kept"])
    _seed(conn, ["elsewhere"], slug="other")
    _passes(conn, _lister([["kept"]] * 3), 3)
    assert _row(conn, "elsewhere")["source_state"] == "available"
    assert _row(conn, "elsewhere")["source_absent_count"] == 0


def test_max_age_dropped_posting_is_still_stamped_seen(db_path):
    conn = db.connect(db_path)
    _seed(conn, ["fresh", "old"])

    def fetch_fn(source, slug, name, **kw):
        return [make_posting("fresh", posted_at="2026-06-01"),
                make_posting("old", posted_at="2026-01-01")]

    _passes(conn, fetch_fn, 3, max_age_days=30)
    row = _row(conn, "old")
    assert row["source_state"] == "available"
    assert row["source_last_seen_at"] == PASS_TIMES[2]
    assert row["source_absent_count"] == 0


# Whether a stored posting whose stub the filters drop is seen on the board: by the stub, on
# the sources that `observes`; on smartrecruiters by its detail call, which a stored open posting
# still gets (#557).
STUB_SEEN = {"icims": True, "phenom": True, "custom": True, "browser": True,
             "smartrecruiters": True, "oracle": True}


def test_every_stub_gated_source_states_whether_a_dropped_stub_is_seen():
    # A wrong `observes` raises nothing, so a new gated adapter must be added above. Not
    # workday: its real stub carries no id, so its declaration has no effect.
    assert set(STUB_SEEN) == STUB_GATE_SOURCES - {"workday"}


@pytest.mark.parametrize("source, seen", STUB_SEEN.items())
def test_stub_gate_dropped_stub_is_still_listed(db_path, source, seen):
    # A title-excluded posting is never hydrated, so run_fetch never
    # sees it in the returned list, only through the gate. It must still count as listed.
    # smartrecruiters hydrates it instead: its list keeps postings whose detail says they are closed.
    conn = db.connect(db_path)
    _seed(conn, ["eng", "sales"], source=source)

    def fetch_fn(source, slug, name, keep=None, **kw):
        stubs = [make_posting("eng", source=source, job_title="Engineer"),
                 make_posting("sales", source=source, job_title="Sales Rep")]
        return [s for s in stubs if keep(s) != "drop"]

    _passes(conn, fetch_fn, 3, board={"source": source},
            title_exclude=["sales"])
    row = _row(conn, "sales", source=source)
    assert row["source_state"] == "available"
    assert (row["source_last_seen_at"] == PASS_TIMES[2]) is seen


@pytest.mark.parametrize("source", ["workday", "smartrecruiters", "phenom", "browser",
                                    "icims", "custom", "oracle"])
def test_sources_without_a_complete_id_list_never_close_by_absence(db_path, source):
    # workday stubs carry no stored id (jobReqId, not the GUID) and its detail failure
    # drops the row; smartrecruiters also drops on detail failure; phenom salvages a
    # throttled board as a short list; browser pagination ends on a render that timed
    # out; icims ends on the first page with no parsed cards; a custom recipe may fetch
    # one capped page; oracle drops on detail failure too. None of those lists proves absence
    # by itself: smartrecruiters, oracle and custom say, per pass, when theirs does
    # (`complete`). workday, smartrecruiters, phenom and oracle are also covered by
    # run_expire's per-id check.
    assert source not in ABSENCE_CLOSURE_SOURCES
    conn = db.connect(db_path)
    _seed(conn, ["kept", "gone"], source=source)
    _passes(conn, _lister([["kept"]] * 5), 5, board={"source": source})
    row = _row(conn, "gone", source=source)
    assert (row["source_state"], row["source_absent_count"]) == ("available", 0)
    # A returned id is still a positive observation.
    assert _row(conn, "kept", source=source)["source_last_seen_at"] == PASS_TIMES[4]


def test_a_board_stopped_early_counts_no_absence(db_path, monkeypatch):
    # A board that stops paginating keeps its walked pages, but the ids on the pages it
    # never fetched are not absent: its list must count nothing toward closure.
    monkeypatch.setattr(pipeline, "REPORTS_STOP_SOURCES", frozenset({"greenhouse"}))
    conn = db.connect(db_path)
    _seed(conn, ["kept", "unfetched"])

    def fetch_fn(source, slug, name, stopped=None, **kw):
        stopped.append(RuntimeError("stopped early"))
        return [make_posting("kept", source=source)]

    _passes(conn, fetch_fn, 3)
    row = _row(conn, "unfetched")
    assert (row["source_state"], row["source_absent_count"]) == ("available", 0)
    assert _row(conn, "kept")["source_last_seen_at"] == PASS_TIMES[2]


def test_absence_closure_sources_are_complete_list_boards():
    assert ABSENCE_CLOSURE_SOURCES == {"greenhouse", "lever", "ashby", "pinpoint",
                                       "workable"}


def test_listing_scope_is_the_board_for_both_stamp_and_count(db_path):
    # Board "other" listing an id stored under board "acme" must not stamp acme's row. It does
    # prove the posting listed, so it ends a run of absences: acme's own lists start again.
    conn = db.connect(db_path)
    _seed(conn, ["kept", "shared"])
    _passes(conn, _lister([["kept"]] * 2), 2)
    db.record_board_listing(conn, "greenhouse", "other", ["shared"], now=PASS_TIMES[2],
                            count_absence=True)
    row = _row(conn, "shared")
    assert (row["source_absent_count"], row["source_last_seen_at"]) == (0, NOW)
    _passes(conn, _lister([["kept"]] * 3), 2)
    assert _row(conn, "shared")["source_state"] == "available"
    _passes(conn, _lister([["kept"]]), 1)
    assert _row(conn, "shared")["source_state"] == "closed"


def test_closed_rows_leave_the_requirements_and_triage_queues(db_path):
    conn = db.connect(db_path)
    _seed(conn, ["open", "shut"])
    conn.execute("UPDATE job_postings SET source_state='closed' WHERE external_id='shut'")
    conn.commit()
    assert [r["external_id"] for r in db.get_requirements_candidates(conn, candidate_hash(None))] == ["open"]
    for r in conn.execute("SELECT id FROM job_postings").fetchall():
        db.save_requirements(conn, r["id"], state="complete",
                          result={"requirements": {}, "disqualified": False,
                                  "disqualification_reason": "",
                                  "candidate_hash": candidate_hash(None)},
                          error_category=None, backend="ollama", model="m",
                          effort=None, evaluator_version="v", now=NOW)
    ids = [r["external_id"] for r in db.get_triage_candidates(conn, candidate_hash(None))]
    assert ids == ["open"]


# --- a list known to be whole on this pass: `complete` (#329) ------------------

def test_the_sources_that_can_know_their_list_is_whole():
    assert REPORTS_COMPLETE_SOURCES == {"smartrecruiters", "oracle", "custom"}


@pytest.mark.parametrize("source", sorted(REPORTS_COMPLETE_SOURCES))
def test_an_id_missing_from_three_whole_lists_closes(db_path, source):
    conn = db.connect(db_path)
    _seed(conn, ["kept", "lost", "gone"], source=source)
    whole = iter([True, True, False, True])

    def fetch_fn(source, slug, name, *, complete, **kw):
        if next(whole):
            complete |= {"kept", "lost"}
        return [make_posting("kept", source=source)]     # the detail of "lost" failed

    _passes(conn, fetch_fn, 3, board={"source": source})
    assert _row(conn, "gone", source)["source_absent_count"] == 2      # a list not whole counts nothing
    _passes(conn, fetch_fn, 1, board={"source": source})
    assert _row(conn, "gone", source)["source_state"] == "closed"
    lost = _row(conn, "lost", source)     # listed, so not absent; nothing proved it live, so not seen
    assert (lost["source_state"], lost["source_absent_count"], lost["source_last_seen_at"]) == ("available", 0, NOW)


def test_a_whole_list_from_a_board_stopped_early_counts_no_absence(db_path):
    conn = db.connect(db_path)
    _seed(conn, ["gone"], source="custom")

    def fetch_fn(source, slug, name, *, complete, stopped, **kw):
        complete.add("kept")
        stopped.append(RuntimeError("a wall on a detail page"))
        return []

    _passes(conn, fetch_fn, 3, board={"source": "custom"})
    assert _row(conn, "gone", "custom")["source_absent_count"] == 0


class _SmartRecruiters:
    """One board: `active` maps each listed id to what its detail says."""

    def __init__(self, active):
        self.active = active

    def get(self, url, params=None, timeout=None):
        if url.endswith("/postings"):
            return FakeResponse({"totalFound": len(self.active), "content": [
                {"id": i, "name": "Engineer"} for i in self.active] if not params["offset"] else []})
        ext = url.rpartition("/")[2]
        return FakeResponse({"id": ext, "name": "Engineer", "active": self.active[ext],
                             "jobAd": {"sections": {"jobDescription": {"text": "Build things."}}}})


def test_an_inactive_smartrecruiters_posting_closes_from_the_list_and_reopens(db_path):
    conn = db.connect(db_path)
    _seed(conn, ["on", "paused"], source="smartrecruiters")
    _seed(conn, ["paused-elsewhere"], source="smartrecruiters", slug="other")
    board = _SmartRecruiters({"on": True, "paused": False, "paused-elsewhere": False})

    def fetch_fn(source, slug, name, **kw):
        return fetch_company(source, slug, name, session=board, **kw)

    _passes(conn, fetch_fn, 1, board={"source": "smartrecruiters"})
    row = _row(conn, "paused", "smartrecruiters")
    assert (row["source_state"], row["source_last_check_outcome"], row["source_last_checked_at"]) == (
        "closed", "confirmed_closed", PASS_TIMES[0])
    assert _row(conn, "on", "smartrecruiters")["source_state"] == "available"
    assert _row(conn, "paused-elsewhere", "smartrecruiters")["source_state"] == "available"
    counts: dict = {}                      # still listed and inactive: closed once, not again
    pipeline.run_fetch(conn, _board("smartrecruiters"), None, now=PASS_TIMES[1], fetch_fn=fetch_fn, counts=counts)
    assert (counts["inactive"], counts["closed_inactive"]) == (2, 0)
    assert _row(conn, "paused", "smartrecruiters")["source_last_checked_at"] == PASS_TIMES[0]
    board.active["paused"] = True
    _passes(conn, fetch_fn, 1, board={"source": "smartrecruiters"})
    assert _row(conn, "paused", "smartrecruiters")["source_state"] == "available"


def test_an_inactive_smartrecruiters_posting_closes_from_the_re_check(db_path):
    conn = db.connect(db_path)
    _seed(conn, ["on", "paused"], source="smartrecruiters")
    board = _SmartRecruiters({"on": True, "paused": False})
    assert pipeline.run_expire(conn, now=PASS_TIMES[0], detail_fetch_fn=lambda *a: fetch_one_company(
        *a, session=board)) == 1
    assert _row(conn, "paused", "smartrecruiters")["source_state"] == "closed"
    assert _row(conn, "on", "smartrecruiters")["source_last_check_outcome"] == "found"


# --- boards off the watchlist (#329) --------------------------------------------

def test_a_board_off_the_watchlist_is_listed_once_a_pass_and_closes_by_the_same_rule(db_path):
    conn = db.connect(db_path)
    insert_boards(conn, _board(slug="watched") + _board("lever", "fed"))   # another platform's "fed"
    _seed(conn, ["w"], slug="watched")
    _seed(conn, ["on", "gone"], slug="fed")
    _seed(conn, ["quiet"], slug="emptied")
    _seed(conn, ["x"], slug="down", source="lever")
    _seed(conn, ["c"], slug="only-cut")
    _seed(conn, ["r"], slug="recipe", source="custom")
    conn.execute("UPDATE job_postings SET verdict='cut' WHERE external_id='c'")
    conn.commit()
    asked = []

    def fetch_fn(source, slug, name):
        asked.append((source, slug))
        if slug == "down":
            raise RuntimeError("down")
        return {"fed": [make_posting("on"), make_posting("never stored")], "emptied": []}[slug]

    for n, now in enumerate(PASS_TIMES[:3]):
        asked.clear()
        counts: dict = {}
        closed = pipeline.run_off_watchlist(conn, now=now, fetch_fn=fetch_fn, counts=counts)
        assert sorted(asked) == [("greenhouse", "emptied"), ("greenhouse", "fed"), ("lever", "down")]
        assert closed == (n == 2)
        assert counts == {"boards_listed": 2, "boards_failed": 1, "closed_by_absence": closed}
    state = {r["external_id"]: r["source_state"] for r in conn.execute("SELECT * FROM job_postings")}
    assert state == {"w": "available", "on": "available", "gone": "closed", "quiet": "available",
                     "x": "available", "c": "available", "r": "available"}     # nothing listed was stored
    assert _row(conn, "on")["source_last_seen_at"] == PASS_TIMES[2]


def test_a_pass_counts_one_absence_for_a_watchlist_board(db_path):
    # The feed can surface a watchlist board's posting; the board is still not listed again here.
    conn = db.connect(db_path)
    insert_boards(conn, _board())
    _seed(conn, ["kept", "gone"])
    _passes(conn, _lister([["kept"]]), 1)
    pipeline.run_off_watchlist(conn, now=PASS_TIMES[0], fetch_fn=_lister([["kept"]]))
    assert _row(conn, "gone")["source_absent_count"] == 1


@pytest.mark.parametrize("source", sorted(REPORTS_COMPLETE_SOURCES))
def test_an_id_on_a_whole_list_that_did_not_come_back_ends_its_run_of_absences(db_path, source):
    # Dropped by its title, or its detail failed: absent, absent, listed, absent is no closure.
    conn = db.connect(db_path)
    _seed(conn, ["kept", "flaky"], source=source)
    lists = iter([{"kept"}, {"kept"}, {"kept", "flaky"}, {"kept"}])

    def fetch_fn(source, slug, name, *, complete, **kw):
        complete |= next(lists)
        return [make_posting("kept", source=source)]

    _passes(conn, fetch_fn, 2, board={"source": source})
    assert _row(conn, "flaky", source)["source_absent_count"] == 2
    _passes(conn, fetch_fn, 1, board={"source": source})
    row = _row(conn, "flaky", source)
    assert (row["source_absent_count"], row["source_state"], row["source_last_seen_at"]) == (0, "available", NOW)
    _passes(conn, fetch_fn, 1, board={"source": source})
    assert _row(conn, "flaky", source)["source_state"] == "available"


@pytest.mark.parametrize("order", [("a", "b"), ("b", "a")])
def test_a_posting_another_board_of_the_source_lists_never_closes(db_path, order):
    # Two complete_list recipes that overlap: stored under "a", listed by "b" only.
    conn = db.connect(db_path)
    _seed(conn, ["shared"], source="custom", slug="a")

    def fetch_fn(source, slug, name, *, complete, **kw):
        ids = {"a": ["x"], "b": ["shared", "y"]}[slug]
        complete.update(ids)
        return [make_posting(i, source=source) for i in ids]

    for now in PASS_TIMES:
        pipeline.run_fetch(conn, [*_board("custom", order[0]), *_board("custom", order[1])], None, now=now,
                           fetch_fn=fetch_fn)
        assert _row(conn, "shared", "custom")["source_state"] == "available"


def test_a_board_the_pass_already_fetched_is_not_listed_again_when_it_leaves_the_watchlist(db_path):
    conn = db.connect(db_path)
    _seed(conn, ["kept", "gone"])       # on no watchlist row any more: removed while the pass ran
    _passes(conn, _lister([["kept"]]), 1)
    pipeline.run_off_watchlist(conn, now=PASS_TIMES[0], fetched=_board(), fetch_fn=_lister([["kept"]]))
    assert _row(conn, "gone")["source_absent_count"] == 1


def test_a_board_whose_last_posting_closed_is_still_listed_for_a_while_so_it_can_reopen(db_path):
    conn = db.connect(db_path)
    _seed(conn, ["last"])
    conn.execute("UPDATE job_postings SET source_last_seen_at='2026-04-01'")     # the worker was off
    lists = {"now": ["other"]}
    asked = []

    def off(now):
        asked.clear()
        pipeline.run_off_watchlist(conn, now=now, fetch_fn=lambda s, sl, n: asked.append(sl) or [
            make_posting(i) for i in lists["now"]])
        return _row(conn, "last")["source_state"], len(asked)

    assert [off(now) for now in PASS_TIMES[:3]] == [("available", 1), ("available", 1), ("closed", 1)]
    assert off("2026-06-21T07:00:00.000Z") == ("closed", 1)     # 14 days after the third list closed it
    assert off("2026-06-22T08:00:00.000Z") == ("closed", 0)
    lists["now"] = ["last"]
    assert off("2026-06-20T08:00:00.000Z") == ("available", 1)
    conn.execute("UPDATE job_postings SET source_state='closed',verdict='cut'")
    assert off("2026-06-20T09:00:00.000Z") == ("closed", 0)     # a cut one: nobody would see it reopen
    # Closed before closures by absence were dated: the day it was last seen counts.
    lists["now"] = ["other"]
    conn.execute("UPDATE job_postings SET verdict='kept',source_last_checked_at=NULL,source_last_seen_at='2026-06-10'")
    assert off("2026-06-24T08:00:00.000Z") == ("closed", 1)
    assert off("2026-06-25T08:00:00.000Z") == ("closed", 0)


# --- a watched board that moved to another address (#329, #559) -----------
# Its stored postings carry the old slug, which the re-check and the off-watchlist list ask.

class _Gone(Exception):
    response = FakeResponse(status_code=404)


OLD_JOB = "https://acme.wd1.myworkdayjobs.com/en-US/Old/job/Remote/Engineer_R1"
ABSENCE = ["greenhouse", "lever", "ashby", "workable", "pinpoint"]
RECHECK = {"smartrecruiters": ("acme", "acme-labs"), "workday": ("acme/wd1/Old", "acme/wd1/New"),
           "phenom": ("old.acme.com/acme.com", "new.acme.com/acme.com")}


def _stored(conn, source, slug, ext="j1", **over):
    db.upsert_postings(conn, [make_posting(ext, source=source, company_slug=slug,
                                           **{"job_url": OLD_JOB, **over})], now=NOW)


def _pass(conn, now, serve, *, alive=(), old=()):
    """One pass over the watchlist. `serve`: slug -> what its fetch does, a list of ids, or a
    function. `alive`: the slugs whose posting pages answer; any other says 404. `old`: what an
    off-watchlist list holds, or raises. Returns the slugs asked for a posting, and the tally."""
    asked, counts = [], {}

    def board(source, slug, name, **kw):
        if callable(serve[slug]):
            return serve[slug](source, **kw)
        out = [make_posting(i, source=source, company_name=name) for i in serve[slug]]
        for p in out:
            if "keep" in kw:
                kw["keep"](p)
        return out

    def one(source, slug, _key, _name):
        asked.append(slug)
        if slug not in alive:
            raise _Gone()
        return make_posting("any", source=source)

    def off(source, slug, _name):
        asked.append(slug)
        if isinstance(old, Exception):
            raise old
        return [make_posting(i, source=source) for i in old]

    boards, lists = db.get_watchlist(conn), pipeline.BoardLists()
    pipeline.run_fetch(conn, boards, None, now=now, fetch_fn=board, lists=lists)
    pipeline.run_off_watchlist(conn, now=now, fetched=boards, fetch_fn=off)
    pipeline.run_expire(conn, now=now, detail_fetch_fn=one, lists=lists, counts=counts)
    return asked, counts


def _down(*_a, **_k):
    raise RuntimeError("the board is down")


def _early(source, *, stopped, **_k):
    stopped.append(RuntimeError("throttled"))
    return [make_posting("first", source=source)]


def _stub_only(source, *, keep, **_k):
    # Dropped by its title or age, or its detail failed: the list still shows it.
    keep(workday.parse_stub({"title": "x", "externalPath": "/job/Remote/Engineer_R1"}, "Acme")
         if source == "workday" else make_posting("j1", source=source))
    return []


@pytest.mark.parametrize("old", [_Gone(), ["other"]], ids=["old address 404", "old address lists other jobs"])
@pytest.mark.parametrize("source", ABSENCE)
def test_a_moved_board_of_an_absence_source_takes_its_postings_along(db_path, source, old):
    conn = db.connect(db_path)
    _stored(conn, source, "acme")
    conn.execute("UPDATE job_postings SET source_absent_count=2")
    insert_boards(conn, _board(source, "acme-labs"))
    for now in PASS_TIMES:
        asked, _ = _pass(conn, now, {"acme-labs": ["j1"]}, old=old)
        row = _row(conn, "j1", source)
        assert (row["source_state"], row["company_slug"], row["source_absent_count"]) == ("available", "acme-labs", 0)
        assert asked == []
    for now in PASS_TIMES[:3]:
        _pass(conn, now, {"acme-labs": ["other"]}, old=old)
    assert _row(conn, "j1", source)["source_state"] == "closed"


@pytest.mark.parametrize("source", sorted(RECHECK))
def test_a_moved_board_keeps_its_postings_open_when_the_old_address_is_gone(db_path, source):
    # Every pass asks the old address nothing: listed, or its company's board was not read.
    conn = db.connect(db_path)
    was, to = RECHECK[source]
    _stored(conn, source, was)
    insert_boards(conn, _board(source, to))
    held = []
    for now, serve in zip(PASS_TIMES, [["j1"], _down, ["j1"], _early, _stub_only]):
        asked, counts = _pass(conn, now, {to: serve})
        row = _row(conn, "j1", source)
        assert (row["source_state"], row["company_slug"]) == ("available", was)     # the row does not move
        assert was not in asked
        held.append(counts["company_unread"])
    assert held == [0, 1, 0, 1, 0]
    # A list that is read and does not name it: gone at the old address too.
    _pass(conn, NOW, {to: ["other"]})
    assert _row(conn, "j1", source)["source_state"] == "closed"


@pytest.mark.parametrize("source", sorted(RECHECK))
def test_a_posting_of_a_sibling_site_outlives_the_board_that_dropped_it(db_path, source):
    # Fed from one site and listed for a while by a watched one: its own site still has it.
    conn = db.connect(db_path)
    fed, watched = RECHECK[source]
    _stored(conn, source, fed)
    insert_boards(conn, _board(source, watched))
    for now, ids in zip(PASS_TIMES, [["j1"], ["j1"], ["other"], ["other"], ["other"]]):
        asked, _ = _pass(conn, now, {watched: ids}, alive={fed})
        assert _row(conn, "j1", source)["source_state"] == "available"
        assert (fed in asked) == (ids == ["other"])


def test_a_workday_posting_with_a_new_job_path_does_not_flap(db_path):
    conn = db.connect(db_path)
    _stored(conn, "workday", "acme/wd1/Old", job_url="https://acme.wd1.myworkdayjobs.com/Old/job/Before/Title_R1")
    insert_boards(conn, _board("workday", "acme/wd1/New"))
    for now in PASS_TIMES:
        assert _pass(conn, now, {"acme/wd1/New": ["j1"]})[0] == []
        assert _row(conn, "j1", "workday")["source_state"] == "available"


@pytest.mark.parametrize("source", sorted(RECHECK))
def test_the_old_and_the_new_address_both_watched_close_nothing_the_new_one_lists(db_path, source):
    conn = db.connect(db_path)
    was, to = RECHECK[source]
    _stored(conn, source, was)
    insert_boards(conn, [*_board(source, was), *_board(source, to)])
    for now, old in zip(PASS_TIMES, [_down, ["other"], _down, ["other"], ["other"]]):
        _pass(conn, now, {was: old, to: ["j1"]})
        row = _row(conn, "j1", source)
        assert (row["source_state"], row["company_slug"], row["source_last_check_attempted_at"]) == ("available", was, None)


@pytest.mark.parametrize("source", sorted(RECHECK))
def test_a_board_that_was_not_read_holds_only_the_other_addresses_of_its_company(db_path, source):
    conn = db.connect(db_path)
    was, to = RECHECK[source]
    sibling = {"workday": "acme/wd1/Third", "phenom": "third.acme.com/acme.com"}.get(source, "third")
    other = {"workday": "zeta/wd1/Old", "phenom": "zeta.com/zeta.com"}.get(source, "zeta")
    for ext, slug, name in (("off", was, "Acme"), ("own", to, "Acme"), ("sib", sibling, "Acme"), ("z", other, "Zeta")):
        _stored(conn, source, slug, ext, company_name=name)
    insert_boards(conn, [*_board(source, to), *_board(source, sibling)])
    asked, counts = _pass(conn, NOW, {to: _down, sibling: ["other"]}, alive={was, to, sibling, other})
    assert sorted(asked) == sorted([to, sibling, other]) and counts["company_unread"] == 1
    asked, counts = _pass(conn, NOW, {to: [], sibling: ["other"]}, alive={was, to, sibling, other})
    assert was not in asked and counts["company_unread"] == 1      # an empty list proves nothing


@pytest.mark.parametrize("source", sorted(RECHECK))
def test_a_stub_of_another_address_shows_the_posting_and_reopens_it_where_it_proves_it_live(db_path, source):
    conn = db.connect(db_path)
    was, to = RECHECK[source]
    _stored(conn, source, was)
    insert_boards(conn, _board(source, to))
    _pass(conn, PASS_TIMES[1], {to: _stub_only})
    assert _row(conn, "j1", source)["source_last_seen_at"] == PASS_TIMES[1]
    conn.execute("UPDATE job_postings SET source_state='closed'")
    _pass(conn, PASS_TIMES[2], {to: _stub_only})
    row = _row(conn, "j1", source)
    # smartrecruiters lists paused postings too: only a detail tells.
    assert row["source_state"] == ("closed" if source == "smartrecruiters" else "available")
    assert row["source_last_seen_at"] == PASS_TIMES[1 if source == "smartrecruiters" else 2]


def test_an_inactive_smartrecruiters_posting_is_not_spared_its_re_check(db_path):
    conn = db.connect(db_path)
    _stored(conn, "smartrecruiters", "acme", "own")
    _stored(conn, "smartrecruiters", "old", "paused")
    insert_boards(conn, _board("smartrecruiters", "acme"))

    def fetch_fn(source, *, keep, inactive, **_k):
        for i in ("own", "paused"):
            keep(make_posting(i, source=source))
        inactive.append("paused")
        return []                       # "own" lost its detail: it may be paused as well
    assert sorted(_pass(conn, NOW, {"acme": fetch_fn}, alive={"acme"})[0]) == ["acme", "old"]


def test_watched_boards_that_overlap_do_not_trade_rows(db_path):
    conn = db.connect(db_path)
    _seed(conn, ["shared"], slug="a")
    insert_boards(conn, [*_board(slug="a"), *_board(slug="b")])
    for now in PASS_TIMES:
        _pass(conn, now, {"a": ["shared"], "b": ["shared"]})
        assert _row(conn, "shared")["company_slug"] == "a"


def test_only_a_watchlist_board_takes_over_a_posting(db_path):
    conn = db.connect(db_path)
    _seed(conn, ["fed"], slug="old")
    # An off-watchlist list, the feed's store, and a board removed while the pass ran.
    pipeline.run_off_watchlist(conn, now=NOW, fetch_fn=lambda *a: [make_posting("fed")])
    db.upsert_postings(conn, [make_posting("fed", company_slug="new")], now=NOW)
    pipeline.run_fetch(conn, _board(slug="new"), None, now=NOW, fetch_fn=lambda *a: [make_posting("fed")])
    assert _row(conn, "fed")["company_slug"] == "old"


@pytest.mark.parametrize("source, slug, name, same", [
    ("greenhouse", "other", "Other", True),               # one id space for the platform
    ("smartrecruiters", "other", "Other", True),
    ("pinpoint", "other", "Other", False), ("pinpoint", "other", " ACME ", True),
    ("workday", "acme/wd5/New", "Other", True),           # the same tenant
    ("workday", "other/wd1/Jobs", "Other", False),
    ("phenom", "b.com/ACME.com", "Other", True),          # the same domain
    ("phenom", "a.com/other.com", "Other", False)])
def test_an_id_that_two_companies_can_share_needs_the_same_company(source, slug, name, same):
    was = {"workday": "acme/wd1/Jobs", "phenom": "a.com/acme.com"}.get(source, "acme")
    row = {"source": source, "company_slug": was, "company_name": "Acme"}
    assert same_posting(row, slug, name) is same


@pytest.mark.parametrize("off_watchlist", [False, True])
def test_another_companys_posting_with_the_same_pinpoint_id_does_not_hold_one_open(db_path, off_watchlist):
    conn = db.connect(db_path)
    _stored(conn, "pinpoint", "acme", "7")
    _stored(conn, "pinpoint", "zeta", "8", company_name="Zeta")
    boards = [*_board("pinpoint", "acme"), {"source": "pinpoint", "slug": "zeta", "name": "Zeta"}]
    insert_boards(conn, boards[:1] if off_watchlist else boards)
    for now in PASS_TIMES[:3]:
        _pass(conn, now, {"acme": ["other"], "zeta": ["7", "8"]}, old=["7", "8"])
    assert _row(conn, "7", "pinpoint")["source_state"] == "closed"


@pytest.mark.parametrize("source, was, to", [
    ("workday", "acme/wd1/Jobs", "zeta/wd1/Jobs"), ("phenom", "acme.com/acme.com", "zeta.com/zeta.com")])
def test_another_companys_list_does_not_spare_a_posting_its_re_check(db_path, source, was, to):
    conn = db.connect(db_path)
    _stored(conn, source, was)
    insert_boards(conn, [{"source": source, "slug": to, "name": "Zeta"}])
    assert _pass(conn, NOW, {to: _stub_only})[0] == [was]
    assert _row(conn, "j1", source)["source_state"] == "closed"
