# Codebase audit (Session B): cleanup and refactor issue list

A proposal. No issue here is filed. `Axx` are the audit's own numbers; `#nnn` are existing
GitHub issues. Findings are `FINDINGS.md` F1-F70, decisions `DECISIONS.md` DEC-1 to DEC-10,
drafts `DRAFTS.md`.

- **Phase:** the ROADMAP phase (1 install, 2 downstream contract, 3 one state model, 4 first
  run for a new user, 5 release), "after" for after the release, or **0**, a phase the audit
  proposes ROADMAP adds: work that changes no behavior and that every later session reads or
  trips over. If phase 0 is not adopted, its document issues belong to phase 5 and its
  deletions to phase 3.
- **Size:** S is up to half a day, M about a day, L about two days. Estimates by the audit
  session, for one session working with the tests; not measured.
- **Release:** "needs" means a step of the next release or a Never line of the direction
  depends on it, or the operator decided it; "should" means it protects later work and the
  release can be tagged without it.

## Phase 0 (proposed): clear the ground

| ID | Issue | Covers | Size | Depends on | Release |
|---|---|---|---|---|---|
| A01 | Agent guidance leads to the direction: AGENTS.md as the single source with CLAUDE.md importing it; the Not doing list and a new `docs/GLOSSARY.md` in the read order; five wrong sentences; `session-boot` | F37-F40, F55, F57; DEC-10.1; DRAFTS 1 (P1-P3), 2, 3 | S | - | should |
| A02 | ROADMAP and the direction corrected: "Steps 3 and 5 work today", human rescue "shipped", the size of phase 3, a phase 0, the closure sentence at positioning spec:200-201 | F54; DEC-1, DEC-6 | S | - | should |
| A03 | Delete `preselection/`, its tests and three tools, and the web's unmounted assessment panel; move `ranking/native.py` under an honest name; recompute the worker coverage floor | F27, F28; DEC-5 | M | - | needs |
| A04 | Remove the fit scorer's residue: `score_detail`, `fit_freshness` and `legacy_screen_evidence` from MCP and the web; `--refresh-unscored` and the no-op `--screen-only`; the pack answer type `score`; `ScoreError` and `SCORE_C_*`; `score` and `tier` in the link matcher; then drop the columns `score_detail` and `pipeline_error` | F26, F29, F30; N1, N2 | M | - | needs |
| A05 | Delete finished one-shots and dead code: `migrate_profile.py` with `policy_sha` and `RULE_VERSION`; the three `.mjs` migrations in the web image; `db._update`, `LOW_CONTEXT_MAX_DESCRIPTION_LENGTH`, the web filter keys `sort` and `screenOutcome`, audit text for dropped tables; align the dev seed's categories | F32, F34, F35 | S | - | should |
| A06 | Vocabulary check in CI, reading the glossary's retired words | DEC-10.5; DRAFTS P3 | S | A01, A03-A05 | should |
| A07 | Status documents: the stale In-flight entry; three fixed BACKLOG entries; REJECTED's nine new and five changed entries; delete `candidate-profile-design.md`; refresh the inventory of `mcp-read-path-research.md`; one rule each in DEVELOPMENT.md for the read order, the life of a design note and merging | F52, F53, F56; DRAFTS 1 (P7), 6 | S | the operator's choice on merge authority (DRAFTS P7) | should |
| A08 | SPEC repaired by cutting: section 7 down to responsibilities; narrated history and two finished migrations deleted; the direction paragraph and the section 4 clauses that are true today; the wrong statements in section 9; the traceability table shortened and checked by CI; stale comments in `schema.prisma`, code and `config.yaml.example` | F13, F18, F22, F25, F44-F46, F58, F59; DRAFTS 1 (P4, P6), 5 | L (M if section 7 is cut as proposed rather than corrected row by row) | A03-A05 (less text to repair) | should |
| A09 | `docs/STAGES.md`: SCORING.md rewritten for the code after #225, with the triage contract moved in from SPEC; EVALUATION.md corrected | F47, F48; DRAFTS 1 (P5) | M | A08 | should |
| A10 | ARCHITECTURE.md and PRINCIPLES.md aligned with the direction | F49, F50; DEC-7; DRAFTS 4, 7 | S | - | needs (ROADMAP phase 5 already names both) |
| A11 | Small fixes: `make setup` and the coverage floor disagree about `requirements-mcp.txt`; the documented `UID=$(id -u)` prefix; tests that pin the pass lock and the funnel's `created_at` join | F65-F67 | S | - | should |

## Phase 1: install (epic #251)

| ID | Issue | Covers | Size | Depends on | Release |
|---|---|---|---|---|---|
| A12 | Amend the runtime-settings design before #253 starts: no `off` for triage, no `none` for the requirements stage in the web, one age setting | F12, F53; DEC-2 (a), DEC-8; N13 | S | - | needs |
| #252 -> #253, #254, #255 | Existing. The audit adds to their scope: #253, setup is not complete without a provider (DEC-2 a); #255, the container creates the schema and the install needs no host Node, `prisma db push` or `DATABASE_URL` (F60, F61) | F60-F62 | as planned | A12 | needs |
| A13 | Remove the `config.yaml` seed paths: the watchlist re-seed on an empty table, the profile seed, `jev_dir`; the worker starts with no config file | F24 | M | #254 | needs |
| A14 | Delete the `onboard-me` skill | F57; DEC-9 | S | #253-#255 | needs |

## Phase 2: downstream contract (epic #256)

| ID | Issue | Covers | Size | Depends on | Release |
|---|---|---|---|---|---|
| #257 | Existing. It removes the Python side of ten duplicated rules (F36) | F36, F63 | as planned | the tunnel check; A07 (fresh inventory) | needs |
| #258 | Existing. The audit adds to its scope: four states and a reason instead of ten state fields and five filter vocabularies; the default list is the remaining set; applied postings are out; `triage_summary` and `screen_summary` go; the `daily_brief` prompt reads the remaining set | F6, F9, F16, F31 | as planned, plus about a day | A17 (see "Order") | needs |

## Phase 3: one state model

| ID | Issue | Covers | Size | Depends on | Release |
|---|---|---|---|---|---|
| A15 | Rename `screen` to `requirements` and finish `jev` to `triage`, in code, environment names, make targets and documents; one mechanical change with no change in behavior | DEC-10.2, 10.3; F37 | L | #257, A03-A05 | needs (decided) |
| A16 | The worker's evaluation model: triage runs on every confirmed pass (no `--jev`, no keep without triage); no evaluation window, `age_out` or `not_evaluated`; a posting whose triage cannot run stays in progress and is retried; one that fails for good is kept with a stored reason; the per-pass migration guard goes | F1-F4, F11, F33; DEC-2 | L | #253, A12, A15 | needs |
| A17 | One state, derived in one place: four states with the same word stored, in MCP and on the label; `pipeline_status` dropped, applied derived from `application_id`, with the constraint that one application has one posting; `source_state` `unknown` read as not closed; table renames; the one-time data migration of the existing instance | F5, F7, F8, F17; DEC-10.4 | L | A15, A16 | needs |
| A18 | Web: list stored postings in every state, show the reason on a cut, and a control that rescues it | F9, F14, F15; DEC-1 | L | A17 | needs |
| A19 | Funnel: `dropped` for scope and `cut` for cuts, in progress instead of `evaluated`, and `open` equal to the remaining set | F10 | S | A17 | needs |
| A20 | An application links itself to a posting on an exact job-URL match (web form, CSV import, MCP) | F16; DEC-3 | S | A17 | needs |
| A21 | The feed prefilter stops dropping on the feed's sponsorship label | F19; DEC-4 | S | - | needs |

SPEC section 9 and its traceability rows change in the same commits as A16-A21 (DRAFTS 5.4).

## Phase 4: first run for a new user (epics #203, #236)

| ID | Issue | Covers | Size | Depends on | Release |
|---|---|---|---|---|---|
| #203, #239 | Existing | - | as planned | #203 is undecided | needs |
| A22 | An unattended pass survives its inputs: the feed download is wrapped, the feed's per-board path validates postings, and the pass record is inserted before anything can raise | F23, F69 | M | - | should |
| A23 | The first pass runs at launch, and the documented first command evaluates | F64 | S | #255 | should |
| A24 | A `Retry-After` longer than the cap stops the board for the pass (phenom and the Workday pacer) | F20; DEC-7 | S | - | should |

## Phase 5: release

| ID | Issue | Covers | Size | Depends on | Release |
|---|---|---|---|---|---|
| A25 | The Daily Brief as an example (#94, re-scoped): `docs/examples/daily-brief.md` without the acceptance checklist and run record; the brief and ledger items leave PROGRESS, BACKLOG, EVALUATION and README; #95 closed | F42; N9; DRAFTS P8 | S | #258 | needs |
| A26 | README, SETUP, SECURITY and the worker README describe v2 as built | F41, F43, F51, F59 | M | phases 1-4 | needs |
| A27 | Two checks left open by the audit: what the claude CLI exposes to the screen backend in print mode (F59); whether `backfill_descriptions.py` leaves a stale content hash (F70) | F59, F70 | S | - | should |
| - | Tag `v2.0.0` | - | - | all "needs" | - |

## After the release

| ID | Issue | Covers | Size | Depends on |
|---|---|---|---|---|
| A28 | Closure for the board types absence does not cover, and a per-id recheck that is inconclusive on 97% of what it checks | F21; DEC-6 | not sized | - |
| #180, #222 | Existing research; X1-X7 stay unselected | - | - | - |

## Order

1. A02, A01. The plan of record and the agent guidance are right before anything else runs.
2. A03, A04, A05, then A06. Deletions first, so that every later change and every document
   repair has less to touch; the vocabulary check lands once the retired words are gone.
3. A07, A10, A11, then A08, A09. SPEC is cut before phase 1 starts, because every code
   change after that edits SPEC in the same commit and a 2,900-line file repaired in
   parallel conflicts with all of them.
4. Phase 1: A12, #252, then #253, #254 with A13, #255, then A14.
5. Phase 2: the tunnel check, #257.
6. Phase 3: A15, A16, A17, then #258, A18, A19, A20. A21 at any point.
7. Phase 4: #203, #239, A22, A23, A24.
8. Phase 5: A25, A26, A27, tag.

**One change to ROADMAP's dependencies is proposed.** ROADMAP.md:52 makes phase 3 depend on
#258 "for the MCP half". The audit proposes the reverse: #258 follows A17. #258 defines the
contract a downstream client reads; built on today's five verdict values it would be
shaped once and reshaped when the state model lands. #257, a port, can go first.

## Totals

| Phase | Audit issues | Existing tickets (ROADMAP's estimate) |
|---|---|---|
| 0 | about 8 days (7 if SPEC section 7 is cut rather than corrected) | - |
| 1 | about 2 days | #252-#255, about 4.5 days |
| 2 | about 1 day added to #258 | #257 and #258, about 4.5 days |
| 3 | about 9.5 days | replaces ROADMAP's "about 1-2 days" |
| 4 | about 2 days | #239 about 1 day; #203 not sized |
| 5 | about 2 days | replaces ROADMAP's "about 1-2 days" |

Counted with S as half a day, M as one, L as two: about 24.5 days of audit issues on top
of about 10 days of existing tickets, so roughly 34 working days to the tag against
ROADMAP's "roughly 12", with #203 still unsized. The "needs" rows alone are about 16.5 of
the 24.5; the "should" rows are about 8. Phase 3 is the largest correction: the roadmap
sized it as a relabelling of states, and the decisions of this audit make it a change to
how the worker evaluates (DEC-2), a schema change (A17), a web list and control (DEC-1)
and a rename (DEC-10).

## Findings with no issue

- F18 (the worker ignores overrides), F22 (five adapters give no posting date), F68
  (vocabularies are plain strings): kept as they are and stated in SPEC by A08.
- F21: kept for the release (DEC-6); the work is A28.
