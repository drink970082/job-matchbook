# Audit stage 1 (inventory) - zone: worker-core

Scope read in full: `apps/worker/ats_worker/{run,pipeline,db,jev,profile,config,util,usage,doctor,source_lifecycle,screen_providers,recipe_schema,migrate_evaluate_once,migrate_profile}.py`,
`apps/worker/ats_worker/screening/{__init__,backends,engine,errors,location,prompts}.py`,
`apps/worker/config.yaml.example`, `apps/worker/.env.example`, `apps/worker/pyproject.toml`,
root `Makefile`, `docker-compose.yml`, `apps/web/prisma/schema.prisma`.
Also opened because zone code loads them: `ats_worker/prompts/screen.txt`,
`ats_worker/triage_packs/{preference-pack,yoe-pack}.json`, and lines 87-166 of
`ats_worker/fetch/__init__.py` (the age gate the zone calls).

Method: static reading only. Nothing was executed (no tests, no worker run, no DB
opened). Paths below are relative to `apps/worker/ats_worker/` unless they start with
`apps/`, `Makefile`, `docker-compose.yml` or `schema.prisma`
(= `apps/web/prisma/schema.prisma`). "CLAIM" marks what a docstring/comment says;
everything else is what the code does.

---------------------------------------------------------------------------------

## 1. Lifecycle of one posting through one worker pass (code order)

### 1.0 Before the pass (run.main)

| step | code | condition |
|---|---|---|
| load `.env`, promote 8 keys into os.environ | run.py:722-727, keys run.py:47-50 | always; `setdefault`, so a real process env var wins |
| parse flags, validate | run.py:729-869 | always |
| `load_config(--config)` | run.py:844 | always |
| `--import-companies`: seed watchlist, exit | run.py:874-881 | flag only |
| `--once`: `once(foreground=True)` -> `pass_lock(db)` -> `run_once` | run.py:923-925, 896-909 | flag |
| daemon: refuse if no `worker_runs` table | run.py:933-935 | no `--once` |
| daemon: refuse if `db.needs_evaluate_once_migration` | run.py:936-937 | no `--once` |
| daemon: `_profile_for_pass` (seed profile at startup) | run.py:938 | no `--once` |
| daemon: optional immediate pass | run.py:945-946 | `--run-now` |
| daemon: APScheduler cron on `cron_hours(schedule_hours)` | run.py:947, 657-713 | no `--once` |

### 1.1 run_once, in order (run.py:133-363)

1. Argument cross-checks (run.py:153-169).
2. `--refresh-unscored` branch: `pipeline.run_unscored_refresh` then `return`
   (run.py:174-182). This mode writes NO `worker_runs` row, does not check the
   migration, does not load the profile.
3. Migration guard: `db.needs_evaluate_once_migration(conn)` -> `RuntimeError`
   (run.py:199-200).
4. Profile: `_profile_for_pass` (run.py:201, 438-462) loads `candidate_profile` id=1,
   or seeds it from config.yaml when no row exists. `candidate = prof.screen_candidate()`
   (run.py:202) is None when no row or no hard requirement is set. `scope = prof or
   CandidateProfile()` (run.py:203).
5. `db.start_pass` inserts the `running` row and marks any older `running` row
   `failed/abandoned` (run.py:205-207, db.py:855-868).
6. Watchlist seed from `cfg.companies` when `watched_companies` is empty
   (run.py:216-218), then `db.get_watchlist` (run.py:219).
7. Browser rows removed unless `cfg.enable_browser_sources`; each gets health status
   `disabled` (run.py:224-232).
8. FETCH `pipeline.run_fetch` (run.py:235-238) -> `counts["fetch"]` (run.py:239).
9. FEED `pipeline.run_feed` per enabled feed named `simplify` (run.py:244-268) ->
   `counts["feed"]` (run.py:269).
10. EXPIRE `pipeline.run_expire` (run.py:274-277) -> `counts["expire"]` (run.py:278).
11. AGE-OUT `db.age_out(since=window_start(now))` (run.py:283) -> `counts["verdict"] =
    {"aged_out": n}` (run.py:284). Runs on every pass, including `--fetch-only` passes and
    unconfirmed-profile passes, because it sits before both early returns.
12. `--fetch-only`: `finish_pass`, return (run.py:292-296).
13. CONFIRMATION GATE: `if not db.profile_confirmed(conn)` (run.py:303): record
    `counts["screen"] = {"skipped": "profile not confirmed", **preview_gate(...)}`
    (run.py:306-307), `counts["triage"] = {"skipped": ...}` if `--jev` (run.py:308-309),
    `finish_pass`, return (run.py:310-311). No screener is built.
14. Build the screener `make_screener` (run.py:313-317); `OLLAMA_NUM_CTX` read from the
    `.env` dict only (run.py:313).
15. `triage = jev_enabled and prof is not None and prof.triage_texts() is not None`
    (run.py:327).
16. SCREEN `pipeline.run_screen(..., triage=triage)` (run.py:328-333) -> `counts["screen"]`.
17. Quota snapshot `capture_usage` when `provider.quota` (codex, claude-code)
    (run.py:336-338).
18. TRIAGE: if `triage`: `_run_jev_extract` when `jev_backend == "extract"`
    (run.py:340-345) else `_run_jev` (run.py:347-348) -> `counts["triage"]` (run.py:349).
    Else if `--jev`: `counts["triage"] = {"skipped": no_profile|invalid_packs}`
    (run.py:350-353).
19. `db.finish_pass` (run.py:354). Any exception: `db.fail_pass` -> `failed/crashed`
    (run.py:355-361).

### 1.2 What happens to one posting inside each stage

FETCH (pipeline.run_fetch, pipeline.py:44-216), per watchlist board:

| sub-step | code | runs when | effect on the posting |
|---|---|---|---|
| stub gate `_keep(stub)` handed to the adapter | pipeline.py:88-102, 118-128 | source in `fetch.STUB_GATE_SOURCES` | returns `"drop"` (title/age fail), `"discard"` (deterministic requirement fail, only if `candidate`), or `"hydrate"`. CLAIM pipeline.py:89-93: "pure optimization"; adapters decide what to do with it (out of zone: fetch/_detail.py:110-112, phenom.py:183-185, workday.py:170, smartrecruiters.py:191) |
| listing observation `db.record_board_listing` | pipeline.py:150-152, db.py:130-159 | every successful, non-empty list | stored rows of this board that were listed: `source_state='available'`, absence count 0. If source in `fetch.ABSENCE_CLOSURE_SOURCES`: unlisted open rows +1 absence, closed at 3 |
| coarse prefilter `_coarse` (title include, title exclude, max age) | pipeline.py:78-86, 157 | always (empty lists / 0 are no-ops) | failing posting is not stored; counted `dropped_title` / `dropped_age` |
| requirements gate `_gate_discard` | pipeline.py:160, 219-232 | `candidate` truthy (profile row exists AND has at least one hard requirement). NOT conditioned on `confirmed_at` | on a deterministic disqualification attaches `posting["requirements"]` |
| bodyless drop | pipeline.py:177-194 | posting has no `requirements` and fails `_valid_posting` (needs external_id, job_title, description; pipeline.py:250-254) | not stored; `feed_unresolved` row (feed `watchlist`, reason `empty_description`) if it has a URL |
| insert `db.upsert_postings` | pipeline.py:199-200, db.py:61-110 | survivors | new row: `pipeline_status='new'`, `source_state='available'`, verdict default `pending`. With `requirements`: also a `job_screenings` row (backend `deterministic`) and `verdict='discarded'` (db.py:93-99). Existing (source, external_id): only `source_state='available'`, `source_last_seen_at`, absence reset (db.py:100-108) |
| board health | pipeline.py:203-205, 257-265 | per board | `watched_companies.last_*` |

FEED (pipeline.run_feed, pipeline.py:383-573): feed prefilter (`prefilter_fn`,
pipeline.py:462) -> title filter (pipeline.py:476-479) -> age gate on the feed's own date
(pipeline.py:480-482) -> URL resolve (pipeline.py:487-498) -> embedded-greenhouse resolve
(pipeline.py:501-509) -> prune already stored ids (pipeline.py:521-522) -> board/detail
fetch (pipeline.py:527-532) -> age gate again on the board's `posted_at`
(pipeline.py:565) -> `_gate_discard` (pipeline.py:567) -> `upsert_postings`
(pipeline.py:568). Runs only for `cfg.feeds` entries with `enabled` and name `simplify`
(run.py:244-247).

EXPIRE (pipeline.run_expire, pipeline.py:592-642): up to `EXPIRE_BATCH = 50`
(pipeline.py:581) rows from `db.get_recheck_candidates` (db.py:611-625): sources in
`fetch.DETAIL_SOURCES`, `pipeline_status IN ('new','scored','notified')`,
`source_state<>'closed'`, least recently checked first. 404/410 -> `db.mark_source_closed`
(pipeline.py:622-623); other error -> inconclusive (pipeline.py:626-627); None ->
inconclusive `incomplete_content` (pipeline.py:632-633); served -> `found`
(pipeline.py:635). Always runs (no flag disables it).

AGE-OUT (db.age_out, db.py:449-459): every row with `verdict='pending'` whose
`substr(COALESCE(posted_at, created_at),1,10)` is before the window start becomes
`verdict='not_evaluated'`. No `pipeline_status` or `source_state` condition.

SCREEN (pipeline.run_screen, pipeline.py:827-939). Skipped by `--fetch-only`
(run.py:292) or an unconfirmed profile (run.py:303). Queue = `db.get_screen_candidates`
(db.py:407-424): `pipeline_status='new' AND verdict='pending' AND source_state<>'closed'`
(db.py:404), in window (db.py:402), with no `job_screenings` row (ordered
`COALESCE(updated_at,'') DESC, id DESC`) then rows whose screening is `provider_error`
(ordered `last_attempted_at ASC, id ASC`). Per row:

- `screening.screen_requires_provider` (pipeline.py:913-914, screening/engine.py:87-104)
  is False when `extract is None` (backend `none`), when the deterministic gates already
  disqualify, or when `_candidate_block` renders no clause (no degree, no clearance, and
  either no work_authorization or no `sponsor` sentence in the JD; screening/prompts.py:51-84).
- Needs provider: skipped as `uncalled` when the breaker tripped or `attempted >= limit`
  (pipeline.py:920-922) - the row stays pending with no screening row. Otherwise
  submitted to the thread pool (pipeline.py:923-924).
- No provider needed: run inline (pipeline.py:926-927); not counted against the limit.
- `screening.screen_posting` (screening/engine.py:106-223): deterministic gates first
  (internship title, contract title, location; engine.py:136-140, 53-85) and return if
  disqualified; else one `extract(prompt, SCREEN_SCHEMA)` call when a checklist exists
  and `extract` is set (engine.py:151-153); code decides from extracted facts
  (`_screen_verdict`, engine.py:333-390); a provider exception keeps the posting and marks
  `provider_error` (engine.py:174-178); deterministic gates re-applied to record passing
  entries (engine.py:185); authorization floor when configured, no provider error and no
  authorization entry yet (engine.py:202-212).
- `persist` -> `db.save_screening(..., final_on_pass=not triage)` (pipeline.py:897-902):
  `provider_error` row (retried next pass), or `complete` row; disqualified ->
  `verdict='discarded'`; pass with no triage stage -> `verdict='keep'`; pass with a triage
  stage -> verdict stays `pending` (db.py:519-522).
- With `candidate is None` (no hard requirement) the stage still runs: every queued row
  gets a `complete` screening with an empty `screen` dict, tallied `unknown`
  (pipeline.py:889-892), and `keep` if no triage follows.

TRIAGE (pipeline.run_jev, pipeline.py:742-798). Runs only when ALL hold: `--jev`
(run.py:781), not `--fetch-only`, profile confirmed, `prof` exists, `prof.triage_texts()`
is not None (a target role or a custom triage context; profile.py:124-140), packs valid
(`_triage_inputs`, run.py:420-435), and for the native backend an `OPENROUTER_API_KEY`
(run.py:377-380) and a reachable model-metadata endpoint (run.py:385-389). Queue =
`db.get_jev_candidates` (db.py:536-557): `_PENDING` + screening `complete` + valid JSON +
`$.disqualified` = 0 (db.py:530-533) + in window, with no JEV row (ordered
`COALESCE(updated_at,'') DESC, id DESC`), then `provider_error` rows except
`request_too_large` (ordered `last_attempted_at ASC, id ASC`). Stops on breaker, `limit`,
`max_usd`, or `unknown_charge` (pipeline.py:760-768, 783-786). Each posting: two model
calls (`jev.assess`, jev.py:186-211, or `jev.assess_extract`, jev.py:278-296), `jev.decide`
(jev.py:137-143), `db.save_jev` -> `verdict` keep/skip (db.py:602-603).

### 1.3 Consequences of the ordering that are easy to miss

- A posting inserted this pass whose `posted_at` is already older than 7 days is aged out
  to `not_evaluated` in the same pass (fetch at run.py:235, age-out at run.py:283, screen
  at run.py:328), unless the fetch-time gate stored it as `discarded`. `max_age_days`
  (0 = off by default; 30 in config.yaml.example:119) is the only thing that keeps such a
  posting out of the DB.
- When `triage` is True the screen does not settle passes (`final_on_pass=False`). If the
  triage stage then does not complete for that posting (no API key: run.py:378-380;
  metadata endpoint down: run.py:387-389; invalid packs: run.py:382-383; limit / USD cap /
  breaker: pipeline.py:760-768; `request_too_large`: db.py:552-554; or a later pass run
  without `--jev`), nothing ever sets `keep`: `get_screen_candidates` excludes rows that
  already have a complete screening (db.py:415), so the row stays `pending` until
  `age_out` makes it `not_evaluated`. CLAIM run.py:324-326 states this is intended for
  invalid packs ("those postings wait (pending) for the repair").
- The fetch-time requirements gate is not behind the confirmation gate. `candidate` is
  built from the stored profile regardless of `confirmed_at` (run.py:202) and passed to
  `run_fetch` / `run_feed` (run.py:237, 267), so a posting first fetched while an
  unconfirmed profile has a requirement is stored `discarded` permanently (db.py:98).
  CLAIM pipeline.py:810-813 (`preview_gate`): "a requirement tried out during the review
  discards nothing". That holds only for postings already stored as pending
  (tests/test_evaluate_once.py:228-260 covers exactly that case: "Boards watched before
  the profile existed"). Determined by reading; not executed.
- A config.yaml-seeded profile has `confirmed_at = NULL` (`write_candidate_profile`
  default, db.py:290; call at run.py:455), so a config-only install never screens until
  the web sets `confirmed_at`. `migrate_profile` writes `confirmed_at=now`
  (migrate_profile.py:153).

---------------------------------------------------------------------------------

## 2. job_postings.verdict / pipeline_status / source_state: every write and read

### 2.1 verdict (schema.prisma:44, default `pending`; values pending|keep|skip|discarded|not_evaluated)

Writes:

| value | condition | site |
|---|---|---|
| `pending` | column default on insert; `_INSERT` does not name the column | db.py:43-53, schema.prisma:44 |
| `discarded` | row was newly inserted (`cur.rowcount`) and carries `requirements` (fetch-time deterministic disqualification) | db.py:98; set up by pipeline.py:160 (fetch), pipeline.py:567 (feed) via `_gate_discard` pipeline.py:219-232 |
| `discarded` | `save_screening` state `complete` and `result["disqualified"]` | db.py:519-520 -> `_settle` db.py:427-430 |
| `keep` | `save_screening` state `complete`, not disqualified, `final_on_pass` (= `not triage`, pipeline.py:901) | db.py:521-522 -> `_settle` |
| `keep` / `skip` | `save_jev` state `complete` | db.py:602-603 -> `_settle` |
| `not_evaluated` | `verdict='pending'` and outside the window | db.py:453-456; callers run.py:283, migrate_evaluate_once.py:123 |
| `discarded` (migration) | pending + complete disqualifying screening | migrate_evaluate_once.py:106-108 |
| JEV verdict (migration) | pending + complete JEV row with keep/skip | migrate_evaluate_once.py:111-116 |
| `keep` (migration) | `verdict IN ('pending','not_evaluated')`, passing screening, triage not in use | migrate_evaluate_once.py:119-122 |
| `discarded` (migration) | legacy `pipeline_status='discarded'` row, unconditional | migrate_evaluate_once.py:161-162 |

`_settle` is guarded `WHERE id=? AND verdict='pending'` (db.py:429-430). The two
unconditional writes are db.py:98 (row just inserted) and migrate_evaluate_once.py:161-162.
`verdict_at` is written at every one of these sites.
CLAIM schema.prisma:44 "never changes after": the migration moves `not_evaluated` ->
`keep` (migrate_evaluate_once.py:119-122); no pass does.

Reads / filters:

| literal | site | purpose |
|---|---|---|
| `p.verdict='pending'` in `_PENDING` | db.py:404; used db.py:415, 421, 531 (-> 546, 551) | screen and JEV queues |
| `verdict='pending'` | db.py:430 | `_settle` guard |
| `p.verdict='pending'` | db.py:441 | `needs_evaluate_once_migration` |
| `p.verdict='pending' AND NOT (IN_WINDOW)` | db.py:455 | `age_out` |
| `pipeline_status='new' AND verdict='pending'` | db.py:492, db.py:581 | eligibility inside `save_screening` / `save_jev` |
| `verdict='pending'` | migrate_evaluate_once.py:108, 114 | backfill |
| `verdict IN ('pending','not_evaluated')` | migrate_evaluate_once.py:121 | backfill |
| `j.verdict IN ('keep','skip')` (job_jev_assessments.verdict) | db.py:446, migrate_evaluate_once.py:116 | migration test / backfill |

No zone code reads `job_triage_overrides` (CLAIM schema.prisma:122 "The worker never
reads or writes it" - consistent for this zone).

### 2.2 pipeline_status (schema.prisma:43, default `new`)

Writes in zone:

| value | condition | site |
|---|---|---|
| `new` | literal in the insert | db.py:50 (statement db.py:43-53) |
| `new` | legacy discard moved by the migration | migrate_evaluate_once.py:161 |
| (any) | `_update` allowlist contains the column, but `_update` has no caller | db.py:790-803 |

No zone code writes `scored`, `notified`, `applied`, `discarded`, `failed`, `removed` or
`expired`. Cross-reference only (out of zone): the web writes `applied`
(apps/web/src/lib/job-actions.ts:381, action-helpers.ts:87) and back to `new`
(application-actions.ts:213).

Reads / filters in zone:

| literal | site | purpose |
|---|---|---|
| `pipeline_status=?` with `'new'` | db.py:395; caller run.py:293 | fetch-only log line count |
| `p.pipeline_status='new'` | db.py:404 (`_PENDING`) | screen + JEV queues |
| `pipeline_status='discarded'` | db.py:440 | migration-needed test |
| `pipeline_status='new' AND verdict='pending'` | db.py:492, 581 | save eligibility |
| `pipeline_status IN ('new','scored','notified')` | db.py:621 | expire re-check queue |
| `_UNSCORED_REFRESH_STATES = ("new","failed","discarded","expired")` | db.py:628; used db.py:644, 670 | `--refresh-unscored` candidates / eligibility |
| `_KNOWN_PIPELINE_STATES = ("new","scored","notified","applied","discarded","failed","removed","expired")` | db.py:629-630; used db.py:663 (`NOT IN`) | refresh `skipped` count |
| `p.pipeline_status='new' AND s.state='complete'` | pipeline.py:849 | `cached` number in the screen log line |
| `p.pipeline_status='discarded'` | migrate_evaluate_once.py:75 | legacy discards |

CLAIM schema.prisma:43: "'expired' = the board 404/410'd the listing". Code: a 404/410
sets `source_state='closed'` (db.py:811), never `pipeline_status`.

### 2.3 source_state (schema.prisma:55, default `unknown`; values unknown|available|closed)

Writes:

| value | condition | site |
|---|---|---|
| `available` | on insert | db.py:51 |
| `available` | same (source, external_id) seen again by an upsert | db.py:104 |
| `available` | id listed by its board (scoped to source + company_slug); reopens a closed row | db.py:146-148; caller pipeline.py:150-152 |
| `closed` | `count_absence` and `source_absent_count >= 3` for an open row not in the list | db.py:155-157; `count_absence` = source in `ABSENCE_CLOSURE_SOURCES` (pipeline.py:152) |
| `closed` | detail re-check raised 404/410 (`_gone`, pipeline.py:584-589) | db.py:811 (`mark_source_closed`); caller pipeline.py:623 |
| `closed` | `--refresh-unscored` observation state `closed` | db.py:740; caller pipeline.py:677 |
| `available` | `--refresh-unscored` observation state `available` with matching identity | db.py:768 |
| `unknown` | never written by zone code; schema default only | schema.prisma:55 |

Reads / filters:

| literal | site | purpose |
|---|---|---|
| `source_state<>'closed'` | db.py:151 | absence predicate |
| `p.source_state<>'closed'` | db.py:404 (`_PENDING`) | screen + JEV queues |
| `source_state<>'closed'` | db.py:622 | expire re-check queue |

`get_unscored_refresh_candidates` does not filter on `source_state` (db.py:642-647).
`age_out` does not filter on it either (db.py:453-456): a pending posting closed at the
source is never evaluated and ends `not_evaluated`.

---------------------------------------------------------------------------------

## 3. Age and time-window thresholds

| name | default | configured at | applied at | posting outside it |
|---|---|---|---|---|
| `EVALUATION_WINDOW_DAYS` | 7 | constant pipeline.py:733 (CLAIM pipeline.py:732: "a constant; make it a CLI flag if ...") | `window_start` pipeline.py:736-739 -> run.py:283, pipeline.py:755, 817, 845, migrate_evaluate_once.py:123; SQL `IN_WINDOW` db.py:402 = `substr(COALESCE(p.posted_at, p.created_at), 1, 10) >= ?` | stays stored; if `verdict='pending'` it becomes `not_evaluated` with `verdict_at` (db.py:453-456); never evaluated later; `pipeline_status` untouched |
| `max_age_days` | 0 (off) | `candidate_profile.max_age_days` schema.prisma:231; dataclass default profile.py:86; seed-only config key config.py:137, 220 -> profile.py:332; example value 30 config.yaml.example:119; recorded in `config_json` run.py:473 | run.py:237 -> pipeline.py:83; run.py:266 -> pipeline.py:480 (feed date) and pipeline.py:565 (board date); rule `fetch._too_old` fetch/__init__.py:106-116 (`(today - posted).days > max_age_days`, line 116) | never stored; counted only (`dropped_age`, `dropped_age_board`). Null / unparseable date is kept (fetch/__init__.py:109, 114-115). Already stored rows are unaffected |
| posted_at fallback | scrape day | db.py:86 `(p.get("posted_at") or now)[:10]` | insert | a dateless posting gets the insert date, so it is in the window for 7 days from first sight |
| `ABSENT_LISTS_TO_CLOSE` | 3 consecutive lists | constant db.py:127 | db.py:155-157 | `source_state='closed'` |
| `EXPIRE_BATCH` | 50 rows per pass | constant pipeline.py:581 (CLAIM pipeline.py:579-580 "fixed cap, no config key") | pipeline.py:593, 611 | rows beyond the cap wait for a later pass |
| `UNSCORED_REFRESH_MAX` | 25 | constant pipeline.py:645; `--refresh-limit` default 25 run.py:748 | run.py:166, 824; pipeline.py:657 | n/a |
| `_BREAKER_LIMIT` | 5 failures, 0 successes | constant pipeline.py:702 | pipeline.py:705-723, used 758, 854 | remaining rows `uncalled` (screen) / `deferred` (triage); stay pending |
| screen limit | 40 provider calls | `--screen-limit` / `SCREEN_LIMIT` run.py:775-777, 832-836; `--screen-unlimited` run.py:778, 828-831 | pipeline.py:920 | `uncalled`; stays pending |
| jev limit | 300 postings (40 for `extract`) | run.py:788-790, 856-858 | pipeline.py:762 | `deferred`; stays pending |
| jev max usd | 0.10 | run.py:791-793, 859-860 | pipeline.py:764 | `deferred`; stays pending |
| `MAX_REQUEST_BYTES` | 32768 | constant jev.py:36 | jev.py:191, 285 | `provider_error` / `request_too_large`; never retried (db.py:552-554); pending until it leaves the window, then `not_evaluated` |
| description truncation | `num_ctx * 2` chars (8192 * 2) | `OLLAMA_NUM_CTX` run.py:313 | screening/engine.py:142; run.py:343 (extract triage) | text cut with a marker (screening/prompts.py:27-36) |
| `schedule_hours` | 24 | config.py:43, 192-214 (must divide 24) | run.py:647-654, 672, 947 | n/a |
| `misfire_grace_time` | `min(3600, schedule_hours * 1800)` s | run.py:703 | scheduler | a missed slot older than this is dropped |
| `_FEED_TIMEOUT` | 10 s | run.py:97 | feed/expire HTTP | n/a |
| quota retry schedule | 4 attempts, sleeps 2/8/20 s, timeout 10 s | usage.py:40, 68-69 | usage.py:102-127 | n/a |
| `TEASER_MEDIAN_CHARS` | 1500 chars (not time) | db.py:200 | db.py:231, pipeline.py:291 | health label only; nothing dropped |
| `LOW_CONTEXT_MAX_DESCRIPTION_LENGTH` | 200 chars (not time) | db.py:23 | no reader in worker code | n/a (DEAD in worker) |

There are two independent age rules: `max_age_days` (operator-set, decides storage) and
`EVALUATION_WINDOW_DAYS` (constant, decides evaluation). Nothing links them.

---------------------------------------------------------------------------------

## 4. Counted versus recorded

### 4.1 worker_runs columns

`started_at`, `status='running'`, `fetch_only`, `jev_enabled`, `config_json`,
`counts_json='{}'` at db.py:863-866; `counts_json` rewritten after each stage
(run.py:210-212 -> db.py:871-874); `status='ok'` + `finished_at` db.py:878-879;
`failed/crashed` db.py:887-888; `failed/abandoned` for leftover `running` rows
db.py:861-862. `config_json` keys (run.py:470-475): `screen` {backend, model, effort,
limit, workers} or null (run.py:189-191), `triage` {backend, limit, max_usd} or null
(run.py:192-194), `feeds`, `browser_sources`, `max_age_days`, `schedule_hours`.

### 4.2 counts_json keys

Top-level keys: `fetch` (run.py:239), `feed` (run.py:269; one sub-dict per feed name,
run.py:249), `expire` (run.py:278), `verdict` (run.py:284), `screen` (run.py:306, 328),
`triage` (run.py:309, 349, 353). CLAIM schema.prisma:265 lists "fetch, feed, expire,
screen, triage"; `verdict` is not listed.

`fetch` (initialised pipeline.py:72-76):

| key | incremented at |
|---|---|
| boards_attempted | pipeline.py:105 |
| boards_failed | pipeline.py:212 |
| listed | pipeline.py:147 |
| dropped_title | pipeline.py:84 (via `_coarse`, called from the stub gate pipeline.py:94 and on returned postings pipeline.py:157) |
| dropped_age | pipeline.py:85 |
| discarded | pipeline.py:161 |
| discarded_by_reason{check} | pipeline.py:162-163 (`_count_failed_checks` pipeline.py:235-240) |
| bodyless | pipeline.py:179 |
| detail_failed | pipeline.py:148 (computed pipeline.py:143-144) |
| inactive | pipeline.py:149 |
| already_stored | pipeline.py:202 |
| closed_by_absence | pipeline.py:153 |
| inserted | pipeline.py:201 |

A board that raises is taken back out of every tally except `closed_by_absence`, and
`boards_failed` +1 (pipeline.py:211-212).

`feed.<name>` (initialised pipeline.py:429-432): listings (463), prefilter_dropped (464),
dropped_title (478), dropped_age (481), no_url (485), unresolved_by_reason{reason} (455,
540), duplicate (447), already_stored (522), not_on_board (537), resolved (535),
dropped_age_board (566), discarded (567), inserted (568) - all pipeline.py.

`expire`: checked, closed, inconclusive (pipeline.py:640-641).

`verdict`: aged_out (run.py:284).

`screen`, normal pass (initialised pipeline.py:851-853): attempted (923), passed / unknown
(892), disqualified (886), errors (868, 875), saved / changed (903), uncalled (921),
disqualified_by_reason (887), errors_by_category (894-895) - all pipeline.py.
`screen`, unconfirmed pass: skipped, checked, would_discard, would_discard_by_reason
(run.py:306-307, pipeline.py:814-823).

`triage`, ran (initialised pipeline.py:756-757): attempted (769), keep / skip (790),
errors (775), deferred (767, 785), spent_usd (774, 789), stopped (761, 763, 765, 784),
errors_by_category (776-777), plus `model` (run.py:395, 412).
`triage`, not run: `{"skipped": X}` with X = `profile not confirmed` (run.py:309),
`no_api_key` (run.py:380), `no_profile` / `invalid_packs` (run.py:353, 383, 405, 415-417),
or a provider failure category (run.py:389).

Absent keys: `screen` and `triage` on a `--fetch-only` pass; `triage` without `--jev`.
`--refresh-unscored` writes no row at all; its tally (selected, found, changed, closed,
inconclusive, skipped; pipeline.py:663-665) is only printed (pipeline.py:691).

### 4.3 Drops that leave no per-posting row

| drop | counted as | per-posting trace |
|---|---|---|
| title include / exclude at fetch | fetch.dropped_title | none |
| older than `max_age_days` at fetch | fetch.dropped_age | none |
| stub-gate `"drop"` (two-step adapters) | same two counters (pipeline.py:94, 84-85) | none |
| detail call failed / throttled | fetch.detail_failed | none |
| detail says inactive (smartrecruiters) | fetch.inactive | none |
| no description | fetch.bodyless | `feed_unresolved` row keyed by URL (pipeline.py:187-192); none if no URL (pipeline.py:185-186) |
| whole board failed | fetch.boards_failed | none per posting; `watched_companies.last_fetch_status` |
| feed prefilter | feed.prefilter_dropped | none |
| feed title / feed-date age | feed.dropped_title / dropped_age | none (CLAIM pipeline.py:473-474: deliberately not in `feed_unresolved`) |
| feed listing without URL | feed.no_url | none |
| feed duplicate of same (source, slug, id) | feed.duplicate | none |
| feed id no longer on its board | feed.not_on_board | none (pipeline.py:536) |
| feed posting too old by board date | feed.dropped_age_board | none |
| feed URL unresolvable / fetch failed | feed.unresolved_by_reason | `feed_unresolved` row |
| screen provider call not made | screen.uncalled | none; posting stays pending |
| triage not reached | triage.deferred | none; posting stays pending |
| preview under unconfirmed profile | screen.would_discard | none (nothing written) |

Drops that DO leave a row: fetch-time requirement discard (job_postings +
job_screenings, verdict `discarded`), screen disqualification, triage skip, age-out
(`not_evaluated`), closure (`source_state='closed'`), provider errors
(`job_screenings` / `job_jev_assessments` state `provider_error`).

---------------------------------------------------------------------------------

## 5. Stage naming

### 5.1 Names used for the hard-requirements stage

| identifier | where | what exactly it names |
|---|---|---|
| `screen` | `run_screen` pipeline.py:827; `screen_posting` screening/engine.py:106; `counts["screen"]` run.py:306, 328; config_json `screen` run.py:470; flags `--screen-*` run.py:739-796; env `SCREEN_*`; log tags `[screen]` engine.py:175, `[screen-only]` pipeline.py:935 | the stage as a whole (code gates + one model extraction) |
| `screen` (dict key) | result shape `{"screen": {...}, "disqualified", "disqualification_reason"}` screening/engine.py:127, 386-390; `SCREEN_SCHEMA` screening/prompts.py:86-130 | the per-check map inside a result. SAME-NAME-DIFFERENT-MEANING |
| "SCREEN call" | screening/engine.py:335; screening/prompts.py:52 | only the model extraction call |
| `screening` | package `screening/`; table `job_screenings` schema.prisma:75; `db.save_screening` db.py:462 | the stage / its stored result |
| `requirements` | `posting["requirements"]` pipeline.py:230, db.py:93-97; `_insert_requirements` db.py:113; "requirements gate" pipeline.py:219-222; `_REQUIREMENT_KEYS` screening/engine.py:306; prompt header "HARD REQUIREMENTS" prompts/screen.txt:8 | the same stage's result when produced at fetch time, and the model-answered checks |
| `gate` | `_gate_discard` pipeline.py:219; `preview_gate` pipeline.py:809; "deterministic gates" run.py:300 | the code-only subset (title, location) |
| `deterministic` | `deterministic_screen` screening/engine.py:53; `DETERMINISTIC_BACKEND = "deterministic"` db.py:58 | the code-only subset; also a `job_screenings.backend` value |
| `extract` | the provider callable `extract(prompt, schema)` screening/engine.py:123-125; `make_*_extract` screening/backends.py:55, 124, 163, engine.py:225 | the model seam of the screen |
| `evaluator` | `SCREEN_EVALUATOR_VERSION = "screen-v1"` pipeline.py:726; `job_screenings.evaluator_version` | screen only |
| `disqualified` / `discarded` / `would_discard` | result field engine.py:64; tallies pipeline.py:886 (`disqualified`), pipeline.py:161 (`discarded`), pipeline.py:822 (`would_discard`); verdict value `discarded` | DIFFERENT-NAME-SAME-MEANING: all mean "failed a hard requirement" |
| `ScoreError`, `SCORE_C_DEGREE/AUTHORIZATION/CLEARANCE` | screening/errors.py:15, 26; screening/prompts.py:22-24 | screen errors / screen prompt clauses under fit-scorer names. LEGACY naming |
| `check` | `_count_failed_checks` pipeline.py:235; check names `internships`, `employment_type`, `location` (engine.py:62, 71, 79), `degree`, `authorization`, `clearance` (engine.py:375-384) | one hard requirement. Also `source_last_check_*` = the expire re-check. SAME-NAME-DIFFERENT-MEANING |

### 5.2 Names used for the keep/skip stage

| identifier | where | what exactly it names |
|---|---|---|
| `jev` | module jev.py; `run_jev` pipeline.py:742; flags `--jev`, `--jev-backend`, `--jev-limit`, `--jev-max-usd` run.py:781-793; env `JEV_BACKEND`; `worker_runs.jev_enabled`; table `job_jev_assessments`; `db.save_jev` db.py:560; `get_jev_candidates` db.py:536; log tag `[jev]` | the stage |
| `JEV` (provider) | `REQUESTED_MODEL = "typesafe/jev-1.13"` jev.py:33; CLAIM jev.py:1 "Triage, the keep/skip stage, with the JEV provider" | the model/provider. SAME-NAME-DIFFERENT-MEANING: with `JEV_BACKEND=extract` the "jev" stage runs without the JEV model (run.py:340-345) |
| `triage` | `triage` param pipeline.py:830; `counts["triage"]` run.py:309, 349, 353; config_json `triage` run.py:470; `triage_context`, `triage_texts` profile.py:124, 133; column `custom_triage_context`; dir `triage_packs/`; `_triage_inputs` run.py:420; log tag `[triage]` run.py:425, 432, 352 | the stage. DIFFERENT-NAME-SAME-MEANING with `jev` |
| `triage` (override) | table `job_triage_overrides` schema.prisma:124 | the operator's keep/skip decision, not the model stage. SAME-NAME-DIFFERENT-MEANING |
| `assessment` | `job_jev_assessments`; `jev.assess` jev.py:186, `assess_extract` jev.py:278; log "assessed" pipeline.py:795 | one posting's keep/skip result |
| `assessment` (legacy / generic) | `has_fit_assessment` source_lifecycle.py:32 (retired fit scorer output in `score_detail`); `assessment_input_hash` source_lifecycle.py:22 (hash of posting content); `assessment_freshness` source_lifecycle.py:59; `_attribute_legacy_assessments` db.py:675 (fit / embedded screen / job_screenings) | SAME-NAME-DIFFERENT-MEANING, three meanings |
| "keep/skip filter", "JEV filter" | run.py:379, help text run.py:788-793; .env.example:30-34; doctor.py:161 | the stage |
| `policy C`, `c_pack`, `policy_c` | jev.py:4, 12, 211; `JevInputs.c_pack` jev.py:65 | the preference question pack / its answers |
| `preference` | `PREFERENCE_Q = "preference"` jev.py:38; `custom_packs.preference_pack` profile.py:139, 145 | the preference question; `preference_pack` = `c_pack` = file `question-pack.json` (jev.py:99, 107) = "policy C pack". DIFFERENT-NAME-SAME-MEANING (4 names) |
| `evaluation` / `evaluate` | `EVALUATION_WINDOW_DAYS` pipeline.py:733; value `not_evaluated`; `needs_evaluate_once_migration` db.py:433 | umbrella over both stages |

### 5.3 One name, two (or more) things

| name | meanings (with one site each) |
|---|---|
| `verdict` | job_postings.verdict (db.py:429); job_jev_assessments.verdict (db.py:592); the stub-gate return `"drop"/"discard"/"hydrate"` (pipeline.py:124); the deterministic result dict (pipeline.py:225); `location_verdict` dict (screening/location.py:477); `verdict_block` = the requirement dict in a model reply (screening/engine.py:308); `_screen_verdict` (engine.py:333); counts key `verdict` = {aged_out} (run.py:284) |
| `keep` | verdict value (db.py:522); JEV answer outcome (jev.py:143); `_keep` stub gate (pipeline.py:88) and adapter kwarg `keep` (pipeline.py:128); `location_verdict()["keep"]` (location.py:517); `keep_categories` (pipeline.py:383); board-health `kept` = stored with a description, excludes gate discards (pipeline.py:197, 275); local `kept` after `_coarse`, which includes gate discards (pipeline.py:157) |
| `discard` vs `drop` | two different outcomes that read alike: `drop` = not stored at all (title / age: pipeline.py:95; bodyless: pipeline.py:181); `discard` = stored with a failed requirement and verdict `discarded` (pipeline.py:101, 160); tallies `fetch.discarded` / `feed.discarded` count the stored kind, `dropped_*` the unstored kind |
| `gate` | requirements gate (pipeline.py:219); stub gate (pipeline.py:88-93); confirmation gate (run.py:298, `GATE_SKIPPED` run.py:366, log tag `[gate]` run.py:304); feed prefilter "gate" (pipeline.py:405, 439); age / freshness gate (pipeline.py:412, config.py:135); location gate (screening/location.py:2) |
| `pass` | one worker run (`pass_lock` run.py:546, `start_pass` db.py:855, log tag `[pass]`); a check result `{"pass": bool}` (screening/engine.py:62); tally `passed` (pipeline.py:892) |
| `attempted` | screen: provider calls made (pipeline.py:923); triage: postings assessed, two calls each (pipeline.py:769) |
| `new` | pipeline_status value (db.py:50); board-health figure `new` = hydrated postings inserted this pass, gate discards excluded (pipeline.py:199, 203) while `fetch.inserted` includes them (pipeline.py:200-201) |
| `expire` vs `closed` | stage `run_expire`, counts key `expire`, variable `expired`, log "expired N dead posting(s)" (run.py:280) all describe writing `source_state='closed'` (db.py:811); the tally key is `closed` (pipeline.py:640); `pipeline_status='expired'` is a different, no-longer-written value (db.py:628). DIFFERENT-NAME-SAME-MEANING plus LEGACY |
| `fetched` vs `listed` | board-health `fetched` is the `listed` count (pipeline.py:203, 275); tally key is `listed` (pipeline.py:147). DIFFERENT-NAME-SAME-MEANING |
| `backend` vs `provider` | `SCREEN_BACKEND` values are `PROVIDERS` rows (screen_providers.py:65-77); `job_screenings.backend`; `provider_error` state. DIFFERENT-NAME-SAME-MEANING |
| `model` | `--model` = Ollama tag only (run.py:758-760); `--screen-model` = every other backend (run.py:767-770; resolver run.py:69-76); `job_jev_assessments.model` = resolved JEV slug (run.py:391) or a provenance string `extract:jev-extract-v1:<backend>:<model>:<effort>:jd<chars>` (run.py:344-345) |
| `state` | job_screenings / job_jev_assessments `state` (complete, provider_error); `source_state`; observation `state` (db.py:704-705); the JEV request body `state` (jev.py:123-127); board health state (db.py:203) |
| `extract` | the screen provider callable (screening/engine.py:123) and the `JEV_BACKEND` value `extract` that reuses it (run.py:66) |
| `title_filter` vs `title_include` | config key / pipeline parameter `title_filter` (config.py:131, pipeline.py:44) = profile column `title_include` (profile.py:84, 331; run.py:235). DIFFERENT-NAME-SAME-MEANING |
| `feed` | a discovery feed (config.py:117) and the `feed_unresolved.feed` value `watchlist` written by the non-feed fetch path (pipeline.py:188) |
| `candidate_context` | one JEV wire key carrying `profile_text` for the preference call and `yoe_context` for the YOE call (jev.py:126, 189) |
| `claude` vs `claude-code` | quota snapshot `backend: "claude"` (usage.py:369) for the `claude-code` screen backend (screen_providers.py:70). DIFFERENT-NAME-SAME-MEANING |

---------------------------------------------------------------------------------

## 6. "profile" and "preferences"

| name | kind | shape | loaded from | consumers |
|---|---|---|---|---|
| `candidate_profile` | DB table, one row id=1 (schema.prisma:227-249) | title_include, title_exclude, max_age_days, locations, work_authorization, security_clearance, exclude_internships, exclude_contract, education, experience, target_roles, open_to, not_interested, custom_packs, custom_triage_context, version, actor, changed_at, confirmed_at, updated_at | written by `db.write_candidate_profile` db.py:289-308 (actor `config` run.py:455; actor `migration` migrate_profile.py:153); web / MCP writes are out of zone | `db.get_candidate_profile` db.py:277-280; `db.profile_confirmed` db.py:283-286; migrate_evaluate_once.py:96-98, 148-149 |
| `profile.CandidateProfile` | frozen dataclass (profile.py:82-140) | the 15 profile fields + `version`; derived `highest_degree` (profile.py:101-103), `total_years` (profile.py:105-107) | `profile.from_row` profile.py:197-235 via `profile.load` profile.py:238-240 | run.py:201-204, 235-238, 264-267, 327, 392, 409, 417, 423; migrate_profile.py:126, 143; out of zone: mcp/read_repository.py:909 |
| `prof` / `scope` | locals in `run_once` (run.py:201, 203) | `prof` may be None; `scope` is never None | `_profile_for_pass` run.py:438-462 | fetch filters read `scope`; screen/triage read `prof` |
| `candidate` | dict (profile.py:117-122) or None | highest_degree, work_authorization, security_clearance, locations, exclude_internships, exclude_contract | `prof.screen_candidate()` run.py:202 | pipeline.py:96-99, 219-232, 815-820, 913-914; screening/engine.py:53-85, 87-104, 106-223; screening/prompts.py:51-84 |
| `config.Candidate` | frozen dataclass (config.py:84-113) | same six fields | config.yaml `candidate:` via `_parse_candidate` config.py:325-346; rebuilt from the profile at profile.py:111-114 | profile.py:115, 294-297, 357; migrate_profile.py:94-97 |
| config.yaml `candidate:` | YAML block (config.yaml.example:121-133) | same six keys | file | seed only (profile.py:294-297) |
| `profile_text` | string (jev.py:64, 91) | free text, or JSON `{target_roles, open_to, not_interested, education, experience}` rendered at profile.py:156-159 | `CandidateProfile.triage_context` profile.py:124-131: the stored `custom_triage_context.profile_text` verbatim, else rendered from the fields | sent as `candidate_context` of the preference call (jev.py:189-190, 283-284) |
| `yoe_context` | string | three lines: Education, Experience, Total years (profile.py:163-167), or custom text | same as above | `candidate_context` of the YOE call |
| `custom_triage_context` | nullable JSON column | `{profile_text, yoe_context}` (validated profile.py:225-228) | DB | profile.py:127-128 |
| `custom_packs` | nullable JSON column | `{preference_pack, yoe_pack}` pack JSON texts (validated profile.py:221-224) | DB; null = `default_packs()` profile.py:143-146 reading `triage_packs/*.json` | profile.py:138-140 |
| `jev.JevInputs` | frozen dataclass (jev.py:62-75) | profile_text, c_pack, yoe_pack, yoe_context | `jev.inputs_from_texts` jev.py:104-110 | jev.py:186, 278; run.py:393, 410 |
| `jev.INPUT_TEXTS` | tuple (jev.py:91) | the four text keys | - | migrate_profile.py:120 |
| `jev_dir` | config key, LEGACY seed-only (config.py:144-146) | directory with profile-binding.json, question-pack.json, yoe-pack.json, yoe-context.txt (jev.py:94-101) | config.yaml (config.yaml.example:147-152, commented out) | run.py:449-451; migrate_profile.py:121; drift log profile.py:361-362 |
| `profile-binding.json` | file in `jev_dir` | = `profile_text` | jev.py:96 | seed only |
| `jev_profile` | legacy DB table (not in schema.prisma) | row with the four `INPUT_TEXTS` | read from a backup DB only, migrate_profile.py:73-87 | migrate_profile.py:120 |
| `candidate_preferences` | legacy DB table (not in schema.prisma) | highest_degree, work_authorization, security_clearance, locations, exclude_internships, exclude_contract, changed_at | backup DB only, migrate_profile.py:87 | migrate_profile.py:94-96, 152; profile.py:287-292 |
| `profile_version` | Int column on job_screenings (schema.prisma:89) and job_jev_assessments (schema.prisma:110) | `candidate_profile.version` at evaluation time | run.py:204 | written db.py:118-122, 514-517, 598-600; CLAIM "display only, never a trigger"; no zone code reads it back |
| `app_settings` | key-value table (schema.prisma:213-217) | CLAIM schema.prisma:208 "web-app user preferences" (categories vocabulary) | - | zone: `db.upsert_setting` db.py:315-324 (no caller in the worker; used by .claude/skills/onboard-me/scripts/set_categories.py:65), migrate_evaluate_once.py:144, 163, 165-167 |

"preferences" is SAME-NAME-DIFFERENT-MEANING: legacy table `candidate_preferences` held
the HARD REQUIREMENTS (migrate_profile.py:94-96); in the current profile "preferences"
means target_roles / open_to / not_interested (profile.py:7; schema.prisma:221); the
`preference` question is the triage question (jev.py:38); `app_settings` is described as
user preferences (schema.prisma:208, db.py:312-313).

"profile" is SAME-NAME-DIFFERENT-MEANING: the whole `candidate_profile` row; the
`profile_text` blob (one slice of it); the legacy `jev_profile` row (all four triage
inputs). CLAIM run.py:146 and screening/engine.py:109: "The screen never sees the resume
or profile" - here "profile" means `profile_text`; the screen does read the hard-requirement
slice of the candidate profile row.

`confirmed_at`: read only at db.py:283-286 (caller run.py:303). Written in zone only by
`migrate_profile` (migrate_profile.py:153); config seed leaves it NULL.

---------------------------------------------------------------------------------

## 7. Remnants of retired features

### 7.1 Fit scorer

| remnant | site | reachable by a live path? |
|---|---|---|
| `job_postings.score_detail` read | db.py:650, 672, 677-680 via `has_fit_assessment` / `has_embedded_screen` (source_lifecycle.py:32-56) | only via `--once --refresh-unscored --refresh-source smartrecruiters` |
| `score_detail` WRITE | db.py:685 (stamps `source_content_revision` into a legacy JSON) | same CLI mode, only for a row whose content changed and whose `score_detail` carries a `screen` dict. CLAIM schema.prisma:42 "the worker no longer writes it" - code can |
| `score_detail` cleared | migrate_evaluate_once.py:161 | one-time migration |
| pipeline_status `scored`, `notified` | db.py:621, 629 | read in every pass (expire queue); never written |
| pipeline_status `failed`, `discarded`, `expired` | db.py:628, 629-630, 440 | read; never written |
| "unscored" naming | `--refresh-unscored` run.py:742; `run_unscored_refresh` pipeline.py:648; `UNSCORED_REFRESH_MAX` pipeline.py:645; `get_unscored_refresh_candidates` db.py:633 | live CLI mode |
| `--screen-only` | run.py:738-741; read only in the mutual-exclusion check run.py:816 | accepted, no effect (CLAIM run.py:738 "no-op alias since the fit scorer was removed") |
| `ScoreError` class name, alias `ModelResponseError` | screening/errors.py:15, 26; imported back under the old name screening/backends.py:28, screening/engine.py:7 | live (every screen error) |
| `SCORE_C_*` constants | screening/prompts.py:22-24, 73-79 | live |
| `_job_block(include_location=...)` | screening/prompts.py:38-49; only the default is ever passed (screening/engine.py:142) | parameter DEAD; docstring describes "the fit SCORE call" |
| `_truncate(label=...)` | screening/prompts.py:27; callers never pass `label` (prompts.py:43, jev.py:242) | parameter DEAD; docstring mentions resume |
| `LOW_CONTEXT_MAX_DESCRIPTION_LENGTH = 200` | db.py:21-23 ("too thin to trust a fit verdict on") | no reader in worker code; only tests/test_source_enums_sync.py:113-116 pins it to the web constant |
| `_update` / `_UPDATABLE_COLUMNS` (score_detail, pipeline_status, pipeline_error, updated_at, source_last_check_attempted_at) | db.py:790-803 | no caller outside tests/test_db.py:84. DEAD |
| `job_postings.pipeline_error` | schema.prisma:46 ("kept while a notify retry is pending") | never written or read in zone except the dead allowlist |
| stale comments | screening/engine.py:213-217 ("run_score reads this" - no `run_score` exists); screening/location.py:117-119 ("moved to score/screen.py" - no `score/` package); screening/backends.py:132-134 ("Same posture as the fit backend ... that rides the fit call"); pipeline.py:164-165 ("fit-scored blind on the PAID backend"); util.py:12-13 ("scoring fills the rest"); usage.py:41, 146-147 | comments only |
| removed config key `threshold` | rejected as unknown, config.py:239-249 | live guard |

### 7.2 Notifications / telegram

No code, flag, env var or config key in the zone. Remaining traces: `'notified'` in
db.py:621 and db.py:629; the schema comment on `pipeline_error` (schema.prisma:46).
A grep for `telegram` over `ats_worker/` and `tools/` (non-test) returns nothing.

### 7.3 Resume handling

No zone code reads a resume file. Traces: Makefile:25-26 (comment), config.yaml.example:152
(`# jev_dir: resume/jev`), docstrings run.py:146, screening/engine.py:109,
screening/prompts.py:31-32, usage.py:15. Tracked files `apps/worker/resume/README.md`,
`*.example` exist; README lines 7-9 CLAIM "The worker reads nothing here". Cross-reference
only: `ats_worker/preselection/{profile,rehearsal,review_batch,shadow}.py` mention resume
(out of zone).

### 7.4 config.yaml seeding (all live)

| what | site | when |
|---|---|---|
| `companies:` -> `watched_companies` | run.py:216-218 (`db.import_watchlist` db.py:255-270) | every pass in which the table is EMPTY and `cfg.companies` is non-empty. CLAIM schema.prisma:148-149 / config.py:7-10 "seeded once"; code re-seeds whenever the table is empty again |
| same, forced | `--import-companies` run.py:874-881 | on demand, idempotent |
| `title_filter`, `title_exclude`, `max_age_days`, `candidate:`, `jev_dir` -> `candidate_profile` | run.py:447-457; `profile.seed_values` profile.py:273-345 | when no row exists: on each pass (run.py:201) and at daemon start (run.py:938). Seeds nothing when all are empty (profile.py:344-345) |
| drift report | `profile.config_drift` profile.py:348-363; printed run.py:458-461 | every pass with a stored row |

Config keys still read on every pass (not seeds): `feeds`, `schedule_hours`,
`enable_browser_sources`.

---------------------------------------------------------------------------------

## 8. The two migration modules

### migrate_evaluate_once.py

- Invocation: only `python3 -m ats_worker.migrate_evaluate_once migrate --db <db>`
  (migrate_evaluate_once.py:178-193). No Makefile target. Not imported by any module
  (only by tests). Not run automatically.
- What the worker does instead: every pass and every daemon start call
  `db.needs_evaluate_once_migration` (db.py:433-446; run.py:199, 936) and REFUSE with the
  command to run (run.py:368-370). That test lives in db.py, not in the migration module.
- Steps: refuse if DB missing (130-132), no `verdict` column (134-138), a
  `pipeline_status='discarded'` row is not the exact legacy shape or already has a
  screening (68-89, 139-143), or JEV rows exist without a `candidate_profile` row
  (148-152). Then backup via the SQLite backup API to
  `<db>.backup-<stamp>-pre-evaluate-once` (56-65, 153). Then one transaction (155-170):
  legacy discards -> `job_screenings` row (backend `deterministic`, `profile_version`
  NULL) + `pipeline_status='new'`, `score_detail=NULL`, `verdict='discarded'`
  (157-162); delete setting `jev_current_policy_sha256` (163); backfill (101-125);
  write marker setting `evaluate_once_migrated_at` (165-167).
- Idempotent: "already migrated" when the marker exists AND
  `needs_evaluate_once_migration` is false (144-147). Without the marker it runs again
  (new backup, backfill) even if nothing needs moving.
- Uses `pipeline.EVALUATION_WINDOW_DAYS` through `window_start` (123) and
  `pipeline.SCREEN_EVALUATOR_VERSION` (159).

### migrate_profile.py

- Invocation: only `python3 -m ats_worker.migrate_profile backup --db <db>` and
  `... migrate --db <db> --legacy-db <backup> --config config.yaml`
  (migrate_profile.py:171-191). No Makefile target; imported by nothing but tests; the
  only runtime reference is the hint text printed by the other migration
  (migrate_evaluate_once.py:150-151).
- `backup`: copy to `<db>.backup-<stamp>-pre-candidate-profile`; refuses unless the copy
  holds `job_postings` and at least one of `candidate_preferences` / `jev_profile`
  (48-70).
- `migrate`: reads the legacy rows from the backup (73-87), builds the row with
  `profile.seed_values` (122), refuses if the new row would screen differently (129-131)
  or change the JEV policy hash (132-134; `jev.JevInputs.policy_sha`, jev.py:69-75),
  writes with actor `migration`, `confirmed_at=now` (153-154). Replaces an existing row
  only if it is an untouched config seed (actor `config`, version 1, `changed_at` NULL;
  146-151).
- Idempotent: "already migrated" when the stored row equals the computed one (143-145).
- It targets tables that no longer exist in schema.prisma, so it only applies to a DB
  backup that predates the candidate-profile schema.
- `jev.policy_sha`, `jev.RULE_VERSION` (jev.py:37) and `profile._legacy_form`
  (profile.py:256-270) exist only for this migration and for seed byte-stability.

---------------------------------------------------------------------------------

## 9. Imports of preselection.* / ranking.* from the zone

One import, no others (grep for `preselection` and `ranking` over every zone file):

- `jev.py:30` `from .ranking.native import JevContractError, jev_question_set_from_value, validate_jev_response`
  - `jev_question_set_from_value`: parse / validate a question pack; used at jev.py:81
    (`_pack`, pack validation for both packs) and jev.py:202 (expected questions for a
    reply).
  - `validate_jev_response`: validate one native OpenRouter reply against the pack and
    the resolved model; jev.py:202-203.
  - `JevContractError`: caught and converted to `JevError("invalid_response")`;
    jev.py:204-207.
  - Defined at ranking/native.py:17, 128, 192 (out of zone).

No zone module imports `preselection`.

Other cross-zone imports, for reference: pipeline.py:33-37 (`fetch`, `feed.prefilter`,
`feed.resolve`), run.py:30-31 (`fetch`, `feed.embedded_gh`, `feed.simplify`),
source_lifecycle.py:101 (`fetch.RECIPE_SOURCES`, lazy). Zone modules imported from
outside the zone: mcp/server.py:28 (`source_lifecycle.verify_board`),
mcp/read_repository.py:19-20 (`source_lifecycle`), :891 (`db.board_health`), :909
(`profile`), fetch/__init__.py:7 (`recipe_schema`), feed/resolve.py:27
(`config.VALID_SOURCES`), tools/screen_eval.py:44-45 (`run`, `screening.engine`).

---------------------------------------------------------------------------------

## 10. CLI flags, env vars, config keys

### 10.1 run.py flags

| flag | default | effect | site |
|---|---|---|---|
| `--env` | `.env` | KEY=VALUE file; 8 keys promoted to os.environ, the whole dict passed as `env` | run.py:723, 753 |
| `--config` | `config.yaml` | config file | run.py:752 |
| `--db` | `$DB_PATH` or `../web/prisma/applications.db` | SQLite path; also names the pass lock | run.py:756-757 |
| `--once` | off | one pass, exit; non-zero exit if the lock is held | run.py:730, 923-925 |
| `--run-now` | off | daemon: one pass at start, then schedule; rejected with `--once` | run.py:731-734, 812-814, 945-946 |
| `--fetch-only` | off | stop after fetch/feed/expire/age-out | run.py:735-737, 292-296 |
| `--screen-only` | off | NO EFFECT; only participates in the mutual-exclusion check | run.py:738-741, 816. LEGACY |
| `--refresh-unscored` | off | standalone source refresh; needs `--once` and `--refresh-source` | run.py:742-744, 819-825 |
| `--refresh-source` | none; choices `smartrecruiters` | adapter for the refresh | run.py:745-747 |
| `--refresh-limit` | 25 | 1..25 source requests | run.py:748-749 |
| `--import-companies` | off | seed watchlist from config, exit | run.py:750-751, 874-881 |
| `--model` | `$OLLAMA_MODEL` or `qwen3.5:4b` | Ollama tag (ollama backend only) | run.py:758-760 |
| `--screen-backend` | `$SCREEN_BACKEND` or `ollama`; choices ollama, codex, claude-code, api, none | screen provider | run.py:761-766, 800-804 |
| `--screen-model` | `$SCREEN_MODEL` | model for non-ollama backends; required for `api` | run.py:767-770, 805-807 |
| `--screen-effort` | `$SCREEN_EFFORT`; choices none, low, medium, high, xhigh, max | only used when the provider has `effort=True` (codex); effective default `medium` | run.py:771-773, 188 |
| `--screen-limit` | `$SCREEN_LIMIT` or 40 | max provider calls per pass | run.py:775-777, 832-838 |
| `--screen-unlimited` | off | no call cap; rejected with `--fetch-only` | run.py:778-780, 828-831 |
| `--screen-workers` | `$SCREEN_WORKERS` or 0 (= 1) | concurrent screen calls | run.py:794-796, 839-840 |
| `--jev` | off | enable the keep/skip stage; rejected with `--fetch-only` / `--refresh-unscored` | run.py:781-784, 845-848 |
| `--jev-backend` | `$JEV_BACKEND` or `openrouter-native`; other value `extract` | which provider answers the packs | run.py:785-787, 849-852 |
| `--jev-limit` | 300 (40 with `extract`) | max postings per pass | run.py:788-790, 856-858 |
| `--jev-max-usd` | 0.10; refused with `extract` | spend cap per pass | run.py:791-793, 853-855, 859-869 |

Other entry points: `python -m ats_worker.doctor` takes no flags (`argv` is ignored,
doctor.py:175-177); `migrate_evaluate_once migrate --db`; `migrate_profile backup --db`,
`migrate_profile migrate --db --legacy-db --config`.

### 10.2 Env vars

| name | default | read at | note |
|---|---|---|---|
| `DB_PATH` | `../web/prisma/applications.db` | run.py:757; doctor.py:177 | |
| `OLLAMA_MODEL` | `qwen3.5:4b` (screen_providers.py:66) | run.py:759 | |
| `OLLAMA_HOST` | `http://localhost:11434` (screen_providers.py:20) | screen_providers.py:43; doctor.py:155 | read from the `.env` dict only in the worker; a shell-exported value is ignored by `run` |
| `OLLAMA_NUM_CTX` | 8192 | run.py:313 | `.env` dict only |
| `SCREEN_BACKEND` | `ollama` | run.py:762; doctor.py:128 | |
| `SCREEN_MODEL` | none | run.py:768; doctor.py:139 | |
| `SCREEN_EFFORT` | none | run.py:772 | not in .env.example |
| `SCREEN_LIMIT` | 40 | run.py:834 | not in .env.example |
| `SCREEN_WORKERS` | 0 | run.py:795 | |
| `SCREEN_API_BASE_URL` | `https://api.openai.com/v1` (screen_providers.py:21) | screen_providers.py:61; doctor.py:140 | `.env` dict only |
| `SCREEN_API_KEY` | none | screen_providers.py:62; doctor.py:141 | `.env` dict only |
| `OPENROUTER_API_KEY` | none | run.py:377 (`.env` dict, then os.environ); doctor.py:150 | CLAIM run.py:43-46: secrets are read "never os.environ"; run.py:377 does read os.environ |
| `JEV_BACKEND` | `openrouter-native` | run.py:785 | |
| `CODEX_HOME` | `~/.codex` | usage.py:216, 224 | not in .env.example |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | usage.py:302 | not in .env.example |

Every key in `.env.example` is read by code. Precedence differs between tools: `run`
lets the process env win over `.env` (`setdefault`, run.py:727); `doctor` lets `.env` win
over the process env (`{**os.environ, **_env_file(".env")}`, doctor.py:176).

### 10.3 config.yaml keys (config.py:127-146)

| key | default | effect | live or seed |
|---|---|---|---|
| `companies` | [] | watchlist seed | seed (run.py:216-218, 877) |
| `title_filter` | [] | -> profile `title_include` | seed (profile.py:331) |
| `title_exclude` | [] | -> profile `title_exclude` | seed (profile.py:331) |
| `max_age_days` | 0 | -> profile `max_age_days` | seed (profile.py:332) |
| `candidate.{highest_degree, work_authorization, security_clearance, locations, exclude_internships, exclude_contract}` | empty | -> profile requirement fields | seed (profile.py:294-297) |
| `jev_dir` | "" | -> profile custom triage context / packs | seed, LEGACY (run.py:449) |
| `feeds.simplify.{enabled, categories, url}` | none; categories `Software, AI/ML/Data, Quant` (config.py:49) | discovery feed | live (run.py:244-250) |
| `schedule_hours` | 24 | cron slots; must divide 24 | live (run.py:947) |
| `enable_browser_sources` | false | allow `browser` rows | live (run.py:224) |
| `filters` | - | rejected with a migration message | config.py:178-185 |
| any other key (e.g. `threshold`) | - | rejected | config.py:186, 239-249 |

Nothing in config.py is defined but unread. Unread or effectively unread elsewhere:
`--screen-only` (no effect); `Provider.paid` (read only by doctor.py:129);
`db.LOW_CONTEXT_MAX_DESCRIPTION_LENGTH` (no reader); `util.POSTING_FIELDS` (tests only);
`jev.load_inputs` (tests only); `location._token_country` (tests only);
`location_verdict` fields `resolved`, `ask_llm`, `codes` (tests only; production uses
`resolve_location`, which returns `(keep, note)`, location.py:607-611).

### 10.4 Makefile / compose / pyproject

- Worker-related Makefile targets: `setup` (Makefile:22-32; installs requirements, runs
  `db-push`, copies `.env` and `config.yaml` templates), `doctor` (34-35), `test-worker`
  (51-52), `test-integration` (54-56), `test-coverage` (61-63), `eval-screen` (65-66),
  `check-schema` (68-69), `check-privacy` (71-72), `db-push` (74-75). There is no target
  that runs the worker and none for either migration.
- docker-compose.yml has NO worker service (comment docker-compose.yml:129-132); the web
  service mounts `./db:/data` (docker-compose.yml:51). `make up` starts web + autoheal
  only (Makefile:80-82).
- pyproject.toml: name `ats-worker`, version `1.0.0`, python >= 3.11 (lines 2-5); pytest
  markers `integration`, `real_gate` (11-14); coverage `fail_under = 84` (28). No
  dependency list (requirements files are separate).

---------------------------------------------------------------------------------

## 11. Ordering / selection by model-produced fields; scores, tiers, ranks

Ordering (all on stored facts, none on a model output):

| query | ORDER BY | site |
|---|---|---|
| screen queue, fresh | `COALESCE(p.updated_at,'') DESC, p.id DESC` | db.py:416 |
| screen queue, retries | `s.last_attempted_at ASC, p.id ASC` | db.py:422 |
| JEV queue, fresh | `COALESCE(p.updated_at,'') DESC, p.id DESC` | db.py:547 |
| JEV queue, retries | `j.last_attempted_at ASC, p.id ASC` | db.py:556 |
| expire queue | `COALESCE(source_last_check_attempted_at,updated_at,'') ASC, id ASC` | db.py:623 |
| unscored refresh | `COALESCE(source_last_check_attempted_at,'') ASC, id ASC` | db.py:645 |
| `get_by_status` | `id ASC` | db.py:395 |
| watchlist | `id ASC` | db.py:169 |

Note on "newest-first" (CLAIM db.py:409, pipeline.py:833): no zone code ever writes
`job_postings.updated_at` (it is absent from the insert, db.py:43-53; the only code path
that could set it is the uncalled `_update`). For worker-inserted rows the sort is
therefore `id DESC` (insertion order), not posting date. Rows whose `updated_at` was set
elsewhere (out of zone: the web sets it on apply / un-apply,
apps/web/src/lib/application-actions.ts:213) sort ahead of every NULL row.

Selection on model-influenced fields:

- `get_jev_candidates` selects on `json_extract(s.result_json,'$.disqualified') = 0`
  (db.py:530-533). `disqualified` is decided in code, but for degree / authorization /
  clearance from facts a model extracted (screening/engine.py:333-390).
- `verdict` keep/skip is computed by `jev.decide` from two model choice answers
  (jev.py:137-143, 209) and stored (db.py:602-603). `needs_evaluate_once_migration` and
  the migration backfill read the same fields (db.py:441-446).
- Nothing in the zone selects a top-N or orders by any of these.

Numeric scores / tiers / ranks:

- No per-posting score, tier or rank is computed, stored or returned by zone code.
- `DEGREE_RANK` / `_degree_rank` (screening/engine.py:13-14, 629-644): ordinal 0-5 for a
  degree name, used to compare the posting's lowest required degree with the candidate's
  (engine.py:412-419). Not stored.
- Location "TIER A / TIER B" (screening/location.py:6-19) and the supporting-token tally
  (location.py:564-570): evidence strength for one location string. Not stored.
- JEV question packs may contain `score` (integer index) or probability (0..1) questions:
  the extract path renders, schemas and validates them (jev.py:233-240, 253-262,
  265-275), and any answer is stored verbatim in `job_jev_assessments.result_json`
  (`policy_c` / `yoe`, jev.py:208-211, 295-296). `decide` reads only the two choice
  questions (jev.py:209, 294). Both committed default packs contain a single choice
  question each (triage_packs/preference-pack.json:5-13, triage_packs/yoe-pack.json:5-13).
- Money and telemetry numbers: `cost_usd` (jev.py:210), `spent_usd` (pipeline.py:757),
  quota `used_percent` (usage.py:284), board `desc_median` (pipeline.py:277).
- The package name `ranking` (jev.py:30) is used here only for JEV request / response
  contract validation.

---------------------------------------------------------------------------------

## 12. Docstring / comment claims that disagree with the code

| # | claim | code |
|---|---|---|
| 1 | schema.prisma:43: `'expired'` = the board 404/410'd the listing | 404/410 writes `source_state='closed'` (db.py:811); nothing writes `expired` |
| 2 | schema.prisma:42: "the worker no longer writes" `score_detail` | db.py:685 can (refresh mode, legacy rows) |
| 3 | schema.prisma:44: verdict "never changes after" | true for passes; the migration rewrites `not_evaluated` -> `keep` (migrate_evaluate_once.py:119-122) |
| 4 | schema.prisma:265: counts_json holds "fetch, feed, expire, screen, triage" | also `verdict` (run.py:284) |
| 5 | schema.prisma:200: feed_unresolved reasons | code also writes `empty_description` (pipeline.py:192, 328) and feed value `watchlist` (pipeline.py:188) |
| 6 | schema.prisma:148-149, config.py:7-10: watchlist "seeded once" | re-seeded on any pass that finds the table empty (run.py:216-218) |
| 7 | pipeline.py:810-813: "a requirement tried out during the review discards nothing" | the fetch-time gate runs with the unconfirmed profile (run.py:202, 237; pipeline.py:160; db.py:98) |
| 8 | screening/location.py:484-487: an unresolved location "must NOT be recorded as a passing location check: leaving the key absent" | `deterministic_screen` always records `screen["location"] = {"pass": passed, "note": note}` when locations are configured (screening/engine.py:77-79); `resolved` is never read outside tests |
| 9 | screen_providers.py:8: ollama uses "native /api/chat" | the call is `POST {host}/api/generate` (screening/engine.py:252-253) |
| 10 | screen_providers.py:12: "AUTO-DETECTION MUST NEVER SELECT A PAID BACKEND" | a rule with nothing to apply to: no zone code auto-detects a backend; the default is a constant (run.py:60). Also `paid` is False for codex and claude-code (screen_providers.py:68-71) and is read only by doctor (doctor.py:129) |
| 11 | screening/backends.py:133-134: "the screen does not capture quota usage (that rides the fit call)" | the quota GET runs after the screen stage (run.py:334-338) |
| 12 | usage.py:26-27: "A logged-out backend publishes `auth_required`" | only codex does (usage.py:256-258); claude returns None and writes nothing (usage.py:352-354) |
| 13 | run.py:43-46: secrets are read from the `env` dict, "never os.environ" | run.py:377 falls back to `os.environ.get("OPENROUTER_API_KEY")` |
| 14 | db.py:5-6: the module touches "four tables" | it also reads/writes `job_screenings`, `job_jev_assessments`, `candidate_profile`, `worker_runs` |
| 15 | run.py:6-7: stages "in order (fetch, feed, expire, screen)" | fetch, feed, expire, age-out, screen, triage |
| 16 | db.py:409, pipeline.py:833: fresh rows run "newest-first" | ordered by `updated_at` (never written by the worker) then `id` |
| 17 | config.yaml.example:124-125, 100-101: "The LLM screens each field below pass/fail", "the LLM understands a New York role satisfies USA" | the model only extracts facts and code decides (screening/engine.py:333-390; CLAIM config.py:86-92 agrees with the code); location is a gazetteer rule with no model (screening/location.py:1-2) |
| 18 | config.yaml.example:130: clearance levels `none / confidential / secret / top secret` | any value other than blank or `none` is treated as "holds a clearance" and passes every posting (screening/engine.py:607-608); no level comparison |
| 19 | .env.example:16: `none` = "deterministic gates only (location, internships)" | also the contract-title gate (engine.py:68-76) and the sponsorship phrase floor (engine.py:591-593) |
| 20 | run.py:197-198: "No row or no requirement => no gate, no SCREEN call" | no model call, but `run_screen` still writes a `complete` screening row and settles `keep` (pipeline.py:926-927, 889-892; db.py:521-522) |

---------------------------------------------------------------------------------

## 13. Not determined

- Runtime state: no DB was opened, so which legacy values actually exist in rows is unknown.
- Whether item 7 above (fetch-time discard under an unconfirmed profile) occurs in
  practice: established by reading; no test exercises it and none was run.
- Writers of `job_postings.updated_at`, `pipeline_status` values other than `new`, and
  `candidate_profile.confirmed_at` outside the zone (web / MCP) - only spot-checked by grep.
- How each fetch adapter treats the stub-gate `"discard"` return (out of zone).
- Whether the codex CLI accepts every `SCREEN_EFFORT_VALUES` entry (run.py:63).
- Behaviour of `ranking.native` beyond the three imported names.

---------------------------------------------------------------------------------

## 14. Concept table

Flags: SNDM = SAME-NAME-DIFFERENT-MEANING, DNSM = DIFFERENT-NAME-SAME-MEANING, DEAD, LEGACY.

| name | kind | defined at | written by | read by | values | flags |
|---|---|---|---|---|---|---|
| job_postings.verdict | DB column | schema.prisma:44 | db.py:98, 429-430 (via 520, 522, 603), 454; migrate_evaluate_once.py:107, 112, 120, 162 | db.py:404, 430, 441, 455, 492, 581 | pending, keep, skip, discarded, not_evaluated | SNDM (see 5.3) |
| job_postings.verdict_at | DB column | schema.prisma:45 | same sites as verdict | none in zone | ISO timestamp | - |
| job_postings.pipeline_status | DB column | schema.prisma:43 | db.py:50; migrate_evaluate_once.py:161 | db.py:395, 404, 440, 492, 581, 621, 644, 663, 670; pipeline.py:849 | written: new. Read-only literals: scored, notified, applied, discarded, failed, removed, expired | LEGACY values |
| job_postings.source_state | DB column | schema.prisma:55 | db.py:51, 104, 146, 156, 740, 768, 811 | db.py:151, 404, 622 | available, closed; unknown never written | - |
| job_postings.score_detail | DB column | schema.prisma:42 | db.py:685; migrate_evaluate_once.py:161 (NULL) | db.py:650, 672, 677-680; migrate_evaluate_once.py:73-88 | legacy JSON | LEGACY |
| job_postings.pipeline_error | DB column | schema.prisma:46 | none | none (only in dead allowlist db.py:791) | - | DEAD, LEGACY |
| job_postings.updated_at | DB column | schema.prisma:53 | none in zone | db.py:416, 547, 623 (ORDER BY) | - | never written by the worker |
| job_postings.posted_at | DB column | schema.prisma:54 | db.py:86 | db.py:402 | YYYY-MM-DD, scrape-day fallback | - |
| job_postings.source_absent_count | DB column | schema.prisma:57 | db.py:105-106, 147, 153 | db.py:157 | int; 3 closes | - |
| job_postings.source_last_check_outcome | DB column | schema.prisma:60 | db.py:734, 742, 770, 812, 825, 838 | none in zone | not_checked, found, confirmed_closed, inconclusive | - |
| job_postings.source_last_check_error_category | DB column | schema.prisma:61 | db.py:735, 743, 770, 813, 825, 838 | none in zone | SOURCE_ERROR_CATEGORIES | - |
| job_postings.source_content_hash / _revision / _changed_at | DB columns | schema.prisma:62-64 | db.py:88-89 (insert), db.py:771 (refresh) | revision: db.py:491, 580 (copied onto the screening / JEV row); hash: pipeline.py:673, db.py:751-764 | sha256 / int / ISO | - |
| job_screenings | DB table | schema.prisma:75-95 | db.py:116-122, 499-518, 692 | db.py:414-422, 442-444, 530-533, 688; pipeline.py:848; migrate_evaluate_once.py:74, 102-104 | state complete / provider_error; backend deterministic or a SCREEN_BACKEND name | DNSM (screen / screening / requirements) |
| job_screenings.result_json | DB column | schema.prisma:79 | db.py:121, 484-485 | db.py:443-444, 531-532 | `{screen:{check:{pass,note}}, disqualified, disqualification_reason}` | - |
| job_screenings.profile_version | DB column | schema.prisma:89 | db.py:122, 517 | none | int or NULL | write-only in zone |
| job_jev_assessments | DB table | schema.prisma:100-119 | db.py:587-601 | db.py:445-446, 545, 550-554; migrate_evaluate_once.py:98, 112-116, 148 | state complete / provider_error; verdict keep / skip | DNSM (jev / triage / assessment) |
| job_jev_assessments.reasons_json | DB column | schema.prisma:105 | db.py:598 | none | preference_weak, required_yoe_3_plus, required_yoe_above_candidate (jev.py:134-143) | - |
| job_jev_assessments.error_category | DB column | schema.prisma:107 | db.py:599 | db.py:554 | provider_error, request_too_large, invalid_response, unknown_charge (jev.py:40-41) | - |
| job_triage_overrides | DB table | schema.prisma:124-133 | none in zone | none in zone | keep / skip | SNDM ("triage") |
| candidate_profile | DB table | schema.prisma:227-249 | db.py:289-308 | db.py:277-286; migrate_evaluate_once.py:96-98, 148-149 | see section 6 | SNDM ("profile") |
| candidate_profile.confirmed_at | DB column | schema.prisma:247 | migrate_profile.py:153 (via db.py:297) | db.py:286 | NULL or ISO | - |
| candidate_profile.actor | DB column | schema.prisma:245 | run.py:455 (config), migrate_profile.py:153 (migration) | migrate_profile.py:146 | config, migration, web, mcp | - |
| candidate_profile.max_age_days | DB column | schema.prisma:231 | seed profile.py:332 | profile.py:230 -> run.py:237, 266, 473 | int, 0 = off | - |
| worker_runs | DB table | schema.prisma:256-268 | db.py:861-866, 873, 878, 887 | run.py:933 (table existence) | status running / ok / failed; error_category abandoned / crashed | - |
| worker_runs.counts_json | DB column | schema.prisma:265 | db.py:873, 878 | none in zone | keys fetch, feed, expire, verdict, screen, triage | - |
| watched_companies.last_fetch_status | DB column | schema.prisma:163 | db.py:244-247 (callers pipeline.py:205, 214; run.py:231) | db.py:212-218 | ok, disabled, error categories | - |
| feed_unresolved | DB table | schema.prisma:193-206 | db.py:342-353, 362, 370-372 | none in zone | reason: empty_description, detail_fetch_failed, list_fetch_failed, embedded_greenhouse, classify reasons | SNDM (feed = watchlist) |
| app_settings | DB table | schema.prisma:213-217 | db.py:319-322; migrate_evaluate_once.py:163, 165-167 | migrate_evaluate_once.py:144 | keys categories, evaluate_once_migrated_at, (deleted) jev_current_policy_sha256 | - |
| candidate_preferences / jev_profile | legacy tables | not in schema.prisma | none | migrate_profile.py:65, 78-87 | - | LEGACY |
| run_fetch | function | pipeline.py:44 | - | run.py:235 | - | - |
| run_feed | function | pipeline.py:383 | - | run.py:248 | - | - |
| run_expire | function | pipeline.py:592 | - | run.py:274 | - | DNSM (expire = close) |
| run_screen | function | pipeline.py:827 | - | run.py:328 | - | - |
| run_jev | function | pipeline.py:742 | - | run.py:390, 407 | - | DNSM (jev = triage) |
| run_unscored_refresh | function | pipeline.py:648 | - | run.py:175 | - | LEGACY name |
| preview_gate | function | pipeline.py:809 | - | run.py:307 | - | - |
| _gate_discard | function | pipeline.py:219 | - | pipeline.py:160, 567 | - | - |
| _keep (stub gate) | function | pipeline.py:88 | - | pipeline.py:124 | drop, discard, hydrate | SNDM (keep) |
| EVALUATION_WINDOW_DAYS | constant | pipeline.py:733 | - | pipeline.py:739; run.py:286 | 7 | - |
| IN_WINDOW | SQL constant | db.py:402 | - | db.py:415, 421, 455, 546, 555 | - | - |
| _PENDING | SQL constant | db.py:404 | - | db.py:415, 421, 531 | - | - |
| SCREEN_EVALUATOR_VERSION | constant | pipeline.py:726 | - | pipeline.py:230, 900; migrate_evaluate_once.py:159 | screen-v1 | - |
| EXPIRE_BATCH | constant | pipeline.py:581 | - | pipeline.py:593 | 50 | - |
| _BREAKER_LIMIT | constant | pipeline.py:702 | - | pipeline.py:710 | 5 | - |
| ABSENT_LISTS_TO_CLOSE | constant | db.py:127 | - | db.py:157; pipeline.py:156 | 3 | - |
| DETERMINISTIC_BACKEND | constant | db.py:58 | - | db.py:121 | deterministic | - |
| TEASER_MEDIAN_CHARS | constant | db.py:200 | - | db.py:231; pipeline.py:291 | 1500 | duplicated in tools/backfill_descriptions.py:41 |
| LOW_CONTEXT_MAX_DESCRIPTION_LENGTH | constant | db.py:23 | - | none (tests only) | 200 | DEAD, LEGACY |
| _update / _UPDATABLE_COLUMNS | function / constant | db.py:790-803 | - | none (tests only) | - | DEAD |
| upsert_setting | function | db.py:315 | - | only .claude/skills/onboard-me/scripts/set_categories.py:65 | - | no worker caller |
| get_by_status | function | db.py:392 | - | run.py:293 | - | - |
| needs_evaluate_once_migration | function | db.py:433 | - | run.py:199, 936; migrate_evaluate_once.py:145 | bool | - |
| age_out | function | db.py:449 | - | run.py:283; migrate_evaluate_once.py:123 | - | - |
| _settle | function | db.py:427 | - | db.py:520, 522, 603 | - | - |
| profile_confirmed | function | db.py:283 | - | run.py:303 | bool | - |
| GATE_SKIPPED | constant | run.py:366 | - | run.py:306, 309 | "profile not confirmed" | SNDM (gate) |
| JEV_BACKENDS | constant | run.py:66 | - | run.py:153, 849 | openrouter-native, extract | - |
| SCREEN_BACKENDS / PROVIDERS | constant / registry | run.py:64; screen_providers.py:65-77 | - | run.py:40, 75-76, 84, 185, 761, 800, 805; doctor.py:129-130; screening/backends.py:106 | ollama, codex, claude-code, api, none | DNSM (backend = provider) |
| RETIRED | constant | screen_providers.py:24 | - | run.py:801-802 | openai-api, claude-api | LEGACY hint |
| Provider.paid | field | screen_providers.py:33 | - | doctor.py:129 only | true only for api | read by doctor only |
| QUOTA_FILE | constant | run.py:62 | usage.py:413-416 | (web, out of zone) | quota.json | - |
| _ENV_ARGPARSE_KEYS | constant | run.py:47-50 | - | run.py:726 | 8 names | - |
| --screen-only | CLI flag | run.py:739 | - | run.py:816 only | bool | DEAD, LEGACY |
| --refresh-unscored / --refresh-source / --refresh-limit | CLI flags | run.py:742-749 | - | run.py:157-169, 174, 819-827 | - | LEGACY name |
| --jev / jev_enabled | CLI flag / column | run.py:781; schema.prisma:263 | db.py:864-866 | run.py:153-155, 192, 308, 327, 350 | bool | - |
| triage (local) | variable | run.py:327 | - | run.py:333, 339 | bool | - |
| final_on_pass | parameter | db.py:466 | pipeline.py:901 | db.py:521 | bool | - |
| jev.decide | function | jev.py:137 | - | jev.py:209, 294 | (keep / skip, reasons) | - |
| YOE_SKIP | constant | jev.py:134 | - | jev.py:108, 141-142 | three_plus, above_candidate | `three_plus` is absent from the default pack (triage_packs/yoe-pack.json:8-13) |
| PREFERENCE_Q / YOE_Q | constants | jev.py:38-39 | - | jev.py:107-108, 209, 294 | preference, required_yoe_for_candidate | - |
| JevInputs.policy_sha / RULE_VERSION | method / constant | jev.py:69, 37 | - | migrate_profile.py:110 only | sha256 | LEGACY (migration only) |
| jev.load_inputs | function | jev.py:113 | - | tests only | - | DEAD |
| jev.read_files / jev_dir | function / config key | jev.py:94; config.py:146 | - | run.py:449; migrate_profile.py:121 | - | LEGACY, seed-only |
| EXTRACT_PROMPT_VERSION | constant | jev.py:222 | - | run.py:344 | jev-extract-v1 | - |
| MAX_REQUEST_BYTES | constant | jev.py:36 | - | jev.py:191, 285 | 32768 | - |
| CandidateProfile | dataclass | profile.py:82 | profile.py:229 | run.py, migrate_profile.py, mcp (out of zone) | - | SNDM (profile) |
| screen_candidate | method | profile.py:109 | - | run.py:202; profile.py:359; migrate_profile.py:129 | dict or None | DNSM (candidate / requirements / checklist) |
| triage_texts / triage_context | methods | profile.py:124, 133 | - | run.py:327, 417, 423; migrate_profile.py:132, 163 | dict or None | - |
| default_packs / DEFAULT_PACKS_DIR | function / constant | profile.py:143, 38 | - | profile.py:138, 325 | - | CLAIM profile.py:144 "unvalidated until #182 measures them" |
| seed_values | function | profile.py:273 | - | run.py:452; profile.py:350; migrate_profile.py:122 | - | - |
| config_drift | function | profile.py:348 | - | run.py:458 | list of key names | - |
| config.Candidate | dataclass | config.py:84 | config.py:339-346; profile.py:111 | profile.py:115; migrate_profile.py:97 | - | DNSM with `candidate` dict |
| VALID_WORK_AUTHORIZATION | constant | config.py:56-57 | - | config.py:332; profile.py:218 | citizen, permanent resident, authorized-no-sponsorship, needs visa sponsorship | - |
| VALID_SOURCES | constant | config.py:35-36 | - | config.py:263; feed/resolve.py:27 | 11 sources | - |
| RECIPE_SOURCES | constant | config.py:41 (tuple) and fetch/__init__.py:34 (frozenset) | - | db.py:16, 180; config.py:274; source_lifecycle.py:101-102 | custom, browser | duplicate definition |
| title_filter / title_include | config key / profile column | config.py:131; schema.prisma:229 | profile.py:331 | run.py:235, 264 | list | DNSM |
| deterministic_screen | function | screening/engine.py:53 | - | pipeline.py:97, 225, 819; engine.py:97, 136, 185 | - | - |
| screen_posting | function | screening/engine.py:106 | - | run.py:320; tools/screen_eval.py | - | - |
| screen_requires_provider | function | screening/engine.py:87 | - | pipeline.py:913 | bool | - |
| NO_SPONSOR_PHRASES | constant | screening/engine.py:16-21 | - | engine.py:592 | 12 phrases | - |
| DEGREE_RANK / _degree_rank | constant / function | screening/engine.py:13, 629 | - | engine.py:408, 417-419; profile.py:33, 36, 72; migrate_profile.py:31, 105 | 0-5 | private name imported across modules |
| ScoreError / ModelResponseError | exception class / alias | screening/errors.py:15, 26 | - | screening/backends.py:28; screening/engine.py:7; screening/__init__.py:4 | - | DNSM, LEGACY name |
| SCORE_C_DEGREE / _AUTHORIZATION / _CLEARANCE | constants | screening/prompts.py:22-24 | - | prompts.py:73-79 | prompt text | LEGACY name |
| PROVIDER_ERROR_CATEGORIES | constant | screening/errors.py:9-12 | - | db.py:482; errors.py:21 | provider_error, timeout, executable_missing, screen_error, provider_auth, provider_unreachable, quota_exhausted | - |
| jev.ERROR_CATEGORIES | constant | jev.py:40-41 | - | jev.py:48 | provider_error, request_too_large, invalid_response, unknown_charge | separate vocabulary from the screen's |
| SOURCE_ERROR_CATEGORIES | constant | source_lifecycle.py:8-13 | - | db.py:709; mcp (out of zone) | 16 names | - |
| location_verdict | function | screening/location.py:477 | - | location.py:610; tests | dict keep, note, resolved, ask_llm, codes | `resolved`, `ask_llm`, `codes` DEAD in production |
| resolve_location | function | screening/location.py:607 | - | screening/engine.py:78 | (keep, note) | - |
| _token_country | function | screening/location.py:343 | - | tests only | - | DEAD |
| _job_block(include_location) | parameter | screening/prompts.py:38 | - | default only | - | DEAD, LEGACY |
| has_fit_assessment / has_embedded_screen | functions | source_lifecycle.py:32, 48 | - | db.py:650, 672, 677-678; mcp (out of zone) | bool | LEGACY |
| assessment_input_hash | function | source_lifecycle.py:22 | - | db.py:88-89, 716, 751-752; pipeline.py:673, 676 | sha256 or None | SNDM (assessment) |
| assessment_freshness | function | source_lifecycle.py:59 | - | mcp only (out of zone) | not_assessed, unknown, current, stale | no zone caller |
| verify_board | function | source_lifecycle.py:94 | - | mcp/server.py:602; skills scripts | reason string or None | no zone caller |
| capture_usage | function | usage.py:381 | - | run.py:53-55, 337 | bool | - |
| POSTING_FIELDS | constant | util.py:14-23 | - | tests only | 8 names | no production reader |
| migrate_evaluate_once.MARKER | constant | migrate_evaluate_once.py:45 | migrate_evaluate_once.py:165-167 | migrate_evaluate_once.py:144 | evaluate_once_migrated_at | - |
| backup() | function | migrate_evaluate_once.py:56; migrate_profile.py:48 | - | each module's own CLI | - | two separate implementations |
| _now() | function | run.py:128; migrate_evaluate_once.py:48; migrate_profile.py:36 | - | - | run.py always writes `.000Z`; the migrations write real milliseconds | SNDM (format) |
| _DEFAULT_OLLAMA / DEFAULT_OLLAMA_HOST | constants | doctor.py:33; screen_providers.py:20 | - | doctor.py:155; screen_providers.py:43 | http://localhost:11434 | DNSM, duplicate |
| _env_file / load_env | functions | doctor.py:36; run.py:108 | - | doctor.py:176; run.py:724 | - | DNSM, deliberate copy (CLAIM doctor.py:37-38) |
