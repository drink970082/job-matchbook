# Web zone inventory (audit stage 1, raw)

Scope: apps/web/prisma, apps/web/src/lib, apps/web/src/app, apps/web/src/components
(ui primitives skipped), apps/web/package.json, Dockerfile, README.md, e2e spec names.

Path convention: `lib/...`, `components/...`, `app/...` are under `apps/web/src/`;
`prisma/...` and `e2e/...` are under `apps/web/`. Anything else is repo-relative.

Evidence rule used here: code is fact. A sentence starting with CLAIM reports what a
comment says; it is not verified unless the same bullet says so. Worker-side statements
(apps/worker) are grep-level only: that tree is another agent's zone and was not read
in full.

Non-ASCII characters in UI strings are transliterated: "(middot)" for U+00B7 and
"(em dash)" for U+2014.

---------------------------------------------------------------------------------------

## 1. Posting stage / status as the web shows it

### 1.1 Inputs

Four stored fields and one child row decide what the web shows for a posting:

| field | schema default | schema line |
|---|---|---|
| job_postings.pipeline_status | "new" | prisma/schema.prisma:43 |
| job_postings.verdict | "pending" | prisma/schema.prisma:44 |
| job_postings.source_state | "unknown" | prisma/schema.prisma:55 |
| job_postings.application_id | null | prisma/schema.prisma:47-48 |
| job_triage_overrides.decision (0 or 1 row per posting, unique job_posting_id) | - | prisma/schema.prisma:126-127 |

### 1.2 The derivations (all in lib/job-actions.ts, raw SQL)

- Effective status, `STATUS_SQL` (lib/job-actions.ts:132):
  `CASE WHEN o.decision IN ('keep','skip') THEN o.decision ELSE p.verdict END`
  An override row whose decision is anything else falls through to the verdict. The
  ELSE branch returns `p.verdict` verbatim, so any stored verdict string becomes the
  status (no closed list is enforced in SQL).
- Funnel stage, `STAGE_SQL` (lib/job-actions.ts:138-139):
  `CASE WHEN p.source_state='closed' THEN 'closed' WHEN p.pipeline_status<>'new' THEN 'other' ELSE <STATUS_SQL> END`
- "For you", `FOR_YOU_SQL` (lib/job-actions.ts:142): `(<STAGE_SQL>)='keep'`.
- Profile version shown on a row, `PROFILE_VERSION_SQL` (lib/job-actions.ts:135):
  `CASE WHEN j.state='complete' THEN j.profile_version ELSE s.profile_version END`
  (j = job_jev_assessments, s = job_screenings; joins at lib/job-actions.ts:169-172).
- Removed rows: every list/scope query starts with `p.pipeline_status <> 'removed'`
  (lib/job-actions.ts:180). This is a WHERE clause, not a stage: under STAGE_SQL a
  removed row would evaluate to 'other' (or 'closed').
  CLAIM (lib/job-stages.ts:12): "`removed` rows are in no stage". True only because of
  the WHERE clause at lib/job-actions.ts:180.
- application_id is NOT part of any stage/status derivation (no reference in
  lib/job-actions.ts:132-142). A linked posting leaves "for you" only because linking
  also sets pipeline_status='applied' (lib/job-actions.ts:381, lib/action-helpers.ts:87).

Stage table (evaluated top to bottom, after the `<> 'removed'` WHERE):

| stage | literal condition | evidence |
|---|---|---|
| closed | source_state='closed' (any pipeline_status except removed, any verdict, any override) | lib/job-actions.ts:138 |
| other | source_state<>'closed' AND pipeline_status<>'new' (applied, plus legacy scored/notified/discarded/failed/expired) | lib/job-actions.ts:138 |
| keep | source_state<>'closed' AND pipeline_status='new' AND (override decision='keep' OR (no keep/skip override AND verdict='keep')) | lib/job-actions.ts:132,138-139 |
| skip | same, with override decision='skip' OR (no override AND verdict='skip') | lib/job-actions.ts:132,138-139 |
| discarded | same, no override AND verdict='discarded' | lib/job-actions.ts:132,138-139 |
| pending | same, no override AND verdict='pending' | lib/job-actions.ts:132,138-139 |
| not_evaluated | same, no override AND verdict='not_evaluated' | lib/job-actions.ts:132,138-139 |

Full list of stage values: `JOB_STAGES = ['keep','skip','discarded','pending','not_evaluated','other','closed']`
(lib/job-stages.ts:15). Filter-only extras: `'all'` (lib/job-stages.ts:17) and
`'for_you'` (lib/job-actions.ts:22). The default when no stage is passed is `'for_you'`
(lib/job-actions.ts:179).

CLAIMS in lib/job-stages.ts:1-14 (comment): one funnel, a posting is in exactly one
stage; closed is tested before every other stage; other = "applied, expired, failed, a
legacy scored/notified row"; keep = the default queue "Postings for you"; skip =
"triage, or the operator's 'Not interested', says skip"; the status rule is the MCP's
`read_repository._STATUS_SQL`, pinned by worker/tests/fixtures/effective-status-cases.json.
Code agrees on order and on the STATUS string (identical string at
apps/worker/ats_worker/mcp/read_repository.py:243). The 7-value STAGE rule itself has
no Python counterpart by grep: the MCP side uses `_HIDDEN_SQL`
(apps/worker/ats_worker/mcp/read_repository.py:250) and a `status == "shown"` default
(read_repository.py:1179-1183), which hides only new+skip/discarded. So the web default
view (keep only) and the MCP default view (everything except new skip/discarded) are
different sets.

### 1.3 User-facing labels

There is no per-stage label map in the web. Only the keep stage has a surface:

| stage / state | user-facing text | evidence |
|---|---|---|
| keep ("for you") | card title "Discovered Jobs" | components/JobsView.tsx:160 |
| keep, triage configured | "Postings triage marked keep. Triage assesses postings from the last 7 days only, so older ones are not listed." | components/JobsView.tsx:163 |
| keep, triage not configured | "Triage is not set up: showing postings that passed your hard requirements." | components/JobsView.tsx:164 |
| keep, empty | "No postings for you yet." / "No postings match these filters." | components/DiscoveredJobsTable.tsx:140 |
| keep, new in 24h | nav badge, title "New postings for you in the last 24 hours" | components/AppShell.tsx:29-33 |
| any (raw) | the detail modal prints the raw effective status string as a Badge under the heading "Status" | components/JobDetailModal.tsx:111-117 |
| override present | "Override {decision} (stored verdict: {verdict}) - {reason}" | components/JobDetailModal.tsx:125-131 |
| skip via web button | button title "Not interested"; toast "Hidden: not interested" with "Undo" | components/DiscoveredJobsTable.tsx:173-176, components/JobsView.tsx:146-147 |
| skip / keep override in Activity timeline | "Hid {job}" / "Kept {job}" / "Cleared the keep/skip override on {job}" | lib/activity-actions.ts:122-123 |
| applied | Badge "Applied" in the modal; toast "Marked as applied"; "The posting is marked applied." | components/JobDetailModal.tsx:257, components/JobsView.tsx:124, components/LinkPostingsDialog.tsx:70 |
| closed | "Confirmed closed" / "Available at source" / "Source state unknown" (modal, "Source evidence"); "closed" suffix in the link picker | components/JobDetailModal.tsx:137-141, components/LinkPostingsDialog.tsx:92 |
| discarded (aggregate only) | funnel row "Removed by a requirement" | lib/intake-funnel.ts:124 |
| skip (aggregate only) | funnel row "Removed by triage" | lib/intake-funnel.ts:125 |
| pending (aggregate only) | funnel row "Not evaluated", reason "waiting" | lib/intake-funnel.ts:123,130 |
| not_evaluated (aggregate only) | funnel reason "aged out"; stat "Aged out unevaluated"; pass line "Aged out unevaluated: N" | lib/intake-funnel.ts:130, components/ActivityTab.tsx:118, lib/pass-record.ts:118 |
| keep and not closed (aggregate) | funnel row "Open and eligible" | components/ActivityTab.tsx:48 |
| keep and closed (aggregate) | funnel row "Closed since" | lib/intake-funnel.ts:126 |
| possible duplicate | "You may have applied already (application #N)" | components/DiscoveredJobsTable.tsx:150-152, components/ApplyCategoryDialog.tsx:82-85 |
| provenance | "Judged under profile vN" | components/DiscoveredJobsTable.tsx:153-155, components/JobDetailModal.tsx:118-120 |

### 1.4 Every place a stage is used

- Validation of the `stage` filter (lib/job-actions.ts:53-56).
- The WHERE of the list query: for_you -> FOR_YOU_SQL, a named stage -> `STAGE_SQL = ?`,
  'all' -> no stage clause (lib/job-actions.ts:179-182).
- Selected as a column `stage` and as `status` on every row (lib/job-actions.ts:244-245);
  both survive into the returned object (they are not in the destructure at
  lib/job-actions.ts:262-269). `stage` is declared on the row type
  (components/DiscoveredJobsTable.tsx:37) but no component renders it. `status` is
  rendered at components/JobDetailModal.tsx:111-117.
- Mutation scope: `findPostingInView` re-runs the same WHERE for the scope the caller
  sends back (lib/job-actions.ts:317-325); markJobApplied refuses a posting outside it
  (lib/job-actions.ts:337-343).
- Nav badge count: FOR_YOU_SQL AND created_at >= now-24h (lib/job-actions.ts:304-311),
  shown at components/AppShell.tsx:29-33.
- Tabs: none. The Jobs page has exactly one list. The table never sets `stage`; its
  filter object holds only search, searchScope and postedSince
  (components/JobsView.tsx:16, components/DiscoveredJobsTable.tsx:99-119), so the web UI
  always queries for_you (lib/job-actions.ts:179).
- Counts per stage: none in the web. (The Activity funnel counts stored verdicts, not
  stages: lib/intake-funnel.ts:82-102.)
- Non-UI callers: POST /api/v1/jobs/[id]/applied passes `{ stage: 'all' }`
  (app/api/v1/jobs/[id]/applied/route.ts:8).
- CLAIM (lib/job-actions.ts:20-21): the named funnel stages "stay for the parity tests
  and the MCP routes' {stage:'all'} scope". Consistent with the above: no non-test
  caller passes keep/skip/discarded/pending/not_evaluated/other/closed as a filter.

"Stage" is used for four unrelated things in this zone:
1. posting funnel stage (lib/job-stages.ts:15);
2. intake-funnel stage names `filters,new,evaluated,requirements,triage,closed`
   (lib/intake-funnel.ts:97-102);
3. worker pass stage names `fetch,feed,expire,verdict,screen,triage`
   (lib/pass-record.ts:107-137);
4. application status column order `STAGE_ORDER` in the Sankey chart
   (components/SankeyChart.tsx:38-47).

### 1.5 Every literal value web code reads or writes

pipeline_status

| value | read at | written at |
|---|---|---|
| new | lib/job-actions.ts:138; lib/triage-summary.ts:29,31 | lib/application-actions.ts:213 (delete application resets applied -> new); prisma/migrate-expired-230.mjs:15 |
| applied | lib/job-actions.ts:344,379; lib/application-actions.ts:212; components/JobDetailModal.tsx:252,257; lib/triage-summary.ts:29 | lib/job-actions.ts:381; lib/action-helpers.ts:87 |
| removed | lib/job-actions.ts:180,344,379; lib/link-actions.ts:47,53; lib/action-helpers.ts:85; components/JobDetailModal.tsx:252; lib/triage-summary.ts:29 | nowhere in web. No writer found in apps/worker/ats_worker by grep either (it is only listed: db.py:630, mcp/read_repository.py:49) |
| scored, notified | lib/triage-summary.ts:29,31 (known + "active candidate" sets) | nowhere in web. e2e seed creates 30 legacy `scored` rows (e2e/helpers/seed.mjs:10) |
| discarded, failed | lib/triage-summary.ts:29 | nowhere in web |
| expired | lib/triage-summary.ts:29; prisma/migrate-expired-230.mjs:17 (WHERE) | nowhere (the one-shot migrates it away) |

verdict (web never writes it; see section 2 for the complete write list)

| value | read at |
|---|---|
| pending | lib/intake-funnel.ts:99; schema default prisma/schema.prisma:44 |
| keep | lib/intake-funnel.ts:102; via STATUS/FOR_YOU lib/job-actions.ts:132,142; components/JobDetailModal.tsx:115 |
| skip | lib/intake-funnel.ts:101; components/JobDetailModal.tsx:115 |
| discarded | lib/intake-funnel.ts:84,100; components/JobDetailModal.tsx:115 |
| not_evaluated | lib/activity-actions.ts:26-27; lib/intake-funnel.ts:99 |

override decision: 'keep' | 'skip' validated at lib/job-actions.ts:404; read at
lib/job-actions.ts:132 and lib/activity-actions.ts:123; the web UI itself only ever
writes 'skip' (components/JobsView.tsx:140) or re-writes a previous override on Undo
(components/JobsView.tsx:148-150).

source_state

| value | read at | written at |
|---|---|---|
| closed | lib/job-actions.ts:138; lib/intake-funnel.ts:102; lib/source-lifecycle.ts:95; components/LinkPostingsDialog.tsx:92; components/JobDetailModal.tsx:141 | prisma/migrate-expired-230.mjs:15 only |
| available | lib/source-lifecycle.ts:95; components/JobDetailModal.tsx:139 | nowhere in web |
| unknown | fallback at lib/source-lifecycle.ts:95; label components/JobDetailModal.tsx:141 | nowhere in web |

Related: source_last_check_outcome values not_checked/found/confirmed_closed/inconclusive
read at lib/source-lifecycle.ts:99-100 and components/JobDetailModal.tsx:149;
'confirmed_closed' written by prisma/migrate-expired-230.mjs:16.

Schema CLAIMS that disagree with code in this zone:
- prisma/schema.prisma:43 describes 'expired' as a live terminal status ("the board
  404/410'd the listing; terminal, drops out of the live buckets like 'removed'").
  prisma/migrate-expired-230.mjs:2-5 says closure is now source state and converts
  every expired row to source_state='closed' + pipeline_status='new'.
- prisma/schema.prisma:46 describes pipeline_error in terms of "a notify retry"; no web
  code reads pipeline_error except a type field (components/DiscoveredJobsTable.tsx:34).
- prisma/schema.prisma:42 says of score_detail "the worker no longer writes it"; grep
  shows one remaining UPDATE that stamps a revision into an existing legacy JSON
  (apps/worker/ats_worker/db.py:685).

---------------------------------------------------------------------------------------

## 2. Every write the web makes to job_postings and its child tables

Complete list of Prisma write calls in apps/web/src was taken by grep for
create/update/updateMany/upsert/delete/$executeRaw; the ones touching job_postings or
its children are below. The web never writes verdict, verdict_at, source_state,
score_detail, description, job_screenings or job_jev_assessments.

| # | action | what is written | trigger (UI) | trigger (API) | audited? |
|---|---|---|---|---|---|
| 1 | markJobApplied (lib/job-actions.ts:330-393) | new applications row: company_name, job_title, application_url=job_url, date_applied, category, status='Applied', notes='', last_updated, actor (lib/job-actions.ts:362-374); status_history 'Applied' row (lib/job-actions.ts:375 -> lib/action-helpers.ts:44-53); job_postings: pipeline_status='applied', application_id, updated_at (lib/job-actions.ts:378-385) | table button "Mark applied" (components/DiscoveredJobsTable.tsx:169-172) or modal button "Mark Applied" (components/JobDetailModal.tsx:252-256) -> dialog confirm (components/ApplyCategoryDialog.tsx:109-113) -> components/JobsView.tsx:118-125 | POST /api/v1/jobs/[id]/applied, scope {stage:'all'}, actor 'mcp' (app/api/v1/jobs/[id]/applied/route.ts:7-10) | Partly. One audit_log row entity 'applications' action 'add' whose payload is the application row only (lib/job-actions.ts:376). The posting id and its previous pipeline_status are not in any audit row. |
| 2 | linkPosting (lib/action-helpers.ts:75-90), called by linkApplication (lib/link-actions.ts:73-81) and by addApplication when job_id is given (lib/application-actions.ts:93) | job_postings: pipeline_status='applied', application_id, updated_at, guarded by application_id IS NULL (lib/action-helpers.ts:86-87) | "Link" in LinkPostingsDialog (components/LinkPostingsDialog.tsx:41-46, 95-97); "Link to application #N" in the Mark applied dialog (components/ApplyCategoryDialog.tsx:86 -> components/JobsView.tsx:127-130) | POST /api/v1/applications/[id]/link (app/api/v1/applications/[id]/link/route.ts:6-10); POST /api/v1/applications with job_id (app/api/v1/applications/route.ts:22) | Yes. entity 'applications' action 'link', payload = application row + job_posting {id, company_name, job_title, pipeline_status before, application_id before} (lib/action-helpers.ts:78-79,89) |
| 3 | deleteApplication (lib/application-actions.ts:201-225) | job_postings where application_id=id AND pipeline_status='applied' -> pipeline_status='new', updated_at (lib/application-actions.ts:211-214); then the FK nulls application_id (prisma/schema.prisma:48 onDelete SetNull) and cascades status_history (prisma/schema.prisma:141) | trash icon + browser confirm (components/ApplicationTable.tsx:223-231, components/ApplicationsView.tsx:130-140) | none (no DELETE route under app/api/v1/applications) | Yes. entity 'applications' action 'remove', payload = row + status_history + job_posting_ids (lib/application-actions.ts:216-217) |
| 4 | setTriageOverride (lib/job-actions.ts:402-433) | upsert job_triage_overrides: decision, reason, actor, source_content_revision, created_at (lib/job-actions.ts:414-420) | "Not interested" icon (components/DiscoveredJobsTable.tsx:173-176) -> setTriageOverride(id,'skip','Not interested (web)') (components/JobsView.tsx:140); Undo re-writes the prior override (components/JobsView.tsx:148-150) | POST /api/v1/jobs/[id]/triage (app/api/v1/jobs/[id]/triage/route.ts:6-8) | Yes. entity 'job_triage_overrides', action 'add' or 'update', entity_id = job id, payload row or {before, after} (lib/job-actions.ts:421-425) |
| 5 | clearTriageOverride (lib/job-actions.ts:435-453) | delete job_triage_overrides row (lib/job-actions.ts:441) | Undo, when there was no prior override (components/JobsView.tsx:150) | DELETE /api/v1/jobs/[id]/triage (app/api/v1/jobs/[id]/triage/route.ts:10-12) | Yes. action 'remove', payload = deleted row (lib/job-actions.ts:442-445) |
| 6 | prisma/migrate-expired-230.mjs:14-17 (one-shot) | job_postings where pipeline_status='expired' -> source_state='closed', pipeline_status='new', source_last_check_outcome='confirmed_closed' | manual `node ...` | none | No |

Observations (code facts):
- No web action sets pipeline_status='removed'. There is no "remove posting" action.
- markJobApplied refuses pipeline_status 'applied' or 'removed' (lib/job-actions.ts:344)
  and, unless createNew, refuses when an unlinked application matches at tier 1/2 and
  returns it as `match` with nothing written (lib/job-actions.ts:352-356), then runs a
  duplicate-key check (lib/job-actions.ts:359-360).
- linkPosting checks only 'removed' and existing links (lib/action-helpers.ts:81-85);
  it does not look at verdict, source_state or the caller's view.
- setTriageOverride/clearTriageOverride take only a job id: no view scope, no
  pipeline_status check (lib/job-actions.ts:409-412, 439-440). A keep override can
  therefore be set on a discarded posting ("keep rescues a requirements discard",
  CLAIM lib/job-actions.ts:396; exercised by e2e/discovered.spec.ts:49).
- The web UI has no way to set a 'keep' override on its own; only Undo re-creates one
  (components/JobsView.tsx:148-150). Undo calls setTriageOverride with the default actor
  'web' (lib/job-actions.ts:402) and a fresh created_at (lib/job-actions.ts:416), so an
  override originally written by 'mcp' comes back attributed to 'web'.
  CLAIM (components/JobsView.tsx:133): "Undo restores the override that was there
  before (e.g. an MCP keep)". Decision and reason are restored; actor, created_at and
  source_content_revision are not.
- Every action takes `actor` as an argument and validates membership only
  (lib/action-helpers.ts:22-25); UI callers rely on the default 'web', routes hard-code
  'mcp'.

---------------------------------------------------------------------------------------

## 3. Applications domain

### 3.1 Status vocabulary
- `STATUSES` = Applied, Screening, Interviewing, Offer, Accepted, Rejected, Withdrew
  (lib/constants.ts:3-11).
- 'No Response' is a chart-only pseudo-status (lib/constants.ts:42), synthesized when
  an application's chain never left Applied (lib/analytics-actions.ts:44). Never stored.
- `LEGACY_STATUS_MAP` (lib/constants.ts:16) loads lib/legacy-statuses.json:2-10:
  Online Assessment, Phone Screen -> Screening; "Interviewing: 1st..5th round", Final
  Round -> Interviewing; Ghosted -> Rejected. Used on CSV import (lib/csv-actions.ts:180)
  and by prisma/migrate-statuses-205.mjs:13.
- Colors per status: getStatusColor (lib/constants.ts:90-99).
- "Terminal" statuses for the Active KPI: Offer, Accepted, Rejected, Withdrew
  (lib/analytics-actions.ts:22).
- KPIs: total, active, screening, interviewing, rejected, offer (Offer+Accepted)
  (lib/analytics-actions.ts:16-25); labels Total/Active/Screening/Interviewing/Rejected/
  Offer (components/KPIGrid.tsx:14-21). Active = non-terminal AND last activity (latest
  history timestamp or date_applied) within 60 days (lib/analytics-actions.ts:10,23-24).

### 3.2 status_history
- applications.status is derived: the status of the latest status_history row by
  (timestamp desc, id desc), 'Applied' when none (lib/action-helpers.ts:30-36).
- Creation writes an 'Applied' row at date_applied 00:00Z (capped at now), plus a second
  row when created with another status (lib/action-helpers.ts:44-53).
- updateApplicationStatus: validates against STATUSES, refuses a no-op, inserts a
  history row (past date -> noon UTC, capped at now), re-syncs, audits action 'status'
  (lib/application-actions.ts:154-195). UI: inline select
  (components/ApplicationTable.tsx:194-202) and the modal form "Update Status"
  (components/StatusHistoryModal.tsx:206-237). API: POST /api/v1/applications/[id]/status.
- deleteHistoryItem: deletes one row, re-syncs, audits 'remove_history'
  (lib/application-actions.ts:239-262). UI only (components/StatusHistoryModal.tsx:191-198).
- status_history.actor default 'web' (prisma/schema.prisma:140); "via MCP" is shown
  when actor='mcp' (components/StatusHistoryModal.tsx:187, 156).
- prisma/seed-dev.mjs creates no history row for an application whose path is just
  ['Applied'] (prisma/seed-dev.mjs:106-109), which differs from what writeInitialHistory
  does for real rows (lib/action-helpers.ts:50).

### 3.3 Categories
- Free-form label on applications.category (prisma/schema.prisma:23). Vocabulary stored
  as one app_settings row key='categories', JSON string array
  (lib/category-actions.ts:12-27, 45-51). Defaults: 9 names
  (lib/constants.ts:50-60). Blank -> 'Others' sentinel (lib/action-helpers.ts:19).
- setCategories: trim, drop blanks, case-insensitive dedupe, at least one
  (lib/category-actions.ts:29-56). Not audited. No /api/v1 route. UI:
  components/CategoriesEditor.tsx:26-36 on /settings (app/settings/page.tsx:16).
- Application writes never validate category against the vocabulary
  (lib/application-actions.ts:71,119; lib/job-actions.ts:350; lib/csv-actions.ts:183).
- getCategories returns `configured` (lib/category-actions.ts:12-25); no caller reads it
  (callers destructure only `categories`: app/jobs/page.tsx:9, app/applications/page.tsx:10,
  app/settings/page.tsx:10).
  CLAIM (lib/category-actions.ts:6, 20-21; lib/constants.ts:46): categories are picked
  "at onboarding" and a "first-run prompt" offers to set them. The Onboarding component
  has no category step (components/Onboarding.tsx:39-96).

### 3.4 CSV
- Export: all applications ordered by date_applied desc, columns company_name,
  job_title, application_url, date_applied, category, status, notes, last_updated
  (lib/csv-actions.ts:8-17, 92-108). No id, actor, history or posting link. Formula
  guard prefixes a quote (lib/csv-actions.ts:29).
- Import: requires company_name, job_title, date_applied columns
  (lib/csv-actions.ts:120-125); skips a row whose normalized company+title key already
  exists (lib/csv-actions.ts:142, 171-176); unknown status -> legacy map -> 'Applied'
  (lib/csv-actions.ts:178-180); writes row + initial history + audit 'add' with actor
  'web' (lib/csv-actions.ts:185-198). date_applied is only checked for presence
  (lib/csv-actions.ts:166). Import never links to a posting. UI:
  components/ImportCSVDialog.tsx, buttons at components/ApplicationsView.tsx:255-260.
  No API route.

### 3.5 Linking an application to a posting
- Storage: the link is job_postings.application_id (prisma/schema.prisma:47-48).
  applications has no posting column. "Unlinked" = an application with no posting
  pointing at it (lib/action-helpers.ts:65-70).
- The schema allows many postings per application (prisma/schema.prisma:29); code
  enforces one-to-one in linkPosting (lib/action-helpers.ts:81-84).
- Match tiers (lib/application-match.ts:97-103): 1 = same URL identity
  (lib/application-match.ts:71-82), 2 = same normalized company and title, 3 = same
  company other title. Labels "Same posting" / "Same company and title" / "Same company"
  (components/LinkPostingsDialog.tsx:10). Tier-3 order uses a Dice word-overlap
  `titleSimilarity` (lib/application-match.ts:106-110, 114-120); deterministic, no model.
- getLinkSuggestions (lib/link-actions.ts:33-71): candidates are postings with
  application_id null and pipeline_status<>'removed' (lib/link-actions.ts:52-55), any
  verdict or source_state; tier 1/2 always returned, tier 3 capped at 5 (list) or 50
  (one application) (lib/link-actions.ts:28-29, 57-60).
- A link is always an explicit call naming both ids (lib/link-actions.ts:73-81).
  `applied_match` on a posting row is display only (lib/job-actions.ts:259-260, 290).
- Duplicate rule: same normalized company+title key = same application unless each is
  linked to its own posting (lib/application-match.ts:59-63, lib/action-helpers.ts:102-107).

### 3.6 What "Mark Applied" does
See row 1 of section 2. Columns touched: applications (9 columns, new row),
status_history (1 row), audit_log (1 row), job_postings.pipeline_status,
job_postings.application_id, job_postings.updated_at. The date defaults to the server's
local today (lib/job-actions.ts:334, lib/utils.ts:25-29) or a validated YYYY-MM-DD
(lib/action-helpers.ts:92-96).

### 3.7 Can an application exist without a posting link?
Yes. addApplication without job_id (lib/application-actions.ts:54-101; the web form
never sends job_id: components/AddApplicationForm.tsx:19-26), CSV import
(lib/csv-actions.ts:185-196), and any application whose posting was unlinked by FK.
The Applications table shows a "Link to a posting" button exactly for these
(components/ApplicationTable.tsx:207-212).

### 3.8 Application sort / filter
- Sort: one column of company | date | status, asc/desc, tie id desc; default date desc
  (lib/application-actions.ts:11-12, 28-29, 45; components/ApplicationTable.tsx:79, 90-99).
- Filters: search (company or title contains), current status, "Any History" (has a
  history row with that status), category (lib/application-actions.ts:24-37;
  components/ApplicationTable.tsx:106-144).

---------------------------------------------------------------------------------------

## 4. Candidate profile, settings, onboarding, setup, confirmation gate

### 4.1 The candidate_profile row (id=1)
Fields (prisma/schema.prisma:227-249): title_include, title_exclude, max_age_days,
locations, work_authorization, security_clearance, exclude_internships,
exclude_contract, education, experience, target_roles, open_to, not_interested,
custom_packs, custom_triage_context, version, actor, changed_at, confirmed_at,
updated_at.

Editable set and validation (lib/candidate-profile.ts):
- PROFILE_FIELDS (lib/candidate-profile.ts:45-46); unknown keys rejected (117-119).
- List limits [items, chars]: title_include/exclude 100/100, locations 50/100,
  target_roles/open_to/not_interested 30/200 (lib/candidate-profile.ts:34-35).
- max_age_days integer 0..3650 (lib/candidate-profile.ts:39, 127-133).
- work_authorization blank or one of citizen | permanent resident |
  authorized-no-sponsorship | needs visa sponsorship (lib/constants.ts:25,
  lib/candidate-profile.ts:134-140).
- security_clearance free text <= 100 (lib/candidate-profile.ts:38, 141); the form offers
  none/secret/top secret/ts-sci (components/SettingsPanel.tsx:28-29).
- education [{degree, field}], degree in none | high school | associate | bachelor's |
  master's | phd (lib/constants.ts:30, lib/candidate-profile.ts:70-80).
- experience [{title, company, years 0..60}] (lib/candidate-profile.ts:82-91).
- custom_triage_context {profile_text (JSON object unless unchanged), yoe_context
  non-empty} or null (lib/candidate-profile.ts:96-112).
- custom_packs can only be set to null (lib/candidate-profile.ts:150-153).
- Derived, never stored: highest_degree, total_years, triage_configured, packs
  ('custom'|'default') (lib/candidate-profile.ts:159-166, 200-203).
- confirmed_at, version, actor, changed_at are not in PROFILE_FIELDS, so a patch cannot
  set them.

### 4.2 Who can write
| action | what | UI | API | audited |
|---|---|---|---|---|
| setCandidateProfile (lib/profile-actions.ts:45-75) | merge patch; no-op writes nothing; otherwise upsert with version+1, actor, changed_at, updated_at | "Save profile" (components/SettingsPanel.tsx:105-120, 313) | PUT /api/v1/candidate-profile, actor 'mcp' (app/api/v1/candidate-profile/route.ts:6-8) | yes: entity candidate_profile, add/update, custom_packs masked to '(custom)' (lib/profile-actions.ts:21, 65-68) |
| confirmCandidateProfile (lib/profile-actions.ts:28-43) | sets confirmed_at once (where confirmed_at is null); requires a row and at least one hard requirement | "Confirm profile and start evaluating" (components/ConfirmProfileButton.tsx:13-22), rendered inside the Onboarding step only (components/Onboarding.tsx:95) | none | yes: action 'confirm', actor hard-coded 'web' (lib/profile-actions.ts:37-38) |

CLAIM (lib/profile-actions.ts:23-27): "No /api/v1 route and no MCP tool: the human who
pays confirms." Code: there is no route, and the function contains no caller check; it
is an exported function of a 'use server' file (lib/profile-actions.ts:1, 28).

### 4.3 Where it is displayed
- /settings form with sections "Search scope", "Hard requirements", "Background",
  "Preferences (triage)" (components/SettingsPanel.tsx:128, 137, 161, 208, 253) and
  "Version N, last set by {actor}" (components/SettingsPanel.tsx:131).
- Onboarding steps (components/Onboarding.tsx:64-96).
- "Judged under profile vN" on posting rows (section 1.3).
- Jobs header mode: getJobsMode returns 'jev' when target_roles is non-empty or
  custom_triage_context is set (lib/job-actions.ts:146-158). This is the same rule as
  profileView.triage_configured (lib/candidate-profile.ts:203), implemented twice.

### 4.4 Setup / onboarding
- setupSteps (lib/candidate-profile.ts:221-231): requirements, triage, sources,
  first_fetch, confirmed; complete = requirements AND sources AND first_fetch AND
  confirmed (triage not required).
- getSetupStatus (lib/setup-actions.ts:13-34) adds aiClient = any audit_log,
  applications or status_history row with actor 'mcp' (lib/setup-actions.ts:18-19, 25),
  the intake funnel while unconfirmed (lib/setup-actions.ts:26), and wouldDiscard from
  the latest worker_runs.counts_json.screen.would_discard (lib/setup-actions.ts:29-32).
- Rendered by AppShell on every page until complete (components/AppShell.tsx:19, 38) as
  the card "Get set up" (components/Onboarding.tsx:36) with six steps: "Connect an AI
  client (recommended)", "Fill in your candidate profile in Settings", "Add at least one
  company board in Sources", "Optional: set up triage in Settings", "Wait for the first
  fetch", "Review what your profile lets through, then confirm it"
  (components/Onboarding.tsx:39, 64, 67, 68, 71, 74).
- MCP templates are read from apps/web/templates/mcp at request time
  (lib/setup-actions.ts:38-45).
- Copy that could not be verified in this zone (worker behavior): "Until you confirm,
  the worker only fetches and applies your title filters and hard requirements"
  (components/Onboarding.tsx:76-77) next to "A requirement you change now discards
  nothing until you confirm" (components/Onboarding.tsx:79-80) and the schema CLAIM
  "until the web checklist sets it, a pass runs no screen or triage"
  (prisma/schema.prisma:225-226).

### 4.5 Everything called profile / settings / preferences / setup / onboarding

| word | what it refers to | evidence |
|---|---|---|
| candidate profile | the candidate_profile row (id=1) | prisma/schema.prisma:227; lib/candidate-profile.ts:1-5 |
| "Profile (JSON)" / profile_text | a string inside custom_triage_context, sent verbatim to triage | lib/candidate-profile.ts:12, 96-112; components/SettingsPanel.tsx:298; components/ProfileEditors.tsx:169 |
| "JEV profile" | legacy audit entity `jev_profile`, text 'Updated the JEV profile' | lib/activity-actions.ts:133 |
| profile_version | candidate_profile.version stamped on job_screenings / job_jev_assessments | prisma/schema.prisma:89, 110; lib/job-actions.ts:135 |
| Settings (page) | /settings = candidate profile form + categories editor | app/settings/page.tsx:9-20; components/AppShell.tsx:11 |
| SettingsPanel | the candidate profile form only | components/SettingsPanel.tsx:70-72 |
| app_settings | key-value table holding only key 'categories' | prisma/schema.prisma:208-217; lib/category-actions.ts:13, 47 |
| "Preferences (triage)" | target_roles, open_to, not_interested | components/SettingsPanel.tsx:253-266 |
| "user preferences" | CLAIM describing app_settings | prisma/schema.prisma:208 |
| candidate_preferences | legacy audit entity, rendered as 'Updated hard requirements' | lib/activity-actions.ts:132 |
| setup | getSetupStatus / setupSteps / "Get set up" | lib/setup-actions.ts:13; lib/candidate-profile.ts:221; components/Onboarding.tsx:36 |
| onboarding | the Onboarding checklist component; also the onboard-board skill named in an error string | components/Onboarding.tsx:32; lib/watchlist-actions.ts:63 |
| confirmation gate | candidate_profile.confirmed_at | prisma/schema.prisma:247; lib/profile-actions.ts:28-43 |

No web UI shows or edits runtime settings (schedule, screen backend, caps). The Activity
strip prints what the last pass ran with, from worker_runs.config_json
(lib/pass-record.ts:97-101; lib/activity-actions.ts:44).
CLAIM (components/ActivityTab.tsx:91): "Settings shows the configured values". The
Settings page shows only the candidate profile and categories (app/settings/page.tsx:13-18).

---------------------------------------------------------------------------------------

## 5. API routes

Auth helper: lib/api-v1.ts. `authorize` reads env ATS_API_KEY_READ_WRITE and
ATS_API_KEY_READ (lib/api-v1.ts:14-15); neither set -> 503 (16); header must match
`Bearer <key>` (17); comparison is timingSafeEqual over sha256 digests (10-11, 19);
no match -> 401 (20); read key on a write route -> 403 (21-23). `write` requires
read_write and a JSON object body (lib/api-v1.ts:31-56); `read` requires read scope
(lib/api-v1.ts:59-70). A `{success:false}` result or a thrown error -> 400.

Loopback: there is no IP or host check in lib/api-v1.ts and no middleware file under
apps/web/src. The image listens on 0.0.0.0 (apps/web/Dockerfile:57). The loopback
property comes from the compose port binding `${WEB_BIND:-127.0.0.1}:3000:3000`
(docker-compose.yml:30, out of zone).

| path | method | scope | wraps | evidence |
|---|---|---|---|---|
| /api/v1/applications | POST | read_write | addApplication (rejects an unknown status instead of defaulting) | app/api/v1/applications/route.ts:7-25 |
| /api/v1/applications/[id] | PATCH | read_write | updateApplicationDetails | app/api/v1/applications/[id]/route.ts:6-15 |
| /api/v1/applications/[id]/status | POST | read_write | updateApplicationStatus | app/api/v1/applications/[id]/status/route.ts:6-8 |
| /api/v1/applications/[id]/link | POST | read_write | linkApplication | app/api/v1/applications/[id]/link/route.ts:6-11 |
| /api/v1/candidate-profile | PUT | read_write | setCandidateProfile | app/api/v1/candidate-profile/route.ts:6-8 |
| /api/v1/jobs/[id]/applied | POST | read_write | markJobApplied with {stage:'all'} | app/api/v1/jobs/[id]/applied/route.ts:7-10 |
| /api/v1/jobs/[id]/triage | POST | read_write | setTriageOverride | app/api/v1/jobs/[id]/triage/route.ts:6-8 |
| /api/v1/jobs/[id]/triage | DELETE | read_write | clearTriageOverride | app/api/v1/jobs/[id]/triage/route.ts:10-12 |
| /api/v1/link-suggestions | GET | read | getLinkSuggestions (?application_id, ?job_id) | app/api/v1/link-suggestions/route.ts:7-13 |
| /api/v1/watchlist | POST | read_write | addWatchedCompany (dry_run supported) | app/api/v1/watchlist/route.ts:6-18 |
| /api/v1/watchlist/[id] | DELETE | read_write | removeWatchedCompany | app/api/v1/watchlist/[id]/route.ts:6-8 |
| /api/quota | GET | none | reads quota.json beside the DB file (or QUOTA_FILE) | app/api/quota/route.ts:16-36 |
| /api/health | GET | none | `SELECT 1 FROM job_postings LIMIT 1`; 200 or 503 | app/api/health/route.ts:12-44 |

Every /api/v1 route passes actor 'mcp' literally.
Actions with no route: deleteApplication, deleteHistoryItem, setCategories,
confirmCandidateProfile, CSV import/export, and every read except link suggestions.

Server Actions: 10 files start with 'use server' and export 34 async functions
(activity 3, analytics 4, application 7, category 2, csv 2, job 6, link 2, profile 3,
setup 2, watchlist 3; e.g. lib/job-actions.ts:1, 146, 225, 304, 330, 402, 435). None of
them checks a key. CLAIM (docker-compose.yml:15, out of zone): "the 26 unauthenticated
server actions".

---------------------------------------------------------------------------------------

## 6. Pages and components

Routing: `/` redirects to /applications (app/page.tsx:4). Tabs: Applications, Jobs,
Sources, Activity, Settings (components/AppShell.tsx:6-12). Every page wraps itself in
AppShell, which loads setup status and the new-jobs badge on each navigation
(components/AppShell.tsx:19).

| page | shows | evidence |
|---|---|---|
| /applications | KPI chips; "Link postings", "Export", "Import"; "Add Application" form; applications table; "Application Timeline" heatmap; "Categories" donut; "Status Flow" Sankey; history/edit modal; link dialog; import dialog | app/applications/page.tsx:9-30; components/ApplicationsView.tsx:247-308; components/ApplicationsTab.tsx:43-106 |
| /jobs | "Discovered Jobs": one table (Role, Company, Location, Posted, Actions), detail modal, Mark applied dialog | app/jobs/page.tsx:8-14; components/JobsView.tsx:157-207; components/DiscoveredJobsTable.tsx:126-130 |
| /sources | "Watched boards": add by URL, table (Company, Source, Last fetch, Postings (30d), Remove) | app/sources/page.tsx:7-13; components/SourcesTab.tsx:173-237 |
| /activity | "System status" (last pass, 6 stats, quota bar), "Intake funnel" (latest pass and last 7 days), "Timeline" | app/activity/page.tsx:7-13; components/ActivityTab.tsx:86-163 |
| /settings | "Candidate profile" form, "Application categories" | app/settings/page.tsx:9-20 |

### 6.1 Posting sort order
- Jobs list: fixed `ORDER BY p.posted_at DESC, p.id DESC` (lib/job-actions.ts:230). No
  sort control exists in the table (components/DiscoveredJobsTable.tsx:105-120). The
  `sort` filter key accepts only 'posted' (lib/job-actions.ts:17, 37, 60) and is never
  consulted when building the ORDER BY. posted_at is a stored fact: CLAIM
  (prisma/schema.prisma:54) board posting date, scrape-date fallback.
- Jobs nav badge: counts by created_at (lib/job-actions.ts:305-308), a stored fact.
- Link picker: tier, then title word overlap, then id desc
  (lib/application-match.ts:118); applications ordered by best tier then id desc
  (lib/link-actions.ts:66). Deterministic string logic.
- No ordering in this zone uses a model-produced field. Model-produced fields are used
  as a filter only: the default list is `stage='keep'`, which depends on verdict and the
  override (lib/job-actions.ts:142).

### 6.2 Posting filters
- Search over job_title, company_name, location; with "Search in JD" also description
  (lib/job-actions.ts:184-195; components/DiscoveredJobsTable.tsx:107-114). Max 200
  chars (lib/job-actions.ts:40).
- "Posted within": Any time / Posted today or yesterday / Past 7 days / Past 30 days ->
  `posted_at >= <local date>` (components/DiscoveredJobsTable.tsx:66-69, 115-119;
  lib/job-actions.ts:183).
- Server-only filter keys with no UI control: `stage` and `screenOutcome`
  (lib/job-actions.ts:39, 178-182, 196-198).
- Page size 25 (components/JobsView.tsx:15), server cap 100 (lib/job-actions.ts:228).

### 6.3 Other sorts and filters
- Applications: section 3.8.
- Sources: client-side sort by name or postings_30d (components/SourcesTab.tsx:35, 137,
  146-149, 202-205); server default name asc (lib/watchlist-actions.ts:33); filters
  search, source, health incl. "Needs attention" (components/SourcesTab.tsx:43, 141-145,
  184-196).
- Activity timeline: at desc, then source rank, then id desc (lib/activity-actions.ts:103);
  capped at 500 rows per source (lib/activity-actions.ts:70, 104-109).
- Status history: timestamp desc, id desc (lib/application-actions.ts:229-232).

### 6.4 Job detail modal sections (components/JobDetailModal.tsx)
1. "Disqualified (em dash) {reason}" banner from legacy score_detail (lines 101-109).
2. "Status": raw effective status badge, profile version, JEV reason codes, override
   line (lines 111-133).
3. "Source evidence": source state badge, content revision, last check text, "Standalone
   screen: {freshness}" and, when legacy evidence exists, "Fit-pipeline screen:
   {freshness}" (lines 135-171).
4. "Job triage": badge from TRIAGE_STATUS_LABELS + reason + "Candidate status means
   retained for fit research, not qualified." (lines 173-186).
5. "Standalone advisory screen": "Advisory (middot) {No standalone record | Provider
   error | Disqualified | No disqualifier found | Unknown}" (lines 56-64, 188-206).
6. "Legacy screen evidence in fit record": per-check Passed/Failed/Unknown (lines 209-228).
7. "Job Description" (lines 231-242); "Open Posting", "Mark Applied", "Applied" badge
   (lines 245-258).

Because the Jobs page only ever loads keep-stage rows (section 1.4), these branches
cannot be reached from the web UI with data the list returns: the "Applied" badge
(line 257), the skip/discarded badge variant (line 115) and "Confirmed closed"
(line 141).

---------------------------------------------------------------------------------------

## 7. Score, tier, rank, fit, match, assessment, recommended, quota

| item | reads | is the data still written? | mounted in a reachable page? |
|---|---|---|---|
| components/preselection/AssessmentPanel.tsx (shows "Synthetic assessment preview", per-component "{score} / 100", JD evidence quotes; lines 43-103) | a `value` prop validated by normalizeAssessmentView (line 44) | A Python projector with the same scope string exists (apps/worker/ats_worker/preselection/view.py:17) but no web code fetches or passes such a value | No. Only importer is components/__tests__/AssessmentPanel.test.tsx |
| lib/assessment-view.ts (normalizeAssessmentView, lines 238-293; scope 'synthetic_assessment_view', line 241) | same | same | No. Importers: components/preselection/AssessmentPanel.tsx:1 and lib/__tests__/assessment-view.test.ts |
| lib/score-detail.ts safeParseDetail (lines 4-12) | job_postings.score_detail | CLAIM prisma/schema.prisma:42 "legacy ... the worker no longer writes it"; grep finds one stamping UPDATE (apps/worker/ats_worker/db.py:685) | Yes: components/JobDetailModal.tsx:13, 40, 79 -> /jobs. Feeds the "Disqualified" banner and "Legacy screen evidence in fit record" |
| lib/screen-summary.ts legacyScreenEvidence (lines 193-205) | score_detail.screen | same | Yes, as `legacy_screen_evidence` (lib/job-actions.ts:286) -> components/JobDetailModal.tsx:165 |
| lib/source-lifecycle.ts fit_freshness (lines 45-69, 104) | score_detail.assessment | same | Computed on every row (lib/job-actions.ts:288) but no component reads fit_freshness |
| lib/source-lifecycle.ts combined_screen_freshness (line 106) | score_detail.screen + revision | same | Yes: components/JobDetailModal.tsx:166-167 |
| lib/triage-summary.ts label "Candidate (middot) retained for fit research" (line 13) and reason text (line 232) | job_screenings.result_json + pipeline_status | job_screenings is live (worker) | Yes: components/JobDetailModal.tsx:173-185 |
| components/QuotaBar.tsx (percent bars per usage window, re-login notice; lines 59-115) | GET /api/quota (line 68) | Yes by grep: worker calls capture_usage after a screen pass when the provider has a quota (apps/worker/ats_worker/run.py:334-338, QUOTA_FILE at run.py:62) | Yes: components/ActivityTab.tsx:120 -> /activity |
| app/api/quota/route.ts | quota.json beside DATABASE_URL's file, or QUOTA_FILE (lines 16-20); as_of = file mtime (line 30) | same | route is live |
| "Triage cost, 7d" stat | sum of job_jev_assessments.cost_usd, last 7 days (lib/activity-actions.ts:23-24, 29, 49) | worker-owned table | Yes: components/ActivityTab.tsx:116 |
| MatchTier 1/2/3 (lib/application-match.ts:13, 97-103) | application vs posting text/URL | n/a (computed) | Yes: link dialog and Mark applied dialog. Not a fit tier |
| titleSimilarity "score" (lib/application-match.ts:106-120) | titles | n/a | internal ordering only |
| "recommended" | only "Connect an AI client (recommended)" (components/Onboarding.tsx:39) and the schema comment's `recommended_resume` (prisma/schema.prisma:42) | - | - |
| rank | degree order (lib/constants.ts:27-30), rankPostings (lib/application-match.ts:114), timeline tie-break (lib/activity-actions.ts:98-103) | - | none ranks postings by fit |

"Fit" survives in three user-visible strings: "Fit-pipeline screen"
(components/JobDetailModal.tsx:166), "Legacy screen evidence in fit record"
(components/JobDetailModal.tsx:211), "retained for fit research"
(lib/triage-summary.ts:13, 232; components/JobDetailModal.tsx:183).
CLAIM (lib/job-actions.ts:17, 224): "no fit or fetched order". Code agrees (section 6.1).

"Assessment" names four different things: JEV rows job_jev_assessments
(prisma/schema.prisma:100; "Triage assessed, 24h" components/ActivityTab.tsx:115); the
requirements screen's assessment_time (lib/screen-summary.ts:184); the legacy fit
`assessment` object inside score_detail (lib/source-lifecycle.ts:57-59); the synthetic
preselection AssessmentView (lib/assessment-view.ts:22).

---------------------------------------------------------------------------------------

## 8. One-shot scripts and legacy data files

| file | what it does | how invoked | still referenced |
|---|---|---|---|
| prisma/migrate-statuses-205.mjs (28 lines) | rewrites applications.status and status_history.status through legacy-statuses.json, then deletes consecutive duplicate history rows (lines 16-26) | manual `node`, DATABASE_URL arg (lines 7, 11-12). Not in package.json scripts (apps/web/package.json:5-13), Makefile, CI or Dockerfile CMD | src/__tests__/status-migration.int.test.ts:11; docs/SPEC.md:2103; CHANGELOG.md:271 |
| prisma/migrate-expired-230.mjs (19 lines) | UPDATE job_postings: expired -> source_state closed, pipeline_status new, outcome confirmed_closed (lines 14-17) | manual `node` (line 7). Same: no script/Makefile/CI | docs/SPEC.md:2196; CHANGELOG.md:227, 395. No test references it |
| prisma/backfill-applied-history-243.mjs (54 lines) | adds the initial 'Applied' history row where missing and recomputes applications.status from history (lines 19-52) | manual `node` (line 12). Same | src/__tests__/history-backfill.int.test.ts:10; docs/SPEC.md:2374; CHANGELOG.md:219 |
| prisma/seed-dev.mjs (123 lines) | appends N random applications with history trails; clears nothing (lines 75-118) | `make seed-dev` (Makefile:77-78); not a package.json script | CHANGELOG.md:3334 |
| lib/legacy-statuses.json (11 lines) | 9 old status names -> 3 current ones | imported at lib/constants.ts:1; read from disk at prisma/migrate-statuses-205.mjs:13 | live: CSV import uses it (lib/csv-actions.ts:180) |
| e2e/helpers/seed.mjs (161 lines) | deterministic e2e fixture | imported by the e2e specs | e2e only |

Notes:
- All of prisma/ (schema and the four .mjs files) is copied into the runtime image
  (apps/web/Dockerfile:49). CLAIM on the line above it (apps/web/Dockerfile:47):
  "Prisma schema only". .dockerignore excludes only db files from that directory (apps/web/.dockerignore:17-18).
- prisma/seed-dev.mjs:16-17 CLAIM "Mirrors apps/web/src/lib/constants.ts" with a
  category list SWE, MLE, DS, ...; lib/constants.ts:50-60 holds a different list.
- CI (.github/workflows/ci.yml:37, 96) runs only `npx prisma generate`; no one-shot.
- apps/web/README.md:25-29 lists dev/build/start/lint/test; package.json also has
  test:integration, test:coverage, test:e2e (apps/web/package.json:11-13).

e2e spec names:
- e2e/apply-loop.spec.ts:18 "marking a posting applied removes it from the list and adds it to Applications"
- e2e/apply-loop.spec.ts:30 "a posting already applied to by hand links to that application from Mark applied"
- e2e/apply-loop.spec.ts:44 "Applications lists the postings an unlinked application may belong to; one click links"
- e2e/discovered.spec.ts:8 "Discovered Jobs lists only postings for you, as job-board rows"
- e2e/discovered.spec.ts:38 "Undo restores an earlier override instead of deleting it"
- e2e/discovered.spec.ts:49 "a keep override rescues a requirements discard into postings for you"
- e2e/empty-state.spec.ts:10 "the discovered queue shows an empty state when there are no postings"
- e2e/empty-state.spec.ts:16 "/ lands on Applications, each tab is its own route, and a fresh install shows the setup checklist"
- e2e/login-notice.spec.ts:3 "Codex login notice appears and clears after the next healthy snapshot"
- e2e/sources-activity.spec.ts:8 "Sources adds a board from a careers URL and removes one after a confirm"

---------------------------------------------------------------------------------------

## 9. Presentation modules and their Python twins

| TS module | concept | buckets / labels | Python location | do they differ? |
|---|---|---|---|---|
| lib/intake-funnel.ts | where each listing a pass saw went; latest pass + last 7 days | stages filters, new, evaluated, requirements, triage, closed (lines 97-102); reasons title, age, feed_gate / already_stored, duplicate, unreadable, closed, unaccounted / pending, not_evaluated / per-check names / skip / closed (lines 57-58, 99-102); `open` | apps/worker/ats_worker/mcp/intake_funnel.py:25-131 | Same rule on reading. TS-only: display labels STAGE_LABEL and REASON_LABEL (lines 120-131). Python-only: SEMANTICS text (intake_funnel.py:14-22). CLAIM both pinned by worker/tests/fixtures/intake-funnel-cases.json (lib/intake-funnel.ts:4-5) |
| lib/pass-record.ts | the latest worker_runs row as text | state never / failed: X / running for X / finished in X (lines 66-85); problems (lines 79-94); lines Fetch, Feed, Closures, Aged out unevaluated, Screen, Triage (lines 106-139) | none found by grep | web only |
| lib/screen-summary.ts | outcome of the requirements screen | not_screened, provider_error, disqualified, no_disqualifier_found, unknown (lines 1-7) | apps/worker/ats_worker/mcp/read_repository.py:209-235 (SQL), 365-405 (_screen_summary) | Default provider_error text differs: "Screening provider failed." (lib/screen-summary.ts:167) vs "Screening provider failed; retry is pending." (read_repository.py:371). The outcome rule also exists a third time as SQL in the web (lib/job-actions.ts:83-107) |
| lib/triage-summary.ts | a display summary of the requirements result | rule_disqualified "Rule-based rejection", screen_disqualified "Standalone screening rejection", candidate "Candidate (middot) retained for fit research", needs_review "Needs review" (lines 10-15) | apps/worker/ats_worker/mcp/read_repository.py:293-362 | Same statuses and reason strings on reading. Labels are TS-only. CLAIM pinned by job_triage_contract.json (lines 198-201) |
| lib/board-health.ts | one state per watchlist board | never_fetched, disabled, fetch_failed, empty, details_failed, bodyless, kept_zero, teaser, ok (lines 12-13); UI labels at components/SourcesTab.tsx:38-42 | apps/worker/ats_worker/db.py:200-233 | Same on reading |
| lib/source-lifecycle.ts | source state + freshness of assessments vs content revision | state unknown/available/closed; freshness not_assessed/current/stale/unknown/provider_error (lines 3-16) | apps/worker/ats_worker/mcp/read_repository.py:413-480; apps/worker/ats_worker/source_lifecycle.py:8-13, 32-56 | Same on reading; error-category list duplicated (lib/source-lifecycle.ts:71-76 vs source_lifecycle.py:8-13) |
| lib/candidate-profile.ts | profile validation, derived fields, setup rule | section 4 | apps/worker/ats_worker/profile.py:36-64 (DEGREES, highest_degree, total_years, PROFILE_FIELDS); apps/worker/ats_worker/mcp/read_repository.py:123-140 (setup_steps); config.py:104 (is_empty) | setup rule same on reading. Size limits (lib/candidate-profile.ts:34-41): Python counterpart not checked |
| lib/job-actions.ts STATUS_SQL | effective status | keep/skip/verdict | apps/worker/ats_worker/mcp/read_repository.py:243 | identical string; STAGE_SQL has no Python twin |
| lib/board-url.ts | careers URL -> (source, slug) | - | CLAIM port of worker feed/resolve.py (lines 1-5) | not checked |
| lib/recipe-schema.ts | recipe validation | - | apps/worker/ats_worker/recipe_schema.py:16 reads the same JSON file from the web tree | one schema file, two validators |

Hand-synced constants: VALID_SOURCES (lib/constants.ts:66-78 vs
apps/worker/ats_worker/config.py:35), RECIPE_SOURCES (lib/constants.ts:83 vs config.py:41),
WORK_AUTHORIZATIONS (lib/constants.ts:25 vs config.py:56), DEGREES (lib/constants.ts:30 vs
profile.py:36), LOW_CONTEXT_MAX_DESCRIPTION_LENGTH (lib/constants.ts:87 vs db.py:23),
TEASER_MEDIAN_CHARS (lib/board-health.ts:17 vs db.py:200), pipeline status set
(lib/triage-summary.ts:28-30 vs read_repository.py:48-50), application statuses
(lib/constants.ts:3-11 vs read_repository.py:52).

"Triage" has two meanings inside the web: (a) the paid keep/skip stage (JEV)
(components/SettingsPanel.tsx:253-257, lib/pass-record.ts:129-138,
components/ActivityTab.tsx:115-117, lib/intake-funnel.ts:125); (b) `triage_summary` /
"Job triage" in the modal, which summarizes the hard-requirements screen
(job_screenings), not JEV (lib/triage-summary.ts:198-205,
components/JobDetailModal.tsx:173-186). A third use, "triage override"
(job_triage_overrides), is the operator's keep/skip.

---------------------------------------------------------------------------------------

## 10. Vocabulary for removal

| term | where | what it means in code |
|---|---|---|
| "Not interested" (button) | components/DiscoveredJobsTable.tsx:173-174; components/JobsView.tsx:132-146 | a triage override row decision='skip', reason 'Not interested (web)' |
| not_interested (profile field) / "Not interested" (form label) | prisma/schema.prisma:241; components/SettingsPanel.tsx:264-265 | a list of role kinds; "Postings mainly about these are marked skip" by triage. Not the button |
| Hidden / Hid / hiding | toast components/JobsView.tsx:146; timeline lib/activity-actions.ts:123; ref components/JobsView.tsx:134; comment components/JobsView.tsx:48 | same thing as the skip override. (MCP side has its own `_HIDDEN_SQL` = new AND status in skip/discarded: apps/worker/ats_worker/mcp/read_repository.py:250) |
| override | lib/job-actions.ts:395-453; prisma/schema.prisma:121-133 | the job_triage_overrides row, keep or skip |
| rescue | lib/job-actions.ts:396; components/Onboarding.tsx:81; e2e/discovered.spec.ts:49 | a keep override on a discarded posting |
| Kept / "Cleared the keep/skip override" | lib/activity-actions.ts:122-123 | keep override set / override deleted |
| skip | verdict value and override decision (lib/job-actions.ts:132, 404); stage (lib/job-stages.ts:15); funnel reason (lib/intake-funnel.ts:101); pass line (lib/pass-record.ts:134) | triage said no, or the operator said no |
| skipped (requirements copy) | components/SettingsPanel.tsx:28, 171, 185, 192 | used for hard-requirement failures, which everywhere else are "discarded" |
| skipped (stage) | lib/pass-record.ts:123, 131; lib/board-health.ts:8; components/SourcesTab.tsx:54 | a worker stage or board that did not run |
| skipped (CSV) | lib/csv-actions.ts:132, 173; components/ImportCSVDialog.tsx:69 | a duplicate import row |
| discarded | verdict value (lib/intake-funnel.ts:84); stage (lib/job-stages.ts:15); legacy pipeline_status (lib/triage-summary.ts:29); copy components/SettingsPanel.tsx:163, 229, components/Onboarding.tsx:65, 80 | a hard requirement failed. Two different columns can hold the word (verdict now, pipeline_status in legacy rows) |
| would_discard | lib/setup-actions.ts:32; lib/pass-record.ts:124; components/Onboarding.tsx:89 | dry-run count while unconfirmed |
| disqualified / Disqualified | screen outcome (lib/screen-summary.ts:4); JSON key (lib/triage-summary.ts:177); banner components/JobDetailModal.tsx:105; label line 60 | the screen result says a requirement failed (same event as verdict discarded, different layer) |
| rule_disqualified / screen_disqualified, "rejection" | lib/triage-summary.ts:2-3, 11-12 | same event again, split by deterministic vs model check |
| "Removed by a requirement" / "Removed by triage" | lib/intake-funnel.ts:124-125 | funnel labels for verdict discarded / skip. Nothing is deleted |
| `removed` (funnel field) | lib/intake-funnel.ts:11, 93-95 | count a funnel stage subtracts |
| removed (pipeline_status) | lib/job-actions.ts:180, 344; lib/link-actions.ts:47; lib/action-helpers.ts:85 | a posting excluded from every list and from linking. No writer found |
| Removed (board) | lib/activity-actions.ts:119; components/SourcesTab.tsx:160 | a watched_companies row deleted |
| Removed (history) / remove (audit action) | lib/activity-actions.ts:127-129; lib/action-helpers.ts:55-56 | a status_history row or application deleted |
| dropped / Drop | components/SettingsPanel.tsx:138, 153; lib/intake-funnel.ts:61-62, 70, 121; components/Onboarding.tsx:77 | filtered at fetch (title, age, feed gate) and never stored |
| "Not a new posting" | lib/intake-funnel.ts:122 | already stored, duplicate, unreadable or inactive at the board |
| closed | source_state (lib/job-actions.ts:138); stage (lib/job-stages.ts:15); funnel stage and reasons (lib/intake-funnel.ts:58, 65, 102, 126, 130); "Confirmed closed" components/JobDetailModal.tsx:141 | the board no longer lists it. In the funnel, `closed` appears twice with different meanings: fetch `inactive` under stage `new` (line 65) and keep+source closed under stage `closed` (line 102) |
| Closures / expire | lib/pass-record.ts:114-116 | the worker's re-check stage; counts key is `expire` while the label says "Closures" |
| expired | lib/triage-summary.ts:29; prisma/migrate-expired-230.mjs:17; lib/job-stages.ts:4 | legacy pipeline_status, replaced by source_state closed |
| not_evaluated / "aged out" / "Aged out unevaluated" | lib/job-stages.ts:11; lib/intake-funnel.ts:130; components/ActivityTab.tsx:118 | left the evaluation window before a verdict |
| "Not evaluated" (funnel stage label) | lib/intake-funnel.ts:123 | pending + not_evaluated together |
| cut | lib/link-actions.ts:24; lib/activity-actions.ts:96 | only in comments, about list truncation |
| archived | - | not used anywhere in the zone |
| Rejected / Withdrew | lib/constants.ts:9-10 | application statuses; unrelated to postings |

Same meaning, different names:
- operator skip: "Not interested" = "Hidden" = "Hid" = skip override.
- requirement failure: discarded (verdict) = disqualified (screen outcome) =
  rule_disqualified/screen_disqualified = "rejection" = "Removed by a requirement" =
  "skipped" in the Hard requirements help text.
- gone from the board: closed (source_state) = "Closures" = `expire` (counts key) =
  expired (legacy status) = `inactive` (fetch tally).
- too old to evaluate: not_evaluated = "aged out".
Same name, different meaning: "Not interested" (button vs profile list), "closed"
(two funnel positions), "skipped" (requirement fail vs stage not run vs CSV duplicate),
"removed" (pipeline_status vs funnel count vs deleted row), "triage" (section 9).

---------------------------------------------------------------------------------------

## 11. Dead code candidates

Whole modules with no importer outside tests:
- components/preselection/AssessmentPanel.tsx (104 lines); only
  components/__tests__/AssessmentPanel.test.tsx imports it.
- lib/assessment-view.ts (293 lines); imported only by that panel (line 1 of the panel)
  and lib/__tests__/assessment-view.test.ts.

Exports or constants with no non-test reader:
- LOW_CONTEXT_MAX_DESCRIPTION_LENGTH (lib/constants.ts:87). Only mention elsewhere is a
  comment in test-utils/factories.ts:27. CLAIM (lib/constants.ts:85-86): the Discovered
  Jobs table labels a row "Short JD"; no component contains that string. The Python twin
  (apps/worker/ats_worker/db.py:23) has no other reference in ats_worker by grep.
- sameCompany (lib/application-match.ts:45-47): tests only.
- getCategories().configured (lib/category-actions.ts:12-25): never read.
- SourceLifecycleSummary.fit_freshness (lib/source-lifecycle.ts:13, 104): never read.
- JobPostingsFilter.sort / JOB_SORTS (lib/job-actions.ts:17, 32, 37, 60): one legal
  value, no effect on the query.
- JobPostingsFilter.screenOutcome and SCREEN_OUTCOME_SQL (lib/job-actions.ts:28, 68,
  82-107, 121-126, 196-198): no non-test caller passes it.
- Named stage filters other than 'all' / 'for_you' (lib/job-actions.ts:53-54, 182): no
  non-test caller.
- Row field `stage` (lib/job-actions.ts:244; components/DiscoveredJobsTable.tsx:37):
  selected, never rendered.
- JobPosting.pipeline_error (components/DiscoveredJobsTable.tsx:34): typed, never rendered.
- Audit text branches for entities candidate_preferences and jev_profile
  (lib/activity-actions.ts:132-133): no web writer of those entities. Whether old
  audit_log rows with those entities still exist could not be determined (no DB access).
- Unreachable modal branches listed in section 6.4.
- feed_unresolved table (prisma/schema.prisma:193-206): no web reader; CLAIM
  (prisma/schema.prisma:192) "not yet surfaced in the UI" matches.

Exported but only used inside their own file (not dead, just wider than needed):
TRIAGE_STATUSES (lib/triage-summary.ts:1), CHART_STATUSES (lib/constants.ts:42),
TEASER_MEDIAN_CHARS (lib/board-health.ts:17), FUNNEL_WINDOW_MS (lib/intake-funnel.ts:7),
TRIAGE_FIELDS / PROFILE_FIELDS (lib/candidate-profile.ts:43-46), authorize
(lib/api-v1.ts:13), standaloneScreenOutcome (lib/screen-summary.ts:127), TABS
(components/AppShell.tsx:6).

Stale comments found while checking importers:
- lib/action-helpers.ts:6 says searchClause has "all three call sites"; there is one
  (lib/application-actions.ts:36).
- prisma/schema.prisma:174-184 describes audit_log as "watchlist adds/removes" with
  action "add | remove". Code writes actions add, update, status, remove_history,
  remove, link, confirm over entities applications, job_triage_overrides,
  candidate_profile, watched_companies (lib/action-helpers.ts:55-56;
  lib/job-actions.ts:422-423, 443-444; lib/profile-actions.ts:37-38, 66;
  lib/watchlist-actions.ts:18-21).
- prisma/schema.prisma:186 indexes audit_log on (entity, id); id is the primary key.
  Lookups in code are by entity/action/actor, never by (entity, id)
  (lib/activity-actions.ts:88-89; lib/setup-actions.ts:18-19).

---------------------------------------------------------------------------------------

## Concept table

Flags: SNDM = SAME-NAME-DIFFERENT-MEANING, DNSM = DIFFERENT-NAME-SAME-MEANING, DEAD,
LEGACY, DUP-PY = DUPLICATED-IN-PYTHON.

| name | kind | defined at | written by | read by | values | flags |
|---|---|---|---|---|---|---|
| pipeline_status | column | prisma/schema.prisma:43 | web: lib/job-actions.ts:381, lib/action-helpers.ts:87 (applied), lib/application-actions.ts:213 (new); worker insert 'new' | lib/job-actions.ts:138, 180, 344; lib/triage-summary.ts:28-31; components/JobDetailModal.tsx:252-257 | live: new, applied; no writer found: removed; legacy: scored, notified, discarded, failed, expired | LEGACY (6 of 8 values), SNDM ("discarded" also a verdict; "status" overloaded) |
| verdict | column | prisma/schema.prisma:44 | worker only | lib/job-actions.ts:132; lib/intake-funnel.ts:82-102; lib/activity-actions.ts:26-27 | pending, keep, skip, discarded, not_evaluated | - |
| effective status (`status`) | derived SQL | lib/job-actions.ts:132 | - | lib/job-actions.ts:245; components/JobDetailModal.tsx:111-117 | override decision else verdict | DUP-PY (read_repository.py:243), SNDM ("status" = application status, pipeline status, run status, triage summary status) |
| stage (posting) | derived SQL | lib/job-actions.ts:138-139; lib/job-stages.ts:15 | - | lib/job-actions.ts:179-182, 244 | keep, skip, discarded, pending, not_evaluated, other, closed (+ all, for_you) | SNDM (4 meanings of "stage", section 1.4); only keep has a UI |
| for_you | filter | lib/job-actions.ts:22, 142 | - | lib/job-actions.ts:179-181, 308; components/AppShell.tsx:29-33 | stage = keep | DNSM ("Discovered Jobs", "postings for you", keep stage) |
| source_state | column | prisma/schema.prisma:55 | worker; one-shot prisma/migrate-expired-230.mjs:15 | lib/job-actions.ts:138; lib/source-lifecycle.ts:95; lib/intake-funnel.ts:102 | unknown, available, closed | DNSM (closed = Closures = expire = expired = inactive) |
| triage override | table job_triage_overrides | prisma/schema.prisma:124-133 | lib/job-actions.ts:418, 441 | lib/job-actions.ts:132, 172, 248-249 | decision keep, skip | DNSM ("Not interested", Hidden, Hid, Kept, rescue) |
| "Not interested" | UI string x2 | components/DiscoveredJobsTable.tsx:173; components/SettingsPanel.tsx:264 | - | - | button = skip override; label = profile list | SNDM |
| application_id | column (FK) | prisma/schema.prisma:47-48 | lib/job-actions.ts:382; lib/action-helpers.ts:87; nulled by FK on delete | lib/action-helpers.ts:65-70, 81-84; lib/link-actions.ts:53; lib/job-actions.ts:260 | null or applications.id | - |
| application status | column + history | prisma/schema.prisma:24, 135-144; lib/constants.ts:3-11 | lib/action-helpers.ts:30-36 (derived from history) | lib/analytics-actions.ts; components/ApplicationTable.tsx:194-202 | Applied, Screening, Interviewing, Offer, Accepted, Rejected, Withdrew | SNDM ("Screening" is also the requirements screen; "Rejected" vs triage "rejection") |
| No Response | chart pseudo-status | lib/constants.ts:42 | never stored | lib/analytics-actions.ts:44; components/SankeyChart.tsx:34, 41 | - | - |
| LEGACY_STATUS_MAP | data file | lib/legacy-statuses.json:2-10; lib/constants.ts:16 | - | lib/csv-actions.ts:180; prisma/migrate-statuses-205.mjs:13 | 9 old names | LEGACY (still live for CSV import) |
| category | free-form label | prisma/schema.prisma:23; app_settings key categories | lib/category-actions.ts:47; application writes | components/CategoryDonut.tsx; dropdowns | DEFAULT_CATEGORIES lib/constants.ts:50-60 | - |
| match tier | computed | lib/application-match.ts:13, 97-103 | - | lib/link-actions.ts:59-60; components/LinkPostingsDialog.tsx:10 | 1, 2, 3 | SNDM (not a fit tier; "match" not a fit match) |
| candidate profile | table row | prisma/schema.prisma:227-249 | lib/profile-actions.ts:34, 60; worker seed | lib/profile-actions.ts:16; lib/job-actions.ts:147; lib/setup-actions.ts:15 | section 4.1 | DUP-PY (profile.py), SNDM ("profile" also = profile_text, JEV profile) |
| triage_configured / jobs mode | derived | lib/candidate-profile.ts:203; lib/job-actions.ts:146-158 | - | components/JobsView.tsx:162-164; lib/candidate-profile.ts:225 | bool / 'jev' or 'screen' | duplicated inside the web, DUP-PY (read_repository.py:136) |
| confirmed_at | column | prisma/schema.prisma:247 | lib/profile-actions.ts:34-35 (web only) | lib/candidate-profile.ts:228 | null or ISO time | - |
| setup steps | derived | lib/candidate-profile.ts:221-231; lib/setup-actions.ts:13-34 | - | components/AppShell.tsx:38; components/Onboarding.tsx | aiClient, requirements, triage, sources, first_fetch, confirmed | DUP-PY (read_repository.py:123), DNSM (setup = onboarding = "Get set up") |
| settings | page / component / table | app/settings/page.tsx; components/SettingsPanel.tsx; prisma/schema.prisma:213 | - | - | page = profile + categories; table = categories only | SNDM |
| preferences | UI section / legacy entity / schema comment | components/SettingsPanel.tsx:253; lib/activity-actions.ts:132; prisma/schema.prisma:208 | - | - | triage wants / hard requirements (legacy) / categories | SNDM, LEGACY |
| triage | stage / summary / override | components/SettingsPanel.tsx:253-257; lib/triage-summary.ts:202; lib/job-actions.ts:395 | - | - | JEV keep-skip / requirements summary / operator override | SNDM |
| triage_summary | derived | lib/triage-summary.ts:202-237 | - | lib/job-actions.ts:287; components/JobDetailModal.tsx:173-186 | rule_disqualified, screen_disqualified, candidate, needs_review | DUP-PY, LEGACY wording ("fit research"), SNDM ("candidate") |
| screen outcome | derived | lib/screen-summary.ts:1-7, 127-149; lib/job-actions.ts:83-107 | - | lib/job-actions.ts:285; components/JobDetailModal.tsx:56-64, 188-206 | not_screened, provider_error, disqualified, no_disqualifier_found, unknown | DUP-PY, triplicated (TS fn, TS SQL, Python SQL), DNSM (disqualified = discarded) |
| source lifecycle summary | derived | lib/source-lifecycle.ts:78-108 | - | lib/job-actions.ts:288; components/JobDetailModal.tsx:135-171 | state + 3 freshness fields | DUP-PY; fit_freshness DEAD in web |
| score_detail | column (JSON) | prisma/schema.prisma:42 | CLAIM no longer written; one stamping UPDATE at apps/worker/ats_worker/db.py:685 | lib/score-detail.ts:4; lib/screen-summary.ts:193; lib/source-lifecycle.ts:45; components/JobDetailModal.tsx:79 | legacy fit + screen JSON | LEGACY |
| AssessmentPanel / assessment-view | component + lib | components/preselection/AssessmentPanel.tsx:43; lib/assessment-view.ts:238 | - | tests only | synthetic_assessment_view | DEAD (unmounted), DUP-PY (preselection/view.py), SNDM ("assessment") |
| QuotaBar / /api/quota | component + route | components/QuotaBar.tsx:59; app/api/quota/route.ts:22 | worker writes quota.json (run.py:334-338) | components/ActivityTab.tsx:120 | used_percent per window, auth_required | - |
| intake funnel | derived | lib/intake-funnel.ts:47-104 | - | lib/activity-actions.ts:54-65; components/ActivityTab.tsx:32-52; components/Onboarding.tsx:91 | 6 stages + open | DUP-PY; SNDM ("closed" twice, "removed") |
| pass record view | derived | lib/pass-record.ts:65-141 | worker_runs written by worker | components/ActivityTab.tsx:71 | never / failed / running / finished | web only |
| board health | derived | lib/board-health.ts:28-43 | watched_companies.last_* by worker | lib/watchlist-actions.ts:39; components/SourcesTab.tsx:38-68 | 9 states | DUP-PY (db.py:203) |
| audit_log | table | prisma/schema.prisma:177-187 | every audited action (sections 2-4) | lib/activity-actions.ts:88-89, 113-137; lib/setup-actions.ts:18-19 | entities applications, job_triage_overrides, candidate_profile, watched_companies; legacy candidate_preferences, jev_profile | schema comment stale; LEGACY branches |
| actor | column on 5 tables | lib/constants.ts:20; prisma/schema.prisma:27, 129, 140, 180, 245 | defaults 'web'; routes pass 'mcp' | components/ActivityTab.tsx:152; components/StatusHistoryModal.tsx:156, 187; components/SettingsPanel.tsx:131 | web, mcp (+ config, migration on candidate_profile) | caller-supplied, membership-checked only |
| LOW_CONTEXT_MAX_DESCRIPTION_LENGTH | constant | lib/constants.ts:87 | - | none | 200 | DEAD, DUP-PY (db.py:23) |
| one-shot scripts | scripts | prisma/migrate-statuses-205.mjs; prisma/migrate-expired-230.mjs; prisma/backfill-applied-history-243.mjs | - | manual only | - | LEGACY |
| pipeline_error | column | prisma/schema.prisma:46 | none in web | type only (components/DiscoveredJobsTable.tsx:34) | - | LEGACY, DEAD in web |
| feed_unresolved | table | prisma/schema.prisma:193-206 | worker | none in web | - | not surfaced |

## Not determined

- Whether any row with pipeline_status 'removed', 'scored', 'notified', 'discarded',
  'failed' or 'expired', or any audit_log row for candidate_preferences / jev_profile,
  exists in a real database (no DB access in this zone).
- Whether the worker applies hard requirements before the profile is confirmed (the
  Onboarding copy and the schema comment read differently; worker zone).
- Line-by-line equality of the TS and Python twins: compared by reading the cited
  ranges, not by running the shared fixtures. board-url.ts vs feed/resolve.py and the
  profile size limits were not compared at all.
- Who writes candidate_profile.custom_packs (the web can only clear it).
