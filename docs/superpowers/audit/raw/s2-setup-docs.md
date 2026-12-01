# Stage 2: setup, install and contributor documents against code

Zone: docs/SPEC.md 1-424 and 2654-2919, README.md, docs/SETUP.md, CONTRIBUTING.md,
SECURITY.md, docs/DEVELOPMENT.md, apps/worker/README.md, apps/web/README.md.
Tree: origin/main fa6db1d. Read-only; nothing was run except `git ls-files`, `git log`,
`git grep`, `grep`, and one shell test of a documented command prefix (row L7).

Status values: MATCH, DIFFERS, GONE, UNDECIDABLE, UNDECIDABLE-MEASUREMENT.

Path shorthand used in the Evidence column:

- `run.py`, `pipeline.py`, `db.py`, `config.py`, `doctor.py`, `profile.py`, `jev.py`,
  `usage.py`, `util.py`, `screen_providers.py` = `apps/worker/ats_worker/<name>`
- `fetch/...`, `mcp/...`, `screening/...`, `prompts/...` = `apps/worker/ats_worker/...`
- `web/...` = `apps/web/...`
- `compose` = `docker-compose.yml`; `Dockerfile` = `apps/web/Dockerfile`
- `ci.yml` = `.github/workflows/ci.yml`; `unit` = `deploy/ats-worker.service.example`
- `route.ts` = `apps/web/src/app/api/health/route.ts`
- `dir` = `docs/superpowers/specs/2026-11-20-elimination-filter-positioning.md`
- `.env.example`, `config.yaml.example`, `requirements*.txt`, `pyproject.toml` = the
  files under `apps/worker/`

---

## Next-release gap by step (ROADMAP.md:14-26)

Target: a person with Docker and an AI client, and no local checkout. Each line is
something today's documents or deployment files require that the target excludes.

### Step 1: start everything with `docker compose up`

| Requirement today | Kind | Evidence |
|---|---|---|
| The web image is built from source; no published image is referenced anywhere | checkout | compose:3-5, 11 (`build: context: ./apps/web`, `image: ats-web:local`); `git grep` for a registry image finds only compose:11 and compose:85 |
| There is no worker service; the worker is a host process | native worker | compose:129-132; Makefile:80; docs/SPEC.md:159-160, 262, 280-283, 2823-2826; README.md:57-65; docs/SETUP.md:34-42; apps/worker/README.md:77-90 |
| The worker needs host Python 3.11+ and `pip install -r requirements.txt` | host tool | Makefile:23; pyproject.toml:5; docs/SETUP.md:14 |
| Unattended running is a systemd user unit copied and edited by hand, plus `sudo loginctl enable-linger` | host tool, hand-edited file | unit:7-8, 19-35, 63, 73, 83; docs/SPEC.md:2826-2828 |
| The container never creates the schema. Its command is `node server.js`; the healthcheck returns 503 until `job_postings` exists; the schema is pushed from the host | checkout, host tool | Dockerfile:62; route.ts:36-42; docs/SPEC.md:366-368; Makefile:74-75 |
| The host schema push needs Node 24, `npm install`, and a `DATABASE_URL` that no tracked file sets | host tool, hand-made file | Makefile:19-20, 74-75; web/prisma/schema.prisma:8-14; .gitignore:20-21; web/.gitignore:34 |
| `./db` is a bind mount relative to the checkout; UID/GID build args must match the host user | checkout | compose:6-10, 51; Makefile:81 |
| The worker's default DB path is `../web/prisma/applications.db`, described as a symlink; a fresh clone has no such file and no step creates it | checkout, hand-made file | run.py:754-757; `git ls-files apps/web/prisma` (5 files); .gitignore:1; docs/SPEC.md:2855-2857 |
| Every documented start path uses `make` | host tool | README.md:54, 60-62; docs/SETUP.md:28, 37-39; CONTRIBUTING.md:25-27 |
| The default screen backend needs Ollama on the host; the alternatives need a logged-in `codex` or `claude` CLI on the host, or keys in `.env` | host tool | run.py:60; screen_providers.py:65-77; docs/SPEC.md:2820; README.md:77 |
| The MCP server is not started by compose; the AI client starts it from the checkout | checkout, host tool | docs/SETUP.md:3-4, 103; mcp/server.py:637-639 |
| SPEC section 4 (a Contract section) and section 6 state the native worker as the design | document | docs/SPEC.md:151, 159-160, 280-283 |

### Step 2: finish setup in the web UI (profile, sources, AI provider); no file edited

Works in the web today: the candidate profile form and the Confirm button
(web/src/lib/profile-actions.ts:34-35), adding a known-ATS board by URL and removing a
board (web/src/components/SourcesTab.tsx:111-117, 225-226).

| Requirement today | Kind | Evidence |
|---|---|---|
| `apps/worker/config.yaml` must exist. `--config` defaults to `config.yaml`; a missing path is parsed as YAML text and fails with "config root must be a mapping" | hand-made file | run.py:752, 844; config.py:166-176 |
| `make setup` copies `config.yaml.example`, whose `companies` rows (acme, foobar) and filled `candidate` block seed the watchlist and the profile on the first pass unless the file is edited first | hand-edited file | Makefile:27-32; config.yaml.example:14-16, 114-133; run.py:214-218, 447-457; docs/SETUP.md:44 |
| Schedule, feeds and the browser-source switch live only in `config.yaml` | hand-edited file | docs/SETUP.md:186; config.py:140-146; run.py:224, 244-246, 947 |
| The web UI itself tells the user to edit that file | hand-edited file | web/src/components/SourcesTab.tsx:54 |
| AI provider selection, models and keys live only in `apps/worker/.env` and CLI flags | hand-edited file | docs/SETUP.md:188; docs/SPEC.md:2815-2819; .env.example:1-38; run.py:47-50, 756-796 |
| Triage is turned on only by the `--jev` flag on the worker command line or in the unit file. The web checklist says "Optional: set up triage in Settings", but Settings cannot enable it | hand-edited file, native worker | run.py:327, 781; unit:70-73; web/src/components/Onboarding.tsx:68-69 |
| The OpenRouter key for triage goes in `apps/worker/.env` | hand-edited file | .env.example:30-32; run.py:377-380 |
| The `/api/v1` key goes in the root `.env`, followed by a web restart | hand-edited file | docs/SETUP.md:122-127; compose:46-49 |
| A custom or browser source needs the onboard-board skill run from a checkout, the Playwright extra, and `enable_browser_sources` in `config.yaml` | checkout, host tool | docs/SETUP.md:187; apps/worker/README.md:41-43; mcp/server.py:587-588; requirements-browser.txt:8; config.yaml.example:142-145 |
| Container time zone is the `TZ` value in the root `.env`; the worker's is in the unit file | hand-edited file | compose:37-45; unit:89-93 |
| Runtime settings in the web are decided, not built | document | docs/ROADMAP.md:41 |

### Step 3: after the first pass, see what was kept, what was cut and why, what closed

| Requirement today | Kind | Evidence |
|---|---|---|
| A first pass needs a hand-run native worker. The daemon runs no pass at launch | native worker | docs/SETUP.md:41; run.py:942-947; docs/SPEC.md:2831-2832 |
| The documented first command is `--fetch-only`, which evaluates nothing with a model. The screen is a second command and triage a third (`--jev`) | native worker | README.md:64, 70-75; docs/SETUP.md:41, 54-55, 79-80; run.py:292-296 |
| Per-posting cut reasons are not in the web list. SETUP sends the reader to MCP for them, and its "All-jobs inventory" does not exist | AI client from a checkout | docs/SETUP.md:48, 83-84; web/src/lib/job-actions.ts:140-142, 179-181 |
| "Closed" needs three listings on five board types, so three passes | native worker | docs/ROADMAP.md:33; pipeline.py:150-156 |

ROADMAP.md:26 says step 3 works today. From this zone: it works only for a user who
runs the worker by hand with the right flags, and "cut and why" per posting needs MCP.

### Step 4: connect the AI client over MCP and read the remaining set with reasons

| Requirement today | Kind | Evidence |
|---|---|---|
| Every connection template carries `PYTHONPATH=/abs/path/to/checkout/apps/worker` | checkout | docs/SETUP.md:129, 137-140; web/templates/mcp/claude-code.txt:1, 7-10; web/templates/mcp/codex.txt:7-10; web/templates/mcp/claude-desktop.json:7 |
| Host Python with `requirements.txt` and `requirements-mcp.txt` installed | host tool | docs/SETUP.md:112-115; requirements-mcp.txt:2; mcp/write_client.py:12 |
| The server is a stdio process on the same machine as the client; its default DB is a path inside the checkout | checkout | docs/SETUP.md:103, 118-120, 134; mcp/read_repository.py:799-801; mcp/server.py:637-639 |
| ChatGPT needs the host-installed `tunnel-client`, a tunnel id and a runtime key, run under a service manager | host tool | docs/SETUP.md:146-171; web/templates/mcp/chatgpt.txt:7-14 |
| Write tools need the root `.env` edit, a web restart and a `~/.config/ats-mcp/api-key` file | hand-edited file | docs/SETUP.md:122-127, 151; web/templates/mcp/claude-code.txt:2-6 |
| Moving MCP into the web app is decided, not built | document | docs/ROADMAP.md:40 |

### Step 5: record an application and see it leave the remaining set

| Requirement today | Kind | Evidence |
|---|---|---|
| None for the web path: Mark Applied creates the application and links the posting | - | web/src/lib/job-actions.ts:330-393; web/src/components/JobDetailModal.tsx:254 |
| Over MCP, the write key path from step 4 (root `.env`, restart, key file) | hand-edited file | docs/SETUP.md:122-127; mcp/server.py:387-388, 435-449 |

Outside this zone but relevant: an application added by the web form or CSV import is not
linked to a posting, so that posting stays in the list (FINDINGS.md lead 23).

---

## N/X violations

Quote is at most 25 words. "Code agrees" means the document describes what the code
does, so the violation is in both.

| # | Doc path:line | N/X | Quote | Note |
|---|---|---|---|---|
| NV1 | docs/SPEC.md:26-27 | N7 | "every open job the candidate can actually get, the rest removed with a stated reason" | No "from your sources". Confirms lead 38. |
| NV2 | docs/SPEC.md:28-29 | N8 | "Hard-requirements screening is supported optional assistance; the fit scorer is removed." | Confirms lead 38. |
| NV3 | docs/SPEC.md:29-30 | N8 | "The opt-in JEV keep/skip filter (`--jev`, section 7.1) runs after the screen" | Code agrees (run.py:327, 781). |
| NV4 | docs/SPEC.md:31 | N12 | "MCP `list_jobs` hides its current `skip` verdicts by default" | Documents `skip` as its own state. Code agrees (mcp/read_repository.py:250). |
| NV5 | docs/SPEC.md:37-38 | N9 | "#94 still needs actual unattended evidence." | Product-owned acceptance for the Daily Brief. |
| NV6 | docs/SPEC.md:93 | N1 | "the web app retains manual tracking and fit-oriented discovered-job views" | Vocabulary only; the view is not fit-ordered. |
| NV7 | docs/SPEC.md:105 | N13 | "The first confirmed pass evaluates the pending postings still in the window." | A separate evaluation window. Code agrees (pipeline.py:733; run.py:283). |
| NV8 | docs/SPEC.md:106-108 | N1 | "the stored fit verdicts in `score_detail` are history the web and MCP still read" | Code agrees (mcp/read_repository.py:724-726). |
| NV9 | docs/SPEC.md:141 | N8 | "Cheap optional assistance; eliminate, don't recommend." | Confirms the lead. |
| NV10 | docs/SPEC.md:143-145 | N1, N9 | "Personal-fit ranking and delivery are not prerequisites for reading source evidence." | Names ranking and delivery as product parts. |
| NV11 | docs/SPEC.md:156-157 | N8, N13 | "support explicitly selected screening without requiring it for discovery/MCP record access" | In a Contract section. Code agrees (`--fetch-only`). |
| NV12 | docs/SPEC.md:173-174 | N8, N5 | "No mandatory model or notification service for local tracking/discovery. Optional assistance and ChatGPT/MCP workflows depend on the selected services." | Implies an optional notification service; none exists. |
| NV13 | docs/SPEC.md:175-177 | N8 | "Optional model stages require a supported configured backend" | In a Contract section. |
| NV14 | docs/SPEC.md:199 | N1 | "Discovered Jobs tab -> review JD + match analysis" | Vocabulary; no match analysis is rendered. |
| NV15 | docs/SPEC.md:189-196, 233-240 | N8 | "fetch -> screen" (both diagrams end at the screen) | The triage stage is absent from the system overview and the architecture diagram. |
| NV16 | README.md:9-11 | N9 | "inspect jobs and application history for personal analysis and a Daily Job Brief" | Opening paragraph. Confirms the lead. |
| NV17 | README.md:11-12 | N8 | "Hard-requirements screening and a JEV keep/skip filter are available as **optional assistance**." | Confirms the lead. |
| NV18 | README.md:14 | N8 | "Collect and preserve job evidence -> query with your AI assistant -> review and apply by hand -> track." | No elimination step; judgment sits with the assistant. |
| NV19 | README.md:16 | N8, N9 | "AI-led judgment and delivery are the product direction" | Confirms the lead. Opposite of dir:60-66. |
| NV20 | README.md:33 | N8 | "**Assist optionally:** hard-requirement screening ... and the JEV keep/skip filter" | |
| NV21 | README.md:39-41 | N9 | "Cross-day deduplication is best-effort until a persistent delivery ledger exists." | Presents a delivery ledger as intended. |
| NV22 | README.md:57 | N8 | "**Discovery and optional assistance** -- native Python worker plus web app" | |
| NV23 | README.md:64 | N13 | "python -m ats_worker.run --fetch-only --once" | The quick start stores postings and evaluates none. |
| NV24 | README.md:70 | N8 | "To opt into standalone subscription-backed screening:" | |
| NV25 | README.md:81-83, 103 | N9 (weak) | "then [DAILY_BRIEF] sets up a scheduled daily brief" | The brief is the last step of the product quick start and a "Using it" document. |
| NV26 | README.md:102 | N8 | "Tracker, discovery, optional screen/JEV, connecting an assistant (MCP) and the write API" | |
| NV27 | docs/SETUP.md:16 | N8 | "Optional screening; no model needed for fetch-only" | |
| NV28 | docs/SETUP.md:17 | N8 | "Optional triage (JEV keep/skip)" | |
| NV29 | docs/SETUP.md:34-48 | N13 | "Dropping `--once` enables the configured schedule." | A fetch-only daemon is documented as a supported path; its postings end `not_evaluated`. |
| NV30 | docs/SETUP.md:45-46 | N8 | "a missing optional screen backend is not a requirement to enable it" | |
| NV31 | docs/SETUP.md:50 | N8 | "Path C -- optional standalone screening" | |
| NV32 | docs/SETUP.md:63 | N8 | "Path C2 -- optional triage (JEV keep/skip)" | |
| NV33 | docs/SETUP.md:83-84 | N12 | "MCP `list_jobs` hides a current `skip` by default." | |
| NV34 | docs/SETUP.md:93 | N8, N13 | "nothing / `none` (deterministic gates only, low recall on sponsorship) / off" | An install with triage off is a documented row. |
| NV35 | docs/SETUP.md:177-179 | N9 (weak) | "Test an actual unattended run, not only an interactive call." | An acceptance instruction for the brief in the product setup document. |
| NV36 | SECURITY.md:19-20 | N8 | "an optional CLI/API screen backend, OpenRouter for the optional JEV filter" | |
| NV37 | apps/worker/README.md:7 | N8 | "optionally followed by the JEV keep/skip filter (`--jev`)" | |
| NV38 | apps/worker/README.md:10-13 | N8 | "fetch --> screen" | The worker's own diagram omits triage. |
| NV39 | docs/SPEC.md:166; docs/SPEC.md:2687-2688 | X4 | "No scraping of LinkedIn / Indeed. Only company-owned boards" | Not a violation: code has no such source. The SPEC makes it a contract non-goal; the direction makes LinkedIn an unselected candidate (dir:188-189). Confirms lead 9. |

Checked and clean in this zone: N4 (no document describes auto-apply; SPEC:135-137,
164 and README:43 deny it), N6 (README:43; SPEC:166-172), N10 (tracking text lists
entry, status history, CSV, charts only), N2 and N3 (no document here describes a
model-produced order; apps/worker/README.md:135 "via `ranking/`" names a package that
only validates packs and responses, `ranking/native.py`, imported at jev.py:30).

Deployment files that carry the same optional-stage shape: `unit:73` runs
`--screen-limit 40` with no `--jev`; `.env.example:30-31` calls triage "the `--jev`
keep/skip filter" that is skipped without a key; web/src/components/Onboarding.tsx:68
titles the step "Optional: set up triage in Settings".

Positioning text that predates the direction, with no single N line: docs/SPEC.md:16-17
("a self-hosted, semi-automated job-application system"), CONTRIBUTING.md:9 ("The
semi-automated pipeline worker"), apps/worker/pyproject.toml:4, README.md:3 (tagline).

Quotes in this file replace non-ASCII punctuation (em dashes, arrows, section signs)
with ASCII.

---

## README.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| R1 | 3 | Tagline: sources, evidence and application history "available to your AI assistant" | DIFFERS | dir:8-9, 55-62 | N8 | Positions the product as a data source; elimination is not named. |
| R2 | 8-9 | Collects jobs from official company boards, stores descriptions, tracks applications in SQLite | MATCH | fetch/__init__.py:16-30; compose:36 | | |
| R3 | 9-11 | MCP tools let an AI assistant inspect jobs and history "for personal analysis and a Daily Job Brief" | MATCH | mcp/server.py:171-385 | N9 | The brief is named as a purpose in the opening paragraph. |
| R4 | 11-12 | Screening and the JEV filter "are available as optional assistance" | DIFFERS | dir:60-62, 169-170; run.py:313-333 | N8 | In code the screen runs on every confirmed pass that is not `--fetch-only`; only triage is flag-gated. |
| R5 | 14 | Flow: collect evidence -> query with your AI assistant -> review and apply by hand -> track | DIFFERS | run.py:235-349 | N8 | The code's pass is fetch -> requirements -> triage; the flow line has no elimination step. |
| R6 | 16-17 | "AI-led judgment and delivery are the product direction" | DIFFERS | dir:60-66, 145-146; docs/ROADMAP.md:3-6 | N8, N9 | Opposite of the approved direction. |
| R7 | 17 | Link to the ROADMAP feature readiness matrix | MATCH | docs/ROADMAP.md:28 | | |
| R8 | 20 | Image docs/images/dashboard.png | MATCH | git ls-files docs/images | | |
| R9 | 25-26 | Discover: scheduled watchlists, public discovery feeds, JD retrieval, HTTP/browser recipes, unresolved-source records | MATCH | run.py:244-268, 947; config.py:48 | | One feed exists (simplify). |
| R10 | 27-28 | MCP read tools for postings, JD chunks, screenings, applications/history, the watchlist and settings | MATCH | mcp/server.py:171-381 | | 13 read tools. |
| R11 | 28-30 | With a write key: log applications, update status/notes, override keep/skip, manage the watchlist | MATCH | mcp/server.py:413-631 | | 10 tools behind the key. |
| R12 | 29-30 | Write tools "set preferences and the JEV profile" | GONE | mcp/server.py:506-573 | | One tool, `set_candidate_profile`. No preferences tool and no JEV profile object exist (FINDINGS.md 1.5; lead 32). |
| R13 | 30 | Works with ChatGPT (via a tunnel), Claude Code or Codex | MATCH | web/templates/mcp/chatgpt.txt; claude-code.txt; codex.txt | | |
| R14 | 31-32 | Track: manual entry, Mark Applied, status history, CSV import/export, KPIs and charts | MATCH | web/src/lib/job-actions.ts:330; web/src/lib/csv-actions.ts; web/src/components/ApplicationsTab.tsx:84-103 | N10 ok | |
| R15 | 32 | "the web shows the watchlist and activity read-only" | DIFFERS | web/src/components/SourcesTab.tsx:111-117, 225-226; web/src/lib/watchlist-actions.ts:65, 142 | | The Sources tab adds and removes boards. |
| R16 | 33-35 | "Assist optionally": screening (Ollama default, or CLI/API) and the JEV filter (OpenRouter default, or the screen backend) | DIFFERS | dir:169-170; run.py:60, 785 | N8 | Backends and defaults match; the heading is the violation. |
| R17 | 36-37 | Write API: key-scoped loopback /api/v1, off until a key is set | MATCH | web/src/lib/api-v1.ts:14-16; compose:30 | | |
| R18 | 39-41 | Unattended daily delivery needs a separately configured scheduled task; dedup is best-effort "until a persistent delivery ledger exists" | DIFFERS | dir:64-66, 171-172 | N9 | Code keeps no delivery state (FINDINGS.md 1.10), which matches; the sentence presents a ledger as coming. |
| R19 | 40 | Without ATS_API_KEY the MCP server is read-only | MATCH | mcp/server.py:387; mcp/write_client.py:55-57 | | |
| R20 | 43 | No auto-apply, no public multi-tenant service, no CAPTCHA workarounds | MATCH | fetch/__init__.py:16-30; FINDINGS.md 1.7 | N4, N6 ok | |
| R21 | 44-47 | A hosted screen receives JD text and hard requirements; triage sends JD text and profile background/preferences to OpenRouter or the screen backend | MATCH | profile.py:124-168; run.py:340-348 | | |
| R22 | 51-55 | Tracker only: `make install && make db-push && make dev`, no worker or model | UNDECIDABLE | Makefile:19-20, 37-38, 74-75; web/prisma/schema.prisma:8-14 | | Targets exist. Not run. On a clean clone no tracked file supplies `DATABASE_URL` for `prisma db push` or `next dev`, and no document says to create `apps/web/.env`. |
| R23 | 57-65 | Discovery: make setup; make doctor; make up (web in Docker, no worker); `python -m ats_worker.run --fetch-only --once` | MATCH | Makefile:22-35, 80-82; run.py:730, 735 | N8, N13 | Heading "Discovery and optional assistance". Step 1 gap. |
| R24 | 67-68 | Fetch-only calls no model but still uses intake filters and the expiry flow | MATCH | run.py:235-296 | | It also writes requirement cuts at fetch (pipeline.py:160) and ages postings out (run.py:283). |
| R25 | 70-75 | "standalone subscription-backed screening": `--screen-only --screen-backend codex --screen-model gpt-5.6-luna --screen-effort medium --screen-limit 40 --once` | DIFFERS | run.py:738-741, 816, 761-777 | N8 | Every flag parses. `--screen-only` is read only by the mutual-exclusion check; the pass still fetches, runs feeds, expires and ages out. No standalone mode exists. |
| R26 | 77-78 | Run `codex login` first; `--screen-unlimited` is the alternative to `--screen-limit` | MATCH | run.py:774-780 | | |
| R27 | 81-83 | SETUP Path D installs the MCP server; then DAILY_BRIEF sets up a scheduled daily brief | MATCH | docs/SETUP.md:101; docs/DAILY_BRIEF.md | N9 (weak) | |
| R28 | 87-88 | "11 platform adapters" (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Workable, Pinpoint, iCIMS, Phenom, Oracle, Jobvite) plus custom HTTP and browser recipes | MATCH | fetch/__init__.py:16-30 | | 11 platforms + 2 recipe executors = 13 registered. |
| R29 | 89 | Oracle/Jobvite resolve feed listings, not watchlist rows | MATCH | config.py:32-36 | | |
| R30 | 91-92 | Next.js 14 / React 18 / Prisma 6 / SQLite; Python 3.11 native worker; stdio MCP through a private tunnel; Compose for web/autoheal | MATCH | web/package.json:17, 25, 27; pyproject.toml:5; compose:2, 84 | | The tunnel is one of three client paths. |
| R31 | 102 | The Setup document covers "optional screen/JEV" | DIFFERS | dir:169-170 | N8 | |
| R32 | 103 | Daily Brief is listed under "Using it" | MATCH | docs/DAILY_BRIEF.md | N9 (weak) | |
| R33 | 110-124 | The other linked documents exist | MATCH | git ls-files docs CONTRIBUTING.md SECURITY.md CHANGELOG.md | | |

## docs/SETUP.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| T1 | 3-4 | Web and native worker share SQLite; the MCP server is a separate host process the AI client starts | MATCH | compose:51; mcp/server.py:637-639 | | Step 1 and 4 gap. |
| T2 | 12-14 | Docker + Compose; Node 24+; Python 3.11+ | MATCH | Dockerfile:4; ci.yml:33, 63; pyproject.toml:5 | | |
| T3 | 16 | A screen backend is needed for "Optional screening"; no model for fetch-only | DIFFERS | dir:169-170; run.py:292-296 | N8 | |
| T4 | 17 | "Optional triage" needs target roles plus an OpenRouter key or a screen backend | DIFFERS | dir:169-170; run.py:327, 377-380, 781, 851-852 | N8 | The listed inputs match code. The row omits the `--jev` flag, without which triage never runs. |
| T5 | 18 | MCP needs requirements-mcp.txt and an MCP client | MATCH | requirements-mcp.txt:2 | | |
| T6 | 19 | /api/v1 needs ATS_API_KEY_READ_WRITE / ATS_API_KEY_READ in the root .env | MATCH | compose:46-49; web/src/lib/api-v1.ts:14-16 | | |
| T7 | 21-22 | A GPU/Ollama and a resume are not prerequisites for the tracker or fetch-only | MATCH | run.py:292-296 | | |
| T8 | 27-29 | Path A: `make install && make db-push && make dev` | UNDECIDABLE | Makefile:19-20, 37-38, 74-75; web/prisma/schema.prisma:8-14 | | Same DATABASE_URL gap as R22. |
| T9 | 32 | Docker users can run web with `make up` after configuration | MATCH | Makefile:80-82 | | The schema must be pushed from the host first or the healthcheck answers 503 (route.ts:36-42). |
| T10 | 36-42 | Path B: make setup; make doctor; make up; `python -m ats_worker.run --fetch-only --once` | MATCH | Makefile:22-35, 80; run.py:735 | N13 | |
| T11 | 44-45 | Fill the private config first; `make setup` does not overwrite existing files | MATCH | Makefile:27-31 | | Step 2 gap: a hand-edited file. |
| T12 | 46-47 | Fetch-only applies title/candidate/age filters and the expiry behavior | MATCH | run.py:235-283 | | |
| T13 | 47-48 | Dropping `--once` enables the configured schedule | MATCH | run.py:923-947 | N13 | A fetch-only daemon stores postings nothing evaluates; after 7 days they become `not_evaluated` (run.py:283). |
| T14 | 48 | "The web's All-jobs inventory lists every fetched posting" | GONE | web/src/lib/job-actions.ts:140-142, 179-181; web/src/components/AppShell.tsx:7-11 | | The web lists the `keep` stage only; JobsView.tsx sends no `stage`. Other stages are reachable through /api/v1 and MCP. |
| T15 | 50-56 | Path C "optional standalone screening": `--screen-only --screen-backend codex ...` | DIFFERS | run.py:738-741 | N8 | As R25. |
| T16 | 58 | Results live in job_screenings "without changing posting lifecycle status" | DIFFERS | db.py:519-522 | | A completed screen also settles `job_postings.verdict` (`discarded`, or `keep` when no triage follows), which decides whether the web lists the posting. |
| T17 | 59-61 | Numeric limits count provider calls; `--screen-unlimited` replaces the limit and keeps cache and breaker | MATCH | run.py:774-780, 828-838 | | |
| T18 | 63-68 | Path C2: triage reads the profile (education, experience, one target role) and the committed default packs; "nothing else to set up" | DIFFERS | run.py:327, 377-380, 781; apps/worker/ats_worker/triage_packs/ | N8 | Inputs match. Triage also needs `--jev` and, natively, OPENROUTER_API_KEY in `.env`. |
| T19 | 70-76 | Backends: openrouter-native (default, key, `--jev-max-usd`) and extract (screen backend, `--jev-limit` default 40) | MATCH | run.py:66, 785-793, 853-860 | | |
| T20 | 79-80 | Commands `--screen-only ... --jev --once` and `--jev-backend extract` | MATCH | run.py:781-787 | | `--screen-only` is a no-op. |
| T21 | 83-84 | Verdicts live in job_jev_assessments; MCP list_jobs hides a current skip by default; native without the key logs a line and skips | MATCH | run.py:377-380; mcp/read_repository.py:250, 1179-1180 | N12 | With `--jev` and no key, a passing screen leaves the posting `pending` (run.py:327-333); FINDINGS.md lead 26. |
| T22 | 86-87 | "State your years of experience in `yoe-context.txt`" | GONE | profile.py:163-168; jev.py:94-101; run.py:449; config.yaml.example:147-152 | | Years come from the profile's experience rows. The file is read only from a legacy `jev_dir` when seeding. Contradicts SETUP:65-68. |
| T23 | 91-99 | Capability table: none / ollama / codex / claude-code / api; keep/skip off, extract or openrouter-native | MATCH | screen_providers.py:65-77; run.py:851-852 | N8, N13 | Row 1 documents "keep/skip: off". |
| T24 | 103-107 | MCP is a stdio process started by the client; read-only DB; with a key it writes through /api/v1; no auth of its own | MATCH | mcp/server.py:387-388, 637-639 | | |
| T25 | 109-116 | Install: make db-push; `python -m pip install -r requirements.txt -r requirements-mcp.txt`; `python -m ats_worker.mcp` | MATCH | requirements-mcp.txt:2; mcp/__main__.py:1-5 | | Step 4 gap. |
| T26 | 118-120 | ATS_DB_PATH overrides the DB; default apps/web/prisma/applications.db; start from apps/worker or set PYTHONPATH | MATCH | mcp/read_repository.py:799-801 | | The default path does not exist on a fresh clone (row L22). |
| T27 | 122-127 | Writes: set ATS_API_KEY_READ_WRITE in root .env, restart web, pass ATS_API_KEY; ATS_API_URL default http://127.0.0.1:3000; no key -> 503 | MATCH | compose:46-49; mcp/write_client.py:14, 52-58; web/src/lib/api-v1.ts:16 | | Step 2 and 4 gap. |
| T28 | 124-125 | onboard-board's add script reads ATS_API_KEY, else ~/.config/ats-mcp/api-key | MATCH | .claude/skills/onboard-board/scripts/add_watched.py:38, 51-56 | | |
| T29 | 129-132 | Templates in apps/web/templates/mcp/, shown by the web setup checklist with Copy buttons | MATCH | web/src/lib/setup-actions.ts:36-42; web/src/components/Onboarding.tsx:46-62; Dockerfile:44-45 | | |
| T30 | 136-141 | `claude mcp add ats -e PYTHONPATH=/abs/path/to/checkout/apps/worker -- python3 -m ats_worker.mcp`; same for codex | MATCH | web/templates/mcp/claude-code.txt:7-10; web/templates/mcp/codex.txt:7-10 | | Step 4 gap: a checkout path. |
| T31 | 146-164 | ChatGPT through OpenAI Secure MCP Tunnel: tunnel-client init, doctor, run, with a key file | UNDECIDABLE | web/templates/mcp/chatgpt.txt:7-14 | | External tool. The template matches the text. |
| T32 | 173-175 | Verify with get_ats_overview, list_jobs and a long JD | MATCH | mcp/server.py:172, 182, 258 | | |
| T33 | 177-179 | For a scheduled brief follow DAILY_BRIEF; the server offers a daily_brief prompt; test an unattended run | MATCH | mcp/server.py:383-385 | N9 (weak) | |
| T34 | 185 | Candidate profile: config seeds it once, then DB; edit in Settings or MCP; config edits logged and ignored | MATCH | run.py:447-462 | | |
| T35 | 186 | Schedule, feeds, browser opt-in live in private config.yaml | MATCH | config.py:140-146; run.py:224, 244-246, 947 | | Step 2 gap. |
| T36 | 187 | Watchlist: config seed then DB; managed in the web Sources tab, MCP add_source/remove_source, or onboard-board | MATCH | run.py:214-218; web/src/components/SourcesTab.tsx:111-117; mcp/server.py:575-611 | | Re-seeded from the file whenever the table is empty. |
| T37 | 188 | Provider selection and secrets live in private .env and CLI flags | MATCH | run.py:47-50, 756-796 | | Step 2 gap. |
| T38 | 189 | apps/worker/resume/ is not read by the worker; a legacy jev_dir seeds the profile once | MATCH | apps/worker/resume/README.md:7-8; run.py:449 | | |
| T39 | 193 | All private config, resume and database paths are gitignored | MATCH | .gitignore:1-3, 20-34 | | |

## docs/SPEC.md lines 1-45: title block and product direction paragraph

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| A1 | 16-17 | Project is "a self-hosted, semi-automated job-application system" | DIFFERS | dir:8-9, 163; pyproject.toml:4 | N4 (wording) | Nothing in the code applies. The label predates the direction. |
| A2 | 19 | Version 1.0.0, MIT license | MATCH | web/package.json:3; pyproject.toml:3; tag v1.0.0; LICENSE | | |
| A3 | 25-27 | Elimination filter: every open job the candidate can actually get; the rest removed with a stated reason | DIFFERS | dir:94, 167-168; db.py:449-459 | N7, N11 | No "from your sources". A pending posting outside the 7-day window is finalized `not_evaluated` with no reason row. |
| A4 | 28-29 | Hard-requirements screening is "supported optional assistance" | DIFFERS | dir:60-62, 169-170; run.py:313-333 | N8 | Code screens on every confirmed pass that is not `--fetch-only`. |
| A5 | 29 | The fit scorer is removed | MATCH | git ls-files apps/worker/ats_worker (no scorer module); run.py:738 | | History phrasing. |
| A6 | 29-30 | The JEV keep/skip filter is opt-in (`--jev`) and runs after the screen | MATCH | run.py:781-784, 327, 339-349 | N8 | Code and SPEC agree; both differ from dir:60-62. |
| A7 | 30-31 | It narrows a reported ~200-posting daily load | UNDECIDABLE-MEASUREMENT | - | | Host figure. |
| A8 | 31 | MCP list_jobs hides current skip verdicts by default | MATCH | mcp/read_repository.py:250, 1179-1180 | N12 | The default `shown` hides skip and discarded on still-new postings. |
| A9 | 32-34 | Ranking within keep is not a goal; preselection remains as offline evaluation tooling | MATCH | jev.py:30; grep finds no `preselection` import outside that package | N3 ok | |
| A10 | 34-37 | /api/v1, MCP write tools, MCP prompts and a web read-only except Applications, Settings, "Not interested", Sources add/remove are shipped | MATCH | web/src/app/api/v1/ (10 route files); mcp/server.py:383-398, 413-631; web/src/components/SourcesTab.tsx:111-117 | | "are shipped" is history phrasing. |
| A11 | 37-38 | "#94 still needs actual unattended evidence" | DIFFERS | dir:64-66, 171-172, 198-199; docs/ROADMAP.md:42 | N9 | #94 is the Daily Brief; this is a product-owned acceptance item for it. |
| A12 | 40-44 | ARCHITECTURE, ROADMAP and EVALUATION exist and are linked | MATCH | git ls-files docs | | |

## docs/SPEC.md lines 66-84: how to read the spec

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| B1 | 72-76 | Section 9 carries invariant-to-test traceability and flags the invariants that have no test | DIFFERS | docs/SPEC.md:2537 | | The only "(no test)" in the file is its definition; no row carries it (grep). |
| B2 | 72-74 | Sections 4 and 9 are Contract: when code disagrees, the code is the bug | UNDECIDABLE | docs/SPEC.md:156-160, 173-177; dir:60-62; docs/ROADMAP.md:20 | N8 | A rule, not a fact. Effect: "optional stages" and "native worker" are contract clauses the direction contradicts. |

## docs/SPEC.md section 1 (lines 88-108): overview

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| C1 | 90-92 | Web UI, native Python worker and host stdio MCP process share one SQLite database | MATCH | compose:36, 51; run.py:756-757; mcp/server.py:637-639 | | |
| C2 | 92-93 | The MCP is used by an AI assistant for research | MATCH | mcp/server.py:171-381 | | |
| C3 | 93 | The web app retains "fit-oriented discovered-job views" | DIFFERS | web/src/lib/job-actions.ts:140-142, 179-181; web/src/components/DiscoveredJobsTable.tsx:94 | N1 (vocabulary) | The Jobs view lists `keep` postings; no fit field orders or filters it. The modal keeps a "Legacy screen evidence in fit record" block (JobDetailModal.tsx:211). |
| C4 | 93-94 | The web serves a key-scoped loopback write API /api/v1 | MATCH | web/src/lib/api-v1.ts:13-25; compose:30 | | |
| C5 | 96-98 | A pass fetches then screens; `--fetch-only` stops before the screen; `--jev` runs the paid JEV filter over screened survivors | MATCH | run.py:235-239, 292-296, 327-349 | | `--jev-backend extract` is not paid (run.py:340-345). |
| C6 | 98-101 | Until the profile is confirmed a pass stops before the screen; no model stage is built; postings stay pending | MATCH | run.py:303-311; web/src/lib/profile-actions.ts:34-35 | | |
| C7 | 101-103 | The unconfirmed pass records "skipped: profile not confirmed" and a dry-run preview_gate (would_discard by reason) | MATCH | run.py:306-309, 366; pipeline.py:809-823 | | |
| C8 | 103-104 | "nothing is written, so a requirement tried out during the review discards nothing" | DIFFERS | run.py:202, 235-238; pipeline.py:160, 219-232; web/src/components/Onboarding.tsx:79-81 | | True for postings already stored. Every posting fetched while unconfirmed still passes the fetch-time gate and is stored `discarded` (lead 35). |
| C9 | 104-105 | A `--fetch-only` pass records no preview | MATCH | run.py:292-296 | | |
| C10 | 105 | The first confirmed pass evaluates the pending postings still in the window | MATCH | db.py:400-424; pipeline.py:733; run.py:283 | N13 | Postings that left the window before confirmation are already `not_evaluated` (lead 25). |
| C11 | 106-108 | No fit scorer and no notification stage; stored fit verdicts in score_detail are still read by web and MCP | MATCH | mcp/read_repository.py:724-726; web/src/components/JobDetailModal.tsx:79, 208-211 | N1 | Code returns the stored fit record over MCP (lead 2). |

## docs/SPEC.md section 2 (lines 112-127): problem and motivation

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| D1 | 123-124 | The web app shows KPIs, heatmap, funnel, Sankey | DIFFERS | web/src/components/ApplicationsView.tsx:250; web/src/components/ApplicationsTab.tsx:84-103; web/src/components/ActivityTab.tsx:32 | | KPIs, heatmap, donut and Sankey exist. There is no application funnel chart; the only Funnel is the intake list on Activity. |
| D2 | 125-127 | The worker collects postings and removes what the candidate is ineligible for, with a stated reason; human or AI client analyzes the rest | MATCH | pipeline.py:219-232; db.py:519-522 | | Holds for requirement cuts. |

## docs/SPEC.md section 3 (lines 131-145): users and principles

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| E1 | 133-134 | Single self-hosting user; no multi-tenant accounts, no auth layer | MATCH | compose:14-30; SECURITY.md:9-13 | | /api/v1 has bearer keys; the UI and Server Actions have none. |
| E2 | 135-137 | Nothing invested in auto-apply; you submit by hand; one-click Mark Applied records it | MATCH | web/src/lib/job-actions.ts:330-393 | N4 ok | |
| E3 | 138-140 | Resume, secrets, company list and DB are gitignored; only *.example templates ship | MATCH | .gitignore:1-3, 20-25, 31-34 | | |
| E4 | 141 | Principle: "Cheap optional assistance; eliminate, don't recommend" | DIFFERS | dir:60-62, 119-120, 169-170 | N8 | The direction's principle 4 is cheap assistance on every stored posting. |
| E5 | 141-143 | Multiple screen providers; no GPU required for discovery or subscription-backed screening | MATCH | screen_providers.py:65-77 | | |
| E6 | 143 | "Luna/medium is currently selected for standalone screen-only" | UNDECIDABLE | run.py:60, 188, 738-741; screen_providers.py:68 | | Operator choice. In code the default backend is ollama and no standalone screen-only mode exists. |
| E7 | 143-145 | "Personal-fit ranking and delivery are not prerequisites for reading source evidence" | DIFFERS | dir:155-162, 171-172 | N1, N9 | Names ranking and delivery as parts of the product; the code has neither. |

## docs/SPEC.md section 4 (lines 149-178): goals and non-goals (Contract)

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| F1 | 155 | Goal: track applications end-to-end with status history and visual analytics | MATCH | web/src/components/ApplicationsTab.tsx:84-103; web/src/components/StatusHistoryModal.tsx | | |
| F2 | 156-157 | Goal: discover on a schedule; "support explicitly selected screening without requiring it for discovery/MCP record access" | DIFFERS | dir:60-62, 83; run.py:292-296 | N8, N13 | Contract clause making the requirements stage opt-in. Code offers `--fetch-only`, so code agrees with SPEC. |
| F3 | 158 | Goal: two services safely co-writing one SQLite database | MATCH | db.py:35-36; web/src/__tests__/db-pragma.int.test.ts:7-11 | | |
| F4 | 159-160 | Goal: `docker compose up` brings up the whole web stack; the worker is one native command | MATCH | compose:2, 84, 129-132 | | Matches code. As a Contract clause it contradicts docs/ROADMAP.md:20. |
| F5 | 164 | Non-goal: no auto-apply | MATCH | web/src/lib/job-actions.ts:330-393 | N4 ok | |
| F6 | 165 | Non-goal: no multi-tenant SaaS, accounts or public hosting | MATCH | compose:30 | | |
| F7 | 166-168 | Non-goal: no scraping of LinkedIn / Indeed; only company-owned boards and curated recipes | MATCH | fetch/__init__.py:16-30 | X4 | Code matches. The direction lists LinkedIn as an unselected candidate, not a never (dir:188-189). |
| F8 | 169-172 | The discovery feed reads the SimplifyJobs listings.json file and fetches each JD from the official board | MATCH | config.py:48; run.py:244-268 | X6 ok | |
| F9 | 173-174 | Non-goal: "No mandatory model or notification service"; optional assistance and MCP workflows depend on selected services | DIFFERS | dir:164, 169-170; docs/SPEC.md:106-107 | N8, N5 | Implies an optional notification service. SPEC:106-107 says there is no notification stage, and grep finds no notify code. |
| F10 | 175-177 | Non-goal: no required provider or GPU; "Optional model stages require a supported configured backend" | DIFFERS | dir:60-62, 169-170; screen_providers.py:75 | N8 | Code has backend `none` and `--fetch-only`: code agrees with SPEC, both break N8. |
| F11 | 178 | The worker issues no schema DDL | MATCH | grep for CREATE/ALTER/DROP TABLE in apps/worker/ats_worker: none | | |

## docs/SPEC.md section 5 (lines 182-224): system overview

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| G1 | 189-196 | Phase 1: watchlist (DB) -> fetch (9 watchlist platform adapters + custom/browser); feed -> resolve -> fetch; -> screen | DIFFERS | config.py:35-36; run.py:303-311, 327-349; pipeline.py:742 | N8 | Counts match. The diagram ends at the screen: no triage stage, no confirmation gate. |
| G2 | 192 | Per-listing detail sources: Oracle/Jobvite | MATCH | fetch/__init__.py:28-29, 67 | | |
| G3 | 193-194 | Unresolvable URL -> feed_unresolved; both paths dedup on source + id | MATCH | pipeline.py:187-192; db.py:62 | | Detail belongs to the section 7.1 zone. |
| G4 | 198-201 | Phase 2 "Triage & tracking": Discovered Jobs tab -> review JD + match analysis -> apply by hand -> Mark Applied | DIFFERS | web/src/components/AppShell.tsx:8; web/src/components/JobDetailModal.tsx:36-38, 211 | N1 (vocabulary) | No match analysis is rendered. The nav label is "Jobs". "Triage" here means the human; elsewhere it is the model stage. |
| G5 | 204-208 | Two ingestion paths into job_postings; the feed is a transport, never a source | MATCH | run.py:235-269 | | |
| G6 | 210-213 | fetch.prefilter_postings applies title_include, title_exclude and max_age_days at fetch | MATCH | fetch/__init__.py:149; run.py:235-238 | N11 ok | |
| G7 | 213-217 | The deterministic gate runs at fetch; a miss is stored `new` with a requirements result and verdict `discarded` | MATCH | pipeline.py:160, 219-232; screening/engine.py:53 | | Called the "intern/location gate"; `exclude_contract` is a third title rule (config.yaml.example:133). |
| G8 | 210-211, 217 | Fetch-time filtering runs "before either ingestion path ever reaches Ollama" | DIFFERS | run.py:60, 314-317; screen_providers.py:65-77 | | Ollama is one of five backends; the sentence names it as the screen. |
| G9 | 217-220 | The feed runs the same prefilter and the same gate (pipeline._gate_discard) | MATCH | pipeline.py:219; run.py:264-267 | | |
| G10 | 222-224 | A posting moves through a pipeline_status state machine; Mark Applied promotes a posting into an application | DIFFERS | db.py:46-62; web/src/lib/job-actions.ts:379-381; web/src/lib/application-actions.ts:212-213 | | Only `new` and `applied` have writers. State lives in verdict, source_state and overrides (FINDINGS.md 1.1; lead 29). |

## docs/SPEC.md section 6 (lines 228-413): architecture and deployment topology

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| H1 | 233-240 | Diagram: 11 platforms + custom/browser; worker is "fetch -> screen"; Ollama and Codex/Claude as externals | DIFFERS | fetch/__init__.py:16-30; run.py:339-349, 384 | N8 | Platform count matches. Triage and OpenRouter are missing. |
| H2 | 238 | Worker is Python 3.11 with APScheduler | MATCH | pyproject.toml:5; run.py:665-672; requirements.txt:3 | | |
| H3 | 243-245 | Shared SQLite (WAL) at db/applications.db | MATCH | db.py:35; compose:36, 51 | | |
| H4 | 250 | Web is Next.js 14 with Server Actions and the /api/v1 write API | MATCH | web/package.json:25; web/src/app/api/v1/ | | |
| H5 | 251 | "Discovered Jobs tab" -> Mark Applied -> Applications + charts | MATCH | web/src/components/JobsView.tsx:160; web/src/components/JobDetailModal.tsx:254 | | Nav label is "Jobs" (AppShell.tsx:8); the card title is "Discovered Jobs". |
| H6 | 261 | Web runs in service `web`, container `ats-web`; /api/v1 enabled by ATS_API_KEY_READ_WRITE / ATS_API_KEY_READ in the root .env | MATCH | compose:2, 12, 46-49; web/src/lib/api-v1.ts:14-16 | | |
| H7 | 262 | fetch / screen / JEV run on the host via `python -m ats_worker.run`, not containerized | MATCH | compose:129-132 | | Confirms lead 34. Step 1 gap. |
| H8 | 263 | ATS MCP: host stdio process; reads mode=ro + query_only; writes via /api/v1 when ATS_API_KEY is set | MATCH | mcp/read_repository.py:810, 819; mcp/write_client.py:52-58; mcp/server.py:637-639 | | "child of its dedicated tunnel-client user service" is host state. |
| H9 | 264 | Ollama runs on the host, not containerized | MATCH | compose (no ollama service); screen_providers.py:20 | | |
| H10 | 265 | The SQLite db is ./db, bind-mounted into web | MATCH | compose:51 | | |
| H11 | 267-269 | Operator runtime: `--screen-only`, Codex gpt-5.6-luna, medium, `--screen-unlimited`, one worker, `--jev --jev-limit 300 --jev-max-usd 0.10` | UNDECIDABLE | run.py:738-741, 816; unit:73 | | The operator's unit is not in the repo. `--screen-only` is parsed, then read only by the mutual-exclusion check: no effect on the pass (lead confirmed). The shipped example unit runs `--screen-limit 40` with no `--jev`. |
| H12 | 269 | "Quota refresh is disabled in this mode" | DIFFERS | run.py:334-338; screen_providers.py:68; usage.py:378-399 | | With the codex backend every screen pass calls `capture_usage`; no flag or mode disables it. |
| H13 | 270-275 | Runs from a separate deployment checkout; a git-excluded docker-compose.override.yml mounts the original db/; its .env carries ATS_API_KEY_READ_WRITE | UNDECIDABLE-MEASUREMENT | compose:48, 51 | | Host state. The live install itself needs a checkout and two hand-made files. |
| H14 | 275-276 | Legacy rows keep unknown source state until evidence is observed | UNDECIDABLE | - | | Data claim; section 8 zone. |
| H15 | 276-277 | The landing page emits React hydration errors 418/423 before recovering | UNDECIDABLE-MEASUREMENT | web/src/app/page.tsx:1-4 | | Runtime observation; repeated at docs/PROGRESS.md:39-41. |
| H16 | 280-283 | The worker is not containerized because of the Ollama GPU and CLI logins | MATCH | compose:129-132; unit:3-5 | | Rationale the next release must overturn. |
| H17 | 285-286 | The worker sets busy_timeout 5000 ms in db.py:connect | MATCH | db.py:26-36 | | |
| H18 | 286-289 | The web Prisma client sets none; Prisma's default 5000 ms is verified by db-pragma.int.test.ts | MATCH | web/src/lib/db.ts:7; web/src/__tests__/db-pragma.int.test.ts:7-11 | | |
| H19 | 291-294 | The web container runs as the host user via UID/GID build args; the DB is mounted as a directory | MATCH | Dockerfile:37-38, 53; compose:6-10, 51 | | |
| H20 | 294-296 | The worker reaches host Ollama at localhost:11434 | MATCH | screen_providers.py:20, 43; .env.example:4 | | |
| H21 | 298-304 | WSL2 stale bind mount -> SQLITE_CANTOPEN; the trace is in `docker logs ats-web` | UNDECIDABLE-MEASUREMENT | compose:12, 53-56; route.ts:4-9 | | The named container and comments exist. |
| H22 | 306-311 | The cure is `docker compose up -d --force-recreate web`; `make up` does not recreate an unchanged container | UNDECIDABLE-MEASUREMENT | compose:2; Makefile:80-82 | | Service name and target exist. |
| H23 | 312-314 | The same cure applies to `ats-autoheal` | UNDECIDABLE-MEASUREMENT | compose:82-86 | | |
| H24 | 316-318 | GET /api/health runs `SELECT 1 FROM job_postings LIMIT 1`: 200, else 503 | MATCH | route.ts:36-42 | | |
| H25 | 318-320 | Wired to a Docker healthcheck; autoheal watches label autoheal=true through the Docker socket | MATCH | compose:57-64, 84-93 | | |
| H26 | 320-323 | No compose mechanism acts on unhealthy | MATCH | compose:52, 70-74 | | compose has no depends_on. |
| H27 | 325-332 | A restart re-uses the pinned bind source on Docker Desktop / WSL2 (measured 2026-07-28) | UNDECIDABLE-MEASUREMENT | compose:76-83 | | |
| H28 | 334-342 | Recovery leg drilled 2026-07-22; autoheal curing a stale mount is "reasonable and unproven" | UNDECIDABLE-MEASUREMENT | compose:53-56 | | |
| H29 | 344-365 | Probe table measured 2026-07-29: a missing DB file is the only mode the job_postings probe detects | UNDECIDABLE-MEASUREMENT | route.ts:14-31 | | The same table is in the route comment. |
| H30 | 366-368 | A checkout whose schema was never pushed reports unhealthy | MATCH | route.ts:36-42; Dockerfile:62 | | The container never pushes the schema itself: step 1 gap. |
| H31 | 370-379 | The sidecar healthcheck is a socket ping (curl --unix-socket ... /_ping), not pgrep; 30s interval | MATCH | compose:122-127 | | |
| H32 | 381-389 | No entrypoint watchdog; "Details in PROGRESS" | DIFFERS | compose:121; docs/REJECTED.md:26; docs/PROGRESS.md (no "watchdog") | | The record is in REJECTED.md. compose:121 carries the same wrong pointer. |
| H33 | 391-392 | `make health` (invoked by `make up`) polls both containers, fails on a missing healthcheck, waits out web's 40s start_period | MATCH | Makefile:82, 84-127; compose:62 | | |
| H34 | 394-399 | next.config.mjs sets X-Frame-Options DENY, nosniff, Referrer-Policy same-origin and a CSP with unsafe-inline/unsafe-eval on script-src, matcher /:path* | MATCH | web/next.config.mjs:11-22 | | |
| H35 | 405-407 | Stack: TypeScript 5; Python 3.11; Next.js 14 App Router, output standalone; APScheduler; Prisma 6 + SQLite; sqlite3 stdlib with WAL | MATCH | web/package.json:17, 25, 54; web/next.config.mjs:3; db.py:35 | | |
| H36 | 408, 410 | React 18, Tailwind CSS 4, Radix UI; react-hook-form + Zod | MATCH | web/package.json:18-21, 27-29, 33, 51 | | |
| H37 | 409 | Charts: Recharts donut plus hand-rolled SVG heatmap, funnel, Sankey | DIFFERS | web/src/components/ApplicationsTab.tsx:84-103; web/src/components/ActivityTab.tsx:32 | | Heatmap and Sankey are inline SVG, the donut is Recharts. No funnel chart exists. |
| H38 | 411 | External: Ollama HTTP, Codex/Claude CLI subprocesses, any OpenAI-compatible API | DIFFERS | run.py:384 | | OpenRouter (triage) is missing; row 262 of the same section names it. |
| H39 | 412 | Tests: Jest + Testing Library + jest-mock-extended; Playwright e2e; pytest | MATCH | web/package.json:36-49; pyproject.toml:7-14 | | |
| H40 | 413 | Container: Alpine multi-stage, non-root; worker native | MATCH | Dockerfile:4, 7, 14, 27, 53 | | |

## docs/SPEC.md section 10 (lines 2654-2689): design decisions

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| J1 | 2656-2664 | WAL + busy_timeout=5000; the DB is mounted as a directory | MATCH | db.py:35-36; compose:51 | | |
| J2 | 2665-2666 | Prisma owns the schema; the worker issues no DDL; a CI schema-drift guard checks the worker fixture | MATCH | ci.yml:39; tools/check_schema_drift.mjs:14-15 | | Confirms the lead. |
| J3 | 2667-2670 | The UI mutates through Server Actions; /api/v1 exists for MCP only and wraps the same actions; GET /api/health is a probe | MATCH | web/src/lib/api-v1.ts:29-56; route.ts:12 | | `/api/quota` (web/src/app/api/quota/route.ts) is a third route family not named here. |
| J4 | 2671-2675 | The screen defaults to local Ollama qwen3.5:4b with think:false; code decides pass/fail | MATCH | screen_providers.py:66; screening/engine.py:257-261; prompts/screen.txt:2 | | |
| J5 | 2676-2679 | Heatmap, funnel and Sankey are hand-rolled SVG; only the donut uses Recharts | DIFFERS | web/src/components/ApplicationsTab.tsx:84-103; web/src/components/ActivityTab.tsx:32 | | No funnel chart exists (row H37). |
| J6 | 2680-2682 | Fully dependency-injected worker; real wiring only in run.py | MATCH | run.py:1-11 | | Not checked module by module. |
| J7 | 2683-2684 | UID/GID passthrough | MATCH | Dockerfile:37-38, 53 | | |
| J8 | 2685-2689 | Eleven platform adapters use official public endpoints; custom/browser are curated recipes; LinkedIn/Indeed scraping avoided | MATCH | fetch/__init__.py:16-30 | X4 | 11 + 2 registered. |

## docs/SPEC.md section 11 (lines 2693-2770): non-functional requirements

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| K1 | 2695-2699 | resume/, apps/worker/.env, config.yaml, db/ and job_search_profile_*_with_evidence/ are gitignored; only *.example ship | MATCH | .gitignore:1-3, 20-34 | | |
| K2 | 2699-2702 | resume.txt and config.yaml were committed 2026-06-05, untracked 2026-06-08 and purged with git filter-repo | UNDECIDABLE | - | | Purged history cannot be checked from the tree. History narration. |
| K3 | 2703-2706 | One bad posting never aborts a batch; a systemic screen outage circuit-breaks the pass | MATCH | pipeline.py:206-215 | | Breaker detail belongs to the section 9 zone. |
| K4 | 2710-2711 | The local screen runs ~2 s/posting on an 8 GB GPU | UNDECIDABLE-MEASUREMENT | run.py:36-39 | | |
| K5 | 2712 | "The root page is force-dynamic" | DIFFERS | web/src/app/page.tsx:1-4; web/src/app/applications/page.tsx:7; web/src/app/jobs/page.tsx:6 | | The root page is a redirect to /applications; the five tab pages are force-dynamic. |
| K6 | 2713-2714 | The heatmap uses the server's local today; set TZ on the container | MATCH | compose:37-45 | | |
| K7 | 2715-2716 | The JOB text is marked data, not instructions, in the screen prompt | MATCH | prompts/screen.txt:2 | | |
| K8 | 2716-2717 | "secrets live only in the gitignored .env, read by run.py" | DIFFERS | compose:46-49; mcp/write_client.py:55; docs/SETUP.md:151 | | Three more places hold secrets: the root .env (web API keys), the MCP process environment, and ~/.config/ats-mcp/api-key. |
| K9 | 2718-2723 | Slugs are validated at both write boundaries; phenom and workday run is_safe_public_url | MATCH | web/src/lib/watchlist-actions.ts:6; config.py:68-73, 269; fetch/phenom.py:73; fetch/workday.py:51 | | |
| K10 | 2726-2739 | next@14.2.35 advisories; postcss 8.4.31 bundled inside Next; the project's own postcss is patched | MATCH | web/package-lock.json:9294-9295, 9354-9355, 9989-9990 | | Versions match. Advisory content not checked (no network). |
| K11 | 2740-2744 | /api/v1 keys are static bearer secrets from the env, compared in constant time, off unless a key is set | MATCH | web/src/lib/api-v1.ts:10-20 | | |
| K12 | 2745-2749 | autoheal mounts /var/run/docker.sock into willfarrell/autoheal:1.2.0, pinned by mutable tag | MATCH | compose:85, 93 | | "running as root" is the image default; compose sets no user. |
| K13 | 2750-2758 | The SSRF guard is a string check (util.is_safe_public_url); feed/custom re-validate each redirect (util.get_redirect_safe) | MATCH | util.py:100, 132 | | Residual shapes not exercised. |
| K14 | 2759-2762 | "the CLI screen backends run tool-less", so a hostile JD cannot read or exfiltrate | DIFFERS | screening/backends.py:144-152; screening/backends.py:180-184 | | codex: shell tool and web search disabled, read-only sandbox. claude-code: the command is `claude --print --json-schema ... --output-format json` with no tool-restricting flag. Whether the claude CLI offers tools in print mode cannot be settled from this repo; the code does not turn them off. |
| K15 | 2763-2765 | The optional ATS MCP "is stdio-only and exposes no write tool" | DIFFERS | mcp/server.py:387-388, 413-631 | | Ten write tools are registered when ATS_API_KEY is set. Contradicts SPEC:263 and 2844-2846. Confirms lead 43. |
| K16 | 2765-2770 | No per-record authorization; header values and secret URL query values are redacted | MATCH | mcp/read_repository.py:76-80, 573-618 | | |

## docs/SPEC.md section 12 (lines 2774-2858): setup and deployment

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| L1 | 2778-2781 | Section 12 is the authoritative command list; SETUP is the friendlier front door | UNDECIDABLE | docs/SETUP.md:114; docs/SPEC.md:2843 | | A ranking, not a fact. The two disagree on the MCP install (row L18). |
| L2 | 2783-2785 | Prerequisites: Docker + Compose (>= 24); Node 24+; Python 3.11+ | MATCH | ci.yml:33, 63, 92; Dockerfile:4; pyproject.toml:5 | | Confirms the lead. Node is not enforced (no `engines` in web/package.json). No file states a Docker version floor. |
| L3 | 2785-2788 | The screen needs Ollama (local or via OLLAMA_HOST) or one of codex, claude-code, api, none | MATCH | screen_providers.py:65-77 | | |
| L4 | 2790-2791 | `make setup`: web + worker deps, db-push, non-clobbering *.example copies | MATCH | Makefile:22-32 | | It does not install requirements-mcp.txt. The copied config.yaml carries live example values. |
| L5 | 2791-2794 | `make doctor`: one line per prerequisite; non-zero only when worker deps or the DB is missing | MATCH | doctor.py:59-75, 147-166, 197-205 | | |
| L6 | 2800-2801 | Local dev: `cd apps/web && npm install && npx prisma generate && npm run dev`; `npx prisma db push` if the DB is absent | UNDECIDABLE | web/prisma/schema.prisma:8-14; .gitignore:20-21; web/.gitignore:34 | | Not run. `db push` needs DATABASE_URL; no tracked file sets it for local use and no document says to create apps/web/.env. |
| L7 | 2803 | Docker, web only: `UID=$(id -u) GID=$(id -g) docker compose up web --build -d` | DIFFERS | compose:6-10; shell test: `bash -c 'UID=4242 GID=4343 env'` prints "UID: readonly variable" and passes only GID | | In bash the UID prefix is rejected, so compose falls back to 1000. `make up` runs the same line under make's /bin/sh (Makefile:81). |
| L8 | 2806-2807 | `make setup` does deps, db-push and the two config copies | MATCH | Makefile:22-32 | | |
| L9 | 2809-2814 | config.yaml: `companies` with source in the eleven watchlist-capable boards, slug, name; seed-only title_filter and candidate; schedule_hours (24) | MATCH | config.py:35-36, 43, 259-282; config.yaml.example:14-16, 135 | | `companies` is also seed-only (run.py:214-218). |
| L10 | 2815-2819 | .env: OLLAMA_HOST; for api SCREEN_MODEL + SCREEN_API_BASE_URL/KEY; optional OLLAMA_MODEL, SCREEN_BACKEND, SCREEN_MODEL, SCREEN_EFFORT, SCREEN_LIMIT, SCREEN_WORKERS, OLLAMA_NUM_CTX | MATCH | run.py:47-50, 313, 834; screen_providers.py:43, 61-62 | | Also read and not listed: DB_PATH, JEV_BACKEND, OPENROUTER_API_KEY (run.py:47-50, 377). |
| L11 | 2820-2822 | `ollama pull qwen3.5:4b && ollama serve` only for the default backend | MATCH | screen_providers.py:66; run.py:60 | | |
| L12 | 2823-2826 | `docker compose up --build -d` (or `make up`) starts web + autoheal only; run the worker natively with `python -m ats_worker.run` | MATCH | compose:2, 84, 129-132; Makefile:80-82 | | Same UID caveat as L7. Docs say `python`; Makefile:7 says the host ships `python3`. |
| L13 | 2826-2828 | For unattended use install the systemd user unit "(section 6)" | DIFFERS | unit:1-38; doctor.py:121 | | The unit exists. Section 6 has no systemd text, and no document in this zone names the file path (grep). |
| L14 | 2828-2831 | The daemon needs apscheduler from requirements.txt, which requirements-dev.txt omits; doctor flags it on `daemon dep` | MATCH | requirements.txt:3; requirements-dev.txt; doctor.py:93-105 | | |
| L15 | 2831-2838 | No pass at launch; wall-clock slots every schedule_hours; `--run-now` for one now; prints a `[schedule] passes at ...` line | MATCH | run.py:942-947, 672, 711-712; config.py:202-214 | | |
| L16 | 2839-2840 | The timezone comes from tzlocal; TZ= is the override | UNDECIDABLE | run.py:706-712; unit:89-93 | | APScheduler behavior, not repo code. |
| L17 | 2842-2846 | MCP server: stdio child, `python -m ats_worker.mcp` from apps/worker; reads ATS_DB_PATH read-only; writes via /api/v1 only with ATS_API_KEY | MATCH | mcp/__main__.py:1-5; mcp/read_repository.py:799-801, 810; mcp/write_client.py:52-58 | | |
| L18 | 2843 | The install is `pip install -r requirements-mcp.txt` and `make db-push` | DIFFERS | requirements-mcp.txt:2; mcp/write_client.py:12; mcp/server.py:140; docs/SETUP.md:114 | | requirements-mcp.txt holds only `mcp`. The server imports `requests` at load and the worker fetch package on add_source. SETUP:114 installs both files. |
| L19 | 2846-2848 | No user authentication of its own; client steps are in SETUP Path D | MATCH | docs/SETUP.md:101-175 | | |
| L20 | 2850-2852 | One-off pass: `python -m ats_worker.run --once`; defaults config.yaml and .env in the cwd; `--config` / `--env` override | MATCH | run.py:730, 752-753 | | A missing config.yaml fails with "config root must be a mapping" (config.py:166-176). |
| L21 | 2854-2855 | ./db -> /data; the web reads DATABASE_URL=file:/data/applications.db | MATCH | compose:36, 51 | | |
| L22 | 2855-2857 | The worker defaults to DB_PATH=../web/prisma/applications.db, "a symlink onto the same db/applications.db" | DIFFERS | run.py:754-757; `git ls-files apps/web/prisma` (5 files, no applications.db); .gitignore:1; .claude/skills/onboard-me/scripts/set_categories.py:32-33 | | The default path matches. The symlink is untracked, ignored, and created by no Makefile target or documented step. set_categories.py calls it "may-not-exist". |

## docs/SPEC.md section 13 (lines 2862-2902): testing and quality

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| M1 | 2868-2870 | make test = both suites; test-web = Jest; test-worker = pytest | MATCH | Makefile:46-52 | | |
| M2 | 2871 | make test-integration = worker `-m integration` + web `npm run test:integration` | MATCH | Makefile:54-56; web/package.json:11 | | |
| M3 | 2872 | make test-e2e = Playwright (builds web, seeds a throwaway DB) | MATCH | Makefile:58-59; web/playwright.config.ts:27-33 | | |
| M4 | 2873 | make test-coverage = both suites with coverage gates | MATCH | Makefile:61-63; pyproject.toml:28; web/jest.all.config.ts:25-27 | | pyproject.toml:24-26 says the worker total falls below 84 without requirements-mcp.txt, which `make setup` does not install. |
| M5 | 2874 | make check-schema fails if the worker SQL fixture drifts from schema.prisma | MATCH | Makefile:68-69; tools/check_schema_drift.mjs:47-59 | | |
| M6 | 2875 | make eval-screen: gate is zero false disqualification on any of K=3 draws; recall and flips reported, not gated; `--selftest`; SCREEN_BACKEND A/B | MATCH | Makefile:65-66; apps/worker/tools/screen_eval.py:47, 153-164, 171-179, 381 | | |
| M7 | 2875 | "83 rows / 249 calls on local Ollama, free, ~10 min"; the corpus is gitignored | UNDECIDABLE-MEASUREMENT | apps/worker/tools/screen_eval.py:48; .gitignore:43 | | apps/worker/README.md:115 and docs/SCORING.md:674 cite a 103-row evaluation. |
| M8 | 2876-2877 | make db-push syncs the Prisma schema; make up / make down | MATCH | Makefile:74-75, 80-82, 129-130 | | |
| M9 | 2879-2882 | Web: Jest unit, integration over a throwaway SQLite, merged coverage (jest.all.config.ts); Playwright e2e gated in CI | MATCH | web/jest.config.ts:19-30; web/jest.integration.config.ts:8-19; web/jest.all.config.ts:8-28; ci.yml:77-84 | | Confirms the lead: web thresholds are statements 58, branches 78, functions 52, lines 58. |
| M10 | 2883-2886 | Worker: pytest, dependency-injected; `integration` marker; coverage floor fail_under = 84 in pyproject.toml, read by make test-coverage and CI | MATCH | pyproject.toml:11-13, 28; ci.yml:67-69; Makefile:62 | | Confirms the lead. |
| M11 | 2887-2889 | CI runs both suites on push / PR / nightly with coverage gates, web lint + prisma generate, the schema-drift and privacy guards, and a gated e2e job | MATCH | ci.yml:3-11, 36-44, 66-69, 77-84 | | Push trigger is `main` only. CI calls the two scripts directly, not the make targets. |
| M12 | 2890-2892 | Schema-drift guard tools/check_schema_drift.mjs compares the worker fixture with schema.prisma | MATCH | tools/check_schema_drift.mjs:14-15 | | Names only; type drift is left to a pytest guard (lines 6-7). |
| M13 | 2893-2902 | Privacy guard tools/check_privacy.mjs denies .env and suffixed variants, config.yaml, db/ and *.db, resume/, eval/, resumes/, profile archives; `--self-test`; CI runs both | MATCH | tools/check_privacy.mjs:16-29, 37-63; ci.yml:41; Makefile:71-72 | | The guard also denies apps/worker/quant_job_boards.txt (line 27), not listed in SPEC. |

## docs/SPEC.md section 14 (lines 2906-2919): references

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| N1 | 2908-2916 | The linked documents exist | MATCH | git ls-files docs CHANGELOG.md CONTRIBUTING.md apps/web/README.md apps/worker/README.md | | |
| N2 | 2917-2919 | Code anchors: schema.prisma, constants.ts, lib/*-actions.ts, pipeline.py, run.py | MATCH | git ls-files apps/web/prisma apps/web/src/lib apps/worker/ats_worker | | |

## CONTRIBUTING.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| U1 | 8-9 | Two services: web (Next.js 14, Prisma, SQLite); worker (Python 3.11, pytest), "the semi-automated pipeline worker" | MATCH | web/package.json:25; pyproject.toml:5 | | Legacy label. The MCP server is not mentioned. |
| U2 | 17-20 | Node.js 24+, Python 3.11+; optionally Docker and a screen backend | MATCH | ci.yml:33, 63 | | |
| U3 | 25-27 | make install (web deps); make db-push; make dev | MATCH | Makefile:19-20, 37-38, 74-75 | | Same DATABASE_URL gap as R22. |
| U4 | 30-32 | `make help` lists every target | MATCH | Makefile:15-17 | | Every target carries a `##` comment. |
| U5 | 37-39 | make test, make test-web, make test-worker | MATCH | Makefile:46-52 | | No step in this file installs the worker test deps; only `make setup` does (Makefile:23). |
| U6 | 42-44 | The worker suite is fully dependency-injected; no network or keys | MATCH | ci.yml:66-69 | | CI installs only the dev and mcp requirement files. Not run here. |
| U7 | 46-48 | CI runs on every PR, on pushes to main, nightly; not on feature-branch pushes | MATCH | ci.yml:3-11 | | |
| U8 | 52-59 | `make lint`; worker wiring only in run.py; Prisma owns the schema | MATCH | Makefile:43-44; ci.yml:42 | | |
| U9 | 60-61 | Commits: short imperative subject, optional `type(scope):` prefix | MATCH | git log origin/main (recent subjects) | | DEVELOPMENT.md:104 does not say optional. |
| U10 | 63-68 | New runtime imports must be mirrored into requirements-dev.txt | MATCH | requirements.txt; requirements-dev.txt | | Same pins in both. |
| U11 | 72-78 | main is the only long-lived branch; branch prefixes feat/ fix/ docs/ chore/; `gh pr create --fill --base main` | UNDECIDABLE | git status (branch `worktree-positioning-revision`) | | A convention. The current worktree branch uses none of the listed prefixes. |
| U12 | 80-85 | A repository rule rejects direct pushes to main; squash merge; CI (Web + Worker) required; force-push blocked | UNDECIDABLE | ci.yml:24, 53 | | GitHub settings are not in the repo. The two job names exist. |
| U13 | 90-93 | Release: move [Unreleased] to a version section; bump apps/web/package.json and apps/worker/pyproject.toml; tag | MATCH | CHANGELOG.md:8; web/package.json:3; pyproject.toml:3 | | |
| U14 | 97-98 | Under resume/ only README.md, resume.txt.example and personal_profile.txt.example are tracked | MATCH | git ls-files apps/worker/resume | | |
| U15 | 101-104 | `cp resume/resume.txt.example resume/resume.txt` | MATCH | apps/worker/resume/resume.txt.example | | The worker reads neither file (apps/worker/resume/README.md:7). |
| U16 | 106-107 | resume/README.md covers targeted versions, the optional profile file "and the JEV packs" | DIFFERS | apps/worker/resume/README.md:17; config.yaml.example:147-152; docs/SETUP.md:67-68 | | README.md:17 does list `jev/`, but that directory is a legacy one-time seed; triage uses the profile and the committed default packs. |
| U17 | 109-110 | .env, resume/ and db/ are gitignored | MATCH | .gitignore:1-3, 20, 31 | | |

## SECURITY.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| V1 | 5-8 | Single-user, self-hosted; the web binds 127.0.0.1 in docker-compose.yml | MATCH | compose:30 | | WEB_BIND can change the address (compose:18-24). |
| V2 | 8-10 | The UI has no authentication layer | MATCH | compose:14-16 | | |
| V3 | 10-13 | /api/v1 requires a bearer key and answers 503 when neither key is set | MATCH | web/src/lib/api-v1.ts:13-25 | | |
| V4 | 18-21 | The worker runs natively; talks to board APIs, Ollama, "an optional CLI/API screen backend", OpenRouter "for the optional JEV filter" | MATCH | compose:129-132; .gitignore:20-25 | N8 | |
| V5 | 23-24 | MCP: local stdio, SQLite mode=ro + query_only, no listener | MATCH | mcp/read_repository.py:810, 819; mcp/server.py:637-639 | | |
| V6 | 25-27 | "Its write tools (log an application, update status/notes)" call /api/v1 with ATS_API_KEY and are not offered without it | DIFFERS | mcp/server.py:464-472, 490-611, 137-142 | | Understated. Write tools also override a verdict, set the candidate profile, add and remove sources and link applications. add_source makes an outbound board fetch from the MCP process. |
| V7 | 27-34 | Through the tunnel, ChatGPT users can read records; the MCP redacts recipe header values and secret URL query values and marks text untrusted | MATCH | mcp/read_repository.py:76-80, 573-618; mcp/server.py:60-63 | | |
| V8 | 38-44 | Private advisory flow and issue link | UNDECIDABLE | - | | External URLs. |
| V9 | 59-62 | Accepted risks are in SPEC section 11 and "cover" four items | DIFFERS | docs/SPEC.md:2726, 2740, 2745, 2750, 2759, 2763 | | SPEC lists six. The static /api/v1 keys and the MCP-over-tunnel data flow are missing here. |
| V10 | 64-65 | Closable items are tracked at BACKLOG.md#relevant-to-the-sourcetool-product | MATCH | docs/BACKLOG.md:9 | | |
| V11 | 69-71 | Only the latest commit on main is supported | UNDECIDABLE | - | | Policy. |

## docs/DEVELOPMENT.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| X1 | 6-7 | `make help` lists every command the gates use; CI runs the same gates, so local green is about CI green | DIFFERS | ci.yml:66; Makefile:23; pyproject.toml:24-26 | | CI installs requirements-mcp.txt; `make setup` does not, and pyproject.toml says the coverage total then falls below the floor. |
| X2 | 17-19 | Boot: read SPEC, PROGRESS and PRINCIPLES before touching anything | DIFFERS | CLAUDE.md:11-13; .claude/skills/session-boot/SKILL.md:15-16 | | CLAUDE.md makes only PROGRESS "In flight" unconditional; the skill says SPEC is too big to read whole. |
| X3 | 27 | Maintenance work closes "the matching (no test) row" in SPEC section 9 | GONE | docs/SPEC.md:2537 | | No traceability row carries the marker. |
| X4 | 32-34 | A spec is approved only when its Status header line says so | MATCH | dir:3 | | |
| X5 | 44-47 | Specs go to docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md; plans to docs/superpowers/plans/ | MATCH | git ls-files docs/superpowers (4 spec files) | | No plans/ directory is tracked; two of four specs do not end in `-design.md`. |
| X6 | 48-51 | A spec or plan is deleted in the PR that lands its work | DIFFERS | docs/DEVELOPMENT.md:100-103; docs/superpowers/specs/2026-11-20-candidate-profile-design.md; docs/PROGRESS.md:11-14 | | Lines 100-103 say to mark it `shipped <date>` instead. The candidate-profile spec is still tracked with all four slices merged. |
| X7 | 55-61 | Test-first; worker modules pure; web mutations through Server Actions; worker issues no DDL | MATCH | run.py:1-11 | | Conventions. |
| X8 | 72 | Worker code: `make test-worker`; logic changes also `make test-coverage` (floor in pyproject.toml) | MATCH | Makefile:51-52, 61-63; pyproject.toml:28 | | See X1 for the requirements-mcp gap. |
| X9 | 73-76 | Web: `make test-web` + `make lint`; cross-service: `make test-integration`; schema: `make check-schema`; UI: `make test-e2e` | MATCH | Makefile:43-59, 68-69 | | |
| X10 | 75 | Back up db/applications.db before destructive schema changes (no migration history) | MATCH | git ls-files apps/web/prisma (no migrations directory) | | |
| X11 | 100-103 | Close a spec by moving its Status header to `shipped <date>` | DIFFERS | CLAUDE.md:49; docs/DEVELOPMENT.md:48-51 | | CLAUDE.md forbids SHIPPED markers; lines 48-51 say delete it. |
| X12 | 104 | Commit style: short imperative subject, `type(scope):` prefix | MATCH | git log origin/main | | |
| X13 | 109-110 | Never commit resume/, .env, config.yaml, db/ (PRINCIPLES #12) | MATCH | docs/PRINCIPLES.md:148; tools/check_privacy.mjs:16-27 | | |
| X14 | 127-132 | One branch per unit, named feat/ fix/ docs/ chore/ + topic, claimed by a PROGRESS In-flight entry | UNDECIDABLE | git status (branch `worktree-positioning-revision`) | | A convention; see U11. |
| X15 | 136-138 | Everything goes through a PR; a repository rule rejects a direct push to main | UNDECIDABLE | - | | GitHub setting. |
| X16 | 169 | A session may merge its own PR with CI green and a passing fresh-subagent review | DIFFERS | docs/DEVELOPMENT.md:222-224 | | Line 222 says "Do not self-merge or deploy"; line 224 allows merge again. |
| X17 | 195-196 | Treat review findings as the `superpowers:receiving-code-review` skill does | UNDECIDABLE | .claude/skills (three skills, none by that name) | | An external plugin, not in the repo. |
| X18 | 234 | Kickoff template: read SPEC, PROGRESS, PRINCIPLES, then follow DEVELOPMENT | DIFFERS | CLAUDE.md:11-13 | | Same conflict as X2. |

## apps/worker/README.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| W1 | 4-7 | On a schedule it fetches postings and screens each against hard requirements (degree, work authorization, clearance, location, internships; Ollama by default) | MATCH | run.py:60, 235-239, 313-333; config.yaml.example:128-133 | | `exclude_contract` is a sixth field. |
| W2 | 7 | "optionally followed by the JEV keep/skip filter (`--jev`)" | MATCH | run.py:327, 781 | N8 | Code agrees. |
| W3 | 10-13 | Diagram: fetch -> screen | DIFFERS | run.py:339-349 | N8 | Triage is absent. |
| W4 | 15-16 | Postings live in job_postings; Prisma owns the schema | MATCH | db.py:46-62 | | |
| W5 | 20-25 | "11 watchlist-capable sources are registered in fetch/ADAPTERS"; oracle and jobvite are feed-resolution-only | MATCH | config.py:35-36; fetch/__init__.py:16-30 | | The count is right: nine platforms plus custom and browser. ADAPTERS registers 13; the list of 11 is `config.VALID_SOURCES`. |
| W6 | 22-23, 27 | custom/browser are driven by "a declarative recipe in config.yaml"; sources are "Set per company in config.yaml" | DIFFERS | config.py:7-10; run.py:214-219; config.yaml.example:9-13 | | The watchlist and its recipes live in the DB table watched_companies. config.yaml `companies` is a seed read only while the table is empty. |
| W7 | 31-39 | Public API shapes and slug forms for greenhouse, lever, ashby, workday, pinpoint | MATCH | fetch/greenhouse.py:13; fetch/lever.py:13; fetch/ashby.py:13; fetch/pinpoint.py:15; fetch/workday.py:25 | | |
| W8 | 41-43 | Adding a company is a watchlist row; onboard-board tries platform, custom, browser; MCP add_source adds known-ATS boards after one fetch | MATCH | mcp/server.py:575-605; .claude/skills/onboard-board/SKILL.md | | Contradicts W6. |
| W9 | 45-58 | New-adapter steps name ADAPTERS, RECIPE_SOURCES, STUB_GATE_SOURCES, STUB_GATE_NOW_SOURCES, config.VALID_SOURCES, constants.ts, resolve_url, resolve_board, board-url.ts, board-url-cases.json | MATCH | fetch/__init__.py:16, 34, 44, 63; config.py:35; web/src/lib/constants.ts:66, 83; feed/resolve.py:84, 134; apps/worker/tests/fixtures/board-url-cases.json | | |
| W10 | 60 | test_source_enums_sync.py fails CI if the source lists in steps 2, 3 and 6 disagree | MATCH | apps/worker/tests/test_source_enums_sync.py:34-44, 98-109 | | |
| W11 | 66-71 | config.yaml is the "company list + schedule" and an optional one-time profile seed; afterwards the DB row is read | DIFFERS | run.py:214-218, 447-462 | | The profile half matches. The company list is also only a seed. |
| W12 | 72-73 | Copy .env.example to .env and set OLLAMA_HOST or another SCREEN_BACKEND | MATCH | .env.example:1-22 | | |
| W13 | 77-85 | Runs natively; `ollama pull qwen3.5:4b`; `pip install -r requirements.txt`; `--once`, daemon with no pass at launch, `--run-now` | MATCH | screen_providers.py:66; run.py:730-734, 942-947 | | |
| W14 | 87-90 | `docker compose up` only starts the web stack | MATCH | compose:2, 84, 129-132 | | |
| W15 | 94-95 | Every pass fetches, runs the screen and records the result in job_screenings; `--screen-only` is an accepted alias | MATCH | run.py:738-741; db.py:498-518 | | The only zone document that states the alias correctly. |
| W16 | 95-97 | "Successful results are cached until an explicit one-shot re-screen" | GONE | run.py:729-796 | | No re-screen flag exists in the parser; a completed result is never re-queued (db.py:407-411). Lead 32. |
| W17 | 97 | Codex selection defaults to Luna at medium | MATCH | screen_providers.py:68; run.py:188 | | |
| W18 | 99-101 | `make db-push` adds the job_screenings table; the worker issues no DDL | MATCH | Makefile:74-75 | | |
| W19 | 104-113 | Default cap 40 provider calls; `--screen-unlimited` is mutually exclusive with `--screen-limit`; zero is invalid | MATCH | run.py:774-780, 828-838 | | |
| W20 | 115-118 | A 103-row evaluation measured Luna at zero false disqualifications against seven for qwen3.5:4b | UNDECIDABLE-MEASUREMENT | .gitignore:43 | | Corpus is gitignored. SPEC:2875 says 83 rows. |
| W21 | 122-127 | `python -m ats_worker.mcp` after `pip install -r requirements-mcp.txt`; read tools over read-only SQLite; write tools via /api/v1 with ATS_API_KEY | DIFFERS | requirements-mcp.txt:2; mcp/write_client.py:12; docs/SETUP.md:114 | | Behavior matches. The install line omits requirements.txt (row L18). |
| W22 | 131-135 | Module map: run.py, doctor.py, mcp/, fetch/, feed/, screening/, jev.py "via ranking/", pipeline.py | MATCH | git ls-files apps/worker/ats_worker; jev.py:30 | N3 ok | The import is real. `ranking/native.py` only validates packs and responses; it computes no order. |
| W23 | 136-140 | profile.py, migrate_profile.py, triage_packs/, config.py, db.py, util.py, usage.py, source_lifecycle.py, prompts/ | MATCH | git ls-files apps/worker/ats_worker | | migrate_profile.py reads tables no longer in the schema (lead 31). |
| W24 | 141-143 | preselection/ is offline; "Nothing on the production path imports it" | MATCH | grep `preselection` in apps/worker/ats_worker: hits only inside preselection/ | N3 ok | |
| W25 | 148-152 | `python -m pytest` needs no network; install requirements-mcp.txt for MCP protocol tests; CI installs it | MATCH | ci.yml:66; pyproject.toml:24-26 | | |

## apps/web/README.md

| # | Doc line | Claim (paraphrase, <= 25 words) | Status | Evidence (path:line) | N/X | Note |
|---|---|---|---|---|---|---|
| Y1 | 3-5 | The Next.js 14 web app: tracker UI, dashboards, Server Actions, Prisma/SQLite data layer | MATCH | web/package.json:25; web/src/lib/*-actions.ts | | It does not mention the /api/v1 write API or the setup checklist. |
| Y2 | 7-10 | Points to the root README, SETUP and SPEC section 8; Prisma owns the schema | MATCH | docs/SPEC.md:1846 | | |
| Y3 | 14-19 | Quick start: npm install; npx prisma generate; npx prisma db push; npm run dev | UNDECIDABLE | web/prisma/schema.prisma:8-14; web/.gitignore:34 | | Not run. Needs DATABASE_URL, which nothing tracked supplies. |
| Y4 | 25-29 | Scripts: dev, build, start, lint, test | MATCH | web/package.json:6-10 | | Omits test:integration, test:coverage, test:e2e (web/package.json:11-13). |

---

## Contradictions

Inside one document, or between documents. Code is cited where it settles the point.

| # | Side A | Side B | What the code does |
|---|---|---|---|
| CX1 | docs/SPEC.md:2764-2765: the MCP "exposes no write tool" | docs/SPEC.md:263, 2844-2846; SECURITY.md:25-27; docs/SETUP.md:103-106; README.md:28-30: write tools with a key | 10 write tools behind ATS_API_KEY (mcp/server.py:387-388, 413-631) |
| CX2 | README.md:31-32: "the web shows the watchlist and activity read-only"; config.yaml.example:9-13: "shown read-only in the web app's Sources tab" | docs/SETUP.md:187: manage it in the web Sources tab; docs/SPEC.md:36-37: Sources add/remove shipped | The web adds and removes boards (web/src/components/SourcesTab.tsx:111-117, 225-226) |
| CX3 | apps/worker/README.md:22-23, 27, 66: recipes and companies are set in config.yaml | apps/worker/README.md:41: "Adding a company is a watchlist row, not code"; docs/SETUP.md:187 | DB-owned; the file seeds an empty table only (config.py:7-10; run.py:214-218) |
| CX4 | docs/SETUP.md:65-68: triage reads the profile, "nothing else to set up" | docs/SETUP.md:86-87: "State your years of experience in `yoe-context.txt`" | Years come from the profile's experience rows (profile.py:163-168) |
| CX5 | README.md:70-75; docs/SETUP.md:50-56; docs/SPEC.md:143, 267: `--screen-only` as a standalone mode | apps/worker/README.md:94-95: "`--screen-only` is an accepted alias" | No effect on the pass (run.py:738-741, 816) |
| CX6 | docs/SETUP.md:114: install requirements.txt and requirements-mcp.txt | docs/SPEC.md:2842-2843; apps/worker/README.md:122: requirements-mcp.txt alone | The server imports `requests` at load (mcp/write_client.py:12); requirements-mcp.txt holds only `mcp` |
| CX7 | Every command in README.md:64, 73; docs/SETUP.md:41, 54, 79-80, 114-115; docs/SPEC.md:2826, 2842, 2851; apps/worker/README.md:82-84 uses `python` | Makefile:7: "the host ships python3, not a bare `python`"; web/templates/mcp/claude-code.txt:10 and codex.txt:10 use `python3`; unit:73 uses /usr/bin/python3; run.py:370 prints `python3` | Makefile targets all run `python3` |
| CX8 | docs/DEVELOPMENT.md:17-19, 234: read SPEC, PROGRESS and PRINCIPLES before touching anything | CLAUDE.md:11-13; .claude/skills/session-boot/SKILL.md:15-16: only PROGRESS "In flight" is unconditional; SPEC is too big to read whole | - |
| CX9 | docs/DEVELOPMENT.md:48-51: a spec is deleted in the PR that lands its work | docs/DEVELOPMENT.md:100-103: move its Status header to `shipped <date>`; CLAUDE.md:49: no SHIPPED markers | The candidate-profile spec is still tracked with its slices merged |
| CX10 | docs/DEVELOPMENT.md:169: merge your own PR after CI and a fresh-subagent review | docs/DEVELOPMENT.md:222: "Do not self-merge or deploy"; docs/DEVELOPMENT.md:223-224: green CI plus that review allows merge | - |
| CX11 | CONTRIBUTING.md:60-61: `type(scope):` prefix is optional | docs/DEVELOPMENT.md:104: the prefix is the commit style | - |
| CX12 | docs/SPEC.md:389 and compose:121: watchdog "Details in PROGRESS" | docs/REJECTED.md:26 holds the record; docs/PROGRESS.md has none | - |
| CX13 | docs/SPEC.md:2827: the systemd user unit "(section 6)" | docs/SPEC.md:228-413 has no systemd text | The unit is deploy/ats-worker.service.example, named only by doctor.py:121 |
| CX14 | SECURITY.md:60-62: four accepted residuals | docs/SPEC.md:2724-2770: six | - |
| CX15 | docs/SPEC.md:2875: screen eval is "83 rows / 249 calls" | apps/worker/README.md:115; docs/SCORING.md:674: a "103-row" evaluation | Corpus is gitignored (.gitignore:43); neither figure is checkable |
| CX16 | docs/SPEC.md:159-160 (Contract), 280-283: the worker is a native command by design | docs/ROADMAP.md:20; dir:30-31: `docker compose up` starts everything | No worker service (compose:129-132) |
| CX17 | docs/SPEC.md:166, 2687-2688: LinkedIn scraping is a non-goal | dir:188-189: X4, an unselected exploration candidate | No LinkedIn code |
| CX18 | README.md:16: "AI-led judgment and delivery are the product direction"; README.md:11-12 | docs/SPEC.md:25-27; docs/ROADMAP.md:3-6; dir:60-66 | - |
| CX19 | docs/SPEC.md:198, 254: "triage" is what the human does in the browser | docs/SETUP.md:63; apps/worker/README.md:135: triage is the model keep/skip stage | run.py:327 names the model stage `triage` |
| CX20 | docs/SPEC.md:103-104: a requirement tried during review "discards nothing" | web/src/components/Onboarding.tsx:79-81: "a posting already discarded at fetch stays discarded" | The fetch-time gate writes cuts before confirmation (run.py:202, 235-238; pipeline.py:160) |
| CX21 | .github/PULL_REQUEST_TEMPLATE.md:13-14: checklist is test-web and test-worker | docs/DEVELOPMENT.md:73: web changes also owe `make lint` | CI gates lint (ci.yml:42) |
| CX22 | README.md:87: "11 platform adapters" | apps/worker/README.md:20: "11 watchlist-capable sources" | Both correct for different sets: 9 platforms + oracle + jobvite; 9 platforms + custom + browser (fetch/__init__.py:16-30; config.py:35-36). Not a contradiction; the same number names two sets. |
| CX23 | docs/SPEC.md:29, 106: "the fit scorer is removed", "no fit scorer" | docs/SPEC.md:93, 199: "fit-oriented discovered-job views", "match analysis" | No fit ordering in the web list (web/src/lib/job-actions.ts:140-142) |
| CX24 | docs/SPEC.md:173: no mandatory "notification service" | docs/SPEC.md:106-107: "no notification stage" | No notification code |
| CX25 | docs/DEVELOPMENT.md:127; CONTRIBUTING.md:75: branch prefixes feat/ fix/ docs/ chore/ | git status: this worktree's branch is `worktree-positioning-revision` | Observed practice differs from the rule |

## Would mislead an agent

Claims where trusting the text leads to a wrong command or a wrong change.

1. **Fresh clone, database setup.** README.md:54, docs/SETUP.md:28, CONTRIBUTING.md:25-27,
   apps/web/README.md:14-19 and docs/SPEC.md:2800-2801 give `make db-push` / `npx prisma
   db push` with no precondition. The datasource is `env("DATABASE_URL")`
   (web/prisma/schema.prisma:14); the schema comment expects an `apps/web/.env` and a
   `prisma/applications.db` symlink (web/prisma/schema.prisma:8-9). Neither is tracked,
   created by any Makefile target, or mentioned in any document. Not executed here.
2. **The symlink.** docs/SPEC.md:2855-2857 states the worker's default DB path is a
   symlink onto `db/applications.db`. On a fresh clone it does not exist. If
   `DATABASE_URL=file:./applications.db` is used without it, the host writes
   `apps/web/prisma/applications.db` while the container reads `./db/applications.db`
   (compose:36, 51): two databases.
3. **`--screen-only`.** README.md:70-75, docs/SETUP.md:50-56 and docs/SPEC.md:267 present it
   as "standalone screening". It still fetches every board, runs feeds, expires and ages
   postings out (run.py:235-296, 738-741).
4. **"explicit one-shot re-screen"** (apps/worker/README.md:95-97): no such flag
   (run.py:729-796).
5. **`yoe-context.txt`** (docs/SETUP.md:86-87): editing it changes nothing unless a legacy
   `jev_dir` is seeded into an empty profile (run.py:449).
6. **"Set per company in `config.yaml`"** (apps/worker/README.md:22-27, 66): edits after
   the first seed are ignored (config.py:7-10; run.py:214-218).
7. **"All-jobs inventory"** (docs/SETUP.md:48): the web lists `keep` only
   (web/src/lib/job-actions.ts:179-181). An agent checking a fetch in the web sees a
   fraction of what was stored.
8. **`make setup` then run.** The copied `config.yaml` holds two example boards and a
   filled candidate block (config.yaml.example:15-16, 114-133). A pass run before editing
   seeds both into the DB (run.py:214-218, 447-457), and the fetch-time gate then cuts
   postings with someone else's requirements. README.md:60 calls the files "private config
   templates".
9. **MCP install** (docs/SPEC.md:2843; apps/worker/README.md:122): `requirements-mcp.txt`
   alone does not install `requests` (mcp/write_client.py:12).
10. **`python` versus `python3`** (CX7): on a host without a bare `python` every
    documented worker and MCP command fails as written.
11. **`UID=$(id -u) GID=$(id -g) docker compose up ...`** (docs/SPEC.md:2803, 2823): in
    bash `UID` is read-only, so only GID reaches compose and the image is built for UID
    1000 (compose:9). Use `make up`.
12. **`make test-coverage` after `make setup`** (docs/DEVELOPMENT.md:72): pyproject.toml:24-26
    says the worker total drops below the 84 floor without `requirements-mcp.txt`, which
    Makefile:23 does not install. The failure is unrelated to the change under test.
13. **CONTRIBUTING.md:24-40** goes from `make install` (web deps only) to `make test`
    (both suites); the worker deps are installed only by `make setup` (Makefile:23), which
    the file never mentions.
14. **"(no test) row"** (docs/DEVELOPMENT.md:27; docs/SPEC.md:75-76): no such row exists.
15. **"set preferences and the JEV profile"** (README.md:29-30): there is one tool,
    `set_candidate_profile`.
16. **"Quota refresh is disabled in this mode"** (docs/SPEC.md:269): it runs after every
    codex screen pass (run.py:334-338).
17. **MCP write surface.** docs/SPEC.md:2764-2765 says no write tool; SECURITY.md:25 lists
    applications, status and notes only. A security review that trusts either misses
    profile writes, verdict overrides and source add/remove (mcp/server.py:490-611).
18. **"the CLI screen backends run tool-less"** (docs/SPEC.md:2759-2762): enforced by flags
    for codex only (screening/backends.py:144-152 against 180-184).
19. **"Details in PROGRESS"** (docs/SPEC.md:389; compose:121): the record is
    docs/REJECTED.md:26.
20. **"install the systemd user unit (section 6)"** (docs/SPEC.md:2827): the file is
    deploy/ats-worker.service.example and section 6 does not mention it.
21. **Spec lifecycle and merge authority** (CX9, CX10): an agent following
    docs/DEVELOPMENT.md:100-103 writes a `shipped` marker that CLAUDE.md:49 forbids; one
    following line 222 never merges, one following line 169 does.
22. **"the web shows the watchlist read-only"** (README.md:31-32; config.yaml.example:9-13):
    an agent asked to add a board would go to MCP or build a web control that exists.
23. **"without changing posting lifecycle status"** (docs/SETUP.md:58): the screen settles
    the posting's verdict (db.py:519-522).
24. **SPEC section 4 as Contract.** docs/SPEC.md:72-74 says a disagreement with section 4
    is a code bug. Section 4 requires optional stages (156-157, 173-177) and a native
    worker (159-160). An agent applying the rule would move code away from the direction.
25. **"a requirement tried out during the review discards nothing"** (docs/SPEC.md:103-104):
    new postings fetched in that period are stored `discarded` (pipeline.py:160).
26. **"The root page is force-dynamic"** (docs/SPEC.md:2712): the root is a redirect; the
    setting lives on the five tab pages.
27. **Missing `config.yaml`.** docs/SPEC.md:2851-2852 and apps/worker/README.md:82 give
    `--once` with no note that the file must exist; without it the error is "config root
    must be a mapping" (config.py:166-176), which does not name the cause.

## History narrated outside CHANGELOG.md (line only)

- docs/SPEC.md: 29, 34-38, 106-108, 339-341, 344-347, 362-363, 381-389, 2699-2702,
  2894-2896.
- CONTRIBUTING.md: 66-68.
- docs/DEVELOPMENT.md: 142.
- apps/worker/README.md: 115-118.
- SECURITY.md: 60 ("At the time of writing").
- README.md, docs/SETUP.md, apps/web/README.md: none found.

Dated measurements kept as live qualifiers (allowed by CLAUDE.md): docs/SPEC.md:325, 344.

## Results for the known leads

| Lead | Result | Evidence |
|---|---|---|
| 34: docker-compose.yml has no worker service | Confirmed | compose:129-132; services are `web` (compose:2) and `autoheal` (compose:84) |
| 38: SPEC 28-30 "supported optional assistance", "opt-in"; SPEC 26 has no source qualifier | Confirmed | docs/SPEC.md:26-30 (rows A3, A4, A6) |
| SPEC 141 "Cheap optional assistance" | Confirmed | docs/SPEC.md:141 (row E4) |
| SPEC 166 LinkedIn / Indeed non-goal against X4 | Confirmed as a tension, not a violation | docs/SPEC.md:166; dir:188-189 (row F7) |
| SPEC 267 `--screen-only` | Confirmed: accepted, no effect on the pass; it only takes part in a mutual-exclusion check | run.py:738-741, 816 (row H11) |
| README.md:87 and apps/worker/README.md:20 both say "11" | Both correct, for different sets | fetch/__init__.py:16-30; config.py:35-36 (rows R28, W5) |
| apps/worker/README.md:135 jev.py "via ranking/" | The import is real; the package ranks nothing | jev.py:30; `ranking/native.py` (row W22) |
| README opening: "AI-led judgment and delivery", "optional assistance", Daily Brief in the first paragraph | Confirmed, all three | README.md:9-12, 16 (rows R3, R4, R6) |
| Coverage gates: worker fail_under = 84; web via jest.all.config.ts | Confirmed | pyproject.toml:28; web/jest.all.config.ts:25-27; ci.yml:44, 69 |
| CI runs a schema-drift guard and `make check-privacy` | Confirmed in substance: CI runs both scripts directly, plus the privacy self-test | ci.yml:39, 41 |
| SPEC 2783 prerequisites (Node 24+, Python 3.11+) | Confirmed as what CI and the image use; Node is not enforced | ci.yml:33, 63; Dockerfile:4; pyproject.toml:5 |
| 43 (zone part): "exposes no write tool" | Confirmed wrong | mcp/server.py:413-631 (row K15) |
| 32 (zone part): removed mechanisms still described | Confirmed for README.md:29-30, docs/SETUP.md:86-87, apps/worker/README.md:95-97 | rows R12, T22, W16 |
| 35: fetch-time gate cuts before confirmation | Confirmed from this zone | run.py:202, 235-238; pipeline.py:160 (row C8) |

## Not finished, and limits

- Nothing was executed: `make`, `npm`, `npx`, docker and the test suites were out of
  bounds. Rows R22, T8, L6 and Y3 (the `prisma db push` path on a clean clone) are
  therefore UNDECIDABLE by rule, although the reading points one way.
- Row K14: the claude CLI's default tool exposure in print mode is not in this repo.
- Row L18 / W21: whether the `mcp` package pulls `requests` in transitively was not
  checked (no network).
- SPEC sections 5 and 6 cite many section 7.1 details (stub gates, feed resolution);
  those were checked only as far as the named functions and files exist.
- The eval corpus figures (83 and 103 rows) and all host measurements in SPEC section 6
  were not reproduced, by instruction.

## Counts by status per document

Counted from the tables above by script (303 claim rows).

| Document | Rows | MATCH | DIFFERS | GONE | UNDECIDABLE | UNDECIDABLE-MEASUREMENT |
|---|---|---|---|---|---|---|
| docs/SPEC.md 1-45 (A) | 12 | 7 | 4 | 0 | 0 | 1 |
| docs/SPEC.md 66-84 (B) | 2 | 0 | 1 | 0 | 1 | 0 |
| docs/SPEC.md section 1 (C) | 11 | 9 | 2 | 0 | 0 | 0 |
| docs/SPEC.md section 2 (D) | 2 | 1 | 1 | 0 | 0 | 0 |
| docs/SPEC.md section 3 (E) | 7 | 4 | 2 | 0 | 1 | 0 |
| docs/SPEC.md section 4 (F) | 11 | 8 | 3 | 0 | 0 | 0 |
| docs/SPEC.md section 5 (G) | 10 | 6 | 4 | 0 | 0 | 0 |
| docs/SPEC.md section 6 (H) | 40 | 25 | 5 | 0 | 2 | 8 |
| docs/SPEC.md section 10 (J) | 8 | 7 | 1 | 0 | 0 | 0 |
| docs/SPEC.md section 11 (K) | 16 | 10 | 4 | 0 | 1 | 1 |
| docs/SPEC.md section 12 (L) | 22 | 15 | 4 | 0 | 3 | 0 |
| docs/SPEC.md section 13 (M) | 13 | 12 | 0 | 0 | 0 | 1 |
| docs/SPEC.md section 14 (N) | 2 | 2 | 0 | 0 | 0 | 0 |
| **docs/SPEC.md, zone total** | 156 | 106 | 31 | 0 | 8 | 11 |
| README.md (R) | 33 | 22 | 9 | 1 | 1 | 0 |
| docs/SETUP.md (T) | 39 | 30 | 5 | 2 | 2 | 0 |
| CONTRIBUTING.md (U) | 17 | 14 | 1 | 0 | 2 | 0 |
| SECURITY.md (V) | 11 | 7 | 2 | 0 | 2 | 0 |
| docs/DEVELOPMENT.md (X) | 18 | 8 | 6 | 1 | 3 | 0 |
| apps/worker/README.md (W) | 25 | 19 | 4 | 1 | 0 | 1 |
| apps/web/README.md (Y) | 4 | 3 | 0 | 0 | 1 | 0 |
| **All** | 303 | 209 | 58 | 5 | 19 | 12 |

N/X table: 39 entries (38 violations, 1 X4 tension). Contradictions: 25 entries (CX22 is
a same-number, different-set case, not a contradiction). Would mislead an agent: 27.

A MATCH row can still carry an N tag: it means the document describes what the code
does, and both differ from the direction.

