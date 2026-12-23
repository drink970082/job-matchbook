# Job Matchbook

**Your own job sources, cut down to the open postings you can get, with every cut shown.**

[![CI](https://github.com/drink970082/job-matchbook/actions/workflows/ci.yml/badge.svg)](https://github.com/drink970082/job-matchbook/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

Job Matchbook collects postings from the company boards and feed you choose into a
self-hosted SQLite database. Every pass then cuts each stored posting that fails
a fact you cannot change (location, work authorization and sponsorship, degree, clearance),
states pay below the minimum salary you set, asks for more years of experience than you allow,
or does not match your preferences. Rules settle what they can for free; one AI provider, which
you set once, reads the rest in one call per posting. A cut always carries its reason, and you can rescue it.
What is kept is the remaining set: your AI client (ChatGPT, Claude, Codex, Gemini CLI) reads it over
MCP and helps you decide. You apply by hand and track the application here. It never
scores or ranks a posting.

> **Collect from your sources -> cut what you cannot get or do not want, with a reason ->
> your AI client analyzes what is kept -> you apply by hand -> track.**

<p align="center">
  <img src="docs/images/dashboard.png" alt="Current tracker dashboard" width="900">
</p>

## What it does

- **Collect:** the watchlist boards you choose (11 platform adapters plus generic HTTP
  and browser recipes) and an optional public feed (Simplify), with the full job
  description. Postings outside your title filters or maximum age are dropped and counted.
- **Eliminate:** the requirements stage and the triage stage run on every pass after you
  confirm your candidate profile. A stored posting is in progress, kept, cut or closed;
  the intake funnel on the Activity page (linked from Settings) shows how many were listed,
  dropped, cut (by reason) and kept. When a pass fails, the worker stops or a stage is
  skipped, every page says so.
- **Work through your AI client (MCP):** the web app serves MCP over HTTP on a loopback
  port. Read tools list the postings of one state with their reasons and what each says of pay, years and sponsorship (`list_jobs`; repeats of a title are grouped), the
  full description in chunks, applications and the watchlist; a read-write key adds tools
  to log applications, update statuses and notes, cut or rescue a posting, manage the
  watchlist and set the candidate profile. The
  [Daily Brief](docs/examples/daily-brief.md) is an example workflow built on it.
- **Track:** applications with status history, Mark Applied, CSV import/export, charts.
  An application whose job URL is a stored posting's links itself to it.
- **Write API:** one key-scoped loopback route, `POST /api/v1/watchlist`, which the
  `onboard-board` skill's script adds a board through; off until a key is set.

No auto-apply, no notifications, no login or CAPTCHA workarounds, no hosted service. Your
settings, candidate profile and database stay on your machine and out of git. The stages send
each posting's text and your candidate profile to the provider you choose; connecting an
AI client gives that chat whatever its MCP tools return.

## Quick start

You need git and Docker with Compose; no host Node or Python.

```bash
git clone https://github.com/drink970082/job-matchbook.git
cd job-matchbook
cp .env.example .env     # turns on the worker service; set HOST_UID/HOST_GID if `id -u` is not 1000
mkdir -p db
docker compose up -d --build     # the first build takes several minutes
```

**Without a checkout or a build**: from the first release that publishes images on GHCR
(its assets list `docker-compose.yml` and `env.example`), an install is those two files
([SETUP](docs/SETUP.md#docker-install-default), "From a release"). Until such a release
exists, install from a clone as above.

Open `http://127.0.0.1:3000` and work through the setup checklist: your candidate
profile (requirements and target roles), at least one board, the first fetch
(`docker compose run --rm worker --once` runs it now), the AI provider and its key, then
the confirmation. No model reads a posting before you confirm, so the first fetch needs no
provider; after you confirm, the worker evaluates on every pass.
[SETUP](docs/SETUP.md#docker-install-default) walks these steps and the providers, and the
native worker for the `codex` and `claude-code` subscription providers.

**Upgrading from before v2.0.0:** the database must go to v2.0.0 first, through one-time
migrations; follow the [v2.0.0 release notes](https://github.com/drink970082/job-matchbook/releases/tag/v2.0.0) before you check out v2.0.0.
**Every other upgrade:** [SETUP](docs/SETUP.md#docker-install-default), "Upgrading".

**Tracker only** (applications, no worker or model; needs Node 24): [SETUP Path A](docs/SETUP.md#path-a--tracker-only).

**Connect your AI client:** [SETUP Path D](docs/SETUP.md#path-d--ai-assistant-access-mcp)
connects Claude Code, Codex, Gemini CLI, Claude Desktop or ChatGPT to the web app's MCP endpoint.

## Sources and components

11 platform adapters: Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Workable,
Pinpoint, iCIMS, Phenom, Oracle and Jobvite; plus custom HTTP and browser recipes.
Jobvite resolves feed listings rather than per-company watchlist rows.

Next.js 14 / React 18 / Prisma 6 / SQLite web app, which also serves MCP over streamable
HTTP; Python 3.11 worker (container or native); Docker Compose for the schema push, web,
worker and autoheal; a release also publishes the images on GHCR. See the [specification](docs/SPEC.md).

## Documentation

**Using it**

| Document | Purpose |
|---|---|
| [Setup](docs/SETUP.md) | Docker install, providers, the requirements and triage stages, connecting an AI client (MCP) and the write API |
| [Daily Brief](docs/examples/daily-brief.md) | Example workflow: a scheduled daily job brief over the remaining set |
| [Security](SECURITY.md) | Threat model, accepted risks and reporting |

**Contributing**

| Document | Purpose |
|---|---|
| [Contributing](CONTRIBUTING.md) | Tests, conventions, branching and releases |
| [Development](docs/DEVELOPMENT.md) | Session protocol: task types, verify gate, definition of done |
| [Principles](docs/PRINCIPLES.md) | Design rules for forks |
| [Glossary](docs/GLOSSARY.md) | One word per concept |
| [Changelog](CHANGELOG.md) | Release history |

**Project internals**

| Document | Purpose |
|---|---|
| [Spec](docs/SPEC.md) | Ownership boundary, shipped capabilities, contracts, data model and operational reference |
| [Progress](docs/PROGRESS.md) | Open work: branch claims, pick order, research questions and current limitations |
| [Backlog](docs/BACKLOG.md) / [Rejected](docs/REJECTED.md) | Unselected work; negative findings to consult before a redesign |
| [Evaluation](docs/EVALUATION.md) / [Stages](docs/STAGES.md) | Which checks apply; the stage contracts and measured failure modes |

[MIT license](LICENSE) · [Code of conduct](CODE_OF_CONDUCT.md)
