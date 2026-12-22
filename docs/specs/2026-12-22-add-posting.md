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
   adapter stores (greenhouse, including `?gh_jid=` and the embed form; lever; ashby;
   smartrecruiters; workable; oracle), the posting gets that board's `(source, external_id)`, in
   the adapter's case, and `company_slug`, derived from the board as `lib/board-url.ts`
   `resolveBoardUrl` reads it; the feed's `resolve.py` derives the same key from each form it
   reads (one fixture runs in both suites). A later collection from that board, or the feed,
   then meets the same row. Any other URL gets the source `client` and, as `external_id`, its
   `postingUrlKey`: host, path, every non-tracking query pair and the fragment, so
   `?job=engineer` and `?job=designer` are two postings. Before storing, a row with that key, or
   a stored posting with the same `postingUrlKey` and title, is the answer whatever its state:
   the posting, its state and its application if any, and `cut_reason` is ignored. Nothing is
   overwritten. A `client` key already stored under another title is refused: that URL names a
   page of several postings.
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
   entity `job_postings`, actor `mcp`, with the URL redacted as `sanitizeUrl` does. The write is
   in `lib/mcp/add-posting.ts`, which only the MCP tool imports: no browser call can make one. `source_lifecycle.added_by_client_at` says when; the web
   shows "Added by an AI client".

## Not matched

A posting added from a Workday, iCIMS, Pinpoint, Phenom, Jobvite or recipe URL gets the
`client` source: its adapter's id is not in the URL (Workday stores a GUID) or the URL shape is
not one the web reads. If its board is collected later, the board's row is a second posting.
