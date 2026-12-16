# Security Policy

## Scope

Job Matchbook is a **single-user, self-hosted** application — there is no supported
multi-user or public-facing deployment. The web app is designed to run on
`127.0.0.1` only (see `docker-compose.yml`'s port bind and
[`docs/SPEC.md`](./docs/SPEC.md) §6/§11): the UI has deliberately **no
authentication layer**, because the threat model assumes the only thing that
can reach the app is the operator's own loopback interface. The exceptions are
the one write route, `POST /api/v1/watchlist`, and the MCP listener on `127.0.0.1:3001` (`/mcp`), which
require a bearer key from `ATS_API_KEY_READ_WRITE` / `ATS_API_KEY_READ` and answer `503`
when neither is set; the key scopes callers, it does not make the app safe to expose.
`WEB_BIND` never applies to port 3001. On MCP a read key's guarantee is the tool set its
session gets (read tools only), enforced in code on a read-write database connection,
not a read-only connection; a read-write key's session adds the write tools, which call
the same Server Actions the web does. If you expose this
app beyond loopback (a public host, `0.0.0.0`, a reverse proxy without its own
auth, etc.) you are outside the supported threat model and take on that risk
yourself.

The worker (`apps/worker`) runs as the compose `worker` service or natively on the
host, and talks to external services (job boards and the feed, and the provider each
stage calls: Ollama, a CLI or API provider, OpenRouter for triage) using
operator-supplied credentials stored in the local database or in a gitignored `.env`.
It is not a network-facing service.

A job description is untrusted text, so each provider backend is set up to give the model
no tool that reads files, runs commands or fetches. The `ollama` and `api` backends send a plain chat
request that declares no tool. The `codex` backend passes `--disable shell_tool`,
`web_search="disabled"` and `--sandbox read-only`, and `--ephemeral` so the posting is
not written to disk. The `claude-code` backend passes `--tools ""`,
`--strict-mcp-config` and `--disallowedTools "mcp__*"`, which leave only the
`StructuredOutput` tool Claude Code adds for `--json-schema`, and
`--no-session-persistence` so no session transcript is saved under `~/.claude`. These
flags are read from `claude --help` and the CLI reference. Three live calls with them
(2026-12-03, CLI 2.1.332) returned the schema output; none tried to read a file, so the
file-read boundary rests on the CLI's documentation.
A test pins each CLI command line ([`docs/SPEC.md`](./docs/SPEC.md) §7.1).

A local MCP client keeps the key it sends: Claude Code and Claude Desktop store it in
plain text in their own config files (`~/.claude.json`, `claude_desktop_config.json`);
Codex and the tunnel read it from the environment or a `chmod 600` file at start.

When an operator connects the MCP listener through OpenAI Secure MCP Tunnel (pointed
at port 3001 only, so no other web route is behind it), approved ChatGPT users can read
the ATS records and send returned job text, application notes, and other selected data
to the connected model; with the read-write key they also get the write tools. Tunnel
access and ChatGPT workspace policy define that additional trust boundary. MCP returns
a watchlist recipe only as `has_recipe`, redacts conventional secret URL query values,
and marks scraped text and notes as untrusted data, but the connected model still
receives business data requested through read tools. Only connect a workspace the
operator trusts.

## Reporting a Vulnerability

Please use GitHub's **["Report a vulnerability"](https://github.com/drink970082/job-matchbook/security/advisories/new)**
private advisory flow on this repository — this keeps the report out of the
public issue tracker until a fix is available.

If that's not workable, [open an issue](https://github.com/drink970082/job-matchbook/issues/new)
describing the concern without exploit details in the public body; a
maintainer will follow up to move it to a private channel.

There is no bug-bounty program. Given the single-user/loopback scope above,
please size severity accordingly — most theoretical web-app vulnerability
classes (CSRF, XSS against an authenticated session, SSRF from the server
side) matter here only insofar as they'd be reachable by something already on
the operator's own machine or LAN, which is a materially smaller blast radius
than a public multi-tenant service.

## Known Accepted Risks

Some risks are knowingly carried rather than fixed, because the fix cost (a
major-version upgrade, or an architectural change) outweighs the risk in this
app's single-user, loopback-only deployment model. Each is stated with what is closed,
what remains, and why it is acceptable in
[**`docs/SPEC.md` §11**](./docs/SPEC.md#11-non-functional-requirements),
"Accepted security residuals":

- `next@14` dependency advisories (three `next` GHSAs and the `postcss` it bundles),
  which need the `next@16` major to clear.
- The `/api/v1/watchlist` and MCP keys are static bearer secrets with no rotation or expiry; a read
  key's limit is its session's tool set, enforced in code on a read-write connection, and
  the Server Actions beside them are unauthenticated, so `actor` is an attribution aid.
- Provider keys entered in the web are stored in plain text in the SQLite file: anyone who
  can read `db/`, or a copy or backup of it, can read them.
- The `autoheal` sidecar holds the Docker socket (root-equivalent host control).
- The SSRF guard is a string check with no DNS resolution: one discarded redirect GET on
  the `browser` path, DNS rebinding, and a hostname that resolves internal stay reachable.
- A hostile job description can skew a requirements or triage verdict; what else it can reach
  depends on the provider, as above.
- MCP deliberately sends the ATS data its tools return to the connected model, with no
  per-record or per-user authorization beyond the key.

Anything with a route to closure is tracked in
[`docs/BACKLOG.md`](./docs/BACKLOG.md#relevant-to-the-sourcetool-product).

## Supported Versions

This project does not maintain long-term-support branches — only the latest
commit on `main` is supported. There is no versioned security-patch backport
policy.
