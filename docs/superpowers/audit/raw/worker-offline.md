# Audit stage 1 (inventory) - zone: worker offline tooling

Zone: `apps/worker/ats_worker/preselection/` (13 .py + README.md),
`apps/worker/ats_worker/ranking/` (`__init__.py` empty, `native.py`),
`apps/worker/tools/*.py` (5 files), repo-root `tools/` (2 .mjs files), and the
Makefile targets that invoke them.

Method: every zone .py file was read in full. Reachability was derived from a grep
of all `import`/`from` lines plus a static AST import-closure over `ats_worker/`
(top-level imports separated from function-local ones). Nothing was executed except
read-only greps, `git log`/`git show` on one path, and inline AST parsing.

Convention: "CODE" = what the lines do. "CLAIM" = what a docstring, comment or doc
says. Paths are relative to the repo root unless they start with `ats_worker/`,
`tools/` or `tests/`, in which case they are relative to `apps/worker/`.

Sizes (wc -l): shadow.py 2457, evaluation.py 1439, review_batch.py 1355,
rehearsal.py 941, replay.py 783, extraction.py 400, view.py 364, questions.py 294,
profile.py 184, review_batch_cli.py 82, view_cli.py 82, rehearsal_cli.py 62,
`__init__.py` 17; ranking/native.py 358; tools: screen_eval.py 388,
backfill_descriptions.py 183, preselection_profile.py 90, preselection_replay.py 70,
preselection_evaluation.py 44. Zone tests: 13 files, 6416 lines, 184 test functions.

---------------------------------------------------------------------------------

## 1. Per module: what the code does, entry points, inputs/outputs, network

### 1.1 preselection/__init__.py (17 lines)

- CODE: re-exports five names from `preselection.profile`: `CandidateProfile`,
  `ProfileValidationError`, `load_profile`, `load_profile_text`, `render_profile`
  (`ats_worker/preselection/__init__.py:3-17`). Importing any
  `ats_worker.preselection.X` therefore always imports `preselection.profile`
  (stdlib only).
- CLAIM: "Provider-free candidate profile and frozen-pool replay contracts."
  (`__init__.py:1`). This names 2 of the 12 other modules; the package also holds
  the shadow/extraction/questions/evaluation/review_batch/view/rehearsal modules.
- Network/model: none. DB: none.

### 1.2 preselection/profile.py (184 lines)

- CODE: validates a closed JSON object with exactly the keys `schema`, `version`,
  `as_of`, `status`, `background`, `preferences` (`profile.py:58`), where `schema`
  must be integer 1 (`:117-119`), `status` is `draft` or `approved` (`:134-136`),
  and `background`/`preferences` are arrays of `{id, text}` blocks, text being one
  trimmed paragraph without control characters (`:86-110`). Produces a frozen
  `CandidateProfile` dataclass (`:30-37`) with `canonical_json()` (`:39-51`) and
  `identity_sha256` (`:53-55`). `render_profile` emits
  `"AS OF <date>\nBACKGROUND\n...\nSEARCH\n...\n"` (`:164-168`).
  `measure_context` calls an injected token counter and reports
  `{token_count, soft_limit, over_budget}` (`:171-184`).
- Entry points: imported API (`profile_from_value` `:113`, `load_profile_text`
  `:144`, `load_profile` `:155`, `render_profile` `:164`, `measure_context` `:171`);
  CLI via `tools/preselection_profile.py`.
- Inputs/outputs: `load_profile` reads one caller-named UTF-8 JSON file
  (`:155-161`). No writes. No DB.
- Network/model: none.
- CLAIM: "no legacy scorer, resume, provider, or environment dependencies"
  (`profile.py:3`). Matches the imports (`:10-17`, stdlib only).

### 1.3 preselection/questions.py (294 lines)

- CODE: a "question set" is `{version, questions[]}` (`questions.py:19`); each
  question has `id`, `prompt`, `type` in `enum | multi_enum | number`
  (`:18-24`), with `allowed_values` or `minimum`/`maximum`. `QuestionSet.sha256`
  (`:63-65`) and `QuestionSet.answer_schema()` builds a strict JSON schema
  requiring `{answers: {<id>: {value, evidence[]}}, explanation}` (`:67-110`).
  `validate_assessment_payload` (`:226-294`) checks exact answer-id cardinality,
  typed values, and that every evidence reference is either a known extracted
  `fact_id` (variant `extracted`) or an exact `source_text[start:end] == quote`
  span of the JD (variant `direct`) or of the rendered candidate context
  (`:191-223`). Returns `ValidatedAssessment(answers, explanation)` (`:120-123`).
- Entry points: imported by `shadow.py:41-47` only (non-test).
  `question_set_from_value` (`:137`) has no non-test caller.
- Network/model/DB/files: none.

### 1.4 preselection/extraction.py (400 lines)

- CODE: `extraction_from_value(value, jd_text)` (`extraction.py:149-257`) validates
  a closed extractor payload `{schema: 1, coverage, facts[], alternative_groups[]}`
  (`:22`), every fact carrying `quote/start/end` that must equal
  `jd_text[start:end]` (`:177-180`), `category` in
  `duty|qualification|constraint|experience` (`:36`), `strength` in
  `required|preferred|unspecified|ambiguous` (`:37`), `experience_kind` (`:38-44`),
  year bounds, and alternative-group membership (`:220-251`). Returns `JdExtraction`
  with `jd_sha256` (`:252-257`).
  `evaluate_required_yoe` (`:260-400`) applies a caller-supplied integer
  `threshold_years` to required professional-experience facts and returns a
  `YoeDecision` whose `action` is `exclude`, `not_excluded` or `unresolved`
  (`:334-400`), using caller-supplied `alternative_applicability` and the candidate
  background block ids of a `preselection.profile.CandidateProfile` (`:283-288`).
- Entry points: `extraction_from_value` is used by `shadow.py:38, 2328`.
  `evaluate_required_yoe` has no non-test caller.
- Network/model/DB/files: none.
- CLAIM: "JD-only fact extraction contracts, source-span checks and required-YOE
  policy" (`extraction.py:1`). Matches.

### 1.5 preselection/shadow.py (2457 lines)

- CODE, data model: `ModelIdentity` (`shadow.py:170`), `JobEnvelope` company/title/
  location/description (`:182`), `Usage` (`:200`), `Charge` actual|estimate|unknown
  (`:212`), `CostCeiling` (`:265`), `ShadowLimits` (`:304`), `Invocation` (`:328`),
  `RunBinding` (`:343`), `ProviderReply` (`:375`), `ProviderFailure` (`:382`),
  `AttemptRecord` (`:407`), `AttemptJournal` (`:436`), `ShadowResult` (`:871`),
  `RetryPolicy` (`:122`), `SystemClock` (`:101`), `SystemSleeper` (`:114`).
- CODE, journal: `AttemptJournal.to_json` writes `{"schema": 4, run_started_at,
  limits_identity_sha256, run_binding, records[]}` (`:457-465`); `from_json`
  re-validates every record and the retry chain (`:468-681`); `load` rejects a
  symlink and any group/other permission bit (`:684-695`); `save` writes a temp
  file with mode 0600, fsyncs and `os.replace`s it (`:697-715`); `aggregate`
  computes per work item / variant / stage / draw / request accounting
  (`:802-867`).
- CODE, prompts: two hard-coded system prompts and version strings
  (`:883-902`). The assessment prompt ends "Do not invent an overall fit score,
  weighted total, qualification probability, or a hard eligibility verdict."
  (`:900-901`).
- CODE, invocations: `build_extraction_invocation` (`:990-1017`) sends the full JD
  only; `build_assessment_invocation` (`:1020-1095`) requires
  `profile.status == "approved"` (`:1032-1033`) and sends company/title/location,
  the rendered candidate context, the questions, and either the JD (`direct`) or
  the extracted facts (`extracted`) (`:1064-1082`).
- CODE, execution: `_run_invocation` (`:1858-2251`) enforces limits identity,
  attempt caps, wall/monotonic deadline and a cost ceiling (`_check_cost_room`
  `:1837-1855`), appends a `started` record and calls the injected `persist`
  callback before the call (`:1964-1992`), then runs the injected transport inside
  `_supervised_complete` (`:1720-1770`): a `multiprocessing` fork child
  (`:1728-1734`) that calls `os.setsid` (`:1505`), redirects stdout/stderr to
  `/dev/null` (`:1510-1513`), sets `PR_SET_NO_NEW_PRIVS` via ctypes `prctl`
  (`:1140-1159`), sets `RLIMIT_NPROC` to 0 (`:1171`), requires a non-root uid with
  empty capability sets read from `/proc/self/status` (`:1120-1137`), then calls
  `transport.complete(invocation)` (`:1521`) and returns bounded JSON through a
  shared `RawArray` (`:1468-1493`, `:1729`). A cached success is re-validated
  through the same child with `_CachedReplyTransport` (`:1895-1922`).
- CODE, public API: `run_jd_extraction(..., enabled=False)` (`:2290-2330`) and
  `run_shadow_assessment(..., enabled=False)` (`:2333-2457`); both raise
  `ShadowDisabledError` unless `enabled is True` (`:2254-2256`). When a
  `RunBinding` is present, `_require_cohort` (`:2259-2287`) lazily imports
  `preselection.evaluation` (`:2265`) and checks the job, variant, draw, model
  identities and limits against the frozen `EvaluationInput`.
- Entry points: none outside tests. No CLI, no Makefile target, no tool calls
  `run_shadow_assessment` or `run_jd_extraction`. `tools/preselection_evaluation.py`
  imports only `AttemptJournal` and `ShadowIntegrityError` (`tools/preselection_evaluation.py:23`).
- Inputs/outputs: reads/writes one caller-named journal JSON file (through the
  injected `persist` callable; `AttemptJournal.save` is the provided writer); reads
  `/proc/self/status`; sleeps via `time.sleep` (`:117-118`). No DB.
- Network/model: none in the module. The only model call site is the injected
  `Transport.complete` (`:84-85`, `:1521`). No class implementing `complete`
  exists outside tests (grep `def complete(` in `ats_worker tools`: only the
  Protocol `shadow.py:85` and `_CachedReplyTransport` `shadow.py:92`).
- CLAIM: "No provider implementation is included ... there is no run.py wiring or
  fallback." (`shadow.py:3-4`); "this function is not wired to runtime"
  (`:2354`). Both match the grep.
- Oddity: the only occurrence of "JEV" in `preselection/` is an error string about
  `JdExtraction` facts: "direct assessment does not accept extracted JEV facts"
  (`shadow.py:1045`). The shadow path has no other link to JEV.

### 1.6 preselection/evaluation.py (1439 lines)

- CODE, input: `evaluation_from_value` (`evaluation.py:264-621`) validates a closed
  manifest `{schema: 1, run, items, baseline_orders, assessments}` (`:79`).
  `run` carries 18 declared keys (`:33-52`) including `selection_policy_version`,
  `budgets`, `draw_numbers`, `variants` (must be both `direct` and `extracted`,
  `:312-313`), `model_identities`, `labeling_blinded`. `items` are pseudonymous
  rows (`work_item_identity_sha256`, `pool_id_sha256`, `group_id`, `split`,
  `label` positive|negative|unresolved, `label_source`, `role_families`,
  `field_labels`, `yoe_expected_action`; `:53-66`). `baseline_orders` are
  caller-supplied per-pool orders named `recency`, `role_coverage` and optional
  `daily_brief` (`:447-482`); the first two are recomputed and must match
  (`:483-517`). `assessments` are outcome rows carrying a caller-supplied
  `priority_rank` (`:67-78`, `:564-568`) that must be unique per pool/variant/draw
  and no larger than the pool (`:604-614`).
- CODE, report: `build_evaluation_report(dataset, journal)` (`:1148-1439`) re-parses
  the retained manifest (`:1154-1160`), cross-checks every journal record and every
  outcome against the journal (`:1164-1284`), then per split, arm and draw computes:
  selection = completed outcomes with `priority_rank <= budget` (`:701-708`),
  positive recall with a Wilson interval (`:652-661`, `:741-742`), precision on
  resolved selected (`:743`), per-role-family recall (`:673-690`), per-field
  accuracy (`:789-815`), required-YOE action accuracy and false exclusions
  (`:818-842`), top-budget Jaccard stability across draws (`:850-898`), and
  attempt/cost accounting from the journal (`:901-1129`). The same budget metrics
  are computed for each supplied baseline order (`:750-786`, `:1294-1316`).
  The report always ends with `decision.status = "not_recorded"` (`:1434-1438`)
  and `promotion_decision = "not_recorded_by_metric_tool"` (`:1128`).
- Entry points: imported API (`load_evaluation_text` `:624`,
  `build_evaluation_report` `:1148`, `verified_execution_inputs` `:195`);
  CLI via `tools/preselection_evaluation.py`.
- Inputs/outputs: no file IO of its own; returns a dict. No DB.
- Network/model: none. Imports `shadow` at module top (`:20`).
- CLAIM: "This module does not call models, choose thresholds, or record a GO
  decision." (`evaluation.py:4`). Matches. Note the report emits role-family
  strings verbatim as dict keys (`:684`) and as a sorted list (`:1363`).

### 1.7 preselection/replay.py (783 lines)

- CODE, input: a "legacy pool" `{schema: 1, pool_id, items[]}` with items
  `{id, group_id, observed_at, role_families, label}` (`replay.py:73-74`,
  `:175-209`), or a "frozen snapshot" `{schema, profile, rendered_context,
  source_pool, manifest}` (`:76`) whose pool items additionally carry a
  `source_payload` that must contain the text fields `source`, `external_id`,
  `company_name`, `job_title`, `job_url`, `description` and nullable `location`,
  `posted_at` (`:92-102`, `:222-287`) - the same names as `job_postings` columns
  (`apps/web/prisma/schema.prisma:34-41, 54`). `snapshot_from_value` recomputes
  the manifest (versions, hashes, counts, per-UTC-day membership) and rejects any
  mismatch (`:348-415`).
- CODE, computation: `_stable_split` (`:428-507`) builds connected components over
  UTC day, `group_id` and source identity with a union-find, orders components by
  `sha256(seed + nodes)` (`:489-495`) and assigns whole components to
  `development` or `held_out`. Two deterministic baselines are computed per UTC
  day and per budget: `recency` = newest `observed_at` first (`:510-511`) and
  `role_coverage` = greedy most-uncovered-role-families first with recency tie
  (`:514-549`). For each it reports selected counts, label counts, positive recall
  (None when any label is unresolved, `:641-645`) and per-role metrics with roles
  renamed `role_<n>` (`:574-580`).
- Entry points: imported API (`load_pool_text` `:212`, `load_snapshot_text` `:418`,
  `build_replay_report` `:717`, `build_snapshot_replay_report` `:743`,
  `build_snapshot_manifest` `:305`); CLI via `tools/preselection_replay.py`.
- Inputs/outputs: none of its own; returns a dict with `"provider_calls": 0`
  (`:710`), `"acceptance_decision": "not_recorded"` (`:712`) and
  `evidence_status = "INCONCLUSIVE"` on both paths (`:734`, `:761`).
- Network/model/DB: none.

### 1.8 preselection/review_batch.py (1355 lines)

- CODE, input: a fixture `{schema_version: 1, synthetic: true, pool_id, now,
  window, policy, candidates[], applications[], duplicate_evidence[]}`
  (`review_batch.py:269-312`). `synthetic` must be literally `True` (`:272-273`).
  The policy is a closed 19-key object (`:31-37`) and must use
  `recipe_id == "synthetic_age_service_redistribute_v1"` (`:136`) and
  `tie_rule == "priority_then_occurrence_id"` (`:138`), with
  `k == ranked_slots + audit_slots + unresolved_slots` (`:153-154`). Each candidate
  record has 25 required keys (`:38-45`) including a caller-supplied integer
  `priority_order`, `assessment_state`, `eligibility_state`, `yoe_state`,
  `source_state`, `confirmed_application`, `manual_terminal`, `kind`.
- CODE, classification: `_classify` (`:358-428`) puts each candidate in bucket
  `ranked`, `unresolved`, or excluded-with-reason (window/kind rules `:367-395`;
  confirmed application, manual terminal, closed source `:397-402`;
  `yoe_state == "exclude"` `:410-411`; stale/unknown assessment, eligibility, yoe,
  missing priority `:412-427`). `_duplicate_groups` (`:572-615`) unions candidates
  by (source, requisition), by posting identity + source revision, and by supplied
  cross-source evidence; `_analyze` (`:618-756`) collapses each group to one
  record.
- CODE, ordering and selection: `priority_order` sorts by the supplied
  `priority_order` then occurrence id (`:431-437`); `oldest_first` by
  `first_eligible_at` (`:440-446`); `greedy_role_coverage` picks by rarity-weighted
  uncovered role families (`:449-469`); `uniform_audit_sample` uses
  `random.Random(seed).sample` (`:472-483`). `_ranked_sequence` (`:493-508`) =
  aged deferred/retry rows first when overloaded, then role coverage, then priority
  order. `_allocation_targets` (`:759-800`) fills `ranked`, `audit` and
  `unresolved` slot counts and redistributes unused slots.
  `build_review_batch` (`:803-908`) freezes slots, ids and a report;
  `page_review_batch` (`:918-981`) returns one page under a digest-bound cursor;
  `revalidate_review_batch` (`:1074-1276`) re-analyzes a current fixture under a
  work meter and elapsed-time cap, records invalidations and bounded replacements,
  and fails closed to "unverified" slots (`_fail_closed_revalidation`
  `:1035-1071`); `summary` (`:1279-1355`) emits a truncated public view.
- Entry points: imported by `rehearsal.py:15-20` and `review_batch_cli.py:11-17`.
- Inputs/outputs: none of its own (pure). No DB.
- Network/model: none.
- CLAIM: "All inputs are caller-supplied synthetic records. This module owns no
  database, filesystem, network, profile, provider, runtime configuration, or
  scheduling wiring." (`review_batch.py:3-4`). Matches.

### 1.9 preselection/review_batch_cli.py (82 lines)

- Entry point: `python -m ats_worker.preselection.review_batch_cli --action
  create|page|revalidate --state <path> [--fixture <path>] [--cursor ...]
  [--elapsed-seconds N]` (`review_batch_cli.py:34-44`).
- CODE: `create` builds a batch from the fixture and writes the whole batch as
  indented JSON to `--state` (`:58-62`, `:27-31`); `page` reads the state and
  prints one page (`:64-66`); `revalidate` rewrites the state (`:67-73`). Prints
  one compact JSON line to stdout (`:74`); any exception prints a fixed message and
  returns 2 (`:75-77`).
- Files: reads `--fixture`, reads/writes `--state`. No DB, no network.

### 1.10 preselection/view.py (364 lines)

- CODE: `project_assessment_view(snapshot)` (`view.py:308-364`) takes a dict that
  must have `schema_version == 1` and `synthetic is True` (`:312-315`), an
  `expected_identity` and optional `last_success.captured_identity` (12 identity
  keys, `:25-38`; plus `extractor_version` for variant `extracted`, `:133`), a
  `latest_attempt`, a `jd_source` evidence list and `last_success.components`.
  Each component must carry an `id`, a `label` and a numeric `score` in 0..100
  (`:282-288`) plus `evidence_ids` resolving into `jd_source` (`:289-293`).
  Output: `{schema_version: 1, scope: "synthetic_assessment_view", synthetic: true,
  assessment_state: not_assessed|current|stale|unknown, assessment_reason,
  latest_attempt, assessment_time, metadata, components[]}` (`:354-364`,
  `:172-183`, `:324-334`). `current` iff captured identity equals expected
  identity (`:353`). Display strings are truncated to 120 / 300 chars with
  `*_truncated` flags (`:20-21`, `:81-89`).
- Entry points: imported by `rehearsal.py:14` and `view_cli.py:12`.
- Network/model/DB/files: none.
- CLAIM: "This module has no provider, profile, filesystem, database, or
  environment wiring." (`view.py:3`). Matches.

### 1.11 preselection/view_cli.py (82 lines)

- Entry point: `python -m ats_worker.preselection.view_cli --fixture <path>
  (--case <name> | --all) [--output <path>]` (`view_cli.py:39-46`).
- CODE: loads a fixture `{fixture_schema_version: 1, synthetic: true, cases[]}`
  (`:17-28`), projects one case or all, writes compact JSON to stdout or
  `--output` (`:57-73`). `--all` wraps results as
  `{fixture_schema_version: 1, scope: "synthetic_assessment_cases", synthetic: true,
  cases: [{name, view}]}` (`:57-66`).
- Callers outside the worker tests: two web Jest tests spawn it
  (`apps/web/src/lib/__tests__/assessment-view.test.ts:21-28`,
  `apps/web/src/components/__tests__/AssessmentPanel.test.tsx:10-16, 36-42`).

### 1.12 preselection/rehearsal.py (941 lines) and rehearsal_cli.py (62 lines)

- CODE: `run_synthetic_rehearsal(scenario, assessment_fixture, pool_fixture)`
  (`rehearsal.py:481-941`) validates a scenario (`_scenario_contract` `:81-194`),
  builds a review batch (`:493`), and drives a `FixtureReadAdapter` (`:197-423`)
  whose methods are named like read tools: `list_jobs` (`:228`), `get_assessment`
  (`:232`), `get_job_description` (`:278`), `list_applications` (`:351`),
  `probe_source` (`:406`), `list_unranked_candidates` (`:415`). It pages the batch,
  projects an assessment view per candidate, reads each fixture JD in chunks,
  revalidates against a mutated pool (`:544-548`), rebuilds the batch for a
  "repeated day" (`:550-562`), and builds a "fallback" list which is the
  revalidated candidate records sorted by `candidate_id` (`:419-423`, `:569`).
  It returns a report with nine pass/fail `cases` (`:710-778`), monitoring
  breaches (`:676-686`), and constant status fields such as
  `"ranking_enabled": False` (`:765`, `:911`), `"order": "stable_candidate_id"`
  (`:912`), `"recommendations_ready": revalidation_complete` (`:917`),
  `"provider_call_count": 0` (`:926`) and a `live_gates` block of
  "not_exercised"/"not_recorded" strings (`:934-940`).
- CODE fact: the nine `cases` are evaluated against hard-coded fixture identifiers:
  candidate ids `"deferred"`, `"unknown-source"`, `"current"`, `"applied-unlinked"`
  (`:708-709`, `:753-764`) and assessment case names `"current_success"`,
  `"late_result_for_older_content"` and two more (`:235`, `:247-250`, `:726`). A
  scenario with other ids cannot pass `local_unranked_fallback`.
- Entry point: `python -m ats_worker.preselection.rehearsal_cli --scenario <p>
  --assessment-fixture <p> --pool-fixture <p> --output <p>`
  (`rehearsal_cli.py:25-35`); writes the report JSON to `--output` (`:51-52`) and
  prints "synthetic rehearsal report written" (`:57`).
- Network/model/DB: none.

### 1.13 ranking/__init__.py (0 lines) and ranking/native.py (358 lines)

- CODE: a pure validator for two JSON shapes. (a) A question set
  `{version, questions[]}` (`native.py:22`), each question `{id, type,
  instructions}` plus `criteria` for `choice` (object key -> description) and
  `score` (ordered list of labels), none for `noul` (`:141-172`).
  (b) A provider response `{model, answers, [id], [provider], [usage]}`
  (`:199-201`) whose answers must match the question ids exactly (`:209-211`) and,
  per type: `noul` = a number in [0,1] (`:218-224`); `choice` = a criteria key
  plus a complete probability distribution summing to 1 +/- 0.02 and a confidence
  in [0,1] (`:225-243`, `:182-189`); `score` = a number in
  [0, len(criteria)-1] plus an exact legend, distribution and confidence
  (`:244-261`). Usage/cost fields are validated (`:327-358`).
  Two further functions wrap/verify a response with hashes for a "journal"
  (`:267-324`).
- It computes no ordering, rank, tier or comparison between postings. See
  question 3.
- Network/model/DB/files: none.
- Entry point: imported by `ats_worker/jev.py:30`.

### 1.14 apps/worker/tools/*.py

See question 9 for one-liners. Detail that matters here:

- `tools/screen_eval.py` (388 lines). CODE: `run_live` (`screen_eval.py:243-299`)
  builds the production screener through `run.make_screener` (`:260-262`) with the
  backend from `SCREEN_BACKEND` or `run.DEFAULT_SCREEN_BACKEND` (`:244`), draws
  each corpus row K=3 times through `screening.engine.screen_posting` with a fixed
  eval candidate (`:61-65`, `:273-275`), and exits 0 iff no gated row whose
  labeled fact is "no bar" was disqualified in any draw (`:163`, `:169-180`,
  `:299`). Inputs: `apps/worker/eval/screen_golden.jsonl` (`:48`, `:231-240`) and
  env `SCREEN_BACKEND`, `OLLAMA_MODEL`, `SCREEN_MODEL`, `OLLAMA_NUM_CTX`,
  `SCREEN_EVAL_OUT` (`:53`, `:244-259`). Output: the report on stdout and in
  `apps/worker/eval/last_screen_run.md` or `$SCREEN_EVAL_OUT` (`:53`, `:292-293`).
  Model calls: yes in live mode (whatever backend is selected; default local
  Ollama). DB: none.
  CLAIM vs CODE: the docstring calls `--selftest` "free, hermetic"
  (`:29`, `:302`), and `docs/EVALUATION.md:44-45` says a fresh clone cannot run
  `eval-screen` "beyond `--selftest`". But `selftest()` calls `load_golden()`
  (`:346`) which reads the corpus file (`:233`), and that directory is gitignored
  (`.gitignore:43`) and denied by the privacy guard (`tools/check_privacy.mjs:24`).
  `apps/worker/eval/` does not exist in this worktree. Not executed (audit rule);
  by reading, the hermetic assertions `:305-343` run and then `:346` raises on a
  clone without the private corpus.
  CLAIM vs CODE: the docstring says the corpus is "real postings, EXCERPTS only
  (the repo is public)" (`:25-26`); the corpus is not in the repo
  (`.gitignore:40-43`).
  LEGACY wording: "a MISS costs one paid fit call" (`:15`) and the report heading
  "each costs one paid fit call" (`:211`) refer to the removed fit scorer.

- `tools/backfill_descriptions.py` (183 lines). CODE: for the selected boards,
  re-fetches the board through `ats_worker.fetch.fetch_company`
  (`backfill_descriptions.py:36`, `:90-91`) - a network call that happens in
  dry-run mode too - and, when the fresh description is at least `min_gain` times
  longer (`:106`), executes `UPDATE job_postings SET description = ? WHERE id = ?`
  only under `--apply` (`:111-117`).
  CODE fact: the UPDATE touches `description` only. It does not update
  `source_content_hash`, `source_content_revision` or `source_content_changed_at`,
  which the schema defines as derived from the description
  (`apps/web/prisma/schema.prisma:62-64`), whereas the worker's own content
  replacement path updates all four together (`ats_worker/db.py:751-771`).
  CLAIM vs CODE: constant `TEASER_MEDIAN_CHARS = 1500` is described as "the same
  threshold `pipeline._log_board_health` marks boards with" (`:39-41`), but
  `_teaser_boards` compares it against `AVG(LENGTH(...))`, a mean (`:54-58`).
  LEGACY wording: "665 of these rows already hold a paid fit verdict", "Re-scoring"
  (`:11-14`), the comment "score/score_detail/pipeline_status are deliberately
  untouched" (`:112`) - there is no `score` column in the schema
  (`schema.prisma:42` has only `score_detail`), and the fit scorer is removed.

### 1.15 Repo-root tools/

- `tools/check_privacy.mjs` (72 lines): lists `git ls-files` (`:65`) and fails if a
  tracked path matches a deny rule (`:16-28`) unless it ends `.example` or is a
  `README.md` (`:29`). `--self-test` checks the rules against literal paths
  (`:37-63`). No network.
- `tools/check_schema_drift.mjs` (60 lines): parses model/field names from
  `apps/web/prisma/schema.prisma` (`:14-34`) and table/column names from
  `apps/worker/tests/fixtures/schema.sql` (`:15`, `:36-45`) and fails on any name
  difference (`:47-59`). Names only, no types (`:6-7`).

### 1.16 Makefile targets that invoke the zone

- `eval-screen` -> `cd apps/worker && PYTHONPATH=. python3 tools/screen_eval.py`
  (`Makefile:65-66`).
- `check-schema` -> `node tools/check_schema_drift.mjs` (`Makefile:68-69`).
- `check-privacy` -> `node tools/check_privacy.mjs` (`Makefile:71-72`).
- No Makefile target references `preselection`, `ranking`,
  `backfill_descriptions.py` or any `preselection_*.py` tool
  (grep of `Makefile` for `tools/|preselection|ranking|backfill`: lines 65-72 only).
- CI: `.github/workflows/ci.yml:39` and `:41` run the two root .mjs guards. The
  worker job runs the whole pytest suite with coverage (`ci.yml:69`), which
  includes the zone tests; coverage `source = ["ats_worker"]`
  (`apps/worker/pyproject.toml:17`) so `preselection/` and `ranking/` count toward
  the `fail_under = 84` gate (`pyproject.toml:28`), and the comment says "The
  uncovered remainder is mostly preselection/shadow.py and mcp/server.py"
  (`pyproject.toml:27`).

---------------------------------------------------------------------------------

## 2. Runtime reachability

### 2.1 Every import into the zone from outside the zone (non-test)

| importer path:line | names imported | used for |
|---|---|---|
| `apps/worker/ats_worker/jev.py:30` | `JevContractError`, `jev_question_set_from_value`, `validate_jev_response` from `.ranking.native` | pack validation in `_pack` (`jev.py:81-83`); response validation in `assess` (`jev.py:202-204`); reading `native.answers[*].question_id/.value` (`jev.py:208`) |
| `apps/worker/tools/preselection_evaluation.py:18-22` | `EvaluationValidationError`, `build_evaluation_report`, `load_evaluation_text` from `preselection.evaluation` | CLI report |
| `apps/worker/tools/preselection_evaluation.py:23` | `AttemptJournal`, `ShadowIntegrityError` from `preselection.shadow` | load the journal file |
| `apps/worker/tools/preselection_replay.py:21-27` | `ReplayValidationError`, `build_replay_report`, `build_snapshot_replay_report`, `load_pool_text`, `load_snapshot_text` from `preselection.replay` | CLI report |
| `apps/worker/tools/preselection_profile.py:15-19` | `ProfileValidationError`, `load_profile`, `render_profile` from `preselection.profile` | CLI validate/render |

That is the complete list. A grep for the strings `preselection` and `ranking` in
`apps/worker/ats_worker` and `apps/worker/tools` outside the zone returns only the
lines above. No Makefile, YAML, TOML, JSON, shell or Docker file references the
packages (the only non-.py hits are `apps/worker/pyproject.toml:27` (a comment), a
fixture string, and the two web test files in 1.11).

### 2.2 Imports inside the zone

| importer path:line | imports |
|---|---|
| `preselection/__init__.py:3-9` | `preselection.profile` (5 names) |
| `preselection/extraction.py:11` | `preselection.profile.CandidateProfile` |
| `preselection/replay.py:23-29` | `preselection.profile` (`CandidateProfile`, `ProfileValidationError`, `PROFILE_RENDERER_VERSION`, `profile_from_value`, `render_profile`) |
| `preselection/shadow.py:33-39` | `preselection.extraction` (5 names) |
| `preselection/shadow.py:40` | `preselection.profile` (`CandidateProfile`, `render_profile`) |
| `preselection/shadow.py:41-47` | `preselection.questions` (5 names) |
| `preselection/shadow.py:25-26` (TYPE_CHECKING) and `:2265` (function-local) | `preselection.evaluation` (`EvaluationInput`, `verified_execution_inputs`, `EvaluationValidationError`) |
| `preselection/evaluation.py:20` | `preselection.shadow` (`AttemptJournal`, `AttemptRecord`, `RunBinding`) |
| `preselection/rehearsal.py:14` | `.view` (`VIEW_SCHEMA_VERSION`, `project_assessment_view`) |
| `preselection/rehearsal.py:15-20` | `.review_batch` (`SCHEMA_VERSION`, `build_review_batch`, `page_review_batch`, `revalidate_review_batch`) |
| `preselection/rehearsal_cli.py:11` | `.rehearsal` (`MAX_FIXTURE_BYTES`, `RehearsalError`, `run_synthetic_rehearsal`) |
| `preselection/review_batch_cli.py:11-17` | `.review_batch` (5 names) |
| `preselection/view_cli.py:12` | `.view.project_assessment_view` |

`ranking/native.py` imports stdlib only (`native.py:7-14`). No module in
`preselection/` imports `ranking`, and `ranking/native.py` imports nothing from
`preselection/`. The two packages are disjoint in code.

Two clusters inside `preselection/` that do not import each other:
(A) profile, questions, extraction, shadow, evaluation, replay;
(B) review_batch, view, rehearsal and the three CLIs.

### 2.3 Test importers (counted separately)

13 worker test files import or spawn the zone:
`tests/test_preselection_shadow.py:15-19, 1529`,
`tests/test_preselection_import_boundary.py:43-48, 116`,
`tests/test_preselection_profile.py:8`,
`tests/test_preselection_extraction.py:6, 12`,
`tests/test_preselection_questions.py:7`,
`tests/test_preselection_evaluation.py:14, 20-21, 788`,
`tests/test_preselection_shadow_evaluation_integration.py:11-15, 608, 630`,
`tests/test_preselection_replay.py:10-11, 24`,
`tests/test_preselection_rehearsal.py:11, 18-19, 366-367`,
`tests/test_preselection_view.py:12, 150-151`,
`tests/test_review_batch.py:11, 648, 845-846`,
`tests/test_ranking_native.py:10`,
`tests/test_backfill_descriptions.py:20-26` (loads the tool by path).
Plus 2 web Jest files that spawn `view_cli` (see 1.11).
`tools/screen_eval.py` has no test (grep `screen_eval` in `apps/worker/tests`: no hit).

### 2.4 Module-by-module reachability

Static closure results (AST over `ats_worker/`, top-level vs function-local):

- `ats_worker.run`: top-level closure contains `ats_worker.jev`,
  `ats_worker.ranking`, `ats_worker.ranking.native`
  (`run.py:29` -> `jev.py:30`). Contains no `preselection` module.
- `ats_worker.pipeline`: same, via `pipeline.py:31` (`from .jev import JevError`).
- `ats_worker.mcp.server`: top-level closure contains none of jev, ranking,
  preselection. With function-local imports included, jev/ranking become
  reachable through two nested lazy imports:
  `mcp/server.py:15` -> `mcp/read_repository.py:909` (`from .. import profile`,
  inside `get_candidate_profile`) -> `profile.py:252` (`from . import jev`, inside
  `_same_pack`). `_same_pack` is called only from `seed_values`
  (`profile.py:326-327`), and only when `jev_texts` is supplied; the MCP method
  uses `profile.from_row`, `profile.default_packs` and `profile.JSON_FIELDS`
  (`mcp/read_repository.py:917, 924, 925`) and does not call `seed_values`.
- `ats_worker.migrate_profile` (`:30`) and `ats_worker.migrate_evaluate_once`
  (`:40` -> pipeline) also load jev -> ranking.native at import.
- `ats_worker.doctor`: none.

| module | live worker pass | MCP server | offline CLI / tool | tests only |
|---|---|---|---|---|
| `ranking/native.py` | YES (import at start; called from `jev.py:81, 202`) | no at runtime (only through an uncalled nested lazy import, above) | no | also `tests/test_ranking_native.py` |
| `preselection/__init__.py` | no | no | yes (side effect of any CLI/tool import) | - |
| `preselection/profile.py` | no | no | `tools/preselection_profile.py`, and via replay/shadow/evaluation tools | - |
| `preselection/replay.py` | no | no | `tools/preselection_replay.py` | - |
| `preselection/evaluation.py` | no | no | `tools/preselection_evaluation.py` | - |
| `preselection/shadow.py` | no | no | only the journal read side (`AttemptJournal.load`/`from_json`/`to_json`, record fields, `RunBinding`), via `tools/preselection_evaluation.py:34` and `evaluation.py:1164-1284, 1388` | `run_shadow_assessment`, `run_jd_extraction` and all execution code: tests only |
| `preselection/questions.py` | no | no | imported transitively (shadow) by `tools/preselection_evaluation.py`; no function of it is called on that path | functions: tests only |
| `preselection/extraction.py` | no | no | imported transitively (shadow); no function called on the tool path | functions: tests only |
| `preselection/review_batch.py` | no | no | `python -m ...review_batch_cli`, `...rehearsal_cli` | - |
| `preselection/review_batch_cli.py` | no | no | `python -m` only | spawned by `tests/test_review_batch.py` |
| `preselection/view.py` | no | no | `python -m ...view_cli`, `...rehearsal_cli` | - |
| `preselection/view_cli.py` | no | no | `python -m` only | spawned by worker and web tests |
| `preselection/rehearsal.py` | no | no | `python -m ...rehearsal_cli` | - |
| `preselection/rehearsal_cli.py` | no | no | `python -m` only | spawned by `tests/test_preselection_rehearsal.py` |

No test enforces the direction "runtime does not import preselection". The
existing boundary test checks the opposite direction (preselection does not import
`ats_worker.score`, `ats_worker.fit_profile`, `ats_worker.prompts`,
`ats_worker.run`; `tests/test_preselection_import_boundary.py:17-22`); two of
those four module names no longer exist in `ats_worker/`.

CLAIM check: `ats_worker/preselection/README.md:5-7`, `docs/SPEC.md:775-777` and
`apps/worker/README.md:141-143` say nothing on the production path imports
`preselection/`. The grep and the closure agree.

---------------------------------------------------------------------------------

## 3. ranking/native.py

### 3.1 Public names (all in `apps/worker/ats_worker/ranking/native.py`)

| name | line | used at runtime by jev.py? |
|---|---|---|
| `JevContractError` | 17 | yes: imported `jev.py:30`, caught `jev.py:204` |
| `NATIVE_JEV_CONTRACT` | 24 | no (only the two journal functions and `tests/test_ranking_native.py:91`) |
| `NativeJevQuestion` (dataclass) | 28 | indirectly: constructed at `native.py:162, 170, 172`; fields `id`, `question_type`, `choice_criteria` read at `jev.py:81-83` |
| `NativeJevQuestion.as_dict` | 35 | no (journal functions only) |
| `NativeJevQuestion.wire_value` | 47 | no |
| `NativeJevQuestionSet` (dataclass) | 60 | indirectly: returned at `native.py:173`; `.questions` read at `jev.py:81` |
| `NativeJevQuestionSet.as_dict` | 64 | no (journal functions only) |
| `NativeJevQuestionSet.canonical_json` | 67 | no |
| `NativeJevQuestionSet.sha256` | 73 | no (journal functions only: `native.py:280, 301, 303, 307`) |
| `NativeJevQuestionSet.wire_map` | 76 | no (only `tests/test_ranking_native.py:84`) |
| `ValidatedNativeJevAnswer` (dataclass) | 81 | indirectly: built at `native.py:221-222, 239-241, 253-260`; `.question_id` and `.value` (`native.py:92-100`) read at `jev.py:208` |
| `ValidatedNativeAssessment` (dataclass) | 104 | indirectly: returned `native.py:264`; `.answers` read at `jev.py:208` |
| `jev_question_set_from_value` | 128 | yes: `jev.py:81`, `jev.py:202` |
| `validate_jev_response` | 192 | yes: `jev.py:202` |
| `native_jev_journal_payload` | 267 | no (tests only) |
| `validate_native_jev_journal_payload` | 286 | no (tests only) |

Private helpers: `_ID_RE` 21, `_SET_KEYS` 22, `_COMMON_QUESTION_KEYS` 23, `_text` 108,
`_number` 116, `_object` 176, `_probability_distribution` 182,
`_validate_native_usage` 327 (called at `native.py:263`).

Grep used: `grep -rnE "JevContractError|jev_question_set_from_value|validate_jev_response|native_jev_journal_payload|validate_native_jev_journal_payload|NATIVE_JEV_CONTRACT|NativeJevQuestion|NativeJevQuestionSet|ValidatedNativeJevAnswer|ValidatedNativeAssessment|wire_map|wire_value|_validate_native_usage" --include=*.py apps/worker`
- hits outside `native.py`: `jev.py:30, 81, 202, 204` and `tests/test_ranking_native.py` only.

Unused at runtime: `NATIVE_JEV_CONTRACT`, `native_jev_journal_payload`,
`validate_native_jev_journal_payload`, and the methods `as_dict` (x2),
`canonical_json`, `sha256`, `wire_map`, `wire_value`. About 90 of the 358 lines
(`native.py:35-56` partly, `:64-77`, `:267-324`).

Which runtime paths call it:

- `jev.inputs_from_texts` -> `_pack` -> `jev_question_set_from_value`
  (`jev.py:104-110`, `:78-86`), called from `run._triage_inputs` (`run.py:430`)
  on both JEV backends (`run.py:381`, `:403`), from `run._profile_for_pass`
  (`run.py:451`) and from `migrate_profile.py:110`.
- `jev.assess` (native OpenRouter backend only) -> `validate_jev_response`
  (`jev.py:202-203`). The `JEV_BACKEND=extract` path (`jev.assess_extract`,
  `jev.py:278-296`) does not call `validate_jev_response`; it has its own
  `_checked_answers` (`jev.py:265-275`) and `answer_schema` (`jev.py:253-262`).

Duplicated logic between the two files: `jev._wire` (`jev.py:117-118`) builds the
same id -> {type, instructions, criteria} map as `NativeJevQuestionSet.wire_map`
(`native.py:76-77`); `jev.enc` (`jev.py:54-55`) is the same canonical
`json.dumps` call as `NativeJevQuestionSet.canonical_json` (`native.py:67-70`);
the pack hash in `JevInputs.policy_sha` (`jev.py:72-75`) is computed over the raw
pack dict, not through `NativeJevQuestionSet.sha256` (`native.py:73-74`).

### 3.2 Does anything in it compute an ordering, score, tier or rank?

No. The word "score" in this file is one of three JEV answer types
(`native.py:142`): the validator checks that a `score` answer is a number in
`[0, len(criteria)-1]` (`:244`) with a matching legend (`:245-248`). It never
compares two postings, sorts, or derives a number. The words "rank", "tier",
"order" (as ordering of postings) do not occur in the file.

What reaches storage: `jev.assess` keeps only `question_id -> value` per answer
(`jev.py:208`) and returns `{"result": {"policy_c": ..., "yoe": ...}}`
(`jev.py:210-211`); the validated `probabilities` and `confidence` are discarded.
The verdict is decided from two `choice` answers only (`jev.py:137-143`, `:209`).
The two committed default packs declare one `choice` question each
(`ats_worker/triage_packs/preference-pack.json:5-6`,
`ats_worker/triage_packs/yoe-pack.json:5-6`), so the `score` and `noul` branches
are exercised at runtime only if an operator stores a custom pack that declares
such a question; in that case its numeric value would be stored inside
`job_jev_assessments.result_json` (`ats_worker/db.py:587-600`).

### 3.3 Why does a keep/skip contract live under "ranking"?

The code does not say. Evidence available:

- `ranking/__init__.py` is empty; `native.py` is the only module the package has
  ever contained (`git log --name-status -- apps/worker/ats_worker/ranking`: one
  commit, `fbba2c2`, adding both files).
- The module docstring describes it as "Native OpenRouter System One JEV question
  and response contracts" and says "It does not adapt them to the generic
  explanation/evidence contract used by other shadow transports."
  (`native.py:1-5`). That sentence, the two `*_journal_payload` functions
  (`:267-324`) and their error strings ("differs from the invocation" `:304`,
  "differs from the frozen evaluation" `:309`) are written in the vocabulary of
  `preselection/shadow.py` (transport, journal, frozen evaluation), but no code
  connects the two: nothing in `preselection/` imports `ranking`.
- The introducing commit message (`fbba2c2`, 2026-11-17, "feat(jev): keep/skip
  filter after the screen...") states: "Ranking within the kept set was measured
  and dropped (#135): it tied publication-time order."
- Docs: `docs/SPEC.md:985-986` "Ranking within `keep` was measured and rejected";
  `docs/SPEC.md:1005` cites `ranking/native.py` as the pack validator.

So the package name describes an abandoned purpose; the surviving content is a
contract validator used by the keep/skip stage. This is an inference from the
history and docs, not something stated in the code.

---------------------------------------------------------------------------------

## 4. Vocabulary of ordering / recommending

### 4.1 In the zone

| term (where) | what the code computes | persisted to DB? | over MCP? | in web? |
|---|---|---|---|---|
| `priority_order` (`review_batch.py:43, 193, 424-425, 431-437`) | nothing: a caller-supplied integer on each fixture candidate; used as a sort key | no (only in the CLI `--state` JSON, `review_batch_cli.py:27-31`) | no | no |
| bucket / slot category `ranked` (`review_batch.py:30, 428, 818`) | "passed every gate and has a priority" classification; `_ranked_sequence` (`:493-508`) orders it: aged rows, then role coverage, then `priority_order` | no | no | no |
| policy `k`, `ranked_slots`, `audit_slots`, `unresolved_slots` (`review_batch.py:31-37, 141, 153`) | fixed batch size and its split (a top-K) | no | no | no |
| `greedy_role_coverage` (`review_batch.py:449-469`) | greedy pick by sum of 1/frequency over uncovered role ids | no | no | no |
| `uniform_audit_sample` (`review_batch.py:472-483`) | seeded random sample from the rows below the ranked cut | no | no | no |
| `oldest_first` (`review_batch.py:440-446`) | sort by `first_eligible_at` | no | no | no |
| `priority_rank` (`evaluation.py:75, 108, 564-568, 604-614`) | nothing: a caller-supplied integer per assessment outcome; selection is `rank <= budget` (`:706-707`, `:877-878`) | no (stdout report only) | no | no |
| `budgets` (`evaluation.py:50, 326`; `replay.py:653-659`) | top-N per daily pool sizes for the recall tables | no | no | no |
| `baseline_orders`: `recency`, `role_coverage`, `daily_brief` (`evaluation.py:447-517`) | supplied orders; the first two are recomputed and must match | no | no | no |
| `top_budget_stability` / `*_top_budget_jaccard` (`evaluation.py:850-898, 1354`) | Jaccard overlap of the selected set between draws | no | no | no |
| `selection_policy_version` (`evaluation.py:45, 288, 1383`) | an opaque label echoed in the report | no | no | no |
| `_recency_order` (`replay.py:510-511`), `_role_coverage_order` (`replay.py:514-549`) | deterministic baseline orders over a frozen pool | no | no | no |
| `_stable_split` sort (`replay.py:489-495`) | orders groups by seeded hash to assign dev/held-out | no | no | no |
| `list_unranked_candidates`, `max_unranked_candidates` (`rehearsal.py:35, 99, 181, 415-423`) | candidate records sorted by `candidate_id` | no | no | no |
| `"ranking_enabled": False` (`rehearsal.py:765, 911`) | a constant in the report | no | no | no |
| `"recommendations_ready"` (`rehearsal.py:917`) | equals `revalidation_complete` | no | no | no |
| component `score` 0..100 (`view.py:282-288, 302`) | nothing: validated and passed through from the supplied synthetic snapshot | no | no | rendered as "`{score} / 100`" by `apps/web/src/components/preselection/AssessmentPanel.tsx:78`, a component no page imports |
| JEV answer type `score` (`native.py:142, 163-170, 244-261`) | validates an ordinal answer; see 3.2 | only if a custom pack asks such a question (then inside `job_jev_assessments.result_json`) | not by the list/detail queries I grepped (`mcp/read_repository.py:1238, 1350` select `reasons_json`, not `result_json`; `job_jev_assessments` is not in the generic record table map `ENTITY_KEYS`, `mcp/read_repository.py:59-67`) | not determined (other zone) |
| `confidence`, `probabilities` (`native.py:182-189, 229, 235-237`) | validated, then dropped by `jev.py:208` | no | no | no |
| `threshold_years` (`extraction.py:264, 343-345`) | compares a JD minimum-years fact to a caller threshold; yields exclude/not_excluded/unresolved | no | no | no |
| "fit score" (`shadow.py:900-901`) | a prohibition inside the assessment system prompt | - | - | - |
| "re-score", "paid fit verdict", "paid fit call" (`tools/backfill_descriptions.py:11-14, 112, 176-178`; `tools/screen_eval.py:15, 211`) | legacy wording about the removed fit scorer; no code | - | - | - |
| `_degree_rank` (`tools/screen_eval.py:81-82`) | compares degree levels (bachelor < master < phd) for a hard requirement; not a posting order | - | - | - |
| "match" | only in the sense "equals / does not match" in error strings, and `_application_match` (`review_batch.py:315-337`) = confirmed-application identity match | no | no | no |
| `tier`, `shortlist`, `top_k`, `selector`, `best` | no occurrence in the zone | - | - | - |

Summary fact: no code in the zone derives an order or a number from model output.
Every rank-like value (`priority_order`, `priority_rank`, component `score`) is an
input supplied by a fixture or manifest. No code in the repository produces those
inputs (grep for `priority_rank|priority_order` outside
`preselection/evaluation.py`, `preselection/review_batch.py`, tests and fixtures:
no hit). The only orderings computed are deterministic (recency, role coverage,
oldest first, supplied priority, seeded hash/random).

### 4.2 Elsewhere in apps/ (reported, not inventoried)

- `apps/worker/ats_worker/mcp/server.py:97`, inside the `_DAILY_BRIEF` prompt
  (`:88`): "Rank by the actual day-to-day work against what the operator has told
  you they want." An instruction to the AI client; no server-side computation.
- `apps/web/src/lib/application-match.ts:4-13, 97, 112` and
  `apps/web/src/lib/link-actions.ts:59-66`: `MatchTier` 1|2|3 and `rankPostings`
  order candidate postings for linking an application to a posting ("best first").
  Same words, unrelated to job fit. Also `apps/worker/ats_worker/mcp/server.py:457-459`.
- `apps/worker/ats_worker/screening/location.py:6-16`: "Evidence tiers" A/B for
  location tokens.
- Degree "rank": `ats_worker/screening/engine.py:13, 408-412, 629-630`,
  `ats_worker/profile.py:35, 57-58`, `apps/web/src/lib/candidate-profile.ts:160-161`,
  `apps/web/src/lib/constants.ts:27-28`.
- `apps/web/src/lib/activity-actions.ts:68, 98-103`: `rank` is a tie-break integer
  for the activity feed sort.
- `ats_worker/db.py:335-337`: "the writers rank" = precedence between two writers
  of `feed_unresolved`.
- "score": legacy column `job_postings.score_detail` and `pipeline_status`
  value `scored` (`apps/web/prisma/schema.prisma:42-43`), read in
  `ats_worker/mcp/read_repository.py`, `ats_worker/source_lifecycle.py:32`,
  `apps/web/src/lib/score-detail.ts`, `apps/web/src/components/JobDetailModal.tsx`;
  `ScoreError` exception class in `ats_worker/screening/errors.py`,
  `backends.py`, `engine.py`; "unscored" refresh in `ats_worker/db.py`,
  `pipeline.py`, `run.py`; `apps/web/src/lib/application-match.ts` title
  similarity `score`.
- "recommended": `apps/web/src/components/Onboarding.tsx:31, 39` (a setup step).
- `shortlist`, `top_k`: no occurrence in `apps/worker/ats_worker` or `apps/web/src`
  (non-test).

---------------------------------------------------------------------------------

## 5. Terms that exist elsewhere with a possibly different meaning

| term | meaning in this zone (defining lines) | meaning elsewhere (lines) | same? |
|---|---|---|---|
| profile / `CandidateProfile` | A versioned JSON document of free-text blocks: `schema, version, as_of, status(draft/approved), background[{id,text}], preferences[{id,text}]`; identity = sha256 of canonical JSON (`preselection/profile.py:30-55, 58`). Loaded from a file path (`:155`). | A dataclass over the single DB row `candidate_profile` with structured fields: title filters, locations, work authorization, education, experience, target roles, custom packs, integer `version` (`ats_worker/profile.py:82-99`; `schema.prisma:227-249`). Loaded from SQLite (`ats_worker/profile.py:238`). Third use: `profile_text` = the preference context string sent to JEV (`ats_worker/jev.py:63-67, 11-12`), read from legacy file `profile-binding.json` (`jev.py:96`). Fourth: web `lib/candidate-profile.ts`. | NO. Two classes with the identical name `CandidateProfile` and no shared code. |
| profile `version` | a string like a semver, regex-checked (`preselection/profile.py:61, 121-123`) | an integer bumped on every change (`schema.prisma:244`) | NO |
| evaluation | An offline measurement run: a frozen manifest of labeled items, baseline orders and assessment outcomes, reported as recall/precision/cost (`preselection/evaluation.py:1-5, 114-121, 1148`). | "evaluation window" = the 7-day period in which a posting may be screened/triaged once (`ats_worker/pipeline.py:18-20, 729-733`); `verdict = not_evaluated` (`schema.prisma:44`); `migrate_evaluate_once.py`. Also `docs/EVALUATION.md` = which check a change owes. | NO |
| assessment | (a) `ValidatedAssessment` = typed answers + free-text explanation from the shadow path (`preselection/questions.py:120-123`); shadow stage name `assess` (`shadow.py:1084`). (b) `AssessmentOutcome` = one manifest row with status, rank, answers (`evaluation.py:99-110`). (c) "assessment snapshot/view" = components with 0..100 scores and identity freshness (`view.py:308-364`). (d) candidate fields `assessment_state`, `assessment_version` in a review-batch fixture (`review_batch.py:40-41, 412-417`). (e) `ValidatedNativeAssessment` = validated JEV answers (`ranking/native.py:103-105`). | `job_jev_assessments` table = one keep/skip verdict per posting (`schema.prisma:97-119`); `jev.assess` (`ats_worker/jev.py:186`); `source_lifecycle.assessment_freshness`, `assessment_input_hash`, `has_fit_assessment` (`ats_worker/source_lifecycle.py:22, 32, 59`); legacy `score_detail.assessment` (`schema.prisma:42`). | NO. At least five in-zone senses; only (e) is the runtime JEV sense. |
| extraction / extract | An LLM stage `extract_jd` that returns quoted JD facts with character offsets (`preselection/extraction.py:149`; `shadow.py:883, 1006-1007`); arm name `extracted`, variant `extract`. | The screen provider seam `extract(prompt, schema) -> dict` (`ats_worker/screening/engine.py:106, 225-245`; `backends.py:55-83`); `JEV_BACKEND=extract` = "send the JEV packs through the screen provider" (`ats_worker/run.py:66`; `jev.py:214-296`); fetch recipe `extract` spec (`ats_worker/fetch/_recipe.py:136`). | NO |
| shadow | The default-off assessment path with injected transport and attempt journal (`preselection/shadow.py:1-5`). | Not used elsewhere as a concept (only `ranking/native.py:4` mentions "other shadow transports"). | zone-only |
| rehearsal | A fixture-only end-to-end dry run that composes view + review batch (`preselection/rehearsal.py:1-5, 481`). | none | zone-only |
| replay | (a) Recomputing deterministic baselines over a frozen pool (`preselection/replay.py:1-11`). (b) In review_batch: re-reading a persisted batch state ("replay state", `review_batch_cli.py:24, 31, 35`; README "review-batch replay"). | none | two in-zone senses |
| review batch | A frozen list of K slots (ranked/audit/unresolved) chosen from a synthetic pool (`preselection/review_batch.py:803-908`). | none (the product has no batch concept; MCP `list_jobs` pages the live table) | zone-only |
| questions / question set | `QuestionSet`: `{version, questions:[{id, prompt, type: enum/multi_enum/number, ...}]}` (`preselection/questions.py:17-24, 50-53`). | `NativeJevQuestionSet`: `{version, questions:[{id, type: choice/noul/score, instructions, criteria}]}` (`ranking/native.py:22-23, 59-62, 142`); this is what the runtime calls a "pack". | NO. Same envelope keys, different question schema, no shared code. |
| packs | Not a term in `preselection/`. In `ranking/native.py:18` "question pack" = a native question set. | `candidate_profile.custom_packs` (`schema.prisma:242`), `ats_worker/triage_packs/*.json`, `profile.default_packs` (`ats_worker/profile.py:143-146`), `jev._pack` (`ats_worker/jev.py:78-86`). | same meaning as native question set |
| view | `project_assessment_view` = a bounded display projection of a synthetic snapshot (`preselection/view.py:308`); scope string `synthetic_assessment_view` (`:17`). | `apps/web/src/lib/assessment-view.ts` consumes exactly this shape (question 8). No MCP or DB view. | same (zone + its web mirror) |
| journal | `AttemptJournal`: JSON file of provider attempts (`preselection/shadow.py:435-441`). `native_jev_journal_payload` wraps a JEV response "for a journal" (`ranking/native.py:267-283`) but is never written to an `AttemptJournal`. | none | two unconnected uses |
| candidate | In `review_batch.py` / `rehearsal.py` a "candidate" is a job posting that is a candidate for review (`review_batch.py:38-45`, `candidate_id`). | In the worker and schema, "candidate" is the job seeker (`candidate_profile`, `screen_candidate()`, `CANDIDATE` in `tools/screen_eval.py:61`). In `shadow.py` "candidate_context" is the job seeker (`shadow.py:1068`). | NO, and the two senses coexist inside the zone. |
| budget | (a) top-N selection size (`evaluation.py:50`; `replay.py:653`); (b) attempt/time/cost ceilings (`shadow.py:66, 303-324`). | worker `--jev-limit`, `--jev-max-usd`. | mixed |
| YOE / `yoe_state` | `evaluate_required_yoe` -> `exclude/not_excluded/unresolved` from extracted facts (`extraction.py:260`); fixture field `yoe_state` in `pass/exclude/...` (`review_batch.py:410-423`). | JEV question `required_yoe_for_candidate` with skip keys `three_plus`, `above_candidate` (`ats_worker/jev.py:39, 134`). | DIFFERENT implementations of the same idea (a required-experience bar); no shared code. |

---------------------------------------------------------------------------------

## 6. Database and file-based state

### 6.1 Tables and columns touched by the zone

Only one zone file opens SQLite: `apps/worker/tools/backfill_descriptions.py`
(grep `sqlite3|\.execute\(|SELECT |INSERT |UPDATE |DELETE |CREATE |ALTER |DROP |PRAGMA`
over `ats_worker/preselection/*.py ats_worker/ranking/*.py tools/*.py`: hits in this
file only).

| statement | path:line | tables / columns |
|---|---|---|
| `SELECT source, slug, name, recipe FROM watched_companies [WHERE slug = ?]` | `tools/backfill_descriptions.py:45-47` | read `watched_companies.source, slug, name, recipe` |
| `SELECT company_slug, COUNT(*), AVG(LENGTH(COALESCE(description,''))) FROM job_postings GROUP BY 1` | `tools/backfill_descriptions.py:54-56` | read `job_postings.company_slug, description` |
| `SELECT id, source, external_id, LENGTH(COALESCE(description,'')) FROM job_postings WHERE company_slug = ? [AND id IN (...)]` | `tools/backfill_descriptions.py:70-77` | read `job_postings.id, source, external_id, description, company_slug` |
| `UPDATE job_postings SET description = ? WHERE id = ?` (only with `--apply`) | `tools/backfill_descriptions.py:114-115` | WRITE `job_postings.description` |
| `SELECT DISTINCT company_slug FROM job_postings WHERE id IN (...)` | `tools/backfill_descriptions.py:143-145` | read `job_postings.company_slug, id` |

Connection: `sqlite3.connect(args.db)` (`:137`), default
`apps/web/prisma/applications.db` (`:38`).

All columns above exist in `apps/web/prisma/schema.prisma` (`job_postings` `:32-70`,
`watched_companies` `:150-172`).

- DDL (CREATE / ALTER / DROP): none anywhere in the zone.
- Tables not in schema.prisma: none referenced.
- `preselection/*`, `ranking/native.py`, `tools/preselection_*.py` and
  `tools/screen_eval.py` open no database. `tools/screen_eval.py` calls the screen
  engine in memory and its docstring says "READ-ONLY, never writes the DB"
  (`screen_eval.py:2`); no sqlite import in the file.
- Indirect, through the runtime user of `ranking/native.py`: validated answer
  values end up in `job_jev_assessments.result_json` and the derived verdict in
  `job_jev_assessments.verdict` / `reasons_json`; the write itself is
  `ats_worker/db.py:587-600` (other zone).
- `tools/check_schema_drift.mjs` reads the schema files as text
  (`check_schema_drift.mjs:14-15`), not a database.
- Names that look like DB columns but are fixture fields only: `source_revision`,
  `content_revision`, `content_identity`, `source_state`, `assessment_state`,
  `eligibility_state`, `yoe_state`, `priority_order`, `posting_identity`,
  `requisition_id` (`review_batch.py:38-45`). The schema has
  `source_content_revision`, `source_content_hash`, `source_state`
  (`schema.prisma:55, 62-63`); `source_state` values differ: the fixture uses
  `open|closed|unknown` (`review_batch.py:406`), the schema
  `unknown|available|closed` (`schema.prisma:55`).

### 6.2 File-based state

| artifact | format | read / written by | location | committed? |
|---|---|---|---|---|
| preselection candidate profile | JSON, schema 1 (`preselection/profile.py:58`) | read by `tools/preselection_profile.py:53` (help text names it `candidate_profile.json`, `:38`) | caller path | only a synthetic fixture `tests/fixtures/preselection_profile.synthetic.json` |
| rendered candidate context | text (`preselection/profile.py:168`) | written/compared by `tools/preselection_profile.py:62, 68` | caller path | no |
| frozen pool / frozen snapshot | JSON (`preselection/replay.py:73-91`) | read by `tools/preselection_replay.py:40` | caller path | synthetic fixtures `tests/fixtures/preselection_pool.synthetic.json`, `preselection_snapshot.synthetic.json` |
| evaluation manifest | JSON (`preselection/evaluation.py:33-79`) | read by `tools/preselection_evaluation.py:33` | caller path; docstring says "private local research area" (`tools/preselection_evaluation.py:5`), no path given | synthetic fixture `tests/fixtures/preselection_evaluation.synthetic.json` |
| attempt journal | JSON, `"schema": 4`, mode 0600 (`preselection/shadow.py:457-465, 697-715`) | read by `tools/preselection_evaluation.py:34`. Written by: no non-test code (grep `\.save\(|AttemptJournal\.empty\(` in `ats_worker tools`: no hit) | caller path | none |
| review-batch state | indented JSON of the whole batch (`review_batch_cli.py:27-31`) | `python -m ...review_batch_cli --state` | caller path | none |
| review-batch fixture | JSON (`review_batch.py:269-312`) | CLI `--fixture`, rehearsal `--pool-fixture` | `tests/fixtures/review_batch_contract.json` | yes (synthetic) |
| assessment fixture | JSON (`view_cli.py:17-28`) | `view_cli --fixture`, rehearsal `--assessment-fixture`, web Jest tests | `tests/fixtures/preselection_assessment_contract.json` | yes (synthetic) |
| rehearsal scenario / report | JSON (`rehearsal.py:81-194`, `:805-941`) | `rehearsal_cli` | `tests/fixtures/preselection_rehearsal_scenario.json`; report to `--output` | scenario yes; report no |
| screen eval corpus | JSONL, one row per line, first row `_readme` (`tools/screen_eval.py:231-240`) | `tools/screen_eval.py:48` | `apps/worker/eval/screen_golden.jsonl` | NO: gitignored (`.gitignore:40-43`), privacy-guard denied (`tools/check_privacy.mjs:24`); directory absent in this worktree |
| screen eval report | Markdown (`tools/screen_eval.py:185-226`) | written `:292-293` | `apps/worker/eval/last_screen_run.md` or `$SCREEN_EVAL_OUT` (`:53`) | no (gitignored) |
| private profile-preparation archives | unknown | no code in the repo reads them | `/job_search_profile_*_with_evidence/` (`.gitignore:26-28`, `tools/check_privacy.mjs:26`) | no (gitignored) |

Other synthetic fixtures in `apps/worker/tests/fixtures/` used by zone tests:
`preselection_questions.synthetic.json`, `preselection_yoe_boundaries.synthetic.json`,
`preselection_yoe_extraction.synthetic.json`.

Privacy note on the journal: a successful attempt stores the full provider reply
(`shadow.py:2246`), and replies are only accepted when their evidence quotes equal
verbatim spans of the JD or of the candidate context (`questions.py:209-222`;
`extraction.py:177-180`). So a real journal would contain verbatim JD and profile
text. `tools/preselection_evaluation.py:4` says "This tool reads no job/profile
text"; it does read the journal file (`:34`), though the report it prints uses
only answer values, hashes and counts (`evaluation.py:1132-1145`).

---------------------------------------------------------------------------------

## 7. Dead-code candidates

Grep used (run from `apps/worker`), for each public name N:
`grep -rlw "N" ats_worker tools --include=*.py` (non-test files) and
`grep -rlw "N" tests --include=*.py | wc -l` (test files).

### 7.1 Public functions/classes with no caller outside their own module and tests

| name | defined at | non-test references |
|---|---|---|
| `run_shadow_assessment` | `preselection/shadow.py:2333` | own module only |
| `run_jd_extraction` | `preselection/shadow.py:2290` | own module only (called at `shadow.py:2385`) |
| `build_extraction_invocation`, `build_assessment_invocation` | `preselection/shadow.py:990, 1020` | own module only |
| `SystemClock` | `preselection/shadow.py:101` | own module only; never instantiated outside tests |
| `ShadowLimits`, `CostCeiling`, `JobEnvelope`, `ModelIdentity`, `RetryPolicy`, `ProviderReply`, `ProviderFailure`, `ShadowResult` | `preselection/shadow.py:304, 265, 182, 170, 122, 375, 382, 871` | own module only |
| `AttemptJournal.save`, `.empty`, `.bind_run`, `.aggregate` | `preselection/shadow.py:697, 443, 446, 802` | `bind_run` at `shadow.py:2375`; the rest tests only |
| `question_set_from_value` | `preselection/questions.py:137` | own module only |
| `evaluate_required_yoe`, `YoeDecision`, `AlternativeApplicability`, `YoePolicyError` | `preselection/extraction.py:260, 114, 125, 18` | own module only |
| `measure_context` | `preselection/profile.py:171` | own module only |
| `load_profile_text` | `preselection/profile.py:144` | own module + re-export in `preselection/__init__.py:7` |
| `FixtureReadAdapter` | `preselection/rehearsal.py:197` | own module only |
| `priority_order`, `oldest_first`, `greedy_role_coverage`, `uniform_audit_sample` | `preselection/review_batch.py:435, 440, 449, 472` | own module only (they are used internally) |
| `native_jev_journal_payload`, `validate_native_jev_journal_payload`, `NATIVE_JEV_CONTRACT`, `NativeJevQuestionSet.wire_map/.sha256/.canonical_json/.as_dict`, `NativeJevQuestion.wire_value/.as_dict` | `ranking/native.py:267, 286, 24, 76, 73, 67, 64, 47, 35` | own module only |

### 7.2 Whole modules reachable only through an offline entry point

- `preselection/shadow.py`: everything from `ShadowResult` (`:871`) to the end of
  the file (about 1590 of 2457 lines) except `_utc_from_iso` (`:1813-1826`), plus
  `AttemptJournal.save/.empty/.bind_run/.aggregate` and the clock/sleeper/retry
  classes (`:101-157`), is reachable only from tests. The part a non-test path
  uses is the journal read side: the record/charge/usage/binding data classes and
  `AttemptJournal.from_json/load/to_json` (`:200-300`, `:343-372`, `:406-695`).
  There is no CLI that runs a shadow assessment, no transport implementation, and
  no code that writes a journal.
- `preselection/questions.py` and `preselection/extraction.py`: imported at module
  load by `shadow.py`, but none of their functions is called on any non-test path.
- `preselection/review_batch.py`, `view.py`, `rehearsal.py` and the three
  `*_cli.py`: reachable only by `python -m`; inputs can only be fixtures marked
  `synthetic: true` (`review_batch.py:272-273`, `view.py:314-315`,
  `rehearsal.py:84`, `view_cli.py:24`).
- `preselection/replay.py`, `evaluation.py`, `profile.py`: reachable only from the
  three `tools/preselection_*.py` scripts, which no Makefile target, CI step or
  runtime code invokes; their only automated callers are tests
  (`tests/test_preselection_profile.py:100`, `tests/test_preselection_replay.py:297`,
  `tests/test_preselection_evaluation.py:395`).

### 7.3 Missing producers (consumers exist, no producer in the repo)

- An evaluation manifest with `priority_rank` values: consumed by
  `preselection/evaluation.py`; nothing builds one.
- An attempt journal: consumed by `tools/preselection_evaluation.py:34`; nothing
  outside tests writes one.
- A frozen snapshot or legacy pool: consumed by `tools/preselection_replay.py`;
  `build_snapshot_manifest` (`replay.py:305`) computes the manifest but no code
  exports rows from `job_postings` into a pool.
- A non-synthetic review pool or assessment snapshot: rejected by design.

### 7.4 Duplicated implementations inside the zone

- Role-coverage greedy ordering exists three times with different tie rules:
  `replay.py:514-549` (uncovered-role count, recency), `evaluation.py:497-511`
  (uncovered-role count, recency, hash), `review_batch.py:449-469`
  (rarity-weighted, priority).
- `_label_counts` / `_ratio` / `_role_metrics`: `replay.py:552-596` and
  `evaluation.py:648-690`.
- The offset-timestamp regex: `view.py:51-56` and `review_batch.py:22-27`.
- Canonical JSON sha256 helpers: `replay.py:145-163`, `evaluation.py:147-149`,
  `shadow.py:905-907`, `review_batch.py:74-76`, `native.py:67-74`.

---------------------------------------------------------------------------------

## 8. Web side: what shape AssessmentPanel / assessment-view consume

By grep only (not inventoried):

- `apps/web/src/lib/assessment-view.ts:22-41` declares `AssessmentView` with exactly
  the keys `preselection/view.py:354-364` emits: `schema_version: 1`,
  `scope: 'synthetic_assessment_view'`, `synthetic: true`, `assessment_state`
  (`not_assessed | current | stale | unknown`, `:3`), `assessment_reason`,
  `latest_attempt`, `assessment_time`, `metadata`, `components[]`; each component
  `{id, label, label_truncated, score, jd_evidence[]}` (`:14-19`, `:197`), score a
  finite number 0..100 (`:202-203`). `normalizeAssessmentView` (`:238`) rejects any
  other scope or `synthetic !== true` (`:241`).
- `apps/web/src/components/preselection/AssessmentPanel.tsx:43-44` takes
  `value: unknown`, normalizes it, and renders a section titled "Synthetic
  assessment preview" (`:50`) with state, latest attempt, model label, and per
  component "`{component.score} / 100`" (`:78`) plus JD evidence excerpts.
- Source of the data: nothing at runtime. The only callers pass the stdout of
  `python3 -m ats_worker.preselection.view_cli --fixture
  tests/fixtures/preselection_assessment_contract.json`
  (`apps/web/src/lib/__tests__/assessment-view.test.ts:21-28`,
  `apps/web/src/components/__tests__/AssessmentPanel.test.tsx:10-16, 36-42`).
  `grep -rn "AssessmentPanel\|assessment-view" apps/web/src` finds no importer
  other than those tests and the component itself; `grep -rn preselection
  apps/web/src/app` is empty. `docs/SPEC.md:1839-1842` states the panel "is not
  routed into the deployed UI"; the grep agrees.
- Consequence: the web Jest suite (CI job `web`, `.github/workflows/ci.yml:44`)
  shells out to `python3` and imports `ats_worker.preselection` from
  `apps/worker`. That job installs Node only (`ci.yml:30-37`); it relies on the
  runner's system python3 and on `preselection/view.py`, `view_cli.py`,
  `__init__.py` and `profile.py` being stdlib-only.

---------------------------------------------------------------------------------

## 9. Tools: one line each

apps/worker/tools:

| file | purpose (per code) | how invoked | referenced by |
|---|---|---|---|
| `screen_eval.py` | Runs the production screen K=3 times over a private labeled corpus and gates on zero false disqualification | `make eval-screen` (`Makefile:65-66`); `PYTHONPATH=. python3 tools/screen_eval.py [--selftest]` | Makefile; `docs/EVALUATION.md:38-39`; `docs/SPEC.md:2875`; `docs/SCORING.md:682`. Not CI. No test. Needs gitignored `apps/worker/eval/`. |
| `backfill_descriptions.py` | Re-fetches boards and overwrites `job_postings.description` when the fresh text is longer; dry-run default | `python3 tools/backfill_descriptions.py --slug X | --all | --ids CSV [--apply] [--min-gain F] [--db PATH]` | `docs/EVALUATION.md:41`; `CHANGELOG.md:780`; `tests/test_backfill_descriptions.py`. Not Makefile, not CI (except its pytest). |
| `preselection_profile.py` | Validates one preselection profile JSON, optionally writes/compares the rendered context, prints hashes and counts | `python3 tools/preselection_profile.py <profile> [--check-rendered P | --write-rendered P]` | `docs/EVALUATION.md:40`; `preselection/README.md:8`; tests (subprocess + import). Not Makefile/CI. |
| `preselection_replay.py` | Prints the deterministic-baseline replay report for a frozen pool or snapshot | `python3 tools/preselection_replay.py <pool> [--snapshot] --seed S --heldout-fraction F --budget N [...]` | same as above |
| `preselection_evaluation.py` | Prints the aggregate evaluation report from a manifest plus an attempt journal | `python3 tools/preselection_evaluation.py <manifest> --journal <path>` | same as above |

Repo-root tools:

| file | purpose | how invoked | referenced by |
|---|---|---|---|
| `tools/check_privacy.mjs` | Fails if git tracks a private path | `make check-privacy` (`Makefile:71-72`); CI (`.github/workflows/ci.yml:41`); Claude hook (`.claude/hooks/guard-privacy.mjs:23`); allowlisted in `.claude/settings.json:15` | live, in CI |
| `tools/check_schema_drift.mjs` | Fails if the worker test `schema.sql` names differ from `schema.prisma` | `make check-schema` (`Makefile:68-69`); CI (`.github/workflows/ci.yml:39`); `.claude/settings.json:16` | live, in CI |

No orphaned file in either tools directory: every script has at least a doc
reference. The three `preselection_*.py` tools and `backfill_descriptions.py`
have no Makefile target.

---------------------------------------------------------------------------------

## Surprises and internal contradictions

1. The package named `ranking` ranks nothing and is the one zone module on the
   live path (`jev.py:30`); the package named `preselection` contains all the
   ordering vocabulary and is on no live path.
2. About a quarter of `ranking/native.py` (the journal wrappers and hashing
   methods, `native.py:64-77, 267-324`) is unused at runtime and is written in
   the vocabulary of `preselection/shadow.py`, to which it has no code link.
3. No rank is ever computed from a model answer anywhere in the zone; ranks are
   inputs (`priority_order`, `priority_rank`). Nothing in the repo produces them.
4. `preselection/shadow.py` (2457 lines, the largest file in the zone) has no
   non-test caller for its execution path, no transport implementation, and no
   writer for the journal that `tools/preselection_evaluation.py` reads.
5. `tools/screen_eval.py --selftest` is described as hermetic but reads a
   gitignored corpus (`screen_eval.py:346`, `.gitignore:43`);
   `docs/EVALUATION.md:44-45` implies a fresh clone can run it.
6. `tools/backfill_descriptions.py:114` rewrites `job_postings.description`
   without updating `source_content_hash` / `source_content_revision`, unlike
   `ats_worker/db.py:751-771`.
7. `tools/backfill_descriptions.py` names its threshold a median (`:41`) but
   compares a mean (`:55-57`).
8. Two unrelated classes are both named `CandidateProfile`
   (`preselection/profile.py:31`, `ats_worker/profile.py:83`); "candidate" means
   the job seeker in `shadow.py`/`profile.py` and a job posting in
   `review_batch.py`/`rehearsal.py`.
9. Two unrelated "question set" contracts share the envelope
   `{version, questions}` (`preselection/questions.py:19`, `ranking/native.py:22`).
10. The web CI job depends on the worker's `preselection` package through two
    Jest tests that spawn python3.
11. `rehearsal.py` pass/fail cases are hard-wired to the ids of the one committed
    fixture (`rehearsal.py:708-709, 753-764`).
12. `preselection/` counts toward the worker coverage gate
    (`apps/worker/pyproject.toml:17, 27-28`); removing or changing it moves the
    84 percent floor arithmetic.
13. Legacy fit-scorer wording survives in both live tools
    (`tools/screen_eval.py:15, 211`; `tools/backfill_descriptions.py:11-14, 112`).
14. `tests/test_preselection_import_boundary.py:17-22` guards against importing
    `ats_worker.score` and `ats_worker.fit_profile`, modules that no longer exist.

## Could not determine

- Whether `tools/screen_eval.py --selftest` actually fails on a fresh clone: not
  executed (audit rule); concluded from reading `:233` and `:346`.
- Whether anything outside the repo (operator cron, shell history) invokes a zone
  tool. Inside the repo the tracked deploy files are `docker-compose.yml` and
  `apps/web/Dockerfile`; neither references `tools/`, `preselection`,
  `screen_eval` or `backfill` (grep).
- Whether `job_jev_assessments.result_json` is shown in web: other zone; the two
  MCP queries I grepped do not select it.
- The real contents and location of the private profile/evaluation inputs
  (`job_search_profile_*_with_evidence/`, `apps/worker/eval/`): gitignored, absent
  from the worktree, deliberately not read.
- Why the package was named `ranking`: inferred from one commit message and the
  docs, not stated in code.

---------------------------------------------------------------------------------

## Concept table

Flags: SAME-NAME-DIFFERENT-MEANING (SNDM), DIFFERENT-NAME-SAME-MEANING (DNSM),
DEAD, LEGACY, RUNTIME-REACHABLE (RT), OFFLINE-ONLY (OFF).

| name | kind | defined at | used by | flags |
|---|---|---|---|---|
| `ranking` (package) | package | `ats_worker/ranking/__init__.py` (empty) | `jev.py:30` | RT, LEGACY (name) |
| `jev_question_set_from_value` | function | `ranking/native.py:128` | `jev.py:81, 202` | RT |
| `validate_jev_response` | function | `ranking/native.py:192` | `jev.py:202` | RT |
| `JevContractError` | exception | `ranking/native.py:17` | `jev.py:204` | RT |
| `NativeJevQuestionSet` | dataclass | `ranking/native.py:60` | `jev.py:81` (via `.questions`) | RT; SNDM with `QuestionSet`; DNSM with "pack" |
| `NativeJevQuestionSet.wire_map` | method | `ranking/native.py:76` | tests only | DEAD; DNSM with `jev._wire` (`jev.py:117`) |
| `NativeJevQuestionSet.sha256` / `canonical_json` | methods | `ranking/native.py:73, 67` | journal functions only | DEAD at runtime; DNSM with `jev.enc`/`sha` (`jev.py:54-59`) |
| `native_jev_journal_payload`, `validate_native_jev_journal_payload`, `NATIVE_JEV_CONTRACT` | functions, const | `ranking/native.py:267, 286, 24` | tests only | DEAD, LEGACY |
| JEV answer type `score` | answer type | `ranking/native.py:142, 244` | `jev.py:237, 257, 271` | RT (only with a custom pack); SNDM with view `score` and legacy fit score |
| `preselection` (package) | package | `ats_worker/preselection/__init__.py:1` | tools, `python -m`, tests | OFF |
| `CandidateProfile` (preselection) | dataclass | `preselection/profile.py:31` | replay, extraction, shadow, tools | OFF; SNDM with `ats_worker/profile.py:83` |
| `render_profile` | function | `preselection/profile.py:164` | replay, shadow, `tools/preselection_profile.py` | OFF; DNSM with `profile.render_triage_context` (`ats_worker/profile.py:149`) |
| `measure_context` | function | `preselection/profile.py:171` | tests only | DEAD |
| `QuestionSet` | dataclass | `preselection/questions.py:51` | shadow | OFF; SNDM with `NativeJevQuestionSet` |
| `question_set_from_value` | function | `preselection/questions.py:137` | tests only | DEAD |
| `ValidatedAssessment` | dataclass | `preselection/questions.py:121` | shadow | OFF; SNDM with `job_jev_assessments`, view assessment |
| `extraction_from_value` / `JdExtraction` | function, dataclass | `preselection/extraction.py:149, 88` | shadow | OFF; SNDM with screen `extract` seam |
| `evaluate_required_yoe` / `YoeDecision` | function, dataclass | `preselection/extraction.py:260, 114` | tests only | DEAD; DNSM with JEV `required_yoe_for_candidate` (`jev.py:39, 134`) |
| `run_shadow_assessment`, `run_jd_extraction` | functions | `preselection/shadow.py:2333, 2290` | tests only | DEAD |
| `Transport` | Protocol | `preselection/shadow.py:84` | shadow; no implementation outside tests | DEAD |
| `AttemptJournal` | class | `preselection/shadow.py:436` | evaluation, `tools/preselection_evaluation.py:23` | OFF (read side); writer DEAD |
| `RunBinding` | dataclass | `preselection/shadow.py:343` | evaluation, shadow | OFF |
| `EvaluationInput` / evaluation manifest | dataclass, file format | `preselection/evaluation.py:114` | shadow (`_require_cohort`), tool | OFF; SNDM with "evaluation window" (`pipeline.py:729-733`) |
| `priority_rank` | manifest field | `preselection/evaluation.py:75, 108` | `_budget_metrics`, `_stability_metrics` | OFF; no producer |
| `build_evaluation_report` | function | `preselection/evaluation.py:1148` | `tools/preselection_evaluation.py:35` | OFF |
| `daily_brief` baseline | manifest field | `preselection/evaluation.py:456-482` | report | OFF; shares the name of MCP prompt `_DAILY_BRIEF` (`mcp/server.py:88`) |
| `FrozenPool` / `FrozenSnapshot` | dataclasses | `preselection/replay.py:56, 62` | `tools/preselection_replay.py` | OFF; no producer |
| `_recency_order`, `_role_coverage_order` | functions | `preselection/replay.py:510, 514` | `_baseline_results` | OFF |
| review batch | concept | `preselection/review_batch.py:803` | CLI, rehearsal | OFF |
| `priority_order` | fixture field + function | `preselection/review_batch.py:43, 435` | review_batch | OFF; no producer |
| bucket `ranked` | classification | `preselection/review_batch.py:30, 428` | review_batch | OFF |
| "candidate" (= posting) | field naming | `preselection/review_batch.py:38-45` | review_batch, rehearsal | OFF; SNDM with candidate = job seeker |
| `source_state` (open/closed/unknown) | fixture field | `preselection/review_batch.py:406` | review_batch | OFF; SNDM with `job_postings.source_state` (unknown/available/closed, `schema.prisma:55`) |
| `project_assessment_view` | function | `preselection/view.py:308` | view_cli, rehearsal, web tests | OFF |
| component `score` 0..100 | snapshot field | `preselection/view.py:282-284` | `AssessmentPanel.tsx:78` (tests only) | OFF; SNDM |
| `AssessmentView` (TS) | interface | `apps/web/src/lib/assessment-view.ts:22` | `AssessmentPanel.tsx:1` | OFF (not routed); DNSM mirror of `view.py` output |
| `run_synthetic_rehearsal` | function | `preselection/rehearsal.py:481` | rehearsal_cli | OFF |
| `list_unranked_candidates` | method | `preselection/rehearsal.py:415` | rehearsal | OFF |
| `"ranking_enabled": False` | report constant | `preselection/rehearsal.py:765, 911` | report | OFF |
| `view_cli`, `review_batch_cli`, `rehearsal_cli` | CLIs | `preselection/*_cli.py` | `python -m`; tests (worker + web) | OFF |
| `tools/preselection_profile.py`, `_replay.py`, `_evaluation.py` | scripts | `apps/worker/tools/` | tests, docs | OFF; no Makefile target |
| `tools/screen_eval.py` | script | `apps/worker/tools/screen_eval.py` | `Makefile:65-66` | OFF; uses RT code (`run.make_screener`); LEGACY wording |
| `tools/backfill_descriptions.py` | script | `apps/worker/tools/backfill_descriptions.py` | docs, test | OFF; writes live DB; LEGACY wording |
| `TEASER_MEDIAN_CHARS` | constant | `tools/backfill_descriptions.py:41` | `_teaser_boards` | OFF; SNDM (named median, compared to a mean) |
| "fit score" / "re-score" / "paid fit call" | wording | `tools/backfill_descriptions.py:11-14`; `tools/screen_eval.py:15, 211` | comments, report text | LEGACY |
| `tools/check_privacy.mjs` | script | repo root `tools/` | Makefile, CI, hook | RT for CI (not for the worker) |
| `tools/check_schema_drift.mjs` | script | repo root `tools/` | Makefile, CI | RT for CI (not for the worker) |
