<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
  <img src="docs/images/logo.svg" alt="" width="64" height="64">
</picture>

# Job Matchbook

[![CI](https://github.com/drink970082/job-matchbook/actions/workflows/ci.yml/badge.svg)](https://github.com/drink970082/job-matchbook/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

**Your own job feed, always on. Follow the companies you choose, let AI remove what clearly doesn't
fit, and tell your AI what you want to apply to.**

Self-hosted. It collects new postings from the companies you follow and filters them in the background.
You, or your personal agent, then work from one shared list: what's open, what's ruled out, what's
applied. Built first for new grads who need visa sponsorship to work in the US.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/jobs-cut-dark.png">
  <img src="docs/images/jobs-cut.png" alt="Cut postings, each with its reason (invented demo data)" width="900">
</picture>

- **Collects in the background** from the company boards you choose, and optionally from Simplify's
  new-grad list, so your agent does not search from zero every time.
- **Removes what you can't get:** no visa sponsorship, a clearance, a degree, a country, pay below
  your minimum; then roles you did not ask for. Each cut keeps its reason, and you can undo it. A
  posting that says nothing about sponsorship stays: silence is not a no.
- **Remembers applications**, whether you or your agent sent them. A posting you applied to leaves
  the open list. A new chat, or another AI client, starts from the same record.
- **Keeps your answers to application forms** (visa status, start date, where you worked before), so
  your agent looks them up instead of asking for each form.

Want them ranked? Ask your AI: it reads the full descriptions and knows what you told it. Job Matchbook
itself does not score postings, submit applications or write resumes.

## Is it for you?

**Yes, if** you
- need sponsorship, apply to many jobs, and already use an AI client in your search;
- are fine with Docker and a terminal;
- have a model for reading postings: an API key (OpenRouter is the measured one, about USD 0.12 per
  1000 postings) or local Ollama. A Codex or Claude Code subscription works too, with a harder install.

**No, if** you want
- a search over LinkedIn or Indeed;
- a tool that fills in and submits applications by itself;
- a hosted service, a phone app, or accounts for several people.

The requirement rules are written for jobs in the United States.

## Try it first: invented data, no key

You need git, `make`, and Docker with Compose.

```bash
git clone https://github.com/drink970082/job-matchbook.git
cd job-matchbook
make demo
```

Open http://127.0.0.1:3200. The companies and postings are invented and nothing is fetched. The first
start took under 4 minutes on a 12-core test machine with nothing cached. `make demo-down` deletes the demo.

## Install

```bash
make up
```

It writes `.env`, creates `db/`, builds and starts everything, and waits until the web is healthy.
Then open http://127.0.0.1:3000 and follow Setup: your profile, the companies, a model provider,
the first fetch, start judging. Nothing is sent to a model before you press Start judging.

- Port taken? Set `WEB_PUBLISH_PORT` or `MCP_PUBLISH_PORT` in `.env`, then `make up`.
- No `make`? Three commands instead: [SETUP](docs/SETUP.md#docker-install-default).
- Stop: `make down`. Your data stays in `db/`; back that folder up.

## Connect your AI client (MCP)

In Settings, AI client, choose the client you use: one button gives you its command, key included. For Claude Code:

```bash
claude mcp add --scope user --transport http ats http://127.0.0.1:3001/mcp \
  --header "Authorization: Bearer <key>"
```

For the demo, use port 3201 and the key `matchbook-demo`. Then ask, for example:

- "What's new that I can apply to? Rank it against my resume."
- "Why was the Tidepool security job cut? Quote the line."
- "I applied to the first two. Record them."

A read key only lists and reads. A read-write key also records applications, changes your profile and
boards, and undoes cuts.

| Client | How it connects |
|---|---|
| Claude Code, Codex, Antigravity CLI | One command, on the same machine |
| Claude Desktop | A small bridge (`mcp-remote`) |
| claude.ai, ChatGPT, the Gemini app | Your own public HTTPS address that forwards to the MCP port, and a one-time code |

Steps for each: [SETUP](docs/SETUP.md#path-d--ai-assistant-access-mcp). Still done in the web: connecting
the client, choosing the model provider, and confirming your profile once.

## What leaves your machine

- Requests to the job boards you add, and to the optional Simplify feed.
- Each posting's text and the profile facts the check needs, to the provider you choose. With Ollama
  they stay on your machine.
- While Settings or the provider step of Setup is open with OpenRouter chosen: requests for its public
  model list and prices, with no key and nothing about you.
- Whatever MCP returns, to the AI client you connect. Your application answers go only to one you gave
  read and write access, never to the provider.

There is no telemetry. **The web has no login**: it listens on 127.0.0.1, so do not expose it.

## Reading job boards responsibly

Job Matchbook reads job postings that companies publish for anyone to see, on their own careers pages
and job board APIs, plus Simplify's public new-grad list if you turn it on. It does not read LinkedIn,
Indeed or any site that needs a login.

By default it uses each board's public API or plain HTTP. If you turn on browser sources (off by
default; they need the browser image or the browser extra), it opens a page in headless Chromium with
`playwright-stealth`, so the page treats it like an ordinary browser. That is enough to get past a
passive check that only waits for JavaScript to run. It will not go further:

- It does not solve CAPTCHAs, log in, rotate IP addresses or use proxies.
- A run reads each board once, on the schedule you set, for your own search.
- On the boards that page through many requests (Workday, Phenom), it spaces requests to each host.
  When a site answers "too many requests", it waits as long as the site asks, or stops for that run.
- When a challenge stops plain HTTP, it does not keep asking: it leaves the site alone for the rest of
  the run.

You choose which sites it reads, and you are responsible for that use. Some sites' terms forbid
automated access; read them for the boards you add, and leave out any that refuse it. If a company
asks you to stop, stop. This is not legal advice, and the law differs from place to place. The software
is provided as is, under the [MIT license](LICENSE).

## Known limitations

- You add each company yourself, or ask your AI to. Boards: Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Workable,
  Pinpoint, iCIMS, Phenom, Oracle; others need a recipe. A company can change its page and break one.
- Some job boards' terms restrict automated reading: see
  [Reading job boards responsibly](#reading-job-boards-responsibly).
- A model reads the postings and can be wrong. Accuracy was measured on one person's profile only.
- Codex and Claude Code subscriptions work only with the worker installed outside Docker.
- Tested on Linux x86-64 (WSL2). macOS and ARM are untested.
- No release has published images yet, so the first install builds from source. One install per machine.
- The `autoheal` container mounts the Docker socket, to restart a web container that has hung.
- One person maintains this in spare time. Much of the code was written with AI coding tools.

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

[MIT license](LICENSE) - [Code of conduct](CODE_OF_CONDUCT.md)
