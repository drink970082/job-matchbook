# Job Matchbook — active work

Job Matchbook cuts a job seeker's own sources down to the open postings they can get and
have not ruled out, and shows every cut; the AI client analyzes the remaining set over MCP.
[ROADMAP](ROADMAP.md) owns product order; [ARCHITECTURE](ARCHITECTURE.md) separates
current implementation from target responsibilities; [SPEC](SPEC.md) describes shipped
behavior. Completed work belongs in CHANGELOG, not this queue.

## In flight

These references reserve unfinished work; they do not claim the branches are currently
executing or establish merge readiness. Inspect actual refs/worktrees and coordinate
before changing them. No older research authorization schedules new provider calls.

- `fix/first-fetch-tick` (Refs #324): an hourly tick runs a pass while no counted pass
  has ever started, so a new Docker install's first fetch needs no hand-run `--once`.

## Do next — the pick order

The target is the next release: a stranger can install it and get the direction's
promise ([ROADMAP](ROADMAP.md#the-next-release)).

1. [#203 Cold-start onboarding](https://github.com/drink970082/job-matchbook/issues/203) decision and build; #239.
2. Release: tag.

Still owed from finished epics: #273's week of passes after a deploy (#229); deploy #227
(#223); the deployed ChatGPT tunnel moves to the web's MCP port, an operator step (#257).

[ROADMAP](ROADMAP.md) links every issue and dependency. Issues own status; this file
owns active branch claims. Documentation plans do not launch agents or deploy services.

## Current implementation limitations

- A new Docker install's launch pass fails `settings_invalid` (no provider yet), and the
  hourly tick runs no pass until the next slot (up to the interval, 24h by default), so
  the setup checklist's "first fetch" waits for it; SETUP has the user run
  `docker compose run --rm worker --once`. The Settings provider list offers `codex` and
  `claude-code`, which a container cannot run. `docker-compose.yml` fixes the container
  names, the `ats-*:local` image tags and the ports 3000-3001, so a host runs one install
  and no test stack beside it.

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
- `--triage-backend extract` is unmeasured and has no shadow mode: every posting triaged
  while it runs keeps that verdict for good (nothing re-evaluates). Do not switch
  production to it before a measurement path exists.
- Model-stage quality remains bounded by corpus provenance. Luna/medium requirements
  lacks an effort-identified accuracy run.
  These limitations matter for judgment changes, not as blockers for unrelated work.

## Evaluation and cost

[EVALUATION](EVALUATION.md) maps changes to checks and inventories retained private
artifacts. Subscription-backed Luna assistance is
acceptable; its allowance is finite, and old strong-fit token/cache measurements are not
current Luna/medium budget forecasts. The roadmap does not require draining every row.

A worker pass is fetch -> requirements -> triage, the keep/skip stage. Current operational mode is in
[SPEC §6](SPEC.md#6-architecture). Use fresh telemetry before making workload decisions.

## Other work

[BACKLOG](BACKLOG.md) triages optional and deferred work;
[REJECTED](REJECTED.md) preserves evaluated alternatives and negative results.

## How to update

Claim a branch before substantive changes. Keep only unfinished claims and current
limitations here. Remove a completed claim when it lands. Put capabilities in SPEC,
product order in ROADMAP, measurements/negative results in EVALUATION or STAGES, and
completion history in CHANGELOG. Never publish private corpus rows, résumé or settings.
