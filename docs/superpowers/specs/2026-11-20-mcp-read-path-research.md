# MCP read path: tunnel over HTTP, then option A or B (#209)

**Status:** approved 2026-11-20 (option A; scope per section 6; decision 5 open). Gates #257.

Research for epic #256. No code changes. Recommendation: **option A** (MCP server inside
the web app). The tunnel can front a streamable-HTTP server, so A is not blocked.

## 1. Can OpenAI Secure MCP Tunnel front a streamable-HTTP MCP server?

**Yes.**

- OpenAI's guide lists the target as "an MCP server that `tunnel-client` can reach over
  stdio or HTTP", and says "for an HTTP MCP server, use `--mcp-server-url
  https://mcp.internal.example.com/mcp` instead of `--mcp-command`". Streamed SSE
  responses are forwarded.
  <https://developers.openai.com/api/docs/guides/secure-mcp-tunnels>
- The tunnel-client onboarding doc describes `MCP_SERVER_URL` as the setting "for a
  Streamable HTTP MCP endpoint". It also says `Authorization` headers from the connector
  are forwarded to the MCP server origin.
  <https://github.com/openai/tunnel-client/blob/master/docs/onboarding.md>
- The installed `tunnel-client` 0.0.15 ships four samples. Three of them take an HTTP
  target (`sample_mcp_remote_no_auth`, `sample_mcp_with_dcr`,
  `sample_mcp_enterprise_proxy`). `run` has `--mcp.extra-headers` ("Static HTTP headers
  to send to the configured MCP server origin", values `env:VAR` / `file:/path`). That
  flag lets the tunnel itself send `Authorization: Bearer <read key>` from a file, the
  same way today's key file works.

**Empirical test (run locally, no OpenAI account used):**
`tunnel-client dev proxy` runs an in-memory control plane plus the tunnel runtime
entirely on loopback. I put it in front of the real `create_server()` (read tools only)
on a fixture DB, served with SDK 2.3.0 `run(transport="streamable-http")` on
`127.0.0.1`. The DB held one 40,000-character JD. A Python SDK client then went through
the proxy's ingress URL:

| Call (10 runs each) | direct HTTP median | through tunnel proxy median |
|---|---|---|
| `get_ats_overview` | 4.5 ms | 5.9 ms |
| `list_jobs` | 3.2 ms | 4.5 ms |
| `get_job_description` 16k chunk (x3, last 8k) | 2.5-2.7 ms | 4.1-4.2 ms |

`tools/list` returned all 14 read tools of that build, and each chunk had the right length. The tunnel
added about 1.5 ms per call on loopback.

**Not tested:**
- The hosted OpenAI control plane (ChatGPT -> tunnel). It needs a Platform tunnel id
  and a runtime API key on the operator's account.
- The `--mcp.extra-headers` injection.
- A plain `http://` target under `run` (as opposed to `dev proxy`). The docs only show
  `http://127.0.0.1` for the demo stub, so a `doctor --explain` check belongs in #257.

The dev proxy is the vendor's own local integration harness, so it is good evidence
that the transport works. It does not stand in for the hosted path.

## 2. Inventory: MCP tool -> web action

Read from `ats_worker/mcp/server.py` and `read_repository.py` against `apps/web/src/lib/*-actions.ts`
and `app/api/v1`. "Partial" means the web action computes the same rule but is missing
filters or fields, or returns a different shape.

**Read tools (13; registered with or without a write key):**

| MCP tool | Web counterpart | Differences |
|---|---|---|
| `get_ats_overview` | `getActivityStatus` partial | Different counts. MCP: table counts; `pipeline_status` and application status counts with unknown values flagged; screen state per posting; screen outcome counts; effective-status counts (`new`, not closed); verdict counts; the screen backlog; unparseable assessment times; the intake funnel; response time. Web: the last pass and last failure, 24h/7d counts, 7-day spend, aged-out counts, the intake funnel. Shared and pinned by fixtures: the effective-status SQL (`effective-status-cases.json`) and the intake funnel (`lib/intake-funnel.ts`, `intake-funnel-cases.json`). The rest of the overview SQL is Python-only. |
| `list_jobs` | `getJobPostings` partial | Paging: web by offset with a total; MCP by a keyset cursor bound to the filter set, under a first-page id ceiling. Order: web `posted_at DESC, id DESC`; MCP `id DESC`. State: web takes one `stage` (`for_you` = keep, `all`, or one of `JOB_STAGES`: closed first, `other` once a posting left `new`, else the effective status); MCP takes `status` (`shown` hides `new` postings whose effective status is skip or discarded and reports `hidden_count`; `all`; or one status) and a separate `closed` (exclude, only, all). Web has `search`, `searchScope` and `postedSince` (lower bound) only; it has no `source`, `pipeline_status`, `screen_state`, `screen_outcome`, created window, `posted_to`, assessment-time window or `application_id`. Fields: web returns every `job_postings` column by name, `description` and the raw `job_url` included, plus `applied_match` (an unlinked application that matches); MCP omits the description (`description_chars`, `description_is_null`), redacts `job_url`, folds the `source_*` columns into `source_lifecycle`, and adds `status_filter`, `closed_filter` and `traversal`. Both return `screen_summary`, `triage_summary`, `source_lifecycle`, `profile_version` and triage reasons with the override. |
| `get_job` | none (the list row is the detail) | One posting without its description, plus the stored screening row and triage state, model, completion and attempt times, error category and cost. |
| `get_job_description` | none | 16k character chunks (`substr` plus offset, null and empty preserved). |
| `list_applications` | `getApplications` partial | Offset and sort (field, direction) against a keyset cursor. Web has `historicalStatus`; MCP has `applied_from` / `applied_to`. Web returns whole rows, notes included, with linked posting ids; MCP omits notes (`notes_chars`, `notes_is_null`), redacts `application_url` and returns `linked_job_count`. |
| `get_application` | none | One application without its notes, URL redacted, with `linked_job_ids`. |
| `get_application_notes` | none | Chunking, as for the description. |
| `list_application_history` | `getApplicationHistory` partial | Web is unpaginated, newest first; MCP is keyset-paged, oldest first. |
| `list_ats_records` / `get_ats_record` | none | Seven entities with an identifier allowlist, `redact_url` / `_redact_recipe` (header values, secret query keys, malformed-URL keys), the withheld-setting policy and raw/parsed legacy JSON. About 250 lines of Python, and the most security-sensitive code to port. Deferred (section 6, decision 2). |
| `list_sources` | `getWatchedCompanies` partial | Same `postings_30d` and `health` rules (`board-health-cases.json`). Web returns the raw recipe (MCP must not; it returns `has_recipe`), sorts by name and has a total; MCP sorts by id and adds `unresolved_30d` and the unresolved groups with redacted example URLs. |
| `get_setup_status` | `getSetupStatus` partial | Same `setupSteps` rule (`candidate-profile-cases.json`), different shape. Web: `steps` (with `aiClient`, true once MCP has written), the intake funnel only between the first fetch and confirmation, `wouldDiscard`. MCP: `missing` (the next tools to call), profile version and times, `new_postings_screened_before_change`, the source count, `categories_customized`, and the intake funnel always. |
| `get_candidate_profile` | `getCandidateProfile` partial | Same fields and derivations (`highest_degree`, `total_years`). MCP adds the pack question ids and `triage.configured`; web has `triage_configured` and `packs`. |

**Write-key tools (10; registered only when the server has `ATS_API_KEY`).** Each already
calls an action through `/api/v1`, so under option A it becomes a direct call:

| MCP tool | Route | Action |
|---|---|---|
| `record_application` | `POST /api/v1/applications` | `addApplication` |
| `mark_job_applied` | `POST /api/v1/jobs/{id}/applied` | `markJobApplied` (scope `all`) |
| `suggest_application_links` | `GET /api/v1/link-suggestions` (read scope) | `getLinkSuggestions` |
| `link_application` | `POST /api/v1/applications/{id}/link` | `linkApplication` |
| `update_application_status` | `POST /api/v1/applications/{id}/status` | `updateApplicationStatus` |
| `override_triage` | `POST` / `DELETE /api/v1/jobs/{id}/triage` | `setTriageOverride` / `clearTriageOverride` |
| `set_candidate_profile` | `PUT /api/v1/candidate-profile` | `setCandidateProfile` |
| `add_source` | `POST /api/v1/watchlist`, twice | `addWatchedCompany`: a dry run, then the worker's adapter fetches the board in Python (`fetch_board`), then the add. The web cannot fetch a board, so option A needs another home for that check. |
| `remove_source` | `DELETE /api/v1/watchlist/{id}` | `removeWatchedCompany` |
| `update_application_notes` | `PATCH /api/v1/applications/{id}` | `updateApplicationDetails`, after reading the current notes through the read path to append |

**Prompts:** `daily_brief` always; `log_application` and `update_from_email` with a write key.

**Bounding and sanitizing that would move to TS:**
- Already ported: `bounded_provenance`, `safe_time`, the reason/provenance/timestamp caps
  (`screen-summary.ts`, `source-lifecycle.ts`, `triage-summary.ts`).
- Still Python-only:
  - Cursor encode/decode with scope binding (`MAX_CURSOR_*`).
  - `_bounded_text` input caps and `_iso_date` / RFC3339 parsing.
  - `_like_literal` (TS has `escapeLikeLiteral`).
  - Recipe/URL redaction.
  - The `_safe_full_record` / `_list_record` field policy.
  - Error mapping that never leaks a DB path or driver text.
  - The SQLite UDFs `ats_instant_cmp` / `ats_instant_valid`. Prisma cannot register
    UDFs. Web already relies on canonical-UTC string comparison (`watchlist-actions.ts`
    comment), but the overview's "unknown assessment time" count needs a SQL or JS
    equivalent.

## 3. Security: does a read-scope key give the guarantee `mode=ro` gives?

- **Today:** the ten `/api/v1` write handlers go through `write()`, which calls
  `authorize(req, 'read_write')`; the one GET route, `/api/v1/link-suggestions`, goes
  through `read()` at `read` scope. A read key gets `403` on every write route and reaches
  only link suggestions. Integration tests cover the 403 on two routes
  (`api-v1.int.test.ts`); the others are covered by construction.
- **Both A and B weaken the guarantee in kind.** Today it is enforced by the SQLite
  connection (`mode=ro` plus `query_only`). Under A or B it is enforced by code: the read
  path runs on the read-write Prisma client, and scope decides which tools or routes
  exist. Under A, a read-scope session must be built with read tools only, the same way
  the Python server omits write tools without `ATS_API_KEY`. #257 needs a test that a
  read key's `tools/list` holds only read-only tools and that calling a write tool name
  fails. A read-only Prisma client (SQLite `mode=ro` in the datasource URL) would restore
  the connection-level guard. It is unverified with Prisma's SQLite driver.
- **Wider exposure (both options):** the web port already serves about 26 unauthenticated
  server actions to anything on loopback (the `docker-compose.yml` port comment). A
  local process is therefore not stopped by the read key in either option. The new
  question is the tunnel. It forwards to the MCP server **origin**, and its OAuth
  endpoint rewriting shows that more than one path is reachable there. Under A that
  origin is the whole web app, server actions included. Request paths are chosen by
  OpenAI's control plane, not by tool input, so this is not a prompt-injection path.
  It is still a wider surface than a stdio child. Mitigation (decided, section 6): MCP
  listens on its own loopback port and the tunnel points only at that port.

## 4. Operational impact

- **Web dependency:** MCP reads need the web container up under both A and B. Writes
  already do. Today a web outage leaves reads working, and that is lost.
- **Latency:** each chunked read costs about 3-4 ms over loopback HTTP, including the
  tunnel hop (section 1). That is negligible next to the model turn. Option B adds a
  second loopback hop (MCP -> Next.js), still single-digit ms (not measured against
  Next.js).
- **Install:** A removes host Python and the checkout from the MCP path. Claude Code,
  Codex and Claude Desktop connect to the MCP loopback port (`http://127.0.0.1:<mcp-port>/mcp`)
  with a bearer header.
  ChatGPT's tunnel profile switches from `--mcp-command` to `--mcp-server-url` (plus
  `--mcp.extra-headers`). B keeps the stdio Python process, so the docker-only goal of
  #256 still fails unless the Python MCP is containerized too.

## 5. Estimate and recommendation

**Option A: TS SDK, streamable HTTP route in Next.js, tools call actions directly.**

| Work | Days |
|---|---|
| Transport on its own loopback port (a second listener in the web container that imports the same action modules and Prisma client; compose port; templates), bearer auth, per-scope tool set, error mapping | 1.0-1.5 |
| Ten write-key tools as direct action calls, plus instructions and prompts | 0.25 |
| Close the partial gaps (list filters, cursors or a deliberate switch to offset, field omission, sources/setup/profile shapes) by extending the existing actions | 1.0 |
| New reads: `get_job`, `get_application`, both chunk tools, overview counts (the Python-only overview SQL) | 0.75 |
| `list/get_ats_record` with redaction | 0.5 |
| Port about 68 Python tests (repository 42, protocol 4, write 22; ~1,760 lines) to jest | 1.0 |
| Templates, SETUP, tunnel profile change, delete `ats_worker/mcp/` | 0.5 |
| **Total** | **~5-5.5** |

That is above #257's 3 days. The separate port (section 6, decision 4) costs 0.5-1 day
more than a route inside Next.js. Two scope calls recover about 1-1.5 days:
1. Defer or drop the record tools (do any consumers use them?).
2. Let #258's consumer-shaped `list_jobs` replace the five-vocabulary filter set instead
   of porting it, then reshaping it.

**Option B: Python MCP keeps its process; reads go through new `/api/v1` GET routes.**
"One implementation of every read rule" still means writing the TS reads: every gap in
section 2, the overview, the chunking and the record redaction. B adds about 12 GET
routes with a JSON contract and Python HTTP-client glue, and keeps the Python MCP tests.
That is roughly 4-4.5 days, about the same as A. B also keeps two MCP-facing processes,
host Python and the checkout, so it misses the docker-only goal.

**Recommend A.** The tunnel works over HTTP, B costs about the same, and only A meets
#256's docker-only goal. #257 should carry the per-scope tool-set test and the
tunnel-origin mitigation from section 3.

## 6. Operator decisions (2026-11-20)

Option A, scoped for #257:

1. **Hosted check first.** Before #257 starts, the operator runs one hosted tunnel check
   against a scratch HTTP server (profile `sample_mcp_remote_no_auth`,
   `--mcp-server-url http://127.0.0.1:<port>/mcp`,
   `--mcp.extra-headers 'Authorization: file:...'`). It needs the Platform tunnel id and
   runtime key.
2. **Record tools deferred.** `list_ats_records` / `get_ats_record` are not ported in
   #257. They come back only if a consumer is shown to use them.
3. **`list_jobs` ported once.** It is ported in #258's new shape, not the current
   five-vocabulary filter set.
4. **Separate loopback port.** MCP listens on its own loopback port, and the tunnel points
   only at that port. The web origin and its server actions are never behind the tunnel.
5. **Tunnel key scope: read-write.** The ChatGPT tunnel keeps the read-write key it runs
   with today, matching `apps/web/templates/mcp/chatgpt.txt` and `docs/SETUP.md` Path D.
   #257's HTTP transport carries the same scope.

With 2, 3 and 4, A is about 4-4.5 days.
