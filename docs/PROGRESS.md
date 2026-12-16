# Job Matchbook — open work

Job Matchbook cuts a job seeker's own sources down to the open postings they can get and
have not ruled out, and shows every cut; the AI client analyzes the remaining set over MCP.
This file orders the unfinished work and names where the code is behind
[the direction](specs/2026-11-20-elimination-filter-positioning.md), whose
[Not doing](specs/2026-11-20-elimination-filter-positioning.md#not-doing) list is the test
for scope. [SPEC](SPEC.md) describes shipped behavior; GitHub issues own scope, status and
dependencies; completed work belongs in CHANGELOG.

## In flight

These references reserve unfinished work; they do not claim the branches are currently
executing or establish merge readiness. Inspect actual refs/worktrees and coordinate
before changing them. No older research authorization schedules new provider calls.

- [#432](https://github.com/drink970082/job-matchbook/issues/432), branch
  `feat/432-max-years`, stacked on #430's branch
  (`refactor/430-triage-deciding-answers-only`): the maximum required years. Waits for the
  operator's approved question text; the one in `triage_packs/yoe-pack.json` is an unmeasured
  placeholder and must not be merged. Deploys only together with #430 and #433.
- [#433](https://github.com/drink970082/job-matchbook/issues/433), branch
  `refactor/433-delete-custom-packs`, stacked on #432's branch: custom packs and the custom
  triage context go. Waits for the operator's approved `preference` question; the one in
  `triage_packs/preference-pack.json` is an unmeasured placeholder and must not be merged.
  Deploys only together with #430 and #432.
- [#431](https://github.com/drink970082/job-matchbook/issues/431), branch
  `refactor/431-triage-words`, stacked on #433's branch: triage uses the glossary's words.
  Lands after #433.

## Do next — the pick order

1. [#393](https://github.com/drink970082/job-matchbook/issues/393): the module review's
   issues, in the epic's "Order of work". An issue's text is its approved spec, and its
   line numbers are for commit `3e79792`. An issue labelled `needs-operator` waits for an
   answer.
2. [#329](https://github.com/drink970082/job-matchbook/issues/329): closure for the board
   types that nothing closes, and a per-id recheck that was inconclusive on 674 of the
   700 postings it checked over 14 passes (to 2026-12-04).

Still owed from finished epics: #273's week of passes after a deploy (#229).

Still owed for [#384](https://github.com/drink970082/job-matchbook/issues/384): the run of
`apps/web/prisma/delete-never-evaluated-384.mjs` on the live install (CHANGELOG,
"Upgrading past the never-evaluated postings"). After it, delete the script, its test
`delete-never-evaluated.int.test.ts`, the sentence about it in SETUP "Upgrading" and this
entry, and close the issue.

**Pick rule.** Take the next unblocked item; a ticket whose dependency is unmet waits. An
extension candidate needs the operator's selection before any code; agent-invoked
refresh stays an unselected idea. Writes need explicit provenance, authorization and
lifecycle contracts. Documentation plans do not launch agents or deploy services.

## Research questions (no build until decided)

| Issue | Question | State |
|---|---|---|
| [#180 Screen as JEV packs](https://github.com/drink970082/job-matchbook/issues/180) | Can typed question packs match the requirements stage's zero-false-disqualification bar? | Needs operator authorization for paid runs |
| [#222 One criteria model](https://github.com/drink970082/job-matchbook/issues/222) | Is an extension point for new criteria worth a registry? | Open |

## Extension candidates

The direction's X1-X7: employer-level sponsorship data, the application form's
authorization questions, separate OPT and H-1B verdicts, LinkedIn exploration,
single-posting import by URL, more community list feeds, a remaining-set export for
non-MCP consumers. None is selected.

## Current implementation limitations

- `docker-compose.yml` fixes the container names, the `ats-*:local` image tags and
  the ports 3000-3001, so a host runs one install and no test stack beside it.
- Two source kinds cannot be set up in the web alone: a browser-source board needs
  `WORKER_TARGET` in `.env`, and a custom (recipe) board needs the `onboard-board` skill;
  MCP does not add custom boards.
- Fetch applies candidate/title gates before the agent sees the data. Existing dedup
  ignores repeated source/external IDs rather than generally refreshing their JDs.
- Closure (SPEC §7.1) never closes phenom, browser, icims or custom boards, feed-ingested
  postings of boards off the watchlist, or legacy rows with no `company_slug` (#329).
- Imported/manual applications may have no posting link. Deduplicate against the
  applications table, not only `application_id`.
- Triage on any provider but `openrouter-native` (`extract`) is unmeasured and has no shadow mode: every posting triaged
  while it runs keeps that verdict for good (nothing re-evaluates). Do not switch
  production to it before a measurement path exists.
- Model-stage quality remains bounded by corpus provenance.
  These limitations matter for judgment changes, not as blockers for unrelated work.

## Evaluation and cost

[EVALUATION](EVALUATION.md) maps changes to checks and inventories retained private
artifacts. Subscription-backed Luna assistance is
acceptable; its allowance is finite, and old strong-fit token/cache measurements are not
current Luna/medium budget forecasts. Nothing requires draining every row.

A worker pass is fetch -> requirements -> triage, the keep or cut stage. Current operational mode is in
[SPEC §6](SPEC.md#6-architecture). Use fresh telemetry before making workload decisions.

## Other work

[BACKLOG](BACKLOG.md) triages optional and deferred work;
[REJECTED](REJECTED.md) preserves evaluated alternatives and negative results.

## How to update

Claim a branch before substantive changes. Remove a completed claim when it lands, and a
finished item when it ships. Put capabilities in SPEC, measurements/negative results in
EVALUATION or STAGES, and completion history in CHANGELOG. Never publish private corpus
rows, résumé or settings.
