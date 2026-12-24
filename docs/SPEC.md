# Job Matchbook — System Specification

What the code does today, written to be checked against it: when the two disagree, fix one
of them in the same change. [The direction](specs/2026-11-20-elimination-filter-positioning.md)
outranks this document; where the code is behind it, [PROGRESS](PROGRESS.md) names the gap,
and a gap is not intended behavior because it is specified here. Words are defined in
[GLOSSARY](GLOSSARY.md).

## How to read this spec: contract vs. snapshot

- **Contract — spec wins.** **Goals and non-goals (§4)** and **Behaviors and invariants
  (§9)**. If the code disagrees, the code is the bug: fix it and its guarding test. §9
  ends with the invariant → test traceability table.
- **Snapshot — code wins.** **System overview (§5)**, **Architecture (§6)**, **Component
  specifications (§7)** and **Data model (§8)**, down to a route's path or a module's
  name. If the code disagrees, update the spec.

§1 and §10–§14 are explanatory.

---

## 1. Overview

Job Matchbook collects job postings from the user's own sources into a shared SQLite
database, cuts them in two stages (requirements, then triage), and tracks applications.
The web app holds tracking, setup and the kept postings, the loopback write API
(`/api/v1/watchlist`) and the MCP server. A worker pass and its confirmation gate are §7.1
`run.py` and §9 "Stage gating". There is no fit scorer and no notification stage.

---

## 4. Goals and non-goals

*Class: **Contract** — code must satisfy these; disagreements are code bugs.*

**Goals**

- Track applications end-to-end with status history and visual analytics.
- Discover jobs from company ATS boards on a schedule; support explicitly selected
  the requirements stage without requiring it for discovery or MCP access.
- Keep the two services safely co-writing one SQLite database.
- Stay runnable on a single host: `docker compose up` brings up the web, the worker
  and autoheal (§12), built from a clone or, from a release, pulled from GHCR; a native
  worker is the advanced path.

**Non-goals**

- **No auto-apply / auto-submit.** The product never submits an application. The user, or an
  agent of theirs, applies elsewhere, and the application is recorded here.
- **No multi-tenant SaaS, no user accounts, no public hosting.** Single-user, self-hosted.
- **No source is fetched through a login, CAPTCHA solving, proxies or IP rotation, or
  rate-limit evasion.** No aggregator product UI is scraped. LinkedIn and Indeed are
  unselected exploration candidates (direction X4), not built.
- **The worker sends no recommendation and no notification.**
- **No posting gets a score, a suitability tier or a model-produced order.** A stage
  stores a verdict and its reasons; the kept postings are listed by stored facts
  (direction N1-N3).
- **Tracking generates no résumé or cover letter, sends no reminder and has no kanban
  board** (direction N10).
- **No GPU required, and no provider for the tracker.** A confirmed pass needs one
  configured provider, which the triage stage calls; the adapters and
  defaults are in [STAGES](STAGES.md) section 4.5.
- **The worker issues no schema DDL** — Prisma owns the schema.

---

## 5. System overview

*Class: **Snapshot** — current build; if code disagrees, update this spec.*

Job Matchbook owns collection, elimination and tracking; the user's AI client analyzes
the remaining set over MCP, and the human applies.

| Concern | Job Matchbook | AI client (downstream) |
|---|---|---|
| Discovery | Scheduled board/feed collection, official URLs, full JD storage | None. Whatever the user's client does outside the product is not product behavior |
| Evidence | Posting identity, source text, timestamps, availability and data quality | Read evidence; verify official pages before recommending |
| Elimination | The requirements stage and the triage stage; every cut has a stored reason and can be rescued by the human | None. It analyzes and prioritizes the remaining set |
| Personal context | One candidate profile (`candidate_profile`) in the DB: search scope, requirements, background, preferences | Nothing the product stores. What the user gives their own client is theirs |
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
    API[Loopback /api/v1/watchlist] --> DB
    Chat --> Human[Human reviews and applies]
    Human --> UI
```

Two ingestion paths feed the same `job_postings` table: the **watchlist** (companies
you curate, fetched in full) and an optional **discovery feed** (a broad listing
stream resolved back to boards, JD fetched with the same adapters). Both dedup on
`(source, external_id)` of the underlying board, so the feed is a *transport*, never
a `source`. An AI client can also store one posting it found, with the text it read (MCP
`add_posting`, §9 "A posting an AI client found"); nothing is fetched for it.

Both paths run the scope filter and, once the profile is confirmed, the deterministic
requirements gate before a posting is stored, so a miss costs no provider call and is stored the same way on either path
(§7.1 `fetch/` and `pipeline.py`, §9 "Feed ingestion").

Each stored posting is in one state (`in_progress`, `kept`, `cut`, `closed`) or, once
applied to, in none, derived from its stored facts (§[9](#9-behaviors-and-invariants)). "Mark Applied" promotes a
`job_postings` row into an `applications` row.

**Boundaries.**

- Raw JD text and official identity are kept apart from the stages' verdicts. A cut
  posting is never deleted: it stays stored with its reason, listable and rescuable.
  The scope filter runs before any model sees a posting, so changing the requirements
  stage does not bring back a posting dropped at intake.
- The MCP tools and `/api/v1/watchlist` call the server actions the UI uses, so each rule has one
  implementation, and every write records its `actor` (`web` / `mcp`). The web is
  read-only except Applications, Settings, Companies add/remove, and the Jobs page's
  Mark Applied, "Not interested" and Rescue.
- The product keeps no delivery state. A chat does not wake on database changes; a
  scheduled client task reads whatever the last pass stored. Application history is the
  source of truth even when an application has no posting link.
- Extensions use the fetch adapters and recipes, repository queries and the
  dependency-injected worker modules; literal search and SQL filters come before a vector
  database, and operational health alerts stay apart from job recommendations.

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
   │  apps/web  (Next.js 14, Server Actions + /api/v1/watchlist)       │
   │   Jobs page            ──"Mark Applied"──►  Applications + charts  │
   └───────────────────────────────────────────────────────────────────┘
                  ▲
                  │  you (browser): triage, apply by hand, track
```

**Process / deployment topology**

| Piece | Runs in | Talks to |
|-------|---------|----------|
| Next.js web app | `web` service (`ats-web` container) | shared SQLite (read postings, write applications); serves `/api/v1/watchlist` on the same loopback port, enabled by a client key (§7.2 "Client keys"); serves MCP at `/mcp` on its own loopback port 3001, with the same keys (§7.2 `lib/mcp/`) |
| fetch / requirements / triage | `worker` service (`ats-worker` container, compose profile `worker`), or **host** — `python3 -m ats_worker.run` (advanced; the only path for `codex`/`claude-code`) | board APIs (also for the web's board check), the provider backend (host Ollama or an API provider; a CLI provider natively), OpenRouter when triage runs on `openrouter-native` |
| schema | `schema` service (no profile): `prisma db push --skip-generate` from the web image, then exits | shared SQLite |
| Ollama | **host** (GPU) — not containerized | — |
| SQLite db | `./db` directory, bind-mounted into the `web`, `schema` and `worker` containers | — |

**The worker service** (`apps/worker/Dockerfile`, build context `apps/` so the web-owned
`recipe.schema.json` resolves) runs the daemon on `DB_PATH=/data/applications.db`,
as the host UID/GID. It starts only under the compose profile `worker`, which the root
`.env.example` sets (`COMPOSE_PROFILES=worker`): a root `.env` without it (a native-worker
host) starts web and autoheal only, so `docker compose up` never adds a second worker
beside a native one. Both it and `web` wait for the `schema` service to exit 0
(`service_completed_successfully`): a refused or failed push creates neither anew, and `docker
compose up` fails naming `schema`; containers created before keep running the old image. The worker stops on
`SIGINT` (`stop_signal`): the worker is PID 1 with no SIGTERM handler, and
`KeyboardInterrupt` lets a main-thread pass record itself failed; a pass in a scheduler
thread is killed at the stop timeout and recorded abandoned when the daemon starts again. In the container the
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

**Published images.** In the repository `docker-compose.yml` builds the images (`build:`,
local tags `ats-web:local` and `ats-worker:local`; `schema` runs the web image), so a clone
works with no release. A version tag on `main` runs `.github/workflows/release-images.yml`:
runs are serialized in one concurrency group; it refuses a tag whose commit is not on `main`
or that differs from the web's or the worker's package version; pushes `ghcr.io/drink970082/job-matchbook-web`, `-worker` and `-worker-browser` (the
`worker-browser` target, its own package so the default stays small) under the version tag
only, for linux/amd64 and linux/arm64 (arm64 built, untested), with OCI labels whose
`org.opencontainers.image.source` links each package to the repository; once all three are
pushed, points `latest` at them only when the tag is the highest non-prerelease tag on `main`;
fails unless anyone can pull the three images without credentials (a new package is private
until set public); then creates the GitHub release (the CHANGELOG section as notes) with two assets,
`docker-compose.yml` and `env.example`, and fails unless both are attached. That
`docker-compose.yml` is generated by `tools/release_compose.mjs`: every `build:` dropped, each
local image replaced by the published one at `${ATS_VERSION:-<release>}` (the worker's package
is `job-matchbook-${WORKER_TARGET}`), so it pulls and builds nothing. It uses the workflow's
`GITHUB_TOKEN` only. The web image carries the Prisma CLI at the lockfile's version for the
`schema` service, whose entrypoint runs `prisma db push --skip-generate` and, when the push
fails on a `./db` the container's user cannot write, says why: owned by root (chown it, never
`HOST_UID=0`), owned by that user but read-only (chmod), or owned by another UID (set
`HOST_UID`/`HOST_GID`). No image
holds an `.env*`, a `resume` folder, a `config.yaml` or a database: both `.dockerignore` files
exclude them, and `tools/check_image_privacy.mjs` lists each built image's filesystem and
fails on one (only named OS files are exempt), in the release workflow before a push and in
CI's `Install` job after it plants every such file in the build contexts. The `Install` job
also starts the stack from the generated `docker-compose.yml` and an `.env` alone in an empty
directory, on images built under the published names (`--pull never`), and requires a healthy
web, an MCP `initialize` reply, and that a failed schema push starts neither web nor the
worker.

Both writers rely on SQLite's `busy_timeout` to survive brief co-writes: the worker
sets it explicitly (`db.py:connect`, 5000 ms); the web Prisma client (`lib/db.ts`,
§7.2) sets none explicitly but Prisma 6's SQLite connector already defaults to the
same 5000 ms, verified by `db-pragma.int.test.ts` — no `connection_limit` tuning or
pragma call was required on the web side.

Every container but autoheal runs as the host user (compose `user:`, from `HOST_UID`/`HOST_GID`, 1000 when unset) so bind-mount writes
work without `chmod 777`. The database is mounted as a **directory** (not a single
file) so SQLite's WAL `-wal`/`-shm` sidecars are visible to both processes — a
single-file mount silently breaks cross-container WAL. Ollama runs on the host
because GPU pass-through into a container under WSL2 is fiddly; a native worker reaches it
via `localhost:11434`, the worker container via `host.docker.internal:11434`.

**Resilience: stale bind mount → autoheal.** On WSL2 a long-running container can lose
its view of `./db` after the VM suspends and resumes, while the host and fresh containers
see it fine; Prisma then fails with `SQLITE_CANTOPEN` (error 14), visible only in
`docker logs ats-web`. `web` exposes `GET /api/health`, which reads an application table
(`SELECT 1 FROM job_postings LIMIT 1` → `200`, else `503`; the comment in `route.ts`
holds the probe measurements), wired to a Docker `healthcheck`. The `autoheal` sidecar
(label `autoheal=true`, the mounted Docker socket) restarts a container Docker marks
**unhealthy**; nothing else in compose acts on `unhealthy` (`restart:` fires on exit,
and `depends_on: service_healthy` would hold the sidecar down when web needs repair).
The probe cannot see a break that happens after connect (reads go through the open fd).

- **The operator's cure** is `docker compose up -d --force-recreate web` (or `autoheal`,
  if the sidecar is the broken one). On Docker Desktop under WSL2 a `docker restart`
  re-uses the bind source pinned at create time, so it cannot fix a replaced host inode;
  whether autoheal's restart cures the same-inode stale view is unproven. `make up` does
  not recreate a running container whose config is unchanged.
- **The sidecar's own health check** is a Docker API ping (`curl --unix-socket … /_ping`),
  not the image's `pgrep -f autoheal`, which matches its own argv and cannot fail. There
  is **no entrypoint watchdog**: the stock entrypoint exits on a failed Docker API call
  and `restart: unless-stopped` restarts it, while a PID-1 wrapper would outlive a dead
  autoheal loop and report healthy. The comments in `docker-compose.yml` hold the details.

**The demo stack** (`docker-compose.demo.yml`, `make demo`) is a project of its own: `schema`,
`seed` (`apps/web/prisma/demo-seed.mjs`, invented data, writes only to an empty database) and
`web`, on a named volume and loopback ports 3200-3201. It has no worker and reaches no board or model.

**`make up`** is the one-command install: with neither `.env` nor `db/applications.db` it writes
`.env` from the template (worker profile on, the caller's uid and gid), then creates `db/`, starts
the stack and runs `make health`. A database without a `.env` is a native-worker install and gets none.

**`make health`** (invoked by `make up`) polls both containers for `healthy`, treats a
missing healthcheck as failure, and waits out web's 40s `start_period`.

**Response headers.** `next.config.mjs` sets a fixed header set on every response
(`headers()`, matcher `/:path*`): `X-Frame-Options: DENY`, `X-Content-Type-Options:
nosniff`, `Referrer-Policy: same-origin`, and a `Content-Security-Policy` that is
`default-src 'self'` but keeps `'unsafe-inline'`/`'unsafe-eval'` on `script-src` for
Next's inline runtime — minimal hardening (clickjacking / MIME-sniff / framing) for
a single-user localhost app, not a strict script CSP.

---

## 7. Component specifications

*Class: **Snapshot** — current build; if code disagrees, update this spec.*

Each unit below states its responsibility, its inputs and outputs, and the rules that
cannot be read off the code: a measured constraint or a deliberate limit. Flags, defaults
and signatures are in the code (`python3 -m ats_worker.run --help`, `make help`). The worker
modules are pure and dependency-injected; real services are wired only in `run.py`.

### 7.1 Worker (`apps/worker/ats_worker/`)

- **`run.py` — entry point and wiring.** Runs one pass (`--once`) or the daemon, and is
  the one module that binds the real network callables, the provider backend
  (`providers.make_extractor`) and the clock.
  The pass is the sequence in `run_once`; the schedule rule is `schedule.py`, the pass lock
  `lock.py`, and the polls that answer the web's connection tests and board checks `polls.py`,
  each covered by the rules below. Inputs: the flags that choose what runs (`--once`,
  `--run-now`, `--test-connection`) and on which files (`--db`, `--env`),
  `.env` (`DB_PATH` alone), and the database (the runtime settings and keys,
  the candidate profile, the watchlist). There is no config file, and no default database:
  with neither `--db` nor `DB_PATH` (the environment's before `.env`'s; an empty one is not set)
  the worker exits with status 2 and names `DB_PATH`, in every mode, before it opens or creates a
  file; so it does for a path with no file, since only the web's schema step creates the database.
  Outputs: stored postings, stage results,
  verdicts, and the pass record (§9 "Pass record"). Rules:
  - The daemon decides whether a pass is due at launch and at every hourly tick, on the hour,
    with one pure function (`pass_due`). The first line that applies decides:
    1. `--run-now`, at launch only: a pass runs.
    2. A stored pass start or confirmation time does not parse, or the last pass starts in
       the future: no pass, and the value is logged (`UnusableStoredTime`; data integrity,
       not "no pass yet"). The daemon stays up, so connection tests and board checks are
       still answered.
    3. The newest row is `failed` `settings_invalid` or `profile_invalid` and the settings
       and profile would fail the same way (`_no_work_failure_recorded`): no pass. The
       failure stays the newest row, recorded once, until it is fixed.
    4. No counted pass has started: a pass runs (a new Docker install's launch pass, with no
       board and no provider yet).
    5. The profile was confirmed after the last counted pass started, and not in the
       future: a pass runs (the catch-up), so postings are judged within an hour of
       confirming (the confirmation gate below).
    6. No posting is stored and a watchlist board added since the last counted pass started
       has no fetch record (`first_fetch_owed`: a new install's launch pass finds an
       empty watchlist): a pass
       runs. A fetch writes the board's `last_fetch_status` whether it succeeds or fails,
       and a pass killed before reaching a board still had it on its watchlist, so each
       board added is owed one pass.
    7. The stored interval has passed since the last counted pass started that the web did not
       ask for (`interval_start`): a pass runs. A requested pass ("Run now", below) counts for
       rules 4 to 6 but not here, so a daily pass keeps its hour; when every counted pass was
       requested, the interval counts from the first one.
  - A **counted** pass is a pass record row of any status except `failed` with
    `settings_invalid` or `profile_invalid`: those stop before any fetch or provider call
    (`last_counted_start`). A crashed, killed or running pass counts, so a restart loop runs
    at most one pass that does work per interval.
  - The interval is counted in clock hours from the hour the last counted pass started in, so
    there is no fixed time of day: after a pass at 14:20 the next one at 6 h is at the 20:00
    tick, and the tick's own delay never adds up. At an interval of 1 h half of it must have
    passed as well: after a launch pass at 09:55 the next one is at 11:00. The hours are the local clock's
    (`TZ`): a daily pass keeps its hour and runs once on every date across a daylight saving
    change, and one at an hour the change removes (02:00) moves to 03:00 from then on. At the
    other intervals one gap that day can be an hour shorter or longer, and a pass whose hour is
    removed, or comes less than half the interval after the last one, moves to the next hour.
  - The stored interval (else 24) is re-read at every tick, so a change applies from the next
    hour with no restart. A tick that runs no pass writes no pass record. Ticks missed while
    the computer sleeps or the worker is down are not made up one by one: the launch, or the
    first tick after, runs one pass if one is due.
  - At start the daemon prints why a pass runs or not, then when the next one is expected
    (`next_pass_at`, the same rule asked for the ticks to come; with a last pass in the
    future, the ticks after it).
  - The worker reads the candidate profile and the watchlist and never writes either:
    the web and MCP do. With no profile row a pass fetches unfiltered and stops at the
    confirmation gate below (`[gate] no candidate profile is stored`); an empty watchlist
    fetches no board.
  - One pass at a time per database: `pass_lock`, an `flock` on `<resolved db>.pass.lock`
    taken per pass (§9 "Failure handling and recovery limits").
  - Until the candidate profile is confirmed (`confirmed_at`), a pass stops after fetch,
    feed and the closure re-check: no model stage is built or called, and the requirements tally
    holds a dry run of the deterministic requirements gate over the pending postings
    (`pipeline.preview_gate`). `confirmed_at` is read with the profile, in one row read at
    the start of the pass (`profile.load`), so a profile confirmed while a pass runs is
    judged by the catch-up pass, not by that one. Nothing is cut before confirmation, at
    fetch either (§9 "Stage gating").
  - **Runtime settings (#252).** At the start of every pass, before anything is fetched,
    `run_once` reads the `runtime_settings` row (§8) and `settings.resolve` fills what is
    NULL with the default; with no row, every setting is its default. There is no other
    layer: no flag, environment variable or file sets a provider, model, effort, cap, key,
    feed, browser source or pass interval. `run.main` refuses an unknown flag and any
    abbreviation (exit 2; the message names the `--flag` words and prints no other part of the
    command line, which could hold a key), so a command line that still names a provider or a
    cap starts neither a pass nor the daemon. An unknown name in `.env` or the process
    environment is ignored and changes no setting.
    The provider resolves as one unit: a stored backend brings its stored model, effort and base URL,
    and a NULL one is that backend's default. There is one provider, which triage calls, no default
    for it and no default cap: a NULL cap is no cap. Until the profile is confirmed a pass
    calls no model, so a row with no provider fails nothing (#552; `provider_required`), and the
    config records null for `triage`. Every stored value is still checked. On a confirmed
    profile, no provider, or an invalid combination (an `api` provider without a model, a cap
    below 1, a triage spend cap on a provider other than `openrouter-native`, the provider
    `none`, an interval that is not a whole divisor of 24), fails the pass `settings_invalid` naming
    the setting; a hand `--once` exits non-zero, the daemon logs it and runs the
    next pass at the first tick after it is fixed. A metered provider (`api`, `openrouter-native`)
    with its cap unset prints `[settings] WARNING <cap> is unset` every pass.
  - **Provider keys.** `runtime_secrets` holds one key per provider; a provider is its
    key row (`settings.secret_name`: `openrouter-native` and an `api` provider at
    OpenRouter's base URL share the `openrouter` key). `run._read_secrets` is the only
    reader of a key's value (`doctor` reads the names and base URLs); a key goes into that
    pass's provider dict (`settings.provider_env`, built from the stored settings alone), never
    `os.environ`, and only to the base URL it was stored with. No provider key or base URL is
    read from `.env` or the environment.
  - **Test connection (#253).** `check_provider` resolves the settings a pass would use
    and makes one minimal call through the adapter a pass
    builds (`make_extractor`; for `openrouter-native`, OpenRouter's free key endpoint and
    the model lookup), with the key a pass would send. It reports ok or one closed category (`provider_check.CATEGORIES`:
    `provider_auth`, `provider_unreachable`, `model_not_found` for any 404, which includes a wrong base path,
    `quota_exhausted`, else `provider_error`), or `settings_invalid` naming the setting;
    never a key, URL or provider text. The daemon polls `connection_tests` every 5 s
    beside its schedule and answers each request younger than 2 minutes, claiming it
    before the calls so a result that cannot be written is never retried (a claimed row has
    `finished_at` set and `result_json` NULL until the result is written); it deletes
    requests older than a day.
    `--test-connection` runs the same check from the command line and exits non-zero on
    a failure. `make doctor`'s `settings` row resolves the stored row with
    `settings.resolve` and names the providers, or the invalid setting, and reads `no` when
    a provider that needs a key has none stored; its `ollama` row asks the stored base URL.
    While browser sources are on, its `browser extra` row names a missing `playwright`, else a
    missing `playwright-stealth`.
  - **Run now (#551).** The web inserts a `pass_requests` row; the daemon's own 5 s poll
    (`polls.answer_pass_requests`, started after the schedule is wired) claims the ones made in the
    last 40 s, and claims every other unclaimed one `expired` (older, or more than 40 s ahead
    of its clock), so no request ever starts a pass later. One poll makes at most one attempt, on a
    thread of its own, for all the requests it claimed, and gives each the same answer. The
    attempt goes through the same `once()` as a tick, under the pass lock. A held lock answers
    `already_running`; nothing queues. Under the lock it answers `too_soon` within 15 minutes of
    the newest pass's start (`schedule.requested_pass_waits`), except when that pass failed
    `settings_invalid` or `profile_invalid`, a pass is due anyway (`pass_due`), or setup owes a new fetch
    (`refetch_owed`: before the confirmation, other title words or a board never read). Otherwise it
    runs the pass and answers `started` once the pass's `running` row exists; a failed write of
    that answer is logged and the pass goes on. The pass is recorded
    `trigger` `requested`, unless a pass was due anyway: then it is the scheduled pass, early, and
    has no trigger, so the next tick does not run a second one. A tick skipped because this
    daemon's requested pass holds the lock is decided again when that pass ends (a mutex orders the
    tick's lock attempt against the end of the requested pass), so the scheduled pass runs then and
    the daily hour stays. A skipped launch tick is decided again as the launch one (`--run-now`
    forces its pass) only when the requested attempt started no pass (refused, or failed before its
    pass row); after one that started a pass it decides as an ordinary tick. A stored time that cannot be used leaves the request claimed with no
    answer, and the log says why. A requested
    pass that fails is handled as a scheduled one: recorded, logged, and the daemon and its polls
    go on (a `SystemExit` included). MCP has no way to ask for a pass.
  - **Board check (#231, #257).** On its own 5 s poll, `answer_board_checks` answers the
    web's `board_checks` rows, MCP `add_source`'s and the Companies page's, while they are younger
    than 40 s: the web waits no longer. An answer is one read of the board's list (`source_check.verify_board` over `fetch.board_has_listings`, no
    detail call), storing the refusal reason or NULL when the board lists a posting. Each
    row is claimed before its fetch, so an answer that cannot be written is not fetched
    again; rows older than a day are deleted.
  - The effective config is recorded in `pass_records.config_json` from an allowlist, so no
    env value, key or base URL is recorded; `uncapped` names the caps a metered stage ran without,
    `container` whether the worker runs in a container (`/.dockerenv`), and `playwright`
    whether the Playwright extra is installed (checked only while browser sources are on,
    else null). Browser sources on without Playwright, with a browser board on the
    watchlist, print a `[browser]` line; each browser-source board then fails with the
    install hint.
- **`config.py` — source lists and defaults.** The watchlist sources (`VALID_SOURCES`,
  `RECIPE_SOURCES`), the default pass interval and feed categories, and the `Feed` value
  type. No file is read. The pass interval must divide 24 (`settings.resolve`), so passes
  keep the same hours every day.
- **`fetch/` — board adapters.** One module per platform, registered in `fetch.ADAPTERS`.
  Each returns posting dicts with the keys of `util.POSTING_FIELDS` (`source`,
  `external_id`, `company_name`, `job_title`, `location`, `job_url`, `description`,
  `posted_at`). A per-board adapter (`fetch`) lists a whole board and can be watch-listed;
  a per-listing adapter (`fetch_one`, `fetch.DETAIL_SOURCES`) fetches one posting by id and
  serves the feed and the dead-link check. Rules:
  - **Capabilities.** Each adapter declares what it can do once, in its `CAPABILITIES`
    (`fetch/_capabilities.py`): its stub gate (the verdicts it honors, whether a stub counts
    as seen on the board, whether it needs the pass's `now`), whether it reports inactive
    postings, an early stop, a detail with no text or a list it knows to be whole, and whether absence from its list closes a posting. The
    `fetch.*_SOURCES` sets below are derived from it (`DETAIL_SOURCES` from `fetch_one`), and
    the pipeline selects by set, never by a board's name.
  - **Postings without a date.** icims and pinpoint return no posted date
    (`fetch.UNDATED_SOURCES`, from the `posted_dates` capability; the reason is in the adapter), and
    `custom` and `browser` return one only when the recipe maps `posted_at`. The Companies page says of
    such a board "No posted dates: the age limit does not apply", and MCP `list_sources` returns
    `posted_dates: false` (`lib/sources.ts` `givesPostedDates`). A last-updated or a closing date is
    never used as one, nor workable's draft date. smartrecruiters dates the list stub, so its age
    drop costs no detail call, except for a stored posting that is not closed: only a posting that
    came back is seen on its list, so that one is still hydrated, and a detail that says it is
    closed closes it. oracle dates the list entry too (`PostedDate`), and its detail
    (`ExternalPostedStartDate`) the posting the feed asks for. Every other board date, a recipe's included, and the feed's are read by
    `util.to_iso_date`: a real ISO date at the start of the text, "July 17, 2026",
    "Jul 17, 2026", or an epoch number in seconds or milliseconds. Anything else is no
    date, and so is any date before 2000-01-01: a placeholder (`0`, `0001-01-01`) or a
    misread number, which would make the age rule drop a fresh posting. A recipe `detail`
    that gives no date leaves the list call's. `max_age_days` keeps a posting with no
    date, and `upsert_postings` stores its `posted_at` as NULL (§9 "The posted date"). A
    workday list stub is dated from its relative prose ("Posted 30+ Days Ago"); a form
    that does not parse leaves it undated.
  - **Stub gate.** For `fetch.STUB_GATE_SOURCES` (phenom, workday, smartrecruiters, oracle, icims,
    custom, browser) the scope filter and, once the profile is confirmed, the deterministic
    requirements gate judge the list stub before its per-posting detail call. workday, smartrecruiters
    and oracle honor only a drop: a stored workday stub would key on `jobReqId` rather than the GUID
    its detail carries, and a stored smartrecruiters or oracle stub would have no description. A stub-gated
    requirements cut on the others is stored with an empty description, and `upsert_postings`
    never replaces a stored posting.
  - **A rescued posting with no description** (#441). Such a cut, once rescued, is a kept
    posting nobody can read. On the next fetch of its board the stub gate answers `last` for it,
    whatever the filters say: the adapter reads its detail, under the bot-wall and breaker
    rules of any other, after those of all other postings, so one that fails on every pass
    keeps no new posting out. `db.fill_description` stores the text where the stored
    one is empty, and the latest check becomes `found`. The verdict and its requirements result stay as they are.
    `fetch.REPORTS_TEXTLESS_SOURCES` (phenom, icims, custom, browser: the sources that honor
    `discard`) name through `textless` each such posting whose detail was answered (a page read, a 404 or a 410) and
    has no text: that is stored as an inconclusive check (`incomplete_content`), and the posting
    is asked for again only after a new rescue. A page rendered in Chromium answers only when it has the
    element the recipe reads the description from, also an empty one: one that was slow, or led to an
    unsafe address, mostly comes back without it. One whose call failed or was not reached is
    asked for again on the next pass, which can miss it in the same way every time (BACKLOG); when its board listed it and met the bot wall, its latest check says
    `bot_wall` until then. A posting its board no longer lists stays without a description, and its
    checks stay as they are. The dialog and MCP say what a later pass can do, not that it will: they do not
    know whether the board is still on the watchlist or has a page to read.
  - **Throttling.** Every Workday and phenom request goes through one per-host pacer
    (`fetch/_pacing.py`), which spaces the requests to one host. A 429 on any Workday
    request or on a phenom search page is retried a bounded number of times honoring
    `Retry-After`, and a host still throttled is answered locally for a cooldown, so one
    host costs a pass a bounded time. A `Retry-After` over 30 s, or one that cannot be
    read, is not retried: retrying sooner than the server asked is not compliance with a
    rate limit. phenom differs in two ways. Its search reads a 403 as a throttle too (a WAF
    tripping on the pass's request volume: the same offsets return 200 from a fresh
    session). And past the first page it keeps the pages already walked, says the board
    was cut short and reports the error through
    `stopped` (`fetch.REPORTS_STOP_SOURCES`): `run_fetch` stores those postings, records the
    error's category as the board's health, and counts no absence from the short list. On
    the first page it raises. A phenom detail call is spaced but not retried. The other
    adapters do not retry.
  - **Bot wall.** Most Workday tenants answer this client with a Cloudflare challenge page,
    as a 429 or a 403. It is not a rate limit, and nothing answers it (principle 8): the
    worker says so, and with browser sources on reads a walled Workday board once through its
    own career page ("A walled Workday board through the browser" below). `util.is_bot_wall` takes a response for the wall only when
    every fact holds: status 403 or 429, `Server: cloudflare`, `text/html`, no
    `Retry-After`, and the challenge itself (the `cf-mitigated: challenge` header, or text
    only that page carries). Cloudflare's own rate-limit (1015) and block (1020) pages share
    all but the last, so anything short of it keeps its HTTP category, and a 429 its retries.
    Any board's failure with such a response has the category `bot_wall`. On Workday and
    phenom the pacer raises `BotWall` at once, with no wait and no retry, and sends that host
    nothing more over plain HTTP for the rest of the pass, in the board fetch, the feed and
    the re-check. The wall is remembered per client: with browser sources on, a Workday board
    that meets the wall is read on once through its career page, and a wall the
    browser meets ends that host's browser reads for the pass too, so both clients are then
    stopped. Spacing and a 429's cooldown are per host, whichever client met them. The
    next pass asks again (`run_fetch` starts that period and `run_expire` ends it, or
    `run_once` when the pass dies first). A phenom,
    workday, smartrecruiters or oracle board that meets the wall past its first list page, a Workday one
    with browser sources on only when the browser meets it too, stops there, as the next item says. The detail pages icims, `custom` and `browser` read over
    plain HTTP go through the pacer for this rule alone (neither spaced nor retried). On those
    three the first walled detail ends the board's detail calls, the postings keep what the
    list gave, and the wall goes through `stopped` to the board's health. A challenge with no
    refusing response, rendered in Chromium or served as a 200, is not the wall: `_detail.hydrate` throws the
    page away and counts one failure for its breaker, since the next page may be clear. It is
    told by the challenge's running script alone (`_cf_chl_opt =`), never by its English
    sentence, which a job description or a `<noscript>` can hold. On a `browser`
    board's first list page it is `bot_wall`, since the recipe never saw the list: a failed
    fetch when the later pages list nothing either. When they do, the first page is asked for
    once more; if that lists nothing, what the later ones list is stored and the wall goes through `stopped`. On a later list page it only ends the list.
  - **A paged board stops whole.** phenom, workday, smartrecruiters and oracle make one detail call
    per posting (`fetch/_paged.py`). A bot wall ends the board for the pass, with a loud
    line, and so does a detail endpoint that is down. Three failed detail calls in a row (the
    number of the `_detail` breaker) raise the suspicion; the worker then reads up to three
    postings spread over the rest of the list page (of the next page, when that one is
    done). One answer, and the walk goes on, with no posting asked twice; three more
    failures, and the board ends. So a dead endpoint costs a board six detail calls, and a
    few bad neighbours cost only themselves. When the failures are a rate limit (429, on
    phenom a 403 too), phenom, smartrecruiters and oracle wait before each of the three:
    `Retry-After`, else 4, 8, then 16 seconds, and at most about two minutes a board; a
    `Retry-After` above the pacer's cap ends the board at once. On Workday the pacer has
    already waited. So a short rate limit costs a few descriptions; one that outlasts the three
    waits, or comes back after the board's two minutes are spent, ends the board. A dropped posting makes no call and does not
    break a row; a 404, a 410 or an answer without a posting (phenom's status 404, Workday's
    null `jobPostingInfo`) is about one posting and does not count. The postings read are
    stored, and the rest of the board is neither stored, counted nor taken for absent, so a
    later pass reads it, unless that pass is stopped at the same place. The reason goes through `stopped` to the board's health:
    `bot_wall`, `http_429` when the last failure was a 429, else `detail_breaker`. A
    board too short to be cut that way gets the same health when no detail call was answered.
    Workday states a board's total on its first list page only (the later ones say 0), so that
    one is the total.
  - **A walled Workday board through the browser (#401).** With browser sources on and
    Playwright installed, a Workday board that meets the bot wall, on any list page or detail
    call (`fetch.WALLED_BY_BROWSER_SOURCES`), is read on through Chromium from that request, so no
    page is read twice and the stub gate sees each stub once. The worker
    opens the board's career page (`{host}/{site}`) in the stealth-patched context with the
    SSRF route guard and the redirect backstop (`browser.page_client`, the same page set-up
    as the `browser` executor), and waits for the page's own list call. The remaining list pages and
    detail calls then go out as the page's own `fetch()`, to the page's origin only and
    following no redirect, through the same pacer: the same spacing, the same 429 retries,
    and the stub gate before every detail call, under the rules of a paged board above. The
    pacer remembers a wall per client, so plain HTTP's wall does not stop the browser, and
    a rate limit per host, whoever met it. Nothing answers a challenge: when the page's list
    call is itself the wall, or the page is served a challenge and never lists, the board
    stays `bot_wall`; a page that neither lists nor is walled fails as `timeout`. When plain HTTP had read
    postings before the wall, a career page that does not open, or a later list page that fails in it, ends the board as
    `bot_wall` and they are kept. Each pass
    asks over plain HTTP first. The feed, the re-check and the add-a-board check still ask
    over plain HTTP, so a walled board's postings are still not re-checked.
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
    because a page with no posting on it can be a 200. The `browser` path imports Playwright only
    when a `browser` row runs or a walled Workday board is read through it, and both happen
    only with browser sources on. With
    the optional `playwright-stealth` extra the context is patched at creation
    (`Stealth().use_sync(sync_playwright())`); the per-page `apply_stealth_sync(page)`
    under-patches and is not used. Without the extra the context is not patched, and the
    executor says so once in a pass that renders a browser board. It and `make doctor` look
    for the extra the same way (`stealth.py`): one too old to have `Stealth` is missing. Every message about
    the missing extra (a pass, a browser board, `make doctor`) names how this worker gets it
    (`stealth.install_hint`): the `worker-browser` image and the rebuild in its container, else
    the pip install.
    A browser list page is read once its cards held still for 2s (at most 15 reads), since a
    client can replace the server's cards after they match (Citadel's `?page=N` shows page 1's
    cards first, for up to 1.3s). A page that adds no posting is asked for once more after a 5s pause before the
    list ends: Citadel Securities refuses the scripts of a page load that comes too soon
    after the first.
  - **SSRF.** A URL taken from third-party HTML (a detail link, a pagination link, an
    embedded-board page) is checked with `util.is_safe_public_url` before it is fetched. It
    accepts only an authority that every HTTP client reads the same way: a plain or
    internationalized host name or a public unicast IP literal, and a port; no user info.
    `util.get_redirect_safe` re-checks every redirect hop on the `custom` path, the feed's
    embedded-board lookup, and every adapter whose slug reaches the request host (§11);
    for the rest a hop is the request `requests` would send, so credentials stay on their host.
    The `browser` path checks each navigation and the post-redirect `page.url`. The other
    adapters and the feed's list request a fixed host and follow its redirects unchecked.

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
  | Phenom | `{host}` (e.g. `apply.careers.microsoft.com`) | list + per-job detail (also `fetch_one`, for the re-check) | no | yes |
  | Custom (recipe) | any (recipe-driven) | list (`json`/`next-data`) + optional per-job `detail` | no | yes (needs `recipe`) |
  | Browser (recipe) | any (Cloudflare-blocked / JS-only) | list (headless Chromium + CSS) | no | yes (needs `recipe`; opt-in) |
  | Oracle Cloud HCM | `{pod}.fa[.{dc}].oraclecloud.com`, slug `{host}/{site}` | list (watchlist) + per-job (feed) | yes (per-job by id) | yes |
  | Jobvite | `jobs.jobvite.com` | detail (JSON-LD) | yes | no (feed-only) |
  | Embedded Greenhouse | custom domains `?gh_jid=` | via greenhouse | yes, enriching (I/O token scrape) | no (feed-only) |

  A board whose list carries no description (workday, smartrecruiters, phenom, oracle, icims)
  costs one detail call per posting the stub gate keeps, on every pass, stored ones included:
  on a large oracle or smartrecruiters board (thousands of postings) the title and age filters
  set that number. An oracle list page whose `TotalJobsCount` is not a whole number, or that
  lists no posting the earlier pages did not, is a malformed response and fails the board, so a
  host that ignores the offset is not walked again and again. A requisition no longer posted
  answers its detail call with a 404 (one with no item is taken for one), which the re-check
  closes.

- **`scope.py` — the scope filter.** `prefilter_postings` runs on both ingestion paths before
  anything is stored: keep a title containing a `title_include` key (substring), drop
  one carrying a `title_exclude` key (whole word), drop a parsed `posted_at` older than
  `max_age_days` (`0` is off). The asymmetry is measured (11,675 titles, 2026-08-02): the
  keep list needs substring matching as a stemmer (`quant` reaches 436 titles, a word
  match 40), while an exclude that over-reaches is invisible (substring `intern` drops
  "Internal Compute Frameworks"), so exclude keys do not stem: `intern` and `internship`
  are both needed.
- **`feed/` — the discovery feed.** A feed is a transport, not a `source` (§9 "Feed
  ingestion"). `simplify` downloads the SimplifyJobs `listings.json`, a public GitHub data
  file (no JD text), and raises on a body that is not a JSON array of objects. `prefilter`
  keeps `active` listings whose `category` is in the configured list; the feed's
  sponsorship label is not read, since a sponsorship cut is the requirements stage's,
  from the posting's text. `resolve` maps an apply URL to `(source, slug, external_id)`
  and gives the rest the reason it is counted under (`classify_reason`). `embedded_gh` fetches a
  company page to read an embedded Greenhouse board token; it recovers only tokens in the
  server-rendered HTML.
- **`db.py` — SQLite access.** Connects with WAL and a 5000 ms `busy_timeout`, and holds
  every row read and write a pass makes; it issues no DDL. Every mutator takes an explicit
  `now`. The number of failed attempts that ends triage (`triage.py`) and the failures that
  do not count as a pass (`run.py`) are arguments. An insert dedups on
  `(source, external_id)` and never replaces stored content: a repeated identity updates
  only its source availability and last-seen time. A stage result is saved in a transaction
  that re-checks that the posting is still in progress with no application (`_SAVABLE`). Unlike
  the stage queues (`_PENDING`) it does not ask whether the posting is closed: a pass writes
  closures before both stages, and a result a call paid for is kept for when the source lists it
  again. The stage queues take the postings never tried by id, the latest stored first.
- **`requirements/` — the requirements stage and the requirement checks.** The stage is code alone
  (`evaluate_requirements`; `deterministic_gate` is its title and location part);
  `check_answers` decides on what triage's call answered; with them the location resolver, the
  salary checks, the closed provider-error categories, and the language-model adapters behind one
  `extract(prompt, schema) -> dict` seam, which triage calls; `providers.py` is their registry.
  Inputs: a posting and the profile's `requirements_candidate()`. Output: one
  `requirements_verdicts` row per posting, and the verdict on a cut. The contract, every check's
  rule and the measured constraints behind them are [STAGES](STAGES.md) sections 2 and 3. Each result
  stores `candidate_hash`, the hash of the
  `requirements_candidate()` it checked, in its `result_json` (§9 "Each posting is
  evaluated once"); the web and MCP never return it.
- **`profile.py` — the candidate profile** (#224). One `candidate_profile` row (§8), the only
  candidate input; `run_once` reads it once per pass (`profile.load`). Fetch reads the search
  scope (`title_include`, `title_exclude`, `max_age_days`; the rules are §7.1 `fetch/`).
  The requirements stage reads `requirements_candidate()`: the hard
  requirements plus the **derived** highest degree (`profile.highest_degree`, the
  highest `DEGREES` value over the education rows, `''` with none, so degree is then not
  checked); `None` when nothing is set (no gate, no question about a requirement). Triage reads
  `triage_inputs()`: the same requirements; the preferences and the background rendered as one JSON document
  (`target_roles`, `open_to`, `not_interested`, `education`, `experience`, each present when
  empty too) and the highest degree; and `max_required_years`, the most years of
  experience a posting may require (a whole number from 0 to 60; NULL = no experience cut
  and no question about years; 0 = any required years are too many; never derived from the
  experience rows). The questions (`ats_worker/triage_packs/questions.json`) are the same for every install. The preference question cuts work in
  neither `target_roles` nor `open_to`, and one primary duty in `not_interested` can be enough
  for a cut, even if the rest matches. Without a target role,
  whatever the other lists hold, triage has nothing to judge and is skipped with a log line
  (`no_profile`), so an empty profile cuts nothing. `DEGREES` (`none`, `high school`, `associate`, `bachelor's`,
  `master's`, `phd`) is `DEGREE_RANK` in order, the ranks the requirements stage compares
  by; the web derives the highest degree with the same rule, and both sides run `tests/fixtures/candidate-profile-cases.json`. A
  malformed or off-vocabulary stored row raises (`profile.ProfileError`) and fails the
  pass. The worker never writes the row: the web (Settings, onboarding) and MCP
  `set_candidate_profile` do.
  `work_authorization` is a **closed vocabulary** (`citizen` | `permanent resident` |
  `authorized-no-sponsorship` | `needs visa sponsorship`, case-insensitive; blank = do
  not check it), validated by the web API on
  `set_candidate_profile` and by the worker when it reads the stored row. It is closed
  because the requirements stage checks sponsorship for `needs visa sponsorship` alone: an
  off-vocabulary `F-1 OPT` would switch the sponsorship check off.
  `security_clearance` is closed the same way, at the same two places: `none` | `confidential` |
  `secret` | `top secret` | `ts/sci`, case-insensitive; blank = do not check it. Only `none`
  cuts, and only a posting that requires a clearance; any other value counts as enough, since
  levels are not compared. A typo of `none` would switch the check off. Settings shows a stored
  value outside either list marked as not accepted, and saves nothing until another is chosen.
  `locations` takes a country (a name, ISO code or alias), a region of countries (`North America`,
  `Americas`), a US state (a name or two-letter code; a two-letter code is always a state, so `CA`
  is California) or `remote` (#569). The web and MCP refuse any other entry, a city or an area,
  naming it; the entries are `location.location_entries()`, which the web reads as
  `apps/web/src/lib/location-entries.json` (a worker test fails when the file differs). An entry
  stored before that rule is read as before (`_allowed_entry_codes`) and may stay while other
  fields are saved; only a new one is refused. Settings and `get_candidate_profile`
  (`locations_to_replace`) name it until it is replaced.
  `min_base_salary`, the minimum salary, is the lowest annual base salary in USD the user accepts: a
  whole number from 15,000 to 10,000,000, NULL = no salary check and no question about pay. Both
  sides refuse any other value, so "100" for 100,000 is an error, not a check that never cuts.
  `profile_vocabulary.py` holds these vocabularies and that lower bound, and imports nothing from the package, so
  the profile and the requirements stage can both import it.
- **`triage.py`, `jev_contract.py` — the triage stage**, run on every confirmed pass: the one model
  call a posting gets. `triage.py` picks the questions this posting and candidate leave open, asks
  them in one call over `openrouter-native` (JEV) or `extract` (a language model), and decides keep
  or cut; `jev_contract.py` validates the native questions and replies. The contract and the
  measured basis are [STAGES](STAGES.md) sections 2, 4 and 5.9.
- **`usage.py` — quota telemetry (free).** `capture_usage(path, backend, logged_in)`
  GETs a subscription backend's own usage endpoint (up to four attempts, 2 / 8 / 20 s
  apart; a 401 and a 404 are not retried) and writes its snapshot to `quota.json` in the
  shared db dir: a map from backend, by its registry name (`codex`, `claude-code`), to
  `{backend, plan_type, as_of, limits:[{key, used_percent, window_minutes, resets_at}]}`.
  A capture replaces its own entry and keeps the others: the read, the change and the atomic
  write (tmp + `os.replace`) hold a lock on the directory, so two captures at once both
  stay. A file that is missing, broken or of another shape is replaced by the map.
  Best-effort: `capture_usage` never raises and prints the cause of every failure (the type of
  an exception, the keys of an unexpected answer; never a token, an account detail or the text
  of either), and a
  failed fetch leaves the stored entry, whose offset-aware `as_of` shows its age. The worker
  is the only writer. A
  pass captures a subscription provider it used (a registry row with `quota=True`: `codex`,
  `claude-code`) once, after triage, also when triage raises; when triage is skipped nothing is captured. An unconfirmed pass captures nothing. A logged-out backend
  publishes `auth_required` plus a ready-to-paste
  `login_command` (`codex login --device-auth`, `claude auth login`), prefixed with a
  non-default `CODEX_HOME` or `CLAUDE_CONFIG_DIR`; its last numbers stay with their own
  `as_of`. What the backend's own calls in the pass said last decides: `provider_auth` is a
  logout, an answer is none. A 403 says neither (it can be about the plan), and a refused key or
  token of the CLI's own (an API-key login, an environment variable) is logged with no notice,
  since the subscription login would not replace it. With neither (no call, or other failures), no stored token and a
  401 are a logout, with three exceptions that publish nothing: a refused claude access token
  that has run out and can be renewed (the CLI does that at its next call), no claude
  credentials file where the CLI does not need one (macOS keychain, a token or key in the
  environment), and codex logged in with an API key, which has no subscription usage. The
  notice goes with the next reading, with an answered call, or when the stored login is newer
  than the one it is about (`login_mark`: the claude token's expiry, the date of codex's
  `auth.json`).
  Endpoints:
  - **codex** — `GET https://chatgpt.com/backend-api/codex/usage`, bearer token +
    `chatgpt-account-id` from `$CODEX_HOME/auth.json`. Yields `plan_type` and
    `rate_limit.primary_window`/`secondary_window` (`used_percent`,
    `limit_window_seconds` → `window_minutes`, `reset_at`). The observed `primary` is
    the **weekly** window (10080 min). This is the budget the `codex` provider spends.
    chatgpt.com is behind Cloudflare, which 403s urllib's default `Python-urllib/3.x`
    (and a browser-looking `Mozilla/5.0`), so an honest client `User-Agent` is sent.
  - **claude-code** — `GET https://api.anthropic.com/api/oauth/usage`, bearer token from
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
    (`db.record_board_listing`), applies the scope filter and then, when requirements
    are set and the profile is confirmed, the deterministic requirements gate (`requirements.deterministic_gate`, the
    requirements stage's own code) before the upsert: a gate miss is stored with its requirements
    result (backend `deterministic`) and the verdict `cut`, and makes no model call. A posting with no
    description is not stored: it is counted (`bodyless`, in the pass record and on the
    board's row), and a later pass stores it once the board returns the body. Each board's last pass is written on its watchlist row (§9
    "Watchlist").
  - **Closure by absence.** For `fetch.ABSENCE_CLOSURE_SOURCES` (greenhouse, lever, ashby,
    pinpoint, workable: one call that returns the whole board or raises) a stored posting
    missing from 3 consecutive successful, non-empty lists becomes `source_state='closed'`.
    The other sources are left out because their list can be short without raising; the
    reason for each is in its adapter's `CAPABILITIES`. Three of them can know that one list is
    whole (`fetch.REPORTS_COMPLETE_SOURCES`): every page stated the same total, and exactly
    that many different ids came back (`_paged.whole_list`). smartrecruiters checks that
    against `totalFound` on every pass, and oracle against `TotalJobsCount`, its list read newest
    first, so a posting added under the walk repeats one and leaves the list short; `custom` only for a recipe that sets `complete_list`,
    against its `total_path`, and on a paged recipe never when the first page alone reaches that
    total, which can then be the count of the page. Such a list counts absence by the same rule, against every id on
    it; any other list of theirs counts nothing. An id on a list ends that posting's run of
    absences also when the posting did not come back (dropped by a filter, its detail failed), or
    is stored under another board and the id means the same posting (`id_scope` below; on custom
    it is always taken to). A closure by absence is dated like one of the re-check
    (`source_last_checked_at`, `confirmed_closed`).
  - **A board that moved to a new slug** leaves its stored postings under the old address, whose
    404 or list says nothing about them. What an id proves is the adapter's `id_scope`: on
    greenhouse, lever, ashby, workable and smartrecruiters ids are numbered across the platform;
    on workday, phenom, pinpoint and oracle an id counts only within one company, which is the
    same company name, or the same tenant (workday), domain (phenom) or host (oracle) in both slugs.
    - Sources closed by absence: when a watchlist board lists a stored posting whose
      `company_slug` is not on the watchlist, the row takes the listing board's slug and its
      absences start again (`pipeline._take_over`). A row whose slug is still watched keeps it,
      and neither an off-watchlist list nor the feed moves one.
    - Sources closed by re-check (workday, phenom, smartrecruiters, oracle): no row moves. `run_expire`
      asks nothing about a posting that a watchlist board listed this pass
      (`pipeline.BoardLists`), stubs included; a workday stub is matched by its `/job/...` path.
      A smartrecruiters stub does not prove a posting live, so one of its own board is asked
      about, and one whose detail says inactive always is.
    - In a pass where a watchlist board failed, stopped early or listed nothing, `run_expire`
      also holds the company's postings stored under another address, except those of a board
      that was read: the company may have moved to the one that was not. The tally is
      `closures`' `company_unread`, and Runs names it. A board that is not read on any pass
      holds them until it is fixed or removed.
    - Such a listing stamps the posting as seen, whatever address it is stored under, and
      reopens a closed one; a smartrecruiters stub stamps an open one and reopens none.
  - **A listed smartrecruiters posting whose detail says `active: false`** (closed, or paused:
    nobody can apply) closes at once, from the list and from the re-check. The list reopens it
    when its detail is active again. The fetch tally counts the list's as `closed_inactive`,
    beside `closed_by_absence`.
  - **`run_off_watchlist`** lists, once a pass, each board of `ABSENCE_CLOSURE_SOURCES` that is
    not on the watchlist and has a kept or in-progress posting (a feed stored it, or its
    board was removed), and counts absence by the same rule. It stores nothing the board lists.
    A posting closed there keeps its board listed for 14 days after the closure, so a later
    listing can reopen it; after that nothing asks. One closed before such closures were dated
    counts from the day it was last seen. A board `run_fetch` took this pass is
    left out, so one removed from the watchlist during a pass counts one absence, not two.
    A failed or empty list counts nothing. The tally is `closures`' `boards_listed`,
    `boards_failed` and `closed_by_absence`.
  - **`run_expire`** re-checks up to 50 postings per pass from the per-listing
    sources (workday, smartrecruiters, oracle, jobvite, phenom): the kept ones, then those in progress, in
    each group never checked first, then least recently attempted, each by id. A cut posting is
    not re-checked: its closure changes nothing the user reads.
    Only a 404 or 410 closes one; every other outcome records `inconclusive` with a fixed
    category and leaves it live, because wrongly closing a live posting costs the user a
    job while a missed dead link costs one stale row. So greenhouse, lever, ashby,
    pinpoint and workable close by absence, workday, oracle, jobvite and phenom by
    a 404 or 410, smartrecruiters by both, custom by absence where its recipe opts in, and icims
    and browser never close. On phenom only the API's own `status: 404` in an HTTP 404 counts. A bot wall is a fact
    about the site, not the posting. A board whose posting met it is asked nothing more in
    that pass. Its whole host (the adapter's `detail_host`; every smartrecruiters or jobvite
    board shares one) is taken as walled when the pacer remembers the wall, or when three of
    its boards met it and nothing on the host answered (any outcome but a wall is an answer, a
    timeout too), so a company that is always
    challenged does not stop the others. The postings passed over keep their place in the
    queue and the time of their last attempt, and their latest check becomes inconclusive,
    `bot_wall`; the one that was asked goes to the back. A host whose open postings all say
    `bot_wall` is known to be walled: it is asked through one posting, of the board asked
    longest ago, and one more wall confirms it. Such hosts take turns, the one asked longest
    ago first, until a pass has met ten walls. The first ten walls come on top of the 50 and
    any more count toward it, so the re-check sends at most 60 checks a pass, however many
    hosts are walled; one the pacer remembers costs nothing. The pass record counts the
    postings passed over (`walled`), and the Runs strip names them.
  - **`run_feed`** is specified in §9 "Feed ingestion". Its network calls run in a thread
    pool; every database read and write stays on the calling thread.
  - **`run_requirements`** and **`run_triage`**: the evaluation lifecycle in
    [STAGES](STAGES.md) section 2.

- **`write_client.py` — the `/api/v1/watchlist` client of onboard-board's `add_watched.py`.** It
  sends `ATS_API_KEY` as the bearer key to `ATS_API_URL` (default
  `http://127.0.0.1:3000`) and maps a refusal to its text (bounded to 300 characters), a
  `401`/`403`/`503` to a fixed message, never a driver's. The worker serves no MCP; the
  web does (§7.2 `lib/mcp/`).

### 7.2 Web (`apps/web/src/`)

The tracker, the setup and settings forms, the kept postings, the sources, the pass
record, the loopback write API, and the MCP server. It reads the shared database
through Prisma and writes only through Server Actions.

- **`lib/*-actions.ts` — every mutation and aggregation**, one `'use server'` file per
  domain (`activity-`, `analytics-`, `application-`, `audit-`, `category-`, `client-key-`, `csv-`, `job-`, `link-`,
  `profile-`, `provider-`, `setup-`, `source-settings-`, `watchlist-actions.ts`). The application rules
  they share live in `application-rules.ts`, the actor check and the literal `LIKE` pattern in
  `action-helpers.ts`; neither is `'use server'`, so they are not endpoints. Each write
  takes an `actor` (`web` or `mcp`) and writes its `audit_log` row in the same
  transaction (§9 "Application invariants", "Watchlist"). A write returns `{success:
  false, error}` only for an expected refusal (a `Refusal` from `lib/refusal.ts`, or one
  it returns itself: not found, a duplicate, a malformed field); anything else it throws
  propagates, so a database failure's text never becomes an answer. One exception: a CSV
  import that a database error stops returns `success: false` with what it stored (§9 "CSV
  import"). Reads throw too, the chart reads and the CSV export included. A page that cannot
  read its list fails; one that cannot read a chart shows the rest and says so in its place.
- **`app/api/v1/watchlist/route.ts` — the key-scoped write API: `POST` adds a board, and
  there is no other route.** Its caller is onboard-board's `add_watched.py`, which can send
  the recipe MCP `add_source` does not take. It is a thin wrapper over `addToWatchlist`,
  so write validation exists once, and stamps `actor='mcp'`. Auth: `Authorization: Bearer
  <key>` with a client key (below); no key anywhere is `503` (disabled, never open), a missing,
  wrong or revoked key `401`, a read key `403`, and an action's `{success: false}` or a
  malformed body or field (`ApiInputError`) a `400` with its own text. Anything else thrown
  (a database failure) is logged by the web and answered `500` with a fixed message, never
  its text, which can name the database path.
- **Client keys (#550)** (`keyScope` in `lib/api-v1.ts`, `lib/client-keys.ts`), for MCP and
  `/api/v1/watchlist` alike. The two `.env` keys, `ATS_API_KEY_READ_WRITE` (scope `read_write`)
  and `ATS_API_KEY_READ` (scope `read`), are compared first, in constant time and with no database
  read; any other key is looked up by its SHA-256 in `api_keys`, on every request, so a revoked key
  fails its next one. A lookup that fails is a `500`, never a scope. A key made in Settings
  (`lib/client-key-actions.ts`) is `ats_` and 256 random bits; only its hash is stored, and the
  answer to its creation is the one place that holds it. A creation needs a `Host` (and an
  `X-Forwarded-Host`) that is `localhost`, a loopback address or a name in `WEB_HOSTS` (the root
  `.env`): a page that rebinds its DNS name to the web passes the `Origin` check and could read the
  key. `last_used_at` is written at most once a minute. The first authorized MCP request, with any
  key, stores its time in `app_settings` (`ai_client_connected_at`). MCP and `/api/v1` cannot
  create, list or revoke a key.
- **OAuth (#421)** (`lib/mcp/oauth/`, `lib/public-url-actions.ts`;
  [design](specs/2026-12-18-mcp-oauth.md)). The **public URL** (`app_settings` `public_url`, set in
  Settings from loopback or a `WEB_HOSTS` name only, audited) is an https URL on 443 with no query,
  on a DNS name (no IP literal in any notation, at least one dot, labels of `a-z0-9-`): an origin
  (`https://box.example.ts.net`) or a path prefix (`https://box.example.ts.net/ats`), kept in one
  canonical form; a stored value that is not canonical counts as none. It is the issuer, and it
  plus `/mcp` the resource; neither is ever read from `Host` or `X-Forwarded-*`. While it is set the
  MCP listener also answers `<prefix>/mcp`, the protected resource metadata at
  `/.well-known/oauth-protected-resource<prefix>/mcp` (and, with no prefix, at
  `/.well-known/oauth-protected-resource`), the authorization server metadata at
  `/.well-known/oauth-authorization-server<prefix>` (`GET`/`HEAD`, `no-store`), and the authorization
  server's `<prefix>/register`, `/authorize`, `/token` and `/revoke`. A path that neither starts with
  `/.well-known/oauth-`, nor ends with `/mcp`, `/register`, `/authorize`, `/token` or `/revoke`, is a
  `404` with no database read, and on `/mcp` a public URL that cannot be read counts as none.
  The authorization server metadata lists `client_id_metadata_document_supported: true`: a client
  whose vendor publishes a metadata document names its URL as `client_id` (CIMD, below), and any
  other registers by DCR.
  - **`/mcp`:** a key is checked first (the `Bearer` scheme in any case, for keys and tokens);
    failing that, a bearer that is a live OAuth access token (looked up by its SHA-256 in
    `oauth_tokens`, kind `access`, unexpired, unused) of a live grant (not revoked, used within 90
    days, scope `read` or `read_write`) whose `resource` equals the current canonical resource gets
    that scope; `last_used_at` is written at most once a minute. Anything else is `401` with
    `WWW-Authenticate: Bearer [error="invalid_token", ]resource_metadata="<origin>/.well-known/oauth-protected-resource<prefix>/mcp",
    scope="read_write"`, never `503`.
  - **Connect code** (`connect-codes.ts`): `createConnectCode`, from loopback or a `WEB_HOSTS` name
    and only while a public URL is set, makes 8 characters of Crockford base32 (shown `XXXX-XXXX`,
    read case-free with I/L as 1 and O as 0), valid 10 minutes, stored as its SHA-256; it deletes
    every other row, so one code is live. A consent spends it once. A wrong code burns nothing, and
    it and no live code get one answer; guessing is bounded by the global budget of 60 wrong codes
    a minute (600 over a code's life, against 2^40).
  - **`/register`** (DCR, RFC 7591; JSON, 16 KB; 60 registrations that write a row a minute,
    globally): every redirect URI is in canonical form with no user name, query, fragment or port,
    and is one of the vendors' callbacks, `https://claude.ai/api/mcp/auth_callback`,
    `https://chatgpt.com/connector_platform_oauth_redirect`,
    `https://chatgpt.com/connector/oauth/<one segment of A-Za-z0-9_->`,
    `https://antigravity.google/oauth-callback`, `https://antigravity.google.com/oauth/callback`,
    or `https://oauth-redirect{,-sandbox,-test}.googleusercontent.com` under `/r/<project>` or
    `/a/<project>`, or http on `localhost`, `127.0.0.1` or `[::1]` (any path); else
    `invalid_redirect_uri`. Grants `authorization_code`
    (with `refresh_token` or not), response type `code`, `token_endpoint_auth_method` `none` (the
    default), `client_secret_post` or `client_secret_basic` (a secret is returned once and stored
    as its SHA-256). `client_name` is one line with no bidi or control character, not naming this
    app, cut to 60 characters. Each registration first drops clients with no grant registered over
    24 hours ago (a CIMD client: its document last read over 24 hours ago), then the oldest
    grantless ones beyond 5000 rows.
  - **CIMD** (`cimd.ts`, `public-address.ts`): a `client_id` that starts `https:` is a client metadata
    document URL. Only the vendors' published ones are fetched:
    `https://claude.ai/oauth/mcp-oauth-client-metadata`, `https://claude.ai/oauth/claude-code-client-metadata`,
    `https://chatgpt.com/oauth/client.json`, `https://chatgpt.com/oauth/<one segment of A-Za-z0-9_->/client.json`,
    `https://chatgpt.com/oauth/codex/client.json` and `https://antigravity.google/oauth/client-metadata.json`,
    each as an exact string; any other is the `/authorize` error page, never fetched. The fetch
    resolves the host itself and connects only if every address is globally reachable (IPv4 outside
    every non-global special-purpose range, CGNAT included; IPv6 in `2000::/3` outside Teredo, 6to4
    and documentation, so no loopback, private, link-local, unique-local, multicast, IPv4-mapped,
    -compatible or NAT64 address; only canonical address text parses), and then to them in order,
    each pinned, the first that connects, so the name is not resolved again. It is https with the certificate checked for the
    name, no redirect followed (any status but `200` fails), at most 5 KB, within 5 s, with no
    credential or cookie and the User-Agent `oauth-client-metadata-fetch/1`. The document must be a
    JSON object whose `client_id` is the URL exactly, with no client secret, `none` as its
    `token_endpoint_auth_method` or in `token_endpoint_auth_methods_supported` (ChatGPT's states
    `private_key_jwt` and lists `none`), `authorization_code` in `grant_types` and `code` in
    `response_types` when present (other grant types are ignored), 1 to 10 redirect URIs each one
    `/register` would take, and a `client_name` by `/register`'s rule. It is stored in `oauth_clients`
    (`registration` `cimd`, `fetched_at`, `expires_at`; pruned and capped like a registration) and
    used without a fetch for 24 hours, or a shorter `Cache-Control` `max-age`, never under 60 s
    (`no-store` and `no-cache` get the 60 s). A failed fetch changes no row: the error page is `502`
    (unreadable) or `400` (invalid), and the URL and reason are logged. Fetches are limited to 30 a
    minute for the five fixed URLs and 30 for ChatGPT's per-connection form, globally, failed or
    not (`429` page past it), and one runs per URL at a time. While the budget is spent or the
    document is unreadable, a stored one read within the last 24 hours is used; an invalid one is
    never overridden. A per-connection URL whose fetch was refused is answered `502` from memory
    for 5 minutes, at most 1000 remembered. `/token` and `/revoke` use the stored row, fresh or not,
    and never fetch.
  - **`/authorize`** (600 requests that wait for consent a minute, globally, and memory for 6000 of
    them, so the store never fills): a CIMD `client_id` is resolved first (above); an unknown
    `client_id`, a `redirect_uri` that is not registered
    (exact match; on loopback any port, never `localhost` for `127.0.0.1`) or a repeated parameter is
    an HTML error page, never a redirect. After that an error goes to a vendor client's redirect URI
    with `state` and `iss`, and is an error page for a loopback client, whose URI may be any port and
    path on the user's machine (RFC 9700 section 4.11.2): `response_type` not `code`, PKCE missing or
    not S256, a `resource` other than the canonical one (`invalid_target`; absent means the
    canonical one), a scope other than `read`, `read_write` and `offline_access`, or the minute's
    budget spent. A valid request waits in memory 10 minutes under a random id, and the consent
    page shows the redirect host first and then the whole redirect URI (Google's `/r/<project>` names
    any project, so the host alone does not identify the client), the client's name as its claim, a warning to enter a code
    only for a connection started minutes ago (and, when every redirect URI is loopback, that the
    client runs on a computer), the scope (the request's preselected: `read` only when it asks for
    `read` without `read_write`) and a code field. The page sends `Content-Security-Policy:
    default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none';
    base-uri 'none'`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`
    and `no-store`. The answer to the POST is a page that goes back to the client by a meta refresh and a link, not a redirect: browsers apply `form-action` to every hop of a redirect that follows a form, and the Gemini app's callback redirects on. The POST carries the request id, the code, the scope and the decision: deny
    redirects (`303`) with `access_denied`; approve with the live code creates the grant (audited,
    actor `web`) and a code (60 s, its PKCE challenge kept) and redirects with `code`, `state` and
    `iss`; a missing, expired, used or wrong code re-renders the page with one message and approves
    nothing; while the minute's 60 wrong codes are spent no code is checked (`429`). The POST has no
    other limit. A request is answered once, and one waiting while the public URL changed is dead.
  - **`/token`** (form-urlencoded, 8 KB, each parameter once; past 600 failed requests a minute,
    globally, a failure answers `429`, and a valid request is never limited): the client
    authenticates by `client_id` alone if public, else by its secret once, HTTP Basic or in the body
    (`invalid_client`, `401`). `authorization_code`: the first try spends the code whatever it
    brings; a second revokes its grant; it works only unexpired, for the client and the exact
    `redirect_uri` it was issued to, with the verifier whose S256 is the challenge, on a live grant
    for the current resource. `refresh_token`: rotated on every use; a rotated one presented again
    by the same client within 30 s of its rotation is rotated again (a retry whose answer was lost,
    or a race), and later revokes the grant. Both answer `access_token` (1 hour), a new `refresh_token` (dead with the
    grant's 90 idle days), `token_type` `Bearer`, `expires_in` and the grant's `scope`; the scope
    parameter of a refresh is not read, so it never widens. A `resource` other than the grant's is
    `invalid_target`; every other failure `invalid_grant`. Rows dead for a day are deleted.
  - **`/revoke`** (RFC 7009, same client authentication, failures limited like `/token`): a token of the calling
    client revokes its whole grant (audited, actor `mcp`); an unknown token or another client's is a
    `200` that changes nothing.
  - Answers carry fixed text and `no-store`; no log line holds a body, a token, a code, a secret or
    a hash (a failed handler logs the error's name and code only, `500` with the fixed text).
    Settings' check (`check.ts`, from loopback or a `WEB_HOSTS` name only) fetches the two documents
    and posts to `<pub>/mcp` from the web, no redirect followed, 5 s and 64 KB each, and says per
    route what answered; it says too that, run from this machine, it proves the routes answer, not
    that the internet reaches them. A grant whose resource is not the current one (the public URL
    changed or is unset) is inactive, not revoked: it works again if that URL comes back. Revoking
    one in Settings (`revokeGrant`) needs the same Host as the setting.
- **`lib/mcp/` — the MCP server inside the web (#257).** Streamable HTTP,
  stateless, `POST /mcp` only (any other path `404`, another method `405`), on its own
  listener started by `src/instrumentation.ts` when `MCP_PORT` is set (bound to `MCP_HOST`,
  default `127.0.0.1`; it logs `MCP listening on host:port`, and a bind failure exits the
  process so the container restarts). The image sets `MCP_PORT=3001` and `MCP_HOST=0.0.0.0`; compose
  publishes it on the host's `127.0.0.1` only (port 3001, or `MCP_PUBLISH_PORT` in the root `.env`,
  which the connection texts in Settings then show), so a tunnel pointed there reaches no other web
  route. With no public URL set it takes the client keys above: none anywhere `503`, a
  missing, wrong or revoked key `401`; with one, it also takes OAuth access tokens and answers the
  paths of "OAuth" above. Each request builds a server for its key's scope (§9 "MCP
  key scope"). Both scopes list thirteen read tools: `get_ats_overview`, `list_jobs`, `get_job`,
  `get_job_description`, `list_applications`, `get_application`,
  `get_application_notes`, `list_application_history`, `suggest_application_links`,
  `list_sources`, `get_setup_status`, `get_candidate_profile`, `get_source_settings`. A `read_write` key adds
  `get_application_answers`, the one read a read key does not have (§9 "Application answers"), and
  twelve write tools (`lib/mcp/write-tools.ts`): `save_application_answers`, `record_application`, `mark_job_applied`, `link_application`,
  `update_application_status`, `update_application_notes` (appends after a blank line, reading and
  writing the notes in one transaction, `appendApplicationNotes`), `override_job`,
  `set_candidate_profile` and `set_source_settings` (both, and `save_application_answers`, refuse an unknown parameter by name; the other tools ignore one),
  `add_source`, `remove_source`, `add_posting` (one posting the client found, §9 "A posting an AI client
  found"). Every write answers with `summary`, one sentence on what was written and what holds now, naming the title and
  company, and `undo`, the call or the web page that takes it back (null: nothing to take back); the profile and settings tools add the
  replaced values as `previous`, `override_job` the replaced reason as `earlier_reason`. Text of a posting is quoted in a summary, on one line.
  `link_application`, and `record_application` with a `job_id`, refuse a pair whose companies differ (`sameCompany`) and whose URLs are not the same,
  until `other_company` is true. No prompt is served:
  whether a user sees one depends on the client, so every rule is in the server instructions or
  in the tool it concerns. Each write calls the action the web writes
  with, stamped `actor='mcp'`. `add_source` runs the action's dry run, then waits up to
  40 s for the worker daemon's board check (`lib/board-check.ts`, a `board_checks` row,
  §7.1 `run.py`), and adds the board only if it lists a posting; no answer in time is a
  refusal too. `add_anyway` adds a board that was refused or got no answer (§9 "Watchlist"). `get_source_settings` and `set_source_settings`
  answer with the four source settings, a default where none is stored, and `operator_steps`: with browser
  sources on, how to install the browser worker image, until the newest pass that looked for Playwright (one with browser sources on) found it. No tool
  reads or sets the AI provider, its keys or its caps. `add_source` and `remove_source` return the row with its recipe only as
  `has_recipe`. `list_sources` is paged by name (`page`, `limit`, `total`), with a literal `search` in name, slug and source, a `health` filter, and
  `health_counts` over what `search` matches; `suggest_application_links` is paged by application, ten a page. `get_ats_overview` counts postings per state (`getStateCounts`),
  applications per status and watchlist boards, and returns the Runs page's last pass,
  last failure, 24h/7d counts and intake funnel (`getActivityStatus`); `last_pass` has the
  page's `problem` and stage `lines` (`stage`, `text`, `warn`), from the same `describePass`, and
  `login_problem` names a subscription that needs a new login (§9 "The pass problem line"). Each read calls
  the action the web reads with (`getJobPostings`, `getJobPosting`, `getApplications`, `getApplication`,
  `getApplicationHistory`, `getLinkSuggestions`, `getWatchlist`, `getSetupStatus`,
  `getCandidateProfile`) and only shapes the result: description and notes bodies are
  withheld (`*_is_null`, `*_chars`) and read in chunks of up to 16,000 code points, null
  and empty kept apart; a posting also has `has_description`, false when none is stored; URL secret query values are redacted (`sanitizeUrl`); a posting's
  `source_*` columns appear only as `source_lifecycle`; a recipe only as `has_recipe`.
  Each field of a posting is named in `postingView`, so a
  new column is not returned until it is added there. A `list_jobs` row (`postingRow`) is the part a person or an
  agent decides on: title, company, location, `job_url`, the two dates, `reason`, `facts`, `last_seen_at`, `last_checked_at`
  and a match with an application. `facts` are short quotes of the description on pay, years, degree, work
  authorization, clearance and the work (`lib/posting-facts.ts`: patterns, read on each call, stored nowhere, used by no
  verdict); `facts_not_found` names the others, and means that no such sentence was found, not that the posting does not say it.
  A fact has at most two quotes, a refusal and a stated pay first, and says how many more there are; a sentence on work
  authorization or clearance is quoted whole, with the unfinished
  line before it, after a " / ", when that one holds a "not". Only the first 100,000 characters are read.
  On 90 stored postings (2026-12-23, a model's blind labels; all name a visa, a sponsor, citizenship or a clearance), a
  quote was found where one was labelled for pay in 52 of 54, years in 45 of 48, degree in 73 of 73, work authorization
  in 34 of 34 and clearance in 16 of 18.
  `get_job` adds the rest, its `state` and `profile_version` among it (`reason`: §9
  "The posting state"); `job_url` is the apply URL, redacted. Neither returns the stored `verdict` or `verdict_at`, and none of the web's
  display summaries. `list_jobs` takes one `state` (default `kept`, the remaining set: not known to be closed;
  an applied posting is in no state, so in no list), a literal `search` in title,
  company and location (and in the description with `search_descriptions`, off by default) and
  `posted_since`, newest posted first (§9 "The posted date"). `since_last_pass` lists only postings first stored or judged at
  or after the start of the newest pass that finished `ok` (returned as `since`).
  With `kept`, a row is one title at one company (letter case and outer spaces aside), its newest posting (`getKeptByTitle`):
  `repeats` holds at most ten others, each with its id, place, link, dates and `same_text` (the description is the
  same), and `more_repeats` holds the ids of the rest. They are often other places or teams, so none is dropped or cut. `total`
  counts postings and `titles` the rows, which are what is paged. `stating` (kept only) keeps the postings in which each named fact was
  found, and `not_stating` counts those left out. The other states, and the web, list one row per posting. `list_jobs` and `list_applications` page by offset (`page`, `limit` at most 100, `total`) and their searches
  are literal (`%` and `_` match themselves, as in the web); history is
  unpaged, newest first. An error the caller can act on (not found, an action's own error,
  an invalid argument) is returned as a tool error; any other is returned as
  a fixed message, never driver text or a database path, and the web logs the error itself
  (`loggable`, `lib/mcp/result.ts`): it can name the database path, a table or a column, and a JSON
  error quotes a few characters of the text it could not read. Prisma's argument errors quote
  the call's arguments, so of those only the call, the problem and the stack are logged, not
  a note or a description; no key is in an error. The server instructions mark job
  descriptions, notes, reason texts, scraped text and email text as untrusted data. A write key's also say to
  write only when the operator asks, to check for a duplicate before recording an application, never to
  guess when none or several match, and to propose each change read from email and wait
  for the go-ahead. `list_jobs` says that a read that failed or stopped early is never "no jobs".
  Both the instructions and `list_jobs` say that kept is not known to be closed, that
  `last_seen_at` is when the source last listed the posting, and to check the
  `job_url` before recommending one not seen recently. `list_jobs` also says how to show postings to the user: plain
  words and no field name, what to check, no guess at why one was kept, and what they can say next; an answer with kept postings
  repeats the short form of it as `how_to_show`, its first field, since a client can pass over a tool's description.
- **`app/api/health/route.ts`** — the Docker healthcheck probe: `SELECT 1 FROM
  job_postings LIMIT 1`, `200` or `503`. It names an application table on purpose (§6):
  against a missing database file SQLite creates an empty one, and only a real table
  name fails there.
- **`app/api/quota/route.ts`** — serves the quota snapshots of the subscriptions the stored
  settings run the stages on, `{snapshots: [...]}`, from `quota.json` beside the database
  (§7.1 `usage.py`, read by `lib/quota.ts`), each with its own `as_of`. A used backend with no entry, and a missing,
  broken or older file, is a snapshot with no numbers, never an error. The bar shows one
  block per snapshot: the numbers, "No usage recorded yet", or the login command.
- **Routes.** `/jobs`, `/applications` (`/` redirects there), `/companies`, `/runs` and
  `/settings`, each inside `AppShell` (`/sources` and `/activity` redirect to `/companies` and `/runs`).
  Its sidebar (a bar across the top on a narrow screen) is narrow, each page an icon over its name;
  inside Settings it holds the sections of Settings instead (`SettingsMenu`), under Back, which leads
  to the page before, and inside Setup its steps (`SetupMenu`). Its last item on every page is "Run now" (`RunNow`), with how long ago the last
  pass started; the worker's answer comes as a message. Around it: the Jobs badge (kept postings first
  fetched in the last 24 hours), the pass problem line when the user has to act (§9). While
  setup is open, Setup is the first page of the menu and `/` leads there. Each page loads only its own data. The web, MCP's texts
  and the user docs call a pass a run; the code, the tables and MCP's field names say pass.
  - **Applications** (`ApplicationsView`): the tracker. Add, edit, status changes with
    history, delete, CSV import and export, link to postings and unlink, the KPI grid and two
    charts (the timeline heatmap and the status flow Sankey, hand-rolled in SVG). The status flow
    shows an application still at `Applied` as "No reply recorded": the product knows only that
    none is recorded. What a failed call says is in
    §9 "A failed write says what is known".
  - **Jobs** (`JobsView`): the stored postings in one state at a time, the kept list by
    default, newest posted first ("The kept list", §9). Its writes are Mark Applied (with
    the link offer when an unlinked application matches), Not interested (`cutJob`, on a kept
    or in-progress row) and Rescue (on a cut row: `rescueJob`, §9 "Override writes"). The message after each, Undo included, names the state the posting is
    then in. A row opens the detail dialog: the state with its reason, the source check and the
    whole description in one scrolling area, and below it the row's actions, Not interested or
    Rescue by the same rule (a closed posting offers neither) and the same Undo. A decision
    that was stored, or that got no answer and so may have been, closes the dialog; a refused
    decision, or one the server rolled back, leaves it open. An Undo of the posting it shows
    closes it too, also when the Undo is refused, because the state shown may be out of date;
    only an Undo the server rolled back leaves it open. Toasts stay
    clickable over an open dialog. The dialog opens with the focus on the text; closing it
    gives the focus back to the row's button, or to the list when the row is gone. A posting
    whose URL is not http(s) has no link, in the row or the dialog. A search is sent 300 ms
    after the last keystroke; the state, the date and "Search in JD" apply at once, with the
    text typed so far. The rows of the older filters go at the first keystroke.
  - **Sources** (`SourcesTab`): the watchlist with each board's health; add by pasting a
    careers URL (resolved by `lib/board-url.ts`), edit the name or the address, remove after
    a confirm; the removal message puts the board back. An address is checked before it is
    stored (§9 "Watchlist"): the form asks for the answer every second, only while it is on screen.
    "Add several boards" takes up to 40 URLs, one per line (`lib/board-list.ts`), and runs the
    same check and add for each board in turn, named from its address; it reports every line,
    and stops at a check no worker took or at Cancel.
  - **Runs** (`ActivityTab`): the latest pass from the pass record
    (`lib/pass-record.ts`), its problems, the intake funnel (§9), the quota bar, and the
    timeline (`lib/audit-actions.ts`, §9): what the user and the AI client changed. "Run now"
    (`RunPassButton`, `lib/pass-request-actions.ts`, §7.1 `run.py`; one state with the sidebar's, `RunProvider`)
    sits in the status card, and in
    Setup when a run is owed and none goes: it says it uses the caps in
    Settings and what the last pass spent on a metered triage provider, then "Asked the worker to start", "Running since
    14:02" (off while the newest pass runs, within its interval, whoever started it), the refusal with
    the time to try again, or after 40 s, or once the worker answers `expired`, that the worker
    did not answer, with the command that starts
    it where it runs (a container, else native). The newest
    removal of a board that is off the watchlist has "Put back" on its line; pressing it keeps the
    loaded pages and leaves the focus on the line.
  - **Settings** (`SettingsSections`, the list in `lib/settings-sections.ts`): one section at a time, at
    `/settings?section=<id>`: What you need, Work you want, Background (the three parts of the one candidate
    profile form, `CandidateProfileForm`), Application answers (`ApplicationAnswers`, §9), AI provider (`ProviderSettings`, below), AI client
    (`AiClientSettings`, below), Fetching (`SourceSettings`, below) and Categories (`CategoriesEditor`, the
    application categories). A switch is the page's own state, never a navigation (`lib/use-settings-section.tsx`): Next drops the
    server actions still running when it navigates. Every section stays mounted, so unsaved
    edits stay; the menu marks a profile section that holds some. A field has at most one short
    note; the rest opens with its "?". A save
    makes no model call and asks no cost confirmation; the "?" of What you need says what a changed
    requirement costs (§9 "A posting waiting for triage"). What you need holds
    the requirements (the minimum salary among them) and the maximum required years
    (blank = no experience cut, told apart from 0); Work you want the
    preferences (target roles / open to / not interested) and the scope; Background education rows with a degree
    select and experience rows, with the derived highest degree. The form says that work in neither
    target roles nor open to can be cut, that a posting mostly of work in not interested is cut, and that
    triage waits for a target role. A block pasted into one of the three lists adds one entry per line, without a leading bullet or number, up to 30 entries; the form says how many it left out. One Save sends the fields the user edited
    through `setCandidateProfile` (actor `web`; §9 "A profile save"); it loads with
    `getCandidateProfile`. The whole form is
    read-only while a load, a save or a confirmation runs. "Discard changes" drops the edits
    and shows what is stored; a form that could not load offers a retry.
    Each of these server actions is given 10 seconds (`answer`, `lib/answer.ts`): Next runs a page's
    actions one at a time and a navigation drops the queued ones, which then never answer.
    After that the form opens again and a late answer is ignored. A save that got no
    answer keeps the edits, says it may not have happened, and holds Confirm back until the
    stored profile is read again. A confirmation that got none says the same and re-reads the page.
  - **AI provider** (`ProviderSettings`, `lib/provider-actions.ts`, the rules in
    `lib/provider-settings.ts`): the web is the only writer of `runtime_settings`'
    provider columns and of `runtime_secrets`. The user picks one provider, a model
    from a short list or by name, the base URL (`api`, `ollama`) and the effort (`codex`,
    `claude-code`: each its CLI's own values, empty is `medium` for `codex` and the CLI's default for
    `claude-code`). OpenRouter is one choice: with JEV it is stored as `openrouter-native`, with any
    other model as `api` at OpenRouter's base URL. Its models are searched in OpenRouter's own list
    (`lib/openrouter-models.ts`: read by the web server with no key, kept an hour), served by `GET /api/openrouter-models`,
    cut to those that take a JSON schema, answer in text, have a fixed price and a context of 32,000 tokens or more,
    with no batch variant, router or ended model; JEV and the measured ones first, then the newest, each with its
    price, and for the chosen one what 100 postings cost to read. A list that cannot be read leaves a few known names. What is typed is
    a search until a model is chosen or a whole `vendor/model` name is left in the field. Another provider starts with these empty. The form shows the key that provider needs, and any other stored
    key so that it can be cleared. Under "Advanced": the triage limit, and the spend cap
    (`openrouter-native` only). Caps are optional (empty stores NULL,
    no cap); a new install's form starts at 300 and $0.10. The form offers no `none`.
    A save is validated by the worker's own rules (the shared
    cases in `runtime-settings-cases.json`) plus two only a writer can refuse: a base URL
    with a query string or credentials, a fractional cap. A save that moves the provider's base URL
    deletes its key in the same transaction. Keys are write-only: set, replace and clear;
    the status read selects `name` and `updated_at` only; each write is audited with the
    name and the action, never the value. A provider and model that were not measured are labelled
    unvalidated, and the default Ollama model not recommended, both linking EVALUATION
    (`standing`); `codex` and `claude-code` are not offered for a container
    worker (§6), and a saved one reads "native deploy only". "Test connection" inserts a
    `connection_tests` row and polls it for two minutes; the worker answers it (§7.1
    `run.py`), so the web never holds a key. A claimed row with no result is still running
    until that wait ends; only then does the form report the result as lost. With no
    answer it gives the `--test-connection` command of the deploy, the container's or the native one.
  - **Fetching** (`SourceSettings`, `lib/source-settings-actions.ts`, the rules in
    `lib/source-settings.ts`): the Settings form and MCP `set_source_settings` write `runtime_settings`' source
    columns, both through `saveSourceSettings`: the Simplify feed on or off with its category keep-list (a JSON array of at most 50 names of 100 characters; the
    feed on with none is refused), browser sources on or off (with how the worker
    gets Playwright: the `worker-browser` image for a container worker, §6, else the install line), and the pass interval (a divisor of 24). A save writes only these four
    columns, is audited as `runtime_settings` ("Updated the source settings"), and is
    validated by the `sources_*` cases of `runtime-settings-cases.json`, which the worker
    runs through `settings.resolve`. When the last pass recorded browser sources on and
    `playwright: false`, the form says browser-source boards fail until it is installed.
    A save sends only what the user changed, and a setting left out keeps its stored value, so
    neither writer undoes the other's change to another setting. The watchlist
    boards themselves are on the Companies page.
  - **Setup** (`/setup`, `SetupFlowPage`, `lib/setup-actions.ts`): five steps, one shown at a time and
    named in the address (`?step=`): the profile, the companies, the AI provider, the first fetch, the
    first postings. A step opens once those before it are done; an address past that leads to the next
    step. The page asks the server every 1.5 s, so a profile an AI client saves, or a run, moves it on.
    Setup is open (`open`: in the menu, and where `/` leads) until a requirement, a target role
    and a provider are stored, the profile is confirmed, and one run that started after the
    confirmation has ended `ok`.
    Leaving the provider step asks for a run when none has read a board yet or the figures are stale. The fetch step reads the
    newest `ok` run that did: what it listed, how many titles it dropped with up to three of them, and
    how many a run would judge at 14, 30 and 60 days and at the stored limit: up to the limit that run
    fetched under, the stored postings in progress; past it, `titled_within` (§9) and what the feeds
    stored. When the title words changed since, or a watched board was never read, the figures are
    `stale`: the page shows none and asks for a new fetch. "Start judging"
    (`startJudging`) stores the chosen age, confirms the profile (`confirmCandidateProfile`: refused
    without a requirement or a provider, and when a version other than the one the page was opened with
    is stored; it sets `confirmed_at` once) and asks for a run, which the confirmation makes due at once.
    The last step follows that run from its pass record: boards read, then postings judged. Up to 14
    decided postings show one after another, a cut one struck, then shrunk and faded into the count;
    then the kept count with a link to them and to the cuts (`/jobs?state=cut`), or, with none kept,
    the requirement that cut most and the setting that changes it. While postings wait and none is
    kept it says so instead, and whether the provider, one of the run's limits or a profile too long stopped it.
    Below, it offers the application answers (§9), which no step waits for. Once the
    profile is confirmed the fetch step shows the last step.
    MCP `get_setup_status` returns `next_step` (`lib/setup-next.ts`: the step the page shows, as one sentence that
    says whether the client or the operator does it; null when nothing is left), `steps`, `complete` and, between
    the first fetch and the confirmation, `intake`, `wouldCut` and `first_fetch` (the page's counts by age and dropped titles); `steps` is pinned by the `setup` cases of
    `candidate-profile-cases.json`, which the worker's `requirements_candidate()` and `triage_inputs()` also
    run. Its step `aiClient` is optional: done on the first authorized MCP request, or on an MCP write
    already stored.
  - **AI client** (`AiClientSettings`, at
    `/settings?section=ai-client`, whether or not setup is complete): `ConnectClient`, also the
    first step of Setup, asks which client the user has and shows the steps of that one alone. One on this
    computer (Claude Code, Codex, Antigravity CLI, Claude Desktop, or any other by address and header): one
    button makes a client key named after it, read-only on request, inside its command or config; the key is in
    the component's state alone, so another choice or leaving the page loses it. One on the web (claude.ai,
    ChatGPT, the Gemini app): with no public URL, why it needs one, the Tailscale command and the field for it
    (`PublicUrlSettings`);
    with one, where to click, the address to paste, and a connect code shown once with its
    expiry. The stored public URL is checked on save, on request and each time these steps
    open, and the result is said above them; the Tailscale command is offered again only for a `ts.net` URL with no path. Both kinds ask every 2 s whether the client has connected (the new key
    was used, or a new grant of that vendor's host was signed in with) and say so. "Connected" (`ConnectedClients`) lists every key and OAuth grant with its last use: one from
    `.env` as that, with nothing to revoke; a grant by its client's name and redirect host, marked off while
    the public URL differs or is not set, and revoked with its tokens; the revoked ones folded. In Setup the
    "Set me up" text is folded until a client has connected. The commands and texts are the files of
    `apps/web/templates/mcp/` (`lib/mcp/templates.ts`), shown without their comment lines; each command points
    at the published loopback port with a bearer key (Claude Desktop through `npx mcp-remote`). The texts to give a client ("Set me up", "Suggest companies to watch", "Log an application", "Update
    statuses from my email", "Catch up from older email") carry the rules of the server instructions in the user's words, since a
    client may not show those. "Set me up" is the one setup text: it asks for a resume first and drafts from it, asks in two messages what a resume cannot say, every
    profile field between them, and saves after the user agrees; it ends with `get_setup_status` and names the two
    steps only the user can do, in the web: the AI provider and the confirmation. Last it offers to save the application answers (§9). In a client with no connection it
    prints each field to paste. No resume reaches the product. The catch-up is
    for a first connection: every application still at Applied, each searched from its date
    applied onwards in the client's own mail (the product reads none), proposed in batches.
    "Suggest companies to watch" has the client propose 20 to 40 companies from the profile in
    three groups, each with a reason and the careers page it found, leaving out the watched boards;
    it marks sponsorship only by a public record with its source, guesses no address, and adds the
    companies the user keeps with `add_source`, or prints their URLs one per line for Sources.
- **The fixed word lists**, each in its owner's module: §8, "Enums".
- **`lib/db.ts`** — the process-singleton Prisma client. It sets no pragma: Prisma 6's
  SQLite connector already defaults `busy_timeout` to 5000 ms, the worker's value
  (`db-pragma.int.test.ts`).

---

## 8. Data model

*Class: **Snapshot** — mirrors `schema.prisma` (the real source of truth); if they disagree, update this spec.*

Twenty-two tables, owned solely by `apps/web/prisma/schema.prisma` (`applications`,
`status_history`, `job_postings`, `watchlist`, `audit_log`, `app_settings`,
`requirements_verdicts`, `triage_verdicts`, `overrides`, `candidate_profile`, `application_answers`, `runtime_settings`, `runtime_secrets`,
`api_keys`, `oauth_clients`, `oauth_grants`, `oauth_tokens`, `connect_codes`, `connection_tests`, `board_checks`,
`pass_requests`, `pass_records`). The four OAuth tables (#421) hold hashes, client names, redirect URIs and
PKCE challenges only; the worker never reads them. Dates are stored as **ISO-8601 strings** for sortability and
timezone-independence (`date_applied` as `YYYY-MM-DD`; timestamps as full ISO with
millisecond precision to match Prisma / the worker's `_now()`).

The tables, columns and per-column meaning are in `schema.prisma`'s own comments; this
section holds only what the schema cannot show.

Relationships: deleting an application **cascades** to its `status_history` and
**nulls** the `application_id` on its linked posting, which returns to its state. A
posting is deduped on `(source, external_id)`; `application_id` is unique, so an
application links to at most one posting.

`job_postings.source_state` is `unknown`, `available`, or `closed`; only `closed` makes
the state `closed` (§9). New exact source listings begin `available` with a source-seen
time; legacy rows and a posting an AI client added (`added_by` `mcp`) begin `unknown`. The last-seen time may advance from an exact
listing or detail observation. Detail-check attempt time advances on every detail check and on
a closure by absence; the conclusive-check time advances only for a verified `found` or `confirmed_closed`
result. Inconclusive errors preserve the last confirmed state/time and use a fixed safe
error category (`source_check.SOURCE_ERROR_CATEGORIES`). The web reads a category outside
its own copy (`lib/source-lifecycle.ts`) as none, so a test pins the two lists and every
value the worker stores. Nothing rewrites a stored posting's content.
Provider errors do not claim a requirements verdict. The tracker separates the
current positive source observation and its last-seen time from the last conclusive
exact-ID detail-check time; a newer inconclusive attempt shows its attempt time without
assigning the older detail-check time to a possibly newer list-based source state.

**Enums** (one list each, in `apps/web/src/lib/`):

| List | Module |
|---|---|
| `STATUSES`, `ACTORS` | `constants.ts` |
| `WORK_AUTHORIZATIONS`, `SECURITY_CLEARANCES`, `DEGREES` (§7.1 `profile.py`) | `candidate-profile.ts` |
| `VALID_SOURCES`, `RECIPE_SOURCES` (mirror the worker's `config.py`, checked by `test_source_enums_sync.py`) | `sources.ts` |
| `CHART_STATUSES` (the statuses and `No reply recorded`, which is never stored) and the status colors | `application-status.ts` |
| `DEFAULT_CATEGORIES` | `category-actions.ts` |

Every status, verdict and state column is a plain `String`: the database checks no
vocabulary, and the code that writes a value owns it. That the worker issues no DDL is
held by a test (`test_the_worker_issues_no_ddl`), not by the database.

- **Statuses** (funnel order): `Applied` → `Screening` → `Interviewing` → `Offer` →
  `Accepted`; terminals `Rejected`, `Withdrew`.
- **Categories:** user-configurable, **not a fixed enum** — the list lives per-install
  in `app_settings` (key `categories`)
  and is edited in-app (the **Application categories**
  section of `/settings`). `DEFAULT_CATEGORIES` (Software
  Engineering, Data & Analytics, Product, Design, Finance, Marketing, Operations, Sales,
  Others) is only the seed/fallback before the user chooses. Category values are free-form
  labels — nothing in the pipeline reads them.

**Schema changes.** The schema is applied with `prisma db push` (`make db-push`, or the
compose `schema` service, which has no profile and runs before web and the worker on every
`up`), so there is **no migration history**. The push refuses a change that would lose data;
under compose `up` then fails naming `schema` and creates neither web nor the worker anew
(both depend on it with `service_completed_successfully`). Containers created before keep
running the old version on the old schema until the CHANGELOG's upgrade steps are done
(SETUP, "Upgrading"). To
the push a renamed table or column is one to drop, so `--accept-data-loss` is for a
deletion the upgrade notes name, after a backup, and never for a database that still has
`watched_companies` or `worker_runs`: it would empty the watchlist and the pass records. A
destructive change can lose `applications` / `status_history` data with no rollback. A
lost `./db` source gets a new empty schema from the push, not the health probe's 503 (§6).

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
| `application_id` set (the human applied) | none |
| `source_state='closed'` | `closed` |
| an override row | its decision, `kept` or `cut` |
| otherwise | the verdict: `in_progress`, `kept` or `cut`; none for any other value, which no code writes |

The worker writes the verdict once (`in_progress` until a stage settles it, then `kept`
or `cut`); the human writes the override and the application link; the source checks
write `source_state`. A cut's reason is the stage's stored result: the requirements
result for a requirements cut, triage's reasons for a triage cut, the override's reason
for the human's. `lib/posting-reason.ts` derives it once, for a kept or a cut posting
(`null` otherwise), as `{by, codes, text}`: `human` with the override's text when an
override decides; `requirements` with the failed checks when the requirements result
disqualified a cut, whether the code checks or triage's answers settled it, and as `text` those checks' notes ("located in India"), joined with "; " in
the order of the codes, `null` when none has one; else `triage` with its reason codes (`triage_given_up` when it gave
up), after `requirements_given_up` when the requirement checks raised on it. A note can hold text a model or the posting wrote, also one stored by an earlier version: it
is put on one line without control or invisible characters (zero-width joiners and non-joiners
stay, a run of them as one, as some scripts and emoji need them), cut after 300 characters, shown as
plain text in the web, and named untrusted data in the MCP instructions and `list_jobs`. A location note stored
as "on-site in X" reads "located in X": it is stored for remote and hybrid postings too. The
intake funnel counts each cut under that `by`, so it and MCP attribute a cut
alike.

```
fetch:        (new posting)                  -> in_progress, or cut with a requirements
                                                result on a gate miss
feed:         (surfaced posting, JD via board adapter) -> same gate; alongside fetch
requirements: in_progress, no application    -> cut (result in requirements_verdicts),
                                                else still in_progress
triage:       in_progress, passed            -> kept or cut (triage_verdicts; every
                                                confirmed pass; see "Triage outcomes")
closures:     kept or in progress, detail source, board 404/410 -> source_state='closed'
                                                (capped at 50/pass, kept first, then
                                                least-recently-checked; any other error ->
                                                left alone); and absence from 3 lists of a
                                                board off the watchlist
```

Normal ingestion (feed and watchlist) filters an explicit SmartRecruiters `active=false`
detail response at the adapter boundary: it inserts no posting, reopens no closed source
state and does not advance the source-seen time. A watchlist pass also closes the stored one. A
missing `active` value remains compatible with normal ingestion. This does not extend
to other adapters.

- **Triage outcomes** (#317, DEC-2). A posting that passed the requirements stage is in
  progress (verdict `in_progress`) until one of these settles it; nothing settles it by the calendar.

  | On a pass | Posting verdict | `triage_verdicts` |
  |---|---|---|
  | (a) triage answers | `kept` or `cut` | `complete`, the reasons |
  | (b) triage cannot run: no target role (`no_profile`), a profile too large for any request (`context_too_large`), no key, model metadata unavailable, `provider_unavailable` or a language model's outage, login or quota failure, the breaker, the triage limit or spend cap, `unknown_charge` | `in_progress` | unchanged, or `provider_error`; `failed_attempts` unchanged |
  | (c) `request_too_large` (deterministic) | `kept` at once | `given_up`, `error_category`, reasons `["triage_given_up"]` |
  | (c) `provider_error`, `invalid_response` or `timeout` with a later verdict in the same pass | `in_progress`; at the third counted attempt `kept` | `provider_error`, `failed_attempts` + 1; at 3 `given_up` as above |

  A failure is the posting's own only when it can point at its request: on the native path an
  HTTP 400, 413 or 422 (`provider_error`) or a reply that breaks the contract
  (`invalid_response`); on the `extract` seam an answer to other questions (`invalid_response`), a
  `timeout`, or a failure that names no cause (`provider_error`). An outage, a login or a quota
  failure, any other HTTP status included (`provider_unavailable` on the native path, its own category on `extract`), is the provider's
  fault, never an attempt. A failure counts only when a later verdict in the same pass
  ends its run of failures: a run at the tail of the queue, on a pass with no verdict, or
  of five consecutive failures (which stops the stage as the breaker whatever succeeded
  before it) counts nothing. Before the first call, the request is sized
  with an empty posting; over 48 KB, the stage is skipped as `context_too_large`. A posting
  that fails only in these ways (including one that fails last in the queue every pass) is
  retried on every pass with no bound: at most one call
  per pass (and, on `unknown_charge`, an uncounted charge), shown as waiting. The pass
  record's triage tally names the skip or stop reason and `waiting`, the postings still
  in progress for triage after the stage (one owed a requirements recheck included, an
  overridden one not); the Runs strip shows both in the pass's triage line, and for
  `no_profile` says to add a target role. A skip reason no version writes any more
  (`invalid_packs`) shows as stored.

- **The audit log keeps what it stored.** Snapshots of the candidate profile written by
  earlier versions can hold a custom triage context. The Runs timeline shows a profile
  change as one line without its payload, and MCP and the worker read no profile snapshot.

- **The timeline** (`getActivityTimeline`) reads `audit_log` alone, newest first by write time,
  then by id. A page starts below the last row shown, so no row is skipped or repeated when many
  share one time or others are written meanwhile; nothing limits how far back it goes. Every row is
  one line made from its payload, and a payload that cannot be read or lacks a name gives the
  row's id instead ("Edited application 12"). A posting is named by its stored row. Rows with a
  table name or a decision word from an earlier version read as today's. The line shows the
  time of the write in the viewer's zone; a status change or a new application also names the day it is
  for when that is another one. A status change stamped when it was made, on the server's day, names
  none: with no date asked for, that day can be the viewer's tomorrow. An application or a status change with no audit row (from before
  they were audited) is on the Applications page only. No MCP tool reads the audit log.

- **The kept list** (`state` `kept`, the default; #207) is the remaining set: it passed the
  requirements stage (nothing the posting states failed a requirement) and triage did not cut
  it, or the human rescued it. It is not known to be closed, which is less than open: some
  boards' postings are never closed, or only after three lists without them (§7.1 `run_expire`).
  MCP says so and leaves fit beyond that to the client. A kept row neither seen at its source
  (`source_last_seen_at`; with none recorded, `created_at`, when it was stored) nor conclusively
  checked (`source_last_checked_at`) in the last 7 days reads "Last seen 12d ago" in the table, counted from the later of the two, also
  when its board left the watchlist; that is no state, no filter and no change of order. A posting kept
  because triage failed for good on it is listed with the reason `triage_given_up`.
  The line above the list is the same on every install; that triage is not set up is Setup's
  to say (§7.2). The Jobs nav badge counts this
  view's rows first fetched in the last 24h. `postedSince` (a `YYYY-MM-DD` cutoff the UI computes in the viewer's local days for 1 / 7 / 30, matching the row's "3d ago") bounds the posted day; the only
  sort is newest posted.

- **The posted date** (#472). `posted_at` is the date the source gives, `YYYY-MM-DD`, or NULL
  when it gives none. The **posted day** is `posted_at`, else the first ten characters of
  `created_at`, the UTC day the posting was first stored; both are the same kind of text, so
  they compare as dates. The list is ordered by it and then by id, both descending (a total
  order: a page neither skips nor repeats a row), and `postedSince` (MCP `posted_since`) bounds
  it, so a posting with no date neither sinks nor drops out. The web never calls that day a
  posted date: the row says "first seen 3d ago", the link dialog "first seen 2026-06-01". MCP
  returns `posted_at: null` beside `created_at`. No stage reads either date. A row stored
  before #472 can hold the day it was first stored as its `posted_at`; the script of CHANGELOG
  "Upgrading past the stored posted date" clears it only where the source gives no date today.

- **The state filter.** `getJobPostings` takes `state`: one of the four, evaluated in SQL before paging and count; any other value, and the retired `stage` key, is refused. `getStateCounts` counts each state and `none` (MCP `get_ats_overview`). No stage decides a verdict from `overrides`. The worker derives "in progress" on its own (`db._PENDING`), beside `STATE_SQL`; one fixture, `apps/worker/tests/fixtures/posting-state-cases.json`, gives each case's state and whether each stage queues it and stores its result, and both suites read it. The worker reads `overrides` in four places: to leave an overridden posting out of the waiting count, to leave it out of the requirements recheck, to spend the closure checks on kept and in-progress postings only (`db._DECIDED`), and, for fetch, to list the rescued postings with no description (`db.rescued_without_description`, §7.1 `fetch/`). An overridden posting whose completed result is out of date is neither checked nor triaged until the override is cleared; one whose last result is a provider error is still retried. Otherwise a posting the human cut is still checked and triaged, and its stored verdict sits under the override. The override is not bound to the posting's content, and `kept` rescues a requirements cut into the kept list. Each row shows the candidate profile version its verdict was judged under (triage's when it completed, else the requirements stage's), and a kept or cut row its reason (`lib/posting-reason.ts`, the one derivation MCP also returns) in one line: "Cut by the requirements stage: degree", "Cut by triage: preference_weak", "Cut by you: Not interested", "Kept by you: Rescued" (the web's own two reasons; overrides stored by earlier versions end in "(web)"); a kept row triage kept with no reason code shows none. The detail modal shows the state and the same line. Its list and count query `job_postings` directly and do not run membership scans. Order is the posted day, newest first, then id ("The posted date"). Metadata search is default, and `all_text` adds description search with literal escaped `%`, `_` and `!`. The detail modal shows source state and check timing (the table shows only the "Last seen" age above); a failed latest attempt does not overwrite the last confirmed state/time, and the column default `unknown` is not shown as a source state. Full JD text is not rendered in the table and remains available to the detail modal through the stored description, without a provider call. `created_at` describes discovery time. Source lifecycle timestamps are the stored values, or null when none is stored. The view is read-only except Mark Applied, Not interested and Rescue, which name one posting by id and not the view that offered it; no display component imports a server action, and `JobsView` wires exactly these and Undo (`readonly-dashboard.test.ts`). Pending or failed list requests, and a search still waiting for its last keystroke, do not display a previous page as though it matched the current filters, in whatever order the answers come.

- **Closure** is `source_state='closed'`, written by `run_expire` (only on an
  unambiguous 404/410 from the board's own per-job endpoint, or smartrecruiters' `active: false`,
  never on a timeout, bot wall, or 5xx), by that same field on a watchlist list, and by absence
  from 3 consecutive successful board lists (a board
  stopped early is not one), on the watchlist or off it. A closed posting is not checked, not triaged, not
  rechecked, and not kept; a later list observation reopens it.

- **Stage gating is strict:** `run_requirements` processes postings in progress with no
  application; `run_expire` only open, unapplied rows from detail sources. A failure in one posting never aborts the batch. The stage
  calls no provider and has no cap. An
  ingest-gate cut stores its requirements result (including
  `disqualification_reason`) in `requirements_verdicts`, so the cut has its reason.
- **Nothing is cut before the profile is confirmed.** Until then `run_fetch` and `run_feed`
  get no candidate: a posting in scope is stored in progress whatever the requirements say (a
  stub-gated board makes its detail call; one with no description, or whose detail call
  failed, is not stored, as on any pass), and the dry run counts what the current requirements would cut. Scope
  drops (title, age) apply throughout, and until a confirmed pass has ended `ok` each pass applies them again to
  what is stored: a posting they refuse now, from a source, never judged and with no override or application, is
  deleted, as the fetch would have dropped it (`run_rescope`). The first confirmed pass applies the requirements
  stage to the waiting postings before any model reads them,
  and from then on the gate also runs at fetch.
- **A pass judges postings only under a profile that was confirmed when the pass read it.**
  The profile and `confirmed_at` are one read at the start of the pass. A pass that
  started unconfirmed runs no model stage, whatever is confirmed meanwhile; the later
  `confirmed_at` makes the next hourly tick run a pass (`pass_due`). The web confirms
  only the stored version its click names: the one Setup's page was opened with
  (§7.2 "Setup"). `confirmed_at` is
  stamped just before its transaction commits: a pass that starts and reads the profile
  between the two, in a later second than the stamp, gets no catch-up pass, and its
  postings wait for the next pass.
- **A profile save writes only what the user edited (#436).** The form compares each field
  with the stored one it showed and sends those that differ (an edit that was put back is
  none), each with the value it was edited from (`base`). When a sent field holds a third value
  by then, whoever wrote it, nothing is saved: the form keeps the edits, takes over the
  other stored fields and names the value stored now, and the next Save replaces it. So a
  list edited in two places is never merged and never silently cut short. A save with no
  edit writes nothing. After any read or save the form shows the stored value of every
  other field and names the ones that changed since it last showed the profile, beside the Confirm
  button too. After a save with no answer the next one first reads the profile: the values
  that save sent count as the form's own, and a field put back since is sent again. That ends
  when the form has shown the stored profile again (a discard or a save): a lost value found
  later is a change like any other, kept and named. If nothing was written by the time the
  profile is read, the form says that the save can still arrive. A refused save names the
  fields it was refused for, and the fields that keep an edit are not named as shown. The whole form
  is validated, so a stored clearance outside the list blocks a save until it is replaced. MCP
  `set_candidate_profile` sends no `base`: the fields it gives replace the stored ones.
- **The stub gate decides which detail calls a pass makes.**
  For `fetch.STUB_GATE_SOURCES` (§7.1 `fetch/`) `run_fetch` hands the adapter a `keep`
  predicate that judges each list stub before its detail call: a title or age miss is
  `drop` (no detail call, never stored), a deterministic requirements miss is, once the
  profile is confirmed, `discard` (no detail call, stored un-hydrated), anything else `hydrate`.
  A rescued posting with no description is `last`, hydrated after the others, whatever it misses (§7.1 `fetch/`). `run_fetch` re-runs both
  filters and the requirements gate on what comes back, so where the stub carries the
  title, location and date its detail would (phenom, icims, a recipe whose
  `detail.fields` sets only `description`) a gated board stores the verdicts an ungated
  one would; a recipe detail field that overwrites `job_title`, `location` or
  `posted_at` is judged on the list value. workday, smartrecruiters and oracle honor only
  `drop`. Any other verdict hydrates.
- **A posting with no date passes `max_age_days`** and is stored with no `posted_at`. Text that is not a
  date and a date before 2000-01-01 are no date (§7.1 `fetch/`).
  `max_age_days` is the one age setting: a stored posting is evaluated whatever its age.
- **Each posting is evaluated once.** A stored verdict never leaves its value; a profile
  edit, a content change or a model change re-queues no posting that has one.
- **A posting waiting for triage is checked under the current requirements first.** It has no
  verdict yet. When the `candidate_hash` of its requirements result is not the current
  candidate's, or is missing, the requirements stage checks it again, and triage does not
  take it until that check passes. An edit only to fields that stage does not read, the maximum
  required years among them, leaves the hash, and so the result, as it is. A recheck costs no call. A closed
  or applied posting is not checked again, nor is an overridden one.
- **`now` is injected** per run (ISO-8601 UTC ms), making the pipeline
  deterministic and testable without a clock or network.

**Feed ingestion** (`run_feed`, optional):

- **A feed is a transport, never a `source`.** Each surfaced listing is resolved to
  its underlying board `(source, slug, external_id)` and ingested under that board's
  source, so dedup on `(source, external_id)` holds across the feed, the watchlist,
  and repeated passes. The resolver's id matches the adapter exactly for
  `lever`/`ashby` (uuid), `greenhouse` (numeric), `smartrecruiters` (posting id) and `oracle`
  (requisition id, under the same `{host}/{site}` slug as the career site's board);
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
  through the **same** `scope.prefilter_postings` `run_fetch` uses — one ingest rule
  for both paths, so they cannot drift apart. Both gates run *before* the resolve,
  the earliest point that saves anything: a refused listing costs no URL resolve, no
  board detail fetch and no requirements call. For a listing that would have *ingested*
  those are one-time costs (`existing_external_ids` prunes it next pass); what recurs every pass is the resolve for whatever
  never lands. A listing the operator's config refuses is dropped outright,
  **not** counted as unresolved. The feed's
  own field names are translated first (`_feed_posting_view`): the feed publishes
  `title` where the filter reads `job_title`, and `date_posted` as a **Unix epoch
  int** where the age gate parses an ISO date. Both mistranslations fail *silently*
  and in opposite directions — an unmapped title matches no keep-list, so the feed
  ingests nothing; an unmapped epoch is unparseable, so `max_age_days` never fires —
  which is why the mapping is pinned by tests rather than left implicit.
  `util.to_iso_date` reads the date, as for the boards (§7.1 `fetch/`): a listing whose
  value it reads as no date is kept.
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
  is distinguished from a genuinely-empty board: the raise counts every id that group's
  feed listings surfaced as `list_fetch_failed` instead of silently dropping them. A
  surfaced posting the board returned that fails `_valid_posting` (the watchlist's
  validator) is not stored and is counted as `empty_description`.
- **Unresolvable listings are counted, not silently dropped.** The pass record's
  `unresolved_by_reason` counts each listing the pass could not read: a URL that maps to no
  supported board and job id (`unsupported_host`, an *unparseable* workday URL included;
  `embedded_greenhouse`, whose page gives no board token), and the fetch failures above and
  below. Which listing it was is stored nowhere, and nothing marks one as failed: every pass
  that lists it tries it again, and stores it once it can be read. One
  bad board never aborts the batch (per-group try/except, mirroring `run_fetch`).
- **Detail-fetch sources fetch one job per surfaced id.** A source with a per-listing
  `fetch_one` (`fetch.DETAIL_SOURCES`: workday, smartrecruiters, phenom, oracle, jobvite) is ingested by
  fetching each surfaced id directly via `fetch_one` (per-id try/except → one bad
  listing skipped), not by listing-then-filtering; its `external_id` is exactly the
  resolved id, so no keep-filter is needed.
- **Silently-broken scrapers are made visible, and the count says which break it was.**
  A detail-fetch failure is counted under `unresolved_by_reason` like an unresolvable URL
  (the intake funnel's `unreadable`), rather than vanishing into the swallowed per-listing
  exception: a raise or a `None` as `detail_fetch_failed` (usually a dead req), a posting
  that came back and failed `_valid_posting` as `empty_description` (a broken parser). A source that resolves ids but keeps none additionally prints a
  collapse warning naming the split. (Canary self-tests and proactive banner alerting are
  deferred — see BACKLOG "Monitoring".) These sources are **feed-only**: they
  cannot enumerate a board, so they are absent from `VALID_SOURCES` (not
  watch-listable).

**Watchlist** (table `watchlist`):

- **DB-owned, single source of truth.** The worker only reads `watchlist`; the
  web's Companies page and MCP `add_source`/`remove_source` write it. An empty table
  fetches no board and is never refilled. Dedup on `(source, slug)`.
- **Adds, edits and removes are audited.** `addToWatchlist`, `editBoard` and
  `removeFromWatchlist` write an `audit_log` row (actor, full row as JSON; an edit
  `{before, after}`) in the same transaction, and the timeline lists them. The worker never
  reads `audit_log`.
- **A removed board can be put back, recipe included (#558).** `putBackBoard` takes the
  removal's `audit_log` row, reads the board from its payload on the server and stores it again,
  without a board check, under the slug it had even if today's rule for a new slug refuses it. The web
  offers it in the removal message and in Runs, also for a board an AI client removed. The board
  starts at `never_fetched`. MCP cannot put a board back.
- **A board's address can be changed (#558).** `editBoard` (web only) changes the name or
  the `(source, slug)` of the same row, and with a new address clears the `last_*` columns. The page
  sends only what the user edited, and an address with the one it replaces: if the stored one is
  another by then, the edit is refused. The web writes no stored posting. On the same platform the
  worker keeps a stored posting open while the new address lists it (§7.1). On another platform
  the ids differ, so a job that is still open can be stored a second time, and the form says so.
  A recipe board's address is in its recipe: only its name can change.
- **MCP never returns a recipe.** `list_sources`, `add_source` and `remove_source`
  (`lib/mcp/`, §7.2) carry `has_recipe` only. The stored row, the `audit_log` payload,
  the web's `getWatchlist` and the loopback, key-scoped `/api/v1/watchlist`
  response carry it as stored.
- **Each board's last pass is on its row (#231).** `run_fetch` overwrites the
  `last_*` columns per board per pass (`db.record_board_health`): `ok` with the figures
  the `[fetch] ... fetched= stored= new= bodyless= detail_failed= desc_median=` line
  prints, or a failed fetch's closed error category with NULL counts, and the pass goes on
  to the next board (PRINCIPLES 6). A board stopped early (phenom, workday, smartrecruiters or oracle, once its first list page was read)
  stores what it walked and records the stopping error's category with the figures; the
  web Companies page shows it as `fetch_failed` (any status but `ok`), though its postings
  were stored. `fetched` is what the board listed (a stub-gate board: the stubs the gate
  judged); `stored` is postings stored with a description — a gate cut is stored as a
  requirements miss and is not counted here, nor is a bodyless posting; `new` is how many
  of the stored ones were inserted; `detail_failed` is stubs the gate passed that came
  back as nothing (workday, smartrecruiters and oracle return nothing for a failed or throttled
  detail GET; a smartrecruiters detail reporting `active: false` is not counted; phenom
  and the `_detail` adapters return the posting without a description, which counts as
  bodyless); `desc_median` is the stored postings' median, NULL when `stored` is 0. The rest is in
  `dropped_title`, `dropped_age`, `cut` (the gate) and `inactive` (its detail says closed), taken from
  the tallies of the pass record, so `fetched` is the sum of these four, `stored`, `bodyless` and
  `detail_failed`. A posting stored on an earlier pass is counted by what this pass made of it: `stored`
  while in scope, `dropped_age` once it is too old. Two columns outlive the pass: `last_ok_at`, when
  a pass last ended `ok`, and `ever_listed`, 0 while no pass has seen the board list a posting since
  it was added, 1 after. Both are filled from the previous record where a row is older than the columns,
  and are NULL, "not known yet", where that does not say. A new address clears them too. The Companies
  page shows them: a failed board's "last fetched well" day, from `last_ok_at`, the counts beside "0 stored", and "Listed
  nothing since it was added: check its address". A
  failed write of the record itself (a locked DB) is logged `health not recorded` and
  changes nothing else. A `browser` row skipped while browser sources are off is recorded
  `disabled`. One rule reads them as `health`, first match: `never_fetched` (status NULL),
  `disabled`, `fetch_failed`, `stopped_listing` (a `custom` or `browser` board with a stored
  posting listed 0: its recipe may match nothing any more, the page may not have loaded, or
  no job is open, and the worker cannot tell which; stored postings are found by source and
  slug, so a board added again under another slug reads `empty`), `empty` (any other board that listed 0);
  with `stored` 0, `details_failed` if any
  detail failed, else `bodyless` if any came back bodyless, else `stored_zero` (each
  posting was dropped by the title or age filter, cut by the gate, or reported closed by
  its detail); with some stored, `details_failed` or `bodyless` when that cause is over
  half of what reached hydration (stored + bodyless + detail_failed); `teaser` (median
  under 1500 chars); `ok` — in the web (`lib/board-health.ts`, for the Companies page and MCP
  `list_sources`), pinned by `worker/tests/fixtures/board-health-cases.json`. The worker
  stores the figures and reads no state from them; its health line flags a teaser by the
  same threshold.
- **One rule reads a board from a URL (#413).** The web (`lib/board-url.ts`), the worker's
  `resolve_board` and the onboard-board probe run the same cases
  (`board-url-cases.json`). A first path segment that is a route on the source's hosts (`embed`,
  `j`, `oneclick-ui`) names no board on any of them, and the two Workday host labels are plain
  host labels as written. An Oracle career site is
  `{host}/hcmUI/CandidateExperience/{lang}/sites/{site}[/...]` on a host of four or more labels
  ending `.oraclecloud.com`; the slug keeps the host whole. The rule reads pasted URLs only: a stored row is fetched by its
  source and slug, listed and removable whatever today's rule says of its URL.
- **A Phenom board is mostly a guess, and a guess needs a passing check (#558).** Phenom runs on the
  company's own host, so the rule above names none. `maybePhenom` (`lib/board-url.ts`) reads the slug
  `{host}/{domain}` from a URL. Only Phenom's list request with a host name in it
  (`/api/pcsx/...?domain=acme.com`) is certain. A URL with `careers` in its path or host is a guess; its domain
  is `?domain=` when that is a host name, else it comes from the host. Two-part country suffixes are
  a short list in the code, and a host whose company part it cannot tell gets no guess. The actions store a
  guess (add or changed address, `/api/v1/watchlist` included) only when the board's latest check of the
  last hour passed: no "Add anyway", no `add_anyway`. The refusal says that the site was tried as Phenom only
  when the site answered, never after a bot wall, an error or no answer.
- **A board is checked before it is added, the same way everywhere (#558).** The Companies
  page, MCP `add_source` and onboard-board's
  `add_watched.py` read a known-ATS board's list once and add it only if it lists a
  posting, never making a per-posting detail call. `add_watched.py` runs on the host,
  reads the key from `ATS_API_KEY` or `~/.config/ats-mcp/api-key`, never opens the DB,
  and adds a recipe board unfetched: the skill first runs `check_recipe.py` on saved
  responses, which refuses a recipe with no well-formed posting, with no description, or
  with a median description under `db.TEASER_MEDIAN_CHARS` unless the user accepts it. It
  estimates what `fetch` would return for the saved list through the executors' own code and
  takes every figure from that: a posting with no public detail address keeps the list's
  description, one whose detail page was not saved is read from the saved page with the median
  result, and one the worker would drop counts as 0. Board text is printed escaped, and detail
  addresses quoted for a shell. The web cannot fetch, so for the Companies page and MCP the worker
  daemon reads the board (`board_checks`, §7.1). A 404, an empty list, a fetch error or no answer
  within 40 s stops the add, and the reason is given. The user can then take the board
  all the same: "Add anyway" in the web ("Change anyway" for a new address), `add_anyway` in MCP.
  The server takes `add_anyway` only when the latest check of that board in the last hour was refused or got
  no answer, and says in its answer that the board was added without a passing check; else it runs the check.
  A duplicate, one added at the same moment included, or a malformed slug can never be forced.
  `/api/v1/watchlist` checks nothing: its caller has.
- **Several boards at once are single adds in turn (#585).** The Companies page's "Add several boards"
  takes up to 40 non-empty lines per submit. A line that is not an http(s) URL, a site no rule
  names, a board already watched and a second line naming the same board (source and slug compared
  exactly, as the server does) are reported without a check. Each other line is checked and added
  as one add, one after another: the daemon answers board checks one at a time and drops a request
  older than 40 s, so checks sent together would expire. A board that did not pass is reported with
  its reason and not added; only the single add takes it anyway. A check that no worker took stops
  the run, and Cancel stops it before the next line: the lines left are "Not checked" and stay in
  the form. Leaving the page adds no line after the one being checked.
- **A browser board added while browser sources are off is warned about, not refused
  (#233).** `addToWatchlist` (Companies page, `/api/v1/watchlist`, dry run included) reads
  the flag from the latest pass record (`pass_records.config_json.browser_sources`) and
  returns a `warning` unless that pass recorded it on. Neither the URL form nor
  MCP `add_source` can add a recipe board today, so the caller that sees it is an
  `/api/v1/watchlist` add with a recipe.

**Web ↔ pipeline seam** (`lib/job-actions.ts`):

- **Posting lists** (`getJobPostings`, `state` ∈ `in_progress`, `kept` (default), `cut`
  or `closed`, one per list; `getStateCounts`). `stage`, `bucket`, `minScore`,
  `cause`, `triageStatus` and the `score` sort are rejected filter keys. Every row carries
  `state`, `verdict` (stored), `application_id`, `profile_version`, `reason`
  (`lib/posting-reason.ts`) and `override` (the human's decision, or null).
- **Override writes** (`setOverride`, `clearOverride`, `cutJob`, `rescueJob`, `undoOverride`) each run in
  one transaction with their audit row and answer with the `state` the posting is in after the
  write. An override on a closed or applied posting is stored and moves nothing: the answer is
  `closed`, or null with an application. MCP `override_job` returns that `state` beside the
  `override` it set or `cleared`.
  - `cutJob` (the web's Not interested) and `rescueJob` (its Rescue) decide on what is stored,
    not on the row the page loaded.
  - `cutJob` stores a `cut` override. Over a cut already stored, by the web or over MCP, it
    writes nothing, so that cut keeps its reason and actor: the message is "Already cut", with
    Rescue in place of Undo. MCP `override_job` replaces any override; the same
    decision with no `reason` keeps the stored one, and an empty `reason` removes it.
  - `rescueJob`: a `cut` verdict gets a `kept` override. A cut the human made over any other
    verdict is cleared, so an unjudged posting goes back to in progress and waits for its
    verdict. A posting that is not cut any more is left as it is, and no Undo is offered.
  - `undoOverride` names one write by its audit row and puts back what that write replaced: the
    earlier override with its reason, actor and time, else none. The audit row of the undo says
    `web`. It is refused once anything else was decided on the posting (another tab, MCP, an
    Undo already made), so it never takes back a newer decision, and when the audit row does
    not say what was replaced. An Undo pressed from another page, or after coming back, has
    the Jobs page on screen read its list again.
  - The web gives each of these writes 10 seconds and reads the list again whatever the
    answer; one with no answer says that it may have been stored ("A failed write says what
    is known").
- **A posting an AI client found** (`lib/mcp/add-posting.ts`, MCP `add_posting` only, actor always `mcp`; #570,
  [design](specs/2026-12-22-add-posting.md)): one posting per call, with the text the client
  read; nothing is fetched (N6), and the text is untrusted like every description. A job URL that
  carries its board adapter's id, in the adapter's case (greenhouse `/jobs/{id}`, `?gh_jid=` and
  `embed/job_app?for=&token=`; lever and ashby uuids; smartrecruiters; workable; oracle
  `.../job/{id}`; `lib/posting-url.ts` `postingKey`, the key the feed's `resolve_url` derives from
  each form it reads, one fixture for both) is stored
  under that board's `(source, external_id)` and `company_slug`, so the board's later list or the
  feed meets the same row and closure treats it as that board's posting. Any other URL is stored
  under the source `client` with its `postingUrlKey` as `external_id` (host, path, every
  non-tracking query pair sorted, the fragment; secret values redacted; stricter than
  `urlIdentity`, which application matching keeps): no source reads it, nothing closes it, and
  `source_lifecycle.source_read` is false. A stored posting with that key, or with the same
  `postingUrlKey` and the same title, is the answer whatever its state (`added` false,
  `matched_by` `key` or `url`, its state and application; `cut_reason` ignored), and nothing is
  written. A `client` key stored under another title is refused: the URL names a page of several
  postings. A new one is stored in progress with `added_by` `mcp` and
  an `add` audit row of entity `job_postings` (the URL through `sanitizeUrl`, the description only counted); the title lists and
  the maximum age do not apply, both stages do. `cut_reason` stores a `cut` override with it, in
  the same transaction. `source_lifecycle.added_by_client_at` dates it; the Jobs row and the
  posting say "Added by an AI client". A Workday, iCIMS, Pinpoint, Phenom, Jobvite or recipe URL
  is a `client` posting, and a later collection of its board stores a second row.
- **`markJobApplied(id, category, actor?, { date?, createNew? })`** takes a posting in any state or
  none, so one that closed, was cut or got its verdict after the list loaded can still be marked:
  that the user applied is a fact. It refuses a missing posting, one that has an application
  and a malformed date. It runs in a `$transaction`: when an unlinked application
  matches the posting by `url` or `title` (below) it writes nothing and returns it as `match`,
  unless `createNew`; else it creates the
  application (`status='Applied'`, dated `date`, default today, `category` chosen by the user at apply time from the
  configured vocabulary — free-form, default `Others` when blank — url from `job_url`) and atomically
  links it to the posting (audited `link`), which takes the posting out of every state. Application and
  link are created together or not at all.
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
  application is created without a `job_id` (`addApplication`: the web form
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
  the pair again by itself. MCP has no unlink.

**Application invariants:**

- **Status is the latest history row.** `applications.status` is the status of the
  application's latest `status_history` row by `timestamp`, ties by `id`, or `Applied`
  when none remains; every status write recomputes it in the same transaction. A
  backdated change is recorded but does not become current unless it is the latest.
- **Creation writes the initial `Applied` row.** `addApplication`, `markJobApplied` and
  CSV import create through one function (`createApplication`: the row, its history, the `add`
  audit row, the link), which inserts an `Applied` row at the start of `date_applied` (`T00:00:00.000Z`,
  clamped to now so a same-day change sorts after it); a non-`Applied` creation status
  adds a second row on the same timestamp. An edit of `date_applied` moves the first row (below).
- **A blank name and a bad date are refused.** `addApplication` refuses a blank (empty or
  whitespace) company, title or date, a `date_applied` that is not a real `YYYY-MM-DD` day
  and a status not in `STATUSES` (none given is `Applied`). `updateApplicationDetails`
  refuses a blank company or title and a bad date only in a field the edit changes, so a
  row stored with one can still have its other fields edited. A refusal writes nothing of
  the save. The add form is cleared, and the dialog leaves edit mode, only when the write
  was made; after a refusal or a failed call each keeps what was typed. Both forms are
  locked while their write is in flight, and the dialog does not close then.
- **A failed write says what is known.** On the Applications page, its link dialog and the
  category editor, a write the server failed (Next marks its error with a digest; its
  transaction rolled back) reads "The change could not be saved". One with no answer (none
  within 10 seconds, as Next never settles a call that a navigation dropped, a lost
  connection, or a reply that is no action's result) may have been stored: the message says
  so and stays until it is closed, the form opens again with what was typed, and the
  Applications page is read again (the category editor only keeps its list). Trying again is safe: an add finds its duplicate, an edit that is stored changes
  nothing, and a status already recorded is refused. A field of an unanswered edit is sent
  again also when it was put back, because its change may be stored. When the list, or the figures, charts and
  category filter, cannot be read again, the page keeps what it showed, says it may be out of date and offers
  "Load again"; a list with no rows then does not read "No results". A page button moves the
  paging at the click and the label ("Showing 11-20") with the rows; a page that cannot be read
  gives the paging back to the rows shown. The last load asked for decides what is shown: a late
  answer for another filter or page is dropped. A page past the end (its only row was deleted) loads
  the last page. A page just rendered is not read again. One that Back or Forward brings back, as it was
  first rendered, is. So is the first one opened after an application was written elsewhere in the same
  tab, also when that write ended long before, and an open one when a write it did not start itself
  ends (`lib/application-writes.ts`: a Mark Applied or link on Jobs goes on when that page is left).
- **A category in use is offered where it is needed.** The table's filter lists the configured
  categories, then every other one an application has (`getCategoriesInUse`, read again after
  each write), and the one filtered by while it is chosen. The edit form lists the configured
  categories, then the application's own ("No category" when it is blank) and the chosen one, also when the
  configured list changes under the open form, so it shows what is stored and sends a category only when
  the user changed it; a blank one put back is stored blank. The add form and Mark Applied offer the configured list.
- **Correcting `date_applied` moves the first history row.** In the same transaction the
  `Applied` row written at creation is restamped from the new date by the creation rule, and
  the status is recomputed, so a status recorded between the two dates becomes current. The
  save is refused when the new date is after the day of the next history row; the refusal names
  that status and day, and says how to change them: delete the status, save the date, add it
  again. (An application created with another status has a row on its date applied, so a later
  date always needs this.) A row's day (`historyDay`, which the history dialog shows too) is the
  UTC day of a stamp at exactly midnight or noon UTC, a day somebody chose; any other stamp is
  an instant, and its day is the one in the editor's time zone (`time_zone`, sent with the
  date; else the server's). East of UTC such a row can precede the UTC start of its own day:
  the first row then takes its stamp. No mark on a
  row says it is the first (`firstAppliedRow`): it is the row an earlier date edit moved
  (named by that edit's audit row), else the only `Applied` row stamped at the start (UTC)
  of a day that is or was the application's `date_applied` (from its audit rows), or between
  the creation's `last_updated` and its audit row. With no such row, or more than one, only
  the column changes: the user deleted it, or it came from the #243 backfill with a stamp
  just before an older row. A second row written at creation (a non-`Applied` status) stays.
- **Notes written elsewhere are never overwritten.** The edit form sends only the fields
  the user changed, so an edit leaves what another writer stored in the others. A notes
  edit also sends the text it started from (`notes_from`; after a save with no answer, what that
  save sent as well, since either may be stored); when none is the stored text
  (no notes and empty notes are the same), or is not given, the whole save is refused. The
  form then keeps what was typed and the next edit starts from the stored row. The MCP
  append reads and writes in one transaction, so it keeps a web edit and another append.
- **Status changes append history.** `updateApplicationStatus` rejects values not
  in `STATUSES`, rejects a no-op (same as the current status) and a status its history already
  has on the same day, naming that row: the same change sent again, after a lost answer or a
  second reading of the same mail; it names the current status too, which may not be the one
  expected. The `Applied` row written at creation counts. The day asked for is the date given, else
  today in the zone of whoever asks (the web sends its own; MCP gets the server's, `TZ`). A
  status change's row is on the day it was recorded for (`day` in its audit row) and no other: a
  date that has not begun in UTC is stamped now, and an evening west of UTC is the next day there, so
  the history can show a neighbouring day. A row with no such day is on the day the history shows
  (`historyDay`, in the same zone), and a creation's rows on `date_applied` too (`rowOfDay`).
  So a status left and taken up again on one day is refused too: the later row, if it was
  wrong, is deleted instead. Only this action checks it: a creation, a CSV import and a move of
  the first row write what they did. Otherwise it, in one transaction,
  inserts a `status_history` row and recomputes the status. Timestamp: a date at
  `T12:00:00Z`, never later than now (so a future date cannot outrank later changes;
  the dialog's date input is capped at today); no date, or today's date (in the same zone;
  the history dialog sends its today default as no date), is now, so same-day changes
  order by when they were made.
  It returns `{ status, recorded }`: the current status after the write and the one
  requested. The UI says when they differ; MCP returns both.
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
- **`deleteHistoryItem`** reads and deletes the row and recomputes the status by the same rule
  in one `$transaction`.
- **`deleteApplication` frees its posting.** The cascade deletes the history and nulls
  `job_postings.application_id`, so the linked posting returns to the state its stored
  facts give it and `markJobApplied` can mark it again.
- **Every application write is audited.** Create (`addApplication`, `markJobApplied`, CSV import),
  detail edit, status change, history-item delete and delete each take an `actor`
  (`web` | `mcp`) and write one `audit_log` row (`entity='applications'`, `entity_id` =
  application id) in the same transaction: action `add` (payload: the row), `update` /
  `status` / `remove_history` (`{before, after}`, plus `history` or `removed` for the
  history row, and for a `status` the `day` it was recorded for; an `update` that moved the first history row adds `moved`, that row's
  `{before, after}`), `remove` (the row with its `status_history` and `job_posting_ids`), `link` and `unlink` (the row and the posting as it was). An application
  created for a posting, whichever of the three made it, writes two: `add`, then `link`, which names the posting. CSV
  import's actor is `web`. A rejected write writes none.
- **KPIs** (`getKPIs`): `total` = every application; `active` = not Offer / Accepted /
  Rejected / Withdrew and the latest status-history date (else `date_applied`) within
  60 days, so a silent application drops out (not `last_updated`, the write stamp); `screening`, `interviewing`, `rejected`; `offer`
  counts Offer + Accepted.
- **CSV import** requires columns `company_name, job_title, date_applied`. A row with a required field empty, or
  a `date_applied` that is not a real `YYYY-MM-DD` day, is an error and is not imported (the
  order of day and month is never guessed); the other rows still are. An unknown
  `status` imports as `Applied` with a warning; a blank `status` is `Applied` and a blank
  `category` is `Others`, with none. Duplicates of stored or earlier rows are skipped. The
  result is `{added, linked, skipped, errors, warnings}`: `linked` counts the rows linked by
  URL, above; each error and warning names the row as a spreadsheet numbers it, and the value
  it could not read.
  The import dialog stays open to list them, and closes by itself when there are none. Its
  warnings stay until it is closed, through another try and another file (then under the first
  file's name): a second import skips their rows and cannot give them again.
  A database error stops the import: the result is `success: false` with the same fields,
  counting and listing only what the finished chunks hold, and an `error` saying how many
  applications were added and from which row on nothing was (the driver's text goes to the
  server log). The dialog stays open and shows it with the list and the file still loaded,
  and the page refreshes. The same happens when no answer came (180 seconds, as a 1 MB file
  can take 40): the dialog then says that some rows, or all, may have been stored. While an
  import runs no file is taken. A file over 1 MB, Next's limit for a server action's arguments
  (counted in characters of their JSON), is refused by the dialog, which names the limit.
  The per-row loop runs in **chunked** `$transaction`s (100 rows each), so a large
  import doesn't hold SQLite's single write lock long enough to starve a concurrent
  worker pass; a mid-import DB error rolls back only the current chunk, and re-import is
  idempotent (the duplicate check above) so it completes the rest; of two exported applications
  with the same company and title, each linked to its own posting, only one is imported
  into an empty table (the CSV carries no posting). Import also
  **reverses the export formula-injection guard** — it strips a leading `'` that precedes
  a formula-lead char (`= + - @`, tab, CR) — so an export→import round-trip keeps the
  text of an imported cell that has no whitespace at its ends (every cell is trimmed;
  `last_updated` is stamped anew). Status history and posting links are not exported, so an
  imported row starts a new history. An export writes a stored date as it is, so one that is
  not a plain `YYYY-MM-DD` day is an error on re-import.

**MCP key scope** (§7.2 `lib/mcp/`): a read key reaches no write path. Its session
registers no write tool, so a write tool name is unknown to it and a call writes nothing; a `read_write` key's session lists the write tools. The guarantee is
code, not the connection: both scopes use the web's read-write Prisma client.

**Application answers** (`lib/application-answers.ts`, `lib/answer-actions.ts`): what application forms ask, as
the user answered it, one row per topic, or per company or question where the topic takes several. The product fills in no form (N4); the
answers are for the user's AI client. The topic alone decides the handling MCP returns with an answer (`use`, `company`, `confirm`, `adapt`),
so an answer cannot be stored in a confirm topic and marked as usable without asking; that a client files a question under the right topic is only the tool text's rule. `get_application_answers` also returns the
topics with no answer, the facts the candidate profile already holds, and `expired` for an answer past its `valid_until`; its description holds the
rules, among them what is never stored (consents, health, a check for a person). It needs a `read_write` key. No stage, no provider and no
worker code reads the table. A save takes all its answers or none, an empty answer removes the stored one, and
Settings sends the text and the day each edit began on: when another writer changed either since, nothing is saved. An answer sent without `valid_until`
keeps the stored day. A number written as a US Social Security number, or nine digits beside those words, is refused. The audit
row names the topic and the company or question, never the answer, so a removed answer cannot be read back.

**OAuth on MCP** (§7.2 "OAuth"): with no public URL the MCP listener answers
`/mcp` alone, exactly as with keys only, and an access token is never looked at. With one, the
issuer and resource come from the setting whatever the request's headers say; an access token works
only for the current canonical resource, from a live grant, with that grant's scope; a revoked grant's
tokens fail their next request; no token, code or hash reaches a log, a read or the audit log. A
grant exists only by a consent that spent the live connect code, which only a page at loopback or a
`WEB_HOSTS` name can make; codes go only to an allowlisted vendor or loopback redirect URI, and a bad
client or redirect URI never redirects; a code is redeemed once with its PKCE verifier, and a second
try revokes its grant; a refresh token works once, and a second use revokes its grant; a `read` grant
reaches no write tool. A client metadata document is fetched only from a vendor URL on the allowlist,
only from a globally reachable address that the connection is pinned to, with no redirect, 5 KB and
5 s at most, and 30 fetches a minute; its `client_id` must be its URL and every redirect URI one DCR
would take. A flood of made-up connection ids or of sign-ins never blocks a fixed vendor's client
with a document stored in the last day.

**Cross-service data invariant:** the schema is owned solely by Prisma; the worker
reads/writes rows but issues **no DDL**. The worker's test fixture
(`apps/worker/tests/fixtures/schema.sql`) is kept in sync with `schema.prisma` by a
CI guard (`tools/check_schema_drift.mjs`, `make check-schema`; what it compares is in §13).

**One worker per database under compose:** the `worker` service starts only under the
compose profile `worker`; `schema`, `web` and `autoheal` carry no profile. A root `.env`
without `COMPOSE_PROFILES=worker` therefore starts no worker, so a host that runs the
worker natively never gets a second one from `docker compose up`. Every service mounts
`./db` as a directory.

**Failure handling and recovery limits:**

- **A cut is rescued by an override, not by re-evaluation:** `kept` over a `cut` verdict makes the posting's
  state `kept` ("The posting state" above). It is set
  through MCP `override_job` or the web's Rescue on a cut row ("Override writes"). The Runs intake funnel counts cuts by reason.
- **A provider failure is not a verdict, and a dead provider circuit-breaks triage.** A failed
  call is stored as a retryable `provider_error` with a closed category, and the posting stays in
  progress; the requirements cuts made by code stand. Which failures count as an attempt, and when
  the third keeps the posting, is "Triage outcomes" above. `_BREAKER_LIMIT` (five) consecutive
  failed calls stop the stage for the rest of the pass, whatever succeeded earlier; a posting not
  called keeps its place, with no attempt stored. **An answer that leaves a question out, or
  answers with something not offered, counts the same as a call that raises.** (PRINCIPLES
  "the four kinds of uncertainty" — circuit break.) A posting the code checks raise on gets an
  empty requirements result marked `given_up` and goes to triage, which judges it without the
  questions that needed what raised; its reason carries `requirements_given_up`. It is checked again
  on each pass it still waits.

- **A hand-run pass moves the schedule.** The interval counts from the last counted pass, a
  hand `--once` included, so the daemon's next pass is an interval after it. A tick that
  finds a hand pass running is refused by `pass_lock`, skipped (logged at `WARNING`) and
  decided again at the next tick.

- **Two pipeline passes never overlap on the same database.** `lock.pass_lock` wraps the
  whole pass in a non-blocking exclusive `flock` on `<resolved db>.pass.lock`, beside the
  DB: the resource it protects is that DB and its provider accounts (a temp-dir lock
  does not hold across `PrivateTmp=yes` units), and two DBs may run at once. `resolve()`
  is load-bearing: two passes naming one file differently (a symlink, a relative path)
  would void it. APScheduler's `max_instances=1` stops only the scheduler overlapping
  itself. The kernel drops an `flock` when its holder dies, so a killed pass leaves a
  file the next pass takes at once; the file is rewritten with the holder's pid so a
  refusal can name it, and is never unlinked (unlinking races). A refused pass neither
  queues, blocks nor partially runs: `--once` raises `SystemExit` with the message
  (non-zero, before any fetch or provider call), a scheduled firing logs one `WARNING`
  and the next tick decides again. `_run_scheduler` configures logging (`basicConfig`, INFO,
  timestamped) in the daemon branch only, so a bare import configures nothing.

**Unenforced clause (asserted, not checked).** One contract-flavored claim has no
deterministic gate; treat it as an *intention backed by the human in the loop*, not a
guarantee:

- **Hard-constraint checks** ([STAGES](STAGES.md) sections 3.4.2 and 3.4.3). Work
  authorization is retrieve-then-classify (**D1**) and gated by hand
  (`make eval-requirements`: 0 false disqualifications over 21 labeled live rows,
  2026-07-28; [EVALUATION](EVALUATION.md) has the current corpus), and the note of a cut
  says whether the model's labels or code made it; clearance is floored on JD evidence (`CLEARANCE_TOKENS`).
  Code decides a refusal or a bar on citizenship only when a whole sentence is one of a few
  templates, and sends the model only the rest; a `sponsor` sentence with no visa wording near it is not retrieved.
  A bar on citizenship ("US citizens only") is otherwise asked about in a question of its own and
  cuts under the same check, with its own note.
  What stays unenforced is **recall**: a sponsorship, citizenship or clearance bar phrased in none of
  the retrieved words is a miss that keeps the posting. A wrong discard carries its
  `disqualification_reason` and is rescued by an override.
- **Minimum salary** ([STAGES](STAGES.md) section 3.4.6). Only a stated annual base pay range in
  USD whose top is below the minimum cuts. Code compares the figures, and keeps the posting unless
  both ends are written in it, with no money above the top, no open upper end, no sign of another currency and no
  wording of hourly, weekly, monthly or total pay beside the range. That the model picks the base pay
  among the ranges the text writes is gated by hand (`make eval-requirements` with a minimum set).
- **Location** (`location_verdict`, **D2**, [STAGES](STAGES.md) section 3.4.4) is gated
  in CI by `test_location.py` (0 false discards over the 1,611 distinct live location
  strings, labelled by an independent oracle). What stays
  unenforced is the pinned *residual leak* (a city whose largest namesake is foreign,
  "Manchester" → GB, still discards; an unresolvable string still keeps). A string that
  gives no evidence leaves no `location` entry: the absence means "not checked", never a
  failure, and is no reason to check a stored posting again.

**Runtime settings** (§7.1 `run.py`): read at the start of every pass, so a change
needs no restart. The stored row and the defaults are the only source of a provider, model,
cap or key, and an unknown or abbreviated flag stops the worker at start; a stored key
reaches only the base URL it was stored for. A metered stage that runs with no cap is
named every pass. The web refuses to save a combination a pass would fail on, and
changing a provider's base URL clears its key in the same write. A key is write-only: no
web read, route, MCP read, pass record or audit row carries it.

**Pass record** (`pass_records`, §8): every pass that reaches the database leaves
exactly one row, inserted as its first write. Three failures come before that insert and
leave none: `run_once`'s argument checks, `db.connect`, and a database with no
`pass_records` table. A failed daemon startup check leaves a `failed` row too. A pass
whose provider backend fails on every call, or whose feed download fails, still finishes `ok`, with the failures counted
by closed category; a pass that raises is marked `failed` at once with its category
(`profile_invalid`, `settings_invalid`, else `crashed`); a killed
pass stays `running` until the daemon starts again or the next pass, either of which marks it `failed` / `abandoned` under the pass lock. The recorded config never contains a secret.
A stored provider key appears in no web or MCP read, pass record or audit row, and no MCP
tool reads or sets the provider settings. The Runs strip
reads the pass record, not posting timestamps: a `failed` row newer than the last `ok`
one (named by its `error_category`, even while a newer pass runs), a `running` row older
than the pass interval, no pass within the interval (the longer of the one the last pass ran
on and the one stored in Settings) and an hour, or a last pass recorded in the future is shown
as a problem. A killed
pass still reads `running` until the next pass starts or the interval elapses. The strip, the
Settings forms, Setup and the browser-source warning read the last pass through one
function (`latestPass`, `lib/latest-pass.ts`). `describePass` (`lib/pass-record.ts`) alone decides
what is a problem and writes one line per stage, with a warning flag, for the strip and MCP. A
problem is what the user has to act on: also a stage skipped for any reason but the missing
confirmation, read from the last `ok` pass while a newer one runs and has not reached the stage.
A failed board, a failed feed download and a stage's errors are a warning on their line. The requirements line
gives how many postings the rules alone checked and cut, and how many the checks failed on (`given_up`). It counts
that stage alone: a posting the same requirements cut at fetch, or on an answer of triage's, is not in it, and the intake funnel
counts all, but only of the postings its own passes stored. The fetch
line gives the postings its lists closed, when there are any: no longer listed, and inactive. The closures
line warns when more than half of its checks were inconclusive; a posting passed over behind a
bot wall was not checked, so it is named and not counted there. It also gives the boards off the
watchlist: listed, failed, and the postings closed as no longer listed. The strip's figures: new postings of 24 hours and
7 days; "In progress", every posting in that state (`getStateCounts`); and "Triage cost, 7d", the sum of `spent_usd` over the passes
started in the last 7 days, added as decimals, so a retry's earlier cost counts. A pass
killed during triage, or stopped there by an error, has no triage tally, so what it spent is missing from the sum. The
tallies use the glossary's words: `cut` and `cut_by_reason` (per failed check) are the
requirements gate's cuts at fetch and the requirements stage's, a feed has `cut`, triage has
`kept`, `cut` and `cut_by_reason` (the requirements its answers failed), the dry run before confirmation `would_cut` and `would_cut_by_reason`
(`get_setup_status.wouldCut`, null when the latest pass has none), and the closure re-check's
tally is `closures`. The fetch and triage tallies are written while the pass goes, after each board and before each posting,
with `boards_total` and `queued` as what they count towards. `titled_within` is how many listings fit the title
filters at 14, 30 and 60 days, before any requirement cuts one, whatever the stored limit dropped; `dropped_title_examples` holds
up to five titles, those an exclude word dropped first;
the requirements stage's tally (`counts_json`) sits under `requirements`, as its checks do in
`requirements_verdicts.result_json` (evaluator version `requirements-v5`); the config
(`config_json`) holds the provider under `triage`: `backend`, `model`, `effort`, `limit`, `max_usd`.
`apps/worker/tests/fixtures/pass-record-cases.json` holds one whole record per case (both
stages ran, not confirmed, triage skipped): the worker's test runs a real pass and compares the whole
row; the web's reads the same row into the stage lines and the intake funnel, then renames each
key in turn and fails when nothing shown changes. Nine keys are exempt: the web does not read
them, and they are for a person who reads the row itself: `fetch`'s `cut` and `cut_by_reason`, a feed's `cut`,
`requirements`' `passed`, `given_up` (0 in every case), `cut_by_reason` and `would_cut_by_reason`, and `triage`'s
`cut_by_reason` and `model`. Stored records are not
rewritten and no reader knows the keys from before #320, #360 or #449: what such a record has under
an old key is left out of the lines, never shown as 0. A requirements tally with no `checked` reads
"recorded by an earlier version".

**The pass problem line** (`needsAction`, beside `describePass`; read by `lib/page-problem.ts`).
Every page shows one line above its content, with a link to Runs, when the user has to act:
the pass record's `problem`, and each subscription the worker found logged out (`auth_required`,
§7.1 `usage.py`). Otherwise there is no line. While setup is incomplete it leaves out what
Setup says: no pass yet; `settings_invalid` on a confirmed profile while no provider is stored; a triage skipped for
want of a target role while that step is open. An answer saved after that pass started also ends
those two: the profile for the target role, and, during setup, the settings for
`settings_invalid`. The worker starts no pass while its settings are invalid, so the age of that
record does not call it stopped: during setup the line does so only once no pass has started for
two hours after the save, plus the pass interval when an earlier pass can count for it. MCP
`get_ats_overview` gives the same two parts as `last_pass.problem` and `login_problem`, without these
exceptions: they say what the last pass found, and setup is another tool's answer
(`get_setup_status`). A key added or a login renewed since shows with the next pass. A read that fails is logged and shows no line.

**Intake funnel** (#248; web `lib/intake-funnel.ts` on the Runs page, MCP
`get_ats_overview.intake_funnel`, one rule in both, pinned by
`apps/web/src/__tests__/fixtures/intake-funnel-cases.json`): `latest_pass`, the newest pass with
intake figures, and `last_7_days`, the passes started in that time. Each is a list of stages with
`input`, `reasons` and `output`: a stage takes the sum of its reasons, its input is the previous
stage's output, and the last output is `kept`. No figure is negative.

- **`latest_pass`** (`started_at`, `stages`, `kept`) starts at the listings the pass saw. Its first two stages
  come from the pass record: `dropped` (scope: `title`, `age`, `feed_gate` = the feed's own
  inactive/category gate) and `new` (`already_stored`, `duplicate` in the feed, `unreadable`,
  `closed`, `unaccounted`). Then the three stages below.
- **`last_7_days`** (`passes`, `passes_without_intake`, `since`, `stored`, `stages`, `kept`) starts
  at `stored`, the postings its passes stored: a listing counts again in every pass that lists
  it, so a sum of listings over passes would be a sum of repeats.
- **Where the postings are now**, in both: `in_progress` (`in_progress`), `cut` (`requirements`,
  `triage`, `human`, with `checks`: the requirements cuts' failed checks, a posting can fail
  several) and `closed` (`closed`, `applied`), then `kept`. They are the current states (§9 "The posting state",
  overrides included) of the postings the passes inserted (`created_at` = the pass's
  `started_at`): a `cut` is counted under its reason's `by` (`lib/posting-reason.ts`, as MCP
  reports it), `applied` is no state with an application.
- **A pass counts once it recorded both `fetch` and `feed`**; `passes_without_intake` counts the
  other finished ones.
- **`unaccounted`** is the listings the record does not explain, and a posting whose verdict no
  code writes (which is not in `stored`). A board that fails after storing some postings is taken
  out of the record while they stay stored: the first figure counts each of them as a listing. The two
  are netted: in a pass that has both, such postings hide as many unexplained listings.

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
| The profile form is read-only while a save runs | `apps/web/src/components/__tests__/ProfileForm.test.tsx::the preference lists take no typing during a save, so none is lost after it` |
| A save that never answers gives the form back with its edits | `apps/web/src/components/__tests__/ProfileForm.test.tsx::a save opens the form again with the edits, and says so, until a re-read` |
| A profile save refuses a field that changed since it was read, and saves nothing | `apps/web/src/__tests__/candidate-profile.int.test.ts::is refused whole when a sent field has another value now, and answers with the stored profile` |
| A form older than the stored profile keeps the fields it did not edit, and names them | `apps/web/src/components/__tests__/ProfileForm.test.tsx::a save keeps the fields it did not edit, shows them, and names them` |
| Start judging confirms only the profile version its page was opened with; another is refused once | `apps/web/e2e/setup-flow.spec.ts::a profile changed behind the page is refused once, and nothing is confirmed unseen` |
| The age and title words chosen after the first fetch apply to what it stored, never to a posting the user added or decided | `apps/worker/tests/test_evaluate_once.py::test_the_age_and_words_chosen_after_the_first_fetch_apply_to_what_it_stored` |
| A posting decided after the filters read it is not dropped | `apps/worker/tests/test_evaluate_once.py::test_a_posting_decided_after_it_was_read_is_not_dropped` |
| Once a pass has judged, a narrower age deletes nothing | `apps/worker/tests/test_evaluate_once.py::test_once_a_pass_has_judged_a_narrower_age_drops_nothing_stored` |
| Setup's age choices count what a run would judge | `apps/web/src/__tests__/setup.int.test.ts::the age choices count what a run would judge: stored postings up to the fetched limit, the figures of the run past it (#603)` |
| A failed provider is named on the last step of Setup, not the profile | `apps/web/src/components/__tests__/SetupFlowPage.test.tsx::a provider that failed is named, not the profile` |
| `titled_within` counts each listing once, whatever the age limit is | `apps/worker/tests/test_pass_records.py::test_titled_within_counts_each_listing_once_whatever_the_age_limit` |
| The dropped titles shown as examples start with those an exclude word dropped | `apps/worker/tests/test_pass_records.py::test_the_dropped_title_examples_put_first_what_an_exclude_word_dropped` |
| Before confirmation a fetched requirements miss is stored in progress and counted in the dry run; the first confirmed pass cuts it with no provider call | `apps/worker/tests/test_evaluate_once.py::test_before_confirmation_a_fetched_requirement_miss_is_stored_in_progress` |
| Before confirmation the stub gate drops on scope only | `apps/worker/tests/test_evaluate_once.py::test_the_stub_gate_judges_requirements_only_once_confirmed` |
| Before confirmation the feed gets the scope and no requirement | `apps/worker/tests/test_evaluate_once.py::test_the_feed_gets_the_requirements_only_once_confirmed` |
| No model stage runs before the profile is confirmed | `apps/worker/tests/test_evaluate_once.py::test_nothing_is_spent_before_the_profile_is_confirmed` |
| A profile confirmed while a pass fetches is judged by the catch-up pass, under the confirmed version, not by that pass | `apps/worker/tests/test_evaluate_once.py::test_confirming_during_fetch_waits_for_the_catch_up_pass` |
| Confirming a profile version other than the stored one is refused | `apps/web/src/__tests__/setup.int.test.ts::confirming a profile version other than the stored one is refused (#469)` |
| Before confirmation the pending postings get a dry run of the gate, not a cut | `apps/worker/tests/test_evaluate_once.py::test_before_confirmation_the_gate_is_previewed_not_applied` |
| A requirements cut is the verdict `cut` with the profile version it ran under; a pass leaves the posting pending | `apps/worker/tests/test_requirements_pipeline.py::test_a_cut_is_final_and_a_pass_leaves_the_posting_for_triage` |
| Triage outcomes: a, b and c, a requirements cut and a closed posting, as one transition table | `apps/worker/tests/test_evaluation_model.py::test_transition_table` |
| A requirements pass alone is never a verdict | `apps/worker/tests/test_evaluation_model.py::test_a_requirements_pass_alone_is_never_a_verdict` |
| Triage that cannot run on a pass leaves its postings in progress, counted in the pass record | `apps/worker/tests/test_evaluate_once.py::test_a_pass_whose_triage_cannot_run_keeps_nothing_and_counts_the_wait` |
| A posting the caps never reach counts no triage attempt | `apps/worker/tests/test_evaluation_model.py::test_a_deferred_posting_counts_no_attempt` |
| A failure at the tail of the triage queue counts no attempt and waits | `apps/worker/tests/test_evaluation_model.py::test_a_lone_failure_at_the_tail_counts_nothing_and_waits` |
| A provider outage, before or after a verdict, counts no triage attempt; a breaker-long run of failures stops the stage and counts none | `apps/worker/tests/test_evaluation_model.py::test_a_failure_run_as_long_as_the_breaker_stops_the_stage_after_a_verdict` |
| Only a status that points at the request counts as the posting's attempt | `apps/worker/tests/test_triage.py::test_client_failures_map_to_closed_categories` |
| A profile too large for any request skips triage before any call | `apps/worker/tests/test_triage.py::test_a_profile_too_large_for_any_request_skips_triage_and_counts_nothing` |
| The daemon refuses to start on a schema it does not write: for example without `failed_attempts` | `apps/worker/tests/test_pass_records.py::test_the_daemon_refuses_to_start_on_a_schema_it_does_not_write` |
| On a database from before v2.0.0 the worker says to go to v2.0.0 first, before it names the schema push | `apps/worker/tests/test_pass_records.py::test_a_database_from_before_v2_is_sent_to_v2_not_to_the_schema_push` |
| On a database with the table names from before #389 the worker names the upgrade list, not the schema push, and a pass writes nothing | `apps/worker/tests/test_pass_records.py::test_a_database_with_the_old_table_names_is_sent_to_the_upgrade_list` |
| A pass on a schema the worker does not write fails before its first write | `apps/worker/tests/test_pass_records.py::test_a_pass_on_a_schema_it_does_not_write_writes_nothing` |
| An oversized triage request keeps the posting at once with the reason | `apps/worker/tests/test_triage.py::test_an_oversized_request_is_kept_at_once_with_the_reason` |
| Both stages take every pending posting, whatever its age; nothing ages out | `apps/worker/tests/test_evaluate_once.py::test_an_old_posting_is_evaluated_and_nothing_ages_out` |
| The Runs strip counts the postings in progress, whatever they wait for | `apps/web/src/__tests__/activity.int.test.ts::the status strip counts the new postings and the ones in progress, whatever they wait for` |
| The 7-day triage cost is the sum of the pass records, and a record with no amount adds none | `apps/web/src/__tests__/activity.int.test.ts::the 7-day triage cost is the sum of what the passes of those days recorded` |
| Setup is not complete without triage | `apps/web/src/__tests__/setup.int.test.ts::setup is complete once the provider, requirements, triage, a board, a posting and the confirmation exist; the AI client is optional` |
| A profile edit re-queues no posting with a verdict | `apps/worker/tests/test_evaluate_once.py::test_editing_the_profile_requeues_nothing` |
| A requirement edit checks a waiting posting again before triage, whatever it waits for; an edit to other fields rechecks nothing | `apps/worker/tests/test_recheck_waiting.py::test_a_requirement_edit_rechecks_the_waiting_posting_before_triage` |
| The candidate hash covers the requirements and nothing else, and ignores order | `apps/worker/tests/test_recheck_waiting.py::test_the_hash_changes_with_the_requirements_and_nothing_else` |
| A posting whose requirement checks failed says so in its reason | `apps/web/src/lib/__tests__/posting-reason.test.ts::a posting no model checked the requirements of says so before the triage codes (#471)` |
| Rechecks of waiting postings come before new ones, and the waiting ones wait for theirs | `apps/worker/tests/test_recheck_waiting.py::test_rechecks_come_before_new_postings_and_the_waiting_ones_wait_for_theirs` |
| A waiting posting whose result has no hash is checked once | `apps/worker/tests/test_recheck_waiting.py::test_a_waiting_posting_without_a_hash_is_checked_once` |
| A completed result is not checked again while its posting is closed, applied or overridden | `apps/worker/tests/test_recheck_waiting.py::test_a_closed_applied_or_overridden_posting_is_left_alone` |
| The candidate hash reaches neither MCP nor the web | `apps/web/src/__tests__/mcp.int.test.ts::the hash a requirements result stores of its candidate reaches neither MCP nor the web (#470)` |
| A completed triage `kept` or `cut` is the verdict and touches nothing else | `apps/worker/tests/test_triage.py::test_run_triage_persists_verdicts_and_leaves_lifecycle_alone` |
| The committed questions are the ones code reads, each a closed choice | `apps/worker/tests/test_triage.py::test_the_committed_questions_are_the_ones_code_reads` |
| Without a target role triage runs no call and stores no attempt, and the postings wait | `apps/worker/tests/test_evaluate_once.py::test_a_pass_whose_triage_cannot_run_keeps_nothing_and_counts_the_wait` |
| The preference question is sent the three preference lists by name, empty or not | `apps/worker/tests/test_profile.py::test_the_preference_question_reads_the_three_preference_lists_by_name_empty_or_not` |
| An old profile snapshot's context or pack text reaches neither the Runs timeline nor MCP | `apps/web/src/__tests__/mcp.int.test.ts::an audited profile that held packs or a context shows as one line, never their text, on the web and MCP (#433)` |
| The Runs strip says what to do without a target role, and still shows a skip reason no version writes | `apps/web/src/lib/__tests__/pass-record.test.ts::a skipped triage and what waits, a triage stopped early` |
| The timeline has a line for every kind of audit row, earlier versions' included | `apps/web/src/__tests__/audit-timeline.int.test.ts::every kind of audit row reads as one line, the ones earlier versions wrote too` |
| An audit row with an unreadable or empty payload still has its line | `apps/web/src/__tests__/audit-timeline.int.test.ts::a row whose payload cannot be read or names nothing still reads as a line, with its id` |
| The timeline reads the audit log only | `apps/web/src/__tests__/audit-timeline.int.test.ts::only the audit log is read: an application or a status with no audit row has no line` |
| A timeline page neither skips nor repeats a row | `apps/web/src/__tests__/audit-timeline.int.test.ts::pages neither skip nor repeat a row when many share one time and new ones are written between them` |
| Stored triage answers reach neither MCP nor the web, whichever key holds them; the verdict and its reasons do | `apps/web/src/__tests__/mcp.int.test.ts::a stored triage result with answers that decided nothing reads as its verdict and reasons, on the web and MCP (#430)` |
| Triage's own cuts are a weak preference and required years above the maximum | `apps/worker/tests/test_triage.py::test_only_a_weak_preference_and_years_above_the_maximum_are_triages_own_cuts` |
| A posting gets one call, with one question per fact its text and the candidate leave open | `apps/worker/tests/test_triage.py::test_a_posting_gets_one_question_per_fact_its_text_and_the_candidate_leave_open` |
| The user's requirements are compared in code and never sent | `apps/worker/tests/test_triage.py::test_the_candidates_requirements_are_compared_in_code_and_never_sent` |
| A fact the call settles joins the requirements result | `apps/worker/tests/test_triage.py::test_a_fact_the_call_settles_joins_the_requirements_result` |
| A failed requirement cuts as the requirement, not as a triage reason | `apps/worker/tests/test_triage.py::test_a_failed_requirement_cuts_as_the_requirement_and_not_as_a_triage_reason` |
| A posting takes experience in place of the degree: it keeps | `apps/worker/tests/test_requirements.py::test_a_sentence_that_takes_experience_for_the_degree_keeps` |
| A language model's failure counts an attempt only when it can be the posting's own | `apps/worker/tests/test_triage.py::test_only_a_failure_that_can_be_the_postings_own_counts` |
| A posting the checks raise on during triage stops no other posting and loses no charge | `apps/worker/tests/test_triage.py::test_a_posting_the_checks_raise_on_stops_no_other_and_loses_no_charge` |
| A provider's error status is an outage, never the posting's attempt, but for a timeout and 400, 413 and 422 | `apps/worker/tests/test_triage.py::test_judge_extract_names_the_cause_of_a_provider_failure` |
| A posting the code checks raise on goes to triage and is marked | `apps/worker/tests/test_requirements_pipeline.py::test_a_posting_the_checks_raise_on_goes_to_triage_and_is_marked` |
| OpenRouter's list holds only models that can answer triage; one that cannot be read is null | `apps/web/src/lib/__tests__/openrouter-models.test.ts::keeps only models that can answer triage, newest first` |
| The user sets one provider, on a new install and for every question | `apps/web/src/components/__tests__/ProviderSettings.test.tsx::a new install picks one provider: no none, no provider per stage, and no key field until one needs it` |
| One pass settles new postings with one provider and one call each | `apps/worker/tests/integration/test_pipeline_e2e.py::test_a_pass_settles_new_postings_with_one_provider_and_one_call_each` |
| Each question states its rules of what counts | `apps/worker/tests/test_triage.py::test_a_question_states_each_rule_of_what_counts` |
| The profile form says that work in neither target roles nor open to, or that is mostly in not interested, can be cut | `apps/web/src/components/__tests__/CandidateProfileForm.test.tsx::the form says that work left out of both lists, or that is mostly in Not interested, can be cut` |
| What the candidate does not require is not asked, the years without a maximum among it | `apps/worker/tests/test_triage.py::test_what_the_candidate_does_not_require_is_not_asked` |
| The years question goes with the highest degree and the rule for floors per degree | `apps/worker/tests/test_triage.py::test_a_posting_with_a_floor_per_degree_is_asked_with_the_candidates_degree` |
| An unset maximum and 0 are two values in the worker | `apps/worker/tests/test_profile.py::test_the_maximum_required_years_loads_as_stored_and_unset_is_not_zero` |
| An unset maximum and 0 are two values in the web and MCP; null clears it | `apps/web/src/__tests__/candidate-profile.int.test.ts::the maximum required years is set, kept by other edits, 0 and unset apart, and cleared with null` |
| A result is saved only while its posting is still in progress with no application | `apps/worker/tests/test_requirements_pipeline.py::test_a_result_is_not_saved_if_the_posting_was_settled_meanwhile` |
| `now` is injected per run | (no test) |
| The stub gate drops a title or age miss and cuts a requirements miss | `apps/worker/tests/test_pipeline.py::test_run_fetch_keep_predicate_classifies_stubs` |
| A dropped stub costs no detail call | `apps/worker/tests/test_fetch_new.py::test_workday_stub_gate_skips_the_dropped_detail_call` |
| Where the stub carries what its detail would, a stub-gated board stores the verdicts an ungated one would | `apps/worker/tests/test_pipeline.py::test_run_fetch_gated_batch_matches_the_ungated_statuses` |
| workday honors only `drop`: a `discard` hydrates rather than storing a stub | `apps/worker/tests/test_fetch_new.py::test_workday_stub_gate_hydrates_a_discard_instead_of_storing_it` |
| A stub-gate verdict outside the three hydrates | `apps/worker/tests/test_phenom.py::test_stub_gate_fails_open_on_an_unknown_verdict` |
| A smartrecruiters posting past the maximum age is dropped from the list, with no detail call | `apps/worker/tests/test_smartrecruiters.py::test_the_list_dates_a_posting_so_an_old_one_costs_no_detail_get` |
| A stored smartrecruiters posting past the maximum age stays seen and still closes; a closed one is not asked for | `apps/worker/tests/test_smartrecruiters.py::test_a_stored_posting_the_age_limit_drops_stays_seen_and_still_closes` |
| Oracle's posted date is the start of the posting, never its end | `apps/worker/tests/test_oracle.py::test_the_posted_date_is_the_start_never_the_end` |
| An Oracle list is whole only when its ids add up to the total every page stated; only a whole one counts absence | `apps/worker/tests/test_oracle.py::test_a_posting_gone_from_whole_lists_closes_and_a_short_list_closes_nothing` |
| An Oracle posting from the feed and from the board is one row | `apps/worker/tests/test_oracle.py::test_a_posting_the_feed_stored_is_the_same_row_from_the_board` |
| Workable's posted date is the publication, not the draft | `apps/worker/tests/test_workable.py::test_the_posted_date_is_the_publication_not_the_draft` |
| A board whose postings carry no posted date says so, a recipe board by its recipe | `apps/web/src/__tests__/watchlist.int.test.ts::a board says whether its postings can carry a posted date, a recipe board by its recipe (#557)` |
| A posting with no date is stored with `posted_at` NULL | `apps/worker/tests/test_db.py::test_upsert_stores_no_posted_at_when_the_source_gives_none` |
| A placeholder date in a recipe's detail does not age out a fresh posting | `apps/worker/tests/test_custom.py::test_a_placeholder_detail_date_does_not_drop_a_fresh_posting` |
| Board text that is not a date is read as no date | `apps/worker/tests/test_fetch.py::test_every_reader_stores_a_real_date_or_none` |
| With no requirement set there is no candidate to check | `apps/worker/tests/test_run.py::test_a_profile_with_no_requirement_has_no_candidate` |
| Only a 404 or 410 closes a per-listing posting | `apps/worker/tests/test_pipeline.py::test_run_expire_closes_gone_listings_at_the_source` |
| The closure re-check asks the kept postings first, then those in progress, never a cut one | `apps/worker/tests/test_pipeline.py::test_run_expire_asks_the_kept_postings_first_and_never_a_cut_one` |
| A phenom position closes only on the API's own 404 | `apps/worker/tests/test_phenom.py::test_fetch_one_says_nothing_about_a_position_it_could_not_read` |
| A phenom list still throttled past its first page is a board stopped early | `apps/worker/tests/test_phenom.py::test_a_page_still_throttled_past_the_first_goes_to_stopped` |
| An inactive SmartRecruiters posting closes from the list, only on its own board, and reopens | `apps/worker/tests/test_closure.py::test_an_inactive_smartrecruiters_posting_closes_from_the_list_and_reopens` |
| An inactive SmartRecruiters posting closes from the re-check | `apps/worker/tests/test_closure.py::test_an_inactive_smartrecruiters_posting_closes_from_the_re_check` |
| A SmartRecruiters list is whole only when its ids add up to `totalFound` | `apps/worker/tests/test_smartrecruiters.py::test_complete_holds_the_list_only_when_it_adds_up_to_its_total` |
| A `complete_list` recipe counts only when its ids add up to the stated total | `apps/worker/tests/test_custom.py::test_complete_list_counts_only_when_the_ids_add_up_to_the_total` |
| A capped recipe, or one that does not opt in, is never complete | `apps/worker/tests/test_custom.py::test_a_capped_page_and_a_recipe_that_does_not_opt_in_are_never_complete` |
| Three whole lists without an id close it; one whose detail failed is neither absent nor seen | `apps/worker/tests/test_closure.py::test_an_id_missing_from_three_whole_lists_closes` |
| A board off the watchlist is listed once a pass, closes by the same rule and stores nothing | `apps/worker/tests/test_closure.py::test_a_board_off_the_watchlist_is_listed_once_a_pass_and_closes_by_the_same_rule` |
| An id on a whole list that did not come back ends its run of absences and is not stamped | `apps/worker/tests/test_closure.py::test_an_id_on_a_whole_list_that_did_not_come_back_ends_its_run_of_absences` |
| A posting that another board of its source lists never closes by absence | `apps/worker/tests/test_closure.py::test_a_posting_another_board_of_the_source_lists_never_closes` |
| A board fetched this pass is not listed again when it leaves the watchlist | `apps/worker/tests/test_closure.py::test_a_board_the_pass_already_fetched_is_not_listed_again_when_it_leaves_the_watchlist` |
| A board off the watchlist is listed for 14 days after a posting closed there | `apps/worker/tests/test_closure.py::test_a_board_whose_last_posting_closed_is_still_listed_for_a_while_so_it_can_reopen` |
| A moved board of an absence source takes its postings along | `apps/worker/tests/test_closure.py::test_a_moved_board_of_an_absence_source_takes_its_postings_along` |
| A moved board keeps its postings open when the old address is gone, read or not | `apps/worker/tests/test_closure.py::test_a_moved_board_keeps_its_postings_open_when_the_old_address_is_gone` |
| A posting that its own site still has outlives another board that dropped it | `apps/worker/tests/test_closure.py::test_a_posting_of_a_sibling_site_outlives_the_board_that_dropped_it` |
| A board that was not read holds only the other addresses of its company | `apps/worker/tests/test_closure.py::test_a_board_that_was_not_read_holds_only_the_other_addresses_of_its_company` |
| A stub stamps a posting of another address and reopens it, on smartrecruiters not | `apps/worker/tests/test_closure.py::test_a_stub_of_another_address_shows_the_posting_and_reopens_it_where_it_proves_it_live` |
| Another company's pinpoint posting with the same id holds none open | `apps/worker/tests/test_closure.py::test_another_companys_posting_with_the_same_pinpoint_id_does_not_hold_one_open` |
| Watched boards that overlap do not trade rows | `apps/worker/tests/test_closure.py::test_watched_boards_that_overlap_do_not_trade_rows` |
| An off-watchlist list, the feed or a removed board never moves a row | `apps/worker/tests/test_closure.py::test_only_a_watchlist_board_takes_over_a_posting` |
| An id two companies can share needs the same company | `apps/worker/tests/test_closure.py::test_an_id_that_two_companies_can_share_needs_the_same_company` |
| A watchlist board counts one absence a pass | `apps/worker/tests/test_closure.py::test_a_pass_counts_one_absence_for_a_watchlist_board` |
| Every other recheck outcome is inconclusive and leaves the posting live | `apps/worker/tests/test_pipeline.py::test_run_expire_keeps_row_on_any_non_gone_error` |
| The worker and the web hold the same source error categories | `apps/worker/tests/test_source_enums_sync.py::test_source_error_categories_match_web` |
| A board or check error maps to a category of that list | `apps/worker/tests/test_source_enums_sync.py::test_an_error_maps_to_a_known_category` |
| An inconclusive check stores only a category of that list | `apps/worker/tests/test_source_enums_sync.py::test_every_inconclusive_check_stores_a_known_category` |
| `source_lifecycle` returns a stored timestamp as it is | `apps/web/src/lib/__tests__/source-lifecycle.test.ts::returns a stored timestamp as it is, or null when none is stored` |
| The third consecutive successful, non-empty list without an id closes it | `apps/worker/tests/test_closure.py::test_dropped_id_closes_after_third_successful_pass_not_second` |
| A Cloudflare challenge is the bot wall; a rate limit, a block page or a 403 of the site's own is not | `apps/worker/tests/test_bot_wall.py::test_what_is_not_the_wall` |
| A walled Workday host gets one request per pass, over the board fetch, the feed and the re-check | `apps/worker/tests/test_bot_wall.py::test_one_wall_costs_a_pass_one_request_over_its_three_stages` |
| The re-check sends a bounded number of checks however many hosts are walled, and the walled ones take turns | `apps/worker/tests/test_bot_wall.py::test_the_re_check_asks_a_bounded_number_of_walled_hosts` |
| A shared host that is wholly walled costs the re-check three requests, then one a pass | `apps/worker/tests/test_bot_wall.py::test_a_wholly_walled_shared_host_costs_three_requests_then_one_a_pass` |
| A company that is always challenged does not stop the re-check of the others on its host | `apps/worker/tests/test_bot_wall.py::test_challenged_companies_do_not_stop_the_others_on_their_host` |
| A pass that dies ends the memory of a wall | `apps/worker/tests/test_bot_wall.py::test_a_pass_that_dies_ends_the_memory_of_a_wall` |
| A walled host's postings keep their place in the re-check queue and take none of its batch | `apps/worker/tests/test_bot_wall.py::test_the_batch_goes_to_the_boards_that_answer` |
| With browser sources on, a Workday board that walls plain HTTP is read through its career page, the stub gate before each detail call | `apps/worker/tests/test_workday_browser.py::test_a_walled_board_is_read_through_its_career_page` |
| A walled Workday board goes to the browser only with browser sources on and Playwright installed | `apps/worker/tests/test_workday_browser.py::test_a_pass_reads_walled_boards_through_the_browser_only_with_browser_sources_on` |
| The career page's requests are spaced as the plain ones | `apps/worker/tests/test_workday_browser.py::test_the_page_requests_are_paced_as_the_plain_ones` |
| A page whose list call is the wall, or that is served a challenge and never lists, stays `bot_wall` | `apps/worker/tests/test_workday_browser.py::test_an_interactive_challenge_stays_walled` |
| The page sends requests to its own origin only | `apps/worker/tests/test_workday_browser.py::test_the_page_asks_its_own_origin_only` |
| The pacer remembers a wall per client and a rate limit per host | `apps/worker/tests/test_workday_browser.py::test_the_wall_is_remembered_per_client_and_a_rate_limit_per_host` |
| A Workday board's total is read off its first list page | `apps/worker/tests/test_workday_browser.py::test_the_board_total_is_read_off_the_first_page` |
| A career page served a 429 that is not the wall is retried and cools the host | `apps/worker/tests/test_workday_browser.py::test_a_career_page_that_is_rate_limited_cools_the_host` |
| A tenant written in capitals is read through its career page | `apps/worker/tests/test_workday_browser.py::test_a_tenant_written_in_capitals_is_read` |
| A wall in the middle of a board closes nothing, and a later pass stores the rest | `apps/worker/tests/test_bot_wall.py::test_a_wall_in_the_middle_of_a_board_keeps_what_was_walked_and_a_later_pass_completes_it` |
| A dead detail endpoint stops a paged board after six calls; the rest is not stored, and a later pass reads it whole | `apps/worker/tests/test_paged.py::test_a_dead_detail_endpoint_stops_the_board_and_a_later_pass_completes_it` |
| A few neighbouring postings whose detail always fails hide nothing of their board | `apps/worker/tests/test_paged.py::test_a_few_bad_neighbours_hide_nothing_of_a_healthy_board` |
| Scattered detail failures never stop a board | `apps/worker/tests/test_paged.py::test_scattered_detail_failures_do_not_stop_the_board` |
| A failed or empty list never counts toward absence | `apps/worker/tests/test_closure.py::test_failed_and_empty_fetches_do_not_advance_the_count` |
| A list from a board stopped early never counts toward absence | `apps/worker/tests/test_closure.py::test_a_board_stopped_early_counts_no_absence` |
| A relisted posting reopens | `apps/worker/tests/test_closure.py::test_relisting_resets_the_count_and_reopens` |
| Sources whose list can be short without raising never close by absence | `apps/worker/tests/test_closure.py::test_sources_without_a_complete_id_list_never_close_by_absence` |
| A closed posting leaves the requirements stage and triage queues | `apps/worker/tests/test_closure.py::test_closed_rows_leave_the_requirements_and_triage_queues` |
| An explicitly inactive SmartRecruiters detail does not reopen a closed posting | `apps/worker/tests/test_feed_pipeline.py::test_run_fetch_does_not_reopen_closed_smartrecruiters_row_from_inactive_detail` |
| A requirements cut's text is its failed checks' notes; a missing, blank or malformed one adds nothing and changes no code | `apps/web/src/lib/__tests__/posting-reason.test.ts::the notes of a requirements cut are its text, each a bounded line; its codes stay` |
| One derivation gives each posting its state: no state with an application, then closed, then the override, then the verdict (a value no code writes is no state) | `apps/web/src/__tests__/posting-state.int.test.ts::every row reports its state` |
| The worker writes only the verdicts `in_progress`, `kept` and `cut` | `apps/worker/tests/test_db.py::test_the_worker_writes_only_the_three_verdicts` |
| Each state's list, its count and the default (`kept`) agree | `apps/web/src/__tests__/posting-state.int.test.ts::each state lists exactly its cases, the counts agree, and kept is the default` |
| `kept` rescues a requirements cut into the kept list, and survives a content change | `apps/web/src/__tests__/posting-state.int.test.ts::a requirements cut rescued by kept enters the kept list and the badge` |
| A posting can be marked applied whatever became of it since the list loaded, and then leaves every state | `apps/web/src/__tests__/posting-state.int.test.ts::a posting that closed, was cut or got its verdict after the list loaded can be marked applied, and leaves every state` |
| Rescue clears a human cut over a verdict that is not `cut`, else writes `kept`; Undo restores the cut with its actor | `apps/web/src/__tests__/posting-state.int.test.ts::rescue of a human cut answers the stored verdict, or kept over a cut one; Undo restores the cut with its actor` |
| Rescue leaves a posting that is not cut any more as it is | `apps/web/src/__tests__/posting-state.int.test.ts::rescue of a posting that is not cut any more writes nothing` |
| An override on a closed or applied posting moves nothing, and the answer says so | `apps/web/src/__tests__/posting-state.int.test.ts::an override on a closed posting answers closed, and on an applied one no state` |
| Not interested over a stored cut writes nothing, and Rescue still takes that cut back | `apps/web/src/__tests__/posting-state.int.test.ts::Not interested over a stored cut writes nothing; that cut, whoever made it, is still rescued` |
| Undo is refused when the audit row does not say what was replaced | `apps/web/src/__tests__/posting-state.int.test.ts::Undo is refused when the audit row does not say what the write replaced` |
| The dialog closes when its decision may have been stored, or was undone | `apps/web/src/components/__tests__/Views.test.tsx::the dialog closes when its decision may have been stored, or was undone; a rolled-back one leaves it open` |
| A toast is clickable over an open dialog | `apps/web/e2e/discovered.spec.ts::a toast is clickable over an open dialog, which closes only when its own posting moved` |
| Undo never takes back a newer decision | `apps/web/src/__tests__/posting-state.int.test.ts::Undo takes back only the last decision: a newer one, from another tab or MCP, stays` |
| The message after a decision names the state the posting is in | `apps/web/src/components/__tests__/Views.test.tsx::the message after a decision names the state the action answered with` |
| The detail dialog offers Not interested on an open posting, Rescue on a cut one, neither on a closed one | `apps/web/src/components/__tests__/JobDetailModal.test.tsx::offers the decision its state allows: cut what is open, rescue a cut, neither on a closed posting` |
| A description can be read and decided on by keyboard in the dialog | `apps/web/e2e/discovered.spec.ts::a description can be read and decided on by keyboard in the dialog, in a small window too` |
| The worker's "in progress" (`db._PENDING`, `db._SAVABLE`) answers the shared fixture's cases: queued and saved where it says | `apps/worker/tests/test_posting_state_cases.py::test_each_case_is_queued_and_saved_as_the_fixture_says` |
| The web's state answers the same fixture's cases | `apps/web/src/__tests__/posting-state.int.test.ts::every row reports its state` |
| The two differ only on a posting the human decided while in progress, or one that closed while in progress | `apps/worker/tests/test_posting_state_cases.py::test_the_two_sides_differ_only_where_the_fixture_says_why` |
| The stage queues take the postings never tried by id, the latest stored first | `apps/worker/tests/test_db.py::test_the_stage_queues_take_new_postings_highest_id_first` |
| The closure re-check takes never-checked postings first, then the oldest attempt, each by id | `apps/worker/tests/test_pipeline.py::test_run_expire_checks_never_checked_rows_first_then_in_id_order` |
| The waiting count and the recheck leave an overridden posting out | `apps/worker/tests/test_recheck_waiting.py::test_a_closed_applied_or_overridden_posting_is_left_alone` |
| No worker module but `db` reads `overrides`, and there only the waiting count, the recheck, the undecided postings setup may drop, the closure checks and the rescued postings with no description | `apps/worker/tests/test_rescued_description.py::test_overrides_is_read_in_five_places_and_only_in_db` |
| A rescued posting with no description gets it on its board's next fetch, and nothing else of it changes but its latest check | `apps/worker/tests/test_rescued_description.py::test_a_rescued_posting_gets_its_description_on_the_next_fetch_and_nothing_else_changes` |
| A cut posting that is not rescued costs no detail call | `apps/worker/tests/test_rescued_description.py::test_a_cut_posting_that_is_not_rescued_costs_no_detail_call` |
| A stored description is never overwritten | `apps/worker/tests/test_rescued_description.py::test_a_stored_description_is_never_overwritten` |
| A detail answered with no text is asked for once per rescue | `apps/worker/tests/test_rescued_description.py::test_a_detail_with_no_text_is_asked_for_once_per_rescue` |
| A detail call that failed is made again on the next pass | `apps/worker/tests/test_rescued_description.py::test_a_detail_call_that_failed_is_made_again_on_the_next_pass` |
| A rescued posting whose board met the bot wall says `bot_wall` and is asked for again on the next pass | `apps/worker/tests/test_rescued_description.py::test_a_bot_wall_is_named_and_the_next_pass_asks_again` |
| A walled host gets one detail call in a pass, over the postings and boards of a source that asks over plain HTTP | `apps/worker/tests/test_rescued_description.py::test_a_walled_host_gets_one_detail_call_in_a_pass_whatever_the_boards_and_postings` |
| The text of a challenge page served as a 200 is never stored as a description | `apps/worker/tests/test_rescued_description.py::test_a_challenge_served_as_a_200_is_no_answer_and_no_description` |
| A job page that quotes the challenge's sentence, in its text or a `<noscript>`, is an ordinary page | `apps/worker/tests/test_rescued_description.py::test_a_page_that_quotes_the_challenge_is_an_ordinary_page` |
| One challenged render is one failure, and the board goes on | `apps/worker/tests/test_rescued_description.py::test_a_challenged_render_is_one_failure_and_the_board_goes_on` |
| A browser board whose list is a challenge page is `bot_wall`, not a board that lists nothing | `apps/worker/tests/test_browser.py::test_the_board_health_of_a_challenged_listing_is_bot_wall` |
| A missing stealth extra is said once per pass | `apps/worker/tests/test_browser.py::test_a_missing_stealth_extra_is_said_once_a_pass` |
| A browser list page is read after the client replaced the server's cards | `apps/worker/tests/test_browser.py::test_browser_fetch_reads_a_page_after_the_client_renders_it` |
| A browser list page that adds nothing is asked for once more before the list ends | `apps/worker/tests/test_browser.py::test_a_page_that_adds_nothing_is_asked_for_once_more` |
| A render without the description's element is no answer | `apps/worker/tests/test_rescued_description.py::test_a_render_that_did_not_finish_is_no_answer` |
| Rescued postings that fail on every pass keep no new posting out | `apps/worker/tests/test_rescued_description.py::test_rescued_postings_that_always_fail_keep_no_new_posting_out` |
| The wall is recorded only on rescued postings the board listed | `apps/worker/tests/test_rescued_description.py::test_the_wall_is_recorded_only_on_postings_the_board_listed` |
| The dialog says when no description is stored, and what would fetch it | `apps/web/src/components/__tests__/JobDetailModal.test.tsx::says when no description is stored, and what would fetch it` |
| MCP says when no description is stored | `apps/web/src/__tests__/mcp.int.test.ts::a posting with no stored description says so (#441)` |
| Each row shows the profile version its verdict was judged under | `apps/web/src/__tests__/posting-state.int.test.ts::each row shows the profile version its verdict was judged under` |
| Retired stages, states and filter keys are rejected | `apps/web/src/__tests__/posting-state.int.test.ts::the filter rejects retired stages and keys` |
| The Jobs view writes only Mark Applied, Not interested and Rescue | `apps/web/src/__tests__/readonly-dashboard.test.ts::the Jobs view wires only reads, Mark Applied, Not interested and Rescue from the job actions` |
| The web lists every state; a cut shows its reason; Rescue and Undo | `apps/web/e2e/discovered.spec.ts::the state filter lists every state; a cut shows its reason; Rescue and Undo` |
| A search is sent once, 300 ms after the last keystroke | `apps/web/src/components/__tests__/Views.test.tsx::is sent once, 300 ms after the last keystroke; the text shows and the old rows go at once` |
| No row loaded for older filters shows under newer ones, in whatever order the answers come | `apps/web/src/components/__tests__/Views.test.tsx::slow and out-of-order answers: no row loaded for an older search shows under a newer one` |
| Two Mark Applied calls at once record one application | `apps/web/src/__tests__/posting-state.int.test.ts::two Mark Applied calls at once record one application` |
| Marking the last row of the last page applied steps back a page | `apps/web/e2e/apply-loop.spec.ts::marking the last row of the last page applied steps back to the page before it` |
| The list is ordered by `posted_at` desc, then id desc | `apps/web/src/__tests__/actions.int.test.ts::getJobPostings sorts newest posted only` |
| A posting with no posted date is ordered, paged and filtered by the day it was first stored | `apps/web/src/__tests__/actions.int.test.ts::a posting with no posted date is ordered, paged and filtered by the day it was first stored` |
| The web says "first seen" for a posting with no posted date | `apps/web/src/components/__tests__/DiscoveredJobsTable.test.tsx::a posting with no posted date says when it was first seen` |
| MCP returns a missing posted date as null, beside `created_at` | `apps/web/src/__tests__/mcp.int.test.ts::a posting with no posted date has posted_at null beside created_at, and counts from the day it was first stored` |
| A link is refused, not re-pointed | `apps/web/src/__tests__/link.int.test.ts::a link is refused, not re-pointed, and the same pair twice changes nothing` |
| A feed ingests only the surfaced ids, under the board's source | `apps/worker/tests/test_feed_pipeline.py::test_run_feed_keeps_only_surfaced_ids_and_counts_unresolved` |
| A failed feed download costs the feed, not the pass | `apps/worker/tests/test_pass_records.py::test_a_failed_feed_download_is_recorded_and_the_pass_goes_on` |
| The scope filter runs before the resolve | `apps/worker/tests/test_feed_pipeline.py::test_run_feed_drops_a_title_excluded_listing_before_it_costs_anything` |
| The feed's date is read as a board's, and a value that is no date keeps the listing | `apps/worker/tests/test_feed_pipeline.py::test_run_feed_judges_age_on_the_date_to_iso_date_reads` |
| The feed's epoch date is translated before the age gate | `apps/worker/tests/test_feed_pipeline.py::test_run_feed_age_gates_on_the_feeds_epoch_date` |
| The age gate runs again on the board's date | `apps/worker/tests/test_feed_pipeline.py::test_run_feed_re_gates_on_the_boards_date_not_the_feeds` |
| Every unresolved listing is counted by reason, and tried again on each pass | `apps/worker/tests/test_pass_records.py::test_every_kind_of_unresolved_listing_is_counted_and_tried_again_each_pass` |
| A board posting with no description is counted, and stored once it has one | `apps/worker/tests/test_pass_records.py::test_a_bodyless_board_posting_is_counted_each_pass_and_stored_once_it_has_a_body` |
| A failing feed board is isolated | `apps/worker/tests/test_feed_pipeline.py::test_run_feed_isolates_a_failing_board` |
| A detail posting that fails validation is counted as `empty_description` | `apps/worker/tests/test_feed_pipeline.py::test_run_feed_detail_counts_invalid_posting` |
| An empty watchlist stays empty, and no profile is written, with a `config.yaml` beside the worker | `apps/worker/tests/test_run.py::test_a_config_yaml_beside_the_worker_seeds_nothing` |
| Adds and removes are audited with the full row | `apps/web/src/__tests__/api-v1.int.test.ts::watchlist add and remove are audited with the full row and actor=mcp` |
| MCP `list_sources` returns a recipe only as `has_recipe` | `apps/web/src/__tests__/mcp.int.test.ts::sources, profile, setup status and link suggestions read through the web actions` |
| MCP `add_source` and `remove_source` return a recipe only as `has_recipe` | `apps/web/src/__tests__/mcp-write.int.test.ts::add_source adds a board only after the worker verified it; remove_source returns the row` |
| Secret URL query values are redacted in a URL that parses and in one that does not, percent-encoded keys included | `apps/web/src/lib/__tests__/sanitize-url.test.ts::sanitizeUrl redacts secret query values in a URL that parses and in one that does not, percent-encoded keys included` |
| A failing board records its category and the pass goes on | `apps/worker/tests/test_pipeline.py::test_a_failing_board_records_its_error_category_and_the_pass_goes_on` |
| A board stopped early keeps what it walked and records the stopping error's category | `apps/worker/tests/test_phenom.py::test_a_long_retry_after_keeps_the_walked_pages_and_records_the_error` |
| The web, the worker and the probe read the same board from a URL | `apps/worker/tests/test_board_url_cases.py::test_resolve_board_matches_the_shared_board_cases` |
| A board stored under an older URL rule stays listed and removable | `apps/web/src/__tests__/watchlist.int.test.ts::a board stored under an older URL rule is still listed and can be removed` |
| Each board's last-pass record reads as one health state | `apps/web/src/__tests__/watchlist.int.test.ts::getWatchlist returns the last-pass health of each board, as MCP does` |
| A board's counts are the pass's own and add up to what it listed, stored postings included | `apps/worker/tests/test_pipeline.py::test_a_boards_counts_say_where_every_listed_posting_went` |
| The day a board was last fetched well outlives its failures, and so does whether it ever listed a posting | `apps/worker/tests/test_pipeline.py::test_the_last_good_fetch_and_ever_listed_outlive_a_pass` |
| On a row older than the columns, both are unknown rather than false | `apps/worker/tests/test_pipeline.py::test_a_row_older_than_the_columns_gets_only_what_its_record_says` |
| The Companies page says when a failing board was last fetched well, why nothing was stored, and that it never listed anything | `apps/web/src/components/__tests__/SourcesTab.test.tsx::says when a failing board was last fetched well, why nothing was stored, and that it never listed a posting (#556)` |
| MCP `list_sources` names every health state | `apps/web/src/__tests__/mcp.int.test.ts::sources, profile, setup status and link suggestions read through the web actions` |
| The worker's and the web's teaser thresholds are the same | `apps/worker/tests/test_source_enums_sync.py::test_teaser_threshold_matches_web` |
| The web's MCP `add_source` refuses a board the worker's check cannot verify, or that no worker answers | `apps/web/src/__tests__/mcp-write.int.test.ts::add_source refuses, adding nothing, when no worker answers the board check` |
| The daemon answers a board check with `verify_board`'s reason, once | `apps/worker/tests/test_board_check.py::test_a_recent_request_is_answered_with_the_verify_board_reason` |
| The recipe check refuses a median description under the worker's threshold | `apps/worker/tests/test_check_recipe.py::test_a_short_median_is_refused_at_the_workers_threshold` |
| The recipe check counts a repeated id once, as the worker does | `apps/worker/tests/test_check_recipe.py::test_a_repeated_id_counts_once_as_in_the_worker` |
| Board text cannot print a line in the recipe check's output | `apps/worker/tests/test_check_recipe.py::test_board_text_cannot_print_a_line_of_its_own` |
| The recipe check's estimate is what `custom.fetch` returns on the same responses | `apps/worker/tests/test_check_recipe.py::test_the_estimate_is_what_the_worker_stores_on_generated_boards` |
| The recipe check measures a `detail` block on the saved detail responses | `apps/worker/tests/test_check_recipe.py::test_a_detail_block_is_measured_on_the_saved_detail_responses` |
| The Companies page adds a board that did not pass its check only with "Add anyway" | `apps/web/src/components/__tests__/SourcesTab.test.tsx::is not added, says why, and is added only with "Add anyway"` |
| Leaving the Companies page during a check adds nothing | `apps/web/src/components/__tests__/SourcesTab.test.tsx::leaving the page stops the check, and nothing is added` |
| The Companies page adds several boards one check at a time and reports every line | `apps/web/src/components/__tests__/SourcesTab.test.tsx::checks and adds one line after another, and reports every line` |
| The Companies page's several-board add stops when no worker takes a check | `apps/web/src/components/__tests__/SourcesTab.test.tsx::a check no worker took leaves the remaining lines not checked, and in the list` |
| MCP `add_anyway` works only after a refused or unanswered check of that board | `apps/web/src/__tests__/mcp-write.int.test.ts::add_anyway with no recent refusal of that board runs the check first (#558)` |
| A guessed Phenom board is stored only after a passing check, whoever calls | `apps/web/src/__tests__/watchlist.int.test.ts::an add without one is refused: none, a refused one, one of another board, an old one, or one a refusal followed` |
| A removed board is put back with its recipe | `apps/web/src/__tests__/watchlist.int.test.ts::restores it as it was, recipe included, and audits the add` |
| The web writes no stored posting when a board's address changes | `apps/web/src/__tests__/watchlist.int.test.ts::a new address keeps the row, clears its last pass, and writes to no stored posting` |
| A stale page never takes back an address changed elsewhere | `apps/web/src/__tests__/watchlist.int.test.ts::a page opened before the address changed elsewhere renames the board and never takes the change back` |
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
| A database failure is thrown by every application, category and export action, and stores nothing | `apps/web/src/__tests__/actions.int.test.ts::a database failure is thrown by a delete, a category save and an export, and stores nothing` |
| A failed chart read throws; it is not an empty chart | `apps/web/src/__tests__/charts.int.test.ts::a failed read throws: it is not an empty chart` |
| A chart that could not be read says so beside the others | `apps/web/src/components/__tests__/Views.test.tsx::a chart the page could not read says so; the others are shown` |
| A late answer for another page or filter is not shown | `apps/web/src/components/__tests__/Views.test.tsx::a filter change during a page read goes to the first page of the new filter; Load again asks for it` |
| A page past the end loads the last page | `apps/web/src/components/__tests__/Views.test.tsx::the page after the last one, as when its only row was deleted, loads the last page` |
| A page just rendered is not read again, and Back shows what was written since | `apps/web/e2e/application-edit.spec.ts::a page just opened reads its rows once; Back shows what was written since` |
| A write still running when Applications opens is shown once it ends | `apps/web/e2e/apply-loop.spec.ts::an application still being written when Applications opens appears there without a reload` |
| A failed load of the list is not an empty list | `apps/web/src/components/__tests__/Views.test.tsx::a failed load of the list is not "No results", and Load again recovers` |
| A retry after a lost answer stores nothing twice | `apps/web/src/__tests__/application-edit.int.test.ts::a retry of an add or an edit that was stored adds nothing and loses nothing` |
| A status is recorded once per day; another day is another row | `apps/web/src/__tests__/application-edit.int.test.ts::a status is recorded once per day: the same change sent again writes nothing, another day does (#478)` |
| The day compared is the one of whoever asks | `apps/web/src/__tests__/application-edit.int.test.ts::the day of a status stamped when it was made is the asker's (#478)` |
| A date stamped now because it had not begun on the server is that date when sent again | `apps/web/src/__tests__/application-edit.int.test.ts::a date that had not begun on the server is that date when it is sent again (#478)` |
| A row recorded for one day does not block the neighbouring day its stamp shows | `apps/web/src/__tests__/application-edit.int.test.ts::an evening click is the day it was made for, and leaves the next day free (#478)` |
| An audit row that cannot be read does not stop a status change | `apps/web/src/__tests__/application-edit.int.test.ts::an audit row that is not valid JSON does not stop a status change (#478)` |
| The refusal of a repeated status names the current one | `apps/web/src/__tests__/application-edit.int.test.ts::the refusal names the current status when it is not the one sent, and how to correct it works (#478)` |
| CSV import is outside the once-per-day rule | `apps/web/src/__tests__/application-edit.int.test.ts::CSV import writes its rows as before, the status on the date applied included (#478)` |
| An add that a navigation drops opens the form again with its text | `apps/web/e2e/application-edit.spec.ts::an add that a navigation drops gives the form back with its text; the retry adds it once` |
| An edit undone after its answer was lost is sent | `apps/web/src/components/__tests__/Views.test.tsx::another field changed as well: the undone ones are sent with it, and a field never touched is not` |
| Quick page clicks add up, and the label keeps to the rows shown | `apps/web/src/components/__tests__/Views.test.tsx::two quick clicks on Next go two pages on; the label keeps to the rows shown until theirs arrive` |
| The edit dialog does not close during a save | `apps/web/src/components/__tests__/StatusHistoryModal.test.tsx::Escape during a save does not close it, so a refused save keeps what was typed` |
| `deleteHistoryItem` recomputes the status in one transaction | `apps/web/src/__tests__/actions.int.test.ts::deleteHistoryItem atomically deletes and recomputes status` |
| The category filter lists the configured categories, any other in use, and the one filtered by | `apps/web/src/components/__tests__/ApplicationTable.test.tsx::filters by any category in use: the configured ones first, then the others, and the chosen one while it is chosen` |
| An application's category that is not configured shows as it is, and an edit of another field leaves it | `apps/web/src/components/__tests__/StatusHistoryModal.test.tsx::shows a category that is not configured, or none, as it is, and a save of another field leaves it alone` |
| An add refuses a blank name, a bad date and an unknown status | `apps/web/src/__tests__/application-edit.int.test.ts::addApplication refuses a blank company or title, a bad date and an unknown status, and writes nothing` |
| An edit checks only the fields it changes | `apps/web/src/__tests__/application-edit.int.test.ts::a row stored before these rules can have another field edited, sent alone or with the bad values unchanged` |
| The add form keeps what was typed when nothing was added | `apps/web/src/components/__tests__/AddApplicationForm.test.tsx::keeps what was typed when the add was refused, and submits it again` |
| The edit form keeps what was typed when nothing was saved | `apps/web/src/components/__tests__/StatusHistoryModal.test.tsx::stays in edit mode with what was typed when the save was refused or got no answer` |
| An edit leaves the fields it does not change, newer notes included | `apps/web/src/__tests__/application-edit.int.test.ts::a title edit leaves a newer note intact` |
| A stale notes edit is refused whole | `apps/web/src/__tests__/application-edit.int.test.ts::a stale notes edit is refused, with nothing of the same save stored` |
| The form compares with the text its edit started from, not the row reloaded after a refusal | `apps/web/src/components/__tests__/StatusHistoryModal.test.tsx::sends a notes edit with the text it started from, also after the application changed under it` |
| After a lost answer, an edit begun on a row read since starts from that row alone | `apps/web/src/components/__tests__/StatusHistoryModal.test.tsx::after a save with no answer, Cancel and Edit on a row read since start from that row alone` |
| A retry names every notes text a lost answer may have stored | `apps/web/src/components/__tests__/StatusHistoryModal.test.tsx::after several saves with no answer, the next one names every text that may be stored` |
| A notes append keeps a web edit and another append | `apps/web/src/__tests__/application-edit.int.test.ts::an append after a web edit keeps both, and so do two appends` |
| A `date_applied` edit moves the first history row and recomputes the status | `apps/web/src/__tests__/application-edit.int.test.ts::correcting the date applied moves the first history row, and the status follows` |
| A `date_applied` later than another history row is refused | `apps/web/src/__tests__/application-edit.int.test.ts::a date applied later than another status is refused, with nothing of the same save stored` |
| East of UTC, the day of a status stamped in the morning is a valid date applied | `apps/web/src/__tests__/application-edit.int.test.ts::east of UTC in the morning, the day of a status stamped now is a correct date applied` |
| The refusal of a late date names the day the dialog shows | `apps/web/src/__tests__/application-edit.int.test.ts::the refusal names the day the reader's dialog shows` |
| With the first history row deleted, only the column changes | `apps/web/src/__tests__/application-edit.int.test.ts::when the first history row was deleted, only the column changes` |
| The user's own `Applied` rows never move | `apps/web/src/__tests__/application-edit.int.test.ts::another Applied row, on the same day or an earlier one, is never the one moved` |
| `deleteApplication` frees its postings | `apps/web/src/__tests__/application-audit.int.test.ts::deleting an application unlinks its posting, so markJobApplied succeeds again` |
| Every application write leaves one audit row | `apps/web/src/__tests__/application-audit.int.test.ts::UI writes: each of the five leaves one audit row, actor=web, with before/after` |
| An application created for a posting leaves an `add` and a `link` that names it | `apps/web/src/__tests__/application-audit.int.test.ts::every way to create an application for a posting leaves the same two audit rows, and the link names the posting (#463)` |
| A rejected write leaves no audit row | `apps/web/src/__tests__/application-audit.int.test.ts::a rejected write is not audited` |
| KPI buckets and the 60-day active window | `apps/web/src/__tests__/actions.int.test.ts::getKPIs aggregates all status buckets and the 60-day active window` |
| A CSV row with an unreadable date is an error, an unknown status a warning, and the good rows import | `apps/web/src/__tests__/actions.int.test.ts::a CSV import adds the good rows, and names each bad date and unknown status by its row` |
| Our own CSV export re-imports with no error or warning when its required cells are filled, its dates are `YYYY-MM-DD` days and its statuses are in `STATUSES` | `apps/web/src/__tests__/actions.int.test.ts::our own CSV export re-imports: skipped beside its rows, and added to an empty table with no error or warning` |
| A CSV import stopped by a database error reports what is stored, and nothing of the failed chunk | `apps/web/src/__tests__/actions.int.test.ts::a CSV import a database error stops reports what is stored and nothing of the failed chunk` |
| Import warnings stay through another try, until the dialog closes | `apps/web/src/components/__tests__/ImportCSVDialog.test.tsx::keeps the warnings of an import that stopped through the next try, and until it is closed` |
| A file over 1 MB is refused by its size | `apps/web/e2e/application-edit.spec.ts::the largest CSV the dialog sends is one the server takes; one character more is refused by its size` |
| The import dialog stays open to list errors and warnings | `apps/web/src/components/__tests__/ImportCSVDialog.test.tsx::stays open and lists every error and warning; the next file clears the list` |
| CSV import runs in chunked transactions | `apps/web/src/__tests__/actions.int.test.ts::importApplicationsCSV handles a >100-row import spanning two chunk transactions` |
| A read key reaches no MCP write path; a `read_write` key lists the write tools | `apps/web/src/__tests__/mcp-write.int.test.ts::a read_write key lists the write tools; a read key lists none and its write call writes nothing` |
| A read key reaches no application answer | `apps/web/src/__tests__/application-answers.int.test.ts::a read key neither sees the tools nor gets an answer` |
| An application answer comes with its handling, and expires after its last day | `apps/web/src/__tests__/application-answers.int.test.ts::MCP reads each answer with what may be done with it, what is not stored, and the facts of the profile` |
| Application answers are saved all or none | `apps/web/src/__tests__/application-answers.int.test.ts::all answers are saved or none` |
| Settings writes over no application answer changed since it was shown | `apps/web/src/__tests__/application-answers.int.test.ts::Settings does not write over an answer changed since it was shown` |
| The audit log holds no application answer | `apps/web/src/__tests__/application-answers.int.test.ts::Runs names what changed; the audit log never holds an answer` |
| The texts Settings offers to copy carry the rules of the server instructions | `apps/web/src/lib/__tests__/mcp-templates.test.ts::the texts to copy carry the rules of the server instructions (#477)` |
| "Set me up" asks for every profile field | `apps/web/src/lib/__tests__/mcp-templates.test.ts::"Set me up" asks for every profile field by its name in the form, and gives each fixed word (#555, #605)` |
| "Set me up" guesses nothing and saves only after the user agrees | `apps/web/src/lib/__tests__/mcp-templates.test.ts::"Set me up" is the one setup text: a resume first, a draft, then the questions; it guesses nothing and says what is dropped unseen (#605)` |
| `get_setup_status` names one next step, none once a run has judged | `apps/web/src/lib/__tests__/setup-next.test.ts::nothing is next once a run has judged, unless something holds the waiting postings up` |
| A pasted block adds one entry per line to a preference list | `apps/web/src/components/__tests__/CandidateProfileForm.test.tsx::a pasted block adds one entry per line to each preference list, commas and all (#555)` |
| With no public URL nothing new answers, and /mcp answers as before | `apps/web/src/__tests__/mcp-oauth.int.test.ts::nothing new answers: every other path is the old 404, and /mcp answers as before` |
| A path no public URL could open costs no database read; an unreadable public URL on /mcp is none | `apps/web/src/__tests__/mcp-oauth.int.test.ts::a path no public URL could open costs no database read; on /mcp an unreadable public URL is none` |
| The `Bearer` scheme is read in any case, for keys and tokens | `apps/web/src/__tests__/mcp-oauth.int.test.ts::the Bearer scheme is read in any case, for a token and for a key (RFC 6750)` |
| The Settings check runs only from loopback or a `WEB_HOSTS` name | `apps/web/src/__tests__/mcp-oauth.int.test.ts::runs only from a page at loopback or a WEB_HOSTS name` |
| The public URL is an https origin or prefix on 443 on a DNS name, in one canonical form | `apps/web/src/__tests__/mcp-oauth.int.test.ts::is an https origin or a path prefix on 443, kept in one canonical form` |
| The public URL is set only from loopback or a `WEB_HOSTS` name, and audited | `apps/web/src/__tests__/mcp-oauth.int.test.ts::is set and cleared only from loopback or a WEB_HOSTS name, audited, and refused when malformed` |
| The OAuth documents sit at the path-inserted paths and name the setting, whatever the request's Host | `apps/web/src/__tests__/mcp-oauth.int.test.ts::serves the two documents at the path-inserted paths only, from the setting whatever the request says` |
| A spec-following client finds both documents, at the path-inserted URLs only | `apps/web/src/__tests__/mcp-oauth.int.test.ts::the SDK client finds both documents from the challenge, asking nothing at the root when there is a prefix` |
| With a public URL, /mcp challenges with `resource_metadata` and `scope`, never `503` | `apps/web/src/__tests__/mcp-oauth.int.test.ts::/mcp challenges a missing or wrong credential, with no key anywhere too, and a key still works on both paths` |
| An access token works only as itself, and only for the current resource | `apps/web/src/__tests__/mcp-oauth.int.test.ts::only the token itself works: not its hash, another case, or a token of the moment the public URL changes` |
| An access token carries its grant's scope | `apps/web/src/__tests__/mcp-oauth.int.test.ts::a live token of a live grant for this resource works, with its scope, when no key exists at all` |
| No token or hash reaches a log; a failed lookup is a fixed 500 | `apps/web/src/__tests__/mcp-oauth.int.test.ts::a token that cannot be checked is a 500 with the fixed text; no log line holds the token or its hash` |
| A revoked grant's tokens fail their next request; grants are listed by client and host | `apps/web/src/__tests__/mcp-oauth.int.test.ts::are listed with the client name and redirect host, marked when for another public URL, and revoked with their tokens` |
| The Settings check proves each tunnel route and follows no redirect | `apps/web/src/__tests__/mcp-oauth.int.test.ts::names what fails: another app at the root, a 404, a redirect, a non-JSON or oversized answer, no answer` |
| A spec-following client connects end to end through DCR, a connect code, PKCE and refresh, in both URL forms | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::connects end to end: challenge, discovery, DCR, consent with a connect code, PKCE exchange, MCP calls, refresh` |
| With no public URL every authorization server path is the old 404 | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::every authorization server path is the old 404, whatever is in the database` |
| A connect code is made only from loopback or a `WEB_HOSTS` name, stored hashed, one live | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::are made only from loopback or a WEB_HOSTS name, shown once, stored hashed, and a new one burns the old` |
| A wrong connect code burns nothing and tells nothing; 60 wrong codes a minute bound guessing | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::no code live and a wrong code are one answer; wrong codes burn nothing; past 60 a minute no code is checked` |
| Junk at `/token` never blocks a valid refresh | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::refuses other grant types, bodies and repeated parameters; counts only failures, so junk never blocks a valid refresh` |
| A refresh token retried within 30 s keeps working | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::within 30 s of its rotation, the same refresh token by the same client is rotated again: a retry or a race keeps working` |
| A loopback client's errors before consent are an error page, not a redirect | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::a loopback client gets an error page, not a redirect, for an error before consent; the decision still goes back` |
| DCR takes the vendors' callback paths and loopback redirect URIs only | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::takes the vendors of the matrix and loopback only` |
| A bad client or redirect URI at `/authorize` is an error page, never a redirect | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::a bad client_id or redirect_uri is an error page, never a redirect` |
| The consent page forbids framing and scripts and escapes the client name | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::the consent page forbids framing and scripts, escapes the client name, and preselects the asked scope` |
| A code is spent by its first try; a wrong verifier, client or redirect URI is `invalid_grant` | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::a wrong verifier, another redirect_uri, another client or an expired code is invalid_grant, and the code is spent` |
| A code used twice revokes its grant | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::a code used twice revokes its grant and the tokens it minted` |
| A rotated refresh token used again revokes the grant | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::a rotated refresh token used again after 30 s revokes the whole grant` |
| A `resource` other than this server is `invalid_target` | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::a resource other than this server is invalid_target, on the code and on refresh` |
| A `read` grant reaches no write tool, and a refresh never widens it | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::a read grant cannot write: no write tool listed, a write call refused, a refresh asking for more still read` |
| No log line holds a token, code or secret | `apps/web/src/__tests__/mcp-oauth-server.int.test.ts::no log line holds a token, code, secret or connect code; a failure is a fixed 500` |
| A client metadata document is fetched only from the vendors' URLs | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::any other URL client_id is the error page and is never fetched` |
| The CIMD fetch refuses every address that is not globally reachable, in any notation | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::refuses every address that is not globally reachable, in any notation` |
| The CIMD fetch resolves once and connects to the checked address (no DNS rebinding) | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::rebinding: the name is resolved once, and the connection goes to the address checked, not a later answer` |
| The real CIMD fetch is TLS to the pinned address, naming the host | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::the real fetch connects to the pinned address, over TLS, naming the host, with no DNS lookup of its own` |
| The CIMD fetch follows no redirect and takes `200` only | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::a resolver failure, a failed request and a status other than 200 are refusals; a redirect is never followed` |
| The CIMD fetch reads at most 5 KB within 5 s | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::a body over 5 KB is refused: by its Content-Length unread, or as it streams in` |
| A CIMD document's `client_id` is its URL exactly | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::client_id must be the URL exactly` |
| A CIMD redirect URI must be in the document and on the DCR allowlist | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::a redirect URI not in the document is the error page; one in it but off the allowlist refuses the whole document` |
| A CIMD document is kept 24 hours or its shorter `max-age`, never under a minute | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::the cache: kept until it expires, then fetched again; max-age shortens it; no-store keeps it a minute` |
| A failed CIMD fetch changes no stored row; one read within a day stands in; grants keep working | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::a failed fetch leaves a stored document as it was; one read within a day stands in for an unreadable one; grants keep working` |
| Made-up ChatGPT connection ids do not block the fixed vendor URLs | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::the review repro: 30 made-up ChatGPT connection ids do not shut out claude.ai` |
| `max-age=0` cannot force a fetch per sign-in; a spent budget falls back on a stored document | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::the review repro: a document with max-age=0 is fetched once a minute, and a spent budget falls back on a stored document` |
| A refused per-connection URL is not fetched again for 5 minutes, at most 1000 remembered | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::a refused per-connection URL is not fetched again for 5 minutes; at most 1000 are remembered` |
| A CIMD fetch prunes and caps `oauth_clients` like a registration | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::a fetch prunes like a registration: a day-old grantless client goes, and at most 5000 rows stay` |
| The CIMD fetch tries the checked addresses in order within one deadline | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::the checked addresses are tried in order: an IPv6 address that cannot connect falls through to the next, within one deadline` |
| CIMD fetches are limited to 30 a minute | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::fetches are limited: 30 a minute, failed or not; a stored document needs none; one fetch per URL at a time` |
| A spec-following client signs in by CIMD end to end, in both URL forms, and Connected clients lists it | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::signs in end to end with no registration, and Connected clients shows it` |
| With no public URL a CIMD `client_id` fetches nothing | `apps/web/src/__tests__/mcp-oauth-cimd.int.test.ts::with no public URL, a CIMD client_id is the old 404 and nothing is fetched` |
| A key made in the web has its scope on MCP and `/api/v1`, and no MCP tool concerns keys | `apps/web/src/__tests__/client-keys.int.test.ts::a key made in the web works with no .env key; a read key lists no write tool and may not write` |
| A revoked key fails its next request | `apps/web/src/__tests__/client-keys.int.test.ts::a revoked key fails its next request on MCP and /api/v1, also for a client that is connected` |
| The `.env` keys work beside stored ones, with no database read | `apps/web/src/__tests__/client-keys.int.test.ts::both .env keys work beside stored ones, need no database, and show as from .env with no way to revoke` |
| A client key is in no log, audit row, read or stored value | `apps/web/src/__tests__/client-keys.int.test.ts::the key is in no log, audit row, later read or stored value; the audit names it and its scope` |
| A key is created only at loopback or a `WEB_HOSTS` name | `apps/web/src/__tests__/client-keys.int.test.ts::a request at a foreign Host creates nothing, whatever a proxy header says` |
| The first authorized MCP request ticks the AI client step | `apps/web/src/__tests__/client-keys.int.test.ts::the first authorized MCP request ticks "Connect an AI client", with a read or .env key too` |
| MCP serves no prompt, to either key | `apps/web/src/__tests__/mcp.int.test.ts::no prompt is served to either key (#476)` |
| The write instructions carry the rules on duplicates, guessing, email text and the go-ahead | `apps/web/src/__tests__/mcp-write.int.test.ts::the write instructions carry the rules on duplicates, guessing, email text and the go-ahead (#476)` |
| `list_jobs` says that a partial or failed read is never "no jobs" | `apps/web/src/__tests__/mcp.int.test.ts::list_jobs says that a partial or failed read is not an empty one (#476)` |
| The worker's SQL fixture matches `schema.prisma` | `apps/worker/tests/test_schema_sync.py::test_schema_sql_matches_prisma_models` |
| The fixture guard fails when it reads nothing from a side | `apps/worker/tests/test_schema_sync.py::test_the_guard_fails_when_it_reads_nothing` |
| The fixture guard sees a one-line or unquoted table, and an index on one side only | `apps/worker/tests/test_schema_sync.py::test_the_guard_sees_a_one_line_unquoted_table_and_an_index_on_one_side` |
| The worker issues no DDL | `apps/worker/tests/test_schema_sync.py::test_the_worker_issues_no_ddl` |
| An answer that misses a question or picks what was not offered is a failure, not a verdict | `apps/worker/tests/test_triage.py::test_judge_extract_rejects_a_bad_reply` |
| An authorization cut's note says whether the labels or the phrase list made it; the check key is the same | `apps/worker/tests/test_requirements.py::test_an_authorization_cut_says_whether_the_labels_or_the_phrase_list_made_it` |
| A failure an earlier version stored is checked again | `apps/worker/tests/test_requirements_pipeline.py::test_a_failure_an_older_version_stored_is_checked_again` |
| A dead triage provider trips the breaker | `apps/worker/tests/test_triage.py::test_run_triage_breaker_trips_on_a_dead_backend` |
| MCP `add_posting` stores a board posting under its board key, in progress, added by a client and audited; the title lists and age do not apply | `apps/web/src/__tests__/mcp-write.int.test.ts::add_posting stores a board posting under its board key, in progress, added by a client and audited` |
| MCP `add_posting` returns the stored posting with that key, its state and application, and writes nothing | `apps/web/src/__tests__/mcp-write.int.test.ts::add_posting answers with the stored board row, its state and application, and changes nothing` |
| MCP `add_posting` meets a stored posting by its URL and title; another title is another posting | `apps/web/src/__tests__/mcp-write.int.test.ts::add_posting meets a stored posting by its URL when the URL carries no board key (a Workday row)` |
| A URL on no board we read is a `client` posting, stored once | `apps/web/src/__tests__/mcp-write.int.test.ts::add_posting stores a URL on no board we read as a client posting that nothing closes, once` |
| Every non-tracking query value names a `client` posting's page; a second title at one is refused | `apps/web/src/__tests__/mcp-write.int.test.ts::add_posting keeps every query value of a URL on no board we read: two postings, two rows (#570 review)` |
| The audit of an added posting redacts the URL's secret values | `apps/web/src/__tests__/mcp-write.int.test.ts::add_posting audits the URL with its secret query values redacted, and keys none` |
| A form the feed does not read still names the board the feed would | `apps/worker/tests/test_posting_url_cases.py::test_a_form_the_feed_does_not_read_names_the_same_board` |
| MCP `add_posting` with `cut_reason` stores the human cut | `apps/web/src/__tests__/mcp-write.int.test.ts::add_posting with cut_reason stores the human cut with it` |
| A read key does not list `add_posting`, and its call writes nothing | `apps/web/src/__tests__/mcp-write.int.test.ts::a read_write key lists the write tools; a read key lists none and its write call writes nothing` |
| The web and the feed derive one key from a job URL | `apps/worker/tests/test_posting_url_cases.py::test_the_feed_derives_the_key_add_posting_stores` |
| A later board list meets an added posting and changes only what it saw | `apps/worker/tests/test_added_posting.py::test_a_later_board_collection_meets_the_added_row_and_changes_only_what_it_saw` |
| Closure reads an added board posting and never a `client` one | `apps/worker/tests/test_added_posting.py::test_closure_reads_an_added_board_posting_and_never_a_client_one` |
| MCP sets and clears an override, and answers with the resulting state | `apps/web/src/__tests__/mcp-write.int.test.ts::override_job sets and clears through the action` |
| MCP says that kept is not known to be closed, never that it is open | `apps/web/src/__tests__/mcp.int.test.ts::kept is described as not known to be closed, never as open, to both keys (#481)` |
| A kept row says when it was last seen, after 7 days with no sighting and no conclusive check | `apps/web/src/components/__tests__/DiscoveredJobsTable.test.tsx::a kept posting neither seen nor conclusively checked in 7 days says when it was last seen` |
| MCP `list_jobs` with no argument is the remaining set: kept, not closed, no application | `apps/web/src/__tests__/mcp.int.test.ts::list_jobs with no argument is the remaining set: kept, open, not applied, newest posted first` |
| MCP `list_jobs` searches description text only when asked | `apps/web/src/__tests__/mcp.int.test.ts::list_jobs finds a word of the description only with search_descriptions, as literal text (#479)` |
| A `list_jobs` row quotes what the posting says of pay, years and sponsorship and names what was not found | `apps/web/src/__tests__/mcp.int.test.ts::list_jobs quotes what a posting says of pay, years and sponsorship, and names what was not found (#595)` |
| MCP `kept` is one row per title at a company, its other postings beside it with their ids | `apps/web/src/__tests__/mcp.int.test.ts::kept is one row for a title at a company, the newest, with the others beside it (#595)` |
| `since_last_pass` lists what the newest `ok` pass stored or judged, or later | `apps/web/src/__tests__/mcp.int.test.ts::since_last_pass lists what the newest finished pass stored or judged, or later (#595)` |
| Kept postings come with how to show them | `apps/web/src/__tests__/mcp.int.test.ts::kept postings come with how to show them, before the rows; an empty or a cut list does not (#595)` |
| `stating` counts the postings it leaves out | `apps/web/src/__tests__/mcp.int.test.ts::stating keeps the postings whose text states a fact and counts the others (#595)` |
| Every MCP write says what changed and how to undo it | `apps/web/src/__tests__/mcp-write.int.test.ts::every write answers with a sentence that says what changed and how to undo it (#595)` |
| MCP `link_application` asks before it links two companies | `apps/web/src/__tests__/mcp-write.int.test.ts::link_application asks before it links two companies (#595)` |
| A repeated override keeps its reason unless one is given | `apps/web/src/__tests__/mcp-write.int.test.ts::a repeated override keeps its reason unless one is given, and names the decision it replaced (#595)` |
| MCP `list_sources` is paged, searched and counted by health | `apps/web/src/__tests__/mcp.int.test.ts::list_sources is paged, searched and counted by health (#595)` |
| MCP returns exactly the named fields of a posting | `apps/web/src/__tests__/mcp.int.test.ts::a posting has exactly these fields in every tool that returns one (#480)` |
| An unexpected MCP failure is logged on the server; the client gets the fixed message | `apps/web/src/__tests__/mcp.int.test.ts::a database failure reaches the caller as the fixed message, never driver text` |
| The log of a refused database argument holds none of the call's values | `apps/web/src/__tests__/mcp.int.test.ts::the log of a refused database argument says what is wrong, without the values it was called with (#480)` |
| MCP lists every cut with its reason in one call | `apps/web/src/__tests__/mcp.int.test.ts::list_jobs(state=cut) is every cut with its reason, in one call` |
| A second pass on one database is refused, never queued | `apps/worker/tests/test_lock.py::test_a_second_pass_is_refused_while_the_first_holds_the_lock` |
| `make up` writes `.env` on a new checkout only | `apps/worker/tests/test_make_up.py::test_a_new_checkout_gets_an_env_file_with_the_worker_on` |
| The demo stack shares no name, volume or port with an install | `apps/worker/tests/test_compose.py::test_the_demo_stack_stays_clear_of_a_real_install` |
| The demo's verdicts are those the requirements stage gives | `apps/worker/tests/test_demo_data.py::test_the_rules_that_need_no_model_agree` |
| The demo seed leaves a database that holds data alone | `apps/web/src/__tests__/demo-seed.int.test.ts::a database that holds data is left alone` |
| Compose starts the worker only under the profile `worker`, and mounts `./db` as a directory | `apps/worker/tests/test_compose.py::test_compose_starts_the_worker_only_under_its_profile` |
| Compose starts web and the worker only after a schema push that exited 0 | `apps/worker/tests/test_compose.py::test_compose_starts_web_and_the_worker_only_after_a_schema_push_that_succeeded` |
| Compose builds web, schema and worker from the checkout under local tags, run as `HOST_UID`/`HOST_GID` | `apps/worker/tests/test_compose.py::test_compose_builds_from_the_checkout_and_runs_as_the_host_user` |
| The pass lock is keyed on the resolved database path | `apps/worker/tests/test_lock.py::test_the_lock_is_keyed_on_the_db_not_on_the_temp_dir` |
| An old environment name starts the worker and changes no setting | `apps/worker/tests/test_runtime_settings_pass.py::test_an_old_environment_name_starts_the_worker_and_changes_no_setting` |
| A removed flag, or an abbreviation of one, stops `--once` and the daemon before any pass | `apps/worker/tests/test_run.py::test_a_removed_flag_or_its_abbreviation_refuses_the_start` |
| A refused scheduled pass is skipped and the daemon stays scheduled | `apps/worker/tests/test_run.py::test_a_scheduled_pass_is_skipped_instead_of_dying` |
| Each state of the schedule rule has one answer | `apps/worker/tests/test_schedule.py::test_each_state_has_one_answer_and_says_why` |
| Ninety days of tick jitter run the right number of passes at the same hours, at every interval | `apps/worker/tests/test_schedule.py::test_ninety_days_of_jitter_run_the_right_number_of_passes_at_the_same_hours` |
| A daily pass runs once on every date across a daylight saving change | `apps/worker/tests/test_schedule.py::test_a_daily_pass_runs_once_on_every_date_across_a_clock_change` |
| No gap between passes is longer than the web's overdue limit across a daylight saving change | `apps/worker/tests/test_schedule.py::test_every_interval_keeps_its_count_and_the_webs_limit_across_a_clock_change` |
| A worker back after several due times runs one pass | `apps/worker/tests/test_schedule.py::test_a_worker_down_over_several_due_times_runs_one_pass_when_it_is_back` |
| Restarts add no pass | `apps/worker/tests/test_schedule.py::test_restarts_at_any_minute_add_no_pass` |
| `--run-now` forces the launch pass only, never a tick | `apps/worker/tests/test_run.py::test_run_now_forces_the_launch_pass_only_never_an_hourly_tick` |
| The startup line names the tick that runs the next pass | `apps/worker/tests/test_run.py::test_the_startup_line_names_the_tick_that_runs_the_next_pass` |
| A daemon start with no pass record runs a pass at launch | `apps/worker/tests/test_run.py::test_a_daemon_start_with_no_pass_record_runs_a_pass_at_launch` |
| A daemon start within an interval of the last pass waits and says until when | `apps/worker/tests/test_run.py::test_a_daemon_start_soon_after_a_pass_waits_and_says_until_when` |
| A pass before confirmation collects, records both stages as skipped with the dry run, and counts; the next tick after the confirmation catches up | `apps/worker/tests/test_pass_records.py::test_a_pass_before_confirmation_records_its_dry_run_and_the_next_tick_catches_up` |
| Confirming the profile runs one pass at the next hourly tick | `apps/worker/tests/test_pass_records.py::test_confirming_the_profile_runs_one_pass_at_the_next_tick` |
| Before the first counted pass a tick runs a pass once the failure is fixed; a not-counted one fetches nothing | `apps/worker/tests/test_pass_records.py::test_a_tick_runs_a_pass_until_the_first_counted_one` |
| A board added after the first pass is fetched at the next tick, once | `apps/worker/tests/test_pass_records.py::test_a_board_added_after_the_first_pass_is_fetched_at_the_next_tick` |
| A stored posting ends the first-fetch rule | `apps/worker/tests/test_pass_records.py::test_a_stored_posting_ends_the_first_fetch_rule` |
| A board whose first fetch fails is not retried at every tick | `apps/worker/tests/test_pass_records.py::test_a_board_whose_first_fetch_fails_is_not_retried_hourly` |
| A pass killed before reaching a board does not re-run the first fetch at every tick | `apps/worker/tests/test_pass_records.py::test_a_pass_killed_mid_fetch_does_not_rerun_the_first_fetch_hourly` |
| A repeated `settings_invalid` failure is recorded once, not at every tick or restart | `apps/worker/tests/test_pass_records.py::test_a_repeated_settings_failure_is_recorded_once_and_ends_when_it_is_fixed` |
| A malformed pass start time at launch runs no pass and is logged; the daemon stays up | `apps/worker/tests/test_pass_records.py::test_a_malformed_pass_start_at_launch_runs_no_pass_and_the_daemon_stays_up` |
| A malformed pass start or confirmation time at a tick runs no pass and is logged | `apps/worker/tests/test_pass_records.py::test_a_malformed_stored_time_at_a_tick_runs_no_pass_and_says_so` |
| A repeated `profile_invalid` failure is recorded once, not at every tick | `apps/worker/tests/test_pass_records.py::test_a_tick_records_a_repeated_profile_failure_once` |
| A launch just before a tick runs one pass, not two | `apps/worker/tests/test_schedule.py::test_a_launch_just_before_the_hour_runs_one_pass_not_two` |
| Sponsorship: zero false disqualifications over the labeled corpus (`make eval-requirements`, manual) | (no test) |
| Sponsorship: the model labels retrieved text and cannot supply it | `apps/worker/tests/test_requirements.py::test_hallucination_cannot_disqualify_because_the_model_supplies_no_text` |
| A stored clearance is read by value in any casing, only `none` cuts, and any other text is refused | `apps/worker/tests/test_profile.py::test_a_stored_clearance_reads_and_cuts_as_it_did_when_it_was_free_text` |
| Clearance is asked about only with a clearance token in the description or title | `apps/worker/tests/test_triage.py::test_what_the_text_never_names_is_not_asked` |
| Minimum salary: the range the model picks is compared in code; a top below the minimum cuts, one that reaches it passes | `apps/worker/tests/test_requirements.py::test_the_picked_salary_range_is_compared_in_code` |
| Minimum salary: a range the text gives a reason to doubt keeps, with no entry | `apps/worker/tests/test_requirements.py::test_a_range_the_text_gives_a_reason_to_doubt_leaves_no_salary_entry` |
| Minimum salary: money above the range's top, written anywhere in the posting, keeps it whatever the model read | `apps/worker/tests/test_salary.py::test_more_money_than_the_top_anywhere_in_the_text_keeps` |
| Minimum salary: a plain range below it cuts beside funding, revenue and job IDs | `apps/worker/tests/test_salary.py::test_a_plain_range_below_the_minimum_is_cut` |
| Minimum salary: an open upper end ("$95,000+", "or more", "and up") keeps | `apps/worker/tests/test_salary.py::test_an_open_upper_end_keeps` |
| Minimum salary: a figure the posting does not write keeps | `apps/worker/tests/test_salary.py::test_both_ends_have_to_be_written` |
| Minimum salary: another currency in the text keeps | `apps/worker/tests/test_salary.py::test_a_foreign_currency_in_the_text_keeps` |
| Minimum salary: a bare "$" at a place outside the US keeps, unless the line of the range says USD | `apps/worker/tests/test_salary.py::test_a_bare_dollar_sign_outside_the_us_keeps_and_a_named_usd_does_not` |
| Minimum salary: hourly, weekly, monthly, OTE or total wording beside the range keeps | `apps/worker/tests/test_salary.py::test_other_pay_wording_in_the_ranges_sentence_keeps` |
| Minimum salary: the model chooses among the ranges the text writes | `apps/worker/tests/test_salary.py::test_the_ranges_a_model_may_choose_from_are_the_written_ones` |
| Location: no US-eligible string in the corpus is discarded | `apps/worker/tests/test_location.py::test_no_us_eligible_string_is_ever_discarded` |
| Location: a string with no evidence keeps the posting and leaves no `location` entry | `apps/worker/tests/test_requirements.py::test_an_unresolved_location_keeps_and_leaves_no_location_entry` |
| Location: a cut's note names the country its first place is in | `apps/worker/tests/test_location.py::test_a_cut_names_the_country_the_first_place_is_in` |
| Location: an entry present or absent makes no recheck and stops no triage | `apps/worker/tests/test_recheck_waiting.py::test_a_location_entry_present_or_absent_makes_no_recheck_and_stops_no_triage` |
| Location: the residual leak set is pinned exactly | `apps/worker/tests/test_location.py::test_the_leak_set_is_pinned_exactly` |
| Location: a US state entry keeps only postings in that state | `apps/worker/tests/test_location.py::test_a_state_entry_keeps_the_postings_in_that_state` |
| Location: an entry is a country or a US state, as the worker reads it; a stored city still loads | `apps/worker/tests/test_profile.py::test_a_location_entry_is_a_country_or_a_us_state` |
| Location: the web refuses every entry that is no country or US state, by name | `apps/web/src/lib/__tests__/candidate-profile.test.ts::every entry that is no country or US state is named, and nothing else (#569)` |
| Location: Settings flags a stored city on load and saves other fields beside it | `apps/web/src/components/__tests__/CandidateProfileForm.test.tsx::a stored city is flagged on load and stays while other fields are saved (#569)` |
| Location: a new city is refused by name, a stored one beside it is not | `apps/web/src/components/__tests__/CandidateProfileForm.test.tsx::a new city is refused by name; a stored one beside it is not (#569)` |
| Location: the web validates against the worker's entries | `apps/worker/tests/test_location.py::test_the_web_validates_against_the_same_entries` |
| A requested pass leaves the interval where it was and counts for the one-time rules | `apps/worker/tests/test_pass_requests.py::test_a_requested_pass_leaves_the_interval_where_it_was` |
| A request older than 40 s is never run | `apps/worker/tests/test_pass_requests.py::test_a_request_older_than_40_s_or_from_ahead_of_the_clock_is_never_run` |
| A repeat waits 15 minutes, except after a failure before any work or when a pass is due | `apps/worker/tests/test_pass_requests.py::test_a_repeat_waits_fifteen_minutes_except_twice` |
| A held lock answers `already_running`, and nothing queues | `apps/worker/tests/test_pass_requests.py::test_a_held_lock_answers_already_running_and_nothing_queues` |
| A requested pass that fails never stops the daemon or its polls | `apps/worker/tests/test_pass_requests.py::test_a_requested_pass_that_crashes_is_logged_and_the_polls_go_on` |
| A pass killed with its daemon is abandoned when it starts again | `apps/worker/tests/test_pass_requests.py::test_a_pass_killed_with_its_daemon_is_marked_abandoned_at_the_next_start` |
| A request is never run later, and a flood of them is one attempt | `apps/worker/tests/test_pass_requests.py::test_a_flood_of_requests_is_one_attempt` |
| A request when a pass is due is the scheduled pass | `apps/worker/tests/test_pass_requests.py::test_a_request_when_a_pass_is_due_anyway_is_the_scheduled_pass` |
| A tick skipped by a requested pass runs when it ends; the daily hour stays | `apps/worker/tests/test_pass_requests.py::test_a_tick_skipped_by_a_requested_pass_runs_once_it_is_over_and_keeps_the_hour` |
| A skipped launch tick forces the `--run-now` pass only when the request started none | `apps/worker/tests/test_pass_requests.py::test_a_launch_tick_skipped_by_a_request_forces_its_run_now_pass_only_if_none_ran` |
| A failed write of `started` is logged and the pass goes on | `apps/worker/tests/test_pass_requests.py::test_a_failed_started_answer_is_logged_and_the_pass_goes_on` |
| A request the worker expired reads as no answer | `apps/web/src/__tests__/pass-requests.int.test.ts::a request the worker expired reads as no answer, not as a pass its log explains` |
| No MCP tool starts a pass | `apps/web/src/__tests__/pass-requests.int.test.ts::no MCP tool starts a pass` |
| One row per pass, written under the pass lock; a killed pass is abandoned | `apps/worker/tests/test_pass_records.py::test_a_pass_records_itself_only_under_the_lock_and_abandons_a_dead_pass` |
| A provider backend that fails every call still finishes `ok` | `apps/worker/tests/test_pass_records.py::test_a_pass_with_a_failing_provider_backend_records_ok_with_errors_counted` |
| A pass that raises is marked `failed` at once | `apps/worker/tests/test_pass_records.py::test_a_pass_raising_midway_is_marked_failed_crashed_at_once` |
| A malformed profile fails the pass as `profile_invalid` | `apps/worker/tests/test_pass_records.py::test_a_malformed_profile_fails_the_pass_on_its_record_and_still_abandons` |
| A failed daemon startup check leaves a `failed` row | `apps/worker/tests/test_pass_records.py::test_a_daemon_whose_startup_check_fails_leaves_a_failed_row` |
| The recorded config holds no secret | `apps/worker/tests/test_pass_records.py::test_the_recorded_config_is_the_effective_one_and_never_a_secret` |
| A pass runs on the settings row stored when it starts | `apps/worker/tests/test_runtime_settings_pass.py::test_a_pass_runs_on_the_row_stored_when_it_starts` |
| A NULL setting is its default, and no cap for a cap | `apps/worker/tests/test_settings.py::test_a_field_is_its_stored_value_or_its_default` |
| A provider, base URL or key in `.env` or the environment is never used | `apps/worker/tests/test_runtime_settings_pass.py::test_a_key_or_provider_in_the_environment_is_never_used` |
| With no database named, the worker stops before it opens or creates one | `apps/worker/tests/test_run.py::test_without_a_database_the_worker_stops_before_it_opens_or_creates_one` |
| `make doctor` says when a stored provider has no key | `apps/worker/tests/test_doctor.py::test_the_settings_row_says_when_a_needed_key_is_missing` |
| `make doctor` names a missing browser extra while browser sources are on | `apps/worker/tests/test_doctor.py::test_the_browser_extra_row_names_what_is_missing` |
| A container worker is told to use the browser image, not pip | `apps/worker/tests/test_doctor.py::test_a_container_worker_is_told_to_use_the_browser_image` |
| A metered provider with no cap is warned about and recorded every pass | `apps/worker/tests/test_runtime_settings_pass.py::test_a_metered_provider_without_a_cap_warns_every_pass_and_is_recorded` |
| On a confirmed profile, no provider, or an invalid setting, fails the pass `settings_invalid` before any fetch | `apps/worker/tests/test_runtime_settings_pass.py::test_no_or_an_invalid_provider_fails_the_pass_before_any_fetch_or_call` |
| Before the confirmation a pass fetches without a provider | `apps/worker/tests/test_runtime_settings_pass.py::test_a_pass_before_the_confirmation_fetches_without_a_provider` |
| Before the confirmation a malformed stored value still fails the pass | `apps/worker/tests/test_runtime_settings_pass.py::test_before_the_confirmation_a_malformed_stored_value_still_fails_the_pass` |
| A failure recorded for want of a provider holds no pass back before the confirmation | `apps/worker/tests/test_runtime_settings_pass.py::test_a_failure_recorded_for_want_of_a_provider_holds_no_pass_back_before_the_confirmation` |
| A profile the pass cannot read fails it `profile_invalid`; the daemon logs it and stays up, a hand `--once` exits non-zero | `apps/worker/tests/test_runtime_settings_pass.py::test_a_malformed_profile_fails_the_pass_and_the_daemon_stays_up` |
| The confirmation is refused without a provider | `apps/web/src/__tests__/setup.int.test.ts::setup is complete once the provider, requirements, triage, a board, a posting and the confirmation exist; the AI client is optional` |
| A stored key reaches only the base URL it was stored for | `apps/worker/tests/test_settings.py::test_a_key_stored_for_another_base_url_is_not_sent` |
| A stored provider key appears in no pass record or audit row | `apps/worker/tests/test_runtime_settings_pass.py::test_a_stored_key_appears_in_no_pass_or_audit_row` |
| A stored provider key appears in no web read, MCP read or audit row | `apps/web/src/__tests__/provider-settings.int.test.ts::a stored key appears in no web read, MCP read or audit row` |
| Only one web file queries the key table, and it never reads a value | `apps/web/src/__tests__/provider-actions.test.ts::only provider-actions.ts queries runtime_secrets, and never reads a value` |
| Changing the provider's base URL clears its key in the same write | `apps/web/src/__tests__/provider-settings.int.test.ts::changing the provider base URL clears its key in the same write; keeping the URL keeps it` |
| The web refuses what a pass would fail on, naming the same setting | `apps/worker/tests/test_settings.py::test_a_row_the_web_refuses_fails_the_pass_naming_the_same_setting` |
| The source form refuses what a pass would fail on, naming the same setting | `apps/worker/tests/test_settings.py::test_a_source_row_the_web_refuses_fails_the_pass_naming_the_same_setting` |
| MCP `set_source_settings` changes only the given settings, audited as `mcp` | `apps/web/src/__tests__/mcp-write.int.test.ts::set_source_settings changes the given settings only, and is audited as mcp (#554)` |
| MCP reads and sets nothing of the AI provider | `apps/web/src/__tests__/mcp-write.int.test.ts::set_source_settings refuses a provider setting by name, a bad value and an empty call, and writes nothing (#554)` |
| Disabling the Simplify feed stops the next pass from fetching it | `apps/worker/tests/test_run.py::test_run_once_runs_enabled_feed_and_skips_disabled` |
| The hourly tick re-reads the stored interval: a change needs no restart | `apps/worker/tests/test_run.py::test_the_hourly_tick_reads_the_stored_interval_at_every_firing` |
| Browser sources on without Playwright are reported in the output and the pass record | `apps/worker/tests/test_run.py::test_browser_sources_on_without_playwright_are_reported` |
| No module under the worker names `config.yaml` | `apps/worker/tests/test_run.py::test_nothing_in_the_worker_names_config_yaml` |
| Test connection: one call, ok or a closed category, never a key | `apps/worker/tests/test_provider_check.py::test_the_api_check_goes_through_the_adapter_with_the_stored_key` |
| The Runs strip reads the pass record, not posting times | `apps/web/src/__tests__/activity.int.test.ts::the status strip reads the latest pass record, not the newest posting` |
| A failed pass newer than the last `ok` one is shown while a newer pass runs | `apps/web/src/__tests__/activity.int.test.ts::a failed pass newer than the last ok pass is reported while a newer pass runs` |
| The overdue rule follows the longer of the stored interval and the last pass's | `apps/web/src/lib/__tests__/pass-record.test.ts::overdue follows the interval stored in Settings once it is the longer one` |
| MCP `get_ats_overview` gives the problem and the stage lines the Runs strip shows | `apps/web/src/__tests__/mcp.int.test.ts::get_ats_overview gives the problem and the stage lines the Activity page shows (#447)` |
| Every page names a failed pass, a stopped or hung worker, a skipped stage and a logout | `apps/web/src/lib/__tests__/pass-record.test.ts::the user has to act on a failed pass, a stopped or hung worker, a skipped stage and a logout` |
| No pass problem line for failing boards, a failed feed download or stage errors | `apps/web/src/lib/__tests__/pass-record.test.ts::a healthy pass with failing boards, a dead feed and stage errors asks nothing of the user` |
| The pass problem line does not repeat Setup | `apps/web/src/lib/__tests__/pass-record.test.ts::what Setup already says is not repeated, the rest is` |
| A worker that waits for valid settings is not called stopped | `apps/web/src/lib/__tests__/pass-record.test.ts::invalid settings during setup: Setup says it, and the worker is not called stopped for waiting` |
| A target role saved since ends the line about the triage skipped for want of one | `apps/web/src/lib/__tests__/pass-record.test.ts::a target role saved after the pass that skipped triage for want of one answers it` |
| A failed read of the pass problem line does not break the page | `apps/web/src/__tests__/page-problem.int.test.ts::a read that fails shows no line and throws nothing` |
| MCP `get_ats_overview` names a logged-out subscription as the page line does | `apps/web/src/__tests__/mcp.int.test.ts::get_ats_overview names a logged-out subscription as the line on every page does (#448)` |
| A finished pass reads as one line per stage | `apps/web/src/lib/__tests__/pass-record.test.ts::a finished pass: when, how long, what it ran with, one line per stage` |
| The closures line warns once more than half of the checks were inconclusive | `apps/web/src/lib/__tests__/pass-record.test.ts::the closures line warns once more than half of the checks were inconclusive` |
| A real pass writes the records the web's test reads, key for key | `apps/worker/tests/test_pass_record_cases.py::test_a_real_pass_writes_the_record_the_web_renders` |
| A tally key renamed in the worker fails a web test, unless the web does not read the key | `apps/web/src/lib/__tests__/pass-record.test.ts::a tally key renamed in the worker changes what the web shows, except the keys it does not read (#449)` |
| A record of before #449 is shown without the figures it has under old keys | `apps/web/src/lib/__tests__/pass-record.test.ts::a record of before #449 says nothing of what it has under another name` |
| A last pass recorded in the future is a problem | `apps/web/src/lib/__tests__/pass-record.test.ts::a last pass recorded in the future is a problem: the worker runs none until then` |
| An overlong `running` row is a problem | `apps/web/src/lib/__tests__/pass-record.test.ts::a running pass is fine within the pass interval and a problem past it` |
| Each funnel stage's input is the previous stage's output | `apps/web/src/__tests__/intake-funnel.int.test.ts::the funnel matches its case and every stage takes the previous stage's output` |
| The funnel's `kept` (web and MCP `get_ats_overview`) is the kept postings its passes stored, the part of the remaining set (web list, MCP `list_jobs`) those passes added; its cuts count by the reason MCP gives | `apps/web/src/__tests__/intake-funnel.int.test.ts::the funnel's kept is the kept postings its passes stored, and its cuts are counted by the reason MCP gives` |
| A listing several passes list counts once in the 7-day funnel | `apps/web/src/__tests__/intake-funnel.int.test.ts::a listing that several passes list counts once in the 7 days, as the posting one of them stored` |
| A board that failed after storing postings makes no funnel figure negative | `apps/web/src/__tests__/intake-funnel.int.test.ts::postings of a board that failed after storing them count as listed, so nothing is negative` |
| The funnel's latest pass is the newest one with intake figures, however old | `apps/web/src/__tests__/intake-funnel.int.test.ts::the latest pass is the newest one with intake figures, also when it is older than 7 days` |
| Setup stays open until a run that started after the confirmation has ended `ok` | `apps/web/src/__tests__/setup.int.test.ts::Setup stays open until a run that started after the confirmation has ended ok (#603)` |
| A recorded pass leaves nothing unaccounted | `apps/worker/tests/test_pass_records.py::test_run_fetch_counts_every_drop_by_cause` |
| Every posting a pass inserts carries the pass's `started_at` | `apps/worker/tests/test_pass_records.py::test_every_posting_a_pass_inserts_carries_the_pass_started_at` |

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
  one `/api/v1` route exists for a script (onboard-board's add) and wraps the action the
  Companies page and MCP call, so there is one write path; `GET /api/health` is an HTTP-status probe for the Docker
  healthcheck.
- **The model reads, code decides.** Triage's call answers closed questions about what the posting
  states; CODE applies the candidate's constraints, so every provider behaves alike and no model
  decides on a requirement. One provider answers everything, so the user sets one up once.
- **Charts are hand-rolled SVG.** Heatmap and Sankey are written
  directly so they render exactly right on dark backgrounds without per-library
  theming, and there is no chart library. The Sankey palette is deliberately
  desaturated so flow geometry leads, not color.
- **Fully dependency-injected worker.** Every external (board APIs, the provider) is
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

- **Privacy:** secrets (`apps/worker/.env` and the root `.env`), the database (`db/`,
  its backups and sidecars), local `job_search_profile_*_with_evidence/` source archives
  and the retired `apps/worker/resume/` folder are gitignored. The repo ships only
  `*.example` templates, so no extra git steps are needed for *new* work (see
  `CONTRIBUTING.md`). A git pre-commit hook refuses
  a commit that holds a private file (§13).
- **Reliability / error recovery:** one bad posting or flaky external never aborts a
  batch — the failure is recorded and processing continues. A *systemic* provider
  outage circuit-breaks the pass, leaving rows retryable, rather than convicting every
  posting (contract in §9, "Failure handling and recovery limits").
- **Concurrency safety:** WAL + `busy_timeout=5000` ms + the directory mount, as
  §6/§10 describe — safe under low write-contention, not a guarantee under sustained
  dual-write load.
- **Performance:** one provider call per posting; on a local 4B model with an 8 GB GPU, 1-2 s.
  Every page that reads the database (`/applications`, `/jobs`, `/companies`, `/runs`,
  `/settings`) is `force-dynamic` (no stale cache); the root page only redirects.
- **Time zone:** the heatmap, the Jobs posted age and the Applications
  date's current-year check use the browser's local "today", computed only after mount
  so the UTC server's HTML cannot disagree. A status's day is the browser's too (§9
  "Correcting `date_applied`").
  A date the server stamps (marking a job applied) uses the container's zone; set `TZ`
  on the container if deploying in a different zone from where you live.
- **Security:** the JOB text is marked as *data, not instructions* in the triage
  prompt (a posting can't inject directives); a provider key stored in the web
  lives in `runtime_secrets` (below), every other secret in the gitignored `.env`.
  Watchlist **slugs** are structurally validated at the one write boundary
  (`watchlist-actions.ts`; `/api/v1`, MCP and onboard-board's `add_watched.py` write
  through it), which refuses a `.` or `/` in the slug of a source addressed by a
  subdomain (`icims`, `pinpoint`). Every adapter whose slug reaches the request host
  (`icims`, `pinpoint`, `workday`, `phenom`, `oracle`) builds its URL with
  `util.slug_url`, which raises before any request unless the filled-in host is plain
  dot-joined labels, so a slug cannot drop a suffix the adapter fixes, and the URL passes
  `is_safe_public_url`.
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
  - **The client keys of `/api/v1/watchlist` and MCP are static bearer secrets** with no rotation
    or expiry (§7.2 "Client keys"). One made in Settings is stored as its hash and can be revoked
    there; one in `.env` ends when its line is removed and the web restarted. The web has no login,
    so whoever can open it can make a key, which outlives that access: the list with "last used"
    is what shows it. The `Host` guard stops a browser page, not a local process: anything that can
    reach the web port can send a forged `Host` and make a key. The API is reachable only on the
    loopback bind (or the operator's `WEB_BIND` mesh) and is off unless a key exists.
    The same keys open the MCP listener on `127.0.0.1:3001`, which `WEB_BIND` never
    moves; there a read key's guarantee is its session's tool set (read tools only),
    enforced in code on the read-write Prisma connection, not a read-only connection.
    An unexpected failure reaches neither caller as text (`/api/v1/watchlist` answers `500`, MCP a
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
    default; plain-HTTP requests to a host that data chose re-validate every redirect
    hop before it is requested (`util.get_redirect_safe`, §7.1).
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

[`SETUP.md`](./SETUP.md) is the command list: prerequisites, the Docker install, the
native worker, the providers and MCP. The deployment topology is §6.

---

## 13. Testing and quality

`make help` lists every target; [EVALUATION](EVALUATION.md) covers `make eval-requirements`.

- **`make check`** runs what CI runs on a pull request, except the Playwright e2e
  (`make test-e2e`) and the Install job: the four guards below (`make check-scripts`, the target CI's Web job
  runs), web lint, `prisma generate`, the type check, and both suites with coverage.
- **Web:** Jest unit (`jest.config.ts`, Prisma mocked via `jest-mock-extended`) +
  integration (`jest.integration.config.ts`, real Prisma over a throwaway SQLite) +
  merged coverage (`jest.all.config.ts`). Playwright e2e (`e2e/`) runs against a
  seeded throwaway DB.
- **Worker:** pytest, **fully dependency-injected** — no network / Ollama / Claude
  needed. `integration` marker runs `run_once` end-to-end over
  a temp SQLite. Coverage floor `fail_under` (single source of truth in
  `pyproject.toml`, read by both `make test-coverage` and CI).
- **CI** (`.github/workflows/ci.yml`): runs both suites and the Playwright
  e2e job on every PR, on pushes to `main` and nightly, with
  coverage gates, `prisma generate`, web lint and type check, and the four guards below. Its Install job
  runs `make demo` and `make up` on a clean runner and checks each with
  `tools/install_smoke.sh`: the pages, the worker, and MCP `initialize`, `tools/list` and
  `list_jobs` on the demo. No key, board or model is involved.
- **Pages** (`.github/workflows/pages.yml`): a push to `main` that touches `site/` or `docs/images/`
  publishes the landing page, `site/` plus the logo and two screenshots (each in the light and the dark
  theme) from `docs/images/`, to
  `drink970082.github.io/job-matchbook`.
- **Schema-drift guard:** `tools/check_schema_drift.mjs` fails if
  `apps/worker/tests/fixtures/schema.sql` and `apps/web/prisma/schema.prisma` differ in the
  names of their tables and columns or in their indexes (table, columns in order, unique or
  not), or when it reads no table or no index from one of them. Its pytest twin,
  `test_schema_sync.py`, compares nullability too. Neither compares types, defaults, primary
  keys or foreign keys.
- **Privacy guard:** `tools/check_privacy.mjs` (`make check-privacy`) fails if git
  *tracks* any private file — `.env` **and every `.env.<suffix>` variant** (`.bak`,
  `.local`, `.production`; `.gitignore` matches `.env*` for the same reason, since a
  literal rule left a backup both unignored and unchecked), `config.yaml`, anything under a
  root `db/`, any root name starting with `db.` (a copy or archive of it), any `.db` or
  `.sqlite` file whatever its suffix, every file in the retired
  `apps/worker/resume/` (no `README.md` or `*.example` exemption), `apps/worker/eval/`,
  `resumes/`, and root-level `job_search_profile_*_with_evidence/` source archives.
  `.gitignore` only guards the default path; this catches `git add -f`,
  a loosened ignore rule, or a pre-existing commit. Path deny-list only (no content
  scan); `--self-test` asserts the allow/deny regexes still discriminate, and the make
  target and CI run both. `.githooks/pre-commit` runs the check on the index of the
  worktree being committed, for every committer; `make install` (so `make setup` too)
  turns it on with `core.hooksPath=.githooks`, which all worktrees of the clone share. It
  does not run before `make install`, under `git commit --no-verify`, on a `git merge`,
  `git cherry-pick` or `git revert` without conflicts (`--continue` after a conflict runs
  it), on any `git rebase` (its `--continue` included) or `git am`, or in a checkout of a
  commit that has no `.githooks/`; there CI is the only check.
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

The documentation map is the table in [`../README.md`](../README.md#documentation).
