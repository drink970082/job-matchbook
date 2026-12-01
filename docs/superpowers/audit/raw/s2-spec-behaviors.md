# Stage 2: SPEC section 9 "Behaviors and invariants" against the code

Zone: `docs/SPEC.md` lines 2134-2534 (prose and bullets; the traceability table from
line 2535 is another reviewer's). Criterion: `docs/superpowers/specs/2026-11-20-elimination-filter-positioning.md`
(N1-N13, X1-X7, lines 68-88). Read-only: no code or document was changed, no test, pass,
provider or database was run or queried.

Conventions: `S:` is a `docs/SPEC.md` line. Worker paths are under `apps/worker/ats_worker/`,
web paths under `apps/web/src/` unless a longer path is given. Status is one of MATCH,
DIFFERS, GONE, UNDECIDABLE. `MATCH (IMPLICIT)` means the code obeys the claim and nothing
enforces it. The N/X column names a direction line the paragraph collides with; it is
filled even when the row is MATCH (SPEC = code, both differ from the direction).

Not done: the MCP twins of the web summary helpers (`_source_lifecycle_summary`,
`_screen_summary`) were not read line by line; no adapter beyond smartrecruiters was
opened in full; measured figures that need a provider run are UNDECIDABLE.

---

## Pipeline state machine (S:2141-2213)

Covers the diagram, the source-refresh paragraph, "Postings for you", the Discovered Jobs
funnel, the `removed` / `expired` bullets, stage gating, evaluate-once, concurrency, `now`.

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| 1 | 2144-2145 | fetch inserts `new`, verdict pending, or `discarded` with a requirements result on a gate miss | MATCH | db.py:43-53, 93-99; pipeline.py:158-163, 219-232 | - | Runs before the confirmation gate (run.py:235 vs 303) and with no window test |
| 2 | 2146 | feed inserts `new` through the same gate | MATCH | pipeline.py:567-568 | - | |
| 3 | 2147-2148 | screen: new, pending, in window; result in job_screenings; verdict discarded, or keep without triage | MATCH | db.py:404-424, 519-522; pipeline.py:897-902; run.py:327-333 | N8 | SPEC = code, both != direction |
| 4 | 2141-2157 | (omission) the diagram has no confirmation-gate or fetch-only condition on screen and triage | DIFFERS | run.py:292-296, 303-311; db.py:283-286 | - | Screen and triage run only on a confirmed, non-fetch-only pass; age-out runs regardless (run.py:283) |
| 5 | 2149-2150 | jev: new, pending, passed; verdict keep/skip; `--jev` only | MATCH | db.py:530-557, 602-603; pipeline.py:742-798; run.py:327, 339-349 | N8 | Also needs the window (db.py:546, 555) and profile triage text (run.py:327); `request_too_large` is never retried (db.py:552-554) |
| 6 | 2151 | age-out: pending outside the window becomes `not_evaluated`, lifecycle unchanged | MATCH | db.py:449-459; run.py:283-287; pipeline.py:733-739 | N13 | Runs on fetch-only and unconfirmed passes too |
| 7 | 2152-2155 | expire: new/scored/notified on detail sources; 404/410 closes; 50 per pass; least recently checked first; other errors left alone | MATCH | pipeline.py:581-642; db.py:611-625, 806-814 | - | "left alone" = stamped inconclusive (db.py:817-827); scored/notified are dead selectors |
| 8 | 2156 | `removed` is terminal; the retired bulk Remove wrote it | MATCH | no writer in apps/web/src or ats_worker (grep); guards lib/job-actions.ts:180, 344, 379; lib/action-helpers.ts:85 | - | |
| 9 | 2158-2159 | `scored`, `notified`, `failed` written by nothing; still read by web and MCP | MATCH | no writer (grep); readers db.py:621, 628-630; lib/triage-summary.ts:28-31; mcp/read_repository.py:346-359 | N1 (weak) | `score_detail` of such rows is still returned (lib/job-actions.ts:268, 284) |
| 10 | 2141 | heading "Pipeline state machine (`pipeline.py`)": lifecycle transitions happen in pipeline.py | DIFFERS | db.py:50 is the worker's only `pipeline_status` write; `applied` and back to `new` are web writes (lib/job-actions.ts:381; lib/action-helpers.ts:87; lib/application-actions.ts:213) | - | Every diagram row ends in `new` or "unchanged"; the real transitions are on `verdict` and `source_state`; `applied` is not in the diagram |
| 11 | 2161-2163 | refresh selects smartrecruiters rows in new/failed/discarded/expired, no fit assessment, no application link; limit 25 | MATCH | db.py:628, 633-655; run.py:161-169; pipeline.py:645-658 | - | No `source_state` filter: closed rows are selected too |
| 12 | 2164 | only a matching SmartRecruiters id with `active=false` confirms closure | MATCH | fetch/smartrecruiters.py:118-133; db.py:738-745 | - | |
| 13 | 2164-2166 | a valid active payload updates company/title/location/JD and revision; assessments and verdict stay | MATCH | db.py:746-776 | - | Also `job_url`; stamps a revision into legacy `score_detail` and job_screenings (db.py:675-693) |
| 14 | 2166-2167 | timeouts, blocks, 404/410, malformed and incomplete payloads are inconclusive | MATCH | fetch/smartrecruiters.py:106-148; pipeline.py:667-672; db.py:731-737 | - | Opposite rule to run_expire, where 404/410 on the same endpoint closes (pipeline.py:622-624) |
| 15 | 2167-2168 | every source write rechecks identity and eligibility in a transaction | MATCH | db.py:722-729 | - | |
| 16 | 2168-2169 | refresh changes no lifecycle, application, notes or history, and calls no model | MATCH | db.py:731-776; pipeline.py:648-692 | - | |
| 17 | 2170-2173 | normal ingestion filters SmartRecruiters `active=false` at the adapter; no close, no seen-time advance; SmartRecruiters only | MATCH | fetch/smartrecruiters.py:71-73, 89-90, 197-200; fetch/__init__.py:46-55; pipeline.py:116-117, 150-152 | - | |
| 18 | 2175-2176 | `for_you` (default) is stage keep: still new, not closed, effective status keep | MATCH | lib/job-actions.ts:132-142, 179-181 | N12 | A posting with an unlinked application stays in it |
| 19 | 2176-2178 | without triage the worker stores keep once the hard requirements pass | MATCH | db.py:521-522; run.py:327, 350-353 | N8 | SPEC = code, both != direction |
| 20 | 2178-2179 | `getJobsMode` (target role or custom triage context) only picks the line above the list | MATCH | lib/job-actions.ts:146-158; components/JobsView.tsx:161-165; app/jobs/page.tsx:9 | - | Ignores whether the worker runs `--jev`: the line can say "Postings triage marked keep" when no triage ran |
| 21 | 2179-2180 | nav badge counts for_you rows first fetched in the last 24h | MATCH | lib/job-actions.ts:304-311; components/AppShell.tsx:19 | - | |
| 22 | 2180 | `postedSince` is a local-day cutoff for 1/7/30 and bounds `posted_at` | MATCH | components/DiscoveredJobsTable.tsx:66-69, 88-92, 116; lib/job-actions.ts:57-59, 183 | - | |
| 23 | 2180-2181 | the only sort is newest posted | MATCH | lib/job-actions.ts:17, 37, 230 | - | Complies with N3 |
| 24 | 2181-2182 | the web never lists filtered-out postings; MCP keeps the full picture | MATCH | components/JobsView.tsx:16, 46 and components/DiscoveredJobsTable.tsx:99-119 never send `stage`; lib/job-actions.ts:179-181; mcp/read_repository.py:250, 1179-1183 | N12 | SPEC = code, both != direction. MCP default `shown` also hides skip and discarded |
| 25 | 2184 | every posting except `removed` is in exactly one stage, evaluated in SQL before paging and count | MATCH (IMPLICIT) | lib/job-actions.ts:138-139, 180-182, 251-256; lib/job-stages.ts:15 | N12 | No constraint on `verdict`: an unexpected string becomes its own unnamed stage |
| 26 | 2184 | `closed` first; else `other` when not new; else the effective status (five values) | MATCH | lib/job-actions.ts:138-139 | N12 | Seven stages; skip and discarded are separate states |
| 27 | 2184 | effective status = override decision, else stored verdict; one CASE in web and MCP; fixture-pinned | MATCH | lib/job-actions.ts:132; mcp/read_repository.py:243; apps/worker/tests/fixtures/effective-status-cases.json | - | |
| 28 | 2184 | override is not bound to the content revision; keep rescues a requirements discard into "for you" | MATCH | lib/job-actions.ts:132, 142, 402-433; app/api/v1/jobs/[id]/triage/route.ts:6-8; mcp/server.py:491-504 | - | No web control sends keep (components/JobsView.tsx:140 sends skip; :149 only restores a prior override) |
| 29 | 2184 | `all` lists every stage; stages back the parity tests and the MCP routes' `{stage: 'all'}` | MATCH | lib/job-actions.ts:182; app/api/v1/jobs/[id]/applied/route.ts:8 | - | |
| 30 | 2184 | each row shows the profile version its verdict was judged under | MATCH | lib/job-actions.ts:135, 246, 289; components/DiscoveredJobsTable.tsx:153-155 | - | |
| 31 | 2184 | unknown lifecycle statuses, including Object-prototype names, are shown as stored | GONE | no component renders `pipeline_status` as text (only components/JobDetailModal.tsx:252, 257); unknown -> stage `other` (lib/job-actions.ts:138), summary `needs_review` (lib/triage-summary.ts:213-215) | - | The value is returned raw and never displayed |
| 32 | 2184 | list and count query job_postings directly; no fit-derived scans | MATCH | lib/job-actions.ts:169-172, 231-258 | - | |
| 33 | 2184 | order is `posted_at desc, id desc` | MATCH | lib/job-actions.ts:230 | - | |
| 34 | 2184 | metadata search by default; `all_text` adds the description; `%`, `_`, `!` escaped | MATCH | lib/job-actions.ts:109-111, 184-195 | - | |
| 35 | 2184 | standalone outcomes come only from job_screenings, with the five listed rules | MATCH | lib/job-actions.ts:82-107; lib/screen-summary.ts:127-149; mcp/read_repository.py:225-237 | - | |
| 36 | 2184 | every outcome is advisory | DIFFERS | the label exists (lib/screen-summary.ts:25, 182; components/JobDetailModal.tsx:189-191) but a complete disqualified result is the final verdict `discarded` (db.py:519-520) and leaves "for you" (lib/job-actions.ts:142) | N8 | The label matches SPEC; the behavior contradicts the label |
| 37 | 2184 | legacy `score_detail.screen` is separately labeled evidence and never fabricates a standalone result | MATCH | lib/screen-summary.ts:193-205; components/JobDetailModal.tsx:208-228 | - | The top "Disqualified" banner reads legacy `score_detail.disqualified` with no legacy label (components/JobDetailModal.tsx:79, 101-109) |
| 38 | 2184 | triage summary is rule_disqualified / screen_disqualified / candidate / needs_review; same rules in web and MCP | MATCH | lib/triage-summary.ts:1-237; mcp/read_repository.py:293-362; apps/worker/tests/fixtures/job_triage_contract.json | N12 | One more user-facing state vocabulary (modal "Job triage" badge); it summarizes the requirements result, not triage |
| 39 | 2184 | candidate needs a valid pass on new/scored/notified and means retained for fit research | MATCH | lib/triage-summary.ts:31, 230-234; components/JobDetailModal.tsx:183 | - | "fit research" has no consumer; the fit scorer is removed |
| 40 | 2184 | the detail modal shows the summary's reason and provenance | MATCH | components/JobDetailModal.tsx:173-186 | - | |
| 41 | 2184 | the table and the detail modal show source state, check timing and screen freshness | DIFFERS | the table has Role, Company, Location, Posted, Actions only (components/DiscoveredJobsTable.tsx:124-131, 143-183); the modal does (components/JobDetailModal.tsx:135-171) | - | |
| 42 | 2184 | a failed latest attempt does not overwrite the last confirmed state or time | MATCH | db.py:731-737, 817-827 | - | |
| 43 | 2184 | result JSON is projected into a bounded summary; JD not rendered in the table; modal reads the stored description | MATCH | lib/screen-summary.ts:40-41, 77-84, 151-191; components/JobDetailModal.tsx:231-241 | - | |
| 44 | 2184 | `created_at` is discovery time; assessment time is never presented as source freshness | MATCH | components/JobDetailModal.tsx:148-169, 199-204 | - | |
| 45 | 2184 | invalid dates give a null assessment time; lifecycle timestamps validated the same way; bad revisions are unknown | MATCH | lib/screen-summary.ts:86-125, 184; lib/source-lifecycle.ts:34-43, 96-98 | - | Web side verified; MCP twin not opened |
| 46 | 2184 | the view is read-only except Mark Applied and Not interested | DIFFERS | components/JobsView.tsx:6, 127-130 also links an already-recorded application (`linkApplication`) | - | S:2574 gives the full set |
| 47 | 2184 | Mark Applied revalidates the view/filter scope at the server and keeps duplicate protection and the transaction | MATCH | lib/job-actions.ts:317-325, 335-389 | - | |
| 48 | 2184 | no component of the view imports a server action (`readonly-dashboard.test.ts`) | DIFFERS | components/JobsView.tsx:4, 6 imports four job actions and `linkApplication`; the test exempts it (__tests__/readonly-dashboard.test.ts:13-23) | - | True for DiscoveredJobsTable, JobDetailModal, ActivityTab only |
| 49 | 2184 | pending or failed list requests do not show a previous page | MATCH | components/JobsView.tsx:39-66 | - | |
| 50 | 2186 | duplicate JSON members map to needs_review | MATCH | lib/triage-summary.ts:42-138; mcp/read_repository.py:274-290 | - | |
| 51 | 2188 | `removed`: nothing writes it, the worker never leaves it, the view hides it | MATCH | as row 8; lib/job-actions.ts:180 | - | |
| 52 | 2190-2191 | `expired` is a terminal legacy status, in `other`, written by nothing | DIFFERS | not terminal: link and Mark Applied refuse only removed/applied (lib/action-helpers.ts:85-87; lib/job-actions.ts:344, 379-381), delete then sets `new` (lib/application-actions.ts:211-214); refresh selects it (db.py:628) | - | "in other" and "nothing writes it" are MATCH (lib/job-actions.ts:138; grep) |
| 53 | 2191-2194 | closure is written by run_expire on 404/410 only, by 3 consecutive absences, and by the SmartRecruiters refresh | MATCH | pipeline.py:584-589, 622-624; db.py:127, 150-157, 738-745 | - | Absence closes only greenhouse/lever/ashby/pinpoint/workable (fetch/__init__.py:83-84); an empty list counts nothing (db.py:142-143) |
| 54 | 2194-2195 | a closed posting is not screened, not JEV-assessed, not rechecked, not in "Postings for you" | DIFFERS | screen, triage and expire exclude closed (db.py:404, 530-533, 622); the refresh does not (db.py:633-655, 668-672) and can reopen it (db.py:766-776) | - | Only "not rechecked" differs |
| 55 | 2195 | a later list observation reopens it | MATCH | db.py:100-108, 145-148 | - | Not through the feed for non-workday sources: stored ids are pruned before the fetch (pipeline.py:521) |
| 56 | 2196-2197 | `migrate-expired-230.mjs` turns `expired` rows into `new` + `closed` | MATCH | apps/web/prisma/migrate-expired-230.mjs:14-17 | - | Manual script |
| 57 | 2199-2201 | run_screen leaves lifecycle and fit evidence; run_expire takes only live new/scored/notified on detail sources | MATCH | db.py:489-523, 621-622 | - | |
| 58 | 2201 | a failure in one posting never aborts the batch | MATCH | pipeline.py:857-861, 912-918 (screen); 618-628 (expire); 104-215 (fetch) | - | Scoped to screen/expire/fetch. Triage stops on one `unknown_charge` (pipeline.py:783-786) and catches only JevError (pipeline.py:771-773) |
| 59 | 2201-2203 | an empty candidate block skips the model call; location and internship gates still run | UNDECIDABLE | empty model checklist: call skipped, gates run (screening/engine.py:147-151, 185); no requirement at all: candidate is None and no gate runs (profile.py:115-116; screening/engine.py:59, 68, 77) | - | The sentence fits one reading only; S:928 states the other. The contract-title gate is not named |
| 60 | 2203-2204 | provider cap 40; `--screen-unlimited` removes only the cap, keeps caching and the breaker | MATCH | run.py:138, 828-838; pipeline.py:828, 920 | - | |
| 61 | 2205-2206 | an ingest-gate discard stores its result and reason in job_screenings so the UI can explain why | MATCH | db.py:93-99, 113-122 | - | Storage only: the web never lists a discarded posting (row 24) |
| 62 | 2207 | each posting is evaluated at most once | MATCH | db.py:412-424, 543-557; apps/web/prisma/schema.prisma:77, 102 | - | |
| 63 | 2207 | ...inside the window | DIFFERS | the fetch-time gate discards a stored posting of any age (pipeline.py:158-163; db.py:93-99, no window test) | - | A 20-day-old posting is discarded at fetch; its gate-passing neighbor becomes `not_evaluated` in the same pass (run.py:283) |
| 64 | 2207-2208 | a stored verdict never leaves its value | MATCH | db.py:427-430 (`WHERE verdict='pending'`), 98, 453-455; the web never writes `verdict` (grep) | - | |
| 65 | 2208-2209 | a profile edit, content change or model change re-queues nothing | MATCH | db.py:412-424, 543-557 | - | |
| 66 | 2209 | a pending posting outside the window becomes `not_evaluated` | MATCH | db.py:449-459 | N13 | Includes screen provider-error rows and rows whose triage never completed |
| 67 | 2210-2211 | concurrent screen calls never reorder or mis-associate a write; db writes stay on the calling thread | MATCH | pipeline.py:905-932 | - | |
| 68 | 2212-2213 | `now` is injected per run (ISO-8601 UTC ms) | MATCH | run.py:128-130, 173 | - | Screen and triage rows are stamped by a per-save clock (run.py:332, 391); milliseconds are always `.000` |

## Feed ingestion (S:2215-2284)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| 1 | 2217-2219 | a feed is a transport; a listing is ingested under its board's source; dedup on (source, external_id) | MATCH | pipeline.py:444-452, 568; apps/web/prisma/schema.prisma:66 | - | |
| 2 | 2220-2221 | resolver id matches the adapter for lever, ashby, greenhouse, smartrecruiters | MATCH | feed/resolve.py:52-77; fetch/greenhouse.py:24; fetch/lever.py:25; fetch/ashby.py:24 | - | workable, jobvite and oracle also resolve (feed/resolve.py:56-57, 104-105) and are not named |
| 3 | 2222-2224 | workday resolves to the job's externalPath and is fetched per job; no keep-filter | MATCH | feed/resolve.py:204-235; pipeline.py:348-352; fetch/workday.py:119 | - | |
| 4 | 2225-2226 | listings are gated on active + category keep-list + non-explicit sponsorship before any fetch | MATCH | feed/prefilter.py:18-37; pipeline.py:461-464 | N11 (nearest) | The sponsorship drop ignores the candidate's own authorization and stores nothing. SPEC = code, both != direction |
| 5 | 2227-2229 | then the operator's title and age filters through the same `prefilter_postings` | MATCH | pipeline.py:475-482; fetch/__init__.py:149-166 | - | |
| 6 | 2229-2233 | both gates run before the resolve | MATCH | pipeline.py:465-490 | - | |
| 7 | 2233-2234 | a config-refused listing is dropped, not recorded in feed_unresolved | MATCH | pipeline.py:476-482 | - | |
| 8 | 2234-2241 | `_feed_posting_view` maps `title` and the epoch date; an absent date keeps the listing | MATCH | pipeline.py:362-380 | - | |
| 9 | 2242-2251 | the age gate runs again on the board's date before the upsert; age only; collapse check reads the unfiltered result | MATCH | pipeline.py:552-568 | - | |
| 10 | 2247-2249 | no feed row sits in the DB dated older than `max_age_days`, as on the board path | MATCH (IMPLICIT) | fetch/__init__.py:109-115; db.py:86 | - | Holds for parseable dates only: a dateless posting is kept and stored under the scrape day |
| 11 | 2252-2255 | grouped by (source, slug); stored ids skipped; only surfaced postings kept; stamped with `company_slug` | MATCH | pipeline.py:514-525, 359, 558-559 | - | |
| 12 | 2255-2258 | a raising list fetch records every surfaced id as `list_fetch_failed` | MATCH | pipeline.py:356-358, 538-545 | - | Only the not-yet-stored ids |
| 13 | 2259-2262 | an unresolvable URL is upserted into feed_unresolved, keyed on url | MATCH | pipeline.py:454-459, 491-498; db.py:329-354 | - | `no_url` and `not_on_board` listings are counted, not recorded (pipeline.py:484-486, 536-537) |
| 14 | 2262-2264 | a watchlist record outranks a feed's; a feed write to a watchlist row refreshes only `updated_at`; last feed wins | MATCH | db.py:341-353 | - | |
| 15 | 2264-2267 | a re-ingest clears the row; a watchlist or `empty_description` row is cleared when the board returns a body | MATCH | pipeline.py:175-176, 569-572; db.py:357-373 | - | |
| 16 | 2267-2268 | one bad board never aborts the batch (per-group try/except, mirroring run_fetch) | DIFFERS | only the network call is guarded (pipeline.py:320-324, 334-340, 356); the write loop has no try/except (pipeline.py:534-572); `feed_fn()` is unguarded (pipeline.py:461; run.py:248-268; feed/simplify.py:27-28) | - | A feed download error, or one row the upsert rejects, crashes the whole pass |
| 17 | 2269-2273 | detail sources fetch one job per surfaced id through `fetch_one`, per-id try/except | MATCH | pipeline.py:299-331, 348-352 | - | "external_id is exactly the resolved id" is not true of workday (fetch/workday.py:90) |
| 18 | 2274-2279 | a detail failure is recorded `detail_fetch_failed`, an invalid posting `empty_description` | MATCH | pipeline.py:317-331, 538-545 | - | |
| 19 | 2280-2281 | a source that keeps none prints a collapse warning naming the split | MATCH | pipeline.py:552-557 | - | |
| 20 | 2282-2284 | these sources are feed-only and absent from `VALID_SOURCES` | DIFFERS | `DETAIL_SOURCES` = oracle, jobvite, workday, smartrecruiters (fetch/__init__.py:67; `fetch_one` in four adapters); workday and smartrecruiters are in `VALID_SOURCES` (config.py:35-36) | - | True of oracle and jobvite only |

## Watchlist (S:2286-2331)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| 1 | 2288-2289 | the worker reads its watchlist from the DB, not config.yaml | MATCH | run.py:219; db.py:167-189 | - | |
| 2 | 2289-2291 | seeded once from config when empty; thereafter config edits are ignored | DIFFERS | re-seeds on every pass that finds the table empty (run.py:216-218) | - | Removing the last board brings the whole config list back |
| 3 | 2291 | `--import-companies` forces a re-seed; dedup on (source, slug) | MATCH | run.py:874-881; db.py:255-270; apps/web/prisma/schema.prisma:171 | - | |
| 4 | 2292-2294 | add and remove write an audit_log row (actor, full row) in the same transaction; Activity lists them | MATCH | lib/watchlist-actions.ts:18-23, 129-135, 146-150; lib/activity-actions.ts:118-119 | - | Config-seed inserts are not audited (db.py:255-270) |
| 5 | 2294-2295 | the worker never reads audit_log | MATCH | no `audit_log` in ats_worker (grep) | - | |
| 6 | 2296-2300 | run_fetch overwrites the eight `last_*` columns; ok with figures, or an error category with NULL counts; pass continues | MATCH | db.py:236-248; pipeline.py:203-215, 257-265 | - | |
| 7 | 2300-2308 | definitions of fetched, kept, new, detail_failed, desc_median | MATCH | pipeline.py:138-148, 197-203, 268-277 | - | |
| 8 | 2308-2309 | a failed health write is logged and changes nothing else | MATCH | pipeline.py:257-265 | - | |
| 9 | 2309-2310 | a browser row skipped while the flag is off is recorded `disabled` | MATCH | run.py:224-232 | - | |
| 10 | 2310-2318 | one health rule, first match, same in worker and web, fixture-pinned | MATCH | db.py:203-233; lib/board-health.ts:28-43; apps/worker/tests/fixtures/board-health-cases.json | - | |
| 11 | 2319-2325 | `add_source` and `add_watched.py` verify a known-ATS board's list once; recipe board added unfetched; web add reads `never_fetched` | MATCH | mcp/server.py:576-605; .claude/skills/onboard-board/scripts/add_watched.py:37-63, 85-97; fetch/__init__.py:195-223; lib/watchlist-actions.ts:56-62 | - | |
| 12 | 2326-2331 | a browser board is warned about, not refused; flag read from the latest pass record; URL form and `add_source` cannot add a recipe board | MATCH | lib/watchlist-actions.ts:46-54, 125-136; components/SourcesTab.tsx:95; mcp/server.py:598; app/api/v1/watchlist/route.ts:9-16 | - | |

## Web-pipeline seam (S:2333-2361)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| 1 | 2335-2336 | `getJobPostings` takes `for_you` (default), a funnel stage, or `all` | MATCH | lib/job-actions.ts:22, 53-56, 179-182 | - | |
| 2 | 2336-2337 | the retired fit score and verdicts gate nothing and are not shown | MATCH | lib/job-actions.ts:174-200; components/JobDetailModal.tsx:36-54 | N1 (weak) | Raw `score_detail` is still sent in every row (lib/job-actions.ts:268, 284); its screen half is rendered (components/JobDetailModal.tsx:209-228) |
| 3 | 2337-2338 | `bucket`, `minScore`, `cause`, `triageStatus` and the `score` sort are rejected | MATCH | lib/job-actions.ts:37, 39, 47-48, 60-62 | - | |
| 4 | 2338-2339 | every row carries stage, status, verdict, profile_version, jev {reasons, override} | MATCH | lib/job-actions.ts:244-249, 282-297 | - | |
| 5 | 2340-2342 | markJobApplied runs in a transaction; a tier 1/2 unlinked match writes nothing and is returned, unless `createNew` | MATCH | lib/job-actions.ts:336, 352-356 | - | |
| 6 | 2342-2345 | else it creates the application and sets the posting `applied` + `application_id` | MATCH | lib/job-actions.ts:334, 350, 362-386 | - | |
| 7 | 2345-2346 | application and back-link are created together or not at all | MATCH | lib/job-actions.ts:336, 378-386 | - | |
| 8 | 2348-2349 | nothing links by itself; a link is one call naming both ids | MATCH | lib/link-actions.ts:73-81; lib/action-helpers.ts:75-90 | direction 78-81 | An application recorded without its posting leaves the posting in "for you", with a hint only (lib/job-actions.ts:260, 290; components/DiscoveredJobsTable.tsx:150-152) |
| 9 | 2349-2354 | tier 1 URL identity, tier 2 normalized company + title, tier 3 picker | MATCH | lib/application-match.ts:36-57, 71-82, 97-103 | - | |
| 10 | 2354-2355 | title similarity orders tier 3 and is never a match; no date gate | MATCH | lib/application-match.ts:106-120 | - | |
| 11 | 2355-2357 | only unlinked applications and unlinked non-removed postings are matched; tier 3 cut at 5 / 50 with `more` | MATCH | lib/link-actions.ts:28-29, 50-63; lib/action-helpers.ts:65-70 | - | |
| 12 | 2358-2360 | linkApplication and `job_id` on addApplication set the link and `applied`; refuse missing, removed, linked elsewhere; same pair is a no-op | MATCH | lib/action-helpers.ts:75-90; lib/application-actions.ts:93 | - | |
| 13 | 2361 | there is no unlink action | MATCH | none in apps/web/src (grep); mcp/server.py:470-471 | - | |

## Application invariants (S:2363-2425)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| 1 | 2365-2368 | status is the latest history row by timestamp then id; `Applied` when none; recomputed in the same transaction | MATCH | lib/action-helpers.ts:31-36; lib/application-actions.ts:185, 253 | - | |
| 2 | 2369-2373 | creation writes an `Applied` row at the start of `date_applied`, clamped to now; a second row for another status | MATCH | lib/action-helpers.ts:44-53; lib/application-actions.ts:91; lib/job-actions.ts:375; lib/csv-actions.ts:197 | - | |
| 3 | 2373-2375 | the row is dated at creation; a later `date_applied` edit does not move it | MATCH | lib/application-actions.ts:132-143; apps/web/prisma/backfill-applied-history-243.mjs | - | |
| 4 | 2376-2382 | updateApplicationStatus rejects unknown values and no-ops; one transaction; noon timestamp never later than now | MATCH | lib/application-actions.ts:154-195 | - | |
| 5 | 2383-2384 | returns {status, recorded}; the UI says when they differ; API and MCP return both | MATCH | lib/application-actions.ts:191; components/ApplicationsView.tsx:112-114; mcp/server.py:486-488 | - | |
| 6 | 2385-2387 | duplicate = same normalized company and title unless both have a posting; a posting links once | MATCH (IMPLICIT) | lib/application-match.ts:61-63; lib/action-helpers.ts:82-84, 102-107 | - | "one application, one posting" is code only: the schema allows many (apps/web/prisma/schema.prisma:29, 47-48) |
| 7 | 2387-2389 | addApplication and a key-changing edit check and reject; CSV import skips | MATCH | lib/application-actions.ts:75-76, 127-131; lib/csv-actions.ts:171-176 | - | |
| 8 | 2389-2392 | markJobApplied offers the match; `createNew` records another; letterless names reject the duplicate | MATCH | lib/job-actions.ts:352-360 | - | |
| 9 | 2393-2395 | check and write share a transaction; no DB-level unique on the pair | MATCH | lib/application-actions.ts:73-95; apps/web/prisma/schema.prisma:17-30 | - | |
| 10 | 2396-2397 | deleteHistoryItem deletes and recomputes in one transaction | MATCH | lib/application-actions.ts:248-256 | - | |
| 11 | 2398-2401 | deleteApplication cascades, puts a linked `applied` posting back to `new`, leaves other statuses and `source_state` | MATCH | lib/application-actions.ts:204-219; apps/web/prisma/schema.prisma:48, 141 | - | |
| 12 | 2402-2408 | every application write is audited with one row in the same transaction; a rejected write writes none | MATCH | lib/action-helpers.ts:57-62, 89; lib/application-actions.ts:92, 144, 186, 216, 254; lib/job-actions.ts:376; lib/csv-actions.ts:198 | - | addApplication with `job_id` writes two rows (add + link) |
| 13 | 2409-2412 | KPI definitions | MATCH | lib/analytics-actions.ts:10-27 | - | `active` uses the later of `date_applied` and the latest history timestamp |
| 14 | 2413-2416 | CSV: required columns, legacy status map, unknown status/category fall back to Applied/Others, duplicates skipped | DIFFERS | a category is kept as written, only a blank becomes Others (lib/csv-actions.ts:181-183); the status half is MATCH (lib/csv-actions.ts:178-180) | - | S:2343-2344 itself calls category free-form |
| 15 | 2417-2422 | chunks of 100; a mid-import error rolls back the current chunk; re-import completes the rest | MATCH | lib/csv-actions.ts:130-208 | - | On the error the import returns a failure and stops |
| 16 | 2422-2425 | import strips the export guard apostrophe; the round trip is lossless | MATCH | lib/csv-actions.ts:29, 151-159 | - | Values are trimmed (lib/csv-actions.ts:151); `last_updated` is rewritten |

## Cross-service data invariant (S:2427-2430)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| 1 | 2427-2428 | the schema is owned by Prisma; the worker issues no DDL | MATCH (IMPLICIT) | no CREATE/ALTER/DROP in ats_worker or apps/worker/tools (grep); db.py:3 | - | No test or runtime guard for "no DDL" was found |
| 2 | 2428-2430 | `schema.sql` is kept in sync by `tools/check_schema_drift.mjs`, `make check-schema`, CI | MATCH | Makefile:68-69; .github/workflows/ci.yml:39; apps/worker/tests/test_schema_sync.py | - | |

## Failure handling and recovery limits (S:2432-2483)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| 1 | 2434-2435 | a verdict is terminal for the worker, as are legacy `failed` and `discarded`; nothing requeues them | MATCH | db.py:404, 427-430 | - | |
| 2 | 2435-2436 | no reopen path exists yet (the override rescue of a discard is #226) | DIFFERS | the override exists and outranks a discard (lib/job-actions.ts:132, 396-433; mcp/server.py:491-504; app/api/v1/jobs/[id]/triage/route.ts:6-8) | - | S:2184 says so itself |
| 3 | 2436-2437 | a wrong discard is visible under its rejected bucket with its `disqualification_reason` | GONE | no bucket in the web: `bucket` is a rejected key (lib/job-actions.ts:39, 47-48); the UI lists keep only (lib/job-actions.ts:179-181) | - | |
| 4 | 2438-2439 | `screen_posting` errs toward KEEP on any provider failure | DIFFERS | not discarded (screening/engine.py:174-178), never `keep`: stored `provider_error`, verdict stays pending (pipeline.py:864-870; db.py:519-522), then `not_evaluated` (db.py:449-459), absent from "for you" | N13 | Direction principle 4: never hidden because a model call did not happen |
| 5 | 2440-2442 | run_screen stores a closed-category retryable error; the posting stays new; retried oldest attempt first | MATCH | pipeline.py:864-902; db.py:418-423, 481-483 | - | Retried only while inside the window |
| 6 | 2442 | ...unless a deterministic gate disqualified it | MATCH | by order: the gates return before the model call (screening/engine.py:136-140) | - | No such branch exists in run_screen |
| 7 | 2443-2444 | `_BackendBreaker` (limit errors, zero successes) aborts the pass; one success disarms it | MATCH | pipeline.py:702-723, 854, 920 | - | It stops provider calls only; code-only rows and triage continue; the pass finishes ok |
| 8 | 2444-2446 | a non-dict, or a dict with no `screen` object, is a provider error | DIFFERS | a dict with flat requirement keys and no `screen` object is accepted as a verdict (screening/engine.py:308-331, 170-171) | - | S:1088-1089 states the code's rule |
| 9 | 2446-2447 | `extract=None` is not a provider error; the deterministic gates run alone | MATCH | screening/engine.py:151, 185, 202-212; run.py:81-83 | - | The sponsorship phrase floor runs too |
| 10 | 2450-2457 | wall-clock slots; the lock skips rather than queues; the skip logs WARNING and is not made up | MATCH | run.py:647-654, 672, 910-921 | - | "00:00/04:00/08:00" is a 4h example; the default interval is 24h (config.py:43) |
| 11 | 2459-2461 | two passes never overlap on one database; lock keyed on the resolved `--db` path | MATCH (IMPLICIT) | run.py:494-504, 545-641, 895-896 | - | The lock is taken in `main()`, not in `run_once`; `start_pass` assumes it (db.py:857-862) |
| 12 | 2466-2467 | `apps/web/prisma/applications.db` is a symlink to `db/applications.db` | UNDECIDABLE | untracked and environment-specific; `db/` was off limits | - | |
| 13 | 2467-2470 | `max_instances=1` stops self-overlap; non-blocking exclusive flock around the whole pass | MATCH | run.py:607, 692, 896 | - | |
| 14 | 2471-2478 | flock, not a PID file; released on every exit; file rewritten with the pid; never unlinked | MATCH | run.py:605-641 | - | A read-only hold records no pid (run.py:623-632) |
| 15 | 2478-2481 | a refused pass: `--once` raises SystemExit before any fetch; a scheduled firing logs one WARNING | MATCH | run.py:910-921 | - | |
| 16 | 2482-2483 | `_run_scheduler` installs the logging handler in the daemon branch only | MATCH | run.py:681-682 | - | |

## Unenforced clause (S:2485-2509)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| 1 | 2485-2487 | one contract-flavored claim has no deterministic gate | DIFFERS | two bullets follow and both say "now gated" (S:2491, 2500); location is a CI test (apps/worker/tests/test_location.py:64-84); eval-screen is an optional live eval (Makefile:65) | - | Internal contradiction |
| 2 | 2489-2491 | authorization is retrieve-then-classify: code retrieves the `sponsor` sentences, the model only labels them | MATCH | screening/engine.py:447, 471-490, 514-570 | - | With no labels at all the phrase floor can still disqualify (screening/engine.py:16-21, 582-594) |
| 3 | 2491-2493 | `make eval-screen` measures 0 false disqualifications over 21 labeled live rows (2026-07-28) | UNDECIDABLE | needs a provider run over a gitignored corpus; the target is optional (Makefile:65) | - | "gated" here is not a CI gate |
| 4 | 2493-2495 | the `sponsor`-only vocabulary gives up other phrasings; each miss keeps the posting | MATCH | screening/engine.py:16-21, 447 | - | |
| 5 | 2495-2498 | clearance is floored on `CLEARANCE_TOKENS` over description + title | MATCH | screening/engine.py:23-24, 381-384, 596-611 | - | |
| 6 | 2499 | the kept `disqualification_reason` shows the human why; there is no override path | DIFFERS | the override exists (lib/job-actions.ts:402-433; mcp/server.py:491-504); the web shows no discarded posting, so the reason reaches the human through MCP only | - | |
| 7 | 2500-2503 | location errs toward keep; `test_location.py` measures 0 false discards over 1,611 strings in CI, independent oracle | MATCH | apps/worker/tests/test_location.py:17-76; apps/worker/tests/fixtures/location_corpus.jsonl (1,612 lines with the readme row) | - | Measured for allowed = remote + USA only (test_location.py:17) |
| 8 | 2503-2507 | residual leak 6 strings / 14 rows: a foreign-namesake city still discards; an unresolvable string keeps | DIFFERS | the pinned 6 / 14 are foreign postings the gate KEEPS because a token also reads as a US city (apps/worker/tests/test_location.py:28-39, 79-84) | - | SPEC describes a false-discard class the test does not pin |
| 9 | 2508-2509 | the human sees both under Screen rejected; there is no override path | GONE | no "Screen rejected" view in apps/web/src (grep); override as row 6 | - | |

## Pass record (S:2511-2519)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| 1 | 2511-2512 | every pass except a `--refresh-unscored` run leaves exactly one row | DIFFERS | a pass that raises before `start_pass` (run.py:205) leaves none: migration guard (run.py:199-200), malformed profile or invalid seed packs (run.py:201, 447-455) | - | A permanently malformed profile yields no row at all |
| 2 | 2511 | a `--refresh-unscored` run writes no row | MATCH | run.py:174-182 | - | |
| 3 | 2512-2514 | a pass whose screen backend fails on every call still finishes `ok`, failures by category | MATCH | pipeline.py:863-895; run.py:354 | - | |
| 4 | 2514 | a pass that raises is marked `failed` / `crashed` at once | MATCH | run.py:355-361; db.py:883-889 | - | Only once the row exists (row 1) |
| 5 | 2514-2515 | a killed pass stays `running`; the next pass marks it `failed` / `abandoned` | MATCH | db.py:855-868 | - | |
| 6 | 2515 | the recorded config never contains a secret | MATCH | run.py:465-475 | - | Explicit allowlist |
| 7 | 2515-2518 | the Activity strip reads the pass record; three problem conditions | MATCH | lib/pass-record.ts:65-95; lib/activity-actions.ts:18, 32-46; components/ActivityTab.tsx:71 | - | One hour of slack on "no pass" (lib/pass-record.ts:35, 86) |
| 8 | 2518-2519 | a killed pass reads `running` until the next pass starts or the interval elapses | MATCH | lib/pass-record.ts:80-82 | - | |

## Intake funnel (S:2521-2533)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| 1 | 2521-2523 | web `lib/intake-funnel.ts` on Activity, MCP `get_ats_overview.intake_funnel`, one rule, fixture | MATCH | lib/intake-funnel.ts:47-104; mcp/intake_funnel.py:25-125; mcp/read_repository.py:1071; lib/activity-actions.ts:39 | - | |
| 2 | 2523-2524 | latest pass and passes started in the last 7 days | MATCH | lib/intake-funnel.ts:7, 32-39; mcp/intake_funnel.py:13, 26-39 | - | |
| 3 | 2524-2527 | stages filters / new / evaluated / requirements / triage / closed, then open | MATCH | lib/intake-funnel.ts:57-58, 97-103; mcp/intake_funnel.py:63-64, 118-123 | N13, N12 | `evaluated` reports stored-but-unevaluated postings ("Not evaluated", "aged out": lib/intake-funnel.ts:123, 130). Scope drops share the `removed` key with cuts (lib/intake-funnel.ts:11, 94); the labels differ (:121-125) |
| 4 | 2527 | each stage's input is the previous stage's output | MATCH | lib/intake-funnel.ts:92-96 | - | |
| 5 | 2527-2530 | first two stages from the pass record; the rest are stored verdicts, overrides not applied, of postings with `created_at` = `started_at` | MATCH | lib/intake-funnel.ts:80-89, 99-102; lib/activity-actions.ts:59-64; run.py:173, 205; db.py:87 | - | |
| 6 | 2530 | `open` is verdict keep, not closed at its source | MATCH | lib/intake-funnel.ts:102-103 | direction 80-81 | Not the remaining set: ignores overrides and applications |
| 7 | 2530-2531 | a pass counts once it recorded fetch and feed; `passes_without_intake` counts the other finished ones | MATCH | lib/intake-funnel.ts:28, 33-37 | - | |
| 8 | 2532 | a stored listing is counted again by every pass that lists it | MATCH | lib/intake-funnel.ts:63, 72 | - | |
| 9 | 2532-2533 | `unaccounted` is what a record leaves unexplained | MATCH | lib/intake-funnel.ts:89 | - | |

---

## N/X violations

SPEC line, N number, quote (<= 25 words). In every row below the code does what SPEC says.

| SPEC line | N | Quote | Code |
|---|---|---|---|
| 2147-2148 | N8 | "discarded, or keep without triage" | db.py:521-522; run.py:327 |
| 2149-2150 | N8 | "--jev only" | run.py:327, 781-784 |
| 2176-2177 | N8 | "Without triage the worker stores `keep` once the hard requirements pass" | db.py:521-522; run.py:350-353 |
| 2184 | N8 | "Every outcome is advisory." | lib/screen-summary.ts:25, 182; components/JobDetailModal.tsx:189-191 |
| 2151 | N13 | "age-out: pending, outside window" | db.py:449-459; pipeline.py:733 |
| 2207-2209 | N13 | "a pending posting outside the window becomes `not_evaluated`" | db.py:449-459; run.py:283 |
| 2524-2526 | N13, N12 | "`evaluated` (`pending`, `not_evaluated`)" | lib/intake-funnel.ts:99, 123, 130 |
| 2181-2182 | N12 | "The web never lists filtered-out postings; MCP keeps the full picture." | components/JobsView.tsx:16, 46; lib/job-actions.ts:179-181 |
| 2184 | N12 | "else its effective status: `keep`, `skip`, `discarded`, `pending` or `not_evaluated`" | lib/job-stages.ts:15; lib/job-actions.ts:132-139 |
| 2184 | N12 | "`rule_disqualified`, `screen_disqualified`, `candidate`, or `needs_review`" | lib/triage-summary.ts:1-15; components/JobDetailModal.tsx:173-186 |
| 2225-2226 | N11 (nearest) | "Listings are gated on `active` + `category` keep-list + non-explicit-`sponsorship` *before* any fetch" | feed/prefilter.py:18-37 |
| 2158-2159 | N1 (weak) | "rows in those states are the retired fit scorer's history, still read by the web and MCP" | lib/job-actions.ts:268, 284; mcp/read_repository.py:1212 |

Notes on the two soft rows. N11 as written covers stored postings; the feed's sponsorship
drop happens before storage, so it is a requirement-ground cut made as a scope drop (direction
lines 38-41 name three scope settings; line 105 says the cut rests on the posting's own
text). N1 forbids returning a fit score; the web still returns the raw legacy `score_detail`
of old rows.

No X1-X7 item is described or implemented in section 9. N3 is met (S:2180-2181, lib/job-actions.ts:230).

## SPEC = code, both != direction

1. A passing screen with no triage is the final `keep` (S:2147-2148, 2176-2177; db.py:521-522; run.py:327). Direction 60-62, 95, N8.
2. Triage runs only with `--jev` and a profile that yields triage text (S:2149-2150; run.py:327, 781-784). N8.
3. A pending posting outside the 7-day window is finalized `not_evaluated` and hidden (S:2151, 2207-2209; db.py:449-459; pipeline.py:733). This covers screen provider errors and triage that never completed. Direction 83-85, N13.
4. Two age rules: `max_age_days` decides storage (S:2227; fetch/__init__.py:106-116), the constant window decides evaluation (pipeline.py:733). N13.
5. The web lists kept postings only; cut, closed and in-progress postings are not listed anywhere in the web (S:2181-2182; components/JobsView.tsx:16, 46). Direction 18, 70-76, N12.
6. Seven stages, with `skip` and `discarded` as separate states, plus `other` and `not_evaluated` (S:2184; lib/job-stages.ts:15). N12.
7. The requirements result is labeled advisory, and summarized under a vocabulary named "triage" (S:2184; lib/screen-summary.ts:25; lib/triage-summary.ts:10-15). N8, N12.
8. An applied posting leaves "for you" only when linked; an application recorded on its own leaves the posting listed (S:2348-2349; lib/action-helpers.ts:86-87; lib/job-actions.ts:138-142). Direction 78, 80-81.
9. The funnel's `open` is the stored verdict `keep`, not closed: overrides and applications are ignored (S:2528-2530; lib/intake-funnel.ts:99-103). Direction 80-81, 98-99.
10. The feed drops listings on its own sponsorship label and category before storage, for every candidate (S:2225-2226; feed/prefilter.py:18-37). Direction 38-41, 105-106.
11. Rescue exists only through MCP or `/api/v1`; the web has no control that sends `keep` (S:2184 "keep rescues"; components/JobsView.tsx:140, 149). Direction 18.

## Implicit invariants

Obeyed by the code, enforced by nothing found (no constraint, no runtime check):

- `job_postings.verdict` and `pipeline_status` vocabularies: plain strings (apps/web/prisma/schema.prisma:43-44). "Exactly one stage" (S:2184) depends on the worker writing only five verdict values.
- `pipeline_status='applied'` if and only if `application_id` is set: written together in two functions (lib/job-actions.ts:378-385; lib/action-helpers.ts:86-87) and undone in one (lib/application-actions.ts:211-214). Any other delete path would leave `applied` with a null link.
- One application has at most one posting (S:2387 "a posting links once" covers the other side only): the schema allows many (schema.prisma:29, 47-48); only lib/action-helpers.ts:83-84 refuses.
- Two passes never overlap (S:2459): `pass_lock` wraps the call in `main()` (run.py:895-896). `run_once` takes no lock, and `db.start_pass` marks every `running` row abandoned on that assumption (db.py:857-862).
- The worker issues no DDL (S:2427-2428): convention; the drift guard checks schema shape, not worker statements.
- No stored posting is older than `max_age_days` (S:2247-2249): true for parseable dates; a dateless posting is stored under the scrape day (db.py:86).
- The worker ignores `job_triage_overrides` (schema.prisma:122): a posting the human skipped is still screened and triaged; nothing checks this either way.
- Watchlist adds are audited (S:2292): only web and API adds; the config seed is not (db.py:255-270).
- `created_at` of a pass's inserts equals that pass's `started_at` (S:2529-2530): both come from one `now` (run.py:173, 205; db.py:87); the funnel join depends on it.

## Contradictions

Inside section 9:

1. Rescue. S:2184 "`keep` rescues a requirements discard into \"for you\"" against S:2435 "no reopen path exists yet" against S:2499 and S:2508-2509 "there is no override path". Code agrees with S:2184 (lib/job-actions.ts:132, 402-433).
2. Where a cut is visible in the web. S:2181 "The web never lists filtered-out postings" against S:2436 "visible under its rejected bucket", S:2508 "under Screen rejected", and S:2205-2206 "so the UI can explain *why*". Code agrees with S:2181.
3. S:2485 "One contract-flavored claim has no deterministic gate" is followed by two bullets (S:2489, 2500), each saying "now gated".
4. S:2184 "Every outcome is advisory" against S:2147-2148, where a disqualified screen result is the final verdict.
5. S:2190 "`expired` is a terminal legacy status ... nothing writes it" against S:2162, where the refresh selects `expired` rows.
6. SmartRecruiters closure evidence. S:2164-2167: only `active=false` closes, 404/410 is inconclusive (refresh). S:2191-2193: 404/410 closes (run_expire, which also covers smartrecruiters and does not close on `active=false`: fetch/smartrecruiters.py:89-90; pipeline.py:629-633). Both match the code; the two paths use opposite rules on one endpoint.
7. S:2282-2284 "These sources are feed-only" against S:2222-2223, which puts workday among "the other detail sources" (workday is watch-listable).
8. S:2184 "no component of the view imports a server action" against S:2574 "`JobsView` wires only reads plus `markJobApplied`, `linkApplication` and the triage override set/clear".
9. S:2414-2415 "unknown `status`/`category` values fall back to `Applied`/`Others`" against S:2343-2344 "free-form, default `Others` when blank".
10. S:2438-2439 "errs toward KEEP on any provider failure" against S:2151 and 2209: the same posting ends `not_evaluated`.
11. S:2511 "leaves exactly one row" and S:2514 "a pass that raises is marked `failed`" cannot both hold for a pass that raises before the row is inserted (run.py:199-205).

Section 9 against other SPEC sections:

12. S:2444-2446 "a dict with no `screen` object, is a provider error" against S:1088-1089 "neither a `screen` object nor any requirement key". Code agrees with S:1088 (screening/engine.py:325-331).
13. S:2201-2203 "An empty `candidate` block skips the model call; deterministic ... gates still run" against S:928 "`None` when nothing is set (no gate, no screen call)". Each is true of a different "empty" (see Pipeline row 59).
14. S:2141-2157 has no confirmation gate; S:97-105 and S:2050 say no model stage runs until `confirmed_at` is set.
15. S:2207 "evaluated ... inside the window" against S:2144-2145 and S:215-217, where the fetch gate discards at ingest with no window.

Section 9 against code comments and the schema:

16. schema.prisma:43 says `expired` "drops out of the live buckets like 'removed'"; S:2190 and lib/job-actions.ts:138 put it in stage `other`, listed under `all`.
17. schema.prisma:42 says of `score_detail` "the worker no longer writes it"; the refresh stamps a revision into it (db.py:683-686).
18. schema.prisma:174-184 describes `audit_log` as watchlist add/remove with actions `add | remove`; S:2402-2408 and the code write seven actions over four entities.
19. jev.py:7-8 says the verdict "only hides a row from the MCP default list"; S:2175-2176 and lib/job-actions.ts:142 make it the web's membership rule.
20. feed_unresolved reasons: schema.prisma:200 lists five; S:2278 and pipeline.py:192, 328 add `empty_description`.

## Would mislead an agent

- S:2435, 2499, 2508-2509 "no reopen / no override path": an agent would build a second rescue mechanism. One exists; what is missing is a web control and a web list of cut postings.
- S:2436, 2508 "rejected bucket", "Screen rejected": an agent would look for, or extend, a view that does not exist; `bucket` is a rejected filter key.
- S:2438-2439 "errs toward KEEP": an agent would assume a posting whose screen call failed ends up visible. It ends `not_evaluated` after the window.
- S:2184 "Every outcome is advisory": an agent would treat a screen disqualification as non-binding and safe to loosen or re-run. It is the final verdict.
- S:2141-2157: the diagram reads as a `pipeline_status` machine inside pipeline.py and omits the confirmation gate, `--fetch-only`, and the web's `applied` transitions. An agent adding a stage from it would run model calls before confirmation.
- S:2207 "inside the window": an agent would assume nothing older than 7 days is ever evaluated. The fetch gate discards postings up to `max_age_days` old, before the profile is confirmed.
- S:2267-2268 "per-group try/except": an agent would assume run_feed is as isolated as run_fetch and add an adapter that can return a partial posting. One bad row, or a failed feed download, crashes the pass.
- S:2289-2291 "seeded once": an agent building "remove all boards" or a fresh-install flow would not expect the config list to return on the next pass.
- S:2511-2514: an agent relying on `worker_runs` to detect a broken profile gets no row at all.
- S:2184 `triage_summary`: the name says triage, the content is the requirements result; `candidate` means "retained for fit research" for a scorer that is gone.
- S:2282-2284 "feed-only": an agent would exclude workday and smartrecruiters from watchlist logic.
- S:2190 "terminal": an agent deleting `expired` handling would miss that link and Mark Applied can still move such a row.
- S:2194-2195 "not rechecked": the refresh re-observes closed SmartRecruiters rows and can reopen them.
- S:2184 "The table ... show source state/check timing and screen freshness": the table has four data columns; an agent would look for columns to modify.
- S:2178-2179 `getJobsMode`: it reads the profile only. With target roles set and no `--jev`, the page says triage marked the postings keep.
- S:2503-2507: an agent tuning the location gate from this text would hunt a false-discard class; the pinned set is the opposite direction.
- S:2201 "A failure in one posting never aborts the batch": true of screen, expire and fetch; triage stops on one `unknown_charge`, and run_feed is not covered.
- S:2414-2415: an agent would add category validation on import; categories are free-form.

## Counts by status

| Heading | MATCH | DIFFERS | GONE | UNDECIDABLE | Rows |
|---|---|---|---|---|---|
| Pipeline state machine | 57 | 9 | 1 | 1 | 68 |
| Feed ingestion | 18 | 2 | 0 | 0 | 20 |
| Watchlist | 11 | 1 | 0 | 0 | 12 |
| Web-pipeline seam | 13 | 0 | 0 | 0 | 13 |
| Application invariants | 15 | 1 | 0 | 0 | 16 |
| Cross-service data invariant | 2 | 0 | 0 | 0 | 2 |
| Failure handling | 11 | 3 | 1 | 1 | 16 |
| Unenforced clause | 4 | 3 | 1 | 1 | 9 |
| Pass record | 7 | 1 | 0 | 0 | 8 |
| Intake funnel | 9 | 0 | 0 | 0 | 9 |
| Total | 147 | 20 | 3 | 3 | 173 |

MATCH includes five rows marked `MATCH (IMPLICIT)`. Twenty-two MATCH rows carry an N or
direction tag: the text is accurate and the behavior it describes is what the direction
rules out.

## Known leads, result

- Lead 39, keep without triage documented as intended (S:2176-2177): confirmed; code agrees (db.py:521-522; run.py:327, 350-353).
- Lead 39, the web never lists filtered-out postings (S:2181-2182): confirmed; code agrees (components/JobsView.tsx:16, 46).
- Lead 39, triage that never completes ages out to `not_evaluated`: confirmed in code (db.py:449-459, 552-554; pipeline.py:778-787, 901). Section 9 states only the general rule (S:2151, 2207-2209); the explicit sentence is at S:897-899, outside this zone.
- Lead 40, rescue stated three ways: confirmed (Contradictions 1). S:2184 is the true one.
- Lead 40, web cut visibility stated two ways: confirmed (Contradictions 2). S:2436 says "rejected bucket" and S:2508 "Screen rejected"; neither exists. The phrase "Discarded-bucket cause facet" is at S:856, not in this zone.
- State machine and eight values: refined. S:2141-2159 names five values (new, scored, notified, failed, removed); `discarded` (S:2162, 2434), `expired` (S:2190) and `applied` (S:2345) appear elsewhere in the section. Writers exist for `new` (db.py:50; lib/application-actions.ts:213) and `applied` (lib/job-actions.ts:381; lib/action-helpers.ts:87) only. SPEC says so for five of the six dead values; for `discarded` it says "legacy" without "nothing writes it".
- S:2188-2190 terminal statuses: `removed` confirmed terminal. `expired` has no writer but is not terminal (Pipeline row 52).
- Unenforced clause (S:2485): header contradicts its bullets; the eval-screen figure is undecidable; the location figures match the committed corpus; the leak description does not match the test.
- Pass record and `--refresh-unscored` (S:2511): the exception is real (run.py:174-182); the "exactly one row" rule has further exceptions (Pass record row 1).
- Applied postings with no link: section 9 has no sentence on it. S:2348 ("Nothing links by itself") and S:2175-2176 ("still `new`") imply the posting stays listed, and the code keeps it in "for you" with a hint (lib/job-actions.ts:260, 290; components/DiscoveredJobsTable.tsx:150-152). Direction line 78 says it leaves.
