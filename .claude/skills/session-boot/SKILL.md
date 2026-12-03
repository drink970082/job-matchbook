---
name: session-boot
description: >-
  Load this repo's working protocol and current state before starting substantive
  work in it — a feature, a bug fix, a refactor, a design fork, or anything that will
  end in a commit. Walks the read order (the direction's "Not doing" list → the glossary →
  PROGRESS "In flight" → task classification → the SPEC sections the change touches →
  PRINCIPLES on a fork) so a session pulls in
  what the task needs instead of the whole doc set. Do NOT use for answering a
  question about the repo, reading one file, or a self-contained edit the user fully
  specified.
---

# Boot a working session

`SPEC.md` (~50k tok) is too big to read whole, every session; `PROGRESS.md` (~2k tok) is
small enough to read whole. Read in this order and stop at the point the task doesn't go
past.

`PROGRESS.md` is the live delta only. Its catalogue lives in two files you load on
demand, never by default: `docs/BACKLOG.md` (open work that is neither in flight nor
queued) and `docs/REJECTED.md` (proposals already evaluated and turned down — read your
block's entry before proposing a redesign of that block).

## 1. The test and the words — the direction, `GLOSSARY.md`

Read the "Not doing" list of
[the direction](../../../docs/superpowers/specs/2026-11-20-elimination-filter-positioning.md)
(N1–N13, X1–X7). Each line is a test: code, UI, MCP surface or text that does the thing is
out of date, whatever SPEC says. Then read [`docs/GLOSSARY.md`](../../../docs/GLOSSARY.md)
before you name anything: one word per concept, and its "Not yet renamed" table lists the
code words on their way out.

## 2. Claim first — `PROGRESS.md` "In flight"

Read that section (`## In flight`) before touching code. Every other
session's claimed branches are there. Rules in
[`docs/DEVELOPMENT.md`](../../../docs/DEVELOPMENT.md) §7 "Claiming work":

- One branch per unit of work; **the In-flight entry is the claim**, not the branch.
- An entry marked *landed, unmerged* is someone else's finished work awaiting a gate.
  Add to it only if your change is the same unit of work.
- Write your own entry when you start; remove it when the work lands.

Read the selected GitHub issue and linked batch plan as well as the branch claims.
Issues own scope/dependencies/status; ROADMAP owns order. Do not start a conditional
issue or invent an unassigned implementation task from the roadmap. See DEVELOPMENT's
"Handoff and review".

## 3. Classify the task — `DEVELOPMENT.md` §2

Classification decides which gates apply. Design-shaped work also gets §3's design
gate, which means the fork goes to the user before you build.

## 4. Read only the SPEC sections the change touches

For product/architecture work, also read `docs/ARCHITECTURE.md` and `docs/ROADMAP.md`.
The product owns elimination: the requirements stage and the triage stage. The AI client
analyzes the remaining set over MCP. Read `docs/STAGES.md` for the stage contracts and
`docs/EVALUATION.md` for the checks relevant to model work; deferred corpus experiments do not block unrelated source/MCP/UI changes.

`SPEC.md` is a capability map with numbered sections — grep for the component
(`§6` architecture and topology, `§7.1` worker modules, `§9` behaviors &
invariants, `§12` setup and deployment)
rather than reading front to back. A change to a §9 behavior/invariant must update that clause
*and* its invariant→test traceability row in the same commit.

## 5. On a design fork only — `PRINCIPLES.md`

Consult it when the work reaches a genuine fork, not preemptively. The four-way
uncertainty policy (keep · fail loud · circuit break · retry) is the part most often
needed and most often misread: "err toward keep" is one row of four, and applying it
to a systemic condition is the error this repo has repeated most.

## 6. Before you finish — `DEVELOPMENT.md` §5 and §6

§5 is the verify gate: run the commands the change touches and paste the output.
§6 is docs + finish. Both are cheap to read at the end; don't front-load them.

## What this skill is not

It does not replace reading the file you are about to edit. It replaces reading
50k tokens of documentation to change one function.
