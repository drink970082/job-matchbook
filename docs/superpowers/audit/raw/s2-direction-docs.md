# Stage 2: direction, ownership, status and agent-guidance documents against code

Scope: docs/ARCHITECTURE.md, PRINCIPLES.md, DAILY_BRIEF.md, PROGRESS.md, BACKLOG.md,
REJECTED.md, ROADMAP.md; CLAUDE.md and AGENTS.md; the three skills under .claude/skills/
(.agents/skills is a symlink to that directory); the three design notes under
docs/superpowers/specs/; and the code-facing claims inside the direction document (lines
90-96, 194-201). Tree: origin/main fa6db1d. Read-only; nothing was run except greps, `git
log`, `git tag` and `diff`.

Conventions
- `W/` = apps/worker/ats_worker/, `WEB/` = apps/web/src/, `SK/` = .claude/skills/,
  `SPECS/` = docs/superpowers/specs/, `schema` = apps/web/prisma/schema.prisma,
  `positioning` = SPECS/2026-11-20-elimination-filter-positioning.md.
- Status values. Claims: MATCH, DIFFERS, GONE, UNDECIDABLE. PROGRESS and BACKLOG entries:
  STILL TRUE, ALREADY FIXED, PARTLY FIXED, UNDECIDABLE. Design-note decisions: BUILT,
  PARTLY BUILT, NOT BUILT, SUPERSEDED (by the direction; "built" or "not built" is added).
- "grep: none" means a search over W/ and WEB/ (py, ts, tsx) returned nothing.
- Quotes are transliterated to ASCII (accents, dashes and section signs replaced).
- A status is a statement about the code. A claim can MATCH the code and still violate the
  direction; the N/X column carries that.

Files not opened, by rule: apps/worker/resume/ (the two `.example` files are confirmed by
`ls` only), config.yaml, .env, db/.

---

## 1. docs/ARCHITECTURE.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| A1 | 1 | Title: "ATS tools with AI-assistant judgment" | DIFFERS | W/db.py:427-430, 519-522, 602-603 | N8 | The worker writes and stores the verdict itself. |
| A2 | 3-7 | Product owns collection, elimination, tracking; AI assistants consume the remaining set over MCP | MATCH | W/pipeline.py:827-939; W/mcp/server.py:181-250 | | MCP default list is `shown`, not the remaining set: it includes pending, not_evaluated and applied postings (W/mcp/read_repository.py:250, 1179-1183). |
| A3 | 11 | Column header "AI assistant (ChatGPT / Daily Job Brief)" | UNDECIDABLE | no code | N9 | Framing only. |
| A4 | 13 | Scheduled board/feed collection, official URLs, full JD storage | MATCH | W/run.py:235-269, 947; W/db.py:43-53 | | |
| A5 | 13 | AI side: supplemental web discovery outside the watchlist | UNDECIDABLE | no code | | Client behavior. |
| A6 | 14 | Evidence: identity, source text, timestamps, availability, data quality | MATCH | schema:33-64, 158-169 | | |
| A7 | 15 | Every removal carries its reason and can be overridden | DIFFERS | W/db.py:449-459; WEB/components/JobsView.tsx:140; WEB/lib/job-actions.ts:402-433 | N11, N13 | `not_evaluated` hides a stored posting with no reason row. The web sends only `skip`; a `keep` override needs MCP or the API. |
| A8 | 16 | One candidate profile in the DB: scope, requirements, background, preferences | MATCH | schema:227-249; W/profile.py:82-140 | | |
| A9 | 16 | AI side owns "Resume and recommendation rubric" | DIFFERS | schema:237-241; grep personal_profile, resume.txt: none | N8 | The product stores background and preferences; no code reads a resume file. Contradicts line 72-74 and the left cell of the same row. |
| A10 | 17 | Delivery: none from the worker | MATCH | grep telegram, smtp, webhook: none | | |
| A11 | 17 | AI side: "Daily recommendation and notification workflow" | UNDECIDABLE | no code | N9 | |
| A12 | 18 | Tracking includes backups | DIFFERS | Makefile:11-13 (no backup target); W/migrate_evaluate_once.py:56-64 | | Only the one-time migrations take a backup. |
| A13 | 24 | Diagram: "Optional hard-requirements screen" | DIFFERS | W/run.py:328-333 | N8 | The screen runs in every confirmed pass that is not `--fetch-only`. |
| A14 | 25 | Diagram: "Optional JEV keep/skip filter" | MATCH | W/run.py:327, 781 | N8 | True of the code; forbidden by the direction. |
| A15 | 29, 32 | Diagram: "AI assistant judgment and Daily Brief"; resume and preferences feed the chat | DIFFERS | schema:239-241; W/profile.py:133-140 | N8, N9 | Preferences feed triage inside the product. |
| A16 | 39 | Web and native worker share SQLite with WAL; Prisma owns DDL | MATCH | W/db.py:33-37; docker-compose.yml:129-132; grep CREATE/ALTER/DROP TABLE in W/: none | | |
| A17 | 40-42 | Pass is fetch -> screen, plus triage under `--jev`; caps; extract backend; no fit scorer, no Telegram | MATCH | W/run.py:145, 781-793; W/pipeline.py:742-798 | N8 | Omits feed, expire, age-out and the confirmation gate (W/run.py:244-311). |
| A18 | 43-45 | Screening and JEV rows are separate from pipeline_status; a `new` posting can carry a disqualification or verdict | MATCH | W/db.py:98-99, 519-522, 602-603 | N12 | Never names `job_postings.verdict`, the stored reader contract (schema:44). |
| A19 | 45 | Missing facts and provider errors are not evidence of eligibility | MATCH | W/mcp/server.py:192-196 | | A screen with no extracted fact still settles `keep` (W/pipeline.py:888-892; W/db.py:521-522). |
| A20 | 46-47 | MCP: bounded read tools on a read-only SQLite connection; text in chunks; `ATS_API_KEY` adds write tools through the web | MATCH | W/mcp/read_repository.py:810, 819; W/mcp/server.py:257-266, 387-388; W/mcp/write_client.py:52-58 | | |
| A21 | 47-48 | `list_jobs` hides a current JEV skip on a still-new posting by default | DIFFERS | W/mcp/read_repository.py:250, 1179-1180 | N12 | It hides effective status `skip` or `discarded`, override included. |
| A22 | 49-52 | `/api/v1`: loopback, two bearer keys, 503 with no key, same server actions, actor shown "via MCP" | MATCH | WEB/lib/api-v1.ts:13-25; docker-compose.yml:30; WEB/components/ActivityTab.tsx:152 | | One handler is a GET at read scope (WEB/app/api/v1/link-suggestions/route.ts:7-8), so "write API" is not exact. |
| A23 | 52-54 | Web is read-only except Applications, Settings, "Not interested", Sources add/remove | MATCH | WEB/components/JobsView.tsx:118-155; WEB/components/AppShell.tsx:6-12 | | Also writes: Mark applied and link from Jobs, and the Confirm button (WEB/lib/profile-actions.ts:28-38). |
| A24 | 54 | "the rest of epic #152 is #157" | DIFFERS | git e72c39b (#157), 432471c (#224) | | #157 is merged. |
| A25 | 58-60 | Query eligibility must not depend on a model verdict; a skip is hidden, never deleted, stays listable | DIFFERS | WEB/lib/job-actions.ts:140-142, 179-181; W/mcp/read_repository.py:1181-1183 | N8 | True for MCP. The web lists a posting only when its stage is `keep`. |
| A26 | 60-62 | Fetch-time candidate/title filters run before any model; changing the screen restores nothing | MATCH | W/pipeline.py:157-163; W/db.py:52 | N11 | "excluded during intake" covers both an unstored scope drop and a stored cut. |
| A27 | 64-65 | "Optional assistance. The screen and JEV are bounded assistants, not the product's judgment." | DIFFERS | W/db.py:427-430; WEB/lib/job-actions.ts:142 | N8 | Direct violation. |
| A28 | 68 | Conflict handling does not generally update stored JDs | MATCH | W/db.py:52, 100-108 | | |
| A29 | 68-70 | Expiry recheck selects only scored/notified rows, so a `new` posting is not proof of open | DIFFERS | W/db.py:620-625; W/db.py:50; W/db.py:150-157 | | The recheck selects `new` (plus two values nothing writes); absence also closes five board types. |
| A30 | 72-74 | Preferences are defined by task instructions or a profile document in the AI client | DIFFERS | schema:239-241, 244; W/profile.py:124-140; W/mcp/server.py:371-381 | N8 | The product holds versioned preferences and its triage reads them. |
| A31 | 76-78 | A scheduled task can provide a daily brief | UNDECIDABLE | no code | N9 | |
| A32 | 78 | The worker starts a pass at 20:00 America/New_York | UNDECIDABLE | W/run.py:647-654, 672, 706-712; W/config.py:43 | | Slots come from `schedule_hours` and the host time zone. The default (24) gives 00:00 only. |
| A33 | 79 | No persistent recommendation-delivery ledger (#95) | MATCH | schema (no such model) | N9 | Written as a missing piece with an issue number. |
| A34 | 80 | Application history is the source of truth even without posting links | MATCH | WEB/lib/job-actions.ts:259-260 | | |
| A35 | 86 | Write paths record actor (web / mcp) | DIFFERS | W/run.py:455; schema:245 | | The profile row also takes `config` and `migration`. |
| A36 | 86-87 | Health alerts stay distinct from job recommendations | UNDECIDABLE | grep: none | N5 | Neither exists. |

## 2. docs/PRINCIPLES.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| P1 | 21-22 | A board joins the watchlist only when the operator asks; Mark Applied is a human click | DIFFERS | W/run.py:216-218; W/mcp/server.py:435-449 | | The watchlist is seeded from config.yaml whenever the table is empty; `mark_job_applied` is an AI-client write. |
| P2 | 24 | Smell: "auto-sending anything beyond the alert" | GONE | grep telegram, smtp, webhook: none | N5 | No alert exists. |
| P3 | 26-28 | "ChatGPT may make contextual career judgments" | UNDECIDABLE | no code | N8 | Names one client. |
| P4 | 31-33 | Location gate is `resolve_location` + pycountry; the model extracts, code decides; internship gate is a title match | MATCH | W/screening/location.py:607-611; W/screening/engine.py:59-67, 333-390, 621 | | |
| P5 | 37-38 | Every filter fails open: ambiguous or unparseable input is kept | DIFFERS | W/db.py:449-459, 552-554; WEB/lib/job-actions.ts:142 | N13 | An unfinished evaluation ends `not_evaluated`, which the web does not list. |
| P6 | 40-41 | "a spurious alert costs one click (discard/reopen exist for exactly this)" | GONE | WEB/components/JobsView.tsx:132-155 | N5 | No alert; no discard or reopen control (only "Not interested" and its Undo). |
| P7 | 42-44 | Screen parse failure keeps; unresolved location keeps; US state wins a name collision | MATCH | W/screening/engine.py:343-344; W/screening/location.py:106-111, 597-604 | | |
| P8 | 48 | Title: "Cheap optional assistance" | DIFFERS | W/run.py:328-333 | N8 | |
| P9 | 49-50 | Keep discovery and evidence access independent of any model verdict | DIFFERS | WEB/lib/job-actions.ts:140-142, 179-181 | | The web shows a posting only after verdict `keep`. |
| P10 | 56-57 | Pass is fetch -> screen, plus the optional JEV filter capped by `--jev-max-usd`; fetch-only stops before the screen | MATCH | W/run.py:292-296, 781-793 | N8 | |
| P11 | 57-58 | Codex Luna/medium is selected for screening | DIFFERS | W/run.py:60, 188; W/screen_providers.py:66-68 | | The code default is `ollama`. This is the operator's deployment. Contradicts CLAUDE.md:128. |
| P12 | 58-59 | No fit scorer; MCP exposes facts and separate assessment state | MATCH | W/mcp/server.py:50-63 | N1 | Residue: `get_job` still returns legacy `score_detail` (W/mcp/read_repository.py:724-726). |
| P13 | 60-61 | Smell: making every job buy a model call before it is visible | DIFFERS | WEB/lib/job-actions.ts:142 | N8, N13 | The code does this in the web. The direction's principle 4 requires triage on every stored posting. |
| P14 | 69-73 | Failures land in `feed_unresolved`, with reasons; collapse warning; `list_sources` groups them; Sources tab shows board health | MATCH | W/pipeline.py:323, 358, 552-557; W/mcp/server.py:337-356; W/db.py:203-233 | | |
| P15 | 81-84 | Every stage isolates each item; `provider_error` rows are retried next pass | MATCH | W/pipeline.py:206, 773-787, 857-870 | | `request_too_large` is never retried (W/db.py:552-554). |
| P16 | 94-98 | pycountry accepted; Playwright in its own requirements file, confined to fetch/browser.py, off by default | MATCH | W/fetch/browser.py:94, 111; W/run.py:224-232 | | Core deps also include bs4, jsonschema and geonamescache (apps/worker/requirements.txt:2, 6, 12). |
| P17 | 102-106 | Company-owned sources; a wall that needs a CAPTCHA, login or rate-limit evasion is deferred | MATCH | W/fetch/browser.py:77-97; grep captcha, proxy in W/fetch: none | | |
| P18 | 110-111 | "LinkedIn/Indeed scraping is a section 4 non-goal" | DIFFERS | grep linkedin in W/: none | X4 | No code. The direction makes LinkedIn an exploration candidate, not a non-goal. |
| P19 | 111-112 | fetch/browser.py uses playwright-stealth and clears Citadel's Cloudflare interstitial | MATCH | W/fetch/browser.py:77-97 | | |
| P20 | 112-113 | "iCIMS deferred after recon proved a bot wall" | DIFFERS | W/fetch/icims.py:1-9, 91; W/fetch/__init__.py:24; W/config.py:35-36 | | A plain-HTTP icims adapter ships and is watchlist-capable. |
| P21 | 113-114 | Greenhouse embed-token dropped with the reason recorded | MATCH | W/feed/resolve.py:67-70; docs/REJECTED.md:173-175 | | |
| P22 | 115-116 | Smell: "retry loops against a 403/429" | DIFFERS | W/fetch/phenom.py:34-48, 134-151; W/fetch/_pacing.py:72-90 | N6 | Bounded retry on 429 exists in two adapters; phenom also retries 403. Line 191 of the same file prescribes RETRY for 429. |
| P23 | 118-124 | Prisma owns the schema; no worker DDL; CI drift guard; `make check-schema` | MATCH | .github/workflows/ci.yml:39; Makefile:68-69 | | |
| P24 | 128-133 | run.py is the only place that knows about secrets and services; `now` is injected | DIFFERS | W/mcp/write_client.py:52-58; W/mcp/server.py:634; W/usage.py:216, 302, 412; W/doctor.py:176 | | Holds for pipeline modules. The MCP server, usage and doctor wire themselves. |
| P25 | 138-144 | WAL and busy_timeout; DB on the main thread; db mounted as a directory | MATCH | W/db.py:33-37; W/pipeline.py:434-437; docker-compose.yml:51 | | |
| P26 | 140 | "two containers co-write one file DB" | DIFFERS | docker-compose.yml:129-132 | | One container (web) and a native worker. |
| P27 | 148-154 | Private paths are gitignored; the screen prompt marks JD text as data | MATCH | .gitignore:3, 20-25; W/prompts/screen.txt:2 | | |
| P28 | 158-159 | No auth; no cloud beyond the three external APIs | DIFFERS | WEB/lib/api-v1.ts:13-25; W/run.py:384; W/feed/simplify.py; W/usage.py | | Bearer keys exist. "Three" has no countable referent today. |
| P29 | 162 | "one `docker compose up`" | DIFFERS | docker-compose.yml:129-132; Makefile:80 | | Compose starts web and autoheal only. |
| P30 | 193-199 | Fail-loud and circuit-break examples: unknown config keys, `save_screening`, `unknown_charge`, breaker at 5 failures | MATCH | W/config.py:239-249; W/db.py:479-480; W/pipeline.py:702-723, 783-786 | | |
| P31 | 216-217 | iCIMS and ByteDance were deferred after probing proved them infeasible via requests | DIFFERS | W/fetch/icims.py:1-9 | | icims is fetched with plain requests. |
| P32 | 221-222 | "pycountry chosen over geonamescache and a curated list" | DIFFERS | apps/worker/requirements.txt:11-12; W/screening/location.py:193, 229 | | Both are installed and imported. |

## 3. docs/DAILY_BRIEF.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| D1 | 3-6 | A prompt template and acceptance checklist; #94 tracks the first unattended run; "#94 acceptance settings" | UNDECIDABLE | no code beyond the prompt | N9 | Product-owned acceptance. |
| D2 | 7, 33-34 | The server ships a `daily_brief` prompt, a compact version of this text | MATCH | W/mcp/server.py:88-103, 383-385 | | The prompt uses `status=shown` and `hidden_count`. This file never mentions status or verdict. |
| D3 | 20-25 | Put the private candidate preferences and resume where the task can read them | DIFFERS | W/mcp/server.py:371-381 | N8 | Preferences are stored in the product and readable with `get_candidate_profile`; the brief never calls it. |
| D4 | 30-32 | The connector has write tools when its write key is configured | MATCH | W/mcp/server.py:387-388 | | |
| D5 | 49-51, 150-151 | The worker may start its own pass at 20:00 | UNDECIDABLE | W/run.py:647-654 | | Deployment setting. |
| D6 | 54-55 | Start with `get_ats_overview` | MATCH | W/mcp/server.py:171-179 | | |
| D7 | 56-61 | "Include eligible unscored postings and advisory screening outcomes; screening is not fit or a recommendation." | DIFFERS | W/mcp/server.py:212-221; W/mcp/read_repository.py:250 | N8 | Calls the requirements stage advisory; "unscored" is fit-scorer vocabulary; the default list also returns pending and not_evaluated postings. |
| D8 | 62-64 | MCP supports `screen_outcome`, `search_scope`, `screening_updated_from/to` and returns `source_lifecycle` | MATCH | W/mcp/server.py:192-209 | | |
| D9 | 69-73 | Confirm a prior application by linked posting or exact URL | MATCH | W/mcp/server.py:93-94, 210-211 | | |
| D10 | 75-77 | Read `get_job_description` chunks to the end | MATCH | W/mcp/server.py:257-266 | | |
| D11 | 89-90 | "Rank by the actual day-to-day work ..." | MATCH | W/mcp/server.py:97 | | Client-side ranking, so N1-N3 are not broken; the MCP prompt itself asks for a ranking. |
| D12 | 99-100 | There is no saved recommendation ledger | MATCH | schema (no such model) | | Consistent with N9. |
| D13 | 121-153 | Acceptance checklist, eleven items | UNDECIDABLE | no code | N9 | Violation. |
| D14 | 155-168 | Run record template | UNDECIDABLE | no code | N9 | Violation. |

## 4. docs/PROGRESS.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| G1 | 3-4 | "every open job the candidate can actually get, none they can't" | DIFFERS | W/run.py:219, 244-268 | N7 | Only the watchlist and enabled feeds are collected. No "from your sources". |
| G2 | 4 | "Optional hard-requirements screening is supported" | DIFFERS | W/run.py:328-333 | N8 | |
| G3 | 4 | The fit scorer is removed | MATCH | no scorer module under W/ | | Residue: `--refresh-unscored` (W/run.py:742), `score_detail` readers. |
| G4 | 11-14 | In flight: #224, #225, #226 merged and deployed; #227 merged, awaits a deploy | MATCH | git 432471c, c4ebcb7, dc1d629, 9279f97 | | Merged is confirmed; deployed is not decidable. Nothing is in flight: the entry is a completion record. |
| G5 | 25 | #252: forks decided, one open question | MATCH | SPECS/2026-11-24-runtime-settings-design.md:3, 152-158 | | |
| G6 | 26 | #209 decided, option A | MATCH | SPECS/2026-11-20-mcp-read-path-research.md:3 | | |
| G7 | 27 | One state model is not built and has no issue | MATCH | W/pipeline.py:733; WEB/lib/job-stages.ts:15 | | |
| G8 | 31-32 | Still owed: a week of passes for #273; deploy #227 | UNDECIDABLE | no code | | Operations. |
| G9 | 39-41 | The production landing page emits React hydration errors 418/423 | UNDECIDABLE | WEB/app/page.tsx:4 | | Runtime. `/` only redirects to /applications. |
| G10 | 43-44 | Fetch applies candidate/title gates before the agent sees data; dedup does not refresh JDs | STILL TRUE | W/pipeline.py:157-163; W/db.py:52, 100-108 | | |
| G11 | 45-49 | Absence closes only five board types; never phenom, browser, icims, custom, off-watchlist feed postings, or rows with no company_slug | STILL TRUE | W/fetch/__init__.py:83-84; W/db.py:146-157 | | Omits that workday, smartrecruiters, oracle and jobvite close on a 404/410 recheck (W/pipeline.py:592-642). |
| G12 | 50-51 | Imported or manual applications may have no posting link | STILL TRUE | grep job_id in WEB/components/AddApplicationForm.tsx, WEB/lib/csv-actions.ts: none | | |
| G13 | 52-53 | No persistent Brief delivery ledger; workflow-level acceptance still needed | STILL TRUE | schema (no such model) | N9 | Listing it as a product limitation is the violation. |
| G14 | 54-56 | `--jev-backend extract` is unmeasured, has no shadow mode; its verdicts are final | STILL TRUE | W/run.py:65, 406; W/db.py:427-430 | | |
| G15 | 57-58 | "Optional model quality"; Luna/medium lacks an effort-identified accuracy run | UNDECIDABLE | private corpus | N8 | |
| G16 | 68 | Pass is fetch -> screen, plus the JEV filter under `--jev` | MATCH | W/run.py:145, 327 | | |

## 5. docs/BACKLOG.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| B1 | 11-14 | JSON-looking text args typed str-or-None are decoded; `update_application_notes` and `record_application` notes fail | UNDECIDABLE | W/mcp/server.py:421, 535-537, 616 | | Needs the SDK. `update_application_notes.text` has been a plain `str` since 31bf778, which the entry's own mechanism says is safe. |
| B2 | 16-18 | The one-shot refresh supports SmartRecruiters only | STILL TRUE | W/run.py:745-746 | | |
| B3 | 19-21 | Thin or bodyless rows, detail failures and date fallbacks need per-source observation | PARTLY FIXED | W/db.py:192-233; W/pipeline.py:268-296; schema:158-169 | | Board health (#231) records teaser, bodyless and detail failures. Date fallbacks are still unobserved. |
| B4 | 22-23 | Inspect the gates "before moving preferences into the DB (#157)" | ALREADY FIXED | schema:227-249; W/run.py:235-237; git e72c39b, 432471c | | The move happened. |
| B5 | 26-28 | One usage snapshot after a codex screen; JEV's limit is `--jev-max-usd` | STILL TRUE | W/run.py:336-338; W/screen_providers.py:68-71 | | Also after a claude-code screen. |
| B6 | 31-36 | No DB unique constraint on applications; code holds the duplicate check; `db push` keeps no history | STILL TRUE | schema:17-30; WEB/lib/job-actions.ts:359; Makefile:74-75 | | |
| B7 | 40-41 | Three watchlist boards answer 404 | UNDECIDABLE | schema:163 | | Live data. |
| B8 | 42-43 | `run_expire` is nearly all inconclusive (48 of 50); the pass record keeps totals only | UNDECIDABLE | W/pipeline.py:639-641; W/fetch/_pacing.py:1-20 | | Totals-only is still true. The rate is live data, measured around the pacing change (3e49bab). |
| B9 | 44-48 | `run_expire` reads smartrecruiters `active: false` as alive | STILL TRUE | W/fetch/smartrecruiters.py:89-90; W/pipeline.py:629-633 | | |
| B10 | 49-53 | Workday prune never matches; `detail_fetch_failed` cannot tell a 404 from a timeout | STILL TRUE | W/pipeline.py:516-521, 322-324 | | The Microsoft count is live data. |
| B11 | 54-57 | Feed age gate judges `date_posted`; `max_age_days` governs watchlist and feed with no per-feed override | STILL TRUE | W/pipeline.py:375-380; W/run.py:237, 266 | | |
| B12 | 58-60 | Bounded retry + salvage "exists only in phenom; port it when a second board 429s" | ALREADY FIXED | W/fetch/_pacing.py:72-90; W/fetch/workday.py:20, 29, 137, 158, 173; git 3e49bab | | Workday has per-host pacing and bounded 429 retry. Salvage is still phenom-only. |
| B13 | 61-64 | A valid recipe can still miss the live payload; no dry run before add | STILL TRUE | W/fetch/__init__.py:211-212; SK/onboard-board/scripts/add_watched.py:13-14 | | |
| B14 | 65-72 | "custom has no chained detail call" | ALREADY FIXED | W/fetch/custom.py:131-152; W/fetch/_detail.py:36-49; WEB/lib/recipe.schema.json:46-55; git 2f45e53 (2026-08-08) | | Only the `html` list mode is still missing (WEB/lib/recipe.schema.json:15). |
| B15 | 73-76 | Boards blocked on an executor primitive: Meta (per-session token), Balyasny | UNDECIDABLE | no code | N6 | Borderline: harvesting a per-session token for a walled source. |
| B16 | 77-80 | Un-hydrated stub discards have no way back; a later `candidate.locations` edit cannot reclaim them | STILL TRUE | W/pipeline.py:164-173, 197-200; W/fetch/phenom.py:120-122 | | Under look-forward no edit reclaims any discard. The residual is a rescued posting with an empty description. `candidate.locations` is the config-era name. |
| B17 | 81-82 | iCIMS and ByteDance feed listings need a `resolve_url` route and a `fetch_one` | STILL TRUE | W/feed/resolve.py:98-110; grep "def fetch_one" in W/fetch/icims.py: none | | |
| B18 | 83-85 | `to_iso_date` returns a 10-char slice of an unparseable string | STILL TRUE | W/util.py:57-71 | | |
| B19 | 86-89 | SSRF residual shapes | UNDECIDABLE | W/fetch/browser.py:42-54 | | Not traced. |
| B20 | 93-96 | Country alias gaps; only North America and Americas have members | STILL TRUE | W/screening/location.py:58-66, 75-81, 102-104 | | |
| B21 | 98-99 | The expanded Luna screen result has no recorded effort | UNDECIDABLE | private corpus | | |
| B22 | 100-105 | `_sentences` splits only on sentence punctuation | STILL TRUE | W/screening/engine.py:446, 464-469 | | |
| B23 | 106-110 | `location_verdict`'s `resolved` and `ask_llm` are dropped; `location.pass` is always written | STILL TRUE | W/screening/location.py:607-611; W/screening/engine.py:77-79 | | |
| B24 | 119-121 | Six web actions are covered only by integration tests; `getApplicationHistory` has no test | STILL TRUE | grep getApplicationHistory in WEB tests: none; WEB/__tests__/actions.int.test.ts | | |
| B25 | 122-125 | `add_watched.py` adds to the live watchlist unless `ATS_API_URL` points elsewhere | STILL TRUE | SK/onboard-board/scripts/add_watched.py:9-10 | | Whether the evals are owed is not decidable. |
| B26 | 126-129 | A bulk watchlist onboarding skill | STILL TRUE | SK/ holds three skills | | Not built. |
| B27 | 130 | A README screenshot of the jobs view | STILL TRUE | README.md:20 | | Only dashboard.png is embedded. |
| B28 | 131-134 | No web rescue for a wrong discard | STILL TRUE | WEB/components/JobsView.tsx:140; grep setTriageOverride callers in WEB/components: JobsView only | | Direction: every cut can be rescued by the human. |
| B29 | 138-142 | Nothing detects a worker that is up and producing nothing | PARTLY FIXED | W/db.py:203-233; schema:256-268; W/pipeline.py:705-723 | | Board health, the pass record and the breaker cover a dead adapter or backend. No alerting. |
| B30 | 148 | "Recommendation history (#95) is conditional on observed repeats." | STILL TRUE | schema (no such model) | N9 | Not built. Keeping it as conditional work is the violation. |
| B31 | 152-153 | Deferred MCP writes: external-job import, saved assessments, Brief delivery history | STILL TRUE | W/mcp/server.py:413-631 | N9, X5 | Not built. |
| B32 | 157-159 | Unexplored sources: LinkedIn's `jobs-guest` endpoint, JobSpy as an aggregator | STILL TRUE | grep linkedin, jobspy in W/: none | X4, N6 | Not built. An aggregator is a rejected alternative (positioning:142-144). |

## 6. docs/REJECTED.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| R1 | 20-25 | Ranking and match scores rejected; reopen with a held-out measurement | MATCH | WEB/lib/job-actions.ts:230; W/mcp/read_repository.py:1241 | N1-N3 | No runtime ordering by a model field. The reopen clause conflicts with the direction's "Never". |
| R2 | 26-48 | Autoheal entrypoint watchdog rejected; healthcheck + `make health` instead | MATCH | docker-compose.yml:84-127; Makefile:84-127 | | docker-compose.yml:121 sends the reader to PROGRESS for this record. |
| R3 | 50-52 | "the four collections in fetch/__init__.py" | DIFFERS | W/fetch/__init__.py:16-84 | | Eight collections now. |
| R4 | 54-58 | Forgetting `VALID_SOURCES` raises; `test_recipe_sources_match_web_and_fetch`; `DETAIL_SOURCES` is derived | MATCH | W/config.py:263-267; apps/worker/tests/test_source_enums_sync.py:38; W/fetch/__init__.py:67 | | |
| R5 | 60-62 | Feed routability lives in `resolve_url`; Pinpoint has no host route | MATCH | W/feed/resolve.py:52-59, 84-110, 120 | | |
| R6 | 64 | `test_spec_matrix_matches_adapters` exists | MATCH | apps/worker/tests/test_source_enums_sync.py:98 | | |
| R7 | 68-73 | No retry queue on `feed_unresolved`; "a human backlog the UI does not yet surface" | MATCH | schema:193-206; grep unresolved in WEB/components: none | | MCP `list_sources` now groups it (W/mcp/server.py:337-356). |
| R8 | 73-77 | Deferred: content hash and seen timestamps to re-assess a changed JD, "four columns" | DIFFERS | schema:56, 62-64; W/db.py:88-89, 747-776 | | The columns exist. Re-assessment is ruled out by look-forward. |
| R9 | 81-85 | No SQLite transaction is held across a network call | MATCH | W/db.py:109, 158, 489-523; W/pipeline.py:434-437 | | As read, not executed. |
| R10 | 87-92 | `transition_posting` API rejected; `db._update` allowlist shows the taste | MATCH | W/db.py:790-803 | | `db._update` has no caller. |
| R11 | 93-97 | Lease columns rejected; `max_instances=1`; `run.pass_lock` flock | MATCH | W/run.py:545-641, 692 | | |
| R12 | 98-103 | Run-observability tables rejected; "the output is not kept" | DIFFERS | schema:256-268; W/db.py:855-889; WEB/lib/pass-record.ts | | `worker_runs` (#247) stores per-stage tallies per pass. |
| R13 | 107-109 | A hash plus a one-shot re-run (`--rescreen-screened`, JEV's `policy_sha`) covers it | GONE | W/run.py:729-796; W/jev.py:69; W/migrate_profile.py:110 | | No such flag. `policy_sha` is called only by the one-time profile migration. |
| R14 | 113-119 | Four-state screen verdict rejected; `gate()` writes no key for an unconfigured check | MATCH | W/screening/engine.py:355-360 | | |
| R15 | 127-130 | `disqualification_reason` joins every failure | MATCH | W/screening/engine.py:389 | | |
| R16 | 131-134 | Six-field authorization config rejected | MATCH | W/config.py:56-57 | | |
| R17 | 135-139 | `test_source_enums_sync.py` guards enums and the low-context literal; `pipeline_status` literals unguarded | MATCH | apps/worker/tests/test_source_enums_sync.py; W/db.py:22-23 | | |
| R18 | 146-151 | Workday's "30+ days" cannot trip a 30-day gate (`_too_old` uses >) | MATCH | W/fetch/__init__.py:116 | | |
| R19 | 152-157 | Per-position detail retry was reverted | MATCH | W/fetch/_detail.py:14-17, 33 | | |
| R20 | 158-161 | Four recipe boards carry no date field | UNDECIDABLE | live payloads | | |
| R21 | 162-166 | `apply_stealth_sync` under-patches; `use_sync` works | MATCH | W/fetch/browser.py:77-97 | | |
| R22 | 167-172 | Boards held off "until custom gains a chained detail call"; a browser `detail:` block has no stub gate | DIFFERS | W/fetch/custom.py:131-152; W/fetch/__init__.py:44; W/fetch/browser.py:10-12 | | The reopen trigger is met. browser is stub-gated and can hydrate over plain HTTP. |
| R23 | 173-175 | Greenhouse embed-token links cannot resolve | MATCH | W/feed/resolve.py:67-70 | | |

Rejected things found in the code: none in the rejected shape. Two rejections were overtaken
by later work (R12, R8) and one names removed mechanisms (R13). REJECTED.md has no LinkedIn
entry; the LinkedIn non-goal lives in PRINCIPLES.md:110 (P18).

## 7. docs/ROADMAP.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| M1 | 17 | `v1.0.0` is already tagged | MATCH | git tag: v1.0.0 | | |
| M2 | 26 | Step 3 works today: see what was kept, what was cut and why, and what closed | DIFFERS | WEB/lib/job-actions.ts:140-142, 179-181; WEB/components/JobsView.tsx:16; WEB/components/ActivityTab.tsx:32-52 | N12 | The web lists kept postings only. Cuts and closures appear as funnel totals. MCP can list them (W/mcp/server.py:212-225). |
| M3 | 26 | Step 5 works today: record an application and see it leave the remaining set | DIFFERS | WEB/lib/action-helpers.ts:79-87; WEB/lib/job-actions.ts:138, 378-385; W/mcp/read_repository.py:250, 1179-1183 | | Only a linked application moves the posting, and only in the web. MCP `shown` and `status=keep` still list an applied posting. |
| M4 | 32 | Board/feed collection and JD hydration shipped | MATCH | W/pipeline.py:44-216, 383-573 | | |
| M5 | 33 | Closure shipped for five board types (3 successful lists); never by absence for phenom, browser, icims, custom | MATCH | W/db.py:127; W/fetch/__init__.py:83-84 | | Omits 404/410 closure on workday, smartrecruiters, oracle, jobvite (W/fetch/__init__.py:67). |
| M6 | 34 | Board health, pass record, intake funnel shipped | MATCH | W/db.py:203-248, 855-889; W/mcp/intake_funnel.py | | |
| M7 | 35 | One profile, evaluate once, stored verdict, human rescue, confirmation gate shipped | DIFFERS | WEB/components/JobsView.tsx:140; W/mcp/server.py:490-504; W/run.py:303-311 | | Rescue exists only through MCP or the API. The rest is shipped. |
| M8 | 36 | Requirements stage shipped | MATCH | W/pipeline.py:219-232, 827-939 | | |
| M9 | 37 | Triage shipped; last 7 days; older stored postings are hidden as `not_evaluated` | DIFFERS | W/pipeline.py:733; W/db.py:449-459; W/mcp/read_repository.py:250 | N13 | Hidden in the web. The MCP default list still returns them. |
| M10 | 38 | States in web and MCP: keep, skip, discarded, pending, not_evaluated, other, closed | DIFFERS | WEB/lib/job-stages.ts:15; W/mcp/server.py:212-225 | N12 | Those are the web's seven values. MCP has five statuses, a separate `closed` filter and `pipeline_status`; it has no `other`. |
| M11 | 39 | Applications: posting links, status history, audited writes, CSV shipped | MATCH | WEB/lib/job-actions.ts:375-385; WEB/lib/link-actions.ts; WEB/lib/csv-actions.ts | | |
| M12 | 40 | MCP shipped as a separate server; writes need `ATS_API_KEY` | MATCH | W/mcp/server.py:634; W/mcp/write_client.py:52-58 | | |
| M13 | 41 | Runtime settings: decided, not built | MATCH | grep runtime_settings: none | | |
| M14 | 42 | Daily Brief: interactive workflow works | UNDECIDABLE | W/mcp/server.py:383-385 | N9 | Borderline: a row in the feature table and a ticket in phase 5 (line 54). |
| M15 | 68 | Closure for the other board types comes after the release | MATCH | W/fetch/__init__.py:83-84 | | The gap exists. The order conflicts with positioning:200-201. |
| M16 | 69-72 | None of X1-X7 is selected | MATCH | grep linkedin, e-verify, h-1b in W/ and WEB/ runtime code: none | | |

## 8. Direction document: code-facing claims (positioning lines 90-96, 194-201)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| X1 | 94 | Adding recipe boards needs a local checkout | MATCH | W/mcp/server.py:587-588; SK/onboard-board/scripts/add_watched.py:82-83 | | |
| X2 | 94 | Cold-start scope is undecided (#203) | UNDECIDABLE | issue state | | |
| X3 | 95 | Triage is measured on one profile (0 of 7) | UNDECIDABLE | measurement | | |
| X4 | 95 | Postings between the evaluation window and the maximum age are stored, finalized `not_evaluated` and hidden | DIFFERS | W/fetch/__init__.py:106-116; W/pipeline.py:733; W/db.py:449-459; WEB/lib/job-actions.ts:142; W/mcp/read_repository.py:250 | N13 | Hidden in the web. MCP's default list returns them. |
| X5 | 95 | A pass run without triage writes `keep` | MATCH | W/run.py:327, 333; W/pipeline.py:901; W/db.py:521-522 | | |
| X6 | 95 | Web and MCP expose `skip` and `discarded` as separate states | MATCH | WEB/lib/job-stages.ts:15; W/mcp/server.py:212-214 | | |
| X7 | 96 | Absence closes postings only on five board types | MATCH | W/fetch/__init__.py:83-84 | | True of absence. The larger gap: phenom, icims, custom and browser have no closure of any kind (W/fetch/__init__.py:67, 83-84). |
| X8 | 196 | #135 is closed | UNDECIDABLE | issue state | | |
| X9 | 197-199 | New work: one age setting; one cut state; the brief re-scoped | MATCH | W/pipeline.py:733; WEB/lib/job-stages.ts:15 | | None of it is built yet. |

Gaps the "Gap today" column does not list, each visible in code: no web view lists a cut
posting (WEB/lib/job-actions.ts:179-182); the web cannot rescue (WEB/components/JobsView.tsx:140);
a posting whose triage never completes, or whose request is too large, ends `not_evaluated`
(W/db.py:449-459, 552-554), where the direction says it is kept; `age_out` runs before the
confirmation gate (W/run.py:283 against 303); an applied posting stays in MCP's default list.

## 9. CLAUDE.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| C1 | 3-7 | AGENTS.md is the same guidance minus the delegation rule | DIFFERS | `diff CLAUDE.md AGENTS.md` | | Seven further differences; see the CLAUDE.md vs AGENTS.md section. |
| C2 | 11-14 | PROGRESS "In flight" is the claim registry; session-boot walks the order | MATCH | docs/PROGRESS.md:9-14; SK/session-boot/SKILL.md:24-33 | | |
| C3 | 18-23 | PROGRESS is the delta: in flight, pick order, claims, limitations, open defects | MATCH | docs/PROGRESS.md:9, 20, 37 | | No "open defects" heading; In flight holds a finished epic. |
| C4 | 30-32 | ARCHITECTURE and ROADMAP: "an AI client orchestrates over MCP" | DIFFERS | W/run.py:947; W/mcp/server.py:358-369 | N8 | The worker schedules itself. No MCP tool starts a pass or confirms the profile. |
| C5 | 60-63 | SCORING has a "Measured history" section | MATCH | docs/SCORING.md:690 | | |
| C6 | 69-70 | SPEC, PROGRESS and CHANGELOG are large and every session reloads them | DIFFERS | CLAUDE.md:11-14; `wc`: PROGRESS.md 81 lines, CHANGELOG.md 319,818 bytes | | Contradicts the read order in the same file. |
| C7 | 87-88 | "A self-hosted job-source, evidence and tracking system that an AI client ... drives over MCP." | DIFFERS | W/pipeline.py:219-232, 827-939; W/run.py:947 | N8 | Omits elimination. The AI client drives no pipeline stage. |
| C8 | 88-89 | Two services and an MCP server, one shared SQLite database | MATCH | docker-compose.yml:2, 129-132; W/mcp/__main__.py | | |
| C9 | 91-94 | Worker: Python 3.11; fetch -> screen (Ollama default) -> optional `--jev` (OpenRouter default, or the screen backend) | MATCH | apps/worker/pyproject.toml:5; W/run.py:60, 66, 781-787 | N8 | "optional" is true of the code and forbidden by the direction. |
| C10 | 94-95 | The worker hosts the MCP server | MATCH | W/mcp/server.py:634-639 | | |
| C11 | 96-98 | Web: Next.js 14 + Prisma; key-scoped loopback `/api/v1`; read-only except four areas | MATCH | apps/web/package.json:25; WEB/lib/api-v1.ts:13-25 | | |
| C12 | 100 | A human applies by hand; fit scorer and Telegram alerts removed | MATCH | grep telegram: none | | |
| C13 | 104 | `make help`; every target is self-documenting | MATCH | Makefile:15-17 | | 21 targets, each with a `##` line. |
| C14 | 108-110 | Prisma owns the schema; no worker DDL; `make db-push`; status and category enums in constants.ts | MATCH | Makefile:74-75; WEB/lib/constants.ts:3-11, 50-60 | | Those are application statuses and categories. Posting states live in WEB/lib/job-stages.ts:15 and W/mcp/read_repository.py:48-50, 102. |
| C15 | 111-112 | Real services are wired only in run.py; tests mock everything | DIFFERS | W/mcp/server.py:634; W/mcp/write_client.py:52-58; W/usage.py:216, 302 | | Same finding as P24. |
| C16 | 113-114 | Web mutations go through Server Actions, one file per domain; `/api/v1` handlers are thin wrappers | MATCH | WEB/lib (ten `*-actions.ts` files); WEB/app/api/v1 (11 handlers) | | Exception: the onboard-me script writes `app_settings` directly (SK/onboard-me/scripts/set_categories.py:63-65). |
| C17 | 116-117 | Privacy is enforced by .gitignore, the CI check and a PreToolUse hook | MATCH | .gitignore:3, 20-25; .github/workflows/ci.yml:41; .claude/settings.json:19-30 | | |
| C18 | 121-125 | Ollama on the host at localhost:11434; SQLite mounted as a directory | MATCH | W/screen_providers.py:20; docker-compose.yml:36, 51 | | |
| C19 | 126-127 | Worker `fail_under = 84`; web gated by jest.all.config.ts; CI runs the drift guard | MATCH | apps/worker/pyproject.toml:28; apps/web/jest.all.config.ts; .github/workflows/ci.yml:39, 44 | | |
| C20 | 128-129 | Default screen model `qwen3.5:4b`; Codex defaults to `gpt-5.6-luna` | MATCH | W/screen_providers.py:66, 68 | | |

## 10. AGENTS.md

Lines 93-135 repeat CLAUDE.md lines 87-129 in substance; rows C7-C20 apply unchanged (the
N8 lines are AGENTS.md:93-94 and :99). Rows below are the AGENTS-only claims.

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| AG1 | 3-5 | CLAUDE.md carries the same rules plus Claude-specific subagent conduct | DIFFERS | `diff CLAUDE.md AGENTS.md` | | See the section below. |
| AG2 | 7-11 | A real file, not a symlink; "there is little here to drift" | MATCH | `ls -la`: regular file | | Seven differences have accumulated. |
| AG3 | 40-41 | Update SPEC, PROGRESS and CHANGELOG in the same commit | DIFFERS | CLAUDE.md:40-43 | | CLAUDE.md says "as applicable" and says what goes where. |
| AG4 | 80-81 | Skills live in .claude/skills; .agents/skills is a symlink to it | MATCH | `ls -la .agents`: skills -> ../.claude/skills | | |
| AG5 | 82-85 | Codex 0.144.5 finds all three skills through the symlink and none without it | UNDECIDABLE | external tool | | |
| AG6 | 87-89 | Current skills: session-boot, onboard-me, onboard-board | MATCH | `ls SK/`: three directories | | |
| AG7 | 122-123 | Privacy is enforced by .gitignore and the CI check | MATCH | .gitignore:3, 20-25; .github/workflows/ci.yml:41 | | |

## 11. Skills

### 11.1 .claude/skills/session-boot/SKILL.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| S1 | 15 | SPEC.md is about 50k tokens; PROGRESS.md about 2k | DIFFERS | `wc -c`: SPEC.md 247,444 bytes; PROGRESS.md 4,885 bytes | | SPEC is nearer 60k tokens. |
| S2 | 26-33 | In-flight rules follow DEVELOPMENT section 7 "Claiming work" | MATCH | docs/DEVELOPMENT.md:125-132 | | No PROGRESS entry uses the "landed, unmerged" marker today. |
| S3 | 35-38 | Read the issue and the linked batch plan; DEVELOPMENT "Handoff and review" | MATCH | docs/DEVELOPMENT.md:218 | | docs/superpowers/ has no plans directory at present. |
| S4 | 40-43 | DEVELOPMENT section 2 classifies; section 3 is the design gate | MATCH | docs/DEVELOPMENT.md:21, 36 | | |
| S5 | 48 | "ATS supplies job evidence/tools/tracking; the AI client owns primary judgment over MCP." | DIFFERS | W/db.py:427-430; W/pipeline.py:827-939 | N8 | Direct violation. |
| S6 | 49-50 | The worker screens hard requirements and, under `--jev`, runs keep/skip; fit scorer removed | MATCH | W/run.py:327-353 | | |
| S7 | 53-54 | SPEC section 6 is deployment, 7.1 worker and screen backends, 9 behaviors | DIFFERS | docs/SPEC.md:228, 2774 | | Section 6 is Architecture; deployment is section 12. |
| S8 | 65-68 | DEVELOPMENT section 5 is the verify gate, section 6 docs and finish | MATCH | docs/DEVELOPMENT.md:64, 93 | | |

Vocabulary: "fit" appears once, to say the scorer is removed. No stage is called optional.
The skill never names the direction document.

### 11.2 .claude/skills/onboard-me/ (SKILL.md and references/)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| O1 | SKILL 5-7 | The tool "holds the profile and resume their AI client judges fit from" | DIFFERS | grep personal_profile, resume.txt: none; schema:227-249 | N8 | The product holds one `candidate_profile`. The files are read by no code. |
| O2 | SKILL 27-29 | The first pass "surfaces real matches" | DIFFERS | W/run.py:303-311, 455; WEB/lib/job-actions.ts:142 | | A config-seeded profile is unconfirmed, so the first pass screens nothing and Jobs stays empty. |
| O3 | SKILL 31 | Never touch apps/worker/ats_worker/prompts/screen.txt | MATCH | W/prompts/screen.txt exists | | |
| O4 | SKILL 32-33 | The pipeline only screens against hard requirements | DIFFERS | W/pipeline.py:742-798; W/db.py:602-603 | N8 | Triage also cuts, on stated preferences. |
| O5 | SKILL 34-38 | The worker never reads the profile or resume files; config.yaml seeds the DB profile once | MATCH | W/run.py:438-462; W/mcp/server.py:506-573 | | |
| O6 | SKILL 39-40 | "The optional triage (keep/skip) stage" | MATCH | W/run.py:781 | N8 | |
| O7 | SKILL 46, 72-80 | `make setup` copies two config templates without clobbering; `make doctor` fails only on a core row | MATCH | Makefile:22-35; W/doctor.py:197-202 | | |
| O8 | SKILL 47, 136-139 | Write apps/worker/resume/personal_profile.txt with six headers, matching the `.example` | UNDECIDABLE | `ls`: personal_profile.txt.example exists | N8 | Headers not checked (file not opened). A second profile outside the product. |
| O9 | SKILL 48, 159 | Categories go into `app_settings` through set_categories.py | MATCH | SK/onboard-me/scripts/set_categories.py:63-65; W/db.py:315-324 | | A direct, unaudited DB write. |
| O10 | SKILL 49, 167-181 | Edit the `candidate:` block of config.yaml by hand | MATCH | W/profile.py:273-345 | | Works today. ROADMAP.md:21 and positioning:30-31: no file is edited. |
| O11 | SKILL 54, 245 | `python -m ats_worker.run --once` | DIFFERS | Makefile:7 | | "the host ships python3, not a bare `python`". |
| O12 | SKILL 55 | Step 9: confirm in the web setup checklist; before that no screen or triage call | MATCH | W/run.py:303-311; WEB/components/Onboarding.tsx:74-96 | | The body has no Step 9; Step 8 calls itself the finish line (SKILL 253). |
| O13 | SKILL 82-91 | The `make doctor` rows | MATCH | W/doctor.py:147-166 | | Ten of twelve rows; "daemon dep" and "worker daemon" are missing. |
| O14 | SKILL 122 | Interests are "the one honest lever that legitimately raises fit" | UNDECIDABLE | no fit value in code | | Fit vocabulary. |
| O15 | SKILL 132-134 | personal_profile.txt is what the AI client "judges each posting against" | UNDECIDABLE | no code | N8 | The AI client as judge of preference. |
| O16 | SKILL 162-164 | Categories are editable from the web app's "Categories button" | DIFFERS | WEB/app/settings/page.tsx:16 | | The editor is a section of the Settings page. |
| O17 | SKILL 169-170 | Hard constraints are the only things that discard; fit is the AI client's judgment | DIFFERS | W/db.py:602-603 | N8 | A triage `skip` also cuts. |
| O18 | SKILL 200-205 | Hand each company to onboard-board; the add needs the web app and its write key | MATCH | SK/onboard-board/scripts/add_watched.py:48-70 | | |
| O19 | SKILL 206-207 | Boards can be added in the web "Watchlist" tab | DIFFERS | WEB/components/AppShell.tsx:9 | | The tab is "Sources". |
| O20 | SKILL 209, 223 | "the optional keep/skip filter"; "off is a fine answer" | MATCH | W/run.py:781 | N8 | Tells the user a stage is optional. |
| O21 | SKILL 216-234 | .env keys and JEV backends; triage runs only with `--jev` | MATCH | W/screen_providers.py:43, 61-62; W/run.py:66, 327, 785 | | |
| O22 | SKILL 251 | Screened postings land in the "Discovered Jobs" tab | DIFFERS | WEB/components/AppShell.tsx:8; WEB/lib/job-actions.ts:142 | | The tab is "Jobs"; it lists kept postings only. |
| O23 | SKILL 252 | `schedule_hours` defaults to 24h | MATCH | W/config.py:43 | | |
| O24 | SKILL 259-261 | DB writes go through bundled scripts; config, profile and resume are files you write | MATCH | SK/onboard-me/scripts/set_categories.py | | Describes the skill. Against CLAUDE.md:113 (Server Actions) and the no-file-edit target. |
| O25 | config.md 6-10 | The block is a one-time seed; afterwards the DB wins and the pass logs the difference | MATCH | W/run.py:447-462 | | |
| O26 | config.md 15-24 | Field vocabularies; no country assumed; title-based gates | MATCH | W/profile.py:67-72; W/config.py:56-57; W/screening/engine.py:59-76 | | |
| O27 | config.md 26-28 | `title_filter`: "relevance is judged downstream" | DIFFERS | W/pipeline.py:742-798 | N8 | Triage judges preference inside the product. |
| O28 | config.md 32-36 | `title_filter` is top-level; unknown keys fail loud | MATCH | W/config.py:186, 328 | | |
| O29 | profile.md 3-5, 15, 25, 27 | The AI client reads the tiers; "inflates the verdict", "blur the fit signal", "raise fit" | UNDECIDABLE | no code | N8 | Fit vocabulary. |
| O30 | resume.md 15 | The worker loads none of the resume files | MATCH | grep: none | | |

### 11.3 .claude/skills/onboard-board/SKILL.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| OB1 | 14-19 | Adding a board is a data row, never a new adapter file | MATCH | schema:150-156 | | |
| OB2 | 28 | "a plain-HTTP recipe is one `requests` call" | DIFFERS | W/fetch/custom.py:131-152 | | custom pages, and can chain a detail call per posting. |
| OB3 | 31-34 | Nine supported platforms: `ADAPTERS` minus the recipe and feed-only sources | MATCH | W/fetch/__init__.py:16-30; W/config.py:35-36 | | |
| OB4 | 48 | probe.py uses the worker's resolver and adapters | MATCH | SK/onboard-board/scripts/probe.py:37-39 | | |
| OB5 | 62-69 | Recipe shapes live in the JSON Schema; postings have exactly eight keys | MATCH | WEB/lib/recipe.schema.json; W/fetch/smartrecruiters.py:59-68 | | |
| OB6 | 78-79 | Packed slugs for workday and phenom | MATCH | W/fetch/phenom.py:66-69; schema:153 | | |
| OB7 | 87-112 | The custom recipe shape | MATCH | WEB/lib/recipe.schema.json:15 | | Never mentions the `detail:` block (WEB/lib/recipe.schema.json:46-55). |
| OB8 | 142-143, 185-186 | browser rows need `enable_browser_sources: true` in config and the Playwright extra | MATCH | W/run.py:224-232; W/config.py:143 | | A file edit, against the no-file-edit target. |
| OB9 | 153-157 | `custom.parse_jobs(payload, recipe, name)` | MATCH | W/fetch/custom.py:54 | | |
| OB10 | 165-167 | config `companies:` is only a one-time seed; editing it later does nothing | DIFFERS | W/run.py:216-218, 750-751, 874-881 | | It re-seeds whenever the table is empty, and `--import-companies` pushes new entries at any time. |
| OB11 | 167-172 | Add through `POST /api/v1/watchlist`; key from `ATS_API_KEY` or the key file | MATCH | SK/onboard-board/scripts/add_watched.py:37-38, 48-70; WEB/app/api/v1/watchlist/route.ts:6 | | |
| OB12 | 179-183 | A platform board is fetched once before the add; a recipe board is not | MATCH | SK/onboard-board/scripts/add_watched.py:89-93; W/fetch/__init__.py:211-212 | | |

Vocabulary: no fit, score, match or ranking term; no stage is called optional.

## 12. Design notes

### 12.1 SPECS/2026-11-20-candidate-profile-design.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| CP1 | 3 | Status: approved; slices #224-#227 | DIFFERS | git 432471c, c4ebcb7, dc1d629, 9279f97 | | All four are merged. DEVELOPMENT.md:48-51 says the spec is deleted on landing. |
| CP2 | 7-26 | Problem: five config places, `--rescreen-screened`, a policy hash, about 100 lines of ported status SQL | GONE | W/run.py:729-796; WEB/lib/job-actions.ts:132; schema (no legacy tables) | | A removed state in the present tense. |
| CP3 | 30 | One `candidate_profile` | BUILT | schema:227-249 | | |
| CP4 | 30-31 | User-facing name is triage; JEV is one provider | PARTLY BUILT | WEB/components/ActivityTab.tsx:115-117; W/run.py:781; schema:100 | | UI says triage. Flags, table and documents say JEV. |
| CP5 | 32 | Background is entered once; both stages read it | BUILT | W/profile.py:109-140 | | |
| CP6 | 33-36 | Look forward only; no policy hash; a JD change does not re-evaluate; no manual re-evaluate | BUILT | W/db.py:407-424, 427-430, 536-557; W/run.py:729-796 | | |
| CP7 | 37-38 | Each result records the profile version | BUILT | schema:89, 110; W/db.py:512, 595 | | |
| CP8 | 39-41 | Title filters move into the profile; packs become system defaults | BUILT | schema:229-231; W/run.py:235-237; W/profile.py:38, 143-146 | | |
| CP9 | 42 | An override rescues a requirements discard | PARTLY BUILT | WEB/lib/job-actions.ts:402-433; W/mcp/server.py:490-504; WEB/components/JobsView.tsx:140 | N11 | Through MCP only. |
| CP10 | 42-46 | Confirmation gate before paid stages; stored verdict column | BUILT | W/run.py:303-311; schema:44; W/db.py:427-430 | | |
| CP11 | 63-65 | Derived degree and years: one worker function, one web function, one fixture | BUILT | W/profile.py:54-64; WEB/lib/candidate-profile.ts; apps/worker/tests/fixtures/candidate-profile-cases.json | | |
| CP12 | 66-67 | The defaults are "today's apps/worker/jev.example/ packs" | GONE | W/profile.py:38; `ls apps/worker` | | The packs live in ats_worker/triage_packs/. |
| CP13 | 70-73 | One migration, after a backup; both old tables dropped | BUILT | W/migrate_profile.py:48-60, 65-87 | | |
| CP14 | 74-77 | One Settings form; MCP `get/set_candidate_profile`; one `/api/v1/candidate-profile` route | BUILT | WEB/components/SettingsPanel.tsx; W/mcp/server.py:371-381, 506-573; WEB/app/api/v1/candidate-profile/route.ts:6 | | |
| CP15 | 81, 103 | Triage runs "if configured"; with no triage backend, passing requirements yields `keep` | SUPERSEDED (built) | W/run.py:327-353; W/db.py:521-522 | N8 | Conflict: the direction makes triage part of the product. |
| CP16 | 84-89 | One 7-day window for both stages; outside it the verdict is final `not_evaluated` | SUPERSEDED (built) | W/pipeline.py:733; W/db.py:402, 449-459 | N13 | Conflict: one age setting; nothing stored is left unevaluated. `JEV_MAX_AGE_DAYS` no longer exists by that name. |
| CP17 | 90-92 | Delete `--rescreen-screened`, the policy hash and its setting, the source-revision re-queue | BUILT | W/migrate_evaluate_once.py:163; W/run.py:729-796 | | |
| CP18 | 95-98 | One discard shape; the fetch-time gate writes a requirements result and leaves `pipeline_status='new'` | BUILT | W/db.py:93-99; W/pipeline.py:219-232 | | |
| CP19 | 99-100 | `verdict` is one of five values | SUPERSEDED (built) | schema:44 | N12 | Conflict: four user-facing states. |
| CP20 | 106-109 | The title filter still drops postings before storage | BUILT | W/pipeline.py:78-86, 157 | | Consistent with N11. |
| CP21 | 113-117 | One CASE per reader; delete the ported SQL, `stale`, `JEV_MODE_SQL`, the legacy discard branch | PARTLY BUILT | WEB/lib/job-actions.ts:132, 146-158, 286; W/mcp/read_repository.py:243 | | `getJobsMode` and the legacy screen evidence path remain. |
| CP22 | 119-121 | The override accepts a discarded posting and is not bound to the content revision | BUILT | WEB/lib/job-actions.ts:396-397, 415 | | |
| CP23 | 125-128 | Until confirmed, the worker runs fetch and the free gates; model stages leave postings pending | BUILT | W/run.py:303-311, 455 | N13 | `age_out` also runs before the gate (W/run.py:283), so waiting postings expire during the review. |
| CP24 | 129-130 | Settings and `get_setup_status` show an intake summary | BUILT | WEB/components/Onboarding.tsx:84-93; W/mcp/read_repository.py:941-982 | | In the setup checklist on every page, not in Settings. |
| CP25 | 131-133 | The operator overrides wrong discards, then confirms | PARTLY BUILT | WEB/components/Onboarding.tsx:80-81 | | The web text sends the user to an AI client for the rescue. |
| CP26 | 141, 185-186 | "discards stay visible in the Discarded bucket" | GONE | WEB/lib/job-actions.ts:179-182; WEB/components/JobsView.tsx:16 | N11 | No web view lists discarded postings. |
| CP27 | 162-163 | Blocked on #157 being accepted and closed | DIFFERS | git e72c39b | | Stale. |

### 12.2 SPECS/2026-11-20-mcp-read-path-research.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| MR1 | 3, 132-143 | Option A approved: the MCP server moves into the web app | NOT BUILT | grep modelcontextprotocol in apps/web: none; W/mcp/ still ships | | |
| MR2 | 41 | `tools/list` returned all 14 tools on the read-only server | DIFFERS | W/mcp/server.py:171-381 | | 13 read tools now. |
| MR3 | 61 | `list_jobs` has `triage_status` and `jev` keep/skip/all filters and `hidden_skip_count` | GONE | W/mcp/server.py:182-229 | N12 | Replaced by `status` and `closed`; the count is `hidden_count`. |
| MR4 | 61 | The web returns `p.*` including `score_detail` | MATCH | WEB/lib/job-actions.ts:233, 284 | N1 | |
| MR5 | 62 | `get_job` adds model, policy hash and attempt times | GONE | W/jev.py:69; W/migrate_profile.py:110 | | The policy hash is no longer a runtime concept. |
| MR6 | 69 | Seven record entities | MATCH | W/mcp/read_repository.py:59-67 | | |
| MR7 | 71 | `get_setup_status`: web has `steps`; MCP has `missing`, `version`, `new_postings_screened_before_change` | MATCH | W/mcp/read_repository.py:969-981 | | |
| MR8 | 72-73 | Tools `get_jev_profile` and `get_preferences` | GONE | W/mcp/server.py:371-381 | | Replaced by `get_candidate_profile`. |
| MR9 | 92-94 | All nine `/api/v1` handlers use `write()`; a read key gets 403 everywhere; there is no GET route | DIFFERS | WEB/app/api/v1 (11 handlers); WEB/app/api/v1/link-suggestions/route.ts:7-8; WEB/lib/api-v1.ts:59-60 | | One GET route answers a read key. |
| MR10 | 97-99 | Today the read guarantee is the SQLite connection (`mode=ro`, `query_only`) | MATCH | W/mcp/read_repository.py:810, 819 | | |
| MR11 | 105-106 | About 26 unauthenticated server actions on the web port | MATCH | docker-compose.yml:14-16 | | Matches the compose comment; not recounted. |
| MR12 | 137 | Nine write tools | MATCH | W/mcp/server.py:413-631 | | Nine with write annotations, plus the key-gated `suggest_application_links`. |
| MR13 | 141 | About 68 Python tests (42, 4, 22) | DIFFERS | `grep -c "def test_"`: test_mcp_repository.py 41, test_mcp_protocol.py 4, test_mcp_write.py 26 | | 71 now. |
| MR14 | 166-170 | Decision 1: a hosted tunnel check first | UNDECIDABLE | operator action | | |
| MR15 | 171-172 | Decision 2: the record tools are not ported | NOT BUILT | W/mcp/server.py:317-335 | | They still ship in the Python server. |
| MR16 | 173-174 | Decision 3: `list_jobs` is ported once, in #258's shape | NOT BUILT | W/mcp/server.py:182-229 | | Compatible with N12 if #258 uses the four states. |
| MR17 | 175-176 | Decision 4: MCP on its own loopback port | NOT BUILT | docker-compose.yml:30 | | |
| MR18 | 177-179 | Decision 5: the tunnel keeps the read-write key, as in templates/mcp/chatgpt.txt | MATCH | apps/web/templates/mcp/chatgpt.txt exists | | |

### 12.3 SPECS/2026-11-24-runtime-settings-design.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| RS1 | 3 | Forks decided; nothing built | MATCH | grep runtime_settings, runtime_secrets: none | | |
| RS2 | 11-13 | Eight env keys become argparse defaults and are closed over by `once()` | MATCH | W/run.py:47-50, 883-909 | | |
| RS3 | 14 | config.yaml is loaded once: feeds, browser sources, schedule_hours | MATCH | W/run.py:844 | | |
| RS4 | 15-17 | Secrets stay in the `env` dict; OPENROUTER_API_KEY also falls back to os.environ | MATCH | W/screen_providers.py:62; W/run.py:377 | | |
| RS5 | 18-19 | Invalid combinations are `parser.error` | MATCH | W/run.py:805-807, 851-852 | | |
| RS6 | 21-22 | `app_settings` holds one key; MCP withholds other values | DIFFERS | W/migrate_evaluate_once.py:45; W/mcp/read_repository.py:75 | | A migrated install also holds the marker key. |
| RS7 | 23 | doctor resolves env on its own | MATCH | W/doctor.py:176 | | |
| RS8 | 27-28 | Decided 1-2: a typed `runtime_settings` row and a `runtime_secrets` table | NOT BUILT | schema (neither model) | | |
| RS9 | 29-30 | Decided 3: one `settings.resolve` called every pass and by doctor | NOT BUILT | `ls W/`: no settings.py | | |
| RS10 | 31-32 | Decided 4: the DB is the only source; set in the web only | NOT BUILT | W/run.py:844 | | Consistent with the audience statement. |
| RS11 | 33 | Decided 5: an invalid combination fails that pass; the daemon stays up | NOT BUILT | W/run.py:803-807 | | |
| RS12 | 70-78 | Run-shape flags stay CLI; `--ignore-db-settings`; the unit example passes `--screen-limit 40` | NOT BUILT | W/run.py:729-796; deploy/ats-worker.service.example:73 | | The example line is accurate. |
| RS13 | 80-81 | "Triage becomes one setting: off, openrouter-native or extract" | SUPERSEDED (not built) | W/run.py:781 | N8 | Conflict: a setting that turns triage off. |
| RS14 | 100-102 | An hourly tick replaces the fixed trigger | NOT BUILT | W/run.py:672 | | |
| RS15 | 106-108 | `config_json` already records effective values | MATCH | W/run.py:465-475 | | |
| RS16 | 114-122 | Settings table: today's fallbacks and defaults | MATCH | W/run.py:60, 795, 834, 858-860; W/config.py:43, 121, 143 | | |
| RS17 | 117 | Triage backend default: off | SUPERSEDED (not built) | W/run.py:781 | N8 | Conflict: makes "no triage" the default. |
| RS18 | 110-122 | The table has no age or evaluation-window setting | NOT BUILT | W/pipeline.py:732-733 | N13 | The window stays a constant; the note does not carry the one-age-setting change. |

---

## N/X violations

Quotes are at most 25 words.

| Doc path:line | N/X | Quote |
|---|---|---|
| docs/ARCHITECTURE.md:1 | N8 | "ATS tools with AI-assistant judgment" |
| docs/ARCHITECTURE.md:24-25 | N8 | "Optional hard-requirements screen" ... "Optional JEV keep/skip filter" |
| docs/ARCHITECTURE.md:29 | N8, N9 | "AI assistant judgment and Daily Brief" |
| docs/ARCHITECTURE.md:64-65 | N8 | "Optional assistance. The screen and JEV are bounded assistants, not the product's judgment." |
| docs/ARCHITECTURE.md:72-73 | N8 | "Durable task instructions or an accessible profile document define current preferences" |
| docs/ARCHITECTURE.md:11, 17 | N9 | "AI assistant (ChatGPT / Daily Job Brief)" ... "Daily recommendation and notification workflow" |
| docs/ARCHITECTURE.md:76-79 | N9 | "Delivery and durable state." ... "There is no persistent recommendation-delivery ledger (#95)." |
| docs/PRINCIPLES.md:48 | N8 | "Cheap optional assistance; the system eliminates, it does not recommend." |
| docs/PRINCIPLES.md:56 | N8 | "plus the optional JEV keep/skip filter" |
| docs/PRINCIPLES.md:60-61 | N8, N13 | "making every job buy a model call before it is visible" (listed as a smell) |
| docs/PRINCIPLES.md:24, 40-41 | N5 | "auto-sending anything beyond the alert" ... "a spurious alert costs one click" |
| docs/PRINCIPLES.md:110 | X4 | "LinkedIn/Indeed scraping is a section 4 non-goal" (stricter than the direction, which lists it as a candidate) |
| docs/PROGRESS.md:3-4 | N7 | "every open job the candidate can actually get, none they can't" |
| docs/PROGRESS.md:4 | N8 | "Optional hard-requirements screening is supported" |
| docs/PROGRESS.md:52-53 | N9 | "No persistent Brief delivery ledger." ... "background task/tunnel access still needs workflow-level acceptance." |
| docs/PROGRESS.md:57 | N8 | "Optional model quality remains bounded by corpus provenance." |
| docs/BACKLOG.md:148 | N9 | "Recommendation history (#95) is conditional on observed repeats." |
| docs/BACKLOG.md:152-153 | N9, X5 | "MCP writes beyond epic #152's scope: external-job import, saved assessments or Brief delivery history." |
| docs/BACKLOG.md:158-159 | N6, X4 | "Unexplored sources: LinkedIn's public `jobs-guest` endpoint (ToS caveat, low volume) and JobSpy as an aggregator." |
| docs/DAILY_BRIEF.md:3-4 | N9 | "A prompt template and acceptance checklist for a daily job brief" |
| docs/DAILY_BRIEF.md:121, 155 | N9 | "Acceptance checklist" ... "Run record" (the two sections, lines 121-168) |
| docs/DAILY_BRIEF.md:59-60 | N8 | "Include eligible unscored postings and advisory screening outcomes; screening is not fit or a recommendation." |
| CLAUDE.md:87-88, AGENTS.md:93-94 | N8 | "A self-hosted job-source, evidence and tracking system that an AI client (ChatGPT, Claude, Codex) drives over MCP." |
| CLAUDE.md:93, AGENTS.md:99 | N8 | "optional `--jev` keep/skip filter" |
| CLAUDE.md:30-31, AGENTS.md:31-32 | N8 | "ownership boundaries (an AI client orchestrates over MCP; epic #152)" |
| SK/session-boot/SKILL.md:48 | N8 | "ATS supplies job evidence/tools/tracking; the AI client owns primary judgment over MCP." |
| SK/onboard-me/SKILL.md:6-7 | N8 | "holds the profile and resume their AI client judges fit from" |
| SK/onboard-me/SKILL.md:39 | N8 | "The optional triage (keep/skip) stage" |
| SK/onboard-me/SKILL.md:90, 209 | N8 | "the optional `--jev` filter" ... "the optional keep/skip filter" |
| SK/onboard-me/SKILL.md:223 | N8 | "ask separately from the screen; off is a fine answer" |
| SK/onboard-me/SKILL.md:170 | N8 | "fit is the AI client's judgment" |
| SK/onboard-me/references/config.md:28 | N8 | "relevance is judged downstream" |
| SPECS/2026-11-20-candidate-profile-design.md:81, 103 | N8 | "triage (if configured)" ... "With no triage backend configured, passing requirements yields `keep`." |
| SPECS/2026-11-20-candidate-profile-design.md:88 | N13 | "Outside it, the posting's verdict is final `not_evaluated`" |
| SPECS/2026-11-20-candidate-profile-design.md:99-100 | N12 | "`job_postings.verdict` is one of `pending / keep / skip / discarded / not_evaluated`" (separators changed) |
| SPECS/2026-11-24-runtime-settings-design.md:80-81 | N8 | "Triage becomes one setting: `off / openrouter-native / extract`" (separators changed) |
| SPECS/2026-11-24-runtime-settings-design.md:117 | N8 | "triage backend ... `--jev`, `JEV_BACKEND` ... off" (table row) |

Borderline, recorded but not counted as violations:
- docs/ROADMAP.md:42, 54 (N9): the Daily Brief has a row in "Feature readiness" and is a ticket
  inside phase 5. N9 says "no roadmap phase"; it is not its own phase.
- docs/PROGRESS.md:29 (N9): the same ticket in the pick order.
- docs/DAILY_BRIEF.md:89 and W/mcp/server.py:97: the brief tells the client to rank. The ranking
  is produced by the client, so N1-N3 hold by their wording.
- docs/PRINCIPLES.md:115-116 against W/fetch/phenom.py:35-45 (N6): a bounded retry of a WAF 403
  is closer to backing off than to evasion, but the document calls any such loop a smell.
- docs/BACKLOG.md:73-74 (N6): Meta's "per-session `lsd` token" as an executor primitive to build.
- SK/onboard-me (N1 vocabulary): "match jobs for them" (SKILL 11), "surfaces real matches"
  (SKILL 28), "raises fit" (SKILL 122), "inflates the verdict" (profile.md 15). No product
  value is involved.

Code check for the same lines: no LinkedIn, Indeed or JobSpy source, no CAPTCHA, proxy or
login code in W/fetch or W/feed; no brief stage, delivery table or notification sender; no
runtime path orders postings by a model field.

## Design-note decisions (built or not, and conflicts with the direction)

candidate-profile-design.md (epic #223): 27 rows. BUILT 15, PARTLY BUILT 4, SUPERSEDED 3,
GONE 3, DIFFERS 2, NOT BUILT 0. The note is implemented. Three implemented decisions
conflict with the direction:
- CP15, triage "if configured" and `keep` without it (lines 81, 103). N8. Code: W/run.py:327-353,
  W/db.py:521-522.
- CP16, the separate 7-day evaluation window and the final `not_evaluated` (lines 84-89). N13.
  Code: W/pipeline.py:733, W/db.py:449-459.
- CP19, five verdict values as the reader contract (lines 99-100). N12. Code: schema:44,
  WEB/lib/job-stages.ts:15, W/mcp/server.py:212-214.
Two decisions are only partly delivered and the gap is a direction promise: CP9 and CP25, the
human rescue, exists through MCP only. The note's mitigation for the P3 conflict, "discards
stay visible in the Discarded bucket" (line 141), names a web view that does not exist (CP26).
The note is still "approved" with every slice merged.

mcp-read-path-research.md (#209, gates #257): 18 rows. Decisions: 4 NOT BUILT (option A,
decisions 2, 3, 4), 1 MATCH (decision 5), 1 UNDECIDABLE (decision 1). No decision conflicts
with the direction; decision 3 leaves the `list_jobs` shape to #258, which is where N12 has to
be met. The inventory in section 2 of the note is stale against the code in five places (MR2,
MR3, MR5, MR8, MR9): an agent porting from it would port tools and filters that no longer
exist and would assume no read-scope route exists.

runtime-settings-design.md (#252): 18 rows. Decisions: 7 NOT BUILT, 2 SUPERSEDED (not built).
Conflicts with the direction:
- RS13 and RS17: triage keeps a value `off` and `off` is the default (lines 80-81, 117). N8,
  and it contradicts "every stored posting is evaluated".
- RS18: the settings in scope contain no age setting. The 7-day window stays a code constant
  (W/pipeline.py:732-733), so building the note as written leaves N13 open.
- Soft: the screen backend list keeps `none` (W/screen_providers.py:75-76), which reduces the
  requirements stage to its code gates. The note does not discuss it.
The "Today" section of the note is accurate (RS2-RS5, RS7, RS15, RS16) except RS6.

## PROGRESS and BACKLOG entries that are already fixed or stale

Already fixed:
- BACKLOG.md:65-72, "custom has no chained detail call". Fixed by 2f45e53 (#82, 2026-08-08):
  W/fetch/custom.py:131-152, W/fetch/_detail.py:36-49, WEB/lib/recipe.schema.json:46-55. Only
  the `html` list mode in the same entry is still open. REJECTED.md:167-172 repeats the stale
  premise as a reopen trigger.
- BACKLOG.md:58-60, retry "exists only in phenom; port it when a second board 429s". Workday
  has it since 3e49bab (#273): W/fetch/_pacing.py:72-90, W/fetch/workday.py:20-29.
- BACKLOG.md:22-23, "before moving preferences into the DB (#157)". Done: e72c39b, 432471c;
  schema:227-249.

Partly fixed:
- BACKLOG.md:19-21, per-source JD observation: board health (#231), W/db.py:192-233.
- BACKLOG.md:138-142, "nothing detects a worker that is up and producing nothing": board
  health, the pass record (schema:256-268) and the backend breaker (W/pipeline.py:705-723)
  cover most of it; there is still no alert.

Stale wording on an entry that is still true:
- PROGRESS.md:11-14: the only In-flight entry describes an epic whose four slices are merged.
  It reads as a live claim on the claim registry.
- PROGRESS.md:45-49 and ROADMAP.md:33: the lists of boards "never closed by absence" omit that
  workday, smartrecruiters, oracle and jobvite are closed by a per-id 404/410 recheck
  (W/pipeline.py:592-642), and that phenom, icims, custom and browser have no closure at all.
- BACKLOG.md:77-80: "a later `candidate.locations` edit cannot reclaim it" uses the config-era
  name and a pre-look-forward premise.
- BACKLOG.md:26-28: the usage snapshot also follows a claude-code screen.
- BACKLOG.md:11-14: the mechanism named (str-or-None) does not describe the tool named
  (`update_application_notes.text` is a plain `str`, W/mcp/server.py:616).
- ARCHITECTURE.md:54 and candidate-profile-design.md:162-163 still wait on #157.

Stale because the direction changed (the entry treats as product work something the direction
excludes): PROGRESS.md:52-53; BACKLOG.md:148, 152-153, 158-159.

Undecidable from code (live data, private corpus or a runtime observation): PROGRESS.md:31-32,
39-41, 57-58; BACKLOG.md:40-43, 73-76, 86-89, 98-99; the eval debt in BACKLOG.md:122-123.

## CLAUDE.md vs AGENTS.md

`diff CLAUDE.md AGENTS.md` (raw, 129 against 135 lines). CLAUDE.md:4 says the delegation rule
is the only intended difference. The delegation rule is CLAUDE.md:73-76, absent from AGENTS.md
as stated. Further differences:

1. Hook. CLAUDE.md:116-117 lists "a PreToolUse hook" as privacy enforcement; AGENTS.md:122-123
   does not. Correct in effect (the hook is Claude Code's, .claude/settings.json:19-30) but not
   declared as an intended difference.
2. Skills section. AGENTS.md:78-89 has one, with the symlink and the Codex check; CLAUDE.md
   has none and names only session-boot (line 13).
3. Same-commit rule. CLAUDE.md:40-43: update SPEC, PROGRESS and CHANGELOG "as applicable", with
   what goes in each. AGENTS.md:40-41: update all three, unqualified.
4. session-boot pointer. CLAUDE.md:13-14 sends the reader to the skill for the read order;
   AGENTS.md:15-17 does not.
5. DEVELOPMENT.md summary. CLAUDE.md:27-28: "verify-gate evidence table, definition of done,
   team protocol". AGENTS.md:29-30: "the verify gate, definition of done, and the
   branch/PR/merge protocol (section 7)".
6. Worker purity. CLAUDE.md:112 ends "Keep it that way."; AGENTS.md:117-118 drops it.
7. Wording and form only: section titles ("The docs" / "Read before you touch code", "Agent
   conduct" / "Working rules"), markdown links against bare paths, the PRINCIPLES sentence, the
   force-push line, "Run `make help`", an arrow.

No factual sentence differs in content between the two. Every factual line of both was checked
(rows C1-C20, AG1-AG7): 15 MATCH, 5 DIFFERS in CLAUDE.md; the five are shared by AGENTS.md
except C1.

## Contradictions between documents

1. Read order. docs/DEVELOPMENT.md:17-19 and its kickoff template (:234-235): read SPEC,
   PROGRESS and PRINCIPLES "before touching anything". CLAUDE.md:11-14 and AGENTS.md:15-17: only
   "In flight" is unconditional. SK/session-boot/SKILL.md:15-17, 58-60: SPEC is too big to read
   whole; PRINCIPLES on a fork only. PRINCIPLES.md:6-8 calls DEVELOPMENT the protocol that makes
   consulting it mandatory.
2. Inside CLAUDE.md: line 69-70 ("every session reloads them") against line 11-14.
3. Source of truth. CLAUDE.md:16-17 and AGENTS.md:19-20: SPEC. positioning:4, 150-151: the
   direction governs, and any document that does a listed thing is out of date. ROADMAP.md:3-12:
   the Not doing list tests scope, ARCHITECTURE defines boundaries, SPEC current behavior.
   PROGRESS.md:5-7: ARCHITECTURE separates current from target. ARCHITECTURE.md:3: "the
   ownership boundary". No document ranks the direction against SPEC or ARCHITECTURE, and
   ARCHITECTURE's ownership table disagrees with the direction's (positioning:47-53).
4. Spec lifecycle. docs/DEVELOPMENT.md:48-51: a spec is deleted in the PR that lands its work.
   docs/DEVELOPMENT.md:100-103: move its Status to `shipped <date>`. CLAUDE.md:49-51: no
   `SHIPPED` markers. candidate-profile-design.md:3: still "approved", all slices merged.
5. Merge authority. docs/DEVELOPMENT.md:169: a session merges its own PR after CI and a
   fresh-subagent review. docs/DEVELOPMENT.md:222: "Do not self-merge or deploy." AGENTS.md:4-5
   says the subagent policy does not apply to other agents while AGENTS.md:76 hands them to
   section 7, whose merge rule requires a subagent (:186, :200).
6. Completed work. CLAUDE.md:49-51 ("Delete a finished item") against PROGRESS.md:11-14.
7. Resume, rubric and preferences. ARCHITECTURE.md:16 gives the AI assistant the "Resume and
   recommendation rubric"; ARCHITECTURE.md:72-74 puts preferences in a profile document in the
   AI client; the same row's product cell, candidate-profile-design.md:30-32, 57 and
   positioning:16-17 put preferences in the one candidate profile (code: schema:239-241).
   SK/onboard-me/SKILL.md:130-148 writes a second profile, personal_profile.txt, with TARGET and
   ANTI-TARGETS for the AI client; DAILY_BRIEF.md:20 attaches "private candidate preferences"
   to the task.
8. Product-owned or AI-owned judgment. positioning:60-62 and ROADMAP.md:36-37 (the product's
   own judgment, not optional) against ARCHITECTURE.md:1, 64-65, PRINCIPLES.md:48,
   PROGRESS.md:4, CLAUDE.md:87-88 and SK/session-boot/SKILL.md:48.
9. Closure priority. positioning:200-201: priority goes first to closure on the board types
   absence does not cover. ROADMAP.md:33, 66-68: that work is "after the release".
10. Ranking. REJECTED.md:25: "Reopen only with a held-out measurement beating chronological
    order." positioning:153-162: N1-N3 are under "Never".
11. LinkedIn. PRINCIPLES.md:110: a non-goal. positioning:188-189 and ROADMAP.md:69-72: an
    unselected exploration candidate. BACKLOG.md:158-159: an unexplored source.
12. Default screen. PRINCIPLES.md:57-58: Codex Luna/medium "is selected". CLAUDE.md:128: the
    default is local `qwen3.5:4b` (code: W/run.py:60).
13. Retry. PRINCIPLES.md:115-116 (a smell) against PRINCIPLES.md:191 (the RETRY row) and
    BACKLOG.md:58-60 ("port it").
14. Rescue. ROADMAP.md:35 ("human rescue" shipped) and ARCHITECTURE.md:15 ("can be
    overridden") against BACKLOG.md:131-134 ("No web rescue for a wrong discard").
15. Visibility of cuts. ROADMAP.md:26 (step 3 works today) and candidate-profile-design.md:141
    ("the Discarded bucket") against the web, which lists kept postings only.
16. Daily Brief. positioning:64-66 and ROADMAP.md:42 (an example, not a feature) against
    DAILY_BRIEF.md:121-168, PROGRESS.md:52-53, BACKLOG.md:148, 152-153, ARCHITECTURE.md:76-80.
17. Setup path. positioning:30-31, ROADMAP.md:21 and runtime-settings-design.md:31-32 (finish
    in the web, no file edited) against SK/onboard-me (edit config.yaml and .env, run the worker
    by hand) and SK/onboard-board/SKILL.md:142-143 (set `enable_browser_sources` in config).
18. Topology. PRINCIPLES.md:162 ("one `docker compose up`") and PRINCIPLES.md:140 ("two
    containers") against CLAUDE.md:123-125 (a native worker); PRINCIPLES.md:158 ("no auth")
    against ARCHITECTURE.md:49-51 (bearer keys).
19. iCIMS. PRINCIPLES.md:112-113, 216-217 (deferred, infeasible via requests) against
    SK/onboard-board/SKILL.md:32-33 (icims is a supported platform).
20. custom detail. BACKLOG.md:65 and REJECTED.md:167-172 (no chained detail call) against the
    recipe schema the onboard-board skill names as authoritative (WEB/lib/recipe.schema.json:46-55).
21. Web tab name. SK/onboard-me/SKILL.md:206 ("Watchlist" tab) against
    SK/onboard-board/SKILL.md:165 ("Sources tab").
22. Where the watchdog rejection is recorded. docker-compose.yml:121 ("see PROGRESS") against
    REJECTED.md:26.
23. Where open defects live. CLAUDE.md:18-19 (PROGRESS holds "open defects") against
    CLAUDE.md:21-22 and BACKLOG.md:3-4 (BACKLOG holds "residual defects").

## Would mislead an agent

1. No route to the direction. CLAUDE.md, AGENTS.md, all three skills, DEVELOPMENT.md and
   PRINCIPLES.md never name the direction document or its Not doing list (grep "positioning",
   "elimination": none). An agent that boots as instructed reads "SPEC ... Source of truth"
   and never meets N1-N13.
2. SK/session-boot/SKILL.md:48 tells every working session that the AI client owns primary
   judgment. An agent would treat the two stages as optional helpers and move decisions into
   MCP. Code: W/db.py:427-430.
3. CLAUDE.md:87-88 and :30-31, "an AI client ... drives over MCP" / "orchestrates". The worker
   schedules itself (W/run.py:947); MCP cannot start a pass or confirm a profile
   (W/mcp/server.py:358-369).
4. ARCHITECTURE.md:64-65 and the diagram at 24-25: "not the product's judgment".
5. ARCHITECTURE.md:68-70: says the expiry recheck skips `new` rows. It selects them
   (W/db.py:620-625).
6. ARCHITECTURE.md:47-48: says the default list hides only a JEV skip. It also hides
   `discarded` (W/mcp/read_repository.py:250).
7. ARCHITECTURE.md:72-74 with DAILY_BRIEF.md:20: preferences belong in the AI client. An agent
   building a downstream workflow would ignore `get_candidate_profile`.
8. PRINCIPLES.md:60-61: evaluating every posting before it is visible is called a smell. An
   agent citing principles would block the "one state model" work the direction requires.
9. PRINCIPLES.md:112-113, 216-217: iCIMS "deferred". An adapter ships (W/fetch/icims.py).
10. PRINCIPLES.md:57-58: Codex Luna "is selected". The default is ollama (W/run.py:60).
11. PRINCIPLES.md:115-116: retrying a 429 is a smell, while two adapters do it and the same
    file's policy table says RETRY.
12. PROGRESS.md:11-14: reads as an active claim on epic #223. Nothing is in flight.
13. ROADMAP.md:26: "Steps 3 and 5 work today". An agent would skip the cut list, the web
    rescue and the applied-posting behavior in MCP.
14. BACKLOG.md:65-72 and REJECTED.md:167-172: an agent would build a chained detail call that
    exists, or send list-only boards to the browser rung.
15. BACKLOG.md:58-60: "port it" to a second board; Workday already has its own pacer.
16. BACKLOG.md:22-23: plans work "before moving preferences into the DB".
17. REJECTED.md:107-109: names `--rescreen-screened` and the policy hash as the standing
    answer. Both are gone, and the standing decision is "no manual re-evaluate".
18. REJECTED.md:98-103: tells an agent that run-observability tables are rejected and "the
    output is not kept". `worker_runs` keeps it (schema:256-268).
19. candidate-profile-design.md:141: "the Discarded bucket". No such view exists.
20. mcp-read-path-research.md:61-73, 92-94: the inventory an agent would port from for #257
    lists two removed tools, two removed filters, a renamed field, 14 tools and "no GET route".
21. runtime-settings-design.md:80-81, 117: an agent building #252 as written ships a triage
    `off` default.
22. SK/onboard-me/SKILL.md: the table has a Step 9 (confirm) but the body ends at Step 8,
    "the finish line", and promises postings in "Discovered Jobs" after the first pass. With an
    unconfirmed profile that list is empty (W/run.py:303-311). Also: "Watchlist" tab (206),
    "Categories button" (164), bare `python` (159, 245), a second profile file (130-148), a
    direct write to `app_settings` (159), and the trigger text "tuned to match jobs for them" (11).
23. SK/onboard-me/SKILL.md:32-33, 169-170: "only screens", "the ONLY things that discard".
    Triage also cuts.
24. SK/onboard-board/SKILL.md:165-167: "editing it after the first run does nothing". An empty
    table re-seeds, and `--import-companies` exists (W/run.py:216-218, 874-881).
25. CLAUDE.md:111-112: "Real services are wired only in run.py". The MCP server wires its own
    (W/mcp/server.py:634).
26. CLAUDE.md:109-110: "Status/category enums live in constants.ts". Posting states do not
    (WEB/lib/job-stages.ts:15; W/mcp/read_repository.py:48-50, 102).
27. CLAUDE.md:69-70: "every session reloads them" invites loading CHANGELOG.md (320 KB).
28. DAILY_BRIEF.md:56-61: teaches a downstream client that screening is "advisory" and never
    mentions the stored verdict or the `status` filter.
29. SK/session-boot/SKILL.md:53-54: "section 6 deployment". Deployment is SPEC section 12.

## Results for the known leads

| Lead | Result | Evidence |
|---|---|---|
| 8, BACKLOG.md:158-159 keeps JobSpy | Confirmed | Row B32. No code. |
| 9, PRINCIPLES.md:110 makes LinkedIn a non-goal | Confirmed | Row P18. REJECTED.md has no LinkedIn entry. |
| 10, PROGRESS.md:3-4 has no source qualifier | Confirmed | Row G1. |
| 11, documents call a stage optional or the AI client the judge | Confirmed, and wider | In this zone: ARCHITECTURE, PRINCIPLES, PROGRESS, CLAUDE.md, AGENTS.md, session-boot, onboard-me, and three stage 1 did not list: DAILY_BRIEF.md:59-60, candidate-profile-design.md:81, 103, runtime-settings-design.md:80-81, 117. In code triage is optional (W/run.py:781) and the screen is not (W/run.py:328). |
| 14, runtime-settings keeps triage `off` as default | Confirmed | Rows RS13, RS17. Not built. |
| 15, the brief has an acceptance checklist and a run record; PROGRESS and BACKLOG treat the ledger as product work | Confirmed | Rows D1, D13, D14, G13, B30, B31. The code holds no brief state. |
| 19, the web has no rescue control | Confirmed | Row B28: WEB/components/JobsView.tsx:140 is the only override sender and sends `skip`. |
| 29, ARCHITECTURE.md:68-70 describes a recheck the code does not have | Confirmed | Row A29: W/db.py:620-625. |
| 32, documents describe mechanisms #223 removed | Confirmed | Rows R13, MR3, MR5, MR8, B4, CP2. Code remnants are limited to the migration (W/jev.py:69, W/migrate_profile.py:110) and comments. |
| 33, the document system contradicts itself | Confirmed, and wider | Contradictions 1-6; new: 9 (closure priority), 10 (ranking reopen), 23. |
| 37, onboard-me edits files, runs the worker by hand, uses fit vocabulary | Confirmed | Rows O1-O30; mislead item 22. |
| ARCHITECTURE.md:16 against :72-74 against one candidate_profile row | Confirmed | Rows A8, A9, A30; contradiction 7. |
| ROADMAP.md:26, steps 3 and 5 work today | Refuted for step 3 in the web; partly for step 5 | Rows M2, M3. |

One correction to stage 1 (FINDINGS.md 1.10): not every `/api/v1` handler requires
read-write. `GET /api/v1/link-suggestions` authorizes at read scope
(WEB/app/api/v1/link-suggestions/route.ts:7-8; WEB/lib/api-v1.ts:59-60).

## Counts by status per document

Counted from the Status column of the tables above (one row, one status; the first word
decides). Columns: M = MATCH, D = DIFFERS, G = GONE, U = UNDECIDABLE, ST = STILL TRUE,
AF = ALREADY FIXED, PF = PARTLY FIXED, B = BUILT, PB = PARTLY BUILT, NB = NOT BUILT,
S = SUPERSEDED.

| Document | Rows | M | D | G | U | ST | AF | PF | B | PB | NB | S |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| docs/ARCHITECTURE.md | 36 | 17 | 13 | 0 | 6 | | | | | | | |
| docs/PRINCIPLES.md | 32 | 14 | 15 | 2 | 1 | | | | | | | |
| docs/DAILY_BRIEF.md | 14 | 8 | 2 | 0 | 4 | | | | | | | |
| docs/PROGRESS.md | 16 | 6 | 2 | 0 | 3 | 5 | 0 | 0 | | | | |
| docs/BACKLOG.md | 32 | 0 | 0 | 0 | 6 | 21 | 3 | 2 | | | | |
| docs/REJECTED.md | 23 | 17 | 4 | 1 | 1 | | | | | | | |
| docs/ROADMAP.md | 16 | 10 | 5 | 0 | 1 | | | | | | | |
| positioning (lines 90-96, 194-201) | 9 | 5 | 1 | 0 | 3 | | | | | | | |
| CLAUDE.md | 20 | 15 | 5 | 0 | 0 | | | | | | | |
| AGENTS.md (AGENTS-only rows) | 7 | 4 | 2 | 0 | 1 | | | | | | | |
| SK/session-boot | 8 | 5 | 3 | 0 | 0 | | | | | | | |
| SK/onboard-me | 30 | 17 | 9 | 0 | 4 | | | | | | | |
| SK/onboard-board | 12 | 10 | 2 | 0 | 0 | | | | | | | |
| candidate-profile-design.md | 27 | 0 | 2 | 3 | 0 | | | | 15 | 4 | 0 | 3 |
| mcp-read-path-research.md | 18 | 7 | 3 | 3 | 1 | | | | 0 | 0 | 4 | 0 |
| runtime-settings-design.md | 18 | 8 | 1 | 0 | 0 | | | | 0 | 0 | 7 | 2 |
| Total | 318 | 143 | 69 | 9 | 31 | 26 | 3 | 2 | 15 | 4 | 11 | 5 |

N/X violation table: 37 rows (N8 24, N9 8, N13 2, X4 2, N5 1, N6 1, N7 1, N12 1, X5 1; a row
can carry two tags). Six more items are listed as borderline.

In BACKLOG.md, 10 of the 21 STILL TRUE rows carry a qualifying note (stale wording, an
incomplete statement, or "not built"); the three ALREADY FIXED rows are B4, B12 and B14.

## Not finished

- BACKLOG.md:86-89 (SSRF residual shapes) was not traced through W/util.py.
- BACKLOG.md:11-14 needs the MCP SDK to be executed; it was read only.
- The six headers of personal_profile.txt.example were not checked (the directory is off
  limits); row O8 is UNDECIDABLE for that reason.
- The "26 unauthenticated server actions" figure was compared with the compose comment, not
  recounted.
- The evals.json files under the two onboard skills were not reviewed.
- Claims that need the live database, a private corpus or a browser session are marked
  UNDECIDABLE and were not pursued.
