# Setup

The default install is Docker: the web app and the worker run as compose services and
share SQLite. A native worker (Path B) is the advanced path, and the only one for the
`codex` and `claude-code` providers. The web app also serves MCP over HTTP on its own
loopback port. Path D connects an assistant end to end; [SPEC §6](SPEC.md#6-architecture)
describes the deployment topology.

## Prerequisites by path

| Requirement | Needed for |
|---|---|
| Docker + Compose | The Docker install (web, worker, autoheal) |
| Node 24+ | Web development/tests or running web without Docker |
| Python 3.11+ | Native worker (advanced) |
| Configured public job sources/network access | Discovery |
| One AI provider (Settings, AI provider): an OpenRouter key, a subscription CLI, an API key or Ollama | Confirming the profile, and every pass after it. Fetching needs none |
| Target roles in the candidate profile | Triage (keep or cut); without it, postings that passed the requirements stage wait in progress |
| An MCP client that speaks streamable HTTP (Claude Code, Codex, or ChatGPT via a tunnel; Claude Desktop through `npx mcp-remote`, which needs Node; claude.ai through a public URL) | An AI assistant reading local ATS data |
| A tunnel with a stable hostname on port 443 (Tailscale Funnel, for example) | claude.ai and other clients that call from their vendor's cloud |
| A client key, made in Settings, "Connect an AI client" | MCP, and the loopback `POST /api/v1/watchlist` for the onboard-board script, which needs a read-and-write key (both off without a key) |

A local GPU/Ollama and a résumé are not prerequisites. Subscription inference consumes allowance; metered APIs can incur separate
bills.

## Demo with invented data

`make demo` builds the web and starts it over invented postings and applications
(`apps/web/prisma/demo-data.json`), at `http://127.0.0.1:3200`, with MCP at
`http://127.0.0.1:3201/mcp`, key `matchbook-demo`. It needs Docker with Compose and no key, job
board or model. There is no worker, so "Run a pass now" waits and nothing new arrives; the
verdicts and pass records are part of the data. It shares nothing with an install and can run
beside one. The dates are written at the first start and grow old. `make demo-down` deletes the
demo with its data; `DEMO_WEB_PORT` and `DEMO_MCP_PORT` move the ports.

Without `make`: `docker compose -f docker-compose.demo.yml up --build -d --wait web`, and
`docker compose -f docker-compose.demo.yml down --volumes`.

## Docker install (default)

From a clone, compose builds the images. You need git and Docker with Compose; no host
Node or Python.

```bash
git clone https://github.com/drink970082/job-matchbook.git
cd job-matchbook
make up     # the first build takes several minutes
```

On a new checkout `make up` writes `.env` from `.env.example` (the worker on, your user id) and
creates `db/`; then it starts the stack and waits until the web is healthy. It never changes an
existing `.env`, and writes none when `db/applications.db` exists. Without `make`:

```bash
cp .env.example .env     # sets COMPOSE_PROFILES=worker; set HOST_UID/HOST_GID if `id -u` is not 1000
mkdir -p db              # before the first start: Docker would create it owned by root
docker compose up -d --build
```

**From a release** (no checkout, no build): this applies from the first release that publishes
images on GHCR, whose assets list `docker-compose.yml` and `env.example`; until one exists,
install from a clone as above. You need Docker with Compose only.

```bash
mkdir job-matchbook && cd job-matchbook
curl -fsSLO https://github.com/drink970082/job-matchbook/releases/latest/download/docker-compose.yml
curl -fsSL -o .env https://github.com/drink970082/job-matchbook/releases/latest/download/env.example
mkdir -p db              # set HOST_UID/HOST_GID in .env if `id -u` is not 1000
docker compose up -d     # pulls the images of that release
```

That `docker-compose.yml` is generated from the repository's: it pulls
`ghcr.io/drink970082/job-matchbook-web`, `-worker` and `-worker-browser` at the release's
version (`ATS_VERSION` in `.env` picks another) and builds nothing. The images are built for
linux/amd64 and linux/arm64 (Apple silicon, Raspberry Pi); only amd64 is tested.

Either way the containers run as `HOST_UID`/`HOST_GID` (1000 when unset), which must own
`db/`. If not, the `schema` service fails and its log (`docker compose logs schema`) says
why. `./db is owned by root`: Docker created it because it was missing at the first `up`;
run `sudo chown -R "$(id -u):$(id -g)" db` (never set `HOST_UID=0`). `./db is not writable
by UID ...`: set the two in `.env` to the owner that `ls -ln db` shows. Then `docker compose
up -d` again.

The `schema` service creates the database in `db/` and exits; the web and the worker
start after it, and only if it succeeded. The containers are named `ats-web`, `ats-worker` and
`ats-autoheal`, and the web publishes `127.0.0.1:3000` and `127.0.0.1:3001`. When a port is taken,
set `WEB_PUBLISH_PORT` or `MCP_PUBLISH_PORT` in `.env`; Settings then shows the MCP address with that
port. The container names are fixed, so one host runs one install.
The worker runs a pass at launch; on a new install it has no board to fetch yet
(`docker compose logs worker`).

Open `http://127.0.0.1:3000` and work through the setup checklist:

1. **Candidate profile** (Settings): the title filters, the maximum posting age, at least
   one requirement, and at least one target role for triage. Put all other work you would
   accept in "Open to": triage can cut work that is in neither list.
2. **A board** (Sources): paste a careers URL, such as `https://boards.greenhouse.io/acme`.
   The worker reads the board's list once, which takes seconds, and the board is added if it lists
   postings. If not, or if no worker daemon answers within 40 seconds, the page says why;
   "Add anyway" adds it all the same.
3. **The first fetch**: comes at the next hourly tick once a board is set (or press "Run a
   pass now" in the checklist). It fetches and applies your filters; no model reads a posting
   before you confirm, so it needs no provider.
4. **AI provider** (Settings): see the providers below; a provider that needs a key asks
   for it under Keys. You cannot confirm without one.
5. **Confirm**: the checklist shows what your profile let through. Confirm it, and the
   daemon evaluates the waiting postings at the next hourly tick, or at once with "Run a pass
   now" (Activity).

After that the daemon runs a pass every interval (Settings, Sources), counted from the hour
the last pass started in, on the provider set under Settings, AI provider.
`docker compose logs -f worker` shows each pass and, at start, when the next one is
expected, in `TZ` from `.env` (UTC when unset). Set your zone: a daily pass then keeps its
hour when the clocks change.

- **Providers**: `openrouter-native` (JEV through OpenRouter), `api` (any OpenAI-compatible
  endpoint, including OpenRouter), and `ollama` on the host (the GPU stays
  there). For Ollama, set the base URL to `http://host.docker.internal:11434`. Docker
  Desktop forwards that to the host's loopback; under Docker Engine on Linux it is the
  bridge gateway (`docker0`, usually `172.17.0.1`), so the host's Ollama must listen
  there: `OLLAMA_HOST=172.17.0.1` in its environment, with Ollama started after Docker.
  Ollama has no authentication; `0.0.0.0` serves it to your whole network, so use it only
  behind a firewall that blocks port 11434 from outside the host. `codex` and
  `claude-code` need a CLI login on the host: native deploy only, so Settings does not
  offer them while the worker runs in its container.
- **Browser sources** need the Playwright image: set `WORKER_TARGET=worker-browser` in
  `.env`, then `docker compose up -d --build worker` (from a release, this pulls
  `job-matchbook-worker-browser`, a much larger image). It includes `playwright-stealth`.
- **Other machines**: the web has no login, so it listens on `127.0.0.1` only. To open it from
  your own other machines, set `WEB_BIND` in `.env` to this host's address on a private mesh
  (Tailscale, WireGuard) whose machines are all yours, then `docker compose up -d`. **Never
  `0.0.0.0`** or a LAN address: anyone who reaches the port can use the whole app.
  Under Docker Desktop the address is the one of the Windows or macOS host, not of WSL.
  The MCP port 3001 stays on `127.0.0.1` whatever it is set to.
- **A hand-run pass**: `docker compose run --rm worker --once` (the daemon keeps
  its schedule; the pass lock beside the database refuses a second pass at once).
- **Stopping**: the worker stops on SIGINT (`stop_signal`). Idle, it exits at once; a
  pass the daemon is running can be killed at the end of the stop timeout and the next pass
  records it abandoned, so stop between passes. A hand-run pass that is stopped records
  itself failed.
- **Test connection** is answered by the worker container.
- **Upgrading**: before anything else, read the upgrade notes of the new version in the
  [CHANGELOG](../CHANGELOG.md); a list of steps there replaces the two commands that
  follow. Without one: from a clone, `git pull`, then `docker compose up -d --build`; from a
  release, download the new release's `docker-compose.yml` over the old one (the first `curl`
  above; it pins the new version), then `docker compose up -d`, which pulls its images. The
  `schema` service brings the schema up to date before web and the worker are recreated, and
  refuses a change that would lose data: then `docker compose up` stops with an error naming
  `schema`, and `docker compose logs schema` names the change. Containers started before the
  upgrade are not replaced: the web and the worker go on running the old version on the old
  schema, and come back after a restart of Docker or the host (`restart: unless-stopped`).
  To keep them down until the upgrade is done, `docker compose stop web worker`. **A refusal almost always means that a step of the upgrade
  notes is not done**: to the push, a renamed table or column is one to drop, with
  everything in it, and an empty new one.
  - **A database from before v2.0.0** (it still has the tables `job_screenings`,
    `job_jev_assessments` and `job_triage_overrides`): never accept data loss there,
    the push would drop every stored verdict. Bring it to v2.0.0 first, as the
    [v2.0.0 release
    notes](https://github.com/drink970082/job-matchbook/releases/tag/v2.0.0) say: the
    migration scripts are in the `v2.0.0` tag, not in this version. Then do the list
    above.
  - **A database that still has a table `watched_companies` or `worker_runs`** (one of
    v2.0.0, or of a version between it and this one) goes through the CHANGELOG list
    "Upgrading past the never-evaluated postings" first. Never accept data loss there:
    the push would empty the watchlist and the pass records.
  - Pass the flag `--accept-data-loss` only when the upgrade notes of the version say so,
    or when they name every table and column of the warning as deleted for good. Back
    up `db/` first, with the stack stopped, so the WAL sidecars are included; then
    `docker compose run --rm schema --accept-data-loss` and `docker compose up -d`.

## Path A — tracker only

Needs Node 24. From the repository root (nothing sets `DATABASE_URL` for `apps/web`
until you do):

```bash
mkdir -p db
echo "DATABASE_URL=file:$PWD/db/applications.db" > apps/web/.env
make install && make db-push && make dev
```

Enter/import applications manually. Existing data stays yours; never replace the database
with a test fixture. Docker users can run web with `make up` after configuration.

## Path B — native worker (advanced)

Without `COMPOSE_PROFILES=worker` in the root `.env`, `docker compose up` starts the schema
push, the web and autoheal only; run the worker on the host. `make up` builds the web from
the checkout, so it matches the worker you run from it:

```bash
python3 -m venv .venv && . .venv/bin/activate   # a distribution's python3 refuses a system-wide pip install (PEP 668)
mkdir -p db
echo "DATABASE_URL=file:$PWD/db/applications.db" > apps/web/.env
make setup
echo "DB_PATH=$PWD/db/applications.db" >> apps/worker/.env
make doctor
make up
cd apps/worker
python3 -m ats_worker.run
```

The two `echo` lines point the web and the worker at the database the Docker web uses;
without `DB_PATH` (or `--db`), or with a path that has no file yet, the worker does not start,
and says so. `make setup` creates the database.

Set the watchlist (Sources page), the candidate profile and the sources (Settings) in the
web first; there is no config file. `make setup` copies only `apps/worker/.env.example`
to `apps/worker/.env` and does not overwrite an existing one. The root `.env.example` is
the Docker install's template: copying it to the root `.env` (for example for the MCP
keys of Path D) turns the worker profile on, and `docker compose up` then starts a second
worker beside the native one. Delete its `COMPOSE_PROFILES` line on a native install.
`make doctor` fails only on a missing core prerequisite (the worker deps, the database);
a provider row reporting `no` is information. The daemon runs a pass at launch (unless one started within
the last interval), then one every interval set under Settings, Sources; `--once` runs
one pass and exits.

For the `ollama` provider, run `ollama pull qwen3.5:4b && ollama serve` on the host
first; no other backend needs Ollama. For anything unattended, install the systemd user
unit (`deploy/ats-worker.service.example`) instead of a shell: a shell-run daemon dies
with the terminal, is not restarted, and does not appear in `make doctor`'s daemon row.
The daemon needs `apscheduler` from `requirements.txt` (`--once` never imports it);
`make doctor` flags a missing one on its `daemon dep` row.
The daemon checks on the hour, every hour, whether a pass is due, and says at startup when
the next one is expected:

```
[schedule] no pass at launch: the last one started at 2026-12-16T13:00:02.000Z, within the 4h interval
[schedule] next pass expected at 2026-12-16 12:00 EST (every 4h; checked every hour on the hour)
```

There is no setting for the time of day: the interval counts from the hour the last pass
started in, a hand-run one included, but not a pass started with "Run a pass now" in the web.
To move a daily pass, run `--once` at the hour you want.
After the computer sleeps or the worker is down past that time, one pass runs when it is
back, and the next ones count from there. The zone is the host's; `TZ=America/New_York` in
the environment overrides it.

## The AI provider

Until you confirm the profile a pass only fetches and needs no provider. The confirmation
needs one, and so does every pass after it, else the pass fails `settings_invalid`. You set one
provider, once, in the web under Settings, AI provider; its caps are there too, under "Advanced"
(empty is no cap). The worker reads them from the database only: no flag and no `.env` value sets
one, and it refuses to start on a flag it does not know. Keys are entered there too, and never
shown again; changing the provider's base URL clears its key.
**Keys are stored in plain text in the SQLite file**: anyone who can read `db/`, and any
copy or backup of it, can read them. "Test connection" asks the running worker daemon to
make one minimal call (a metered provider charges for it); without a daemon,
run `docker compose run --rm worker --test-connection`, or on a native install
`python3 -m ats_worker.run --test-connection` in `apps/worker`.

The requirements stage is rules alone and costs nothing: location, titles, and the sentences code
can read for sure. Every posting it leaves gets one call to your provider, which reads the rest:
degree and years, and sponsorship, citizenship, clearance and salary where the posting names them,
each only when you set it, and how the work fits your preferences. The provider receives the posting, your
preferences, education and experience. Which requirements you set shows in which questions are asked;
their values are compared on your machine and not sent, except your highest degree.
One main duty in "Not interested" can be enough for a cut, even if the rest of the
posting matches. Work in neither "Target roles" nor "Open to" can be cut too, so list every kind
of work you would accept. Without a target role triage does not run, and the postings wait in
progress. A verdict is final: a later change of provider re-evaluates nothing.

Triage cuts on required years only when you set "Most years of experience a posting may
require" in the profile. Blank means no experience cut; 0 cuts every posting that requires any years. The years in your experience entries are
background and set nothing.

**What works with what you have** (keys go under Settings, AI provider, Keys):

| You have | Provider | Measured |
|---|---|---|
| an OpenRouter key | OpenRouter with JEV; metered, capped by the spend cap; about USD 0.12 per 1000 postings | yes, the recommended one |
| an OpenRouter key, and another model in mind | OpenRouter with any model; metered, capped only by the triage limit | `gpt-5.6-luna` and `gpt-6-luna` only |
| ChatGPT subscription | `codex`, any model and effort of the plan (`codex login`; native worker only) | `gpt-5.6-luna` (the default) and `gpt-6-luna` |
| Claude subscription | `claude-code`, any model and effort of the plan (`claude` logged in; native worker only) | no |
| an API key (OpenAI, Gemini, ...) | `api` with a model, the base URL when it is not OpenAI, and the `api` key; metered, capped only by the triage limit | `gpt-5.6-luna` and `gpt-6-luna` only |
| a local OpenAI-compatible server (LM Studio, vLLM) | `api` with a model and its base URL, no key | no |
| a GPU, or any Ollama host | `ollama` (free) | its default model cuts postings it should keep: not recommended |

The figures are in [STAGES](STAGES.md) section 5.9.

## Path D — AI-assistant access (MCP)

The web app serves MCP over streamable HTTP at `http://127.0.0.1:3001/mcp`: its own port,
published on the host's loopback only, so a tunnel pointed there reaches no other web
route. A `read_write` key gets the read tools plus the write tools (log applications,
update statuses and notes, override a verdict, manage the watchlist, set the candidate
profile and the source settings); a `read` key gets the read tools only. There is no user authentication beyond
the key: connect it only to a client or workspace you trust, and it exposes whatever its
tools return to that chat. MCP has no stdio server; a client that cannot speak HTTP needs
a bridge (Claude Desktop below).

**1. Create a key.** In the web app, Settings, "Connect an AI client": give the key a name,
choose "Read and write" or "Read only", and press "Create key". The key is shown once, already
inside the text of each client below; a lost key is replaced by a new one. The list under it shows
each key's last use and revokes one: it fails from its next request. The step "Connect an AI
client" in the setup checklist ticks once a client has connected.

A key is created only from a page opened at `localhost` or a loopback address. If you open the web by
another address of your own, such as a private mesh name (`WEB_BIND`), name it in `WEB_HOSTS` in the
root `.env` and run `docker compose up -d`.

The Docker image sets `MCP_PORT=3001`; a web app run outside Docker serves MCP only with
`MCP_PORT` set. With no key at all MCP answers `503`. Keys can also be lines of the root `.env`,
`ATS_API_KEY_READ_WRITE` and `ATS_API_KEY_READ` (long random values, then
`docker compose up -d`): they work beside the ones made in Settings, which cannot revoke them.

The onboard-board skill's add script reads a read-and-write key from `ATS_API_KEY` or from a
file, for the web's `/api/v1/watchlist` (`ATS_API_URL` overrides its address, default
`http://127.0.0.1:3000`):

```bash
(umask 077; mkdir -p ~/.config/ats-mcp; cat > ~/.config/ats-mcp/api-key)   # paste the key, Enter, Ctrl-D
```

**2. Connect a client.** The same section has the commands
below, a Claude Desktop config, and texts to give your client (set me up, fill in my
profile from my resumes, log an application, update statuses from my email, catch up from older email), each with a Copy button. They are the files in
[`apps/web/templates/mcp/`](../apps/web/templates/mcp/).

Claude Code, Codex CLI or Gemini CLI on the same machine, with your key for `<key>`:

```bash
claude mcp add --scope user --transport http ats http://127.0.0.1:3001/mcp \
  --header "Authorization: Bearer <key>"
export ATS_MCP_KEY="<key>"   # where codex runs, e.g. your shell profile
codex mcp add ats --url http://127.0.0.1:3001/mcp --bearer-token-env-var ATS_MCP_KEY
gemini mcp add --scope user --transport http \
  --header "Authorization: Bearer <key>" ats http://127.0.0.1:3001/mcp
```

Your shell history can keep a command with the key in it.
`--scope user` registers the server for every directory. Claude Code stores the header,
key included, in plain text in `~/.claude.json`; Codex reads the key from the
environment at start and stores only the variable's name. [Gemini CLI](https://geminicli.com/docs/tools/mcp-server/)
stores the header, key included, in plain text in `~/.gemini/settings.json`, and
with its folder trust on it uses MCP servers [only in a trusted folder](https://geminicli.com/docs/cli/trusted-folders/). Since June 18, 2026
Google serves it only to
[paid API keys and Gemini Code Assist Standard and Enterprise licenses](https://developers.googleblog.com/en/an-important-update-transitioning-gemini-cli-to-antigravity-cli/).

Claude Desktop starts only stdio servers from `claude_desktop_config.json`, so its
template runs the `mcp-remote` bridge, pinned to a release (0.1.49), through `npx` (Node
required, nothing to install by hand) with the key in plain text in its `env`: see
[`claude-desktop.json`](../apps/web/templates/mcp/claude-desktop.json).

claude.ai connects from Anthropic's cloud, so it needs a public HTTPS address on port 443 that
forwards to `127.0.0.1:3001`; you set that up yourself, with a tunnel or a reverse proxy. Forward only
that port, never the web's 3000, which has no login. Anyone who reaches the address needs only the key,
so use a read-only key unless you want the write tools, and revoke it in Settings if it leaks. Then, in
claude.ai's [connector settings](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp),
add a custom connector with `https://<your address>/mcp`, sign-in method "API key", sent as
"Authorization: Bearer", and paste the key.

ChatGPT, through [OpenAI Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels):
install the tunnel client from the Platform tunnel settings (it needs a tunnel id, a
runtime API key and Tunnels Read + Use access), then initialize a dedicated profile
whose target is the MCP URL, without putting the runtime key in shell history. The tunnel
sends the `Authorization` header from a file that holds `Bearer <key>`: with the
read-write key ChatGPT gets the write tools, with the read key only the read tools.
As [`chatgpt.txt`](../apps/web/templates/mcp/chatgpt.txt) shows:

```bash
(umask 077; mkdir -p ~/.config/ats-mcp; printf 'Bearer %s' '<key>' > ~/.config/ats-mcp/auth-header)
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

**Hosted clients: a public URL.** claude.ai (web, Desktop and mobile) calls from its
vendor's cloud, not from your machine, so it needs the MCP port on a public https URL. A
tunnel you run provides one. It must keep its hostname (a client stores the URL) and use
port 443: claude.ai does not reach another port. The examples use Tailscale Funnel (free,
a stable `<device>.<tailnet>.ts.net` name, TLS ends on your machine); a Cloudflare named
tunnel on your own domain, ngrok's free static domain or your own reverse proxy work the
same way, and a tunnel whose hostname changes on each run (a Cloudflare quick tunnel) does
not. **Who sees the traffic:** the AI vendor sees what its client reads, and a tunnel vendor
that ends TLS on its own servers (Cloudflare, ngrok) sees every request, key included;
Funnel relays the encrypted connection.

1. **A hostname of its own (the normal case).** Send the whole origin to the MCP port:

   ```bash
   tailscale funnel --bg http://127.0.0.1:3001
   ```

   The public URL is then `https://box.example.ts.net` (yours is in `tailscale funnel
   status`), and the server URL to give a client is `https://box.example.ts.net/mcp`. Only
   the MCP port is exposed: every other path answers `404`, and the web stays on loopback.
2. **A path on a hostname another app owns.** If the root of the hostname already serves
   another app on 443, give Job Matchbook a path, such as `/ats`, and route three prefixes
   to the MCP port, each with the prefix kept:

   ```bash
   tailscale funnel --bg --set-path /ats http://127.0.0.1:3001/ats
   tailscale funnel --bg --set-path /.well-known/oauth-protected-resource/ats \
     http://127.0.0.1:3001/.well-known/oauth-protected-resource/ats
   tailscale funnel --bg --set-path /.well-known/oauth-authorization-server/ats \
     http://127.0.0.1:3001/.well-known/oauth-authorization-server/ats
   ```

   The public URL is then `https://box.example.ts.net/ats`, and the server URL
   `https://box.example.ts.net/ats/mcp`. The two `.well-known` routes are where a client
   that signs in looks for this server's sign-in documents; the root ones stay the other
   app's. The MCP port answers the prefix only while Settings names the public URL
   (below).

3. **Save the public URL** in Settings, "Connect an AI client", "Public URL, for hosted
   clients": `https://box.example.ts.net`, or `https://box.example.ts.net/ats` in the second
   form. Saving checks it at once, route by route, and says what answered: a route that
   another app answers, or that answers nothing, is named. The check runs from this machine,
   where a `ts.net` name can resolve inside your tailnet, so "ok" proves that the routes
   answer, not that the internet reaches them: to be sure, open
   `<public URL>/.well-known/oauth-protected-resource<prefix>/mcp` from a device off the
   tailnet, such as a phone on mobile data. While it is set the MCP port also answers the
   sign-in documents and the sign-in itself (OAuth, below). Clear it and the port answers
   `/mcp` alone again.
   Changing it later breaks every connector made with the old one. Clearing or changing it
   revokes nothing: a grant is only inactive while the public URL differs from the one it was
   approved for, and works again if that URL comes back. To cut a client off, revoke it under
   "Connected clients".

**claude.ai, ChatGPT and the Gemini app with a connect code.** These sign in with OAuth: no
key leaves your machine, and each connection is a grant you can revoke on its own. With the
public URL saved:

1. In the AI client, add a custom connector (claude.ai: Customize, Connectors, Add, "Add
   custom connector"; ChatGPT: a custom app or connector; the Gemini app: a custom app) with
   the server URL, the public URL followed by `/mcp`, and no client ID or secret. It opens a
   Job Matchbook sign-in page, on any device.
2. On your computer, in Settings, "Connect a hosted AI client", click **Make a connect
   code**. The code works once, for 10 minutes; making another replaces it.
3. On the sign-in page, check the address it names ("Sign-in goes back to: claude.ai", or
   `chatgpt.com`, or a `googleusercontent.com` host), choose read only or read and write,
   enter the code and approve. Enter a code only for a connection you started yourself a
   minute ago: someone who sends you a sign-in page started it from their account, and
   approving it connects them.

The client then appears under "Connected clients" with the host its sign-in returned to;
revoke it there. It signs in again on its own every hour, without the code; a grant unused for
90 days stops working. claude.ai, Claude Code, ChatGPT, Codex and Antigravity (App, CLI and IDE)
name themselves by a client metadata document their vendor publishes, which Job Matchbook reads
from the vendor at sign-in and keeps for a day; the Gemini app, Gemini CLI and Antigravity's
Remote Agents register instead. Sign-in accepts only these vendors' addresses and documents and
clients on your own computer (`localhost`); another client cannot register. Signed in and
refreshed (2026-12-22): claude.ai and ChatGPT by their vendor's document, on a path-prefix and on
an own-hostname public URL; the Gemini app by registration, on an own hostname. The Gemini app
keeps one custom app per hostname: while a connector to another app on the same hostname exists,
it reports the server as already connected and never calls Job Matchbook, so an own hostname is
what lets it reach Job Matchbook beside another app. The vendor sees what its client reads, as with
a key.

**claude.ai with a key.** In claude.ai, Customize, Connectors, Add, "Add custom connector":
the server URL is the public URL followed by `/mcp`, the sign-in "No sign-in", and a request
header `authorization` whose value is `Bearer ` and the key, as
[`claude-ai.txt`](../apps/web/templates/mcp/claude-ai.txt) shows. Make a key for this
connector alone, and read-only if it needs no writes: Anthropic stores it, and anyone who
has it reaches MCP from anywhere until you revoke it in Settings. Prefer the connect code
above: a grant is limited to one client, refreshed hourly, and revoked alone. Once the port is public,
every key is accepted from the internet, the two `ATS_API_KEY_` lines of `.env` included:
make those long random values (`openssl rand -base64 32`), or remove them. A key made in
Settings comes with this text filled in, the public URL included once it is saved.

**3. Verify.** Ask the assistant to call `get_ats_overview`, then `get_job` on a posting
and read its description to the last chunk with `get_job_description`. A connection
counts as working only after you see a completed tool call. Set `TZ` in `.env` to your zone:
a change your client records without a date gets the server's day (UTC when unset). `list_jobs` lists the
remaining set; `list_jobs` with `state` `cut` lists every cut with its reason.

## Where settings live

The command line installs, upgrades and picks the worker image. The web makes every setting.
MCP makes the everyday ones: the candidate profile, the watchlist and the source settings,
but not the AI provider, its keys or its caps, and it cannot confirm the profile.

| Setting | Location | Lifecycle |
|---|---|---|
| Candidate profile (title filters, max age, requirements, background, preferences) | DB | Settings, or MCP `set_candidate_profile` |
| Pass interval, Simplify feed, browser sources | DB | Settings, Sources, or MCP `set_source_settings`; applies from the next pass (the interval from the next hour), no restart. Browser sources need Playwright on the worker: the `worker-browser` image, or natively `pip install -r requirements-browser.txt && playwright install chromium`. Both include `playwright-stealth`; without it a site behind a bot wall may not answer. A pass that renders a browser board without it says so, and `make doctor` names it. Without Playwright itself every browser board fails with the install command. With browser sources on, a Workday board behind a bot wall is also read through its career page in Chromium |
| Watchlist | DB | The web Sources page (paste a careers URL, edit, remove, put back), MCP (`add_source`/`remove_source`), or the onboard-board skill for custom/browser recipes: in a coding agent (such as Claude Code or Codex) on this machine, with the checkout and Python; a hosted AI client cannot run it |
| AI provider, models, caps and provider keys | DB | Settings, AI provider; applies from the next pass, no restart |
| Client keys (MCP, `/api/v1/watchlist`) | DB (hashes only) | Settings, "Connect an AI client"; a revocation holds from the next request. The two `ATS_API_KEY_` lines of the root `.env`, if set, apply after a restart of the web |
| Public URL (hosted clients through a tunnel) | DB (`app_settings`) | Settings, "Connect an AI client"; applies from the next request. Unset, MCP answers `/mcp` alone |
| `WEB_HOSTS`, the addresses besides localhost at which a client key can be created or the public URL set | root `.env` | `docker compose up -d` |
| Database path (`DB_PATH`) | `apps/worker/.env`, native worker; compose sets it in the container | Required. Restart the worker; `--db` beats `DB_PATH` |
| Downstream analysis rubric (optional) | ChatGPT/Claude task, project or accessible user-controlled document | Keep current and available to each run; memory is not a versioned config |
| Application history and job evidence | Shared SQLite directory | Back up with SQLite-aware tools; preserve WAL sidecars |

All private config and database paths are gitignored.
