# Job Matchbook — active work

Job Matchbook is an elimination filter for job seekers: every open job the candidate can
actually get, none they can't; AI clients analyze downstream over MCP. Optional hard-requirements screening is supported; the fit scorer is removed.
[ROADMAP](ROADMAP.md) owns product order; [ARCHITECTURE](ARCHITECTURE.md) separates
current implementation from target responsibilities; [SPEC](SPEC.md) describes shipped
behavior. Completed work belongs in CHANGELOG, not this queue.

## In flight

- **One candidate profile; evaluate each posting once** `[WORKER+WEB+MCP · L]` (epic
  #223). [Spec](superpowers/specs/2026-11-20-candidate-profile-design.md). #224 (#270)
  and #225 (#276) and #226 (#281) are merged and deployed; #227 (the confirmation
  gate, #295) is merged and awaits a deploy.
- **A05: delete finished one-shots and dead code** (#306), branch
  `chore/a05-delete-one-shots-dead-code`.

These references reserve unfinished work; they do not claim the branches are currently
executing or establish merge readiness. Inspect actual refs/worktrees and coordinate
before changing them. No older research authorization schedules new provider calls.

## Do next — the pick order

The target is the next release: a stranger can install it and get the direction's
promise ([ROADMAP](ROADMAP.md#the-next-release)).

0. Clear the ground ([#304](https://github.com/drink970082/job-matchbook/issues/304); audit items A06-A11 in [ROADMAP](ROADMAP.md#delivery-order)): the vocabulary check, then the document repairs.
1. [#251 Runtime settings in the web](https://github.com/drink970082/job-matchbook/issues/251): A12 amends the note, then #252 (forks decided, one open question: [note](superpowers/specs/2026-11-24-runtime-settings-design.md)) -> #253, #254 with A13, #255, then A14.
2. [#256 MCP as the downstream contract](https://github.com/drink970082/job-matchbook/issues/256): #209 decided (option A, [note](superpowers/specs/2026-11-20-mcp-read-path-research.md)); a hosted tunnel check, then #257. #258 follows phase 3's state model.
3. One state model ([#304](https://github.com/drink970082/job-matchbook/issues/304); A15-A21): the `screen`/`jev` rename, triage on every pass with one age setting, one posting state derived in one place, then #258 and the web's list of every state.
4. [#203 Cold-start onboarding](https://github.com/drink970082/job-matchbook/issues/203) decision and build; #239; A22, A23.
5. Release: the Daily Brief as an example workflow (#94, re-scoped; A25), README and setup documents describe v2 as built (A26), A27, tag.

Still owed from finished epics: #273's week of passes after a deploy (#229); deploy #227
(#223).

[ROADMAP](ROADMAP.md) links every issue and dependency. Issues own status; this file
owns active branch claims. Documentation plans do not launch agents or deploy services.

## Current implementation limitations

- The production landing page emits React hydration errors 418/423 before recovering
  on the client. The inventory/detail flow works; the same six errors reproduce with
  the previous production image against the same database.

- Fetch applies candidate/title gates before the agent sees the data. Existing dedup
  ignores repeated source/external IDs rather than generally refreshing their JDs.
- Board absence closes postings only for greenhouse, lever, ashby, pinpoint and
  workable (SPEC §7.1 `run_fetch`). phenom, browser, icims and custom boards are never
  closed by absence (their lists can be truncated without raising; a recipe-level
  complete-list opt-in is a possible follow-up for custom), nor feed-ingested postings
  of boards off the watchlist, nor legacy rows with no `company_slug`.
- Imported/manual applications may have no posting link. Deduplicate against the
  applications table, not only `application_id`.
- No persistent Brief delivery ledger. Cross-day deduplication is
  best-effort; background task/tunnel access still needs workflow-level acceptance.
- `--jev-backend extract` is unmeasured and has no shadow mode: every posting triaged
  while it runs keeps that verdict for good (nothing re-evaluates). Do not switch
  production to it before a measurement path exists.
- Optional model quality remains bounded by corpus provenance. Luna/medium screening
  lacks an effort-identified accuracy run.
  These limitations matter for judgment changes, not as blockers for unrelated work.

## Evaluation and cost

[EVALUATION](EVALUATION.md) maps changes to checks and inventories retained private
artifacts. Subscription-backed Luna assistance is
acceptable; its allowance is finite, and old strong-fit token/cache measurements are not
current Luna/medium budget forecasts. The roadmap does not require draining every row.

A worker pass is fetch -> screen, plus the JEV keep/skip filter under `--jev`. Current operational mode is in
[SPEC §6](SPEC.md#6-architecture). Use fresh telemetry before making workload decisions.

## Other work

[BACKLOG](BACKLOG.md) triages optional and deferred work;
[REJECTED](REJECTED.md) preserves evaluated alternatives and negative results.

## How to update

Claim a branch before substantive changes. Keep only unfinished claims and current
limitations here. Remove a completed claim when it lands. Put capabilities in SPEC,
product order in ROADMAP, measurements/negative results in EVALUATION or SCORING, and
completion history in CHANGELOG. Never publish private corpus rows, résumé or settings.
