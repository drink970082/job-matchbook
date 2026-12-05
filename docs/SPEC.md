# Job Matchbook — System Specification

> **What the code does today.** This document describes
> the system *as it actually exists* and is written to be verified against the
> code. When code and this spec disagree, that is a bug in one of them — fix it,
> don't let them drift. New work should update this file in the same change.
>
> Companion documents: [`ARCHITECTURE.md`](./ARCHITECTURE.md) (ownership/boundaries),
> [`ROADMAP.md`](./ROADMAP.md) (product order), [`PROGRESS.md`](./PROGRESS.md)
> (branch claims and current gaps), [`BACKLOG.md`](./BACKLOG.md) (residual triage),
> [`EVALUATION.md`](./EVALUATION.md) (checks and corpus readiness),
> [`REJECTED.md`](./REJECTED.md) (turned-down proposals),
> [`../CHANGELOG.md`](../CHANGELOG.md) (release history),
> [`../CONTRIBUTING.md`](../CONTRIBUTING.md) (conventions).

- **Project:** Job Matchbook (`job-matchbook`) — a self-hosted, semi-automated
  job-application system
- **Repo:** https://github.com/drink970082/job-matchbook
- **Version:** 2.0.0 · **License:** MIT

---

## Product direction and implementation boundary

[The approved direction](specs/2026-11-20-elimination-filter-positioning.md)
makes Job Matchbook an **elimination filter, not a recommender**: it cuts the user's own
sources down to the open postings they can get and have not ruled out, shows every cut, and
never scores or ranks. The direction's "Not doing" list is a test, and it outranks this
document.

This specification describes the code as it is. Where the code is behind the direction,
[ROADMAP](ROADMAP.md) "Feature readiness" names the gap and orders the work; a gap is not
intended behavior because it is specified here. [ARCHITECTURE](ARCHITECTURE.md) states who
owns what. [GLOSSARY](GLOSSARY.md) defines the words.

## Table of contents

0. [How to read this spec: contract vs. snapshot](#how-to-read-this-spec-contract-vs-snapshot)
1. [Overview](#1-overview)
2. [Problem and motivation](#2-problem-and-motivation)
3. [Users and principles](#3-users-and-principles)
4. [Goals and non-goals](#4-goals-and-non-goals)
5. [System overview](#5-system-overview)
6. [Architecture](#6-architecture)
7. [Component specifications](#7-component-specifications)
8. [Data model](#8-data-model)
9. [Behaviors and invariants](#9-behaviors-and-invariants)
10. [Design decisions and rationale](#10-design-decisions-and-rationale)
11. [Non-functional requirements](#11-non-functional-requirements)
12. [Setup and deployment](#12-setup-and-deployment)
13. [Testing and quality](#13-testing-and-quality)
14. [References](#14-references)

---

## How to read this spec: contract vs. snapshot

Not every statement here is authoritative in the same way. Clauses fall into two classes that resolve
disagreements with the code differently:

- **Contract — spec wins.** Normative clauses the code must satisfy: **Goals and
  non-goals (§4)** and **Behaviors and invariants (§9)**. If the code and a contract
  clause disagree, the *code* is the bug — fix the code (and its guarding test). Each
  contract clause should be covered by a test; §9 carries the invariant → test
  traceability (and flags the ones that currently aren't).
- **Snapshot — code wins.** Descriptive clauses recording how the system is
  *currently* built: **System overview (§5)**, **Architecture (§6)**, **Component
  specifications (§7)**, **Data model (§8)**, and **Setup and deployment (§12)** —
  including details like a route's path or a module's name. If the code and a
  snapshot clause disagree, the *spec* is stale — update the spec to match reality.

The product-context preamble (§1–§3) and the supporting material (§10–§11, §13–§14)
are explanatory. Each section is tagged with its class under its heading.

---

## 1. Overview

Job Matchbook collects official job evidence and tracks applications in a shared
SQLite database. Its Next.js web UI and Python worker provide complementary access to
that data. The web app holds tracking, setup and the kept postings, serves a key-scoped
loopback write API (`/api/v1`), and serves MCP over streamable HTTP on its own loopback
port for an AI assistant's research.

A worker pass fetches postings and checks them against the candidate's hard
requirements (`--fetch-only` stops before the requirements stage), then runs the triage
keep/skip stage over checked survivors; a survivor is in progress until triage judges it. Until the candidate profile is
confirmed (`confirmed_at`, set once in the web checklist after the intake summary), a
pass also stops before the requirements stage: no model stage is built or called and the postings
stay `in_progress`. The pass record shows requirements (and triage) `skipped: profile not
confirmed`, plus a dry run of the free deterministic gate over the pending in-window
postings (`preview_gate`: `would_discard` by reason; the dry run writes nothing). The
requirements gate at fetch time does write: a posting fetched before confirmation that
fails a hard requirement already set is stored as a cut (§9 "Stage gating"). A
`--fetch-only` pass records no preview. The first confirmed pass evaluates the pending postings.
There is no fit scorer and no notification stage.

---

## 2. Problem and motivation

Job hunting generates a lot of state per application — company, role, date applied,
current status, interview rounds, where it stalled, category (a user-defined label
set — engineering, finance, product, … — see §8). A spreadsheet handles the first two
columns but falls over once you
want to ask "what's my offer rate by category?" or "where do most of my
applications die?"

Two pains, addressed by the two services:

1. **Tracking** is tedious and hard to analyze in a spreadsheet → the web app is
   "the spreadsheet plus the answers" (KPIs, heatmap, Sankey).
2. **Discovery** is repetitive: scanning boards and retrieving JD evidence → the
   worker collects it and removes what the candidate is ineligible for, with a stated
   reason; the human, or an AI client over MCP, analyzes the rest and applies by hand.

---

## 3. Users and principles

- **Single, self-hosting user.** No multi-tenant accounts, no auth layer — you run
  it on your own machine against your own data.
- **Human always in the loop.** The pipeline invests *nothing* in auto-apply. It
  prepares (fetch, requirements); you review and submit by hand, then
  one-click "Mark Applied" records it.
- **Privacy first.** Resume, secrets, target-company list, and the database are all
  gitignored; the repo ships only `*.example` templates so a clean clone runs
  without exposing personal data.
- **Cheap judgment on every stored posting; eliminate, don't recommend.** Both stages run
  on every confirmed pass, each on the cheapest adequate provider, and judge every stored
  posting whatever its age. See PRINCIPLES 4.

---

## 4. Goals and non-goals

*Class: **Contract** — code must satisfy these; disagreements are code bugs.*

**Goals**

- Track applications end-to-end with status history and visual analytics.
- Discover jobs from company ATS boards on a schedule; support explicitly selected
  the requirements stage without requiring it for discovery or MCP access.
- Keep the two services safely co-writing one SQLite database.
- Stay runnable on a single host: `docker compose up` brings up the web, the worker
  and autoheal (§12); a native worker is the advanced path.

**Non-goals**

- **No auto-apply / auto-submit.** A human always performs the application.
- **No multi-tenant SaaS, no user accounts, no public hosting.** Single-user, self-hosted.
- **No source is fetched through a login, CAPTCHA solving, proxies or IP rotation, or
  rate-limit evasion.** No aggregator product UI is scraped. LinkedIn is an unselected
  exploration candidate (direction X4), not built.
- **The worker sends no recommendation and no notification.**
- **No posting gets a score, a suitability tier or a model-produced order.** A stage
  stores a verdict and its reasons; the kept postings are listed by stored facts
  (direction N1-N3).
- **Tracking generates no résumé or cover letter, sends no reminder and has no kanban
  board** (direction N10).
- **No GPU required, and no provider for the tracker or a `--fetch-only` pass.** Both
  stages run on every confirmed pass and need a configured provider; the adapters and
  defaults are in [STAGES](STAGES.md) section 3.4.
- **The worker issues no schema DDL** — Prisma owns the schema.

---

## 5. System overview

*Class: **Snapshot** — current build; if code disagrees, update this spec.*

The two-phase workflow:

```
Phase 1 — Discovery & requirements (apps/worker, scheduled)
  watchlist (DB) ─► fetch (9 watchlist platform adapters + custom/browser recipes) ────┐
  feed (Simplify) ─► prefilter ─► resolve URL→board ─► fetch/fetch_one (reuse) ────────┤
                    (per-listing detail sources: Oracle/Jobvite)                       │
                    (unresolvable URL → feed_unresolved backlog)                       │
            (both paths upsert job_postings, deduped on source+id) ◄──┘
            ─► requirements (hard requirements; result in requirements_verdicts)
                     [location: deterministic code gate off the board field, not the LLM]

            ─► triage (keep/skip; result in triage_verdicts)

Phase 2 — Tracking (apps/web, browser)
  Discovered Jobs tab (/jobs) ─► review the kept postings
            ─► you apply by hand ─► one-click "Mark Applied"
            ─► becomes a tracked application ─► flows into KPIs + charts
```

Two ingestion paths feed the same `job_postings` table: the **watchlist** (companies
you curate, fetched in full) and an optional **discovery feed** (a broad listing
stream resolved back to boards, JD fetched with the same adapters). Both dedup on
`(source, external_id)` of the underlying board, so the feed is a *transport*, never
a `source`.

The watchlist path additionally runs deterministic, no-LLM filtering **at fetch**,
before either ingestion path ever reaches a provider backend: `fetch.prefilter_postings` (the
candidate profile's `title_include` keep-list + `title_exclude` drop + `max_age_days` freshness drop)
narrows what each company fetch returns, and the same intern/location gate the
requirements stage uses (`requirements.deterministic_requirements`) runs immediately after — a gate
miss is stored with a completed requirements result (`requirements_verdicts`, backend
`deterministic`, the same shape as a rule cut at the requirements stage) and the final verdict
`cut`, skipping the provider call entirely. The feed runs the same
`prefilter_postings` over its listings' own metadata before resolving them (§9 "Feed
ingestion"), and the same gate (`pipeline._gate_discard`) before its upsert, so a
watchlist miss and a feed miss of the same posting are stored identically.

Each stored posting is in one state (`in_progress`, `kept`, `cut`, `closed`) or, once
applied to, in none, derived from its stored facts (§[9](#9-behaviors-and-invariants)). "Mark Applied" is the seam between the two
phases: it promotes a `job_postings` row into an `applications` row.

---

## 6. Architecture

*Class: **Snapshot** — current build; if code disagrees, update this spec.*

```
            ATS boards          provider backend        OpenRouter
      11 platforms + custom/   (Ollama, Codex/Claude    (triage,
        browser recipes        CLI, or an API)          openrouter-native)
                  │                    │                     │
   ┌──────────────┴────────────────────▼─────────────────────▼─────────┐
   │  apps/worker  (Python 3.11, APScheduler)                          │
   │     fetch ──► requirements ──► triage                             │
   └───────────────┬───────────────────────────────────────────────────┘
                   │ writes job_postings rows
                   ▼
            ┌─────────────────┐
            │   db/           │   shared SQLite (WAL)
            │ applications.db │
            └─────┬───────────┘
                  │ reads postings / writes applications
                  ▼
   ┌───────────────────────────────────────────────────────────────────┐
   │  apps/web  (Next.js 14, Server Actions + /api/v1 write API)       │
   │   Discovered Jobs tab  ──"Mark Applied"──►  Applications + charts  │
   └───────────────────────────────────────────────────────────────────┘
                  ▲
                  │  you (browser): triage, apply by hand, track
```

**Process / deployment topology**

| Piece | Runs in | Talks to |
|-------|---------|----------|
| Next.js web app | `web` service (`ats-web` container) | shared SQLite (read postings, write applications); serves `/api/v1` on the same loopback port, enabled by `ATS_API_KEY_READ_WRITE` / `ATS_API_KEY_READ` in the root `.env` (§7.2); serves MCP at `/mcp` on its own loopback port 3001, with the same keys (§7.2 `lib/mcp/`) |
| fetch / requirements / triage | `worker` service (`ats-worker` container, compose profile `worker`), or **host** — `python3 -m ats_worker.run` (advanced; the only path for `codex`/`claude-code`) | board APIs (also for the web MCP's `add_source` board check), the provider backend (host Ollama or an API provider; a CLI provider natively), OpenRouter with `--triage-backend openrouter-native` |
| schema | `schema` service (profile `worker`): `prisma db push --skip-generate` from the web image, then exits | shared SQLite |
| Ollama | **host** (GPU) — not containerized | — |
| SQLite db | `./db` directory, bind-mounted into the `web`, `schema` and `worker` containers | — |

**Operator runtime:** the native worker service uses explicit
Codex `gpt-5.6-luna`, medium effort, no requirements call cap and one requirements stage worker,
plus `--triage-backend openrouter-native --triage-limit 300 --triage-spend-cap-usd 0.10`. Quota refresh is disabled in this mode.
It runs from a separate persistent deployment checkout with the existing private
configuration and shared database, and a dedicated tunnel serves the web's MCP port to
the AI assistant. The `ats-web` container (compose project `ats`) is built from that same
checkout; a local, git-excluded `docker-compose.override.yml` there mounts the original
checkout's `db/` directory by absolute path, and its `.env` carries
`ATS_API_KEY_READ_WRITE`. Legacy rows keep unknown source state/revision until evidence
is observed; no source refresh or model pass is triggered by deployment. These deployment
choices do not change CLI defaults.

**The worker service** (`apps/worker/Dockerfile`, build context `apps/` so the web-owned
`recipe.schema.json` resolves) runs the daemon on `DB_PATH=/data/applications.db`,
as the host UID/GID. It starts only under the compose profile `worker`, which the root
`.env.example` sets (`COMPOSE_PROFILES=worker`): a root `.env` without it (a native-worker
host) starts web and autoheal only, so `docker compose up` never adds a second worker
beside a native one. It and `web` wait for the `schema` service to exit 0 (web's
dependency is `required: false`, so without the profile web starts alone). It stops on
`SIGINT` (`stop_signal`): the worker is PID 1 with no SIGTERM handler, and
`KeyboardInterrupt` lets a main-thread pass record itself failed; a pass in a scheduler
thread is killed at the stop timeout and recorded abandoned by the next pass. In the container the
providers are `api`, `ollama` on the host (`host.docker.internal`, mapped to the host
gateway; under Docker Engine on Linux, Ollama must listen on the `docker0` address, not
loopback) and
`openrouter-native`. `codex` and
`claude-code` authenticate from a CLI login on the host and are not in the image: native
deploy only: Settings does not offer them for a container worker (the last pass recorded
`container`, or before any pass the web's `COMPOSE_PROFILES` names `worker`); a saved one
stays listed, marked. The image target
`worker-browser` (`WORKER_TARGET`) adds Playwright and Chromium for browser-source boards.
The pass lock is `<db>.pass.lock` beside the database, so it holds across containers and a
native `--once`.

Both writers rely on SQLite's `busy_timeout` to survive brief co-writes: the worker
sets it explicitly (`db.py:connect`, 5000 ms); the web Prisma client (`lib/db.ts`,
§7.2) sets none explicitly but Prisma 6's SQLite connector already defaults to the
same 5000 ms, verified by `db-pragma.int.test.ts` — no `connection_limit` tuning or
pragma call was required on the web side.

The `web` container runs as the host user (UID/GID build args, from `HOST_UID`/`HOST_GID`) so bind-mount writes
work without `chmod 777`. The database is mounted as a **directory** (not a single
file) so SQLite's WAL `-wal`/`-shm` sidecars are visible to both processes — a
single-file mount silently breaks cross-container WAL. Ollama runs on the host
because GPU pass-through into a container under WSL2 is fiddly; a native worker reaches it
via `localhost:11434`, the worker container via `host.docker.internal:11434`.

**Resilience: stale bind mount → autoheal.** On WSL2, Docker bind mounts ride the
WSL2 VM's filesystem share; when the VM suspends/resumes, a *long-running*
container can end up with a stale view of `./db` while the host and freshly-started
containers see it fine. Prisma then fails with `SQLITE_CANTOPEN` (Error code 14) —
the browser shows only a Next.js error digest; the real stack trace is in
`docker logs ats-web` — even though permissions, ownership, disk, and the mount
config are all correct.

**The operator's cure is `docker compose up -d --force-recreate web`.** `docker restart
ats-web` often suffices and is cheaper, but it re-uses the bind source pinned at create
time (below), so it cannot fix the case where the host inode was replaced — prefer
`--force-recreate` when the restart does not take. Note what does *not* work at all:
`make up` will **not** recreate a running container whose config hash is unchanged, so
"just run `make up`" is a no-op here.
**The same applies to the sidecar** — if `ats-autoheal` is the thing that is broken,
`docker compose up -d --force-recreate autoheal` is its cure, for the same reason. Its
restart policy restarts it, which buys visibility rather than repair.

To make it self-healing, `web` exposes `GET /api/health`, which actually opens the DB
and **reads an application table** (`SELECT 1 FROM job_postings LIMIT 1` → `200`, else
`503`), wired to a Docker `healthcheck`; the `autoheal`
sidecar (watches the `autoheal=true` label via the mounted Docker socket) restarts
any container Docker marks **unhealthy**. **No compose mechanism acts on `unhealthy`** —
`restart:` fires on container *exit* only, and `depends_on: service_healthy` is a startup
gate that would be actively harmful here (it would hold the sidecar down exactly when web
is the thing needing repair). The sidecar is the only thing that closes that loop.

**Does a restart re-resolve the bind mount? On this host, NO — measured 2026-07-28.**
Docker Desktop on WSL2 pins a bind source through a create-time hashed path under
`/run/desktop/mnt/host/wsl/docker-desktop-bind-mounts/`. With a directory bind of the
same shape as `./db`, replacing the source directory on the host and then
`docker restart`ing showed the **old** contents, while a freshly *created* container on
the same path showed the new ones. So restart re-uses the pinned source; only
re-**creation** picks up a different inode. (This may well differ on native Linux Docker,
which mounts at start — do not generalize this line beyond WSL2.)

**What that does and does not say about the stale-mount cure.** The two failure modes are
different: the measurement above is *the source inode was replaced*, whereas the WSL2
symptom is *the same inode, a broken view*. A restart re-establishes the container's mount
namespace and is a plausible cure for the second; it is proven not to be a cure for the
first — and if the source path is gone entirely the restart cannot even start the
container. The recovery leg was drilled 2026-07-22 (autoheal does restart a labeled unhealthy
container), so "autoheal restarting `ats-web`
cures a stale mount" remains **reasonable and unproven**, not established. Prefer
`docker compose up -d --force-recreate web`, which works in both cases.

**What the probe can and cannot detect — MEASURED 2026-07-29**, against a throwaway copy of
the live DB: three candidate probe bodies x four filesystem failures. This replaced a
reasoned argument that turned out to be wrong, and the table is why the probe names an
application table.

| failure mode | `SELECT 1` | `sqlite_master` read | `job_postings` read |
|---|---|---|---|
| rename the DB's directory **after** connect | 200 | 200 | 200 |
| delete the DB file **after** connect | 200 | 200 | 200 |
| rename the DB's directory **before** connect | 503 | 503 | 503 |
| delete the DB file **before** connect | **200** | **200** | **503** |

Three things follow.
(1) **`SELECT 1` and a `sqlite_master` read are indistinguishable** in every mode. The
"a constant expression is answered without a page read" argument is true about SQLite and
irrelevant here: once the connection is open, *both* read through the same already-open fd.
(2) **Nothing detects a break that happens after connect**, for that same reason — POSIX
keeps the inode reachable through a live descriptor. Accepted, not fixable by a probe; a
restart re-opens. It is also why the earlier `chmod 000` drill left the live probe at 200
for five minutes, and why `chmod` was rejected as a proxy.
(3) **A missing DB file is the mode that discriminates, and it is the dangerous one:**
SQLite silently **creates an empty database**, so the two weaker probes report healthy
forever against a tracker holding no data. Naming a real table turns that into `no such
table: job_postings` → 503 → autoheal restarts. The cost is that a checkout whose schema was
never pushed reports unhealthy — correct, since that web container genuinely cannot serve.

**Guarding the guard.** The sidecar's health check is not the image's
`pgrep -f autoheal` — a check that **cannot fail while the container runs**, because
`Cmd=["autoheal"]` puts that string in the process's own argv and the check matches
itself. It is a socket **ping** (`curl --unix-socket … /_ping`), which
asks the question that matters: can this sidecar still reach the Docker API. Measured in a
socket-less container held up artificially, with a faster interval than shipped:
socket-ping reached `unhealthy`, `pgrep` reported healthy throughout. At the shipped 30s
interval a real socket-less sidecar usually exits before three probes can fail, so what
`make health` sees is `starting` — which it also fails on. The ping is what makes the
signal real; the timing is what makes it visible.

**No watchdog, and that is a deliberate reversal.** An entrypoint wrapper that exits when
the socket dies was built and drilled, and then removed, because two measurements killed
it. (1) The image's `/docker-entrypoint` already runs under `set -e -o pipefail`, so a
failed Docker API call exits the script: with the socket killed under a live sidecar the
**stock** image went `Exited (7)` and `restart: unless-stopped` climbed to 8 restarts
unaided — the "live sidecar doing nothing forever" state the wrapper targeted does not
exist. (2) The wrapper *created* a worse one: as PID 1 it survives its child, so killing
the autoheal loop left the container `Up (healthy)` with `RestartCount 0` and no autoheal
running, indefinitely.

**`make health`** (invoked by `make up`) polls both containers for `healthy`, treats a
missing healthcheck as failure, and waits out web's 40s `start_period`.

**Response headers.** `next.config.mjs` sets a fixed header set on every response
(`headers()`, matcher `/:path*`): `X-Frame-Options: DENY`, `X-Content-Type-Options:
nosniff`, `Referrer-Policy: same-origin`, and a `Content-Security-Policy` that is
`default-src 'self'` but keeps `'unsafe-inline'`/`'unsafe-eval'` on `script-src` for
Next's inline runtime — minimal hardening (clickjacking / MIME-sniff / framing) for
a single-user localhost app, not a strict script CSP.

**Stack**

| Layer | Web (`apps/web`) | Worker (`apps/worker`) |
|-------|------------------|------------------------|
| Language | TypeScript 5 | Python 3.11 |
| Framework | Next.js 14 (App Router, Server Actions, `output: standalone`) | APScheduler (cron) |
| Data | Prisma 6 + SQLite | `sqlite3` stdlib (raw SQL, WAL) |
| UI | React 18, Tailwind CSS 4, Radix UI primitives | — |
| Charts | Recharts (donut) + hand-rolled SVG (heatmap, Sankey) | — |
| Forms | react-hook-form + Zod | — |
| External | — | Ollama HTTP, Codex/Claude CLI subprocesses, any OpenAI-compatible API (the metered `api` provider backend), OpenRouter (triage, `openrouter-native`) |
| Tests | Jest + Testing Library + jest-mock-extended; Playwright e2e | pytest (fully mocked) |
| Container | Alpine multi-stage, non-root | `python:3.11-slim`, non-root (`worker`, `worker-browser` targets) |

---

## 7. Component specifications

*Class: **Snapshot** — current build; if code disagrees, update this spec.*

Each unit below states its responsibility, its inputs and outputs, and the rules that
cannot be read off the code: a measured constraint or a deliberate limit. Flags, defaults
and signatures are in the code (`python3 -m ats_worker.run --help`, `make help`). The worker
modules are pure and dependency-injected; real services are wired only in `run.py`.

### 7.1 Worker (`apps/worker/ats_worker/`)

- **`run.py` — entry point and wiring.** Runs one pass (`--once`) or the daemon, and is
  the one module that binds the real network callables, the provider backend and the clock.
  The pass is the sequence in `run_once`. Inputs: the typed flags, `.env` (`DB_PATH`, and
  keys and base URLs for a typed provider), and the database (the runtime settings, the
  candidate profile, the watchlist). There is no config file. Outputs: stored postings, stage results,
  verdicts, and the pass record (§9 "Pass record"). Rules:
  - The daemon's trigger fires every hour on the hour; the tick re-reads the stored pass
    interval (else 24) and runs a pass only when `hour % interval == 0` (`slot_due`), so
    passes land on wall-clock slots (00:00, then every N hours), a changed interval
    applies from the next hour with no restart, and a skipped hour writes no pass record.
    A tick that starts an hour or more late is dropped (`MISFIRE_GRACE_S` = 3599 s: any
    grace under an hour keeps a late tick inside its own hour). On the spring-forward
    night the skipped local hour has no tick, so a slot on it (02:00 at an interval of 1
    or 2) runs no pass that day; the fall-back night ticks the repeated hour twice, an
    hour apart. A restart cannot re-phase the day: the slots stay where they are.
  - A **counted** pass is a pass record row of any status except `failed` with
    `settings_invalid` or `profile_invalid`: those stop before any fetch or provider call
    (`db.last_pass_started`). In an evaluating daemon a fetch-only pass is not counted at a
    tick or for the catch-up below.
  - The daemon runs a pass at launch when no counted pass started within the last pass
    interval (`launch_due`); otherwise it prints `[schedule] no pass at launch` and waits,
    so a restart loop runs at most one pass that does work per interval. `--run-now` runs
    the launch pass regardless.
  - A due slot is skipped when a counted pass (a launch pass, a hand `--once`) started
    less than min(1h, half the interval) before it (`slot_taken`): a launch at 23:55 runs
    that pass and skips 00:00. The longest gap between passes is the interval + 1h.
  - A pass is evaluated only once the profile is confirmed (the confirmation gate below),
    which the web setup checklist says. When `candidate_profile.confirmed_at` is later
    than the newest counted start, the launch, or else the next hourly tick, runs one pass
    (`catch_up_due`), so postings are judged within an hour of confirming. That pass
    starts after the confirmation, so it runs once.
  - The first fetch does not wait for a slot. An hourly tick runs a pass, slot or not,
    while no counted pass has ever started (`db.last_pass_started` is none: a new Docker
    install's launch pass fails `settings_invalid` before a provider is set), or while no
    posting is stored and a watchlist board added since the newest counted pass started
    has no fetch record (`db.first_fetch_owed`: the setup checklist sets the provider
    before the board, so the first counted pass can find an empty watchlist). A fetch
    writes the board's `last_fetch_status` whether it succeeds or fails, and a pass killed
    before reaching a board still had it on its watchlist, so each board added is owed one
    pass; a stored posting ends the rule.
  - An off-slot pass (the catch-up or the first fetch) is not run while the newest pass
    row is `failed` `settings_invalid` or `profile_invalid` and the settings and profile
    would fail the same way (`_no_work_failure_recorded`): an install with no provider
    records the failure once, not once an hour. A slot tick does not apply this: slot
    passes still run and record it.
  - A stored pass start or confirmation time that does not parse is a data-integrity
    failure, not "no pass": the launch and every tick that read one run no pass and log
    the value (`MalformedStoredTime`); the daemon stays up, so connection tests and
    board checks are still answered.
  - The worker reads the candidate profile and the watchlist and never writes either:
    the web and MCP do. With no profile row a pass fetches unfiltered and stops at the
    confirmation gate below (`[gate] no candidate profile is stored`); an empty watchlist
    fetches no board.
  - One pass at a time per database: `pass_lock`, an `flock` on `<resolved db>.pass.lock`
    taken per pass (§9 "Failure handling and recovery limits").
  - Until the candidate profile is confirmed (`confirmed_at`), a pass stops after fetch,
    feed and expire: no model stage is built or called, and the requirements tally
    holds a dry run of the deterministic requirements gate over the pending postings
    (`pipeline.preview_gate`). The fetch-time gate cuts newly fetched postings whether or
    not the profile is confirmed (§9 "Stage gating"). `--fetch-only` stops at the same
    point and records no dry run.
  - **Runtime settings (#252).** At the start of every pass, before anything is fetched,
    `run_once` reads the `runtime_settings` row (§8) and `settings.resolve` merges it with
    the flag layer, which is the typed command line only: a stored value beats a flag, a
    flag beats the default, and the pass prints one `[settings]` line per flag a stored
    value overrides. No runtime setting is read from `.env` (only `DB_PATH` is): the
    feeds, browser sources and pass interval have no flag, so they are stored (Settings,
    Sources) or default (no feed, off, 24h). A retired environment name
    (`providers.RETIRED_ENV`: the runtime settings that left `.env`, and `SCREEN_API_KEY`
    / `SCREEN_API_BASE_URL`, now `PROVIDER_API_KEY` / `PROVIDER_API_BASE_URL`) set in
    `.env` or the process environment stops `run.main` before any pass, naming its
    replacement, and `doctor` fails on it; nothing reads an old name. A renamed flag
    (`run.RETIRED_FLAGS`, e.g. `--screen-backend`) is refused the same way, and a removed one
(`run.REMOVED_FLAGS`: `--triage`, `--jev`) is refused with the reason to drop it.
    `--ignore-db-settings` runs on the flags alone. A
    provider slot (the default provider, which serves both stages, or a stage's own)
    resolves as one unit: a stored backend brings its stored model, effort and base URL,
    never a flag's. There is no default provider and no default cap: with no provider
    stored or given, or an invalid combination (an `api` provider without a model, a cap
    below 1, a triage spend cap on a provider other than `openrouter-native`, triage on
    `none`, an interval that is not a whole divisor of 24), the pass fails `settings_invalid` naming
    the setting; a hand `--once` exits non-zero, the daemon logs it and waits for the
    next slot. A `--fetch-only` pass needs no provider. The triage stage without a
    provider of its own uses the default provider (`extract`). A stage on a metered provider (`api`, `openrouter-native`)
    with its cap unset prints `[settings] WARNING <cap> is unset` every pass.
  - **Provider keys.** `runtime_secrets` holds one key per provider; a provider is its
    key row (`settings.secret_name`: `openrouter-native` and an `api` provider at
    OpenRouter's base URL share the `openrouter` key). `run._read_secrets` is the table's
    only reader; a key goes into that pass's per-stage env dict
    (`settings.stage_env`), never `os.environ`, and only to the base URL it was stored
    with. A `.env` key goes only to a provider the flags chose, so a base URL set in the
    web never receives one. With `OLLAMA_HOST` and `PROVIDER_API_BASE_URL`, these keys are
    the one remaining `.env` read for a provider.
  - **Test connection (#253).** `check_providers` resolves the settings a pass would use
    (stored, else typed) and makes one minimal call per stage through the adapter a pass
    builds (`make_extractor`; for `openrouter-native`, OpenRouter's free key endpoint and
    the model lookup), with the key a pass would send; two stages on one provider make one
    call. Each stage reports ok or one closed category (`provider_check.CATEGORIES`:
    `provider_auth`, `provider_unreachable`, `model_not_found` for any 404, which includes a wrong base path,
    `quota_exhausted`, else `provider_error`), or `settings_invalid` naming the setting;
    never a key, URL or provider text. The daemon polls `connection_tests` every 5 s
    beside its schedule and answers each request younger than 2 minutes, claiming it
    before the calls so a result that cannot be written is never retried (the row then
    reads finished with no result); it deletes requests older than a day.
  - **Board check (#231, #257).** On its own 5 s poll, `answer_board_checks` answers the
    web MCP `add_source`'s `board_checks` rows younger than 40 s: one read of the
    board's list (`source_lifecycle.verify_board` over `fetch.board_has_listings`, no
    detail call), storing the refusal reason or NULL when the board lists a posting. Each
    row is claimed before its fetch, so an answer that cannot be written is not fetched
    again; rows older than a day are deleted.
    `--test-connection` runs the same check from the command line and exits non-zero on
    a failure. `make doctor`'s `settings` row resolves the stored row with
    `settings.resolve` and names the providers, or the invalid setting.
  - The effective config is recorded in `worker_runs.config_json` from an allowlist, so no
    env value, key or base URL is recorded; `sources` names where each setting came from
    (`db`, `flag`, `default`), `uncapped` the caps a metered stage ran without,
    `container` whether the worker runs in a container (`/.dockerenv`), and `playwright`
    whether the Playwright extra is installed (checked only while browser sources are on,
    else null). Browser sources on without Playwright, with a browser board on the
    watchlist, print a `[browser]` line; each browser-source board then fails with the
    install hint.
- **`config.py` — fixed vocabularies.** The watchlist sources (`VALID_SOURCES`,
  `RECIPE_SOURCES`), the default pass interval and feed categories, the work-authorization
  vocabulary, and the `Candidate` and `Feed` value types. No file is read. The pass
  interval must divide 24 (`settings.resolve`): a non-divisor would run tighter than
  configured across midnight, and a value over 24 would collapse to one daily slot.
- **`fetch/` — board adapters.** One module per platform, registered in `fetch.ADAPTERS`.
  Each returns posting dicts with the keys of `util.POSTING_FIELDS` (`source`,
  `external_id`, `company_name`, `job_title`, `location`, `job_url`, `description`,
  `posted_at`). A per-board adapter (`fetch`) lists a whole board and can be watch-listed;
  a per-listing adapter (`fetch_one`, `fetch.DETAIL_SOURCES`) fetches one posting by id and
  serves the feed and the dead-link check. Rules:
  - **The scope filter** (`prefilter_postings`) runs on both ingestion paths before
    anything is stored: keep a title containing a `title_include` key (substring), drop
    one carrying a `title_exclude` key (whole word), drop a parsed `posted_at` older than
    `max_age_days` (`0` is off). The asymmetry is measured (11,675 titles, 2026-08-02): the
    keep list needs substring matching as a stemmer (`quant` reaches 436 titles, a word
    match 40), while an exclude that over-reaches is invisible (substring `intern` drops
    "Internal Compute Frameworks"), so exclude keys do not stem: `intern` and `internship`
    are both needed.
  - **Postings without a date.** icims, smartrecruiters, pinpoint, workable and oracle
    return no posting date, and `custom` and `browser` return one only when the recipe
    maps `posted_at`. `max_age_days` keeps a posting with no date, and `upsert_postings`
    stores the scrape day as its `posted_at`. A
    workday list stub is dated from its relative prose ("Posted 30+ Days Ago"); a form
    that does not parse leaves it undated.
  - **Stub gate.** For `fetch.STUB_GATE_SOURCES` (phenom, workday, smartrecruiters, icims,
    custom, browser) the scope filter and the deterministic requirements gate judge the
    list stub before its per-posting detail call. workday and smartrecruiters honor only a
    drop: a stored workday stub would key on `jobReqId` rather than the GUID its detail
    carries, and a stored smartrecruiters stub would have no description. A stub-gated
    requirements cut on the others is stored with an empty description and never
    re-hydrated (`upsert_postings` never replaces a stored posting).
  - **Throttling.** Every Workday request goes through one per-host pacer
    (`fetch/_pacing.py`): requests to one tenant host are spaced, a 429 is retried a
    bounded number of times honoring `Retry-After`, and a host still throttled is answered
    429 locally for a cooldown, so one tenant costs a pass a bounded time. phenom retries
    its search page the same way and reads a 403 past the first page as a throttle (a WAF
    tripping on the pass's request volume: the same offsets return 200 from a fresh
    session); still throttled, it keeps the pages already walked and says the board was
    cut short; on the first page it raises. On both, a `Retry-After` over 30 s, or one that
    cannot be read, is not retried: the host (workday) or the board (phenom) stops for the
    pass, since retrying sooner than the server asked is not compliance with a rate limit.
    A phenom board stopped past its first page keeps the pages already walked and reports
    the error through `stopped` (`fetch.REPORTS_STOP_SOURCES`): `run_fetch` stores those
    postings, records the error's category as the board's health, and counts no absence
    from the short list. The other adapters do not retry.
  - **Recipes.** `custom` (plain HTTP, `json` or `next-data`) and `browser` (headless
    Chromium and CSS selectors) fetch a board from a stored recipe with no per-site code;
    a board a recipe cannot express is a `browser` recipe, never a new adapter.
    [`apps/web/src/lib/recipe.schema.json`](../apps/web/src/lib/recipe.schema.json) is the
    recipe documentation and the one definition of both grammars; it is checked at the
    web add path and in `fetch_company`, so an invalid stored recipe
    fails only its own board, and `worker/tests/fixtures/recipe-cases.json` runs through
    both validators. An optional `detail` block hydrates a board whose list carries only a
    teaser, through the shared detail stage (`fetch/_detail.py`). Its circuit breaker is
    per board: consecutive detail calls that win no new description stop the board, and
    "did this call earn more description" is the signal rather than the HTTP status,
    because a Cloudflare interstitial is a 200. The `browser` path imports Playwright only
    when a `browser` row runs, and those rows run only with browser sources on. With
    the optional `playwright-stealth` extra the context is patched at creation
    (`Stealth().use_sync(sync_playwright())`); the per-page `apply_stealth_sync(page)`
    under-patches and is not used.
  - **SSRF.** A URL taken from third-party HTML (a detail link, a pagination link, an
    embedded-board page) is checked with `util.is_safe_public_url` before it is fetched;
    `util.get_redirect_safe` re-checks every redirect hop on the feed and `custom` paths,
    and the `browser` path checks each navigation and the post-redirect `page.url` (§11).

  **Source coverage matrix.** *Adapter* = can fetch a JD; *feed router* = `resolve_url`
  maps the host; *watchlist* = enumerable per-board source (in `VALID_SOURCES`).
  `test_spec_matrix_matches_adapters` checks the **Platform** column's first word against
  `ADAPTERS` and the **Watchlist** column against `VALID_SOURCES`; it skips a row whose
  *Adapter* cell begins `via `. The *Host(s)*, *Adapter* and *Feed router* columns are not
  checked.

  | Platform | Host(s) | Adapter | Feed router | Watchlist |
  |---|---|---|---|---|
  | Greenhouse | `boards.greenhouse.io`, `job-boards.greenhouse.io`, `job-boards.eu.greenhouse.io` | list | yes | yes |
  | Lever | `jobs.lever.co` | list | yes | yes |
  | Ashby | `jobs.ashbyhq.com` | list | yes | yes |
  | Workday | `*.myworkdayjobs.com` | list (watchlist) + per-job (feed) | yes (per-job by externalPath) | yes |
  | SmartRecruiters | `jobs.smartrecruiters.com` | list (watchlist) + per-job (feed) | yes (per-job by id) | yes |
  | Pinpoint | `{slug}.pinpointhq.com` | list | no | yes |
  | Workable | `apply.workable.com` | list | yes | yes |
  | iCIMS | `{slug}.icims.com` | list (server HTML) + per-job detail | no | yes |
  | Phenom | `{host}` (e.g. `apply.careers.microsoft.com`) | list + per-job detail | no | yes |
  | Custom (recipe) | any (recipe-driven) | list (`json`/`next-data`) + optional per-job `detail` | no | yes (needs `recipe`) |
  | Browser (recipe) | any (Cloudflare-blocked / JS-only) | list (headless Chromium + CSS) | no | yes (needs `recipe`; opt-in) |
  | Oracle Cloud HCM | `*.oraclecloud.com` | detail (`fetch_one`) | yes | no (feed-only) |
  | Jobvite | `jobs.jobvite.com` | detail (JSON-LD) | yes | no (feed-only) |
  | Embedded Greenhouse | custom domains `?gh_jid=` | via greenhouse | yes, enriching (I/O token scrape) | no (feed-only) |

- **`feed/` — the discovery feed.** A feed is a transport, not a `source` (§9 "Feed
  ingestion"). `simplify` downloads the SimplifyJobs `listings.json`, a public GitHub data
  file (no JD text), and raises on a body that is not a JSON array of objects. `prefilter`
  keeps `active` listings whose `category` is in the configured list; the feed's
  sponsorship label is not read, since a sponsorship cut is the requirements stage's,
  from the posting's text. `resolve` maps an apply URL to `(source, slug, external_id)`
  and labels the rest (`classify_reason`) for `feed_unresolved`. `embedded_gh` fetches a
  company page to read an embedded Greenhouse board token; it recovers only tokens in the
  server-rendered HTML.
- **`db.py` — SQLite access.** Connects with WAL and a 5000 ms `busy_timeout`, and holds
  every row read and write a pass makes; it issues no DDL. Every mutator takes an explicit
  `now`. An insert dedups on `(source, external_id)` and never replaces stored content: a
  repeated identity updates only its source availability and last-seen time. A stage
  result is saved in a transaction that re-checks that the posting is still eligible.
- **`requirements/` — the requirements stage.** The engine (`evaluate_requirements`,
  `deterministic_requirements`), the prompt and schema (`prompts/requirements_stage.txt`,
  `requirements/prompts.py`), the location resolver, the closed provider-error categories,
  and the backend adapters behind one `extract(prompt, schema) -> dict` seam;
  `providers.py` is the registry of the five `--provider-backend` values. Inputs: a
  posting and the profile's `requirements_candidate()`. Output: one `requirements_verdicts` row per
  posting, and the verdict on a cut or a final pass. The contract, every check's rule and
  the measured constraints behind them are [STAGES](STAGES.md) sections 2 and 3.
- **`profile.py` — the candidate profile** (#224). One `candidate_profile` row (§8), the only
  candidate input; `run_once` reads it once per pass (`profile.load`). Fetch reads the search
  scope: `title_include` (keep a title containing any keyword, substring), `title_exclude`
  (drop a title carrying any keyword **as a whole word**; the deliberate asymmetry) and
  `max_age_days` (drop a parsed `posted_at` older than N days; `0` = off; a
  null/unparseable date is kept). The requirements stage reads `requirements_candidate()`: the hard
  requirements plus the **derived** highest degree (`profile.highest_degree`, the
  highest `DEGREES` value over the education rows, `''` with none, so degree is then not
  checked); `None` when nothing is set (no gate, no requirements call). Triage reads
  `triage_texts()`: the background and preferences rendered as the context (the #206
  form's exact bytes: `profile_text` a JSON document of target roles, open to, not
  interested, education and experience; `yoe_context` three lines ending in the derived
  total years, the sum of the experience rows), or `custom_triage_context` verbatim when
  set; the committed default packs (`ats_worker/triage_packs/`) unless `custom_packs` is
  set. Triage has nothing to judge, and is skipped with a log line, without a target role
  or a custom context. `DEGREES` (`none`, `high school`, `associate`, `bachelor's`,
  `master's`, `phd`) is the requirements stage's own `DEGREE_RANK`; the web derives both fields with
  the same rule, and both sides run `tests/fixtures/candidate-profile-cases.json`. A
  malformed or off-vocabulary stored row raises (`profile.ProfileError`) and fails the
  pass. The worker never writes the row: the web (Settings, onboarding) and MCP
  `set_candidate_profile` do.
  `work_authorization` is a **closed vocabulary** (`citizen` | `permanent resident` |
  `authorized-no-sponsorship` | `needs visa sponsorship`, case-insensitive; blank = do
  not check it), validated by the web API on
  `set_candidate_profile` and by the worker when it reads the stored row. It is closed
  because the requirements stage reads it by substring: an off-vocabulary `F-1 OPT`
  would read as "needs no sponsorship" and switch the sponsorship check off.
- **`triage.py`, `jev_contract.py` — the triage stage**, run on every confirmed pass. JEV is its one
  provider: `triage.py` builds the requests, decides keep or skip and holds the two
  transports (`openrouter-native`, `extract`); `jev_contract.py` validates the question
  packs and the native replies. The contract and the measured basis are
  [STAGES](STAGES.md) sections 2, 4 and 5.6.
- **`usage.py` — quota telemetry (free).** `capture_usage(path, backend)`
  GETs a subscription backend's own usage endpoint (up to four attempts, 2 / 8 / 20 s
  apart, when a failure is retryable) and writes
  a snapshot to `quota.json` in the shared db dir
  (`{backend, plan_type, as_of, limits:[{key, used_percent, window_minutes, resets_at}]}`).
  Best-effort by contract: `capture_usage` never raises, and a failed fetch leaves the
  PREVIOUS snapshot in place rather than truncating it — a transient 429 should dim the
  bar's freshness (the web reads file mtime as `as_of`), not blank it. The write is
  atomic (tmp + `os.replace`, tmp name keyed by pid+thread). **A failed capture is
  announced WITH ITS CAUSE**: every route to a `False` return
  prints what happened — a non-200 with its status and reason, an `HTTPError` (which
  `urlopen` *raises*, so the status check never sees a 4xx), a connection or truncated-body
  failure with its exception type, "not logged in", a 200 whose body is not an object at all, a 200
  whose payload has no `rate_limit`, a 200 whose windows carry a null `used_percent`, an
  unknown backend, and the blanket catch that covers the file write. The claude fetcher
  carries the same prints, so the guarantee is not codex-only. The narrow `_get_json` catch
  is only defensible because that blanket one speaks: `http.client.HTTPException`
  (`IncompleteRead`, `BadStatusLine`) subclasses neither `OSError` nor `ValueError`, so it
  is named in the tuple rather than left to fall through silently. **Why this much:** with a
  bare `False`, a 403, an expired token, a DNS blip and a malformed body are
  indistinguishable. The write also stamps an offset-aware `as_of` into the snapshot itself — a stale
  reading and a fresh one are otherwise indistinguishable to anything but `ls -la`. A
  pass on a registry row with `quota=True` (`codex`, `claude-code`) calls it after the
  requirements stage and before triage (never on a `--fetch-only` or unconfirmed pass); the web quota bar (§7.2) shows the last snapshot written. A logged-out
  codex publishes `auth_required` plus a ready-to-paste `login_command` (codex:
  `codex login --device-auth`, prefixed with a non-default `CODEX_HOME`); a logged-out
  claude publishes nothing.
  Endpoints:
  - **codex** — `GET https://chatgpt.com/backend-api/codex/usage`, bearer token +
    `chatgpt-account-id` from `$CODEX_HOME/auth.json`. Yields `plan_type` and
    `rate_limit.primary_window`/`secondary_window` (`used_percent`,
    `limit_window_seconds` → `window_minutes`, `reset_at`). The observed `primary` is
    the **weekly** window (10080 min). This is the budget the `codex` provider spends.
    chatgpt.com is behind Cloudflare, which 403s urllib's default `Python-urllib/3.x`
    (and a browser-looking `Mozilla/5.0`), so an honest client `User-Agent` is sent.
  - **claude** — `GET https://api.anthropic.com/api/oauth/usage`, bearer token from
    `$CLAUDE_CONFIG_DIR/.credentials.json` + `anthropic-beta: oauth-2025-04-20`.
    Normalises the richer `limits[]` array (`kind`/`group`/`percent`/`resets_at`, plus
    `scope.model.display_name` for the model-scoped weekly row) and falls back to the
    flat named buckets (`five_hour`, `seven_day`, …). ISO reset strings are parsed to
    epoch seconds so both backends share one field.
    This is the Claude Code subscription budget the `claude-code` provider spends. The
    metered `api` backend has no percent-of-quota endpoint and writes no snapshot.
- **`pipeline.py` — the stages.** Stage functions over a connection, with injected
  callables and an explicit `now`: `run_fetch`, `run_feed`, `run_expire`, `run_requirements`,
  `run_triage` and `preview_gate`. A board, listing or posting that raises is logged or
  recorded and the stage goes on; a feed download that raises costs only the feed (§9).
  Rules:
  - **`run_fetch`** records each board's listing before any filter
    (`db.record_board_listing`), applies the scope filter and then, when hard requirements
    are set, the deterministic requirements gate (`requirements.deterministic_requirements`, the
    requirements stage's own code) before the upsert: a gate miss is stored with its requirements
    result and the verdict `cut`, and makes no model call. A posting with no
    description is not stored: it is recorded in `feed_unresolved` (`feed="watchlist"`,
    `reason="empty_description"`) and stays re-fetchable, and the record clears once the
    board returns the body. Each board's last pass is written on its watchlist row (§9
    "Watchlist").
  - **Closure by absence.** For `fetch.ABSENCE_CLOSURE_SOURCES` (greenhouse, lever, ashby,
    pinpoint, workable: one call that returns the whole board or raises) a stored posting
    missing from 3 consecutive successful, non-empty lists becomes `source_state='closed'`.
    The other sources are left out because their list can be short without raising; the
    reason for each is beside the constant.
  - **`run_expire`** re-checks up to 50 live postings per pass from the per-listing
    sources (workday, smartrecruiters, oracle, jobvite), least recently attempted first.
    Only a 404 or 410 closes one; every other outcome records `inconclusive` with a fixed
    category and leaves it live, because wrongly closing a live posting costs the user a
    job while a missed dead link costs one stale row. So greenhouse, lever, ashby,
    pinpoint and workable close by absence, workday, smartrecruiters, oracle and jobvite by
    a 404 or 410, and phenom, icims, custom and browser never close.
  - **`run_feed`** is specified in §9 "Feed ingestion". Its network calls run in a thread
    pool; every database read and write stays on the calling thread, as in `run_requirements`.
  - **`run_requirements`** and **`run_triage`**: the evaluation lifecycle in
    [STAGES](STAGES.md) section 2.

- **`write_client.py` — the `/api/v1` client of onboard-board's `add_watched.py`.** It
  sends `ATS_API_KEY` as the bearer key to `ATS_API_URL` (default
  `http://127.0.0.1:3000`) and maps a refusal to its text (bounded to 300 characters), a
  `401`/`403`/`503` to a fixed message, never a driver's. The worker serves no MCP; the
  web does (§7.2 `lib/mcp/`).

### 7.2 Web (`apps/web/src/`)

The tracker, the setup and settings forms, the kept postings, the sources, the pass
record, the loopback write API, and the MCP server. It reads the shared database
through Prisma and writes only through Server Actions.

- **`lib/*-actions.ts` — every mutation and aggregation**, one `'use server'` file per
  domain (`activity-`, `analytics-`, `application-`, `category-`, `csv-`, `job-`, `link-`,
  `profile-`, `provider-`, `setup-`, `source-settings-`, `watchlist-actions.ts`). Shared helpers live in
  `action-helpers.ts`, which is not `'use server'` so they are not endpoints. Each write
  takes an `actor` (`web` or `mcp`) and writes its `audit_log` row in the same
  transaction (§9 "Application invariants", "Watchlist"). A write returns `{success:
  false, error}` only for an expected refusal (a `Refusal` from `lib/refusal.ts`, or one
  it returns itself: not found, a duplicate, a malformed field); anything else it throws
  propagates, so a database failure's text never becomes an answer. The UI shows "The
  change could not be saved" for a thrown write.
- **`app/api/v1/*` — the key-scoped write API for scripts** (onboard-board's
  `add_watched.py`). Each route is a thin
  wrapper over one Server Action, so write validation exists once; every write stamps
  `actor='mcp'`. Auth (`lib/api-v1.ts`): `Authorization: Bearer <key>` against
  `ATS_API_KEY_READ_WRITE` (scope `read_write`) or `ATS_API_KEY_READ` (scope `read`),
  compared in constant time; neither set is `503` (disabled, never open), a missing or
  wrong key `401`, a read key on a write `403`, and an action's `{success: false}` or a
  malformed field or id (`ApiInputError`) a `400` with its own text. Anything else thrown
  (a database failure) is logged by the web and answered `500` with a fixed message, never
  its text, which can name the database path. No route deletes an application or a
  history row.
- **`lib/mcp/` — the MCP server inside the web (#257).** Streamable HTTP,
  stateless, `POST /mcp` only (any other path `404`, another method `405`), on its own
  listener started by `src/instrumentation.ts` when `MCP_PORT` is set (bound to `MCP_HOST`,
  default `127.0.0.1`; it logs `MCP listening on host:port`, and a bind failure exits the
  process so the container restarts). The image sets `MCP_PORT=3001` and `MCP_HOST=0.0.0.0`; compose
  publishes it on the host's `127.0.0.1:3001` only, so a tunnel pointed there reaches no
  other web route. Keys are read as `/api/v1` reads them (`keyScope`): none set `503`, a
  missing or wrong key `401`. Each request builds a server for its key's scope (§9 "MCP
  key scope"). Both scopes list twelve read tools: `get_ats_overview`, `list_jobs`, `get_job`,
  `get_job_description`, `list_applications`, `get_application`,
  `get_application_notes`, `list_application_history`, `suggest_application_links`,
  `list_sources`, `get_setup_status`, `get_candidate_profile`; and the prompt `daily_brief`
  (optional `since`, YYYY-MM-DD, refused otherwise): read-only instructions that page the remaining set with `list_jobs`
  and leave the order to the client, the short form of
  [the example workflow](examples/daily-brief.md). A `read_write` key adds
  nine write tools (`lib/mcp/write-tools.ts`): `record_application`, `mark_job_applied`, `link_application`,
  `update_application_status`, `update_application_notes` (appends after a blank line by
  reading the notes and writing the field back, with no version check), `override_job`,
  `set_candidate_profile`, `add_source`, `remove_source`; and the prompts
  `log_application` and `update_from_email`. Each write calls the action the web writes
  with, stamped `actor='mcp'`. `add_source` runs the action's dry run, then waits up to
  40 s for the worker daemon's board check (`lib/board-check.ts`, a `board_checks` row,
  §7.1 `run.py`), and adds the board only if it lists a posting; no answer in time is a
  refusal too. `add_source` and `remove_source` return the row with its recipe only as
  `has_recipe`. `get_ats_overview` counts postings per state (`getStateCounts`),
  applications per status and watchlist boards, and returns the Activity tab's last pass,
  last failure, 24h/7d counts and intake funnel (`getActivityStatus`). Each read calls
  the action the web reads with (`getJobPostings`, `getJobPosting`, `getApplications`, `getApplication`,
  `getApplicationHistory`, `getLinkSuggestions`, `getWatchedCompanies`, `getSetupStatus`,
  `getCandidateProfile`) and only shapes the result: description and notes bodies are
  withheld (`*_is_null`, `*_chars`) and read in chunks of up to 16,000 code points, null
  and empty kept apart; URL secret query values are redacted (`sanitizeUrl`); a posting's
  `source_*` columns appear only as `source_lifecycle`; a recipe only as `has_recipe`.
  A posting reads the same in `list_jobs` and `get_job`: its `state` and `reason` (§9
  "The posting state"), `profile_version`, the redacted `job_url` (the apply URL),
  `applied_match`; never the stored `verdict` or `verdict_at`, and none of the web's
  display summaries. `list_jobs` takes one `state` (default `kept`, the remaining set;
  an applied posting is in no state, so in no list), a literal metadata `search` and
  `posted_since`, newest posted first. `list_jobs` and `list_applications` page by offset (`page`, `limit` at most 100, `total`) and their searches
  are literal (`%` and `_` match themselves, as in the web); history is
  unpaged, newest first. An error the caller can act on (not found, an action's own error,
  an invalid argument) is returned as a tool error; any other is logged by type and
  returned as a fixed message, never driver text or a database path. The server instructions mark job
  descriptions, notes and scraped text as untrusted data.
- **`app/api/health/route.ts`** — the Docker healthcheck probe: `SELECT 1 FROM
  job_postings LIMIT 1`, `200` or `503`. It names an application table on purpose (§6):
  against a missing database file SQLite creates an empty one, and only a real table
  name fails there.
- **`app/api/quota/route.ts`** — serves the subscription quota snapshot the worker writes
  (`quota.json` beside the database, §7.1 `usage.py`), with the file's mtime as
  `as_of`; a missing or unreadable file is an empty `200`.
- **Routes.** `/applications` (`/` redirects there), `/jobs`, `/sources`, `/activity` and
  `/settings`, each inside `AppShell`: the tab bar, the Jobs badge (kept postings first
  fetched in the last 24 hours) and, while setup is incomplete, the `Onboarding`
  checklist. Each page loads only its own data.
  - **Applications** (`ApplicationsView`): the tracker. Add, edit, status changes with
    history, delete, CSV import and export, link to postings and unlink, the KPI grid and the charts
    (heatmap and Sankey hand-rolled in SVG, the donut in Recharts).
  - **Jobs** (`JobsView`): the stored postings in one state at a time, the kept list by
    default, newest posted first ("The kept list", §9). Its writes are Mark Applied (with
    the link offer when an unlinked application matches), Not interested (a `cut`
    override, on a kept or in-progress row) and Rescue (a `kept` override, on a cut row).
    Each Undo restores the override that was there before, with its actor, else clears it.
  - **Sources** (`SourcesTab`): the watchlist with each board's health; add by pasting a
    careers URL (resolved by `lib/board-url.ts`), remove after a confirm. A web add is not
    fetched: the row reads "Never fetched" until the next pass.
  - **Activity** (`ActivityTab`): the latest pass from the pass record
    (`lib/pass-record.ts`), its problems, the intake funnel (§9), the quota bar, and one
    timeline of applications, status changes and audited writes.
  - **Settings**: the AI provider (`ProviderSettings`, below), the sources
    (`SourceSettings`, below), the one candidate profile
    form (`SettingsPanel`) and the application categories (`CategoriesEditor`). A save
    re-evaluates nothing.
  - **AI provider** (`ProviderSettings`, `lib/provider-actions.ts`, the rules in
    `lib/provider-settings.ts`): the web is the only writer of `runtime_settings`'
    provider columns and of `runtime_secrets`. One default provider (backend, model, base
    URL for `api`/`ollama`, effort for `codex`) serves both stages; each stage may set
    its own. The form offers no `none` and no triage `off`; `openrouter-native` only for
    triage. Caps are optional (empty stores NULL, no cap); a new install's form starts at
    40 (call cap), 300 and $0.10 (triage limit and spend cap), and the spend cap applies to
    `openrouter-native` only. A save is validated by the worker's own rules (the shared
    cases in `runtime-settings-cases.json`) plus four only a writer can refuse: `none`, a base URL
    with a query string or credentials, two `api` providers at two base URLs (they share
    one key), a fractional cap. A save that moves a provider's base URL deletes that
    provider's key in the same transaction. Keys are write-only: set, replace and clear;
    the status read selects `name` and `updated_at` only; each write is audited with the
    name and the action, never the value. A combination other than the measured ones
    (requirements on `codex` `gpt-5.6-luna`, triage on `openrouter-native`) is labelled
    unvalidated, linking EVALUATION; `codex` and `claude-code` are not offered for a container
    worker (§6), and a saved one reads "native deploy only". "Test connection" inserts a
    `connection_tests` row and polls it for two minutes; the worker answers it (§7.1
    `run.py`), so the web never holds a key.
  - **Sources** (`SourceSettings`, `lib/source-settings-actions.ts`, the rules in
    `lib/source-settings.ts`): the web is the only writer of `runtime_settings`' source
    columns: the Simplify feed on or off with its category keep-list (a JSON array; the
    feed on with none is refused), browser sources on or off (with the Playwright install
    line), and the pass interval (a divisor of 24). A save writes only these four
    columns, is audited as `runtime_settings` ("Updated the source settings"), and is
    validated by the `sources_*` cases of `runtime-settings-cases.json`, which the worker
    runs through `settings.resolve`. When the last pass recorded browser sources on and
    `playwright: false`, the form says browser-source boards fail until it is installed.
    An untouched stored interval of null is saved as null. The watchlist
    boards themselves are on the Sources page.
  - **Setup checklist** (`Onboarding`, `lib/setup-actions.ts`, which MCP
    `get_setup_status` returns; pinned by the `setup` cases of `candidate-profile-cases.json`):
    a default provider stored, a hard requirement set, triage set up (a target role or a
    custom triage context), a board watched, a posting fetched, the profile confirmed. The
    AI client step is the one optional step.
    Its "Confirm profile and start evaluating" button (`confirmCandidateProfile`) refuses
    without a hard requirement and sets `confirmed_at` once. It carries copy-paste MCP
    client configs from `apps/web/templates/mcp/`, each pointed at
    `http://127.0.0.1:3001/mcp` with a bearer key (Claude Desktop through `npx mcp-remote`,
    ChatGPT through the tunnel, the Codex CLI and Claude Code by a one-time terminal command).
- **`lib/constants.ts`** — `STATUSES`, `DEFAULT_CATEGORIES` (the seed of the editable
  category list in `app_settings`), `VALID_SOURCES` (mirrors the worker, checked by
  `test_source_enums_sync.py`). Extend statuses or sources here.
- **`lib/db.ts`** — the process-singleton Prisma client. It sets no pragma: Prisma 6's
  SQLite connector already defaults `busy_timeout` to 5000 ms, the worker's value
  (`db-pragma.int.test.ts`).

---

## 8. Data model

*Class: **Snapshot** — mirrors `schema.prisma` (the real source of truth); if they disagree, update this spec.*

Sixteen tables, owned solely by `apps/web/prisma/schema.prisma` (`applications`,
`status_history`, `job_postings`, `watched_companies`, `audit_log`, `feed_unresolved`,
`app_settings`, `requirements_verdicts`, `triage_verdicts`,
`overrides`, `candidate_profile`, `runtime_settings`, `runtime_secrets`,
`connection_tests`, `board_checks`, `worker_runs`). Dates are stored as **ISO-8601 strings** for sortability and
timezone-independence (`date_applied` as `YYYY-MM-DD`; timestamps as full ISO with
millisecond precision to match Prisma / the worker's `_now()`).

```prisma
model applications {
  id              Int              @id @default(autoincrement())
  company_name    String
  job_title       String
  application_url String?
  date_applied    String           // YYYY-MM-DD
  category        String?          // free-form user label (vocabulary in app_settings)
  status          String           // one of STATUSES
  notes           String?
  last_updated    String?
  actor           String           @default("web") // who created it: web | mcp (ACTORS)
  status_history  status_history[]
  job_posting     job_postings?    // the one posting linked to it, if any
}

model status_history {
  id             Int          @id @default(autoincrement())
  application_id Int
  status         String
  timestamp      String
  actor          String       @default("web") // who made the change: web | mcp
  applications   applications @relation(fields: [application_id], references: [id],
                                         onDelete: Cascade, onUpdate: NoAction)

  @@index([application_id])  // getApplicationHistory / deleteHistoryItem / getStatusFlow
}

model job_postings {
  id              Int           @id @default(autoincrement())
  source          String        // any VALID_SOURCES board (11 watchlist-capable) or feed-only oracle|jobvite
  external_id     String        // id returned by the board
  company_slug    String?       // board slug this posting came from (per-board grouping: Sources postings_30d, MCP list_sources; null on legacy rows)
  company_name    String
  job_title       String
  location        String?
  job_url         String
  description     String        // full JD text (fed to the LLM)
  verdict         String        @default("in_progress") // in_progress|kept|cut; written once by the worker (#225); not_evaluated only on rows stored before triage ran on every pass (never queued, in no state)
  verdict_at      String?       // when the verdict left in_progress
  application_id  Int?          @unique // the application, once marked applied or linked; at most one posting per application
  application     applications? @relation(fields: [application_id], references: [id], onDelete: SetNull)
  requirements_verdict requirements_verdicts?
  triage_verdict  triage_verdicts?
  override        overrides?
  created_at      String
  updated_at      String?
  posted_at       String?       // board posting date YYYY-MM-DD; scrape-date fallback for dateless boards; null on legacy pre-backfill rows
  source_state                    String  @default("unknown") // unknown|available|closed
  source_last_seen_at             String? // latest exact identity in a list or detail response
  source_absent_count             Int     @default(0) // consecutive successful non-empty board lists without it; 3 closes
  source_last_check_attempted_at  String? // latest detail check attempt, including errors
  source_last_checked_at          String? // latest conclusive detail check
  source_last_check_outcome        String  @default("not_checked") // not_checked|found|confirmed_closed|inconclusive
  source_last_check_error_category String? // fixed safe category; never raw provider output
  source_content_hash              String? // SHA-256 of company/title/location/description

  @@unique([source, external_id])  // dedup key
  @@index([verdict])
  @@index([source, source_last_check_attempted_at])
}

model requirements_verdicts {
  id                Int          @id @default(autoincrement())
  job_posting_id    Int          @unique
  state             String       // complete | provider_error
  result_json       String?      // nested hard-requirements result; null on provider error
  error_category    String?
  error_message     String?      // fixed safe summary; never provider output
  backend           String
  model             String?
  effort            String?
  evaluator_version String
  last_attempted_at String
  completed_at      String?
  profile_version   Int?         // candidate_profile.version it ran under (display only)
  created_at        String
  updated_at        String?
  job_posting       job_postings @relation(fields: [job_posting_id], references: [id], onDelete: Cascade)

  @@index([state, last_attempted_at])
}

model overrides {     // the human's kept/cut over the stored verdict; the worker never reads or writes it
  id                      Int          @id @default(autoincrement())
  job_posting_id          Int          @unique
  decision                String       // kept | cut
  reason                  String?
  actor                   String       // web | mcp
  created_at              String
  job_posting             job_postings @relation(fields: [job_posting_id], references: [id], onDelete: Cascade)
}

// the triage stage (worker `run_triage`). One assessment per posting, made once; a
// completed one sets job_postings.verdict.
model triage_verdicts {
  id                      Int          @id @default(autoincrement())
  job_posting_id          Int          @unique
  state                   String       // complete | provider_error (retried) | given_up (failed for good; posting kept)
  verdict                 String?      // kept | cut; null on provider_error and given_up
  reasons_json            String?      // JSON array of closed reason codes; ["triage_given_up"] on given_up
  result_json             String?      // native answers of both questions
  error_category          String?      // the latest failure; on given_up, why triage did not run
  failed_attempts         Int          @default(0) // counted only for a failure of the posting's own request (§9 "Triage outcomes")
  model                   String?
  profile_version         Int?         // candidate_profile.version it ran under (display only)
  cost_usd                String?
  last_attempted_at       String
  completed_at            String?
  created_at              String
  updated_at              String?
  job_posting             job_postings @relation(fields: [job_posting_id], references: [id], onDelete: Cascade)

  @@index([state, last_attempted_at])
}

model watched_companies {        // the DB-owned watchlist (web-managed)
  id          Int     @id @default(autoincrement())
  source      String  // greenhouse|lever|ashby|workday|pinpoint|smartrecruiters|workable|icims|phenom|custom|browser
  slug        String  // board identifier (workday packs tenant/datacenter/site)
  name        String
  recipe      String? // JSON recipe for source=custom|browser (declarative fetch); NULL otherwise
  created_at  String
  // last worker pass (#231), all NULL until the first: written by run_fetch
  last_fetched_at   String?
  last_fetch_status String?  // ok | disabled | an observation_error_category (counts NULL then)
  last_fetched      Int?     // listed (stub-gate boards: stubs seen)
  last_kept         Int?     // stored with a description (gate discards, bodyless excluded)
  last_new          Int?
  last_bodyless     Int?
  last_detail_failed Int?    // passed the stub gate, detail call returned nothing
  last_desc_median  Int?     // median description chars of the hydrated kept postings; NULL if none
  @@unique([source, slug])       // dedup key
}

model audit_log {                // append-only record of web writes: watchlist, override, candidate profile, applications, runtime settings and keys
  id        Int    @id @default(autoincrement())
  at        String
  actor     String // web | mcp
  action    String // add | update | remove | status | remove_history | link | unlink | confirm
  entity    String // watched_companies | applications | overrides | candidate_profile | runtime_settings | runtime_secrets
  entity_id Int
  payload   String // JSON of the row as added / as removed
  @@index([entity, id])
}

model feed_unresolved {          // listings not ingested; no surface reads them yet (BACKLOG)
  id           Int     @id @default(autoincrement())
  feed         String  // e.g. "simplify"
  url          String
  company_name String
  job_title    String
  host         String  // parsed hostname, for prioritising
  reason       String  // workday_deferred | embedded_greenhouse | unsupported_host | list_fetch_failed | detail_fetch_failed | empty_description
  created_at   String
  updated_at   String?
  @@unique([url])                // upsert key — no pile-up across passes
  @@index([reason])
}

model app_settings {             // web key-value prefs ('categories'); a worker pass never reads it
  key         String  @id        // e.g. 'categories'
  value       String             // JSON — for 'categories', the user's label list
  updated_at  String?
}

model candidate_profile {        // the one candidate input (§7.1 `profile.py`); one row, id=1
  id                    Int     @id
  title_include         String  @default("[]") // search scope (fetch): JSON string arrays
  title_exclude         String  @default("[]")
  max_age_days          Int     @default(0)    // 0 = off
  locations             String  @default("[]") // hard requirements (the requirements stage)
  work_authorization    String  @default("")   // closed vocabulary (§7.1)
  security_clearance    String  @default("")
  exclude_internships   Boolean @default(false)
  exclude_contract      Boolean @default(false)
  education             String  @default("[]") // background: [{degree (DEGREES), field}]
  experience            String  @default("[]") // [{title, company, years}]
  target_roles          String  @default("[]") // preferences (triage)
  open_to               String  @default("[]")
  not_interested        String  @default("[]")
  custom_packs          String?                // {preference_pack, yoe_pack} texts; null = defaults
  custom_triage_context String?                // {profile_text, yoe_context} verbatim; null = rendered
  version               Int     @default(1)    // +1 per actual change
  actor                 String                 // web | mcp (config | migration: rows written by removed seeds)
  changed_at            String?                // last change after the row was first written; null = never changed
  confirmed_at          String?                // the confirmation gate (#227): null = no model stage runs
  updated_at            String
}

model runtime_settings {         // the runtime settings (§7.1 run.py); one row, id=1, all nullable
  id                    Int      @id
  provider_backend      String?  // the default provider, both stages; also _base_url, _model, _effort
  requirements_backend  String?  // the requirements stage's own provider; same four columns
  triage_backend        String?  // the triage stage's own provider (not none); same four columns
  requirements_call_cap Int?     // NULL = no cap
  requirements_workers  Int?
  triage_limit          Int?     // NULL = no cap
  triage_spend_cap_usd  Float?   // openrouter-native only; NULL = no cap
  feeds_enabled         Boolean?
  feed_categories       String?  // JSON string array
  browser_sources       Boolean?
  pass_interval_hours   Int?     // divides 24
  updated_at            String?
}

model runtime_secrets {          // one key per provider; read only by run.py, never returned
  name       String  @id         // settings.secret_name: api | openrouter
  value      String
  base_url   String              // the URL the key was stored for; sent nowhere else
  updated_at String
}

model connection_tests {         // "Test connection" (#253): the web asks, the worker answers
  id           Int     @id @default(autoincrement())
  requested_at String
  finished_at  String?           // null until the worker answers
  result_json  String?           // per stage: backend, model, ok, closed category; no key, no URL
}

model board_checks {             // MCP add_source's board check (#257): the web asks, the worker answers
  id           Int     @id @default(autoincrement())
  source       String
  slug         String
  name         String
  requested_at String
  claimed_at   String?           // set before the fetch; claimed and never finished = no answer written
  finished_at  String?
  reason       String?           // why not to add it; null on a finished row = it lists a posting
}

model worker_runs {              // one row per worker pass (§7.1 run.py); worker-written, all kept
  id             Int     @id @default(autoincrement())
  started_at     String
  finished_at    String?          // null while running and on an abandoned (killed) pass
  status         String           // running | ok | failed
  error_category String?          // abandoned | crashed | profile_invalid | settings_invalid
  fetch_only     Boolean @default(false)
  triage_enabled Boolean @default(false) // true on every pass that is not fetch-only
  config_json    String           // effective runtime config; never secrets
  counts_json    String           // per-stage tallies
  @@index([started_at])
}
```

Relationships: deleting an application **cascades** to its `status_history` and
**nulls** the `application_id` on its linked posting, which returns to its state. A
posting is deduped on `(source, external_id)`; `application_id` is unique, so an
application links to at most one posting.

`job_postings.source_state` is `unknown`, `available`, or `closed`; only `closed` makes
the state `closed` (§9). New exact source listings begin `available` with a source-seen
time; legacy/manual rows begin `unknown`. The last-seen time may advance from an exact
listing or detail observation. Detail-check attempt time advances on every detail check;
the conclusive-check time advances only for a verified `found` or `confirmed_closed`
result. Inconclusive errors preserve the last confirmed state/time and use a fixed safe
error category. `source_content_hash` is SHA-256 over stable JSON containing only
company, title, location, and description. No worker stage rewrites a stored posting's
content. The one writer that does, `tools/backfill_descriptions.py --apply`, sets the new
hash in the same statement as the description; it re-evaluates nothing, since a verdict
is made once and never re-run (look forward only). Provider errors do not claim a
requirements verdict. The tracker separates the
current positive source observation and its last-seen time from the last conclusive
exact-ID detail-check time; a newer inconclusive attempt shows its attempt time without
assigning the older detail-check time to a possibly newer list-based source state.

Normal SmartRecruiters feed and watchlist ingestion drops a detail response whose
`active` field is explicitly `false` before canonical posting ingestion. It does not
insert a posting or reopen a closed source state, and it never writes `closed`. Missing `active` remains accepted
on normal ingestion for compatibility. This rule is SmartRecruiters-specific and does
not change other adapters.

**Enums** (single source: `apps/web/src/lib/constants.ts`):

Every status, verdict and state column is a plain `String`: the database checks no
vocabulary, and the code that writes a value owns it. That the worker issues no DDL is
a convention held by review and by the schema-drift guard, not by the database.

- **Statuses** (funnel order): `Applied` → `Screening` → `Interviewing` → `Offer` →
  `Accepted`; terminals `Rejected`, `Withdrew`. CSV import maps the 9 older names through
  `LEGACY_STATUS_MAP` (`legacy-statuses.json`).
- **Categories:** user-configurable, **not a fixed enum** — the list lives per-install
  in `app_settings` (key `categories`) and is edited in-app (the **Application categories**
  section of `/settings`). `DEFAULT_CATEGORIES` in `constants.ts` (Software
  Engineering, Data & Analytics, Product, Design, Finance, Marketing, Operations, Sales,
  Others) is only the seed/fallback before the user chooses. Category values are free-form
  labels — nothing in the pipeline reads them.
- **Settings:** `/settings` holds the one candidate profile form (`SettingsPanel`, §8
  `candidate_profile`): search scope, hard requirements, background (education rows with
  a degree select, experience rows; the derived highest degree and total years shown),
  preferences (target roles / open to / not interested) and triage (default or custom
  packs, with "use the default packs"; a stored custom context is edited as the JSON it
  is: one input per string/number, nested objects and lists, `{id, text}` entries as one
  row, list entries added or removed, with the raw text under Advanced; an unedited
  context keeps its stored bytes, an edit keeps compact JSON compact). One Save sends
  every field through `setCandidateProfile` (actor `web`); it loads with
  `getCandidateProfile`. A save re-assesses nothing already evaluated, so it asks no
  cost confirmation.

**Schema changes and migrations.** The schema is applied with `prisma db push`
(`make db-push`, or the compose `schema` service on every `docker compose up` under the
`worker` profile, which the Docker install's `.env.example` sets; it refuses a change that would lose data, keeping web and the worker
down until `docker compose run --rm schema --accept-data-loss` after a backup, which is
never the answer on a database from before #318: that one takes the one-shot
`apps/web/prisma/migrate-one-state-318.mjs` first, a rename the push cannot do; it also
means a lost `./db`
source there gets a new empty schema rather than the health probe's 503, §6), so there is
**no migration history**. This is a deliberate tradeoff
for a single-user, rebuildable tool, but it has a real edge: a *destructive* change
(dropping or renaming a column) has no migration/backfill path and can lose retained
`applications` / `status_history` data with no rollback. Back up `db/applications.db`
before schema changes — additive changes are low-risk, destructive ones are not.

---

## 9. Behaviors and invariants

*Class: **Contract** — verify the code against these; see the traceability table at the end of this section.*

The checkable contracts. These are the facts the code must satisfy; verify against
them when changing behavior.

**The posting state** (#318, A17). A stored posting is in one of four states, or in
none. The state is never stored: one SQL expression derives it from the stored facts
(`apps/web/src/lib/posting-state.mjs`, `STATE_SQL`), and the web list, its filter, the
counts, the Jobs badge, the funnel and MCP all read that one expression. First match wins:

| Stored facts | State |
|---|---|
| `application_id` set (the human applied), or verdict `not_evaluated` | none |
| `source_state='closed'` | `closed` |
| an override row | its decision, `kept` or `cut` |
| otherwise | the verdict: `in_progress`, `kept` or `cut` |

The worker writes the verdict once (`in_progress` until a stage settles it, then `kept`
or `cut`); the human writes the override and the application link; the source checks
write `source_state`. A cut's reason is the stage's stored result: the requirements
result for a requirements cut, triage's reasons for a triage cut, the override's reason
for the human's. `lib/posting-reason.ts` derives it once, for a kept or a cut posting
(`null` otherwise), as `{by, codes, text}`: `human` with the override's text when an
override decides; `requirements` with the failed checks when the requirements result
disqualified a cut; else `triage` with its reason codes (`triage_given_up` when it gave
up). The intake funnel counts each cut under that `by`, so it and MCP attribute a cut
alike.

```
fetch:        (new posting)                  -> in_progress, or cut with a requirements
                                                result on a gate miss
feed:         (surfaced posting, JD via board adapter) -> same gate; alongside fetch
requirements: in_progress, no application    -> cut (result in requirements_verdicts),
                                                else still in_progress
triage:       in_progress, passed            -> kept or cut (triage_verdicts; every
                                                confirmed pass; see "Triage outcomes")
expire:       no application, detail source, board 404/410 -> source_state='closed'
                                                (capped at 50/pass, least-recently-checked
                                                first; any other error -> left alone)
```

Normal ingestion filters an explicit SmartRecruiters `active=false` detail response at
the adapter boundary; it does not close the row or advance its source-seen time. A
missing `active` value remains compatible with normal ingestion. This does not extend
to other adapters.

- **Triage outcomes** (#317, DEC-2). A posting that passed the requirements stage is in
  progress (verdict `in_progress`) until one of these settles it; nothing settles it by the calendar.

  | On a pass | Posting verdict | `triage_verdicts` |
  |---|---|---|
  | (a) triage answers | `kept` or `cut` | `complete`, the reasons |
  | (b) triage cannot run: no provider, no target role and no custom context, invalid packs, a profile too large for any request (`context_too_large`), no key, model metadata unavailable, `provider_unavailable`, the breaker, the triage limit or spend cap, `unknown_charge` | `in_progress` | unchanged, or `provider_error`; `failed_attempts` unchanged |
  | (c) `request_too_large` (deterministic) | `kept` at once | `given_up`, `error_category`, reasons `["triage_given_up"]` |
  | (c) `provider_error` or `invalid_response` with a later verdict in the same pass | `in_progress`; at the third counted attempt `kept` | `provider_error`, `failed_attempts` + 1; at 3 `given_up` as above |

  A failure is the posting's own only when it points at its request: on the native path an
  HTTP 400, 413 or 422 (`provider_error`) or a reply that breaks the contract
  (`invalid_response`). Any other status (429, 5xx, 401, 402, 403), a connect timeout,
  and every exception from the `extract` seam is `provider_unavailable`: the provider's
  fault, never an attempt. A failure counts only when a later verdict in the same pass
  ends its run of failures: a run at the tail of the queue, on a pass with no verdict, or
  of five consecutive failures (which stops the stage as the breaker whatever succeeded
  before it) counts nothing. Before the first call, both requests are sized
  with an empty posting; over 32 KB, the stage is skipped as `context_too_large`. A posting
  that fails only in these ways (including one that fails last in the queue every pass) is
  retried on every pass with no bound: at most one call
  per pass (and, on `unknown_charge`, an uncounted charge), shown as waiting. The pass
  record's triage tally names the skip or stop reason and `waiting`, the postings still
  in progress for triage after the stage; the Activity strip shows "Waiting for triage".
  The `not_evaluated` rows stored before triage ran on every pass stay stored, are in no
  state, are never listed and are never queued.

- **The kept list** (`state` `kept`, the default; #207) is the remaining set: it passed the
  requirements stage (nothing the posting states failed a requirement) and triage did not cut
  it, or the human rescued it. MCP says so and leaves fit beyond that to the client. A posting kept
  because triage failed for good on it is listed with the reason `triage_given_up`;
  `getJobsMode` (triage configured in the profile: a target role or a custom triage
  context) only picks the line above the list. The Jobs nav badge counts this
  view's rows first fetched in the last 24h. `postedSince` (a `YYYY-MM-DD` cutoff the UI computes in the viewer's local days for 1 / 7 / 30, matching the row's "3d ago") bounds `posted_at`; the only
  sort is newest posted. The web's state filter and MCP `list_jobs` list any one state,
  `kept` by default.

- **The state filter.** `getJobPostings` takes `state`: one of the four, evaluated in SQL before paging and count, or `all` (every stored posting, the MCP routes' scope); any other value, and the retired `stage` key, is refused. `getStateCounts` counts each state and `none` (MCP `get_ats_overview`). The worker never reads `overrides`: a posting the human cut is still screened and triaged, and its stored verdict sits under the override. The override is not bound to the posting's content, and `kept` rescues a requirements cut into the kept list. Each row shows the candidate profile version its verdict was judged under (triage's when it completed, else the requirements stage's), and a kept or cut row its reason (`lib/posting-reason.ts`, the one derivation MCP also returns) in one line: "Cut by the requirements stage: degree", "Cut by triage: preference_weak", "Cut by you: Not interested (web)", "Kept by you: Rescued (web)"; a kept row triage kept with no reason code shows none. The detail modal shows the state and the same line. Its list and count query `job_postings` directly and do not run membership scans. Order is `posted_at desc, id desc`. Metadata search is default, and `all_text` adds description search with literal escaped `%`, `_` and `!`. The table and detail modal show source state/check timing; a failed latest attempt does not overwrite the last confirmed state/time, and the column default `unknown` is not shown as a source state. Full JD text is not rendered in the table and remains available to the detail modal through the stored description, without a provider call. `created_at` describes discovery time. Source lifecycle timestamps use a strict calendar/offset-aware validation and invalid values are null (`offset_timestamp_contract.json`). The view is read-only except Mark Applied, Not interested and Rescue; Mark Applied revalidates the exact current view/filter scope (the state included) at the server boundary and keeps duplicate protection and transaction behavior; no display component imports a server action, and `JobsView` wires exactly these (`readonly-dashboard.test.ts`). Pending or failed list requests do not display a previous page as though it matched the current filters.

- **Closure** is `source_state='closed'`, written by `run_expire` (only on an
  unambiguous 404/410 from the board's own per-job endpoint, never on a timeout, bot
  wall, or 5xx), and by absence from 3 consecutive successful board lists (a board
  stopped early is not one). A closed posting is not checked, not triaged, not
  rechecked, and not kept; a later list observation reopens it.

- **Stage gating is strict:** `run_requirements` processes postings in progress with no
  application; `run_expire` only open, unapplied rows from detail sources. A failure in one posting never aborts the batch. An empty
  `candidate` block skips the model call; deterministic location/internship gates still
  run. Provider calls are capped only when a call cap is set (stored or
  `--requirements-call-cap`); with none, success caching and the provider breaker still apply. An
  ingest-gate cut stores its requirements result (including
  `disqualification_reason`) in `requirements_verdicts`, so the cut has its reason.
- **The fetch-time requirements gate runs before confirmation.** `run_fetch` and
  `run_feed` apply the deterministic gate (location, intern, contract) whenever a hard
  requirement is set, whether or not `confirmed_at` is set; the confirmation gate holds
  back only the model stages. A cut made this way is rescued like any other.
- **The stub gate decides which detail calls a pass makes.**
  For `fetch.STUB_GATE_SOURCES` (§7.1 `fetch/`) `run_fetch` hands the adapter a `keep`
  predicate that judges each list stub before its detail call: a title or age miss is
  `drop` (no detail call, never stored), a deterministic requirements miss is `discard`
  (no detail call, stored un-hydrated), anything else `hydrate`. `run_fetch` re-runs both
  filters and the requirements gate on what comes back, so where the stub carries the
  title, location and date its detail would (phenom, icims, a recipe whose
  `detail.fields` sets only `description`) a gated board stores the verdicts an ungated
  one would; a recipe detail field that overwrites `job_title`, `location` or
  `posted_at` is judged on the list value. workday and smartrecruiters honor only
  `drop`. A verdict outside the three hydrates.
- **A posting with no date passes `max_age_days`** and is stored with the scrape day as
  its `posted_at` (§7.1 `fetch/`), so its age counts from the first pass that saw it.
  `max_age_days` is the one age setting: a stored posting is evaluated whatever its age.
- **Each posting is evaluated once.** A stored verdict never leaves its value; a profile
  edit, a content change or a model change re-queues nothing.
- **Concurrent requirements calls never reorder or mis-associate a write.** Every `db.*`
  write stays on the calling thread.
- **`now` is injected** per run (ISO-8601 UTC ms), making the pipeline
  deterministic and testable without a clock or network.

**Feed ingestion** (`run_feed`, optional):

- **A feed is a transport, never a `source`.** Each surfaced listing is resolved to
  its underlying board `(source, slug, external_id)` and ingested under that board's
  source, so dedup on `(source, external_id)` holds across the feed, the watchlist,
  and repeated passes. The resolver's id matches the adapter exactly for
  `lever`/`ashby` (uuid), `greenhouse` (numeric), and `smartrecruiters` (posting id);
  `workday` resolves to the job's `externalPath` and is ingested per-job through the
  CXS detail endpoint (`fetch_one`, like the other detail sources),
  so no board-list keep-filter is involved.
- **A failed download costs the feed, not the pass.** A feed download that raises (a
  timeout, an HTTP error, a body that is not a JSON array of objects) ingests nothing
  this pass and records `download_failed` with its category in the pass record's feed
  tally; the boards, expiry, requirements and triage run as usual, and the next pass
  downloads the feed again.
- **Pre-filter then resolve then keep-only-surfaced.** Listings are gated on
  `active` + `category` keep-list *before* any fetch,
  then by the operator's own `title_filter` / `title_exclude` / `max_age_days`
  through the **same** `fetch.prefilter_postings` `run_fetch` uses — one ingest rule
  for both paths, so they cannot drift apart. Both gates run *before* the resolve,
  the earliest point that saves anything: a refused listing costs no URL resolve, no
  board detail fetch and no requirements call. For a listing that would have *ingested*
  those are one-time costs (`existing_external_ids` prunes it next pass); what recurs every pass is the resolve for whatever
  never lands. A listing the operator's config refuses is dropped outright,
  **not** recorded in `feed_unresolved` (nothing about it is unresolved). The feed's
  own field names are translated first (`_feed_posting_view`): the feed publishes
  `title` where the filter reads `job_title`, and `date_posted` as a **Unix epoch
  int** where the age gate parses an ISO date. Both mistranslations fail *silently*
  and in opposite directions — an unmapped title matches no keep-list, so the feed
  ingests nothing; an unmapped epoch is unparseable, so `max_age_days` never fires —
  which is why the mapping is pinned by tests rather than left implicit. An absent
  or unreadable date keeps the listing, matching the board path.
  **The age gate then runs a second time, on the board's own date.** The pre-resolve
  pass judges the feed's `date_posted` — a proxy, but the only date available while the
  fetch is still avoidable, so that is where the cost is saved; before the upsert,
  `prefilter_postings` re-judges the `posted_at` the board returned, which is the date
  actually stored. The two disagree on evergreen requisitions (a greenhouse req first
  published 13 months ago that Simplify re-lists as fresh), and without the second pass
  a feed row could sit in the DB dated older than `max_age_days` — a guarantee the
  board path makes. Age only on the second pass: the title filters already passed on
  the feed's title, and the detail-fetch-collapse check reads the unfiltered result (an
  all-stale board is not a broken scraper).
  Survivors are grouped by `(source, slug)`, ids already present are skipped, and the
  board is fetched with the existing adapter keeping **only** the surfaced postings
  (a feed company is never ingested in full like a watchlist company). Each kept
  posting is stamped with its resolved `company_slug`. A **raising** board list-fetch
  is distinguished from a genuinely-empty board: the raise records every id that group's
  feed listings surfaced into `feed_unresolved` (`reason="list_fetch_failed"`) instead of
  silently dropping them — mirrors the detail-source failure recording below. A
  surfaced posting the board returned that fails `_valid_posting` (the watchlist's
  validator) is not stored and is recorded as `reason="empty_description"`.
- **Unresolvable listings are recorded, not dropped.** A URL the resolver can't map
  to a supported board+slug (an *unparseable* workday URL, embedded greenhouse,
  unsupported host) is upserted into `feed_unresolved` (`host` + `reason`), keyed on
  `url`. A watchlist record outranks a feed's: it takes the row over, and a feed write to a
  watchlist row refreshes only `updated_at` (run_fetch writes before run_feed in a pass);
  between two feeds the last writer wins. When a later pass successfully (re-)ingests a
  posting for that URL, its `feed_unresolved` row is cleared (`db.delete_unresolved`), so a
  transient board failure doesn't permanently pollute the backlog; any watchlist or
  `empty_description` row is cleared once a board returns that URL with a description. One
  bad board never aborts the batch (per-group try/except, mirroring `run_fetch`).
- **Detail-fetch sources fetch one job per surfaced id.** A source with no public
  board-list endpoint (`fetch.DETAIL_SOURCES`, e.g. `oracle`, `jobvite`) is ingested by
  fetching each surfaced id directly via `fetch_one` (per-id try/except → one bad
  listing skipped), not by listing-then-filtering; its `external_id` is exactly the
  resolved id, so no keep-filter is needed.
- **Silently-broken scrapers are made visible, and the record says which break it was.**
  A detail-fetch failure is recorded in `feed_unresolved` like an unresolvable URL, as a
  row and in the pass record's feed counts (the intake funnel's `unreadable`), rather than
  vanishing into the swallowed per-listing exception — a raise or a `None` as `reason="detail_fetch_failed"` (usually a dead req),
  a posting that came back and failed `_valid_posting` as `reason="empty_description"` (a
  broken parser). Filing both under one string is what made the collapse warning unable to
  say which had happened. A source that resolves ids but keeps none additionally prints a
  collapse warning naming the split. (Canary self-tests and proactive banner alerting are
  deferred — see BACKLOG "Monitoring".) These sources are **feed-only**: they
  cannot enumerate a board, so they are absent from `VALID_SOURCES` (not
  watch-listable).

**Watchlist** (`watched_companies`):

- **DB-owned, single source of truth.** The worker only reads `watched_companies`; the
  web's Sources page and MCP `add_source`/`remove_source` write it. An empty table
  fetches no board and is never refilled. Dedup on `(source, slug)`.
- **Adds and removes are audited.** `addWatchedCompany`/`removeWatchedCompany` write
  an `audit_log` row (actor, full row as JSON) in the same transaction; the Activity tab
  lists them, and the payload keeps what a re-add through MCP needs. The worker never
  reads `audit_log`.
- **MCP never returns a recipe.** `list_sources`, `add_source` and `remove_source`
  (`lib/mcp/`, §7.2) carry `has_recipe` only. The stored row, the `audit_log` payload,
  the web's `getWatchedCompanies` and the loopback, key-scoped `/api/v1/watchlist`
  responses (`POST`, `DELETE`; there is no `GET`) carry it as stored.
- **Each board's last pass is on its row (#231).** `run_fetch` overwrites the eight
  `last_*` columns per board per pass (`db.record_board_health`): `ok` with the figures
  the `[fetch] ... fetched= kept= new= bodyless= detail_failed= desc_median=` line
  prints, or a failed fetch's closed error category with NULL counts, and the pass goes
  on to the next board (PRINCIPLES 6). A board stopped early (phenom past its first
  page) stores what it walked and records the stopping error's category with the
  figures; the web Sources tab shows it as `fetch_failed` (any status but `ok`), though
  its postings were stored. `fetched` is what the board listed (a stub-gate
  board: the stubs the gate judged); `kept` is postings stored with a description — a
  gate cut is stored as a requirements miss and is not counted here, nor is a bodyless
  posting; `new` is how many of the kept were inserted; `detail_failed` is stubs the gate
  passed that came back as nothing (workday and smartrecruiters return nothing for a
  failed or throttled detail GET; a smartrecruiters detail reporting `active: false` is
  not counted; phenom and the `_detail` adapters return the posting
  without a description, which counts as bodyless); `desc_median` is the kept postings'
  median, NULL when none was kept. A failed write of the record itself (a locked DB) is
  logged `health not recorded` and changes nothing else. A `browser` row skipped while
  browser sources are off is recorded `disabled`. One rule reads them as
  `health`, first match: `never_fetched` (status NULL), `disabled`, `fetch_failed`,
  `empty` (listed 0); with nothing kept, `details_failed` if any detail failed, else
  `bodyless` if any came back bodyless, else `kept_zero` (the filters kept none); with
  some kept, `details_failed` or `bodyless` when that cause is over half of what reached
  hydration (kept + bodyless + detail_failed); `teaser` (median under 1500 chars); `ok`
  — in the web (`lib/board-health.ts`, for the Sources tab and MCP `list_sources`) and
  the worker (`db.board_health`, read by its tests), pinned by
  `worker/tests/fixtures/board-health-cases.json` in both suites.
- **Adds are verified where a fetch can run.** MCP `add_source` and onboard-board's
  `add_watched.py` read a known-ATS board's list once and add it only if it lists a
  posting, never making a per-posting detail call. `add_watched.py` runs on the host,
  reads the key from `ATS_API_KEY` or `~/.config/ats-mcp/api-key`, never opens the DB,
  and adds a recipe board unfetched (the skill validates the recipe first). MCP
  `add_source` has the worker daemon read the board (`board_checks`, §7.1) and refuses
  when no answer comes within 40 s. The Sources
  tab's add is not fetched, so its row reads `never_fetched` until the next pass records it.
- **A browser board added while browser sources are off is warned about, not refused
  (#233).** `addWatchedCompany` (Sources tab, `/api/v1/watchlist`, dry run included) reads
  the flag from the latest pass record (`worker_runs.config_json.browser_sources`) and
  returns a `warning` unless that pass recorded it on. Neither the URL form nor
  MCP `add_source` can add a recipe board today, so the caller that sees it is an
  `/api/v1` add with a recipe.

**Web ↔ pipeline seam** (`lib/job-actions.ts`):

- **Posting lists** (`getJobPostings`, `state` ∈ `in_progress`, `kept` (default), `cut`,
  `closed` or `all`; `getStateCounts`; `getJobsMode`). `stage`, `bucket`, `minScore`,
  `cause`, `triageStatus` and the `score` sort are rejected filter keys. Every row carries
  `state` (null when in none), `verdict` (stored), `application_id`, `profile_version` and
  `triage {reasons, override}`.
- **`markJobApplied(id, category, scope, actor?, { date?, createNew? })`** runs in a `$transaction`: when an unlinked application
  matches the posting by `url` or `title` (below) it writes nothing and returns it as `match`,
  unless `createNew`; else it creates the
  application (`status='Applied'`, dated `date`, default today, `category` chosen by the user at apply time from the
  configured vocabulary — free-form, default `Others` when blank — url from `job_url`) and atomically
  sets the posting's `application_id`, which takes it out of every state. Application and
  back-link are created together or not at all.
- **Linking applications to postings** (`lib/application-match.ts`, `lib/link-actions.ts`,
  #241). A suggestion carries `match`, best first: **`url`** same posting URL
  (`urlIdentity`: host and path, plus a fragment and the query values that hold a digit
  and are not tracking parameters: many boards keep the posting id there, where dropping
  it makes hundreds of postings one URL); **`title`** same company and same title,
  normalized (company: case, punctuation and legal suffixes dropped, one name may contain
  the other on word boundaries; title: case, dashes and punctuation, with parentheticals,
  `+` and `#` kept); **`company`** same company, another title: a picker only. Title
  similarity orders `company` matches and is never a match; there is no date gate. Only
  unlinked applications and unlinked postings are matched; `url` and `title` are never
  cut, `company` is (5 per application in the whole list, 50 for one) with the rest
  counted in `more`.
  `linkApplication` (and `job_id` on `addApplication`, in the same transaction) sets
  `application_id` and refuses a missing posting and either side already linked
  elsewhere (`application_id` is unique, so the database refuses it too); the same pair
  again changes nothing.
  **A new application links itself on an exact URL** (`postingsByUrl`, #321). When an
  application is created without a `job_id` (`addApplication`: the web form, `/api/v1`
  and MCP `record_application`; CSV import), and exactly one stored posting has the same
  `urlIdentity` and no application, the two are linked in the creating transaction
  (audited `link`). Two postings with that URL (a feed and a board: dedup is
  `(source, external_id)`), or one already linked to another application, link nothing;
  they stay suggestions. The posting is resolved before the duplicate check, so an
  application linked by URL is checked as one given that `job_id`. `addApplication`
  returns `linked_job_id` (the posting, or null).
  CSV import reads every posting URL once per import, links each added row it can (a
  posting links once, so of two rows with its URL only the first links) and reports
  `linked`; a posting linked elsewhere after that read leaves its row added unlinked, and
  the import goes on. Only creation links: an edit never does.
  `unlinkApplication` (the web Applications table's Unlink) clears the posting's
  `application_id`, audited `unlink`; the posting returns to its state, and nothing links
  the pair again by itself. MCP and `/api/v1` have no unlink.

**Application invariants:**

- **Status is the latest history row.** `applications.status` is the status of the
  application's latest `status_history` row by `timestamp`, ties by `id`, or `Applied`
  when none remains; every status write recomputes it in the same transaction. A
  backdated change is recorded but does not become current unless it is the latest.
- **Creation writes the initial `Applied` row.** `addApplication`, `markJobApplied` and
  CSV import insert an `Applied` row at the start of `date_applied` (`T00:00:00.000Z`,
  clamped to now so a same-day change sorts after it; now when `date_applied` does not
  start `YYYY-MM-DD`); a non-`Applied` creation status
  adds a second row on the same timestamp. The row is dated from `date_applied` at
  creation; a later `date_applied` edit does not move it.
- **Status changes append history.** `updateApplicationStatus` rejects values not
  in `STATUSES`, rejects a no-op (same as the current status), and in one transaction
  inserts a `status_history` row and recomputes the status. Timestamp: a date at
  `T12:00:00Z`, never later than now (so a future date cannot outrank later changes;
  the dialog's date input is capped at today); no date, or today's date (server-local;
  the history dialog sends its today default as no date), is now, so same-day changes
  order by when they were made.
  It returns `{ status, recorded }`: the current status after the write and the one
  requested. The UI says when they differ; `/api/v1` and MCP return both.
- **Duplicate = same normalized company and title** (`duplicateKey`, the #241 normalizers,
  equality, no containment), unless both applications have a posting: then the posting is
  the identity, and a posting links once. `addApplication` and an `updateApplicationDetails`
  that changes the key check it (`findDuplicate`) and reject, naming the existing id; CSV
  import, whose rows have no posting, skips. `markJobApplied` offers an
  unlinked application with the same names as its `match` and, with `createNew`, records
  another; a name with no letters or digits never matches by name, so there,
  without `createNew`, it rejects the duplicate.
  A company or title with no letters or digits is compared as written, trimmed. Check and
  write share a `$transaction`, closing the TOCTOU window. There is no DB-level `@@unique` on the pair
  (two applications to different postings may share it); dedup is enforced entirely in application code.
- **`deleteHistoryItem`** deletes the row and recomputes the status by the same rule
  in one `$transaction`.
- **`deleteApplication` frees its posting.** The cascade deletes the history and nulls
  `job_postings.application_id`, so the linked posting returns to the state its stored
  facts give it and `markJobApplied` can mark it again.
- **Every application write is audited.** Create (`addApplication`, `markJobApplied`, CSV import),
  detail edit, status change, history-item delete and delete each take an `actor`
  (`web` | `mcp`) and write one `audit_log` row (`entity='applications'`, `entity_id` =
  application id) in the same transaction: action `add` (payload: the row), `update` /
  `status` / `remove_history` (`{before, after}`, plus `history` or `removed` for the
  history row), `remove` (the row with its `status_history` and `job_posting_ids`), `link` and `unlink` (the row and the posting as it was). CSV
  import audits one `add` (actor `web`) per imported row. A rejected write writes none.
- **KPIs** (`getKPIs`): `total` = every application; `active` = not Offer / Accepted /
  Rejected / Withdrew and the latest status-history date (else `date_applied`) within
  60 days, so a silent application drops out (not `last_updated`, the write stamp); `screening`, `interviewing`, `rejected`; `offer`
  counts Offer + Accepted.
- **CSV import** requires columns `company_name, job_title, date_applied`; a pre-#205
  status name is mapped through `LEGACY_STATUS_MAP`; other unknown
  `status`/`category` values fall back to `Applied`/`Others`; duplicates of stored or
  earlier rows are skipped (reported in `{added, linked, skipped, errors}`; `linked` counts
  the rows linked by URL, above).
  The per-row loop runs in **chunked** `$transaction`s (100 rows each), so a large
  import doesn't hold SQLite's single write lock long enough to starve a concurrent
  worker pass; a mid-import DB error rolls back only the current chunk, and re-import is
  idempotent (the duplicate check above) so it completes the rest; of two exported applications
  with the same company and title, each linked to its own posting, only one is imported
  into an empty table (the CSV carries no posting). Import also
  **reverses the export formula-injection guard** — it strips a leading `'` that precedes
  a formula-lead char (`= + - @`, tab, CR) — so an export→import round-trip is lossless.
  Per-row validation `continue`s (missing field, duplicate) are unaffected.

**MCP key scope** (§7.2 `lib/mcp/`): a read key reaches no write path. Its session
registers no write tool and no write prompt (its one prompt, `daily_brief`, calls read
tools only), so a write tool name is unknown to it and a call writes nothing; a `read_write` key's session lists the write tools. The guarantee is
code, not the connection: both scopes use the web's read-write Prisma client.

**Cross-service data invariant:** the schema is owned solely by Prisma; the worker
reads/writes rows but issues **no DDL**. The worker's test fixture
(`apps/worker/tests/fixtures/schema.sql`) is kept in sync with `schema.prisma` by a
CI guard (`tools/check_schema_drift.mjs`, `make check-schema`).

**One worker per database under compose:** the `worker` and `schema` services start only
under the compose profile `worker`; `web` and `autoheal` carry no profile. A root `.env`
without `COMPOSE_PROFILES=worker` therefore starts no worker, so a host that runs the
worker natively never gets a second one from `docker compose up`. Every service mounts
`./db` as a directory.

**Failure handling and recovery limits:**

- **A stored verdict is final for the worker.** Nothing re-queues it. A cut is rescued
  by an override, not by re-evaluation: `kept` over a `cut` verdict makes the posting's
  state `kept` ("The posting state" above). It is set
  through MCP `override_job`, `POST /api/v1/jobs/{id}/override`, or the web's Rescue on a
  cut row. The web's state filter and MCP `list_jobs(state=cut)` list every cut with its
  reason; the Activity intake funnel counts cuts by reason.
- **A provider failure is not a verdict, and a dead provider circuit-breaks the
  requirements stage.** A failed call is stored as a retryable `provider_error` with a closed
  category, and the posting stays pending: it is retried oldest-attempt-first on a later
  pass, with no attempt limit (triage's attempt limit is "Triage outcomes" above). A
  **deterministic** gate (location, intern, contract) that disqualified the posting still
  stands. A `_BackendBreaker` (`_BREAKER_LIMIT` provider errors with zero successes)
  stops the requirements stage's provider calls for the pass; one success disarms it. **A backend that fails by answering blindly counts the
  same as one that raises** — a non-dict, or a dict with no `screen` object, is a
  provider error ([STAGES](STAGES.md) section 3.6). `extract=None` (backend `none`) is **not** a provider
  error — there is no provider, and the deterministic gates run alone. (PRINCIPLES
  "the four kinds of uncertainty" — circuit break.)

- **Wall-clock slots systematically collide with the operator's habits, and the lock
  skips rather than queues.** Passes land on fixed wall-clock slots
  (every pass interval from 00:00: 00:00/04:00/08:00... at 4), not at launch time + N. An operator who habitually
  runs `--once` at 08:00 will therefore kill the 08:00 *scheduled* pass every single day
  — `pass_lock` refuses the second one outright, and a skipped slot is not made up. A
  hand pass started less than min(1h, half the interval) before a slot takes that slot
  too (`slot_taken`); a hand `--fetch-only` pass never takes an evaluating daemon's slot. This
  is accepted, not a defect: jitter would reintroduce exactly the drift wall-clock slots
  exist to remove. The mitigation is visibility — the skip logs at `WARNING` — and the
  workaround is to hand-run off the slot times.

- **Two pipeline passes never overlap on the same database.** The guard is keyed on the
  `resolve()`d `--db` path (`<db>.pass.lock`, beside the DB), which is the resource it
  actually protects: that DB plus its provider accounts. A lock keyed on
  `tempfile.gettempdir()` does not hold — a daemon under cron or a systemd unit with
  `PrivateTmp=yes` resolves a *different* temp dir than an interactive shell that
  exports `TMPDIR`, so both would acquire it and double-spend on the same DB. Keying on
  the DB also lets two checkouts pointed at two DBs run at once. `resolve()` is load-bearing: the guard is void the moment two
  passes name the same file differently, for example through a symlink or a relative
  path. APScheduler's `max_instances=1`
  stops the scheduler overlapping *itself* (a long pass makes the next firing skip), but
  not a hand-run pass landing inside a scheduled one — likelier the higher the cadence.
  A duplicated pass re-spends provider quota. `run.pass_lock` wraps
  the whole pass in a non-blocking exclusive `flock`. It is an `flock`, not a PID file,
  because that makes **staleness self-solving**: the kernel drops the lock when the
  holder dies, so a host killed mid-pass leaves a file the next pass takes immediately —
  no operator deleting anything, no guessing whether a recorded pid was reused. Release
  therefore covers every exit — normal return, exception, SIGINT (the `finally` runs),
  SIGTERM/SIGKILL (the kernel). The file is truncated and rewritten with the holder's
  pid so a refusal can name it, and is **never unlinked** (unlinking races: a second
  process can end up holding a lock on an inode no longer at that path). A refused pass
  is non-destructive and total — it neither queues, blocks, nor partially runs: `--once`
  raises `SystemExit` with the message (non-zero, before any fetch or provider call), a
  scheduled firing logs one `logging.WARNING` and waits for the next slot.
  `_run_scheduler` installs the handler that record wants (`basicConfig`, INFO,
  timestamped) in the daemon branch only, so a bare import still configures nothing.

**Unenforced clause (asserted, not checked).** One contract-flavored claim has no
deterministic gate; treat it as an *intention backed by the human in the loop*, not a
guarantee:

- **Hard-constraint checks**: work authorization is **retrieve-then-classify**
  (**D1**, [STAGES](STAGES.md) section 3.7.2) — CODE retrieves the `sponsor` sentences, the model only labels them,
  so it cannot supply text and hallucination cannot disqualify by construction. It is
  **gated** by hand: `make eval-requirements` measures 0 false disqualifications over 21 labeled
  live rows (2026-07-28). What stays unenforced is **recall** — the `sponsor`-only
  vocabulary gives up bars phrased without that word, deliberately, and each is a miss
  that keeps the posting for triage or the human; **clearance** remains an LLM *semantic* extraction with a
  code check, floored on JD evidence (`CLEARANCE_TOKENS` over description + title,
  [STAGES](STAGES.md) section 3.7.3) so an ungrounded `requires_clearance` cannot discard — the residual is a
  **miss**: a clearance bar phrased in none of those words keeps the posting.
  The stored `disqualification_reason` says why; a wrong discard is rescued by an
  override ("Failure handling and recovery limits").
- **Location** (`location_verdict`, **D2**, [STAGES](STAGES.md) section 3.7.4) errs toward keep. It is **gated** in CI:
  `test_location.py` measures **0 false discards** across all 1,611 distinct location
  strings in the live DB, in CI, against a committed corpus whose labels come from an
  independent oracle rather than the code under test. What stays unenforced is the
  *residual leak*, pinned at 6 strings / 14 rows rather than driven to zero: a city whose
  highest-population bearer is foreign still discards when the posting meant a smaller US
  namesake ("Manchester" → GB, though Manchester NH exists; real boards append the state,
  which the US-state guard keeps), and a string the gazetteer cannot resolve still keeps.
  A discard is stored with its `disqualification_reason` and rescued by an override.

**Runtime settings** (§7.1 `run.py`): read at the start of every pass, so a change
needs no restart. A stored value beats a flag and a flag beats the default; a stored key
reaches only the base URL it was stored for. A metered stage that runs with no cap is
named every pass. The web refuses to save a combination a pass would fail on, and
changing a provider's base URL clears its key in the same write. A key is write-only: no
web read, route, MCP read, pass record or audit row carries it.

**Pass record** (`worker_runs`, §8): every pass that reaches the database leaves
exactly one row, inserted as its first write. Three failures come before that insert and
leave none: `run_once`'s argument checks, `db.connect`, and a database with no
`worker_runs` table. A failed daemon startup check leaves a `failed` row too. A pass
whose provider backend fails on every call, or whose feed download fails, still finishes `ok`, with the failures counted
by closed category; a pass that raises is marked `failed` at once with its category
(`profile_invalid`, `settings_invalid`, else `crashed`); a killed
pass stays `running` and the next pass marks it `failed` / `abandoned`. The recorded config never contains a secret.
A stored provider key appears in no web or MCP read, pass record or audit row. The Activity strip
reads the pass record, not posting timestamps: a `failed` row newer than the last `ok`
one (named by its `error_category`, even while a newer pass runs), a `running` row older
than the pass interval, or no pass within the interval is shown as a problem. A killed
pass still reads `running` until the next pass starts or the interval elapses. The
tallies use the glossary's words: the requirements gate's cuts at fetch are `cut` and
`cut_by_reason` (per failed check), a feed's `cut`, triage's verdicts `kept` and `cut`;
the requirements stage's tally (`counts_json`) and config (`config_json`) sit under
`requirements`, as its checks do in `requirements_verdicts.result_json` (evaluator version
`requirements-v1`, fallback error category `requirements_error`).
Records written before #320 are rewritten once by `apps/web/prisma/migrate-pass-record-320.mjs`,
and rows written before #360 by `apps/web/prisma/migrate-requirements-key-360.mjs` (each a
dry run by default, `--apply`, safe to re-run); no reader knows the old keys.

**Intake funnel** (#248; web `lib/intake-funnel.ts` on the Activity page, MCP
`get_ats_overview.intake_funnel`, one rule in both, pinned by
`worker/tests/fixtures/intake-funnel-cases.json`): for the latest pass and the passes
started in the last 7 days, stages `dropped` (scope: `title`, `age`, `feed_gate` = the
feed's own inactive/category gate), `new` (`already_stored`, `duplicate` in the feed, `unreadable`, `closed`, `unaccounted`), `in_progress` (`in_progress`,
`not_evaluated`), `cut` (`requirements`, `triage`, `human`, with `checks`: the
requirements cuts' failed checks, a posting can fail several), `closed` (`closed`,
`applied`), then `open`. Each stage has `input`, `reasons` and `output`; it takes the sum
of its reasons, and its input is the previous stage's output. The first two come from the
pass record; the rest are the current states (§9 "The posting state") of the postings
those passes inserted (`created_at` = the pass's `started_at`): `not_evaluated` is no
state without an application, a `cut` is counted under its reason's `by`
(`lib/posting-reason.ts`, as MCP reports it), `applied` is no state with an application,
and `open` is the `kept` ones: for a single pass, the remaining set it stored. A pass counts once it
recorded both `fetch` and `feed`; `passes_without_intake` counts the other finished ones.
A stored listing is counted again by every pass that lists it. `unaccounted` is what a
record leaves unexplained; records without the `already_stored` tally have one.

### Invariant → test traceability

One row per section 9 invariant and one test per row: `path::name` is a pytest
function or a jest test title. **(no test)** marks an invariant no automated check
covers; it rests on review or on the human in the loop. `make check-traceability`
(CI) fails when a named test does not exist or is skipped, so a renamed, deleted or
skipped test fails here. A row whose invariant changes is rewritten in the commit that
changes it.

| Invariant | Test |
|---|---|
| A fetch-time gate miss is stored as a cut with its requirements result and makes no model call | `apps/worker/tests/test_pipeline.py::test_run_fetch_stores_a_location_miss_as_a_requirements_discard` |
| A watchlist miss and a feed miss of one posting are stored identically | `apps/worker/tests/test_feed_pipeline.py::test_a_watchlist_and_a_feed_location_miss_are_stored_identically` |
| The fetch-time requirements gate cuts newly fetched postings before the profile is confirmed | (no test) |
| No model stage runs before the profile is confirmed | `apps/worker/tests/test_evaluate_once.py::test_nothing_is_spent_before_the_profile_is_confirmed` |
| Before confirmation the pending postings get a dry run of the gate, not a cut | `apps/worker/tests/test_evaluate_once.py::test_before_confirmation_the_gate_is_previewed_not_applied` |
| A requirements cut is the verdict `cut` with the profile version it ran under; a pass leaves the posting pending | `apps/worker/tests/test_requirements_pipeline.py::test_a_finished_requirements_cuts_and_leaves_a_pass_for_triage` |
| Triage outcomes: a, b and c, a requirements cut and a closed posting, as one transition table | `apps/worker/tests/test_evaluation_model.py::test_transition_table` |
| A requirements pass alone is never a verdict | `apps/worker/tests/test_evaluation_model.py::test_a_requirements_pass_alone_is_never_a_verdict` |
| Triage that cannot run on a pass leaves its postings in progress, counted in the pass record | `apps/worker/tests/test_evaluate_once.py::test_a_pass_whose_triage_cannot_run_keeps_nothing_and_counts_the_wait` |
| A default provider of `none` still collects; triage is skipped and its postings wait | `apps/worker/tests/test_evaluate_once.py::test_a_default_provider_of_none_still_collects_and_leaves_triage_waiting` |
| A posting the caps never reach counts no triage attempt | `apps/worker/tests/test_evaluation_model.py::test_a_deferred_posting_counts_no_attempt` |
| A failure at the tail of the triage queue counts no attempt and waits | `apps/worker/tests/test_evaluation_model.py::test_a_lone_failure_at_the_tail_counts_nothing_and_waits` |
| A provider outage, before or after a verdict, counts no triage attempt; a breaker-long run of failures stops the stage and counts none | `apps/worker/tests/test_evaluation_model.py::test_a_failure_run_as_long_as_the_breaker_stops_the_stage_after_a_verdict` |
| Only a status that points at the request counts as the posting's attempt | `apps/worker/tests/test_triage.py::test_client_failures_map_to_closed_categories` |
| A profile too large for any request skips triage before any call | `apps/worker/tests/test_triage.py::test_a_profile_too_large_for_any_request_skips_triage_and_counts_nothing` |
| The daemon refuses to start on a schema it does not write: without `failed_attempts`, or in the shape before #318 | `apps/worker/tests/test_worker_runs.py::test_the_daemon_refuses_to_start_on_a_schema_it_does_not_write` |
| A pass on the shape before #318 fails before its first write | `apps/worker/tests/test_worker_runs.py::test_a_pass_on_the_shape_before_318_writes_nothing` |
| An oversized triage request keeps the posting at once with the reason | `apps/worker/tests/test_triage.py::test_an_oversized_request_is_kept_at_once_with_the_reason` |
| Both stages take every pending posting, whatever its age; nothing ages out | `apps/worker/tests/test_evaluate_once.py::test_an_old_posting_is_evaluated_and_nothing_ages_out` |
| The removed `--triage` flag refuses the start and says to drop it | `apps/worker/tests/test_triage.py::test_the_removed_triage_flag_refuses_the_start_and_says_to_drop_it` |
| The Activity strip counts the postings waiting for triage | `apps/web/src/__tests__/activity.int.test.ts::the status strip counts the postings waiting for triage and the old never-evaluated rows (#317)` |
| Setup is not complete without triage | `apps/web/src/__tests__/setup.int.test.ts::setup is complete once the default provider, requirements, triage, a board, a posting and the confirmation exist; the AI client is optional` |
| A profile edit re-queues nothing | `apps/worker/tests/test_evaluate_once.py::test_editing_the_profile_requeues_nothing` |
| A completed triage `kept` or `cut` is the verdict and touches nothing else | `apps/worker/tests/test_triage.py::test_run_triage_persists_verdicts_and_leaves_lifecycle_alone` |
| Triage skips only on a weak preference or a YOE skip key | `apps/worker/tests/test_triage.py::test_decide_skips_only_weak_preference_or_three_plus_years` |
| A result is saved only while its posting is still in progress with no application | `apps/worker/tests/test_requirements_pipeline.py::test_requirements_result_is_not_saved_if_lifecycle_changes_during_provider_call` |
| Concurrent requirements calls write on the calling thread | `apps/worker/tests/test_requirements_pipeline.py::test_requirements_saves_sample_clock_after_each_result_on_the_db_thread` |
| `now` is injected per run | (no test) |
| The stub gate drops a title or age miss and cuts a requirements miss | `apps/worker/tests/test_pipeline.py::test_run_fetch_keep_predicate_classifies_stubs` |
| A dropped stub costs no detail call | `apps/worker/tests/test_fetch_new.py::test_workday_stub_gate_skips_the_dropped_detail_call` |
| Where the stub carries what its detail would, a stub-gated board stores the verdicts an ungated one would | `apps/worker/tests/test_pipeline.py::test_run_fetch_gated_batch_matches_the_ungated_statuses` |
| workday honors only `drop`: a `discard` hydrates rather than storing a stub | `apps/worker/tests/test_fetch_new.py::test_workday_stub_gate_hydrates_a_discard_instead_of_storing_it` |
| A stub-gate verdict outside the three hydrates | `apps/worker/tests/test_phenom.py::test_stub_gate_fails_open_on_an_unknown_verdict` |
| A posting with no date is stored with the scrape day as `posted_at` | `apps/worker/tests/test_db.py::test_upsert_falls_back_to_scrape_date_when_no_posted_at` |
| With no hard requirement the requirements stage makes no model call | `apps/worker/tests/test_run.py::test_run_once_empty_candidate_skips_requirements` |
| Provider calls are capped per pass, errors retried oldest first after fresh work | `apps/worker/tests/test_requirements_pipeline.py::test_provider_cap_counts_failures_and_errors_retry_oldest_first` |
| Only a 404 or 410 closes a per-listing posting | `apps/worker/tests/test_pipeline.py::test_run_expire_closes_gone_listings_at_the_source` |
| Every other recheck outcome is inconclusive and leaves the posting live | `apps/worker/tests/test_pipeline.py::test_run_expire_keeps_row_on_any_non_gone_error` |
| The third consecutive successful, non-empty list without an id closes it | `apps/worker/tests/test_closure.py::test_dropped_id_closes_after_third_successful_pass_not_second` |
| A failed or empty list never counts toward absence | `apps/worker/tests/test_closure.py::test_failed_and_empty_fetches_do_not_advance_the_count` |
| A list from a board stopped early never counts toward absence | `apps/worker/tests/test_closure.py::test_a_board_stopped_early_counts_no_absence` |
| A relisted posting reopens | `apps/worker/tests/test_closure.py::test_relisting_resets_the_count_and_reopens` |
| Sources whose list can be short without raising never close by absence | `apps/worker/tests/test_closure.py::test_sources_without_a_complete_id_list_never_close_by_absence` |
| A closed posting leaves the requirements stage and triage queues | `apps/worker/tests/test_closure.py::test_closed_rows_leave_the_requirements_and_triage_queues` |
| An explicitly inactive SmartRecruiters detail does not reopen a closed posting | `apps/worker/tests/test_feed_pipeline.py::test_run_fetch_does_not_reopen_closed_smartrecruiters_row_from_inactive_detail` |
| One derivation gives each posting its state: no state with an application or never evaluated, then closed, then the override, then the verdict | `apps/web/src/__tests__/posting-state.int.test.ts::every row reports its state` |
| Each state's list, its count and the default (`kept`) agree | `apps/web/src/__tests__/posting-state.int.test.ts::each state lists exactly its cases, the counts agree, and kept is the default` |
| `kept` rescues a requirements cut into the kept list, and survives a content change | `apps/web/src/__tests__/posting-state.int.test.ts::a requirements cut rescued by kept enters the kept list and the badge` |
| A posting marked applied leaves every state | `apps/web/src/__tests__/posting-state.int.test.ts::mark applied is limited to the view that offered it, and the posting leaves every state` |
| The worker never reads `overrides` | (no test) |
| Each row shows the profile version its verdict was judged under | `apps/web/src/__tests__/posting-state.int.test.ts::each row shows the profile version its verdict was judged under` |
| Retired stages, states and filter keys are rejected | `apps/web/src/__tests__/posting-state.int.test.ts::the filter rejects retired stages and keys` |
| The #318 migration dry run reports every transition and writes nothing | `apps/web/src/__tests__/migrate-one-state.int.test.ts::dry run reports every transition and writes nothing` |
| The #318 migration keeps every row and leaves nothing for the schema push | `apps/web/src/__tests__/migrate-one-state.int.test.ts::applies once: values, renames, every row kept, and the schema push changes nothing` |
| The #318 migration is idempotent | `apps/web/src/__tests__/migrate-one-state.int.test.ts::is idempotent: a second run changes nothing` |
| The #318 migration refuses a legacy `removed` or `expired` posting the derivation would bring back | `apps/web/src/__tests__/migrate-one-state.int.test.ts::refuses a legacy removed or expired posting that would come back, and writes nothing` |
| The #318 migration refuses while a pass runs, also when given a symlink to the database; it checks again inside the write transaction | `apps/web/src/__tests__/migrate-one-state.int.test.ts::refuses while a pass holds the pass lock` |
| The Jobs view writes only Mark Applied, Not interested and Rescue | `apps/web/src/__tests__/readonly-dashboard.test.ts::the Jobs view wires only reads, Mark Applied, Not interested and Rescue from the job actions` |
| The web lists every state; a cut shows its reason; Rescue and Undo | `apps/web/e2e/discovered.spec.ts::the state filter lists every state; a cut shows its reason; Rescue and Undo` |
| Mark Applied revalidates the view it was offered from | `apps/web/src/__tests__/inventory-contract.int.test.ts::Mark Applied validates the exact view/filter scope it was offered from` |
| The list is ordered by `posted_at` desc, then id desc | `apps/web/src/__tests__/actions.int.test.ts::getJobPostings sorts newest posted only` |
| A link is refused, not re-pointed | `apps/web/src/__tests__/link.int.test.ts::a link is refused, not re-pointed, and the same pair twice changes nothing` |
| A feed ingests only the surfaced ids, under the board's source | `apps/worker/tests/test_feed_pipeline.py::test_run_feed_keeps_only_surfaced_ids_and_records_unresolved` |
| A failed feed download costs the feed, not the pass | `apps/worker/tests/test_worker_runs.py::test_a_failed_feed_download_is_recorded_and_the_pass_goes_on` |
| The scope filter runs before the resolve | `apps/worker/tests/test_feed_pipeline.py::test_run_feed_drops_a_title_excluded_listing_before_it_costs_anything` |
| The feed's epoch date is translated before the age gate | `apps/worker/tests/test_feed_pipeline.py::test_run_feed_age_gates_on_the_feeds_epoch_date` |
| The age gate runs again on the board's date | `apps/worker/tests/test_feed_pipeline.py::test_run_feed_re_gates_on_the_boards_date_not_the_feeds` |
| An unresolved record clears once the posting is ingested | `apps/worker/tests/test_feed_pipeline.py::test_run_feed_clears_stale_unresolved_row_on_successful_reingest` |
| A watchlist record outranks a feed's | `apps/worker/tests/test_watchlist_db.py::test_a_watchlist_finding_takes_over_a_feed_row` |
| A failing feed board is isolated | `apps/worker/tests/test_feed_pipeline.py::test_run_feed_isolates_a_failing_board` |
| A detail posting that fails validation is recorded as `empty_description` | `apps/worker/tests/test_feed_pipeline.py::test_run_feed_detail_records_invalid_posting` |
| An empty watchlist stays empty, and no profile is written, with a `config.yaml` beside the worker | `apps/worker/tests/test_run.py::test_a_config_yaml_beside_the_worker_seeds_nothing` |
| Adds and removes are audited with the full row | `apps/web/src/__tests__/api-v1.int.test.ts::watchlist add and remove are audited with the full row and actor=mcp` |
| MCP `list_sources` returns a recipe only as `has_recipe` | `apps/web/src/__tests__/mcp.int.test.ts::sources, profile, setup status and link suggestions read through the web actions` |
| MCP `add_source` and `remove_source` return a recipe only as `has_recipe` | `apps/web/src/__tests__/mcp-write.int.test.ts::add_source adds a board only after the worker verified it; remove_source returns the row` |
| Secret URL query values are redacted in a URL that parses and in one that does not, percent-encoded keys included | `apps/web/src/lib/__tests__/sanitize-url.test.ts::sanitizeUrl redacts secret query values in a URL that parses and in one that does not, percent-encoded keys included` |
| A failing board records its category and the pass goes on | `apps/worker/tests/test_pipeline.py::test_a_failing_board_records_its_error_category_and_the_pass_goes_on` |
| A board stopped early keeps what it walked and records the stopping error's category | `apps/worker/tests/test_phenom.py::test_a_long_retry_after_keeps_the_walked_pages_and_records_the_error` |
| Board health is one rule in worker and web (shared fixture) | `apps/worker/tests/test_pipeline.py::test_board_health_follows_the_cases_the_web_reads` |
| The web's MCP `add_source` refuses a board the worker's check cannot verify, or that no worker answers | `apps/web/src/__tests__/mcp-write.int.test.ts::add_source refuses, adding nothing, when no worker answers the board check` |
| The daemon answers a board check with `verify_board`'s reason, once | `apps/worker/tests/test_board_check.py::test_a_recent_request_is_answered_with_the_verify_board_reason` |
| A web add is not fetched until the next pass | `apps/web/src/__tests__/watchlist.int.test.ts::a board just added is never fetched until a worker pass records it` |
| A browser board add warns unless the latest pass had browser sources on | `apps/web/src/__tests__/api-v1.int.test.ts::adding a browser board warns unless the latest pass recorded browser sources on (#233)` |
| Mark Applied creates the application and the back-link together | `apps/web/src/__tests__/actions.int.test.ts::markJobApplied creates the application and links the posting` |
| Mark Applied offers a matching unlinked application and writes nothing | `apps/web/src/__tests__/link.int.test.ts::mark applied offers the matching application instead of failing, and writes nothing` |
| Link suggestions are `url`, `title`, `company` and write nothing | `apps/web/src/__tests__/link.int.test.ts::suggestions for one application: url, title, company, best first, writing nothing` |
| A new application links itself on an exact URL; an unlink survives an edit | `apps/web/src/__tests__/link.int.test.ts::the web form links a new application to the one posting with its URL; unlink holds through an edit` |
| No URL link when two postings share the URL or the posting is linked | `apps/web/src/__tests__/link.int.test.ts::no link when two postings share the URL, when the one posting is linked, or with no URL match` |
| MCP `record_application` links on an exact URL | `apps/web/src/__tests__/mcp-write.int.test.ts::record_application links to the one stored posting with its URL (#321)` |
| CSV import links by URL with one posting lookup and reports `linked` | `apps/web/src/__tests__/link.int.test.ts::a CSV import links each row with exactly one URL match, with one posting lookup, and counts them` |
| A stale CSV URL lookup never fails a row | `apps/web/src/__tests__/link.int.test.ts::a CSV row whose posting was linked after the lookup is added unlinked; the import goes on` |
| A URL-linked application is duplicate-checked as a linked one | `apps/web/src/__tests__/link.int.test.ts::a URL-linked application is checked for duplicates as one given its job_id` |
| Status is the latest history row; a backdated change is not current | `apps/web/src/__tests__/actions.int.test.ts::a backdated status change does not become current; deleting either row recomputes` |
| Creation writes the initial `Applied` row | `apps/web/src/__tests__/actions.int.test.ts::addApplication writes the initial Applied row dated date_applied` |
| A status outside `STATUSES` is rejected | `apps/web/src/__tests__/actions.int.test.ts::updateApplicationStatus rejects an invalid status` |
| A duplicate is the same normalized names unless both have a posting | `apps/web/src/__tests__/duplicate-check.int.test.ts::same company and title, linked to two different postings, is allowed; the same posting twice is not` |
| `deleteHistoryItem` recomputes the status in one transaction | `apps/web/src/__tests__/actions.int.test.ts::deleteHistoryItem atomically deletes and recomputes status` |
| `deleteApplication` frees its postings | `apps/web/src/__tests__/application-audit.int.test.ts::deleting an application unlinks its posting, so markJobApplied succeeds again` |
| Every application write leaves one audit row | `apps/web/src/__tests__/application-audit.int.test.ts::UI writes: each of the five leaves one audit row, actor=web, with before/after` |
| A rejected write leaves no audit row | `apps/web/src/__tests__/application-audit.int.test.ts::a rejected write is not audited` |
| KPI buckets and the 60-day active window | `apps/web/src/__tests__/actions.int.test.ts::getKPIs aggregates all status buckets and the 60-day active window` |
| CSV import runs in chunked transactions | `apps/web/src/__tests__/actions.int.test.ts::importApplicationsCSV handles a >100-row import spanning two chunk transactions` |
| A read key reaches no MCP write path; a `read_write` key lists the write tools | `apps/web/src/__tests__/mcp-write.int.test.ts::a read_write key lists the write tools; a read key lists none and its write call writes nothing` |
| A read key's one prompt is `daily_brief`, which pages the remaining set with `list_jobs` | `apps/web/src/__tests__/mcp.int.test.ts::a read key serves the daily_brief example prompt, which reads the remaining set through list_jobs` |
| The worker's SQL fixture matches `schema.prisma` | `apps/worker/tests/test_schema_sync.py::test_schema_sql_matches_prisma_models` |
| The worker issues no DDL | (no test) |
| A provider failure stores a fixed category, never the exception text | `apps/worker/tests/test_requirements_pipeline.py::test_provider_exception_text_is_not_persisted` |
| A blind response is a provider error, not a verdict | `apps/worker/tests/test_requirements.py::test_a_blind_response_is_a_provider_error_not_a_verdict` |
| A provider error never discards on the sponsorship phrase floor | `apps/worker/tests/test_requirements.py::test_a_provider_error_never_disqualifies_on_the_sponsorship_phrase_floor` |
| A dead triage provider trips the breaker | `apps/worker/tests/test_triage.py::test_run_triage_breaker_trips_on_a_dead_backend` |
| MCP sets and clears an override | `apps/web/src/__tests__/mcp-write.int.test.ts::override_job sets and clears through the action` |
| MCP `list_jobs` with no argument is the remaining set: kept, open, no application | `apps/web/src/__tests__/mcp.int.test.ts::list_jobs with no argument is the remaining set: kept, open, not applied, newest posted first` |
| MCP lists every cut with its reason in one call | `apps/web/src/__tests__/mcp.int.test.ts::list_jobs(state=cut) is every cut with its reason, in one call` |
| A second pass on one database is refused, never queued | `apps/worker/tests/test_run.py::test_a_second_pass_is_refused_while_the_first_holds_the_lock` |
| Compose starts the worker only under the profile `worker`, and mounts `./db` as a directory | `apps/worker/tests/test_compose.py::test_compose_starts_the_worker_only_under_its_profile` |
| The pass lock is keyed on the resolved database path | `apps/worker/tests/test_run.py::test_the_lock_is_keyed_on_the_db_not_on_the_temp_dir` |
| A retired environment name stops the worker before any pass and names its replacement | `apps/worker/tests/test_run.py::test_a_retired_environment_name_refuses_startup_and_names_the_new_one` |
| A renamed flag is refused and names its new name | `apps/worker/tests/test_run.py::test_a_renamed_flag_is_refused_and_names_its_new_name` |
| A refused scheduled pass skips its slot and stays scheduled | `apps/worker/tests/test_run.py::test_a_scheduled_pass_skips_the_slot_instead_of_dying` |
| Wall-clock slots are evenly spaced and tile the day | `apps/worker/tests/test_run.py::test_the_schedule_is_evenly_spaced_wall_clock_slots` |
| A daemon start with no pass record runs a pass at launch | `apps/worker/tests/test_run.py::test_a_daemon_start_with_no_pass_record_runs_a_pass_at_launch` |
| A daemon start within an interval of the last pass waits for the slots | `apps/worker/tests/test_run.py::test_a_daemon_start_soon_after_a_pass_waits_for_the_slots` |
| A pass that failed before any work does not hold back the next slot | `apps/worker/tests/test_worker_runs.py::test_a_settings_invalid_launch_pass_does_not_skip_the_next_slot` |
| Confirming the profile runs one pass at the next hourly tick | `apps/worker/tests/test_worker_runs.py::test_confirming_the_profile_runs_one_pass_at_the_next_tick` |
| An off-slot tick runs a pass only while no counted pass exists | `apps/worker/tests/test_run.py::test_an_off_slot_tick_runs_a_pass_only_while_no_counted_pass_exists` |
| Before the first counted pass an off-slot tick runs a pass once the failure is fixed; a not-counted one fetches nothing | `apps/worker/tests/test_worker_runs.py::test_a_tick_runs_a_pass_until_the_first_counted_one` |
| A board added after the first pass is fetched at the next tick, once | `apps/worker/tests/test_worker_runs.py::test_a_board_added_after_the_first_pass_is_fetched_at_the_next_tick` |
| A stored posting ends the first-fetch rule | `apps/worker/tests/test_worker_runs.py::test_a_stored_posting_ends_the_first_fetch_rule` |
| A board whose first fetch fails is not retried at every tick | `apps/worker/tests/test_worker_runs.py::test_a_board_whose_first_fetch_fails_is_not_retried_hourly` |
| A pass killed before reaching a board does not re-run the first fetch at every tick | `apps/worker/tests/test_worker_runs.py::test_a_pass_killed_mid_fetch_does_not_rerun_the_first_fetch_hourly` |
| A repeated `settings_invalid` failure is recorded once, not at every off-slot tick | `apps/worker/tests/test_worker_runs.py::test_a_tick_records_a_repeated_settings_failure_once` |
| A malformed pass start time at launch runs no pass and is logged; the daemon stays up | `apps/worker/tests/test_worker_runs.py::test_a_malformed_pass_start_at_launch_runs_no_pass_and_the_daemon_stays_up` |
| A malformed pass start or confirmation time at a tick runs no pass and is logged | `apps/worker/tests/test_worker_runs.py::test_a_malformed_stored_time_at_a_tick_runs_no_pass_and_says_so` |
| A repeated `profile_invalid` failure is recorded once, not at every off-slot tick | `apps/worker/tests/test_worker_runs.py::test_a_tick_records_a_repeated_profile_failure_once` |
| A launch just before a slot runs one pass, not two | `apps/worker/tests/test_run.py::test_a_launch_just_before_a_slot_runs_one_pass_not_two` |
| Sponsorship: zero false disqualifications over the labeled corpus (`make eval-requirements`, manual) | (no test) |
| Sponsorship: the model labels retrieved text and cannot supply it | `apps/worker/tests/test_requirements.py::test_hallucination_cannot_disqualify_because_the_model_supplies_no_text` |
| Clearance discards only with a clearance token in the description or title | `apps/worker/tests/test_requirements.py::test_ungrounded_clearance_claim_keeps_the_posting` |
| Location: no US-eligible string in the corpus is discarded | `apps/worker/tests/test_location.py::test_no_us_eligible_string_is_ever_discarded` |
| Location: the residual leak set is pinned exactly | `apps/worker/tests/test_location.py::test_the_leak_set_is_pinned_exactly` |
| One row per pass, written under the pass lock; a killed pass is abandoned | `apps/worker/tests/test_worker_runs.py::test_a_pass_records_itself_only_under_the_lock_and_abandons_a_dead_pass` |
| A provider backend that fails every call still finishes `ok` | `apps/worker/tests/test_worker_runs.py::test_a_pass_with_a_failing_provider_backend_records_ok_with_errors_counted` |
| A pass that raises is marked `failed` at once | `apps/worker/tests/test_worker_runs.py::test_a_pass_raising_midway_is_marked_failed_crashed_at_once` |
| A malformed profile fails the pass as `profile_invalid` | `apps/worker/tests/test_worker_runs.py::test_a_malformed_profile_fails_the_pass_on_its_record_and_still_abandons` |
| A failed daemon startup check leaves a `failed` row | `apps/worker/tests/test_worker_runs.py::test_a_daemon_whose_startup_check_fails_leaves_a_failed_row` |
| The recorded config holds no secret | `apps/worker/tests/test_worker_runs.py::test_the_recorded_config_is_the_effective_one_and_never_a_secret` |
| A stored setting beats a flag, read at every pass start | `apps/worker/tests/test_runtime_settings_pass.py::test_a_stored_provider_beats_the_typed_flag_and_clearing_it_falls_back` |
| A metered stage with no cap is warned about and recorded every pass | `apps/worker/tests/test_runtime_settings_pass.py::test_a_metered_stage_without_a_cap_warns_every_pass_and_is_recorded` |
| No provider, or an invalid setting, fails the pass `settings_invalid` before any fetch | `apps/worker/tests/test_runtime_settings_pass.py::test_no_or_an_invalid_provider_fails_the_pass_before_any_fetch_or_call` |
| A stored key reaches only the base URL it was stored for | `apps/worker/tests/test_settings.py::test_a_key_stored_for_another_base_url_is_not_sent` |
| A stored provider key appears in no pass record or audit row | `apps/worker/tests/test_runtime_settings_pass.py::test_a_stored_key_appears_in_no_pass_or_audit_row` |
| A stored provider key appears in no web read, MCP read or audit row | `apps/web/src/__tests__/provider-settings.int.test.ts::a stored key appears in no web read, MCP read or audit row` |
| Only one web file queries the key table, and it never reads a value | `apps/web/src/__tests__/provider-actions.test.ts::only provider-actions.ts queries runtime_secrets, and never reads a value` |
| Changing a provider's base URL clears its key in the same write | `apps/web/src/__tests__/provider-settings.int.test.ts::changing a provider base URL clears its key in the same write; keeping the URL keeps it` |
| The web refuses what a pass would fail on, naming the same setting | `apps/worker/tests/test_settings.py::test_a_row_the_web_refuses_fails_the_pass_naming_the_same_setting` |
| The source form refuses what a pass would fail on, naming the same setting | `apps/worker/tests/test_settings.py::test_a_source_row_the_web_refuses_fails_the_pass_naming_the_same_setting` |
| Disabling the Simplify feed stops the next pass from fetching it | `apps/worker/tests/test_run.py::test_run_once_runs_enabled_feed_and_skips_disabled` |
| The hourly tick re-reads the stored interval: a change needs no restart | `apps/worker/tests/test_run.py::test_the_hourly_tick_reads_the_stored_interval_at_every_firing` |
| Browser sources on without Playwright are reported in the output and the pass record | `apps/worker/tests/test_run.py::test_browser_sources_on_without_playwright_are_reported` |
| No module under the worker names `config.yaml` | `apps/worker/tests/test_run.py::test_nothing_in_the_worker_names_config_yaml` |
| Test connection: one call per stage, ok or a closed category, never a key | `apps/worker/tests/test_provider_check.py::test_the_api_check_goes_through_the_requirements_adapter_with_the_stored_key` |
| The Activity strip reads the pass record, not posting times | `apps/web/src/__tests__/activity.int.test.ts::the status strip reads the latest pass record, not the newest posting` |
| A failed pass newer than the last `ok` one is shown while a newer pass runs | `apps/web/src/__tests__/activity.int.test.ts::a failed pass newer than the last ok pass is reported while a newer pass runs` |
| An overlong `running` row is a problem | `apps/web/src/lib/__tests__/pass-record.test.ts::a running pass is fine within the pass interval and a problem past it` |
| Each funnel stage's input is the previous stage's output (shared case) | `apps/web/src/__tests__/intake-funnel.int.test.ts::the funnel matches the shared case and every stage takes the previous stage's output` |
| The funnel's `open` (web and MCP `get_ats_overview`) is the kept postings its passes stored, the part of the remaining set (web list, MCP `list_jobs`) those passes added; its cuts count by the reason MCP gives | `apps/web/src/__tests__/intake-funnel.int.test.ts::the funnel's open is the kept postings its passes stored, and its cuts are counted by the reason MCP gives` |
| The pass-record key rename writes nothing on a dry run, renames once, and changes nothing on a re-run | `apps/web/src/__tests__/migrate-pass-record.int.test.ts::a dry run writes nothing; --apply renames every old key once; a second run changes nothing` |
| A recorded pass leaves nothing unaccounted | `apps/worker/tests/test_worker_runs.py::test_run_fetch_counts_every_drop_by_cause` |
| Every posting a pass inserts carries the pass's `started_at` | `apps/worker/tests/test_worker_runs.py::test_every_posting_a_pass_inserts_carries_the_pass_started_at` |

---

## 10. Design decisions and rationale

- **Two processes, one database.** The web app and worker co-write
  `db/applications.db`. SQLite **WAL + `busy_timeout=5000`** (ms; `db.py:connect`)
  make concurrent access safe **under low write-contention** — WAL permits concurrent
  readers with a single serialized writer, and brief lock contention blocks-and-retries
  for up to 5 s instead of raising `database is locked`. It is not unconditional: the
  worker mostly writes `job_postings` while the app mostly reads them and writes
  `applications` (low conflict), but sustained simultaneous writes from both could
  still exhaust the timeout. The db is mounted as a **directory** so WAL sidecars are
  shared; a single-file mount breaks this silently.
- **Prisma owns the schema.** One source of truth; the worker aligns its columns
  and issues no DDL. A CI schema-drift guard keeps the worker's SQL fixture honest.
- **Server Actions, not REST.** The UI mutates through Server Actions. The
  `/api/v1` routes exist for scripts (onboard-board's add) and wrap the same actions, as
  the MCP tools call them, so there
  is one write path; `GET /api/health` is an HTTP-status probe for the Docker
  healthcheck.
- **The requirements stage extracts, code decides.** The requirements stage defaults to local
  Ollama on the GPU, free and rate-limit-free, `qwen3.5:4b` (fits an 8 GB card,
  `think:false` so reasoning models still return JSON). It only extracts JOB facts; CODE
  applies the candidate's constraints, since a 4B model is unreliable at the pass/fail
  judgment itself — and keeping the judgment code-side makes every backend behave alike.
- **Charts are mostly hand-rolled SVG.** Heatmap and Sankey are written
  directly so they render exactly right on dark backgrounds without per-library
  theming; only the donut uses Recharts. The Sankey palette is deliberately
  desaturated so flow geometry leads, not color.
- **Fully dependency-injected worker.** Every external (board APIs, requirements-stage providers) is
  injected, so the pytest suite runs anywhere with no network and no keys; real
  wiring lives only in `run.py`.
- **UID/GID passthrough.** Containers run as the host user so bind-mount writes work
  without `chmod 777`.
- **Company-owned boards only.** The eleven platform adapters use official public
  endpoints (iCIMS via its server-rendered HTML); `custom`/`browser` rows are
  operator-curated recipes against a company's own careers site. LinkedIn/Indeed
  scraping is deliberately avoided. Adapters are isolated so one broken source only
  affects that source.

---

## 11. Non-functional requirements

- **Privacy:** resume (`apps/worker/resume/`), secrets (`apps/worker/.env` and the root
  `.env`), the database (`db/`), and local
  `job_search_profile_*_with_evidence/` source archives are gitignored. The repo ships
  only `*.example` templates; real resume files are untracked, so no extra git
  steps are needed for *new* work (see `CONTRIBUTING.md`).
- **Reliability / error recovery:** one bad posting or flaky external never aborts a
  batch — the failure is recorded and processing continues. A *systemic* provider
  outage circuit-breaks the pass, leaving rows retryable, rather than convicting every
  posting (contract in §9, "Failure handling and recovery limits").
- **Concurrency safety:** WAL + `busy_timeout=5000` ms + the directory mount, as
  §6/§10 describe — safe under low write-contention, not a guarantee under sustained
  dual-write load.
- **Performance:** the local requirements stage runs ~2 s/posting on an 8 GB
  GPU; a hosted provider backend is one call per posting.
  Every page that reads the database (`/applications`, `/jobs`, `/sources`, `/activity`,
  `/settings`) is `force-dynamic` (no stale cache); the root page only redirects.
- **Time zone:** the heatmap, the Discovered Jobs posted age and the Applications
  date's current-year check use the browser's local "today", computed only after mount
  so the UTC server's HTML cannot disagree.
  A date the server stamps (marking a job applied) uses the container's zone; set `TZ`
  on the container if deploying in a different zone from where you live.
- **Security:** the JOB text is marked as *data, not instructions* in the requirements stage
  prompt (a posting can't inject directives); a provider key stored in the web
  lives in `runtime_secrets` (below), every other secret in the gitignored `.env`.
  Watchlist **slugs** are structurally validated at both write boundaries
  (`watchlist-actions.ts`, `config.py`; onboard-board's `add_watched.py` writes through the first); the two sources that pack a hostname
  in the slug additionally run the built host through `is_safe_public_url` in their
  `_parts` (`phenom` — the segment *is* the host; `workday` — belt-and-braces, its
  `.myworkdayjobs.com` suffix is hardcoded), so an internal-IP slug raises instead
  of being fetched.
- **Accepted security residuals** (deliberate, documented — single-user,
  loopback-bound, curated-input deployment; `SECURITY.md` points here):
  - **`next@14.2.35` dependency advisories.** `npm audit --omit=dev` reports the
    `next` package as high severity — three GHSA advisories roll up into it: DoS via
    the Image Optimizer's `remotePatterns`
    ([GHSA-9g9p-9gw9-jx7f](https://github.com/advisories/GHSA-9g9p-9gw9-jx7f)), HTTP
    request deserialization DoS with insecure React Server Components
    ([GHSA-h25m-26qc-wcjf](https://github.com/advisories/GHSA-h25m-26qc-wcjf)), and
    HTTP request smuggling in rewrites
    ([GHSA-ggv3-7p47-pfv8](https://github.com/advisories/GHSA-ggv3-7p47-pfv8)) — plus
    a moderate finding for `postcss@8.4.31`, the copy Next.js 14 bundles internally
    (distinct from, and older than, the project's own top-level `postcss`, which is
    patched). All four need the `next@16` major to clear. Accepted because they are
    server-side web-request attack surfaces that presume a reachable, adversarial
    network client — not a concern for a server that only accepts connections from
    `127.0.0.1`. Revisit at the next Next.js major upgrade.
  - **`/api/v1` keys are static bearer secrets** read from the env, compared in
    constant time, with no rotation or expiry. The API is reachable only on the
    loopback bind (or the operator's `WEB_BIND` mesh) and is off unless a key is set.
    The same keys open the MCP listener on `127.0.0.1:3001`, which `WEB_BIND` never
    moves; there a read key's guarantee is its session's tool set (read tools only),
    enforced in code on the read-write Prisma connection, not a read-only connection.
    An unexpected failure reaches neither caller as text (`/api/v1` answers `500`, MCP a
    fixed tool error): a write action returns `{success: false}` only for a refusal
    (§7.2 `lib/*-actions.ts`);
    the Server Actions beside it remain unauthenticated by design, so `actor` is an
    attribution aid, not proof: any loopback client of an action can stamp `mcp`.
  - **Provider keys are stored in plain text** in `runtime_secrets` (§8): anyone who can
    read `db/`, or a copy or backup of it, reads them. No read, audit row or pass record
    returns one, and a key is sent only to the base URL it was stored for.
  - **`autoheal` holds the Docker socket** — `docker-compose.yml` mounts
    `/var/run/docker.sock` (root-equivalent host control) into
    `willfarrell/autoheal:1.2.0`, pinned by mutable tag, running as root — the
    highest-privilege component in the stack. Deliberate: it is what closes the
    stale-mount self-heal loop (§6).
  - **SSRF guard is a pure string check** (`util.is_safe_public_url`, §7.1): it does
    no DNS resolution, so three shapes remain reachable — (a) one read-only redirect
    GET on the `browser` path (Playwright's route interceptor can't fire on a
    followed 3xx; the response is discarded, so no data returns), (b) DNS-rebinding
    (public at check time, internal at fetch), (c) a hostname that statically
    resolves internal (e.g. `metadata.google.internal`). Accepted for a single-user
    worker fetching a curated board list with `browser` sources gated off by
    default; the feed/custom paths re-validate every redirect hop before it is
    requested (`util.get_redirect_safe`, §7.1).
  - **JD prompt-injection can skew a requirements or triage verdict.** A hostile JD can
    talk the model into a wrong answer, and code decides the verdict from it; a triage
    verdict is final. Whether it can reach
    anything else depends on the backend. `ollama` and `api` send a request that declares
    no tool. `codex` runs with `--disable shell_tool`, `web_search="disabled"` and
    `--sandbox read-only`, the command line the operator's deployment runs. `claude-code`
    passes `--tools ""`, `--strict-mcp-config` and `--disallowedTools "mcp__*"`, which by
    the CLI's documentation leave only the `StructuredOutput` tool it adds for
    `--json-schema`. Three live calls (2026-12-03, CLI 2.1.332) with these flags returned
    the schema output in two turns with no permission denial; none of them tried to read
    a file, so that this backend can read no file rests on the CLI's documentation. Tests
    pin both command lines (`test_backends.py`).
  - **MCP deliberately sends selected business data to the connected model.** The web
    serves it on its own loopback port (§7.2 `lib/mcp/`); a tunnel pointed at that port
    reaches no other web route. A read key's session has the read tools only; a
    read-write key's adds the write tools, which change applications, overrides, the
    candidate profile and the watchlist through the web's actions. It has no per-record
    or per-user authorization layer: whoever holds a key reads everything the tools
    return and, with the read-write key, can make every write. Tunnel and ChatGPT
    workspace permissions govern who can connect; a shared workspace or plugin should
    therefore be limited to people trusted with the ATS data. Job descriptions and
    application notes remain untrusted model input. Conventional secret URL query values
    are redacted and a recipe is returned only as `has_recipe`, but all other returned
    ATS data is available to a caller with access.

---

## 12. Setup and deployment

*Class: **Snapshot** — current build; if code disagrees, update this spec.*

This section is the authoritative command list.
[`SETUP.md`](./SETUP.md) is the friendlier front door — prerequisites in table
form, the tracker-only vs. full-pipeline decision, and where each setting lives —
and links back here for the commands themselves.

**Prerequisites:** Docker + Compose (≥ 24) for the Docker install; Node 24+ and Python
3.11+ for local non-Docker dev/tests and a native worker (§6); for the requirements
stage, Ollama reachable — a
local GPU, or a remote/cloud instance via `OLLAMA_HOST` — **or** one of the other
`--provider-backend` values (`codex`, `claude-code`, `api`, `none`; [STAGES](STAGES.md) section 3.4) if there is no
GPU and no Ollama at all.

`make setup` bootstraps a checkout in one command (web + worker deps, `db-push`,
and non-clobbering `*.example` template copies); `make doctor` is the preflight —
one status line per prerequisite, exiting non-zero only when a *universal* one
(worker deps + a set-up DB) is missing, while provider rows (ollama/codex/claude/…)
report `ok`/`no` without failing the exit code.

**Web app only (no pipeline):**

```bash
# Local dev (SETUP Path A): nothing sets DATABASE_URL for apps/web until you do
mkdir -p db
echo "DATABASE_URL=file:$PWD/db/applications.db" > apps/web/.env
make install && make db-push && make dev   # :3000
# Docker, web service only
HOST_UID=$(id -u) HOST_GID=$(id -g) docker compose up web --build -d
```

**Docker install (default):** `cp .env.example .env` (sets `COMPOSE_PROFILES=worker`),
`mkdir -p db`, then `docker compose up -d --build` (or `make up`). The `schema` service
pushes the Prisma schema into `db/applications.db` (creating it on a new install; it fails
on a change that would lose data, and then neither web nor the worker starts; SETUP
has the backup and `--accept-data-loss` step), and the `worker`
service runs the daemon. No host Node, Python or `DATABASE_URL`. A hand-run pass:
`docker compose run --rm worker --once`.

**Full pipeline, native worker (advanced):** `make setup` does deps, `db-push`, and step 2's `.env` copy (only
when the target is absent). Longhand:

1. In the web: Settings (the AI provider, the sources, the candidate profile) and the
   Sources page (the watchlist boards), or the setup checklist that walks them. There is
   no config file.
2. `cp apps/worker/.env.example apps/worker/.env` — fill `OLLAMA_HOST`
   (`http://localhost:11434`), or for `--provider-backend api`
   `PROVIDER_API_BASE_URL`/`PROVIDER_API_KEY`; optional `OLLAMA_NUM_CTX`. The provider,
   model, effort, caps and workers are typed flags or stored in the web, never `.env`.
   The `codex`/`claude-code` provider backends authenticate from the CLI's own login.
3. On the host: `ollama pull qwen3.5:4b && ollama serve` — only needed for
   `--provider-backend ollama`; skip it entirely on one of the four other provider backends
   ([STAGES](STAGES.md) section 3.4). There is no default backend: a pass with none
   stored or given fails `settings_invalid`.
4. From the repo root, with no `COMPOSE_PROFILES=worker` in the root `.env`:
   `HOST_UID=$(id -u) HOST_GID=$(id -g) docker compose up --build -d`
   (or `make up`) starts the **web app + autoheal only**. Run the worker natively on the
   same host:
   `cd apps/worker && python3 -m ats_worker.run` — but for anything unattended install the
   **systemd user unit** instead (§6): a shell-run daemon dies with the terminal, is not
   restarted, and does not appear in `make doctor`'s daemon row. Note the daemon needs
   `apscheduler` from `requirements.txt`, which `requirements-dev.txt` omits — `--once`
   never imports it, so a tests-only checkout crash-loops as a daemon and `make doctor`
   flags that on its `daemon dep` row. It runs a pass at launch unless one started
   within the last pass interval (§6), then passes fire on wall-clock slots every pass
   interval. It prints the slots and timezone on startup, because a daemon that ran
   no launch pass is otherwise indistinguishable from a hung one for up to the pass
   interval:
   ```
   [schedule] passes at 0,4,8,12,16,20:00 America/New_York (every 4h, wall-clock; the interval is re-read every hour)
   ```
   **The timezone comes from `tzlocal`**, so a host running UTC defeats the point of
   wall-clock slots. `TZ=America/New_York` in the environment is the no-code override.

**MCP server:** the web app's listener at `http://127.0.0.1:3001/mcp` (§7.2 `lib/mcp/`;
the image sets `MCP_PORT=3001`, a web run outside Docker needs `MCP_PORT` set), enabled
by `ATS_API_KEY_READ_WRITE` / `ATS_API_KEY_READ` in the root `.env`. It has no user
authentication beyond the key, so restrict tunnel/workspace access to trusted users.
Client connection steps (OpenAI Secure MCP Tunnel, Claude Code, Codex, Claude Desktop)
are in [SETUP Path D](./SETUP.md#path-d--ai-assistant-access-mcp).

**One-off test pass:**
`cd apps/worker && python3 -m ats_worker.run --once` (reads `.env` in the cwd; pass
`--env` for a different path).

**Volumes & env:** `./db` → `/data` (directory mount; the web and schema containers read
`DATABASE_URL=file:/data/applications.db`, the worker container `DB_PATH` at the same
file). The native worker defaults to
`DB_PATH=../web/prisma/applications.db`, which no install step creates: set `DB_PATH` to
`db/applications.db` (SETUP Path A). `make` targets
wrap all of this — see §[13](#13-testing-and-quality) and `make help`.

---

## 13. Testing and quality

**Entry points** (root `Makefile`; `make help` lists all):

| Target | What |
|--------|------|
| `make test` | both suites |
| `make test-web` | Jest (`apps/web && npm test`) |
| `make test-worker` | pytest (`apps/worker && python3 -m pytest`) |
| `make test-integration` | worker `-m integration` + web `npm run test:integration` |
| `make test-e2e` | Playwright (builds web, seeds a throwaway DB) |
| `make test-coverage` | both suites with coverage gates |
| `make check-schema` | fail if the worker SQL fixture drifts from `schema.prisma` |
| `make eval-requirements` | hard-requirement accuracy gate for the **requirements** prompt vs `apps/worker/eval/screen_golden.jsonl` — **PASS = zero false disqualification**, judged on *any* of K=3 draws, not the majority: a check that discards a good posting one time in three is not a passing check. Recall and flip-rate are **reported, never gated** — a miss reaches the human, a false discard is reviewed by nobody. 83 rows / 249 calls on local Ollama, free, ~10 min (**manual, not a CI gate** — CI has no Ollama). `REQUIREMENTS_EVAL_BACKEND` picks the backend (no default; `ollama` is free) and A/Bs a hosted one, and the run mirrors production's model resolution exactly — `REQUIREMENTS_EVAL_OLLAMA_MODEL` / `REQUIREMENTS_EVAL_MODEL` **and** `OLLAMA_NUM_CTX`, which feeds both the extractor and `evaluate_requirements`'s `num_ctx*2` JD cap; the report header names the model actually used (the real default, `run.DEFAULT_OLLAMA_MODEL` or the backend's `providers.PROVIDERS` default, not "backend default"), since that is what an A/B is diffed on. `--selftest` is a free hermetic check of the gate logic and the corpus's own invariants — including that a row labeled as a **bar** carries that requirement's vocabulary in its own excerpt+title (`unsupportable_bars`). That is a check on the CORPUS, not the model: an excerpt truncated before the sentence its label rests on is a guaranteed miss for any model or prompt, so recall computed over it is meaningless. Only the bar direction is asserted — for clearance and sponsorship, absence of the vocabulary *is* the evidence of no bar. The corpus is gitignored (`apps/worker/eval/`), so the gate is only reproducible with the operator's local files |
| `make db-push` | sync Prisma schema into SQLite |
| `make up` / `make down` | Docker Compose stack up/down |

- **Web:** Jest unit (`jest.config.ts`, Prisma mocked via `jest-mock-extended`) +
  integration (`jest.integration.config.ts`, real Prisma over a throwaway SQLite) +
  merged coverage (`jest.all.config.ts`). Playwright e2e (`e2e/`) runs against a
  seeded throwaway DB and is gated in CI.
- **Worker:** pytest, **fully dependency-injected** — no network / Ollama / Claude
  needed. `integration` marker runs `run_once` end-to-end over
  a temp SQLite. Coverage floor `fail_under` (single source of truth in
  `pyproject.toml`, read by both `make test-coverage` and CI).
- **CI** (`.github/workflows/ci.yml`): runs both suites on push / PR / nightly, with
  coverage gates, web lint + `prisma generate`, the schema-drift and privacy guards,
  and a gated Playwright e2e job.
- **Schema-drift guard:** `tools/check_schema_drift.mjs` fails if
  `apps/worker/tests/fixtures/schema.sql` and `apps/web/prisma/schema.prisma` fall
  out of sync.
- **Privacy guard:** `tools/check_privacy.mjs` (`make check-privacy`) fails if git
  *tracks* any private file — `.env` **and every `.env.<suffix>` variant** (`.bak`,
  `.local`, `.production`; `.gitignore` matches `.env*` for the same reason, since a
  literal rule left a backup both unignored and unchecked), `config.yaml`, `db/` or any `*.db`,
  `apps/worker/resume/` (bar `README.md` / `*.example`), `apps/worker/eval/`,
  `resumes/`, and root-level `job_search_profile_*_with_evidence/` source archives.
  `.gitignore` only guards the default path; this catches `git add -f`,
  a loosened ignore rule, or a pre-existing commit. Path deny-list only (no content
  scan); `--self-test` asserts the allow/deny regexes still discriminate, and CI runs
  both.
- **Vocabulary guard:** `tools/check_vocabulary.mjs` (`make check-vocabulary`, CI) fails
  when a term of `docs/GLOSSARY.md` "Retired words" appears in a tracked file, matched
  case-insensitive on word boundaries. It skips the files and sections that must name
  retired things (each with its reason in the script), and allows the uses in its pending
  list, each with the issue that removes it; an entry whose path no longer holds the word
  also fails, so the list only shrinks.
- **Traceability guard:** `tools/check_traceability.mjs` (`make check-traceability`, CI)
  fails when a row of §9's invariant -> test table names a file that is not tracked or a
  test that file does not define or skips (`@pytest.mark.skip`, `test.skip`, `it.skip`,
  `xit`, `test.todo`); `--self-test` checks the parser first.

---

## 14. References

- **Status (in flight, pick order, defects):** [`PROGRESS.md`](./PROGRESS.md); unselected work is
  [`BACKLOG.md`](./BACKLOG.md), turned-down proposals
  [`REJECTED.md`](./REJECTED.md)
- **Release history:** [`../CHANGELOG.md`](../CHANGELOG.md)
- **Contributor conventions:** [`../CONTRIBUTING.md`](../CONTRIBUTING.md)
- **Design principles (decision DNA):** [`PRINCIPLES.md`](./PRINCIPLES.md)
- **Stage contracts and measured constraints:** [`STAGES.md`](./STAGES.md); which check a
  change owes: [`EVALUATION.md`](./EVALUATION.md)
- **Session protocol & definition of done:** [`DEVELOPMENT.md`](./DEVELOPMENT.md)
- **Setup front door:** [`SETUP.md`](./SETUP.md)
- **Service READMEs:** [`../apps/web`](../apps/web), [`../apps/worker/README.md`](../apps/worker/README.md)
- **Code anchors:** schema `apps/web/prisma/schema.prisma` · enums
  `apps/web/src/lib/constants.ts` · server actions `apps/web/src/lib/*-actions.ts` ·
  pipeline `apps/worker/ats_worker/pipeline.py` · wiring `apps/worker/ats_worker/run.py`
