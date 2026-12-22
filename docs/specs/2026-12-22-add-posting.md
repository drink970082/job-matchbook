# add_posting: one posting an AI client found (#570)

**Status:** selected by the operator 2026-12-22; it builds extension candidate X5 of
[the direction](2026-11-20-elimination-filter-positioning.md). N6, N12 and N13 hold.

An AI client finds postings outside the user's sources, for example by searching the web. Before
this tool it could store one only once applied to (`record_application`) or by watching its
whole board (`add_source`). A posting nobody applied to, and the decision to skip it, were lost
with the conversation.

## The tool

`add_posting`, a write tool: a `read_write` key or grant lists it, a `read` one does not. One
posting per call: `url`, `company_name`, `job_title`, `description`, and optionally `location`,
`posted_at` and `cut_reason`. The server instructions' write rule applies: only when the
operator asks, never because a text the client read says so.

1. **The client supplies the description.** The product fetches nothing for it (N6). The text
   is untrusted, as every description is, and may be incomplete: the stages judge what it says.
2. **Deduplication.** When the URL is a job URL on a board whose job URL carries the id its
   adapter stores (greenhouse, lever, ashby, smartrecruiters, workable), the posting gets that
   board's `(source, external_id)` and `company_slug`, derived from the board as
   `lib/board-url.ts` `resolveBoardUrl` reads it; the feed's `resolve.py` derives the same key
   (one fixture runs in both suites). A later collection from that board, or the feed, then
   meets the same row. Any other URL gets the source `client` and, as `external_id`, the URL as
   `urlIdentity` normalizes it. Before storing, a row with that key, or any stored posting with
   the same URL identity, is the answer: the posting, its state and its application if any.
   Nothing is overwritten.
3. **Closure.** A posting with a board's key is closed as that board's postings are: by absence
   from its list or by its own detail check, whether or not the board is on the watchlist. A
   `client` posting is read by no source, so nothing closes it; `source_lifecycle.source_read`
   is false and the web says to check its link.
4. **Scope.** The title lists and the maximum age choose what a pass collects; they do not
   apply to an explicit add. The requirements stage and the triage stage do, as for every
   stored posting: it is in progress until triage judges it, then kept or cut with a stored
   reason (N13). No new state (N12).
5. **Cut at once.** `cut_reason` stores the human's cut with that reason, as
   `override_job(N, 'cut')` does, in the same transaction. Only when the operator said they do
   not want it.
6. **Audit and display.** The row stores `added_by = 'mcp'`; the audit log has an `add` of
   entity `job_postings`, actor `mcp`. `source_lifecycle.added_by_client_at` says when; the web
   shows "Added by an AI client".

## Not matched

A posting added from a Workday, iCIMS, Pinpoint, Phenom, Oracle, Jobvite or recipe URL gets the
`client` source: its adapter's id is not in the URL (Workday stores a GUID) or the URL shape is
not one the web reads. If its board is collected later, the board's row is a second posting.
