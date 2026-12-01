# Audit stage 1 (terminology inventory) - zone: docs/SPEC.md + docs/SCORING.md

Scope: what the two documents SAY. Nothing here was checked against code, tests or the
database, and nothing here judges whether a statement is correct. Both files were read
completely, in order (docs/SPEC.md 2919 lines / 247,444 bytes; docs/SCORING.md 864 lines /
41,421 bytes), at the state of the worktree `positioning-revision` (HEAD 73185e5).

Conventions used below:

- Every reference is `docs/SPEC.md:LINE` or `docs/SCORING.md:LINE` (a range is `A-B`).
  Line numbers were read off the files, then re-checked with a line-numbered search.
- Quotes are short and ASCII-normalised: the section sign is written `S` (as in `S7.1`),
  em dashes are written `-`, arrows `->`, the set-membership sign `in`. An ellipsis `...`
  marks omitted words; a double quote nested inside a quote is written as a single quote;
  markdown link targets are dropped.
- Lines from the Prisma block (docs/SPEC.md:1857-2066) are condensed to
  `column // comment` (type and column padding dropped).
- A bare number or range that follows a `docs/FILE.md:` reference inside the same bullet
  or paragraph is a line of that same file, until another file is named. In the
  glossary's MEANINGS / SYNONYMS paragraphs a bare number is a docs/SPEC.md line unless it
  is marked docs/SCORING.md.
- When several line numbers precede one quote, the quote is the wording at one of them and
  the others state the same thing.
- docs/SPEC.md:2184 is one physical line of 3,635 characters holding the whole "Discovered
  Jobs funnel" contract; many items cite that single line.
- "Q11" items (contradictions) are reported as pairs of quotes; which side is right is not
  decided here.

---

## Q1. Section maps

### Q1a. docs/SPEC.md

Top-level headings (class tags are the document's own, from the italic line under each
heading; the class scheme is defined at docs/SPEC.md:66-84).

| Lines | Heading | Class (per doc) | Covers |
|---|---|---|---|
| 1-22 | Job Matchbook - System Specification (title block) | - | Authority statement, companion docs, project line ("self-hosted, semi-automated job-application system"), version 1.0.0 |
| 23-45 | Product direction and implementation boundary | - | Elimination-filter positioning, screening optional, fit scorer removed, JEV opt-in, ranking not a goal, MCP main channel, target vs shipped |
| 46-65 | Table of contents | - | Sections 0-14 |
| 66-87 | How to read this spec: contract vs. snapshot | - | Contract (S4, S9: spec wins) vs Snapshot (S5-S8, S12: code wins); S1-S3, S10-S11, S13-S14 explanatory |
| 88-111 | 1. Overview | explanatory | Three processes on one SQLite DB; what a worker pass does; confirmation gate; no fit scorer / notification stage |
| 112-130 | 2. Problem and motivation | explanatory | Tracking pain, discovery pain |
| 131-148 | 3. Users and principles | explanatory | Single user, human in the loop, privacy, "cheap optional assistance; eliminate, don't recommend" |
| 149-181 | 4. Goals and non-goals | Contract | 4 goals, 6 non-goals |
| 182-227 | 5. System overview | Snapshot | Two-phase workflow diagram, two ingestion paths, fetch-time filtering, pointer to the pipeline_status state machine |
| 228-416 | 6. Architecture | Snapshot | Component diagram, topology table, operator runtime, why the worker is native, stale-bind-mount / autoheal / probe measurements, response headers, stack table |
| 417-1845 | 7. Component specifications | Snapshot | 7.1 Worker (425-1614), 7.2 Web (1615-1843) |
| 1846-2133 | 8. Data model | Snapshot | Twelve tables (Prisma block 1857-2066), source_state / revision prose, enums, schema-change policy |
| 2134-2653 | 9. Behaviors and invariants | Contract | State machine, funnel, feed, watchlist, web seam, application invariants, failure handling, unenforced clause, pass record, intake funnel, traceability table |
| 2654-2692 | 10. Design decisions and rationale | explanatory | 8 bullets |
| 2693-2773 | 11. Non-functional requirements | explanatory | Privacy, reliability, concurrency, performance, time zone, security, accepted security residuals |
| 2774-2861 | 12. Setup and deployment | Snapshot | Prerequisites, web-only, full pipeline steps, MCP server, volumes/env |
| 2862-2905 | 13. Testing and quality | explanatory | Make targets table, suites, CI, guards |
| 2906-2919 | 14. References | explanatory | Links |

Sub-blocks inside S6 (no markdown headings; bold lead-ins):

| Lines | Block | Covers |
|---|---|---|
| 232-255 | diagram | boards -> worker (fetch -> screen) -> SQLite -> web |
| 257-265 | Process / deployment topology | table: web, "fetch / screen / JEV", MCP, Ollama, DB |
| 267-278 | Operator runtime | the operator's own deployment flags (codex luna, `--jev --jev-limit 300 --jev-max-usd 0.10`) |
| 280-296 | not containerized / busy_timeout / UID-GID / directory mount | - |
| 298-392 | Resilience: stale bind mount -> autoheal | dated measurements (2026-07-22, -28, -29), probe matrix, "Guarding the guard", "No watchdog" |
| 394-399 | Response headers | - |
| 401-413 | Stack | table |

Sub-blocks inside S7.1 Worker (bullets and bold lead-ins):

| Lines | Block | Covers |
|---|---|---|
| 427-507 | `run.py` - entrypoint & wiring | CLI flags, pass composition, pass lock, pass record + tallies, startup refusals |
| 508-531 | `config.py` | config.yaml validation; five seed-only keys; `feeds`; `schedule_hours` |
| 532-744 | `fetch/` - board adapters | adapter shapes; `filter_postings` / `prefilter_postings` / `exclude_matcher` (541-560); Source coverage matrix (562-590); endpoints + pacing + phenom throttle (592-626); stub gates phenom/workday/smartrecruiters/icims (627-658); custom recipe executor (659-667); recipe schema (668-680); detail block + shared detail stage + stealth (681-712); browser executor (713-732); dual-mode (733-739); backlog (740-744) |
| 745-774 | `feed/` - discovery-feed package | simplify, prefilter, resolve, embedded_gh, SSRF guard |
| 775-778 | `preselection/` | offline provider-free tooling |
| 779-799 | `db.py` | helper list, queue order |
| 800-867 | `screening/` - the hard-requirements screen | backend seam, five backends, code-side gates before the model call, model override |
| 869-882 | Screen lifecycle | what `run_screen` processes and stores |
| 884-918 | Evaluation lifecycle (#225) | verdict column, 7-day window, who writes the verdict, nothing re-queues; one-time migration `migrate_evaluate_once` (902-918) |
| 920-952 | Candidate profile (#224) | the one `candidate_profile` row; search scope / screen / triage readers; seeding and `migrate_profile` (939-952) |
| 954-986 | JEV keep/skip filter | triage = user-facing name; verdict rule; caps; measured basis |
| 988-999 | `--jev-backend` | `openrouter-native` vs `extract` |
| 1001-1013 | Pack format | default and custom packs; legacy `jev_dir` |
| 1015-1023 | Import boundary; persistence timestamp | - |
| 1025-1122 | extraction vs code decision; sponsorship retrieve-then-classify; vetoes; keep rule; blind response; provider error categories | rule text interleaved with dated measurements |
| 1124-1146 | retrieval vocabulary; `NO_SPONSOR_PHRASES` floor | - |
| 1148-1169 | `work_authorization` vocabulary; blind checks record no verdict | - |
| 1171-1195 | Degree | extraction + arithmetic; measured residual |
| 1197-1211 | Clearance evidence floor | - |
| 1213-1294 | Location gate; intern / contract title gates; provider failure | tiers A/B, measured corpus results |
| 1296-1337 | Quota telemetry (`usage.py`) | codex / claude usage endpoints |
| 1338-1459 | `pipeline.py` - orchestration | `run_fetch` (1341-1384), `run_feed` (1385-1416), `run_screen` (1417-1419), `run_expire` (1420-1447), `run_unscored_refresh` (1448-1458) |
| 1461-1613 | `mcp/` | read tools (1461-1493); effective status + `list_jobs` (1494-1514); search + `screen_outcome` (1515-1537); `source_lifecycle` + `triage_summary` (1538-1548); write tools (1549-1603); workflow text + prompts incl. `daily_brief` (1604-1613) |

Sub-blocks inside S7.2 Web (1615-1843): page + health (1617-1627); Codex login notice
(1628-1636); `/api/quota` (1638-1643); `/api/v1/*` (1644-1671); `lib/*-actions.ts`
(1672-1754: Applications, Charts, Discovered jobs 1685-1712, Watchlist 1713-1735, Activity
1736-1752, CSV 1753-1754); `lib/db.ts` (1755-1760); `lib/constants.ts` (1761-1767); routes,
AppShell, Onboarding checklist (1768-1784); `components/` (1785-1837); Offline assessment
panel (1839-1842).

Sub-blocks inside S8 (1846-2133): table list (1850-1855); Prisma block (1857-2066);
relationships (2068-2070); `source_state`, revisions, freshness (2072-2090); SmartRecruiters
`active` rule (2092-2096); Enums: Statuses, Categories, Settings (2098-2123); Schema changes
and migrations (2125-2130).

Sub-blocks inside S9 (2134-2653):

| Lines | Block |
|---|---|
| 2141-2159 | Pipeline state machine (code block 2143-2157) + note on `scored`/`notified`/`failed` |
| 2161-2173 | Source refresh (one-shot observation) |
| 2175-2182 | Postings for you |
| 2184-2186 | Discovered Jobs funnel (single 3,635-char line) + duplicate-member note |
| 2188-2197 | `removed` and `expired` as terminal legacy statuses; closure rules |
| 2199-2213 | Stage gating; evaluated at most once; concurrency; injected `now` |
| 2215-2284 | Feed ingestion |
| 2286-2331 | Watchlist |
| 2333-2361 | Web <-> pipeline seam (views, `markJobApplied`, linking tiers) |
| 2363-2425 | Application invariants |
| 2427-2430 | Cross-service data invariant |
| 2432-2483 | Failure handling and recovery limits |
| 2485-2509 | Unenforced clause (asserted, not checked) |
| 2511-2519 | Pass record |
| 2521-2533 | Intake funnel |
| 2535-2650 | Invariant -> test traceability (table 2540-2650) |

### Q1b. docs/SCORING.md

Classification key: LIVE = describes live behaviour; HIST = measured history or negative
result; RETIRED = describes a retired feature; MIXED.

| Lines | Heading | Class | Covers |
|---|---|---|---|
| 1-29 | Screening - implementation reference (preamble) | MIXED | Scope = the hard-requirements screen; "The file keeps its old name because other docs link here" (6-7); pass = fetch -> screen + optional JEV (9-10); fit scorer and Telegram notify "removed from the code" (10-11); contents list |
| 30-31 | 1. The problem and the one design law | LIVE | - |
| 32-51 | 1.1 The task | LIVE (one history sentence at 50) | Two questions: "Is this posting disqualified?" vs "How well does this posting fit?" |
| 52-70 | 1.2 The asymmetry that drives every decision | LIVE | "Every uncertainty ... resolves toward KEEP"; deterministic checks may discard |
| 71-95 | 1.3 The design law | LIVE (history pointers at 79, 91) | "The model EXTRACTS a fact. CODE applies the constraint"; who-answers table |
| 96-97 | 2. Data contracts | LIVE | - |
| 98-109 | 2.1 Input: a posting | LIVE | posting dict |
| 110-127 | 2.2 Input: the candidate's hard requirements | LIVE as written | "Operator-configured, read from `config.yaml`" (112); six fields |
| 128-156 | 2.3 Output: the persisted result | MIXED | `job_screenings` row + result JSON (130-147); "The one exception" = fetch-time gate inserts `discarded` with keys in `score_detail` (149-152); legacy fit-scorer keys (152-153) |
| 157-165 | 3. The screen | LIVE | free by default, default backend qwen3.5:4b |
| 166-179 | 3.1 The backend contract | LIVE | `extract(prompt, schema) -> dict` |
| 180-210 | 3.2 The prompt | LIVE | header, footer, truncation marker |
| 211-231 | 3.2.1 Degree clause | LIVE (history pointer 230) | - |
| 232-255 | 3.2.2 Authorization clause | LIVE | - |
| 256-262 | 3.2.3 Clearance clause | LIVE | - |
| 263-275 | 3.3 The response schema | LIVE | - |
| 276-313 | 3.4 Reading the response | LIVE (history aside 306-307) | two accepted shapes; blind response = provider failure |
| 314-322 | 3.5 The per-check code rules | LIVE | "All five checks below" |
| 323-390 | 3.5.1 Degree | MIXED | code + "The earlier version listed ..." (380-383) |
| 391-538 | 3.5.2 Authorization (retrieve-then-classify) | MIXED | code + measured notes on earlier versions (394, 425-430, 485-486, 499-502, 530-537) |
| 539-569 | 3.5.3 Clearance | MIXED | code + "Of 24 live clearance discards, 20 were wrong" (557) |
| 570-575 | 3.5.4 Location (no model at all) | LIVE | - |
| 576-584 | 3.5.5 Internship (no model at all) | LIVE | - |
| 585-612 | 3.6 Failure handling | LIVE | provider error keeps; floor does not run on provider error |
| 613-628 | 3.7 An open design fork, stated as one | MIXED (open question) | live-but-blind response reaches the phrase floor; "unresolved ... an operator's call" |
| 629-642 | 4. Composition - how a pass runs the screen | LIVE | row selection pseudo-code |
| 643-653 | 4.1 Circuit breaker | LIVE | >= 5 failures and zero successes |
| 654-661 | 4.2 Caps and caching | LIVE as written | `--screen-limit` 40; `--rescreen-screened --once`; `--screen-only` alias |
| 662-669 | 4.3 Concurrency shape | LIVE | - |
| 670-679 | 4.4 Backend defaults | MIXED | five backends; note that the 103-row Luna comparison did not record effort |
| 680-689 | 5. Evaluation | LIVE | `make eval-screen`, manual, private corpus |
| 690-693 | 6. Measured history - do not re-run these experiments | HIST | - |
| 694-715 | 6.1 Degree: asking for a judgment instead of an extraction | HIST | 9 of 38 false; residual 2-3 rows |
| 716-745 | 6.2 Sponsorship: both halves were on the wrong side | HIST | - |
| 746-759 | 6.3 Clearance: a bare boolean with no evidence floor | HIST | 20 of 24 wrong |
| 760-782 | 6.4 Constraints carried over from the retired fit scorer | RETIRED (kept as negative results) | batching, numeric score noise, synthetic probes, rubric+model, tune the profile |
| 783-784 | 7. Redesign notes | MIXED | - |
| 785-803 | 7.1 What a weak model can and cannot do here | MIXED | table incl. three "retired fit scorer" rows (796-798) |
| 804-818 | 7.2 The levers available | LIVE (guidance) | - |
| 819-837 | 7.3 Directions that are known-hostile | HIST (negative results as guidance) | - |
| 838-844 | 7.4 Open hypotheses | LIVE (open questions) | - |
| 845-864 | 7.5 Rebuild checklist | LIVE (normative for a rebuild) | 13 checkboxes |

Note: docs/SCORING.md has a doubled horizontal rule at 625 and 627 between S3 and S4.

---

## Q2. Glossary - how the two documents define or use each term

Format per term: defining / normative statements (line + short quote), then MEANINGS
(distinct senses found) and SYNONYMS (other words used for the same thing).

### verdict

Statements:
- docs/SPEC.md:885-887 "a stored verdict (`job_postings.verdict`, `pending | keep | skip | discarded | not_evaluated`, plus `verdict_at`)"
- docs/SPEC.md:892-897 "The stage that finishes a posting writes the verdict in the same transaction as its result: a requirements disqualification (fetch gate or screen) is `discarded`; a completed triage keep/skip is the verdict; a posting that passes a screen run while triage is not configured ... is `keep`"
- docs/SPEC.md:897-899 "left untriaged ... stays `pending` and ages out to `not_evaluated`; nothing settles it `keep` afterwards"
- docs/SPEC.md:899-902 "Nothing re-queues: a profile edit, a JD content change (source refresh) or a model change never re-evaluates"
- docs/SPEC.md:959-965 "The verdict is `skip` when preference is `weak` or the applicable mandatory experience floor ... everything else, including `unknown`, is `keep`" / "a completed keep/skip is the posting's final verdict"
- docs/SPEC.md:968-969 "the readers' effective status is the override if one exists, else the stored verdict. A completed verdict is never re-queued"
- docs/SPEC.md:1496 "`job_postings.verdict` (`pending | keep | skip | discarded | not_evaluated`)"
- docs/SPEC.md:1506-1508 "Each row carries `status`, `verdict`, `profile_version` (the candidate profile version the verdict was judged under ...)"
- docs/SPEC.md:1512-1513 "`verdict_counts`, the stored verdict over every posting (`not_evaluated` = aged out of the window unfinished)"
- docs/SPEC.md:1897-1898 "verdict ... @default("pending") // pending|keep|skip|discarded|not_evaluated; written once by the worker (#225)" / "verdict_at // when the verdict left pending"
- docs/SPEC.md:1946 "operator keep/skip over the stored verdict; the worker never reads or writes it"
- docs/SPEC.md:1957-1958 "One assessment per posting, made once; a completed one sets job_postings.verdict. It never changes pipeline_status."
- docs/SPEC.md:1963 (`job_jev_assessments.verdict`) "keep | skip; null on provider error"
- docs/SPEC.md:2144-2151 state machine: "verdict pending, or discarded with a requirements result on a gate miss" / "verdict discarded, or keep without triage" / "verdict keep|skip; --jev only" / "verdict not_evaluated"
- docs/SPEC.md:2207-2209 "Each posting is evaluated at most once, inside the window. A stored verdict never leaves its value"
- docs/SPEC.md:2338-2339 "Every row carries `stage`, `status` (effective), `verdict` (stored)"
- docs/SPEC.md:2434 "A verdict is terminal for the worker"
- docs/SPEC.md:2528-2530 intake funnel uses "the current stored verdicts (overrides not applied)"; "`open` is verdict `keep`, not closed at its source"
- docs/SPEC.md:1598-1599 "`new` postings whose completed screen predates the profile's `changed_at`; they keep that verdict (look forward only)"
- Screen-result sense: docs/SPEC.md:216-217 "the final verdict `discarded`"; 850 "The verdict is unchanged"; 905 "the screen verdict in `score_detail`"; 1087 "A BLIND response is a provider failure, not a verdict"; 1096-1102 `verdict_block` / `_screen_verdict`; 1138-1140 "`authorization` always records a verdict"; 1155-1158 "derived from those per-requirement verdicts ... records no verdict at all rather than a pass"; 1234 "no verdict is recorded at all (`resolved: False`)"; 1292-1293 "stamps `provider_error` on the verdict"; 2087 "do not claim a screen verdict"; 2440 "The verdict carries `provider_error`"; 2759 "skew a screen verdict"
- Screen-result sense in SCORING: docs/SCORING.md:14 "a set of per-requirement verdicts and a disqualified/kept decision"; 64 "must record *no verdict*, not a passing verdict"; 137 "per-requirement verdicts; an unanswered check is ABSENT"; 290-301 `verdict_block` ... "`None` means a provider failure, not a verdict"; 387 "A blind check must record no verdict at all"; 600 "their verdict stands either way"; 605 "an unscreened verdict"; 850, 853 (checklist)
- Stub-gate sense: docs/SPEC.md:633-634 "honours only the `drop` verdict"; 638 "every other verdict falls through and hydrates"; 656-657 "a `drop`/`discard` verdict is decidable from the stub ... both verdicts are honoured"; 2604 "An unknown keep verdict fails open"
- Retired-fit sense: docs/SPEC.md:107 "the stored fit verdicts in `score_detail` are history"; 2336 "The retired fit score and verdicts gate nothing and are not shown"; docs/SCORING.md:764 "Batching bleeds verdicts"; 767-769 "categorical verdicts are not ... Route on a verdict"; 778
- Other: docs/SPEC.md:479 pass tally key "`verdict` (`aged_out`)"; 1213 `location_verdict`; 2619 "a 401/404 is a verdict and is not retried"

MEANINGS (8): (1) the stored posting verdict, 5 values; (2) the JEV assessment's own
keep/skip; (3) the screen's per-requirement pass/fail entry, and the screen result as a
whole; (4) the stub gate's drop/discard/keep answer; (5) the retired fit scorer's
verdicts; (6) the location gate's result (`location_verdict`); (7) a pass-record tally
key; (8) a conclusive HTTP status. `pending` is listed as a verdict value (886, 1897)
while 1898 speaks of "when the verdict left pending".
SYNONYMS for sense (1): "status" (effective), "final verdict", "funnel stage" value,
"judged" (1507), "settled" (507, 899), "evaluated".

### pipeline_status

- docs/SPEC.md:222-224 "A posting moves through a `pipeline_status` state machine in the database ... 'Mark Applied' ... promotes a `job_postings` row into an `applications` row"
- docs/SPEC.md:1896 "pipeline_status ... @default("new") // new|scored|notified|applied|discarded|failed|removed|expired; `discarded` is legacy (migrated by migrate_evaluate_once)"
- docs/SPEC.md:2141-2157 "Pipeline state machine" - every worker row is `-> new` or `-> unchanged`; "(legacy) removed -> removed (terminal; the retired bulk Remove wrote it)"
- docs/SPEC.md:2158-2159 "`scored`, `notified` and `failed` are written by nothing today; rows in those states are the retired fit scorer's history, still read by the web and MCP"
- docs/SPEC.md:2188 "`removed` is a terminal legacy status"; 2190 "`expired` is a terminal legacy status; it is in the `other` stage and nothing writes it"
- docs/SPEC.md:505 "a legacy `pipeline_status='discarded'` row" (a pass refuses while one exists); 905-906 migration "`pipeline_status` back to `new`"
- docs/SPEC.md:871-873 the screen leaves "`job_postings.pipeline_status`, fit `score_detail` and application links untouched"; 965 "`pipeline_status` and screen state are never touched"; 1958 "It never changes pipeline_status"; 2169 refresh "does not change `pipeline_status`"
- docs/SPEC.md:2072-2073 "`job_postings.source_state` is `unknown`, `available`, or `closed` and is independent of `pipeline_status`"
- docs/SPEC.md:1696-1697 "The pipeline-status mutation is `markJobApplied(...)`"; 2345 "sets the posting to `pipeline_status='applied'` + `application_id`"; 2359 (linking sets it too); 2400 "each linked posting still `applied` goes back to `pipeline_status='new'`"
- docs/SPEC.md:1511-1512 "`status_counts` over `pipeline_status=new`, not `source_state=closed`"; 786 "`get_by_status` (selects rows by pipeline status, oldest first)"
- docs/SPEC.md:2184 "else `other` when no longer `new`" / "Unknown lifecycle statuses ... are shown as stored"
- docs/SPEC.md:2434 "as are the legacy `failed` and `discarded` states"
- docs/SCORING.md:130 "The screen never changes a posting's lifecycle state"; docs/SCORING.md:150 "is inserted `discarded`"

MEANINGS: one column. Per the document only `new` and `applied` are written today; the
other six values are called legacy / history (1896, 2156-2159, 2188, 2190).
SYNONYMS: "lifecycle" (1431, 2184, 2200, 2625), "lifecycle state(s)" (1485, 1546;
docs/SCORING.md:130), "lifecycle status(es)" (2184), "pipeline status" (786), "status"
(2188, 2190, 2401, 2608), "state(s)" (2158, 2434). "lifecycle" is also the name of three
other things: "Screen lifecycle" (869), "Evaluation lifecycle" (884), "source lifecycle"
(1538, 1701).

### source_state

- docs/SPEC.md:1907 "source_state ... @default("unknown") // unknown|available|closed"
- docs/SPEC.md:2072-2074 "`job_postings.source_state` is `unknown`, `available`, or `closed` and is independent of `pipeline_status`. New exact source listings begin `available` ...; legacy/manual rows begin `unknown`"
- docs/SPEC.md:1348-1351 a stored posting "missing from 3 consecutive successful, non-empty lists becomes `source_state='closed'`"
- docs/SPEC.md:1430-1434 "A 404/410 marks the row `source_state='closed'` ... Nothing else closes a row"
- docs/SPEC.md:1444-1447 "greenhouse, lever, ashby, pinpoint and workable by board absence; workday, smartrecruiters, oracle and jobvite by a 404/410 here; phenom, icims, custom and browser do not close"
- docs/SPEC.md:1453, 2164 SmartRecruiters "`active=false` confirms source closure"
- docs/SPEC.md:2191-2195 "Closure is `source_state='closed'` ... A closed posting is not screened, not JEV-assessed, not rechecked, and not in 'Postings for you'; a later list observation reopens it"
- docs/SPEC.md:2184 "`closed` first, for any `source_state='closed'` posting whatever its lifecycle or status"
- docs/SPEC.md:1503-1506 MCP `list_jobs` `closed` (`exclude` default, `only`, `all`)
- docs/SPEC.md:2196-2197 "`prisma/migrate-expired-230.mjs` ... turns stored `expired` rows into `new` + `closed`"
- docs/SPEC.md:1912 companion column "source_last_check_outcome ... // not_checked|found|confirmed_closed|inconclusive"

SYNONYMS: "source availability" (782, 1457), "confirmed source state" (1539, 2637),
"closed at its source" (2176, 2530), "closure" (2191), "dead link" (1420), "delisted"
(1379), tallies `closed_by_absence` / `inactive` (489-490) and expire `closed` (497). The
legacy `pipeline_status` value `expired` named the same condition (2190-2197).

### stage

- Worker stage: docs/SPEC.md:100 "no model stage is built or called"; 176 "Optional model stages"; 477-479 "Each stage's tally is written as it finishes (`counts_json` keys `fetch`, `feed` per feed name, `expire`, `verdict` (`aged_out`), `screen`, `triage`)"; 1338-1340 "Stateless stage functions ... `run_fetch` -> (`run_feed`) -> `run_expire` -> `run_screen`. Every stage wraps each item in try/except"; 2050 "null = no model stage runs"; 2199 "Stage gating is strict"
- Evaluation stage: docs/SPEC.md:887 "Both stages take only `pending` postings inside one shared window" (requirements + triage); 892 "The stage that finishes a posting writes the verdict"; 955 "**triage**, the keep/skip stage"; 1508 "the requirements stage's"
- Discovered Jobs funnel stage: docs/SPEC.md:2175-2176 "(`stage` `for_you`, the default; #207) is the funnel stage `keep`"; 2184 "Every posting except terminal `removed` is in exactly one stage ...: `closed` first ..., else `other` when no longer `new`, else its effective status: `keep`, `skip`, `discarded`, `pending` or `not_evaluated`"; 2335-2336 "`stage` in `for_you` (default), the funnel stages or `all`"; 1798 "no stage tabs, counts or debug cells"; 2573 "retired stages and filter keys rejected"
- Intake funnel stage: docs/SPEC.md:2524-2527 "stages `filters` ..., `new` ..., `evaluated` ..., `requirements` ..., `triage` (`skip`), `closed`, then `open`. Each stage's input is the previous stage's output"
- Fetch hydration: docs/SPEC.md:687 "Shared detail stage (`fetch/_detail.py`)"
- Undefined reference: docs/SPEC.md:2563 "the Stage 4 fallback obeys the same floor" (no "Stage 4" is defined anywhere in either document)
- docs/SCORING.md:65, 387, 832 "so a later stage can still see the gap" (the later stage is not named); docs/SCORING.md:652 "the JEV stage"
- docs/SPEC.md:1899 "pipeline_error // last stage error (history: no current writer)"

MEANINGS (5): worker pipeline stage; evaluation stage (requirements / triage); Discovered
Jobs funnel stage (a per-posting bucket); intake funnel stage (a per-pass count); the
fetch "detail stage". The pass-record key `verdict` is listed among stage tallies (479)
although no stage of that name is described; the state machine calls it "age-out" (2151).

### status

- Application status: docs/SPEC.md:1865 "status String // one of STATUSES"; 2100-2101 "Statuses (funnel order): `Applied` -> `Screening` -> `Interviewing` -> `Offer` -> `Accepted`; terminals `Rejected`, `Withdrew`"; 2365-2368 "Status is the latest history row"
- Posting lifecycle: see pipeline_status (docs/SPEC.md:2188, 2190 "terminal legacy status")
- Effective status: docs/SPEC.md:1494-1497, 2184, 2338 "`status` (effective)" (see "effective status")
- MCP filter: docs/SPEC.md:1500-1503 "`list_jobs` takes `status` (`shown` default, `all`, or one status)"; 1511 "`status_counts`"
- Pass: docs/SPEC.md:2058 "status String // running | ok | failed"
- Board: docs/SPEC.md:1989 "last_fetch_status // ok | disabled | an observation_error_category"
- Setup: docs/SPEC.md:1594 "`get_setup_status`"; 1772 "`getSetupStatus`"
- Activity: docs/SPEC.md:1815 "a system status strip"
- Migration wording: docs/SPEC.md:907-908 "backfills every verdict once from today's status rules"
- Ambiguous uses: docs/SPEC.md:1548 "It never decides the posting's status" (triage_summary); 2608 "The gate never changes a row's status"; 2184 "whatever its lifecycle or status"

MEANINGS (7+): application status; posting pipeline_status; posting effective status;
MCP status filter value (`shown`/`all`); pass status; board fetch status; setup status.
"Screening" is both an application status (2100) and the name of the worker's
hard-requirements stage.

### state

- docs/SPEC.md:222 "`pipeline_status` state machine"; 2141 "Pipeline state machine"
- docs/SPEC.md:1907, 2072 `source_state` (unknown|available|closed)
- docs/SPEC.md:1927 `job_screenings.state` "complete | provider_error"; 1962 `job_jev_assessments.state` "complete | provider_error"; docs/SCORING.md:131 "`state` = `complete` | `provider_error`"
- docs/SPEC.md:965 "`pipeline_status` and screen state are never touched"; 1510 "`get_job` adds the triage state, model, cost and attempt times"
- docs/SPEC.md:1485 "unknown lifecycle states"; 1546 "Unknown lifecycle state always needs review"; 782-783 "known unscored states"
- docs/SPEC.md:1816-1817 the last pass's "state (finished in a duration, running for, failed with its `error_category`)"
- docs/SPEC.md:1813 board health "one state"
- docs/SCORING.md:130 "a posting's lifecycle state"

MEANINGS (6): pipeline_status value; source_state; screening-row state; JEV-row state
("triage state"); pass state (= `worker_runs.status`); board health state. Neither
document presents a single list called "posting states".

### screen / screening / hard requirements / requirements

- docs/SPEC.md:28-29 "Hard-requirements screening is supported optional assistance"
- docs/SPEC.md:96-97 "A worker pass fetches postings and screens them against the candidate's hard requirements (`--fetch-only` stops before the screen)"
- docs/SPEC.md:195-196 diagram "screen (hard requirements; result in job_screenings) [location: deterministic code gate off the board field, not the LLM]"
- docs/SPEC.md:432-433 "A pass is fetch -> feed -> expire -> standalone hard-requirements screen (`pipeline.run_screen`)"
- docs/SPEC.md:800-804 "`screening/` - the hard-requirements screen ... There is no fit scorer ... seniority is JEV's `required_yoe_for_candidate` question"
- docs/SPEC.md:806-811 "The hard-requirements SCREEN is injected as one seam - `extract(prompt, schema) -> dict`"
- docs/SPEC.md:840-844 backend `none`: "no LLM call at all ... runs only the code-side location + intern gates. LOW RECALL on sponsorship"
- docs/SPEC.md:846-848 "The code-side gates run BEFORE the model call and short-circuit it"
- docs/SPEC.md:869-874 "Screen lifecycle. `pipeline.run_screen` applies `screen_posting` and the deterministic hard-requirement rules to pending in-window `new` postings ... A completed result is final and never re-run"
- docs/SPEC.md:884-886 "fetch -> requirements -> triage (when configured) -> a stored verdict"; 893 "a requirements disqualification (fetch gate or screen) is `discarded`"
- docs/SPEC.md:925-928 "The screen reads `screen_candidate()`: the hard requirements plus the derived highest degree ...; `None` when nothing is set (no gate, no screen call)"
- docs/SPEC.md:1025-1039 "extracts each requirement (degree, work authorization, clearance) as a JOB fact semantically. CODE then decides pass/fail"
- docs/SPEC.md:1213-1215 "Location is a deterministic code gate"; 1277-1279 "a `locations`-only candidate makes no SCREEN call ... The screen prompt carries no location clause"
- docs/SPEC.md:1281-1291 `exclude_internships` / `exclude_contract` title gates, "recorded under the screen key `employment_type`"
- docs/SPEC.md:1417-1419 "`run_screen` is the standalone screen"
- docs/SPEC.md:1518-1521 "`screen_outcome` ... `not_screened`, `provider_error`, `disqualified`, `no_disqualifier_found` and `unknown`. The positive outcome is advisory and does not establish full qualification"
- docs/SPEC.md:1544-1548 "display-only `triage_summary` of the requirements result (`job_screenings`)"
- docs/SPEC.md:2035-2039 profile columns marked "hard requirements (screen)": locations, work_authorization, security_clearance, exclude_internships, exclude_contract
- docs/SPEC.md:2199-2206 "Stage gating is strict ... An empty `candidate` block skips the model call; deterministic location/internship gates still run"
- docs/SPEC.md:2489 "Hard-constraint screening"; 2671-2675 "The screen extracts, code decides"
- docs/SCORING.md:3 "the hard-requirements screen"; 14-16 scope; 37-43 "Is this posting disqualified? ... must be answered for every posting"; 73 "The model EXTRACTS a fact. CODE applies the constraint and makes the decision"; 110-126 "the candidate's hard requirements"; 159 "Free by default (local), runs on every eligible posting, has no resume"; 316 "All five checks below"

MEANINGS: "screen" is used for (a) the model extraction call only ("SCREEN call",
1278; "no gate, no screen call", 928), (b) the whole requirements stage including the
deterministic gates (869-871), and (c) the stored result ("screen verdict"). "Requirements"
(885, 893, 1508, 2526) is the stage name used by the evaluation lifecycle, the funnel and
the intake funnel for the same thing.
SYNONYMS: "hard-requirements screen" / "standalone screen" / "standalone screening" /
"screen-only" (143, 445, 796, 1417, 1689) / "requirements" / "requirements stage" /
"Hard-constraint screening" (2489) / "hard-requirement engine" (801) / "SCREEN".
Gate names for the code-side part: "deterministic gate" (102, 2567), "code-side gates"
(846), "fetch gate" (893, 1383), "ingest-gate" (2205), "requirements-gate" (497), "stub
gate" (627), "`keep`-gate" (650), "Gate discards" (1380), "intern/location gate" (213).
Result names: "requirements result" (215, 1363, 1544, 2205), "standalone result"
(1522), "screening row" (docs/SCORING.md:602), "screen verdict", "requirements miss"
(2302), "gate miss" (215).

### triage

- docs/SPEC.md:954-955 "JEV keep/skip filter ... User-facing this is **triage**, the keep/skip stage; JEV is its one provider"
- docs/SPEC.md:885 "requirements -> triage (when configured)"; 894-899 (verdict rules)
- docs/SPEC.md:928-935 "Triage reads `triage_texts()` ... Triage has nothing to judge, and is skipped with a log line, without a target role or a custom context"
- docs/SPEC.md:499-501 pass tally "triage the `run_jev` tally ... or `{"skipped": no_api_key | no_profile | invalid_packs | <provider category>}`"
- docs/SPEC.md:966-967 "An operator override (`job_triage_overrides`, set through MCP `override_triage` or web 'Not interested')"
- docs/SPEC.md:1776-1777 "triage (a target role or custom context) are optional steps"
- docs/SPEC.md:1800 "triage's 7-day window" / "makes Not interested a triage `skip` override"
- docs/SPEC.md:2042 "target_roles ... // preferences (triage)"; 2116 Settings section "triage (default or custom packs ...)"
- docs/SPEC.md:2176-2179 "Without triage the worker stores `keep` once the hard requirements pass ... `getJobsMode` (triage configured in the profile: a target role or a custom triage context)"
- docs/SPEC.md:2526-2527 intake funnel stage "`triage` (`skip`)"
- Second sense - requirements summary: docs/SPEC.md:1543-1548 "a display-only `triage_summary` of the requirements result (`job_screenings`): one of `rule_disqualified`, `screen_disqualified`, `candidate`, or `needs_review` ... It never decides the posting's status"; 1706-1708 "a derived `triage_summary`: rule-based rejection, standalone screening rejection, candidate retained for fit research, or needs review. Triage feeds the funnel stage"; 2184 "The display-only triage summary of the requirements result"; 2186 "Triage evidence with duplicate object members ..."; 2626 "Web/MCP triage classification"
- Third sense - human review: docs/SPEC.md:198 "Phase 2 - Triage & tracking (apps/web, browser)"; 254 "you (browser): triage, apply by hand, track"
- Fourth sense - backlog: docs/SPEC.md:10 "BACKLOG.md (residual triage)"
- Rejected filter key: docs/SPEC.md:2337 "`triageStatus`"
- docs/SCORING.md: the word "triage" does not occur

MEANINGS (4): (1) the keep/skip stage after the screen; (2) `triage_summary`, a
classification of the REQUIREMENTS result; (3) the human's browser review; (4) backlog
triage. Sense (1) and sense (2) point at different stages.
SYNONYMS for sense (1): "JEV", "JEV keep/skip filter", "the keep/skip stage", "the paid
JEV keep/skip filter" (98).

### JEV

- docs/SPEC.md:29-31 "The opt-in JEV keep/skip filter (`--jev`, S7.1) runs after the screen and narrows a reported approximately 200-posting daily load"
- docs/SPEC.md:97-98 "with `--jev`, runs the paid JEV keep/skip filter over screened survivors"
- docs/SPEC.md:954-957 "JEV keep/skip filter (`jev.py`, `pipeline.run_jev`, opt-in `--jev`) ... JEV is its one provider ... two native OpenRouter JEV calls (`typesafe/jev-1.13`)"
- docs/SPEC.md:971-978 caps (`--jev-limit` default 300, `--jev-max-usd` default 0.10), "No policy hash is stored or compared"
- docs/SPEC.md:988-999 "`--jev-backend` / `JEV_BACKEND` (#178): `openrouter-native` (default ...) or `extract`, which ... sends it through the screen backend's `extract` seam ... UNVALIDATED"
- docs/SPEC.md:803-804 "seniority is JEV's `required_yoe_for_candidate` question"
- docs/SPEC.md:1957-1959 "JEV keep/skip filter (worker `run_jev`). One assessment per posting, made once"
- docs/SPEC.md:2149-2150 "jev: new, pending, passed -> new (job_jev_assessments; verdict keep|skip; --jev only)"
- docs/SPEC.md:1740-1741, 1825 Activity: "JEV assessments", "JEV cost 7d", "JEV assessed 24h"
- docs/SPEC.md:1509 MCP row field "`jev {reasons, override}`"
- docs/SCORING.md:9-10 "the optional paid JEV keep/skip filter after the screen (`--jev`; SPEC S7)"; 12, 16 (out of scope), 47 "JEV (keep/skip) or the human answers it downstream"; 652 "The same breaker shape guards the JEV stage"; 762

MEANINGS: (a) the keep/skip stage itself; (b) the external model/provider
(`typesafe/jev-1.13`) behind it; (c) a field/table/flag prefix (`jev`, `job_jev_assessments`,
`--jev`). With `--jev-backend extract` the stage is still called JEV while the provider is
the screen backend (988-991), against "JEV is its one provider" (955).
The acronym is never expanded in either document.

### assessment

- docs/SPEC.md:964 "One row per posting lives in `job_jev_assessments`"; 1957 "One assessment per posting, made once"; 1740-1742 "JEV assessments ... (the latest assessment per posting: a re-assessment overwrites its row ...)"
- Fit: docs/SPEC.md:783 "no fit assessment or application link"; 1450; 1895 "score_detail // JSON: assessment scorecard (seniority/domain/must_haves/nice_to_haves/summary)"; 2082 "Fit assessment revision lives in `score_detail.source_content_revision`"; docs/SCORING.md:153 "(`assessment`, `recommended_resume`, ...) survive on legacy rows only"
- Screen: docs/SPEC.md:1522 "never creates a standalone result or assessment time"; 2184 "screen assessment time is never presented as source freshness"; 2636 "completed fit and standalone assessments capture the source revision"; 2646
- Inputs: docs/SPEC.md:785 "changes assessment inputs only after validation"; 2081
- Freshness: docs/SPEC.md:2084-2086 "Freshness is derived per assessment: no assessment -> `not_assessed`, matching revision -> `current`, older revision -> `stale` ..."
- Offline tooling: docs/SPEC.md:776 "assessment view"; 1839-1842 "Offline assessment panel ... not routed into the deployed UI"
- Re-assessment: docs/SPEC.md:1594 "there is no re-assessment count"; 2122 "A save re-assesses nothing already evaluated"
- Legacy application status name: docs/SPEC.md:2104 "Online Assessment"

MEANINGS (5): a JEV row; a retired fit scorecard; a screen result; the offline
preselection view; the JD content ("assessment inputs").
SYNONYMS: "evaluation", "screening", "result", "judged" are all used for the act of
producing one.

### evaluation / evaluated

- docs/SPEC.md:884-886 "Evaluation lifecycle (#225). A `new` posting is evaluated once: fetch -> requirements -> triage (when configured) -> a stored verdict"
- docs/SPEC.md:105 "The first confirmed pass evaluates the pending postings still in the window"
- docs/SPEC.md:1779 button "Confirm profile and start evaluating"
- docs/SPEC.md:2207 "Each posting is evaluated at most once, inside the window"
- docs/SPEC.md:2525-2526 intake funnel stage "`evaluated` (`pending`, `not_evaluated`)"
- docs/SPEC.md:901, 1934 `evaluator_version` ("recorded, never compared"); docs/SCORING.md:133 "`evaluator_version` = `screen-v1`"
- Offline sense: docs/SPEC.md:32-34 "the offline preselection tooling remains as evaluation tooling"; 776-777 "shadow evaluation for offline evaluation"
- Document / gate sense: docs/SPEC.md:11, 42 EVALUATION.md "scopes model checks"; 2875 `make eval-screen`; docs/SCORING.md:680-686 "5. Evaluation"

MEANINGS (3): the production once-only judging of a posting (requirements + triage);
offline measurement tooling (preselection); the eval gates / EVALUATION.md.

### evaluation window

- docs/SPEC.md:887-891 "Both stages take only `pending` postings inside one shared window: `posted_at`, else `created_at`, on or after now minus `pipeline.EVALUATION_WINDOW_DAYS` (7). Inside it, deferred work (a cap, the breaker, a retryable provider error) keeps its place; each pass first ages every pending posting outside it to the final `not_evaluated` (`db.age_out`)"
- docs/SPEC.md:102, 105 "pending in-window postings" / "still in the window"
- docs/SPEC.md:870 "pending in-window `new` postings"; 956; 970 "inside the shared window only"
- docs/SPEC.md:1513 "aged out of the window unfinished"
- docs/SPEC.md:1800 "triage's 7-day window"
- docs/SPEC.md:1826-1827 "postings aged out of the evaluation window unevaluated, 7d and total (verdict `not_evaluated`)"
- docs/SPEC.md:2147, 2151, 2207-2209 state machine / invariant
- docs/SCORING.md: no evaluation window is mentioned (row selection at 634-635 has no window)

SYNONYMS: "one shared window" (887), "the window", "the shared window" (970),
"the evaluation window" (1826), "triage's 7-day window" (1800), "in-window". The 7 is a
code constant (`pipeline.EVALUATION_WINDOW_DAYS`), not described as a setting.

### max_age_days / age

- docs/SPEC.md:212 "`max_age_days` freshness drop"
- docs/SPEC.md:543-548 "a `max_age_days` freshness drop (a parsed `posted_at` older than N days is dropped; `0`/omitted `max_age_days` and a null/unparseable `posted_at` both keep the posting - err toward keep)"
- docs/SPEC.md:924-925 "`max_age_days` (drop a parsed `posted_at` older than N days; `0` = off; a null/unparseable date is kept)"
- docs/SPEC.md:2034 "max_age_days Int @default(0) // 0 = off"
- docs/SPEC.md:517-521 config key, "seed-only"
- docs/SPEC.md:474 recorded in the pass record's effective config
- docs/SPEC.md:645-650 "`max_age_days` also gates a workday stub: ... ("Posted N+ Days Ago") ... treating the number as a lower bound ... 'Today'/'Yesterday' and any other locale or wording leave `posted_at` None (kept)"
- docs/SPEC.md:2227, 2236-2251 feed: "the age gate" runs on the feed's `date_posted`, then "a second time, on the board's own date"
- docs/SPEC.md:487, 493-496 tallies `dropped_age`, `dropped_age` (feed date), `dropped_age_board`
- docs/SPEC.md:2524 intake funnel `filters` (`title`, `age`, `feed_gate`)
- docs/SPEC.md:1906 "posted_at // board posting date YYYY-MM-DD; scrape-date fallback for dateless boards; null on legacy pre-backfill rows"
- Other "age": docs/SPEC.md:479 `aged_out`; 890 "ages every pending posting outside it"; 1796 "posted age ('3d ago')"; 1820 "aged out"

MEANINGS (2 mechanisms share the word): the fetch-time age gate (`max_age_days`, on a
parsed `posted_at`, posting never stored) and the evaluation-window age-out (7 days, on
`posted_at` else `created_at`, posting stored and set `not_evaluated`).
SYNONYMS for the fetch gate: "freshness drop", "max-age", "age gate", "the free
title/exclude/age gates" (704), "stale stub" (647).

### preselection

- docs/SPEC.md:32-34 "Ranking within `keep` is not a product goal; the offline preselection tooling remains as evaluation tooling"
- docs/SPEC.md:775-778 "`preselection/` - offline, provider-free tooling. Synthetic review batches, assessment view, rehearsal, candidate profile, frozen replay and shadow evaluation for offline evaluation; nothing on the production path imports it"
- docs/SPEC.md:1839-1842 "Offline assessment panel ... renders only the bounded synthetic projection of the preselection tooling; ... not routed into the deployed UI"
- docs/SCORING.md: not mentioned

MEANING: one (offline tooling). The term itself is not defined (what is preselected is
not stated in the zone; the README it links to is out of zone).

### ranking / rank

- docs/SPEC.md:32 "Ranking within `keep` is not a product goal"
- docs/SPEC.md:143-145 "Personal-fit ranking and delivery are not prerequisites for reading source evidence"
- docs/SPEC.md:985-986 "Ranking within `keep` was measured and rejected (it tied publication-time order)"
- docs/SPEC.md:1005 pack validation lives in "`ranking/native.py`"
- Degree rank (different sense): docs/SPEC.md:936 `DEGREE_RANK`; 1032, 1173 "`min(rank)`"; docs/SCORING.md:85, 328-351, 706, 854
- docs/SCORING.md: no statement about ranking postings

### score / score_detail / fit

- docs/SPEC.md:29 "the fit scorer is removed"; 106-108 "There is no fit scorer and no notification stage; the stored fit verdicts in `score_detail` are history the web and MCP still read"; 802 "There is no fit scorer"; 1015 "No fit module exists to import"
- docs/SPEC.md:93 "the web app retains manual tracking and fit-oriented discovered-job views"
- docs/SPEC.md:199 diagram "review JD + match analysis"
- docs/SPEC.md:1895 "score_detail String? // JSON: assessment scorecard ..., insufficient_context flag, screen, disqualification, recommended_resume, scorer provenance ... on fit-scored rows (pre-S2.1 rows: matched/missing keywords + reasoning)"
- docs/SPEC.md:905-906 legacy discard: "the screen verdict in `score_detail`" ... "`score_detail` cleared"
- docs/SPEC.md:1521, 2184 "legacy `score_detail.screen` is reported separately and never creates a standalone result"
- docs/SPEC.md:1540 "independent fit/screen freshness"; 2082 "Fit assessment revision lives in `score_detail.source_content_revision`"
- docs/SPEC.md:1542 "`get_job` and `get_ats_record` return no fit-scorer columns (#174)"
- docs/SPEC.md:1548, 1707, 2184 "retained for fit research, not qualified"
- docs/SPEC.md:1835 "`JobDetailModal` (JD + score detail)"
- docs/SPEC.md:2158-2159 "`scored`, `notified` and `failed` ... are the retired fit scorer's history, still read by the web and MCP"
- docs/SPEC.md:2336-2338 "The retired fit score and verdicts gate nothing and are not shown; `bucket`, `minScore`, `cause`, `triageStatus` and the `score` sort are rejected filter keys"
- docs/SPEC.md:446-448, 782-783, 1448-1450 "unscored" rows = rows "without a fit assessment or application link"
- docs/SPEC.md:1005 JEV pack question type "`score`" ("an ordered list of labels for `score`")
- docs/SPEC.md:2542, 2572, 2616, 2629, 2634, 2636-2638 traceability rows that still name fit / score / "Matched" (see Q11)
- docs/SCORING.md:10-12 "The old fit scorer and Telegram notify are removed from the code. What survives of them here is S6.4"
- docs/SCORING.md:45-47 "How well does this posting fit? This is a judgment ... It is not the screen's job: JEV (keep/skip) or the human answers it downstream"
- docs/SCORING.md:151-153 "keys in `job_postings.score_detail` (`pipeline._score_detail`) ... `score_detail` keys from the removed fit scorer ... survive on legacy rows only"
- docs/SCORING.md:760-779 "Constraints carried over from the retired fit scorer"; 767 "A numeric score is noise at band edges; categorical verdicts are not"; 796-798 table rows

MEANINGS: "fit" = (a) the removed scorer and its stored rows, (b) the downstream judgment
question ("fit research", docs/SCORING.md:45), (c) residue in view names ("fit-oriented",
"match analysis", "Matched details"). "score" additionally names a JEV pack question type
(1005) and survives in "unscored" (= no fit assessment).

### profile (candidate_profile, personal_profile, jev_profile, candidate_preferences, resume)

- docs/SPEC.md:920-921 "Candidate profile (`profile.py`, #224). One `candidate_profile` row (S8), the only candidate input; `run._profile_for_pass` reads it once per pass"
- docs/SPEC.md:921-925 "Fetch reads the search scope: `title_include` ..., `title_exclude` ... and `max_age_days`"
- docs/SPEC.md:925-928 "The screen reads `screen_candidate()`: the hard requirements plus the derived highest degree"
- docs/SPEC.md:928-934 "Triage reads `triage_texts()`: the background and preferences rendered as the context ... or `custom_triage_context` verbatim when set"
- docs/SPEC.md:468-469 "The worker reads no resume or profile file"
- docs/SPEC.md:517-521 config keys `title_filter`, `title_exclude`, `max_age_days`, `candidate`, `jev_dir` are "seed-only (#224): they fill the DB-owned `candidate_profile` row once, when no row exists; after that the row wins"
- docs/SPEC.md:939-952 seeding and `migrate_profile`: "from the legacy `candidate_preferences` / `jev_profile` rows read out of the pre-push backup"
- docs/SPEC.md:1011-1013 "The legacy `jev_dir` layout (`profile-binding.json`, `question-pack.json`, `yoe-pack.json`, `yoe-context.txt` ...) is read only to seed"
- docs/SPEC.md:957 "the preference question pack with the approved profile"; 991 "the JEV profile and experience context"
- docs/SPEC.md:872, 901, 964, 1507-1508, 1938, 1969 `profile_version` ("recorded, never compared"; "display only")
- docs/SPEC.md:98-99, 2050 `confirmed_at` (see "confirmation gate")
- docs/SPEC.md:2030-2052 model: search scope / hard requirements / background / preferences / custom packs / custom triage context / version / actor / changed_at / confirmed_at
- docs/SPEC.md:2113-2123 "`/settings` holds the one candidate profile form"
- docs/SPEC.md:1591-1594 `get_candidate_profile`; 1573-1577 `set_candidate_profile`
- In-code object: docs/SPEC.md:517 "`candidate` (with `is_empty()`)"; 1025 "a non-empty `candidate`"; 2201-2202 "An empty `candidate` block"
- Offline: docs/SPEC.md:776 preselection's "candidate profile"
- Resume: docs/SPEC.md:1015 "no resume is loaded"; 1026 "no resume in the prompt"; 1895 `recommended_resume`; 2695-2699 privacy; docs/SCORING.md:159 "has no resume"
- docs/SCORING.md:110 heading "2.2 Input: the candidate's hard requirements"; docs/SCORING.md:112 "Operator-configured, read from `config.yaml`"; docs/SCORING.md:117 `highest_degree` is commented "free text, rank-matched"
- docs/SCORING.md:777-779 "Tune the candidate profile, not the prompt" (a retired-fit-scorer result)

MEANINGS: `candidate_profile` (the DB row) is "the only candidate input" in SPEC; SCORING
still describes the hard requirements as a `config.yaml` block (see Q11). "candidate
profile" also names an offline preselection artefact (776) and, in docs/SCORING.md:777,
the retired scorer's profile. `personal_profile` does not occur in either document.
`jev_profile` and `candidate_preferences` occur only as legacy tables (941-943).
SYNONYMS / naming drift: `title_include` (profile column: 212, 922, 2032) vs
`title_filter` (config key and function argument: 517, 541-545, 2227, 2591, 2812);
"search scope" (921, 2032, 2114) vs "filters" (2524) vs "pre-filter" (543); "`candidate`
block" vs "candidate profile" vs "hard requirements".

### keep

- Verdict / status value: docs/SPEC.md:886, 894-899, 963, 1496, 1897, 2148-2149, 2176-2177, 2184
- "Postings for you": docs/SPEC.md:2175-2177 "is the funnel stage `keep`: still `new`, not closed at its source, effective status `keep`. Without triage the worker stores `keep` once the hard requirements pass"
- Jobs badge: docs/SPEC.md:1770-1771 "keep postings first fetched in the last 24h"
- Override: docs/SPEC.md:1495 "`keep | skip`"; 1499-1500 "`keep` also rescues a requirements discard"
- Screen-level policy: docs/SPEC.md:548 "err toward keep"; 1074 "Every uncertainty resolves toward KEEP"; 1292 "errs toward keep (not disqualified)"; 2439; docs/SCORING.md:57 "Every uncertainty in this system therefore resolves toward KEEP"
- Title keep-list: docs/SPEC.md:212 "`title_include` keep-list"; 545 "the positive `title_filter` keep-list"; 922 "keep a title containing any keyword, substring"
- Feed keep-list: docs/SPEC.md:530 "`categories` keep-list"; 749-750
- Stub gate: docs/SPEC.md:627 "an optional `keep` stub-gate"; 650; 1344
- Fetch tally: docs/SPEC.md:1991 "last_kept // stored with a description (gate discards, bodyless excluded)"; 2301-2303 "`kept` is postings stored with a description"; 1810 "N listed, filters kept 0"; 2313 `kept_zero`
- Feed: docs/SPEC.md:1390 "keep only the surfaced ids"; 2225 "keep-only-surfaced"
- Intake funnel: docs/SPEC.md:2530 "`open` is verdict `keep`, not closed at its source"

MEANINGS (6): final verdict; override decision; "do not disqualify" at check level; a
title/category keep-list match; the stub-gate callable; the fetch `kept` count (stored
with a description - which, per 2301-2302, excludes gate discards, so "kept" at fetch is
not "keep" the verdict).
SYNONYMS for the verdict sense: "for you", "open" (intake funnel), "candidate"
(triage_summary), "survivors" (98). MCP `shown` is wider (it hides only skip, discarded
and closed: 1500-1505).

### skip

- Verdict: docs/SPEC.md:886, 959-963, 1496, 1897, 2149, 2184; 31 "MCP `list_jobs` hides its current `skip` verdicts by default"; 1501
- Override: docs/SPEC.md:1495, 1572; 1800-1801 "makes Not interested a triage `skip` override (actor `web`) with an Undo toast that clears it"
- Stage not run: docs/SPEC.md:101-102 "`skipped: profile not confirmed`"; 500 "`{"skipped": no_api_key | no_profile | invalid_packs | <provider category>}`"; 934; 979; 1009
- Other: docs/SPEC.md:961 "`jev.YOE_SKIP` key"; 2202 "skips the model call"; 2454 "a skipped slot is not made up"

MEANINGS (3): the triage verdict; the operator's override decision; a stage/slot/call
that did not run.

### discarded

- Verdict: docs/SPEC.md:893-894 "a requirements disqualification (fetch gate or screen) is `discarded`"; 215-217 "a gate miss is stored `new` with a completed requirements result (`job_screenings`, backend `deterministic` ...) and the final verdict `discarded`"; 1363-1365; 2144-2148; 2184; 2552 "Disqualified -> `discarded`"
- Legacy pipeline_status: docs/SPEC.md:505; 905-906; 1896 "`discarded` is legacy"; 2434; still selectable by the SmartRecruiters refresh at 1449, 2162
- Tallies: docs/SPEC.md:487 "`discarded` + `discarded_by_reason` (failed check names)"; 497 "`discarded` (requirements-gate discards among them)"; 103 "`would_discard` by reason"
- docs/SPEC.md:1501 MCP `shown` "hides `new` postings whose status is `skip` or `discarded`"
- docs/SPEC.md:2434-2437 "a wrong discard stays discarded, visible under its rejected bucket with its kept `disqualification_reason`"
- docs/SCORING.md:149-152 "a posting the deterministic checks ... already disqualify is inserted `discarded`, with the same ... keys in `job_postings.score_detail`"
- docs/SCORING.md:54 "A wrongly discarded posting is reviewed by nobody"

MEANINGS (2 stored fields): `verdict='discarded'` (current, per SPEC) and
`pipeline_status='discarded'` (legacy, per SPEC; the only form SCORING describes).
SYNONYMS: "disqualified" (screen result; screen tally `disqualified_by_reason` at 498 vs
fetch tally `discarded_by_reason` at 487), "requirements discard" (1499), "requirements
miss" (2302), "gate miss" (215), "rule_disqualified" / "screen_disqualified"
(triage_summary), "rejection" (1706-1707), "rejected bucket(s)" (1364, 2436), "Screen
rejected" (2508), "Discarded-bucket" (856), "killed" (849, 854), "deleted" / "deletes a job"
(docs/SCORING.md:429, 741, 817, 827).

### not_evaluated

- docs/SPEC.md:890-891 "each pass first ages every pending posting outside it to the final `not_evaluated` (`db.age_out`), counted in the pass record and on Activity"
- docs/SPEC.md:897-899 untriaged postings age out to `not_evaluated`
- docs/SPEC.md:911-912 migration: "unfinished work `pending` in the window, else `not_evaluated`"
- docs/SPEC.md:1513 "(`not_evaluated` = aged out of the window unfinished)"
- docs/SPEC.md:1826-1827 Activity "aged out of the evaluation window unevaluated, 7d and total (verdict `not_evaluated`)"
- docs/SPEC.md:2151 "age-out: pending, outside window -> unchanged (verdict not_evaluated)"; 2209
- docs/SPEC.md:2184 a funnel stage; 2525-2526 intake funnel `evaluated` (`pending`, `not_evaluated`)
- docs/SPEC.md:977 a `request_too_large` JEV row "is never retried (it ages out)"
- docs/SCORING.md: not mentioned

SYNONYMS: "aged out" (479, 1820), "unevaluated" (1826), "unfinished" (911, 1513).

### pending

- docs/SPEC.md:1897 default verdict; 1898 "when the verdict left pending"
- docs/SPEC.md:100-101 before confirmation "the postings stay `pending`"
- docs/SPEC.md:887, 890 "Both stages take only `pending` postings"; "deferred work ... keeps its place"
- docs/SPEC.md:897-898 passed-but-untriaged "stays `pending`"
- docs/SPEC.md:2144, 2147, 2149, 2151 state machine; 2184 funnel stage; 2525 intake funnel
- docs/SPEC.md:1777-1778 "how many postings are still waiting" (same thing, different word)
- Other senses: docs/SPEC.md:2184 "Pending or failed list requests" (UI request); 2595 "pending/dead flags" (Sources tab; not defined in the zone)

### removed

- Legacy status: docs/SPEC.md:1686 "always excludes terminal `removed` rows"; 1896; 2156 "(legacy) removed -> removed (terminal; the retired bulk Remove wrote it)"; 2184; 2188 "`removed` is a terminal legacy status ... nothing writes it now ... the Discovered Jobs view hides it from every stage"; 2356, 2359, 2401
- Product verb: docs/SPEC.md:26-27 "every open job the candidate can actually get, the rest removed with a stated reason"; 126-127 "removes what the candidate is ineligible for, with a stated reason"
- Feature removal: docs/SPEC.md:29 "the fit scorer is removed"; docs/SCORING.md:10, 153
- Watchlist: docs/SPEC.md:1571-1572, 1582-1583 "`remove_source` ... the one removal"; 2003 "action // add | remove"

MEANINGS (3): a legacy posting status that nothing writes; the product-direction verb
for elimination (which in the stored model is `discarded` / `skip` / never-stored drops,
not `removed`); watchlist row deletion.

### expired

- docs/SPEC.md:1896 a `pipeline_status` value; 2190 "`expired` is a terminal legacy status; it is in the `other` stage and nothing writes it"; 2196-2197 migration to `new` + `closed`
- docs/SPEC.md:1449-1450, 2162 refresh selects "`new`, `failed`, `discarded`, or `expired` rows"
- Stage name: docs/SPEC.md:433 "fetch -> feed -> expire"; 1420 "`run_expire` is the dead-link sweep"; 2152 "expire: new|scored|notified, detail source, board 404/410 -> unchanged (source_state='closed' ...)"; 497 tally "expire `checked`, `closed`, `inconclusive`"; 1438 "wrongly expiring a live match"
- docs/SCORING.md:631 "after fetch / feed / expiry"

MEANINGS: the status is legacy; the stage (`expire`, `run_expire`, "expiry") keeps the
name and now writes `source_state='closed'`.

### closed

- docs/SPEC.md:1907, 2072 `source_state` value (see source_state)
- docs/SPEC.md:2184 funnel stage "`closed` first"; 1505 "the web files it only under its `closed` stage"
- docs/SPEC.md:2525, 2527 intake funnel: `closed` appears inside stage `new` ("`unreadable`, `closed`, `unaccounted`") and again as its own stage ("`triage` (`skip`), `closed`, then `open`")
- docs/SPEC.md:497 expire tally `closed`; 490 fetch tally `closed_by_absence`; 489 `inactive` ("a listed posting whose detail says closed")
- docs/SPEC.md:1503-1504 MCP parameter `closed`
- Unrelated sense "fixed set": docs/SPEC.md:1113, 1148 "closed vocabulary", 1479 "closed enum", 1964 "closed reason codes"; 1474 "closed-world annotations"; 2699 "Closed:" (a privacy incident)

### cut

- docs/SPEC.md:620 "a board cut short at 990 of 1,896 positions"
- docs/SPEC.md:2356 "tiers 1 and 2 are never cut, tier 3 is" (link suggestions)
- Not used in either document for eliminating postings; the phrase "cut-only" does not occur.

### drop / dropped

- docs/SPEC.md:212 "`title_exclude` drop + `max_age_days` freshness drop"
- docs/SPEC.md:545-548 "a negative `title_exclude` drop, and a `max_age_days` freshness drop (... is dropped ...)"
- docs/SPEC.md:923-924 "drop a title carrying any keyword as a whole word" / "drop a parsed `posted_at` older than N days"
- docs/SPEC.md:633-637 stub gate "honours only the `drop` verdict ... A dropped posting is never stored, so it has no id to reconcile"
- docs/SPEC.md:647-649 "a stale stub is dropped before its detail GET ... a mis-parse never drops a good posting"
- docs/SPEC.md:487, 493-496 tallies `dropped_title`, `dropped_age`, `prefilter_dropped`, `dropped_age_board`
- docs/SPEC.md:1369-1376 "a surviving posting with no description is dropped, logged, and recorded in `feed_unresolved` ... (dropping, not storing a discard, keeps the id re-fetchable ...)"
- docs/SPEC.md:2233-2234 "A listing the operator's config refuses is dropped outright, not recorded in `feed_unresolved`"
- docs/SPEC.md:2259 "Unresolvable listings are recorded, not dropped"
- docs/SPEC.md:2092 SmartRecruiters "drops a detail response whose `active` field is explicitly `false`"
- docs/SPEC.md:2566 "Fetch-time max-age + title_exclude drop"
- Other senses: docs/SPEC.md:1077, 2561 "the check is dropped" (docs/SCORING.md:460, 473 likewise); docs/SPEC.md:743 "Dropped: greenhouse embed-token"; docs/SPEC.md:947, 2105, 2411

MEANING as used for postings: not stored at all (contrast "discard" = stored with a
reason). The contrast is stated at 1375 ("dropping, not storing a discard") and 656
("`drop`/`discard` verdict").
SYNONYMS: "refused" (2230, 2233), "rejected" (629), "stub-rejected" (2602, 2605),
"filtered" / "filters kept 0" (1810), "ate" (556 "the posting it ate never surfaces").

### discard (verb / noun)

- docs/SPEC.md:631-632 "A stub-gated discard is still recorded, with an EMPTY description"
- docs/SPEC.md:656 "`drop`/`discard` verdict"
- docs/SPEC.md:1038-1039 "any `offers` keeps, else any `refuses` discards, else keep"
- docs/SPEC.md:1208-1209 "a false discard is reviewed by nobody. The floor is keep-direction only - it can turn a discard into a keep, never the reverse"
- docs/SPEC.md:1231 "Tier B *discards* only when corroborated"
- docs/SPEC.md:1380-1381 "Gate discards are exempt - the stub gate returns those deliberately un-hydrated and they never reach the screen"
- docs/SPEC.md:2205-2206 "An ingest-gate discard stores its requirements result (including `disqualification_reason`) in `job_screenings` so the UI can explain *why*"
- docs/SPEC.md:2302 "a gate discard is stored as a requirements miss and is not kept"
- docs/SPEC.md:2574 "no discard/reopen/bulk export" (web)
- docs/SCORING.md:54-55, 60, 63, 69 "is allowed to discard on its own, because it cannot hallucinate"; 574; 609; 862
- Other senses: docs/SPEC.md:774 "discards a render"; 2627 "discard an older response"; 2753

### removal

- docs/SPEC.md:1582-1583 "`remove_source` (`destructiveHint=true`), the one removal"
- docs/SCORING.md:534 "restored after removal measured worse" (a regex veto)
- Not used as a noun for eliminating postings in either document.

### override / rescue / "Not interested"

- docs/SPEC.md:36-37 "the Discovered Jobs 'Not interested' override (#207)"
- docs/SPEC.md:966-969 "An operator override (`job_triage_overrides`, set through MCP `override_triage` or web 'Not interested') is read-side only: JEV never reads or writes it"
- docs/SPEC.md:1494-1503 "An override is not bound to the posting's content revision and holds until cleared; `keep` also rescues a requirements discard ... a discard or skip overridden to `keep` is shown"
- docs/SPEC.md:1572 "`override_triage(job_id, keep|skip|clear, reason?)`"
- docs/SPEC.md:1655-1659 "one override per posting, reason at most 500 chars, recorded with the posting's current revision; each set, replace ... and clear lands in `audit_log`"
- docs/SPEC.md:1800-1801 "makes Not interested a triage `skip` override (actor `web`) with an Undo toast that clears it"
- docs/SPEC.md:1946-1955 model `job_triage_overrides`
- docs/SPEC.md:2184 "The override is not bound to the content revision, and `keep` rescues a requirements discard into 'for you'"
- docs/SPEC.md:2435-2436 "no reopen path exists yet (the override rescue of a discard is #226)"
- docs/SPEC.md:2499, 2508-2509 "there is no override path"
- docs/SPEC.md:2528-2529 intake funnel: "overrides not applied"
- Second "not interested": docs/SPEC.md:930, 2044, 2116 the profile preference list `not_interested` ("target roles / open to / not interested")

MEANINGS: "Not interested" is (a) the per-posting web button that writes a `skip`
override and (b) a preference list in the candidate profile. The web is described with
only the skip direction (1800-1801); `keep` overrides are described only through MCP
`override_triage` and the `/api/v1` route.

### brief / Daily Brief

- docs/SPEC.md:1608-1609 "MCP prompts: `daily_brief` (always; read-only, no write tools)"
- No other occurrence. Neither document describes what the brief contains, who composes it,
  or how it is delivered. "Daily Brief" as a capitalised product term does not occur.

### notify / notification

- docs/SPEC.md:106-107 "There is no fit scorer and no notification stage"
- docs/SPEC.md:173-174 "No mandatory model or notification service for local tracking/discovery"
- docs/SPEC.md:144-145 "Personal-fit ranking and delivery are not prerequisites"; 2542 "need no fit scoring or delivery"
- docs/SPEC.md:1896, 2152, 2158, 2184, 2200 legacy status `notified`
- docs/SPEC.md:2281-2282 "Canary self-tests and proactive banner alerting are deferred"
- docs/SCORING.md:10 "The old fit scorer and Telegram notify are removed from the code"

"Delivery" is used twice (144, 2542) and never defined.

### application / applied

- docs/SPEC.md:16-17 "a self-hosted, semi-automated job-application system"
- docs/SPEC.md:223-224 "'Mark Applied' is the seam between the two phases: it promotes a `job_postings` row into an `applications` row"
- docs/SPEC.md:2340-2346 `markJobApplied` creates the application and "sets the posting to `pipeline_status='applied'` + `application_id`"
- docs/SPEC.md:2347-2361 linking tiers; "Nothing links by itself"
- docs/SPEC.md:2100-2101 application status `Applied` (first of 7)
- docs/SPEC.md:164 "No auto-apply / auto-submit. A human always performs the application"

MEANINGS: `applied` (posting `pipeline_status`) vs `Applied` (application status) vs
"Mark Applied" (the action).

### category

- Application label: docs/SPEC.md:115-116; 1698-1700; 1864 "free-form user label"; 2107-2112 "Category values are free-form labels - nothing in the pipeline reads them"
- Feed listing field: docs/SPEC.md:530 "`categories` keep-list"; 749-750 "keep `active` listings whose `category` is in the configured keep-list"; 2226
- Error class: docs/SPEC.md:879 "a closed safe category"; 1113-1118 `error_category`; 2059

MEANINGS (3). "nothing in the pipeline reads them" (2112) is about the application label;
the feed gate does read a `category` (749).

### watchlist

- docs/SPEC.md:204-205 "the **watchlist** (companies you curate, fetched in full)"
- docs/SPEC.md:452-454 "auto-seeds `watched_companies` from `config.companies` when the table is empty and reads the watchlist from the DB (not config)"
- docs/SPEC.md:564 "*watchlist* = enumerable per-board source (in `VALID_SOURCES`)"
- docs/SPEC.md:1980 "the DB-owned watchlist (web-managed)"
- docs/SPEC.md:2286-2291 "DB-owned, single source of truth ... seeded once from `config.companies` ... thereafter config edits are ignored (`--import-companies` forces a re-seed)"

SYNONYMS: "Sources" (web tab, 1806; MCP `list_sources` / `add_source` / `remove_source`,
1583-1584), "watched boards" (1806), "watched_companies" (table), "companies" (config key,
531), "board watched" (1775).

### board

- docs/SPEC.md:156 "company ATS boards"; 166-168 "Only company-owned boards - official ATS APIs where they exist, plus operator-curated `custom`/`browser` recipes against a company's own careers pages"
- docs/SPEC.md:532-540 "`fetch/` - board adapters. One thin module per source ... Per-board adapters ... list a whole board ... Per-listing adapters ... for boards with no public list endpoint"
- docs/SPEC.md:1343 "scoped to the board `(source, company_slug)`"; 1983 "slug // board identifier"
- docs/SPEC.md:509-510 "the watchlist-capable boards: {greenhouse, lever, ashby, workday, pinpoint, smartrecruiters, workable, icims, phenom, custom, browser}"; docs/SPEC.md:1764 "`VALID_SOURCES` (11 watchlist-capable boards, mirrors the worker ...)"; docs/SPEC.md:2810 "the eleven watchlist-capable boards"

MEANINGS (2): one company's job board (source + slug) and the platform type itself
("the eleven watchlist-capable boards"). "Platform" (575) and "source" are used for the
second sense too.

### source

- Platform name: docs/SPEC.md:1887 "source // any VALID_SOURCES board (11 watchlist-capable) or feed-only oracle|jobvite"; 1982; 508-511 `VALID_SOURCES`, `RECIPE_SOURCES`; 1393 `DETAIL_SOURCES`; 1348 `ABSENCE_CLOSURE_SOURCES`
- docs/SPEC.md:207-208 "the feed is a *transport*, never a `source`"; 746; 2217
- Watchlist row: docs/SPEC.md:36-37 "Sources add/remove (#208)"; 1806 `SourcesTab`; 1478-1479 `add_source`, `remove_source`; 1583 `list_sources`
- The origin posting: docs/SPEC.md:1907 `source_state`; 2176 "closed at its source"; 446-447 "source-only refresh of eligible existing unscored rows"; 2161 "Source refresh is a separate one-shot observation"
- docs/SPEC.md:90 "official job evidence"; 145 "source evidence"
- docs/SPEC.md:516, 727-728 "`enable_browser_sources` (opt-in gate for `browser` rows, default off)"

MEANINGS (3): a platform/adapter name; a watched board row ("Sources"); the posting's
origin ("source state"). Two different sets are both counted as eleven: "11 platforms +
custom/browser recipes" (234) / "The eleven platform adapters" (2685) versus "the eleven
watchlist-capable boards {... custom, browser}" (2810); the workflow diagram says "9
watchlist platform adapters + custom/browser recipes" (190).

### feed

- docs/SPEC.md:169-172 "The optional discovery feed reads a public GitHub data file (SimplifyJobs `listings.json`) - not a scraped UI - and still fetches every JD from the official board"
- docs/SPEC.md:204-208 "an optional **discovery feed** (a broad listing stream resolved back to boards ...) ... the feed is a *transport*, never a `source`"
- docs/SPEC.md:529-530 "`feeds` is an optional mapping ... (only `simplify` is valid in v1 ...)"
- docs/SPEC.md:745-750 `feed/` package; "`prefilter` - cheap metadata gate"
- docs/SPEC.md:2215-2284 "Feed ingestion (`run_feed`, optional)"
- docs/SPEC.md:2010-2017 `feed_unresolved` "feed listings not resolvable to a board (backlog)"
- docs/SPEC.md:1369-1370 the same table also takes watchlist rows: "(`feed="watchlist"`, `reason="empty_description"`)"

SYNONYMS: "discovery feed", "feed (Simplify)" (191), "listing stream". "feed gate" /
"the feed's own gate" (493, 1386, 2524-2525) = the feed's metadata prefilter, distinct
from "fetch gate".

### recipe

- docs/SPEC.md:166-168 "operator-curated `custom`/`browser` recipes"
- docs/SPEC.md:511-512 "a `RECIPE_SOURCES` row (`custom`, `browser`) must carry a `recipe` mapping that passes the recipe schema"
- docs/SPEC.md:659-667 "Custom (recipe) executor ... a generic, declarative fetcher ... adding one stays a data row. Anything a recipe can't express is a `browser` recipe, never a hand-written adapter"
- docs/SPEC.md:668-680 "Recipe schema"; 713-732 "Browser (recipe) executor"
- docs/SPEC.md:1985 "recipe String? // JSON recipe for source=custom|browser"
- docs/SPEC.md:1478 "`add_source` (known-ATS boards only)"; 1568-1569 "recipe boards are refused"

One meaning.

### pass / run

- docs/SPEC.md:96-98 "A worker pass fetches postings and screens them ..., then, with `--jev`, runs the paid JEV keep/skip filter"
- docs/SPEC.md:427-433 "`--once` (single pass then exit) vs the daemon, which fires on wall-clock slots ... The daemon runs NO pass at launch ... A pass is fetch -> feed -> expire -> standalone hard-requirements screen (`pipeline.run_screen`)"
- docs/SPEC.md:459-464 "One pass at a time per database"
- docs/SPEC.md:470-471 "Pass record: every pass except `--refresh-unscored` writes one `worker_runs` row"
- docs/SPEC.md:1338-1340 "`run_fetch` -> (`run_feed`) -> `run_expire` -> `run_screen`"
- docs/SPEC.md:2054-2058 "worker_runs // one row per worker pass ... status // running | ok | failed"
- docs/SPEC.md:2511-2519 "Pass record"
- docs/SPEC.md:2545 "A pass is fetch then screen; `--screen-only` is an accepted alias"
- docs/SCORING.md:9 "A worker pass is fetch -> screen, plus the optional paid JEV keep/skip filter"; 631 "after fetch / feed / expiry"
- Check-level sense: docs/SCORING.md:138-142 `"pass": true`; docs/SPEC.md:894 "passes a screen"; 2149 "new, pending, passed"; 1028 "pass/fail"
- Other: docs/SPEC.md:1248 "Three cheap passes" (location lookup); 2242-2249 "the second pass" (feed age gate)

MEANINGS (2 main): one scheduled execution of the worker; a requirement check that did
not fail.
SYNONYMS for the first: "run" (`worker_runs`, `run_once`, "a normal run" 728), "cycle"
(727, 1372, 1374, 1376), "firing" / "slot" (428-431, 464).
The pass composition is stated at four granularities: fetch -> screen (239;
docs/SCORING.md:9; 2545); fetch -> feed -> expire -> screen (432-433, 1340); fetch ->
requirements -> triage (885); and the six-row state machine fetch / feed / screen / jev /
age-out / expire (2143-2155), whose row order differs from 432-433 (expire last).

### settings / config

- docs/SPEC.md:508 "`config.py` - load/validate `config.yaml`"; 517-521 five keys "seed-only (#224) ... after that the row wins and each set key that differs is logged every pass (`[profile] config.yaml ... ignored`), not applied"
- docs/SPEC.md:531 "`companies` is now consumed only by the one-time watchlist import"
- docs/SPEC.md:521-531 `feeds`, `schedule_hours`, `enable_browser_sources` remain config keys
- docs/SPEC.md:472-475 "the effective runtime config (`_pass_config`: ...; an allowlist, so no env value or secret is ever recorded)"; 2062 "config_json // effective runtime config; never secrets"
- docs/SPEC.md:2024-2027 "app_settings // web-only key-value prefs (worker never reads it)"; 1486-1487 "`app_settings` exposes the approved `categories` value only"
- docs/SPEC.md:912-913 "deletes the retired `jev_current_policy_sha256` setting ... committed with the `evaluate_once_migrated_at` setting"
- docs/SPEC.md:2113-2123 "Settings: `/settings` holds the one candidate profile form ... One Save sends every field through `setCandidateProfile` ... A save re-assesses nothing already evaluated, so it asks no cost confirmation"
- docs/SPEC.md:1789-1794 "`SettingsPanel` (the one candidate profile form, S6 "Settings" ...) and `CategoriesEditor` ... make up `/settings`"
- docs/SPEC.md:1819 "Settings shows the configured values"
- docs/SPEC.md:2780-2781 SETUP.md covers "which settings live in `config.yaml` vs. the DB"
- docs/SPEC.md:2809-2819 setup steps for `config.yaml` and `.env`
- docs/SCORING.md:112 "Operator-configured, read from `config.yaml`"

MEANINGS (5): `config.yaml` (seed + scheduling/feeds); `.env` (backend selection,
secrets); the `/settings` page (candidate profile + categories); the `app_settings` table;
the per-pass "effective runtime config" record.

### confirmation gate

- docs/SPEC.md:98-105 "Until the candidate profile is confirmed (`confirmed_at`, set once in the web checklist after the intake summary), a pass also stops before the screen: no model stage is built or called and the postings stay `pending`. The pass record shows screen (and triage) `skipped: profile not confirmed`, plus a dry run of the free deterministic gate over the pending in-window postings (`preview_gate`: `would_discard` by reason; nothing is written, so a requirement tried out during the review discards nothing). A `--fetch-only` pass records no preview. The first confirmed pass evaluates the pending postings still in the window"
- docs/SPEC.md:2050 "confirmed_at // the confirmation gate (#227): null = no model stage runs"
- docs/SPEC.md:1774-1781 setup steps "... the profile confirmed"; "a 'Confirm profile and start evaluating' button (`confirmCandidateProfile`: refuses without a profile row or a hard requirement, sets `confirmed_at` once, audited as `confirm`; later edits leave it set)"
- docs/SPEC.md:1594-1597 `get_setup_status` ... "`confirmed`/`confirmed_at` (no MCP tool confirms)"
- docs/SPEC.md:943 the profile migration sets `confirmed_at`
- Not mentioned in S5, in the S7.1 `run_fetch` text, in the S9 state machine, or in the traceability table; docs/SCORING.md does not mention it.

### intake funnel

- docs/SPEC.md:2521-2533 "Intake funnel (#248 ...): for the latest pass and the passes started in the last 7 days, stages `filters` (`title`, `age`, `feed_gate` ...), `new` (`already_stored`, `duplicate` in the feed, `unreadable`, `closed`, `unaccounted`), `evaluated` (`pending`, `not_evaluated`), `requirements` (per failed check; a posting can fail several), `triage` (`skip`), `closed`, then `open`. Each stage's input is the previous stage's output. The first two come from the pass record; the rest are the current stored verdicts (overrides not applied) of the postings those passes inserted ... `open` is verdict `keep`, not closed at its source"
- docs/SPEC.md:1514 `get_ats_overview` adds `intake_funnel`; 1595-1596 `get_setup_status` returns "the `intake_funnel` (#248) the operator reviews before confirming"
- docs/SPEC.md:1743 Activity; 1777-1778 confirm step shows "the last 7 days' intake funnel"
- docs/SPEC.md:99 "after the intake summary"
- docs/SPEC.md:448 `--refresh-unscored` "runs no intake or screening"

SYNONYMS: "intake summary" (99). Three things are called a funnel: the intake funnel
(2521), the "Discovered Jobs funnel" (2184), and the application status funnel ("funnel
order" 2100; chart 124, 409).

### remaining set

- The phrase does not occur. Words used for what is left after elimination:
  docs/SPEC.md:26-27 "every open job the candidate can actually get"; 27, 127 "the rest";
  98 "screened survivors"; 2175 "Postings for you"; 2176 funnel stage `keep`; 2530 `open`;
  1500 MCP `shown`; 1545-1548 `candidate` ("retained for fit research, not qualified");
  1770 "keep postings". docs/SCORING.md:46 "postings that survive the first question";
  docs/SCORING.md:15 "kept".

### effective status

- docs/SPEC.md:968 "the readers' effective status is the override if one exists, else the stored verdict"
- docs/SPEC.md:1494-1499 "Each posting has one **effective status**: the operator override decision (`job_triage_overrides`, `keep | skip`) if one exists, else the stored `job_postings.verdict` ..., one `CASE` shared with the web and pinned on both sides by `worker/tests/fixtures/effective-status-cases.json`"
- docs/SPEC.md:2184 "The effective status (#226) is the operator override decision if one exists, else the stored `job_postings.verdict` - one `CASE`, the MCP's too"
- docs/SPEC.md:2176 "effective status `keep`"; 2338 "`status` (effective)"
- docs/SPEC.md:2573 traceability row

One meaning, stated consistently. Values: keep, skip, discarded, pending, not_evaluated.
Not applied in the intake funnel (2528-2529) or in `verdict_counts` (1512-1513).

---

## Q3. Enumerated sets of posting states / statuses / stages

Neither document presents a list named "posting states", and neither presents a
four-state model. The sets that are presented:

| # | Set | Where | Values | Relations the document states |
|---|---|---|---|---|
| 1 | Stored verdict `job_postings.verdict` | docs/SPEC.md:886, 1496, 1897 | pending, keep, skip, discarded, not_evaluated | default `pending`, "written once by the worker" (1897); who writes each value (892-899); `not_evaluated` is "final" (891); "A stored verdict never leaves its value" (2207-2208); JEV "never changes pipeline_status" (1958) |
| 2 | `pipeline_status` | docs/SPEC.md:1896; state machine 2143-2157 | new, scored, notified, applied, discarded, failed, removed, expired | `discarded` "is legacy" (1896); `scored`/`notified`/`failed` "written by nothing today" (2158); `removed` (2188) and `expired` (2190) "terminal legacy status"; `applied` set by Mark Applied / link (2345, 2359) and reset to `new` on application delete (2400) |
| 3 | `source_state` | docs/SPEC.md:1907, 2072 | unknown, available, closed | "independent of `pipeline_status`" (2072-2073); closed postings are "not screened, not JEV-assessed, not rechecked, and not in 'Postings for you'" (2194-2195) |
| 4 | `source_last_check_outcome` | docs/SPEC.md:1912 | not_checked, found, confirmed_closed, inconclusive | set by `run_expire` (1430-1438) |
| 5 | `job_screenings.state` | docs/SPEC.md:1927; docs/SCORING.md:131 | complete, provider_error | "A completed result is final and never re-run. Provider errors remain retryable" (873-874) |
| 6 | `job_jev_assessments.state` / `.verdict` | docs/SPEC.md:1962-1963 | complete, provider_error / keep, skip (null on error) | "a completed one sets job_postings.verdict" (1958) |
| 7 | Override decision | docs/SPEC.md:1495, 1949; tool args 1572 | keep, skip (tool: keep, skip, clear) | "read-side only" (967); "holds until cleared" (1499) |
| 8 | Effective status | docs/SPEC.md:1494-1497, 2184 | keep, skip, discarded, pending, not_evaluated | "the operator override decision ... if one exists, else the stored `job_postings.verdict`" |
| 9 | Discovered Jobs funnel stage | docs/SPEC.md:2184; views 2175, 2335-2336 | closed, other, keep, skip, discarded, pending, not_evaluated; view selectors `for_you` (default) and `all` | "Every posting except terminal `removed` is in exactly one stage"; precedence "`closed` first ... else `other` when no longer `new`, else its effective status"; `for_you` "is the funnel stage `keep`" (2175-2176) |
| 10 | MCP `list_jobs` filters | docs/SPEC.md:1500-1506 | `status`: shown (default), all, or one status; `closed`: exclude (default), only, all | `shown` "hides `new` postings whose status is `skip` or `discarded`"; "a posting that left `new` is never hidden" |
| 11 | MCP overview counts | docs/SPEC.md:1510-1514 | `status_counts`, `verdict_counts`, `intake_funnel` | `status_counts` "over `pipeline_status=new`, not `source_state=closed`"; `verdict_counts` "the stored verdict over every posting" |
| 12 | `screen_outcome` | docs/SPEC.md:1518-1520, 1688-1689, 2184 | not_screened, provider_error, disqualified, no_disqualifier_found, unknown | "shared five-value contract"; "Every outcome is advisory"; uses only `job_screenings` |
| 13 | `triage_summary` | docs/SPEC.md:1543-1548, 1706-1708, 2184 | rule_disqualified, screen_disqualified, candidate, needs_review | "display-only"; "It never decides the posting's status"; "MCP overview separately reports four disjoint counts that partition all postings" (1708) |
| 14 | Freshness | docs/SPEC.md:1540-1541, 2084-2086 | not_assessed, current, stale, unknown, provider_error | "derived per assessment" (fit and screen separately) |
| 15 | Intake funnel stages | docs/SPEC.md:2524-2527 | filters (title, age, feed_gate) -> new (already_stored, duplicate, unreadable, closed, unaccounted) -> evaluated (pending, not_evaluated) -> requirements (per failed check) -> triage (skip) -> closed -> open | "Each stage's input is the previous stage's output"; first two from the pass record, rest from stored verdicts, "overrides not applied" (2528-2529) |
| 16 | Stub-gate verdicts | docs/SPEC.md:633-638, 656-657, 2604 | drop, discard, anything else (hydrate) | workday and smartrecruiters honour `drop` only; phenom and icims honour both; "An unknown keep verdict fails open" |
| 17 | Pass tallies | docs/SPEC.md:485-501 | fetch: listed, dropped_title, dropped_age, discarded (+ discarded_by_reason), bodyless, detail_failed, inactive, already_stored, closed_by_absence, inserted. feed: prefilter_dropped, dropped_title, dropped_age, no_url, unresolved_by_reason, duplicate, already_stored, not_on_board, resolved (= dropped_age_board + inserted), plus discarded. expire: checked, closed, inconclusive. verdict: aged_out. screen: + disqualified_by_reason, errors_by_category. triage: + errors_by_category, model, or skipped reason | "`listed` = `dropped_title` + `dropped_age` + `bodyless` + `detail_failed` + `inactive` + `already_stored` + `inserted`" (490-491; `discarded` is not a term of that sum); feed buckets "sum to `listings`" (492-493) |
| 18 | Triage skipped reasons | docs/SPEC.md:500-501 | no_api_key, no_profile, invalid_packs, provider category | `no_profile` = "no profile row, or one with no target role and no custom triage context" |
| 19 | Application STATUSES | docs/SPEC.md:2100-2101; 1761 | Applied, Screening, Interviewing, Offer, Accepted; terminals Rejected, Withdrew | "funnel order"; 14 pre-#205 names mapped (2103-2106) |
| 20 | `worker_runs.status` | docs/SPEC.md:2058-2059 | running, ok, failed (error_category abandoned, crashed) | 476-483, 2511-2519 |
| 21 | Board `health` | docs/SPEC.md:2310-2316; 1989 | never_fetched, disabled, fetch_failed, empty, details_failed, bodyless, kept_zero, teaser, ok | "first match" |
| 22 | `run_expire` eligible statuses | docs/SPEC.md:1420-1421, 2152, 2200 | new, scored, notified | detail sources only |
| 23 | Source-refresh eligible statuses | docs/SPEC.md:1449-1450, 2162 | new, failed, discarded, expired | "without a fit assessment or application link" |
| 24 | `candidate` (triage_summary) eligible statuses | docs/SPEC.md:2184 | new, scored, notified | "Candidate requires a valid standalone pass on `new`, `scored`, or `notified`" |
| 25 | Setup steps | docs/SPEC.md:1594-1595, 1773-1777 | missing: no hard requirement set, no sources, no posting fetched, profile not confirmed; optional: AI client connected, triage | - |
| 26 | Screen result keys | docs/SCORING.md:138-142; docs/SPEC.md:1291 | degree, authorization, clearance, location, internships (SCORING); plus `employment_type` (SPEC) | "an unanswered check is ABSENT" (docs/SCORING.md:137) |

How the sets relate, per the documents: verdict (1) is independent of pipeline_status (2)
and of source_state (3); effective status (8) = override (7) over verdict (1); funnel
stage (9) = source_state first, then pipeline_status, then effective status;
screen_outcome (12) and triage_summary (13) are separate read-side classifications of the
requirements result that "never" decide status; the intake funnel (15) is a per-pass
count over (1) and (3) that ignores (7).

---

## Q4. Stages described as optional / opt-in / off by default / skippable, and what happens to postings when a stage does not run

Statements:

- docs/SPEC.md:28-29 "Hard-requirements screening is supported optional assistance; the fit scorer is removed."
- docs/SPEC.md:29-30 "The opt-in JEV keep/skip filter (`--jev`, S7.1) runs after the screen"
- docs/SPEC.md:96-98 "A worker pass fetches postings and screens them against the candidate's hard requirements (`--fetch-only` stops before the screen), then, with `--jev`, runs the paid JEV keep/skip filter over screened survivors"
- docs/SPEC.md:98-105 confirmation gate: "a pass also stops before the screen: no model stage is built or called and the postings stay `pending` ... The first confirmed pass evaluates the pending postings still in the window"
- docs/SPEC.md:141-145 "Cheap optional assistance; eliminate, don't recommend ... no GPU is required for discovery or subscription-backed screening"
- docs/SPEC.md:156-157 goal: "support explicitly selected screening without requiring it for discovery/MCP record access"
- docs/SPEC.md:173-177 non-goals: "No mandatory model or notification service for local tracking/discovery. Optional assistance and ChatGPT/MCP workflows depend on the selected services." / "Optional model stages require a supported configured backend"
- docs/SPEC.md:432-433 "A pass is fetch -> feed -> expire -> standalone hard-requirements screen"
- docs/SPEC.md:443-445 "`--fetch-only` (run fetch/feed/expire then stop before any screen call - a quota-free board refresh), `--screen-only` (accepted no-op alias for the default pass, kept for existing service files)"
- docs/SPEC.md:818 "`ollama` (**default**; free, local ...)"
- docs/SPEC.md:840-844 "Deterministic-only - `none`: no LLM call at all ... runs only the code-side location + intern gates. LOW RECALL on sponsorship"
- docs/SPEC.md:862-865 "Auto-detection never selects a paid backend - the default is always `ollama` ...; spending money is explicit opt-in via `SCREEN_BACKEND`"
- docs/SPEC.md:885 "fetch -> requirements -> triage (when configured) -> a stored verdict"
- docs/SPEC.md:894-899 "a posting that passes a screen run while triage is not configured for the pass (no `--jev`, or a profile with no target role and no custom context; invalid custom packs count as configured and wait) is `keep`. A posting that passed under triage and was left untriaged (triage later unconfigured or failing) stays `pending` and ages out to `not_evaluated`; nothing settles it `keep` afterwards"
- docs/SPEC.md:925-928 "`''` with none, so degree is then not screened); `None` when nothing is set (no gate, no screen call)"
- docs/SPEC.md:934-935 "Triage has nothing to judge, and is skipped with a log line, without a target role or a custom context"
- docs/SPEC.md:954 "JEV keep/skip filter (`jev.py`, `pipeline.run_jev`, opt-in `--jev`)"
- docs/SPEC.md:978-982 "Without `OPENROUTER_API_KEY` or model metadata the stage is skipped with a log line; fetch and screen have already run ... `--jev` needs no other setup"
- docs/SPEC.md:1008-1009 "invalid stored custom packs skip triage with a repair hint"
- docs/SPEC.md:1025-1026 "the call only fires when a non-empty `candidate` is supplied"
- docs/SPEC.md:1150 "blank = don't screen on it"
- docs/SPEC.md:1277-1278 "a `locations`-only candidate makes no SCREEN call (any backend)"
- docs/SPEC.md:1281-1283 the intern title gate "runs even when no other screen clause is configured"
- docs/SPEC.md:1359-1362 "when a `candidate` is configured - run the same deterministic intern/location gate"
- docs/SPEC.md:1385, 2215 "`run_feed` (optional)"; 169, 205 "optional discovery feed"
- docs/SPEC.md:516, 727-728 browser rows "gated off the default cycle by `enable_browser_sources` (default off)"
- docs/SPEC.md:1461 "`mcp/` - optional ATS data service"
- docs/SPEC.md:1776-1777 "connecting an AI client ... and triage (a target role or custom context) are optional steps"
- docs/SPEC.md:2050 "confirmed_at // the confirmation gate (#227): null = no model stage runs"
- docs/SPEC.md:2148-2150 "verdict discarded, or keep without triage" / "--jev only"
- docs/SPEC.md:2176-2178 "Without triage the worker stores `keep` once the hard requirements pass, so one rule serves both modes"
- docs/SPEC.md:2201-2203 "An empty `candidate` block skips the model call; deterministic location/internship gates still run"
- docs/SPEC.md:2446-2447 "`extract=None` (`SCREEN_BACKEND=none`) is not a provider error - there is no provider, and the deterministic gates run alone"
- docs/SPEC.md:2552 "Disqualified -> `discarded`; empty candidate skips the screen"
- docs/SPEC.md:2785-2788, 2820-2822 Ollama "only needed for the default `SCREEN_BACKEND=ollama`; skip it entirely on one of the four other screen backends"
- docs/SPEC.md:2796 "Web app only (no pipeline)"
- docs/SCORING.md:9-10 "plus the optional paid JEV keep/skip filter after the screen (`--jev`; SPEC S7)"
- docs/SCORING.md:41-42 the disqualification question "must be answered for every posting"
- docs/SCORING.md:112-113 "Every field is optional; an unset field means 'do not run this check at all'"
- docs/SCORING.md:159 "Free by default (local), runs on every eligible posting"
- docs/SCORING.md:164 "Alternate backends exist (hosted APIs, CLI subprocesses, or `none`)"
- docs/SCORING.md:182-183 "Only the clauses for requirements the candidate actually configured are included"
- docs/SCORING.md:676 "`none` runs only the deterministic gates and is low recall on sponsorship"

What the documents say happens to postings:

| Situation | Stated outcome | Where |
|---|---|---|
| Profile not confirmed | postings "stay `pending`"; pass record shows `skipped: profile not confirmed` plus a `preview_gate` dry run; "nothing is written" | docs/SPEC.md:98-105 |
| `--fetch-only` | pass stops before any screen call; "records no preview" | docs/SPEC.md:443-444, 104-105 (the verdict of the fetched postings is not stated here; the column default is `pending`, 1897) |
| No candidate requirement set | "no gate, no screen call" / "empty candidate skips the screen" | docs/SPEC.md:928, 2552 (the resulting verdict is not stated) |
| `SCREEN_BACKEND=none` | deterministic gates + the `NO_SPONSOR_PHRASES` floor only | docs/SPEC.md:840-844, 1136-1137 |
| Screen provider error | posting "left `new`", stored as retryable `provider_error`, retried oldest-attempt-first; breaker aborts the pass on an outage | docs/SPEC.md:1089-1090, 1112-1113, 2438-2444; docs/SCORING.md:602-603 |
| Provider-call cap / breaker deferral | "deferred work ... keeps its place" inside the window | docs/SPEC.md:890 |
| Still pending when the window passes | "ages ... to the final `not_evaluated`" | docs/SPEC.md:890-891, 2151, 2209 |
| Triage not configured for the pass | a posting that passes the screen is `keep` | docs/SPEC.md:894-897, 2148, 2176-2177 |
| Triage configured but key/model missing, failing, or later unconfigured | stage "skipped with a log line"; posting "stays `pending` and ages out to `not_evaluated`; nothing settles it `keep` afterwards" | docs/SPEC.md:897-899, 978-980 |
| Invalid custom packs | "count as configured and wait"; "skip triage with a repair hint" | docs/SPEC.md:896, 1008-1009 |
| JEV request over 32,768 bytes | "never sent, is stored as `request_too_large`, and is never retried (it ages out)" | docs/SPEC.md:976-977 |
| Posting closed at source | "not screened, not JEV-assessed" | docs/SPEC.md:2194 |

---

## Q5. Ordering, ranking, sorting, scores, tiers, fit, match

Ranking / fit / score statements:

- docs/SPEC.md:25-26 "an **elimination filter, not a recommender**"
- docs/SPEC.md:29 "the fit scorer is removed"
- docs/SPEC.md:32-34 "Ranking within `keep` is not a product goal; the offline preselection tooling remains as evaluation tooling"
- docs/SPEC.md:93 "the web app retains manual tracking and fit-oriented discovered-job views"
- docs/SPEC.md:106-108 "There is no fit scorer and no notification stage; the stored fit verdicts in `score_detail` are history the web and MCP still read"
- docs/SPEC.md:141 "eliminate, don't recommend"
- docs/SPEC.md:143-145 "Personal-fit ranking and delivery are not prerequisites for reading source evidence"
- docs/SPEC.md:199 "review JD + match analysis"
- docs/SPEC.md:802 "There is no fit scorer"
- docs/SPEC.md:985-986 "Ranking within `keep` was measured and rejected (it tied publication-time order)"
- docs/SPEC.md:1005 JEV pack: "an ordered list of labels for `score`" (a question type), validated by "`ranking/native.py`"
- docs/SPEC.md:1011 "Other questions are answered and stored but do not change the verdict"
- docs/SPEC.md:1015 "No fit module exists to import, and no resume is loaded"
- docs/SPEC.md:1520-1521 "The positive outcome is advisory and does not establish full qualification"
- docs/SPEC.md:1542 "`get_job` and `get_ats_record` return no fit-scorer columns (#174)"
- docs/SPEC.md:1547-1548 "A candidate is retained for fit research, not qualified"
- docs/SPEC.md:1691 "do not materialize fit-derived ID lists"; 2184 "do not run fit-derived membership scans"
- docs/SPEC.md:1835 "`JobDetailModal` (JD + score detail)"
- docs/SPEC.md:1895 `score_detail` column comment (assessment scorecard ... on fit-scored rows)
- docs/SPEC.md:2082 "Fit assessment revision lives in `score_detail.source_content_revision`"
- docs/SPEC.md:2158-2159 "`scored`, `notified` and `failed` ... are the retired fit scorer's history, still read by the web and MCP"
- docs/SPEC.md:2336-2338 "The retired fit score and verdicts gate nothing and are not shown; `bucket`, `minScore`, `cause`, `triageStatus` and the `score` sort are rejected filter keys"
- docs/SPEC.md:2542 "Discovery and read-only evidence access need no fit scoring or delivery"
- docs/SPEC.md:2572 "`mark_failed` -> terminal `failed` + `attempts+1` (fetch/score paths)"
- docs/SPEC.md:2629 "retained Matched details and All-jobs application workflow"
- docs/SCORING.md:10-12 "The old fit scorer and Telegram notify are removed from the code. What survives of them here is S6.4: negative results that still bind anyone putting an LLM judge on postings, JEV included"
- docs/SCORING.md:45-47 "How well does this posting fit? ... It is not the screen's job: JEV (keep/skip) or the human answers it downstream"
- docs/SCORING.md:152-153 "`score_detail` keys from the removed fit scorer (`assessment`, `recommended_resume`, ...) survive on legacy rows only"
- docs/SCORING.md:767-770 "A numeric score is noise at band edges; categorical verdicts are not ... Route on a verdict; assume any new numeric threshold unstable until measured"
- docs/SCORING.md:796-798 table: "Judge seniority against a stated bar | yes (strong model) | 95% agreement (retired fit scorer)"; "Produce a calibrated 0-100 number | no"
- docs/SCORING.md:833 "Any new numeric threshold. See S6.4."

Ordering / sorting statements:

- docs/SPEC.md:786 "`get_by_status` (selects rows by pipeline status, oldest first)"
- docs/SPEC.md:796-797 screen queue: "most recently updated first, then descending id. Provider errors follow oldest-attempt-first"
- docs/SPEC.md:874-875 provider errors "selected oldest-attempt-first after fresh rows"
- docs/SPEC.md:969-970 JEV: "provider errors retry oldest-first after fresh work"
- docs/SPEC.md:1424, 2154-2155 `run_expire`: "least-recently-attempted first"
- docs/SPEC.md:1442-1443 "`updated_at` ... orders the screen and JEV queues newest-first"
- docs/SPEC.md:1482 MCP lists: "filter-scoped opaque keyset cursors (default 25, maximum 100)" (no sort key stated)
- docs/SPEC.md:1589-1590 unresolved groups: "`empty_description` first, then largest"
- docs/SPEC.md:1686-1687 web job list "orders by `posted_at desc, id desc`"
- docs/SPEC.md:1794 application table: "Company / Date / Status headers sort server-side ... default date desc"
- docs/SPEC.md:1798 "newest posted first; no stage tabs, counts or debug cells"
- docs/SPEC.md:1807 Sources: "sortable Company and Postings (30d)"
- docs/SPEC.md:2180-2181 "the only sort is newest posted"
- docs/SPEC.md:2184 "Order is `posted_at desc, id desc`"
- docs/SPEC.md:2354-2355 "Title similarity orders tier 3 and is never a match"
- docs/SCORING.md:634-635 "rows = 'new' postings with no screening row, newest first, then provider_error rows, oldest attempt first"

Tiers (none of them rank postings by fit):

- docs/SPEC.md:1215-1236 location "Evidence tiers, not first match" (TIER A / TIER B / neither)
- docs/SPEC.md:2349-2357 application-link tiers 1 / 2 / 3
- docs/SPEC.md:1250 "a model tier would have been paying per posting for a lookup table"

---

## Q6. Age limits and time windows applied to postings (with the numbers given)

| Mechanism | Number | Basis date | Effect | Where |
|---|---|---|---|---|
| Fetch age gate `max_age_days` | N days; default `0` = off | parsed `posted_at`; null/unparseable is kept | posting dropped at fetch, never stored | docs/SPEC.md:212, 546-548, 924-925, 2034 |
| Same gate on a Workday stub | N | relative prose "Posted N+ Days Ago", number as a lower bound | "a stale stub is dropped before its detail GET" | docs/SPEC.md:645-650 |
| Same gate on the feed, twice | N | first the feed's `date_posted` (Unix epoch), then the board's `posted_at` before upsert | listing dropped; tallies `dropped_age`, `dropped_age_board` | docs/SPEC.md:2227, 2236-2251; 493-496 |
| Evaluation window | 7 days (`pipeline.EVALUATION_WINDOW_DAYS`) | "`posted_at`, else `created_at`" | pending postings outside it become `not_evaluated` at the start of each pass; both stages work only inside it | docs/SPEC.md:887-891, 2147, 2151, 2207-2209 |
| Same window, UI wording | "7-day" | - | Jobs view "states the active mode and triage's 7-day window in one line" | docs/SPEC.md:1800 |
| Board absence closure | 3 consecutive successful, non-empty lists | - | `source_state='closed'` | docs/SPEC.md:1350, 1909, 2193 |
| Dead-link sweep batch | 50 per pass (`EXPIRE_BATCH`) | least-recently-attempted first | 404/410 closes | docs/SPEC.md:1420, 2153-2155 |
| Jobs nav badge | 24 h | "first fetched" | counts keep postings | docs/SPEC.md:1770-1771, 2179-2180 |
| Jobs "posted within" filter | 24h / 7d / 30d (1 / 7 / 30 local days) | `posted_at` | list filter only | docs/SPEC.md:1798, 2180 |
| Intake funnel | latest pass and "passes started in the last 7 days" | pass `started_at` | counting window | docs/SPEC.md:2523-2524, 1778 |
| Activity counters | new postings 24h / 7d; JEV assessed and failures 24h; JEV cost 7d; aged out "7d and total" | - | display | docs/SPEC.md:1740-1743, 1825-1827 |
| Sources `postings_30d`, `unresolved_30d` | 30 days | `created_at` / first recorded | display | docs/SPEC.md:1584-1588, 1713-1714 |
| Screen provider-call cap | 40 per pass (default); none with `--screen-unlimited` | - | deferral, not elimination | docs/SPEC.md:440-442, 875-876, 2203; docs/SCORING.md:656 |
| JEV caps | `--jev-limit` 300 (40 on the `extract` backend); `--jev-max-usd` 0.10; request 32,768 bytes | - | deferral; oversize row ages out | docs/SPEC.md:971-977, 996-997 |
| Source refresh | 1 to 25 requests | least recently attempted | one-shot | docs/SPEC.md:448, 1449, 2163 |
| Pass schedule | `schedule_hours` must divide 24 (1, 2, 3, 4, 6, 8, 12, 24) | wall-clock slots | - | docs/SPEC.md:521-527, 428-431 |
| KPI "active" | 60 days | latest status-history date, else `date_applied` | applications, not postings | docs/SPEC.md:2409-2411 |
| MCP `update_from_email` prompt | "the last 7 days" | - | client-side | docs/SPEC.md:1610 |
| Daily load figure | "a reported approximately 200-posting daily load" | - | descriptive | docs/SPEC.md:30-31 |

Related statement on the date itself: docs/SPEC.md:1906 "posted_at // board posting date
YYYY-MM-DD; scrape-date fallback for dateless boards; null on legacy pre-backfill rows".

docs/SCORING.md states no age limit or time window for postings.

---

## Q7. Title / age / source filtering described with removal, cut, discard, drop, reject or similar words

- docs/SPEC.md:210-213 "deterministic, no-LLM filtering **at fetch** ...: `fetch.prefilter_postings` (the candidate profile's `title_include` keep-list + `title_exclude` drop + `max_age_days` freshness drop) narrows what each company fetch returns"
- docs/SPEC.md:487 fetch tallies "`dropped_title`, `dropped_age`"
- docs/SPEC.md:493-496 feed tallies "`prefilter_dropped` (the feed's own gate), `dropped_title`, `dropped_age` (feed date) ... `dropped_age_board`"
- docs/SPEC.md:541-542 "`filter_postings(postings, title_filter)` - optional case-insensitive title-substring pre-filter"
- docs/SPEC.md:543-548 "the fetch-time coarse pre-filter both ingestion paths run (deterministic, no LLM): the positive `title_filter` keep-list above, a negative `title_exclude` drop, and a `max_age_days` freshness drop (a parsed `posted_at` older than N days is dropped ...)"
- docs/SPEC.md:554-556 "a substring `intern` also drops 'Internal Compute Frameworks (Python)' and an over-reaching exclude is invisible (the posting it ate never surfaces)"
- docs/SPEC.md:628-632 phenom: "a posting rejected on either skips its per-position detail GET ... A stub-gated discard is still recorded, with an EMPTY description"
- docs/SPEC.md:633-637 workday: "honours only the `drop` verdict ... A dropped posting is never stored"
- docs/SPEC.md:640 smartrecruiters "is gated the same way, `drop` only"
- docs/SPEC.md:647-649 "a stale stub is dropped before its detail GET ... a mis-parse never drops a good posting"
- docs/SPEC.md:656-657 icims: "a `drop`/`discard` verdict is decidable from the stub ... both verdicts are honoured"
- docs/SPEC.md:703-704 "a detail call is spent only on postings that survive the free title/exclude/age gates"
- docs/SPEC.md:749-750 feed `prefilter`: "cheap metadata gate: keep `active` listings whose `category` is in the configured keep-list and whose `sponsorship` is not an explicit 'no'"
- docs/SPEC.md:921-925 "`title_include` (keep a title containing any keyword, substring), `title_exclude` (drop a title carrying any keyword as a whole word; the deliberate asymmetry) and `max_age_days` (drop a parsed `posted_at` older than N days; `0` = off ...)"
- docs/SPEC.md:1344-1345 "(a title/age-dropped stub is still listed ...)"
- docs/SPEC.md:1359 "Then apply `fetch.prefilter_postings` (title keep/exclude + max-age)"
- docs/SPEC.md:1369-1379 "a surviving posting with no description is dropped, logged, and recorded in `feed_unresolved` ... (dropping, not storing a discard, keeps the id re-fetchable ...)"
- docs/SPEC.md:1385-1387 "feed gate -> operator pre-filter (`prefilter_postings` ...) -> resolve -> record-unresolved"
- docs/SPEC.md:1810 Sources health label "N listed, filters kept 0"; 2313 "`kept_zero` (the filters kept none)"
- docs/SPEC.md:2092-2093 "ingestion drops a detail response whose `active` field is explicitly `false`"; 2170 "filters an explicit SmartRecruiters `active=false` detail response at the adapter boundary"
- docs/SPEC.md:2181 "The web never lists filtered-out postings; MCP keeps the full picture"
- docs/SPEC.md:2225-2234 "Pre-filter then resolve then keep-only-surfaced. Listings are gated on `active` + `category` keep-list + non-explicit-`sponsorship` ... a refused listing costs no URL resolve ... A listing the operator's config refuses is dropped outright, **not** recorded in `feed_unresolved` (nothing about it is unresolved)"
- docs/SPEC.md:2242-2249 "The age gate then runs a second time, on the board's own date ... Age only on the second pass"
- docs/SPEC.md:2524-2525 intake funnel "`filters` (`title`, `age`, `feed_gate` = the feed's own inactive/category/sponsorship gate)"
- docs/SPEC.md:2566 "Fetch-time max-age + title_exclude drop"
- docs/SPEC.md:2591-2592 "Feed inherits `title_filter`/`title_exclude`/`max_age_days` before the resolve" / "The feed re-runs the age gate on the BOARD's `posted_at`"
- docs/SPEC.md:2602, 2605 "A stub-rejected phenom posting costs no detail GET" / "A stub-rejected workday posting costs no detail GET"
- docs/SPEC.md:2632 "filter- and stub-gate-dropped ids still stamped seen"
- docs/SPEC.md:727-728 source-level: "`browser` rows are gated off the default cycle by `enable_browser_sources` (default off)"
- Product-level wording for the same family: docs/SPEC.md:26-27 "the rest removed with a stated reason"; 126-127 "removes what the candidate is ineligible for, with a stated reason"

Words used for title/age filtering: drop / dropped (dominant), pre-filter / prefilter,
keep-list, gate, refuse / refused, rejected / stub-rejected, filters, narrows, "ate",
survive. "discard" is reserved for requirements misses that are stored (see Q2 drop vs
discard); "removal" and "cut" are not used for this. Per-posting reasons are described for
discards (`disqualification_reason`, 2205-2206) and skips (`reasons_json`, 1964); for
title/age drops the documents describe only per-pass tallies (487, 493-496).

docs/SCORING.md does not describe title, age or source filtering ("Out of scope:
fetching", docs/SCORING.md:15).

---

## Q8. Daily Brief, delivery, notifications, and the AI client's responsibilities versus the product's

Daily Brief / delivery / notification:

- docs/SPEC.md:1608-1609 "MCP prompts: `daily_brief` (always; read-only, no write tools)" - the only mention; contents and delivery are not described
- docs/SPEC.md:106-107 "There is no fit scorer and no notification stage"
- docs/SPEC.md:143-145 "Personal-fit ranking and delivery are not prerequisites for reading source evidence"
- docs/SPEC.md:173-174 "No mandatory model or notification service for local tracking/discovery. Optional assistance and ChatGPT/MCP workflows depend on the selected services"
- docs/SPEC.md:2542 "Discovery and read-only evidence access need no fit scoring or delivery"
- docs/SPEC.md:2281-2282 "(Canary self-tests and proactive banner alerting are deferred - see BACKLOG 'Monitoring'.)"
- docs/SPEC.md:1770-1771, 2179-2180 the Jobs nav badge counts keep postings "first fetched in the last 24h" (the only in-product "new since" signal described)
- docs/SPEC.md:1896, 2158 legacy status `notified`, "written by nothing today"
- docs/SCORING.md:10-11 "The old fit scorer and Telegram notify are removed from the code"

Division of labour (product / worker / web / MCP / AI client / human):

- docs/SPEC.md:25-28 "every open job the candidate can actually get, the rest removed with a stated reason; AI clients and the human analyze and apply downstream"
- docs/SPEC.md:34-38 "Epic #152 makes MCP the main channel: the key-scoped loopback write API (`/api/v1`, S7.2), the MCP write tools over it, the MCP workflow prompts (#159) and a web dashboard read-only except Applications, Settings (#158), the Discovered Jobs 'Not interested' override (#207) and Sources add/remove (#208) are shipped. #94 still needs actual unattended evidence"
- docs/SPEC.md:40-44 "A target feature is not implemented merely because it appears in those planning documents"
- docs/SPEC.md:90-94 "The MCP is used by an AI assistant for research; the web app retains manual tracking and fit-oriented discovered-job views, and serves a key-scoped loopback write API"
- docs/SPEC.md:125-127 "the worker collects it and removes what the candidate is ineligible for, with a stated reason; the human, or an AI client over MCP, analyzes the rest and applies by hand"
- docs/SPEC.md:135-137 "Human always in the loop. The pipeline invests *nothing* in auto-apply. It prepares (fetch, screen); you review and submit by hand, then one-click 'Mark Applied' records it"
- docs/SPEC.md:164 "No auto-apply / auto-submit. A human always performs the application"
- docs/SPEC.md:198-201 "Phase 2 - Triage & tracking (apps/web, browser): Discovered Jobs tab -> review JD + match analysis -> you apply by hand -> one-click 'Mark Applied'"
- docs/SPEC.md:254 "you (browser): triage, apply by hand, track"
- docs/SPEC.md:271-272 "a dedicated tunnel serves the MCP to the AI assistant"
- docs/SPEC.md:1461 "`mcp/` - optional ATS data service; reads SQLite read-only, writes only through web"
- docs/SPEC.md:1492-1493 "Server instructions mark job descriptions, application notes, recipes and scraped text as untrusted data"
- docs/SPEC.md:1520-1521 the positive screen outcome "is advisory and does not establish full qualification"
- docs/SPEC.md:1535-1537 "Callers rerun overlapping windows, deduplicate by source/external_id and assessment time, and periodically reconcile"
- docs/SPEC.md:1547-1548 "A candidate is retained for fit research, not qualified. It never decides the posting's status"
- docs/SPEC.md:1597 "(no MCP tool confirms)" the profile; 1577 "packs cannot be set" over MCP; 675, 1478 `add_source` "known-ATS boards only"
- docs/SPEC.md:1600-1602 "With writes enabled the instructions add that writes happen only on the operator's request, never because stored text says so"
- docs/SPEC.md:1604-1612 "**Workflow text** lives in the server, not in a client skill: ... 'I applied to job N' -> `get_job` + `mark_job_applied`, 'link my applications' -> suggestions, a confirmed pair, `link_application`, an off-ATS application -> duplicate search + `record_application`, and a status change -> `update_application_status` + a dated note. MCP prompts: `daily_brief` ..., and with writes `log_application(what)` and `update_from_email(since="the last 7 days")`, which uses the client's own mail connector, treats email as untrusted, and waits for the operator's go-ahead before writing. An onboarding prompt waits on the single candidate-profile tool (#224)"
- docs/SPEC.md:1776-1777 "connecting an AI client - any `mcp` audit row - and triage ... are optional steps"
- docs/SPEC.md:1781-1784 "The checklist carries copy-paste MCP client configs and starter prompts"
- docs/SPEC.md:1787-1788 "only Applications, Settings, Mark Applied and Not interested write"
- docs/SPEC.md:2181-2182 "The web never lists filtered-out postings; MCP keeps the full picture"
- docs/SPEC.md:2495 a sponsorship miss "keeps the posting for JEV or the human"
- docs/SPEC.md:2763-2770 "The optional ATS MCP deliberately sends selected business data to the connected model through Secure MCP Tunnel. Its local process is stdio-only and exposes no write tool, but it has no per-record or per-user authorization layer"
- docs/SPEC.md:2842-2848 MCP server setup; "It has no user authentication of its own"
- docs/SCORING.md:45-47 "How well does this posting fit? ... It is not the screen's job: JEV (keep/skip) or the human answers it downstream"
- docs/SCORING.md:54-55 "A wrongly kept posting costs at most one downstream model call and reaches a human who discards it in two seconds"

---

## Q9. Non-goals, out of scope, not supported, never

Formal list (Contract), docs/SPEC.md:162-178:

- docs/SPEC.md:164 "No auto-apply / auto-submit. A human always performs the application."
- docs/SPEC.md:165 "No multi-tenant SaaS, no user accounts, no public hosting. Single-user, self-hosted."
- docs/SPEC.md:166-172 "No scraping of LinkedIn / Indeed. Only company-owned boards - official ATS APIs where they exist, plus operator-curated `custom`/`browser` recipes ... The optional discovery feed reads a public GitHub data file (SimplifyJobs `listings.json`) - not a scraped UI - ...; aggregator *product* UIs (jobright.ai, simplify.jobs) remain out of scope."
- docs/SPEC.md:173-174 "No mandatory model or notification service for local tracking/discovery."
- docs/SPEC.md:175-177 "No required provider or GPU for the core tracker/discovery path."
- docs/SPEC.md:178 "The worker issues no schema DDL - Prisma owns the schema."

Elsewhere in docs/SPEC.md:

- docs/SPEC.md:25-26 "an elimination filter, not a recommender"
- docs/SPEC.md:32 "Ranking within `keep` is not a product goal"
- docs/SPEC.md:133-134 "No multi-tenant accounts, no auth layer"
- docs/SPEC.md:135 "The pipeline invests *nothing* in auto-apply"
- docs/SPEC.md:207-208, 746, 2217 "the feed is a *transport*, never a `source`"
- docs/SPEC.md:667 "Anything a recipe can't express is a `browser` recipe, never a hand-written adapter"
- docs/SPEC.md:862 "Auto-detection never selects a paid backend"
- docs/SPEC.md:899-902 "Nothing re-queues: a profile edit, a JD content change (source refresh) or a model change never re-evaluates"
- docs/SPEC.md:1358 "Feed-ingested postings of a board not on the watchlist are never closed by absence"
- docs/SPEC.md:1434 "Nothing else closes a row"; 1446-1447 "phenom, icims, custom and browser do not close"
- docs/SPEC.md:1465-1466 MCP "never imports the worker scheduler or writer bootstrap, creates a missing database, seeds settings, or performs DDL"
- docs/SPEC.md:1480-1481 "no tool accepts SQL, filesystem paths or HTTP targets"
- docs/SPEC.md:1577 "packs cannot be set"; 1597 "no MCP tool confirms"
- docs/SPEC.md:1669-1670 "No route deletes an application or history row"
- docs/SPEC.md:2181 "The web never lists filtered-out postings"
- docs/SPEC.md:2282-2284 feed-only sources "cannot enumerate a board, so they are absent from `VALID_SOURCES` (not watch-listable)"
- docs/SPEC.md:2348 "Nothing links by itself"; 2361 "There is no unlink action"
- docs/SPEC.md:2126 "there is **no migration history**"
- docs/SPEC.md:2435 "no reopen path exists yet"; 2499, 2508-2509 "there is no override path"
- docs/SPEC.md:2574 "no discard/reopen/bulk export"
- docs/SPEC.md:2687-2688 "LinkedIn/Indeed scraping is deliberately avoided"
- docs/SPEC.md:2281-2282 "Canary self-tests and proactive banner alerting are deferred"

docs/SCORING.md:

- docs/SCORING.md:5 "It is not the product roadmap"
- docs/SCORING.md:15-16 "Out of scope: fetching, storage beyond the screen's own result, JEV, MCP and the web UI"
- docs/SCORING.md:46-47 fit "is not the screen's job"
- docs/SCORING.md:75 "The model is never asked 'does this candidate pass?'"
- docs/SCORING.md:819-835 "Directions that are known-hostile" (7 bullets)
- docs/SCORING.md:690 "do not re-run these experiments"

---

## Q10. Coverage claims

- docs/SPEC.md:26-27 "every open job the candidate can actually get, the rest removed with a stated reason"
- docs/SPEC.md:30-31 "narrows a reported approximately 200-posting daily load"
- docs/SPEC.md:156 "Discover jobs from company ATS boards on a schedule"
- docs/SPEC.md:204-205 "the **watchlist** (companies you curate, fetched in full) and an optional **discovery feed** (a broad listing stream resolved back to boards ...)"
- docs/SPEC.md:562 "Source coverage matrix (the at-a-glance support map ...)" (562-590)
- docs/SPEC.md:1708 "four disjoint counts that partition all postings"
- docs/SPEC.md:2181-2182 "MCP keeps the full picture"
- docs/SPEC.md:2184 "Every posting except terminal `removed` is in exactly one stage"
- docs/SPEC.md:2254 "(a feed company is never ingested in full like a watchlist company)"
- docs/SPEC.md:2547 "a recorded pass leaves nothing unaccounted"
- docs/SPEC.md:982-985 "preference skips 57-69% of screened candidates per day with 0 of 7 real applications skipped ... together they leave about a quarter of screened candidates"
- docs/SCORING.md:34 "A pipeline discovers thousands of postings"
- docs/SCORING.md:41-42 the disqualification question "must be answered for every posting"
- docs/SCORING.md:159 "runs on every eligible posting"

Stated limits on coverage (same documents):

- docs/SPEC.md:619-620 a throttled board "cut short at 990 of 1,896 positions otherwise reads as a complete one"
- docs/SPEC.md:729-730 Citadel "list-only in practice, detail blocked"
- docs/SPEC.md:740-744 feed backlog: iCIMS + ByteDance/TikTok not feed-routed; "Dropped: greenhouse embed-token"
- docs/SPEC.md:890-891, 897-899 unfinished postings age out to `not_evaluated`
- docs/SPEC.md:1128-1131 "7 of the 13 must-flag sentences ... are no longer retrieved and become MISSES"
- docs/SPEC.md:1373-1374 "a board whose list endpoint carries no JD simply yields nothing that cycle"
- docs/SPEC.md:2454 "a skipped slot is not made up"
- docs/SPEC.md:2493-2498 "What stays unenforced is **recall**"
- docs/SPEC.md:2504 residual location leak "pinned at 6 strings / 14 rows"
- docs/SCORING.md:485-486 the phrase floor's "Measured recall on its own is about 2 of 11 realistic phrasings"

No statement of the form "nothing missed", "all jobs" or market-wide coverage was found in
either document beyond docs/SPEC.md:26-27.

---

## Q11. Contradictions, and history / legacy narration

Each item quotes both sides. Which side is correct is not decided here.

### Q11a. docs/SPEC.md against itself

(Every line number in this subsection is a docs/SPEC.md line.)

1. Screen backend count. docs/SPEC.md:436 "`--screen-backend` (`SCREEN_BACKEND`, one of six values" vs 811 "one of **five** values" (and 2821 "one of the four other screen backends").
2. MCP read-tool count. docs/SPEC.md:1469 "Thirteen read tools are always registered" (13 names at 1470-1473) vs 2645 "advertises only the fourteen read-only/closed-world tools".
3. MCP write tools. docs/SPEC.md:1475 "With `ATS_API_KEY` set, nine write tools and one read (`suggest_application_links`) are added" vs 2764-2765 "Its local process is stdio-only and exposes no write tool".
4. Override of a discard. docs/SPEC.md:1499-1500 "`keep` also rescues a requirements discard" and 2184 "`keep` rescues a requirements discard into 'for you'" vs 2435-2436 "no reopen path exists yet (the override rescue of a discard is #226): a wrong discard stays discarded" vs 2499 "there is no override path" and 2508-2509 "there is no override path".
5. Where discards are visible in the web. docs/SPEC.md:2181 "The web never lists filtered-out postings; MCP keeps the full picture" and 1798 "no stage tabs, counts or debug cells" and 2337 "`bucket`, `minScore`, `cause`, `triageStatus` ... are rejected filter keys" vs 1364 "visible in the Discovered rejected buckets with its reason", 2436-2437 "visible under its rejected bucket with its kept `disqualification_reason`", 2508 "The human sees both under Screen rejected", and 856-858 "the web's Discarded-bucket cause facet reads (`DISQUALIFY_CAUSE_PATTERNS` ...)".
6. Fit in the web. docs/SPEC.md:93 "the web app retains manual tracking and fit-oriented discovered-job views" and 199 "review JD + match analysis" and 1835 "`JobDetailModal` (JD + score detail)" vs 2336-2337 "The retired fit score and verdicts gate nothing and are not shown".
7. Fit history readers. docs/SPEC.md:107-108 "the stored fit verdicts in `score_detail` are history the web and MCP still read" and 2159 "still read by the web and MCP" vs 1542 "`get_job` and `get_ats_record` return no fit-scorer columns (#174)".
8. Finality of a completed screen. docs/SPEC.md:797-798 "successful results stay cached until an explicit one-shot re-screen" vs 873-874 "A completed result is final and never re-run" and 899 "Nothing re-queues"; the flag list at 433-449 has no re-screen flag, and 2545 cites a test named `test_rescreen_screened_is_gone`.
9. Screening optional vs part of the default pass. docs/SPEC.md:28-29 "Hard-requirements screening is supported optional assistance" and 156-157 "support explicitly selected screening without requiring it" vs 432-433 "A pass is fetch -> feed -> expire -> standalone hard-requirements screen" and 445 "`--screen-only` (accepted no-op alias for the default pass".
10. Empty candidate. docs/SPEC.md:928 "`None` when nothing is set (no gate, no screen call)" vs 2201-2203 "An empty `candidate` block skips the model call; deterministic location/internship gates still run".
11. What counts as a blind response. docs/SPEC.md:1088-1089 "not a dict, or a dict carrying neither a `screen` object nor any requirement key" (and 1096-1098: the flat shape without the wrapper is "a complete, correct verdict") vs 2445-2446 "a non-dict, or a dict with no `screen` object, is a provider error".
12. "Unenforced clause". docs/SPEC.md:2485 "One contract-flavored claim has no deterministic gate" is followed by two bullets (2489 "Hard-constraint screening", 2500 "Location"), each of which says "It is now gated" (2491-2492, 2500).
13. "(no test)" marker. docs/SPEC.md:75-76 "S9 carries the invariant -> test traceability (and flags the ones that currently aren't)" and 2537 "**(no test)** marks an invariant with **no** (or only indirect) automated coverage" vs the table 2542-2650, in which no row carries the marker.
14. Dashboard write surface. docs/SPEC.md:36-37 "read-only except Applications, Settings (#158), the Discovered Jobs 'Not interested' override (#207) and Sources add/remove (#208)" vs 1787-1788 "only Applications, Settings, Mark Applied and Not interested write" vs 2574 "Discovered Jobs and Activity are read-only except Mark Applied and Not interested, Sources writes only board add/remove".
15. What MCP hides by default. docs/SPEC.md:31 "MCP `list_jobs` hides its current `skip` verdicts by default" vs 1500-1505 "`shown` hides `new` postings whose status is `skip` or `discarded`" plus "`exclude` hides every `source_state='closed'` posting".
16. Product identity. docs/SPEC.md:16-17 "a self-hosted, semi-automated job-application system" vs 25-26 "an **elimination filter, not a recommender**"; 92-93 "The MCP is used by an AI assistant for research" vs 34 "Epic #152 makes MCP the main channel".
17. JEV provider. docs/SPEC.md:955 "JEV is its one provider" vs 988-991 "`extract`, which renders each pack as a prompt plus an enum JSON schema and sends it through the screen backend's `extract` seam".
18. Whose window. docs/SPEC.md:887 "Both stages take only `pending` postings inside one shared window" vs 1800 "triage's 7-day window".
19. `app_settings`. docs/SPEC.md:2024 "web-only key-value prefs (worker never reads it)" vs 912-913 the worker-side migration "deletes the retired `jev_current_policy_sha256` setting ... committed with the `evaluate_once_migrated_at` setting" and 916-917 "A rerun with the marker set" (the table holding these settings is not named).
20. Policy hash. docs/SPEC.md:977-978 "No policy hash is stored or compared" vs 947-948 "The migration refuses (writes nothing) unless the new row screens the same and keeps the JEV policy hash" and 2649 "the migration keeps the screen decision and the JEV policy hash".
21. Schema-block comments vs prose. `audit_log`: docs/SPEC.md:2003-2004 "action // add | remove" and "entity // watched_companies" vs 1658-1659 "each set, replace (`update` ...) and clear lands in `audit_log`", 1780-1781 "audited as `confirm`", 2404-2407 "`entity='applications'` ... action `add` ..., `update` / `status` / `remove_history` ..., `remove` ..., `link`" (the table's own header comment at 1999 lists "watchlist, override, candidate profile, applications"). `feed_unresolved`: 2017 "reason // workday_deferred | embedded_greenhouse | unsupported_host | list_fetch_failed | detail_fetch_failed" vs 1370, 1408, 2278 `reason="empty_description"`; 2010 "feed listings not resolvable to a board" vs 1370 "`feed="watchlist"`".
22. Statuses "nothing writes" used as selectors. docs/SPEC.md:2190 "`expired` ... nothing writes it" and 2196-2197 (migrated to `new` + `closed`), 1896 "`discarded` is legacy (migrated ...)" and 505 (a pass refuses while a legacy `discarded` row exists) vs 1449-1450 and 2162 the refresh "selects `new`, `failed`, `discarded`, or `expired` rows".
23. Confirmation gate vs unqualified fetch-gate writes. docs/SPEC.md:102-104 "nothing is written, so a requirement tried out during the review discards nothing" vs 215-217 "a gate miss is stored `new` with a completed requirements result ... and the final verdict `discarded`", 1363-1365 "stored with its requirements result and verdict `discarded` right there at fetch time", 2144-2145 "fetch: (new posting) -> new (verdict pending, or discarded with a requirements result on a gate miss)" - none of the three mentions confirmation.
24. Traceability rows naming things the body says are gone. docs/SPEC.md:2572 "`mark_failed` -> terminal `failed` + `attempts+1` (fetch/score paths)" vs 2158 "`scored`, `notified` and `failed` are written by nothing today" (the Prisma block 1885-1922 shows no `attempts` column); 2563 "the Stage 4 fallback" (undefined); 2616 "screen-only fit-profile skip"; 2629 "retained Matched details and All-jobs application workflow" vs 1798 "no stage tabs".
25. Selected vs default screen model. docs/SPEC.md:143 "Luna/medium is currently selected for standalone screen-only" vs 818 "`ollama` (**default** ...)" and 2671-2672 "The hard-requirements SCREEN defaults to local Ollama" (267-268 describe Luna as the operator's own runtime).
26. Unresolvable cross-references. docs/SPEC.md:1789 "S6 'Settings'" (S6 is Architecture; Settings is at 2113); 1819 "Settings shows the configured values" (2113-2123 describe Settings as the candidate profile form and categories only); 1168-1169 "see the sponsorship paragraph below" (those paragraphs are above, 1035-1140); 844 "(~2/11 recall - see below)" (no later SPEC passage gives the figure).
27. Counts of "eleven". docs/SPEC.md:2685 "The eleven platform adapters" and 234 "11 platforms + custom/browser recipes" vs 2810 "the eleven watchlist-capable boards {... custom, browser}" vs 190 "9 watchlist platform adapters + custom/browser recipes" (two different sets carry the same number).
28. "Ollama" standing for any screen call. docs/SPEC.md:211 "before either ingestion path ever reaches Ollama", 217 "skipping the Ollama call entirely", 1365 "without an Ollama call", 2567 "no Ollama" vs 811 five interchangeable backends.

### Q11b. docs/SCORING.md against itself

(Every line number in this subsection is a docs/SCORING.md line.)

1. Blind response. docs/SCORING.md:301 "`None` means a **provider failure**, not a verdict, and is raised as an error" (None includes "no `screen` dict and no requirement key", 290-298) and 850 "A blind response is an error, not a verdict" vs 615-617 "A **live but blind** response - `sponsorship_labels: null`, the key missing, or no `screen` object at all - reaches the phrase floor and can discard, and it is NOT flagged `provider_error`".
2. Number of checks. docs/SCORING.md:316 "All five checks below" (five rule sections 3.5.1-3.5.5) and 599 "the deterministic gates (location, internship)" vs 124 the input field "`exclude_contract`: bool, # contract / part-time / temporary, by title" (no rule section, no result key at 138-142).
3. Prompts. docs/SCORING.md:573 "location is deliberately absent from both prompts" vs S3.2 (180-210), which describes one screen prompt.
4. Pass shape. docs/SCORING.md:9 "A worker pass is fetch -> screen" vs 631 "`pipeline.run_screen`, after fetch / feed / expiry".
5. Coverage wording. docs/SCORING.md:41-42 "must be answered for every posting" vs 112-113 "Every field is optional; an unset field means 'do not run this check at all'" and 159 "runs on every eligible posting".
6. Cross-topic rationale (not a contradiction): docs/SCORING.md:553-554, in the clearance section, justifies description-plus-title evidence with "two grounded degree bars in the corpus state their requirement in the title and nowhere else".

### Q11c. docs/SPEC.md against docs/SCORING.md

1. Source of the candidate's hard requirements. docs/SCORING.md:112 "Operator-configured, read from `config.yaml`" vs docs/SPEC.md:920-921 "One `candidate_profile` row (S8), the only candidate input", docs/SPEC.md:468-469 "The worker reads no resume or profile file", docs/SPEC.md:518-521 config keys "seed-only (#224)".
2. Highest degree. docs/SCORING.md:117 lists `highest_degree` as a configured string, commented "free text, rank-matched" vs docs/SPEC.md:925-927 "the **derived** highest degree (`profile.highest_degree`, the highest `DEGREES` value over the education rows ...)" and docs/SPEC.md:937-939 "A malformed or off-vocabulary stored row raises".
3. Where a fetch-gate discard lives. docs/SCORING.md:149-152 "is inserted `discarded`, with the same `screen` / `disqualified` / `disqualification_reason` keys in `job_postings.score_detail` (`pipeline._score_detail`)" vs docs/SPEC.md:215-217 "a gate miss is stored `new` with a completed requirements result (`job_screenings`, backend `deterministic` ...) and the final verdict `discarded`", docs/SPEC.md:2205-2206 "An ingest-gate discard stores its requirements result ... in `job_screenings`", docs/SPEC.md:1896 "`discarded` is legacy".
4. Re-screen flag. docs/SCORING.md:658-659 "A `complete` result is cached until an explicit one-shot `--rescreen-screened --once`" vs docs/SPEC.md:873-874 "A completed result is final and never re-run"; docs/SPEC.md:2545 test name `test_rescreen_screened_is_gone`.
5. Which rows the screen takes. docs/SCORING.md:634-635 "rows = 'new' postings with no screening row, newest first, then provider_error rows, oldest attempt first" vs docs/SPEC.md:870 "pending in-window `new` postings", docs/SPEC.md:796-797 "most recently updated first, then descending id", docs/SPEC.md:2194 "A closed posting is not screened". SCORING mentions no verdict, window, confirmation gate or closed exclusion.
6. What the screen writes. docs/SCORING.md:130-133 "The screen never changes a posting's lifecycle state. Each result is one row in `job_screenings`" (no verdict column is mentioned anywhere in SCORING) vs docs/SPEC.md:892-893 "The stage that finishes a posting writes the verdict in the same transaction as its result".
7. Degree rewording counts. docs/SCORING.md:703 "Two rounds of prompt rewording moved the count to 4, then to 7, without converging" vs docs/SPEC.md:1181 "Two rounds of pure prompt rewording had reached 4 and 5 and stopped converging".
8. Blind-response fork. docs/SCORING.md:615-623 "... or no `screen` object at all - reaches the phrase floor and can discard ... This is unresolved and is an operator's call" vs docs/SPEC.md:1087-1090 "A BLIND response is a provider failure, not a verdict ... the row is left `new`, the floor is skipped" and docs/SPEC.md:1103 "The scope is narrow, and the residual is deliberate".
9. Pass composition. docs/SCORING.md:9 "A worker pass is fetch -> screen, plus the optional paid JEV keep/skip filter" vs docs/SPEC.md:432-433 "A pass is fetch -> feed -> expire -> standalone hard-requirements screen".
10. Every posting vs optional. docs/SCORING.md:41-42 "must be answered for every posting" and docs/SCORING.md:159 "runs on every eligible posting" vs docs/SPEC.md:28-29 "supported optional assistance" and docs/SPEC.md:156-157 "explicitly selected screening".
11. Result keys and gates. docs/SCORING.md:138-142 keys degree / authorization / clearance / location / internships, docs/SCORING.md:599 "(location, internship)" vs docs/SPEC.md:1283-1291 the contract / part-time / temporary title gate "recorded under the screen key `employment_type`".
12. Cross-referencing (not a contradiction of content). docs/SCORING.md:1 "Screening - implementation reference" and 6-7 "The file keeps its old name because other docs link here"; docs/SPEC.md never mentions SCORING.md (the companion list at docs/SPEC.md:8-14 and the references at 2906-2919 omit it), while docs/SCORING.md:10 points to "SPEC S7".

### Q11d. History narration ("previously", "used to", "was removed", dated change notes)

docs/SPEC.md:

- docs/SPEC.md:325 "measured 2026-07-28"; 339 "The recovery leg was drilled 2026-07-22"; 344-347 "MEASURED 2026-07-29 ... This replaced a reasoned argument that turned out to be wrong"; 362-363 "the earlier `chmod 000` drill ... why `chmod` was rejected as a proxy"; 381-389 "No watchdog, and that is a deliberate reversal. An entrypoint wrapper ... was built and drilled, and then removed"
- docs/SPEC.md:445 "kept for existing service files"; 531 "`companies` is now consumed only by the one-time watchlist import"; 558-559 "keys no longer stem"
- docs/SPEC.md:552 "(11,675 titles, 2026-08-02)"; 613-620 "has ever rate-limited (... 2026-07-22). A 403 is treated as a throttle too, from 2026-07-31 ... it was silent"; 629-630 "measured 2026-07-21"; 639 "Measured 2026-07-22"
- docs/SPEC.md:735-739 "was the dominant feed cost ... a full feed pass dropped from ~tens of minutes to ~1 minute"; 743 "Dropped: greenhouse embed-token"
- docs/SPEC.md:816-817 "`openai-api` and `claude-api` are retired"
- docs/SPEC.md:846-859 "(changed 2026-07-31) ... no longer carries `provider_error` ... no longer joins ... now appears under `location` only"
- docs/SPEC.md:902-918 the one-time `migrate_evaluate_once` migration, specified in full; 939-952 `migrate_profile`; 1011-1013 "The legacy `jev_dir` layout ... is read only to seed"
- docs/SPEC.md:982-986 "Measured basis (2026-11 ...)"; "Ranking within `keep` was measured and rejected"
- docs/SPEC.md:1045-1056 "It also retires the 'anticipate every innocent English sentence' problem"; "Three rounds of whack-a-mole, PR #22's five false positives"; "Measured effect (`make eval-screen`, 2026-07-28)"
- docs/SPEC.md:1069-1072 "The design expected a classifier to make all three old vetoes unnecessary; two did"
- docs/SPEC.md:1099-1101 "once a blind response became a `provider_error` it aborted `make eval-screen` on the first occurrence (observed 2026-07-29)"
- docs/SPEC.md:1132-1134 "are historical damage predating the 2026-07-25 relevance gate"; 1142-1144 "a round of speculative terms ... was reverted"
- docs/SPEC.md:1175-1181 "It used to ask for one `required_degree` ... Two rounds of pure prompt rewording had reached 4 and 5"; 1188-1189 "two back-to-back runs on 2026-07-28"; 1195 "also reads the older single `required_degree` shape"
- docs/SPEC.md:1201 "Measured 2026-07-27"; 1216 "(rebuilt 2026-07-30 after a 9,633-row survey ...)"; 1245-1246 "the acronym used to make `APAC - India - Pune` discard"; 1248-1249 "added once measurement showed"; 1265-1266 "was measured (+26 rows) and **rejected**"
- docs/SPEC.md:1404-1405 "one string for both made the record undiagnosable"; 2279-2280 "Filing both under one string is what made the collapse warning unable to say which had happened"
- docs/SPEC.md:1756-1760 "no code change was needed"; 1763 "no longer a fixed enum"
- docs/SPEC.md:2103-2106 `migrate-statuses-205.mjs`; 2196-2197 `migrate-expired-230.mjs`; 2374-2375 `backfill-applied-history-243.mjs`
- docs/SPEC.md:2451-2452 "Passes used to fire at launch time + N ...; they now land on 00:00/04:00/08:00"
- docs/SPEC.md:2491-2492 "It is now **gated** ... (2026-07-28)"; 2497 "can no longer discard"; 2500 "It is **now gated**"
- docs/SPEC.md:2542 "existing behavior, unchanged by this documentation update"
- docs/SPEC.md:2699-2702 "**Closed:** `resume.txt` and the real `config.yaml` were committed 2026-06-05 and untracked 2026-06-08; the blobs were purged ..."

docs/SCORING.md (outside S6, which is explicitly the measured-history section):

- docs/SCORING.md:6-7 "The file keeps its old name because other docs link here"
- docs/SCORING.md:10-12 "The old fit scorer and Telegram notify are removed from the code. What survives of them here is S6.4"
- docs/SCORING.md:50 "Conflating them was the original design and it was wrong"
- docs/SCORING.md:79 "the current screen and its two failed predecessors"
- docs/SCORING.md:230 "This change was forced by measurement"
- docs/SCORING.md:306-307 "when they did, a good verdict was thrown away and the eval harness aborted"
- docs/SCORING.md:380-383 "The earlier version listed `unknown`/`n/a`/..."
- docs/SCORING.md:394 "the inverse of what shipped before"
- docs/SCORING.md:425-430 "An earlier version merged adjacent hits ... and that was a real defect"
- docs/SCORING.md:485-486 "which is why it was demoted from primary check to floor"
- docs/SCORING.md:499-502 "The design note predicted all three original regex vetoes would become unnecessary"
- docs/SCORING.md:531-532 "An earlier version asked ..."; 534 "`PREFERENCE_ONLY` was restored after removal measured worse"
- docs/SCORING.md:609-610 "this check was rebuilt to stop discarding"
- docs/SCORING.md:674-676 "The 103-row screen comparison that selected Luna does not record reasoning effort"
- docs/SCORING.md:756-757 "This ran 83% wrong for four days with nothing to surface it ... That is why the screen eval was built"

### Q11e. Things called legacy / retired whose behaviour the text still specifies

docs/SPEC.md:

- Legacy `pipeline_status` values kept in live rules: docs/SPEC.md:1420-1421 `run_expire` over "live (`new`/`scored`/`notified`) postings"; 2152 state-machine row "expire: new|scored|notified"; 2200; 2184 "Candidate requires a valid standalone pass on `new`, `scored`, or `notified`"; 1449-1450 and 2162 refresh over "`new`, `failed`, `discarded`, or `expired`"; 2156 "(legacy) removed -> removed"; 2188-2197; 2434 "as are the legacy `failed` and `discarded` states"
- Retired fit scorer data still specified: docs/SPEC.md:1895 `score_detail` column contents; 2082 "Fit assessment revision lives in `score_detail.source_content_revision`"; 1540 and 2084-2086 fit freshness; 1521 and 2184 "legacy `score_detail.screen` is reported separately"; 1835 "JD + score detail"; 2636-2638 traceability rows on "fit and standalone assessments" and "fit/screen freshness"
- "Unscored" vocabulary defined by the removed scorer: docs/SPEC.md:446-448 `--refresh-unscored`; 782-783 "known unscored states, no fit assessment"; 1448-1458 `run_unscored_refresh`; 2161-2173; 2634
- "Screen-only" / "standalone" naming after the mode stopped being separate: docs/SPEC.md:445 "accepted no-op alias for the default pass"; 143; 267; 433; 1417; 2544 "Screen-only stores result/provenance separately"
- Retired config and tables: docs/SPEC.md:816-817 retired backends; 912 "the retired `jev_current_policy_sha256` setting"; 941-943 legacy `candidate_preferences` / `jev_profile`; 1011-1013 legacy `jev_dir`; 1015-1018 "legacy fit/profile/runtime module names ... fail immediately"
- Retired UI: docs/SPEC.md:2156, 2188 "the retired bulk Remove"; 2336-2338 rejected filter keys; 2573 "retired stages and filter keys rejected"; 1899 "pipeline_error // last stage error (history: no current writer)"
- Residual wording: docs/SPEC.md:93 "fit-oriented discovered-job views"; 199 "match analysis"; 2563 "Stage 4 fallback"; 2572 `mark_failed`; 2616 "fit-profile skip"; 2629 "Matched details"

docs/SCORING.md:

- docs/SCORING.md:149-153 the fetch-gate "inserted `discarded`" / `score_detail` shape (which docs/SPEC.md calls legacy)
- docs/SCORING.md:658-659 `--rescreen-screened`
- docs/SCORING.md:760-779 S6.4 "Constraints carried over from the retired fit scorer" (kept deliberately as negative results)
- docs/SCORING.md:796-798 three table rows sourced from the "retired fit scorer"
- docs/SCORING.md:573 "both prompts"

---

## Q12. docs/SPEC.md S9 traceability table

- Section 9 spans docs/SPEC.md:2134-2653. The sub-heading "### Invariant -> test traceability" is at 2535; its two-line introduction is at 2537-2538.
- The table spans docs/SPEC.md:2540-2650: header row 2540, separator 2541, data rows 2542-2650.
- 109 data rows. No blank or non-table line interrupts the table.
- Column layout: two columns, "Invariant" and "Test(s)" (docs/SPEC.md:2540 "| Invariant | Test(s) |").
- The introduction defines a marker, docs/SPEC.md:2537 "**(no test)** marks an invariant with **no** (or only indirect) automated coverage"; no data row contains that marker.
- Row length varies from one short clause to 2,456 characters (docs/SPEC.md:2633). The table is 37,744 characters, 53% of S9's 71,621.
- Tests were not verified (out of scope for this stage).

---

## Q13. Size accounting for docs/SPEC.md

Whole file: 2919 lines, about 247 KB.

| Section | Lines | Line count | Characters | Share of chars |
|---|---|---|---|---|
| Title block | 1-22 | 22 | 1,084 | 0.4% |
| Product direction and implementation boundary | 23-45 | 23 | 1,619 | 0.7% |
| Table of contents | 46-65 | 20 | 807 | 0.3% |
| How to read this spec | 66-87 | 22 | 1,202 | 0.5% |
| 1. Overview | 88-111 | 24 | 1,380 | 0.6% |
| 2. Problem and motivation | 112-130 | 19 | 862 | 0.4% |
| 3. Users and principles | 131-148 | 18 | 905 | 0.4% |
| 4. Goals and non-goals | 149-181 | 33 | 1,673 | 0.7% |
| 5. System overview | 182-227 | 46 | 2,502 | 1.0% |
| 6. Architecture | 228-416 | 189 | 12,206 | 5.0% |
| 7. Component specifications | 417-1845 | 1,429 | 115,218 | 46.9% |
| 8. Data model | 1846-2133 | 288 | 16,464 | 6.7% |
| 9. Behaviors and invariants | 2134-2653 | 520 | 71,621 | 29.1% |
| 10. Design decisions and rationale | 2654-2692 | 39 | 2,552 | 1.0% |
| 11. Non-functional requirements | 2693-2773 | 81 | 5,691 | 2.3% |
| 12. Setup and deployment | 2774-2861 | 88 | 5,104 | 2.1% |
| 13. Testing and quality | 2862-2905 | 44 | 3,933 | 1.6% |
| 14. References | 2906-2919 | 14 | 893 | 0.4% |

(Character counts are Unicode characters including newlines; they sum to slightly less
than the byte size because of multi-byte characters.)

Largest blocks inside S7 and S9:

| Block | Lines | Line count | Characters |
|---|---|---|---|
| 7.1 Worker (all) | 425-1614 | 1,190 | 95,612 |
| 7.1 `run.py` | 427-507 | 81 | 6,747 |
| 7.1 `config.py` | 508-531 | 24 | 2,087 |
| 7.1 `fetch/` | 532-744 | 213 | 18,206 |
| 7.1 `feed/` | 745-774 | 30 | 2,384 |
| 7.1 `db.py` | 779-799 | 21 | 1,716 |
| 7.1 `screening/` incl. evaluation lifecycle, profile, JEV, rule rationale | 800-1295 | 496 | 37,823 |
| - of which Evaluation lifecycle + one-time migration | 884-918 | 35 | 2,828 |
| - of which Candidate profile + seeding / migration | 920-952 | 33 | 2,839 |
| - of which JEV filter, backend, pack format | 954-1013 | 60 | 4,735 |
| - of which import boundary through screen-rule rationale | 1015-1295 | 281 | 21,186 |
| 7.1 quota telemetry | 1296-1337 | 42 | 3,387 |
| 7.1 `pipeline.py` | 1338-1459 | 122 | 9,958 |
| 7.1 `mcp/` | 1461-1613 | 153 | 12,898 |
| 7.2 Web | 1615-1843 | 229 | 19,304 |
| 9 traceability table | 2535-2650 | 116 | 37,744 |
| 9 Discovered Jobs funnel line | 2184 | 1 | 3,635 |
| 9 feed ingestion | 2215-2284 | 70 | 5,636 |
| 9 application invariants | 2363-2425 | 63 | 5,085 |
| 9 failure handling | 2432-2483 | 52 | 4,054 |

Where retired or historical material concentrates (counted with a word search for
legacy / retired / used to / no longer / historical / older, and for ISO dates):

| Section | Such words | ISO dates |
|---|---|---|
| 6. Architecture | 1 | 3 |
| 7. Component specifications | 34 | 15 |
| 8. Data model | 7 | 0 |
| 9. Behaviors and invariants | 33 | 1 |
| 11. Non-functional requirements | 1 | 2 |
| all other sections | 0 | 1 (the direction-spec link at line 25) |

No top-level section is mostly about retired or historical things. The blocks that are
mostly so:

- docs/SPEC.md:298-392 (95 of S6's 189 lines): stale-mount / autoheal / probe narrative
  built on dated drills, including a mechanism that "was built and drilled, and then
  removed" (381-389).
- docs/SPEC.md:902-918 and 939-952: two one-time operator migrations (`migrate_evaluate_once`,
  `migrate_profile`) specified in full, with the legacy tables and shapes they read.
- docs/SPEC.md:1041-1267 (within `screening/`): rule text interleaved with dated
  measurements, earlier designs and rejected alternatives for sponsorship (1041-1146),
  degree (1171-1195), clearance (1197-1211) and location (1213-1267). The same history is
  told again in docs/SCORING.md S3.5 and S6.1-S6.3.
- docs/SPEC.md:1448-1458 and 2161-2173: the `--refresh-unscored` mode, defined in terms of
  "fit assessment" and legacy statuses.
- docs/SPEC.md:2156-2159 and 2188-2197: legacy status rows and their one-off migrations.
- docs/SPEC.md:2699-2702: a closed privacy incident.

---

## Could not determine (from these two documents alone)

1. What the `daily_brief` prompt contains or how a brief is delivered (docs/SPEC.md:1608 is the only mention); what "delivery" means at docs/SPEC.md:144 and 2542.
2. What verdict a fetched posting holds after a `--fetch-only` pass, and whether such a pass runs the age-out; what verdict a posting gets when no hard requirement is set (docs/SPEC.md:928, 2552 give only "no screen call").
3. Whether fetch-time gate discards are written before the profile is confirmed (docs/SPEC.md:102-104 vs 215-217; Q11a item 23).
4. Where in the pass the age-out runs relative to fetch ("each pass first ages", docs/SPEC.md:890, vs the stage order at 432-433 and the tally key order at 478-479).
5. Which table holds the `evaluate_once_migrated_at` / `jev_current_policy_sha256` "settings" (docs/SPEC.md:912-913).
6. What "the Stage 4 fallback" (docs/SPEC.md:2563) and "a later stage" (docs/SCORING.md:65, 387) refer to.
7. What "S6 'Settings'" (docs/SPEC.md:1789) and "Settings shows the configured values" (docs/SPEC.md:1819) point to.
8. Whether the "21 labeled live rows" (docs/SPEC.md:1055, 2492) and the "83 rows / 249 calls" corpus (docs/SPEC.md:2875) are the same corpus.
9. What "pending/dead flags" are (docs/SPEC.md:2595) and what issue #94 is (docs/SPEC.md:37-38).
10. What "preselection" selects (the README it points to is outside this zone), and what the acronym JEV stands for.
11. Whether the Activity page shows the literal label "JEV" (docs/SPEC.md:1740-1741, 1825) given "User-facing this is **triage**" (docs/SPEC.md:955).
12. Which two prompts docs/SCORING.md:573 means by "both prompts".
13. Whether the `triage_summary` "four disjoint counts" (docs/SPEC.md:1708) are part of `get_ats_overview` as described at 1510-1533 (that passage does not list them).
