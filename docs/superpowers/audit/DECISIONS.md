# Codebase audit (Session B): decisions

A temporary working file, like `FINDINGS.md`. Each entry is a decision the operator made
during the audit. Stage 4 merges them into the regular documents. Evidence and finding
numbers (D1-D15, leads, Q1-Q5) refer to `FINDINGS.md`.

The settled direction (the positioning spec and its Not doing list) is not repeated here.

## Process

- **2026-11-30. Stage 1 accepted as the working basis.** The operator directed the audit on
  to stage 2 and gave no correction to the concept map.
- **2026-11-30. The audit files are committed** to the branch `docs/audit-session-b`, cut
  from `origin/main`, pushed, with no pull request.

## Round 1 (2026-11-30): all five answered "as recommended"

### DEC-1. The web lists every stored posting state and can rescue a cut (Q1)

For the next release the web lists stored postings per posting in all four states (in
progress, kept, cut, closed), shows the reason on a cut posting, and has a control that
rescues a cut.

- Resolves D6, D7; makes the fetch-time cut of D15 rescuable in the web.
- The server side exists: `getJobPostings` accepts a stage (`lib/job-actions.ts:24-33`) and
  `setTriageOverride(id, 'keep')` exists (`lib/job-actions.ts:402-433`). The work is a state
  filter on the table, the reason on a cut row, and a restore control.
- ROADMAP phase 3 grows from about 1-2 days to about 3-4.
- Until it is built, ROADMAP.md:26 ("Steps 3 and 5 work today") and ROADMAP.md:35 ("human
  rescue" shipped) are wrong for the web. S:2181-2182 changes with the code.

### DEC-2. A posting with no triage verdict is in progress, never hidden (Q2)

- **(a) Triage not set up on the instance.** Setup is not complete without a triage
  provider. A posting that passed the requirements stage waits in progress; it is neither
  kept nor hidden. The value `off` is removed from the runtime-settings design
  (runtime-settings-design.md:80-81, 117).
- **(b) Triage set up, unable to run on this pass** (no key, endpoint down, invalid packs,
  a limit or spend cap). The posting stays in progress and is retried on later passes.
  Nothing is finalized by the calendar.
- **(c) Triage fails for good on a posting.** "For good" means a deterministic failure (for
  example a request over the size limit), at once, or the same posting failing on three
  passes. The posting is then kept, with a stored reason that triage did not run.

- Resolves D1, D4, D5, D11. With N13 (one age setting) it also removes D2 and D3: there is
  no evaluation window, no `age_out`, and `not_evaluated` is no longer an outcome for a
  newly stored posting.
- Code that goes: keep without triage (`run.py:350-353`; `db.py:521-522`); the window and
  age-out (`pipeline.py:733`; `db.py:449-459`; `run.py:283`); "Optional: set up triage"
  (`components/Onboarding.tsx:68`) and the test titled "AI client and triage are optional"
  (`__tests__/setup.int.test.ts:10`).
- Traceability rows that change with it: S:2568, 2574, 2624, 2648.
- Reading by the audit session, not stated by the operator: in (c) the three failures are
  three attempts on that posting; a pass on which triage could not run at all is case (b)
  and counts as no attempt.
- Left to the implementing issue: what happens to the `not_evaluated` rows already stored
  (5,961 on the live instance; the direction puts the backlog stored before triage was first
  enabled outside the four states).

### DEC-3. An application links itself to a posting on an exact URL match (Q3)

When an application is recorded without a link and a stored posting has the same job URL,
the product links them. Weaker matches stay suggestions. The remaining set is not filtered
by match at read time. Unlinking undoes it.

- Resolves D12 for the exact-URL case. Applies wherever an application is created without a
  posting id: the web form, the CSV import, MCP `record_application`.
- S:2348 ("Nothing links by itself") changes with the code.
- Left to the implementing issue: URL normalization (`lib/application-match.ts` already has
  a URL tier).

### DEC-4. The feed does not drop on the feed's sponsorship label (Q4)

The sponsorship clause leaves the feed prefilter (`feed/prefilter.py:18-21, 34-35`). The
`active` and category conditions stay; they are scope. A listing the feed labels "no
sponsorship" is resolved and stored like any other, and the requirements stage cuts it from
the posting text with a stored reason.

- Resolves D14. S:749-750, S:2225-2226 and traceability row S:2590 change with the code.

### DEC-5. `preselection/` is deleted and `ranking/` is renamed (Q5)

Delete `apps/worker/ats_worker/preselection/`, its tests, the three tools
`apps/worker/tools/preselection_{evaluation,replay,profile}.py`, and the web's unmounted
panel (`components/preselection/AssessmentPanel.tsx`, `lib/assessment-view.ts` and their two
tests). Move `ranking/native.py` under a name that says what it does (it validates triage
question packs and responses). Git keeps the deleted code.

- Resolves leads 1, 4, 5, 6. Supersedes the 2026-11-16 instruction that `preselection/` is
  protected.
- Follows from it: the worker coverage floor is recomputed (`apps/worker/pyproject.toml:27-28`);
  web CI stops depending on the worker package; `tests/test_preselection_import_boundary.py`
  goes; N3's sentence about `preselection/` in the direction document, EVALUATION.md:17, 40,
  S:775-778, S:1015-1018 and S:1839-1842 have nothing left to describe.
- Left to the implementing issue: the new name.

## Round 2 (2026-11-30): Q7-Q10 answered "ok"; Q6 is open

### DEC-6. Closure for the uncovered board types comes after the release (Q7)

ROADMAP's order stands (ROADMAP.md:33, 66-68). The sentence in the direction's Consequences
that gives closure first priority (positioning spec:200-201) is reworded.

- Decided knowing the live figures of 2026-11-30: of 754 postings in the remaining set, 137
  are on board types that absence closes, 101 on board types with a per-id recheck, 516 on
  board types that nothing closes (custom 479, phenom 26, icims 11); the per-id recheck
  closed 4 of 500 postings over ten passes and was inconclusive on 485.
- Settles F21 and the closure line of F54.

### DEC-7. The phenom retry stays; a long `Retry-After` stops the board (Q8)

A bounded wait on the same identity is compliance with a rate limit, not evasion. Evasion,
which N6 forbids, is changing identity (user agent, session, address) or ignoring what the
server asked.

- One code change follows: when `Retry-After` asks for more than the cap
  (`fetch/phenom.py:48, 63`), the board stops for this pass instead of being retried sooner
  than asked.
- PRINCIPLES.md:115-116 is reworded to name unbounded or identity-changing retries, which
  also removes its conflict with the RETRY row at PRINCIPLES.md:191.
- Settles F20 and the retry line of F50. The Workday pacer (`fetch/_pacing.py:72-90`) falls
  under the same rule.

### DEC-8. The screen backend `none` is not offered to the user (Q9)

One provider setting serves both stages, and setup is incomplete without it. `none` remains
a value for tests and development and is not offered in the web.

- The runtime-settings design is amended before #253 starts: together with DEC-2 (a), no
  `off` for triage and no `none` for the requirements stage in the web's settings.
- A profile with no hard requirement still makes no model call in the requirements stage:
  a stage with nothing to check is not an optional stage.
- Settles F12 and the runtime-settings part of F53.

### DEC-9. `onboard-me` is deleted when phase 1 lands (Q10)

The web setup checklist is the onboarding. An interview led by the AI client, if wanted, is
an example workflow like the Daily Brief (an MCP prompt that calls `set_candidate_profile`
and sends the user to the web to confirm), decided in phase 5. `onboard-board` stays until
recipe boards can be added without a checkout (#236, #239).

- Settles the `onboard-me` and `onboard-board` parts of F57.

### DEC-10. One word per concept, in code as well; `screen` becomes `requirements` (Q6)

The operator rejected the first recommendation (surface-only renames plus a glossary that
maps the direction's words to code identifiers) because it makes drift and confusion
worse, and chose option A of the revised proposal.

1. One word per concept in code, stored values, MCP, the web and the documents. The
   glossary is a list of definitions, one term and one meaning each, with no synonyms.
2. Triage: `triage` is the stage everywhere; `jev` names only the provider (the model
   client).
3. Requirements: `screen` is renamed to `requirements` in code as one mechanical change,
   done after #257 has removed the Python MCP read path, with the table renames folded into
   the data migration phase 3 already owes. This includes the operator-facing names
   (`SCREEN_BACKEND`, `make eval-screen`, the wording of SCORING.md).
4. States: phase 3 picks the words once; the stored value, the MCP value and the label are
   the same word, and the state is derived in one place.
5. Retired words (`score`, `fit`, `ranking`, `scored`, `notified`, `expired`, `removed`)
   are deleted with their code, not renamed. A check in CI fails when one reappears in
   source or documents.

- Settles the depth of F9, F30, F37, F39.
- Rejected, and to be recorded in REJECTED.md: surface-only renames with a mapping
  glossary; keeping `screen` as an engineering alias for the requirements stage.

## Stage 4 (2026-11-30): the four open items, all answered "ok"

### DEC-11. ROADMAP gains a phase 0

"Clear the ground": the deletions and document repairs that change no behavior, before
phase 1. Its issues are A01-A11 in `ISSUES.md` (DRAFTS P9).

### DEC-12. #258 follows the state model

#258 (consumer-shaped job reads) depends on A17 (one state, derived in one place), not the
reverse. ROADMAP.md:52, which makes phase 3 depend on #258 "for the MCP half", is corrected
by A02. #257 keeps its place in phase 2.

### DEC-13. A session may merge its own PR

DEVELOPMENT.md:169 stands: a session merges its own PR after green CI and a passing
fresh-subagent review. DEVELOPMENT.md:222 ("Do not self-merge or deploy") is rewritten to
"Do not deploy; merge under section 7". Everything else in the authority table is unchanged:
another session's work, force-pushes, tags, and anything that spends money or quota stay
with the operator.

### DEC-14. Three changes to the document system

- **P2.** AGENTS.md is the single source; CLAUDE.md imports it with `@AGENTS.md` and adds
  the Claude-Code-only rules. Acceptance when applied: a fresh Claude Code session shows the
  AGENTS.md text loaded.
- **P4.** SPEC section 7 is cut down to responsibilities instead of being corrected row by
  row; narrated history and the two finished migrations are deleted.
- **P5.** `docs/STAGES.md` replaces SCORING.md and holds the contracts of both stages.

The other proposals in `DRAFTS.md` were not put to the operator one by one: P1 (the order of
authority), P3 (the glossary and its CI check, which DEC-10 already requires), P6 (the
shorter, machine-checked traceability table), the rest of P7 (read order, the life of a
design note, where defects live) and P8 (the Daily Brief as an example, which the direction
already requires). They are carried as proposed, and the operator can change any of them
when the issue that applies it is reviewed.
