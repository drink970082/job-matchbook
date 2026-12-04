# Setup

The default install is Docker: the web app and the worker run as compose services and
share SQLite. A native worker (Path B) is the advanced path, and the only one for the
`codex` and `claude-code` providers. The web app also serves MCP over HTTP on its own
loopback port. Path D connects an assistant end to end;
[SPEC §12](SPEC.md#12-setup-and-deployment) carries the longhand worker/deployment
commands, and [ARCHITECTURE](ARCHITECTURE.md) distinguishes implemented paths from targets.

## Prerequisites by path

| Requirement | Needed for |
|---|---|
| Docker + Compose | The Docker install (web, worker, autoheal) |
| Node 24+ | Web development/tests or running web without Docker |
| Python 3.11+ | Native worker (advanced) |
| Configured public job sources/network access | Discovery |
| A selected provider backend | Optional requirements stage; no model needed for fetch-only |
| Target roles in the candidate profile + OpenRouter key or a provider backend | Triage (keep/skip); without it, postings that passed the requirements stage wait in progress |
| An MCP client that speaks streamable HTTP (Claude Code, Codex, or ChatGPT via a tunnel; Claude Desktop through `npx mcp-remote`, which needs Node) | An AI assistant reading local ATS data |
| `ATS_API_KEY_READ_WRITE` / `ATS_API_KEY_READ` in the root `.env` | MCP and the loopback write API `/api/v1` (both off without a key) |

A local GPU/Ollama and a résumé are not prerequisites for the tracker or fetch-only
discovery. Subscription inference consumes allowance; metered APIs can incur separate
bills.

## Docker install (default)

```bash
cp .env.example .env     # sets COMPOSE_PROFILES=worker; HOST_UID/HOST_GID if you are not 1000
mkdir -p db
docker compose up -d --build
```

No host Node or Python. The `schema` service creates the database schema in `db/` and
exits; on later runs it brings the schema up to date. The web and the worker start only
after it succeeds. It refuses a change that would lose data (a dropped or renamed
column): then neither the web nor the worker starts, and `docker compose logs schema`
names the change. To accept it, back up `db/applications.db` (stop the stack first, or
copy it with SQLite's `.backup`, so the WAL sidecars are included), then run
`docker compose run --rm schema --accept-data-loss` and `docker compose up -d` again.
**Never accept data loss on a database from before #318** (it still has the tables
`job_screenings`, `job_jev_assessments` and `job_triage_overrides`): the push would drop
them and every stored verdict with them. Run the #318 migration first, as the CHANGELOG
upgrade note says; without Node 24 on the host, run it in a container from the
repository root, with the stack down:
`docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/repo" -w /repo node:24 node apps/web/prisma/migrate-one-state-318.mjs /repo/db/applications.db`
(a dry run; add `--apply` to migrate). The schema push after it changes nothing. The
`worker` service runs a pass when it starts (unless one started within the last
interval), then on the interval set under Settings, Sources, on the provider set under
Settings, AI provider. Open `http://127.0.0.1:3000` and finish the setup
checklist. `docker compose logs -f worker` shows each pass.

- **Providers**: `api` (any OpenAI-compatible endpoint, including OpenRouter),
  `openrouter-native` for the triage stage, and `ollama` on the host (the GPU stays
  there). For Ollama, set the base URL to `http://host.docker.internal:11434`. Docker
  Desktop forwards that to the host's loopback; under Docker Engine on Linux it is the
  bridge gateway (`docker0`, usually `172.17.0.1`), so the host's Ollama must listen
  there: `OLLAMA_HOST=172.17.0.1` in its environment, with Ollama started after Docker.
  Ollama has no authentication; `0.0.0.0` serves it to your whole network, so use it only
  behind a firewall that blocks port 11434 from outside the host. `codex` and
  `claude-code` need a CLI login on the host: native deploy only.
- **Triage provider**: set the triage stage to `openrouter-native` (the measured
  provider, with a spend cap). Left on the default provider, triage runs `extract`:
  unvalidated, no spend cap (only the triage limit), and its keep/skip verdicts are final
  (nothing re-evaluates them).
- **Browser sources** need the Playwright image: set `WORKER_TARGET=worker-browser` in
  `.env`, then `docker compose up -d --build worker`.
- **A hand-run pass**: `docker compose run --rm worker --once` (the daemon keeps
  its schedule; the pass lock beside the database refuses a second pass at once).
- **Stopping**: the worker stops on SIGINT (`stop_signal`). Idle, it exits at once; a
  pass the daemon is running can be killed at the end of the stop timeout and the next pass
  records it abandoned, so stop between passes. A hand-run pass that is stopped records
  itself failed.
- **Test connection** is answered by the worker container.

## Path A — tracker only

```bash
make install && make db-push && make dev
```

Enter/import applications manually. Existing data stays yours; never replace the database
with a test fixture. Docker users can run web with `make up` after configuration.

## Path B — native worker (advanced)

Without `COMPOSE_PROFILES=worker` in the root `.env`, `docker compose up` starts the web
and autoheal only; run the worker on the host:

```bash
make setup
make doctor
make up
cd apps/worker
python -m ats_worker.run
```

Set the watchlist (Sources page), the candidate profile and the sources (Settings) in the
web first; there is no config file. `make setup` copies only `apps/worker/.env.example`
to `apps/worker/.env` and does not overwrite an existing one. The root `.env.example` is
the Docker install's template: copying it to the root `.env` (for example for the MCP
keys of Path D) turns the worker profile on, and `docker compose up` then starts a second
worker beside the native one. Delete its `COMPOSE_PROFILES` line on a native install. Doctor reports the broader installation; a missing optional provider backend
is not a requirement to enable it. The daemon runs a pass at launch (unless one started within
the last interval), then on the pass interval set under Settings, Sources; `--once` runs
one pass and exits. `--fetch-only` stops a pass before any model call; it still applies
the profile's title/candidate/age filters and runs the existing expiry/retry behavior. The web's All-jobs inventory lists every fetched posting.

## The AI provider

Every pass but `--fetch-only` needs a default provider; a pass with none fails
`settings_invalid`. Set it in the web under Settings, AI provider: the default provider
serves both stages, either stage may use its own, and the caps live there too (empty is
no cap). A stored setting beats the matching command-line flag. Keys are entered there,
one per provider, and never shown again; changing a provider's base URL clears its key.
**Keys are stored in plain text in the SQLite file**: anyone who can read `db/`, and any
copy or backup of it, can read them. "Test connection" asks the running worker daemon to
make one minimal call per stage (a metered provider charges for it); without a daemon,
run `python -m ats_worker.run --test-connection` in `apps/worker`. The flags below still
work for a hand run.

## Path C — optional requirements stage

```bash
cd apps/worker
python -m ats_worker.run --provider-backend codex \
  --provider-model gpt-5.6-luna --provider-effort medium --requirements-call-cap 40 --once
```

Authenticate the Codex CLI on the host. Results live in `requirements_verdicts`; a cut sets the posting's verdict. Completed
is not synonymous with passed. Numeric limits count provider calls; deterministic checks
need none. Without `--requirements-call-cap` (or a cap stored in the web) there is no cap; the
breaker still applies, and subscription limits are the provider's.

## Path C2 — triage (keep/skip)

Triage runs on every confirmed pass, after the requirements stage. It reads the candidate
profile: fill in your education, experience and at least one
target role (plus open to / not interested) in Settings or with MCP
`set_candidate_profile`. It uses the committed default question packs
(`apps/worker/ats_worker/triage_packs/`); nothing else to set up.

Then pick the keep/skip backend (`--triage-backend` on the command line):

- `openrouter-native` — metered OpenRouter calls, needs `OPENROUTER_API_KEY`,
  `--triage-spend-cap-usd` caps settled spend per pass (unset = no cap). SPEC's measurements are for the
  operator's private packs; the default packs are unmeasured on either backend.
- `extract` (the default when unset) — the provider backend answers the same
  packs (no OpenRouter key; it receives your profile). Unvalidated; `--triage-limit` is the
  only cap (unset = no cap). On a metered `api` provider that is two uncapped calls per
  posting per pass: set `--triage-limit`.

```bash
python -m ats_worker.run ... --triage-backend openrouter-native \
  --triage-limit 300 --triage-spend-cap-usd 0.10 --once                       # native
python -m ats_worker.run ... --triage-backend extract --triage-limit 40 --once  # extract
```

Verdicts live in `triage_verdicts`; the web lists only `kept`, and MCP `list_jobs`
lists any state with each posting's reason. When triage cannot run
(native without the key, no target role, a profile too large for any request, a
provider outage, a cap), the stage logs why and its postings wait in progress, counted in
the pass record. A posting triage gives up on (its request over the size limit, or three
failed attempts on its request) is kept with the reason `triage_given_up`.

State your years of experience in `yoe-context.txt`: the example experience question
skips a posting whose required minimum is above them.

**What works with what you have** (requirements = hard requirements; keep/skip = triage):

| You have | Requirements (`--provider-backend`) | Keep/skip |
|---|---|---|
| nothing | `none` (deterministic gates only, low recall on sponsorship) | none: postings wait in progress |
| a GPU, or any Ollama host | `ollama` (free) | `extract` |
| ChatGPT subscription | `codex` (`codex login`) | `extract` |
| Claude subscription | `claude-code` (`claude` logged in) | `extract` |
| an API key (OpenAI, Gemini, ...) | `api` + `--provider-model` + `PROVIDER_API_KEY` in `.env` (+ `PROVIDER_API_BASE_URL` for non-OpenAI), metered | `extract` |
| a local OpenAI-compatible server (LM Studio, vLLM) | `api` + `--provider-model` + `PROVIDER_API_BASE_URL` in `.env`, no key | `extract` |
| an OpenRouter key | `api` + `--provider-model` + `PROVIDER_API_BASE_URL=https://openrouter.ai/api/v1` and `PROVIDER_API_KEY` in `.env`, metered | `openrouter-native` (same key as `OPENROUTER_API_KEY`) or `extract` |

## Path D — AI-assistant access (MCP)

The web app serves MCP over streamable HTTP at `http://127.0.0.1:3001/mcp`: its own port,
published on the host's loopback only, so a tunnel pointed there reaches no other web
route. A `read_write` key gets the read tools plus the write tools (log applications,
update statuses and notes, override keep/skip, manage the watchlist, set the candidate
profile); a `read` key gets the read tools only. There is no user authentication beyond
the key: connect it only to a client or workspace you trust, and it exposes whatever its
tools return to that chat. MCP has no stdio server; a client that cannot speak HTTP needs
a bridge (Claude Desktop below).

**1. Set the keys.** Set `ATS_API_KEY_READ_WRITE` (and optionally `ATS_API_KEY_READ`) to
long random values in the root `.env` and restart the web app (`docker compose up -d`).
With no key MCP answers `503`. The Docker image sets `MCP_PORT=3001`; a web app run
outside Docker serves MCP only with `MCP_PORT` set. Keep the value your client sends in a
`chmod 600` file:

```bash
mkdir -p ~/.config/ats-mcp && grep '^ATS_API_KEY_READ_WRITE=' /abs/path/to/.env \
  | cut -d= -f2- > ~/.config/ats-mcp/api-key && chmod 600 ~/.config/ats-mcp/api-key
```

Use `ATS_API_KEY_READ` instead for a read-only client. The onboarding checklist's
"Connect an AI client" step ticks after the first write through MCP. The onboard-board
skill's add script reads the same file (or `ATS_API_KEY`) for the web's `/api/v1`;
`ATS_API_URL` overrides its address (default `http://127.0.0.1:3000`).

**2. Connect a client.** The same commands, a Claude Desktop config and starter prompts
are in [`apps/web/templates/mcp/`](../apps/web/templates/mcp/), which the web app's setup
checklist shows with Copy buttons.

Claude Code or Codex CLI on the same machine:

```bash
claude mcp add --scope user --transport http ats http://127.0.0.1:3001/mcp \
  --header "Authorization: Bearer $(cat ~/.config/ats-mcp/api-key)"
export ATS_MCP_KEY="$(cat ~/.config/ats-mcp/api-key)"   # where codex runs, e.g. your shell profile
codex mcp add ats --url http://127.0.0.1:3001/mcp --bearer-token-env-var ATS_MCP_KEY
```

`--scope user` registers the server for every directory. Claude Code stores the header,
key included, in plain text in `~/.claude.json`; Codex reads the key from the
environment at start and stores only the variable's name.

Claude Desktop starts only stdio servers from `claude_desktop_config.json`, so its
template runs the `mcp-remote` bridge, pinned to a release (0.1.49), through `npx` (Node
required, nothing to install by hand) with the key in plain text in its `env`: see
[`claude-desktop.json`](../apps/web/templates/mcp/claude-desktop.json).

ChatGPT, through [OpenAI Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels):
install the tunnel client from the Platform tunnel settings (it needs a tunnel id, a
runtime API key and Tunnels Read + Use access), then initialize a dedicated profile
whose target is the MCP URL, without putting the keys in shell history. The tunnel
sends the `Authorization` header from a file that holds `Bearer <key>`: with the
read-write key ChatGPT gets the write tools, with the read key only the read tools.
As [`chatgpt.txt`](../apps/web/templates/mcp/chatgpt.txt) shows:

```bash
(umask 077; printf 'Bearer %s' "$(cat ~/.config/ats-mcp/api-key)" > ~/.config/ats-mcp/auth-header)
read -r -p 'OpenAI tunnel ID: ' ATS_TUNNEL_ID
read -r -s -p 'Tunnel runtime API key: ' CONTROL_PLANE_API_KEY; printf '\n'
export CONTROL_PLANE_API_KEY
tunnel-client init --sample sample_mcp_remote_no_auth --profile ats-local \
  --tunnel-id "$ATS_TUNNEL_ID" --mcp-server-url http://127.0.0.1:3001/mcp
AUTH="Authorization: file:$HOME/.config/ats-mcp/auth-header"
tunnel-client doctor --profile ats-local --explain \
  --mcp.extra-headers "$AUTH" --mcp.discovery-extra-headers "$AUTH"
tunnel-client run --profile ats-local \
  --mcp.extra-headers "$AUTH" --mcp.discovery-extra-headers "$AUTH"
```

Do not reuse a profile meant for another server. Once the client reports healthy and
ready, in ChatGPT Plugins choose **Add custom MCP server -> Connection: Tunnel**, select
the tunnel, configure authentication, accept the risk warning, then create and install
the plugin. If your tunnel client release differs, start from its `help quickstart`. Keep
the runtime key out of logs and the repo; for unattended use, run the tunnel client
under a service manager.

**3. Verify.** Ask the assistant to call `get_ats_overview`, then `get_job` on a posting
and read its description to the last chunk with `get_job_description`. A connection
counts as working only after you see a completed tool call. `list_jobs` lists the
remaining set; `list_jobs` with `state` `cut` lists every cut with its reason.

## Where settings live

| Setting | Location | Lifecycle |
|---|---|---|
| Candidate profile (title filters, max age, hard requirements, background, preferences) | DB | Settings, or MCP `set_candidate_profile` |
| Pass interval, Simplify feed, browser sources | DB | Settings, Sources; applies from the next pass (the interval from the next hour), no restart. Browser sources need Playwright on the worker: the `worker-browser` image, or natively `pip install -r requirements-browser.txt && playwright install chromium` |
| Watchlist | DB | The web Sources page (paste a careers URL, remove), MCP (`add_source`/`remove_source`), or the onboard-board skill for custom/browser recipes |
| Provider selection/secrets | Private `.env` and CLI flags | Choose an explicit mode; metered providers are opt-in |
| Private résumé/profile | `apps/worker/resume/` | Not read by the worker; private material for your AI client |
| Downstream analysis rubric (optional) | ChatGPT/Claude task, project or accessible user-controlled document | Keep current and available to each run; memory is not a versioned config |
| Application history and job evidence | Shared SQLite directory | Back up with SQLite-aware tools; preserve WAL sidecars |

All private config, résumé and database paths are gitignored.
