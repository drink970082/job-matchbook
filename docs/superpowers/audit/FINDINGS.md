# Codebase audit (Session B): findings

A temporary working file, not bound by the "current state only" rule. Conclusions merge
into the regular documents in stage 4. Decisions go to `DECISIONS.md` (created when the
first decision is made).

## Status

- **Stage 1 (inventory): complete.** The operator directed the audit on to stage 2 on
  2026-11-30 and gave no correction to the concept map.
- **Stage 2 (comparison): the document review is complete (section 6). Round 1 of the
  questions is answered: all five as recommended, recorded as DEC-1 to DEC-5 in
  `DECISIONS.md`.** Round 2: Q7-Q10 answered as recommended (DEC-6 to DEC-9). Q6: the
  operator rejected the first recommendation and chose option A of the revised proposal
  (DEC-10: one word per concept in code too; `screen` becomes `requirements`).
- **Stage 3 (classification): section 8, 70 findings.** Two need a check (F59, F70).
- **Stage 4 (drafts and issue list): delivered in `DRAFTS.md` and `ISSUES.md`.** Nothing in
  them is applied; the audit changed no code and no existing document. Open for the
  operator: the proposals P1-P9 for the document system, the merge-authority rule (P7), a
  phase 0 and the reversed dependency of #258 (`ISSUES.md` "Order"), and the size of the
  plan (about 34 working days against ROADMAP's 12).
- **Baseline:** `origin/main` at `fa6db1d`. PR #299 merged 2026-11-30, so the positioning
  revision and the roadmap's "The next release" are read from `main`.
- **Criteria:** `docs/superpowers/specs/2026-11-20-elimination-filter-positioning.md`
  (N1-N13, X1-X7), then `docs/ROADMAP.md` "The next release". `docs/superpowers/audit/INTENT.md`
  does not exist.
- **Evidence base:** `raw/` holds one inventory per zone, each built from a full read with
  line numbers checked against the file. This file is the synthesis.

| Zone | File | Covers |
|---|---|---|
| Worker core | `raw/worker-core.md` | `run.py`, `pipeline.py`, `db.py`, `jev.py`, `profile.py`, `config.py`, `screening/`, migrations, flags and env |
| Worker offline | `raw/worker-offline.md` | `preselection/`, `ranking/`, `apps/worker/tools/`, root `tools/` |
| Fetch, feed, MCP | `raw/worker-fetch-mcp.md` | `mcp/`, `fetch/`, `feed/` |
| Web | `raw/web.md` | `prisma/`, `src/lib`, `src/app`, `src/components`, one-shot scripts |
| SPEC and SCORING | `raw/docs-spec-scoring.md` | What the two large documents say, by term |
| Small documents | `raw/docs-small.md` | README, ARCHITECTURE, PRINCIPLES, PROGRESS, ROADMAP, BACKLOG, REJECTED, DEVELOPMENT, EVALUATION, SETUP, DAILY_BRIEF, design specs, skills |
| Live DB | `raw/live-db.md` | Counts from the deployed database, 2026-11-30 |

**What the synthesizing session re-read itself:** `apps/web/src/lib/job-actions.ts:14-24,
128-146, 174-184, 226-232`; `job-stages.ts`; `apps/worker/ats_worker/pipeline.py:150-232,
726-770, 805-826, 896-906`; `db.py:396-460, 514-524, 596-604, 616-632`; `run.py:196-355`;
`mcp/read_repository.py:49, 71, 111, 243, 250`; `mcp/server.py:88-103, 383-398`; `jev.py:30`;
a repo-wide grep for writers of `removed` and `expired`; `schema.prisma` in full; every small
document; the live DB queries. Everything else is as reported by a zone scan.

Paths below are relative to `apps/worker/ats_worker/` for Python and `apps/web/src/` for
TypeScript unless they start with `apps/` or `docs/`. `schema` is `apps/web/prisma/schema.prisma`.

---

## 1. Concept map

### 1.1 Posting state

A posting's state is spread over five stored fields. Three readers each derive their own
vocabulary from them. No reader produces the direction's four states.

| Concept | Defined | Written by | Read by | Values |
|---|---|---|---|---|
| `job_postings.verdict` | `schema:44` | Default `pending`. Worker only: insert with a fetch-time requirements miss -> `discarded` (`db.py:98`); screen complete and disqualified -> `discarded`, or complete and no triage this pass -> `keep` (`db.py:519-522`); triage complete -> `keep`/`skip` (`db.py:602-603`); pending and outside the window -> `not_evaluated` (`db.py:448-459`). `_settle` only moves a row out of `pending` (`db.py:427-430`). | Worker queues (`_PENDING`, `db.py:404`); web `STATUS_SQL`; MCP `_STATUS_SQL`; both intake funnels | `pending`, `keep`, `skip`, `discarded`, `not_evaluated` |
| `job_triage_overrides.decision` | `schema:124-133` | Web `setTriageOverride` / `clearTriageOverride` (`lib/job-actions.ts:402-453`), reached from the "Not interested" button, `/api/v1/jobs/[id]/triage`, and MCP `override_triage`. The web UI only ever sends `skip`; `keep` comes from MCP. | Web and MCP status SQL. The worker never reads it. | `keep`, `skip` |
| Effective status | `lib/job-actions.ts:132` = `mcp/read_repository.py:243` (identical `CASE`, pinned by `apps/worker/tests/fixtures/effective-status-cases.json`) | Derived | Web stage rule; MCP `status` field and filter | Override decision if one exists, else `verdict` |
| `job_postings.source_state` | `schema:55` | Worker: `available` on insert and re-sight (`db.py:51, 104, 146-148`); `closed` after 3 absent lists on five board types (`db.py:155-157`) or a 404/410 recheck (`db.py:811`). `unknown` is the column default and is never written. | Worker queues (`<>'closed'`); web stage rule; MCP `closed` filter and `source_lifecycle.state` | `unknown`, `available`, `closed` |
| `job_postings.pipeline_status` | `schema:43` | Worker writes `new` only (`db.py:50`). Web writes `applied` when a posting is linked to an application (`lib/job-actions.ts:381`, `lib/action-helpers.ts:87`) and `new` again when that application is deleted (`lib/application-actions.ts:213`). No writer exists for `scored`, `notified`, `discarded`, `failed`, `removed`, `expired`. | Worker `_PENDING` (`='new'`); expiry recheck `IN ('new','scored','notified')` (`db.py:621`); web stage rule (`<>'new'` -> `other`) and `<>'removed'` (`lib/job-actions.ts:180`, plus six more guards); MCP `_HIDDEN_SQL` (`read_repository.py:250`), `pipeline_status` filter, `triage_summary` | Eight "known" values (`db.py:629-630`, `read_repository.py:48-50`, `lib/triage-summary.ts:29`) |
| `job_postings.application_id` | `schema:47` | Set together with `pipeline_status='applied'` | A raw field and filter in MCP. Not part of any stage or status rule. | Nullable FK |
| `job_screenings` | `schema:75-95` | Worker `save_screening`, and insert-time requirements results (`db.py:113-122`) | Triage queue (needs `$.disqualified = 0`), web and MCP summaries, funnel reasons | `state`: `complete`, `provider_error`; `result_json.disqualified` |
| `job_jev_assessments` | `schema:100-119` | Worker `save_jev` (`db.py:560-604`) | Web and MCP (reason codes only; `result_json` is exposed by no MCP tool) | `state`: `complete`, `provider_error`; `verdict`: `keep`, `skip` |

**Derived vocabulary 1: the web stage.** `STAGE_SQL` (`lib/job-actions.ts:138-139`):
`closed` if `source_state='closed'`, else `other` if `pipeline_status<>'new'`, else the
effective status. Seven stages (`lib/job-stages.ts:15`) plus the filter values `all` and
`for_you`. `for_you` means stage `keep` (`lib/job-actions.ts:142`) and is the default
(`:179`). The web UI never sends another stage: there are no stage tabs, no per-stage
counts and no label map. The six non-keep stages are reachable only through
`/api/v1` (`{stage:'all'}`) and the parity tests.

**Derived vocabulary 2: MCP.** There is no single state. A client receives eight separate
fields per posting: `status` (effective), `verdict` (stored), `pipeline_status`,
`source_lifecycle.state`, `application_id`, `jev.override`, `triage_summary.status`
(`needs_review`, `rule_disqualified`, `screen_disqualified`, `candidate`),
`screen_summary.outcome` (`not_screened`, `provider_error`, `disqualified`,
`no_disqualifier_found`, `unknown`). `list_jobs` filters: `status` =
`shown` (default) / `all` / `keep` / `skip` / `discarded` / `pending` / `not_evaluated`;
`closed` = `exclude` (default) / `only` / `all`; `pipeline_status`; `screen_state`;
`screen_outcome`. `shown` hides only `skip` and `discarded` postings that are still `new`
(`read_repository.py:250, 1179-1183`), so it includes `pending` and `not_evaluated`.

**Derived vocabulary 3: the intake funnel.** `mcp/intake_funnel.py` and `lib/intake-funnel.ts`
(twins). Stages `filters` -> `new` -> `evaluated` -> `requirements` -> `triage` -> `closed`,
remainder `open`. Web labels: "Removed by a requirement", "Removed by triage", "Not
evaluated" (waiting / aged out), "Closed since", "Open and eligible". Built from the stored
verdict; overrides are not applied.

**Dependencies.** Hiding an applied posting depends on `pipeline_status`, which depends on
the posting being linked. Closure depends on the board type. `not_evaluated` depends on
`posted_at`, whose fallback is the scrape day (`db.py:86`).

**Documents.** Direction: four states (in progress, kept, cut, closed); applied postings
leave the lists (positioning spec:70-88). ROADMAP.md:38 lists the seven current values.
candidate-profile-design.md:99-116 defines the five verdict values and the effective
status. `schema:43` still describes `expired` as a live terminal value. SPEC: see 1.14.

### 1.2 The two model stages

| Concept | Names in code | Where | Runs when |
|---|---|---|---|
| Requirements stage | `screen` (`run_screen`, counts key, `--screen-*` flags), `screening` (package, table `job_screenings`), `requirements` (insert-time payload), `gate` (`_gate_discard`, `preview_gate`), `deterministic` (`deterministic_screen`), `extract` (the model callable) | `pipeline.py:219-232` (fetch-time gate), `pipeline.py:827-939` (`run_screen`), `screening/engine.py` | Three places: a stub gate before hydration on some adapters (`pipeline.py:88-102`); a deterministic fetch-time gate on every new posting when the profile has a hard requirement (`pipeline.py:160`); `run_screen` after the confirmation gate, where a model call happens only if the backend is not `none`, the code gates did not already disqualify, and the checklist renders a clause |
| Triage stage | `jev` (module, `run_jev`, `--jev*` flags, table `job_jev_assessments`), `triage` (counts key, `triage_texts`, `triage_packs/`, the `triage` flag in `run.py:327`), `assess` (`jev.assess`, `jev.assess_extract`), "keep/skip filter", "policy C" | `jev.py`, `pipeline.py:742-803`, `run.py:327-353` | Only with `--jev`, a profile that yields triage text, valid packs, and for the native backend an OpenRouter key and a reachable metadata endpoint. Two backends: `openrouter-native` (model `typesafe/jev-1.13`) and `extract` (the screen backend answers the packs). |
| Evaluation | `EVALUATION_WINDOW_DAYS`, "evaluate once", `evaluator_version` | `pipeline.py:728-739`, `db.py:399-459` | The umbrella for both stages |
| Confirmation gate | `candidate_profile.confirmed_at`, `profile_confirmed`, `GATE_SKIPPED` | `run.py:298-311` | Blocks `run_screen` and triage until the web sets `confirmed_at`. Fetch, the fetch-time requirements gate, expiry and age-out run before it. |

**Pass order as executed** (`run.py:196-355`): migration guard -> profile load or seed ->
fetch (with the fetch-time gate) -> feed -> expire -> age-out -> return if `--fetch-only`
-> return if the profile is unconfirmed (dry-run preview only) -> screen -> triage.

**How a verdict is reached.** With triage running this pass, a passing screen leaves the
posting `pending` and triage settles it (`pipeline.py:901`, `db.py:521-522`). Without
triage, a passing screen is the final `keep` (`run.py:350-353`).

**Dependencies.** Triage depends on a completed, not-disqualified screen row. `jev.py`
depends on `ranking/native.py` for pack and response validation (`jev.py:30`).

**Documents.** Direction: "requirements stage" and "triage stage", both the product's own
judgment and not optional (positioning spec:60-62). candidate-profile-design.md:30-31:
user-facing name is "triage"; JEV is one provider. README, ARCHITECTURE, PRINCIPLES 4, SETUP,
PROGRESS, CLAUDE.md and AGENTS.md call one or both stages optional (`raw/docs-small.md`
section 1).

### 1.3 Scope drops, cuts and other exits

| What happens | Stored? | Names in code and UI |
|---|---|---|
| Out of scope by title | No. Counted per pass. | `dropped_title`; funnel stage `filters`, reason `title`; "title filter" |
| Out of scope by age | No. Counted. | `dropped_age`, `dropped_age_board`; reason `age`; "age gate" |
| Feed prefilter | No. Counted. | `prefilter_dropped`; reason `feed_gate`; `keep_categories` |
| Not storable | No. Counted; some get a `feed_unresolved` row keyed by URL. | `bodyless`, `detail_failed`, `inactive`, `no_url`, `duplicate`, `not_on_board`, `unresolved_by_reason`; funnel reason `unreadable` |
| Cut by a requirement | Yes: `verdict='discarded'` plus a `job_screenings` row with the failed checks | `discarded`, `disqualified`, `would_discard`, `rule_disqualified`, `screen_disqualified`, "Removed by a requirement", "Disqualified" banner |
| Cut by triage | Yes: `verdict='skip'` plus reason codes | `skip`, "Removed by triage" |
| Cut by the human | Yes: override row with `decision='skip'` | "Not interested", "Hidden", "Hid" |
| Rescued by the human | Yes: override row with `decision='keep'` | MCP `override_triage keep`, "Restore that one", "Kept". No web control. |
| Left unevaluated | Yes: `verdict='not_evaluated'`, no reason row | `aged_out`, "Aged out unevaluated", "Not evaluated" |
| Closed at the source | Yes: `source_state='closed'` | `closed`, `closed_by_absence`, `run_expire`, counts key `expire`, "Confirmed closed" |
| Applied | Yes, if linked: `pipeline_status='applied'` + `application_id` | "Applied", stage `other` |

**Documents.** Direction: scope drops are counted and never presented as cuts; every cut on
a stored posting has a stored reason and can be rescued (positioning spec:36-43, N11).
ARCHITECTURE.md:15 and PRINCIPLES.md:55 use "removal" for cuts.

### 1.4 Age and time thresholds

| Threshold | Defined | Default | Effect |
|---|---|---|---|
| `candidate_profile.max_age_days` | `schema:231`, `profile.py:86`; applied at `fetch/__init__.py:106-116` via `pipeline.py:83, 480, 565` | 0 (off); 30 in the example config and in the live DB | Scope: an older posting is never stored. A posting with no parseable date is kept. |
| `EVALUATION_WINDOW_DAYS` | `pipeline.py:733`, a constant with no flag or setting | 7 | A posting is evaluated only while `posted_at` (else `created_at`) is inside it (`db.py:402`). A pending posting outside it becomes `not_evaluated` for good (`db.py:448-459`). `age_out` runs on every pass, including `--fetch-only` and unconfirmed passes (`run.py:283` precedes `:292` and `:303`). |
| `posted_at` fallback | `db.py:86` | Scrape day | For adapters that return no date, neither rule can fire on the real age. |
| `ABSENT_LISTS_TO_CLOSE` | `db.py:127` | 3 lists | Absence closes a posting on greenhouse, lever, ashby, pinpoint, workable. |
| `EXPIRE_BATCH` | `pipeline.py:581` | 50 per pass | Per-id recheck on workday, smartrecruiters, oracle, jobvite. |
| Intake funnel `WINDOW_DAYS` | `mcp/intake_funnel.py:13` | 7 | A reporting window. Unrelated to the evaluation window. |
| Brief lookback | `mcp/server.py:91-92` | 3 days | The `daily_brief` prompt tells the client to list postings created in the last 3 days. |

The two age rules are independent; nothing links `max_age_days` to the 7-day window.
Live effect: of 282 `not_evaluated` postings created since 2026-11-19, 281 were stored at
an age of 8-30 days.

**Documents.** Direction: one age setting; every stored posting is evaluated (positioning
spec:83-85, N13). candidate-profile-design.md:84-89 designed the 7-day window and the
`not_evaluated` outcome.

### 1.5 Things called a profile

| Thing | Where | Who reads it |
|---|---|---|
| `candidate_profile` row (id 1) | `schema:227-249`; `profile.py:82-140`; web `lib/candidate-profile.ts`, `lib/profile-actions.ts` | Worker: fetch (scope), requirements, triage. Web Settings form. MCP `get_candidate_profile` / `set_candidate_profile`. |
| `candidate` dict | `profile.py:109-122`, built at `run.py:202` | The six hard-requirement fields handed to the gates and the screen |
| `config.Candidate` | `config.py:84-113`; `config.yaml` `candidate:` block | Seed only (`profile.py:294-297`) |
| `profile_text`, `yoe_context` | `profile.py:124-167`; `jev.py:62-75` | The text sent to the triage model as `candidate_context` |
| `custom_triage_context`, `custom_packs` | `schema:242-243` | Verbatim overrides of the rendered text and the default packs. Web can only clear the packs; the only writer found is the migration. |
| `profile_version` | `schema:89, 110` | Display only |
| Legacy `candidate_preferences`, `jev_profile` tables, `jev_dir` | Not in the schema or the live DB; read only by `migrate_profile.py` | Nothing live |
| `preselection.profile.CandidateProfile` | `preselection/profile.py:31` | Offline tools only. Same class name as `profile.CandidateProfile`, no shared code. |
| `personal_profile.txt`, `resume.txt` | `apps/worker/resume/`, written by the onboard-me skill | Not read by any code. Private input for the AI client. |
| "The JEV profile" | README.md:30, EVALUATION.md:16 | A document term for something that no longer exists as a separate object |

"Preferences" has three meanings: the legacy `candidate_preferences` table held the hard
requirements; today the word means `target_roles` / `open_to` / `not_interested`;
`app_settings` is described as "user preferences" and holds the application categories.

**Documents.** ARCHITECTURE.md:16 gives the product "One candidate profile" and the AI
assistant "Resume and recommendation rubric"; ARCHITECTURE.md:72-74 says personal context is
a profile document in the AI client.

### 1.6 Ranking, score and fit: what is left

| Thing | Where | State |
|---|---|---|
| `ranking/native.py` | 358 lines | On the live path (`jev.py:30`). Validates JEV question packs and responses. Computes no order, score or tier. About 94 lines are unused at runtime. The package name is a leftover of the dropped ranking experiment. |
| `preselection/` | 12 modules, about 9,000 lines | Reachable from no runtime path: three offline tools under `apps/worker/tools/` and `python -m` CLIs only. Rank-like values (`priority_rank`, `priority_order`, component `score` 0-100) are inputs with no producer in the repo. `shadow.py` (2,457 lines) has no non-test caller. |
| `components/preselection/AssessmentPanel.tsx`, `lib/assessment-view.ts` | Web | Mounted nowhere. Renders "{score} / 100". Its Jest tests spawn the Python `view_cli`. |
| `job_postings.score_detail` | `schema:42` | One live row. Still read: web job modal ("Legacy screen evidence in fit record", `fit_freshness`), MCP `get_job` returns it raw and parsed (`read_repository.py:724-726`), `list_ats_records` advertises it. One writer remains: `--refresh-unscored` (`db.py:685`). |
| Fit-scorer names on live code | `ScoreError` (`screening/errors.py:15`), `SCORE_C_*` (`screening/prompts.py:22-24`), `--refresh-unscored`, `_UNSCORED_REFRESH_STATES`, `--screen-only` (accepted, no effect), statuses `scored` / `notified` | Live code, retired vocabulary |
| JEV answer type `score` | `ranking/native.py:142, 244` | A pack question type. The default packs are choice-only. A custom pack with such a question stores its number in `job_jev_assessments.result_json`; nothing reads it. |
| `daily_brief` prompt, step 5 | `mcp/server.py:97` | Tells the AI client to "Rank by the actual day-to-day work". No product field is involved. |
| Application link `tier` and `score` | `lib/application-match.ts` | Confidence of an application-to-posting match. Unrelated to fit. |

No worker, web or MCP path orders postings by a model-produced field. Web lists by
`posted_at DESC, id DESC`; MCP `list_jobs` by `id DESC`; worker queues by
`updated_at`, `id`, `last_attempted_at`.

**Documents.** Direction N1-N3. REJECTED.md:20-25 rejects ranking. EVALUATION.md:17, 40
keeps check rows for the offline preselection tooling. apps/worker/README.md:135 says
`jev.py` works "via `ranking/`".

### 1.7 Sources

| Concept | Meaning in code | Where |
|---|---|---|
| Adapter | One module per platform; 13 registered | `fetch/__init__.py:16-30` |
| `job_postings.source` | The adapter name a posting came from | `schema:34` |
| Watchlist | `watched_companies`: one board per row. 11 sources can be watched: nine platforms plus `custom` and `browser`. `oracle` and `jobvite` are reachable through the feed only. | `schema:150-172`, `config.py:35-36` |
| Recipe | Declarative JSON on a `custom` or `browser` watchlist row | `schema:155`, `fetch/_recipe.py`, `lib/recipe.schema.json` |
| Feed | A listing stream resolved back to boards. One exists: `simplify`. | `feed/`, `run.py:244-268` |
| `feed_unresolved` | Listings the resolver could not map, plus watchlist postings with no description (`feed='watchlist'`) | `schema:193-206`, `pipeline.py:187-192` |
| Board health | `watched_companies.last_*`, written each pass | `schema:158-169`, `lib/board-health.ts` |
| Closure | Three absences on five board types; 404/410 on a per-id recheck for four others; none for phenom, icims, custom, browser | `db.py:127-157`, `pipeline.py:584-642` |

Names for the watchlist: `watched_companies`, "watchlist", MCP `list_sources` /
`add_source` / `remove_source`, web tab "Sources" with heading "Watched boards",
`companies:` in `config.yaml`, "Watchlist tab" in the onboard-me skill.

The browser source presents as a browser (fixed user agent, automation flag off, optional
playwright-stealth) and is off unless `enable_browser_sources` is set. The zone scan found
no login, CAPTCHA, proxy or IP-rotation code and no mention of LinkedIn or Indeed in
`fetch/`, `feed/` or `mcp/`. `fetch/phenom.py:34-48, 134-151` retries HTTP 429 and 403.

**Documents.** Direction: sources are the watchlist and feeds; N6, N7, X4, X6.
README.md:87 and apps/worker/README.md:20 both say "11" for different sets.

### 1.8 Applications and tracking

| Concept | Where | Notes |
|---|---|---|
| `applications` | `schema:17-30`; `lib/application-actions.ts` | `status` is derived from the latest `status_history` row (`lib/action-helpers.ts:30-36`). Seven statuses (`lib/constants.ts:3-11`); `lib/legacy-statuses.json` maps nine old names and is still used by the CSV import. |
| `status_history` | `schema:135-144` | One row per status change, with `actor` |
| Categories | `app_settings` key `categories` (`lib/category-actions.ts`) | Web only, unaudited, no API |
| Posting link | `job_postings.application_id` + `pipeline_status='applied'` | One-to-one enforced in code only. An application can exist with no posting: the web form never sends a posting id and the CSV import cannot. |
| Mark Applied | `markJobApplied` (`lib/job-actions.ts:330-393`); `/api/v1/jobs/[id]/applied`; MCP `mark_job_applied` | Creates the application and links the posting |
| Link suggestions | `lib/application-match.ts`, `lib/link-actions.ts`; MCP `suggest_application_links`, `link_application` | Tiers 1-3 by URL and name match |
| `audit_log` | `schema:177-187` | Seven actions over four entities. The schema comment says watchlist add and remove only. |
| `actor` | `web` or `mcp` on applications, history, overrides, audit rows, the profile | Shown as "via MCP" |

Live DB: 42 applications, none linked to a posting, so no posting is in `applied`.

**Documents.** Direction: tracking records what was applied to and its status history,
linked to the posting when one exists; applied postings leave the lists (positioning
spec:51, 78; N10).

### 1.9 Settings, configuration and setup

| Concept | Where | Owner today |
|---|---|---|
| Web "Settings" page | `app/settings/page.tsx`, `components/SettingsPanel.tsx` | The candidate profile form plus application categories. No runtime settings. |
| `app_settings` table | `schema:213-217` | Keys `categories` and the migration marker `evaluate_once_migrated_at` |
| `config.yaml` | `config.py` | Read every pass: `feeds`, `schedule_hours`, `enable_browser_sources`. Seed only: `companies`, `title_filter`, `title_exclude`, `max_age_days`, `candidate`, `jev_dir`. The watchlist is re-seeded whenever the table is empty (`run.py:216-218`). |
| `.env` and CLI flags | `run.py:723-796` | Provider selection, models, limits, keys |
| Setup checklist | `components/Onboarding.tsx`, `lib/setup-actions.ts`; MCP `get_setup_status` | Steps and the intake summary; the Confirm button sets `confirmed_at` (web only) |
| `runtime_settings`, `runtime_secrets` | runtime-settings-design.md | Decided, not built (#251-#255) |
| Worker deployment | `docker-compose.yml:129-132` | No worker service. The worker runs natively on the host. |
| MCP deployment | `mcp/__main__.py`; SETUP.md Path D | A stdio process the AI client starts from a checkout. Moving it into the web app is decided, not built (#257). |

"Onboarding" names three things: the web setup checklist component, the onboard-me skill
(a file-editing interview), and issue #203 (cold-start scope).

**Documents.** ROADMAP.md:18-24: the next release starts with `docker compose up`, finishes
setup in the web, edits no file. SETUP.md:183-191 documents today's file-based layout.

### 1.10 MCP surface

- 13 read tools, always present, over a read-only SQLite connection: `get_ats_overview`,
  `list_jobs`, `get_job`, `get_job_description`, `list_applications`, `get_application`,
  `get_application_notes`, `list_application_history`, `list_ats_records`, `get_ats_record`,
  `list_sources`, `get_setup_status`, `get_candidate_profile` (`mcp/server.py:171-381`).
- 10 more tools when `ATS_API_KEY` is set, all through the web `/api/v1`:
  `record_application`, `mark_job_applied`, `suggest_application_links`, `link_application`,
  `update_application_status`, `override_triage`, `set_candidate_profile`, `add_source`,
  `remove_source`, `update_application_notes` (`mcp/server.py:413-631`).
- 3 prompts: `daily_brief` (always), `log_application`, `update_from_email` (with the key).
  No resources.
- `/api/v1`: 11 handlers, bearer key with two scopes; every handler requires read-write.
- The product keeps no state for the brief: no "seen" marker, no delivery record.

**Documents.** Direction: MCP is the downstream contract; the AI client is the main
interface for analysis and does not own elimination; the Daily Brief is an example
workflow (positioning spec:55-66, N8, N9). `mcp-read-path-research.md` scopes the move into
the web and a new `list_jobs` shape (#258).

### 1.11 Pass record, funnel and health

| Concept | Where |
|---|---|
| `worker_runs` | `schema:256-268`; one row per pass; `counts_json` top keys `fetch`, `feed.<name>`, `expire`, `verdict`, `screen`, `triage`; `config_json` holds the effective settings. `--refresh-unscored` writes no row. |
| Intake funnel | `mcp/intake_funnel.py`, `lib/intake-funnel.ts`; shown on the web Activity page and in MCP `get_ats_overview` |
| Pass record view | `lib/pass-record.ts` (no Python twin) |
| Quota bar | `quota.json` beside the DB, written after a subscription-backed screen (`run.py:334-338`); `/api/quota`; `components/QuotaBar.tsx` |
| Pass lock | `run.pass_lock` |

### 1.12 One-shot migrations and legacy data

| Item | How it runs | State |
|---|---|---|
| `migrate_evaluate_once.py` | CLI only | The worker refuses to start a pass until it has run (`run.py:199-200`). Ran on the live DB (marker present). |
| `migrate_profile.py` | CLI only | Builds the profile row from two tables that are no longer in the schema or the live DB. `jev.policy_sha` and `RULE_VERSION` exist only for it. |
| `prisma/migrate-statuses-205.mjs`, `migrate-expired-230.mjs`, `backfill-applied-history-243.mjs` | Manual `node` | Not in any script, Makefile target or CI job. All three are copied into the runtime image. |
| `prisma/seed-dev.mjs` | `make seed-dev` | Live. Its category list differs from `lib/constants.ts`. |
| `lib/legacy-statuses.json` | Imported by `lib/constants.ts` and the CSV import | Live |
| `apps/worker/tools/backfill_descriptions.py` | Manual CLI | Rewrites `description` without updating the content hash |
| Dead code found | | `db._update` and `_UPDATABLE_COLUMNS` (`db.py:790-803`); `job_postings.pipeline_error` (never written); `LOW_CONTEXT_MAX_DESCRIPTION_LENGTH` (worker and web); web filter keys `sort` and `screenOutcome`; `fit_freshness`; audit text branches for the two dropped tables |

### 1.13 Logic implemented on both sides

The same rule exists in Python (MCP) and TypeScript (web): effective status (pinned by a
shared fixture), the intake funnel, the triage summary, the screen summary, the source
lifecycle summary, board health, setup steps, profile-derived fields, board URL parsing, the
source enums. The web stage rule (seven stages) has no Python twin, and MCP's hiding rule
has no TypeScript twin. Inside the web the "triage is configured" rule is written twice and
the screen-outcome rule three times counting the Python SQL. Deciding #257 (MCP inside the
web) removes the Python side of each pair.

### 1.14 What SPEC.md and SCORING.md say

`S:` is `docs/SPEC.md`, `C:` is `docs/SCORING.md`. Full term-by-term inventory with 714
checked quotes: `raw/docs-spec-scoring.md`.

| Concept | What the two documents say |
|---|---|
| Product | "a self-hosted, semi-automated job-application system" (S:16-17); "an **elimination filter, not a recommender**"; "every open job the candidate can actually get, the rest removed with a stated reason" (S:25-27). |
| Posting state | Five verdict values (S:886, 1496, 1897). Eight `pipeline_status` values with a state machine (S:1896, 2141-2159); all but `new` and `applied` are called legacy (S:2158, 2188-2190). `source_state` is "independent of pipeline_status" (S:1907). Seven funnel stages with precedence closed > other > effective status (S:2175-2184). MCP `status` and `closed` filters (S:1500-1506). `triage_summary` partitions postings four ways (S:1543-1548). Neither document has a four-state model, and no list is called "posting states". |
| Effective status | One meaning, stated consistently (S:1494-1499, 2184). |
| Requirements stage | "screen" means the model call only (S:928, 1278), the whole stage including code gates (S:869-871), or the result. The stage is called "requirements" at S:885, 893, 1508, 2526. Seven gate names. "Hard-requirements screening is supported optional assistance" (S:28-29). |
| Triage stage | "opt-in" (S:29-30, 954). "User-facing this is **triage**, the keep/skip stage; JEV is its one provider" (S:954-955). The word "triage" does not appear in SCORING. |
| Verdict without triage | A posting that passes the screen while triage is not configured is `keep` (S:894-897, 2176-2177; traceability row S:2568). |
| Triage that never completes | "stays `pending` and ages out to `not_evaluated`; nothing settles it `keep` afterwards" (S:897-899). |
| Age | `max_age_days`: default 0, never stored when older (S:546-548, 924-925, 2034). The window: 7 days, `EVALUATION_WINDOW_DAYS`, described as a constant (S:887-891); called "one shared window" at S:887 and "triage's 7-day window" at S:1800. |
| Scope drops | The word is "drop": "A dropped posting is never stored" (S:637); "dropped outright, not recorded" (S:2233). "discard" means stored with a reason (S:631, 2205). The product-level sentence uses "removed" (S:26-27). "cut" is not used for elimination. |
| What the web shows | "The web never lists filtered-out postings; MCP keeps the full picture" (S:2181-2182). Elsewhere the same document refers to "rejected buckets" and a "Discarded-bucket cause facet" in the web (S:856, 1364, 2436, 2508). |
| Rescue | "`keep` also rescues a requirements discard" (S:1499, 2184); "no reopen path exists yet" (S:2435); "there is no override path" (S:2499, 2508-2509). |
| Profile | The `candidate_profile` row is "the only candidate input" (S:920-921). SCORING still reads requirements from `config.yaml` (C:112) and calls the degree free text (C:117). `title_include` (S:212, 922) and `title_filter` (S:517, 541) name the same list. |
| Ranking, score, fit | "the fit scorer is removed" (S:29, 106, 802; C:10); "Ranking within `keep` is not a product goal" (S:32); ranking "measured and rejected" (S:985-986). Residue: "fit-oriented discovered-job views" (S:93), "match analysis" (S:199), "score detail" (S:1835). SCORING 6.4 (C:760-782) keeps the retired scorer's constraints as negative results. |
| Sort order | Web: `posted_at desc, id desc`, "the only sort is newest posted" (S:1686, 2180-2181). |
| AI client | "AI clients and the human analyze and apply downstream" (S:27-28); "Epic #152 makes MCP the main channel" (S:34). |
| Daily Brief | One mention: the MCP prompt `daily_brief` (S:1608-1609). The term "Daily Brief" is absent. |
| Terms absent | "remaining set", "cut", a four-state model. |

**Shape.** SPEC is 2,919 lines. Section 7 is 1,429 lines (47% of the characters), section 9
is 520 lines (29%). The traceability table (S:2540-2650) has 109 rows and is 53% of section 9;
the "(no test)" marker is defined (S:75-76, 2537) and no row carries it. SPEC narrates history
in about 30 places and still specifies two finished one-time migrations in full (S:902-918,
939-952). SCORING never mentions the verdict column, the evaluation window or the
confirmation gate.

**Contradictions inside the two documents** (both sides quoted in
`raw/docs-spec-scoring.md`, question 11): 21 inside SPEC, 3 inside SCORING, 10 between them.

---

## 2. Same name, different meaning

| Name | Meanings |
|---|---|
| triage | (a) The keep/skip model stage (`run.py:327`, counts key, Settings "Preferences (triage)"). (b) `triage_summary` and the web modal's "Job triage": a summary of the requirements screen (`lib/triage-summary.ts:198-205`, `read_repository.py:337-362`). (c) `job_triage_overrides` and MCP `override_triage`: the human's override of the final verdict from either stage. |
| verdict | `job_postings.verdict`; `job_jev_assessments.verdict`; the stub gate's return (`drop`, `discard`, `hydrate`); the deterministic screen's result dict; `location_verdict`; the counts key `verdict`. |
| keep | A verdict value; the stub gate `_keep`; the location rule's "keep"; `keep_categories` on a feed; board health `last_kept` (stored with a description, excluding gate discards) versus the local `kept` list that includes them; principle 3. |
| closed | `source_state='closed'`; the funnel stage `closed` (verdict keep and source closed); the funnel reason `closed` inside stage `new` (the fetch `inactive` count). |
| discarded | A live verdict value; a legacy `pipeline_status` value with no writer; the fetch counter. |
| new | `pipeline_status='new'` (true of 12,704 of 12,706 rows whatever their verdict); board health `last_new`; the funnel stage `new`; the nav badge "New postings for you in the last 24 hours". |
| skip | The triage verdict; the human override; the `skipped` reason a stage records when it does not run. |
| removed | A `pipeline_status` value with no writer, guarded in seven places; the per-stage count key in the funnel, used for scope drops and cuts alike (`mcp/intake_funnel.py:111`); the web labels "Removed by ..."; the audit action `remove`. |
| expire / expired | `run_expire` and the counts key `expire` write `source_state='closed'`; `pipeline_status='expired'` is a separate value with no writer. |
| profile | See 1.5: ten things. |
| preferences | See 1.5: three things. |
| Not interested | The web override button; the `candidate_profile.not_interested` list. |
| assessment | A `job_jev_assessments` row; the retired fit output inside `score_detail`; five offline senses in `preselection/`; "assessment time" in MCP, which is `job_screenings.updated_at`. |
| evaluation | The evaluate-once lifecycle and its window; offline measurement (`preselection/evaluation.py`, EVALUATION.md); `evaluator_version`. |
| extract | The screen's model callable; the triage backend value `extract`; the offline JD-fact extraction in `preselection/`. |
| score | The retired fit score; a JEV pack answer type; the offline component score 0-100; the word-overlap score of an application match; `ScoreError` and `SCORE_C_*` on screen code. |
| tier | Application-match tiers 1-3; location evidence tiers; the TARGET tiers of `personal_profile.txt`. |
| gate | The requirements gate, the stub gate, the confirmation gate, the feed prefilter, the age gate, the location gate, the verify gate of DEVELOPMENT.md, the screen eval gate. |
| pass | A worker run; a check that passed; the `passed` tally. |
| source | An adapter name; a watchlist row in MCP; "source state"; the direction's "sources" (watchlist and feeds). |
| feed | A discovery feed; the value `watchlist` in `feed_unresolved.feed`. |
| jev | The stage; the model `typesafe/jev-1.13`; the MCP response key `jev`, which also carries the human override. With `JEV_BACKEND=extract` the stage runs without that model. |
| window | The 7-day evaluation window; the 7-day funnel reporting window; the brief's 3-day lookback. |
| candidate | The job seeker; a posting under consideration (`get_screen_candidates`, `triage_summary.status='candidate'`). |
| status | Application status; a posting's effective status; `pipeline_status`; `worker_runs.status`; `last_fetch_status`; `triage_summary.status`. |
| settings | The web page (profile and categories); the `app_settings` table; the unbuilt `runtime_settings`. |
| onboarding | The web setup checklist; the onboard-me skill; issue #203. |
| "11" | Eleven platform adapters (README.md:87); eleven watchlist-capable sources (apps/worker/README.md:20). Different sets. |

## 3. Different names, same meaning

| Meaning | Names |
|---|---|
| The requirements stage | requirements stage, screen, screening, hard-requirements screen, deterministic gate plus model extract, `job_screenings` |
| The triage stage | triage, JEV, keep/skip filter, JEV filter, policy C, `job_jev_assessments` |
| A requirement cut | `discarded`, disqualified, `rule_disqualified`, `screen_disqualified`, `would_discard`, "Removed by a requirement", discard |
| A triage cut | `skip`, "Removed by triage" |
| The human's cut | override `skip`, "Not interested", "Hidden", "Hid" |
| The human's rescue | override `keep`, "Restore that one", "Kept" |
| A scope drop | `dropped_title`, `dropped_age`, `prefilter_dropped`, funnel stage `filters`, "title filter", "age gate", "intake filters", "candidate/title gates" |
| The remaining set (approximately; the populations differ, see section 4) | `for_you`, "Discovered Jobs", "Postings for you", stage `keep`, funnel `open`, "Open and eligible", MCP `status=keep` |
| Closed at the source | `source_state='closed'`, `closed_by_absence`, expire, expired, "Confirmed closed", inactive |
| Never evaluated | `not_evaluated`, `aged_out`, "Aged out unevaluated", "left the window" |
| In progress | `pending`, "waiting", `uncalled`, `deferred` |
| The preference question pack | `preference_pack`, `c_pack`, policy C, `question-pack.json`; a "pack" is a native question set |
| The title include list | `title_filter` (config, `run_fetch` parameter), `title_include` (profile) |
| The watchlist | `watched_companies`, watchlist, MCP "sources", web "Sources" / "Watched boards", `companies:` |
| One worker pass | pass, run, `worker_runs` row, cycle |
| The screen's model provider | backend, provider |
| Postings a board returned | `listed` (counts), `last_fetched` (health) |
| The effective status | MCP `status`, `STATUS_SQL`, the web stage when it is not `closed` or `other` |
| The AI side | AI client, AI assistant, assistant, ChatGPT, "the chat", agent, downstream |
| The person | operator, user, candidate, human |

---

## 4. Leads for stage 2

Not yet compared against every document or classified. `[V]` = the synthesizing session
read the cited lines; `[A]` = reported by a zone scan. The N or X tag is a first guess.

**Scores and ranking (N1-N3)**

1. `[A]` The unmounted `AssessmentPanel.tsx:78` renders "{score} / 100"; its tests make web CI depend on the worker package. N1.
2. `[V]` MCP `get_job` returns the legacy `score_detail` raw and parsed (`read_repository.py:724-726`); `list_ats_records` advertises it (`:769-771`); the web modal shows it. One live row. N1.
3. `[A]` A custom pack can carry a `score` question whose number is stored in `job_jev_assessments.result_json`; the live profile has custom packs. Nothing reads the value. N2.
4. `[V]` The live keep/skip contract sits in a package named `ranking` (`jev.py:30`). N3.
5. `[A]` No test enforces "no runtime import of `preselection/`"; `tests/test_preselection_import_boundary.py:17-22` checks the opposite direction against modules that no longer exist. N3.
6. `[A]` `preselection/` is about 9,000 lines with no producer for its inputs and counts toward the worker coverage floor. N3 permits it; the cost is the question.

**Sources (N6, N7, X4)**

7. `[A]` `fetch/phenom.py:34-48, 134-151` retries HTTP 403 and 429; PRINCIPLES.md:115-116 lists "retry loops against a 403/429" as a smell. N6.
8. `[V]` BACKLOG.md:158-159 keeps "JobSpy as an aggregator" as an unexplored source. N6, and the rejected aggregator.
9. `[V]` SPEC.md:166 and PRINCIPLES.md:110 make LinkedIn a non-goal outright; the direction makes it X4.
10. `[V]` PROGRESS.md:3-4 says "every open job the candidate can actually get" without "from your sources". N7.

**Optional stages (N8)**

11. `[V]` Ten documents outside SPEC describe a stage as optional or the AI client as the judge: README, ARCHITECTURE, PRINCIPLES, PROGRESS, SETUP, CLAUDE.md, AGENTS.md, apps/worker/README, and the session-boot and onboard-me skills (`raw/docs-small.md` section 1).
12. `[V]` In code triage is off unless `--jev` is passed, and a pass without it writes `keep` on a passing screen (`run.py:327, 350-353`; `pipeline.py:901`; `db.py:521-522`).
13. `[A]` With no hard requirement in the profile the screen still writes an empty complete row and settles `keep` (`pipeline.py:889-892, 926-927`).
14. `[V]` runtime-settings-design.md:80-81, 117 (decided, not built) keeps a triage value `off` and makes it the default.

**Daily Brief (N9)**

15. `[V]` DAILY_BRIEF.md carries an acceptance checklist and a run record; README, ARCHITECTURE, PROGRESS.md:52-53, BACKLOG.md:148, 152-153 and EVALUATION.md:18 treat the brief or its delivery ledger as product work (`raw/docs-small.md` section 7).

**Scope and cuts (N11)**

16. `[A]` The funnel counts scope drops under the same key, `removed`, as cuts (`mcp/intake_funnel.py:111`); the web labels only the cuts "Removed by".
17. `[V]` `not_evaluated` hides a stored posting with no reason row.

**States (N12)**

18. `[V]` The web defines seven stages and shows one. A cut posting appears nowhere in the web as a posting; cuts are visible only as funnel totals on the Activity page. ROADMAP.md:26 says step 3 ("what was kept, what was cut and why, and what closed") works today.
19. `[A]` The web has no control that rescues a cut; `keep` overrides come only from MCP (BACKLOG.md:131-134 records this).
20. `[A]` MCP exposes eight state fields and five filter vocabularies per posting.
21. `[A]` "keep" is three different populations in MCP (`list_jobs status=keep` has no `pipeline_status` clause; `status_counts.keep` is scoped to `new` and not closed; the funnel's `open` ignores overrides), and the web default list (keep only) differs from the MCP default list (`shown`, which includes `pending` and `not_evaluated`).
22. `[V]` `source_state='unknown'` (2,314 live rows) has no place in the four states.
23. `[V]` An applied posting leaves the list only through `pipeline_status='applied'`, which needs a link. All 42 live applications are unlinked. ROADMAP.md:26 says step 5 works today.

**Unevaluated postings (N13)**

24. `[V]` Two independent age rules; 281 of 282 recent `not_evaluated` rows fell between them.
25. `[V]` `age_out` runs on `--fetch-only` passes and before the confirmation gate, so postings age out while a new user is still reviewing the profile.
26. `[V]` With triage on, a posting that passes the screen and never completes triage ends `not_evaluated` (`pipeline.py:901`, `db.py:448-459`). The direction says a posting whose triage fails for good is kept.
27. `[A]` A triage request over 32,768 bytes is never retried and ends the same way (`jev.py:36`, `db.py:552-554`).
28. `[A]` Five adapters return no posting date, so the age rule and the window run on the scrape day.

**Legacy and dead code (no N; agent traps)**

29. `[V]` Six `pipeline_status` values have no writer; `removed` is guarded in seven places; `schema:43` and ARCHITECTURE.md:68-70 describe behavior the code does not have.
30. `[A]` `--refresh-unscored` can still write `score_detail` (`db.py:685`) against `schema:42`.
31. `[A]` `migrate_profile.py` reads tables that no longer exist; three manual `.mjs` migrations ship in the web image.
32. `[V]` Seven documents describe mechanisms or objects that epic #223 removed: the policy hash, `--rescreen-screened`, the JEV profile, `get_preferences` (`raw/docs-small.md` section 10).
33. `[V]` The document system contradicts itself on read order, spec lifecycle and merge authority (`raw/docs-small.md` section 12).

**Next release (ROADMAP steps 1-5)**

34. `[V]` `docker-compose.yml` has no worker service (step 1).
35. `[V]` The fetch-time requirements gate cuts postings before the profile is confirmed (`run.py:235-238, 303`; `pipeline.py:160`), and the web cannot rescue them (step 2 and phase 4). candidate-profile-design.md:133 accepts the cut; the missing web rescue is the gap.
36. `[A]` A profile seeded from `config.yaml` is unconfirmed, and the watchlist is re-seeded from the file whenever the table is empty.
37. `[V]` The onboard-me skill configures the product by editing files and running the worker by hand, and its text uses fit vocabulary.

**SPEC and SCORING**

38. `[V]` SPEC's own direction paragraph calls screening "supported optional assistance" and the JEV filter "opt-in" (S:28-30), and says "every open job the candidate can actually get" with no source qualifier (S:26). N8, N7.
39. `[V]` SPEC documents leads 12, 18 and 26 as intended behavior (S:894-899, 2176-2182), so code and SPEC agree with each other and both differ from the direction.
40. `[A]` SPEC states the rescue path three ways (S:1499 against S:2435 against S:2499, 2508-2509) and the web's cut visibility two ways (S:2181 against S:856, 1364, 2436, 2508).
41. `[A]` SCORING describes the pre-#225 world: requirements from `config.yaml` (C:112), a fetch-gate discard stored in `score_detail` with `pipeline_status='discarded'` (C:149-152), `--rescreen-screened` (C:658-659), queue selection by `new` alone (C:634).
42. `[A]` The traceability table carries rows that name retired things: "Stage 4 fallback" (S:2563), `mark_failed` "fetch/score paths" (S:2572), "fit-profile skip" (S:2616), "Matched details" (S:2629). Whether each row's test exists is stage 2 work.
43. `[A]` Tool counts disagree inside SPEC: thirteen and fourteen read tools (S:1469, 2645); nine write tools and "exposes no write tool" (S:1475, 2764-2765). The server registers 13 and 10.

---

## 5. Session A's leads, checked

| Lead | Result |
|---|---|
| Three state fields; web stacks them into seven stages at `job-actions.ts:138` | Confirmed (`:138-139`). The web UI shows only the keep stage. |
| `pipeline_status` is nearly dead: 12,704 of 12,706 `new`; worker still queries old values at `db.py:621` | Confirmed, with one correction: `applied` is live and is the only thing that takes an applied posting off the lists. The other six values have no writer. |
| `max_age_days` 30 against `EVALUATION_WINDOW_DAYS = 7` at `pipeline.py:733`; finalized at `db.py:450`; 281 of 282 | Confirmed. The write is at `db.py:448-459`. |
| SPEC.md:2568 says a pass without triage writes `keep` | Confirmed: the traceability row at S:2568, and the prose at S:894-897 and S:2176-2177. The code does it (`run.py:350-353`). |
| Title and age drops leave only counters | Confirmed (`dropped_title`, `dropped_age`, `dropped_age_board`, `prefilter_dropped`). |
| SPEC.md:158 lists LinkedIn and Indeed as a non-goal | Confirmed; the line is now SPEC.md:166. |
| 42 applications, none linked | Still true on 2026-11-30. |
| Does web or MCP sort or filter by a model-produced field? | No sort does. The default lists select by effective status (web: `keep`; MCP: everything except `skip` and `discarded`), which is how the remaining set is defined. MCP `list_jobs` also accepts `screen_outcome`, derived from the screen's extracted facts, as a filter. |
| `ranking/native.py` carries the JEV contract | Confirmed (`jev.py:30`); it ranks nothing. |
| Profile has at least three meanings | Ten (1.5). |

---

## 6. Stage 2: documents against the code and the direction

Method: for each document, every concrete claim was checked against the code and marked
MATCH, DIFFERS, GONE or UNDECIDABLE; every paragraph was tested against N1-N13 and X1-X7.
The per-claim tables are in `raw/s2-*.md`. This section is the synthesis.

`[V2]` = the synthesizing session read the code lines itself in stage 2. Everything else is
as reported by a stage 2 zone scan, which read both the document line and the code line;
each raw file ends with what its scan did not read.

### 6.1 Coverage

| Zone | Raw file | Claims | MATCH | DIFFERS | GONE | Undecidable |
|---|---|---|---|---|---|---|
| SPEC 425-799, 1338-1460 (run, config, fetch, feed, db, pipeline) | `raw/s2-spec-worker.md` | 149 | 121 | 21 | 2 | 5 |
| SPEC 800-1337 (screening, triage, migrations) | `raw/s2-screening-scoring.md` | 142 | 113 | 14 | 1 | 2, plus 8 measurements and 4 historical |
| SCORING.md | same | 73 | 40 | 16 | 2 | 4, plus 3 measurements and 8 historical |
| EVALUATION.md | same | 25 | 13 | 3 | 0 | 5, plus 3 measurements and 1 historical |
| SPEC 1461-2133 (MCP, web, data model) | `raw/s2-spec-mcp-web-data.md` | 176 | 149 | 22 | 3 | 2 |
| SPEC 2134-2534 (section 9 prose) | `raw/s2-spec-behaviors.md` | 173 | 147 | 20 | 3 | 3 |
| SPEC 2535-2653 (traceability table) | `raw/s2-spec-traceability.md` | 109 rows | see 6.2 | | | |
| SPEC 1-424, 2654-2919, README, SETUP, CONTRIBUTING, SECURITY, DEVELOPMENT, app READMEs | `raw/s2-setup-docs.md` | 303 | 209 | 58 | 5 | 19, plus 12 measurements |
| ARCHITECTURE, PRINCIPLES, DAILY_BRIEF, PROGRESS, BACKLOG, REJECTED, ROADMAP, CLAUDE.md, AGENTS.md, skills, design notes | `raw/s2-direction-docs.md` | 318 | 143 | 69 | 9 | 31; the other 66 rows are backlog entries and design decisions, see 6.8 |

Across the five SPEC, SCORING and EVALUATION rows above: 738 claims, 583 match, 96 differ,
11 name something that is gone. The larger problem is not in those 107: 22 of the matching
claims in section 9 alone describe, accurately, behavior the direction rules out (6.3).

### 6.2 The traceability table (S:2542-2650)

- 109 rows. 57 name a test that exists. 51 name a file and no test. One names a test that
  is gone: S:2626, `test_job_triage_filter_summary_and_overview_share_one_partition`
  (removed by dc1d629, #226).
- Does the test cover the row: 92 yes, 15 in part, 2 test something else (S:2572
  `mark_failed`: no test mentions it; S:2629: four of the row's six clauses have no test
  and no feature).
- Is the invariant still true: 98 yes (53 of them judged from the test assertions and the
  located symbol, without a full read of the function), 8 differ, 2 gone, 1 undecidable.
  - Gone: S:2572 (`mark_failed`, the `attempts` column, any writer of `failed`); S:2629
    ("Matched details", an All-jobs view, a second page, "newest unscored").
  - Differ: S:2563 (the "Stage 4 fallback" clause names deleted code); S:2595 ("pending/dead
    flags" in the Sources tab); S:2616 ("screen-only fit-profile skip"); S:2625 (order is
    `posted_at DESC, id DESC`, not discovery recency); S:2626 (no triage-summary filter, no
    overview partition); S:2636 (no fit writer exists); S:2637 (the list shows no source
    state or freshness); S:2645 (thirteen tools without a key, not fourteen).
- The "(no test)" marker that S:75-76 and S:2537 define is carried by no row, although 17
  rows have a clause with no test.
- Twelve rows pin behavior the direction rules out. In each the row, its test and the code
  agree, so the test changes when the code does: S:2568 (keep without triage; `not_evaluated`;
  the separate 7-day window; N8, N13), S:2573 (seven stages, `skip` and `discarded` apart;
  N12, N13), S:2648 (MCP default list, 7-day window, oversized request never retried; N12,
  N13), S:2626 (`triage_summary.status`; N12), S:2574 (UI text "Triage assesses postings from
  the last 7 days only"; N13), S:2547 (funnel stage `evaluated`, `removed` key; N13, N11),
  S:2590 (feed sponsorship drop; N11), S:2643 (requirement outcomes "advisory"; N8), S:2624
  (setup completes with triage off; N8), S:2545 and S:2552 (weak N8), S:2603 (retry of a
  403; N6 candidate).
- Shape: the table writes test paths against five different roots; S:2633 alone carries
  about a dozen invariants and 25 tests; three finished one-time migrations are specified as
  invariants (S:2568, 2579, 2649).

### 6.3 Code and documents agree with each other, and both differ from the direction

These are not document drift. Each needs a decision or a code change, and the SPEC text and
tests follow.

| # | What the code does, and SPEC documents as intended | Evidence | Direction |
|---|---|---|---|
| D1 | A posting that passes the requirements stage on a pass without triage is the final `keep`. Triage runs only with `--jev` and a profile that yields triage text. `[V2]` | `run.py:327, 350-353`; `db.py:519-522`; S:894-897, 2147-2150, 2176-2177 | N8; positioning spec:60-62 |
| D2 | A pending posting outside the 7-day window is finalized `not_evaluated` with no reason row and is never evaluated again. The window is a constant unrelated to `max_age_days`. `[V2]` | `db.py:449-459`; `pipeline.py:733`; S:887-892, 2151, 2207-2209 | N13; spec:83-85 |
| D3 | Age-out runs on every pass, before the `--fetch-only` return and before the confirmation gate. `[V2]` | `run.py:283` precedes `:292` and `:303` | N13; principle 4 |
| D4 | With `--jev` set and no `OPENROUTER_API_KEY` (or the metadata endpoint down, or invalid custom packs), the screen still treats triage as configured and leaves every passing posting `pending`; the triage stage is then skipped with a log line, and after 7 days those postings become `not_evaluated`. `[V2]` | `run.py:327` (no key check), `:377-380`, `:385-389`, `:429-435`; `pipeline.py:901`; `db.py:449-459`; S:897-899, 978-982 | N13; principle 4 ("never hidden because a model call did not happen"); spec:84-85 |
| D5 | A triage request over 32,768 bytes is stored as `request_too_large`, never retried, and ends `not_evaluated`. | `jev.py:36, 191-192`; `db.py:552-554`; S:976-977 | spec:84-85 (kept when triage fails for good) |
| D6 | The web lists kept postings only. A cut, in-progress or closed posting is listed nowhere in the web; cuts appear as totals in the Activity funnel. | `components/JobsView.tsx:16, 46`; `lib/job-actions.ts:142, 179-181`; S:2181-2182 | spec:18 ("visible"); N12 |
| D7 | The web has no control that rescues a cut. Its only override calls send `skip`, or restore a prior override on Undo. Rescue is MCP `override_triage` or `/api/v1`. | `components/JobsView.tsx:140, 148-150`; `components/Onboarding.tsx:80-81` | spec:18 ("can be rescued by the human") |
| D8 | Seven web stages; `skip` and `discarded` are separate states; `other` and `not_evaluated` are states. | `lib/job-stages.ts:15`; `lib/job-actions.ts:132-139`; S:2184 | N12 |
| D9 | MCP returns ten state-like fields per posting and five filter vocabularies. The default list `shown` includes `pending`, `not_evaluated` and applied postings; `status=keep` includes applied postings. Neither is the remaining set. | `mcp/read_repository.py:250, 1174-1183, 1205-1274`; `mcp/server.py:187-225`; S:1496-1548 | N12; spec:80-81 |
| D10 | Requirement-stage outcomes are labelled "advisory" in MCP and the web, and are summarized under a vocabulary named "triage" whose `candidate` value reads "retained for fit research". | `mcp/server.py:52-57`; `lib/screen-summary.ts:25`; `lib/triage-summary.ts:10-15`; `components/JobDetailModal.tsx:173-206`; S:1520, 2184 | N8, N12 |
| D11 | The setup checklist calls triage and the AI client optional steps and completes without them; a test is titled "AI client and triage are optional". | `components/Onboarding.tsx:68`; `lib/setup-actions.ts:21`; `__tests__/setup.int.test.ts:10, 43-44`; S:1776-1777 | N8 |
| D12 | An applied posting leaves the list only when it is linked. An application recorded on its own leaves the posting listed, with a hint. | `lib/action-helpers.ts:86-87`; `lib/job-actions.ts:138-142, 260, 290`; S:2348-2349 | spec:78, 80-81 |
| D13 | The funnel's `open` count is the stored verdict `keep` and not closed: overrides and applications are ignored. Every stage, scope included, reports under the key `removed`; the stage `evaluated` is `pending` plus `not_evaluated`. | `mcp/intake_funnel.py:63, 96-125`; `lib/intake-funnel.ts:11, 93-131`; S:2524-2530 | spec:80-81, 98-99; N11, N13 |
| D14 | The feed prefilter drops a listing whose feed label is "Does Not Offer Sponsorship" or "U.S. Citizenship is Required", for every candidate whatever their work authorization, before storage, counted only inside `prefilter_dropped`. `[V2]` | `feed/prefilter.py:18-37`; S:749-750, 2225-2226 | spec:38-41 (three scope settings), 105-106 (the cut rests on the posting's own text); nearest N11 |
| D15 | The fetch-time requirements gate cuts postings before the profile is confirmed, and with no hard requirement the screen still writes an empty complete row and settles `keep`. | `pipeline.py:160, 879-892, 925-927`; `run.py:235-238, 303` | N8 (weak); D7 makes the first half unrescuable in the web |

Live effect, re-run 2026-11-30 `[V2]`: 12,706 postings; `not_evaluated` 5,961 (5,679 created
before 2026-11-19, 282 after, of which 281 were stored at an age of 8-30 days); 5,701 of the
5,961 passed the requirements stage and were never triaged. The remaining set by the
direction's definition is 754. Of 42 applications none is linked; 13 have a stored posting
at the same URL or the same normalized company and title, and none of those 13 postings is
currently kept and open, so D12 has no visible effect on this instance today.
`source_state='unknown'` (2,314) holds only `discarded` (1,184) and `not_evaluated` (1,130)
rows created 2026-07 to 2026-10; no kept posting is `unknown`.

### 6.4 Documents that differ from the code

The claims a developer or agent is most likely to act on, by document. Full lists:
"Would mislead an agent" in each raw file.

**SCORING.md describes the world before #225.** CLAUDE.md sends an agent here before
touching a screen prompt, JEV or an eval.
- C:112, C:117: requirements are "read from `config.yaml`" and the degree is free text. The
  input is the `candidate_profile` row; a degree outside `DEGREES` fails the pass
  (`profile.py:82-140, 205-207`).
- C:149-152: a fetch-gate discard is stored in `score_detail` with status `discarded`. A row
  in that shape makes `needs_evaluate_once_migration` true and the worker refuses every pass
  (`db.py:433-446`; `run.py:199-200`).
- C:658-659: `--rescreen-screened --once`. The flag does not exist; a completed screen is
  final (`db.py:412-423`).
- C:130: the screen "never changes a posting's lifecycle state". A disqualified result
  settles `verdict='discarded'` in the same transaction (`db.py:519-520`).
- C:634, C:9: the queue is "new only" and a pass is "fetch -> screen". SCORING never
  mentions the verdict column, the window, `source_state` or the confirmation gate.
- C:615-617 (and S:1136-1137): a response with no `screen` object "reaches the floor". It
  is a provider error (`screening/engine.py:170-171, 202-204`).
- C:14-16 puts JEV out of scope. The only triage contract is S:954-1013.

**EVALUATION.md.** E:16: "a policy-hash change re-queues every verdict"; nothing re-queues
(`db.py:536-557`). E:17 files `ranking` as offline tooling; `ranking/native.py` validates
every triage pack and response at runtime (`jev.py:30`). E:43-44: `--selftest` on a fresh
clone; it reads the private corpus and fails without it (`tools/screen_eval.py:346-347`).

**SPEC 7.1 (worker).**
- S:797-798: "cached until an explicit one-shot re-screen". No re-screen exists.
- S:533-534: posting keys `title` / `url`. The keys are `job_title`, `job_url`
  (`util.py:14-23`); an adapter written from the SPEC raises `KeyError` at `db.py:81-83`.
- S:432-433, 1340, 2545: a pass is fetch -> feed -> expire -> screen. The code adds the
  migration guard, the profile seed, age-out, the confirmation gate and triage.
- S:436 "six" screen backends (five: `screen_providers.py:65-77`; S:811 says five).
- S:1340-1341 "every stage wraps each item": a failed feed download fails the whole pass
  before expire, age-out, screen and triage (`pipeline.py:461`).
- S:531 a "one-time" watchlist import: it repeats on every pass with an empty table
  (`run.py:216-218`).
- S:1364 and S:2436, 2508 point at "rejected buckets" in the web. None exists.
- S:818 `/api/chat`: the call is `/api/generate`. S:861: `SCREEN_MODEL` does not reach
  ollama (`run.py:74-75`).
- S:980-982 "`--jev` needs no other setup": see D4.

**SPEC 7.1 mcp/, 7.2, 8.**
- S:1542 "return no fit-scorer columns": `get_job` returns `score_detail` raw and parsed
  (`mcp/read_repository.py:724-726, 1310`).
- S:1672-1674 names `preference-actions.ts` and `unresolved-actions.ts`, which do not
  exist, and omits `profile-actions.ts`, `link-actions.ts`, `setup-actions.ts`.
- S:1708 and `mcp/server.py:173-177` promise triage counts in `get_ats_overview`; there are
  none.
- S:1895-1896 presents `score_detail` as a current scorecard and calls only `discarded`
  legacy; six of eight `pipeline_status` values have no writer and `schema.prisma:43`
  describes `expired` as live.
- S:1787-1788 "only Applications, Settings, Mark Applied and Not interested write": Sources
  add and remove and the Confirm button also write.
- S:2003-2004, `schema.prisma:174-184`: `audit_log` as watchlist add/remove; the code writes
  seven actions over four entities.
- S:2645 "fourteen" read tools without a key (thirteen); S:2764-2765 "exposes no write
  tool" (ten more tools with a key: nine write, one read-only).

**SPEC section 9.**
- S:2435, 2499, 2508-2509 "no reopen / no override path": a rescue path exists
  (`lib/job-actions.ts:132, 402-433`); what is missing is the web control (D7).
- S:2438-2439 "errs toward KEEP on any provider failure": the posting ends `not_evaluated`.
- S:2184 "Every outcome is advisory": a screen disqualification is the final verdict.
- S:2141-2157: the state machine omits the confirmation gate, `--fetch-only` and the web's
  `applied` transitions.
- S:2190 `expired` is "terminal": it has no writer, and link and Mark Applied can still move
  such a row.
- S:2511-2514 "exactly one row" per pass: a pass that raises before the row is inserted
  leaves none (`run.py:199-205`).

**Code comments and the schema.** `schema.prisma:42` ("the worker no longer writes it")
against `db.py:683-686`; `schema.prisma:43, 46` (`expired`, a notify retry);
`apps/web/Dockerfile:47` says "Prisma schema only" and `:49` copies the whole `prisma/`
directory, one-shot migration scripts included `[V2]`; `jev.py:7-8` says the verdict "only
hides a row from the MCP default list"; `pipeline.py:164-165`, `screening/engine.py:213-217`
name the fit scorer.

### 6.5 Contradictions

Recorded in the five zones: 50 inside SPEC or between SPEC sections (a few are recorded by
two zones), 7 inside SCORING, 14 between SPEC and SCORING (code rules for SPEC in 10, for
SCORING in 1, for neither in 3), 7 between EVALUATION and the others, 11 between SPEC and a
schema or code comment, 4 between two pieces of code, 5 between SPEC and PRINCIPLES,
PROGRESS or `config.yaml.example`. The ones that change what a reader does:

- Rescue is stated three ways (S:2184 against S:2435 against S:2499, 2508-2509) and the
  web's view of a cut two ways (S:2181 against S:1364, 2436, 2508). Code agrees with S:2184
  and S:2181.
- S:954-955 "JEV is its one provider" against S:988-991 (the `extract` backend).
- S:1310-1311 "codex is the default" against S:818 (ollama; code: ollama).
- S:873-874 "never re-run" against S:797-798 (a one-shot re-screen).
- S:1485-1486 (raw legacy JSON is exposed) against S:1542 (no fit-scorer columns).
- S:2438-2439 (errs toward keep on a provider failure) against S:2151, 2209.
- SmartRecruiters closure: S:2164-2167 (only `active=false` closes; 404/410 is
  inconclusive) against S:2191-2193 (404/410 closes). Both match the code: two code paths
  use opposite rules on one endpoint (`fetch/smartrecruiters.py:89-90`; `pipeline.py:629-633`).
- PRINCIPLES.md:115-116 lists "retry loops against a 403/429" as a smell; S:613-626 and
  `fetch/phenom.py:34-48, 134-174` describe and implement one. PRINCIPLES.md:112 "iCIMS
  deferred" against the shipped iCIMS adapter.
- CLAUDE.md sends JEV work to SCORING; SCORING puts JEV out of scope.

### 6.6 X1-X7 and N4-N6, N10

No code on `main` for any X line: four `work_authorization` values and no OPT / H-1B split
(`config.py:56-57`); no employer-level data; no reading of application forms;
`VALID_FEEDS = ("simplify",)` (`config.py:48`); no LinkedIn or Indeed in `fetch/`, `feed/`,
`mcp/`; `add_source` takes a board URL, not a posting; the only export is the applications
CSV (`lib/csv-actions.ts:92-108`). No login, CAPTCHA, proxy or IP-rotation code. No
auto-apply, no notification, no kanban, reminder or document generation. The one N6
candidate is the phenom retry of an HTTP 403 (3 attempts, same session, `Retry-After`
honored up to 30 s, then stop).

### 6.7 Corrections to stage 1

- 1.10 said 10 write tools. With a key the server adds ten tools: nine write, one read-only
  (`suggest_application_links`, `mcp/server.py:451`). S:1469 and S:1475 are right; S:2645 is
  wrong.
- 1.10 said every `/api/v1` handler requires read-write. `GET link-suggestions` needs the
  read scope only (`app/api/v1/link-suggestions/route.ts:8`).
- 1.1 and lead 20 said eight state fields per posting in MCP. Ten: `screen_outcome` and
  `screening_state` are also on the row.
- Lead 5: the import-boundary test forbids six names; three do not exist, one is a data
  directory, two (`ats_worker.run`, `ats_worker.config`) are real. No test asserts that
  runtime does not import `preselection/`; today nothing does.
- Lead 30: `db.py:685` stamps a revision into a legacy `score_detail`; it creates no score.
- Lead 28: the five adapters with no posting date are icims, smartrecruiters, pinpoint,
  workable and oracle.
- S:2141-2159 names five `pipeline_status` values, not eight; the other three appear
  elsewhere in section 9.
- Leads 6 and 31 `[V2]`: `apps/worker/pyproject.toml:17, 27` puts `preselection/` inside the
  coverage source and names `preselection/shadow.py` as most of the uncovered remainder;
  `migrate_profile.py:65-68` raises unless one of the two legacy tables exists.

### 6.8 Direction, status and agent-guidance documents

Source: `raw/s2-direction-docs.md`. 318 claims: 143 match, 69 differ, 9 gone, 31
undecidable. Of the PROGRESS and BACKLOG entries, 26 are still true, 3 already fixed, 2
partly fixed. Of the design-note decisions, 15 are built, 4 partly, 11 not built, 5
superseded by the direction.

**N and X, 37 paragraphs** (N8 24, N9 8, N13 2, X4 2, and one each of N5, N6, N7, N12, X5):
- N8: ARCHITECTURE.md:1, 24-25, 29, 64-65, 72-73; PRINCIPLES.md:48, 56, 60-61;
  PROGRESS.md:4, 57; DAILY_BRIEF.md:59-60; CLAUDE.md:30-31, 87-88, 93 (AGENTS.md:31-32,
  93-94, 99); `session-boot/SKILL.md:48` ("the AI client owns primary judgment over MCP");
  `onboard-me/SKILL.md:6-7, 39, 90, 170, 209, 223` and `references/config.md:28`;
  candidate-profile-design.md:81, 103; runtime-settings-design.md:80-81, 117.
- N9: ARCHITECTURE.md:11, 17, 29, 76-79; PROGRESS.md:52-53; BACKLOG.md:148, 152-153;
  DAILY_BRIEF.md:3-4, 121-168 (an acceptance checklist and a run record).
- N7: PROGRESS.md:3-4. N5: PRINCIPLES.md:24, 40-41 ("the alert"). N6 and X4:
  BACKLOG.md:158-159 (LinkedIn jobs-guest, JobSpy as an aggregator). X4: PRINCIPLES.md:110.
  X5: BACKLOG.md:152. N13: PRINCIPLES.md:60-61; candidate-profile-design.md:88. N12:
  candidate-profile-design.md:99-100.
- No code does any of these: no brief stage or ledger table, no LinkedIn or JobSpy code.

**No agent-entry document leads to the direction.** CLAUDE.md, AGENTS.md, the three
skills, DEVELOPMENT.md and PRINCIPLES.md never name the direction document or its Not doing
list `[V2]`. The only links to it are SPEC:25, ARCHITECTURE.md:5 and ROADMAP.md:3-8, all
on-demand reads, and the SPEC paragraph that carries the link also calls the stages
optional (S:28-30). An agent that boots as instructed reads "SPEC ... Source of truth" and
is never told that N1-N13 is a test. No document ranks the direction against SPEC or
ARCHITECTURE, and ARCHITECTURE's ownership table disagrees with the direction's
(positioning spec:47-53).

**ROADMAP.md, merged with the direction in PR #299.**
- :26 "Steps 3 and 5 work today." Step 3 does not hold in the web (D6, D7). Step 5 holds
  only for a linked application and only in the web; MCP `shown` and `status=keep` still
  list an applied posting (D9, D12).
- :35 lists "human rescue" as shipped; BACKLOG.md:131-134 records that the web has none.
- :33, 66-68 put closure for the uncovered board types after the release;
  positioning spec:200-201 says priority goes to it first.
- :33 and PROGRESS.md:45-49 omit that workday, smartrecruiters, oracle and jobvite are
  closed by a per-id 404/410 recheck (`pipeline.py:592-642`).

**ARCHITECTURE.md.** :64-65 and the diagram at :24-25 call the stages "not the product's
judgment" and the screen "Optional"; the worker writes the final verdict (`db.py:427-430`).
:68-70 says the expiry recheck selects only `scored` / `notified`; it selects `new`
(`db.py:620-625`). :47-48 says the default MCP list hides a JEV skip; it also hides
`discarded`. :16 and :72-74 put the resume, rubric and preferences in the AI client; the
product stores the preferences and triage reads them (`schema:239-241`; `profile.py:124-140`).

**PRINCIPLES.md.** :37-38 "every filter fails open" (an unfinished evaluation ends
`not_evaluated`). :60-61 calls "every job buys a model call before it is visible" a smell,
the opposite of the direction's principle 4. :57-58 "Codex Luna/medium is selected" (the
default is ollama, `run.py:60`). :112-113, 216-217 "iCIMS deferred ... infeasible via
requests" (a plain-HTTP icims adapter ships). :115-116 against its own RETRY row at :191.
:162 "one `docker compose up`" and :140 "two containers" against a natively run worker.

**PROGRESS, BACKLOG, REJECTED.**
- PROGRESS.md:11-14: the only In-flight entry is epic #223, whose four slices are merged
  (432471c, c4ebcb7, dc1d629, 9279f97). It reads as a live claim.
- Already fixed: BACKLOG.md:65-72 (the `custom` chained detail call exists since 2f45e53;
  REJECTED.md:167-172 repeats it as an unmet reopen trigger); BACKLOG.md:58-60 (Workday has
  a pacer and a bounded 429 retry since 3e49bab); BACKLOG.md:22-23 (preferences are in the DB).
- REJECTED.md:107-109 names `--rescreen-screened` and `policy_sha` as the standing answer;
  the flag is gone. REJECTED.md:98-103 rejects run-observability tables and says the output
  is not kept; `worker_runs` keeps it. REJECTED.md:25 leaves ranking reopenable ("Reopen only
  with a held-out measurement"); the direction files N1-N3 under "Never". REJECTED.md has no
  LinkedIn entry.

**Design notes.**
- candidate-profile-design.md is implemented and still "approved". Three built decisions
  are what the direction now rules out: triage "if configured" and keep without it (:81,
  103); the separate 7-day window and the final `not_evaluated` (:84-89); five verdict
  values as the reader contract (:99-100). Its mitigation "discards stay visible in the
  Discarded bucket" (:141) names a web view that does not exist.
- runtime-settings-design.md (decided, nothing built): triage keeps a value `off` and
  defaults to it (:80-81, 117); its settings contain no age or window setting; the screen
  backend `none` remains and is not discussed. Built as written, it ships N8 and leaves N13.
- mcp-read-path-research.md (nothing built): no conflict; it defers the `list_jobs` shape
  to #258, where N12 has to be met. Its inventory is stale in five places (14 tools,
  removed filters `triage_status` / `jev`, removed tools `get_jev_profile` /
  `get_preferences`, "nine handlers, no GET route").

**Skills.** `onboard-me`: its table has a Step 9 (confirm) but the body ends at Step 8, "the
finish line", promising postings in Discovered Jobs; a profile seeded from `config.yaml` is
unconfirmed, so nothing is screened or listed (`run.py:303-311, 455`). It configures by
editing `config.yaml` and `.env`, writes a second profile file for the AI client, names a
"Watchlist" tab (the tab is Sources) and says "off is a fine answer" for triage (:223).
`onboard-board/SKILL.md:142-143` sets `enable_browser_sources` in the config file. Both
contradict "no file is edited" (ROADMAP.md:21).

**CLAUDE.md against AGENTS.md.** CLAUDE.md:4 says the delegation rule is the only intended
difference. Six more exist: the PreToolUse hook clause (CLAUDE.md:116-117 only); a Skills
section (AGENTS.md:78-89 only); the same-commit rule ("as applicable" in CLAUDE.md:40-43,
unqualified in AGENTS.md:40-41); the session-boot pointer (CLAUDE.md:13-14 only); a
different DEVELOPMENT.md summary; "Keep it that way." dropped. No factual sentence differs.
Wrong in both: "an AI client drives / orchestrates over MCP" (the worker schedules itself,
`run.py:947`; no MCP tool starts a pass or confirms a profile); "every session reloads"
SPEC, PROGRESS and CHANGELOG (against the read order in the same file); "real services are
wired only in `run.py`" (`mcp/server.py:634`).

**Contradictions between documents: 23.** Beyond those above: the read order
(DEVELOPMENT.md:17-19 against CLAUDE.md:11-14 against session-boot); the spec lifecycle
(DEVELOPMENT.md:48-51 "deleted in the PR that lands its work" against :100-103 "move its
Status to shipped" against CLAUDE.md:49-51 "no SHIPPED markers"); merge authority
(DEVELOPMENT.md:169 against :222 "Do not self-merge"); where open defects live
(CLAUDE.md:18-19 PROGRESS against CLAUDE.md:21-22 and BACKLOG.md:3-4).

### 6.9 Product, install and contributor documents

Source: `raw/s2-setup-docs.md`. 303 claims: 209 match, 58 differ, 5 gone, 19 undecidable,
12 host measurements not reproduced. By document (match / differ / gone): SPEC 1-424 and
2654-2919: 106 / 31 / 0 of 156; README 22 / 9 / 1 of 33; SETUP 30 / 5 / 2 of 39;
CONTRIBUTING 14 / 1 / 0 of 17; SECURITY 7 / 2 / 0 of 11; DEVELOPMENT 8 / 6 / 1 of 18;
apps/worker/README 19 / 4 / 1 of 25; apps/web/README 3 / 0 / 0 of 4.

**N and X, 38 paragraphs.**
- N8: SPEC:28-30, 141, 156-157, 173-177, and both diagrams (S:189-196, 233-240) end at the
  screen with no triage; README.md:11-12, 14, 16, 33, 57, 70, 102; SETUP.md:16, 17, 45-46,
  50, 63, 93; SECURITY.md:19-20; apps/worker/README.md:7, 10-13. The deployment files have
  the same shape: `deploy/ats-worker.service.example:73` has no `--jev`.
- N9: SPEC:37-38, 143-145; README.md:9-11, 16, 39-41 ("until a persistent delivery ledger
  exists").
- N7: SPEC:26-27. N1 (wording): SPEC:93, 106-108, 143-145 ("Personal-fit ranking"), 199.
  N13: SPEC:105, 156-157; README.md:64; SETUP.md:34-48, 93. N12: SPEC:31; SETUP.md:83-84.
  N5 (wording): SPEC:173.
- X4: SPEC:166 and 2687-2688 make LinkedIn an absolute non-goal. A tension with the
  direction's X4, not a violation; no code.

**Claims that send a reader to the wrong place.**
- `--screen-only` is presented as standalone screening (README.md:70-75; SETUP.md:50-56;
  SPEC:143, 267); the flag has no effect (`run.py:738-741, 816`). SPEC:269 "Quota refresh is
  disabled in this mode" is false (`run.py:334-338`).
- SETUP.md:48 "The web's All-jobs inventory lists every fetched posting": no such view.
- SETUP.md:86-87 `yoe-context.txt`; README.md:29-30 "the JEV profile";
  apps/worker/README.md:95-97 "explicit one-shot re-screen": all gone.
- apps/worker/README.md:22-27, 66 and README.md:31-32 describe the watchlist as living in
  `config.yaml` and read-only in the web; it is DB-owned and the Sources tab adds and removes.
- SPEC:103-104 "a requirement tried out during the review discards nothing": the fetch-time
  gate writes `discarded` before confirmation (D15).
- SPEC:2764-2765 "exposes no write tool"; SECURITY.md:25 lists three of the write areas.
- SPEC:2759-2762 "the CLI screen backends run tool-less": the flags enforce it for codex
  only (`screening/backends.py:144-152` against `:180-184`).
- SPEC:2855-2857: the worker's default DB path is "a symlink onto db/applications.db"; the
  symlink is untracked and nothing creates it. `schema.prisma:8-14` needs `DATABASE_URL`
  from an `apps/web/.env` that no file or document supplies, so the documented `make
  db-push` has an unstated precondition (not executed here).
- SPEC:2803, 2823 `UID=$(id -u) GID=$(id -g) docker compose up`: `UID` is read-only in
  bash, so only `GID` is passed.
- Every document says `python`; `Makefile:7` says the host ships `python3`.
- DEVELOPMENT.md:27 refers to a "(no test)" row; none exists (6.2).

**The next release, step by step: what today's files require that the target forbids**
(ROADMAP.md:14-26).
1. `docker compose up`: compose builds `./apps/web` from a checkout (no published image),
   has no worker service (`docker-compose.yml:129-132`), and the container never creates
   the schema (`apps/web/Dockerfile:62`), so the host needs Node and `prisma db push`. The
   worker needs host Python, a hand-edited systemd unit, and a host Ollama or a logged-in
   CLI. SPEC:159-160, 280-283 state the native worker as a design goal.
2. Setup in the web, no file edited: `config.yaml` must exist or the worker fails
   (`config.py:166-176`); the example file's boards and candidate block seed the DB unless
   edited; schedule, feeds and the browser switch are file-only; provider, models and keys
   are in `apps/worker/.env` and CLI flags; triage is a CLI flag; the `/api/v1` key is a
   root `.env` edit plus a restart.
3. See kept, cut and closed: a hand-run pass; the documented first command is
   `--fetch-only`, which evaluates nothing; per-posting cut reasons need MCP (D6).
4. MCP: a checkout path in every template, host Python with two requirements files, stdio
   on the same machine; a ChatGPT client needs a host tunnel.
5. Record an application: nothing extra in the web.

### 6.10 The 43 stage 1 leads after stage 2

Every lead was checked against the code by a zone scan or by the synthesizing session. None
was refuted.

- Confirmed as written: 1, 2, 3, 4, 6, 8, 9, 10, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22,
  24, 25, 26, 27, 29, 31, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42.
- Confirmed and wider: 11 (also DAILY_BRIEF.md:59-60, SECURITY.md:19-20, both design notes,
  the setup checklist and its test); 32 (also REJECTED.md:107-109, EVALUATION.md:16,
  SCORING C:658-659, mcp-read-path-research.md:61-73).
- Corrected (6.7): 5, 20, 28, 30, 43.
- Narrowed: 7 (a bounded retry, three attempts on one session; the 403 half is the open
  question, the 429 half is ordinary backoff); 23 (true in code, no visible effect on the
  live instance today).
- New in stage 2: D4, D14; the missing route from agent guidance to the direction (6.8);
  the closure-priority conflict between the direction and ROADMAP (6.8); the schema and
  `DATABASE_URL` preconditions of a clean install (6.9); README.md:87 and
  apps/worker/README.md:20 are both right about "11" (two different sets).

---

## 7. Questions for the operator

At most five per round. The settled direction is not reopened; each question is about a
case the direction leaves open, or about which of two approved documents wins. Answers go
to `DECISIONS.md`.

### Round 1 (put and answered 2026-11-30: all five as recommended; `DECISIONS.md` DEC-1 to DEC-5)

**Q1. Does the next release need a per-posting list of cut, in-progress and closed postings
in the web, and a web control that rescues a cut?**
Today the web lists kept postings only (`components/JobsView.tsx:46`;
`lib/job-actions.ts:179-181`), shows cuts as totals in the Activity funnel, and sends only
`skip` overrides (`JobsView.tsx:140`). A cut can be read per posting, and rescued, through
MCP or `/api/v1` only. ROADMAP.md:26 says step 3 works today and ROADMAP.md:35 lists human
rescue as shipped. The direction says every cut "is visible, and can be rescued by the
human" (spec:18) and N12 names the web. D6, D7, D15.
Recommendation: yes. The server side exists (`getJobPostings` accepts a stage;
`setTriageOverride(id, 'keep')` exists); the gap is a state filter on the table, the reason
on a cut row, and a restore button. Phase 3 grows from about 1-2 days to about 3-4.

**Q2. What is a posting's state when triage produced no verdict?**
Three cases exist in code. (a) Triage is not set up on the instance: a posting that passes
the requirements is the final `keep` (D1), and the unbuilt runtime-settings design keeps
`off` as the default (runtime-settings-design.md:80-81, 117). (b) Triage is set up and
cannot run on this pass (no key, endpoint down, invalid packs, limit or spend cap): the
posting stays `pending` and after 7 days is finalized `not_evaluated` and hidden (D4).
(c) Triage can never succeed on this posting (request too large): same ending (D5). The
direction settles (c): the posting is kept (spec:84-85). It does not say what "for good"
means, or what (a) and (b) are.
Recommendation: (a) setup is not complete without a triage provider; postings wait in
progress; the value `off` leaves the runtime-settings design. (b) the posting stays in
progress and is retried on later passes; nothing is finalized by the calendar. (c) "for
good" is a deterministic failure at once, or the same posting failing on three passes;
the posting is then kept with a stored reason that triage did not run.

**Q3. When an application is recorded without a link and a stored posting matches it,
should the product link them itself?**
A posting leaves the list only when linked (`lib/action-helpers.ts:86-87`); the web's own
application form and the CSV import create unlinked applications; S:2348 says "Nothing
links by itself". On the live instance 42 applications are all unlinked, 13 have a stored
posting at the same URL or the same company and title (11 by exact URL), and none of those
13 postings is currently kept and open. The direction says an applied posting leaves the
lists and the remaining set has "no application" (spec:78, 80-81). D12.
Recommendation: link automatically on an exact job-URL match, a stored fact that can be
undone by unlinking; leave the weaker tiers as suggestions. Do not exclude by match at read
time, which would give the remaining set a second definition.

**Q4. Should the feed keep dropping listings on the feed's own sponsorship label?**
`feed/prefilter.py:18-37` drops a listing labelled "Does Not Offer Sponsorship" or "U.S.
Citizenship is Required" before storage, for every candidate whatever the profile's work
authorization, with no stored reason and no counter of its own. The direction names three
scope settings (sources, title lists, age), files sponsorship under the requirements cut,
and rests that cut "on the posting's own text" (spec:38-41, 105-106). As built, a candidate
who needs no sponsorship loses these postings unseen, and a candidate who does cannot
rescue one. D14.
Recommendation: remove the sponsorship clause from the prefilter. Those listings are then
resolved and stored, and the requirements stage cuts them from the posting text with a
stored reason. The feed's `active` and category conditions stay: they are scope.

**Q5. Is `preselection/` still wanted as offline evaluation tooling?**
`preselection/` is 12 modules and about 9,000 lines. Outside itself and its tests it is
referenced only by three tools under `apps/worker/tools/`; nothing in the repo produces its
inputs; it sits inside the worker coverage source (`apps/worker/pyproject.toml:17, 27`).
The web carries an unmounted `components/preselection/AssessmentPanel.tsx` that renders
"{score} / 100", and its two Jest tests start `python3 -m ats_worker.preselection.view_cli`,
so web CI depends on the worker package. Separately, the live triage contract sits in
`ranking/native.py` (`jev.py:30`), which ranks nothing. `preselection/` was marked protected
on 2026-11-16, when the JEV work built on it; ranking was rejected after that.
Recommendation: delete `preselection/`, its three tools and the web panel (git keeps them),
and move `ranking/native.py` under a name that says what it does. If the tooling is still
wanted, then at least delete the web panel, the only code in the repo that renders a score,
rename `ranking/`, and take `preselection/` out of the coverage source.

### Round 2 (put 2026-11-30; Q7-Q10 answered as recommended, DEC-6 to DEC-9; Q6 answered with option A of the revised proposal, DEC-10)

**Q6. How deep does the vocabulary change go?**
The direction's words are requirements stage, triage stage, in progress, kept, cut, closed,
scope, remaining set. The code's are `screen` / `screening`, `jev`, `pending`, `keep`,
`discarded`, `skip`, `verdict`, `pipeline_status` (sections 2 and 3: 28 names with several
meanings, 20 meanings with several names).
First recommendation, withdrawn: surface-only renames, with a glossary mapping the
direction's words to code identifiers. The operator objected that this makes drift and
confusion worse. The objection holds, for three reasons the audit's own findings supply:
a mapping glossary is one more document to keep in step with the code; an agent works in
the code and would translate every sentence of every document; and the multiple places
that translate stored values into shown states are how the web, MCP and the funnel came to
disagree (D8, D9, D13). The cost argument for it was also wrong: phase 1 (settings in the
DB) and phase 3 (the state model) already owe a one-time data migration on the one existing
instance, so a rename adds little to it.

Measured 2026-11-30 over `apps/worker` and `apps/web`, source and tests, without
`preselection/` `[V2]`: `jev` 750 occurrences in 47 files against `triage` 560 in 61, so the
triage stage is already half renamed (`run.py` logs under both `[jev]` and `[triage]`);
`screen` 2,806 occurrences in 118 files against `requirement` 234 in 73, so the
requirements stage is `screen` almost everywhere; `discarded` 183 in 42; `pipeline_status`
279 in 53 (it goes with F7).

Revised proposal:
1. The rule is one word per concept, in code, stored values, MCP, the web and the
   documents. The glossary is a list of definitions, one term and one meaning each, with
   no column of synonyms.
2. Triage: finish the rename. `triage` is the stage everywhere; `jev` names only the
   provider (the model client), which is what S:954-955 already says.
3. States: phase 3 picks the words once, and the stored value, the MCP value and the label
   are the same word. The state is derived in one place.
4. Retired words are deleted with their code, not renamed (`score`, `fit`, `ranking`,
   `scored`, `notified`, `expired`, `removed`), and a small check in CI fails when one of
   them reappears in source or documents, the way the privacy guard works. That check, not
   a document, is what stops the drift.
5. The one expensive item is `screen`. The choice left for the operator: rename it to
   `requirements` in code as one mechanical change (an estimate of about a day, done after
   #257 has removed the 283 occurrences in the Python MCP source and those in its tests,
   with the table rename folded into the migration phase 3 already owes), or keep `screen`
   as the single defined engineering name for the
   requirements stage and fix only the places where it means something else (S:928 and
   S:1278 use it for the model call alone). The operator chose the rename (DEC-10).

**Q7. Closure for the board types absence does not cover: before the release or after?**
The direction's Consequences give it first priority (positioning spec:200-201);
ROADMAP.md:33, 66-68 puts it after the release. Live figures, 2026-11-30 `[V2]`: of the 754
postings in the remaining set, 137 are on board types that absence closes, 101 on board
types with a per-id recheck, and 516 (custom 479, phenom 26, icims 11) on board types that
nothing closes. The per-id recheck checked 500 postings over the last ten passes, closed 4
and was inconclusive on 485. Of 440 closed postings, 435 are on greenhouse, ashby, pinpoint
and lever.
Recommendation: ROADMAP's order stands and the direction's sentence is reworded. The
release is defined by install, the downstream contract and the state model; closure is
open-ended work per board type. The figures are recorded so the choice is made knowing
that "closed" today covers five of thirteen adapters in practice.

**Q8. Does the phenom retry stay?**
`fetch/phenom.py:34-63` `[V2]` retries a throttled search page up to three times on the same
session (2, 4, 8 seconds, or the `Retry-After` value capped at 30 seconds), and since
2026-07-31 treats an HTTP 403 in mid-pagination as a throttle; a 403 on the first page
still raises. N6 forbids rate-limit evasion; PRINCIPLES.md:115-116 lists "retry loops
against a 403/429" as a smell, and PRINCIPLES.md:191 files a 429 under RETRY. Workday has
the same kind of pacer (`fetch/_pacing.py:72-90`).
Recommendation: it stays. A bounded wait on the same identity is compliance with a rate
limit, not evasion; evasion is changing identity (user agent, session, address) or ignoring
what the server asked. One change follows from that definition: when `Retry-After` asks
for more than the cap, the board stops for this pass instead of being retried sooner than
asked. PRINCIPLES.md:115-116 is reworded to name unbounded or identity-changing retries.

**Q9. Is the screen backend `none` a choice the user can make?**
With `SCREEN_BACKEND=none` the requirements stage runs its code gates (location, title
gates) and extracts nothing from the posting text, so authorization, degree, clearance and
years are never checked (`screen_providers.py:75-76`). The runtime-settings design keeps
`none` in the list and does not discuss it. DEC-2 already makes a triage provider part of
setup.
Recommendation: no. One provider setting serves both stages and setup is incomplete
without it (ROADMAP.md:21 "AI provider"); `none` remains a value for tests and development
and is not offered in the web. A profile with no hard requirement still needs no model
call for the requirements stage; that is a stage with nothing to check, not an optional one.

**Q10. What happens to the `onboard-me` skill once setup is in the web?**
The skill configures the product by editing `config.yaml` and `.env`, writes
`personal_profile.txt` and `resume.txt` for the AI client, and runs the worker by hand
(`.claude/skills/onboard-me/SKILL.md:130-170, 206-245`). The next release says setup is
finished in the web and no file is edited (ROADMAP.md:21), and settings are decided to be
DB-only (#251). `onboard-board` is a separate case: it is needed until recipe boards can be
added without a checkout (#236, #239).
Recommendation: delete `onboard-me` when phase 1 lands; the web setup checklist is the
onboarding. If an interview led by the AI client is wanted, it is an example workflow like
the Daily Brief: an MCP prompt that calls `set_candidate_profile` and sends the user to the
web to confirm, built in phase 5 or not at all.

### Not asked, because the direction or round 1 already settles it

- `--fetch-only`, and age-out before the confirmation gate (D3): gone with DEC-2 and N13.
- REJECTED.md:25 leaves ranking reopenable: N1-N3 are "Never"; the reopen clause goes.
- BACKLOG.md:158-159: JobSpy is an aggregator (rejected) behind N6; the LinkedIn line
  becomes a pointer to X4. BACKLOG.md:152 (import by URL) becomes a pointer to X5.
- `score_detail` in MCP and the web: N1; removed from both surfaces (one live row).
- `source_state='unknown'`: 2,314 legacy rows, none kept; shown as not closed, never as a
  state.
- Where the glossary lives and whether the document system is simplified: proposals in
  stage 4.

---

## 8. Stage 3: classification

One row per finding. A finding groups the claims and leads that share one cause and one
disposition; the evidence column gives one anchor and the section that holds the rest.

- **Type:** the six types of the brief, `zombie` (dead and still present), `new-on-old`
  (live code that depends on a retired thing), `polysemy`, `doc-drift`,
  `implicit-invariant`, `agent-trap`; plus one added by the audit, `off-direction`: live,
  intended, documented behavior that the direction rules out. The six types have no place
  for it and it is the largest class by consequence.
- **Blocks:** `step N` is a step of the next release (ROADMAP.md:20-24); `agents` means
  future development by an agent or a person reading the documents.
- **Conf.:** H = the synthesizing session read the code, or two independent scans agree;
  M = one scan read both the document and the code; L = inferred, or the scan stated a limit.
- **Disposition:** keep, rename, migrate (change the code or data to the decided design),
  delete, rewrite (documents only), or pending with the open question.

### 8.1 Evaluation and the state model

| ID | Finding | Type | N/X | Blocks | Conf. | Disposition | Evidence |
|---|---|---|---|---|---|---|---|
| F1 | Keep without triage; triage is the CLI flag `--jev` | off-direction | N8 | steps 2, 3 | H | delete (DEC-2a) | `run.py:327, 350-353`; D1 |
| F2 | The 7-day evaluation window, `age_out`, the outcome `not_evaluated`; age-out runs before `--fetch-only` and the confirmation gate | off-direction | N13 | step 3 | H | delete (DEC-2, N13); the stored `not_evaluated` rows: migrate, left to the issue | `db.py:449-459`; `pipeline.py:733`; `run.py:283`; D2, D3 |
| F3 | `--jev` with no key, a dead endpoint or invalid packs: postings wait `pending`, then are hidden for good | off-direction, agent-trap | N13 | step 3 (a new user without a key loses every posting after 7 days) | H | migrate (DEC-2b) | `run.py:327, 377-380`; D4 |
| F4 | An oversized triage request is never retried and the posting is hidden | off-direction | N13 | step 3 | M | migrate (DEC-2c: kept, with a reason) | `jev.py:36, 191-192`; D5 |
| F5 | Five verdict values, seven web stages, the stage `other` | off-direction | N12 | step 3 | H | migrate to four states | `lib/job-stages.ts:15`; D8 |
| F6 | MCP: ten state-like fields, five filter vocabularies; `shown` and `status=keep` are not the remaining set | off-direction | N12 | step 4 | H | migrate, with #258 | `mcp/read_repository.py:250, 1174-1183`; D9 |
| F7 | `pipeline_status`: six of eight values have no writer, `removed` is guarded in seven places, the expiry recheck and the refresh still select `scored` / `notified`; `applied` is the one live use | zombie, new-on-old | N12 | step 3, agents | H | migrate: derive applied from `application_id`, then delete the column | `db.py:621, 628-630`; `schema:43`; 1.1, lead 29 |
| F8 | `source_state='unknown'`: a column default the worker never writes; shown as "Source state unknown" | zombie | N12 | step 3 | H | migrate: read as not closed, never shown as a state | `schema:55`; `components/JobDetailModal.tsx:139-141` |
| F9 | `triage_summary` holds the requirements result under the name triage (`candidate` = "retained for fit research"); `screen_summary.outcome`; the label "advisory" | polysemy, off-direction | N8, N12 | steps 3, 4 | M | delete both summaries in favor of state plus reason (#258, A18) | `lib/triage-summary.ts:10-15`; `mcp/server.py:52-57`; D10 |
| F10 | Funnel: scope drops and cuts share the key `removed`; stage `evaluated`; `open` ignores overrides and applications | off-direction | N11, N13 | step 3 | M | migrate | `mcp/intake_funnel.py:63, 96-125`; D13 |
| F11 | The setup checklist completes without triage and calls it optional | off-direction | N8 | step 2 | M | migrate (DEC-2a) | `components/Onboarding.tsx:68`; `lib/setup-actions.ts:21`; D11 |
| F12 | Screen backend `none`; a profile with no hard requirement gets an empty complete screen row | off-direction (weak) | N8 | step 2 | M | migrate (DEC-8: `none` is not offered in the web); the empty row: keep | `screen_providers.py:75-76`; `pipeline.py:879-892`; lead 13 |
| F13 | The fetch-time requirements gate cuts before the profile is confirmed; S:103-104 says it discards nothing | doc-drift | - | step 2 | H | keep the gate (rescuable after DEC-1); rewrite the sentence | `pipeline.py:160`; `run.py:235-238, 303`; D15 |

### 8.2 Visibility, rescue and tracking

| ID | Finding | Type | N/X | Blocks | Conf. | Disposition | Evidence |
|---|---|---|---|---|---|---|---|
| F14 | The web lists kept postings only | off-direction | N12 | step 3 | H | migrate (DEC-1) | `components/JobsView.tsx:46`; D6 |
| F15 | The web cannot rescue a cut | off-direction | spec:18 | step 3 | H | migrate (DEC-1) | `components/JobsView.tsx:140, 148-150`; D7 |
| F16 | An applied posting leaves the list only when linked; MCP lists applied postings even then | off-direction | spec:78, 80-81 | step 5 | H | migrate (DEC-3; the MCP half with #258) | `lib/action-helpers.ts:86-87`; D12 |
| F17 | `pipeline_status='applied'` if and only if `application_id` is set, and one application has at most one posting: held by three functions, by no constraint | implicit-invariant | - | agents | M | migrate with F7; add the constraint | `lib/job-actions.ts:378-385`; `lib/action-helpers.ts:83-87`; `schema:29, 47-48` |
| F18 | The worker never reads `job_triage_overrides`: a posting the human skipped is still screened and triaged | implicit-invariant | - | - | M | keep; state it in SPEC | `schema:122` |

### 8.3 Scope and sources

| ID | Finding | Type | N/X | Blocks | Conf. | Disposition | Evidence |
|---|---|---|---|---|---|---|---|
| F19 | The feed drops on the feed's sponsorship label | off-direction | nearest N11 | promise 2 | H | delete (DEC-4) | `feed/prefilter.py:18-37`; D14 |
| F20 | phenom retries an HTTP 403 and 429; `Retry-After` is capped at 30 s | off-direction (candidate) | N6 | - | H | keep (DEC-7); migrate one rule: a `Retry-After` above the cap stops the board for the pass | `fetch/phenom.py:34-63` |
| F21 | Closure: absence on five board types; a per-id recheck on four that is inconclusive 97% of the time; nothing on phenom, icims, custom, browser; SmartRecruiters uses opposite rules on two paths | implicit-invariant | promise 3 | step 3 ("what closed") | H | keep for the release (DEC-6); the work is after the release | `db.py:127-157`; `pipeline.py:584-642`; Q7 figures |
| F22 | Five adapters return no posting date; the scrape day stands in | implicit-invariant | N13 (the age rule runs on the wrong date) | - | M | keep; state it where `max_age_days` is documented | `db.py:86`; lead 28 |
| F23 | A failed feed download fails the whole pass; the feed's per-board path stores postings unvalidated; SPEC says every item is wrapped | implicit-invariant, doc-drift | - | reliability of an unattended install | M | migrate (wrap and validate) | `pipeline.py:359, 461`; S:1340-1341, 1400-1403 |
| F24 | The watchlist is re-seeded from `config.yaml` whenever the table is empty; the file must exist; a seeded profile is unconfirmed | new-on-old | - | step 2 | H | delete with #252-#255 (settings are DB-only) | `run.py:216-218, 455`; `config.py:166-176`; lead 36 |
| F25 | Workday has a pacer; SPEC and BACKLOG say phenom is the only adapter with one | doc-drift | - | agents | M | rewrite | `fetch/_pacing.py:72-90`; S:612-613; BACKLOG.md:58-60 |

### 8.4 Score and ranking residue

| ID | Finding | Type | N/X | Blocks | Conf. | Disposition | Evidence |
|---|---|---|---|---|---|---|---|
| F26 | `score_detail`: returned raw and parsed by MCP `get_job`, advertised by `list_ats_records`, `legacy_screen_evidence`, `fit_freshness`, the web modal's legacy block, one writer left in `--refresh-unscored` | zombie | N1 | step 4 | H | delete: the surfaces first, then the refresh path and the column | `mcp/read_repository.py:724-726, 1310`; `db.py:685`; leads 2, 30 |
| F27 | `preselection/`, its three tools, the unmounted web panel | zombie | N1, N3 | agents, CI | H | delete (DEC-5) | 1.6; leads 1, 5, 6 |
| F28 | The live triage contract sits in `ranking/native.py` | new-on-old, polysemy | N3 | agents | H | rename (DEC-5) | `jev.py:30` |
| F29 | The pack answer type `score` is accepted and its number stored | zombie | N2 | - | M | delete the type | `ranking/native.py:142, 244`; lead 3 |
| F30 | Fit-scorer names on live code: `ScoreError`, `SCORE_C_*`, `--refresh-unscored`, the no-op `--screen-only`, `_job_block(include_location=False)`, comments naming `run_score` | zombie, agent-trap | N1 (wording) | agents | M | delete what is retired, rename the rest in code (DEC-10; A04) | `screening/errors.py:15`; `screening/prompts.py:22-24`; `run.py:738-749` |
| F31 | The `daily_brief` prompt lists `status=shown`, which includes in-progress and unevaluated postings | agent-trap (for an AI client) | - | step 4 | M | migrate with #258 to the remaining set; its "Rank by" line is the client's work and stays | `mcp/server.py:91-97` |

### 8.5 Legacy and one-shot code

| ID | Finding | Type | N/X | Blocks | Conf. | Disposition | Evidence |
|---|---|---|---|---|---|---|---|
| F32 | `migrate_profile.py` reads two tables that are in no schema; `jev.policy_sha` and `RULE_VERSION` exist only for it | zombie | - | agents | H | delete | `migrate_profile.py:65-68, 110`; `jev.py:37, 69-75` |
| F33 | Every pass first checks for a finished one-time migration (`needs_evaluate_once_migration`) | new-on-old | - | agents | M | delete with F2 once no instance is on the old shape (the live one is migrated) | `run.py:199-200`; `db.py:433-446` |
| F34 | Three manual `.mjs` migrations ship in the web image; `seed-dev.mjs` lists categories that differ from `constants.ts` | zombie | - | - | H | delete the three scripts; fix the seed list; `legacy-statuses.json`: keep (the CSV import reads it) | `apps/web/Dockerfile:49`; 1.12 |
| F35 | Dead code: `db._update`, `_UPDATABLE_COLUMNS`, the column `pipeline_error`, `LOW_CONTEXT_MAX_DESCRIPTION_LENGTH` on both sides, the web filter keys `sort` and `screenOutcome`, audit text for two dropped tables, the unreachable skip reason `no_profile` | zombie | - | agents | M | delete | `db.py:790-803`; 1.12 |
| F36 | Ten rules are implemented twice, in Python for MCP and TypeScript for the web; one pair is pinned by a shared fixture | implicit-invariant | - | step 4 | M | delete the Python side with #257 | 1.13 |

### 8.6 Vocabulary

| ID | Finding | Type | N/X | Blocks | Conf. | Disposition | Evidence |
|---|---|---|---|---|---|---|---|
| F37 | 28 names carry several meanings: triage (three), verdict (six), removed, expired, closed, new, keep, skip, status, gate, window | polysemy | N12 where user-facing | agents | H | glossary (DRAFTS 2); renamed in code as well (DEC-10; A15, A17) | section 2 |
| F38 | "Profile" is ten things and "preferences" three | polysemy | - | agents | M | glossary; three of the ten go with F27 and F32 | 1.5 |
| F39 | 20 meanings have several names | polysemy | - | agents | M | glossary: one preferred term each, the direction's | section 3 |

### 8.7 Documents

| ID | Finding | Type | N/X | Blocks | Conf. | Disposition | Evidence |
|---|---|---|---|---|---|---|---|
| F40 | No agent-entry document names the direction or its Not doing list | agent-trap | all | agents | H | rewrite CLAUDE.md, AGENTS.md, session-boot (stage 4) | 6.8 |
| F41 | A stage is called optional, or the AI client the judge, in about 60 paragraphs across SPEC, README, SETUP, ARCHITECTURE, PRINCIPLES, PROGRESS, SECURITY, CLAUDE.md, AGENTS.md, the skills, DAILY_BRIEF and two design notes | off-direction (documents) | N8 | step 2 (a reader sets up without triage) | H | rewrite | 6.8, 6.9 |
| F42 | The Daily Brief is treated as product work: an acceptance checklist and run record, a delivery-ledger limitation, backlog items | off-direction (documents) | N9 | - | H | rewrite DAILY_BRIEF.md as an example; delete the ledger and acceptance items | DAILY_BRIEF.md:121-168; PROGRESS.md:52-53; BACKLOG.md:148, 152-153 |
| F43 | "Every open job the candidate can actually get" with no source qualifier | off-direction (documents) | N7 | - | H | rewrite | S:26-27; PROGRESS.md:3-4 |
| F44 | The traceability table: 10 rows differ or are gone, 17 have an untested clause, the "(no test)" marker is never used, 12 rows pin behavior the direction rules out, 3 specify finished migrations | doc-drift, agent-trap | N8, N11-N13 | agents | M | rewrite the rows; stage 4 proposes whether the table stays hand-kept | 6.2 |
| F45 | SPEC outside section 9 (sections 1-8 and 10-14): 94 claims differ or are gone; history is narrated in about 30 places; two finished migrations are specified in full | doc-drift | - | agents | M | rewrite; stage 4 proposes how much of section 7 stays | 6.4, 6.9; S:902-918, 939-952 |
| F46 | SPEC section 9, the contract: 23 claims differ or are gone; rescue is stated three ways; "errs toward KEEP on any provider failure"; "Every outcome is advisory" | doc-drift, agent-trap | N8 | agents | H | rewrite together with the phase 3 code | 6.4, 6.5 |
| F47 | SCORING.md describes the world before #225 and puts JEV out of scope, while CLAUDE.md sends JEV work to it | doc-drift, agent-trap | - | agents | M | rewrite sections 2, 4 and 5; say where the triage contract lives | 6.4 |
| F48 | EVALUATION.md: a policy-hash re-queue, the JEV profile, a self-test on a fresh clone, a Daily Brief check row, preselection rows | doc-drift | N9 | agents | M | rewrite | 6.4 |
| F49 | ARCHITECTURE.md: the title, the ownership table, "not the product's judgment", the expiry recheck, the default MCP list, the owner of the resume and preferences | doc-drift, off-direction (documents) | N8, N9 | agents | M | rewrite (phase 5 names it) | 6.8 |
| F50 | PRINCIPLES.md: principle 4, "every filter fails open", the smell at :60-61 that is the opposite of the direction's principle 4, the selected screen model, iCIMS, the retry smell, the topology, LinkedIn, "the alert" | doc-drift, off-direction (documents) | N5, N8, N13, X4 | agents | M | rewrite (phase 5 names principle 4); the retry line per DEC-7 | 6.8 |
| F51 | README, SETUP and the worker README: `--screen-only`, an All-jobs inventory, `yoe-context.txt`, the JEV profile, a one-shot re-screen, the watchlist as a file, `python` | doc-drift | N8, N9, N13 | steps 1, 2 | M | rewrite at phases 1 and 5 | 6.9 |
| F52 | PROGRESS, BACKLOG, REJECTED: a merged epic listed as in flight; three backlog entries already fixed; a removed flag as the standing answer; a reopen clause for ranking; JobSpy and import-by-URL | doc-drift | N6, N9, X4, X5 | agents (the claim registry) | M | delete or rewrite each entry | 6.8 |
| F53 | Design notes: candidate-profile is "approved" with every slice merged and three decisions superseded; runtime-settings defaults triage to `off` and has no age setting; mcp-read-path lists removed tools | doc-drift, agent-trap | N8, N12, N13 | steps 2, 4 (an agent building #252 as written ships N8) | M | rewrite: runtime-settings is amended before #253 starts (DEC-2a, DEC-8); candidate-profile: delete; mcp-read-path: refresh the inventory before #257 | 6.8 |
| F54 | ROADMAP.md: "Steps 3 and 5 work today"; human rescue "shipped"; the size of phase 3; closure order against the direction | doc-drift | - | planning | H | rewrite (DEC-1); the closure order stands and the direction's sentence is reworded (DEC-6) | ROADMAP.md:26, 33, 35, 52 |
| F55 | CLAUDE.md and AGENTS.md: six undeclared differences; "an AI client drives over MCP"; "every session reloads"; "real services are wired only in `run.py`"; where enums and open defects live | doc-drift, agent-trap | N8 | agents | M | rewrite (stage 4 drafts both) | 6.8 |
| F56 | The document system disagrees with itself on the read order, the life of a design note, who may merge, and which document outranks which | agent-trap | - | agents | M | stage 4 proposal | 6.8 |
| F57 | Skills: `session-boot` says the AI client owns primary judgment; `onboard-me` sets up by editing files, stops before the confirm step and says triage off is fine; `onboard-board` sets a config flag | agent-trap, off-direction | N8 | step 2 | M | rewrite session-boot; delete onboard-me when phase 1 lands (DEC-9); onboard-board: keep until #239 | 6.8 |
| F58 | Comments that state what the code does not do: `schema.prisma:42, 43, 46, 174-184, 192, 208-212`; `apps/web/Dockerfile:47`; `jev.py:7-8`; `config.yaml.example:9-13, 101, 124-125`; the `get_ats_overview` docstring; the MCP text that puts Confirm in Settings | doc-drift | - | agents | M | rewrite | 6.4; `raw/s2-spec-mcp-web-data.md` |
| F59 | Security statements: "the CLI screen backends run tool-less" is enforced for codex only; "exposes no write tool"; SECURITY.md lists four of six residuals | doc-drift | - | - | M for the documents; L for what the claude CLI exposes | rewrite; the claude-code flag: pending a check | `screening/backends.py:144-152, 180-184`; S:2759-2765 |

### 8.8 Install and first run

| ID | Finding | Type | N/X | Blocks | Conf. | Disposition | Evidence |
|---|---|---|---|---|---|---|---|
| F60 | Compose has no worker service; SPEC states the native worker as a goal | off-direction (against the release target) | - | step 1 | H | migrate (phase 1) | `docker-compose.yml:129-132`; S:159-160 |
| F61 | The web container never creates the schema; a clean install needs host Node, `prisma db push` and a `DATABASE_URL` no file supplies; the worker's default DB path is an untracked symlink | implicit-invariant | - | step 1 | M (not executed) | migrate (phase 1) | `apps/web/Dockerfile:62`; `schema.prisma:8-14`; S:2855-2857 |
| F62 | Settings live in `config.yaml`, `.env` and CLI flags: schedule, feeds, the browser switch, provider, models, keys, `--jev`, the `/api/v1` key | new-on-old | - | step 2 | H | migrate (#251-#255) | 1.9; 6.9 |
| F63 | MCP is a stdio process started from a checkout with host Python | - | - | step 4 | H | migrate (#256, #257) | `mcp/__main__.py`; 6.9 |
| F64 | The daemon runs no pass at launch and the documented first command is `--fetch-only` | agent-trap | - | step 3 | M | migrate (phase 4) | 6.9 |
| F65 | The worker coverage floor fails locally unless `requirements-mcp.txt` is installed, which `make setup` does not do; the documented `UID=$(id -u)` prefix does nothing in bash | implicit-invariant, doc-drift | - | agents | M | fix the Makefile or the text | `apps/worker/pyproject.toml:24-26`; `Makefile:23`; S:2803 |

### 8.9 Other implicit invariants

| ID | Finding | Type | N/X | Blocks | Conf. | Disposition | Evidence |
|---|---|---|---|---|---|---|---|
| F66 | Two passes never overlap: the lock is taken in `main()` only, and `start_pass` marks every running row abandoned on that assumption | implicit-invariant | - | agents | M | keep; pin with a test | `run.py:895-896`; `db.py:857-862` |
| F67 | The funnel join assumes a pass's inserts carry the pass's `started_at` as `created_at` | implicit-invariant | - | agents | M | keep; pin with a test | `run.py:173, 205`; `db.py:87` |
| F68 | Verdict and status vocabularies are plain strings; "the worker issues no DDL" is a convention | implicit-invariant | - | agents | M | keep | `schema.prisma:43-44` |
| F69 | "Every pass leaves exactly one `worker_runs` row": a pass that raises before the insert leaves none, so a broken profile is invisible in the pass record | implicit-invariant, doc-drift | principle 5 | step 3 | M | migrate (insert the row first) or rewrite the sentence | `run.py:199-205`; S:2511-2514 |
| F70 | `backfill_descriptions.py` rewrites `description` without updating the content hash | implicit-invariant | - | - | L (stage 1 scan only) | pending a check | 1.12 |

### 8.10 Totals

70 findings. By leading disposition, after DEC-6 to DEC-9: migrate 21, rewrite 20
(counting F65), delete 14, keep 8, glossary 3, rename 2, one left to a stage 4 proposal
(F56), one pending a check (F70). F59 carries a second check. DEC-10 settles the depth of
F9, F30 and F37: one word per concept, in code as well. Each finding's issue is in
`ISSUES.md`. `off-direction` is the type of 22 findings, in 8.1-8.3, 8.7 and
8.8; each is live code or current text that matched the product before the 2026-11-28
revision.
