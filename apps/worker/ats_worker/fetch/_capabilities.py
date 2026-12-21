"""What an adapter can do, declared once, by the adapter: its module-level `CAPABILITIES`.

`fetch/__init__.py` derives the `*_SOURCES` sets from these, and the orchestration layer
selects by membership, never by a board's name (test_no_source_specific_logic). A module
without a declaration, or with a capability that is not here, fails at import;
tests/test_capabilities.py holds each declaration to what the adapter's `fetch` takes.

`fetch_one`, `has_listings` and `recheck_id` are not repeated here: an adapter that
defines one has it.
"""
from __future__ import annotations

from dataclasses import dataclass

# What a stub gate can answer besides `hydrate`: `drop` omits the posting, `discard`
# returns it with no detail call.
STUB_VERDICTS = frozenset({"drop", "discard"})
# How far one external id reaches: `platform`, one posting whatever the company; `company`,
# two companies can share it, or nothing shows that they cannot.
ID_SCOPES = frozenset({"platform", "company"})


@dataclass(frozen=True, kw_only=True)
class StubGate:
    """`fetch` accepts `keep`, a predicate that judges each list stub before its detail
    call: the two-step (N+1) adapters, where skipping that call is the dominant saving.
    Being gated is also what lets run_fetch count listed stubs and lost details."""

    # The verdicts that skip the detail call. Any other verdict hydrates.
    honours: frozenset[str]
    # The list stub proves the posting is live, so a stub the gate saw (dropped or not)
    # counts as observed on the board. False when only a posting that came back does.
    observes: bool
    # `fetch` also accepts `now`, the injected clock, because the stub dates itself in
    # relative prose.
    needs_now: bool = False

    def __post_init__(self):
        if not self.honours or self.honours - STUB_VERDICTS:
            raise ValueError(f"stub gate verdicts must be of {sorted(STUB_VERDICTS)}, "
                             f"got {sorted(self.honours)}")


@dataclass(frozen=True, kw_only=True)
class Capabilities:
    # A successful `fetch` accounts for EVERY listed id, in the returned postings or
    # through the stub gate, so an id missing from it is absent from the board, and
    # repeated absence can close a stored posting (pipeline.run_fetch). False for a list
    # that can be short without raising. Required: each adapter says why beside it.
    absence_closes: bool
    # `fetch` accepts `complete`, a set it fills with every id the board listed, and only
    # when it knows this list to be whole (_paged.whole_list). A stored posting missing from a
    # filled set is absent, as with `absence_closes`; an empty set proves nothing.
    reports_complete: bool = False
    stub_gate: StubGate | None = None
    # `fetch` accepts `inactive`, a list it appends the external_id of each listed posting
    # whose detail explicitly reports it closed: not a failed detail.
    reports_inactive: bool = False
    # `fetch` can be asked for the description of one stored posting: its gate honours the
    # verdict `last` (hydrate, after every other posting), and it accepts `textless`, a list it
    # appends the external_id of each such posting whose detail the board answered and that
    # has no description there: asking again gets no more. A detail call that failed, or was
    # not made, appends nothing.
    reports_textless: bool = False
    # `fetch` accepts `stopped`, a list it appends the exception that ended the board
    # early, returning the postings it had walked instead of raising. The caller records
    # that error as the board's health and counts no absence from the short list.
    reports_stop: bool = False
    # `fetch` accepts `browser`: with browser sources on, a board whose list answers plain HTTP
    # with the bot wall is read through its own page in Chromium instead.
    walled_by_browser: bool = False
    # What an id listed by two boards proves (`fetch.same_posting`), one of ID_SCOPES. None: not
    # known, and it is taken for one posting, which can only keep a posting open.
    id_scope: str | None = None
    # The postings can carry a posted date. False: never, so the age limit does not apply, and the
    # Sources tab says so. For a recipe source it is the recipe that maps one or not. A last-updated
    # or a closing date is not a posted date.
    posted_dates: bool = True

    def __post_init__(self):
        if self.id_scope is not None and self.id_scope not in ID_SCOPES:
            raise ValueError(f"id_scope must be of {sorted(ID_SCOPES)}, got {self.id_scope!r}")
