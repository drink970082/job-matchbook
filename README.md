# Job Matchbook

**Your job sources, evidence and application history — available to your AI assistant.**

[![CI](https://github.com/drink970082/job-matchbook/actions/workflows/ci.yml/badge.svg)](https://github.com/drink970082/job-matchbook/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

Job Matchbook collects jobs from official company boards, stores their descriptions,
and tracks applications in a self-hosted SQLite database. Its MCP tools let an AI
assistant such as ChatGPT inspect jobs and application history for personal analysis and
a Daily Job Brief. A requirements stage and a triage keep/skip stage are available
as **optional assistance**.

> **Collect and preserve job evidence → query with your AI assistant → review and apply by hand → track.**

AI-led judgment and delivery are the product direction, not a claim that every roadmap
feature is implemented; see the [feature readiness matrix](docs/ROADMAP.md#feature-readiness).

<p align="center">
  <img src="docs/images/dashboard.png" alt="Current tracker dashboard" width="900">
</p>

## What is available

- **Discover:** scheduled watchlists and public discovery feeds, official-board JD
  retrieval, generic HTTP/browser recipes and unresolved-source records.
- **Work through your assistant (MCP):** the web app serves MCP over HTTP on a loopback
  port: bounded read tools for postings, full JD chunks, applications/history, the
  watchlist and settings; with a read-write key, tools
  to log applications, update status/notes, override keep/skip, manage the watchlist and
  set preferences and the triage profile. Works with ChatGPT (via a tunnel), Claude Code,
  Codex, or Claude Desktop (through `npx mcp-remote`).
- **Track:** manual application entry, Mark Applied, status history, CSV import/export,
  KPIs and charts; the web shows the watchlist and activity read-only.
- **Assist optionally:** the requirements stage (local Ollama, or a
  CLI/API backend) and triage, the keep/skip stage (metered OpenRouter, or
  through the provider backend).
- **Write API:** a key-scoped loopback `/api/v1` for scripts, off until a key is set.

A scheduled assistant task must be configured and tested separately for unattended daily
delivery. A read key (`ATS_API_KEY_READ`) gets the MCP read tools only. Cross-day deduplication is best-effort until a
persistent delivery ledger exists.

No auto-apply, no public multi-tenant service and no CAPTCHA workarounds. Private
configuration, résumé files and databases are gitignored. A hosted provider backend
receives JD text and your hard requirements, triage sends JD text and your
candidate profile's background and preferences to OpenRouter (or the provider backend), and connecting an assistant exposes
the data returned by the enabled MCP tools to that chat.

## Quick start

**Tracker only** — no worker or model required:

```bash
make install && make db-push && make dev     # http://localhost:3000
```

**Discovery** — web app and worker in Docker:

```bash
cp .env.example .env     # COMPOSE_PROFILES=worker starts the worker too
mkdir -p db
docker compose up -d --build     # http://127.0.0.1:3000, then finish Settings
```

The worker runs a pass when it starts, then on the interval, on the provider set in the
web. A native worker
(`make setup`, then `python -m ats_worker.run` in `apps/worker`) is the advanced path,
and the only one for the `codex` and `claude-code` providers. To opt into standalone
the subscription-backed requirements stage that way:

```bash
python -m ats_worker.run --provider-backend codex \
  --provider-model gpt-5.6-luna --provider-effort medium --requirements-call-cap 40 --once
```

Run `codex login` on the host first. Leaving out `--requirements-call-cap` means no call cap,
not unlimited subscription entitlement. Read [SETUP](docs/SETUP.md)
before enabling a metered provider; the triage stage runs on every confirmed pass.

**Connect your assistant:** [SETUP Path D](docs/SETUP.md#path-d--ai-assistant-access-mcp)
connects Claude Code, Codex, Claude Desktop or ChatGPT to the web app's MCP endpoint.

## Sources and components

11 platform adapters: Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Workable,
Pinpoint, iCIMS, Phenom, Oracle and Jobvite; plus custom HTTP and browser recipes.
Oracle/Jobvite resolve feed listings rather than per-company watchlist rows.

Next.js 14 / React 18 / Prisma 6 / SQLite web app; Python 3.11 worker (container or
native); MCP over streamable HTTP from the web app; Docker Compose for web, worker and autoheal.
See [current and target architecture](docs/ARCHITECTURE.md) and the detailed
[implementation specification](docs/SPEC.md).

## Documentation

**Using it**

| Document | Purpose |
|---|---|
| [Setup](docs/SETUP.md) | Tracker, discovery, optional requirements and triage stages, connecting an assistant (MCP) and the write API |
| [Daily Brief](docs/DAILY_BRIEF.md) | Prompt template and checklist for a scheduled daily job brief |
| [Security](SECURITY.md) | Accepted-risk scope and reporting |

**Contributing**

| Document | Purpose |
|---|---|
| [Contributing](CONTRIBUTING.md) | Tests, conventions, branching and releases |
| [Development](docs/DEVELOPMENT.md) | Session protocol: task types, verify gate, definition of done |
| [Principles](docs/PRINCIPLES.md) | Design rules for forks |
| [Changelog](CHANGELOG.md) | Release history |

**Project internals**

| Document | Purpose |
|---|---|
| [Spec](docs/SPEC.md) | Shipped capabilities, contracts, data model and operational reference |
| [Architecture](docs/ARCHITECTURE.md) | Ownership boundary and current implementation |
| [Roadmap](docs/ROADMAP.md) | Feature readiness and delivery order |
| [Progress](docs/PROGRESS.md) | Branch claims, next work and current limitations |
| [Backlog](docs/BACKLOG.md) / [Rejected](docs/REJECTED.md) | Unselected work; negative findings to consult before a redesign |
| [Evaluation](docs/EVALUATION.md) / [Stages](docs/STAGES.md) | Which checks apply; the stage contracts and measured failure modes |

[MIT license](LICENSE) · [Code of conduct](CODE_OF_CONDUCT.md)
