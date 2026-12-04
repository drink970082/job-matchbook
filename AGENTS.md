# AGENTS.md

Instructions for any coding agent working in this repo. `CLAUDE.md` imports this file and
adds the rules that apply to Claude Code only.

## Read before you touch code

Three things are unconditional:

- **The direction's "Not doing" list**
  (`docs/superpowers/specs/2026-11-20-elimination-filter-positioning.md`, N1-N13 and
  X1-X7). Each line is a test: code, UI, MCP surface or text that does the thing is out of
  date. The direction outranks every document below. Where SPEC describes behavior the
  direction rules out, the code is behind and ROADMAP lists the gap.
- **`docs/GLOSSARY.md`**: one word per concept. Read it before you name anything.
- **`docs/PROGRESS.md`, "In flight"**: the claim registry. Skipping it is how two sessions
  collide on one branch.

Pull in the rest as the task needs:

- **`docs/SPEC.md`**: what the code does today: capability map, data model, behaviors and
  invariants. It is large; read the sections the change touches.
- **`docs/PROGRESS.md`**: the delta only: in flight, the pick order, branch claims, current
  limitations. `docs/BACKLOG.md` holds unselected work, including defects nobody is fixing;
  `docs/REJECTED.md` holds proposals evaluated and turned down. Read your block's entry in
  REJECTED before proposing a redesign.
- **`docs/PRINCIPLES.md`**: the design DNA, for design forks. The four-way uncertainty
  policy (keep, fail loud, circuit break, retry) is the part most often misread: "err
  toward keep" is one row of four.
- **`docs/DEVELOPMENT.md`**: task classification, the verify gate, definition of done, and
  the branch, PR and merge protocol (section 7).
- **`docs/ARCHITECTURE.md`** and **`docs/ROADMAP.md`**: who owns what (the product owns
  collection, elimination and tracking; the AI client analyzes the remaining set over MCP)
  and the order of unfinished work. A target is not a shipped capability.
- **`docs/STAGES.md`**: the contracts of the requirements stage and the triage stage, and
  the measured constraints on LLM judges. Read before touching a stage prompt, a provider
  or an eval.
- **`docs/EVALUATION.md`**: which check a change owes, and the limits of the private
  corpora. Provider runs need scoped authorization.

When you change behavior, update, **in the same commit**, whichever of these the change
touches: `SPEC.md` (behavior), `PROGRESS.md` (close the gap or open an in-flight entry),
`CHANGELOG.md` (history). Conventions in `CONTRIBUTING.md`.

**Every doc except `CHANGELOG.md` states the CURRENT state, never the history of how it
got there.** `CHANGELOG.md` is the one file that is a record of *when*; git is the record
of *what happened*. So, everywhere else:

- **Delete a finished item — do not mark it done.** No `DONE 2026-08-04`, no `SHIPPED
  (#57)`, no struck-through entry, no "the historical framing follows". A shipped feature
  leaves `PROGRESS.md` for `SPEC.md` + `CHANGELOG.md`; a resolved backlog entry is deleted.
- **Do not append a dated completion record** to an entry that is still open. Rewrite the
  entry to say what is true now. If a residual survives, the entry *is* the residual.
- **Do not narrate the document's own edit history** — "an earlier draft said", "two
  earlier versions had it wrong", "the counts above are now history". Correct the text and
  delete the wrong version; a correction only needs to exist while a wrong figure is still
  circulating somewhere you cannot edit.
- **Keep a date only when it qualifies a fact that is still live** — a measurement whose
  staleness matters, a decision whose window is open. Not to timestamp completion.
- **The exception is a negative result**: what was tried and failed, and why, is not
  recoverable from git (a failed experiment usually leaves no commit at all). Write it as a
  present-tense constraint — "batching is dead at every size above 1" — in `STAGES.md`
  §"Measured history" or `REJECTED.md`, not as a dated log entry. Same for anything whose
  only record is a **gitignored** artifact, like the eval corpora: state what the corpus
  contains and why, since git cannot.

## Working rules

- **Doc length matches substance.** `SPEC.md`/`PROGRESS.md`/`CHANGELOG.md` are
  large, and a session pays for every line it loads. Write the clause the change needs —
  no padded sections, restated summaries, or boilerplate. Same for specs and plans
  under `docs/superpowers/`.
- **The verify gate is the verification.** `docs/DEVELOPMENT.md` §5 means run the
  commands and paste the output — that *is* the check. Don't stack a self-review on top;
  §7's pre-merge review is a separate gate on *merging*, not a second verification.
- **Sessions are teammates you can't talk to.** One branch per unit of work, claimed by
  its `PROGRESS.md` In-flight entry. Never merge another session's work. The rest —
  branch/PR rules and the authority split — is `docs/DEVELOPMENT.md` §7.

## Skills

Reusable procedures live in `.claude/skills/` as `SKILL.md` files — the cross-agent
format. `.agents/skills` is a symlink to that directory for agents that look there.
**Verified on `codex-cli` 0.144.5 (2026-07-26):** Codex discovers all three skills
*through* the symlink, and finds **none** of them without it — it does not read
`.claude/skills/` on its own, so the link is load-bearing rather than decorative.
Other agents are untested; if yours does not follow it, read `.claude/skills/` directly.

Current skills: `session-boot` (load repo state before substantive work), `onboard-me`
(configure the tool for a user's job hunt), `onboard-board` (add a company to the fetch
watchlist).

## What this is

Job Matchbook cuts a job seeker's own sources down to the open postings they can get and
have not ruled out, and shows every cut. It never scores or ranks. **Two services and an
MCP server, one shared SQLite database:**

- **`apps/worker`**: Python 3.11. Each pass collects postings (board adapters, recipe
  executors, a feed), then runs the requirements stage and the triage stage. Both stages
  are the product's own judgment and store a verdict with its reasons. Today triage runs
  only when `--jev` is passed; the direction rules that out and ROADMAP phase 3 removes
  it. The worker schedules itself. It also hosts the MCP server (`ats_worker/mcp/`).
- **`apps/web`**: Next.js 14 and Prisma. Setup, the kept postings, applications, sources,
  the pass record, and the key-scoped loopback `/api/v1` write API the MCP server calls.

The user's AI client reads the remaining set over MCP and analyzes it; it does not own
elimination and cannot start a pass. A human applies by hand.

## Run / test / build

`make help` from the repo root — every target is self-documenting.

## Conventions

- **Prisma owns the schema** (`apps/web/prisma/schema.prisma`). The worker reads and
  writes rows but issues **no DDL**. Change the schema there, then `make db-push`.
  Status/category enums live in `apps/web/src/lib/constants.ts`. The web's posting states
  (`JOB_STAGES`) live in `apps/web/src/lib/job-stages.ts`; MCP derives its own in
  `ats_worker/mcp/read_repository.py`, and one shared fixture pins the two.
- **Worker modules are pure and dependency-injected.** Real services are wired in
  `ats_worker/run.py` and in the MCP server's entry point (`ats_worker/mcp/server.py`);
  tests mock everything, with no network and no keys.
- **Web:** mutations go through Server Actions (`lib/*-actions.ts`, one file per
  domain); the `/api/v1` route handlers are thin wrappers over them. Run `make lint` before pushing.
- **Never force-push `main`.**
- **Privacy:** never commit `.env`, `resume/`, `config.yaml`, or `db/` — enforced by
  `.gitignore` and `make check-privacy` in CI.

## Gotchas

- **Ollama runs on the host** (GPU); the worker is native and reaches it at
  `localhost:11434` — see SPEC §6.
- **SQLite is mounted as a directory** (`./db` -> `/data`), not a single file, so the WAL
  `-wal`/`-shm` sidecars are shared between the web container and the native worker. A
  single-file mount silently breaks WAL across the two processes.
- **Coverage gates:** worker `fail_under` in `apps/worker/pyproject.toml`; web gated
  via `jest.all.config.ts`. CI also runs the schema-drift guard.
- No default screen backend: a pass with none stored in the web or typed on the CLI
  fails `settings_invalid`. A stored value beats a typed flag (`--ignore-db-settings` runs
  on the flags); no runtime setting is read from `.env`, and there is no config file. Model defaults per backend: Ollama `qwen3.5:4b`, Codex
  `gpt-5.6-luna` — see `docs/STAGES.md` section 3.4.
