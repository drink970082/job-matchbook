# Glossary

One word per concept, in code, stored values, MCP, the web and the documents. There are no
synonyms here. If the code uses another word for one of these, the code is wrong: rename
it, or list it under "Not yet renamed" with the issue that will.

## Collection

- **source**: where postings come from. A watchlist board or a feed.
- **watchlist**: the boards the user chose. One board per row.
- **board**: one company's job listing on one platform.
- **adapter**: the code that reads one platform.
- **recipe**: stored fetch instructions for a board that has no adapter.
- **feed**: a public listing stream. Each entry is resolved back to its board, and the
  posting is fetched from the board.
- **posting**: one job on one board. A **stored posting** was in scope when it was fetched.
- **scope**: what is collected at all: the sources, the title lists, the maximum posting age.
- **drop**: a posting outside scope is dropped. It is never stored, is counted per pass,
  has no reason of its own and cannot be rescued.

## Elimination

- **candidate profile**: the one stored description of the user: scope, requirements,
  preferences.
- **requirement**: a fact the candidate cannot change: location, work authorization and
  sponsorship, degree, clearance, years of experience.
- **preference**: what the candidate wants: target roles, what they are open to, what they
  are not interested in.
- **requirements stage**: cuts a stored posting that fails a requirement. Facts are
  extracted from the posting text; code decides.
- **triage stage**: a keep or cut judgment against the preferences.
- **provider**: the model service a stage calls. JEV is a triage provider.
- **default provider**: the provider both stages use unless a stage has its own.
- **call cap**: the most provider calls the requirements stage makes in one pass. Unset is
  no cap.
- **spend cap**: the most a pass spends on the triage provider, in dollars. Unset is no cap.
- **verdict**: what a stage stores for one posting: its decision and its reasons. Never a
  score and never an order.
- **cut**: a stored posting eliminated by the requirements stage, the triage stage or the
  human. A cut always has a stored reason.
- **reason**: why a posting was cut: which stage, and which requirement or preference.
- **rescue**: the human keeps a posting that was cut.
- **override**: the human's stored decision over the product's verdict. A rescue, or a cut
  the human makes.
- **confirmation**: the user accepting the candidate profile. No model stage runs before it.

## State

A stored posting with no application is in exactly one state.

- **in progress**: evaluation has not finished.
  - **waiting**: an in-progress posting the requirements stage passed and triage has not
    judged yet. The pass record counts them after the triage stage.
- **kept**: evaluation finished and nothing cut it, or the human rescued it. A posting
  triage gave up on is kept with the reason `triage_given_up`.
  - **given up**: triage's outcome on a posting it failed on for good: the request is too
    large, or three counted attempts failed. Never a provider outage.
- **cut**: see above.
- **closed**: the source no longer lists it.

- **application**: a record that the user applied, with its status history. A posting with
  an application leaves the four lists.
- **link**: the tie between an application and its posting.
- **remaining set**: the kept postings. What the AI client reads.

## Operation

- **pass**: one run of the worker: collect, then evaluate.
- **pass record**: the stored counts of one pass.
- **intake funnel**: listed, dropped, cut by reason, kept. The product's main view.
- **board health**: what each board returned on its last pass.
- **AI client**: the user's assistant (Claude, ChatGPT). It reads the remaining set over
  MCP and analyzes it. It does not own elimination.

## Retired words

Each names something the product no longer does: the fit scorer, ranking, notifications,
and posting states nothing writes any more. Write no new use of one. `make
check-vocabulary` fails CI on every term in the list below, outside the pending list in
`tools/check_vocabulary.mjs` that names the issue removing each remaining use. Each bullet
is one line of backticked terms separated by commas; the check fails on any other bullet.

- `score_detail`, `scored`, `notified`, `fit_freshness`, `fit score`, `match score`
- `ranking`, `preselection`

The `pipeline_status` values `expired`, `removed` and `failed` are retired too. As plain
words they are everywhere, so the check does not look for them; A17 drops the column.

## Not yet renamed

Deleted by the issue named ([ROADMAP](ROADMAP.md#delivery-order) lists them). While a row
is here, the code word stands for the glossary word beside it; the row says where it means
more.

| In code today | Glossary word | Removed by |
|---|---|---|
| the table `job_screenings` (Prisma relation `job_screening`); the stored `screen` key of `result_json`, `counts_json` and `config_json`; the stored values `screen-v1`, `screen_error` and its message | requirements stage | A17 |
| the table `job_jev_assessments` (Prisma relation `jev_assessment`) and the column `worker_runs.jev_enabled` | triage stage | A17 |
| verdict `pending` | in progress | A17 |
| verdict `keep` | kept | A17 |
| verdicts `skip` (triage or the human) and `discarded` (requirements stage) | cut | A17 |
| verdict `not_evaluated` | none: a posting stored before triage ran on every pass and never evaluated; nothing writes it, and it is never listed or queued | A17 |
| `stage` for a posting's state (`JOB_STAGES`, `job-stages.ts`) and its value `other` | state | A17 |
| `pipeline_status='applied'` | has an application | A17 |
| `job_triage_overrides`, `override_triage` | override | A17, #258 |
| `MatchTier`, and the `tier` field (1 to 3) of MCP `list_link_suggestions` and `/api/v1/link-suggestions` | none yet: how strongly an application matches a posting, not how well a posting fits; the operator names it | A20 |
