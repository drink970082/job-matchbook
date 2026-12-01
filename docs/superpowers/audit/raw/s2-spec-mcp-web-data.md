# Stage 2: SPEC.md 1461-2133 against code (mcp/ bullet, 7.2 Web, 8 Data model)

Scope: docs/SPEC.md lines 1461-1614 (the `mcp/` bullet of 7.1), 1615-1845 (7.2 Web),
1846-2133 (8 Data model). Tree: worktree positioning-revision at fa6db1d. Read-only.

Conventions:
- `S:` = docs/SPEC.md line. Code paths are repo-relative; `web/` = apps/web/src/,
  `mcp/` = apps/worker/ats_worker/mcp/, `worker/` = apps/worker/ats_worker/.
- Direction = docs/superpowers/specs/2026-11-20-elimination-filter-positioning.md.
- Quotes are transliterated to ASCII (em dash -> " - ", section sign -> "section").
- A `/` inside a table cell separates alternatives (the pipe character is avoided).
- Status: MATCH, DIFFERS, GONE, UNDECIDABLE. Nothing was executed: no test suite, no
  worker pass, no database query. "MATCH" means the cited code lines say what the claim says.
- Code files read in full: mcp/server.py, mcp/read_repository.py, mcp/intake_funnel.py,
  mcp/write_client.py, mcp/__main__.py, prisma/schema.prisma, web lib/job-actions.ts,
  job-stages.ts, application-actions.ts, link-actions.ts, action-helpers.ts,
  activity-actions.ts, intake-funnel.ts, pass-record.ts, board-health.ts, board-url.ts,
  candidate-profile.ts, profile-actions.ts, setup-actions.ts, category-actions.ts,
  watchlist-actions.ts, constants.ts, db.ts, api-v1.ts, all eleven /api/v1 route files,
  health and quota routes, all six pages, JobsView, DiscoveredJobsTable, JobDetailModal,
  ActivityTab, AppShell, Onboarding, ConfirmProfileButton, migrate-statuses-205.mjs,
  next.config.mjs. Read by targeted grep only: SourcesTab, SettingsPanel, QuotaBar,
  ApplicationsView, ApplicationTable, ImportCSVDialog, ApplyCategoryDialog, Pagination,
  StatusHistoryModal, AssessmentPanel and its tests, csv-actions.ts, analytics-actions.ts,
  triage-summary.ts, worker usage.py, source_lifecycle.py, fetch/__init__.py, db.py.

---------------------------------------------------------------------------------------

## A. `mcp/` bullet (S:1461-1614)

| # | SPEC line | Claim (paraphrase) | Status | Code evidence | N/X | Note |
|---|---|---|---|---|---|---|
| A1 | 1461 | mcp/ is an optional data service; reads SQLite read-only, writes only through web | MATCH | mcp/read_repository.py:805-843; mcp/write_client.py:1-5 | - | Direction calls MCP "the downstream contract" (direction:55); "optional" is a tension, no N line |
| A2 | 1461-1462 | Pinned v2 SDK in requirements-mcp.txt | MATCH | apps/worker/requirements-mcp.txt:2 (`mcp==2.3.0`) | - | |
| A3 | 1462-1465 | URI mode=ro, query_only, bounded busy timeout, one connection per call | MATCH | mcp/read_repository.py:23, 809-828 | - | |
| A4 | 1465-1466 | Never imports the worker scheduler or writer bootstrap; creates no DB, seeds nothing, no DDL | MATCH | mcp/read_repository.py:18-20, 891, 909; mcp/server.py:28, 140 | - | list_sources lazily imports `worker/db.py` (the write module) for the pure `board_health`; "writer bootstrap" is not a defined term |
| A5 | 1466-1467 | ATS_DB_PATH selects the DB; else the web Prisma path from the checkout | MATCH | mcp/read_repository.py:796-802 | - | |
| A6 | 1468-1469 | Entrypoint `python -m ats_worker.mcp`, stdio, no listener | MATCH | mcp/__main__.py:1-5; mcp/server.py:634-639 | - | |
| A7 | 1469-1473 | Thirteen read tools always registered (13 names) | MATCH | mcp/server.py:171, 181, 252, 257, 268, 290, 295, 306, 317, 328, 337, 358, 371 | - | Lead 43: counted 13 |
| A8 | 1473-1475 | Read tools carry read-only / closed-world annotations; connection settings enforce | MATCH | mcp/server.py:41; mcp/read_repository.py:819-828 | - | |
| A9 | 1475-1479 | With ATS_API_KEY: nine write tools and one read (`suggest_application_links`), each a /api/v1 call | MATCH | mcp/server.py:413, 435, 451, 464, 474, 490, 506, 575, 607, 613; mcp/write_client.py:52-58 | - | Lead 43: 10 registrations = 9 write + 1 read-only |
| A10 | 1478 | add_source: known-ATS boards only | MATCH | mcp/server.py:596-605; worker/source_lifecycle.py:101-103 | - | |
| A11 | 1479-1481 | Seven entity names are a closed enum; identifiers from an allowlist; values bound; no tool accepts SQL, filesystem paths or HTTP targets | DIFFERS | mcp/server.py:31-39; mcp/read_repository.py:59-67; mcp/server.py:578-579, 601-605 | - | `add_source` takes a careers `url` and triggers one outbound list fetch to the board the web resolves it to |
| A12 | 1482-1483 | Lists use filter-scoped opaque keyset cursors, default 25, max 100; pages are live | MATCH | mcp/read_repository.py:24-25, 648-706 | - | list_sources is unpaged (mcp/read_repository.py:867) |
| A13 | 1483-1484 | Descriptions and notes in chunks up to 16,000 chars; null and empty distinct | MATCH | mcp/read_repository.py:26, 1520-1550 | - | |
| A14 | 1485-1486 | Record tools expose seven models incl. unknown lifecycle states, links, complete text, raw/parsed legacy JSON | MATCH | mcp/read_repository.py:59-67, 717-755, 1494-1518 | N1 | get_ats_record(job_postings) returns legacy `score_detail` raw and parsed; contradicts S:1542 |
| A15 | 1486-1487 | app_settings exposes only the approved `categories` value | MATCH | mcp/read_repository.py:75, 744-754, 780-789 | - | |
| A16 | 1487-1491 | Recipe header values and secret query values redacted; malformed recipes withheld | MATCH | mcp/read_repository.py:565-645 | - | |
| A17 | 1491-1492 | Tool errors never carry a DB path or driver text | MATCH | mcp/server.py:160-169; mcp/read_repository.py:813-841 | - | |
| A18 | 1492-1493 | Instructions mark JDs, notes, recipes and scraped text as untrusted | MATCH | mcp/server.py:50-52 | - | |
| A19 | 1494-1498 | Effective status = override decision else stored verdict (five values); one CASE shared with web; pinned by a fixture | MATCH | mcp/read_repository.py:102-105, 243; web/lib/job-actions.ts:132; apps/worker/tests/fixtures/effective-status-cases.json | N12 | five user-facing values; skip and discarded are separate states |
| A20 | 1498-1500 | Override not bound to the content revision, holds until cleared; keep rescues a requirements discard | MATCH | web/lib/job-actions.ts:402-433; mcp/read_repository.py:243 | - | |
| A21 | 1500-1503 | list_jobs `status`: shown (default), all, or one status; shown hides `new` skip/discarded; hidden_count on first page | MATCH | mcp/server.py:212-221; mcp/read_repository.py:250, 1179-1199, 1276-1284 | N12 | default list includes pending, not_evaluated and applied postings (lead 21) |
| A22 | 1503-1506 | `closed`: exclude (default), only, all; hidden_count leaves closed rows out | MATCH | mcp/read_repository.py:111, 1174-1178, 1196 | - | |
| A23 | 1506-1510 | Row carries status, verdict, profile_version, jev {reasons, override {decision, reason, actor, set_at}}; reasons only from completed triage | MATCH | mcp/read_repository.py:246-261, 1206, 1237-1239, 1272-1274 | - | |
| A24 | 1510-1511 | get_job adds triage state, model, cost and attempt times | MATCH | mcp/read_repository.py:1348-1367 | - | |
| A25 | 1511-1514 | get_ats_overview: status_counts over new and not closed; verdict_counts over all; intake_funnel | MATCH | mcp/read_repository.py:1008-1013, 1047-1062, 1071 | N12 | counts keyed by five statuses |
| A26 | 1515-1517 | Metadata search default, opt-in all_text; `%`, `_`, `!` escaped; bodies only via the chunk tool | MATCH | mcp/server.py:197-199; mcp/read_repository.py:561-562, 1137-1144, 1208 | - | |
| A27 | 1517-1520 | screen_outcome filter and summary use only job_screenings; five outcomes | MATCH | mcp/read_repository.py:97-99, 209-237, 365-405, 1153-1155 | N12 | a second per-posting state vocabulary |
| A28 | 1520-1522 | Positive outcome is advisory; legacy score_detail.screen reported separately | MATCH | mcp/read_repository.py:397, 1257-1263, 1339-1345 | - | N8-adjacent wording ("advisory"); see violations |
| A29 | 1522-1525 | screening_updated_from inclusive, _to exclusive, on job_screenings.updated_at; UTC normalized | MATCH | mcp/server.py:204-209; mcp/read_repository.py:86-93, 183-200, 1156-1161 | - | |
| A30 | 1525-1528 | `disqualified` needs flag true plus one typed failing check; otherwise unknown | MATCH | mcp/read_repository.py:224-237 | - | |
| A31 | 1528-1530 | Offsetless stored times never match windows, count as unknown, summarized null | MATCH | mcp/read_repository.py:145-165, 203-206, 383-388, 1024-1026 | - | |
| A32 | 1530-1533 | Overview: disjoint outcome counts over all postings, fresh/retry backlog for new, unknown-time count, response timestamp | MATCH | mcp/read_repository.py:1001-1007, 1017-1026, 1040-1046, 1063-1075 | - | |
| A33 | 1533-1537 | First-page max-id ceiling; later pages read current state | MATCH | mcp/read_repository.py:1186-1193, 1290-1301 | - | |
| A34 | 1538-1541 | source_lifecycle summary: state, seen/attempt/check times, safe error category, revision, independent fit/screen freshness | MATCH | mcp/read_repository.py:413-480, 1255, 1346 | N1 | `fit_freshness` and `combined_screen_freshness` derive from the retired scorer's score_detail |
| A35 | 1542 | get_job and get_ats_record return no fit-scorer columns (#174) | DIFFERS | mcp/read_repository.py:1307-1310 (`SELECT *`), 724-726; apps/web/prisma/schema.prisma:42 | N1 | the four #174 columns are gone from the schema; `score_detail` (legacy fit JSON) is returned raw, parsed and with a parse status. Lead 2 |
| A36 | 1542-1543 | promotion_dismissed is not an entity | MATCH | mcp/server.py:31-39 | - | |
| A37 | 1543-1548 | triage_summary: rule_disqualified / screen_disqualified / candidate / needs_review, bounded reason, provenance; never decides status | MATCH | mcp/read_repository.py:337-362, 1254, 1338 | N12 | third per-posting vocabulary. `candidate` only while pipeline_status is new/scored/notified (:113, 359-361): an applied posting with a passing screen reads `needs_review` |
| A38 | 1549-1552 | Write tools only with ATS_API_KEY; ATS_API_URL default http://127.0.0.1:3000; no writable DB handle | MATCH | mcp/write_client.py:14, 52-58; mcp/server.py:387-388 | - | |
| A39 | 1550-1551 | Without a key the instructions say the server cannot change state | MATCH | mcp/server.py:64, 158 | - | |
| A40 | 1553-1554 | record_application: date defaults to today, status from STATUSES, optional job_id | MATCH | mcp/server.py:46, 413-433 | - | |
| A41 | 1554 | mark_job_applied(job_id, category?, date?, create_new?) | MATCH | mcp/server.py:435-449 | - | |
| A42 | 1555-1557 | suggest_application_links(application_id? / job_id?); link_application(application_id, job_id); matcher runs in web only | MATCH | mcp/server.py:451-472; web/app/api/v1/link-suggestions/route.ts:8-13 | - | |
| A43 | 1557-1559 | update_application_status returns {application_id, status, recorded}; status is the current one | MATCH | mcp/server.py:474-488; web/lib/application-actions.ts:187-191 | - | |
| A44 | 1559-1562 | add_source(name, url? / source+slug); web resolves the url; a dry_run POST runs first | MATCH | mcp/server.py:575-605; web/lib/watchlist-actions.ts:127 | - | |
| A45 | 1562-1571 | Then one list read via verify_board over fetch.board_has_listings; adapter cases; recipe boards refused; 404 / empty / error rejected; injected fetcher | MATCH | worker/source_lifecycle.py:94-113; worker/fetch/__init__.py:195-223; worker/fetch/smartrecruiters.py:152; worker/fetch/icims.py:81; mcp/server.py:137-142, 596-597 | - | |
| A46 | 1571-1572 | remove_source(source_id) returns the removed row | MATCH | mcp/server.py:607-611; web/lib/watchlist-actions.ts:142-151 | - | |
| A47 | 1572 | override_triage(job_id, keep / skip / clear, reason?) | MATCH | mcp/server.py:490-504 | - | the only rescue path that exists (lead 19) |
| A48 | 1573-1577 | set_candidate_profile: all optional; omitted fields keep value; a list replaces; custom context as plain str; clear flags; packs cannot be set | MATCH | mcp/server.py:506-573 | - | |
| A49 | 1578-1581 | update_application_notes appends after a blank line; read-then-PATCH, no version check | MATCH | mcp/server.py:613-631 | - | |
| A50 | 1581-1583 | Annotations readOnly=false, destructive=false, except remove_source; audited; Activity shows the removed row | MATCH | mcp/server.py:42-45, 607; web/lib/watchlist-actions.ts:148; web/lib/activity-actions.ts:119 | - | |
| A51 | 1583-1590 | list_sources: rows with has_recipe, postings_30d, eight last_* columns, health, unresolved_30d, unresolved groups (first 50, empty_description first) | MATCH | mcp/read_repository.py:27, 863-903 | - | |
| A52 | 1591-1594 | get_candidate_profile: profile or null, highest_degree, total_years, custom_triage_context, triage {configured, packs, question ids} | MATCH | mcp/read_repository.py:905-939 | - | |
| A53 | 1594-1599 | get_setup_status: missing, complete, intake_funnel, version, triage_configured, confirmed / confirmed_at, new_postings_screened_before_change | MATCH | mcp/read_repository.py:941-982 | - | also returns sources, categories_customized, changed_at, configured (unlisted) |
| A54 | 1597 | No MCP tool confirms the profile | MATCH | mcp/server.py:359-369; web/lib/profile-actions.ts:23-28 | - | MCP text says the operator confirms "in the web Settings" (mcp/server.py:365; mcp/read_repository.py:966-967); the button is in the setup checklist (web/components/Onboarding.tsx:95) |
| A55 | 1599-1600 | Web error text becomes the ToolError; 401/403, 503 and unreachable map to fixed messages | MATCH | mcp/write_client.py:34-49; mcp/server.py:404-408 | - | |
| A56 | 1600-1602 | Write instructions: writes only on the operator's request | MATCH | mcp/server.py:65-67 | - | |
| A57 | 1602-1603 | list_applications, get_application, list_application_history report `actor` | MATCH | mcp/read_repository.py:1413, 1427, 1460 | - | |
| A58 | 1604-1608 | Workflow text lives in the server instructions | MATCH | mcp/server.py:65-86 | - | |
| A59 | 1608-1612 | Prompts: daily_brief always; log_application(what) and update_from_email(since) with writes | MATCH | mcp/server.py:88-134, 383-398 | N9 ok | prompt only, no ledger, no worker stage. Step 5 tells the client to "Rank" (mcp/server.py:97): downstream, no product field |
| A60 | 1612 | An onboarding prompt waits on the single candidate-profile tool (#224) | DIFFERS | mcp/server.py:383-398, 506-507 | - | the tool exists; no onboarding prompt is registered. A plan sentence, not behavior |
| A61 | 1613 | MCP protocol tests mandatory in CI, which installs the pinned SDK | MATCH | .github/workflows/ci.yml:66; apps/worker/tests/test_mcp_protocol.py | - | install line confirmed; tests not run |

---------------------------------------------------------------------------------------

## B. 7.2 Web: entry, health, quota, /api/v1 (S:1617-1671)

| # | SPEC line | Claim (paraphrase) | Status | Code evidence | N/X | Note |
|---|---|---|---|---|---|---|
| B1 | 1617-1618 | app/page.tsx is the dashboard entry, SSR with `dynamic = 'force-dynamic'` | DIFFERS | web/app/page.tsx:1-5 | - | a redirect to /applications and nothing else; force-dynamic is on each tab page (web/app/jobs/page.tsx:6). S:1768 says the redirect |
| B2 | 1619-1621 | /api/health GET runs `SELECT 1 FROM job_postings LIMIT 1`; 200 `{status:"ok"}` else 503 | MATCH | web/app/api/health/route.ts:36-43 | - | |
| B3 | 1622-1627 | Only a real table name catches a missing DB file | UNDECIDABLE | web/app/api/health/route.ts:14-35 (comment) | - | a measured drill result; code cannot settle it |
| B4 | 1628-1636 | Codex login notice: re-login command on missing credentials or 401; 403 and transport failures keep the prior snapshot; CODEX_HOME prefix | MATCH | worker/usage.py:175-177, 219-232, 254-258, 381-413; web/components/QuotaBar.tsx:79-84 | - | |
| B5 | 1638-1643 | /api/quota reads quota.json (from DATABASE_URL, QUOTA_FILE override), adds as_of = mtime; missing -> empty state, 200 | MATCH | web/app/api/quota/route.ts:16-36 | - | empty state also carries `plan_type: null` |
| B6 | 1644-1646 | /api/v1 routes are thin wrappers over one action; every write stamps actor 'mcp' | MATCH | web/lib/api-v1.ts:31-56; the eleven route files | - | |
| B7 | 1644 | The API is "loopback" | UNDECIDABLE | web/lib/api-v1.ts:13-25 (no host or IP check) | - | the property comes from the compose port binding, outside this zone |
| B8 | 1646-1647 | POST applications (addApplication, optional job_id; unknown status is a 400) | MATCH | web/app/api/v1/applications/route.ts:7-25; web/lib/application-actions.ts:70 | - | |
| B9 | 1647-1649 | POST applications/{id}/link; GET link-suggestions (read key) | MATCH | web/app/api/v1/applications/[id]/link/route.ts:6-11; web/app/api/v1/link-suggestions/route.ts:7-13; web/lib/api-v1.ts:59-70 | - | FINDINGS 1.10 says every handler requires read-write; this one needs read only |
| B10 | 1649-1651 | PATCH applications/{id} (omitted fields unchanged); POST applications/{id}/status | MATCH | web/app/api/v1/applications/[id]/route.ts:6-15; web/lib/application-actions.ts:103-152; web/app/api/v1/applications/[id]/status/route.ts:6-8 | - | |
| B11 | 1651-1652 | POST jobs/{id}/applied {category?, date?, create_new?}, scope {stage:'all'} | MATCH | web/app/api/v1/jobs/[id]/applied/route.ts:7-10 | - | |
| B12 | 1652-1655 | POST watchlist / DELETE watchlist/{id}; bad recipe is a 400 listing violations; delete returns the row | MATCH | web/app/api/v1/watchlist/route.ts:6-18; web/app/api/v1/watchlist/[id]/route.ts:6-8; web/lib/watchlist-actions.ts:114-117, 146-151 | - | |
| B13 | 1655-1659 | POST/DELETE jobs/{id}/triage: one override per posting, reason <= 500, revision recorded; set, replace, clear audited | MATCH | web/app/api/v1/jobs/[id]/triage/route.ts:6-12; web/lib/job-actions.ts:400-453 | - | |
| B14 | 1659-1665 | PUT candidate-profile: validateProfilePatch; merge; change bumps version and is audited with packs masked; no-op returns unchanged; context shape; packs null only | MATCH | web/app/api/v1/candidate-profile/route.ts:6-8; web/lib/profile-actions.ts:21, 45-75; web/lib/candidate-profile.ts:40, 96-112, 150-153 | - | |
| B15 | 1666-1669 | Auth: Bearer against two env keys; neither -> 503; bad -> 401; read key on write -> 403; {success:false} -> 400 | MATCH | web/lib/api-v1.ts:13-25, 49-56 | - | |
| B16 | 1669-1670 | No route deletes an application or history row | MATCH | route list under web/app/api/v1/ | - | |
| B17 | 1670-1671 | History dialog shows "logged via MCP" and "via MCP" | MATCH | web/components/StatusHistoryModal.tsx:156, 187 | - | |

---------------------------------------------------------------------------------------

## C. 7.2 Web: `lib/*-actions.ts` (S:1672-1754)

| # | SPEC line | Claim (paraphrase) | Status | Code evidence | N/X | Note |
|---|---|---|---|---|---|---|
| C1 | 1672-1674 | One 'use server' file per domain: application-, analytics-, csv-, watchlist-, job-, preference-, category-, unresolved-, activity-actions.ts | GONE | `git ls-files apps/web/src/lib`: no preference-actions.ts, no unresolved-actions.ts | - | two of nine named files do not exist; three that exist are unlisted: link-actions.ts:1, profile-actions.ts:1, setup-actions.ts:1 |
| C2 | 1674-1676 | action-helpers.ts holds shared helpers and is not 'use server' | MATCH | web/lib/action-helpers.ts:1-3 | - | |
| C3 | 1677-1681 | getApplications (paginated; four filters; date desc) and the other application actions | MATCH | web/lib/application-actions.ts:14-52, 54, 103, 154, 201, 227, 239; web/lib/analytics-actions.ts:12 | - | |
| C4 | 1681-1682 | Every status write ends in syncStatusFromHistory | MATCH | web/lib/application-actions.ts:185, 253; web/lib/action-helpers.ts:31-36 | - | |
| C5 | 1683-1684 | Charts: getStatusFlow, getTimelineData, getCategoryData | MATCH | web/lib/analytics-actions.ts:29, 67, 89 | - | |
| C6 | 1685-1687 | getJobPostings defaults to stage 'for_you'; excludes `removed` rows; orders posted_at desc, id desc | MATCH | web/lib/job-actions.ts:179-181, 230 | N3 ok | stored facts only. `removed` has no writer anywhere (worker grep: only 'new' is written) |
| C7 | 1687-1688 | Metadata search default; opt-in all_text; literal `%`, `_`, `!` | MATCH | web/lib/job-actions.ts:109-111, 177, 184-195 | - | |
| C8 | 1688-1690 | Screen outcome filters use the standalone row and the five-value contract | MATCH | web/lib/job-actions.ts:83-107, 196-198 | - | no UI control sends `screenOutcome` (web/components/DiscoveredJobsTable.tsx:99-119) |
| C9 | 1691-1694 | Predicates in bound SQL; result JSON projected, not returned; JD not rendered in the table, available to the modal | MATCH | web/lib/job-actions.ts:262-298; web/components/DiscoveredJobsTable.tsx:142-183; web/components/JobDetailModal.tsx:231-241 | - | each row still carries `description` and `score_detail` to the client (web/lib/job-actions.ts:233, 284) |
| C10 | 1694-1696 | Postings filtered by the "for you" view or one funnel stage; all views page | MATCH | web/lib/job-actions.ts:53-56, 179-182, 227-228 | N12 | the action accepts seven stages (web/lib/job-stages.ts:15); the UI never sends one |
| C11 | 1696-1700 | markJobApplied(id, category, scope, actor, {date?, createNew?}); category default Others; getCategories / setCategories | MATCH | web/lib/job-actions.ts:330-393; web/lib/action-helpers.ts:19; web/lib/category-actions.ts:12-56 | - | |
| C12 | 1701-1703 | Row carries a source-lifecycle summary | MATCH | web/lib/job-actions.ts:288; web/lib/source-lifecycle.ts:78-108 | - | |
| C13 | 1704-1705 | applied_match (tier 1 or 2), shown "You may have applied already (application #N)" | MATCH | web/lib/job-actions.ts:259-260, 290; web/components/DiscoveredJobsTable.tsx:150-152 | - | |
| C14 | 1706-1707 | Rows and detail carry triage_summary (four values) | MATCH | web/lib/job-actions.ts:287; web/lib/triage-summary.ts:10-15; web/components/JobDetailModal.tsx:173-185 | N12 | |
| C15 | 1708 | Triage feeds the funnel stage, filtered in bound SQL before pagination and count | MATCH | web/lib/job-actions.ts:138-142, 229-257 | - | "triage" here means the effective status |
| C16 | 1708 | MCP overview separately reports four disjoint counts that partition all postings | GONE | mcp/read_repository.py:1027-1077 (no such key); grep `triage_counts` over apps/: 0 hits | - | the tool docstring repeats the stale claim (mcp/server.py:173-177) |
| C17 | 1708-1712 | A rule-only result can be deterministic; raw screen_outcome unchanged; candidates not presented as qualified | MATCH | web/lib/triage-summary.ts:13, 232; mcp/read_repository.py:117, 329-330 | - | |
| C18 | 1713-1716 | getWatchedCompanies: name asc, postings_30d, health | MATCH | web/lib/watchlist-actions.ts:30-41; web/lib/board-health.ts:28-43 | - | |
| C19 | 1716-1726 | addWatchedCompany: url or source+slug; VALID_SOURCES; dedup; slug rule; spaced slugs for ashby and smartrecruiters; dryRun; web add is not fetched | MATCH | web/lib/watchlist-actions.ts:65-140; web/lib/board-url.ts:23-26 | - | |
| C20 | 1726-1728 | A browser add carries `warning` unless the latest pass says browser sources are on | MATCH | web/lib/watchlist-actions.ts:46-54, 125-127 | - | |
| C21 | 1729-1735 | removeWatchedCompany; resolveBoardUrl maps eight boards; shared fixture; worker resolve_board / resolve_url; feed_unresolved read via MCP only | MATCH | web/lib/watchlist-actions.ts:142-156; web/lib/board-url.ts:9-18, 37-77; apps/worker/tests/fixtures/board-url-cases.json; worker/feed/resolve.py:84, 134 | - | suites not run |
| C22 | 1736-1743 | getActivityStatus: latest pass; failed rows since the last ok; new postings 24h/7d; JEV assessed and failures 24h; cost 7d; funnel | MATCH | web/lib/activity-actions.ts:16-51 | - | |
| C23 | 1744-1752 | getActivityTimeline(offset, limit=30): three sources merged newest first; capped at 500 | MATCH | web/lib/activity-actions.ts:70-110 | - | |
| C24 | 1747-1750 | Example timeline lines include "Updated hard requirements" | DIFFERS | web/lib/activity-actions.ts:132-134 | - | that text exists only for the legacy entity `candidate_preferences` (no writer); a profile edit reads "Updated the candidate profile" |
| C25 | 1753-1754 | CSV: exportApplicationsCSV, importApplicationsCSV; RFC-4180 parser; status against STATUSES; dedups | MATCH | web/lib/csv-actions.ts:36, 92-108, 110-210 | X7 ok | applications only; no posting export. Unknown status -> legacy map -> 'Applied' (:178-180), not rejected |

---------------------------------------------------------------------------------------

## D. 7.2 Web: db, constants, routes, setup (S:1755-1784)

| # | SPEC line | Claim (paraphrase) | Status | Code evidence | N/X | Note |
|---|---|---|---|---|---|---|
| D1 | 1755-1760 | lib/db.ts is a process-singleton Prisma client with no busy_timeout pragma | MATCH | web/lib/db.ts:1-9; web/__tests__/db-pragma.int.test.ts | - | the 5000 ms Prisma default is a test result, not run |
| D2 | 1761 | STATUSES has 7 | MATCH | web/lib/constants.ts:3-11 | - | |
| D3 | 1761 | LEGACY_STATUS_MAP maps the 14 pre-#205 names | DIFFERS | web/lib/legacy-statuses.json:2-10 | - | nine keys; the other five old names are unchanged current statuses |
| D4 | 1761-1763 | DEFAULT_CATEGORIES (9) is the seed of the editable vocabulary | MATCH | web/lib/constants.ts:50-60 | - | |
| D5 | 1764-1765 | VALID_SOURCES (11) | MATCH | web/lib/constants.ts:66-78 | - | |
| D6 | 1765-1766 | LOW_CONTEXT_MAX_DESCRIPTION_LENGTH = 200; below it the table labels a row "Short JD" | GONE | web/lib/constants.ts:87 (constant only); grep "Short JD": comments at constants.ts:85 and test-utils/factories.ts:28 | - | no component renders the label; the constant has no reader |
| D7 | 1766 | getStatusColor | MATCH | web/lib/constants.ts:90-99 | - | |
| D8 | 1768-1771 | One route per tab; `/` redirects to /applications; AppShell: title, tabs, Jobs badge = keep postings first fetched in 24h | MATCH | web/app/page.tsx:3-5; web/components/AppShell.tsx:6-12, 18-37; web/lib/job-actions.ts:304-311 | - | |
| D9 | 1771-1776 | Onboarding shown while setup is incomplete; getSetupStatus; one setup rule shared with MCP; four required steps | MATCH | web/components/AppShell.tsx:19, 38; web/lib/setup-actions.ts:13-34; web/lib/candidate-profile.ts:221-231; mcp/read_repository.py:123-142 | - | |
| D10 | 1776 | "Connecting an AI client" = any `mcp` audit row | DIFFERS | web/lib/setup-actions.ts:18-19 | - | any actor='mcp' row in audit_log, applications or status_history |
| D11 | 1776-1777 | The AI client and triage steps are optional | MATCH | web/lib/setup-actions.ts:21-25; web/components/Onboarding.tsx:39, 68 | N8 | document and UI both call triage optional |
| D12 | 1777-1781 | Confirm step: waiting count, 7-day funnel, Confirm button once a hard requirement is set; confirmCandidateProfile rules | MATCH | web/components/Onboarding.tsx:74-96; web/components/ConfirmProfileButton.tsx:13-22; web/lib/profile-actions.ts:28-43 | - | |
| D13 | 1781-1784 | Checklist carries MCP configs and starter prompts from apps/web/templates/mcp; placeholder keys; image copies the directory | MATCH | web/lib/setup-actions.ts:38-45; web/components/Onboarding.tsx:46-62; apps/web/Dockerfile:44-45; apps/web/templates/mcp/claude-desktop.json:8 | - | |

---------------------------------------------------------------------------------------

## E. 7.2 Web: components (S:1785-1842)

| # | SPEC line | Claim (paraphrase) | Status | Code evidence | N/X | Note |
|---|---|---|---|---|---|---|
| E1 | 1785-1787 | ApplicationsView and JobsView contents | MATCH | web/components/ApplicationsView.tsx:250-296; web/components/JobsView.tsx:157-207 | N10 ok | a table, no kanban, no reminders, no resume generation |
| E2 | 1787-1788 | Only Applications, Settings, Mark Applied and Not interested write | DIFFERS | web/components/SourcesTab.tsx:113-123, 156; web/components/ConfirmProfileButton.tsx:15 | - | Sources add / remove and the Confirm button also write |
| E3 | 1789-1794 | SettingsPanel: the one candidate profile form and its controls; CategoriesEditor | MATCH | web/components/SettingsPanel.tsx:15, 21, 31-40, 62-63, 95-102; web/app/settings/page.tsx:13-18 | - | |
| E4 | 1789 | Cross-reference "section 6 Settings" | DIFFERS | - | - | section 6 is Architecture; the Settings text is at S:2113 |
| E5 | 1794 | ApplicationTable: inline status, title link, Details, server-side sort (default date desc), Link button | MATCH | web/components/ApplicationTable.tsx:44, 79-99, 175-176, 207-218; web/lib/application-actions.ts:11-12, 28-29, 45 | - | |
| E6 | 1794 | LinkPostingsDialog opens by itself after adding an application with candidates | MATCH | web/components/ApplicationsView.tsx:104 | - | |
| E7 | 1795-1798 | DiscoveredJobsTable: columns, four actions, three filters, newest first, no stage tabs or counts | MATCH | web/components/DiscoveredJobsTable.tsx:66-69, 105-183 | N12 gap | first "within" option is "Posted today or yesterday", not 24h. The web lists only kept postings: no in-progress, cut or closed list |
| E8 | 1799-1801 | JobsView: request-version checks; states the mode and triage's 7-day window; Not interested = skip override with an Undo toast that clears it | DIFFERS | web/components/JobsView.tsx:36-47, 132-155, 161-165 | N13 | Undo restores the previous override when there was one (:148-150), else clears. The 7-day line shows only in 'jev' mode |
| E9 | 1801 | Pagination: first/last, numbered, go-to | MATCH | web/components/Pagination.tsx:53-95 | - | |
| E10 | 1801-1802 | ApplyCategoryDialog: category and date; link or mark as new on a match | MATCH | web/components/ApplyCategoryDialog.tsx:80-112 | - | |
| E11 | 1802-1806 | ImportCSVDialog: picker, inline column contract, .csv extension guard | MATCH | web/components/ImportCSVDialog.tsx:36-39, 69, 122, 147 | - | |
| E12 | 1806-1815 | SourcesTab: 25 per page, filters, sortable columns, health labels, add by URL, remove after a confirm | MATCH | web/components/SourcesTab.tsx:34, 38-68, 78-86, 123, 156, 184-196, 218-226 | X5 ok | adds a board, not a posting |
| E13 | 1815-1825 | ActivityTab status strip from describePass: start, state, ran-with, one line per stage, problem notices | MATCH | web/components/ActivityTab.tsx:71, 92-110; web/lib/pass-record.ts:65-141 | - | |
| E14 | 1819 | "Settings shows the configured values" | DIFFERS | web/app/settings/page.tsx:13-18; web/components/ActivityTab.tsx:91 | - | Settings holds the candidate profile and categories only; no page shows a configured backend, model, cap or schedule |
| E15 | 1825-1828 | Stats incl. aged out unevaluated (7d, total); QuotaBar; one timeline marking MCP writes; Load more | MATCH | web/components/ActivityTab.tsx:112-120, 143-161; web/lib/activity-actions.ts:26-27 | N12, N13 | "Aged out unevaluated" is a fifth posting state shown as a count |
| E16 | 1828-1834 | QuotaBar: polls /api/quota; one bar per window; labels by backend; auth_required notice | MATCH | web/components/QuotaBar.tsx:30-31, 45-46, 56, 68, 75, 79-84, 112 | - | |
| E17 | 1835 | JobDetailModal (JD + score detail) | DIFFERS | web/components/JobDetailModal.tsx:36-54, 101-258 | N1 wording | the modal shows a status badge, source evidence, "Job triage", the advisory screen, legacy screen evidence and the JD. It reads only the `screen` half of score_detail; no score is shown |
| E18 | 1836-1837 | "the four charts TimelineHeatmap / CategoryDonut / SankeyChart" | DIFFERS | web/components/TimelineHeatmap.tsx, CategoryDonut.tsx, SankeyChart.tsx | - | three chart components exist |
| E19 | 1837 | Radix-based ui/ primitives | MATCH | web/components/ui/ (10 files) | - | |
| E20 | 1839-1842 | Offline assessment panel renders the synthetic projection; not routed into the deployed UI | MATCH | web/components/preselection/AssessmentPanel.tsx:43-50; only importer web/components/__tests__/AssessmentPanel.test.tsx:4 | N1 latent | renders "{component.score} / 100" (AssessmentPanel.tsx:78). Lead 1 |
| E21 | 1842 | Exercised by an isolated component test | DIFFERS | web/components/__tests__/AssessmentPanel.test.tsx:1, 10-12, 36-38; web/lib/__tests__/assessment-view.test.ts:1, 22-24 | - | both tests spawn `python3 -m ats_worker.preselection.view_cli`: web Jest depends on the worker package |

---------------------------------------------------------------------------------------

## F. Section 8 Data model (S:1846-2133)

`schema` = apps/web/prisma/schema.prisma.

| # | SPEC line | Claim (paraphrase) | Status | Code evidence | N/X | Note |
|---|---|---|---|---|---|---|
| F0 | 1848 | The block mirrors schema.prisma | DIFFERS | rows F7, F8, F11, F19, F22, F23 | - | one relation missing; six comments diverge from the schema or from code |
| F1 | 1850-1853 | Twelve tables (names listed) | MATCH | schema:17, 32, 75, 100, 124, 135, 150, 177, 193, 213, 227, 256 | - | |
| F2 | 1853-1855 | Dates stored as ISO-8601 strings; date_applied as YYYY-MM-DD | MATCH | schema:22, 52-54, 139 | - | a convention: addApplication checks only presence (web/lib/application-actions.ts:66); the MCP tool enforces the pattern (mcp/server.py:47) |
| F3 | 1858-1871 | applications model | MATCH | schema:17-30 | - | |
| F4 | 1873-1883 | status_history model and index | MATCH | schema:135-144 | - | |
| F5 | 1885-1894, 1904-1906 | job_postings base columns, posted_at | MATCH | schema:33-41, 52-54 | - | |
| F6 | 1889 | company_slug groups postings per board (postings_30d, list_sources) | MATCH | web/lib/watchlist-actions.ts:35; mcp/read_repository.py:876 | - | schema:36 still says "for promotion grouping" |
| F7 | 1895 | score_detail: assessment scorecard, insufficient_context, screen, disqualification, recommended_resume, scorer provenance | DIFFERS | schema:42; worker/db.py:680-685; grep `recommended_resume` / `scorer_version` / `insufficient_context` over worker/: 0 hits | N1 | SPEC does not say the column is retired; the schema comment does. One UPDATE remains (--refresh-unscored) |
| F8 | 1896 | pipeline_status: eight values; `discarded` is legacy | DIFFERS | worker/db.py:46-50 ('new' only); web/lib/job-actions.ts:381 and web/lib/action-helpers.ts:87 ('applied'); web/lib/application-actions.ts:213 ('new') | - | six values have no writer: scored, notified, discarded, failed, removed, expired. schema:43 calls `expired` a live terminal value |
| F9 | 1897-1898 | verdict: default pending; five values; written once by the worker; verdict_at | MATCH | schema:44-45; worker/db.py:98, 429, 454 | N13 | `not_evaluated` is a stored outcome |
| F10 | 1899 | pipeline_error has no current writer | MATCH | worker/db.py:791-803 (`_update` has no caller) | - | schema:46 describes a notify retry |
| F11 | 1900-1903 | application_id and the relations | DIFFERS | schema:47-51 | - | SPEC omits `triage_override job_triage_overrides?` (schema:51) |
| F12 | 1907-1916 | source_* columns and defaults | MATCH | schema:55-64 | - | |
| F13 | 1918-1921 | Unique (source, external_id); three indexes | MATCH | schema:66-69 | - | |
| F14 | 1924-1944 | job_screenings | MATCH | schema:75-95 | - | |
| F15 | 1946-1955 | job_triage_overrides | MATCH | schema:124-133 | - | |
| F16 | 1957-1978 | job_jev_assessments | MATCH | schema:100-119 | - | |
| F17 | 1980-1997 | watched_companies and its last_* columns | MATCH | schema:150-172 | - | |
| F18 | 1999 | audit_log header: web writes for watchlist, override, candidate profile, applications | MATCH | web/lib/watchlist-actions.ts:18-22; web/lib/job-actions.ts:421-425, 442-445; web/lib/profile-actions.ts:37-38, 65-68; web/lib/action-helpers.ts:55-62 | - | |
| F19 | 2003-2004 | audit_log.action = add / remove; entity = watched_companies | DIFFERS | same lines as F18 | - | seven actions (add, update, status, remove_history, remove, link, confirm) over four entities. schema:174-184 has the same stale comment |
| F20 | 2007 | Index (entity, id) | MATCH | schema:186 | - | |
| F21 | 2010-2022 | feed_unresolved columns, unique url, reason index | MATCH | schema:193-206 | - | |
| F22 | 2010, 2017 | "feed listings not resolvable to a board"; reason has five values | DIFFERS | worker/pipeline.py:187-192, 328; worker/db.py:366-371; mcp/read_repository.py:889 | - | a sixth reason `empty_description` and a non-feed writer (feed='watchlist'). S:1590 names it |
| F23 | 2024-2028 | app_settings: web-only prefs; the worker never reads it | DIFFERS | worker/migrate_evaluate_once.py:144, 163-165; worker/db.py:315-324; mcp/read_repository.py:952 | - | a second key `evaluate_once_migrated_at`, read and written by the worker package's migration; a pass itself does not read the table (worker/db.py:433-441) |
| F24 | 2030-2052 | candidate_profile columns, defaults, comments | MATCH | schema:227-249 | - | max_age_days here plus the 7-day window elsewhere: two age rules (N13) |
| F25 | 2050 | confirmed_at null = no model stage runs | MATCH | schema:225-226; web/lib/profile-actions.ts:23-27 | - | the worker gate itself is another zone |
| F26 | 2054-2065 | worker_runs | MATCH | schema:256-268 | - | |
| F27 | 2068-2070 | Deleting an application cascades history and nulls application_id; dedup key | MATCH | schema:48, 66, 141; web/lib/application-actions.ts:211-215 | - | it also resets pipeline_status applied -> new |
| F28 | 2072-2073 | source_state unknown / available / closed, independent of pipeline_status | MATCH | schema:55; mcp/read_repository.py:416-418 | N12 | `unknown` is shown to the user (web/components/JobDetailModal.tsx:141; MCP source_lifecycle.state) |
| F29 | 2073-2081 | New listings begin available; hash over four fields; revision 1 for a complete posting; increment on hash change | MATCH | worker/db.py:51, 88-89, 104, 146, 751-771 | - | spot-checked; the hash function was not traced |
| F30 | 2082 | Fit assessment revision lives in score_detail.source_content_revision | DIFFERS | mcp/read_repository.py:428-431, 1217-1220; worker/db.py:680-685 | N1 | the reader exists; nothing produces a fit assessment. Present tense for a retired thing |
| F31 | 2083-2087 | Screening revision in job_screenings; freshness values; provider_error | MATCH | worker/source_lifecycle.py:59-65; mcp/read_repository.py:408-410, 442-453 | - | |
| F32 | 2087-2090 | Tracker separates the source observation from the last conclusive check | MATCH | web/components/JobDetailModal.tsx:148-162 | - | |
| F33 | 2092-2096 | SmartRecruiters detail with active=false is dropped before ingestion | MATCH | worker/fetch/smartrecruiters.py:71-73, 89, 197-199 | - | "never writes closed" not traced |
| F34 | 2098-2103 | Statuses; the MCP list is pinned by test_source_enums_sync.py | MATCH | web/lib/constants.ts:3-11; mcp/read_repository.py:52-54; apps/worker/tests/test_source_enums_sync.py:119-121 | - | |
| F35 | 2103-2106 | migrate-statuses-205.mjs: one-off map of old names; drops repeated history rows | MATCH | apps/web/prisma/migrate-statuses-205.mjs:13-26 | - | manual script; nine mapped names (see D3) |
| F36 | 2107-2112 | Categories: user-configurable, app_settings key `categories`, edited under "Application categories" | MATCH | web/lib/category-actions.ts:12-56; web/components/CategoriesEditor.tsx:40; web/lib/constants.ts:50-60 | - | |
| F37 | 2113-2123 | Settings: one profile form; one Save through setCandidateProfile (actor web); loads with getCandidateProfile | MATCH | web/components/SettingsPanel.tsx:82, 110, 137, 161, 253; web/lib/profile-actions.ts:15-18, 45 | - | |
| F38 | 2125-2130 | Schema applied with `prisma db push` (`make db-push`); no migration history | MATCH | Makefile:74; `git ls-files apps/web/prisma` (no migrations directory) | - | |

---------------------------------------------------------------------------------------

## N/X violations (document)

Each row: a paragraph in the range that does, or describes as intended, what an N line forbids.

| SPEC line | N | Quote (<= 25 words) | Note |
|---|---|---|---|
| 1485-1486 | N1 | "The record tools expose those seven models, including unknown lifecycle states, links, complete text, and raw/parsed legacy JSON." | the legacy JSON is the retired fit scorer's score_detail, returned by MCP |
| 1540 | N1 | "independent fit/screen freshness (`not_assessed`, `current`, `stale`, `unknown`, or `provider_error`)" | a fit-assessment field specified as a returned value |
| 1835 | N1 | "`JobDetailModal` (JD + score detail)" | wording only; the modal shows no score |
| 1895 | N1 | "JSON: assessment scorecard (seniority/domain/must_haves/nice_to_haves/summary), insufficient_context flag, screen, disqualification, recommended_resume" | a stored fit scorecard described without "retired" |
| 2082 | N1 | "Fit assessment revision lives in `score_detail.source_content_revision`" | present tense |
| 1776-1777 | N8 | "connecting an AI client - any `mcp` audit row - and triage (a target role or custom context) are optional steps" | triage described as optional |
| 1520 | N8 (weak) | "The positive outcome is advisory and does not establish full qualification" | "advisory", not "optional"; the direction calls the stage the product's own judgment |
| 1496 | N12 | "`job_postings.verdict` (`pending / keep / skip / discarded / not_evaluated`)" | five user-facing values as the status vocabulary |
| 1500-1502 | N12 | "`shown` hides `new` postings whose status is `skip` or `discarded` and reports `status_filter.hidden_count` on the first page" | skip and discarded as separate filterable states |
| 1518-1520 | N12 | "outcomes distinguish `not_screened`, `provider_error`, `disqualified`, `no_disqualifier_found` and `unknown`" | a second posting-state vocabulary |
| 1544-1545 | N12 | "one of `rule_disqualified`, `screen_disqualified`, `candidate`, or `needs_review`" | a third; the cutting mechanism as a state |
| 1695-1696 | N12 | "filtered by the default \"for you\" view or one funnel `stage`" | seven stages (section 9) |
| 1706-1707 | N12 | "rule-based rejection, standalone screening rejection, candidate retained for fit research, or needs review" | shown on web rows and the modal |
| 2072 | N12 | "`job_postings.source_state` is `unknown`, `available`, or `closed`" | `unknown` is shown to the user and is not one of the four states |
| 1513 | N13 | "`not_evaluated` = aged out of the window unfinished" | a stored posting left unevaluated |
| 1799-1800 | N13 | "states the active mode and triage's 7-day window in one line" | a separate evaluation window next to max_age_days (S:2034) |
| 1826-1827 | N13, N12 | "postings aged out of the evaluation window unevaluated, 7d and total (verdict `not_evaluated`)" | |
| 1897 | N13 | "pending/keep/skip/discarded/not_evaluated; written once by the worker (#225)" | |

Not violations, recorded for the boundary:
- S:1608-1612 (`daily_brief`): an MCP prompt with no stage, ledger or acceptance. Inside N9.
- S:1839-1842 (offline assessment panel): N3 allows offline tooling; the panel is a web
  component that renders a 0-100 component score and is mounted nowhere.
- S:1753 (CSV): applications only. X7 not triggered. S:1717 (add by careers URL): a board,
  not a posting. X5 not triggered.
- S:1461 "optional ATS data service": the direction makes MCP the downstream contract and
  the AI client the main interface (direction:55-58). No N line covers it.
- N2, N4, N5, N6, N7, N10: nothing found in the range.
- N11: no paragraph in the range presents a scope drop as a cut. See the code surface.

---------------------------------------------------------------------------------------

## N/X violations (code surface)

Per MCP tool, web page and /api/v1 route: every user-facing posting state, field, sort or
filter that falls outside N1-N3 and N12.

### MCP tools

| Surface | What is exposed | Evidence | N |
|---|---|---|---|
| list_jobs filter `status` | shown / all / keep / skip / discarded / pending / not_evaluated | mcp/server.py:212-221; mcp/read_repository.py:102-108 | N12 (skip and discarded apart; pending; not_evaluated), N13 |
| list_jobs filter `pipeline_status` | free text, "including legacy values" (eight known) | mcp/server.py:187-189; mcp/read_repository.py:48-50, 1145-1149 | N12 |
| list_jobs filters `screen_state`, `screen_outcome` | complete / provider_error / not_screened; five outcomes | mcp/server.py:190-196; mcp/read_repository.py:1150-1155 | N12 |
| list_jobs default `shown` | hides only new + skip/discarded and closed: includes pending, not_evaluated and applied postings | mcp/read_repository.py:250, 1174-1183 | N12; not the remaining set (direction:80-81) |
| list_jobs sort | `ORDER BY p.id DESC` | mcp/read_repository.py:1241 | inside N3 (a stored fact; insertion order, not posted date) |
| list_jobs row fields | status, verdict, pipeline_status, pipeline_error, application_id, screening_state, screen_outcome, screen_summary.outcome, triage_summary.status, source_lifecycle.state (unknown / available / closed), jev.override | mcp/read_repository.py:1205-1239, 1249-1274 | N12: ten state-like fields (lead 20 counted eight; `screen_outcome` and `screening_state` also stay on the row) |
| list_jobs / get_job `source_lifecycle` | fit_freshness, combined_screen_freshness | mcp/read_repository.py:473-479 | N1 residue (no number; a fit-assessment field) |
| list_jobs `legacy_screen_evidence` | available, origin `job_postings.score_detail.screen`, read_tool get_job | mcp/read_repository.py:1257-1263 | N1 residue |
| get_job | `score_detail` raw, `score_detail_parsed`, `score_detail_parse_status` | mcp/read_repository.py:1307-1310, 724-726 | N1 (lead 2) |
| get_job `jev.semantics` | "the triage keep/skip assessment, advisory, never a lifecycle change" | mcp/read_repository.py:1364-1366 | N8-adjacent: the verdict it describes does cut |
| list_ats_records(job_postings) | raw pipeline_status, verdict, source_state, source_last_check_outcome; `score_detail_chars` and `score_detail_read_tool` | mcp/read_repository.py:758-771, 1466-1492 | N12, N1 (lead 2) |
| get_ats_overview | pipeline_status_counts (eight legacy values), status_counts and verdict_counts (five values), screen state and outcome counts | mcp/read_repository.py:1027-1062 | N12, N13 |
| get_ats_overview / get_setup_status `intake_funnel` | every stage, including the scope stage `filters` (title, age, feed_gate), reports its count under the key `removed`; stage `evaluated` = pending + not_evaluated | mcp/intake_funnel.py:63, 108-123; mcp/server.py:175 ("what each stage removed and why") | N11 (lead 16), N13 |
| server instructions | "verdict stored once (keep, skip, discarded, pending, not_evaluated)"; "Use the standalone screen summary as advisory assistance only" | mcp/server.py:52-57 | N12; N8-adjacent |
| daily_brief prompt | `list_jobs` with the default `status=shown`, so in-progress and not_evaluated postings enter the brief; "Rank by the actual day-to-day work" | mcp/server.py:91-97 | N9 ok; ranking is the client's |
| other read tools, all write tools | no posting state beyond the above; override_triage takes keep / skip / clear | mcp/server.py:490-504 | none |

### Web pages

| Surface | What is exposed | Evidence | N |
|---|---|---|---|
| /jobs list | kept postings only; sort posted_at desc, id desc; filters search, Search in JD, posted within | web/lib/job-actions.ts:142, 179-181, 230; web/components/DiscoveredJobsTable.tsx:105-119 | inside N3. N12 gap: no in-progress, cut or closed list exists in the web |
| /jobs header | "Triage assesses postings from the last 7 days only, so older ones are not listed." / "Triage is not set up: showing postings that passed your hard requirements." | web/components/JobsView.tsx:163-164 | N13; N8 (a no-triage mode) |
| /jobs detail modal, Status | raw effective status string as a badge (keep / skip / discarded / pending / not_evaluated); "Override ... (stored verdict: ...)" | web/components/JobDetailModal.tsx:111-131 | N12 |
| /jobs detail modal, Source evidence | "Available at source" / "Confirmed closed" / "Source state unknown"; "Fit-pipeline screen: ..." | web/components/JobDetailModal.tsx:139-141, 163-168 | N12 (`unknown`); N1 wording |
| /jobs detail modal, Job triage | "Rule-based rejection" / "Standalone screening rejection" / "Candidate - retained for fit research" / "Needs review" | web/components/JobDetailModal.tsx:173-185; web/lib/triage-summary.ts:10-15 | N12 |
| /jobs detail modal, advisory screen | "Advisory - No standalone record / Provider error / Disqualified / No disqualifier found / Unknown" | web/components/JobDetailModal.tsx:56-64, 188-206 | N12; N8-adjacent |
| /jobs detail modal, legacy | "Disqualified" banner and "Legacy screen evidence in fit record" from score_detail | web/components/JobDetailModal.tsx:101-109, 209-228 | N1 residue (no score shown) |
| server action getJobPostings | accepts `stage` (seven values and `all`) and `screenOutcome`; returns `stage`, `status`, `verdict`, `pipeline_status`, `score_detail` per row | web/lib/job-actions.ts:24-33, 53-56, 196-198, 244-245, 284 | N12 (no UI control; reachable as a server action) |
| /activity funnel | rows "Dropped by title, age or the feed gate", "Not a new posting", "Not evaluated" (waiting, aged out), "Removed by a requirement", "Removed by triage", "Closed since", "Open and eligible" | web/lib/intake-funnel.ts:120-131; web/components/ActivityTab.tsx:38-48 | scope drops carry their own label (N11 held in the label) but share the table, the negative-count column and the `removed` field (web/lib/intake-funnel.ts:11) with cuts; "Not evaluated" is N13 |
| /activity stat | "Aged out unevaluated: N in 7d, N total" | web/components/ActivityTab.tsx:118 | N13, N12 |
| setup checklist | "Optional: set up triage in Settings"; "a posting already discarded at fetch stays discarded (an AI client can rescue one with a keep override)" | web/components/Onboarding.tsx:68, 80-81 | N8; and no web rescue (lead 19) |
| /applications, /sources, /settings | no posting state except a "closed" suffix in the link picker; no kanban, reminder or resume generation; CSV export is applications only | web/lib/csv-actions.ts:92-108; web/lib/link-actions.ts:19, 54 | N10 ok; X7 ok |
| unmounted component | "{component.score} / 100" | web/components/preselection/AssessmentPanel.tsx:78 | N1 latent (lead 1) |

### /api/v1 routes

| Route | Posting state, field, sort or filter | Evidence | N |
|---|---|---|---|
| POST, DELETE jobs/{id}/triage | decision keep / skip; no other state | web/app/api/v1/jobs/[id]/triage/route.ts:6-12 | none |
| POST jobs/{id}/applied | scope {stage:'all'}: any posting in any state except applied or removed | web/app/api/v1/jobs/[id]/applied/route.ts:7-10; web/lib/job-actions.ts:344 | none |
| GET link-suggestions | each suggestion carries raw `source_state` | web/lib/link-actions.ts:19, 54 | N12 (minor) |
| the other eight handlers | applications, watchlist, candidate profile; no posting list, sort, score or export | web/app/api/v1/ | none |

Direction promise outside the N list: "Every cut ... can be rescued by the human"
(direction:18). The web sends only `skip` (web/components/JobsView.tsx:140); a keep override
comes only from MCP `override_triage` or from Undo restoring one (JobsView.tsx:148-150).

---------------------------------------------------------------------------------------

## Contradictions

Inside the ranges:
1. S:1485-1486 "raw/parsed legacy JSON" is exposed vs S:1542 "return no fit-scorer columns".
   Code: get_job returns score_detail raw and parsed (mcp/read_repository.py:724-726, 1310).
2. S:1617-1618 app/page.tsx is the SSR dashboard entry vs S:1768 "`/` redirects there".
   Code: a redirect (web/app/page.tsx:3-5).
3. S:1787-1788 "only Applications, Settings, Mark Applied and Not interested write" vs
   S:1813-1815 (Sources add and remove) and S:1779-1781 (the Confirm button).
4. S:1999 audit_log header (four entities) vs S:2003-2004 column comments ("add / remove",
   "watched_companies") vs S:1658-1659, 1780-1781 (update, confirm).
5. S:2017 five feed_unresolved reasons vs S:1590 "`empty_description` first".
6. S:2024 "worker never reads it" vs the worker-side migration marker held in app_settings
   (S:912-917; worker/migrate_evaluate_once.py:144-165).
7. S:1819 "Settings shows the configured values" vs S:2113-2123 (Settings = profile form).
8. S:1789 "section 6 Settings" points at Architecture; the text is in section 8 (S:2113).
9. S:1708 "MCP overview separately reports four disjoint counts" vs S:1511-1514 and
   S:1530-1533, which list the overview's fields without them.
10. S:1836 "the four charts" followed by three names.
11. S:1765-1766 the table labels a row "Short JD" vs S:1798 "no stage tabs, counts or
    debug cells".
12. S:1848 "mirrors schema.prisma" vs the block itself (rows F7, F8, F11, F19, F22, F23).
13. S:1800 "triage's 7-day window" vs S:887 "one shared window" (out of range).
14. S:1469 thirteen read tools vs S:2645 "without a write key advertises only the fourteen
    read-only/closed-world tools". Code: 13 without a key, 14 read-only only with it.
15. S:1475 nine write tools vs S:2764-2765 "exposes no write tool".

Ranges against schema.prisma comments:
16. S:1895 (score_detail as a live scorecard) vs schema:42 ("legacy ... retired fit scorer
    ... the worker no longer writes it"). Code: one UPDATE left (worker/db.py:685).
17. S:1896 ("`discarded` is legacy") vs schema:43 (`expired` "terminal, drops out of the
    live buckets like 'removed'"). Code: neither value has a writer;
    prisma/migrate-expired-230.mjs converts expired rows to source_state closed.
18. S:1899 ("no current writer") vs schema:46 ("kept while a notify retry is pending").
19. S:1889 (per-board grouping) vs schema:36 ("for promotion grouping").
20. S:1999 (four entities) vs schema:174-184 ("watchlist adds/removes", action add / remove).
    Code: seven actions.
21. schema:192 "not yet surfaced in the UI" and schema:208-212 "Currently one row,
    key='categories'": a second key exists (worker/migrate_evaluate_once.py:45, 165).

Code against code (found while verifying):
22. mcp/server.py:173-177 (get_ats_overview docstring: "disjoint job-triage counts ...
    Triage counts partition all job_postings") vs mcp/read_repository.py:1027-1077 (none).
23. mcp/server.py:365 and mcp/read_repository.py:966-967 ("confirms the profile in the web
    Settings") vs web/components/Onboarding.tsx:95 (the button is in the setup checklist).
24. web/lib/api-v1.ts:4 cites "SPEC section 8" for the write API; it is in 7.2.
25. web/lib/constants.ts:85-86 and web/lib/category-actions.ts:6, 20-21 describe a
    "Short JD" label and an onboarding category prompt; neither exists.

Against FINDINGS.md:
26. FINDINGS 1.10 "every handler requires read-write": GET link-suggestions requires read
    scope only (web/app/api/v1/link-suggestions/route.ts:8; web/lib/api-v1.ts:59-70).

---------------------------------------------------------------------------------------

## Would mislead an agent

1. S:1617: "dashboard entry" sends an agent to web/app/page.tsx; it is a five-line redirect.
2. S:1672-1674: names preference-actions.ts and unresolved-actions.ts, which do not exist,
   and omits profile-actions.ts, link-actions.ts and setup-actions.ts, where the profile,
   linking and setup writes live.
3. S:1542: "no fit-scorer columns" reads as "MCP returns no fit data"; get_job returns
   score_detail raw and parsed. A cleanup that trusts the sentence leaves the N1 leak.
4. S:1708 with mcp/server.py:173-177: an agent or AI client will look for triage counts in
   get_ats_overview; there are none.
5. S:1500-1503: `list_jobs status=keep` is not the web's "for you" list. It has no
   pipeline_status clause (mcp/read_repository.py:1181-1183), so applied postings are in
   it; `shown` includes pending and not_evaluated. Neither is the remaining set.
6. S:1543-1548: "one of four" hides that `candidate` needs pipeline_status new, scored or
   notified; an applied posting with a passing screen reports "A standalone pass conflicts
   with the stored lifecycle state" (mcp/read_repository.py:359-361).
7. S:1597 with the MCP text: clients are told confirmation happens in "the web Settings".
8. S:1479-1481: "no tool accepts ... HTTP targets"; add_source takes a URL and fetches.
9. S:1612: tells a developer the onboarding prompt is blocked on a tool that already exists.
10. S:1765-1766: a "Short JD" label and its threshold; the constant is dead on both sides.
11. S:1787-1788: a guard or test written from "only ... write" would treat Sources add and
    remove and the Confirm button as violations.
12. S:1800-1801: "an Undo toast that clears it"; simplifying Undo to a clear would delete an
    MCP keep override that Undo restores today.
13. S:1819: "Settings shows the configured values"; no page shows runtime configuration.
14. S:1835: "score detail" suggests the modal renders a score.
15. S:1842: "isolated component test"; removing or moving ats_worker/preselection breaks web
    Jest (two tests spawn python3).
16. S:1895: presents score_detail, with `recommended_resume` and scorer provenance, as a
    current contract an agent could build on.
17. S:1896: only `discarded` is called legacy; six of eight values have no writer, and
    schema:43 describes `expired` as live. An agent may close a posting by writing
    `expired` instead of source_state.
18. S:1902-1903: copying the block into the schema ("mirrors") drops the triage_override
    relation.
19. S:2003-2004: filtering audit_log on add / remove and watched_companies misses five
    actions and three entities.
20. S:2017: enumerating five reasons misses `empty_description` and feed='watchlist' rows.
21. S:2024: "web-only, worker never reads it"; a settings reset that clears the table
    removes the migration marker.
22. S:1644: "loopback" is a deployment property; the handlers accept any caller that holds
    a key.
23. S:2645 and S:2764-2765 (out of range, lead 43): "fourteen" read tools without a key,
    and "exposes no write tool".

---------------------------------------------------------------------------------------

## History narration instead of current behavior (line only)

S:1542, 1580-1581, 1612, 1622-1627, 1756-1760, 1761, 1763, 1896, 1899, 2074, 2094-2095,
2103-2106.

---------------------------------------------------------------------------------------

## Known leads: result

| Lead | Result | Evidence |
|---|---|---|
| 43 tool counts | S:1469 (13) and S:1475 (9 write + 1 read) both MATCH the code. S:2645 "fourteen" without a key DIFFERS (13). S:2764-2765 "no write tool" DIFFERS when a key is set (10 more tools). | mcp/server.py:171-381, 413-631, 387-388 |
| 2 legacy score_detail | Confirmed for MCP: get_job returns it raw and parsed; list_ats_records advertises it. Web: the list sends score_detail to the client; the modal renders only its `screen` half and a "Disqualified" banner, no fit assessment and no score. | mcp/read_repository.py:724-726, 769-771, 1310; web/lib/job-actions.ts:284; web/components/JobDetailModal.tsx:36-54, 101-109, 209-228 |
| 1 AssessmentPanel | Confirmed: mounted nowhere, renders "{component.score} / 100", both Jest tests spawn `python3 -m ats_worker.preselection.view_cli`. | web/components/preselection/AssessmentPanel.tsx:78; web/components/__tests__/AssessmentPanel.test.tsx:1, 10-12; web/lib/__tests__/assessment-view.test.ts:22-24 |
| 20 eight state fields, five filters | Confirmed, and low by two: list_jobs rows also keep top-level `screen_outcome` and `screening_state`. Five filter vocabularies: status, closed, pipeline_status, screen_state, screen_outcome. | mcp/read_repository.py:1205-1274; mcp/server.py:187-225 |
| 21 three "keep" populations | Confirmed. (a) list_jobs status=keep: effective keep, not closed, any pipeline_status. (b) status_counts.keep: new and not closed; equal to the web "for you" rule. (c) funnel `open`: stored verdict keep, not closed, overrides ignored, applied included, only postings inserted by counted passes. Web default = keep only; MCP default `shown` adds pending, not_evaluated and applied. | mcp/read_repository.py:1181-1183; 1008-1011; mcp/intake_funnel.py:18-20, 96-97, 125; web/lib/job-actions.ts:138-142; mcp/read_repository.py:250 |
| 19 no web rescue | Confirmed. The only web callers send `skip`, or restore a previous override on Undo. | web/components/JobsView.tsx:140, 148-150; web/components/Onboarding.tsx:80-81 |
| 16 funnel `removed` | Confirmed in MCP: every stage, scope included, reports under `removed`. Web: same field, but the scope row is labelled "Dropped by title, age or the feed gate" and the cut rows "Removed by a requirement" / "Removed by triage"; all share one table and column. | mcp/intake_funnel.py:108-123; web/lib/intake-funnel.ts:11, 93-102, 120-127; web/components/ActivityTab.tsx:39-47 |
| schema:43 `expired` | Confirmed stale: no writer in worker or web; the one-shot converts expired rows. SPEC S:1896 lists the value and calls only `discarded` legacy. | worker/db.py:46-50; apps/web/prisma/schema.prisma:43 |
| audit_log comment | Confirmed: seven actions (add, update, status, remove_history, remove, link, confirm), four entities. Stale at schema:174-184 and at S:2003-2004; S:1999 is right. | web/lib/action-helpers.ts:55-62; web/lib/job-actions.ts:422, 443; web/lib/profile-actions.ts:37, 66; web/lib/watchlist-actions.ts:18-22 |
| posting export | None. The only CSV export is applications. MCP list tools are the only way to read postings out. | web/lib/csv-actions.ts:92-108 |

---------------------------------------------------------------------------------------

## Counts by status

| SPEC part | Rows | MATCH | DIFFERS | GONE | UNDECIDABLE |
|---|---|---|---|---|---|
| A. mcp/ bullet (S:1461-1614) | 61 | 58 | 3 | 0 | 0 |
| B. Web entry, health, quota, /api/v1 (S:1617-1671) | 17 | 14 | 1 | 0 | 2 |
| C. Web lib actions (S:1672-1754) | 25 | 22 | 1 | 2 | 0 |
| D. Web db, constants, routes, setup (S:1755-1784) | 13 | 10 | 2 | 1 | 0 |
| E. Web components (S:1785-1842) | 21 | 14 | 7 | 0 | 0 |
| F. Data model (S:1846-2133) | 39 | 31 | 8 | 0 | 0 |
| Total | 176 | 149 | 22 | 3 | 2 |

Document N/X violations: 18 rows (N1 x5, N8 x2 of which one weak, N12 x7, N13 x4; one row
counted under both N13 and N12 is listed once). No X violation.

## Not finished / limits

- No test was run, so every "pinned by fixture X" and "CI cannot skip" claim is confirmed
  only as far as the file and the install line exist.
- SourcesTab, SettingsPanel, ProfileEditors, QuotaBar, ApplicationsView, ApplicationTable,
  ImportCSVDialog, ApplyCategoryDialog, Pagination, StatusHistoryModal, csv-actions.ts and
  analytics-actions.ts were checked by targeted grep, not read end to end. Their rows are
  MATCH on the strings and symbols found; a behavior difference inside them could be missed.
- F29 and F33 (revision rules, SmartRecruiters) were spot-checked in worker code outside
  this zone.
- The live database was not queried, so "one live row" style facts are not re-derived here.
