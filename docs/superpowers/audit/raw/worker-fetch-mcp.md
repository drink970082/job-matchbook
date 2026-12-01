# Audit stage 1 (inventory) - zone: worker MCP, fetch, feed

Read-only inventory of code as it stands on the audited checkout. Code is reported as
fact; docstrings, tool descriptions and comments are reported as CLAIMS and marked so.

Path prefixes used below:

- `mcp/`   = `apps/worker/ats_worker/mcp/`
- `fetch/` = `apps/worker/ats_worker/fetch/`
- `feed/`  = `apps/worker/ats_worker/feed/`
- `W/`     = `apps/worker/ats_worker/` (files outside the zone, cited by line only)
- `schema` = `apps/web/prisma/schema.prisma`
- `web/`   = `apps/web/src/` (outside the zone, cited by line only)

Zone files read in full: `mcp/server.py` (639), `mcp/read_repository.py` (1550),
`mcp/intake_funnel.py` (131), `mcp/write_client.py` (58), `mcp/__main__.py` (5),
`mcp/__init__.py` (1), all 18 files of `fetch/`, all 5 files of `feed/`,
`apps/worker/requirements*.txt` (4 files).

Out-of-zone files were opened only where a question could not be answered from the zone
(`W/pipeline.py`, `W/db.py`, `W/run.py`, `W/source_lifecycle.py`, `W/util.py`,
`W/config.py`, `web/lib/job-actions.ts`, `web/lib/job-stages.ts`). Those citations are
cross-references, not an inventory of those files.

---

## 1. MCP surface

### 1.1 Server shell

- SDK: `from mcp.server import MCPServer` (mcp/server.py:10), pinned `mcp==2.3.0`
  (apps/worker/requirements-mcp.txt:2).
- Entry point: `python -m ats_worker.mcp` (mcp/__main__.py:1-5); `main()` calls
  `mcp.run()` (mcp/server.py:637-639). CLAIM in the docstring: "Run the local stdio
  transport; never bind a public listener" (mcp/server.py:638). Client template:
  apps/web/templates/mcp/claude-desktop.json:4-8.
- One module-level instance: `mcp = create_server(writer=write_client_from_env(),
  verify_fetch=fetch_board)` (mcp/server.py:634).
- Server name: `"Job Matchbook ATS"` with a writer, `"Job Matchbook ATS (read-only)"`
  without (mcp/server.py:155).
- Instructions string sent to the client = opening sentence + `_SERVER_INSTRUCTIONS` +
  (`_WRITE_NOTE` if writer else `_READ_ONLY_NOTE`) (mcp/server.py:156-158; texts at
  50-63, 64, 65-86).
- Resources: NONE. Every registration in the file is `@server.tool` or `@server.prompt`
  (mcp/server.py:171, 181, 252, 257, 268, 290, 295, 306, 317, 328, 337, 358, 371, 383,
  390, 395, 413, 435, 451, 464, 474, 490, 506, 575, 607, 613).
- Totals: 13 tools always registered; 10 more only with a writer; 3 prompts (1 always,
  2 only with a writer).

### 1.2 Auth model

- Read tools: no authentication at the MCP layer. They read SQLite directly, opened
  `?mode=ro` with `PRAGMA query_only = ON`, and the connection is rejected if query_only
  is not 1 (mcp/read_repository.py:809-812, 819, 827-828). DB path = env `ATS_DB_PATH`
  or `apps/web/prisma/applications.db` (mcp/read_repository.py:798-802).
- Write tools: registered only `if writer:` (mcp/server.py:387-388). The writer exists
  only when env `ATS_API_KEY` is non-empty (mcp/write_client.py:52-58). Each write is an
  HTTP call to the web app with `Authorization: Bearer <key>` (mcp/write_client.py:30-33).
- CLAIM (module docstring): "stdio MCP server exposing a closed, read-only view of ATS
  business data" (mcp/server.py:1). Code: the same module registers 9 mutating tools when
  a key is present (mcp/server.py:413-631). The docstring is stale.
- Error surface: `RepositoryError` text is passed to the client; any other exception
  becomes a fixed message and only the exception type is logged (mcp/server.py:160-169).

### 1.3 Read tools (always registered, annotation `_READ_ONLY`, mcp/server.py:41)

#### get_ats_overview() - mcp/server.py:171-179 -> mcp/read_repository.py:984-1077

No parameters. Returned keys and backing:

| key | backing |
|---|---|
| `table_counts` | `COUNT(*)` of each of the 7 `ENTITY_KEYS` tables (read_repository.py:995, 59-67) |
| `pipeline_status_counts` | `[{value,count,known}]`, `GROUP BY job_postings.pipeline_status`; `known` = membership in `PIPELINE_STATUSES` (1015, 851-861, 48-50) |
| `application_status_counts` | same shape over `applications.status` (1016) |
| `screen_state_counts_by_posting` | `[{state,count}]`; state = `job_screenings.state` or literal `not_screened` when no row (996-1000, 1031-1034) |
| `screening_record_state_counts` | `GROUP BY job_screenings.state` (1014, 1035) |
| `unknown_pipeline_statuses`, `unknown_application_statuses` | values of the two groupings whose `known` is false (1036-1039) |
| `standalone_screen_outcome_counts` | `{scope:"all job_postings", counts:[{outcome,count}]}` from `_screen_outcome_sql()` over `job_screenings.result_json` (1001-1007, 1040-1046, 209-237) |
| `status_counts` | `{scope:"pipeline_status=new, not source_state=closed", counts:[{status,count}], semantics}`; status = `_STATUS_SQL` (1008-1011, 1047-1054) |
| `verdict_counts` | `{scope:"all job_postings", counts:[{verdict,count}], semantics}` from `job_postings.verdict` (1012-1013, 1055-1062) |
| `eligible_screen_backlog` | `{scope:"pipeline_status=new", fresh, retry_eligible, total}`; fresh = no `job_screenings` row, retry_eligible = row with `state='provider_error'` (1017-1023, 1063-1069) |
| `unknown_screening_updated_at_count` | `job_screenings.updated_at` values that fail `ats_instant_valid` (1024-1026, 1070) |
| `intake_funnel` | section 6 (1071) |
| `response_generated_at`, `response_time_semantics`, `counts_are_live` | clock + constants (989-994, 1072-1076) |

CLAIM vs code:
- Docstring: "disjoint job-triage counts ... Triage counts partition all job_postings"
  (mcp/server.py:174-177). Code: there is no key named triage; `status_counts` is scoped
  to `pipeline_status='new' AND source_state<>'closed'` (read_repository.py:1010), only
  `verdict_counts` covers all postings (1012-1013), and both list only the 5 known
  values, so a row with any other verdict string is in neither list (1049-1050,
  1057-1058).
- Docstring: the intake funnel reports "open and eligible" (mcp/server.py:175-176). Code:
  the funnel has no `eligible` field (mcp/intake_funnel.py:124-125).
- `eligible_screen_backlog` does not apply the worker's own eligibility test. The worker
  screens only `pipeline_status='new' AND verdict='pending' AND source_state<>'closed'`
  inside the evaluation window (W/db.py:402-424); the MCP figure counts every `new`
  posting with no screening row, including `not_evaluated` and closed ones
  (read_repository.py:1017-1023).

#### list_jobs(...) - mcp/server.py:181-250 -> mcp/read_repository.py:1079-1302

Parameters (mcp/server.py:182-229):

| param | allowed | applied as |
|---|---|---|
| `search` | <=200 chars | `LIKE` on `job_title`, `company_name`, `COALESCE(location,'')` (read_repository.py:1137-1144) |
| `search_scope` | `metadata` (default) / `all_text` | `all_text` adds `description` to the LIKE (1140-1141) |
| `source` | text | `p.source = ?` (1145-1149) |
| `pipeline_status` | text, not validated | `p.pipeline_status = ?` (1145-1149) |
| `screen_state` | text | `COALESCE(s.state,'not_screened') = ?` (1150-1152) |
| `screen_outcome` | `not_screened`/`provider_error`/`disqualified`/`no_disqualifier_found`/`unknown` | `_screen_outcome_sql() = ?` (1153-1155) |
| `created_from`, `created_to` | YYYY-MM-DD inclusive | `substr(p.created_at,1,10)` (1162-1167) |
| `posted_from`, `posted_to` | YYYY-MM-DD inclusive | `substr(p.posted_at,1,10)` (1168-1173) |
| `screening_updated_from` / `_to` | RFC3339, from inclusive, to exclusive | `ats_instant_cmp(s.updated_at, ?)` (1156-1161) |
| `application_id` | int >= 1 | `p.application_id = ?` (1145-1149) |
| `status` | `shown` (default)/`all`/`keep`/`skip`/`discarded`/`pending`/`not_evaluated` | section 2 (1179-1183) |
| `closed` | `exclude` (default)/`only`/`all` | `_CLOSED_FILTERS` (111, 1174-1175) |
| `limit` | 1..100, default 25 | `LIMIT limit+1` (1243) |
| `cursor` | opaque | `p.id < ?` plus first-page id ceiling (1189-1202) |

Envelope keys: `items`, `limit`, `has_more`, `next_cursor`, `ordering` (literal
`"live keyset page; not a snapshot"`) (695-706); `status_filter{applied, hidden_count,
semantics}` (1276-1284); `closed_filter{applied, semantics}` (1285-1289);
`traversal{id_ceiling, snapshot, current_state, reconciliation_guidance,
assessment_time_field, source_freshness}` (1290-1301).

Per-item fields (SELECT at 1204-1242, post-processing at 1245-1274):

| field | backing |
|---|---|
| `id, source, external_id, company_slug, company_name, job_title, location` | job_postings columns (1205-1206) |
| `job_url` | job_postings.job_url, secret query values redacted (1246, 580-595) |
| `pipeline_status` | job_postings.pipeline_status raw (1206) |
| `pipeline_error` | job_postings.pipeline_error, URLs redacted (1247) |
| `verdict`, `verdict_at` | job_postings.verdict / verdict_at raw (1206) |
| `application_id` | job_postings.application_id (1207) |
| `created_at, updated_at, posted_at` | job_postings columns (1207) |
| `description_chars`, `description_is_null` | `length(p.description)` (1208, 1248) |
| `screening_id, screening_state, screening_backend, screening_model, screening_effort, screening_evaluator_version, screening_last_attempted_at, screening_completed_at` | job_screenings columns (1221-1227); not popped |
| `screen_outcome` | `_screen_outcome_sql()` (1229) |
| `screen_summary` | `{outcome, is_advisory, reason, assessment_time, backend, model, effort, evaluator_version, origin}` computed by `_screen_summary` from job_screenings (1249, 365-405) |
| `triage_summary` | `{status, reason, provenance}` computed by `job_triage_summary` from `pipeline_status` + job_screenings.state/result_json (1250-1254, 337-362) |
| `source_lifecycle` | `{state, last_seen_at, last_check_attempted_at, last_checked_at, last_check_outcome, last_check_error_category, content_revision, fit_freshness, screen_freshness, combined_screen_freshness}` from job_postings.source_* plus legacy score_detail (1255, 413-480) |
| `legacy_screen_evidence` | `{available, origin, read_tool}`; available = `score_detail.screen` is an object (1234-1236, 1257-1263) |
| `status` | effective status, `_STATUS_SQL` (1237) |
| `profile_version` | `_PROFILE_VERSION_SQL`: job_jev_assessments.profile_version when its state is complete, else job_screenings.profile_version (1237, 246-247) |
| `jev` | `{reasons, override}`; reasons = job_jev_assessments.reasons_json (first 8 strings) only when `j.state='complete'`; override = `{decision, reason, actor, set_at}` from job_triage_overrides or null (1238-1239, 1272-1274, 258-271) |

Popped before return (not visible in list_jobs): raw `source_*` columns (1256, 481-492),
`screening_updated_at`, `screening_result_json`, `screening_reason`,
`screening_error_message`, `screening_source_content_revision`,
`fit_assessment_available`, `fit_content_revision`, `score_detail` (1264-1271),
`jev_state`, `jev_reasons_json` (1272-1273).

#### get_job(job_id) - mcp/server.py:252-255 -> mcp/read_repository.py:1304-1368

Returns the whole job_postings row (`SELECT *`, 1307) transformed by `_safe_full_record`
(717-728) and `_strip_source_lifecycle_fields` (1347):

- raw columns left in the result: `id, source, external_id, company_slug, company_name,
  job_title, location, job_url` (redacted), `score_detail` (RAW legacy JSON string, not
  popped), `pipeline_status, verdict, verdict_at, pipeline_error` (redacted),
  `application_id, created_at, updated_at, posted_at, source_absent_count`
  (`source_absent_count` is not in `_SOURCE_LIFECYCLE_FIELDS`, 481-486, so it survives).
- `description` removed; `description_is_null`, `description_chars`,
  `description_read_tool` added (720-723).
- `score_detail_parsed`, `score_detail_parse_status` added (724-726).
- `screening`: the full job_screenings row including raw `result_json`, plus
  `result_json_parsed` / `result_json_parse_status`, or null (1311-1334, 734-737).
- `screen_summary` (1330, 1335), `triage_summary` (1338), `legacy_screen_evidence`
  (1339-1345), `source_lifecycle` (1346).
- `status` (effective) and `profile_version` (1348-1354).
- `jev`: `{state, override, reasons, model, completed_at, last_attempted_at,
  error_category, cost_usd, semantics}` from job_jev_assessments + job_triage_overrides
  (1355-1367).

Not exposed by any tool: `job_jev_assessments.result_json` ("native answers of both
questions", schema:106) and `job_jev_assessments.verdict` (schema:104). The get_job query
selects only state, reasons_json, model, completed_at, last_attempted_at, error_category,
cost_usd (read_repository.py:1349-1352), and neither `job_jev_assessments`,
`job_triage_overrides`, `candidate_profile`, `worker_runs` nor `audit_log` is in
`ENTITY_KEYS` (59-67).

#### get_job_description(job_id, offset=0, limit<=16000) - mcp/server.py:257-266

-> `_get_text_chunk` (read_repository.py:1370-1373, 1520-1550). Returns `{text, is_null,
total_chars, offset, next_offset, has_more, read_tool}` over job_postings.description.

#### list_applications(search, status, category, applied_from, applied_to, limit, cursor) - mcp/server.py:268-288

-> read_repository.py:1375-1422. Item fields: `id, company_name, job_title,
application_url` (redacted), `date_applied, category, status, last_updated, actor,
notes_chars, notes_is_null, linked_job_count` (subquery count of job_postings with that
application_id) (1411-1416, 1420-1421). Filters: LIKE on company_name/job_title (1393),
exact `status` (1396), exact `category` (1399), `date_applied` range (1401-1406).

#### get_application(application_id) - mcp/server.py:290-293

-> read_repository.py:1424-1437. applications row minus `notes`, plus `notes_is_null`,
`notes_chars`, `notes_read_tool` (729-733) and `linked_job_ids` = ids of job_postings
with that application_id (1433-1436).

#### get_application_notes(application_id, offset, limit) - mcp/server.py:295-304

-> read_repository.py:1439-1442; same chunk shape as get_job_description over
applications.notes.

#### list_application_history(application_id, limit, cursor) - mcp/server.py:306-315

-> read_repository.py:1444-1464. Items `{id, application_id, status, timestamp, actor}`
from status_history (1460).

#### list_ats_records(entity, limit, cursor) - mcp/server.py:317-326

-> read_repository.py:1466-1492. `entity` is one of `applications, job_postings,
job_screenings, status_history, watched_companies, feed_unresolved, app_settings`
(mcp/server.py:31-39; read_repository.py:59-67). Returns `SELECT *` rows shaped by
`_list_record` (758-790):

- job_postings: every column except `description` and `score_detail` (69-73), plus
  `description_is_null/_chars/_read_tool`, `score_detail_chars`,
  `score_detail_read_tool="get_ats_record"` (761-771). The raw `source_state`,
  `source_content_hash`, `source_absent_count`, `verdict`, `pipeline_status` columns ARE
  returned here (no lifecycle strip in `_list_record`). No effective status, no override,
  no status/closed filter. `pipeline_error` is not URL-redacted on this path (only
  `url/job_url/application_url` are, 709-714).
- job_screenings: every column except `result_json`, plus `result_json_chars`,
  `result_json_read_tool` (772-774).
- applications: minus `notes`, plus notes metadata (765-768).
- watched_companies: `recipe` replaced by `recipe_raw_redacted` + `recipe_parse_status`
  (775-779); header values and secret-looking query values redacted (598-619).
- app_settings: `value` withheld unless key is `categories` (780-789, 75).
- status_history, feed_unresolved: raw rows (feed_unresolved.url redacted via 709-714).

#### get_ats_record(entity, key) - mcp/server.py:328-335

-> read_repository.py:1494-1518. `job_postings` delegates to `get_job`, `applications` to
`get_application` (1508-1511); other entities return the row through `_safe_full_record`
(job_screenings adds `result_json_parsed`; watched_companies adds `recipe_parsed`).

#### list_sources() - mcp/server.py:337-356 -> mcp/read_repository.py:863-903

Returns:
- `sources`: per watched_companies row `{id, source, slug, name, has_recipe, created_at,
  last_fetched_at, last_fetch_status, last_fetched, last_kept, last_new, last_bodyless,
  last_detail_failed, last_desc_median, postings_30d, health}` (873-878, 894-895).
  `postings_30d` = count of job_postings with the same `(source, company_slug)` created
  in 30 days (876-877). `health` = `db.board_health(row)` (891, 894; W/db.py:203-232),
  values `never_fetched, disabled, fetch_failed, empty, details_failed, bodyless,
  kept_zero, teaser, ok`.
- `unresolved_30d`: count of feed_unresolved rows created in 30 days (879-881).
- `unresolved`: `{listings, groups_total, groups[<=50]{feed, reason, host, count,
  last_seen_at, example_url}}` (883-902).

#### get_setup_status() - mcp/server.py:358-369 -> mcp/read_repository.py:941-982

Returns `candidate_profile{configured, triage_configured, confirmed, version, changed_at,
confirmed_at, new_postings_screened_before_change}`, `sources` (count of
watched_companies), `categories_customized`, `complete`, `missing` (list of instruction
strings), `intake_funnel` (969-982). Rule: `setup_steps` (123-142).

CLAIM vs code: docstring says the stale-screen count excludes "postings already
discarded" (mcp/server.py:362-364). Code counts every `pipeline_status='new'` posting
with a completed screen older than `changed_at`, with no verdict filter
(read_repository.py:955-958). Since a requirements discard now keeps
`pipeline_status='new'` (schema:43), discarded postings are counted.

#### get_candidate_profile() - mcp/server.py:371-381 -> mcp/read_repository.py:905-939

Returns `{candidate_profile: null}` or `title_include, title_exclude, max_age_days,
locations, work_authorization, security_clearance, education, experience, target_roles,
open_to, not_interested, version, actor, changed_at, confirmed_at` (candidate_profile
columns, 925-929), `exclude_internships, exclude_contract` (931-932), derived
`highest_degree, total_years` (933; `W/profile.py`), `custom_triage_context` (934),
`triage{configured, packs: "custom"|"default", pack_questions{preference_pack[],
yoe_pack[]}}` (question ids only, 919-924, 935-938).

### 1.4 Tools registered only with a writer (mcp/server.py:402-631)

| tool (line) | annotation | parameters | web call | returns |
|---|---|---|---|---|
| `record_application` (413-433) | `_WRITE` | company_name, job_title, date_applied (YYYY-MM-DD, default today), status (one of Applied/Screening/Interviewing/Offer/Accepted/Rejected/Withdrew, default Applied), category, application_url, notes, job_id | `POST /api/v1/applications` | `{application: <web data>}` |
| `mark_job_applied` (435-449) | `_WRITE` | job_id, category, date, create_new | `POST /api/v1/jobs/{job_id}/applied` | `{application: <web data>}` |
| `suggest_application_links` (451-462) | `_READ_ONLY` | application_id, job_id (both optional) | `GET /api/v1/link-suggestions[?application_id=..&job_id=..]` | `{applications: <web data>}` |
| `link_application` (464-472) | `_WRITE` | application_id, job_id | `POST /api/v1/applications/{id}/link` body `{job_id}` | `{linked: <web data>}` |
| `update_application_status` (474-488) | `_WRITE` | application_id, status, date | `POST /api/v1/applications/{id}/status` | `{application_id, status (current after write), recorded (requested)}` |
| `override_triage` (490-504) | `_WRITE` | job_id, decision `keep`/`skip`/`clear`, reason (<=500) | `POST` or `DELETE /api/v1/jobs/{job_id}/triage` | `{job_id, override}` or `{job_id, cleared}` |
| `set_candidate_profile` (506-573) | `_WRITE` | title_include, title_exclude, max_age_days (0..3650), locations, work_authorization (`""`, `citizen`, `permanent resident`, `authorized-no-sponsorship`, `needs visa sponsorship`), security_clearance, exclude_internships, exclude_contract, education, experience, target_roles, open_to, not_interested, custom_profile_text, custom_yoe_context, clear_custom_triage_context, clear_custom_packs | `PUT /api/v1/candidate-profile` | `{candidate_profile: <web data>}` |
| `add_source` (575-605) | `_WRITE` | name, url OR (source + slug) | `POST /api/v1/watchlist` twice (dry_run, then real) with a board fetch between | `{source: <web data>}` |
| `remove_source` (607-611) | `_REMOVE` (destructive_hint) | source_id | `DELETE /api/v1/watchlist/{source_id}` | `{removed: <web data>}` |
| `update_application_notes` (613-631) | `_WRITE` | application_id, text | reads all note chunks through the read repo, then `PATCH /api/v1/applications/{id}` body `{notes: <old + blank line + text>}` | `{application_id, notes_chars}` |

Notes:
- `suggest_application_links` is annotated read-only but needs the write client and the
  key, so it does not exist on a keyless server (mcp/server.py:451, 462, 387).
- `add_source` raises plain `ValueError` (not `ToolError`) for a bad url/source/slug
  combination (mcp/server.py:592-595), verifies the board with
  `source_lifecycle.verify_board` -> `fetch.board_has_listings` (601-604, 137-142;
  W/source_lifecycle.py:94-113), and refuses `custom`/`browser` (fetch/__init__.py:211-212).
- "Append" in `update_application_notes` is a client-side read-modify-write of the whole
  notes field (mcp/server.py:620-630).
- No MCP tool confirms the profile. CLAIM and fact agree: "There is no MCP tool that
  confirms" (mcp/server.py:368).

---

## 2. Posting state as exposed over MCP

### 2.1 Every literal a client can receive or pass

| concept | literals | where |
|---|---|---|
| effective status (`status` field, `status_counts`) | `pending`, `keep`, `skip`, `discarded`, `not_evaluated` | `VERDICTS` / `STATUSES` mcp/read_repository.py:102, 105 |
| stored verdict (`verdict` field, `verdict_counts`) | same five; returned raw, so any other stored string passes through | read_repository.py:102, 1206, 1307 |
| list_jobs `status` parameter | `shown`, `all`, + the five | mcp/server.py:212-214; read_repository.py:108, 1092-1093 |
| list_jobs `closed` parameter | `exclude`, `only`, `all` | mcp/server.py:222; read_repository.py:111 |
| `override_triage.decision` parameter | `keep`, `skip`, `clear` | mcp/server.py:493 |
| `jev.override.decision` | `keep`, `skip` (job_triage_overrides.decision) | read_repository.py:251-252, 258-261 |
| `pipeline_status` (field and filter) | known: `new`, `scored`, `notified`, `applied`, `discarded`, `failed`, `removed`, `expired`; unknown values are returned and flagged | read_repository.py:48-50, 856-861 |
| `screen_outcome` / `screen_summary.outcome` | `not_screened`, `provider_error`, `disqualified`, `no_disqualifier_found`, `unknown` | read_repository.py:97-99, 209-237 |
| `screening_state` / `screen_state` filter | `complete`, `provider_error`, `not_screened` | read_repository.py:997, 1151; schema:78 |
| `triage_summary.status` | `needs_review`, `rule_disqualified`, `screen_disqualified`, `candidate` | read_repository.py:346-362 |
| `triage_summary.provenance`, `screen_summary.origin` | `job_screenings`, `none` | read_repository.py:340, 404 |
| `source_lifecycle.state` | `unknown`, `available`, `closed` | read_repository.py:416-418 |
| `source_lifecycle.last_check_outcome` | `not_checked`, `found`, `confirmed_closed`, `inconclusive` | read_repository.py:419-421 |
| `source_lifecycle.fit_freshness`, `.combined_screen_freshness` | `not_assessed`, `unknown`, `current`, `stale` | W/source_lifecycle.py:59-65 |
| `source_lifecycle.screen_freshness` | those four + `provider_error` | read_repository.py:442-453 |
| `jev.state` (get_job only) | `complete`, `provider_error`, null | read_repository.py:1356; schema:103 |
| `jev.reasons` | up to 8 strings from job_jev_assessments.reasons_json; values not validated here | read_repository.py:264-271 |
| list_sources `health` | `never_fetched`, `disabled`, `fetch_failed`, `empty`, `details_failed`, `bodyless`, `kept_zero`, `teaser`, `ok` | W/db.py:203-232 |
| intake funnel stage names | `filters`, `new`, `evaluated`, `requirements`, `triage`, `closed` | mcp/intake_funnel.py:118-123 |

### 2.2 Derivation logic (quoted)

Effective status - one SQL CASE, mcp/read_repository.py:243:

```
_STATUS_SQL = "CASE WHEN o.decision IN ('keep','skip') THEN o.decision ELSE p.verdict END"
```

with `o` = `job_triage_overrides`, `p` = `job_postings` (joins at
read_repository.py:253-255). Used at: 250 (`_HIDDEN_SQL`), 1009 (overview
`status_counts`), 1182 (list_jobs status filter), 1237 (list_jobs select), 1349 (get_job).

Default hiding - mcp/read_repository.py:250:

```
_HIDDEN_SQL = f"(p.pipeline_status='new' AND ({_STATUS_SQL}) IN ('skip','discarded'))"
```

applied as `NOT _HIDDEN_SQL` when `status == "shown"`, as `(_STATUS_SQL) = ?` for a named
status, and not at all for `all` (read_repository.py:1179-1183). `hidden_count` is a
separate COUNT computed only on the first page of a `shown` listing (1194-1199).

Closed filter - mcp/read_repository.py:111, applied at 1174-1175:

```
_CLOSED_FILTERS = {"exclude": "p.source_state<>'closed'", "only": "p.source_state='closed'", "all": None}
```

Requirements summary - `job_triage_summary(pipeline_status, screening)`
(read_repository.py:337-362):
- unknown `pipeline_status` -> `needs_review` (346-347)
- no job_screenings row -> `needs_review` (348-349)
- screening state not `complete` -> `needs_review` (350-351)
- result disqualified by only deterministic checks (`location`, `internships`,
  `employment_type`, 117) -> `rule_disqualified` (353-355, 326-330)
- result disqualified otherwise -> `screen_disqualified` (356-357)
- result passed AND `pipeline_status` in `{new, scored, notified}` (113) -> `candidate`
  (358-360)
- result passed AND any other pipeline_status (for example `applied`) -> `needs_review`
  with reason "A standalone pass conflicts with the stored lifecycle state." (361)
- anything else -> `needs_review` (362)

Screen outcome - `_screen_outcome_sql()` (read_repository.py:209-237): `not_screened`
(no row), `provider_error` (state), `unknown` (state not complete or invalid JSON),
`disqualified` (`$.disqualified` true and at least one check with `pass:false`),
`no_disqualifier_found` (`$.disqualified` false, a passed check, no failed check), else
`unknown`.

### 2.3 How the five inputs combine

- `job_postings.verdict` + `job_triage_overrides.decision` -> `status` (2.2). Both the
  stored `verdict` and the override (`jev.override`) are also returned, so a client sees
  all three (list_jobs select at read_repository.py:1206, 1237-1239; get_job at
  1348-1357).
- `job_postings.source_state` is NOT folded into `status`. It is a separate default
  filter (`closed="exclude"`) and a separate field (`source_lifecycle.state`).
- `job_postings.pipeline_status` is NOT folded into `status`. It only (a) gates default
  hiding (`pipeline_status='new'` in `_HIDDEN_SQL`), (b) scopes overview counts
  (1010, 1022), (c) feeds `triage_summary` (346, 359), (d) is an exact filter.
- `application_id` is returned raw and filterable (1146, 1207). It does not affect
  `status`. Linking is a web write that sets `pipeline_status='applied'`
  (web/lib/action-helpers.ts:87, web/lib/job-actions.ts:381), which takes the posting out
  of `_HIDDEN_SQL`: an applied posting whose status is `skip` or `discarded` is shown by
  default.
- There is no single combined state value over MCP. A client receives `status`,
  `verdict`, `pipeline_status`, `source_lifecycle.state`, `application_id`,
  `jev.override`, `triage_summary.status` and `screen_summary.outcome` as eight separate
  fields.

### 2.4 Is "effective status" computed here, and is it duplicated?

- Computed here: yes, in SQL (`_STATUS_SQL`, mcp/read_repository.py:243).
- Duplicate: `web/lib/job-actions.ts:132` holds the identical CASE as `STATUS_SQL`. Both
  comments name the other side (read_repository.py:240-242; job-actions.ts:128-131) and
  both are tested against `apps/worker/tests/fixtures/effective-status-cases.json`
  (apps/worker/tests/test_effective_status_parity.py:14;
  web/__tests__/effective-status-parity.int.test.ts:18).
- The web adds a layer the MCP does not have: `STAGE_SQL` = `closed` first, then `other`
  when `pipeline_status<>'new'`, else the effective status (web/lib/job-actions.ts:138-139;
  `JOB_STAGES` web/lib/job-stages.ts:15), and `FOR_YOU_SQL` = stage `keep`
  (job-actions.ts:142). The web list also excludes `pipeline_status='removed'`
  (job-actions.ts:180); the MCP never does.
- Second duplicated rule: `job_triage_summary` is mirrored by
  `web/lib/triage-summary.ts:202` (comment at 198-201), pinned by
  `apps/worker/tests/fixtures/job_triage_contract.json` per that comment.
- NOT using effective status: the intake funnel reads `p.verdict` only, "operator
  overrides not applied" (mcp/intake_funnel.py:18, 88, 96-98).

Consequences visible in the code:
- `list_jobs(status="keep")` has no `pipeline_status` clause (read_repository.py:1181-1183),
  so it returns applied/failed/legacy rows whose verdict is keep; `status_counts.keep` is
  scoped to `pipeline_status='new'` and not closed (1010); the funnel's `open` is stored
  verdict keep and not closed for postings of the window's passes (intake_funnel.py:20,
  97, 125). Three different "keep" populations under similar names.
- `list_ats_records("job_postings")` returns raw `verdict` and `source_state` with no
  override applied and no hiding (read_repository.py:758-790, 1487-1489).

---

## 3. Listing tools: ordering, sort options, filters

No listing tool takes a sort parameter. Every order is fixed in SQL.

| tool | literal order | filters | kind of each key |
|---|---|---|---|
| `list_jobs` | `ORDER BY p.id DESC` (mcp/read_repository.py:1241), under a first-page `MAX(id)` ceiling (1189-1193) | see 1.3 | order key `id` = stored insertion order. `search` (title/company/location/description), `source`, `created_*`, `posted_*`, `application_id` = stored facts. `pipeline_status` = stored lifecycle. `closed` = stored source observation (`source_state`). `screen_state`, `screening_updated_*` = stored process metadata of the screen. `screen_outcome` = derived from job_screenings.result_json, i.e. the output of the requirements screen (deterministic rule or model). `status` = stored verdict (output of the evaluation stages) or the operator override. |
| `list_ats_records` | `ORDER BY "<pk>" DESC` for integer keys, `ASC` for `app_settings.key` (read_repository.py:1475-1478, 1488) | none (entity only) | stored primary key |
| `list_applications` | `ORDER BY a.id DESC` (read_repository.py:1415) | search, status, category, applied_from/to | all stored facts entered by the operator or a client |
| `list_application_history` | `ORDER BY timestamp ASC,id ASC` (read_repository.py:1461) | application_id | stored |
| `list_sources` | sources `ORDER BY w.id` (read_repository.py:878); unresolved groups `ORDER BY reason='empty_description' DESC,count DESC,last_seen_at DESC,feed,reason,host` (889) | none; fixed 30-day window (868-869) | stored |

No listing is ordered by, or filterable on, verdict reasons (`jev.reasons`), triage
answers, or any score. The only model-produced filter keys are `status` and
`screen_outcome` on `list_jobs`.

`posted_at` caveat for the date filters: the stored value falls back to the scrape day
when the board gives none (W/db.py:85-86), and several adapters never supply a date
(section 10).

---

## 4. Scores, tiers, ranks, fit, match, recommended; `score_detail`

No tool accepts a numeric score, rank or fit parameter, and no tool returns a numeric
posting score computed by this layer. Every occurrence of those words or of
`score_detail` in the zone:

| item | location | fact |
|---|---|---|
| `score_detail` raw legacy JSON returned by `get_job` | mcp/read_repository.py:1307, 1310 (column not popped in 717-728) | whatever the retired fit scorer stored is returned verbatim |
| `score_detail_parsed`, `score_detail_parse_status` | mcp/read_repository.py:724-726 | parsed copy in `get_job` / `get_ats_record(job_postings)` |
| `score_detail_chars`, `score_detail_read_tool="get_ats_record"` | mcp/read_repository.py:769-771; omit list at 71 | `list_ats_records(job_postings)` advertises where to read it |
| `score_detail` read in `list_jobs` SQL | mcp/read_repository.py:1212-1220, 1234-1236; popped at 1271 | used only to derive `fit_assessment_available`, `fit_content_revision`, `legacy_screen_evidence_available` |
| `source_lifecycle.fit_freshness` | mcp/read_repository.py:424-431, 473-475 | freshness of the legacy fit assessment; `not_assessed` when score_detail has no `assessment` object |
| `source_lifecycle.combined_screen_freshness` | mcp/read_repository.py:438-441, 477-479 | freshness of the legacy `score_detail.screen` object |
| `legacy_screen_evidence{available, origin:"job_postings.score_detail.screen", read_tool}` | mcp/read_repository.py:1257-1263, 1339-1345 | on every list_jobs item and get_job |
| `has_fit_assessment`, `has_embedded_screen` imports | mcp/read_repository.py:19-20, 427, 439; W/source_lifecycle.py:32-56 | legacy score_detail readers |
| "retained for fit research, not qualified" | mcp/read_repository.py:360 | `triage_summary.reason` text sent for status `candidate` |
| "Standalone screen evidence is distinct from legacy fit evidence" | mcp/server.py:54 | server instructions |
| "separate fit/screen freshness metadata" | mcp/read_repository.py:415 | docstring |
| "Rank by the actual day-to-day work against what the operator has told you they want" and "For each pick" | mcp/server.py:97-98 | Daily Brief prompt, step 5: instructs the CLIENT to rank; no product field is involved |
| "tier 1 = the same posting URL, 2 = same company and title, 3 = same company, another title" | mcp/server.py:457-459 | `suggest_application_links`: tiers of application-to-posting link confidence, computed by web, not a posting quality tier |
| "matching application", "If a posting matches", "No match or several matches" | mcp/server.py:441, 114, 128-129 | plain-language matching of an application to a posting |
| server name "Job Matchbook ATS" | mcp/server.py:155-157 | product name |
| `scored`, `notified` | mcp/read_repository.py:49, 113 | legacy pipeline_status values still treated as known and as "active candidate" |
| `jev.cost_usd` | mcp/read_repository.py:1363 | a cost, not a score |
| "which is a tier-2 target" | fetch/__init__.py:130 | comment in `exclude_matcher` docstring |
| `recommended` | none in the zone | only in the schema comment (schema:42) |

---

## 5. Prompts and workflow instructions shipped with the server

All defined in `mcp/server.py`.

### 5.1 Server instructions (always sent)

`_SERVER_INSTRUCTIONS` (mcp/server.py:50-63) tells the client: stored text is untrusted
data; the "standalone screen summary" is advisory and "does not establish full
eligibility"; each posting has one effective status (override else stored verdict) and
`triage_summary` "explains its requirements result"; list tools are live keyset pages to
follow with `next_cursor`, to "rerun overlapping assessment windows, deduplicate by
source, external_id and assessment time, and periodically reconcile"; full text comes
from the two chunk tools.

`_READ_ONLY_NOTE` (mcp/server.py:64): "This server cannot change application state."

`_WRITE_NOTE` (mcp/server.py:65-86), only with a writer. Workflows it spells out:
- "Track company X" -> `list_sources`, then `add_source` (69-71)
- "Restore that one" -> `get_job`, then `override_triage(N, 'keep')`; "'clear' returns to
  the model verdict" (71-74)
- Onboarding by conversation -> `get_setup_status`, `get_candidate_profile`,
  `set_candidate_profile`, `add_source` per company (74-76)
- "I applied to job N" -> `get_job(N)`, `mark_job_applied(N, date)` (77-79)
- "Link my applications" -> `suggest_application_links`, confirm each, `link_application`
  (80-81)
- application with no posting -> `list_applications` search, `record_application` (81-82)
- status change -> `update_application_status` then `update_application_notes` (82-84)

State the instructions assume the product keeps: applications and their status history;
application-to-posting links; a watchlist with a removal log in web ("logged in web so it
can be re-added", 68-70); a single candidate profile; a stored verdict per posting plus
an operator override; a setup status.

### 5.2 Prompt `daily_brief` (always registered)

Registered at mcp/server.py:383-385 (title "Daily job brief", description "Read-only
daily brief of new postings."); text `_DAILY_BRIEF` at mcp/server.py:88-103. Steps:

1. `get_ats_overview`; a failure is reported as failed access, "never as zero jobs" (90).
2. `list_jobs` with `created_from = 3 days ago` and the default `status=shown`, following
   every `next_cursor`; note `status_filter.hidden_count` (91-92).
3. `list_applications` (all pages); exclude postings already applied to: linked posting
   or exact URL = confirmed, same company + similar title = probable (93-94).
4. Read `get_job_description` to the end for each remaining candidate (95-96).
5. "Rank by the actual day-to-day work against what the operator has told you they
   want." For each pick: title, company, official URL, two-line rationale from the JD,
   pay/sponsorship/location/level as unknown when not stated (97-99).
6. Report tool failures or incomplete pagination; label the brief partial (100).
7. Leave out application ids, private notes, full JDs and the operator's profile text
   (101).
"Do not call write tools in this brief." (103)

What it assumes:
- Product state: postings with `created_at`, the default hiding rule, applications and
  links. It keeps NO brief state: nothing records what a previous brief showed; the
  3-day window is computed by the client each time.
- Client state: "what the operator has told you they want" lives with the client. The
  prompt does not call `get_candidate_profile`.
- `status=shown` is not "keep": it returns every status except still-`new` skip and
  discarded, so pending and not_evaluated postings are in the brief's input
  (mcp/read_repository.py:250, 1179-1180). The default `closed=exclude` also applies but
  is not mentioned in the prompt.

### 5.3 Prompt `log_application(what)` (writer only)

Registered at mcp/server.py:390-393; text at 106-119. Find the posting (`get_job` or
`list_jobs` search), check `list_applications` for the same company AND title, then
`mark_job_applied` or `record_application`, then confirm what was recorded. Assumes the
product enforces duplicate rules and holds application categories.

### 5.4 Prompt `update_from_email(since="the last 7 days")` (writer only)

Registered at mcp/server.py:395-398; text at 122-134. The client uses "your own mail
connector" (125), maps each email to an application via `list_applications`, proposes
`current status -> new status`, waits for the operator, then calls
`update_application_status` and `update_application_notes`. Assumes the product holds no
email; email access is entirely the client's.

### 5.5 Workflow text embedded in tool results

- `get_setup_status.missing` strings name the next tool to call
  (mcp/read_repository.py:961-968).
- `list_jobs.traversal.reconciliation_guidance` (mcp/read_repository.py:1294-1298).

---

## 6. intake_funnel.py

File: `mcp/intake_funnel.py`. Called from `get_ats_overview`
(mcp/read_repository.py:1071) and `get_setup_status` (950). CLAIM in the module
docstring: the web's `lib/intake-funnel.ts` "is the same rule, both pinned by
tests/fixtures/intake-funnel-cases.json" (intake_funnel.py:4-5); the web file does use
the same bucket and stage names (web/lib/intake-funnel.ts:57-58, 97-102).

Top-level result (intake_funnel.py:35-39): `semantics` (text, 14-22), `latest_pass`,
`last_7_days` (`WINDOW_DAYS = 7`, 13). A pass is included only when its
`worker_runs.counts_json` has both a `fetch` and a `feed` object (30-32, 50-51).

Per-window result (intake_funnel.py:124-125): `passes`, `passes_without_intake`, `since`,
`stages[]`, `open`. Each stage is `{stage, input, removed, reasons, output}` (108-113).

Inputs:
- pre-storage figures: `worker_runs.counts_json` `fetch` and `feed.<name>` tallies
  (intake_funnel.py:65-84), written by `W/pipeline.py:72-76` and `W/pipeline.py:429-432`.
- stored postings: `job_postings` rows whose `created_at` equals a pass `started_at`,
  with `verdict`, `source_state`, and the completed `job_screenings.result_json`
  (intake_funnel.py:86-91).

Stages in order (intake_funnel.py:118-123):

| stage | `reasons` keys | derivation |
|---|---|---|
| `filters` | `title` | fetch `dropped_title` + feed `dropped_title` (68, 75) |
| | `age` | fetch `dropped_age` + feed `dropped_age` + feed `dropped_age_board` (69, 76) |
| | `feed_gate` | feed `prefilter_dropped` (77) |
| `new` | `already_stored` | fetch `already_stored` + feed (`already_stored` + `resolved` - `dropped_age_board` - `inserted`) (70, 79-80) |
| | `duplicate` | feed `duplicate` (81) |
| | `unreadable` | fetch `bodyless` + `detail_failed`; feed `no_url` + `not_on_board` + every `unresolved_by_reason` count (71, 82-84) |
| | `closed` | fetch `inactive` (72) |
| | `unaccounted` | `listed - sum(filters) - sum(not_new) - len(rows)` (103) |
| `evaluated` | `pending`, `not_evaluated` | counts of those stored verdicts (120, 115-116) |
| `requirements` | failed check names (or `unknown`) | removed = count of verdict `discarded` (121); reasons = each `screen` check with `pass:false` in the completed job_screenings.result_json (98-100, 128-131); reasons can exceed removed (19-20) |
| `triage` | `skip` | count of verdict `skip` (122) |
| `closed` | `closed` | count of rows with verdict `keep` AND `source_state='closed'` (97, 123) |

`listed` = fetch `listed` + feed `listings` (intake_funnel.py:67, 74). `open` = what is
left after the last stage (125): stored verdict keep and not closed.

Names for scope drops versus cuts on stored postings:
- Scope drops (never stored): stage `filters`, reasons `title` / `age` / `feed_gate`.
  Title include and title exclude are one bucket (`title`); the underlying counters are
  `dropped_title`, `dropped_age`, `dropped_age_board`, `prefilter_dropped`. There is no
  per-source drop bucket.
- Not-stored for other causes: stage `new`, reasons `already_stored`, `duplicate`,
  `unreadable`, `closed`, `unaccounted`.
- Cuts on stored postings: stage `requirements` (verdict `discarded`), stage `triage`
  (verdict `skip`), stage `evaluated` (verdicts `pending` / `not_evaluated`), stage
  `closed` (keep but closed at source).
- The per-stage count key is `removed` (111), which is also a `pipeline_status` literal
  and the return key of `remove_source`.

Naming facts inside this file:
- `closed` means two things: `not_new["closed"]` is the fetch `inactive` tally (72) and
  the last stage `closed` is verdict keep + `source_state='closed'` (97, 123).
- Stage `new` is "listings that were not new" by content (its reasons dict is named
  `not_new`, 64, 119); `new` is also a pipeline_status literal.
- Stage `evaluated` removes the postings that were NOT evaluated (120).
- Tool descriptions call these "what the title filters dropped and which requirement
  discarded what" (mcp/server.py:366-367).

---

## 7. write_client.py

- Base URL: env `ATS_API_URL` or `http://127.0.0.1:3000` (mcp/write_client.py:14, 58).
- Key: env `ATS_API_KEY`, stripped; empty means no client and a read-only server
  (mcp/write_client.py:52-57). Sent on every call as `Authorization: Bearer <key>`
  (30-33). Timeout 10 s (22).
- One method, `call(method, path, body)`: sends `json=body` (31); returns
  `payload["data"]` only on HTTP 200 (42-43); 503 -> "ATS write API is disabled: no key
  is configured on the web side" (44-45); 401/403 -> "rejected this server's key (needs a
  read_write key)" (46-47); otherwise the web's `error` text truncated to 300 chars
  (48-49); transport failure -> "ATS web is unreachable" (34-35).
- CLAIM: "The MCP server never opens a writable database handle: every write goes
  through web" (mcp/write_client.py:3-4). Consistent with the read repository opening
  the DB read-only (mcp/read_repository.py:809-820).

Endpoints called (callers in mcp/server.py; route files exist under
`apps/web/src/app/api/v1/`):

| method + path | body | caller |
|---|---|---|
| `POST /api/v1/applications` | company_name, job_title, date_applied, status, category, application_url, notes, job_id (None dropped) | server.py:429-433 |
| `POST /api/v1/jobs/{id}/applied` | category, date, create_new (only when true) | server.py:448-449 |
| `GET /api/v1/link-suggestions` | query string application_id / job_id | server.py:461-462 |
| `POST /api/v1/applications/{id}/link` | `{job_id}` | server.py:472 |
| `POST /api/v1/applications/{id}/status` | status, date | server.py:486 |
| `POST /api/v1/jobs/{id}/triage` | decision, reason | server.py:503-504 |
| `DELETE /api/v1/jobs/{id}/triage` | none | server.py:502 |
| `PUT /api/v1/candidate-profile` | changed profile fields; `custom_triage_context` object or null; `custom_packs: null` | server.py:552-573 |
| `POST /api/v1/watchlist` | `{url,name}` or `{source,slug,name}`, first with `dry_run: true` | server.py:598-605 |
| `DELETE /api/v1/watchlist/{id}` | none | server.py:611 |
| `PATCH /api/v1/applications/{id}` | `{notes}` | server.py:630 |

The web triage route records actor `mcp` (apps/web/src/app/api/v1/jobs/[id]/triage/route.ts:7).
Web-side key scopes are named `ATS_API_KEY_READ_WRITE` and `ATS_API_KEY_READ` in
docker-compose.yml:48-49 (validation is outside the zone).

---

## 8. Names in the MCP layer that differ from the DB schema

| MCP name | DB / schema name | evidence |
|---|---|---|
| `triage` (tool `override_triage`, funnel stage `triage`, `triage_configured`, "triage skipped") | table `job_jev_assessments` ("JEV keep/skip filter", schema:97-100) and table `job_triage_overrides` (schema:121-133) | mcp/server.py:71, 491; mcp/intake_funnel.py:122; mcp/read_repository.py:971 |
| response key `jev` (holds reasons AND the operator override) | `job_jev_assessments` + `job_triage_overrides` | mcp/read_repository.py:1273-1274, 1355-1357 |
| `triage_summary` | computed from `job_screenings` (the requirements screen), NOT from job_jev_assessments | mcp/read_repository.py:337-339, 1254; mcp/server.py:57 |
| `_standalone_triage_result`, `_triage_checks` | parse `job_screenings.result_json` | mcp/read_repository.py:293, 313 |
| "assessment time", `assessment_time_field` | `job_screenings.updated_at` (the screen), while the schema uses "assessment" for `job_jev_assessments` | mcp/read_repository.py:383-388, 1299; mcp/server.py:204-209 |
| `screen`, `screening`, "standalone screen", "requirements", "hard requirement" | all = table `job_screenings` | mcp/server.py:53-54, 190-196, 217; mcp/intake_funnel.py:121; mcp/read_repository.py:338 |
| `discarded` (verdict), `disqualified` (screen_outcome), `rule_disqualified` / `screen_disqualified` (triage_summary.status) | one event: a completed job_screenings result with `disqualified: true`; also legacy `pipeline_status='discarded'` | mcp/read_repository.py:102, 97-99, 353-357, 49 |
| "Skip contract, part-time and temporary roles" | a hard requirement whose result is verdict `discarded`, not `skip` | mcp/server.py:523-524 |
| "model verdict" | `job_postings.verdict`, called "stored verdict" two tools later | mcp/server.py:73-74 vs 497 |
| `sources` (tools `list_sources`, `add_source`, `remove_source`, param `source_id`) | table `watched_companies` ("watchlist"); web path `/api/v1/watchlist` | mcp/server.py:338-339, 576, 608, 601 |
| `source` (param of `add_source`, filter of `list_jobs`) | `job_postings.source` / `watched_companies.source` = the ATS platform name | mcp/server.py:185-186, 580-581 |
| `source_lifecycle.state`, `closed` filter | `job_postings.source_state` | mcp/read_repository.py:416, 111 |
| "hidden" (`hidden_count`) | no column; = still-new effective skip/discarded | mcp/read_repository.py:248-250, 1278 |
| `status` | five different things: effective status (1237), `applications.status` (1413), `pipeline_status`, `triage_summary.status` (343), `last_fetch_status` (874) | mcp/read_repository.py as cited |
| `candidate` | `triage_summary.status='candidate'` (a posting that passed the screen) vs "candidate profile" (the operator) vs "every unlinked application that has a candidate" (a posting) | mcp/read_repository.py:358-360; mcp/server.py:372-373, 457 |
| `evaluated` (funnel stage) / `not_evaluated` (verdict) / "assessed" (profile docstring) | `job_postings.verdict` leaving `pending` | mcp/intake_funnel.py:120; mcp/server.py:379-380 |
| feed `watchlist` | `feed_unresolved.feed` normally names a feed (`simplify`); value `watchlist` marks a watched board's bodyless posting | mcp/server.py:343-345; W/pipeline.py:187-192 |
| `ReadOnlyATSRepository`, `REQUIRED_TABLES` (7 tables) | the class also reads `job_jev_assessments`, `job_triage_overrides`, `candidate_profile`, `worker_runs`, none of which is in the required set | mcp/read_repository.py:38-46, 254-255, 913; mcp/intake_funnel.py:28-29 |

---

## 9. Fetch and feed vocabulary

| term | meaning in code | defining lines |
|---|---|---|
| source | the adapter key and stored platform name; each adapter module sets `SOURCE = "<name>"`; stored as `job_postings.source` and `watched_companies.source` | fetch/greenhouse.py:12; fetch/__init__.py:12-30; schema:34, 152 |
| adapter | a module in `fetch/` exposing `fetch(slug, company_name, ...)` (list a whole board) and/or `fetch_one(slug, external_id, company_name, ...)` (one posting by id) | fetch/__init__.py:12-15, 169-187, 226-235 |
| board | one company's listing on one source = `(source, slug)`; one watchlist row | fetch/__init__.py:12-13; schema:146 |
| platform | prose only (a known ATS product); no identifier | fetch/icims.py:26; feed/resolve.py:135; schema:155 |
| recipe | a JSON dict stored on the watchlist row for `source` `custom` or `browser`; declarative fetch (url, method, mode, item_path/item, fields, page, detail) | fetch/_recipe.py:1-15; fetch/custom.py:1-10; fetch/browser.py:1-17; fetch/__init__.py:32-34; schema:155 |
| watchlist | table `watched_companies`: boards the worker lists in full each pass | schema:146-172; W/run.py:219 |
| watchlist-capable | a source that can enumerate a board = `config.VALID_SOURCES` (11) | W/config.py:30-36; web/lib/constants.ts:62-66 |
| feed | "a transport, never a `job_postings.source`": a broad listing stream whose apply URLs are resolved back to a board; only `simplify` exists | feed/__init__.py:1-11; W/config.py:45-48; feed/simplify.py:16-19 |
| feed-only | a source with `fetch_one` only, reachable only through the feed | fetch/oracle.py:1-8; fetch/jobvite.py:1-5 |
| slug | the board identifier handed to the adapter; format varies by source | see table below |
| company_slug | `job_postings.company_slug` = the slug of the board the posting was stored from; assigned by the pipeline | W/pipeline.py:159, 559; schema:36 |
| stub | a list-level partial posting shown to the `keep` gate before the detail call | fetch/__init__.py:36-44; fetch/workday.py:61-80 |
| keep (fetch) | a predicate `keep(stub) -> 'drop' | 'discard' | 'hydrate'` | fetch/_detail.py:93-97; fetch/phenom.py:117-124 |

All 13 adapters (`ADAPTERS`, fetch/__init__.py:16-30):

| source | list (`fetch`) | per-id (`fetch_one`) | watchlist-capable | feed-resolvable host | slug format | notes |
|---|---|---|---|---|---|---|
| greenhouse | yes (fetch/greenhouse.py:36) | no | yes | 3 greenhouse hosts (feed/resolve.py:29-33, 58) + embedded `gh_jid` (feed/embedded_gh.py:50) | board token | one call, description included |
| lever | yes (fetch/lever.py:37) | no | yes | jobs.lever.co (feed/resolve.py:53) | company token | one call |
| ashby | yes (fetch/ashby.py:36) | no | yes | jobs.ashbyhq.com (54) | company name | one call |
| workday | yes (fetch/workday.py:142) | yes (119) | yes | *myworkdayjobs.com (feed/resolve.py:107-108, 204-235) | `tenant/dc/site` (fetch/workday.py:44-53) | list + detail per posting; stub gate honours only `drop` |
| pinpoint | yes (fetch/pinpoint.py:46) | no | yes | none in `resolve_url` | subdomain | one call |
| smartrecruiters | yes (fetch/smartrecruiters.py:172) | yes (76), plus `fetch_one_observation` (94) and `has_listings` (152) | yes | jobs.smartrecruiters.com (feed/resolve.py:55) | company identifier | list + detail; reports inactive ids |
| workable | yes (fetch/workable.py:44) | no | yes | apply.workable.com (feed/resolve.py:56) | account | one call |
| icims | yes (fetch/icims.py:91), `has_listings` (81) | no | yes | none | careers subdomain (fetch/icims.py:4-5) | HTML list + detail page per posting |
| phenom | yes (fetch/phenom.py:115) | no | yes | none | `host/domain` (fetch/phenom.py:66-75) | search + detail per position |
| custom | yes (fetch/custom.py:87) | no | yes | none | label; the URL is in the recipe | recipe over plain HTTP |
| browser | yes (fetch/browser.py:100) | no | yes, but skipped unless `enable_browser_sources` (W/run.py:224-232; W/config.py:143) | none | label; the URL is in the recipe | recipe over headless Chromium |
| oracle | no | yes (fetch/oracle.py:67) | NO (feed-only) | *.oraclecloud.com (feed/resolve.py:104-105, 180-201) | `host/site` (fetch/oracle.py:34-37) | |
| jobvite | no | yes (fetch/jobvite.py:71) | NO (feed-only) | jobs.jobvite.com (feed/resolve.py:57) | company token | JSON-LD from the job page |

Derived sets (fetch/__init__.py): `RECIPE_SOURCES` = custom, browser (34);
`STUB_GATE_SOURCES` = phenom, workday, smartrecruiters, icims, custom, browser (44);
`STUB_OBSERVES_SOURCES` = phenom, workday, icims, custom, browser (51);
`REPORTS_INACTIVE_SOURCES` = smartrecruiters (55); `STUB_GATE_NOW_SOURCES` = workday (63);
`DETAIL_SOURCES` = every adapter with `fetch_one` = workday, smartrecruiters, oracle,
jobvite (67); `ABSENCE_CLOSURE_SOURCES` = greenhouse, lever, ashby, pinpoint, workable
(83-84).

Feed modules: `feed/simplify.py` fetches one public GitHub raw JSON file
(feed/simplify.py:16-30); `feed/prefilter.py` is the feed's own gate (24-37);
`feed/resolve.py` maps URL -> `(source, slug, external_id)` (`resolve_url`, 84-110) or
URL -> `(source, slug)` for watchlist adds (`resolve_board`, 134-177) and labels failures
(`classify_reason`, 238-256); `feed/embedded_gh.py` fetches a careers page to recover a
greenhouse token (50-71).

CLAIM vs code: the `feed/resolve.py` module docstring lists BOARD sources as "greenhouse,
lever, ashby" (feed/resolve.py:10-11); the code also resolves `apply.workable.com` to
`workable` (56), a board source.

---

## 10. Title include/exclude and max-age gates

Definitions (in the zone):
- `filter_postings(postings, title_filter)` - positive list, case-insensitive SUBSTRING
  on `job_title`; empty list keeps everything (fetch/__init__.py:87-103).
- `exclude_matcher(title_exclude)` - WHOLE-WORD regex with lookarounds
  (fetch/__init__.py:119-146).
- `_too_old(posted_at, now, max_age_days)` - true only for a parseable date strictly
  older than `max_age_days`; null, empty, unparseable or `max_age_days<=0` is never too
  old (fetch/__init__.py:106-116).
- `prefilter_postings(postings, *, title_filter, title_exclude, max_age_days, now)` -
  composes the three (fetch/__init__.py:149-166).

Application sites (outside the zone, `W/pipeline.py`):
- `run_fetch._coarse` runs title then age and counts each (W/pipeline.py:78-86). It runs
  twice per board: inside the stub gate `_keep` before a detail call (88-95), and over
  everything the adapter returned (157).
- `run_feed` runs title, then age on the feed's own date, per listing before resolving
  (W/pipeline.py:475-482), and age again on the board's date before the upsert (565-566).
- The feed's separate gate `feed.prefilter.prefilter` (active / category / explicit
  no-sponsorship) runs first (W/pipeline.py:462-464; feed/prefilter.py:24-37).

What happens to a dropped posting:
- It is not stored: only `kept` reaches `db.upsert_postings` (W/pipeline.py:157,
  197-200); a stub-gate `drop` skips the detail call and returns nothing
  (fetch/_detail.py:110-111; fetch/workday.py:170-171; fetch/smartrecruiters.py:191-192;
  fetch/phenom.py:183-184).
- A drop is not written to `feed_unresolved` (comment at W/pipeline.py:473-474).
- An already-stored posting is never re-filtered: the gates run only at fetch, and the
  upsert is `ON CONFLICT DO NOTHING` (W/db.py:52).
- Its id still counts as "observed on the board" for existing rows
  (W/pipeline.py:150-152).

Where drops are counted, and their names:
- `worker_runs.counts_json.fetch.dropped_title`, `.dropped_age` (W/pipeline.py:72-76,
  84-85).
- `worker_runs.counts_json.feed.<name>.dropped_title`, `.dropped_age`,
  `.dropped_age_board`, `.prefilter_dropped` (W/pipeline.py:429-432, 464, 478, 481, 566).
- MCP funnel: stage `filters`, reasons `title` / `age` / `feed_gate` (section 6).
- Per board: no drop count; only `last_fetched` (listed) versus `last_kept`, and health
  `kept_zero` ("the filters kept none") (mcp/server.py:347-354; W/db.py:206-208).
- Title include and title exclude share one counter; there is no separate count.
- Vocabulary: the stub-gate verdict is `drop`; the counters say `dropped_*`; the MCP
  tool text says "Drop a posting whose title has one of these words" and "Drop postings
  older than this at fetch" (mcp/server.py:512-514); the funnel says `filters`.

Adapters that never supply `posted_at`, so the max-age gate cannot fire on their
postings: smartrecruiters (fetch/smartrecruiters.py:67, 169), pinpoint
(fetch/pinpoint.py:40), workable (fetch/workable.py:39), icims (fetch/icims.py:56),
oracle (fetch/oracle.py:63). Workday's stub date exists only when the prose matches
"N days ago" (fetch/workday.py:31-41, 70-73). The stored `posted_at` of a dateless
posting becomes the scrape day (W/db.py:85-86).

---

## 11. Closure detection

What the zone contributes: three membership sets and four adapter behaviours. The state
writes themselves are in `W/db.py` and `W/pipeline.py`.

`source_state='closed'` is reached three ways:

1. Absence from the board list - only for `ABSENCE_CLOSURE_SOURCES` = greenhouse, lever,
   ashby, pinpoint, workable (fetch/__init__.py:69-84). `run_fetch` passes
   `count_absence` (W/pipeline.py:150-152); `db.record_board_listing` increments
   `source_absent_count` for stored rows of that board missing from a non-empty list and
   closes at `ABSENT_LISTS_TO_CLOSE = 3` (W/db.py:127, 150-157).
2. A 404/410 on a per-id re-check - only for `DETAIL_SOURCES` = workday,
   smartrecruiters, oracle, jobvite (fetch/__init__.py:67). `run_expire` re-fetches up to
   50 rows per pass (W/pipeline.py:581, 592-642); only `_gone` (404/410) closes
   (584-589, 622-624) via `db.mark_source_closed` (W/db.py:806-812), which also sets
   `source_last_check_outcome='confirmed_closed'`. Zone support:
   - workday: `recheck_id` turns the stored `job_url` into the `/job/...` path, because
     the stored `external_id` is a GUID `fetch_one` rejects (fetch/workday.py:100-116,
     129-133; fetch/__init__.py:238-244).
   - jobvite: a redirect to `?error=404` is raised as an HTTP 404 so the row closes
     (fetch/jobvite.py:79-84).
   - smartrecruiters: `fetch_one` returns None for `active: false`
     (fetch/smartrecruiters.py:89-90); `run_expire` records None as inconclusive, not
     closed (W/pipeline.py:629-633).
3. The manual refresh mode - `--refresh-unscored --refresh-source smartrecruiters` only
   (W/run.py:161-182). `smartrecruiters.fetch_one_observation` returns
   `state: "closed"` for `active: false` (fetch/smartrecruiters.py:129-133) and
   `db.save_source_observation` writes closed (W/db.py:740-742).

Board types with no automated closure path at all: phenom, icims, custom, browser. They
are excluded from absence closure, each for a stated reason (fetch/__init__.py:72-80),
and have no `fetch_one`, so `run_expire` never selects them (W/db.py:611-625).

`REPORTS_INACTIVE_SOURCES` (smartrecruiters) only feeds a tally: the listed ids whose
detail says inactive are counted as `inactive` (W/pipeline.py:115-117, 149) and are not
closed by that pass.

`pipeline_status` `expired` / `removed`:
- Nothing in the zone writes either. The zone only lists them as known values
  (mcp/read_repository.py:48-50) and mentions `expired` in a comment (249).
- By grep, no writer exists in `apps/worker/ats_worker`, `apps/web/src/lib`,
  `apps/web/src/app`, `tools/` or the Makefile: the only `pipeline_status` writes found
  are `applied`
  (web/lib/job-actions.ts:381; web/lib/action-helpers.ts:87), `new`
  (web/lib/application-actions.ts:213; W/db.py:50) and the migration's reset to `new`
  (W/migrate_evaluate_once.py:161).
- CLAIM in the schema: "'expired' = the board 404/410'd the listing; terminal"
  (schema:43). Code: the stage named `run_expire` writes `source_state='closed'` and
  leaves `pipeline_status` alone (W/pipeline.py:595-596, 623).

---

## 12. Login, CAPTCHA, proxies, rate limits: facts

- Proxies / IP rotation: none. No `proxy` or `proxies` string in `fetch/`, `feed/`,
  `mcp/` or the requirements files (grep).
- CAPTCHA solving: none. No `captcha` string in the zone (grep).
- Login / credentials / stored sessions: none in the adapters. No `login` or `sign in`
  string in the zone (grep). A `custom` recipe may carry arbitrary request `headers`
  (fetch/custom.py:97) and a detail block its own `headers` (fetch/custom.py:150-151);
  the MCP redacts every recipe header value (mcp/read_repository.py:598-611).
- Headless browser: the `browser` source launches Playwright Chromium headless with
  `--disable-blink-features=AutomationControlled`, a fixed `user_agent`, and a 1920x1080
  viewport (fetch/browser.py:124-128). Comment: "A realistic UA + headed-looking context
  + the automation-flag off lets Cloudflare's 'Just a moment' JS interstitial
  auto-clear" (fetch/browser.py:35-38).
- Stealth plugin: `playwright-stealth` is applied to the Playwright context when
  installed (`Stealth().use_sync(sync_playwright())`, fetch/browser.py:77-97); optional
  dependency `playwright-stealth>=2.0.3` (apps/worker/requirements-browser.txt:19).
  Comments state it "clears the Cloudflare wall on Citadel's detail pages"
  (requirements-browser.txt:13-14; fetch/browser.py:81-83).
- Challenge handling: `render` waits up to 15 s for the expected selector, described as
  waiting for a Cloudflare JS challenge to auto-clear (fetch/browser.py:143-152).
  Comment: "The clearance cookie persists, so later same-domain renders (pages, details)
  don't re-challenge" (146-147). The context is created per `fetch` call and closed at
  the end (124-128, 202); nothing is written to disk.
- Default gating: browser rows are skipped unless `enable_browser_sources` is true
  (W/config.py:143; W/run.py:224-232).
- User-Agent: `BROWSER_UA` is a fixed Chrome 137 Linux string (W/util.py:36-37), used by
  the browser context (fetch/browser.py:39, 128) and as the default header of every
  `custom` recipe request (fetch/custom.py:95-98). Comment: the version "is DELIBERATELY
  not bumped" because "this exact string is part of the configuration measured to clear
  Citadel's wall" (W/util.py:30-35). The other 11 adapters send no User-Agent override
  (workday sends only `Content-Type`, fetch/workday.py:26).
- Pacing and backoff:
  - workday: every request goes through `HostPacer` - 0.5 s minimum spacing per host, up
    to 3 retries on 429 honouring `Retry-After` (else 2/4/8 s), then a 120 s (max 900 s)
    local cooldown during which requests are answered with the cached 429 and not sent
    (fetch/_pacing.py:28-35, 53-90; fetch/workday.py:29, 137, 158, 173).
  - phenom: the search page is retried up to 3 times with 2/4/8 s backoff (cap 30 s) on
    429 AND on 403 (fetch/phenom.py:34-48, 134-151). Comment: the 403 is "a WAF tripping
    on the pass's cumulative request volume ... a throttle wearing a different status
    code" (35-44). After the retries a later page returns what was collected and prints
    that the board is truncated (153-168); a throttle on the first page raises (169-172).
  - no other adapter retries or paces.
- Detail circuit breaker: 3 consecutive detail calls that add no description stop
  hydration for the board (fetch/_detail.py:31-33, 116-117, 129-136).
- SSRF guards: `is_safe_public_url` and `get_redirect_safe` (W/util.py:100-162) are
  applied to recipe URLs, detail URLs, pagination URLs and redirects
  (fetch/custom.py:62-71, 90-91; fetch/_detail.py:44-48, 119-121; fetch/browser.py:42-54,
  108-109, 131-142, 162-168; fetch/phenom.py:73-74; fetch/workday.py:51-52;
  feed/embedded_gh.py:60-66).
- iCIMS: the list and detail pages are requested in their `?in_iframe=1` form
  (fetch/icims.py:8, 61-66, 85, 106).
- Feed: `simplify` reads one public data file on raw.githubusercontent.com
  (feed/simplify.py:16-19). CLAIM: "a public GitHub data file, NOT a scraped job board"
  (feed/simplify.py:3-4).
- LinkedIn / Indeed: no mention anywhere in `fetch/`, `feed/`, `mcp/` or the
  requirements files (grep). Outside the zone the names appear only as invalid-input
  examples in tests (apps/worker/tests/test_feed_config.py:41;
  web/__tests__/watchlist.test.ts:55; web/__tests__/watchlist.int.test.ts:54) and in docs
  (docs/SPEC.md:166, 2687; docs/PRINCIPLES.md:110; docs/ROADMAP.md:70).

---

## 13. Identity, dedup, hydration, content hash

Identity and dedup key:
- `(source, external_id)`: `@@unique([source, external_id])` (schema:66); insert is
  `ON CONFLICT(source, external_id) DO NOTHING` (W/db.py:43-52). An existing row is never
  updated by a re-fetch except its seen-state (W/db.py:100-108).
- `external_id` per adapter: greenhouse job id (fetch/greenhouse.py:24); lever id
  (fetch/lever.py:25); ashby id (fetch/ashby.py:24); workday detail GUID, falling back to
  `jobReqId` (fetch/workday.py:88-90); pinpoint id (fetch/pinpoint.py:34);
  smartrecruiters posting id (fetch/smartrecruiters.py:58); workable shortcode
  (fetch/workable.py:28-33); icims numeric id parsed from the href (fetch/icims.py:22,
  42-50); phenom position id (fetch/phenom.py:104); custom and browser = the recipe's
  `external_id` field (fetch/_recipe.py:107, 174); oracle = the requisition id from the
  URL, not the payload's (fetch/oracle.py:44-46, 56); jobvite = the id from the URL
  (fetch/jobvite.py:61).
- Within one fetch: custom, browser and icims drop empty or repeated ids
  (fetch/custom.py:116-118; fetch/browser.py:70-72, 169-175; fetch/icims.py:112-116);
  workable and pinpoint skip rows with no id or no URL (fetch/workable.py:29-30;
  fetch/pinpoint.py:26-27); `paged_details` skips an empty id (fetch/_paged.py:35).
- Feed versus watchlist: a feed posting carries the underlying board's
  `(source, external_id)` so it collides with the watchlist row (feed/__init__.py:3-5).
  Workday is the exception in id space: the feed surfaces the `/job/...` path while the
  stored id is the GUID, so the pre-fetch prune never matches and the upsert dedups
  after one detail call (feed/resolve.py:204-215; W/pipeline.py:516-521).
- No cross-source dedup: the same job reached through two different sources is two rows.
  Nothing in the zone compares title/company across sources.

Description hydration (detail step):
- In the list response (no detail call): greenhouse `?content=true`
  (fetch/greenhouse.py:39), lever (fetch/lever.py:21), ashby (fetch/ashby.py:20),
  pinpoint (fetch/pinpoint.py:30), workable `?details=true` (fetch/workable.py:47).
- One detail call per posting, inside the adapter: workday (fetch/workday.py:167-178),
  smartrecruiters (fetch/smartrecruiters.py:187-203), phenom (fetch/phenom.py:176-195),
  all through `paged_details` (fetch/_paged.py:15-40).
- Shared stage `_detail.hydrate` (fetch/_detail.py:84-137): icims with a fixed spec
  (fetch/icims.py:30, 120-123), custom when the recipe has `detail.fields`
  (fetch/custom.py:131-152), browser when the recipe has `detail.url_field`
  (fetch/browser.py:191-201).
- Feed: per-id `fetch_one` for detail sources, or the whole board filtered to the
  surfaced ids (W/pipeline.py:343-359).
- A posting that comes back with no description is not stored; it is logged to
  `feed_unresolved` with reason `empty_description` (W/pipeline.py:164-194, 250-254).

Content hash and revision - NOT computed in the zone:
- `assessment_input_hash` = SHA-256 over JSON `[company_name, job_title, location,
  description]`, or None when company, title or description is blank
  (W/source_lifecycle.py:16-29).
- Set at insert with revision 1 (W/db.py:88-89). Changed only by
  `db.save_source_observation` (W/db.py:751-771), which only the smartrecruiters refresh
  mode calls (W/pipeline.py:673-680; W/run.py:164-181).
- The MCP exposes `source_lifecycle.content_revision` (mcp/read_repository.py:422, 472)
  and strips the hash from `list_jobs` / `get_job` (481-492), but
  `list_ats_records("job_postings")` returns `source_content_hash` and
  `source_content_revision` raw (758-790).

---

## 14. Dead code and legacy remnants in the zone

Legacy of the retired fit scorer / notify (still shipped in MCP output):
- raw `score_detail`, `score_detail_parsed`, `score_detail_parse_status`,
  `score_detail_chars`, `score_detail_read_tool` (mcp/read_repository.py:724-726,
  769-771).
- `source_lifecycle.fit_freshness`, `.combined_screen_freshness`
  (mcp/read_repository.py:473-479) and `legacy_screen_evidence` (1257-1263, 1339-1345).
- `PIPELINE_STATUSES` still lists `scored`, `notified`, `discarded`, `failed`, `removed`,
  `expired` as known (mcp/read_repository.py:48-50); `_ACTIVE_CANDIDATE_STATUSES` treats
  `scored` and `notified` as live (113). No writer of any of those six was found (11).
- "retained for fit research, not qualified" (mcp/read_repository.py:360) and "legacy fit
  evidence" (mcp/server.py:54).
- `job_triage_summary` returns `needs_review` "A standalone pass conflicts with the
  stored lifecycle state" for a passed screen on any pipeline_status outside
  new/scored/notified, which now includes every applied posting
  (mcp/read_repository.py:358-361).

Stale claims:
- `mcp/server.py:1` module docstring says "read-only view".
- `mcp/server.py:362-364` "postings already discarded are not counted" (see 1.3).
- `mcp/server.py:174-177` "Triage counts partition all job_postings" (see 1.3).
- `mcp/server.py:175-176` funnel "open and eligible" (no such field).
- `feed/resolve.py:10-11` board-source list omits workable.

Legacy names:
- `workday_deferred`: the unresolved reason for any `myworkdayjobs.com` URL that did not
  resolve; workday URLs with a `job` segment are resolved now (feed/resolve.py:204-235,
  250-251; schema:190).
- "unscored" refresh: `fetch_one_observation` is described as "for the lifecycle pilot"
  (fetch/smartrecruiters.py:94-103) and is reachable only through
  `--refresh-unscored --refresh-source smartrecruiters` (W/run.py:164-181).
- `fetch/__init__.py:41` cites "the 2026-07-21 stub-gate design".

Unused or narrowly used code:
- `_page(..., descending=...)`: the `descending` parameter is never read in the function
  body (mcp/read_repository.py:695-706); callers pass it at 1275, 1422, 1463, 1491-1492.
- `filter_postings` is exported in `__all__` (fetch/__init__.py:250) but its only
  non-test caller is `prefilter_postings` (156); the pipeline imports only
  `prefilter_postings` (W/pipeline.py:33-35).
- `resolve_board`, `FIXED_HOSTS`, `SUBDOMAIN_HOSTS` (feed/resolve.py:122-123, 134) have
  no caller in `apps/worker/ats_worker`; their only Python caller is
  `.claude/skills/onboard-board/scripts/probe.py:37`. The web keeps its own TypeScript
  copy (comment at feed/resolve.py:115-116).
- `feed/__init__.py:14-16` does not import or export `embedded_gh`, which `W/run.py:31`
  imports directly.

No reference to notify, Telegram or scoring exists in `fetch/` or `feed/` (grep); the
only hit for those word stems is the "tier-2 target" comment (fetch/__init__.py:130).

Dependencies (requirements files):
- apps/worker/requirements.txt:1-12: requests, beautifulsoup4, apscheduler, PyYAML,
  jsonschema, pycountry==26.2.16, geonamescache==3.0.1.
- apps/worker/requirements-mcp.txt:2: mcp==2.3.0 only. The MCP server also imports
  `requests` at import time (mcp/write_client.py:12 via mcp/server.py:27), so the MCP
  extra alone is not sufficient to start it.
- apps/worker/requirements-browser.txt:8, 19: playwright>=1.40, playwright-stealth>=2.0.3.
- apps/worker/requirements-dev.txt:8-20: requests, beautifulsoup4, PyYAML, jsonschema,
  pycountry, geonamescache, pytest, pytest-cov.

---

## Could not determine

- Whether any stored row actually carries `score_detail`, or a `pipeline_status` of
  `scored`, `notified`, `failed`, `discarded`, `removed` or `expired`. The database was
  not opened.
- A writer for `pipeline_status` `expired` / `removed`. None was found by grep in the
  locations listed in section 11; other locations were not searched exhaustively.
- The response shape of the web endpoints (for example what `suggest_application_links`
  returns and how its tiers are computed). The MCP passes web `data` through unchanged.
- How the web validates the Bearer key and what a read-scope key may do.
- The vocabulary of `jev.reasons` (defined outside the zone).
- Runtime behaviour of the browser/stealth path. Nothing was executed.

---

## Concept table

Flags: SNDM = SAME-NAME-DIFFERENT-MEANING, DNSM = DIFFERENT-NAME-SAME-MEANING, DEAD,
LEGACY.

| name | kind | defined at | written by | read by | values | flags |
|---|---|---|---|---|---|---|
| effective status (`status`) | computed field | mcp/read_repository.py:243 | nobody (derived) | list_jobs, get_job, overview; web/lib/job-actions.ts:132 | pending, keep, skip, discarded, not_evaluated | DNSM (web "stage" for the same five when new and open) |
| `verdict` | column job_postings.verdict | schema:44 | worker (W/db.py:98, 427-430, 454) | MCP raw field; funnel | same five | SNDM (also job_jev_assessments.verdict; also the stub gate's return value) |
| override decision | column job_triage_overrides.decision | schema:127 | web via `override_triage` (mcp/server.py:490-504) | `_STATUS_SQL` | keep, skip (+ `clear` as a tool argument) | DNSM (returned under key `jev.override`) |
| `status` filter | list_jobs parameter | mcp/server.py:212-221 | client | mcp/read_repository.py:1179-1183 | shown, all, + five | SNDM (`status` also = application status, pipeline_status, triage_summary.status, last_fetch_status) |
| hidden | computed predicate | mcp/read_repository.py:250 | - | list_jobs `hidden_count` | boolean | DNSM (web: stages skip / discarded) |
| `pipeline_status` | column | schema:43 | worker insert `new` (W/db.py:50); web `applied` / `new` | MCP raw field, filters, hiding, triage_summary | new, applied live; scored, notified, discarded, failed, removed, expired known but unwritten | LEGACY (six values) |
| `source_state` / `source_lifecycle.state` / `closed` filter | column + summary | schema:55; mcp/read_repository.py:111, 416 | W/db.py:104, 146, 156, 740, 811 | list_jobs default filter, funnel | unknown, available, closed | DNSM (closed, expired, inactive, gone, confirmed_closed all describe a posting no longer live) |
| `closed` (funnel) | funnel reason and stage | mcp/intake_funnel.py:72, 123 | - | overview, setup status | counts | SNDM (fetch `inactive` tally vs keep + source closed) |
| `expired` | pipeline_status literal; stage name `run_expire` | schema:43; W/pipeline.py:592 | no writer found | mcp/read_repository.py:49 | - | LEGACY, DNSM with closed |
| `removed` | pipeline_status literal; funnel count key; remove_source return key | mcp/read_repository.py:49; mcp/intake_funnel.py:111; mcp/server.py:611 | no writer of the status found | web list excludes it (web/lib/job-actions.ts:180); MCP does not | - | SNDM, LEGACY |
| `triage` | MCP word | mcp/server.py:491; mcp/intake_funnel.py:122 | - | client | - | DNSM (= JEV = job_jev_assessments) |
| `jev` | response key | mcp/read_repository.py:1273, 1355 | worker (job_jev_assessments), web (overrides) | client | reasons, override, state, model, cost_usd | DNSM with triage |
| `triage_summary` | computed field | mcp/read_repository.py:337-362 | - | list_jobs, get_job; web/lib/triage-summary.ts:202 | needs_review, rule_disqualified, screen_disqualified, candidate | SNDM (summarises the screen, not triage) |
| screen / screening / requirements / hard requirements | one stage, table job_screenings | schema:75-95 | worker | MCP | state complete, provider_error | DNSM |
| `screen_outcome` | computed field and filter | mcp/read_repository.py:97-99, 209-237 | - | list_jobs, overview | not_screened, provider_error, disqualified, no_disqualifier_found, unknown | DNSM (disqualified = verdict discarded) |
| assessment time | MCP wording | mcp/read_repository.py:1299 | - | client | job_screenings.updated_at | SNDM (schema "assessment" = job_jev_assessments) |
| discarded / disqualified / discard | verdict, screen result, stub-gate verdict | mcp/read_repository.py:102, 229; fetch/_detail.py:112 | worker | MCP, funnel | - | DNSM |
| skip | verdict; "Skip contract..." tool text | mcp/read_repository.py:102; mcp/server.py:523-524 | worker / operator | MCP | - | SNDM (tool text uses skip for a hard-requirement discard) |
| keep | verdict; override decision; fetch `keep` predicate; `last_kept`; `keep_categories` | mcp/read_repository.py:102; fetch/_detail.py:93; schema:165; feed/prefilter.py:24 | various | various | verdict keep; predicate returns drop, discard, hydrate | SNDM |
| drop / dropped | stub-gate verdict; counters `dropped_title`, `dropped_age`, `dropped_age_board`, `prefilter_dropped` | fetch/_detail.py:110; W/pipeline.py:72-76, 429-432 | pipeline | funnel stage `filters` | counts | DNSM (funnel: title, age, feed_gate; health: kept_zero) |
| filters (funnel stage) | stage | mcp/intake_funnel.py:118 | - | client | title, age, feed_gate | DNSM with "search scope" (mcp/server.py:373-374) and "title_include / title_exclude / max_age_days" |
| new (funnel stage) | stage | mcp/intake_funnel.py:119 | - | client | already_stored, duplicate, unreadable, closed, unaccounted | SNDM (pipeline_status new) |
| evaluated (funnel stage) | stage | mcp/intake_funnel.py:120 | - | client | pending, not_evaluated | SNDM (removes the not-evaluated) |
| open | funnel figure | mcp/intake_funnel.py:20, 125 | - | client | count | DNSM (status_counts.keep, list_jobs status=keep, web "Postings for you") |
| source | adapter key; MCP "sources" = watchlist rows; `source_state` | fetch/__init__.py:16-30; mcp/server.py:338, 576; schema:55 | - | - | 13 adapter names | SNDM |
| watchlist | table watched_companies; also a value of feed_unresolved.feed | schema:150; W/pipeline.py:188 | web (rows), worker (health columns) | worker, MCP list_sources | - | SNDM, DNSM with MCP "sources" |
| board | (source, slug) | fetch/__init__.py:12-13 | - | - | - | DNSM with "company" in watched_companies and "source" in MCP |
| adapter | fetch module | fetch/__init__.py:16-30 | - | W/run.py:30 | 13 | - |
| recipe | JSON on a watchlist row | fetch/_recipe.py:1-15; schema:155 | web / onboard-board skill | custom, browser executors; MCP redacted | - | - |
| feed | listing stream | feed/__init__.py:1-11; W/config.py:48 | - | W/pipeline.py:383 | simplify | SNDM (feed_unresolved.feed may be `watchlist`) |
| feed gate / prefilter | feed-only metadata gate; also `prefilter_postings` (title/age) | feed/prefilter.py:24; fetch/__init__.py:149 | - | pipeline | - | SNDM (two different "prefilter" functions) |
| company_slug | column | schema:36 | W/pipeline.py:159, 559 | list_sources postings_30d, absence closure | board slug | DNSM with slug |
| slug | board identifier | per adapter (section 9) | - | adapters | format differs per source | SNDM (packed `a/b/c` for workday, `host/domain` for phenom, `host/site` for oracle, label for recipes) |
| external_id | column | schema:35 | adapters | dedup | per adapter (section 13) | SNDM (workday: stored GUID vs feed/recheck `/job/...` path) |
| candidate | triage_summary status; candidate profile; link candidate | mcp/read_repository.py:358-360; mcp/server.py:372, 457 | - | client | - | SNDM |
| tier | link-suggestion tiers 1-3; "tier-2 target" comment | mcp/server.py:457-459; fetch/__init__.py:130 | web | client | 1, 2, 3 | SNDM |
| rank | Daily Brief instruction | mcp/server.py:97 | - | client | - | - |
| fit / score_detail | legacy JSON and derived freshness | schema:42; mcp/read_repository.py:724-726, 473-479 | nobody now | MCP get_job | - | LEGACY |
| `legacy_screen_evidence`, `combined_screen_freshness` | computed fields | mcp/read_repository.py:1257-1263, 477-479 | - | client | - | LEGACY |
| scored, notified | pipeline_status literals | mcp/read_repository.py:49, 113 | no writer found | triage_summary, W/db.py:621 | - | LEGACY |
| `workday_deferred` | unresolved reason | feed/resolve.py:250-251 | W/pipeline.py:498 | list_sources groups | - | LEGACY |
| `fetch_one_observation` / unscored refresh | per-id observation | fetch/smartrecruiters.py:94 | - | W/run.py:178 | state unknown, available, closed | LEGACY (pilot, one source) |
| `descending` parameter of `_page` | function parameter | mcp/read_repository.py:696 | callers | nobody | - | DEAD |
| `eligible_screen_backlog` | overview figure | mcp/read_repository.py:1017-1023 | - | client | fresh, retry_eligible, total | SNDM (not the worker's eligibility, W/db.py:404-424) |
| health | list_sources field | W/db.py:203-232 | - | MCP | never_fetched, disabled, fetch_failed, empty, details_failed, bodyless, kept_zero, teaser, ok | - |
| content hash / revision | columns | schema:62-63; W/source_lifecycle.py:22-29 | W/db.py:88-89, 751-771 | MCP `content_revision`; raw via list_ats_records | sha256 hex; integer | - |
