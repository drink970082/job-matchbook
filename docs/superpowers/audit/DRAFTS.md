# Codebase audit (Session B): stage 4 drafts

Proposed text and proposed changes to the document system. Nothing here is applied: the
audit modifies no existing document. Each draft names the issue in `ISSUES.md` that applies
it. Decisions are `DECISIONS.md` (DEC-1 to DEC-14); findings are `FINDINGS.md` (F1-F70).

A draft for a document that states the current state says only what is true of the code
today. Text that depends on unbuilt work is marked "lands with" and the issue that builds it.

## 1. The document system

### 1.1 What is wrong with it today

- No agent-entry document names the direction (F40). CLAUDE.md and AGENTS.md call SPEC the
  "source of truth"; the direction says a document that does a listed thing is out of
  date. Nothing ranks the two.
- SPEC is 2,919 lines. Outside section 9, 94 of its claims differ from the code or name
  something gone (F45); section 7, 47% of the file, restates code and is declared "code
  wins" by SPEC itself. The traceability table is 109 hand-kept rows, 10 wrong, and its
  "(no test)" marker is unused (F44).
- SCORING.md describes the world before #225, is named after the retired scorer, and puts
  the triage stage out of scope while CLAUDE.md sends triage work to it (F47).
- CLAUDE.md and AGENTS.md are kept in step by hand and have six undeclared differences (F55).
- Three rules are stated two or three ways: the read order, the life of a design note, who
  may merge (F56).

### 1.2 Proposals

Accepted by the operator: P2, P4, P5 (DEC-14), P9 (DEC-11) and the merge rule in P7
(DEC-13). P1, P3, P6, the rest of P7 and P8 are carried as proposed and can still be
changed when the issue that applies each is reviewed.

**P1. State the order of authority once, in AGENTS.md.**
1. The direction (the positioning spec and its Not doing list): what the product must
   become and must never do. A document or code path that does a listed thing is out of date.
2. ROADMAP: the order of the work that closes the gap between the direction and the code.
3. SPEC: what the code does today. Where SPEC describes behavior the direction rules out,
   the code is behind; the gap is a ROADMAP row, and nobody resolves it by editing the
   direction.
4. GLOSSARY: what each word means, in code and in text.
Everything else (PRINCIPLES, DEVELOPMENT, EVALUATION, STAGES, PROGRESS, BACKLOG, REJECTED)
keeps its role.

**P2. One file for agent guidance.** AGENTS.md is the single source. CLAUDE.md becomes an
import plus the Claude-Code-only rules (draft in section 3). The hand-sync rule and the
paragraph that explains it go. Acceptance: a fresh Claude Code session shows the AGENTS.md
text loaded.

**P3. `docs/GLOSSARY.md`, short, read before naming anything** (draft in section 2). It is
a list of definitions with no synonyms. Its "Retired words" section is the input of a CI
check (`tools/check_vocabulary.mjs`, modelled on `tools/check_privacy.mjs`): the check, not
the document, is what stops drift. The check skips CHANGELOG.md, REJECTED.md, the
negative-results section of STAGES.md and the glossary itself, which must be able to name
retired things.

**P4. Cut SPEC section 7 down instead of repairing it.** Keep, per module, its
responsibility, its inputs and outputs, and the rules that cannot be read off the code
(a measured constraint, a deliberate limit). Delete what restates code: flag lists, default
values, function signatures, pass-order prose that `run.py` shows. Delete the narrated
history (about 30 places) and the two finished migrations (S:902-918, 939-952). Section 7
is 1,429 lines; a responsibility-level section is a few hundred. This removes most of the
94 wrong claims by removing the class of claim that goes stale.

**P5. `docs/STAGES.md` replaces SCORING.md.** One document for the contracts of both
stages (requirements and triage) and the measured constraints on LLM judges, which stay as
present-tense negative results. The 538-line `screening/` bullet of SPEC section 7.1
(S:800-1337) moves there or is deleted under P4, and the triage contract (S:954-1013) moves
there, so one document owns the stages and CLAUDE.md's pointer is true.

**P6. Keep the traceability table, shorter, and check it by machine.** Rows only for
section 9 contract invariants, one named test per row, "(no test)" where there is none.
A CI check parses the table and fails when a named test does not exist; it would have
caught S:2626. Rows that specify a finished migration go.

**P7. One rule each, stated once.**
- Read order: AGENTS.md states it (the direction's Not doing list, the glossary, PROGRESS
  "In flight" are unconditional; the rest by task). DEVELOPMENT.md:17-19 and its kickoff
  template defer to it instead of saying "read SPEC, PROGRESS and PRINCIPLES".
- Design notes: "deleted in the PR that lands the last slice" (DEVELOPMENT.md:48-51) is the
  rule; the "move its Status to shipped" paragraph (DEVELOPMENT.md:100-103) goes. A note
  whose work is unbuilt keeps "approved". Applied now: `candidate-profile-design.md` is
  deleted (every slice is merged).
- Merge: DEVELOPMENT.md:169 (a session merges its own PR after green CI and a
  fresh-subagent review) and DEVELOPMENT.md:222 ("Do not self-merge or deploy") cannot both
  stand. Decided (DEC-13): :169 stands, and :222 is rewritten to "Do not deploy; merge under
  section 7".
- Defects: PROGRESS holds limitations a user or agent must know today; BACKLOG holds
  unselected work, including defects nobody is fixing. CLAUDE.md:18-19 drops "open defects".

**P8. The Daily Brief is an example.** `docs/DAILY_BRIEF.md` moves to
`docs/examples/daily-brief.md` without its acceptance checklist and run record.

**P9. A phase 0 in ROADMAP.** "Clear the ground": the deletions and document repairs that
change no behavior and that every later session depends on. Listed in `ISSUES.md`. With it,
ROADMAP.md:52 changes so that #258 follows the state model (DEC-12).

## 2. Draft: docs/GLOSSARY.md

Applied by issue A01. The words follow the direction. Identifiers for the four states are
fixed by issue A17; until A15 and A17 land, the last section lists what the code still calls
things.

```markdown
# Glossary

One word per concept, in code, stored values, MCP, the web and the documents. There are no
synonyms here. If the code uses another word for one of these, the code is wrong: rename
it, or list it under "Not yet renamed" with the issue that will.

## Collection

- **source**: where postings come from. A watchlist board or a feed.
- **watchlist**: the boards the user chose. One board per row.
- **board**: one company's job listing on one platform.
- **adapter**: the code that reads one platform.
- **recipe**: stored fetch instructions for a board that has no adapter.
- **feed**: a public listing stream. Each entry is resolved back to its board, and the
  posting is fetched from the board.
- **posting**: one job on one board. A **stored posting** was in scope when it was fetched.
- **scope**: what is collected at all: the sources, the title lists, the maximum posting age.
- **drop**: a posting outside scope is dropped. It is never stored, is counted per pass,
  has no reason of its own and cannot be rescued.

## Elimination

- **candidate profile**: the one stored description of the user: scope, requirements,
  preferences.
- **requirement**: a fact the candidate cannot change: location, work authorization and
  sponsorship, degree, clearance, years of experience.
- **preference**: what the candidate wants: target roles, what they are open to, what they
  are not interested in.
- **requirements stage**: cuts a stored posting that fails a requirement. Facts are
  extracted from the posting text; code decides.
- **triage stage**: a keep or cut judgment against the preferences.
- **provider**: the model service a stage calls. JEV is a triage provider.
- **verdict**: what a stage stores for one posting: its decision and its reasons. Never a
  score and never an order.
- **cut**: a stored posting eliminated by the requirements stage, the triage stage or the
  human. A cut always has a stored reason.
- **reason**: why a posting was cut: which stage, and which requirement or preference.
- **rescue**: the human keeps a posting that was cut.
- **override**: the human's stored decision over the product's verdict. A rescue, or a cut
  the human makes.
- **confirmation**: the user accepting the candidate profile. No model stage runs before it.

## State

A stored posting is in exactly one state.

- **in progress**: evaluation has not finished.
- **kept**: both stages passed it, or the human rescued it.
- **cut**: see above.
- **closed**: the source no longer lists it.

- **application**: a record that the user applied, with its status history. A posting with
  an application leaves the four lists.
- **link**: the tie between an application and its posting.
- **remaining set**: the kept postings that are not closed and have no application.

## Operation

- **pass**: one run of the worker: collect, then evaluate.
- **pass record**: the stored counts of one pass.
- **intake funnel**: listed, dropped, cut by reason, kept. The product's main view.
- **board health**: what each board returned on its last pass.
- **AI client**: the user's assistant (Claude, ChatGPT). It reads the remaining set over
  MCP and analyzes it. It does not own elimination.

## Retired words

Each named something that no longer exists. `tools/check_vocabulary.mjs` fails the build
when one appears outside CHANGELOG.md, REJECTED.md, the negative results in STAGES.md and
this section.

- `score_detail`, `scored`, `notified`, `fit_freshness`, `fit score`, `match score`
- `ranking`, `preselection`
- `pipeline_status` values `expired`, `removed`, `failed`

## Not yet renamed

Deleted by the issue named. While a row is here, the code word means exactly the glossary
word beside it and nothing else.

| In code today | Glossary word | Removed by |
|---|---|---|
| `screen`, `screening`, `job_screenings` | requirements stage | A15, A17 |
| `jev` as a stage name (`run_jev`, `--jev`, `job_jev_assessments`) | triage stage | A15, A17 |
| verdict values `pending`, `keep`, `skip`, `discarded`, `not_evaluated` | in progress, kept, cut | A16, A17 |
| `pipeline_status='applied'` | has an application | A17 |
| `job_triage_overrides`, `override_triage` | override | A17, #258 |
```

Notes for the implementer:
- The retired list starts with identifiers that issues A03-A05 delete. `skip`, `discarded`,
  `screen` and `jev` join it when their rename lands. Plain English words that are also
  retired states ("removed", "expired") are matched as status values, not as prose.
- `lib/application-match.ts` uses `score` and `tier` for the confidence of a link
  suggestion. Under the rule that is a second meaning of a retired word: rename it there
  (A04) so the check needs no exception.

## 3. Draft: AGENTS.md and CLAUDE.md

Applied by issue A01. Only the blocks that change are drafted; the rest of AGENTS.md stays.

### 3.1 CLAUDE.md, whole file

```markdown
# CLAUDE.md

@AGENTS.md

## Claude Code only

- **Delegate rarely.** Subagents are for large, genuinely independent tracks (a wide
  multi-file sweep) and for the section 7 pre-merge review. Never as a substitute for the
  verify gate, never for something finishable in a handful of tool calls. A skill invoking
  another skill is not delegation. One agent beats several.
- The `session-boot` skill walks the read order.
- Privacy is also enforced by a PreToolUse hook (`.claude/settings.json`).
```

### 3.2 AGENTS.md: opening (replaces lines 3-11)

```markdown
Instructions for any coding agent working in this repo. `CLAUDE.md` imports this file and
adds the rules that apply to Claude Code only.
```

### 3.3 AGENTS.md: the read list (replaces lines 13-38)

```markdown
## Read before you touch code

Three things are unconditional:

- **The direction's "Not doing" list**
  (`docs/superpowers/specs/2026-11-20-elimination-filter-positioning.md`, N1-N13 and
  X1-X7). Each line is a test: code, UI, MCP surface or text that does the thing is out of
  date. The direction outranks every document below. Where SPEC describes behavior the
  direction rules out, the code is behind and ROADMAP lists the gap.
- **`docs/GLOSSARY.md`**: one word per concept. Read it before you name anything.
- **`docs/PROGRESS.md`, "In flight"**: the claim registry. Skipping it is how two sessions
  collide on one branch.

Pull in the rest as the task needs:

- **`docs/SPEC.md`**: what the code does today: capability map, data model, behaviors and
  invariants. It is large; read the sections the change touches.
- **`docs/PROGRESS.md`**: the delta only: in flight, the pick order, branch claims, current
  limitations. `docs/BACKLOG.md` holds unselected work, including defects nobody is fixing;
  `docs/REJECTED.md` holds proposals evaluated and turned down. Read your block's entry in
  REJECTED before proposing a redesign.
- **`docs/PRINCIPLES.md`**: the design DNA, for design forks. The four-way uncertainty
  policy (keep, fail loud, circuit break, retry) is the part most often misread: "err
  toward keep" is one row of four.
- **`docs/DEVELOPMENT.md`**: task classification, the verify gate, definition of done, and
  the branch, PR and merge protocol (section 7).
- **`docs/ARCHITECTURE.md`** and **`docs/ROADMAP.md`**: who owns what (the product owns
  collection, elimination and tracking; the AI client analyzes the remaining set over MCP)
  and the order of unfinished work. A target is not a shipped capability.
- **`docs/STAGES.md`**: the contracts of the requirements stage and the triage stage, and
  the measured constraints on LLM judges. Read before touching a stage prompt, a provider
  or an eval.
- **`docs/EVALUATION.md`**: which check a change owes, and the limits of the private
  corpora. Provider runs need scoped authorization.
```

Until P5 lands the STAGES line reads `docs/SCORING.md` and says "the requirements stage";
the triage contract is SPEC section 7.1.

### 3.4 AGENTS.md: single sentences

| Line | Now | Draft |
|---|---|---|
| 40-41 | "update the matching section of `SPEC.md`, `PROGRESS.md` and `CHANGELOG.md` in the same commit" | "update, in the same commit, whichever of these the change touches: `SPEC.md` (behavior), `PROGRESS.md` (close the gap or open an in-flight entry), `CHANGELOG.md` (history)" |
| 67-68 | "are already large and every session reloads them" | "are large, and a session pays for every line it loads" |
| 87-89 | lists `onboard-me` | drop `onboard-me` when A14 lands |
| 116 | "Status/category enums live in `apps/web/src/lib/constants.ts`." | add: "Posting states live in `apps/web/src/lib/job-stages.ts`." (one place after A17) |
| 117-118 | "Real services are wired only in `ats_worker/run.py`" | "Real services are wired in `ats_worker/run.py` and in the MCP server's entry point (`ats_worker/mcp/server.py`)" (the second clause goes with #257) |

### 3.5 AGENTS.md: "What this is" (replaces lines 91-106)

True of the code today. The clause in brackets is deleted by A16.

```markdown
## What this is

Job Matchbook cuts a job seeker's own sources down to the open postings they can get and
have not ruled out, and shows every cut. It never scores or ranks. **Two services and an
MCP server, one shared SQLite database:**

- **`apps/worker`**: Python 3.11. Each pass collects postings (board adapters, recipe
  executors, a feed), then runs the requirements stage and the triage stage. Both stages
  are the product's own judgment and store a verdict with its reasons. [Today triage runs
  only when `--jev` is passed; the direction rules that out and ROADMAP phase 3 removes
  it.] The worker schedules itself. It also hosts the MCP server (`ats_worker/mcp/`).
- **`apps/web`**: Next.js 14 and Prisma. Setup, the kept postings, applications, sources,
  the pass record, and the key-scoped loopback `/api/v1` write API the MCP server calls.

The user's AI client reads the remaining set over MCP and analyzes it; it does not own
elimination and cannot start a pass. A human applies by hand.
```

### 3.6 `.claude/skills/session-boot/SKILL.md`

Line 48 says the AI client owns primary judgment over MCP. Draft: "The product owns
elimination: the requirements stage and the triage stage. The AI client analyzes the
remaining set over MCP." Lines 53-54 point at "section 6 deployment"; deployment is SPEC
section 12. Add the direction's Not doing list and the glossary as the first two reads.

## 4. Draft: ARCHITECTURE.md

Applied by issue A10. ARCHITECTURE states ownership (a target); its "Current
implementation" section states the code.

| Lines | Now | Draft |
|---|---|---|
| 1 | "Architecture - ATS tools with AI-assistant judgment" | "Architecture: who owns what" |
| 11 | column "AI assistant (ChatGPT / Daily Job Brief)" | "AI client (downstream)" |
| 13 | AI cell: "Supplemental web discovery outside the watchlist" | "None. Whatever the user's client does outside the product is not product behavior" |
| 15 | "Hard-requirements screen and keep/skip triage; every removal carries its reason and can be overridden" / "Optional analysis and prioritization of the remaining set" | "The requirements stage and the triage stage; every cut has a stored reason and can be rescued by the human" / "None. It analyzes and prioritizes the remaining set" |
| 16 | AI cell: "Resume and recommendation rubric" | "Nothing the product stores. What the user gives their own client is theirs" |
| 17 | "Delivery" row: "Daily recommendation and notification workflow" | "Any workflow the user builds. The Daily Brief is an example, not a feature" |
| 24-25 | "Optional hard-requirements screen", "Optional JEV keep/skip filter" | "Requirements stage", "Triage stage" |
| 29 | "AI assistant judgment and Daily Brief" | "AI client: analysis of the remaining set" |
| 32 | "User-controlled resume and preferences --> Chat" | delete the node; preferences are in the candidate profile |
| 40-42 | "A worker pass is fetch -> screen, plus triage ... when `--jev` is set" | "A worker pass collects (boards, feed, closure checks), then runs the requirements stage and, when `--jev` is passed, the triage stage. The flag is a gap against the direction (ROADMAP phase 3)." |
| 47-48 | "`list_jobs` hides a current JEV `skip` on a still-`new` posting by default" | "`list_jobs` by default hides postings cut by either stage; it still lists in-progress, unevaluated and applied postings (#258 makes the default the remaining set)" |
| 58-62 | "Query eligibility must not depend on a model verdict: a JEV `skip` is hidden by default, never deleted, and stays listable." | "A cut posting is never deleted: it stays stored with its reason, is listable, and can be rescued." |
| 64-66 | "**Optional assistance.** The screen and JEV are bounded assistants, not the product's judgment." | "**The stages are the product's judgment.** Both run on every stored posting and neither is optional. A stage's stored output is a verdict and its reasons, never a score or an order. Changing a model, effort or pack needs a scoped evaluation." |
| 68-70 | "the expiry recheck selects only `scored`/`notified` rows" | "Closure is detected by absence on five board types and by a per-id recheck on four; phenom, icims, custom and browser boards are never closed. A kept posting on those is not proof the requisition is open." |
| 72-74 | "Durable task instructions or an accessible profile document define current preferences" | "Preferences live in the candidate profile, versioned in the DB. No private resume or settings belong in public documentation." |
| 76-80 | the Daily Brief schedule and "There is no persistent recommendation-delivery ledger (#95)" | "The product keeps no delivery state for any downstream workflow. A chat does not wake on database changes; a scheduled client task reads whatever the last pass stored." |

## 5. Draft: SPEC.md

### 5.1 Structure

P4, P5 and P6 above. Applied by issues A08 and A09.

### 5.2 "Product direction and implementation boundary" (replaces S:23-44)

Applied by A08. The present paragraph calls the stages optional (N8), claims every open job
(N7), reports a status of #94 (N9) and lists shipped epics (history).

```markdown
## Product direction and implementation boundary

[The approved direction](superpowers/specs/2026-11-20-elimination-filter-positioning.md)
makes Job Matchbook an **elimination filter, not a recommender**: it cuts the user's own
sources down to the open postings they can get and have not ruled out, shows every cut, and
never scores or ranks. The direction's "Not doing" list is a test, and it outranks this
document.

This specification describes the code as it is. Where the code is behind the direction,
[ROADMAP](ROADMAP.md) "Feature readiness" names the gap and orders the work; a gap is not
intended behavior because it is specified here. [ARCHITECTURE](ARCHITECTURE.md) states who
owns what. [GLOSSARY](GLOSSARY.md) defines the words.
```

### 5.3 Section 3 and section 4 (S:141-145, S:153-177)

Section 4 is contract: by SPEC's own rule the code must satisfy it. Each clause changes in
the commit that makes it true.

| Lines | Now | Draft | Lands with |
|---|---|---|---|
| 141-145 | "Cheap optional assistance; eliminate, don't recommend. ... Personal-fit ranking and delivery are not prerequisites" | "Cheap judgment on every stored posting; eliminate, don't recommend. Both stages run on the cheapest adequate provider." | A08 (wording), A16 (behavior) |
| 156-157 | "support explicitly selected screening without requiring it for discovery/MCP record access" | "Evaluate every stored posting with the requirements stage and the triage stage; no posting is stored and left unevaluated." | A16 |
| 159-160 | "the worker is one native command alongside it" | "`docker compose up` brings up the web, the worker and MCP." | #255, #257 |
| 166 | "No scraping of LinkedIn / Indeed." | "No source is fetched through a login, CAPTCHA solving, proxies or IP rotation, or rate-limit evasion. No aggregator product UI is scraped. LinkedIn is an unselected exploration candidate (direction X4), not built." | A08 |
| 173-174 | "No mandatory model or notification service for local tracking/discovery." | "The worker sends no recommendation and no notification." | A08 |
| 175-177 | "No required provider or GPU for the core tracker/discovery path. Optional model stages require a supported configured backend" | "Collection and tracking need no provider. Elimination does: setup is not complete until a provider is configured." | A16 |

New non-goals that the direction adds and section 4 lacks: no numeric fit or match score,
tier or model-produced order (N1-N3); tracking does not generate documents, send reminders
or provide a kanban board (N10). Both are true of the code today (FINDINGS 6.6) and can land
with A08.

### 5.4 Section 9 and the rest

- Section 9 changes with the code of phase 3, clause by clause, in the same commits:
  S:2141-2159 (the state machine), S:2147-2151 and 2176-2177 (keep without triage, age-out),
  S:2175-2184 (what the web lists, the stages), S:2207-2209 (the window), S:2225-2226 (the
  feed prefilter), S:2348-2349 (linking), S:2524-2530 (the funnel).
- Wrong today and fixable at once (A08): the three statements of the rescue path
  (S:2435, 2499, 2508-2509 against S:2184, which is the true one); "rejected buckets"
  (S:1364, 2436, 2508); "errs toward KEEP on any provider failure" (S:2438-2439); "Every
  outcome is advisory" (S:2184); `expired` as terminal (S:2190); "exactly one row" per pass
  (S:2511-2514); the tool counts (S:2645, 2764-2765).
- Every other DIFFERS and GONE row is in the `raw/s2-*.md` tables, with the code line that
  settles it. Under P4 most of them are deleted with the text they sit in, not corrected.

## 6. Draft: REJECTED.md

Applied by issue A07, in the file's own form.

### 6.1 New entries

```markdown
- **An optional stage, or the AI client as the owner of elimination - rejected - do not
  re-derive.** A cut must be stored, stated and rescuable, and a chat verdict is none of
  these. A stage that can be off leaves postings kept unjudged: on a pass without triage,
  passing the requirements stage was the final keep. A posting whose triage has not run is
  in progress, not kept and not hidden; setup is not complete without a provider; `off` for
  triage and `none` for the requirements stage are not user settings.
- **A separate evaluation window beside the scope age - rejected - do not re-derive.** With
  a maximum posting age of 30 days and a 7-day evaluation window, 281 of the 282 postings
  finalized `not_evaluated` after 2026-11-19 on the operator's instance had been stored at
  an age of 8-30 days: collected, never judged, hidden for good. There is one age setting;
  every stored posting is evaluated.
- **Finalizing an unjudged posting by the calendar - rejected - do not re-derive.** With
  triage enabled and no API key, a dead model endpoint or invalid packs, every posting that
  passed the requirements stage waited as pending and was hidden after seven days. A
  posting whose triage cannot run stays in progress and is retried. When triage fails for
  good on a posting (a deterministic failure, or three failed attempts) the posting is kept
  with a stored reason.
- **Dropping feed listings on the feed's sponsorship label - rejected - do not re-derive.**
  It was a requirement cut made as a scope drop: no stored reason, no rescue, applied to
  every candidate whatever their work authorization, on third-party metadata. The
  sponsorship cut rests on the posting's own text, in the requirements stage.
- **Taking applied postings out of the remaining set by match at read time - rejected.** It
  gives the remaining set two definitions. An application links itself to a posting on an
  exact job-URL match; weaker matches are suggestions.
- **The Daily Brief as a product feature; a delivery ledger (#95) - rejected.** The brief is
  an example of a downstream workflow. The worker has no brief stage, the product keeps no
  delivery state, and the brief's acceptance is not a product gate.
- **A surface-only vocabulary with a mapping glossary; `screen` as an engineering alias for
  the requirements stage - rejected - do not re-derive.** A mapping table is one more
  document to keep in step, an agent works in the code and would translate every sentence,
  and the three places that translated stored values into shown states (web, MCP, funnel)
  had come to disagree. Measured before the rename: `jev` 750 occurrences against `triage`
  560 for one stage. One word per concept, in code as well; a CI check holds the retired
  words out.
- **Offline ranking and preselection tooling inside the runtime package - removed, do not
  restore.** About 9,000 lines with no producer for their inputs, counted in the worker's
  coverage floor; a web panel mounted nowhere rendered a score out of 100 and made web CI
  start a Python process. Git history keeps the code.
- **A retry that changes identity or ignores the server - rejected (direction N6).** A
  bounded wait on the same session that honors `Retry-After` is compliance with a rate
  limit. When the server asks for longer than the cap, the board stops for the pass.
```

### 6.2 Entries to change

| Lines | Now | Draft |
|---|---|---|
| 25 | "Reopen only with a held-out measurement beating chronological order." | "Not reopenable: the direction lists it under Never (N1-N3)." |
| 98-102 | rejects run-observability tables; "the output is not kept" | Rewrite to what is still rejected: per-stage `stage_runs` tables and per-gate metrics. One record per pass is kept in `worker_runs`. |
| 107-109 | "an explicit one-shot re-run (`--rescreen-screened`, JEV's `policy_sha`) covers it" | "a stored verdict is never re-run; a change to the profile, a model or a pack applies to postings stored afterwards" |
| 167-172 | names the missing chained detail call of `custom` as the reopen trigger | Delete the trigger: the chained detail call exists (`fetch/custom.py:131-152`). |
| header, 11-12 | points negative results at "SCORING section 6.4 ... the retired fit scorer" | Point at STAGES.md's negative results (P5). |

Add entries for the direction's other rejected alternatives if absent (the file was read in
part): the mass-apply tool and the broad-market aggregator, the latter naming JobSpy
(BACKLOG.md:158-159).

## 7. Other documents

No text is drafted for these; each is one issue with its findings.

| Document | Issue | What changes |
|---|---|---|
| PRINCIPLES.md | A10 | Principle 4 to the direction's wording; :37-38, :60-61 (the smell that contradicts principle 4), :57-58, :110, :112-113, :115-116 (per DEC-7), :140, :158, :162, :216-217 |
| ROADMAP.md, the direction document | A02 | ROADMAP.md:26, :35, :52; a phase 0; positioning spec:200-201 (DEC-6) |
| PROGRESS.md, BACKLOG.md | A07 | The stale In-flight entry; three fixed backlog entries; the brief, JobSpy and import-by-URL lines |
| DEVELOPMENT.md | A07 | P7 |
| SCORING.md, EVALUATION.md | A09 | P5 |
| runtime-settings-design.md | A12 | No `off`, no `none`, one age setting |
| mcp-read-path-research.md | A07 | Refresh the inventory before #257 |
| candidate-profile-design.md | A07 | Delete |
| DAILY_BRIEF.md | A25 | P8 |
| README.md, SETUP.md, SECURITY.md, apps/worker/README.md | A26 | Describe v2 as built |
| `schema.prisma` comments, code comments, `config.yaml.example` | A08 | F58 |
| `onboard-me`, `onboard-board` | A14; kept until #239 | DEC-9 |
