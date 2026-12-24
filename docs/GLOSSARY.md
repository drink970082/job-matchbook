# Glossary

One word per concept, in code, stored values, MCP, the web and the documents. There are no
synonyms here. If the code uses another word for one of these, the code is wrong: rename
it, or list it under "Not yet renamed" with the issue that will.

## Collection

- **source**: where postings come from. A watchlist board or a feed. A posting an AI client
  added (`add_posting`) from a URL on no board we read has the source `client`: no source lists
  it, so nothing closes it. One whose URL names its board has that board's source.
- **repeat**: another kept posting of the same title at the same company. Often another place or team, so it is
  shown beside the newest one, never dropped.
- **watchlist**: the boards the user chose. One board per row.
- **board**: one company's job listing on one platform.
- **adapter**: the code that reads one platform.
- **capability**: something an adapter can do that not every adapter can. The adapter
  declares its own, once.
- **recipe**: stored fetch instructions for a board that has no adapter.
- **bot wall**: a page a host sends instead of the answer, asking the client to prove it is a
  browser (a Cloudflare challenge). Not a rate limit: waiting does not answer it. Stored as
  the category `bot_wall`.
- **feed**: a public listing stream. Each entry is resolved back to its board, and the
  posting is fetched from the board.
- **posting**: one job on one board. A **stored posting** was in scope when it was fetched.
- **posted date**: the date the source gives for a posting. Many sources give none.
- **first seen**: the day a posting was first stored. It stands in for a missing posted date in
  the order and the date filter, under this name and never as the posted date.
- **scope**: what is collected at all: the sources, the title lists, the maximum posting age.
- **drop**: a posting outside scope is dropped. It is never stored, is counted per pass,
  has no reason of its own and cannot be rescued.

## Elimination

- **candidate profile**: the one stored description of the user: scope, requirements,
  background, preferences.
- **background**: the candidate profile's education and experience rows. A row is not a
  requirement: only the highest degree derived from the education rows is checked. Triage reads
  both kinds of row as context.
- **requirement**: a fact the candidate cannot change: location, work authorization and
  sponsorship, degree, clearance, years of experience; or a limit the user sets: the minimum
  salary. Code compares each with what the posting states; what needs reading is read in triage's call.
- **preference**: what the candidate wants: target roles, what they are open to, what they
  are not interested in.
- **requirements stage**: cuts a stored posting that code alone can see fails a requirement. It
  calls no model.
- **triage stage**: the one model call a posting gets, and the keep or cut that follows: the
  requirements that need reading, the maximum required years and the preferences.
- **maximum required years**: the most years of experience a posting may require, as the user
  states it (`max_required_years`). Unset is no experience cut; 0 cuts every posting that
  requires any.
- **minimum salary**: the lowest annual base salary in USD the user accepts (`min_base_salary`).
  Unset is no salary check. It cuts only a posting that states an annual base pay range in USD
  whose top is below it.
- **provider**: the one model service the user sets, which triage calls: JEV, a model that only
  picks among given answers, or a language model.
- **spend cap**: the most a pass spends on the provider, in dollars. Unset is no cap.
- **verdict**: what a stage stores for one posting: its decision and its reasons. Never a
  score and never an order.
- **cut**: a stored posting eliminated by the requirements stage, the triage stage or the
  human. A cut always has a stored reason.
- **reason**: why a posting was cut: which stage, and which requirement or preference.
- **rescue**: the human takes a posting out of the cuts: it is kept, or, when only the human's
  own cut held it there, it returns to the product's verdict.
- **override**: the human's stored decision over the product's verdict: `kept` or `cut`. A cut
  the human makes stores one; a rescue stores one, or removes the human's own cut.
- **confirmation**: the user accepting the candidate profile. It needs a provider. Before
  it nothing is cut and no model is called.

## State

A stored posting with no application is in exactly one state. The stored words are
`in_progress`, `kept`, `cut` and `closed`; one SQL expression derives the state
(`apps/web/src/lib/posting-state.mjs`), and nothing stores it. A posting with an
application is in no state.

- **in progress**: evaluation has not finished.
  - **waiting**: an in-progress posting the requirements stage passed and triage has not
    judged yet. The pass record counts them after the triage stage.
- **kept**: evaluation finished and nothing cut it, or the human rescued it, and it
  is not known to be closed. That is less than open: a source can drop a posting before the
  product learns of it. A posting triage gave up on is kept with the reason `triage_given_up`.
  - **given up**: a stage's outcome on a posting it failed on for good. Triage: the request
    is too large, or three counted attempts failed; the posting is kept. The requirements
    stage: its checks failed on the posting; triage still judges it, and the reason
    `requirements_given_up` says that not every requirement was checked.
    Never a provider outage.
- **cut**: see above.
- **closed**: the source no longer lists it.

- **application**: a record that the user applied, with its status history. A posting with
  an application leaves the four lists.
- **link**: the tie between an application and its posting.
- **match**: why an unlinked application may be an unlinked posting: `url` (the same job
  URL), `title` (same company and title) or `company` (same company, another title). A
  suggestion, except that a new application whose URL is exactly one stored posting's is
  linked to it.
- **application answer**: what the user answers to one thing application forms ask, kept so that
  their AI client can look it up. Its **topic** decides its **handling**: `use` (as it is), `company`
  (for the company it names), `confirm` (shown to the user each time) or `adapt` (rewritten for each
  company, then shown). No stage reads it; the candidate profile is what postings are judged by.
- **remaining set**: the kept postings: not known to be closed, not applied to, not cut. What
  the AI client reads.

## Operation

- **pass**: one run of the worker: collect, then evaluate. On screen, in MCP's texts and in the user
  docs it is a **run**; in the code, the tables and MCP's field names, a pass.
- **requested pass**: a pass the user started with "Run now". It leaves the interval where
  it was.
- **pass record**: the stored counts of one pass, one tally per stage: `fetch`, `feed`,
  `closures` (the re-check of stored postings at their source), `requirements` and `triage`.
  Every tally calls a cut `cut`; `would_cut` is what the requirements would cut, counted
  before the confirmation.
- **pass problem**: what the last pass says the user has to act on: it failed, the worker may be
  stopped or hung, or a stage was skipped. Every page shows it in one line, with a subscription
  that needs a new login. A failed board is none: it is board health.
- **intake funnel**: listed, dropped, cut by reason, kept. The web shows it on the Runs page.
- **board health**: what each board returned on its last pass, what became of the postings it
  listed, and when a pass last fetched it well.
  - **stopped listing**: a recipe board that listed no posting and has stored ones. Its recipe
    may match nothing any more, so it may not be an empty board. The health `stopped_listing`.
- **board check**: one read of a board's list outside a pass, to see whether it lists a posting:
  before the web or an AI client adds it, or the web changes its address.
- **client key**: the secret an AI client sends to connect, with the scope `read` or
  `read_write`. Made and revoked in Settings, or a line of `.env`. The key of a provider is a
  **provider key**.
- **grant**: one approval of an AI client that signs in with OAuth instead of sending a client key,
  with the scope `read` or `read_write`, for one public URL. Listed and revoked in Settings. While
  the public URL differs from that one, or is not set, the grant is inactive: not revoked, and it
  works again if that URL comes back.
- **public URL**: the https address at which a tunnel the user runs exposes MCP to clients that call
  from their vendor's cloud: an origin of its own, or a path prefix on a hostname another app owns.
  Unset, OAuth is off.
- **connect code**: the one-time code Settings makes for approving a grant: the sign-in page of a
  hosted AI client asks for it in place of a login. One is live at a time, for 10 minutes, and works
  once.
- **connected client**: one row of the list in Settings of what can connect: a client key or a
  grant.
- **client metadata document**: the JSON an AI vendor publishes to describe its OAuth client; the
  client signs in with the document's URL as its client id (CIMD) instead of registering. Read only
  from the vendors' own URLs, and kept a day.
- **AI client**: the user's assistant (Claude, ChatGPT). It reads the remaining set over
  MCP and analyzes it. It does not own elimination.

## Retired words

Each names something the product no longer does: the fit scorer, ranking, notifications,
posting states nothing writes any more, and the requirements stage's old stored values.
Write no new use of one. `make check-vocabulary` fails CI on every term in the list below,
outside the pending list in `tools/check_vocabulary.mjs` that names the issue removing
each remaining use. Each bullet
is one line of backticked terms separated by commas; the check fails on any other bullet.

- `score_detail`, `scored`, `notified`, `fit_freshness`, `fit score`, `match score`
- `ranking`, `preselection`
- `screen-v1`, `screen_error`

The column `pipeline_status` is gone, and its values `expired`, `removed` and `failed`
with it. As plain words they are everywhere, so the check does not look for them.

## Not yet renamed

Deleted by the issue named. While a row
is here, the code word stands for the glossary word beside it; the row says where it means
more. Nothing is listed now.
