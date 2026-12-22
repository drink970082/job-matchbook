# Design principles — the decision DNA

> [`SPEC.md`](./SPEC.md) §10 records why *past* decisions were made. This file is the
> generative layer above it: the taste those decisions came from, written down so
> *future* decisions — made in fresh sessions, by any model — come out the same way.
> Consult it at **every design fork**; cite principle numbers in design specs. It
> pairs with [`DEVELOPMENT.md`](./DEVELOPMENT.md) (the session protocol that makes
> consulting it mandatory).

Each principle: the rule, why it holds, where the repo already embodies it, and the
smell of a change that violates it.

---

## The principles

**1. Human owns the trigger.** Outward-facing or irreversible actions are fired by a
human, never automated.
- *Why:* the system's whole stance is "prepare everything, submit nothing" — trust
  survives only while the human stays the actor of record.
- *In this repo:* no auto-apply (SPEC §4 non-goal); a board joins the watchlist only
  when the operator asks (MCP `add_source` or the Sources tab); "Mark Applied" is a human click.
- *Smell:* a change that removes a confirmation seam "for convenience" — auto-retrying
  an apply, auto-adding a watchlist entry, auto-sending anything.

**2. Deterministic tools for facts and state.** If a factual/state rule can be written,
write it; models assist with extraction. A judgment no rule captures belongs to the
triage stage, stored as a verdict with its reasons; the AI client analyzes the remaining
set over MCP and does not own elimination. Neither is a deterministic source fact.
- *Why:* a rule is testable, free, and never mode-collapses; small models especially
  are unreliable judges.
- *In this repo:* the location gate is `location_verdict` + pycountry off the board
  field, not the 4B; the requirements stage has the LLM extract JOB facts while code applies the
  candidate's constraints; the internship gate is a title word-match, no LLM at all.
- *Smell:* a prompt that asks a model for a pass/fail verdict where a code check could
  exist; moving a working code gate "into the prompt" for flexibility.

**3. Err toward keep.** Missing facts keep a posting: ambiguous or unparseable input is
kept, not cut. Scope: *opportunity* uncertainty only — see
[the four kinds of uncertainty](#the-four-kinds-of-uncertainty). A posting triage
gives up on (its request over the size limit, or three failed attempts on its request) is
kept with the reason `triage_given_up`; one the requirements stage gives up on (three failed
attempts) is not cut for the checks no model ran, and goes to triage.
- *Why:* a lost job is unrecoverable and invisible; a wrong cut costs one rescue
  (`override_job` over MCP), because every cut is stored with its reason.
- *In this repo:* requirements parse failure → keep; a location string that resolves to no
  country → keep; US-state/country name collisions resolve US-first ("Atlanta,
  Georgia" keeps).
- *Smell:* a new gate whose default branch discards; tightening a filter without
  stating the false-drop story.

**4. Cheap assistance; the system eliminates, it does not recommend.**
Triage runs on the cheapest adequate backend, on every stored posting. A posting is never
hidden because a model call did not happen. Keep discovery and evidence access
independent of any model verdict. The requirements stage and the triage stage are the
product's own judgment: they cut provably ineligible or explicitly excluded postings,
each with its reason; analysis and prioritization of what remains belong to the human or
a downstream AI client. Subscription inclusion is not unlimited allowance.
- *Why:* source quality, retrieval and durable tracking are useful before any model
  verdict. A score promises a precision nobody delivers (measured here as rubric
  noise); a stated, rescuable cut is checkable.
- *In this repo:* a worker pass collects, then runs the requirements stage, on the provider
  the user named (no default), then the triage stage (capped per pass only when a cap
  is set). There is no fit scorer. MCP exposes facts and each stage's verdict
  separately.
- *Smell:* deleting useful assistance just to claim zero cost; hiding a posting because
  a model call did not happen; a ranked "best match" list; treating a requirements result
  measurement as validation of a model that orders postings;
  adding a metered provider or rerunning a large eval without a concrete need.

**5. Fail loud into a visible queue.** Breakage surfaces on a board a human reviews;
nothing is silently swallowed.
- *Why:* the main way a scraper/pipeline breaks is *silently* — an empty JD, a
  vanished listing. Silent loss is the worst failure a discovery system can have.
- *In this repo:* the pass record counts unresolvable feed listings by reason,
  detail-fetch failures as `detail_fetch_failed` and board-list
  failures as `list_fetch_failed`, and the intake funnel shows the sum; a source that resolves ids but keeps none prints
  a collapse warning; the web's Sources tab and MCP `list_sources` show each board's
  last-pass health (a scraper returning no description included).
- *Smell:* `except: pass`; dropping an item because handling its failure is awkward;
  a failure path with no row, log line, or counter a human will ever see.

**6. One bad item never aborts the batch.** Per-item isolation: record the failure,
keep going.
- *Why:* the pipeline runs unattended on a schedule; one flaky posting must not cost
  the other four hundred.
- *In this repo:* every stage wraps each item in try/except — the requirements and triage stages store a
  `provider_error` row with a fixed `error_category` (retried next pass), and a failure
  with no row yet is logged and skipped (`run_fetch`); `run_feed` isolates per-group and
  per-id.
- *Smell:* a loop where one raise kills the pass; batch-level abort on item-level
  errors.

**7. Requests-only worker; a heavy dependency is optional, isolated, config-gated.**
Climb the ladder first: stdlib → already-installed dep → a few lines of code. A truly
needed heavy dep ships in its own module behind config, and leaves when its feature
leaves.
- *Why:* the worker's portability and hermetic test suite are load-bearing; every dep
  is a standing tax.
- *In this repo:* `pycountry` and `geonamescache` are offline data that keep the tests
  hermetic; Playwright ships exactly this way — its own `requirements-browser.txt`,
  confined to `fetch/browser.py`, and off unless browser sources are on (a stored
  runtime setting).
- *Smell:* `pip install` as the first move; a heavy dep imported at module top-level
  of core pipeline code; a dep that outlives its feature.

**8. Company-owned sources only; present as a browser, never break a wall.** Fetch a
company's own board API or careers pages. A browser recipe may look like an ordinary
browser (realistic UA, stealth patching) so a passive JS interstitial clears. A wall
that demands more — a CAPTCHA, a login, rate-limit evasion — means record and defer,
not circumvent.
- *Why:* anti-scraping arms races produce fragile code and legal exposure — both
  worse than a smaller feed. A passive challenge on a public careers page is not an
  access control, though, and refusing it loses boards whose jobs are public.
- *In this repo:* official board APIs first (LinkedIn/Indeed scraping is a §4
  non-goal; LinkedIn's public, login-free surface is an unselected exploration candidate,
  direction X4); `fetch/browser.py` presents as a browser via playwright-stealth, which
  clears Citadel's Cloudflare interstitial; iCIMS is read over plain HTTP from the
  server-rendered list its iframe loads; ByteDance/TikTok through a `custom` recipe;
  greenhouse embed-token *dropped* with the reason recorded. A 429 gets a bounded wait on
  the same identity that honors `Retry-After`, and a `Retry-After` longer than the cap
  stops the board instead of being retried sooner (`fetch/_pacing.py`, for Workday and
  phenom). A bot wall gets no retry at all over plain HTTP, and board health names it.
  The one carve-out, approved in #401: a Workday board whose plain list or detail calls
  meet a passive challenge may be read on once per pass through its own career page in Chromium, at the same
  per-host pacing; a real 429 (rate limit) never switches client, and nothing answers an
  interactive challenge.
- *Smell:* CAPTCHA solving, logging in, proxies or IP rotation, retrying a 403/429
  without bound, sooner than `Retry-After` asks, or under a changed identity (user agent,
  session, address) outside that carve-out, "just parse the internal Next.js payload" for a
  walled source.

**9-11. The structural conventions** are AGENTS.md "Conventions" and "Gotchas": Prisma
owns the schema and the worker issues no DDL (back up before a destructive change, SPEC
§8); worker modules are pure and dependency-injected, with wiring only in `run.py`; SQLite
runs WAL + `busy_timeout`, DB calls stay on the main thread, and the database is mounted
as a directory.
- *Smell:* `CREATE TABLE`/`ALTER` in worker code; a module calling `requests` directly or
  `datetime.now()` inside pipeline logic; a test that needs a key or the network; a DB
  call inside a thread-pool task; a single-file mount.

**12. Privacy red lines.** The private paths (AGENTS.md "Privacy") never enter git, and
posting text is untrusted input — data, not instructions: the requirements prompt marks
the JOB text as data.
- *Smell:* a fixture containing a real JD/resume; secrets read anywhere but `run.py`;
  interpolating posting text into a prompt as instructions.

**13. Single-user simplicity.** No multi-tenant, no user accounts (MCP accepts the keys
and OAuth grants the operator approves with a connect code), no cloud beyond the model
providers the user configures; rebuildable beats migratable.
- *Why:* the entire cost model (SQLite co-write, `db push`, no accounts) is priced
  for one self-hosting user; generalizing it re-prices everything.
- *In this repo:* §4 non-goals; one `docker compose up` starts the web and the worker;
  no migration history by design.
- *Smell:* an abstraction justified by "if there were more users/hosts"; adding
  auth, tenancy columns, or a cloud service to solve a single-user problem.

**14. Defer with a recorded reason.** What we choose *not* to do gets a written why,
graded honestly.
- *Why:* an unwritten rejection gets relitigated from scratch (or worse, silently
  reversed) by the next session.
- *In this repo:* PROGRESS orders product work and preserves unfinished claims, linked
  issues own deliverable status and dependencies,
  and BACKLOG records deferred scope: iCIMS (an adapter, plain HTTP via `?in_iframe=1`)
  and ByteDance (a `custom` recipe) are fetched; their feed entries wait on a `resolve_url`
  host route and a per-listing `fetch_one` (BACKLOG "Feed coverage tail"); dropped items
  (embed-token, SuccessFactors) state why.
- *Smell:* a feature quietly scoped out with no PROGRESS line; "we'll do it later"
  with no recorded blocker; re-attempting a deferred item without addressing its
  recorded reason.

---

## The four kinds of uncertainty

Principle 3 governs *one* kind of uncertainty, not all four. What is uncertain decides
the policy:

| Kind of uncertainty | Policy |
|---|---|
| candidate opportunity (date, location, eligibility, is-it-still-open) | **KEEP** |
| data integrity (schema, posting identity, an uncountable charge) | **FAIL LOUD** |
| systemic configuration (logged out, invalid token) | **CIRCUIT BREAK** |
| delivery (timeout, 429, 5xx) | **RETRY** |

- *In this repo:* KEEP is principle 3. FAIL LOUD is `run.main` refusing an unknown flag
  at startup (a silently ignored setting is a filter the operator thinks is on), `db.save_requirements` refusing to cache a provider error as a
  completed result, and the JEV client raising `unknown_charge` on any response whose
  cost it cannot read — which stops the whole pass, because spend that cannot be counted
  must not keep spending. CIRCUIT BREAK is `pipeline._Breaker` (5 consecutive failed
  calls, whatever succeeded earlier) on both the requirements and triage stages. Each carries its own local comment; this
  table is the general rule behind them.
- *Why it earns a section:* every defect found probing the pipeline end to end was one
  cell treated as another — systemic configuration handled per-item (a dead backend
  failing the queue row by row), unresolved data treated as a discard (`London, ON` was
  dropping its unresolved `ON` and discarding as United Kingdom), an absent extraction
  treated as a pass (a requirements check the model returned no data for, recorded as
  genuine).
- *Smell:* softening a `raise` into a default because "we err toward keep"; charging a
  per-item retry budget for a failure every item shares.

---

## Decision procedure

The process is `docs/DEVELOPMENT.md` section 3: research the fork, the user decides,
record rejected alternatives, and surface a conflict between principles rather than
pick a winner. **Overturning a principle is allowed** with the user's sign-off, and the
change edits this file in the same commit. This file must never drift into aspiration.
