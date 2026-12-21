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

- [#550](https://github.com/drink970082/job-matchbook/issues/550), branch
  `feat/550-mcp-keys`: create and revoke the client keys in Settings. Schema (`api_keys`), web, docs.
- [#551](https://github.com/drink970082/job-matchbook/issues/551), branch
  `feat/551-run-now`, stacked on `feat/550-mcp-keys`: "Run a pass now" in the web. Schema
  (`pass_requests`, `pass_records.trigger`), worker, web, docs.
- [#558](https://github.com/drink970082/job-matchbook/issues/558), branch
  `feat/558-sources-add-remove`: put a removed board back, change a board's address, check
  before adding. Web and docs only. Merges after #549, whose worker moves the stored postings
  of a changed address; before that they could be closed under the old one.

## Do next — the pick order

1. [#329](https://github.com/drink970082/job-matchbook/issues/329): what is left of
   [the closure note](specs/2026-12-05-closure-coverage-research.md): iCIMS by its 410, once its
   hosts answer and it is measured again (F); Workday by absence on browser-read lists (I) and
   its S22 403 (J), after a week of passes.
2. [#421](https://github.com/drink970082/job-matchbook/issues/421): OAuth sign-in for hosted
   AI clients, [approved design](specs/2026-12-18-mcp-oauth.md), after #329. First step: check
   that the hosted clients accept a port other than 443.

Still owed from finished epics: #273's week of passes after a deploy (#229).

**Pick rule.** Take the next unblocked item; a ticket whose dependency is unmet waits. An
extension candidate needs the operator's selection before any code; agent-invoked
refresh stays an unselected idea. Writes need explicit provenance, authorization and
lifecycle contracts. Documentation plans do not launch agents or deploy services.

## Research questions (no build until decided)

None.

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
- Closure (SPEC §7.1) never closes browser or icims boards, a custom board whose recipe does not
  set `complete_list`, a Workday posting behind the bot wall, or a legacy row with no
  `company_slug` that no watched board has listed since (#329).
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
