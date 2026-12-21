# Closure coverage: research note (#329)

**Status:** approved by the operator on 2026-12-21: options A to E, G and H below. A takes no
cut posting at all. Those are built (SPEC section 7.1); the figures below are from before
them. K is rejected. F waits until iCIMS answers again and its 410 is measured
once more; I and J wait for a week of passes under #400 and #401.

Figures are from the operator's live database, read-only, on 2026-12-18: 29 passes, 2026-11-21 to
2026-12-18. The worker that ran them predates the bot-wall rules of #400 (no stored check
carries `bot_wall`); the first pass under them, and under #401's browser read of walled
Workday boards, is 2026-12-19. Live requests were plain GETs with the adapters' own client,
listed at the end. Board types only; no company is named.

## Where closure stands

The remaining set (state `kept`) by the path that can close it:

| Path | Board types | Share of the remaining set |
|---|---|---|
| absence from 3 complete lists | greenhouse, ashby, lever, workable, pinpoint on the watchlist | 11% |
| per-id recheck (`run_expire`) | workday, oracle, smartrecruiters, jobvite | 15% |
| none | custom | 58% |
| none | icims | 4% |
| none | phenom | 4% |
| none | absence types off the watchlist (feed-ingested) | 8% |
| none | browser (all boards disabled; none kept) | 0% |

No stored posting lacks a `company_slug`, so legacy rows are not a case on this instance.
Three quarters of the remaining set sits on a path that never closes, and, as the next
section shows, the recheck path has not closed or even checked any kept posting either.

## Why the per-id recheck is inconclusive

The recheck is `pipeline.run_expire`; it writes `job_postings.source_last_check_*` through
`db.mark_source_closed`, `record_check_found`, `record_check_inconclusive` and
`mark_walled`. (`board_checks` is unrelated: it is the add-a-board check.) Over the 29
passes it made 50 checks a pass: 94% inconclusive, 4% found, 2% closed. By each checked
row's latest outcome:

| Board type, outcome, category | Share of rows checked |
|---|---|
| workday, inconclusive, `http_429` | 82% |
| workday, inconclusive, `http_403` | 10% |
| workday, found | 3% |
| smartrecruiters, inconclusive, `incomplete_content` | 2% |
| workday, closed | 1% |
| oracle, closed / found | 1% |

Four causes, in order of weight:

1. **The queue never reaches a kept posting.** `db.get_recheck_candidates` takes every
   open, unapplied row of the four types, whatever its state, never-checked first by id.
   Cut postings are 92% of those rows and the oldest ids, so the 50 checks go to them:
   **no kept posting on a recheck type has ever been checked** (0 of the workday, oracle,
   smartrecruiters and jobvite kept rows). Closing a cut posting changes nothing the user
   reads.
2. **Workday answers with a bot wall.** The 429s are the Cloudflare challenge page; 21 of
   the 28 Workday watchlist boards record it as their list health, and most off-watchlist
   rows' checks meet it as well. A Workday stale row re-probed on 2026-12-18 got the same page
   (`is_bot_wall` true). From 2026-12-19 `run_expire` asks a walled host once and passes
   its rows over as `bot_wall`, at most ten walls a pass on top of the 50, and a host the
   fetch already met costs nothing. That frees the budget for the other types; it does not
   close a walled Workday posting.
3. **SmartRecruiters' own "closed" reads as unknown.** See below.
4. **Workday's JSON 403 may be a closed signal.** On a tenant with no wall, two rows absent
   from its list answered `403 {"errorCode":"S22","message":"permission denied"}` (JSON,
   not Cloudflare), and a row listed that day answered 200. `run_expire` stores this as
   `http_403`, inconclusive. Three requests on one tenant prove nothing; the BACKLOG's
   "JSON 404 for a missing path" is what a path that never existed gets.

## Per board type

### SmartRecruiters: two paths, neither closes

- **Signals:** the detail endpoint's `active: false`, and absence from the list, which
  carries `totalFound` and pages by offset. On the one watchlist board the list now holds
  one posting (`totalFound` 1); none of the board's stored open rows is on it, and the two
  probed answered 200 with `active: false`.
- **The conflict:** the list path (`run_fetch`) counts such a posting as `inactive`, "its
  detail says closed", in the pass record and marks it neither seen nor closed; the
  recheck gets `None` from `fetch_one` for the same payload and stores
  `incomplete_content`, inconclusive. One fact, two readings, no closure.
- **Cost:** none extra: both paths already make the call.
- **Failure modes:** a paused requisition also reads `active: false`; it cannot be applied
  to while paused, and a relisted posting reopens through the list.

### iCIMS: a per-id status, unverified today

- **Signal:** the job page. On 2026-12-04 two stale rows answered **410** and a listed row
  200 with `div.iCIMS_JobContent`. On 2026-12-18 every request to all three tenants
  answered **504** (the search page and a stale job page alike), and the last pass
  recorded `http_5xx` on all three boards; the 410 rule could not be rechecked.
- **Cost:** one GET per posting, inside the recheck budget, after adding an iCIMS
  `fetch_one` (which also routes iCIMS feed listings through the detail path).
- **Failure modes:** a 504 or a bot wall is inconclusive, never closed; only 404/410
  close. Absence stays unsafe: the list stops at the first page with no parsed cards, so a
  200 interstitial reads as the end of the board.

### Phenom: a per-id status; absence is unsafe

- **Signal:** `position_details` answered HTTP 404 (`status: 404`) for a row absent from
  the list, on both boards, and 200 with a description for a listed row. `phenom._text`
  already reads that 404 as "not there".
- **Why not absence:** the last pass listed 10% and 28% of the two boards' stated
  `data.count`, and both boards' health reads `ok`. A throttled search page past the first
  returns an empty page, which ends `_paged.paged_details` as if the board were complete
  and puts nothing in `stopped`. Cold, the page after one board's cut-off answered 200
  with ten positions. 63% of the open phenom rows have not been listed for three passes.
- **Cost:** one GET per posting, inside the budget, after adding a phenom `fetch_one`.
- **Failure modes:** a throttled detail (429/403) is inconclusive. The silent truncation is
  a defect on its own (fail loud): it hides that the board was not read.

### Workday: walled, and one unread status

- **Plain HTTP:** no signal through the wall, by decision (N6, principle 8).
- **Through the browser (#401):** a walled watchlist board's list is read in Chromium from
  2026-12-19. Its list is complete when `paged_details` reaches `total`, but absence cannot
  key on it today: the stub carries `externalPath`, not the stored GUID, and a stub is
  never marked seen, so a posting the gate drops (by age, say) reads as unlisted while it
  is live. Today 76% of the kept Workday watchlist rows read as unlisted, mostly because
  their boards were walled and not read at all. Keying absence on the path, which `recheck_id`
  already reads off the stored `job_url`, would make it usable. Routing the recheck
  through the same page is the other option; it costs a Chromium page per walled tenant.
- **Off the watchlist:** 77% of the kept Workday rows came from the feed, across many
  tenants, each needing its own browser page; no cheap path.
- **Unwalled tenants:** the S22 403 above, unmeasured.

### Custom: absence, per board

- **Signal:** absence from a list known to be complete. Whether it is complete is a fact
  about the recipe. Open rows not listed for three passes, per watchlist board:

| Recipe list | Boards | Not listed for 3 passes |
|---|---|---|
| paged, with `total_path` | 5 | 10% to 21% |
| one capped page, a `total_path` the page exceeds | 1 | 81% |
| one page, no total, capped | 2 | 58%, 81% |
| one document holding the whole board | 2 | 1%, 5% |

  The paged boards' shares look like ordinary turnover; the capped ones are the cap.
  `custom.fetch` raises on a failed page but stops on a page with nothing new, so a short
  200 mid-walk ends the list without an error.
- **Per id:** no generic signal. Probed one stale and one listed row on four boards: one
  answered a real 404 against a 200; one a 200 "page not found" page; one a 202 with an
  empty body after a redirect for both rows (a challenge, which nothing answers); one a
  client-rendered shell of the same size for both. A "not found" text marker also matched
  a live page's boilerplate.
- **Cost of absence:** none; the list is already read.
- **Failure mode:** a wrong "complete" closes live postings on every pass.

### Browser

All five boards are disabled; no posting on them is kept. When enabled, the list ends on a
render that timed out or was walled, and the detail pages sit behind the same walls. No
safe signal.

### Feed-ingested postings off the watchlist

- **Absence types (greenhouse, ashby, lever, workable):** 8% of the remaining set, on
  about 90 boards. Each board's whole list is one call, the same call the watchlist makes,
  so listing these boards once a pass and counting absence costs about one request per
  board. Greenhouse and Lever also have public per-id endpoints that 404 (documented, not
  probed); Ashby and Workable do not.
- **The feed's own flag:** the feed marks a listing `active: false`, and
  `feed.prefilter` drops it unread. It is the curator's claim, not the board's; as a
  closure signal it would be a new kind of trust.
- **Recheck types off the watchlist** are in the recheck queue already, with the queue
  problem above.

## Options

| Option | Cost | False-closure risk |
|---|---|---|
| A. Queue order: kept first, then in progress, then cut | a query change | none (no rule changes) |
| B. SmartRecruiters: `active: false` closes, on both paths | small | low: the board's own field; relisting reopens |
| C. SmartRecruiters: absence from a list that reached `totalFound` | small | low |
| D. Phenom `fetch_one`; its 404 closes in the recheck | one adapter function | low (measured 404 vs 200 on both boards) |
| E. Phenom: a throttled page past the first goes to `stopped` | small | none; makes truncation visible |
| F. iCIMS `fetch_one`; 404/410 close | one adapter function | low, once the 410 is re-measured |
| G. Custom: per-recipe `complete_list` opt-in, guarded by collected unique ids = `total` | schema field, onboard-board skill, guard | in the opt-in; capped boards must stay out |
| H. Off-watchlist absence boards: list them once a pass and count absence | ~1 call per board per pass | low, same rule as the watchlist |
| I. Workday: absence keyed by `externalPath` on browser-read lists | moderate | low if the list reached `total` |
| J. Workday: measure the S22 403 before reading it as closed | a few passes of logging | none until adopted |
| K. Feed `active: false` closes a stored posting | small | medium: a third party's claim |

## Recommendation

Build A, B, C, D and E now: none needs a judgement about a board, and A alone is why no
kept posting has been rechecked. Then F once iCIMS answers again and its 410 is
re-measured, and H. Take G as an operator decision with the guard, starting with the
paged boards that read a `total`. Measure J and the effect of #400/#401 on the queue over a
week of passes before I. Do not build K.

## Decisions for the operator

1. Should the recheck put kept postings first (A), and spend nothing on cut postings at
   all, or only less?
2. SmartRecruiters `active: false` as closed (B): is a paused requisition closed enough?
3. Custom boards (G): adopt the per-recipe opt-in, and who sets it (the onboard-board
   skill, or by hand per board)?
4. Feed-ingested boards off the watchlist (H): spend about one request per board per pass
   to close them?
5. Feed `active: false` (K): keep it out, as recommended?

## Not verified

- iCIMS's 410: every iCIMS host answered 504 on 2026-12-18.
- Workday's S22 403 as a closed signal: one tenant, three requests.
- Why the phenom walk stopped early on the last pass (no worker log is kept); the measured
  facts are the listed share and the `ok` health.
- What #400 and #401 do to the queue and to Workday listing: no pass has run under them.
- Greenhouse and Lever per-id 404s: from their documentation, not probed.

## Live requests made (2026-12-18)

All plain GETs, at least 21 s apart per host, with the client each adapter uses:
SmartRecruiters list (1) and detail (2); phenom search (3) and detail (4) over two hosts;
iCIMS search (3) and job pages (3) over three tenants; custom job pages (8) over four
boards; Workday CXS detail (5) over at most three tenants, one of them walled. No login, no proxy,
no browser, no changed identity.
