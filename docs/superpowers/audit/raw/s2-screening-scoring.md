# Stage 2 audit: screening, scoring, evaluation - claims checked against code

Zone: `docs/SPEC.md` lines 800-1337, `docs/SCORING.md` (whole), `docs/EVALUATION.md` (whole).
Base: worktree at fa6db1d. Read-only. No eval run, no test run, no network, no database,
no gitignored corpus opened.

Legend:

- `S:` = docs/SPEC.md, `C:` = docs/SCORING.md, `E:` = docs/EVALUATION.md.
- Code paths with no prefix are relative to `apps/worker/ats_worker/`
  (`screening/engine.py:253` = `apps/worker/ats_worker/screening/engine.py:253`).
  `tests/...` and `tools/...` are relative to `apps/worker/`. Web and repo-root paths are
  written in full.
- Status: MATCH, DIFFERS, GONE, UNDECIDABLE, UNDECIDABLE-MEASUREMENT, HISTORICAL.
  A DIFFERS row whose Note starts with "Partial" is right in part.
- N/X column: the "Not doing" line a paragraph touches
  (docs/superpowers/specs/2026-11-20-elimination-filter-positioning.md:148-192).
- "Direction" = that positioning document.

Method limits are listed at the end ("Not finished / limits").

---

## 1. docs/SPEC.md 800-1337

### 1.1 Package, seam and backends (S:800-867)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| A1 | S:800-802 | screening/ owns the requirement engine, schema and rendering, location resolver and transports | MATCH | screening/__init__.py:4-23 | | |
| A2 | S:802 | There is no fit scorer | MATCH | run.py:28-34 imports none; no score module in the package | | Fit-era names remain on live code (section 8, last lead) |
| A3 | S:802-804 | Quota telemetry is ats_worker.usage; seniority is the JEV question required_yoe_for_candidate | MATCH | usage.py:381; jev.py:39 | | |
| A4 | S:806-808 | The backend is one seam, extract(prompt, schema) -> dict, passed as screen_posting's extract kwarg | MATCH | screening/engine.py:106-107, 153 | | |
| A5 | S:808-810 | run.make_screener(backend, *, env, http, model, screen_model, screen_effort, num_ctx=8192) | MATCH | run.py:79-80 | | |
| A6 | S:811 | SCREEN_BACKEND / --screen-backend takes one of five values | MATCH | screen_providers.py:65-77; run.py:761-763 | | S:436 says six (stage 1 Q11a.1); the code has five |
| A7 | S:811-816 | Registry screen_providers.py is stdlib-only and listed by doctor; a row holds name, factory, default model, metered, needs, quota, effort | MATCH | screen_providers.py:27-37; doctor.py:23, 126-130 | | The row also has model_required (:37) |
| A8 | S:816-817 | openai-api and claude-api are retired; either fails startup naming api | MATCH | screen_providers.py:24; run.py:800-804 | | |
| A9 | S:818-819 | ollama uses the native /api/chat endpoint via screening.make_ollama_extract | DIFFERS | screening/engine.py:250-253 posts to /api/generate; tests/test_run.py:371 pins /api/generate | | screen_providers.py:8 docstring carries the same stale /api/chat |
| A10 | S:819-821 | think false; num_ctx from OLLAMA_NUM_CTX; model from --model / OLLAMA_MODEL only; else qwen3.5:4b | MATCH | screening/engine.py:261; run.py:313, 69-76; screen_providers.py:66 | | |
| A11 | S:821-826 | api backend: OpenAI-compatible chat/completions; default base URL; key optional; SCREEN_MODEL required and checked before any fetch | MATCH | screening/backends.py:55-101; screen_providers.py:21, 58-62, 72; run.py:805-807 | | |
| A12 | S:826-829 | Strict json_schema first; a 400 is retried once without it; non-strict sticks only on success; think blocks and fences stripped | MATCH | screening/backends.py:43-52, 73-99 | | |
| A13 | S:830-834 | codex: default gpt-5.6-luna, tool-less, schema as a file, effort forwarded as model_reasoning_effort | MATCH | screening/backends.py:144-152; screen_providers.py:46-50, 68 | | |
| A14 | S:834-839 | claude-code: no default model; schema passed inline through --json-schema | MATCH | screening/backends.py:180-184; screen_providers.py:70 | | |
| A15 | S:840-841 | none: make_screener returns None and screen_posting runs only the location and intern gates | DIFFERS | screen_providers.py:75; screening/engine.py:68-76 (contract-title gate), 202-207 (authorization floor) | | Partial: two more code checks run |
| A16 | S:842-844 | With none, the authorization check falls back to the NO_SPONSOR_PHRASES substring list | MATCH | screening/engine.py:202-207, 591-594 | | |
| A17 | S:844 | Floor recall is about 2 of 11 | UNDECIDABLE-MEASUREMENT | - | | "see below" has no target in SPEC (stage 1 Q11a.26) |
| A18 | S:846-849 | Code-side gates run before the model call and short-circuit it | MATCH | screening/engine.py:136-140 | | |
| A19 | S:847-848 | deterministic_screen is intern title plus location string | DIFFERS | screening/engine.py:59-85: three gates, including exclude_contract | | Partial |
| A20 | S:849-850 | 37% of the live new queue on 2026-07-31 | UNDECIDABLE-MEASUREMENT | - | | |
| A21 | S:853-856 | A gate-killed row carries no provider_error; a model reason no longer joins a deterministic one | MATCH | screening/engine.py:139-140; tests/test_screen.py:1056-1068 | | |
| A22 | S:856-859 | The web's "Discarded-bucket cause facet" reads DISQUALIFY_CAUSE_PATTERNS in apps/web/src/lib/job-actions.ts | GONE | No hit for CAUSE_PATTERNS or '%degree:%' anywhere under apps/web/src; apps/web/src/lib/job-actions.ts:82-86 reads result_json for the outcome only | | The stated reason for caring about reason-string shape no longer exists |
| A23 | S:861 | --screen-model / SCREEN_MODEL overrides whichever backend's default model | DIFFERS | run.py:69-76: ignored for ollama | | Contradicts S:820-821 |
| A24 | S:862-864 | Auto-detection never selects a paid backend; the default is always ollama | MATCH | run.py:60; screen_providers.py:12-13 | | |
| A25 | S:864-866 | make doctor reports what is available; onboard-me Step 0 chooses from it | MATCH | Makefile:34-35; doctor.py:126-144; .claude/skills/onboard-me/SKILL.md:61 | | |
| A26 | S:866-867 | SCREEN_API_KEY is read from the in-process env dict only | MATCH | run.py:42-50; screen_providers.py:62 | | |

### 1.2 Screen lifecycle (S:869-882)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| B1 | S:869-871 | run_screen applies screen_posting and the deterministic rules to pending in-window new postings | MATCH | pipeline.py:845-846; db.py:402-424 | | Not reached while the profile is unconfirmed (run.py:303-311); the paragraph does not say so |
| B2 | S:871-873 | One result per posting in job_screenings with profile_version; pipeline_status, score_detail and application links untouched | MATCH | db.py:498-518 | | |
| B3 | S:873-874 | A completed result is final and never re-run | MATCH | db.py:412-423 (only rows with no result or a provider_error are selected) | | S:797-798 ("until an explicit one-shot re-screen") is the wrong side of stage 1 Q11a.8 |
| B4 | S:874-876 | Provider errors retry oldest-attempt-first after fresh rows; cap default 40; --screen-unlimited removes it | MATCH | db.py:418-424; run.py:775-780, 828-834; pipeline.py:920 | | |
| B5 | S:876-878 | Breaker active in either mode; no per-row retry budget, no input-hash invalidation | MATCH | pipeline.py:854, 920 | | |
| B6 | S:878-879 | Deterministic-only outcomes spend no provider capacity and run after the cap | MATCH | pipeline.py:919-927; screening/engine.py:87-104 | | |
| B7 | S:879-880 | A provider error stores a closed category and fixed summary, never raw exception text | MATCH | db.py:481-487; screening/engine.py:174-178 | | C:594 shows the opposite (row S3-27) |
| B8 | S:880-882 | A per-result transaction re-checks new and pending; a provider call can repeat on a later pass | MATCH | db.py:489-497 | | |

### 1.3 Evaluation lifecycle and the evaluate-once migration (S:884-918)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| C1 | S:884-887 | Evaluated once: fetch -> requirements -> triage (when configured) -> stored verdict, five values, plus verdict_at | MATCH | apps/web/prisma/schema.prisma:44-45; db.py:427-430 | N8 | "when configured" |
| C2 | S:887-889 | Both stages take only pending postings inside one shared window: posted_at, else created_at, within EVALUATION_WINDOW_DAYS (7) | MATCH | db.py:402-404, 530-557; pipeline.py:733-739 | N13 | A second age rule beside max_age_days |
| C3 | S:889-890 | Inside the window deferred work (cap, breaker, retryable error) keeps its place | MATCH | db.py:412-424, 543-557 | | |
| C4 | S:890-892 | Each pass first ages every pending posting outside the window to final not_evaluated; counted in the pass record and on Activity | MATCH | run.py:283-287; db.py:449-459; apps/web/src/lib/pass-record.ts:118 | N13, N11 | Also runs on --fetch-only and unconfirmed passes (run.py:283 precedes :292 and :303). No reason row is written |
| C5 | S:892-894 | The finishing stage writes the verdict in the same transaction; a requirements disqualification (fetch gate or screen) is discarded | MATCH | db.py:93-99, 519-520 | | |
| C6 | S:894 | A completed triage keep/skip is the verdict | MATCH | db.py:602-603 | | |
| C7 | S:894-897 | A passing screen while triage is not configured (no --jev, or no target role and no custom context) is keep; invalid custom packs wait | MATCH | run.py:327; pipeline.py:901; db.py:521-522 | N8 | The direction lists this as a gap (positioning spec:95) |
| C8 | S:897-899 | Passed under triage and left untriaged stays pending and ages out to not_evaluated; nothing settles it keep | MATCH | pipeline.py:901; db.py:412-424, 449-459 | N13 | Lead 26. The direction says such a posting is kept (positioning spec:84-85) |
| C9 | S:899-902 | Nothing re-queues; evaluator_version, backend, model and profile_version are recorded, never compared | MATCH | db.py:412-424, 536-557 | | E:16 says the opposite (row E7) |
| C10 | S:902-907 | migrate_evaluate_once backs up with the SQLite backup API and moves each legacy discard into the requirements shape | MATCH | migrate_evaluate_once.py:56-65, 68-89, 157-162 | | Still a runnable CLI (:178-193) |
| C11 | S:907-913 | Backfills verdicts from the status rules, deletes jev_current_policy_sha256, one transaction with the marker | MATCH | migrate_evaluate_once.py:101-125, 163-170 | | |
| C12 | S:914-918 | Refuses before the push, without a profile row, or on a non-legacy discarded row; a rerun reports already migrated | MATCH | migrate_evaluate_once.py:134-152; db.py:433-446 | | The refusal test is live on every pass and daemon start (run.py:199-200, 936-937) |

### 1.4 Candidate profile and the profile migration (S:920-952)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| D1 | S:920-921 | One candidate_profile row is the only candidate input; run._profile_for_pass reads it once per pass | MATCH | run.py:201, 438-462; profile.py:238-240 | | C:112 says config.yaml (row S2-2) |
| D2 | S:921-925 | Fetch scope: title_include substring, title_exclude whole word, max_age_days (0 off; unparseable date kept) | MATCH | fetch/__init__.py:149-166; run.py:235-237 | N13 | The scope age, separate from the 7-day window |
| D3 | S:925-928 | Screen reads screen_candidate(): requirements plus the derived highest degree; None when nothing is set (no gate, no screen call) | MATCH | profile.py:54-58, 109-122 | | With None each pending posting still gets an empty complete job_screenings row and, without triage, verdict keep (pipeline.py:889-892, 925-927; db.py:521-522) |
| D4 | S:928-934 | Triage reads triage_texts(): rendered JSON profile_text, three-line yoe_context, or the custom context verbatim; default packs unless custom_packs | MATCH | profile.py:124-168 | | |
| D5 | S:934-935 | Triage is skipped with a log line without a target role or a custom context | MATCH | run.py:350-353, 423-428 | N8 | |
| D6 | S:935-937 | DEGREES is the screen's own DEGREE_RANK; web derives the same; both run candidate-profile-cases.json | MATCH | profile.py:36; screening/engine.py:13-14; tests/test_profile.py:13; apps/web/src/lib/__tests__/candidate-profile.test.ts:8 | | |
| D7 | S:937-939 | A malformed or off-vocabulary stored row raises profile.ProfileError and fails the pass | MATCH | profile.py:48, 197-235 | | |
| D8 | S:939-943 | seed_values builds the row from config.yaml (actor config) or, in migrate_profile, from the legacy tables (actor migration, confirmed_at set) | MATCH | run.py:447-457; profile.py:273-345; migrate_profile.py:120-122, 153-154 | | |
| D9 | S:944-947 | Degree becomes one education row at the same rank; context rendered only when bytes reproduce; default-equal packs dropped | MATCH | profile.py:298-329 | | |
| D10 | S:947-952 | Migration refuses unless screen and policy hash are unchanged; replaces only an untouched seed; backup deletes a wrong copy; needs --config | MATCH | migrate_profile.py:48-70, 78-80, 129-151, 181 | | Still a runnable CLI (:171-195). Its two source tables are not in apps/web/prisma/schema.prisma, so it only works against a pre-#224 backup |

### 1.5 JEV keep/skip filter and its backends (S:954-999)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| E1 | S:954 | The JEV keep/skip filter is opt-in through --jev | MATCH | run.py:142, 781-784 | N8 | |
| E2 | S:954-955 | User-facing this is triage; JEV is its one provider | DIFFERS | run.py:66; jev.py:278-296 (extract sends the packs to the screen provider) | | Partial. Confirms stage 1 Q11a.17 |
| E3 | S:955-958 | Each pending, screened, not-disqualified in-window new posting gets two native OpenRouter calls to typesafe/jev-1.13 | MATCH | db.py:530-557; jev.py:33-34, 189-208 | | |
| E4 | S:958-963 | skip when preference is weak or the experience answer is three_plus / above_candidate; everything else, unknown included, is keep | MATCH | jev.py:134-143 | | |
| E5 | S:963-966 | One row per posting in job_jev_assessments with profile_version; a completed keep/skip is final; pipeline_status untouched | MATCH | db.py:586-603 | | |
| E6 | S:966-969 | An operator override is read-side only; JEV never reads or writes it | MATCH | Only reference in the worker package is mcp/read_repository.py:255 | | |
| E7 | S:969-970 | A completed verdict is never re-queued; provider errors retry oldest-first after fresh work, inside the window only | MATCH | db.py:543-557 | | |
| E8 | S:970-973 | Sequential, no in-pass retries; --jev-limit default 300; --jev-max-usd default 0.10, checked before each posting | MATCH | pipeline.py:759-769; run.py:142-143, 856-860 | | |
| E9 | S:973-976 | An unknown charge stops the pass | MATCH | jev.py:166-183; pipeline.py:783-786 | | |
| E10 | S:976 | A dead backend trips the shared breaker | MATCH | pipeline.py:705-723, 758 | | The class is shared; each stage builds its own instance (pipeline.py:758, 854). request_too_large does not count (pipeline.py:778-779) |
| E11 | S:976-977 | A request over 32,768 bytes is never sent, stored as request_too_large, never retried (it ages out) | MATCH | jev.py:36, 191-192, 285-286; pipeline.py:778-782; db.py:552-554, 449-459 | N13 | Lead 27 |
| E12 | S:977-978 | No policy hash is stored or compared | MATCH | jev.py:69-71; only caller of policy_sha is migrate_profile.py:109-110 | | |
| E13 | S:978-980 | Without OPENROUTER_API_KEY or model metadata the stage is skipped with a log line; fetch and screen already ran | MATCH | run.py:377-389 | N13 | The screen ran with triage=True (run.py:327-333), so every passing posting is left pending and later ages out |
| E14 | S:980-982 | The four inputs come from the candidate profile; --jev needs no other setup | DIFFERS | run.py:303-311 (confirmed profile), 377-380 (API key), 385-389 (metadata endpoint) | | Partial: true for the input files only |
| E15 | S:982-985 | Measured basis: 57-69% skipped, 0 of 7 applications skipped, 50 of 52 agreement | UNDECIDABLE-MEASUREMENT | - | | |
| E16 | S:985-986 | Ranking within keep was measured and rejected | HISTORICAL | No ordering by a model field: db.py:416, 547 order by updated_at and id | | Negative result |
| E17 | S:988-991 | --jev-backend / JEV_BACKEND: openrouter-native (default) or extract, one call per pack through the screen seam | MATCH | run.py:66, 785; jev.py:278-296 | | |
| E18 | S:992-993 | JD truncated to num_ctx * 2 characters with the screen's marker; questions after the data | MATCH | run.py:343; jev.py:242-250 | | |
| E19 | S:993-994 | Ollama ignores the schema, so the enum is enforced by post-validation only | MATCH | screening/engine.py:231-246; jev.py:265-275 | | |
| E20 | S:994-996 | The recorded model names prompt version, screen backend, model, effort and truncation width | MATCH | run.py:344-345 | | |
| E21 | S:996-998 | extract: --jev-limit is the only cap (default 40); --jev-max-usd refused; no key; refused with --screen-backend none | MATCH | run.py:155-156, 851-858 | | |
| E22 | S:998-999 | The extract backend is unvalidated | UNDECIDABLE-MEASUREMENT | - | | |

### 1.6 Pack format, import boundary, timestamps (S:1001-1023)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| F1 | S:1001-1003 | Defaults are triage_packs/preference-pack.json and yoe-pack.json; custom_packs holds the same two texts | MATCH | profile.py:38, 138-146, 221-224 | | "the operator's measured packs" is live data, not checked |
| F2 | S:1003-1006 | Pack = version + questions; criteria object for choice, ordered label list for score, none for noul; ranking/native.py validates | MATCH | ranking/native.py:128-173 | N2 | Lead 3 |
| F3 | S:1006-1009 | Required questions and keys; jev._pack refuses a pack without them; invalid custom packs skip triage with a repair hint | MATCH | jev.py:78-86, 104-110; run.py:429-435 | | |
| F4 | S:1009-1010 | The default experience pack uses above_candidate | MATCH | triage_packs/yoe-pack.json (criteria key above_candidate) | | |
| F5 | S:1010 | The default packs are unmeasured (#182) | UNDECIDABLE-MEASUREMENT | - | | profile.py:144 says the same |
| F6 | S:1011 | Other questions are answered and stored but do not change the verdict | MATCH | jev.py:208-211; db.py:598 | N2 | A score or noul answer is a number stored in result_json |
| F7 | S:1011-1013 | The legacy jev_dir layout (jev.read_files) is read only to seed | MATCH | jev.py:94-101; run.py:449; migrate_profile.py:121 | | |
| F8 | S:1015 | No fit module exists to import, and no resume is loaded | MATCH | Package listing has no score or fit_profile module | | |
| F9 | S:1016-1018 | Provider-free review-batch, rehearsal, profile and replay imports are guarded in fresh processes | MATCH | tests/test_preselection_import_boundary.py:11-66; tests/test_preselection_rehearsal.py:329-341; tests/test_screening_boundary.py:11-21 | | Lead 5: three of the six forbidden names no longer exist; the guard runs preselection -> runtime only |
| F10 | S:1020-1023 | Each standalone result's timestamp is sampled after the provider call, on the DB thread, through run.py's clock | MATCH | pipeline.py:896; run.py:332 | | For triage the clock is sampled before the call (pipeline.py:770-772) |

### 1.7 Extraction and the authorization check (S:1025-1169)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| G1 | S:1025-1027 | The call fires only with a non-empty candidate; no resume; degree, authorization and clearance extracted as job facts | MATCH | screening/engine.py:147-153; screening/prompts.py:63-84 | | |
| G2 | S:1028-1034 | Code decides pass/fail on every backend; degree by the lowest listed level; clearance by the candidate's constraint | MATCH | screening/engine.py:333-390 | | |
| G3 | S:1034-1039 | Retrieve-then-classify: code pulls sponsor sentences, model labels each, any offers keeps, else any refuses discards, else keep | MATCH | screening/engine.py:471-490, 562-570 | | Consistent with the direction's work-authorization rule (posting text only, silence keeps) |
| G4 | S:1041-1046 | The model labels text the code handed it and never supplies text | MATCH | screening/prompts.py:74-77; screening/engine.py:553-554 | | |
| G5 | S:1048-1056 | Why the reverse split failed; 8-of-16 recall; false disqualifications 2 -> 0 over 21 rows | HISTORICAL | - | | |
| G6 | S:1058-1064 | One snippet per sponsor sentence, +/-1 neighbour, not merged | MATCH | screening/engine.py:488-490 | | |
| G7 | S:1066-1072 | Two regex vetoes survive, keep-direction only (_not_really_a_refusal) | MATCH | screening/engine.py:448-461, 492-498, 568 | | |
| G8 | S:1074-1086 | A label count mismatch drops the check without reaching the floor; an empty array against snippets is a bad count; answered is a type test | MATCH | screening/engine.py:561-581 | | |
| G9 | S:1087-1095 | A blind response is flagged provider_error: row left new, floor skipped, breaker counts a failure | MATCH | screening/engine.py:170-178, 202-204; pipeline.py:864-870 | | |
| G10 | S:1096-1102 | Two response shapes accepted; one function supplies the blind check and the reader | MATCH | screening/engine.py:308-331, 351 | | |
| G11 | S:1103-1105 | sponsorship_labels null, an empty array, a missing key and an empty screen dict all still reach the floor | DIFFERS | screening/engine.py:571-581; tests/test_screen.py:904 | | Partial: an empty array with snippets retrieved keeps without the floor. Contradicts S:1080-1083 |
| G12 | S:1106-1107 | Four tests pin the floor | UNDECIDABLE | Floor tests exist at tests/test_screen.py:223, 291, 918, 942 | | The count was not enumerated |
| G13 | S:1108-1113 | The floor is skipped on a provider_error, authorization left absent; the row is stored retryable | MATCH | screening/engine.py:202-204; pipeline.py:864-867 | | |
| G14 | S:1113-1122 | Closed error categories; CLI markers matched on the last five stderr lines | MATCH | screening/errors.py:9-12, 33-48, 65-88 | | |
| G15 | S:1124-1131 | Retrieval vocabulary is sponsor alone; 7 of the 13 must-flag sentences are missed; a test pins the count | MATCH | screening/engine.py:447; tests/test_screen.py:1037-1049 | | |
| G16 | S:1131-1134 | 72 of 156 authorization discards had no sponsor token | UNDECIDABLE-MEASUREMENT | - | | |
| G17 | S:1136-1137 | NO_SPONSOR_PHRASES is the floor for silence only: SCREEN_BACKEND=none or a provider error | DIFFERS | screening/engine.py:202-204: the floor does not run on a provider error | | Contradicts S:1108. It also runs on a live response with null or missing labels (engine.py:591-594) |
| G18 | S:1137-1138 | The floor can only add a disqualification, never veto a model pass | MATCH | screening/engine.py:562-570, 591-594 | | |
| G19 | S:1138-1140, 1168-1169 | authorization always records a verdict when configured; the key must never be absent | DIFFERS | screening/engine.py:139-140 (a gate-killed row returns first), 202-204 (absent on a provider error) | | Partial. Contradicts S:1108-1109 |
| G20 | S:1142-1146 | A round of speculative terms was reverted | HISTORICAL | None of those terms is in screening/engine.py:16-21, 447 | | |
| G21 | S:1148-1154 | work_authorization is a closed vocabulary checked at config load, by the web API and on the stored row | MATCH | config.py:56-57, 331-338; profile.py:217-220; apps/web/src/lib/candidate-profile.ts (vocabulary constant) | | No OPT / H-1B split (X3 holds) |
| G22 | S:1152-1153 | _needs_sponsorship reads the value by substring | MATCH | screening/engine.py:668-675 | | |
| G23 | S:1155-1167 | degree and clearance materialize their key only on a recognized value | MATCH | screening/engine.py:375-384, 422-440 | | |

### 1.8 Degree and clearance (S:1171-1211)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| H1 | S:1171-1174 | Model returns degree_levels and degree_required; code takes min(rank) against highest_degree | MATCH | screening/engine.py:405-420 | | |
| H2 | S:1175-1188 | Old single-value shape failed 9 of 38; residual 2-3 rows; count not reproducible | HISTORICAL | - | | S:1181 "4 and 5" against C:703 "4, then to 7" (stage 1 Q11c.7); code cannot settle it |
| H3 | S:1189-1190 | The screen calls Ollama at temperature 0, seed 0 | MATCH | screening/engine.py:225-239 | | |
| H4 | S:1193-1194 | The fix for the remainder is routing a degree fail to the strong model (see PROGRESS) | UNDECIDABLE | No such route: screening/engine.py:375-377 | | A proposal, not behavior |
| H5 | S:1195 | _check_degree also reads the older required_degree shape | MATCH | screening/engine.py:413-417 | | |
| H6 | S:1197-1200 | requires_clearance true is honoured only when CLEARANCE_TOKENS matches the description or the title | MATCH | screening/engine.py:23-24, 383-384, 609 | | |
| H7 | S:1201-1204 | 20 of 24 live clearance discards were wrong | UNDECIDABLE-MEASUREMENT | - | | |
| H8 | S:1205-1211 | Token list excludes bare sci and poly; the floor is keep-direction only; degree is not guarded this way | MATCH | screening/engine.py:23-24, 596-611 | | The "38 of 38" figure is a measurement |

### 1.9 Location gate and title gates (S:1213-1294)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| I1 | S:1213-1215 | location_verdict, with resolve_location as its two-value shim, matches the board's location string; no LLM | MATCH | screening/location.py:477, 607-611; screening/engine.py:77-78 | | |
| I2 | S:1219-1224 | Tier A: a named country (aliases included) or a US state decides alone; phrase scan skips US state names | MATCH | screening/location.py:58-66, 291-295, 358-390 | | Example strings were read, not executed |
| I3 | S:1225-1233 | Tier B: foreign subdivision or gazetteer city on a folded key; tokens vote; discards only when corroborated | MATCH | screening/location.py:40-48, 157-203, 310-340, 560-570, 595-599 | | Example outcomes depend on pycountry / geonamescache data, not executed |
| I4 | S:1234-1236 | Neither tier: no verdict is recorded at all (resolved False), the gate stays silent, and ask_llm is set | DIFFERS | screening/engine.py:77-79 calls the two-value shim and stores location {pass: true, note: ""}; no caller reads resolved or ask_llm (only screening/location.py and the package export name them) | | An unresolved location is stored as a pass |
| I5 | S:1238-1247 | Remote hint runs after Tier A; remote is not a place; any allowed evidence keeps; region stoplist; US-inclusive regions keep | MATCH | screening/location.py:75-93, 536, 576-589 | | |
| I6 | S:1248-1260 | Three extra passes: alternate names (short ones need a million-person city), split on - . /, trailing facility noun | MATCH | screening/location.py:209-261, 396-437 | | |
| I7 | S:1262-1267 | 416 rows moved keep -> discard, 0 the other way; residual 6 strings / 14 rows; 1.0% unresolved | UNDECIDABLE-MEASUREMENT | Fixture exists: tests/fixtures/location_corpus.jsonl; tests/test_location.py:26 | | |
| I8 | S:1267-1277 | Only listed places count; _allowed_entry_codes classifies entries as posting tokens; a region keeps when it contains a listed country | MATCH | screening/location.py:440-465, 523-525, 541-544 | | |
| I9 | S:1277-1280 | A locations-only candidate makes no screen call; the prompt has no location clause; prompts/screen.txt is shared by every backend | MATCH | screening/prompts.py:19, 65-84 | | The JOB block still prints a Location line (screening/prompts.py:46-48) |
| I10 | S:1280-1283 | exclude_internships: whole-word match on the title, no LLM, runs with no other clause configured | MATCH | screening/engine.py:26, 59-67 | | |
| I11 | S:1283-1291 | exclude_contract: bracket, trailing, after-comma and leading shapes; contractor / seasonal / freelance trailing keeps; key employment_type | MATCH | screening/engine.py:34-51, 68-76, 613-619 | | |
| I12 | S:1291-1294 | A provider failure errs toward keep, stamps provider_error, is stored retryable, and a run of them breaks the pass | MATCH | screening/engine.py:174-178, 218-222; pipeline.py:864-870 | | |

### 1.10 Quota telemetry (S:1296-1337)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| J1 | S:1296-1297 | capture_usage makes one HTTP GET against the subscription backend's usage endpoint | DIFFERS | usage.py:68-69, 117-127: up to 4 attempts with 2 / 8 / 20 s sleeps | | Partial: one GET when the first answers |
| J2 | S:1297-1299 | Writes quota.json in the shared db dir; shape backend, plan_type, as_of, limits[key, used_percent, window_minutes, resets_at] | MATCH | usage.py:205, 412; run.py:62, 337-338 | | |
| J3 | S:1300-1303 | Never raises; a failed fetch keeps the previous snapshot; web reads mtime as as_of; atomic write keyed by pid + thread | MATCH | usage.py:398-424; apps/web/src/app/api/quota/route.ts:27-30 | | |
| J4 | S:1303-1310 | Every route to a False return prints its cause; the claude fetcher carries the same prints | MATCH | usage.py:162, 170, 183, 268, 274, 291, 353, 363, 367, 401, 423 | | |
| J5 | S:1310-1311 | "even though codex is the default" | DIFFERS | run.py:60: the default backend is ollama, which has no fetcher (usage.py:378) | | Stale; contradicts S:818 |
| J6 | S:1311-1314 | http.client.HTTPException is named in the catch tuple | MATCH | usage.py:178 | | |
| J7 | S:1316-1317 | The write stamps an offset-aware as_of into the snapshot | MATCH | usage.py:412 | | |
| J8 | S:1317-1319 | A pass on a quota=True row calls it at the end of the pass | DIFFERS | run.py:336-338: after the screen and before triage; never on --fetch-only or unconfirmed passes (run.py:292-311) | | Partial |
| J9 | S:1319-1321 | A logged-out backend publishes auth_required plus a ready-to-paste login_command | DIFFERS | usage.py:219-232, 254-258 (codex only); a logged-out claude returns None and publishes nothing (usage.py:351-354) | | Partial |
| J10 | S:1322-1329 | codex endpoint, headers, window fields, honest User-Agent | MATCH | usage.py:71, 78, 250-293 | | "primary is the weekly window" is an observation |
| J11 | S:1330-1337 | claude endpoint, beta header, limits[] with fallback buckets, ISO resets parsed; api writes no snapshot | MATCH | usage.py:72, 84-90, 299-370, 378 | | |

---

## 2. docs/SCORING.md

### 2.1 Header and section 1 (C:1-91)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| S1-1 | C:3 | The screen lives in apps/worker/ats_worker/screening/ | MATCH | screening/__init__.py:1-23 | | |
| S1-2 | C:9-10 | A worker pass is fetch -> screen, plus the optional paid JEV keep/skip filter | DIFFERS | run.py:145, 235-353: fetch, feed, expire, age-out, confirmation gate, screen, triage | N8 | "optional"; the extract backend is also not paid |
| S1-3 | C:10-11 | The old fit scorer and Telegram notify are removed from the code | MATCH | No telegram or notify match in ats_worker/*.py; no score module | | |
| S1-4 | C:14-16 | Scope excludes JEV | UNDECIDABLE | - | | A scope statement. CLAUDE.md sends agents here before touching JEV |
| S1-5 | C:57-65 | Every uncertainty resolves toward keep: model failure, unrecognized shape, missing field, keep-only vetoes, blind check records no verdict | MATCH | screening/engine.py:174-178, 375-384, 492-498, 571-581 | | The location gate breaks the last rule (row I4) |
| S1-6 | C:67-69 | A deterministic check (location, internship title, closed refusal phrases) may discard alone | MATCH | screening/engine.py:59-85, 591-593 | | Also the contract-title gate |
| S1-7 | C:73-89 | The model extracts a fact, code decides; table of who answers what | MATCH | screening/engine.py:333-390; screening/location.py:477 | | |

### 2.2 Section 2, data contracts (C:96-153)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| S2-1 | C:100-108 | Posting input dict; id is "also the batch realignment tag" | DIFFERS | screening/engine.py:142-146 reads title, company, location, description; no batching exists and screen_posting never reads id | | Partial |
| S2-2 | C:112 | Hard requirements are operator-configured, read from config.yaml | DIFFERS | run.py:201-202; profile.py:109-122; config.yaml only seeds the row (run.py:447-457) | | Lead 41 |
| S2-3 | C:112-113 | Every field is optional; an unset field means the check is not run | MATCH | screening/engine.py:375-384; screening/prompts.py:72-79 | | |
| S2-4 | C:117 | highest_degree is free text, rank-matched | DIFFERS | profile.py:54-58 (derived from education rows), 205-207 (a degree outside DEGREES raises) | | Lead 41 |
| S2-5 | C:118-125 | work_authorization vocabulary; clearance "" / "none"; locations; exclude_internships; exclude_contract | MATCH | config.py:56-57, 93-102; screening/engine.py:381, 607 | | |
| S2-6 | C:130 | The screen never changes a posting's lifecycle state | DIFFERS | db.py:519-522: a completed screen writes job_postings.verdict (discarded, or keep without triage) | | It leaves pipeline_status alone; SCORING never mentions the verdict column |
| S2-7 | C:130-133 | One job_screenings row per posting: state, result JSON, closed error_category, backend, model, effort, evaluator_version screen-v1 | MATCH | db.py:498-518; pipeline.py:726 | | Also profile_version |
| S2-8 | C:135-147 | Result JSON: screen holds degree, authorization, clearance, location, internships | DIFFERS | screening/engine.py:71: a sixth key, employment_type | | Partial |
| S2-9 | C:149-152 | A fetch-gate discard is inserted discarded with its keys in job_postings.score_detail (pipeline._score_detail) | GONE | pipeline.py:219-232 and db.py:93-99, 113-122: status new, a job_screenings row (backend deterministic), verdict discarded. No _score_detail anywhere | | Lead 41. A row in the old shape now blocks every pass (db.py:433-446; run.py:199-200) |
| S2-10 | C:152-153 | Fit-scorer score_detail keys survive on legacy rows only | UNDECIDABLE | Readers remain: db.py:650, 677-686 | | Live data |

### 2.3 Section 3, the screen (C:157-623)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| S3-1 | C:159-164 | Free by default, no resume; qwen3.5:4b via Ollama, temperature 0, seed 0, num_ctx 8192, format json, thinking off | MATCH | screening/engine.py:225-262; screen_providers.py:66; run.py:313 | | |
| S3-2 | C:166-178 | One seam extract(prompt, schema); the Ollama backend accepts and ignores the schema | MATCH | screening/engine.py:231-246 | | |
| S3-3 | C:182-205 | Prompt: header, HARD REQUIREMENTS, configured clauses only, footer | MATCH | prompts/screen.txt; screening/prompts.py:19-25, 72-84 | | |
| S3-4 | C:207-209 | Job block: title, company, location, description truncated to num_ctx * 2 with a visible marker | MATCH | screening/prompts.py:27-49; screening/engine.py:142 | | |
| S3-5 | C:211-226 | Degree clause text | MATCH | prompts/screen.txt (c_degree) | | |
| S3-6 | C:232-254 | Authorization clause, included only when snippets were retrieved, snippets numbered | MATCH | prompts/screen.txt (c_authorization); screening/prompts.py:74-77 | | |
| S3-7 | C:256-261 | Clearance clause text | MATCH | prompts/screen.txt (c_clearance) | | |
| S3-8 | C:263-274 | SCREEN_SCHEMA in screening/prompts.py: one required screen object, three required keys, additionalProperties false | MATCH | screening/prompts.py:86-130 | | |
| S3-9 | C:276-303 | Two response shapes; verdict_block; None is a provider failure; an empty screen dict is an answer | MATCH | screening/engine.py:170-171, 306-331 | | |
| S3-10 | C:305-312 | The same function supplies the blind check and the verdict reader | MATCH | screening/engine.py:170, 351 | | |
| S3-11 | C:316 | "All five checks below" | DIFFERS | Six checks: screening/engine.py:59-85 (three), 375-384 (three) | | Partial; exclude_contract has no rule section |
| S3-12 | C:318-321 | disqualified = any failure; reason = "; ".join("key: note") | DIFFERS | screening/engine.py:62-76: internship and contract reasons carry no key prefix | | Partial |
| S3-13 | C:323-378 | DEGREE_RANK, degree_rank, check_degree with min(ranks), degree_extracted, degree_stated | MATCH | screening/engine.py:13-14, 281-304, 392-440, 629-644 | | |
| S3-14 | C:380-389 | Why the recognized set is enumerated | HISTORICAL | - | | |
| S3-15 | C:396-417 | ABBREVS, SENTENCE_END, vocabulary sponsor, sponsorship_snippets | MATCH | screening/engine.py:443-447, 464-490 | | |
| S3-16 | C:419-436 | +/-1 window, one snippet per sponsor sentence, model labels, hallucination impossible | MATCH | screening/engine.py:488-490, 553-554 | | |
| S3-17 | C:438-483 | check_authorization code and its four load-bearing rules | MATCH | screening/engine.py:514-594 | | |
| S3-18 | C:485-497 | The floor: twelve closed phrases, runs only on silence, only adds | MATCH | screening/engine.py:16-21, 591-594 | | |
| S3-19 | C:485-486 | Floor recall about 2 of 11 | UNDECIDABLE-MEASUREMENT | - | | |
| S3-20 | C:499-537 | OFFERS_SPONSORSHIP, PREFERENCE_ONLY, 14-character negation scope | MATCH | screening/engine.py:448-461, 500-512 | | |
| S3-21 | C:541-554 | CLEARANCE_TOKENS regex; check_clearance; evidence is description plus title | MATCH | screening/engine.py:23-24, 383-384, 596-611 | | |
| S3-22 | C:556-561 | 20 of 24 clearance discards were wrong | UNDECIDABLE-MEASUREMENT | - | | |
| S3-23 | C:563-568 | Narrowing is safe; bare sci and poly excluded; the ts word boundary is load-bearing | MATCH | screening/engine.py:23-24 | | |
| S3-24 | C:572-574 | Location: no LLM; "deliberately absent from both prompts"; returns (keep, note) | DIFFERS | One prompt file (screening/prompts.py:19); its JOB block prints "Location:" (screening/prompts.py:46-48); the triage request also carries location (jev.py:124, 248) | | Partial: there is no location clause. Contradicts C:207 |
| S3-25 | C:578-583 | INTERN_TITLE regex, whole word, gated by exclude_internships | MATCH | screening/engine.py:26, 59-61 | | |
| S3-26 | C:587-592 | try: extract, raise ModelResponseError on a blind response, then screen_verdict | MATCH | screening/engine.py:152-173; screening/errors.py:15, 26 | | The code name is ScoreError; ModelResponseError is its alias |
| S3-27 | C:593-594 | The except branch prints "... keeping posting unscreened: {exc}" | DIFFERS | screening/engine.py:174-175: prints fixed text only ("exception may contain JD text") | | S:879-880 states the rule the code follows |
| S3-28 | C:599-600 | "Then the deterministic gates run regardless" | DIFFERS | screening/engine.py:136-140: they run first and return before the model call; the later call only records passing entries (:180-185) | | Partial. Section 3 never states the short-circuit |
| S3-29 | C:602-610 | provider_error is stored and retried; the floor does not run on a provider error | MATCH | pipeline.py:864-870; db.py:418-423; screening/engine.py:202-204 | | |
| S3-30 | C:615-617 | A live but blind response (labels null, key missing, or no screen object at all) reaches the floor, not flagged provider_error | DIFFERS | screening/engine.py:170-171: no screen object and no requirement key raises -> provider_error; null or missing labels do reach the floor (:591-594) | | Partial. Code sides with C:301 and C:850. screening/engine.py:582-590 carries the same stale comment |
| S3-31 | C:621-623 | The fork is unresolved and an operator's call | UNDECIDABLE | - | | Design status; the "no screen object" half is already decided in code |

### 2.4 Sections 4 and 5, composition and evaluation (C:629-686)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| S4-1 | C:631 | run_screen runs after fetch / feed / expiry | MATCH | run.py:235-333 | | Omits age-out (run.py:283) and the confirmation gate (run.py:303-311) |
| S4-2 | C:634-635 | Queue: new postings with no screening row, newest first, then provider_error rows, oldest attempt first | DIFFERS | db.py:402-424: also verdict pending, not closed at the source, inside the 7-day window; fresh rows order by updated_at DESC, id DESC | | Lead 41 |
| S4-3 | C:636-640 | Deterministic-only inline and uncapped; defer on breaker or cap; bounded pool; persist in submission order | MATCH | pipeline.py:905-932 | | |
| S4-4 | C:645-652 | Breaker trips at >= 5 failures and zero successes; watches the provider_error flag; same shape guards JEV | MATCH | pipeline.py:702-723, 758, 854, 864-870 | | |
| S4-5 | C:649 | Per-item conviction "would burn the backlog's retry budget" | DIFFERS | No retry budget exists: db.py:418-423 | | Partial; contradicts C:659 |
| S4-6 | C:656-658 | --screen-limit default 40 or SCREEN_LIMIT; --screen-unlimited keeps the breaker and the cache | MATCH | run.py:775-780, 828-838 | | |
| S4-7 | C:658-659 | A complete result is cached until an explicit one-shot --rescreen-screened --once | GONE | run.py:729-797 defines no such flag; tests/test_run.py:432-437 asserts argparse rejects it | | Lead 41. There is no re-screen path |
| S4-8 | C:659-660 | No per-row retry budget, no input-hash invalidation; --screen-only is an accepted no-op alias | MATCH | run.py:738-741, 816-818 | | |
| S4-9 | C:664-668 | Read-serial, network-parallel, write-serial; SCREEN_WORKERS default 1; futures consumed in submission order | MATCH | pipeline.py:855, 905-932; run.py:794-796 (0 means 1) | | |
| S4-10 | C:672-674 | SCREEN_BACKEND values; codex with no override uses gpt-5.6-luna at medium | MATCH | screen_providers.py:65-77; run.py:188 | | |
| S4-11 | C:674-676 | The 103-row comparison does not record effort | UNDECIDABLE-MEASUREMENT | - | | |
| S5-1 | C:682-683 | make eval-screen is manual, provider-using, not CI | MATCH | Makefile:65-66; no reference under .github or tests | | |
| S5-2 | C:683-684 | Gate is zero false disqualification in any draw; recall and flip-rate reported | MATCH | tools/screen_eval.py:152-180 | | |
| S5-3 | C:684 | It reuses the production wiring | DIFFERS | tools/screen_eval.py:260-262 passes no screen_effort; production always forwards one for codex (run.py:188, 314-317) | | Partial: same make_screener and screen_posting. E:53-55 admits effort is unrecorded |
| S5-4 | C:684-685 | The golden corpus is gitignored, so the target cannot run from a public clone | MATCH | .gitignore:43; tools/screen_eval.py:48 | | |

### 2.5 Sections 6 and 7, measured history and redesign notes (C:690-864)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| S6-1 | C:694-714 | 6.1 degree: single-minimum shape failed; list plus boolean fixed it; 2-3 residual | HISTORICAL | Current shape: screening/engine.py:405-412 | | |
| S6-2 | C:716-744 | 6.2 sponsorship: retrieval and classification were on the wrong sides | HISTORICAL | Current shape: screening/engine.py:471-490, 562-570 | | |
| S6-3 | C:746-757 | 6.3 clearance: a bare boolean with no evidence floor | HISTORICAL | Current shape: screening/engine.py:609 | | |
| S6-4 | C:760-779 | 6.4 constraints from the retired fit scorer (batching, numeric score, probes, rubric + model, tune the profile) | HISTORICAL | One posting per call today: screening/engine.py:106; jev.py:186-211 | | Kept on purpose |
| S7-1 | C:785-802 | 7.1 table of what a weak model can do | HISTORICAL | - | | Rows C:796-798 cite the retired fit scorer |
| S7-2 | C:804-817 | 7.2 the four levers | HISTORICAL | - | | Guidance |
| S7-3 | C:819-833 | 7.3 hostile directions: widening a floor, merging snippets, second vote, bad shape as silence, blind pass, numeric threshold | HISTORICAL | - | | "Materializing a pass verdict from a blind check" is what the location gate does (row I4) |
| S7-4 | C:834-835 | Hostile: trusting list position over an explicit tag for N results | DIFFERS | screening/engine.py:562-564 zips labels to snippets by position; prompts/screen.txt asks for "the same order" | | The live authorization check is positional, guarded by a count test only |
| S7-5 | C:838-843 | 7.4 open hypotheses | UNDECIDABLE | - | | Plan |
| S7-6 | C:847-864 | 7.5 checklist: thirteen properties a rebuilt screen must have | MATCH | screening/engine.py:136-140, 170-178, 308-331, 375-384, 412, 488-490, 561-594, 609; tools/screen_eval.py:163, 260-275 | | All thirteen hold today, except item 4 for the location gate (row I4) |

---

## 3. docs/EVALUATION.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Code evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| E1 | E:3-7 | The model-backed stages are the screen and the JEV filter; DEVELOPMENT section 5 anchor | MATCH | run.py:328, 339-349; docs/DEVELOPMENT.md:64 | | |
| E2 | E:13-14 | Docs-only and unchanged-judgment changes owe no model run | UNDECIDABLE | - | | Policy |
| E3 | E:15 | A screen change owes facts, repeated draws, a report, explicit backend / model / effort / version | UNDECIDABLE | tools/screen_eval.py:193 prints backend, model and K only | | Policy; the tool reports neither effort nor version |
| E4 | E:16 | A JEV change owes the hermetic tests/test_jev.py plus a fresh proxy measurement | MATCH | tests/test_jev.py exists | | |
| E5 | E:16 | "JEV profile" as a thing that changes | DIFFERS | profile.py:124-140: the inputs come from the one candidate_profile row | | No separate JEV profile exists |
| E6 | E:16 | A policy-hash change re-queues every verdict; budget the re-drain | DIFFERS | jev.py:69-71 (hash never stored or compared); db.py:536-557 (a completed verdict is never re-queued) | | Contradicts S:899-902 and S:977-978 |
| E7 | E:17 | Offline preselection / ranking tooling: allowlisted rendering, synthetic payloads, no provider calls | MATCH | tools/preselection_profile.py, preselection_replay.py, preselection_evaluation.py; no runtime module imports preselection | N3 | Permitted by N3. But ranking/native.py is on the live triage path (jev.py:30), not offline |
| E8 | E:18 | Daily Brief workflow owes tool traversal, JD retrieval, dedup, citations, source failure and unattended delivery verification | UNDECIDABLE | No brief stage in the worker (run.py:145) | N9 | A product-owned acceptance row |
| E9 | E:20-23 | Hermetic checks stay required; no eval run without operator authorization | UNDECIDABLE | - | | Policy |
| E10 | E:27-30 | JEV basis: 57-69% skipped, 0 of 7 applications skipped, 50 of 52 agreement | UNDECIDABLE-MEASUREMENT | - | | |
| E11 | E:30-32 | No committed corpus and no make target for the JEV measurement | MATCH | Makefile:11-13, 65-66 | | |
| E12 | E:32 | Ranking within keep is not a product goal | MATCH | No model-field ordering: db.py:416, 547 | | |
| E13 | E:38 | make eval-screen / tools/screen_eval.py: zero false disqualification in any draw; needs the private apps/worker/eval/ corpus | MATCH | Makefile:65-66; tools/screen_eval.py:48, 163, 169-180; .gitignore:43 | | |
| E14 | E:39 | --selftest checks gate / parser / rule logic without model calls | MATCH | tools/screen_eval.py:304-375 | | It still needs the corpus (row E15) |
| E15 | E:43-44 | A fresh clone cannot run eval-screen beyond --selftest | DIFFERS | tools/screen_eval.py:231-233, 346-347: --selftest calls load_golden(), which reads the gitignored corpus and raises without it | | A fresh clone cannot run --selftest either |
| E16 | E:40 | Three preselection tools plus the module README | MATCH | tools/preselection_*.py; preselection/README.md | | |
| E17 | E:41 | backfill_descriptions.py is an explicit JD hydration tool | MATCH | tools/backfill_descriptions.py | | |
| E18 | E:43 | Tool paths are relative to apps/worker/tools | MATCH | git ls-files lists the five tools there | | |
| E19 | E:48-55 | 103 excerpts; K=3 comparison figures for qwen3.5:4b and gpt-5.6-luna | UNDECIDABLE-MEASUREMENT | - | | |
| E20 | E:55 | Repeated draws (K=3) | MATCH | tools/screen_eval.py:47 | | |
| E21 | E:57-69 | Corpus conventions: 14 golden-false clearance rows, about 38 TS/SCI rows, 11 gate-eligible of 21 | UNDECIDABLE-MEASUREMENT | - | | |
| E22 | E:70-72 | A bar row must carry its vocabulary (--selftest's unsupportable_bars) | MATCH | tools/screen_eval.py:110-133, 368-371 | | |
| E23 | E:73-74 | Machine-labelled frames and seniority sets exist | UNDECIDABLE | - | | Gitignored |
| E24 | E:78-88 | Five negative results | HISTORICAL | - | | |
| E25 | E:90 | Detail lives in SCORING and REJECTED | MATCH | docs/SCORING.md and docs/REJECTED.md exist | | |

---

## 4. N/X violations

A paragraph that does, or describes as intended, a thing a "Not doing" line forbids.
No X-line violation was found in the zone: no employer-level data, no application-form
reading, no OPT / H-1B split (config.py:56-57 has four values), no LinkedIn.

| Doc path:line | N | Quote (<= 25 words) | Code that does it |
|---|---|---|---|
| docs/SPEC.md:954 | N8 | "**JEV keep/skip filter** (`jev.py`, `pipeline.run_jev`, opt-in `--jev`)." | run.py:142, 781-784 |
| docs/SPEC.md:884-885 | N8 | "fetch -> requirements -> triage (when configured) -> a stored verdict" | run.py:327 |
| docs/SPEC.md:894-897 | N8 | "a posting that passes a screen run while triage is not configured for the pass ... is `keep`" | pipeline.py:901; db.py:521-522 |
| docs/SPEC.md:934-935 | N8 | "Triage has nothing to judge, and is skipped with a log line, without a target role or a custom context." | run.py:350-353, 423-428 |
| docs/SCORING.md:9-10 | N8 | "A worker pass is fetch -> screen, plus the optional paid JEV keep/skip filter after the screen" | run.py:142 |
| docs/SPEC.md:887-891 | N13 | "each pass first ages every pending posting outside it to the final `not_evaluated` (`db.age_out`)" | db.py:449-459; run.py:283 |
| docs/SPEC.md:924-925 with 888-889 | N13 | "`max_age_days` (drop a parsed `posted_at` older than N days" and "`pipeline.EVALUATION_WINDOW_DAYS` (7)" | fetch/__init__.py:163; pipeline.py:733 |
| docs/SPEC.md:897-899 | N13 | "stays `pending` and ages out to `not_evaluated`; nothing settles it `keep` afterwards" | pipeline.py:901; db.py:449-459 |
| docs/SPEC.md:976-977 | N13 | "A request over 32,768 bytes is never sent, is stored as `request_too_large`, and is never retried (it ages out)." | jev.py:191-192; db.py:552-554 |
| docs/SPEC.md:978-980 | N13 | "Without `OPENROUTER_API_KEY` or model metadata the stage is skipped with a log line" | run.py:327-333, 377-389 |
| docs/SPEC.md:890-892 | N11 | "to the final `not_evaluated` (`db.age_out`), counted in the pass record and on Activity" | db.py:453-456 writes no reason row |
| docs/SPEC.md:1003-1005 | N2 | "an ordered list of labels for `score`, none for `noul` (`ranking/native.py` validates)" | ranking/native.py:142, 163-170, 244 |
| docs/SPEC.md:1011 | N2 | "Other questions are answered and stored but do not change the verdict." | jev.py:208-211; db.py:598 |
| docs/EVALUATION.md:18 | N9 | "Daily Brief workflow ... citations/unknowns, source failure and unattended delivery verification" | none (no worker stage) |

Adjacent, not counted as violations:

- docs/SPEC.md:886 lists five stored verdict values. N12 is about what web and MCP show;
  this paragraph is about the column.
- docs/EVALUATION.md:17 keeps a check row for offline preselection tooling. N3 permits
  it; no runtime module imports `preselection/`.
- docs/SCORING.md:45-47 frames triage as "How well does this posting fit?" answered by
  "JEV (keep/skip) or the human ... downstream". Fit wording, no score.
- The principle behind N13 (direction principle 4, "A posting is never hidden because a
  model call did not happen") is broken by every row tagged N13 above.

---

## 5. Contradictions

Code ruling is given where code can settle it.

### 5.1 Inside docs/SPEC.md 800-1337

1. S:861 "overrides whichever backend's default model" against S:820-821 "a leftover
   `SCREEN_MODEL` never reaches it". Code: S:820-821 (run.py:74-75).
2. S:1136-1137 "the floor for SILENCE only - `SCREEN_BACKEND=none` or a provider error"
   against S:1108 "The floor is also skipped outright on a `provider_error`". Code:
   S:1108 (screening/engine.py:202-204).
3. S:1138-1140 and S:1168-1169 "`authorization` always records a verdict ... that key
   must never be absent" against S:1108-1109 "leaving `authorization` absent". Code:
   absent on a provider error and on a gate-killed row (screening/engine.py:139-140,
   202-204).
4. S:1103-1105 "`[]` ... still reach the floor" against S:1080-1083 "`[]` is a bad
   count, not silence, whenever a snippet was retrieved". Code: S:1080-1083
   (screening/engine.py:571-581).
5. S:954-955 "JEV is its one provider" against S:988-991 (the `extract` backend). Code:
   two backends (run.py:66).
6. S:1310-1311 "codex is the default" against S:818 "`ollama` (**default**". Code:
   ollama (run.py:60).
7. S:1234-1236 "no verdict is recorded at all ... sets `ask_llm`" against S:1277-1279
   "The screen prompt carries no location clause". There is no later tier to ask, and
   the pass is recorded anyway (screening/engine.py:77-79).
8. S:873-874 "A completed result is final and never re-run" against S:797-798 (just
   above the zone) "until an explicit one-shot re-screen". Code: S:873-874; the flag is
   gone (tests/test_run.py:432-437).
9. S:977-978 "No policy hash is stored or compared" against S:947-948 "keeps the JEV
   policy hash". Both hold: `policy_sha` survives only for migrate_profile
   (jev.py:69-71; migrate_profile.py:109-110).

### 5.2 Inside docs/SCORING.md

1. C:301 and C:850 (a blind response is an error) against C:615-617 ("no `screen`
   object at all ... NOT flagged `provider_error`"). Code: C:301
   (screening/engine.py:170-171).
2. C:316 "All five checks" against C:124 (`exclude_contract`). Code: six
   (screening/engine.py:68-76).
3. C:573 "absent from both prompts" against C:207 "the job block: title, company,
   location". Code: one prompt, location line present (screening/prompts.py:46-48).
4. C:649 "retry budget" against C:659 "no per-row retry budget". Code: none.
5. C:834-835 (list position is hostile) against C:238-240 ("one label per numbered
   snippet below, in the same order"). Code: positional (screening/engine.py:562-564).
6. C:387-389 and C:831-832 (never materialize a pass from a blind check) against the
   location gate the same document describes at C:572-574. Code: an unresolved location
   is stored as a pass (screening/engine.py:77-79).
7. C:9 "fetch -> screen" against C:631 "after fetch / feed / expiry".

### 5.3 SPEC against SCORING (code ruling)

| Topic | SPEC | SCORING | Code |
|---|---|---|---|
| Source of requirements | S:920-921 profile row | C:112 config.yaml | SPEC (run.py:201-202) |
| Highest degree | S:925-927 derived | C:117 free text | SPEC (profile.py:54-58) |
| Fetch-gate discard | S:893 verdict discarded, job_screenings row | C:149-152 score_detail, status discarded | SPEC (db.py:93-99) |
| Re-screen | S:873-874 never | C:658-659 --rescreen-screened | SPEC (tests/test_run.py:432-437) |
| Queue | S:870 pending, in-window, new | C:634 new only | SPEC (db.py:402-424) |
| What the screen writes | S:892-893 the verdict | C:130 no lifecycle change | SPEC (db.py:519-522) |
| Result keys | S:1291 employment_type | C:138-142 five keys | SPEC (screening/engine.py:71) |
| Gate order | S:846-848 before the call | C:599-600 "then" | SPEC (screening/engine.py:136-140) |
| Exception text | S:879-880 never | C:594 prints {exc} | SPEC (screening/engine.py:174-175) |
| No screen object | S:1087-1090 provider_error | C:615-617 reaches the floor | SPEC (screening/engine.py:170-171) |
| Breaker | S:976 "shared breaker" | C:651-652 "same breaker shape" | SCORING (pipeline.py:758, 854) |
| Pass shape | S:884-885 | C:9 | neither is complete (run.py:235-353) |
| Unresolved location | S:1234-1236 no verdict | C:574 returns (keep, note) | a pass is stored (screening/engine.py:77-79) |
| Degree rewording rounds | S:1181 "4 and 5" | C:703 "4, then to 7" | cannot settle |

### 5.4 EVALUATION against the others

1. E:16 "A policy-hash change re-queues every verdict" against S:899-902 "Nothing
   re-queues" and S:977-978. Code: SPEC (db.py:536-557).
2. E:16 "JEV profile" against S:920-921 "the only candidate input". Code: SPEC.
3. E:43-44 (a fresh clone can run `--selftest`) against C:685 ("cannot run from a
   public clone") and the tool (tools/screen_eval.py:346-347).
4. E:17 "Offline preselection/ranking tooling" against S:1005-1006 ("`ranking/native.py`
   validates" the live packs). Code: `ranking/native.py` is runtime (jev.py:30).
5. E:18 (Daily Brief acceptance) against the direction (positioning spec:64-66, N9).
6. E:53-54 (qwen3.5:4b 7 false disqualifications, recall 31/37) against S:1179-1182
   (9 -> 3, recall 28/37, residual 2-3). Different runs; cannot settle.
7. CLAUDE.md ("Read before touching a screen prompt, JEV, or an eval") against C:14-16
   ("Out of scope: ... JEV"). SCORING holds no triage contract; SPEC 954-1013 does.

---

## 6. Would mislead an agent

Ordered by the cost of the wrong change.

1. **C:112, C:117** (requirements "read from `config.yaml`", degree "free text"). An
   agent adds or edits a requirement in config.py / config.yaml. The live input is the
   `candidate_profile` row (profile.py:82-140); a degree outside `DEGREES` raises and
   fails the pass (profile.py:205-207).
2. **C:149-152** (gate discard in `score_detail`, status `discarded`). A row written in
   that shape makes `db.needs_evaluate_once_migration` true, and the worker then refuses
   every pass (db.py:433-446; run.py:199-200, 936-937).
3. **C:658-659** (`--rescreen-screened --once`). The flag does not exist. After a prompt
   or model change there is no way to re-screen a stored posting short of editing rows:
   completed results are final (db.py:412-423).
4. **E:16** (policy-hash re-queue). Nothing re-queues. An agent changing packs, model or
   profile will budget a re-drain that never happens, and will not notice that stored
   verdicts stay under the old rule.
5. **C:593-594** (snippet prints `{exc}`). Restoring it leaks JD text or credentials to
   the log; the code prints a fixed line on purpose (screening/engine.py:174-175).
6. **C:615-617** (and the comment at screening/engine.py:582-590). Says a response with
   no `screen` object reaches the floor. "Fixing" the code to match reopens the
   blind-backend discard path that screening/engine.py:154-171 closes.
7. **S:1136-1137** (floor runs on a provider error). Same risk from the SPEC side
   (screening/engine.py:193-204).
8. **C:130** ("never changes a posting's lifecycle state"). `disqualified` in the stored
   result settles `job_postings.verdict = discarded` in the same transaction, for good
   (db.py:427-430, 519-520). A change to how `disqualified` is derived is a change to
   the final cut.
9. **C:634-635, C:9, C:631** (queue and pass shape). SCORING never mentions the verdict
   column, the 7-day window, `source_state` or the confirmation gate. An agent
   debugging "why was this not screened" has four conditions missing (db.py:402-404;
   run.py:303-311).
10. **S:1234-1236** (unresolved location records no verdict). The stored row says
    `location: {pass: true}` (screening/engine.py:77-79). Anything built on "absent key
    = unresolved", or on `ask_llm`, has no input.
11. **S:980-982 with S:978-980** ("`--jev` needs no other setup"). With `--jev` and no
    `OPENROUTER_API_KEY`, the screen still treats triage as configured
    (run.py:327-333), so every passing posting is left `pending` and becomes
    `not_evaluated` after 7 days instead of `keep`.
12. **C:599-600 and section 3.6** (model call, then gates). The gates run first and
    short-circuit. `screen_requires_provider` must stay aligned with that
    (screening/engine.py:87-104) or the provider-call cap miscounts.
13. **S:818** (`/api/chat`). The call is `/api/generate` and a test pins it
    (tests/test_run.py:371).
14. **S:856-859** (`DISQUALIFY_CAUSE_PATTERNS`). The constant and the facet are gone; an
    agent preserving the reason-string shape for it is preserving nothing.
15. **E:43-44, E:39** (`--selftest` on a fresh clone). It reads the private corpus and
    fails without it (tools/screen_eval.py:346-347). Nothing in CI runs it.
16. **S:861** (`SCREEN_MODEL` overrides any backend). No effect on ollama
    (run.py:74-75).
17. **S:1138-1140** (authorization always recorded). Absent on provider errors and on
    gate-killed rows; a reader may treat absence as "not configured".
18. **C:316, C:135-147** (five checks, five keys). A consumer of `screen` keys misses
    `employment_type`.
19. **C:573** (location absent from the prompt). The model sees a `Location:` line
    (screening/prompts.py:46-48). The `include_location=False` branch that would remove
    it has no caller.
20. **C:834-835** (never trust list position). The authorization labels are matched to
    snippets by position (screening/engine.py:562-564).
21. **E:17** (`ranking` as offline tooling). `ranking/native.py` validates every triage
    pack and response at runtime (jev.py:30, 81, 202).
22. **S:1297** ("one HTTP GET"). Up to four, with up to 30 s of sleeps, inside the pass
    lock (usage.py:68-69, 113-127).
23. **CLAUDE.md -> SCORING for JEV.** SCORING puts JEV out of scope (C:14-16); the only
    triage contract is S:954-1013.
24. **S:1015-1018** (import boundary). The guards run preselection -> runtime and block
    names that no longer exist. Nothing tests the N3 direction (runtime must not import
    `preselection/`).

---

## 7. Counts by status per document

Counted from the Status column of the tables above by the synthesizing session (the zone
scan was interrupted before it filled this section).

| Document | Rows | MATCH | DIFFERS | GONE | UNDECIDABLE | UNDECIDABLE-MEASUREMENT | HISTORICAL |
|---|---|---|---|---|---|---|---|
| docs/SPEC.md 800-1337 | 142 | 113 | 14 | 1 | 2 | 8 | 4 |
| docs/SCORING.md | 73 | 40 | 16 | 2 | 4 | 3 | 8 |
| docs/EVALUATION.md | 25 | 13 | 3 | 0 | 5 | 3 | 1 |

---

## 8. Known leads: result

- **Lead 41** (SCORING describes the pre-#225 world): confirmed on all four points.
  C:112 -> run.py:201-202, profile.py:109-122. C:149-152 -> pipeline.py:219-232,
  db.py:93-99, 113-122; `pipeline._score_detail` does not exist. C:658-659 -> no flag
  in run.py:729-797; tests/test_run.py:432-437. C:634 -> db.py:402-424.
- **Lead 3** (a `score` question's number is stored): confirmed.
  ranking/native.py:142 accepts `choice`, `noul`, `score`; :244 validates the numeric
  score; jev.py:208-211 stores every answer's value; db.py:598 writes `result_json`.
  The extract backend does the same (jev.py:257-259, 271). The default packs are
  choice-only. A custom pack can arrive only through a config `jev_dir` seed
  (run.py:449-455) or `migrate_profile`; the web can only clear it
  (apps/web/src/lib/candidate-profile.ts:150-152). No reader of the value was found in
  the worker. S:1003-1011 documents it as intended.
- **Lead 27** (oversized triage request never retried): confirmed. jev.py:36, 191-192
  (native), 285-286 (extract); pipeline.py:778-782; db.py:552-554; then db.py:449-459.
  S:976-977 documents it as intended.
- **Lead 26** (passes the screen, never completes triage, ends `not_evaluated`):
  confirmed. pipeline.py:901; db.py:521-522; db.py:412-424 never re-selects a posting
  with a complete screen row; db.py:449-459. Ways to get there: no API key
  (run.py:377-380), metadata endpoint down (run.py:385-389), invalid custom packs
  (run.py:429-435), limit / spend cap / breaker / unknown charge
  (pipeline.py:760-768, 783-786), oversized request, or a later pass without `--jev`.
  S:897-899 documents it as intended; the direction says keep (positioning spec:84-85).
- **Lead 5** (import-boundary test checks modules that no longer exist): confirmed with
  a correction. tests/test_preselection_import_boundary.py:17-22 and :75-82 forbid six
  names. `ats_worker.score`, `ats_worker.fit_profile` and `ats_worker.registry` do not
  exist; `ats_worker.prompts` is a data directory holding only screen.txt;
  `ats_worker.run` and `ats_worker.config` are real, so the test still proves something.
  No test asserts that runtime does not import `preselection/`; today no runtime module
  does.
- **The two one-time migrations** (S:902-918, S:939-952): both are still runnable CLI
  modules with their own test files (migrate_evaluate_once.py:178-193,
  migrate_profile.py:171-195; tests/test_migrate_evaluate_once.py,
  tests/test_migrate_profile.py), and the SPEC text matches the code line by line.
  `migrate_evaluate_once` is also live: its refusal test runs on every pass and daemon
  start (run.py:199-200, 936-937). `migrate_profile` reads two tables that are no longer
  in the schema, so it can only run against a pre-#224 backup; `jev.policy_sha` and
  `RULE_VERSION` exist only for it (jev.py:37, 69-75).
- **Fit-scorer names on live screen code**: confirmed.
  - `ScoreError` is the real class (screening/errors.py:15); `ModelResponseError` is the
    alias (:26); screening/engine.py:7 and screening/backends.py:28 import the alias
    back under the name `ScoreError`.
  - `SCORE_C_DEGREE`, `SCORE_C_AUTHORIZATION`, `SCORE_C_CLEARANCE`
    (screening/prompts.py:22-24, 73-79).
  - `--refresh-unscored`, `--refresh-source`, `--refresh-limit` (run.py:742-749);
    `run_unscored_refresh`, `UNSCORED_REFRESH_MAX` (pipeline.py:645-692);
    `_UNSCORED_REFRESH_STATES` (db.py:628).
  - `--screen-only`, accepted with no effect (run.py:738-741, 816-818); log tag
    `[screen-only]` (pipeline.py:935).
  - `_job_block(include_location=False)` for "the fit SCORE call", no caller
    (screening/prompts.py:38-42).
  - Comments naming `run_score` and "paid fit call" (screening/engine.py:213-217, 496;
    screening/location.py:88; screening/backends.py:132-134); "Stage 4 fallback"
    (screening/engine.py:289); `LOW_CONTEXT_MAX_DESCRIPTION_LENGTH` (db.py:21-23).

---

## 9. Not finished / limits

- No test was run. A test named by a document was checked for existence and read where
  cited; whether it passes is not established.
- No gitignored corpus was opened. Every corpus count, accuracy figure and flip rate is
  UNDECIDABLE-MEASUREMENT.
- Location examples in S:1219-1277 (`Toronto, Ontario`, `Charlotte`, `London, ON`,
  `APAC - India - Pune`, ...) were checked against the mechanism in
  screening/location.py, not executed; their outcomes depend on pycountry and
  geonamescache data.
- "Four tests pin it" (S:1106-1107, C:617) was not enumerated.
- Web and MCP code was touched only by targeted search (the cause facet, quota mtime,
  the pass-record line, custom packs, result_json readers). "Nothing reads the stored
  score value" is established for the worker pipeline, and taken from stage 1 for MCP.
- fetch/ and feed/ were read only for `prefilter_postings` (fetch/__init__.py:149-166).
- S:796-799 (the db.py bullet above the zone) was not audited beyond contradiction 5.1.8.
