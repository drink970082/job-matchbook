# Product direction: an elimination filter, not a recommender

**Status:** approved product direction (operator, 2026-11-20; revised 2026-11-30).
Implementation slices need their own scoped designs. This document governs future work.

## Decision

Job Matchbook cuts a job seeker's own sources down to **the open postings they can get
and have not ruled out**, and shows every cut.

- It collects postings from the sources the user chose: company-owned boards, and feeds
  resolved back to those boards.
- It cuts stored postings on two grounds, and only these two:
  - **Requirements:** facts the candidate cannot change. Location, work authorization
    and sponsorship, degree, clearance, required years of experience.
  - **Preferences:** a keep/skip judgment against the preferences stated in the
    candidate profile.
- Every cut has a stated reason, is visible, and can be rescued by the human.
- It never scores or ranks. A model stage outputs a verdict (keep or skip, pass or fail)
  plus its reasons, and nothing else. What remains is ordered by stored facts, newest
  first.
- It records what the user applied to, so applied postings leave the set and the history
  is readable downstream.

The promise is **recall with checkable cuts**, not precision at the top of a list. Match
scores are not a product goal. In this repo, fit scores were measured as rubric-band
noise, and ranking within `keep` tied publication-time order (SCORING.md, SPEC section
7.1).

**Audience:** one person running their own instance. They can run `docker compose up`
and finish setup in the web UI; they need no local checkout and edit no files. The need
the product is built around is the new graduate's and the international student's: high
application volume, where hard requirements decide whether an application can succeed
at all.

## Scope is not a cut

Three settings decide what is collected at all: the sources (watchlist and feeds), the
title include and exclude lists, and the maximum posting age. A posting outside scope is
never stored. Scope drops are counted per pass and shown as counts. They carry no
per-posting reason and cannot be rescued; a scope change applies to later passes.

Everything below about cuts, reasons and rescue applies to **stored** postings.

## What the system owns, and what it hands off

| Layer | Owner | Output |
|---|---|---|
| Collection | Job Matchbook | Postings in scope from company boards and recipes, plus feeds resolved back to boards; full JD; source state (open / closed) |
| Elimination | Job Matchbook | Per stored posting: kept or cut, with the requirement or preference that cut it (requirements stage, triage stage, human override) |
| Tracking | Job Matchbook | What was applied to, and its status history, linked to the posting when one exists |
| Analysis, prioritization, writing | Downstream: the user's AI client (Claude, ChatGPT) over MCP, or the human | Whatever the user wants from the remaining set |
| Applying | The human | Job Matchbook never submits an application (PRINCIPLES 1) |

The AI client is the main interface for analysis, and MCP is the downstream contract.
Without an AI client the product is a filtered job board with an application log. That
is usable, and it is not the pitch: the product does not compete with aggregators on
breadth or with job-search copilots on features.

The AI client does not own elimination. The requirements stage and the triage stage are
the product's own judgment, stored with their reasons, and they are not optional
add-ons.

The **Daily Brief** is an example of a downstream workflow, shipped as an MCP prompt or
a skill. It is not a product feature: the worker has no brief stage, the product keeps
no delivery state for it, and its acceptance is not a product gate.

## Posting states and the remaining set

A stored posting is shown in exactly one of four states:

- **in progress:** evaluation has not finished. Transient.
- **kept.**
- **cut:** with its reason. Which stage cut it (requirements or triage) is part of the
  reason, not a separate state.
- **closed:** the source no longer lists it.

A posting the user applied to leaves these lists and lives under Applications.

The **remaining set** is the kept postings: source not closed, no application, and
effective status `keep` (the triage verdict, or a human rescue).

Every stored posting is evaluated. Maximum posting age is one setting: a posting too
old to be evaluated is out of scope and is not stored. When triage fails for good on a
posting, the posting is kept (Principle 3).

The backlog stored before triage was first enabled on an instance is outside these
states and is not shown.

## The three promises, and where each stands

| Promise | Meaning | Gap today |
|---|---|---|
| Nothing missed, within scope | Every in-scope posting from the user's sources and feeds is collected, and a failing source is shown as failing. This is not a claim of market coverage. | Adding recipe boards needs a local checkout (#236); cold-start scope for a new user is undecided (#203) |
| Nothing wrongly cut | Every cut on a stored posting has a stated reason, is visible, and can be rescued | Triage is measured on one profile (0 of 7 real applications skipped); when the profile's maximum age exceeds the evaluation window, the postings in between are stored, finalized as `not_evaluated` and hidden; a pass run without triage writes `keep`; web and MCP expose `skip` and `discarded` as separate states |
| Nothing stale | Everything shown was on the company's board at the last successful check. This is not a claim that the employer is still hiring. | Absence closes postings only on greenhouse, lever, ashby, pinpoint and workable boards |

The **intake funnel** is the product's main view: listed -> out of scope -> cut by
reason -> kept.

## Work authorization

Evaluation priority follows the audience: authorization and sponsorship cuts first.

The cut rests on the posting's own text. A posting that says nothing about sponsorship
is kept. Most postings say nothing, so this cut is small by design: it removes the
certain cases and never guesses. The product does not read employer-level data (LCA
history, E-Verify enrollment) or the application form's questions, and it does not
distinguish OPT from H-1B.

## Principles

- **1 (human owns the trigger):** Job Matchbook never applies. A downstream tool may, on
  the human's instruction.
- **2 (deterministic for facts):** a requirement cut rests on extracted facts decided by
  code, wherever a rule can be written.
- **3 (err toward keep):** the product's core risk is a wrong cut, because a lost job is
  invisible. Cuts must be visible and rescuable. Missing facts keep a posting.
- **4 (cheap assistance):** triage runs on the cheapest adequate backend, on every
  stored posting. A posting is never hidden because a model call did not happen.
- **5 (fail loud):** a broken source or an aged-out posting is counted on screen.

## Why this position

- Collection from company boards, cuts with quoted reasons, sponsorship labels, MCP
  access and application tracking each exist elsewhere, several at larger scale or for
  free. None of them is a differentiator alone.
- What is not offered together elsewhere: cuts measured against false removal and
  biased toward keep; no score; and the user's own sources, profile and application
  history in one private store that their own AI client can query.
- Every comparable tool with users sells a match score (surveyed 2026-11). Cut-only is
  a position nobody else holds, and it must be explained as eligibility with reasons or
  it reads as a missing feature.

## Rejected alternatives

- **Recommender (ranked "best matches").** Rejected: measured noise and ties with
  chronology, and it promises something nobody delivers reliably.
- **Mass-apply tool (auto-submit).** Rejected: it breaks PRINCIPLES 1, the space is
  served by Jobright-style agents, and volume without eligibility filtering is the
  problem this product solves.
- **Broad-market aggregator.** Rejected: free hosted aggregators index tens of
  thousands of company boards. A self-hosted watchlist cannot match that and does not
  try.
- **AI client owns elimination.** Rejected: a cut must be stored, stated and rescuable,
  which a chat verdict is not. The AI client analyzes the remaining set.

## Not doing

Each line is a test. Code, UI, MCP surface or documentation that does the thing
described is out of date with this direction.

**Never:**

- **N1.** The worker, web and MCP do not compute, store for display, or return a
  numeric fit or match score, a suitability tier, or a model-produced ordering of
  postings.
- **N2.** A model stage's stored output is a verdict and its reasons. No field of it is
  used to order postings.
- **N3.** Web and MCP sort and filter the remaining set only by stored facts (dates,
  company, location, a stated requirement). `preselection/` is offline evaluation
  tooling; no runtime path depends on a ranking it produces.
- **N4.** Job Matchbook does not submit applications or fill application forms.
- **N5.** The worker does not send job recommendations or job notifications.
- **N6.** No source is fetched through a login, CAPTCHA solving, proxies or IP
  rotation, or rate-limit evasion (PRINCIPLES 8).
- **N7.** No document claims market-wide coverage. "Every job" appears only with the
  qualifier "from your sources".
- **N8.** No document describes the requirements stage or the triage stage as optional
  assistance, or the AI client as the owner of elimination.
- **N9.** The Daily Brief has no worker stage, no delivery ledger, no roadmap phase and
  no product-owned acceptance. No document presents it as the product's purpose.
- **N10.** Tracking does not generate résumés or cover letters, send reminders, or
  provide a kanban board.
- **N11.** A scope drop (title, age, source) is not presented as a cut, and a cut on a
  stored posting is never made without a stored reason.
- **N12.** Web and MCP show a stored posting as in progress, kept, cut or closed. No
  other posting state is user-facing; the cutting stage is a reason, not a state.
- **N13.** No posting is stored and then left unevaluated. There is one age setting,
  not a scope age and a separate evaluation window.

**Not selected (an extension candidate; no code on `main` until the operator selects
it):**

- **X1.** Employer-level sponsorship data: E-Verify enrollment, LCA history.
- **X2.** Reading the application form's authorization questions.
- **X3.** Separate OPT and H-1B authorization verdicts.
- **X4.** LinkedIn as a source. Exploration only: a public surface that needs no login,
  inside N6.
- **X5.** Importing a single posting by URL.
- **X6.** More community list feeds (for example, the Jobright GitHub lists).
- **X7.** A remaining-set export for non-MCP consumers.

## Consequences

- #135 (JEV ranking -> MCP) is closed.
- New work this direction adds: one age setting, so every stored posting is evaluated;
  `skip` and `discarded` shown as one cut state; the Daily Brief re-scoped to an example
  workflow (#94), with no delivery ledger (#95).
- Priority goes to the three promises, in [ROADMAP](../../ROADMAP.md)'s order: the next
  release closes the gaps in the first two (the state model, then breadth within scope:
  #236, #203); closure on the board types absence does not cover comes after it.
