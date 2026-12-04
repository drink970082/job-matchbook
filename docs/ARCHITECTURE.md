# Architecture: who owns what

**Status:** the ownership boundary. [SPEC](SPEC.md) describes shipped behavior in
detail; [ROADMAP](ROADMAP.md) holds the order of unfinished work. The
[product direction](superpowers/specs/2026-11-20-elimination-filter-positioning.md) makes Job Matchbook an
elimination filter: it owns collection, elimination and tracking; the user's AI client
consumes the remaining set over MCP.

## Responsibilities

| Concern | Job Matchbook | AI client (downstream) |
|---|---|---|
| Discovery | Scheduled board/feed collection, official URLs, full JD storage | None. Whatever the user's client does outside the product is not product behavior |
| Evidence | Posting identity, source text, timestamps, availability and data quality | Read evidence; verify official pages before recommending |
| Elimination | The requirements stage and the triage stage; every cut has a stored reason and can be rescued by the human | None. It analyzes and prioritizes the remaining set |
| Personal context | One candidate profile (`candidate_profile`) in the DB: search scope, hard requirements, background, preferences | Nothing the product stores. What the user gives their own client is theirs |
| Delivery | None from the worker; service health stays local | Any workflow the user builds. The [Daily Brief](examples/daily-brief.md) is an example, not a feature |
| Tracking | Applications, status history, watchlist, backups | Consult application history |

```mermaid
flowchart LR
    Sources[Official boards and discovery feeds] --> Fetch[Fetch and hydrate]
    Fetch --> DB[(SQLite evidence and application records)]
    DB --> Req[Requirements stage]
    Req --> Tri[Triage stage]
    Tri --> DB
    DB --> UI[Local web tracker]
    DB --> MCP[Web MCP server]
    MCP --> Chat[AI client: analysis of the remaining set]
    API[Loopback /api/v1 write API] --> DB
    Chat --> Human[Human reviews and applies]
    Human --> UI
```

## Current implementation

- Next.js/Prisma web app and Python worker share SQLite with WAL; both run as compose
  services, or the worker natively. Prisma owns DDL (the compose `schema` service pushes it).
- A worker pass collects (boards, feed, closure checks), then runs the requirements stage
  and the triage stage.
- `requirements_verdicts` and `triage_verdicts` hold each stage's result; the posting
  stores the verdict once, and its state is derived from the verdict, the override, the
  source state and the application link (`apps/web/src/lib/posting-state.mjs`). Missing
  facts and provider errors are not evidence of eligibility.
- The web app serves MCP over streamable HTTP on its own loopback port (3001): bounded
  read tools and full text in chunks for any key, plus write tools for a read-write key.
  Every tool calls the server action the UI uses, so each rule has one implementation.
  `list_jobs` pages one posting state, the remaining set by default, each posting with
  its reason.
- The web exposes a key-scoped loopback write API at `/api/v1` (bearer keys
  `ATS_API_KEY_READ_WRITE` / `ATS_API_KEY_READ`; no key configured = `503`) over the
  same server actions the UI uses; rows it writes carry `actor`, shown as "via MCP" in
  the web. Scripts call it (the onboard-board skill's add script). The web dashboard is read-only except Applications,
  Settings (#158), the Discovered Jobs overrides "Not interested" (#207) and Rescue
  (#319), and Sources add/remove (#208); the rest of epic #152 is #157.

## Boundaries

**Evidence vs. judgment.** Raw JD and official identity are kept independently of model
assessments. A cut posting is never deleted: it stays stored with its reason, is
listable, and can be rescued. Fetch-time candidate/title filters run before any model
sees a posting, so changing the requirements stage does not restore jobs excluded during intake.

**The stages are the product's judgment.** Neither is optional: both run on every
confirmed pass and evaluate every stored posting, whatever its age (`max_age_days` at
fetch is the one age setting). A posting stays in progress until triage judges it; triage
that cannot run on a pass leaves it waiting, counted, and one triage fails for good on is
kept with that reason (SPEC section 9 "Triage outcomes"). A posting closed at its source
is not evaluated while it stays closed. A stage's stored output is
a verdict and its reasons, never a score or an order. Changing a model, effort or pack
needs a scoped evaluation ([EVALUATION](EVALUATION.md)). Subscription or metered
inference consumes allowance; no zero-cost guarantee is made.

**Freshness.** Conflict handling does not generally update stored JDs. Closure is
detected by absence on five board types and by a per-id recheck on four; phenom, icims,
custom and browser boards are never closed. A kept posting on those is not proof the
requisition is open.

**Personal context.** Preferences live in the candidate profile, versioned in the DB. No
private résumé or settings belong in public documentation.

**Delivery and durable state.** The product keeps no delivery state for any downstream
workflow. A chat does not wake on database changes; a scheduled client task reads
whatever the last pass stored. Application history is the source of truth even when
postings lack application links.

## Extension seams

Use the existing fetch adapters/recipes, repository queries and dependency-injected
worker modules. Prefer literal search and SQL filters before a vector database. Write
paths record `actor` (`web` / `mcp`) for provenance. Operational health alerts stay
distinct from job recommendations.
