# worker (ats-worker)

The Python pipeline service of the ATS project — one of two services in this
repo (the other is the [`../web`](../web) app). On a schedule it **fetches**
postings from company ATS boards and **checks** each against your requirements
with rules alone,
then **triages** what is left: one model call per posting (JEV, a CLI, an API or local Ollama) reads the requirements that
need reading (degree, sponsorship, clearance, salary, years) and compares the work with your preferences. Your AI assistant reads the
results over MCP; you apply by hand and record it there or with the web's "Mark Applied".

```
fetch ──► requirements ──► triage
(boards)  (requirements; requirements_verdicts)  (kept/cut; triage_verdicts)
```

Postings live in the `job_postings` table of the SQLite db shared with the
Next.js app. Prisma owns the schema; the worker only reads/writes rows.

## Supported boards

11 watchlist-capable sources are registered in `fetch/ADAPTERS`: the five
detailed below, plus `smartrecruiters`, `workable`, `icims`, `phenom` (same
pattern — a public per-board API) and `custom`/`browser` (generic recipe
executors driven by a declarative recipe stored on the watchlist row, not a fixed
public API). Two more sources, `oracle` and `jobvite`, are feed-resolution-only (no
public list endpoint, so they can't be enumerated as a watchlist company).

Each watchlist row (the web Companies page, MCP `add_source`) names one board. `slug` is
the handle in the board's public URL.

| `source` | Public API | Example slug source |
|----------|------------|---------------------|
| `greenhouse` | `boards-api.greenhouse.io/v1/boards/{slug}/jobs` | `boards.greenhouse.io/acme` → `acme` |
| `lever` | `api.lever.co/v0/postings/{slug}` | `jobs.lever.co/foobar` → `foobar` |
| `ashby` | `api.ashbyhq.com/posting-api/job-board/{slug}` | `jobs.ashbyhq.com/example` → `example` |
| `workday` | CXS list + per-job detail (N+1) | `acme.wd5.myworkdayjobs.com/External_Careers` → `acme/wd5/External_Careers` |
| `pinpoint` | `{slug}.pinpointhq.com/postings.json` | `acme.pinpointhq.com` → `acme` |

Most sources take a single-token `slug`. `workday` packs three parts as
`tenant/datacenter/site` (it does a cheap list call then one detail call per
posting for the description).

**Adding a company is a watchlist row, not code.** Use the `onboard-board` skill: it
tries a known platform, then a plain-HTTP `custom` recipe, then a `browser` recipe.
MCP `add_source` adds known-ATS boards only, after one fetch shows the board lists postings. Write a new adapter only for a platform none of those can read:

1. `fetch/<source>.py` with `SOURCE`, `CAPABILITIES` and `fetch` (lists a board),
   `fetch_one` (one job by id, for a feed-only source), or both. `CAPABILITIES` is the one
   place that says what the adapter can do (`fetch/_capabilities.py` defines each
   capability): whether its list is complete enough to close postings by absence, with the
   reason in a comment, and any optional kwarg its `fetch` takes. `fetch/__init__.py`
   derives its source sets from it.
2. In `fetch/__init__.py`: the `from . import (...)` list, `__all__` and one
   `ADAPTERS` line.
3. If it is watchlist-capable: `config.VALID_SOURCES` (and `RECIPE_SOURCES` if it
   takes a recipe), mirrored in the web's `src/lib/sources.ts`.
4. If the discovery feed should reach it (always, for a feed-only source): a host
   route in `feed/resolve.py:resolve_url`.
5. If it is watchlist-capable and its board URL names the slug: a board shape in
   `feed/resolve.py:resolve_board`, the same in web's `src/lib/board-url.ts`, and a case in
   `tests/fixtures/board-url-cases.json` (both suites run it). onboard-board's `probe.py`
   recognizes and verifies through these, so it needs no edit of its own.
6. A row in the SPEC source-coverage matrix.

`test_source_enums_sync.py` fails CI if the source lists in steps 2, 3 and 6 disagree. An
adapter without `CAPABILITIES`, or with an unknown capability, fails at import, and
`test_capabilities.py` fails if the declaration and the kwargs of `fetch` disagree. A
stub-gated adapter also needs a board there and a line in `test_closure.py`'s `STUB_SEEN`.
Nothing checks that the route of step 4 exists (a feed-only adapter without one is dead
code), or the board shape of step 5 (without it the board's URL is not recognized).

## Inputs (you provide)

1. The web: the watchlist (Companies page), the candidate profile, the AI provider and the
   sources (Settings). The worker reads them from the database at every pass and writes
   none of them; there is no config file. The requirements stage records a verdict per posting in
   `requirements_verdicts` and never deletes one.
2. `.env` — copy `.env.example` → `.env`: `DB_PATH`, which is required. No
   provider, key or cap is read from it or from a flag; there is no default provider.

## Run

The default install runs the worker as the compose `worker` service (`docs/SETUP.md`).
Natively on the host (advanced, and the only path for `codex`/`claude-code`), it needs
Python 3.11+ and the deps, and the schema pushed from the repository root first (SETUP
Path A: `DATABASE_URL` for `apps/web`, then `make db-push`; the worker issues no DDL). A
database from before v2.0.0 must go to v2.0.0 first (SETUP, "Upgrading"): that push would
drop its verdicts. Ollama, if it is your provider, runs on the **host** (it uses the GPU):

```bash
ollama pull qwen3.5:4b && ollama serve   # only for the ollama provider
python3 -m venv .venv && . .venv/bin/activate   # PEP 668: no system-wide pip install
python3 -m pip install -r requirements.txt
cp .env.example .env && echo "DB_PATH=$(cd ../.. && pwd)/db/applications.db" >> .env
python3 -m ats_worker.run --once     # one pass
python3 -m ats_worker.run            # daemon: a pass when due, then every interval
python3 -m ats_worker.run --run-now  # ... a launch pass even after a recent one
```

Without `COMPOSE_PROFILES=worker` in the root `.env`, `docker compose up` starts only the
web stack, so a native worker never runs beside a containerized one. See `docs/SPEC.md`
§6.

## The stages

Every pass fetches. Once the candidate profile is confirmed, it then runs the
requirements stage (`requirements_verdicts`) and triage (`triage_verdicts`). Neither needs a résumé. A
verdict is stored once and nothing re-runs it: a profile change applies to postings
that have none yet, and a changed requirement has those waiting for triage checked again. A provider error is not a verdict, so the posting is retried on a
later pass. The one provider, its model, effort and caps are stored in the web (Settings, AI
provider) and read at the start of every pass. An empty cap is no cap: the pass checks all
eligible work, keeping the provider breaker and the per-DB pass lock.

The expanded 103-row evaluation measured Luna at zero false disqualifications
(30/37 recall, three flips) against six for qwen3.5:4b (31/37, no flips), on degree
and clearance.
That evaluation does not record effort, so medium is not separately
measured. Do not rerun an unchanged evaluation.

The worker hosts no MCP server: the web app serves MCP over HTTP
([SETUP Path D](../../docs/SETUP.md#path-d--ai-assistant-access-mcp), SPEC §7.2).

## Module map

- **Entry points:** `run.py` (pipeline pass / daemon), `doctor.py` (preflight).
- **The daemon:** `schedule.py` (whether a pass is due), `lock.py` (one pass at a time per
  database), `polls.py` (the answers to the web's connection tests and board checks).
- **Pipeline stages:** `fetch/` (board adapters + recipe executors), `feed/`
  (discovery feeds), `scope.py` (the title and age filter), `requirements/` (the requirements stage, the checks of triage's answers, and the language-model adapters), `triage.py`
  (triage, the keep or cut stage; `jev_contract.py` validates JEV's requests and replies),
  orchestrated by `pipeline.py`.
- **Candidate profile:** `profile.py` (the one row every stage reads, derived fields,
  the texts triage sends; the committed questions are in `triage_packs/`),
  `profile_vocabulary.py` (its fixed words, shared with `requirements/`).
- **Shared infrastructure:** `config.py`, `db.py`, `util.py`, `usage.py` (quota
  telemetry), `source_check.py`, `prompts/`, `write_client.py` (the `/api/v1/watchlist` client
  the onboard-board add script uses).

## Tests

```bash
python3 -m pytest       # pure unit tests; no network / Ollama / Codex / Claude needed
```
All external services are dependency-injected, so the suite runs anywhere Python +
pytest exist.
