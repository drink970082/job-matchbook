# Stage 2 - SPEC 7.1 worker (run.py, config.py, fetch/, feed/, preselection/, db.py, pipeline.py)

Scope: `docs/SPEC.md` lines 425-799 and 1338-1460, checked against
`apps/worker/ats_worker/` at fa6db1d. Criterion:
`docs/superpowers/specs/2026-11-20-elimination-filter-positioning.md` (N1-N13, X1-X7).

Conventions: `S:` is a `docs/SPEC.md` line. Code paths are relative to
`apps/worker/ats_worker/` unless they start with `apps/` or `docs/`. Status is MATCH,
DIFFERS, GONE or UNDECIDABLE. Tests were located, not run. Web and MCP code was opened only
to settle a claim made inside these SPEC ranges; those rows say so.

## run.py (S:427-507)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| R1 | 427-431 | `--once` is one pass; the daemon fires on wall-clock slots; `cron_hours(h)` renders `range(0,24,h)` (4 -> 0,4,8,12,16,20) | MATCH | run.py:647-654, 672, 923-925 | | |
| R2 | 431 | The daemon runs no pass at launch | MATCH | run.py:942-947 | | |
| R3 | 431-432 | `--run-now` runs one pass at start and is rejected with `--once` | MATCH | run.py:812-814, 945-946 | | |
| R4 | 432-433 | A pass is fetch -> feed -> expire -> standalone screen (`pipeline.run_screen`) | DIFFERS | run.py:199-201, 216-218, 235, 248, 274, 283, 292, 303, 328, 339-349 | N8, N13 | Executed order: migration guard -> profile load or seed -> watchlist seed -> fetch -> feed -> expire -> `db.age_out` -> stop if fetch-only -> stop if profile unconfirmed -> screen -> triage. The sentence omits age-out, the confirmation gate and triage. |
| R5 | 434 | `--config`, `--env`, `--db` (`DB_PATH`, default `../web/prisma/applications.db`) | MATCH | run.py:752-757 | | |
| R6 | 435-436 | `--model` (`OLLAMA_MODEL`) is consulted only for the ollama backend | MATCH | run.py:69-76, 758-760 | | |
| R7 | 436 | `--screen-backend` / `SCREEN_BACKEND` is one of six values | DIFFERS | screen_providers.py:65-77; run.py:64; apps/worker/.env.example:11-12 | | Five values: ollama, codex, claude-code, api, none. S:811 says five. |
| R8 | 437-439 | `--screen-model` overrides the backend default; codex defaults to `gpt-5.6-luna`; claude-code uses the CLI's own | MATCH | run.py:767-768; screen_providers.py:68-71 | | |
| R9 | 439-440 | `--screen-effort` (`SCREEN_EFFORT`), Codex reasoning effort, default medium | MATCH | run.py:63, 188, 771-773; screen_providers.py:68 | | Only codex has `effort=True`. |
| R10 | 440-441 | `--screen-limit N`, positive provider-call cap, default 40 or `SCREEN_LIMIT` | MATCH | run.py:775-777, 832-838 | | |
| R11 | 441-442 | `--screen-unlimited` removes the cap; breaker and result cache stay active | MATCH | run.py:778-831; pipeline.py:920; db.py:407-424 | | |
| R12 | 442-443 | `--screen-workers` default 1 | MATCH | run.py:794-796; pipeline.py:855 | | Flag default is 0, which selects 1; env `SCREEN_WORKERS`. |
| R13 | 443-444 | `--fetch-only` runs fetch/feed/expire then stops before any screen call; a quota-free board refresh | DIFFERS | run.py:283-287 before 292-296; pipeline.py:160 | N13 | A fetch-only pass also runs `db.age_out` (pending postings outside the 7-day window become `not_evaluated` for good) and the fetch-time gate still stores `discarded` verdicts. It is quota-free, not verdict-free. |
| R14 | 444-445 | `--screen-only` is an accepted no-op alias | MATCH | run.py:738-741, 816 | | Read only by the mutual-exclusion check. |
| R15 | 446-448 | `--refresh-unscored --refresh-source smartrecruiters --refresh-limit N`: standalone, needs `--once`, explicit adapter, limit 1-25, no intake or screening | MATCH | run.py:161-182, 742-749, 819-825; pipeline.py:645 | N1 (name only) | |
| R16 | 449 | `--import-companies` seeds the watchlist from config and exits | MATCH | run.py:874-881 | | |
| R17 | 449-452 | The three modes are mutually exclusive; invalid combinations and a non-positive cap fail before config load or DB work, in CLI and `run_once` | MATCH | run.py:816-842 before 844; run.py:153-169 before 170 | | `--jev` combination checks run after config load (run.py:845-869). `run_once` has no screen-only parameter. |
| R18 | 427-449 | The "Flags:" list is the CLI | DIFFERS | run.py:781-793 | N8 | `--jev`, `--jev-backend` (`JEV_BACKEND`), `--jev-limit`, `--jev-max-usd` exist and are absent from this list (they are at S:954-997). The run.py bullet reads as if a pass has no triage. |
| R19 | 452-454 | Each pass auto-seeds `watched_companies` from `config.companies` when the table is empty and reads the watchlist from the DB | MATCH | run.py:216-219 | | Fires on every pass with an empty table, fetch-only included. See C10. |
| R20 | 454 | run.py is the only module that knows about secrets and external services | DIFFERS | usage.py:158, 240-261, 303-356; screen_providers.py:58-62; run.py:384 | | `usage.py` reads the Codex and Claude CLI credential files and calls the quota endpoints with urllib, uninjected. `screen_providers._api` reads `SCREEN_API_KEY`. |
| R21 | 455-457 | `run_fetch` / `run_feed` `fetch_fn` / `detail_fetch_fn` default to None | MATCH | pipeline.py:44, 69-70, 385-386 | | |
| R22 | 456-458 | `screening.screen_posting`'s `http` defaults to None and run.py passes the screen's `http=requests` at each call site | GONE | screening/engine.py:106-107; run.py:314-321 | | `screen_posting(posting, *, extract=None, candidate=None, num_ctx=8192)` has no `http` parameter. `http=requests` goes to `make_screener` (run.py:315). S:806-810 states the real seam. |
| R23 | 457-458 | run.py supplies `fetch_company` and `fetch_one_company` at each call site | MATCH | run.py:236, 254-257, 276-277 | | |
| R24 | 459-463 | Every pass runs inside `pass_lock`: non-blocking flock on `<resolved --db>.pass.lock`, per pass, keyed on the resolved path | MATCH | run.py:494-504, 545-641, 896 | | |
| R25 | 463-464 | Lock refused: `--once` exits non-zero naming the holder pid; a scheduled firing skips the slot | MATCH | run.py:618-622, 910-921 | | |
| R26 | 464-467 | An unwritable lock file degrades to an `O_RDONLY` hold; only the pid record is lost; both sides announce | MATCH | run.py:511-534, 578-590, 623-632 | | |
| R27 | 467-468 | Other open failures fail loud | MATCH | run.py:591-602 | | |
| R28 | 468-469 | The worker reads no resume or profile file | DIFFERS | run.py:449; jev.py:94-101; apps/worker/config.yaml.example:147-152 | | When no profile row exists and `jev_dir` is set, the seed reads `profile-binding.json`, `question-pack.json`, `yoe-pack.json`, `yoe-context.txt`. No resume is read. |
| R29 | 470-471 | Every pass except `--refresh-unscored` writes one `worker_runs` row | MATCH | run.py:174-182, 205 | | A pass that raises at the migration guard (run.py:199-200) or on a malformed profile (run.py:201) writes none. |
| R30 | 471-475 | `start_pass` inserts `running` with the mode flags and the `_pass_config` allowlist | MATCH | run.py:189-194, 465-475; db.py:855-868 | | |
| R31 | 475-477 | A row still `running` is marked `failed` / `abandoned`, `finished_at` null | MATCH | db.py:861-862 | | |
| R32 | 477-479 | Each stage tally is written as it finishes; keys `fetch`, `feed` per feed, `expire`, `verdict` (`aged_out`), `screen`, `triage` | MATCH | run.py:210-212, 239, 269, 278, 284, 306, 328, 349 | N13 | The `verdict.aged_out` tally is the count of stored postings left unevaluated. |
| R33 | 480-483 | A raising pass rolls back, is marked `failed` / `crashed` with `finished_at`, re-raises; the end sets `ok` | MATCH | run.py:355-361; db.py:877-889 | | |
| R34 | 483-485 | Stage failures the pass survives (dead screen backend, skipped triage) are counted | MATCH | run.py:373-389; pipeline.py:206-215, 698-723 | | A failed feed download is not survivable: see L3. |
| R35 | 485-492 | Fetch tallies and the identity `listed` = sum of seven buckets; a failed board adds nothing | MATCH | pipeline.py:72-76, 138-149, 199-202, 211-212 | N11 ok | Scope drops (`dropped_title`, `dropped_age`) and cuts (`discarded`) are separate keys. |
| R36 | 492-497 | Feed tallies in non-overlapping buckets that sum to `listings` | MATCH | pipeline.py:429-432, 461-498, 521-537 | | |
| R37 | 496-497 | `resolved` splits into `dropped_age_board` + `inserted` | DIFFERS | pipeline.py:425, 516-520, 565-568 | | A resolved posting the upsert finds already stored is in neither. Workday feed ids are re-fetched every pass because `existing_external_ids` cannot match the stored GUID. |
| R38 | 497 | Expire tally `checked`, `closed`, `inconclusive` | MATCH | pipeline.py:639-641 | | |
| R39 | 498 | Screen tally = `run_screen` tally plus `disqualified_by_reason` and `errors_by_category` | DIFFERS | pipeline.py:851-853; run.py:306-307, 366; pipeline.py:809-824 | | True for a confirmed pass. An unconfirmed pass records `{"skipped": "profile not confirmed", checked, would_discard, would_discard_by_reason}`, not listed here. |
| R40 | 499-501 | Triage tally, or `{"skipped": no_api_key / no_profile / invalid_packs / provider category}`; `no_profile` covers "no profile row" | DIFFERS | run.py:303-311, 380-389, 415-417 | | `{"skipped": "profile not confirmed"}` (run.py:308-309) is missing from the list. "No profile row" cannot reach `no_profile`: with no row `db.profile_confirmed` is False and the pass returns at run.py:303-311. |
| R41 | 502 | Watchlist fetch counts are per listing per pass, including listings already stored | MATCH | pipeline.py:63-67, 202 | | |
| R42 | 502-503 | The daemon refuses to start, naming `make db-push`, with no `worker_runs` table | MATCH | run.py:933-935 | | Daemon path only. |
| R43 | 504-507 | A pass raises before reading or seeding the profile while `db.needs_evaluate_once_migration` holds | MATCH | run.py:199-201, 936-937; db.py:433-446 | | `--refresh-unscored` returns before this guard (run.py:174-182). |

## config.py (S:508-531)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| C1 | 508-511 | `source` must be in `VALID_SOURCES` (eleven listed); oracle and jobvite excluded | MATCH | config.py:35-36, 263-267 | | |
| C2 | 511-512 | A `custom` / `browser` row must carry a `recipe` mapping that passes the schema, else `ConfigError` naming the key | MATCH | config.py:41, 271-281; recipe_schema.py:14-23 | | |
| C3 | 512-515 | `_valid_slug`: `[A-Za-z0-9._/-]`, no `..`, no leading, trailing or doubled `/` | MATCH | config.py:68-73, 268-270 | | |
| C4 | 512-513 | The same charset rule as the web boundary | DIFFERS | apps/web/src/lib/board-url.ts:25; config.py:68; db.py:167-189 | | The web also admits single inner spaces for ashby and smartrecruiters slugs. `_valid_slug` runs only on `config.yaml` companies; watchlist rows read from the DB are not re-checked by it. |
| C5 | 515-518 | Exposes `companies`, `enable_browser_sources` (default off), `title_filter`, `title_exclude`, `max_age_days`, `candidate` (`is_empty()`), `jev_dir` | MATCH | config.py:104-113, 126-146 | | |
| C6 | 518-521 | The five are seed-only: fill `candidate_profile` once; then the row wins and a differing set key is logged each pass; an empty config seeds nothing | MATCH | run.py:438-462; profile.py:273-363 | | `jev_dir` is reported whenever it is set (profile.py:361-362). The seeded row has `confirmed_at` NULL (db.py:289-298). |
| C7 | 521-527 | `schedule_hours` must divide 24 (1,2,3,4,6,8,12,24); `ConfigError`; separate message for 0 or negative | MATCH | config.py:43, 156, 192-214 | | Default 24. |
| C8 | 527-529 | Bad source or missing field is a clear startup error | MATCH | config.py:239-249, 259-267 | | Unknown top-level keys also raise. |
| C9 | 529-530 | `feeds` is an optional mapping; only `simplify`; `enabled`, `categories`, optional `url` | MATCH | config.py:48-49, 287-316 | X6 ok | One feed exists. |
| C10 | 531 | `companies` is consumed only by the one-time watchlist import | DIFFERS | run.py:216-218, 874-881 | | The import repeats on every pass that finds `watched_companies` empty, so emptying the watchlist in the web refills it from the file. `config.yaml.example:15-16` ships two uncommented example rows. |

## fetch/ (S:532-744)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| F1 | 532-533 | One module per source, registered in `fetch/ADAPTERS` | MATCH | fetch/__init__.py:16-30 | | Thirteen. |
| F2 | 533-534 | Each returns the unified posting dict (`title`, `location`, `url`, `description`, `external_id`) | DIFFERS | util.py:14-23; db.py:77-86 | | Real keys: `source`, `external_id`, `company_name`, `job_title`, `location`, `job_url`, `description`, `posted_at`. `upsert_postings` indexes `job_title`, `job_url`, `company_name`. |
| F3 | 535-536 | Per-board adapters expose `fetch(slug, ...)` and are watchlist-capable | MATCH | fetch/__init__.py:169-187 | | |
| F4 | 537-540 | Per-listing adapters expose `fetch_one(slug, external_id, ...)`, routed by `DETAIL_SOURCES` / `fetch_one_company` | MATCH | fetch/__init__.py:67, 226-235 | | workday and smartrecruiters expose both. |
| F5 | 541-542 | `filter_postings`: case-insensitive title-substring keep-list | MATCH | fetch/__init__.py:87-103 | | |
| F6 | 543-548 | `prefilter_postings(postings, *, title_filter, title_exclude, max_age_days, now)`; null or unparseable `posted_at` and 0 both keep | MATCH | fetch/__init__.py:106-116, 149-166 | N13 | This is the scope age. The evaluation window is a second, independent age (pipeline.py:733). |
| F7 | 549-560 | `exclude_matcher`: whole-word, None for an empty list, lookarounds instead of `\b` | MATCH | fetch/__init__.py:119-146 | | |
| F8 | 562-573 | The matrix test checks Platform against `ADAPTERS` and Watchlist `yes` against `VALID_SOURCES`, skips `via ` rows; three columns unguarded | MATCH | apps/worker/tests/test_source_enums_sync.py:66-109 | | |
| F9 | 575-590 | Matrix rows: hosts, adapter shape, feed router, watchlist | MATCH | fetch/__init__.py:16-30, 67; feed/resolve.py:29-59, 104-108; config.py:35-36 | | |
| F10 | 592-595 | greenhouse, lever, ashby endpoints; workday CXS list + per-job detail; slug `tenant/datacenter/site` | MATCH | fetch/greenhouse.py:13; fetch/lever.py:13; fetch/ashby.py:13; fetch/workday.py:25, 44-53 | | |
| F11 | 595-602 | Workday pacer: 0.5s per host; 429 retried 3 times after `Retry-After`, else 2/4/8s; 120s local cooldown; `Retry-After` above 30s cools 120-900s | MATCH | fetch/_pacing.py:30-35, 38-43, 72-90; fetch/workday.py:29, 137, 158, 173; source_lifecycle.py:78-79 | N6 ok | Spacing plus honoring `Retry-After` is compliance, not evasion. |
| F12 | 603-611 | pinpoint, smartrecruiters, workable, oracle, jobvite (`?error=404` read as 404), icims, phenom endpoints | MATCH | fetch/pinpoint.py:15; fetch/smartrecruiters.py:22; fetch/workable.py:16, 47; fetch/oracle.py:24-25; fetch/jobvite.py:20, 79-84; fetch/icims.py:21, 104-107; fetch/phenom.py:129-130, 143, 189-190 | | |
| F13 | 612-613 | `phenom` is the one adapter with throttle handling; the only board that has ever rate-limited | DIFFERS | fetch/_pacing.py:1-20; fetch/workday.py:28-29 | | Workday has a pacer with 429 retry and cooldown. S:595-602 says so. |
| F14 | 613-618 | A 403 is treated as a throttle; a 403 on the first page still raises | MATCH | fetch/phenom.py:45, 155, 169-172 | N6 borderline | The first-page 403 or 429 is still retried three times before it raises (fetch/phenom.py:142-151). |
| F15 | 619-620 | The salvage announces the truncation | MATCH | fetch/phenom.py:164-167 | | Stdout only. The board is still recorded `ok` (pipeline.py:205). |
| F16 | 620-625 | The search GET retries the same offset up to 3 times (2/4/8s, `Retry-After` clamped to 30s); `start > 0` returns an empty page; `start == 0` raises | MATCH | fetch/phenom.py:46-63, 134-174 | N6 borderline | The detail GET is not retried (fetch/phenom.py:187-194). |
| F17 | 625-626 | The other paginating adapters are deliberately bare (see PROGRESS) | DIFFERS | fetch/workday.py:29, 158, 173 | | Workday is paced. `docs/PROGRESS.md` has no entry on bare adapters or throttling. |
| F18 | 627-632 | phenom accepts a `keep` stub gate; a gated discard is stored with an empty description and never back-filled | MATCH | fetch/phenom.py:176-195; db.py:52 | N11 ok | The discard carries a stored requirements result. |
| F19 | 633-639 | workday honours only `drop`; `parse_stub`; the list stub has no GUID | MATCH | fetch/workday.py:61-80, 167-178 | | |
| F20 | 640-644 | smartrecruiters gated the same way, `drop` only; inactive ids via `REPORTS_INACTIVE_SOURCES` | MATCH | fetch/smartrecruiters.py:162-205; fetch/__init__.py:55; pipeline.py:116-117, 143-149 | | |
| F21 | 645-650 | A workday stub is dated from "Posted N+ Days Ago" against the injected `now`; only the English form parses | MATCH | fetch/workday.py:36-41, 61-80; fetch/__init__.py:63; pipeline.py:129-134 | | |
| F22 | 651 | iCIMS is the third stub-gated adapter | DIFFERS | fetch/__init__.py:44 | | `STUB_GATE_SOURCES` has six: phenom, workday, smartrecruiters, icims, custom, browser. |
| F23 | 651-657 | iCIMS JD comes from `{job_url}?in_iframe=1` -> `div.iCIMS_JobContent` through the shared detail stage; both verdicts honoured | MATCH | fetch/icims.py:30, 61-66, 120-123; fetch/_detail.py:108-114 | | |
| F24 | 658 | Measured SIG 561 -> 3,835, GTS 537 -> 3,987, MSCI 0 -> 7,032 median chars | UNDECIDABLE | fetch/icims.py:28-29 | | A measurement. The code comment quotes 3,666 / 3,100 / ~6,800. |
| F25 | 659-667 | Custom executor recipe keys: `url`, `method`, `mode` (`json` / `next-data`), `item_path` / `total_path`, `page` (+ `start`), `fields` | MATCH | fetch/custom.py:25-35, 38-51, 74-84, 87-129; fetch/_recipe.py:85-114 | | A default browser User-Agent is added when the recipe sets none (fetch/custom.py:97-98). |
| F26 | 668-680 | Recipe schema validated at the web add path, the config seed and `fetch_company`; an invalid stored recipe fails only its board; one fixture runs through both validators | MATCH | recipe_schema.py:14-23; config.py:278-281; fetch/__init__.py:182-186; pipeline.py:206-215; apps/worker/tests/test_recipe_schema.py:12 | | Web half: `lib/recipe-schema.ts:11` and `lib/watchlist-actions.ts:65` exist; not read further. |
| F27 | 681-686 | `detail` block: `url` template against the raw item, or `url_field`; `mode` `http-json` (default) or `http-html`; `fields` | MATCH | fetch/custom.py:131-152; fetch/_detail.py:36-49 | | |
| F28 | 687-698 | Shared detail stage: independent transport; per-board breaker on "no new description"; detail URL checked with `is_safe_public_url` | MATCH | fetch/_detail.py:33, 84-137 | | |
| F29 | 699-702 | A browser recipe's `detail` may hydrate over plain `requests` | MATCH | fetch/browser.py:191-201 | | |
| F30 | 703-704 | `custom` and `browser` are both stub-gated | MATCH | fetch/__init__.py:44; fetch/_detail.py:108-114 | | The gate runs only when the recipe has a detail block (fetch/custom.py:131-133; fetch/browser.py:191). |
| F31 | 705-712 | Stealth-patched at context creation when `playwright-stealth` is installed; else the un-patched context | MATCH | fetch/browser.py:77-97, 124; apps/worker/requirements-browser.txt:19 | N6 note | Permitted by PRINCIPLES 8; not in N6's list. |
| F32 | 713-720 | Browser executor: rendered DOM, CSS selectors, `url`-template pagination, optional detail; `fields.url` with `{` is a template | MATCH | fetch/browser.py:57-74, 100-203; fetch/_recipe.py:153-181 | | |
| F33 | 720-723 | Realistic UA, viewport, `--disable-blink-features=AutomationControlled`, wait for the `item` selector | MATCH | fetch/browser.py:125-128, 148-152; util.py:36-37 | N6 note | |
| F34 | 725-726 | A circuit breaker bails detail after 3 straight empties | MATCH | fetch/_detail.py:33, 116-136 | | |
| F35 | 723-725 | Detail pages on a walled board return description-less | UNDECIDABLE | - | | Live behavior. Contradicts S:708-710. |
| F36 | 726-729 | Playwright is lazy-imported, lives in `requirements-browser.txt`; browser rows gated by `enable_browser_sources` (default off) | MATCH | fetch/browser.py:110-113; apps/worker/requirements-browser.txt:8; run.py:224-232; config.py:143 | | |
| F37 | 729-730 | Members: Citadel Securities, Citadel, Renaissance | UNDECIDABLE | apps/worker/config.yaml.example:56-68 | | Watchlist rows are data. The example shows Citadel Securities only. |
| F38 | 730-732 | The pure `parse_jobs` / `apply_detail` are fixture-tested | DIFFERS | fetch/_detail.py:69; fetch/browser.py:57 | | `apply_detail` is in `_detail.py`, not `browser.py`. `tests/test_browser.py` exists (not run). |
| F39 | 733-739 | Dual-mode workday and smartrecruiters: watchlist `fetch`, feed `fetch_one`; workday feed id is the externalPath | MATCH | fetch/workday.py:119-139; fetch/smartrecruiters.py:76-91; feed/resolve.py:55, 204-235 | | |
| F40 | 740-744 | Feed tail backlog (iCIMS, ByteDance) is not feed-routed; "See PROGRESS.md" | DIFFERS | feed/resolve.py:52-59, 104-110 | | The routing fact is true. The entry is in `docs/BACKLOG.md:81`; PROGRESS has none. |
| F41 | 552, 630, 639, 701-702, 710, 736-739 | Measured figures (title counts, detail-call savings, median chars, pass durations) | UNDECIDABLE | - | | Measurements; not settled by code. |

## feed/ (S:745-774)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| D1 | 745-746 | A feed is a transport, not a `source` | MATCH | feed/__init__.py:1-11; pipeline.py:396-398 | | |
| D2 | 747-748 | `simplify.fetch` gets `listings.json` over injected HTTP and returns raw listing dicts | MATCH | feed/simplify.py:16-30 | | It raises on any HTTP failure; see L3. |
| D3 | 749-750 | `prefilter` keeps `active` listings in the category keep-list whose `sponsorship` is not an explicit "no" | MATCH | feed/prefilter.py:18-37 | N11-adjacent | The sponsorship drop ignores the candidate's `work_authorization`, is not stored and has no reason. See N/X item 6. |
| D4 | 751-756 | `resolve_url` maps lever, ashby, greenhouse (incl. EU), workable, smartrecruiters, workday externalPath, oracle `{host}/{site}`, jobvite; else None | MATCH | feed/resolve.py:29-59, 84-110, 180-235 | | |
| D5 | 757-759 | `classify_reason`: `workday_deferred`, `embedded_greenhouse`, `unsupported_host` | MATCH | feed/resolve.py:238-256 | | |
| D6 | 760-767 | `resolve_embedded` is an I/O fallback that scrapes the board token; wired only in run.py; JS-injected embeds return None | MATCH | feed/embedded_gh.py:35-71; pipeline.py:495-509; run.py:258-259 | | |
| D7 | 767-772 | SSRF guard: `get_redirect_safe` re-validates every hop with `is_safe_public_url` | MATCH | feed/embedded_gh.py:60-66; util.py:100-163 | | |
| D8 | 772-774 | The same guard covers the custom recipe fetch; the browser executor validates each navigation and discards a non-public post-redirect `page.url` | MATCH | fetch/custom.py:62-71, 90-91; fetch/browser.py:42-54, 108-109, 131-142, 162-168 | | |

## preselection/ (S:775-778)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| P1 | 775-777 | Offline, provider-free tooling: review batches, assessment view, rehearsal, candidate profile, frozen replay, shadow evaluation | MATCH | preselection/review_batch.py, view.py, rehearsal.py, profile.py, replay.py, shadow.py | N3 ok | "Provider-free" checked by import grep only (no requests, openai, httpx, urllib, subprocess import). |
| P2 | 777 | Nothing on the production path imports it | MATCH | grep `preselection` over `ats_worker/**/*.py`: hits only inside `preselection/` | N3 ok | |
| P3 | 777-778 | Contracts and tests in `preselection/README.md` | MATCH | preselection/README.md | | File exists. |

## db.py (S:779-799)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| B1 | 779 | WAL pragmas + `busy_timeout` | MATCH | db.py:35-36 | | |
| B2 | 779-782 | `upsert_postings`: dedup on `(source, external_id)`; persists `company_slug`; revision 1; a repeat identity updates only availability and last-seen | MATCH | db.py:43-53, 79, 89, 100-108 | | It also writes the fetch-time requirements row and `verdict='discarded'` (db.py:93-99), stated only in the pipeline bullet. |
| B3 | 782-783 | `get_unscored_refresh_candidates`: known unscored states, no fit assessment or application link, oldest attempted first | MATCH | db.py:628, 633-655 | N1 (vocabulary) | |
| B4 | 784-786 | `save_source_observation`: transactional recheck of eligibility and identity; inconclusive / closed / available | MATCH | db.py:696-781 | | |
| B5 | 786 | `get_by_status`: rows by pipeline status, oldest first | MATCH | db.py:392-397 | | One caller: the fetch-only log line (run.py:293). |
| B6 | 787-789 | `record_board_listing`: stamps listed stored ids and resets absence; for an absence source and a non-empty list counts one absence and closes at 3 | MATCH | db.py:127, 130-159 | | |
| B7 | 790-791 | `mark_source_closed`, `record_check_found`, `record_check_inconclusive` | MATCH | db.py:806-840 | | |
| B8 | 791-796 | `get_watchlist` skip rule; `count_watchlist`; `import_watchlist` idempotent; `record_unresolved` upsert on `url`; `delete_unresolved`; `existing_external_ids` | MATCH | db.py:167-189, 251-270, 329-363, 376-387 | | |
| B9 | 796-797 | Screen queue: most recently updated first, then id descending; provider errors oldest attempt first | MATCH | db.py:407-424 | | The worker insert never sets `job_postings.updated_at` (db.py:43-53; schema.prisma:53 is nullable), so the order is id descending unless the web wrote the row. |
| B10 | 797-798 | Successful results stay cached until an explicit one-shot re-screen | GONE | run.py:729-796; db.py:409-410 | | No re-screen flag, function or tool exists in `ats_worker` (grep `rescreen` / `re-screen`: none). S:899-901 says nothing re-queues. |
| B11 | 798-799 | `save_screening` re-checks eligibility inside a transaction | MATCH | db.py:488-497 | | |
| B12 | 799 | Issues no DDL | MATCH | grep `CREATE` / `ALTER` / `DROP` in db.py: none | | |

## pipeline.py (S:1338-1459)

| # | SPEC line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| L1 | 1338-1339 | Stateless stage functions over a connection, injected callables, explicit `now` | MATCH | pipeline.py:44-47, 383-391, 592-594, 827-830 | | |
| L2 | 1340 | `run_fetch` -> (`run_feed`) -> `run_expire` -> `run_screen` | DIFFERS | pipeline.py:648, 742, 809; run.py:283, 339-349 | N8, N13 | The module also holds `run_jev`, `preview_gate` and `run_unscored_refresh`; a pass runs `db.age_out` between expire and screen and triage after the screen. |
| L3 | 1340-1341 | Every stage wraps each item in try/except; the batch continues | DIFFERS | pipeline.py:206-215, 319-324, 334-340, 618-628, 857-861; pipeline.py:461; feed/simplify.py:27-28; run.py:248, 355-361; pipeline.py:771-773 | | True per item. The feed's listing download is unwrapped: a failed download raises through `run_once` and the pass is marked `failed` / `crashed` before expire, age-out, screen and triage. `run_jev` catches only `JevError`. |
| L4 | 1341-1347 | Before any filter, `record_board_listing` stamps every listed id (returned or gate-seen), scoped to the board; not for smartrecruiters | MATCH | pipeline.py:111-128, 136, 150-152; fetch/__init__.py:51; db.py:145-148 | | A gate-dropped workday stub stamps nothing: the stub has no id (pipeline.py:122; fetch/__init__.py:49-50). |
| L5 | 1347-1351 | Five absence-closure sources; absent from 3 consecutive successful non-empty lists -> `closed`; a raise records nothing; an empty list counts nothing | MATCH | fetch/__init__.py:83-84; db.py:127, 141-158; pipeline.py:206-215 | | |
| L6 | 1352-1357 | Excluded sources and why; workday and smartrecruiters are closed per id by `run_expire` | MATCH | fetch/__init__.py:67, 69-84 | | |
| L7 | 1358 | Feed-ingested postings of a board not on the watchlist are never closed by absence | MATCH | pipeline.py:150 (the only caller) | | |
| L8 | 1359-1362 | Then `prefilter_postings`; then, when a candidate is configured, the same deterministic gate before the upsert | MATCH | pipeline.py:157-163, 219-232; screening/engine.py:53-85 | | The gate covers internship, contract and location. It runs before the profile is confirmed (run.py:235-238 precede 303). |
| L9 | 1362-1365 | A gate miss is stored with its requirements result and verdict `discarded` at fetch time, with no model call | MATCH | pipeline.py:230-231; db.py:93-99, 113-122 | N11 ok | |
| L10 | 1364 | The discard is visible in the Discovered rejected buckets with its reason | DIFFERS | apps/web/src/lib/job-actions.ts:142, 179-182 | N12 | The web list defaults to stage `keep` and has no stage tabs (FINDINGS 1.1). S:2181-2182 says the web never lists filtered-out postings. Web zone; cited from the stage-1 index plus those lines. |
| L11 | 1365-1368 | A raising company is logged and skipped; its error category goes on the watchlist row | MATCH | pipeline.py:206-215, 257-265 | | |
| L12 | 1368-1379 | A bodyless posting is dropped, logged and recorded in `feed_unresolved` (`watchlist` / `empty_description`); `clear_empty_descriptions` | MATCH | pipeline.py:175-194; db.py:366-373 | | |
| L13 | 1374-1375 | That record surfaces the broken scraper in MCP `list_sources` | UNDECIDABLE | - | | MCP zone; not opened. |
| L14 | 1380-1384 | Gate discards are exempt; `screen_posting` runs `deterministic_screen` again; the feed applies the gate before its upsert | MATCH | pipeline.py:178, 567; screening/engine.py:136-140, 185 | | |
| L15 | 1385-1388 | `run_feed`: feed gate -> `prefilter_postings` -> resolve -> record unresolved; groups by `(source, slug)`; skips existing ids | MATCH | pipeline.py:461-498, 514-525 | | |
| L16 | 1389-1396 | Per-board path keeps only surfaced ids; a raising list fetch records every surfaced id; detail sources fetch per id | MATCH | pipeline.py:299-331, 343-359 | | |
| L17 | 1396-1400 | Network work is concurrent; DB stays on the main thread; run.py gives each thread a Session and a shorter timeout | MATCH | pipeline.py:501-504, 527-532; run.py:97-105, 254-259 | | |
| L18 | 1400-1403 | A fetched posting is validated (`_valid_posting`) before it counts | DIFFERS | pipeline.py:325, 359, 565-568 | | Only the detail path validates. The per-board feed path (greenhouse, lever, ashby, workable) upserts whatever the board returned, body or not. |
| L19 | 1403-1412 | Reasons `list_fetch_failed`, `detail_fetch_failed`, `empty_description`; host from the listing URL | MATCH | pipeline.py:323-330, 358, 538-545 | | |
| L20 | 1412-1416 | Collapse warning names the split; each kept posting is stamped `company_slug` | MATCH | pipeline.py:552-559 | | |
| L21 | 1417-1419 | `run_screen` runs `screen_fn` over eligible `new` rows with up to `--screen-workers` concurrent calls; DB on the calling thread | MATCH | pipeline.py:827-939 | | |
| L22 | 1420-1425 | `run_expire` re-fetches up to `EXPIRE_BATCH` (50) live (`new` / `scored` / `notified`) postings from `DETAIL_SOURCES`, least recently attempted first, skipping closed rows | MATCH | pipeline.py:581, 592-611; db.py:611-625 | N1, N5 (vocabulary) | No code writes `scored` or `notified`. |
| L23 | 1425-1430 | `recheck_id`; workday reads the `/job/` path off `job_url`; a row with no key is not fetched | MATCH | fetch/__init__.py:238-244; fetch/workday.py:100-133; pipeline.py:613-617 | | |
| L24 | 1430-1434 | 404/410 -> `closed` + `confirmed_closed`, lifecycle and `updated_at` untouched; a served posting -> `found` | MATCH | pipeline.py:584-589, 622-624, 635; db.py:806-840 | | |
| L25 | 1434-1439 | Nothing else closes a row; `inconclusive` with an allow-listed category | MATCH | pipeline.py:615, 626-633; source_lifecycle.py:8-13 | | |
| L26 | 1439-1443 | Every check stamps `source_last_check_attempted_at`; `updated_at` is left alone | MATCH | db.py:623, 811, 824, 837 | | |
| L27 | 1443-1447 | Which sources close and how | MATCH | fetch/__init__.py:67, 83-84 | | |
| L28 | 1448-1449 | `run_unscored_refresh` accepts only smartrecruiters and 1-25 requests | MATCH | run.py:164-167, 745; pipeline.py:645, 655-658 | | The pipeline function accepts any non-empty source; run.py restricts it. |
| L29 | 1449-1451 | Selects `new`, `failed`, `discarded` or `expired` rows without a fit assessment or application link, least recently attempted first | MATCH | db.py:628, 642-655 | N1 (vocabulary) | Only `new` has a writer. A `discarded` row blocks every normal pass (db.py:440). |
| L30 | 1451-1454 | Exact id, matching company identifier, boolean `active`, complete JD; `active=false` closes; 404/410 and others are inconclusive | MATCH | fetch/smartrecruiters.py:94-149; pipeline.py:667-672; db.py:731-745 | | |
| L31 | 1454-1457 | A valid response updates content, hash, revision and timestamps without changing pipeline or application state or calling a model | MATCH | db.py:722-778 | N1 (residue) | On a content change it can also rewrite a legacy `score_detail` to stamp `source_content_revision` (db.py:675-686, called at 761). |
| L32 | 1458 | The one-shot mode runs no fetch, expiry or screen | MATCH | run.py:174-182 | | |

## N/X violations

Quotes are from `docs/SPEC.md`, at most 25 words.

1. **N13, S:478-479.** "`counts_json` keys `fetch`, `feed` per feed name, `expire`, `verdict`
   (`aged_out`), `screen`, `triage`". The `aged_out` tally is stored postings finalized
   unevaluated. Code: run.py:283-287; db.py:449-459; pipeline.py:729-739.
2. **N13, S:443-444.** "run fetch/feed/expire then stop before any screen call - a quota-free
   board refresh". A supported mode that stores postings and evaluates none, and ages the
   out-of-window ones out in the same pass. Code: run.py:283, 292-296.
3. **N13 (two age settings), S:546-548.** "a `max_age_days` freshness drop (a parsed
   `posted_at` older than N days is dropped". The second age is `EVALUATION_WINDOW_DAYS = 7`
   (pipeline.py:733), a constant with no setting. Nothing links the two.
4. **N8 (structural, no "optional" wording in these ranges), S:432-433 and S:1340.** "A pass is
   fetch -> feed -> expire -> standalone hard-requirements screen". Triage is not part of a
   pass as described; in code it runs only with `--jev` (run.py:327, 781), and the run.py flag
   list omits the `--jev*` flags entirely.
5. **N12, S:1363-1364.** "verdict `discarded` right there at fetch time - visible in the
   Discovered rejected buckets with its reason". Names per-cause buckets as a user-facing
   place; also stale (row L10).
6. **N11-adjacent; direction lines 38-41 and 105-109, S:749-750.** "keep `active` listings whose
   `category` is in the configured keep-list and whose `sponsorship` is not an explicit "no"".
   A requirements-ground removal (sponsorship, citizenship) made on third-party feed metadata,
   for every candidate whatever their `work_authorization`, never stored, counted only as
   `prefilter_dropped`. The direction names three scope settings (sources, title lists, age)
   and rests the authorization cut on the posting's own text. Code: feed/prefilter.py:18-36.
   Not a literal N11 breach because the posting is never stored.
7. **N6 borderline, S:613-614 and S:620-622.** "A 403 is treated as a throttle too, from
   2026-07-31"; "Its search GET retries the same offset up to 3 times (2s -> 4s -> 8s,
   honoring a delta-seconds `Retry-After` clamped to 30s)". Code: fetch/phenom.py:34-48,
   134-174. See lead 7 below.
8. **N1 / N5 vocabulary (no behavior), S:1420-1421, S:782-783, S:1449-1450.** "live
   (`new`/`scored`/`notified`) postings"; "no fit assessment or application link". Retired
   fit-scorer and notification names presented as live states. No score is computed and no
   notification is sent.

No N6 login, CAPTCHA, proxy or IP-rotation code in `fetch/` or `feed/` (grep clean). No X4
(LinkedIn), X5 (import by URL) or X6 (second feed) code: `VALID_FEEDS = ("simplify",)`
(config.py:48). N3 holds for these ranges (rows P1, P2).

## Contradictions

Inside the ranges, or between them and another SPEC section:

1. S:436 "one of six values" against S:811 "one of **five** values". Code: five.
2. S:456-458 (`screen_posting`'s `http`) against S:806-810 (`screen_posting`'s `extract`
   kwarg; `make_screener(..., http=None, ...)`).
3. S:612-613 (phenom is "the one adapter with throttle handling") and S:625-626 (the other
   paginating adapters are bare) against S:595-602 (the Workday pacer).
4. S:708-710 (stealth makes Citadel's detail pages reachable, 10/10 full JDs) against
   S:723-725 and S:729-730 (detail pages on a walled board return description-less; Citadel
   is "list-only in practice, detail blocked").
5. S:797-798 ("until an explicit one-shot re-screen") against S:899-901 ("Nothing re-queues").
6. S:531 ("one-time watchlist import") against S:452-453 ("Each pass auto-seeds ... when the
   table is empty").
7. S:651 ("third stub-gated adapter") against S:640 (smartrecruiters gated) and S:703-704
   (custom and browser gated): six.
8. S:1364 ("Discovered rejected buckets") against S:2181-2182 ("The web never lists
   filtered-out postings").
9. S:432-433, S:1340 and the traceability row S:2545 ("A pass is fetch then screen") against
   S:884-892 (fetch -> requirements -> triage, with age-out).
10. S:267-269 ("Quota refresh is disabled in this mode", the `--screen-only` runtime) against
    S:444-445 (no-op alias) and run.py:336-338 (the quota snapshot is captured after any
    codex or claude-code screen; screen_providers.py:68, 70).
11. S:658 iCIMS figures against the code comment at fetch/icims.py:28-29.

Between these ranges and other documents:

12. PRINCIPLES.md:115-116 lists "retry loops against a 403/429" as a smell; S:613-626 and
    fetch/phenom.py describe and implement one. PRINCIPLES.md:191 files a 429 under RETRY.
13. PRINCIPLES.md:112 "iCIMS deferred after recon proved a bot wall" against S:584, S:608-609,
    S:651-658 (iCIMS is a shipped list adapter with detail hydration).
14. S:625-626 and S:744 point to PROGRESS.md; the feed-tail entry is in BACKLOG.md:81 and no
    document carries the "deliberately bare" note.
15. apps/worker/config.yaml.example:9-13 says the watchlist is "shown read-only in the web
    app's Sources tab"; S:673-675 describes the Sources tab add path.
16. apps/worker/config.yaml.example:101 and 124-125 say the LLM judges location and "each
    field"; the location, internship and contract gates are code (screening/engine.py:53-85;
    config.py:86-92).

Stale code comments that repeat retired vocabulary (not documents): pipeline.py:164-165
("fit-scored blind on the PAID backend"), screening/engine.py:213-217 ("run_score", "fit
backend"), db.py:5-6 ("four tables").

History narrated instead of current behavior (SPEC lines only): 431, 445, 531, 558,
613-620, 630, 639, 651, 658, 707-710, 735-739, 743, 1404-1405, 1413-1415.

## Would mislead an agent

1. S:533-534: an adapter written with `title` / `url` keys raises `KeyError` in
   `upsert_postings` (db.py:81-83). The contract is `util.POSTING_FIELDS`.
2. S:456-458: there is no `http` on `screen_posting`. The seam is `extract`, built by
   `run.make_screener`.
3. S:797-798: no re-screen exists. Once a screen row is `complete` nothing in the worker can
   run it again; an agent told to "use the one-shot re-screen" will find no flag.
4. S:432-433, S:1340: work placed "after expire" or "before screen" must account for
   `db.age_out` (run.py:283), which runs on every pass including `--fetch-only` and passes
   blocked by the confirmation gate. `--fetch-only` is not a read-only refresh of verdicts.
5. S:436: six backends; there are five. `openai-api` and `claude-api` are retired and fail
   startup (run.py:800-804).
6. S:1340-1341: "every item is wrapped" hides that a failed feed download fails the whole
   pass (pipeline.py:461), so expire, age-out, screen and triage do not run that slot.
7. S:1400-1403: the feed's per-board path has no body guard (pipeline.py:359). Do not rely on
   `_valid_posting` having run for feed-ingested greenhouse, lever, ashby or workable rows.
8. S:612-613, S:625-626: Workday already has throttle handling (`fetch/_pacing.py`). Adding
   retry code to `workday.py` would stack on it.
9. S:531, C6: removing every source in the web does not leave the watchlist empty when
   `config.yaml` still has `companies:`; the next pass re-imports them (run.py:216-218). A
   profile seeded from `config.yaml` is unconfirmed, so a file-only install never screens
   (run.py:303-311) until someone confirms in the web.
10. S:468-469: the seed path does read profile files from `jev_dir` (run.py:449).
11. S:454: secrets are also handled in `usage.py` (CLI credential files, bearer header) and
    read in `screen_providers.py`.
12. S:498-501: a consumer of `counts_json` must also handle `"skipped": "profile not
    confirmed"` on both `screen` and `triage`, and the `preview_gate` keys.
13. S:1420-1421, S:1449-1450: `scored`, `notified`, `failed`, `expired`, `discarded` are
    named as live `pipeline_status` values. The worker writes only `new` (db.py:50).
14. S:512-513: `_valid_slug` guards only the `config.yaml` seed. Slugs stored by the web
    reach the adapters unchecked by it; phenom and workday re-check the built host
    (fetch/phenom.py:73; fetch/workday.py:51), the other adapters do not.
15. S:1364: there is no rejected bucket in the web to point a user to.
16. Lead 13: with a confirmed profile that has no hard requirement, `run_screen` still writes
    a `complete` `job_screenings` row with an empty `screen` object for every pending
    in-window posting and, without triage, settles it `keep` (profile.py:109-116;
    screening/prompts.py:63-64; screening/engine.py:95-104; pipeline.py:879-892, 925-927;
    db.py:521-522). SPEC's "no requirement => no SCREEN call" (run.py:197-198 comment) is
    true of the provider call only.

## Known leads

- **Lead 7 (phenom 403/429 retry).** Described in SPEC at S:612-626, and the description
  matches the code (rows F14-F16). Mechanically it is a bounded backoff: at most 3 retries,
  same session, `Retry-After` honored up to 30s, then it stops and keeps the pages walked.
  No identity, session or address is changed, so it is not evasion in the proxy/rotation
  sense. Two things keep it open under N6: SPEC itself calls the 403 "a WAF tripping on the
  pass's cumulative request volume" and the code retries into it, and PRINCIPLES.md:115-116
  names "retry loops against a 403/429" as a smell. Needs an operator ruling; the 403
  branch is the questionable half, the 429 branch is ordinary backoff.
- **Lead 13.** Confirmed. See "Would mislead" item 16.
- **Lead 28.** Confirmed; the five adapters that always return `posted_at: None` are icims
  (fetch/icims.py:56), smartrecruiters (fetch/smartrecruiters.py:67, 169), pinpoint
  (fetch/pinpoint.py:40), workable (fetch/workable.py:39) and oracle (fetch/oracle.py:63).
  custom and browser return a date only when the recipe maps `posted_at`
  (fetch/_recipe.py:113, 180). `upsert_postings` then stores the scrape day (db.py:86), so
  `max_age_days` never drops these and the evaluation window runs on the scrape day.
- **Lead 30.** Confirmed, narrow. `_attribute_legacy_assessments` (db.py:675-686) is called
  from `save_source_observation` when content changed (db.py:761). A refresh-eligible row
  cannot hold a fit assessment (db.py:668-672), so the write is reached only for a legacy
  `score_detail` that carries an embedded `screen` object and no `source_content_revision`.
  It stamps the revision into the existing JSON; it creates no score.
- **Lead 36.** Confirmed, both halves. Re-seed: run.py:216-218, on every pass with an empty
  table. Unconfirmed seed: run.py:455 calls `db.write_candidate_profile` without
  `confirmed_at` (db.py:289-298), so run.py:303-311 blocks screen and triage.
- **S:267 `--screen-only`.** The two statements agree: the service file passes the flag and
  the flag does nothing (run.py:738-741). The same paragraph's "Quota refresh is disabled in
  this mode" is not true in code (contradiction 10).

## Counts by status

| SPEC bullet | Claims | MATCH | DIFFERS | GONE | UNDECIDABLE |
|---|---|---|---|---|---|
| run.py | 43 | 33 | 9 | 1 | 0 |
| config.py | 10 | 8 | 2 | 0 | 0 |
| fetch/ | 41 | 31 | 6 | 0 | 4 |
| feed/ | 8 | 8 | 0 | 0 | 0 |
| preselection/ | 3 | 3 | 0 | 0 | 0 |
| db.py | 12 | 11 | 0 | 1 | 0 |
| pipeline.py | 32 | 27 | 4 | 0 | 1 |
| Total | 149 | 121 | 21 | 2 | 5 |

## Method notes

- Read in full: run.py, config.py, db.py, pipeline.py, profile.py, every module in `fetch/`
  and `feed/`, util.py, screen_providers.py; parts of screening/engine.py,
  screening/prompts.py, source_lifecycle.py, jev.py, usage.py. `preselection/` was checked by
  file list and import grep only.
- Not verified: web-side halves of F26 and C4 beyond the cited lines; MCP (L13); every
  measured figure (F24, F41); whether the named tests pass.
- One shell slip: a grep pattern containing backticks was double-quoted, so the shell ran
  `ollama` and `codex` with no arguments. Both exited at once with a no-TTY error and
  `claude-code` was not found. No prompt was sent and no file changed (`git status` is
  unchanged).
