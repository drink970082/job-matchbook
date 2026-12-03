# Roadmap — an elimination filter for job seekers

**Direction ([approved](superpowers/specs/2026-11-20-elimination-filter-positioning.md)):**
Job Matchbook cuts a job seeker's own sources down to the open postings they can get and
have not ruled out, and shows every cut. It never scores or ranks. The user's AI client
analyzes the remaining set over MCP; the human applies. The direction's
[Not doing](superpowers/specs/2026-11-20-elimination-filter-positioning.md#not-doing)
list is the test for what is out of scope.

This file orders unfinished work. [ARCHITECTURE](ARCHITECTURE.md) defines boundaries;
[SPEC](SPEC.md) defines current behavior; [PROGRESS](PROGRESS.md) owns branch claims;
issues own scope and status.

## The next release

The target is the first version a stranger can install and get the direction's promise
from. `v1.0.0` is already tagged, so this is `v2.0.0`. It is done when a person with
Docker and an AI client, and no local checkout, can do all of this:

1. Start everything with `docker compose up`.
2. Finish setup in the web UI: profile, sources, AI provider. No file is edited.
3. See, after the first pass, what was kept, what was cut and why, and what closed.
4. Connect their AI client over MCP and read the remaining set with its reasons.
5. Record an application and see it leave the remaining set.

No step holds in full today. Steps 1, 2 and 4 are phases 1 and 2 below; step 4's #258 waits
for phase 3's state model. Step 3 holds over
MCP only: the web lists kept postings and shows cuts and closures as funnel counts. Step 5
holds in the web for an application linked to its posting; an application recorded without
a link moves nothing, and MCP still lists an applied posting. Phase 3 closes both.

## Feature readiness

| Feature | Current state | Direction |
|---|---|---|
| Board/feed collection and JD hydration | Shipped; the feed prefilter drops a listing the feed labels as not sponsoring before it is stored | Core; the feed drops on scope only, and a sponsorship cut is the requirements stage's, from the posting's text |
| Closure detection | By absence from 3 successful lists on greenhouse, lever, ashby, pinpoint and workable; by a per-id 404/410 recheck on workday, smartrecruiters, oracle and jobvite; phenom, browser, icims and custom boards are never closed | Extend after the release |
| Board health, pass record, intake funnel | Shipped | Core; the funnel is the main view |
| One candidate profile, evaluate once, stored verdict, confirmation gate | Shipped | Core |
| Human rescue of a cut | Over MCP (`override_triage`) and `/api/v1` only; the web lists no cut posting and its one override is "Not interested" | In the web: every stored posting listed by state, the reason on a cut, a control that rescues it |
| Requirements stage (hard-requirements screen) | Shipped | Part of the product, not optional |
| Triage stage (keep/skip, `--jev`) | Runs only under `--jev`; without it, passing the requirements stage is the final keep. Evaluates postings from the last 7 days; an older stored posting is finalized `not_evaluated`, hidden in the web and still listed by MCP | Part of the product: runs on every pass; one age setting, so every stored posting is evaluated; a posting whose triage has not run is in progress, neither kept nor hidden |
| Posting states in web and MCP | Web: seven stages (`keep`, `skip`, `discarded`, `pending`, `not_evaluated`, `other`, `closed`), of which it lists `keep`. MCP: five statuses, a separate `closed` filter and `pipeline_status` | Four: in progress, kept, cut (with reason), closed; the same word stored, in MCP and on the label |
| Applications: posting links, status history, audited writes, CSV | Shipped; an application recorded without a posting links to nothing by itself | Core, kept minimal; an application links itself to a posting on an exact job-URL match |
| MCP read and write tools | Shipped as a separate server (writes need `ATS_API_KEY`) | Moves into the web app and becomes the downstream contract ([#256](https://github.com/drink970082/job-matchbook/issues/256)) |
| Runtime settings | Design decided ([note](superpowers/specs/2026-11-24-runtime-settings-design.md)); not built | DB only, set in the web only ([#251](https://github.com/drink970082/job-matchbook/issues/251)) |
| Daily Brief | Interactive workflow works | An example downstream workflow, not a feature |

## Delivery order

Ordered by what the next release needs. Sizes are estimates. `A01`-`A28` are the work items
of the codebase audit of 2026-11-30; [#304 Apply the codebase audit](https://github.com/drink970082/job-matchbook/issues/304) maps each to its GitHub issue, and each is
specified in [the audit's issue list](https://github.com/drink970082/job-matchbook/blob/docs/audit-session-b/docs/superpowers/audit/ISSUES.md)
on the branch `docs/audit-session-b`.

| Phase | Epic | Tickets, in order | Depends on | Size |
|---|---|---|---|---|
| 0. Clear the ground | [#304 Apply the codebase audit](https://github.com/drink970082/job-matchbook/issues/304) | A06 (a vocabulary check in CI); A07, A10, A11, then A08, A09 (status documents, ARCHITECTURE, PRINCIPLES, SPEC and the stage contracts repaired) | None | ~4 d |
| 1. Install | [#251 Runtime settings in the web](https://github.com/drink970082/job-matchbook/issues/251) | A12 (the settings design: no `off` for triage, no `none` for the requirements stage, one age setting) -> #252 -> #253, #254 with A13 (no `config.yaml` seed paths), #255 -> A14 (delete `onboard-me`) | None | ~6.5 d |
| 2. Downstream contract | [#256 MCP as the downstream contract](https://github.com/drink970082/job-matchbook/issues/256) | Hosted tunnel check -> #257. #258 follows phase 3's state model and returns four states with a reason, the remaining set by default, and no applied posting | #257: A07; #258: A17 | ~5.5 d |
| 3. One state model | [#304 Apply the codebase audit](https://github.com/drink970082/job-matchbook/issues/304) | A15 (rename `screen` to `requirements` and finish `jev` to `triage`) -> A16 (triage on every pass, one age setting, no evaluation window) -> A17 (one state, derived in one place, with the data migration) -> #258, A18 (the web lists every state, shows the reason on a cut and rescues it), A19 (the funnel), A20 (exact-URL application links). A21 (the feed stops dropping on the sponsorship label) at any point | A15: #257; A16: #253 and A12 | ~9.5 d |
| 4. First run for a new user | [#203 Cold-start onboarding](https://github.com/drink970082/job-matchbook/issues/203), [#236 Sources are easy to extend](https://github.com/drink970082/job-matchbook/issues/236) | #203 decision, then its build; #239; A22 (an unattended pass survives its inputs), A23 (the first pass runs at launch), A24 (a `Retry-After` longer than the cap stops the board for the pass) | #203 is undecided; A23: #255 | #203 unsized; the rest ~3 d |
| 5. Release | [#304 Apply the codebase audit](https://github.com/drink970082/job-matchbook/issues/304) | A25 (the Daily Brief as an example workflow, [#94](https://github.com/drink970082/job-matchbook/issues/94) re-scoped); A26 (README, SETUP, SECURITY and the worker README describe v2 as built); A27 (two checks the audit left open); tag | Phases 1-4 | ~2 d |

Phase 0 adds no behavior: it is the vocabulary check and the document repairs that every later
session reads or trips over. Known build work is roughly 30.5 working days. #203 is the one
unsized item.

**Research and discussion (no build until decided):**

| Issue | Question | State |
|---|---|---|
| [#203 Cold-start onboarding](https://github.com/drink970082/job-matchbook/issues/203) | Taxonomy from the first fetch; which cold-start option | Q1 and Q4 answered (2026-11-20 comment); gates phase 4 |
| [#180 Screen as JEV packs](https://github.com/drink970082/job-matchbook/issues/180) (under [#182 provider-neutral epic](https://github.com/drink970082/job-matchbook/issues/182)) | Can typed question packs match the screen's zero-false-disqualification bar? | Needs operator authorization for paid runs |
| [#222 One criteria model](https://github.com/drink970082/job-matchbook/issues/222) | Is an extension point for new criteria worth a registry? | Open |

## After the release

- Closure for the board types that nothing closes, and a per-id recheck that was
  inconclusive on 485 of the 500 postings it checked over ten passes (2026-11-30) (A28).
- The direction's extension candidates (X1-X7): employer-level sponsorship data, the
  application form's authorization questions, separate OPT and H-1B verdicts, LinkedIn
  exploration, single-posting import by URL, more community list feeds, a remaining-set
  export for non-MCP consumers. None is selected.

## Pick rule

Take the lowest phase with unblocked work. Within a phase, a ticket whose dependency is
unmet waits; take the next. An extension candidate needs the operator's selection before
any code; agent-invoked refresh stays an unselected idea. Writes need explicit
provenance, authorization and lifecycle contracts.
