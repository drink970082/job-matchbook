# Hard requirements in the candidate profile

Hard constraints are the ONLY things that **discard** a posting; a missing *skill* is
not one (fit is the AI client's judgment — skills live in the résumé).

They live in the DB candidate profile (`candidate_profile`), which the worker reads at
every pass and never writes. There is no config file. Set them in the web
**Settings** page, or through the MCP `set_candidate_profile` tool
(`get_candidate_profile` shows the stored values). Until the profile is confirmed
(Settings, or the setup checklist), a pass runs no model stage.

The fields (leave any one **blank** to *not* screen on it; blank everything to disable
disqualification):

- `education` — rows of `{degree, field}`; degree is none | high school | associate |
  bachelor's | master's | phd. The highest one is what the screen compares.
- `work_authorization` — citizen | permanent resident | authorized-no-sponsorship | needs visa sponsorship
- `security_clearance` — none | confidential | secret | top secret
- `locations` — EVERY country or state they will work in, plus `remote` if remote roles
  count (e.g. `["USA", "remote"]`). No country is assumed: `["remote"]` alone discards
  on-site US postings. Matching is deterministic; a country covers its cities and states
  ("USA" covers "New York"). Blank = open to anywhere (no location screening).
- `exclude_internships` — `true`/`false` (deterministic, by title).
- `exclude_contract` — `true`/`false`: skip contract / part-time / temporary roles
  (deterministic, by title).

Optionally set `title_include` — a coarse, **title-only** substring keep-list applied
at fetch time, before any model call. Leave it empty unless a high-volume company
floods them with off-target titles; relevance is judged downstream.

An off-vocabulary `work_authorization` (e.g. `F-1 OPT`) is refused by the web and MCP,
and fails the pass if written by hand: use one of the four values.
