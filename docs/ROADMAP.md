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

Steps 3 and 5 work today. Steps 1, 2 and 4 are the delivery order below.

## Feature readiness

| Feature | Current state | Direction |
|---|---|---|
| Board/feed collection and JD hydration | Shipped | Core |
| Closure detection | Shipped for greenhouse, lever, ashby, pinpoint and workable (absent from 3 successful lists); phenom, browser, icims and custom boards are never closed by absence | Extend after the release |
| Board health, pass record, intake funnel | Shipped | Core; the funnel is the main view |
| One candidate profile, evaluate once, stored verdict, human rescue, confirmation gate | Shipped | Core |
| Requirements stage (hard-requirements screen) | Shipped | Part of the product, not optional |
| Triage stage (keep/skip, `--jev`) | Shipped; evaluates postings from the last 7 days, older stored postings are hidden as `not_evaluated` | Part of the product; one age setting, so every stored posting is evaluated |
| Posting states in web and MCP | `keep`, `skip`, `discarded`, `pending`, `not_evaluated`, `other`, `closed` | Four: in progress, kept, cut (with reason), closed |
| Applications: posting links, status history, audited writes, CSV | Shipped | Core, kept minimal |
| MCP read and write tools | Shipped as a separate server (writes need `ATS_API_KEY`) | Moves into the web app and becomes the downstream contract ([#256](https://github.com/drink970082/job-matchbook/issues/256)) |
| Runtime settings | Design decided ([note](superpowers/specs/2026-11-24-runtime-settings-design.md)); not built | DB only, set in the web only ([#251](https://github.com/drink970082/job-matchbook/issues/251)) |
| Daily Brief | Interactive workflow works | An example downstream workflow, not a feature |

## Delivery order

Ordered by what the next release needs. Sizes are estimates.

| Phase | Epic | Tickets, in order | Depends on | Size |
|---|---|---|---|---|
| 1. Install | [#251 Runtime settings in the web](https://github.com/drink970082/job-matchbook/issues/251) | #252 -> #253, #254, #255 | None | ~4.5 d |
| 2. Downstream contract | [#256 MCP as the downstream contract](https://github.com/drink970082/job-matchbook/issues/256) | Hosted tunnel check -> #257; #258 | None | ~4.5 d |
| 3. One state model | No issue yet | One age setting; four posting states in web and MCP (the MCP half belongs with #258) | #258 for the MCP half | ~1-2 d |
| 4. First run for a new user | [#203 Cold-start onboarding](https://github.com/drink970082/job-matchbook/issues/203), [#236 Sources are easy to extend](https://github.com/drink970082/job-matchbook/issues/236) | #203 decision, then its build; #239 | #203 is undecided | #203 unsized; #239 ~1 d |
| 5. Release | No issue yet | Daily Brief as an example MCP prompt or skill ([#94](https://github.com/drink970082/job-matchbook/issues/94), re-scoped); README, ARCHITECTURE and PRINCIPLES 4 aligned with the direction; tag | Phases 1-4 | ~1-2 d |

Known build work is roughly 12 working days. #203 is the one unsized item.

**Research and discussion (no build until decided):**

| Issue | Question | State |
|---|---|---|
| [#203 Cold-start onboarding](https://github.com/drink970082/job-matchbook/issues/203) | Taxonomy from the first fetch; which cold-start option | Q1 and Q4 answered (2026-11-20 comment); gates phase 4 |
| [#180 Screen as JEV packs](https://github.com/drink970082/job-matchbook/issues/180) (under [#182 provider-neutral epic](https://github.com/drink970082/job-matchbook/issues/182)) | Can typed question packs match the screen's zero-false-disqualification bar? | Needs operator authorization for paid runs |
| [#222 One criteria model](https://github.com/drink970082/job-matchbook/issues/222) | Is an extension point for new criteria worth a registry? | Open |

## After the release

- Closure for the board types absence does not cover.
- The direction's extension candidates (X1-X7): employer-level sponsorship data, the
  application form's authorization questions, separate OPT and H-1B verdicts, LinkedIn
  exploration, single-posting import by URL, more community list feeds, a remaining-set
  export for non-MCP consumers. None is selected.

## Pick rule

Take the lowest phase with unblocked work. Within a phase, a ticket whose dependency is
unmet waits; take the next. An extension candidate needs the operator's selection before
any code; agent-invoked refresh stays an unselected idea. Writes need explicit
provenance, authorization and lifecycle contracts.
