# Backlog — current triage

This file holds unselected work: residual defects, unverified behavior and optional
extensions; [PROGRESS](PROGRESS.md) owns the pick order, branch claims and current
limitations, [REJECTED](REJECTED.md) the levers already
measured dead. Counts below are samples: revalidate an entry against current code and
data before selecting it.

## Relevant to the source/tool product

- **JD quality:** thin/bodyless Microsoft and recipe rows, detail-fetch failures and
  missing posted dates need per-source observation. Full-JD quality feeds the requirements stage, triage and
  the MCP reader alike.
- **Usage telemetry:** the quota snapshot (`quota.json`) fails intermittently with 403 on the
  codex endpoint. It is a display, not a spend limit; triage's limit is the spend cap in
  Settings.
## Fetch

- **`db.pending_board_checks` keeps an unused half:** checks tied to a watchlist row by
  `created_at`, answered up to a day late. The web checks before it adds, so none is made. The
  half and its two worker tests can go.
- **Three watchlist boards answer 404 on their list** (slug changed or board gone); board
  health names them as `http_404`.
- **Most Workday postings cannot be re-checked or closed:** their tenants answer with a
  Cloudflare bot wall, not a rate limit. With browser sources on, such a board's list and
  descriptions are read through its career page in Chromium (#401), but the re-check, the feed
  and the add-a-board check still ask over plain HTTP, and board health says `bot_wall`
  with browser sources off.
- **"Playwright installed" does not mean Chromium is:** `run.playwright_available()` and `make
  doctor` find the Python package only. Without `playwright install chromium`, every browser
  board and every walled Workday board read through the browser fails at launch, and the web is
  not warned. Telling it cheaply needs the browser path without starting Playwright's driver.
- **A paused smartrecruiters posting off the watchlist stays closed when it resumes:** the
  re-check closes it on `active: false`, and only a watchlist list or a new listing reopens one.
- **A watchlist board that fails on every pass stops the closure re-checks of its company's other
  addresses** (workday, phenom, smartrecruiters), so their gone postings stay open until the board
  is fixed or removed. A board with no postings does the same. Activity counts them on every pass.
- **A board that moved and also changed its company name can still lose live postings** on workday
  (when the tenant changed too), phenom (the domain) and pinpoint: nothing ties the old rows to
  it. On smartrecruiters that happens only in a pass that does not read the new address. A list
  that ends early without an error, as phenom's can, also counts as read.
- **A paused smartrecruiters posting stored under another address stays open** while a watched
  board lists it but reads no detail, as when its title is filtered out; and a closed one that is
  listed only as a stub does not reopen, since the list holds paused postings too.
- **A live Workday posting can close when its board moved and its path changed too,** while the new
  address lists it only as a stub (its title or age is filtered out): nothing ties the stub to the
  stored row, and the old address answers 404.
- **A posting stored under an unwatched board moves to a watched one that lists the same id,** on
  the sources closed by absence, and is then closed by that board's absences even if the first
  board still lists it. It needs one id live on two boards of one source.
- **A smartrecruiters board that lists only paused postings counts as not read,** so its company's
  postings under other addresses are held open, and Activity says the board was not read.
- **A Workday path listed again under a new posting id reopens the closed row beside the new one,**
  so one job can show twice. Whether Workday reposts that way is not known.
- **Two custom boards that use the same id for different postings hold each other open:** an id
  listed by any custom board ends the run of absences, which protects overlapping recipes. On
  every source the second posting with a stored id is not stored at all.
- **A paged custom board that fits on one page never closes by absence,** with `complete_list` too:
  its total cannot be told from a count of the page.
- **In-progress postings wait for their closure re-check while 50 or more kept ones can be
  checked:** a pass re-checks 50, the kept ones first. The order is the operator's choice.
- **A board off the watchlist that is empty or gone never closes its postings:** an empty list
  and a 404 of the whole board count nothing, as on the watchlist, and there is no board health
  row to show it, only the pass record's failed count and the worker log.
- **A phenom search page can answer 200 with no positions before the end.** The walk then ends
  as if the board were whole, and its health reads `ok`. Whether that, or a throttle, cut the
  two boards measured on 2026-12-18 is not known.
- **A rescued posting can stay without a description on every pass.** Rescued ones are asked for last
  and in the same order, so one is never reached when three before it fail every time, in Chromium also with
  a page that is gone (a rendered 404 is a failure, not an answer); when three ordinary postings
  in a row on a recipe or iCIMS board have no text; or when a phenom board's walk ends early, as on a
  list throttled past its first page. New postings are not affected. Reproduced with fake
  responses, not observed. A possible fix, untested: stamp a failed attempt and ask the least recently
  tried first, and read the status of a rendered page.
- **A rescued posting's one answer can be a poor one:** a slow page with an empty description element counts as
  one that has none, until a new rescue; and where the list carries a teaser and the detail call
  fails, the teaser is stored as the description.
- **Six postings whose detail always fails can hide the rest of their board:** phenom,
  workday and smartrecruiters stop a board (`detail_breaker`) when three in a row fail and
  so do the three read further down the same list page, for phenom a page of ten. What is
  listed after them is then never read. A 404, a 410 or an empty answer does not count. Not
  observed.
- **A rate limit on detail calls can hide the rest of a phenom or smartrecruiters board** when it
  outlasts the three waits (28 seconds without a `Retry-After`), or keeps coming back until the
  board's two minutes of waiting are spent. One that follows the number of requests stops the
  board at the same place on every pass. Simulated: of 1,000 phenom postings with 40 seconds of 429
  after every 200 details, a pass reads 200; skipping the failures would read 781. Not observed.
- **The waits for a rate limit on detail calls are bounded per board, not per pass.** Every
  smartrecruiters board is on one host, and no board knows that the one before it was refused:
  30 boards whose details are all refused wait 14 minutes in all, 45 with `Retry-After: 30`.
  Once a board's two minutes are spent, its next three probes go out sooner than a `Retry-After`
  asked. Simulated, not observed. A possible fix, untested: remember the host for the pass.
- **Many always-challenged companies on one shared host slow the closures of the others:**
  with several of them at the head of the queue, `run_expire` takes the whole host as walled
  in some passes, so good and empty passes alternate. Simulated: of 20 companies with 10
  challenged, a gone posting closes after 6 passes on average and 17 at most; of 300 with 200
  challenged, almost none closes in 200 passes. Not observed. A possible fix, untested: ask
  the board with the latest conclusive check first.
- **A listed posting can close as absent on pinpoint and workable.** Both close by absence,
  and their `parse_jobs` skips a posting without a `url` (pinpoint) or `shortcode` (workable).
  A stored posting whose board stops giving that field for 3 lists closes while it is still
  listed; it reopens once the field is back. Found by reading the code, not observed.
- **Wasted re-fetch GETs.** Workday's `existing_external_ids` prune never matches (the
  feed carries `externalPath`, the DB stores the GUID), so every feed-surfaced Workday
  listing costs one CXS GET per pass; Microsoft returns about 50 postings
  without a description per pass for positions already stored with full JDs. Both are cost only. Relatedly,
  `detail_fetch_failed` cannot tell a 404 from a timeout, a 429 or a bot wall (bare `except`).
- **Feed age gate judges Simplify's `date_posted`**, not `date_updated`: about 10% of
  feed listings refused as stale were still being refreshed. Cheap fix if wanted:
  `max(date_posted, date_updated)`. `max_age_days` governs both watchlist and feed, with
  no per-feed override.
- **Phenom salvage is unmeasured live:** whether it survives a WAF trip (a 403 deep in
  pagination) has not been observed.
- **A well-formed recipe can still miss the live payload:** the recipe schema rejects
  bad keys and values at write time, but an `item_path` or field path that matches
  nothing in the real response only shows at fetch time, as an empty board or
  as missing descriptions in board health. No path fetches a recipe board before adding it: the
  `onboard-board` skill checks the recipe against a captured response, and MCP does not
  add recipe boards.
- **A JSON detail description is stored with its HTML:** `_detail._extract_description`
  returns the joined paths without `html_to_text`, although its docstring says both readers
  flatten HTML. The recipe schema promises that for the list's `description` only and says
  nothing for `detail.fields.description`. Markup also adds to the length, so it can hide a
  teaser from board health and from onboard-board's check.
- **`custom` has no `html` list mode** (its list `mode` is `json` or `next-data`). Citi
  (~3.5k postings) and Barclays (~1k), held off the watchlist for browser render cost (a
  `browser` `detail:` block is one Chromium render per posting, with no stub gate), would
  use it; Bloomberg and Moody's are held off for the same cost. An `html` executor must accept a list-form
  `description`, raise on `page: {type: url}` (silently returning page 1 looks like
  success), let `type: page` start at 1 (most server-rendered pagers are 1-indexed),
  decode `resp.content` rather than `resp.text` (bodies without a `charset` mojibake),
  and test for a non-empty description, not just the field set.
- **Boards blocked on an executor primitive:** Meta (page-then-POST with a per-session
  `lsd` token, plus a virtualized scroller); Balyasny's Salesforce Aura endpoint (a
  `fwuid` that rotates each release). Jacobs Levy and Balyasny's static listing are
  reachable with the `{field}` URL template and await an `onboard-board` run.
- **Boards awaiting an `onboard-board` run:** Uber, Netflix, Morgan Stanley, Brevan Howard
  and Campbell, whose list JSON carries no body (a `custom` recipe's `detail:` call
  fetches it per posting).
- **A recipe's stub gate judges list values its detail would overwrite:** for `custom`
  and `browser`, `_detail.apply_detail` lets `detail.fields` set `job_title`, `location`
  or `posted_at`, but the stub gate drops or discards on the list stub's values and a
  gated posting is never hydrated, so its verdict can differ from what the hydrated
  posting would get.
- **Two sources with no posted date (#557):** pinpoint is marked as giving none from its list
  response's fields (`deadline_at` only) on one public board and the adapter's own note; no real
  response was recorded for any adapter, and the tests use synthetic payloads only. Its posting page
  showed JSON-LD `datePosted` on that one board, which would cost one request per posting per pass
  on an adapter that makes one request per board. iCIMS is not measured: its `*.icims.com` boards had no DNS address on 2026-12-21. Look for
  a date on its detail page, which the adapter already reads, once a host answers.
- **Oracle has a public list after all:** `recruitingCEJobRequisitions` answers without auth when
  asked with `expand=requisitionList` and `finder=findReqs;siteNumber=...` (one host, 2026-12-21),
  `PostedDate` included. The adapter is feed-only because the list was taken to be empty.
- **Feed coverage tail:** iCIMS and ByteDance feed listings need a `resolve_url` host
  router plus a per-listing `fetch_one`.
- **SSRF residual shapes** (SPEC §11): browser-path redirect GET, DNS rebinding and
  statically-internal hostnames. The DNS shapes need resolve-then-check with a
  TOCTOU-safe connect; the browser GET needs an intercept-before-connect mechanism
  Playwright does not expose for navigations.

## Requirements stage work

- **A Canadian province code gives no location verdict:** `Vancouver, BC` or `Richmond, BC`
  resolves no country, since 2-letter subdivision codes are left out of the index (`ON` alone is
  ambiguous), so the posting keeps with no `location` entry under a US-state or country entry
  alike. Reading `BC`, `QC` and the like only beside a Canadian city would cut them.
- **Location gate: country aliases and regions.** `Russia`, `Turkey`/`Türkiye`, `Korea`
  and `Ivory Coast` resolve to no country (alias gaps in `_country_code`), and only North
  America / Americas are regions (`Europe`, `EMEA` name no members), so a user who lists
  one of those discards postings in it. Matters more since #206 removed the assumed US.

- **Sponsorship sentence window on bullet lists:** `_sentences` splits only on `[.!?]`
  after collapsing whitespace, so a period-free bullet block is one "sentence". On a
  random 3,000 live descriptions the median longest-sentence share is 13% and 5% exceed
  half the JD. The fix (split on line breaks too) changes every snippet, so it wants its
  own branch, a settled corpus and a before/after gate run. Snippets are also spliced
  into the prompt uncapped.
- **Two foreign places outvote a lone US city:** with the USA allowed, `London; Manchester;
  Chicago` and `Sydney, New South Wales / Chicago` are cut, though `location_verdict` promises
  that a string naming several countries keeps when one is allowed. Tier B keeps only on the
  readings with the most votes.
- **A location the gazetteer cannot read is checked by nothing** (1.9% of rows in the committed
  corpus): the posting keeps with no `location` entry. A free model fallback for those strings
  is unbuilt.
## Web, docs and skills

- **The edit form can forget the second of two lost saves:** when two saves in a row get no
  answer and the reload after the first lands while the second runs, `StatusHistoryModal` takes
  the second one's values for stored ones that are gone. Cancel, Edit and Save then send nothing.
  Found by reading the code; very unlikely, and no text written elsewhere is at risk.
- **The AI provider and Sources forms in Settings send all their fields:** a tab opened
  before another one saved puts the older values back, as the profile form did. Only the web writes
  these settings, so it takes two tabs.
- `deleteApplication`, `deleteHistoryItem`, `exportApplicationsCSV`,
  `importApplicationsCSV`, `getCategories` and `setCategories` are covered only by the
  excluded integration suite (`*.int.test.ts`); `getApplicationHistory` has no test.
- **Mark Applied and its link ignore an answer that is no action's result** (a proxy's error page
  resolves the call with undefined): `'match' in result` in `JobsView.tsx` then throws, so the
  dialog says nothing, while the write may be stored. The other writes go through `answer()`.
- **An unclosed quote in an imported CSV swallows the rows after it:** `parseCSV`
  (`csv-actions.ts`) reads to the end of the file as one cell, so those rows are not
  imported and no error or warning says so.
- `onboard-board` eval iteration 1 hit 100% on both configs, so a second iteration needs
  harder boards. Any run must set `ATS_API_URL` to a throwaway web (and its key in `ATS_API_KEY`): `add_watched.py`
  otherwise adds to the live watchlist whatever checkout it runs from.
- A **bulk watchlist onboarding** skill (target profile -> company research -> slug
  verification by a separate pass -> per-board cost estimate -> gated insert). Squatted
  slugs (a live board belonging to another company) and render cost are the hazards
  `onboard-board` does not cover at scale.
- A README screenshot of the read-only jobs view, from a seeded throwaway DB.

## Monitoring

- The worker is supervised and `ats-web` has a DB-reachability healthcheck + autoheal,
  but nothing detects a worker that is up and producing nothing (a dead adapter, a blind
  provider backend): no metrics, alerting or scraper canaries. The healthcheck's response
  to a real WSL2 stale mount is unobserved; renaming the DB's directory under a
  throwaway container simulates it (SPEC §6).

## Deferred extensions

- MCP writes beyond epic #152's scope: saved assessments.
- Agent-invoked official-page refresh and existing-fetch interaction, with bounded inputs
  and explicit mutation/authorization semantics.
- Standard search/fetch compatibility for clients that require it.
- New boards and bulk onboarding after choosing actual coverage gaps. Follow onboard-board;
  do not add an adapter when a reviewed recipe suffices.
