# Closure coverage: research note (#329)

Research only: nothing here is built until the operator decides (#329, DEC-6). Figures are
from the operator's live database read-only on 2026-12-04 (14 passes, 2026-11-21 to
2026-12-04) and 11 plain GETs made the same day with the identity each adapter already
uses (no login, no proxy, no changed user agent). Live probing is the operator's call
under #329; these were authorized by the session brief and are listed in the last section.

## Where closure stands

"Remaining set" = verdict `kept`, not closed, no application: 864 postings.

| Board type | Closure path | Kept, open | Not on a list since 2026-12-02 |
|---|---|---|---|
| greenhouse, ashby, workable, lever, pinpoint | absence from 3 lists | 174 | 59 |
| workday, smartrecruiters, oracle, jobvite | per-id recheck | 117 | 95 |
| custom | none | 532 | 183 |
| phenom | none | 28 | 20 |
| icims | none | 13 | 0 |
| browser | none (all 5 boards disabled since 2026-10-30) | 0 | - |

"Not on a list" is `source_last_seen_at`; for a board whose list is complete, a posting
not seen for three passes is one absence-closure would close.

## Why the per-id recheck is inconclusive

Over the 14 passes `run_expire` checked 700 rows: 7 closed, 19 found, 674 inconclusive.
Every inconclusive row's stored category accounts for it exactly:

| Cause | Rows | What the check got back |
|---|---|---|
| Workday `http_429` | 616 | Cloudflare "Security Check - Enable JavaScript and cookies to continue", status 429, no `Retry-After` |
| Workday `http_403` | 37 | not probed; presumably the same wall |
| SmartRecruiters `incomplete_content` | 21 | a 200 with `"active": false`; `fetch_one` returns None, read as inconclusive |

1. **The Workday 429 is a bot wall, not a rate limit.** The first request of the day to
   three tenants (micron, cisco, mlp), hours after the pass, got the same 429 HTML
   challenge page from `server: cloudflare`. The same wall fails the watchlist list call:
   26 of 28 Workday boards record `http_429` as their health on every pass since
   2026-11-21, and their stored rows are re-observed only through the feed. The #273 pacer
   (shipped 2026-11-22) cannot help: spacing and `Retry-After` compliance do not answer a
   JavaScript challenge, and the 429 share is flat across all 14 passes.
2. **SmartRecruiters reads its own closed signal as unknown.** `active: false` is an
   explicit "closed" from the posting's own endpoint; the manual refresh path
   (`fetch_one_observation`) already writes it as closed, `run_expire` does not.
3. **The queue starves the sources whose check works.** The queue orders by
   `COALESCE(source_last_check_attempted_at, updated_at, '')`, then id. 3,513 open rows
   have never been attempted and sort first by id; 3,300 of them are Workday. The next
   batch is 49 Workday rows and 1 oracle row. Oracle, whose 404 is honest, closed 6 of
   the 9 rows it ever checked; 82 oracle and all 6 jobvite rows have never been checked.

## Per board type

### iCIMS (245 open, 13 kept): a clean per-id signal

- **Signal:** the job page answers HTTP **410** once the posting is gone. Probed: two
  stale rows on two tenants (careers-sig, globalcareers-msci) returned 410; a row listed
  that morning returned 200 with `div.iCIMS_JobContent`. `run_expire`'s `_gone` already
  closes on 410.
- **Cost:** one GET per row checked, inside the existing 50-row budget.
- **Failure modes:** a 200 interstitial or a bot wall reads as found or inconclusive, never
  as closed: only 404/410 closes. A tenant that answered 410 for a live job would close it
  wrongly; not observed.
- **Absence instead:** still unsafe; the list stops on the first page with no parsed cards.
- **Recommendation: implement** an iCIMS `fetch_one` (the detail page the adapter already
  hydrates from), so `run_expire` picks iCIMS up. It needs the queue fix below, or it waits
  behind 3,300 Workday rows. Adding `fetch_one` also makes iCIMS a `DETAIL_SOURCES` member
  for the feed's detail path; check that route before building.

### SmartRecruiters (150 open, 19 kept): fix the misread

- **Signal:** `active: false` on the detail endpoint (21 rows in 14 passes), plus a real
  404 (1 closed).
- **Recommendation: implement:** `run_expire` closes an explicitly inactive posting, the
  rule the refresh path already uses. False-closure risk is low: the field is the board's
  own statement, and a relisted posting reopens through the list. A paused requisition
  also reads `active: false`; it cannot be applied to while paused.

### Workday (3,968 open, 82 kept): needs an operator decision

- **Signal that would work:** the CXS detail returns a JSON 404 for a missing `/job/` path
  (checked live 2026-11-23, BACKLOG). With a working list, absence keyed by `externalPath`
  (which the stored `job_url` ends in; `recheck_id` already derives it) would also be
  complete, since `paged_details` raises on a failed page and stops at `total`.
- **Why nothing works today:** both paths sit behind the Cloudflare challenge for this
  client. Whether the wall keys on the `python-requests` user agent or on the address is
  unknown; finding out means sending a changed identity, which principle 8 lists as a smell
  and N6 rules out as evasion. The `custom` and `browser` adapters already send
  `BROWSER_UA` by default, so the repo's line is not the user agent as such; it is
  changing identity to get past a refusal.
- **Operator decision:** (a) accept Workday as uncloseable from this host and say so
  (board health already names `http_429`; the docs should call it a wall, not a rate
  limit), or (b) authorize one measured test of a standing, non-rotating user agent for
  Workday and decide from the result whether that is inside N6. Either way, stop spending
  the recheck budget on it (next item).

### Recheck queue (all per-id sources): implement

- **Recommendation: implement** a per-source share of the 50-row budget (round robin by
  source, or skip a source for the rest of the pass once its host is cooling in the
  pacer). Over the 14 passes one walled source took 96% of the checks; oracle and jobvite, whose
  checks are honest, get almost none. No closure rule changes, so no new false-closure
  risk.

### Custom (5,500 open, 532 kept): needs an operator decision per board

- **Signal:** absence from a complete list. Whether a recipe's list is complete is a fact
  about that board, not about the `custom` executor, and the stale counts show why it
  cannot be assumed:

| Board | Paging | Open / last listed before 12-02 | Complete? |
|---|---|---|---|
| tiktok, bytedance | offset + total | 1,038 / 148; 218 / 33 | likely; total is readable |
| apple | page + total | 1,548 / 145 | likely; a stale row probed is a soft 404 (200, "Page not found") |
| janestreet, deshaw | one document | 153 / 0; 50 / 9 | likely |
| ibm | offset + total, sorted by pageviews | 736 / 345 | doubtful: an unstable sort pages past live rows |
| amazon | offset + total, keyword- and country-filtered search | 745 / 197 | no: leaving the filter is not closing |
| oracle (custom), amd, higher.gs.com | one capped page (200, 100, 250) | 341 / 220; 165 / 107; 506 / 264 | no: older open roles fall off the cap |

  Closing by absence on the last group would close live postings on every pass: they are
  exactly the boards with the most unseen rows.
- **Per-id instead:** no generic signal. Apple serves a 200 soft 404, D.E. Shaw a 200
  client-rendered shell; a per-recipe "gone" marker is possible but brittle.
- **Recommendation: operator decision**, on the shape PROGRESS already names: a
  recipe-level `complete_list: true` opt-in, set per board by whoever onboards it, plus a
  mechanical guard that counts no absence unless the pass read the recipe's `total` and
  collected that many unique ids (a recipe with no `total_path` would rely on the opt-in
  alone). False-closure risk sits in the opt-in: a wrong `true` closes live jobs on
  every pass. The guard catches truncation and unstable paging, not a filtered search.

### Phenom (847 open, 28 kept): keep never-closed for now

- **Signal:** absence would be possible on a pass that is not `stopped` and walked the
  search's `data.count`; `run_fetch` already refuses absence from a stopped board.
- **Why not yet:** Qualcomm stops on a 403 deep in pagination on every live pass, so it
  would never close anyway. Microsoft answered `position_details` for a stale id and for a bogus
  id alike with 429 "Please try again later" at mid-day, and only 13 of its 396 open rows
  have been listed since 2026-12-02. That is either mass closure or an incomplete list, and these data
  cannot tell which.
- **Recommendation: keep never-closed**; reopen if a measurement over several passes
  shows Microsoft's walked count equal to `data.count`, then add phenom to
  `ABSENCE_CLOSURE_SOURCES` with a walked-equals-count guard.

### Browser (284 open, 0 kept): keep never-closed

All five browser boards are disabled on this instance, so none has been listed since
2026-10-30. When enabled, the list ends on a render that timed out or was walled, and the
detail pages sit behind the same walls (Citadel's Cloudflare). No safe signal.

## Recommendations

| Type | Recommendation | False-closure risk |
|---|---|---|
| iCIMS | implement: per-id recheck, 410/404 closes | low (measured 410 vs 200) |
| SmartRecruiters | implement: `active: false` closes in `run_expire` | low (board's own field; relist reopens) |
| Recheck queue | implement: per-source share of the budget | none (no rule change) |
| Workday | operator: accept the wall, or authorize one identity test | n/a until a signal gets through |
| Custom | operator: per-board `complete_list` opt-in + total guard | in the opt-in; capped and filtered recipes must stay out |
| Phenom | keep never-closed; measure completeness first | high today (Microsoft list state unknown) |
| Browser | keep never-closed | n/a (no signal) |

## Live requests made

Workday CXS list POST: micron (2), cisco, mlp. iCIMS job pages: careers-sig (2),
globalcareers-msci. Apple job page (1). Microsoft `position_details` (2). D.E. Shaw job
page (1). Each once, at mid-day, outside the worker's pass.
