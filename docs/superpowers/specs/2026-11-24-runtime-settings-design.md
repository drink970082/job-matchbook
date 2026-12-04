# Runtime settings store (#252): design note

Status: forks decided by the operator on 2026-11-25 and 2026-12-03 (items 8, 10-14), by
the audit's DEC-2 (a) and DEC-8 (items 6-7) and by the direction's N13 (item 9); nothing
built. No question stays open.
Parent: epic #251 (write-only keys; precedence DB > flag > default, which replaces the
epic's DB > env > default).
Consumers: #253 (providers), #254 (feeds, browser, interval), #255 (container).

## Today

- `run.main` parses argv once, at startup. Eight env keys become argparse defaults
  (`_ENV_ARGPARSE_KEYS`); the parsed values are closed over by `once()`. A change needs a
  restart.
- `config.yaml` is also loaded once: `feeds`, `enable_browser_sources`, `schedule_hours`.
- Secrets stay in the in-process `env` dict (`PROVIDER_API_KEY` in `providers`,
  `OPENROUTER_API_KEY` in `_run_triage`, which also falls back to `os.environ`). They are not
  promoted to `os.environ`, because the codex CLI inherits it.
- Invalid combinations (`api` without a model, `extract` with `none`) are `parser.error`:
  the process does not start.
- The scheduler builds its trigger once from `schedule_hours`.
- `app_settings` holds one key (`categories`). MCP lists its rows but withholds every value
  whose key is not in `SAFE_SETTING_VALUE_KEYS`.
- `doctor.py` resolves env on its own (`{**os.environ, **.env}`).

## Decided

1. One typed row `runtime_settings` (id = 1, every column nullable, NULL = not set).
2. A separate table `runtime_secrets (name PK, value, base_url, updated_at)`, one row per
   provider (item 10).
3. One pure function, `settings.resolve(row, secrets, args) -> Settings`, called by `run.py`
   at the start of every pass. `doctor` calls the same function.
4. The DB is the only source of these settings: no `config.yaml` layer and no seed. Every
   setting is set in the web (onboarding and Settings), and only there.
5. An invalid combination fails that pass loudly; the daemon stays up.
6. Triage has no `off` value (DEC-2 (a)). A posting that passed the requirements stage
   waits in progress until triage runs; it is neither kept nor hidden.
7. The requirements stage's backend `none` is not offered in the web's settings (DEC-8). It
   remains a flag value for tests and development. A profile with no hard requirement
   still makes no model call: a stage with nothing to check is not an optional stage.
8. One default provider (backend, base URL, model, effort), set once, serves both stages;
   setup is not complete without it. Either stage may set its own provider instead, e.g.
   the triage stage on `openrouter-native`. This replaces DEC-8's "one provider setting
   serves both stages", which gave no stage a provider of its own. A provider slot (the
   default or a stage's) resolves as one unit: a stored backend brings its stored model,
   effort and base URL, never a flag's, so a model never pairs with another layer's
   backend. DB > flag > default picks the slot as a whole, not field by field.
9. One age setting: the maximum posting age, part of the candidate profile's scope (N13).
   There is no evaluation window beside it, and no setting here adds one.
10. Keys are stored per provider, not per stage: two stages on one provider share its key.
11. A provider is its key row. `openrouter-native` and an `api` provider at OpenRouter's
    base URL are one provider and share one key.
12. Caps are optional on both stages: an empty field stores NULL, which is no cap, and the
    worker has no built-in cap default. The settings form pre-fills 40 (requirements stage
    call cap), 300 and $0.10 (triage stage limit and spend cap) as initial values; clearing
    a field stores no cap. This replaces `--screen-unlimited` and the positive-only
    `--triage-limit` / `--triage-spend-cap-usd`.
13. A default provider set neither in the DB nor by a flag fails the pass as
    `settings_invalid`; there is no built-in default backend, so nothing falls back to
    `ollama`.
14. `config.yaml` and the `.env` settings are not a fallback layer: resolution is DB >
    typed flag > default only. A secret key in `.env` is read only for a provider chosen
    by a typed flag, until the web stores keys (#253). An existing install therefore fails
    its passes as `settings_invalid` until the provider is set in the web, and its feeds,
    browser sources and interval take their defaults until they are entered there.

## Forks

### 1. Where the settings live

| Option | For | Against |
|---|---|---|
| A. Typed row, like `candidate_profile` (recommended) | NULL is "not set, fall through"; types and the schema-drift guard; the worker reads it as it reads the profile | a new setting needs `make db-push` |
| B. Keys in `app_settings` | no schema change; MCP already withholds unknown keys | strings to parse and validate on both sides; mixes a web preference (`categories`) with worker input |

A. There are about 15 settings and they change rarely.

### 2. Secrets

Separate table, so no query that reads settings can return one by accident, and it stays out
of MCP's closed `ENTITY_KEYS`. Rules:

- The web selects only `name` and `updated_at` ("set", with a date). Set, replace and clear
  are the only writes. The audit row records the name and the action, never a value.
- **A key belongs to its base URL.** Changing `base_url` clears the stored key. Otherwise
  anyone who can reach the form could point it at their own server and receive the key on
  the next pass.
- The worker reads values into the per-pass `env` dict only, never `os.environ`.
- The keys are plaintext in the SQLite file. Any process that can read `db/` can read them,
  and so can every copy or backup of it. That is the same trust level as `.env` today, but
  a DB file is copied more casually: say so in SETUP.
- No MCP write tool for settings or secrets in this ticket.

### 3. Precedence of CLI flags

The issue calls env and CLI flags "the fallback layer". Taken literally, a hand-run
`--once --provider-backend none` is ignored when the DB names another backend, with a paid
call as the surprise.

Recommended: split the flags.

- Run shape stays CLI only: `--once`, `--run-now`, `--fetch-only`, `--db`, `--config`,
  `--env`, `--refresh-*`, `--import-companies`.
- Settings flags keep working as the fallback layer (DB > flag > default). When a DB
  value overrides a flag that was typed, print one line naming the setting.
- Add `--ignore-db-settings` for measured runs: EVALUATION needs a run whose model is the
  one on the command line.

A systemd unit that passes a flag (the example passes `--requirements-call-cap 40`) then keeps its
value until the web sets one.

Triage is not a switch (Decided 6): `--triage` goes, and triage runs on every pass. With no
stage provider set, the triage stage uses the default provider (`extract`); its own
provider may be any provider, e.g. `openrouter-native`.

### 4. No `config.yaml` layer, no seed

The issue says seed the DB once; the note proposed a `config.yaml` layer instead. Decided:
neither. The settings in scope live only in the DB and are set only in the web, so no
config file holds a second copy. The web shows the effective value and its source from
the last pass record.

### 5. Invalid combinations

Checked at two places with one function: the web refuses to save one; the worker checks
again at the start of the pass. A bad one ends the pass as `failed` with a new closed
category `settings_invalid` naming the setting; nothing is fetched or spent, and the
daemon waits for the next slot. It must not fall back to a default backend silently: a
default could be one the user switched away from.

### 6. Pass interval without a restart

Recommended: the trigger fires hourly and the job returns at once unless
`hour % schedule_hours == 0`. Same wall-clock slots as `cron_hours`, no rescheduling code.
The skipped hours write no pass record. The misfire grace becomes a constant 1800 s.

### 7. What each pass records

`worker_runs.config_json` already records the effective values. Add `sources`:
`{"screen.model": "db", ...}` with `db | flag | default`. No secret and no
base URL query string. This is what #253 reads to show what the last pass used.

## Settings in scope

| Setting | Read today from (not a fallback: Decided 14) | Default |
|---|---|---|
| default provider (both stages): backend, model, effort | `SCREEN_BACKEND`, `SCREEN_MODEL` / `OLLAMA_MODEL`, `SCREEN_EFFORT` | none: set neither in the DB nor by a flag, the pass fails `settings_invalid` (Decided 13) |
| provider base URL | `PROVIDER_API_BASE_URL`, `OLLAMA_HOST` | per provider |
| requirements stage provider | none | unset: the default provider |
| triage stage provider (no `off`) | `JEV_BACKEND` | unset: the default provider (`extract`) |
| requirements stage call cap, workers | `SCREEN_LIMIT` / `--requirements-call-cap`, `SCREEN_WORKERS` | none (no cap; the form pre-fills 40), 1 |
| triage stage limit, spend cap (the spend cap applies only to `openrouter-native`) | `--triage-limit`, `--triage-spend-cap-usd` | none (no cap; the form pre-fills 300 and $0.10) |
| Simplify feed on/off, categories | `config.yaml` | off |
| browser sources | `config.yaml` | off |
| pass interval | `config.yaml` | `config.DEFAULT_SCHEDULE_HOURS` |
| secrets, one per provider | `PROVIDER_API_KEY`, `OPENROUTER_API_KEY` | none |

A hosted triage model is fixed by the packs' measurement; "triage model" in the issue
applies to `extract`, which uses the triage stage's provider's model. Recommend no
separate triage model column until a second one is measured.

The spend cap applies only to `openrouter-native`; with `extract` (which reports no cost)
a stored spend cap is an invalid combination.

`--screen-unlimited` goes: an empty cap is no cap (Decided 12).

## Proof

- Worker: DB beats a typed flag; clearing it falls back to the flag; neither gives the
  default (the issue's acceptance with env replaced by the flag). Two consecutive passes in one process with a DB change between them.
- Leak test: store a sentinel secret, then call every MCP read tool, every web route
  and read action, and dump `audit_log` and `worker_runs`; the sentinel appears nowhere. Also
  assert it is not in `os.environ` during a pass.
- Changing the base URL clears the key.
- An invalid row, and no default provider: pass `failed / settings_invalid`, no
  HTTP call.
- Both stages on one provider read the one stored key; a stage on another provider reads
  that provider's key.

## Size

| Step | Hours |
|---|---|
| Schema, `resolve`, wiring in `run.py` and `doctor` | 4 |
| Scheduler tick, invalid-settings pass, pass-record sources | 2 |
| Web actions (no form: #253 and #254), audit, leak test | 3 |
| Docs | 1 |

About 10 h, so the issue's 1 day holds only if the forms stay in #253 and #254. No data
migration: an existing install sets its provider in the web (Decided 14).
