# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). The current
system is described in [`docs/SPEC.md`](./docs/SPEC.md).

## [Unreleased]

- **Application answers**: Settings keeps what application forms ask again and again (visa status, expected pay, where you
  worked or interviewed before, stories for essay questions), and an AI client with read and write access looks it up with
  MCP `get_application_answers` instead of asking for each form. Each topic says whether the client uses the answer as it is, for one company, or
  only after you confirm; an answer can have a last day. `save_application_answers` stores new ones. "Set me up" and the last step of
  Setup offer it. No stage and no provider reads them. A client that already has read and write access can read them too: revoke it
  in Settings, AI client, if it should not. New table `application_answers`.
- **Setup is a page of its own, one step at a time (#603)**: profile, companies, AI provider, first fetch, first postings. It
  replaces the checklist above every page. "Start judging" confirms the profile and starts a run at once; before it, the page
  says how many postings would be judged at 14, 30 and 60 days, and after it, it shows the judging and what is left, or why nothing is.
  `/jobs?state=cut` opens the cuts. The run record gains `boards_total`, `titled_within`, `dropped_title_examples` and
  triage's `queued`, and is written while a run goes. Until a run has judged, a change of the title words
  or the age also drops stored postings that nobody decided. Update the worker and the web together.
- **Connecting an AI client starts with which one you use**, in Setup and in Settings, and shows the steps of that one alone: one
  button for a command with its key filled in, or, for claude.ai, ChatGPT and the Gemini app, a public URL and a code. The page
  says when it has connected. Antigravity CLI is new; Gemini CLI is gone, since Google serves it to paid keys and licenses only.
- **OpenRouter models are searched in OpenRouter's current list**, with prices and what 100 postings cost to read (#606).
- **One text sets you up through an AI client (#605)**: "Set me up" asks for your resume first, drafts the profile from it, then asks
  the rest in two messages. "Fill in my profile" is gone; without the connection "Set me up" prints the fields to paste.
- **MCP `get_setup_status` gives the one `next_step`**, and before the confirmation `first_fetch`: how many postings fit at each age, and
  examples of the titles dropped. The tool texts now say how each title list matches, that a posting mostly of work in Not
  interested is cut (they said one main duty was enough), and that Run now in the web starts a run. The
  examples of dropped titles, on the page Setup too, start with those that an exclude word dropped.
- **README: "Reading job boards responsibly"**: what is read, what the optional browser mode does with
  `playwright-stealth` and what it never does, and that the person running it checks each site's terms.
  The landing page links to it.
- **Settings shows one section at a time (#604)**: inside it the sidebar lists the sections, with Back at the top. Each field has one
  short note and a "?" for the rest, all in one size; the text that lets an AI client set you up is open at the top of AI client.
  Edits not saved stay when you switch, and a profile section that holds some is marked.
  The Simplify feed links to its list on GitHub.
- **A narrow sidebar with each page's name under its icon** replaces the collapsible one. Activity is now **Runs** and has its
  place there; Sources is now **Companies**. The old addresses redirect.
- **"Run now" is on every page**, at the end of the sidebar. What the web, MCP's texts and SETUP called a pass is a run; MCP field names stay.

- **The README is rewritten** for someone deciding whether to install: what it does, who it is for and
  not, the demo, the install, connecting an AI client, what leaves the machine and the known limits.
  Its logo and screenshot follow GitHub's light or dark theme.
- **A new look for the web.** Black on white (or the dark theme, following the system), with one
  color, red, for a cut; Archivo replaces Inter. A sidebar replaces the tab row. Each page has its title on the canvas instead of inside a card, Jobs picks its state with
  a segmented control, and a page lays out by the width it has, so Applications no longer squeezes
  its form and table side by side on a narrow screen.
- **A logo and a landing page.** The logo (`docs/images/logo.svg`: one match left between two cut
  rows) is the web's favicon and app icon. `site/` is a one-page landing page that GitHub Pages
  publishes from `main` (workflow Pages), with Archivo served from the page itself; `site/assets/social-preview.png`
  is the repo's social image. `record-demo.mjs` takes each screenshot in the light and the dark theme.
- SETUP Path D says how to connect claude.ai: your own HTTPS address and the existing key.
- **CI installs the product on a clean runner** (job Install): `make demo` and `make up`, each checked
  from outside by `tools/install_smoke.sh`, MCP queries included.
- **`make up` is the whole Docker install**: on a new checkout it writes `.env` and creates `db/`
  before it starts the stack. A checkout with a `.env` or a database is started as before.
- `apps/web/scripts/record-demo.mjs` takes the screenshots (`docs/images/jobs-cut.png`,
  `activity.png`) and records the demo video from `make demo`.
- **`make demo` starts the web and MCP over invented data**, in a stack of its own: no key, no job
  board, no model, no worker, beside a real install or without one. `make demo-down` deletes it.
- **The published ports are settings**: `WEB_PUBLISH_PORT` and `MCP_PUBLISH_PORT` in the root `.env`
  (default 3000 and 3001), and the texts that connect an AI client show the MCP port in use. An
  install with no such line keeps its ports.
- **The Simplify feed's default categories are Software and AI/ML/Data**; Quant is one to add. Stored
  categories are not touched: the default applies only where none are stored.
- **Two misses of the posting facts (#595)**: an hourly range on the line under a pay heading, and duties in one sentence
  with their label ("Job Duties: Design, ...").
- **A list of kept postings says how to show it (#595)**: `list_jobs` answers with `how_to_show`, because one of three clients
  gave a bare table and passed over the tool's description. The onboard-board skill's Amazon example now maps the
  qualifications: **a recipe made from the old one stores postings without them**, so none is cut for years or degree; set
  `description` to `[description, basic_qualifications, preferred_qualifications]` by removing the board and setting it up
  again with the skill. That holds for postings found from then on: stored ones keep their short text and their verdict. The profile form no longer says that
  a changed requirement costs model calls.
- **MCP writes answer in a sentence, and the long lists are paged (#595)**: every write tool returns `summary` (what
  changed) and `undo` (how to take it back). `link_application` and `record_application` ask before they link two
  companies (`other_company`), `override_job` no longer drops a stored reason on a repeat, and marking a posting applied twice names
  the application already there. `list_sources` returns 25 boards a page, with `search`, `health` and `health_counts`, and
  `suggest_application_links` ten applications a page: a client that read the whole answer now follows `has_more`.
- **Kept postings grouped by title over MCP (#595)**: `list_jobs` with `kept` returns one row per title at a company,
  with its other postings in `repeats`; `total` still counts postings, and the new `titles` counts the rows that are
  paged. New filters: `since_last_pass`, and `stating` (for example `["pay"]`), which says how many it left out.
- **MCP answers a person can decide on (#595)**: each `list_jobs` row now quotes what the posting says of pay,
  years, degree, work authorization, clearance and the work (`facts`), and names what was not found. Its
  bookkeeping fields moved out: `get_job` still has them, and `source_lifecycle.last_seen_at` is `last_seen_at`
  in a row. The tool tells the client how to show postings: plain words, what to check, what to say next.
- **One AI provider, one model call per posting (#593)**: the requirements stage is rules alone
  and free. Triage makes the only model call: it reads what the rules leave open (degree,
  sponsorship and citizenship, clearance, salary, years) together with the preferences, and code
  still decides every requirement. Settings asks for one provider, JEV (`openrouter-native`) or a
  language model, instead of a default one and one per stage; the call cap and the workers are gone,
  and the triage limit and spend cap sit under "Advanced". OpenRouter,
  `codex` and `claude-code` each offer a list of models and take any other by name; `claude-code` takes
  an effort too. The setup checklist asks for
  requirements and preferences in one step. On 104 postings nobody had tuned on, JEV and
  `gpt-5.6-luna` cut nothing wrongly on a requirement in three draws; JEV costs about USD 0.12 per
  1000 postings, against 1.07 for the two providers before. The default local model, `qwen3.5:4b`,
  cuts postings it should keep and is labelled not recommended (STAGES section 5.9). New results
  carry `requirements-v5`; stored verdicts stay.
  **Upgrading**: **the default provider becomes the only one, also for triage, and the verdicts it
  gives are final**, so choose before the worker runs again:
  1. Note the provider triage uses now (Settings, AI provider). Stop the stack
     (`docker compose stop`, and a native worker) and back up `db/`.
  2. Get this version. From a clone: `git pull`, then `docker compose build`; a native worker also
     `(cd apps/web && npm ci)` and `python3 -m pip install -r requirements.txt` in `apps/worker`.
     From a release: download its `docker-compose.yml` over the old one (SETUP).
  3. The push refuses until you accept it: it deletes for good the settings of the provider per
     stage, the call cap and the workers, and the columns `failed_attempts`, `failure_pending` and
     `failure_candidate_hash` of `requirements_verdicts`. Run
     `docker compose run --rm schema --accept-data-loss` (native: `npx prisma db push
     --accept-data-loss` in `apps/web`). A database from before v2.0.0, or with a table
     `watched_companies` or `worker_runs`, goes through its own steps first (SETUP, "Upgrading").
  4. Start the web alone, `docker compose up -d web`. In Settings, AI provider, choose the provider
     and check the limits under "Advanced": without the call cap, the triage limit is the only cap on
     a metered provider other than `openrouter-native`. Stored keys stay.
  5. `docker compose up -d`, or start the native worker.
  A pass fails `settings_invalid` when no default provider was stored, or when a spend cap is
  stored with one other than `openrouter-native`.
- **OAuth sign-in verified live (#421)**: claude.ai and ChatGPT sign in by their vendor's client
  metadata document and the Gemini app by registration, and all three refresh their tokens on their
  own; SETUP states the Gemini app's one-app-per-hostname limit.
- **The local model reads sponsorship and citizenship better (#576)**: a `sponsor` sentence with no
  visa, immigration or work-authorization wording within one sentence of it (an executive sponsor,
  a sponsored event) is no longer sent to the model nor read by the phrase list, which now reads
  only the sentences sent. Code decides a refusal ("This role is not eligible for visa
  sponsorship") or a bar on citizenship ("Must be a U.S. citizen") only when the whole sentence is
  one of a few templates with closed slots, no sentence beside it says anything about
  authorization or opens a path, and no label line above it may narrow it; every other sentence goes to the model. A line break ends a
  sentence, so one item of a list no longer conditions another. "May but is not obligated to
  sponsor" no longer cuts. A cut code made says "(matched by phrase)". On 135 public postings,
  `qwen3.5:4b`, one draw: refusals cut 15 to 19 of 20 and wrong cuts 4 to 0 of 77 (only the
  sponsorship field set: 9 to 9, and 11 to 0); on 54 more, bars on citizenship cut 21 to 22 of
  41, none of the 13 others. The default local model stays `qwen3.5:4b`: `qwen3.5:9b`, `qwen3:8b`
  and `gemma3:4b`, measured the same way, each cut wrongly or missed more refusals. New results
  carry `requirements-v4`; stored ones are not checked again.
- **A release publishes images on GHCR; an install from one needs no build (#575)**: this
  supersedes v2.0.0's "the release target is a clone, not a published image". A version tag on
  `main` pushes `ghcr.io/drink970082/job-matchbook-web`, `-worker` and `-worker-browser`
  (linux/amd64 and linux/arm64; arm64 is built, not tested) under the version, moves `latest`
  only for the highest release tag, and creates the release with two assets: a
  `docker-compose.yml` generated from the repository's that pulls those images and builds
  nothing, and `env.example`. Only the workflow's own token is used. In a clone,
  `docker-compose.yml` still builds, as before. The `schema` service now runs the web image,
  which carries the Prisma CLI, and has no profile: it runs before web and the worker on every
  `up`, and a refused push now also keeps the web from being recreated (`docker compose logs
  schema`; containers started before keep running). When it fails on a `db/` its user cannot
  write, its log says why (owned by root: chown it; another UID: set `HOST_UID`/`HOST_GID`). The containers run as `HOST_UID`/`HOST_GID` at
  run time (`user:`). CI's new `Install` job plants every private file in the build contexts,
  checks that no image holds one, starts the stack from the generated compose file and an `.env`
  alone, and reaches the web and an MCP reply. **Upgrade**: nothing to do; `docker compose up
  -d --build` from a clone works as before.
- **A location entry is a country or a US state, matched as typed (#569)**: a US state (`Massachusetts`,
  `MA`) keeps only postings in that state, not the whole US; a US posting that names no state is
  kept with no verdict. The web and MCP `set_candidate_profile` refuse a city or an area (`Boston`,
  `Bay Area`), naming it. One stored before is still read as before and may stay while other fields
  are saved; Settings and `get_candidate_profile` (`locations_to_replace`) name it until it is
  replaced. A posting already evaluated keeps its verdict.
- **An AI client can store one posting it found (#570, X5)**: the MCP write tool `add_posting`
  takes a posting's URL, company, title and the text the client read (nothing is fetched) and
  stores it in progress, so both stages judge it like any other; `cut_reason` records the
  operator's cut with it. A job URL on greenhouse, lever, ashby, smartrecruiters, workable or oracle
  is stored under that board's id, so the board or the feed meets the same row later and closes it
  as its own; any other URL has the source `client`, which nothing closes, keyed by its whole query.
  A posting already stored with that id, or with that URL and title, is returned with its state and
  application, unchanged. The Jobs page and
  `source_lifecycle` say it was added by an AI client. Schema: `job_postings.added_by`, additive
  (`make db-push`).
- **Follow a company on Oracle Recruiting Cloud (#581)**: `oracle` is a watchlist source. Paste a
  career site's address (`{host}/hcmUI/CandidateExperience/{lang}/sites/{site}`, any page of it) in
  the web or give it to MCP `add_source`; the board check reads one entry of its list. Each pass
  reads the public list 100 at a time, newest first, judges the list's title, location and posted
  date before the one detail call a posting costs, and counts a posting absent only from a list
  whose ids add up to the total every page stated. A posting the feed found is the same row.
- **A text that suggests companies to watch, and several boards in one add (#585)**: Settings has
  "Suggest companies to watch", which has the AI client propose companies from the profile with their
  careers pages, claim sponsorship only from a public record, guess no address, and add the ones the
  user keeps. Sources takes up to 40 careers URLs at once, one per line: each is checked and added as
  a single add, in turn, and every line gets its result. A check no worker answers, or Cancel, stops
  the run and leaves the remaining lines in the form.
- **A Workday board walled past its first page is read on in the browser (#580)**: with browser
  sources on, a bot wall on a later list page or on a detail call no longer ends the board after
  the postings plain HTTP read. The rest is read through the career page from that request on.
- **Approving a sign-in reaches the Gemini app (#421)**: the consent POST is answered by a page that
  goes back to the client by a meta refresh and a link, not a 303. Browsers apply `form-action` to
  every hop of a redirect that follows a form, so the Gemini app's callback, which redirects on, was
  blocked and Approve seemed to do nothing. The consent form's `form-action` is now `'self'` alone.
- **The Gemini app signs in (#421)**: `/authorize` keeps a `state` of up to 8192 characters
  (Google's runs past the old 1000), and one longer gets the error page instead of an error sent
  back without the `state` the client needs to read it. The consent page names the button that
  makes a connect code. SETUP records which hosted clients signed in, and that the Gemini app
  keeps one custom app per hostname.
- **Hosted AI clients sign in by client metadata document (#421, stage 3)**: the authorization
  server metadata now lists `client_id_metadata_document_supported`, so claude.ai, Claude Code,
  ChatGPT, Codex and Antigravity name their vendor's published document as `client_id` instead of
  registering. Only those vendors' document URLs are fetched, from a public address the connection is
  pinned to (no private, loopback, CGNAT or IPv4-mapped address; no second DNS answer), with no
  redirect, 5 KB and 5 s at most, and 30 fetches a minute (ChatGPT's per-connection form counted
  apart); the document is kept a day or its shorter `max-age`, never under a minute, a failed
  fetch never touches the stored one, and one read within the day stands in while a fetch cannot
  run or read. Registration stays for the other
  clients. **Upgrade**: one new nullable column, `oauth_clients.expires_at`; run `prisma db push`
  first (the compose `schema` service does).
- **A posting open to U.S. citizens only is cut for a person who needs sponsorship (#572)**: the
  authorization check read only sentences with "sponsor", so "US citizens only", "U.S. citizenship
  required" and "must be a U.S. person" were kept. They are now retrieved and put to the
  model in a question of their own, and the cut says "open to U.S. citizens or permanent residents only". A preference, a
  "may be required", an export-control line that also takes a person who can get an authorization, and
  equal-opportunity text do not cut, and neither does a posting that may offer sponsorship. A posting
  that names no such status is not asked. New results carry the evaluator version `requirements-v3`; stored ones are not checked
  again.
- **Hosted AI clients sign in with OAuth (#421, stage 2)**: while a public URL is set, the MCP port
  is also an OAuth authorization server, so claude.ai, ChatGPT and the Gemini app connect with no
  key: dynamic registration (`<prefix>/register`) for those vendors' documented callback addresses
  and loopback only, `/authorize` with PKCE and a consent page, `/token` with one-use codes and
  refresh tokens rotated on every use (one used again more than 30 s later revokes its grant),
  hour-long access tokens bound to the public URL, `/revoke`, and `iss` on every redirect to the
  client. Every limit is global and counts only what an attacker gains from, so a flood of junk
  never blocks a valid refresh. There is no login:
  the consent page asks for a connect code, made in Settings, "Connect a hosted AI client" (one
  at a time, 10 minutes, one use). Approvals and revocations show in
  Activity. SETUP Path D says how to connect. PRINCIPLES 13 now names OAuth grants beside the
  keys. With no public URL the MCP port answers exactly as before. **Upgrade**: no schema change.
- **The public URL, and OAuth's resource side on MCP (#421, stage 1)**: Settings, "Connect an AI
  client", takes the public URL at which a tunnel exposes MCP (an own hostname, or a path such as
  `/ats` on a hostname another app owns) and checks each route of it from the web. While it is set,
  the MCP port also answers `<prefix>/mcp`, the protected resource metadata and the authorization
  server metadata at their path-inserted well-known paths, and a missing or wrong credential on `/mcp`
  gets a `401` that points at them; an OAuth access token for that URL is accepted with its grant's
  scope, and grants are listed and revoked in "Connected clients". Nothing issues a token yet. With
  no public URL the MCP port answers exactly as before. The claude.ai text joins the connection
  templates in Settings. **Upgrade**: four new tables, `oauth_clients`, `oauth_grants`,
  `oauth_tokens` and `connect_codes`. Run `prisma db push` first (the compose `schema` service
  does), then start the new web; the worker is unchanged.
- **claude.ai can connect through a public URL (#421, stage 0)**: SETUP Path D, "Hosted clients: a
  public URL", exposes the MCP port through a tunnel, with Tailscale Funnel as the example: a hostname
  of its own, or a path prefix with three routes on a hostname another app owns. A new template,
  `claude-ai.txt`, adds claude.ai as a custom connector with the key as a request header. Hosted
  clients reach port 443 only; the OAuth design records the check that showed it.
- **"Run a pass now" fixes (#551)**: a launch pass that `--run-now` forces is no longer dropped when
  a request holds the pass lock at launch and starts no pass; it runs once that request ends. A
  request that started a pass stands in for it. A request the worker
  answers too late is stored `expired`, and the page says the worker did not answer, not that its log
  says why. A failed write of the "started" answer is logged and no longer fails the pass.
- **"Run a pass now" (#551)**: a button on Activity, and in the setup checklist at the first fetch and
  once the profile is confirmed, asks the worker daemon to run a pass. The worker decides: one pass at a
  time, none within 15 minutes of the last start unless one is due anyway or the last one failed
  before any work, and none for a request older than 40 s. A requested pass leaves the interval where
  it was; one that runs when a pass is due anyway is the scheduled pass, and a tick skipped while a
  requested pass runs is decided again when it ends. The page says whether the worker started, refused (and until when), or did not answer. A pass
  killed with its daemon is now marked abandoned when the daemon starts again. MCP cannot start a
  pass. **Upgrade**: a new table, `pass_requests`, and a new column, `pass_records.trigger`. Run
  `prisma db push` first (the compose `schema` service does), then start the new worker and web; the
  new worker refuses a database without the column.
- **Client keys are made and revoked in Settings (#550)**: "Connect an AI client" makes a key from a
  name and a scope and shows it once, inside the text that connects each client; "Connected clients"
  lists the keys with their last use and revokes one from its next request. The two `.env` keys work
  as before and are listed as such. Only a page opened at localhost, a loopback address or a name in
  the new `WEB_HOSTS` line of `.env` can create a key. "Connect an AI client" in the setup checklist
  now ticks on the first authorized MCP request, not on the first write. The connection templates hold
  one `<key>` to replace, not a file to create. **Upgrade**: one new table, `api_keys`. Run
  `prisma db push` first (the compose `schema` service does), then start the new worker and web. To
  create keys from another address than the machine itself, set `WEB_HOSTS` in the root `.env`
  before `docker compose up -d`.
- **smartrecruiters, workable and oracle postings get their posted date (#557)**: `releasedDate`,
  `published_on` and `ExternalPostedStartDate`. The maximum posting age now applies to them, so their
  boards' old postings are dropped on the next pass; what is stored stays, with no posted date.
  No pass makes more requests for it, and a smartrecruiters board makes one less for each old posting
  it has not stored: one already stored and open still gets its detail call, so the list keeps it seen
  and a paused one still closes.
  icims, pinpoint and a recipe that maps no `posted_at` still give none, and the Sources tab
  says so: "No posted dates: the age limit does not apply" (`posted_dates` in MCP `list_sources`).
- **Board health says when a failing board was last fetched well, and why nothing was stored (#556)**: the worker stores on each watchlist
  row when a pass last fetched the board well, how many postings its last pass dropped by title and by age,
  cut by a requirement or found already closed, and whether the board has ever listed one. The Sources tab
  shows "last fetched well <date>" on a failed board, "40 listed, 0 stored: 30 dropped by title, ..." and "Listed nothing since it was added: check its
  address"; MCP `list_sources` returns the columns. A board that already failed before the upgrade
  says "last fetched well: not known yet" until its next good fetch. **Upgrade steps, in this order:** stop the worker;
  `make db-push` (the compose `schema` service does it), which adds six nullable columns to
  `watchlist` and changes no stored data; then start the new worker and the new web. The new web cannot
  read the watchlist without the columns; the new worker on the old schema records only the columns it had.
- **An AI client can read and change the source settings (#554)**: MCP `get_source_settings` and
  `set_source_settings` cover the Simplify feed, its categories, browser sources and the pass
  interval. A setting left out keeps its value, and the answer names what is still yours to do, such as
  installing the browser worker image. The AI provider, its keys and its caps stay in the web. The
  Sources form in Settings now saves only what you changed.
- **Setup texts send the user to the right place (#553)**: a site that needs a custom recipe names what
  the onboard-board skill needs (a coding agent, a checkout and Python on that machine) and that a
  hosted AI client cannot run it, on the Sources page and over MCP. Settings gives a container worker
  the `worker-browser` image and the rebuild command for browser sources, and the container command
  when "Test connection" gets no answer; the worker's own messages about the missing browser extra
  (a pass, a browser board, `make doctor`) say the same in its container. `.env.example` and SETUP document `WEB_BIND`: a private mesh
  address only, never `0.0.0.0`.
- **A pass that only fetches needs no AI provider (#552)**: until the profile is confirmed, a
  missing provider no longer fails the pass `settings_invalid`, so a new install sees postings
  before it chooses and pays for one. A malformed stored value still fails it, as does what the web
  refuses to save (a stage's own provider with no default one, a spend cap with triage not on
  `openrouter-native`). A profile the pass cannot read no longer stops the daemon: it is recorded
  `profile_invalid` and logged, as `settings_invalid` is. The confirmation now
  refuses without a default provider, in the server action too, and the setup checklist asks for
  the provider after the first fetch. On a confirmed profile nothing changes.
- **Boards can be put back and moved, and are checked before they are added (#558)**: a removed board
  has "Put back" in the removal message and on its Activity line, recipe included. The Sources tab
  edits a board's name and address; on the same platform, a stored posting stays open while the new
  address lists it. The Sources tab now
  has the worker check a board before adding it, as MCP `add_source` does, which replaces the immediate add
  of #415; a board that did not pass is added only with "Add anyway", or `add_anyway` over MCP when the
  operator says so and a check refused it. A careers page on a company's own host is tried as a Phenom board,
  which is stored only when its check passes.
- **More postings that are gone get closed (#329)**: the closure re-check takes kept postings first,
  then those in progress, and no longer spends its 50 checks on cut ones, which had kept it from
  ever reaching a kept posting. phenom postings are re-checked too, and close on the API's own 404.
  A smartrecruiters posting whose detail says `active: false` closes, from the list and from the
  re-check, and its boards now also close by absence when a list adds up to its `totalFound`. A
  `custom` recipe can set `complete_list`: absence then counts on a pass whose different ids equal
  the total at `total_path`. No stored recipe sets it; opt a board in by hand. Boards of the
  absence types that are not on the watchlist (their postings came from a feed, or the board was
  removed) are listed once a pass, about one request each, for closure only, and for 14 days after a
  posting closed there, so it can reopen. The Activity strip names how many were
  listed, failed and closed postings, and the fetch line how many postings its lists closed. An id
  that is on a list but did not come back, or that another board lists for the same posting, now
  ends the posting's run of absences. A board that moved to a new slug on the same source no longer
  loses postings to its old address: on greenhouse, lever, ashby, workable and pinpoint they take
  the new slug, and on workday, phenom and smartrecruiters the re-check skips what a watched board
  listed in the same pass, and holds a company's other addresses while one of its boards was not
  read; Activity counts those. A phenom board still throttled past its
  first list page now shows the rate limit as its health instead of `ok`.
- **A text that fills in your profile from your resumes (#555)**: Settings, "Texts to give your
  client", has one to paste into an AI client, with your resumes attached there. The client says which
  work fits and why, asks what a resume cannot say, shows the whole profile, then saves it over MCP
  once you agree, or prints each field for you to paste. Job Matchbook never gets the resume. "Set me
  up" now also asks for the title words to leave out, the minimum salary and the maximum posting age. Target
  roles, Open to and Not interested take a pasted block, one entry per line, without leading bullets or
  numbers, up to 30 entries. Both texts say that the location check works by country.
- **`apscheduler` is held below 3.11.4**: that release moved an hourly tick across a half-hour
  clock change, and the worker tests failed on every branch.
- **The two one-shot upgrade scripts leave the tree**: `rename-tables-389.mjs` and
  `clear-first-stored-dates-472.mjs` and their tests are deleted, now that both have run on the
  live install. Their upgrade steps take them from git at `43e20e7`.
- **A Workday board behind the bot wall is read through its career page (#401)**: with browser
  sources on and Playwright installed, a Workday board whose list answers plain HTTP with the
  Cloudflare challenge is read again in Chromium, not failed. The worker opens the board's career
  page in the stealth-patched context (the `browser` executor's, with its SSRF guards), waits for
  the page's own list call, and sends the list and detail calls as the page's own requests, through
  the same pacer and stub gate. The page's wall is a passive one: nothing answers a challenge, and a
  page that is still walled stays `bot_wall`. The pacer now remembers a wall per client (plain HTTP,
  browser) and a rate limit per host. The Workday adapter takes a board's total from the first list
  page alone: Workday says 0 on the later ones, so a board stopped after 40 postings. Live, two walled
  boards (5 and 2,000 postings) answered the page in 2.5-3.3 s, with 3 descriptions each.
- **The two Citadel browser recipes match the current pages (#406)**: both sites moved to a new
  build, and the stored recipes matched no card. The new recipes read `a[data-career-card]` cards
  (title `h3`, location `[data-career-card-content] p`), page with `?page={n}`, and take the
  description from `[data-career-details-description]`; the watchlist rows are updated at deploy.
  Live with the stealth context: Citadel Securities lists 79 of its 79 postings and Citadel 66 of 66,
  and detail pages give 1,957-3,872 characters. Two executor changes were needed for that: a list
  page is read once its cards held still for 2s (the client swaps page N in for the server's
  page-1 cards up to about 1.3s after they appear; a browser list page costs 2s more for it), and a page that adds nothing is asked for once
  more after a 5s pause (Citadel Securities answers 403 to the scripts of the second page load). The
  fixtures are captured from the current pages.
- **The candidate profile form uses the glossary's words (#437)**: the component is
  `CandidateProfileForm` (was `SettingsPanel`), and its sections are Scope, Requirements, Background,
  and Preferences and maximum required years. The form and the setup checklist no longer say a
  requirement cut is free or comes before any paid model, nor that triage runs on a paid model: the
  requirements stage calls a provider too, and either stage may run on the default provider. "Hard
  requirement" is "requirement" everywhere but the requirements stage's prompt: in the checklist, the
  confirm refusal (`Set at least one requirement first`), the MCP `override_job` description and the
  "Set me up" text. The note beside Save says a change to the maximum required years checks no waiting
  posting again. The glossary gains **background** (the education and experience rows). The worker runs the shared
  fixture's setup cases for the requirements and triage steps, and its unused `profile.JSON_FIELDS`
  is gone.
- **CI runs the scheduler tests, and the coverage floors hold what is covered (#486)**:
  `requirements-dev.txt` carries `apscheduler`, so the four tests of the daemon's scheduler wiring
  import it instead of skipping themselves in CI, and `_run_scheduler` is no longer excluded from
  coverage. The worker's floor is 95% (measured 97.6); the web's is 94% statements and lines, 91%
  branches and 88% functions (measured 97.8, 94.2, 91.4). A new test fails when a string in any
  worker module holds `CREATE`, `ALTER` or `DROP` of a table, index, view or trigger.

- **`run.py` keeps the command line and the wiring of a pass (#444)**: the schedule is
  `schedule.py`, the pass lock `lock.py`, and the daemon's polls for connection tests and board
  checks `polls.py`. Nothing the worker does changes.
- **The worker's dead branches and stale text are gone (#445)**: the requirements stage exports its
  deterministic gate on a posting (`requirements.deterministic_gate`), which the fetch-time gate, the
  dry run before confirmation and a given-up posting call. The pass lock has no fallback path in the
  temp dir: a pass always locks beside its database. The feed loop no longer tests for the one feed
  there is. The example service unit names triage as a stage, not an optional one.
- **`apps/worker/resume/` is gone from the repository (#438)**: its README and two `.example` files
  belonged to a retired onboarding; nothing reads the folder. It stays ignored, and the privacy check
  now refuses every file in it, a README or an `.example` included, since an older install may still
  hold a private resume there. Files you keep there are untouched.
- **The gate files say less that is personal, unused or out of date (#488)**: `.claude/settings.json`
  no longer allows commands through `rtk`, a tool outside this project (put such rules in your own
  `.claude/settings.local.json`, now ignored); the five unused Next.js starter images leave
  `apps/web/public/`; the compose file gives no count of server actions; the compose and Makefile
  health-check comments state their constraints without their history; `.editorconfig` and
  CONTRIBUTING say TypeScript uses four spaces, as the code does.
- **The stage queues take new postings in the order they were stored, latest first (#387)**: the
  requirements stage and triage order the postings they have not tried by id, the latest stored first,
  as they nearly always did. A posting whose application was unlinked no longer goes to the front: its
  unlink time was the one value that ordering read. The closure re-check takes postings never checked
  first, then the oldest attempt, each by id.
  - The column `job_postings.updated_at` goes: nothing reads it, and only a link or an unlink wrote it.
    MCP `get_job` and the posting fields of other tools no longer return `updated_at`. This version runs
    with the column still there, but a database where an application was ever linked or unlinked holds
    a time in it, and the push refuses to drop it. In Docker the `schema` service then fails and the worker
    does not start. So drop it yourself before the push: stop the stack, back up `db/`, set `DB` and
    `node24` as step 1 of "Upgrading past the never-evaluated postings" says, and run

    ```bash
    node24 -e 'const { DatabaseSync } = require("node:sqlite")
    new DatabaseSync(process.argv[1]).exec("ALTER TABLE job_postings DROP COLUMN updated_at")' "$DB/applications.db"
    ```

    then `make db-push` (or start the compose stack), which has nothing left to drop there. Pushing with
    `--accept-data-loss` instead rebuilds the table, and SQLite then gives a new posting the id of the
    newest one ever deleted. On a database that still needs "Upgrading past the never-evaluated
    postings", do not push: step 5 of that list drops it.
- **A posting whose requirements check keeps failing goes on to triage (#471)**: the requirements stage
  gives up on a posting after the third failure that can be its own (no cause named, the stage's own
  code, a timeout). Each one counts when the provider next answers another posting, in that pass or a
  later one, unless an outage failure, a breaker trip or a pass in which no call answered comes first. An outage, a login or a quota
  failure never counts. The location and title rules still apply, the sponsorship phrase list does
  not, and triage judges the posting: nothing is cut for a check that did not run. Before, such a
  posting stayed in progress for good and cost a call on every pass.
  - Its reason, in the web and MCP, starts with `requirements_given_up`. The Activity line of the
    requirements stage says how many it gave up on.
  - A posting whose check failed is retried in turns with the new ones, and the two take the lead
    in turn from pass to pass, so a call cap the new postings use up no longer leaves it behind for
    good, and new postings get at least every other call. At a call cap of 1 a posting that always
    fails is never given up: it takes every other call. A failed recheck after a
    requirement edit keeps the result it rechecks: the posting is counted waiting again. A
    requirement edit starts the count again.
  - The cost: a provider failure that names no cause (an HTTP 5xx or 529, a CLI error the worker
    cannot read) or a timeout counts like the posting's own when an answer to another posting
    follows it. A provider that fails that way on and off can give up a posting that is not at
    fault; it then goes to triage without the model's checks. Five or more postings that always fail, with no new posting between them,
    trip the breaker on every pass and count nothing until new postings arrive.
  - The database gets three columns, `requirements_verdicts.failed_attempts`, `failure_pending` and
    `failure_candidate_hash`, and the worker does not start without them: run `make db-push` (the
    compose `schema` service does it). On a database that still needs "Upgrading past the
    never-evaluated postings", do not push: step 5 of that list adds them, also when you ran step 5
    before this version.
- **You can set a minimum salary (#491)**: a new profile field, "Minimum annual base salary (USD)"
  (`min_base_salary`, a whole number from 15,000), in Settings and MCP `set_candidate_profile`. The
  requirements stage cuts a posting that states an annual base pay range in USD whose top is below
  it, with a note such as "stated maximum USD 95,000 is below 100,000". Blank, the default, is no
  salary check: the model is asked nothing about pay.
  - Every other posting is kept: one with no salary, with a single figure ("from $95,000", "up to
    $95,000"), with hourly pay, total compensation or another currency, and one whose range reaches
    the minimum. So is one that names more money than the range's top anywhere, such as another
    level, a total or a large benefit, that says "or more" after the range or only "compensation" beside
    it, or whose "$" may be another country's. Nothing is ordered by salary.
  - The question goes into the call a posting already gets. If the minimum is your only
    requirement the model has to read, each new posting now costs one call.
  - The number applies to postings with no verdict yet. Those waiting for triage are checked again, at most
    one call each, as after any changed requirement. **The first pass after the upgrade does that once even
    if you set no minimum.**
  - The database gets one column, `candidate_profile.min_base_salary`, and the worker does not start
    without it: run `make db-push` (the compose `schema` service does it). On a database that still needs
    "Upgrading past the never-evaluated postings", do not push: step 5 of that list adds it.
  - The model's answer wraps its facts in `requirements`, not `screen`. It is never stored. New results
    carry the evaluator version `requirements-v2`; stored ones are not checked again for it.
- **An "advanced degree" is not read as a required PhD**: a posting that asks for an "advanced degree
  (preferably a Ph.D.)" was sometimes cut for a user with a master's. The question to the model now
  says what the words mean. Stored verdicts do not change. `make eval-requirements` runs `codex` at the
  worker's effort, `medium`, not at the CLI's own.
- **A pass problem shows on every page, and Activity is no longer a tab (#448)**: when the last pass failed, the
  worker may be stopped or hung, a stage was skipped, or Codex or Claude Code needs a new login, one line above
  every page says so and links to Activity. Before, only the Activity page did, so a stopped worker looked like a
  day with no new postings. A board that fails shows no line: the Sources page has board health. During
  setup the line does not repeat the checklist.
  - Settings links to the Activity page, at the same address. The tab bar now fits a 390 px wide phone screen.
  - The line says what the last pass found: after you add a key or log in again, it goes with the next pass.
  - A triage skipped for want of an OpenRouter key says where to add one, and one skipped for a too long profile says so.
  - MCP `get_ats_overview`: `last_pass.problem` names a skipped stage too, where it was null, and the new `login_problem` names a
    subscription that needs a new login.
- **A recipe board that stops listing postings says so (#402)**: when a site changes and a recipe
  matches nothing any more, the board read "Board listed nothing", as if the company had no open jobs. A
  recipe board (`custom` or `browser`) that lists nothing and has stored postings now reads "Listed
  nothing, and has stored postings" on the Sources page, is under "Needs attention", and has the health
  `stopped_listing` in MCP `list_sources`. The worker cannot tell a changed site from a page that did not
  load or a board with no open job: look at its careers page.
  - A browser board whose first list page is a Cloudflare challenge has the status `bot_wall`, where it
    read as an empty board, or as healthy when its later pages listed postings. Those are stored, and
    the first page is asked for once more; with none, it counts as a failed board.
  - A recipe board added again under another slug does not know its old postings, and reads "Board
    listed nothing".
  - A worker that renders browser boards without `playwright-stealth` says so once per pass, and `make
    doctor` has a "browser extra" row while browser sources are on. The `worker-browser` image and
    `requirements-browser.txt` include it.
  - A saved prompt or script that looks for the health `empty` to find these boards needs `stopped_listing`.
- **A posting with no posted date says when it was first seen (#472)**: the day the worker stored
  it was shown as its posted date, so an old posting found today read "today". Such a posting now
  reads "first seen today" on the Jobs page and "first seen 2026-06-01" in the link dialog. The
  order of the list and "Posted within" use that day for it, so it keeps its place.
  - MCP `list_jobs`, `get_job` and `suggest_application_links` return `posted_at: null` for it,
    beside `created_at`, the time it was first stored. `posted_since` counts from that day.
    A saved prompt that computes an age from `posted_at` must expect null.
  - iCIMS, Oracle, Pinpoint, SmartRecruiters and Workable boards give no date, nor does a recipe
    that maps none. `max_age_days` keeps a posting with no date, as before.
  - Postings stored before keep the day they were stored as their posted date until you run
    the script of "Upgrading past the stored posted date" below.
- **A rescued posting gets its description (#441)**: on iCIMS, Phenom and recipe boards a posting
  that fails a location, internship or contract requirement is cut from the board's list, before
  its text is read. Rescued, it stayed a kept posting with nothing to read. The next fetch of its
  board now asks for the text, once, and stores it. The stored verdict does not change, and a
  stored description is never replaced. A posting the board no longer lists stays without one.
  It is asked for after the board's other postings, so one that keeps failing holds none of them back.
  - The posting's dialog says that no description is stored, and what could fetch it. MCP `get_job`,
    `list_jobs` and `get_job_description` have `has_description`.
  - Postings rescued before are asked for too, on the first pass after the upgrade.
  - On iCIMS and recipe boards the first detail page behind a bot wall now ends the detail calls of
    the board for the pass, where three did, and the board's health is `bot_wall`, where it was `ok`. The
    text of a challenge page is not stored as a description.
- **The 7-day intake funnel starts at the new postings, and its last figure is "kept" (#450)**:
  a listing counted again in every pass that listed it, so the first lines of "Last 7 days" were sums of
  repeats. They are gone: it starts at "New postings stored". "Latest pass" still has every line, from the
  listings seen. "unaccounted" is never negative now: postings stored by a board that then failed
  count as listed. The note under the table said that your own cuts and rescues are not in
  the figures; they always were.
  - The setup checklist shows the latest pass, where the drops by your title lists are, and counts every
    posting let through so far instead of the last 7 days'.
  - **Upgrading: MCP `get_ats_overview` has another `intake_funnel`.** A saved prompt or script that reads
    it needs these changes; the tool's description names the new fields. `open` is `kept` in both
    parts. `latest_pass` has `started_at` where it had `since`, and no `passes` or `passes_without_intake`.
    `last_7_days` has `stored`, and no `dropped` and `new` stages: find a stage by its name, not its place.
    `get_setup_status.intake` is the same funnel with `in_progress` added. Reload an Activity page
    that was open during the update.
- **The figures above the Activity page come from the pass records (#452)**: "Triage cost, 7d" adds what
  each pass of the last 7 days says it spent. It read the last attempt on each posting,
  so a retry hid the cost of the attempt before it. What a pass spent before it was killed
  or failed during triage is not recorded, so it is missing. "In progress" replaces "Waiting for triage" and counts every posting
  in that state, also one the requirements stage has not judged; how many wait for
  triage is in the triage line of the last pass. "Triage judged, 24h" and "Triage failures, 24h" are gone: each
  pass's line has both.
- **The Activity timeline is the list of what was changed (#451)**: one line for each change you
  or your AI client made, newest first by when it was made, as far back as the record goes. Before, it mixed them
  with the applications by date applied and stopped after 500 lines. Each line shows its
  date and time in your zone; a new application and a status change also name the day they are for when
  it is another one: "Acme - Engineer -> Interviewing (on 2026-11-10)". An application or a status from before
  changes were recorded is no longer here; it is on the Applications page as before, and no data
  is deleted. A rescue of your own cut reads "Took back the decision to cut", a cleared
  override too, and a change whose record cannot be read shows its number instead of "undefined".
- **The last pass says what it did, on the Activity page and over MCP (#447)**: the requirements line
  gives how many postings were checked and how many were cut, then the provider calls. It gave the calls as "checked".
  Postings your requirements cut as they were fetched are not in these numbers; the intake funnel has both, of the postings its own passes stored.
  Deferred postings name what held them back, "stopped: call cap" or "stopped: breaker". The closures line turns into a
  warning when more than half of its checks were inconclusive, which is usual today (#329): a closed posting
  may still be shown as open.
  - MCP `get_ats_overview.last_pass` has `problem` and `lines`, the texts of the Activity page. A pass whose triage was
    skipped for want of a key read only `ok`.
- **The pass record calls a cut a cut (#449)**: the requirements stage's figures used "disqualified" and "would discard"
  for what every other part of the product calls cut. Nothing in the pass changes, and the web shows the same texts.
  - **Upgrading: MCP `get_setup_status.wouldDiscard` is `wouldCut`.** A saved prompt or script that reads it needs the
    new name.
  - Update the worker and the web together. Stored records are not rewritten: until the next pass, the last pass has no
    closures line, its requirements line has no number of postings checked and cut, and before you confirm the profile
    the setup checklist does not say how many postings would be cut.
  - For a script that reads `pass_records.counts_json`: `expire` is `closures`; in `requirements`, `disqualified` and
    `disqualified_by_reason` are `cut` and `cut_by_reason`, `would_discard` and `would_discard_by_reason` are `would_cut`
    and `would_cut_by_reason`, and `saved` and `changed` are gone.
- **A Workday board behind a bot wall says so, and is no longer retried (#400)**: most Workday
  sites answer the worker with a Cloudflare challenge page sent as HTTP 429 or 403. It was read
  as a rate limit: four requests and about 14 seconds of waiting per board on every pass, and
  `http_429` as the board's health. It is now the category `bot_wall`, in the board's
  `last_fetch_status`, in a posting's latest check, and as "blocked by a bot wall" in the web.
  The worker does not try to get around it.
  - One request per walled Workday site per pass, over the board fetch, the feed and the closure
    re-check. The next pass asks again.
  - The re-check's 50 postings per pass go to boards that answer. At most ten
    requests that meet the wall come on top of them; with more walled sites than that, the
    sites take turns over the passes. A walled board's postings keep their place in the queue,
    show `bot_wall` as their latest check instead of an old `http_429`, and are never closed by
    it. One company that is always challenged does not stop the others served from the same
    host, as all of SmartRecruiters' are. The pass's Closures line counts them: "312
    not re-checked, their site is behind a bot wall". The first pass after the upgrade
    checks postings of other boards that have waited behind Workday's.
  - A board that meets the wall part-way keeps the postings already read; a later pass adds the
    rest.
  - A real rate limit is retried as before. A block page and a site's own 403 stay `http_403`.
  - A saved script that looks for `http_429` to find these boards needs `bot_wall`.
- **A board whose detail pages are down stops after six failures (#397)**: on phenom, Workday
  and SmartRecruiters each posting costs one detail request, and a board of 800 postings made
  800 failing ones. After three failures in a row the worker tries three postings further down
  the list; when those fail too the board stops for the pass, the log says so, and the board's
  health is the new category `detail_breaker` ("detail pages failing, stopped early"), or
  `http_429` when the last answer was a 429. What was read before is stored; the rest is not stored
  and not taken for closed, and a later pass reads it, unless it is stopped at the same place.
  On phenom and SmartRecruiters a rate limit gets up to three waits first (`Retry-After`, else
  4, 8, then 16 seconds), so a short one does not stop the board; a longer one, or one that keeps coming back, does. A few bad postings, side by side or
  scattered, or a posting that answers 404, stop nothing.
  - The board's figures, and the pass's `listed`, count only what was read, so they drop on a
    pass that stops a board.
- **phenom uses the same request pacing as Workday (#398)**: its requests to one host are at
  least half a second apart, so a large board that answered faster takes longer to read. The
  waits, the retries and the 30-second cap on a rate limit are as before. A Cloudflare
  challenge is named `bot_wall` there too, with no retry. On Workday a `Retry-After` of zero,
  or a date already past, now waits 2, 4, then 8 seconds, as phenom did, not half a second.
- **The profile form saves only the fields you edited (#436)**: a Settings tab opened before
  another tab or your AI client changed the profile no longer puts the older values back. After a
  save the form shows what is stored, and names the fields that changed since it last showed them,
  also beside the Confirm button. If a field you edited was changed in the meantime, nothing is
  saved: the form shows the value stored now, and a second Save replaces it. MCP
  `set_candidate_profile` works as before.
  - A save with no edit writes nothing. On a new install it stored an empty profile.
  - A confirmation that gets no answer within 10 seconds says that it may not have happened,
    and the page is read again.
- **The web reads a board URL by the worker's rule (#413)**: the Sources form and MCP
  `add_source` took `careers.smartrecruiters.com/oneclick-ui`, a page of the platform, for a
  company, and a Workday host written with a percent-encoded or non-ASCII character. Boards already
  on the watchlist are not touched.
- **A board added in Sources is checked at once (#415)**: the add is immediate as before, and
  the worker then reads the board's list. The row says "Checking the board", then "Lists
  postings" or why the check failed, with a button to remove the board. A wrong address
  read "Never fetched" until the next pass, up to a day later. The board is never refused or removed for
  its check. Without a running worker daemon the row reads "Not checked". Restart the worker
  with this version: an older one answers only within 40 seconds of the add.
- **Settings has "Connect an AI client" (#477)**: the connection commands and the texts to give
  your client are there for good. They were only in the setup checklist, which goes away when
  setup is complete; its step now links to the section.
  - New: a command for Gemini CLI. Google serves it only to paid API keys and to Gemini Code
    Assist Standard and Enterprise licenses since June 18, 2026.
  - "Set me up" saves your profile and adds boards only once you agree, and ends by telling you
    what is left to do in the web: choose the AI provider, and confirm the profile. "Log an
    application" and "Update statuses from my email" say the rules your client has to keep: no
    duplicate, no guess, and nothing written from your email before you confirm it.
- **Catch up from older email (#478)**: a new text in Settings, "Connect an AI client", has your
  client go through every application still at Applied, search your mail from the day you applied,
  and propose what it finds in batches. No message found is reported, never recorded.
  - **A status is recorded once per day for an application**, in the web and over MCP: the same
    status on the same day is refused, and the message names the history row that has it and the
    current status. A second reading of the same mail, with the same date, leaves no duplicate, in
    whatever time zone the server runs. Two exceptions: a status recorded before this version counts
    on the day your history shows, which can be a day off; and a change your client records without
    a date is on the server's day (`TZ`). To take back a wrong status, delete it in the history; choosing the earlier one again on the day it was recorded is refused.
- **MCP `list_jobs` can search description text (#479)**: `search_descriptions: true` also looks for
  `search` in the descriptions, as "Search in JD" does on the Jobs page. Off by default.
- **An unexpected MCP failure is logged whole (#480)**: the client is told to check the server, and
  the web's log now has the error and not only its type. Notes and descriptions are left out of it.
  - **`list_jobs` and `get_job` no longer return `source_absent_count`**, an internal count that was
    never meant to be there. The other fields are the same, and a new column no longer appears by itself.
  - The server reports the version of `package.json`, and the web page describes itself as what it is.
- **Kept means not known to be closed (#481)**: MCP told your AI client that kept postings are "open
  at their source", which the product does not know. It now says what is known, where to read when
  the source last listed a posting, and to check its page before recommending an old one.
  - On the Jobs page a kept posting says "Last seen 12d ago" when it was neither seen at its source
    nor confirmed by a check in the last 7 days. What is listed, and its order, is the same.
- **A sponsorship cut says what made it (#425)**: "no visa sponsorship offered" when the model
  read the posting's sentence as a refusal, "no visa sponsorship offered (matched by phrase)" when
  the fixed phrase list did because the model gave no label. The same postings are cut, under the
  same code `authorization`. A cut stored before this keeps its note, which names neither.
- **A location that cannot be read is not a passed check (#428)**: "EMEA" or "London, ON" names no
  country for certain, so the posting is kept, as before, but its stored requirements result no
  longer holds a passing `location` entry. A posting for which no other check reached an answer
  counts as `unknown` in the pass record, not as `passed`. Nothing stored is checked again.
- **A location cut's note says "located in India", not "on-site in India" (#428)**: the old words
  were false for "Remote - India" or a hybrid posting. "Santiago, Chile" also names Chile now,
  not the Dominican Republic. The same postings are cut; a cut stored
  before this keeps its words.
- **The requirements stage stops calling a provider that dies in the middle of a pass (#442)**:
  after five failed calls in a row, as triage does. It stopped only when nothing had succeeded
  before, so a provider that died after one answer was called once for every posting left. The
  postings not called stay in progress for the next pass, and the Activity page says
  "stopped: breaker" ("stopped: limit" for the call cap).
  - `provider_error` now always means a provider failure that names no cause, and
    `requirements_error` a failure of the stage's own code. Failures already stored keep their word
    and are retried as before.
- **A requirements cut says what it found (#455)**: the Jobs page reads "Cut by the requirements
  stage: location, located in India" where it said "location" alone, and MCP has the same text in
  `reason.text` of `list_jobs` and `get_job`, which was null for these cuts. Postings cut before this
  version show it too; a stored "on-site in India" reads "located in India", since it was also said
  of remote and hybrid postings. The codes and the counts by reason are the same. The text can come from a
  model or the posting: it is one line of plain text, at most 300 characters for each failed
  requirement, and the MCP descriptions tell the client to treat it as data.
- **The Applications table never ends on an empty page (#467)**: deleting the only application of
  the last page shows the page before it. The table no longer reads its rows a second time right
  after the page opens. After the browser's Back or Forward, and when a change made on the Jobs
  page ends while this one opens or later, the rows, figures and charts are read again. Before, an
  application marked on a slow connection could be missing until a reload.
- **The category menus include the categories already in use (#465)**: an import or your AI
  client can store a category that is not in your list, and one you remove from the list stays on
  its applications. The filter above the Applications table now lists these after your own, and
  the edit form shows the application's category instead of the first one of the list. An
  application with no category reads "No category" there. Adding an application and Mark
  Applied offer your list, as before.
- **The Jobs search waits for you to stop typing (#456)**: it is sent 300 ms after the last
  keystroke instead of at each one. The other filters apply at once, with the text typed so far.
- **The Jobs page has one name and plainer words (#458)**: its title is "Jobs", as the tab says.
  The message after a cut is "Cut: not interested" (it said "Hidden"), and the stored reasons are
  "Not interested" and "Rescued", without "(web)", which repeated who decided; reasons already
  stored keep their text. The line above the list is always the same: that triage is not set up
  is said by the setup checklist, on every page.
- **Read a description and decide in one place (#457)**: the detail dialog on the Jobs page has Not
  interested (kept, in progress) and Rescue (cut), with the same Undo as the row. The
  description has the height that is left instead of a small box of its own, and the actions
  stay in view under it. The dialog opens with the keyboard on the text and gives the focus
  back when it closes. "Open Posting" is gone for a posting whose address is not http(s), as
  in the table, and so is the "Applied" badge, which no listed posting could show.
- **Rescuing your own cut gives the posting back its verdict (#454)**: Rescue on the Jobs page
  always stored "kept", so a posting you had cut before it was judged became kept by you,
  whatever triage would say. Rescue now clears your cut when the product did not cut the posting:
  an unjudged one is in progress again. On a posting the product cut it keeps it, as before.
  - Each message names the state the posting is in afterwards, Undo included: "Rescued: it is in
    progress, not judged yet". A posting that closed, or that you applied to, keeps its place.
  - Undo takes back its own action only. When something newer was decided on the posting, in
    another tab or over MCP, it changes nothing and says so. The Activity page shows an Undo as
    made in the web, also when it restores an override your AI client had set.
  - Not interested on a posting that is already cut, from a second tab or an old list, changes
    nothing: it says "Already cut" and offers Rescue.
  - A message can be clicked while a dialog is open, on every page.
  - **MCP `override_job` answers with `state`**, where the posting is after the write (`closed`,
    or null with an application, when the override moves nothing). Its name and inputs are
    unchanged.
- **The quota bar shows every subscription the settings use, and a logged-out Claude Code says
  so (#419)**: `quota.json` holds one entry per provider (`codex`, `claude-code`) instead of one
  in all, and the Activity page shows each with its own "as of" time, from the snapshot and no
  longer from the file's date. A logged-out `claude-code` shows the command that logs it in again,
  as `codex` did; the bar kept its old numbers.
  - **What the CLI's own calls said in the pass decides**: calls that failed for the login show the
    notice even when the stored files look fine (an expired token that can no longer be renewed),
    and an answered call takes it back. `codex` logged in with an API key shows no notice: it has
    no subscription usage.
  - A `claude-code` call that fails for the login or the usage limit is now counted as
    `provider_auth` or `quota_exhausted` in the requirements stage and the connection test; it was
    `provider_error`, because that CLI prints its error on stdout. Triage failures still show
    `provider_unavailable`.
  - A job description that says "please log in" or "usage limit" no longer names the cause of a
    failed `codex` call, which repeats the description in its error output. Nor does the model's
    reasoning when the call is stopped, or an error answer (HTTP 400) that quotes the description.
  - The `[quota]` log lines no longer quote an exception or an answer, which could hold the token
    or the account's e-mail address: they name the exception's type and the answer's keys. **If you
    shared a worker log, look for `[quota]` lines in it.**
  - A snapshot from before the update is not shown: the bar says "No Codex usage recorded yet"
    until the next pass replaces the file. Update the web before the worker, or both together
    (the Activity page of an older web cannot read the new file), and reload an Activity page
    that was open.
  - A script that reads `quota.json` or `/api/quota` finds the snapshot under its provider's name, or
    in `snapshots`. The name `claude` is `claude-code`, and the field `codex_home` is gone:
    `login_command` holds it.
- **The worker has no default database, reads no Ollama variable, and shows the quota of each
  subscription a pass used (#443)**. The provider wiring moved out of `run.py`; requests,
  verdicts and the stored model names are the same.
  - **`--db` has no default.** With neither `--db` nor `DB_PATH`, the worker exits with status 2 and
    names `DB_PATH` before it opens anything, `--test-connection` and the daemon included, and
    `make doctor` fails its database row. A path with no file there is refused the same way; the
    worker created an empty database. Without either it opened `apps/web/prisma/applications.db`, which no
    install step creates. **A native worker needs `DB_PATH=<path of the web's database>` in
    `apps/worker/.env`, or `--db` in its command line.** If the service unit passes `--db`, it
    starts as before; set `DB_PATH` too, for `make doctor` and passes run by hand. The Docker
    install sets it and needs nothing.
  - **`OLLAMA_NUM_CTX` is no longer read** from `.env` or the environment: the context window asked
    of Ollama is 8192 tokens, and each stage sends at most 16384 characters of a description to
    any provider (only `openrouter-native` gets all of it), the values without the variable.
    Delete the line from `apps/worker/.env`; a worker that ran with another value now runs with
    these, and its new verdicts store `jd16384` in their model name.
  - **The quota is read for the triage stage's subscription too**, when it is not the requirements
    stage's: `codex` for one and `claude-code` for the other show two bars. One more free request
    per pass; a triage stage that was skipped sends none. Nothing to do.
- **Security clearance is a fixed list (#434)**: `none`, `confidential`, `secret`, `top secret`
  or `ts/sci`, or blank for "do not check". It was free text, so a typo of `none` switched the
  check off without a word. Settings offers Confidential now, which only the MCP description
  named, and MCP `set_candidate_profile` takes exactly these words. What is cut is the same: only
  `none` cuts, and only postings that require a clearance.
  - **A value that Settings or the MCP description offered needs nothing from you**, in any casing
    and with spaces around it: it reads and cuts as before. One stored with capitals ("Secret") has
    the postings waiting for triage checked once more, up to one requirements call each.
  - **Any other stored text ("ts-sci", "active Secret", a typo) stops the passes until you replace
    it**: the next pass fails, is recorded once, and no other runs, so nothing is fetched or
    evaluated. The Activity page says `profile_invalid`. Open Settings: the value is marked "not
    accepted". Choose one from the list and save, or have your AI client set
    `security_clearance`. The worker then runs a pass at its next hourly check if one is due.
  - If a pass is due when the new worker first starts, the worker exits with a traceback.
    Compose and the systemd example start it again. **A worker you started by hand in a shell
    stays down: start it again after you correct the value.** To avoid all this, look at the field
    in Settings before you start the new worker.
- **Each fixed word list lives with its owner (#390)**: `constants.ts` keeps the application
  statuses and the actors. The profile's words are in `candidate-profile.ts`, the board sources in
  `sources.ts`, the chart statuses and status colors in `application-status.ts`, the default
  categories in `category-actions.ts`. No behavior change.
- **`db.py` reads and writes rows; the rules are with their areas (#386)**: how many failed
  attempts end triage, and the reason stored then, are in `triage.py`; which failed passes do not
  count, and whether a board is owed its first fetch, are in `run.py`. The unused `upsert_setting`
  is deleted. No behavior change.
- **The profile's fixed words have their own module (#427, #435)**: `profile_vocabulary.py` holds
  the degree ranks and the work-authorization values, and `config.Candidate` is gone. The
  prompt helpers other modules import have public names. No behavior change.
- **The requirements stage reads `work_authorization` by value (#424)**: sponsorship is checked
  for `needs visa sponsorship` alone, not for any text with "sponsor" in it. Every value the
  profile accepts gives the same result as before.
- **The requirements stage reads one degree shape (#423)**: a provider reply with the single
  `required_degree`, which the prompt no longer asks for, is now no answer on the degree.
- **The Ollama adapter is in `requirements/backends.py` (#422)**, beside the other three. No
  behavior change.
- **The watchlist and the pass record have their glossary names in the database, and board
  health says stored, not kept (#389, #414)**: the table `watched_companies` is `watchlist`,
  `worker_runs` is `pass_records`, and the column `last_kept` is `last_stored`. **Stop the
  worker and the web, then run the rename of step 6 of "Upgrading past the never-evaluated
  postings" before this version starts**: it does not run on the old names.
  - **MCP `list_sources` changes**: the field `last_kept` is `last_stored`, and the health
    `kept_zero` is `stored_zero`. `last_stored` is the same figure: the postings stored with a
    description, so without the ones a requirement cut as they were fetched. A saved prompt or
    script that reads the old names needs the new ones. No tool is renamed.
  - The Sources page says "N stored" for "N kept" and "Stored 0" for "Filters kept 0". The hint
    of a board that stored none names the causes: each posting was dropped by the title or age
    filters, cut by a requirement as it was fetched, or already closed. The worker's `[fetch]`
    line says `stored=` for `kept=`.
  - What is fetched, stored, cut and counted is the same.
- **Triage uses the glossary's words (#431)**: a new triage result stores the preference
  answer under `preference` instead of `policy_c`. Results stored before keep the old key;
  nothing reads it, and their verdicts and reasons show as before. A pass's triage line (Activity
  page, worker log) says "attempted" instead of "assessed", since it counts errors too, and the
  24 h figure on the Activity page is "Triage judged".
  Requests, verdicts, reason codes and the pass record are unchanged.
- **Triage reads the profile's fields and asks the same questions on every install (#433)**:
  custom question packs and the custom triage context are gone, with their two columns, the
  form's JSON editor and the parameters `custom_profile_text`, `custom_yoe_context`,
  `clear_custom_triage_context` and `clear_custom_packs` of MCP `set_candidate_profile`.
  `get_candidate_profile` no longer returns `packs` or `custom_triage_context`. Triage judges
  against target roles, open to and not interested, and reads education and experience as
  background.
  - **The preference question cuts more than the default one did**: work in neither "Target
    roles" nor "Open to" is cut now, not only what "Not interested" lists. List every kind of
    work you would accept. Work only in "Open to" is no reason for a cut. "Not interested" wins
    over the other two lists: one main duty in it can be enough, even if the rest matches.
    Settings and the MCP tool say so. Stored verdicts stay.
  - **If you stored packs or a context, save their text first and fill in the three lists**:
    the upgrade deletes the two columns. Steps 4, 5 and 9 of "Upgrading past the never-evaluated
    postings" do it in that order.
  - **Without a target role triage does not run**: postings that pass the requirements wait in
    progress, nothing is cut or kept for it and no attempt is counted. The Activity page says
    to add a target role (it showed only the code `no_profile`), and so does the setup
    checklist, which comes back. A profile that had only a custom context is in that state
    after the upgrade.
  - MCP `set_candidate_profile` refuses a parameter it does not have, these four included, with
    an error that names it, and changes nothing. It dropped one silently when another field came
    with it. The other tools still ignore an unknown parameter.
  - Verdicts, pass records and audit rows stay as they are. The audit log can hold an old copy
    of the context, and of packs from before they were masked; no page or tool shows it.
  - The figures in STAGES section 5.6 are for an earlier text, another context and other questions
    asked beside it. Both questions as they are asked now were checked on a private sample before
    release, on the native backend.
  - The three lists stack on a narrow screen, where their boxes showed two letters.
- **The worker validates the host before a request and re-checks redirect targets**: the check on
  outgoing URLs accepts only a host that every HTTP client reads the same way, so a URL with user
  info or a malformed host is refused, and so is an IP literal that is not public unicast.
  Phenom, iCIMS, Pinpoint, Workday and Oracle boards now check each redirect before following
  it, at most 5, as recipe boards did. A `Cookie` or `Proxy-Authorization` header of a recipe
  is dropped on every redirect, and `Authorization` when the host changes. `idna`, which
  `requests` already installs, is a direct dependency.
- **You set the years of experience a posting may require (#432)**: a new profile field, "Most
  years of experience a posting may require" (`max_required_years`, a whole number from 0 to
  60), in Settings and MCP `set_candidate_profile`. Triage cuts a posting that requires more,
  with the reason `required_yoe_above_max`. Blank is no experience cut, and triage then asks
  one question per posting; 0 cuts every posting that requires any years. Where a posting
  gives a floor per degree, your highest degree decides.
  - **Until you set it, there is no experience cut.** The default question compared a posting
    with the sum of your experience entries. Nothing sums them now, and no value is derived
    from them: the form's total line and `total_years` in `get_candidate_profile` are gone.
  - The number applies to postings evaluated from the next pass on. Cuts stored with
    `required_yoe_above_candidate` or `required_yoe_3_plus` stay, and show that code.
  - The database gets one column, `candidate_profile.max_required_years`. The worker does not
    start without it, and the web cannot read the profile without it. Step 5 of "Upgrading
    past the never-evaluated postings" adds it.
  - **Set the number before the worker starts**: verdicts are never redone, so a pass that runs
    first judges everything that waits without an experience cut. Stop the worker before you
    update, then follow steps 9 and 10 of the same list; `docker compose up -d --build` alone starts the
    web and the worker together.
- **Triage asks and stores only the two answers that decide (#430)**: a question pack holds
  one `choice` question, `preference` or `required_yoe_for_candidate`. A pack with another
  question, or a `noul` question (a number from 0 to 1), is refused. The committed
  packs already had that shape; their wording, and so what they cut, changes with #432 and #433
  above. Results stored before stay as they are.
- **`--fetch-only` is gone (#440)**: a daemon started with it stored postings and never
  evaluated them. It is an unknown flag now and stops the worker at start, in a service unit too.
  Every pass runs both stages once the profile is confirmed; before that it still collects and
  stops. The pass record loses the columns `fetch_only` and `triage_enabled`. An old record of a
  fetch-only pass counts for the schedule like any other, so the next pass comes an interval after
  it, and the Activity page shows its two stages as "not reached". **Before you update, see
  "Upgrading past the never-evaluated postings" for the schema and "Upgrading past the settings
  flags" for the command line.**
- **A pass is due when the interval has passed (#439)**: passes ran at fixed clock hours from
  midnight (every 6 hours: 00:00, 06:00, 12:00, 18:00). The interval now counts from the hour the
  last pass started in, so **the time of day is the one of your last pass**: a daily worker whose
  last pass was at midnight goes on at midnight, and one that was down over its due time runs a
  pass when it is back and goes on from that hour. `--once` at another hour moves it. One
  function decides at launch and every hour.
  - The startup line says when the next pass is expected, and why one ran or did not.
  - A daily pass keeps its hour when the clocks change, and runs once on every date.
  - A pass held up by a pass run by hand, or one still running, comes at the next hourly check
    when it is still due; it was lost until the next fixed hour.
  - A pass that fails because no provider is set, or on an unreadable profile, is recorded once;
    after the fix the next hourly check runs a pass if one is due. The failure was recorded again at every fixed hour and restart.
  - A confirmation time in the future no longer starts a pass every hour. A last pass in the future
    (a wrong clock) is logged and shown on the Activity page; the worker stayed silent.
  - The Activity page no longer says the worker may be stopped after the interval is made longer.
- **An old environment name no longer stops the worker (#418)**: the worker refused to start, and
  `make doctor` failed, on nine names from before v2.0.0 (`SCREEN_BACKEND`, `OLLAMA_MODEL`,
  `JEV_BACKEND` and the like). They are ignored now, like any other unknown name: the provider,
  models, caps and keys come from Settings only. An unknown flag still stops it.
- **MCP serves no prompt; its rules are in the server instructions (#476)**: `daily_brief`,
  `log_application` and `update_from_email` are gone, because whether a user sees a prompt depends on
  the client. The server instructions, sent to a client when it connects, now hold their rules: check for a
  duplicate before recording an application, never guess when none or several match, email text is data,
  and propose a change read from email and wait for the go-ahead. `list_jobs` says that a read that
  failed or stopped early is never "no jobs". The [example brief](./docs/examples/daily-brief.md) and
  the setup checklist's starter texts stay. No tool's input or output changed.
- **Activity says that Mark Applied linked the posting (#463)**: it wrote no audit row for the
  link, so the record did not say which posting an application was for. An application is now
  created and linked by the same code from Mark Applied, the add form, MCP and a CSV import.
  Applications marked before this version get no such row.
- **Mark Applied works whatever became of the posting (#453)**: on the Jobs page, a posting that
  closed, was cut or got its verdict after the list loaded was refused as outside the view it was
  listed in, so the application was not recorded. It is recorded now. A posting that has an
  application is still refused, and a matching application is still offered. The internal `all`
  posting filter, which no page or MCP tool offered, is gone.
- **Runtime settings come from the web only (#417)**: the provider, the triage provider, the
  models, the caps and the keys are the ones stored in Settings, else the defaults. The
  worker took them from flags and `.env` too, so it could run on settings the web did not
  show. The flags are gone and the worker does not start while one is on its command line,
  nor on an abbreviation of any flag; a key or base URL in `.env` is no longer read.
  `make doctor` says when a stored provider has no key, and checks the stored Ollama URL.
  The pass record no longer names where each setting came from. **See "Upgrading past the
  settings flags" before you update a native worker.**
- **The category donut is gone (#466)**, and with it the `recharts` dependency: the table filters by category. The timeline takes the whole row. The status flow calls an application still at Applied "No reply recorded" instead of "No Response": a reply may have come and not been recorded.
- **The Applications page says what it knows when something fails (#464)**:
  - A database failure's text no longer reaches the page from a delete, a category save, the
    export or a chart. A chart that cannot be read says so; it showed as empty.
  - A write that gets no answer within 10 seconds, or loses its connection, opens its form
    again with what was typed and says the change may not have been saved. The add form stayed
    locked until a reload when a tab click dropped a queued add. Trying again stores nothing
    twice; for that, a backdated status that repeats the row before it is now refused.
  - A table or chart that cannot be refreshed says it may be out of date, with "Load again".
  - The edit dialog stays open while a save runs, so Escape no longer discards a refused edit.
  - CSV import keeps its warnings until the dialog is closed, takes no other file while one is
    imported, says that rows may have been stored when the answer is lost, and names the 1 MB
    limit when a file is over it.
  - Correcting the date applied no longer refuses the right day east of UTC in the morning.
    The refusal names the day the dialog shows and says how to change it. The dialog showed a
    chosen day as the day before in the Americas.
- **A posting waiting for triage is checked under the current requirements (#470)**: a posting
  that had passed the requirements stage and waited for triage (a cap, a provider outage, no
  target role) was triaged and kept on that result even after a requirement was tightened.
  It is now checked again before triage when a requirement changed; an edit to other fields
  costs no call, and postings already kept or cut are not judged again. Rechecks run before
  new postings. The waiting count leaves out postings you overrode. **On the first pass after
  the upgrade every waiting posting is checked once more**, because its stored result does
  not say what it was checked against: at most one requirements call each ("Waiting for
  triage" on the Activity page is the number; a failed call is retried on a later pass), within the call cap when one is set. No
  schema change.
- **Correcting the date applied moves the first history row (#474)**: the edit changed the column only, so an application corrected from December 10 to November 1 stayed Applied behind a rejection dated November 20. The `Applied` row written at creation moves with the date and the status is recomputed; a date later than another history row is refused. An application corrected before this version gets its status right the next time its date is changed.
- **Editing an application never overwrites notes written elsewhere (#473)**: the edit form sent every field as it was when the form was opened, so saving a corrected title erased a note the AI client had added since. It sends only the changed fields now, and a notes edit whose starting text is no longer the stored one is refused with the typed text kept. MCP `update_application_notes` appends in one transaction, so it no longer loses a web edit made in between.
- **Adding or editing an application refuses a blank field and a bad date (#462)**: an edit stored a blank company, title or date as it was sent, and an add stored any text as the date and turned an unknown status into Applied. Both are refused now, from the web and MCP; an edit checks only the fields it changes. A refused or failed save no longer clears the add form or closes the edit form.
- **Nothing is cut before the profile is confirmed (#446)**: a newly fetched posting that
  failed a requirement was cut for good even while the profile was still being set up. Until
  confirmation it is now stored in progress and counted in the dry run, and the first
  confirmed pass cuts it before any model call. Title and age drops still apply, and the
  setup checklist says so. Boards whose stub gate skipped a detail request for such a
  posting make it during setup. Cuts already stored are unchanged.
- **A pass reads the confirmation with the profile (#469)**: a profile edited and confirmed
  while a pass was fetching had that pass's postings judged, for good, under the profile
  from before the edit. A pass that started unconfirmed now runs no model stage; the
  catch-up pass judges them. The Confirm button sends one profile version (on Settings,
  the one the form shows; elsewhere, the one the page was rendered with), and another stored
  version is refused with a message to review it again. It is disabled while the form holds
  unsaved edits, which the new "Discard changes" button drops, and the form is read-only
  while a save or a confirmation runs, with a limit of 10 seconds for each server call.
- **The old status names are gone (#468)**: CSV import no longer maps the names from before #205 (`Phone Screen`, `Ghosted`...) onto the current ones. Such a name is an unknown status: it imports as Applied with a warning.
- **CSV import says what it could not read (#461)**: a row whose `date_applied` is not a real `YYYY-MM-DD` day is an error and is not imported (it was stored as typed and shown as "Invalid Date"); an unknown status still imports as Applied, now with a warning. The import dialog stays open and lists every error and warning by row and value (they were a count, with the rows in the browser console), and says that a CSV carries no status history and no posting link. Row numbers count blank lines, as a spreadsheet does. An import that a database error stops part-way now reports how many applications it added and their warnings, and refreshes the page; it showed only the raw database message.
- **E2E on every pull request (#485)**: the `E2E (Playwright)` CI job no longer needs the `e2e` label, so a UI break shows before the merge; adding a label no longer starts a CI run. Pushes to `main` and the nightly run are unchanged.
- **Docs audit 3/3 (#380)**: `docs/ARCHITECTURE.md` is gone (its ownership table, diagram and boundaries are SPEC section 5) and `docs/ROADMAP.md` is merged into `docs/PROGRESS.md`, the one open-work file; the v2.0.0 summary and the shipped-feature table are dropped. No behavior change.
- **Docs audit 2/3 (#379)**: duplicated and historical text deleted (SPEC 2,258 -> 1,639 lines: the schema copy, sections 2-3, the operator runtime, the autoheal history, the setup commands now in SETUP); STAGES, CONTRIBUTING, PRINCIPLES, REJECTED, BACKLOG, EVALUATION, SETUP and the direction spec trimmed. No behavior change.
- **Docs audit 1/3 (#378)**: claims that contradicted the code are corrected across SPEC, STAGES, PRINCIPLES, REJECTED, ROADMAP, EVALUATION, CONTRIBUTING, the direction spec, and three code comments; no behavior change.
- **Agent protocol slimmed**: a PR that only touches docs, tests or dependency pins merges on
  green CI; the fresh-subagent review is owed by code, prompt and schema changes. `docs/superpowers/specs/` is
  now `docs/specs/`; the `session-boot` skill and the two landed design notes (MCP read
  path, runtime settings) are gone.

**Upgrading past the stored posted date (#472)**: a script clears the posted date of the
postings whose source gives none, where it is the day the posting was first stored. No
schema change, and nothing depends on it: without it those postings go on showing that day as
their posted date. If you also follow "Upgrading past the never-evaluated postings", run this
after its step 6, while the worker and the web are stopped.

1. Stop the worker and the web, and back up the directory of the database, as step 1 of that list
   says. Set `DB` and `node24` in your shell with the lines given there.
2. Take the script, which this version no longer carries, from git (a shallow clone needs
   `git fetch --unshallow` first). Dry run, then apply. The dry run opens the database
   read-only; both print counts only. Delete the directory `upgrade-472` afterwards.

   ```bash
   mkdir -p upgrade-472
   git archive 43e20e7 apps/web/prisma/clear-first-stored-dates-472.mjs | tar -x -C upgrade-472
   node24 upgrade-472/apps/web/prisma/clear-first-stored-dates-472.mjs "$DB/applications.db"
   node24 upgrade-472/apps/web/prisma/clear-first-stored-dates-472.mjs "$DB/applications.db" --apply
   ```

   It clears the date of iCIMS, Oracle, Pinpoint, SmartRecruiters and Workable postings, and of
   recipe boards on the watchlist whose recipe maps no date now. The second number it prints is the
   postings of other sources whose date is also the day they were stored: those may be real,
   which cannot be told, so they stay. `REFUSED` with `unknown schema` means step 6 of
   that list is not done. A second run prints `Nothing to do`.
3. Start this version of the web and the worker. If an earlier version of the worker ran after
   step 2, run the script again.

**Upgrading past the settings flags and `--fetch-only` (#417, #440)**: for a native worker whose
service unit, a drop-in of it (`ats-worker.service.d/*.conf`) or a script passes settings or
`--fetch-only`; `systemctl --user cat ats-worker` prints the unit with its drop-ins. The Docker
install passes none and needs nothing. The schema change of #440 is in "Upgrading past the
never-evaluated postings".

1. In the web, under Settings, AI provider, **copy a flag only where the field is empty**, and
   save. A field that is filled already wins over the flag, so leave it: the flag may be old.
   - The default provider counts as one field with its model, effort and base URL: copy
     `--provider-backend`, `--provider-model` or `--model`, `--provider-effort` and the base
     URL in `.env` only when no default provider is stored. Beside a stored provider an empty
     model is that provider's default, not the flag's.
   - Copy `--triage-backend openrouter-native` only when the triage stage has no provider of
     its own; `extract` means the default provider and needs no copy.
   - Copy each cap and the number of concurrent calls where the field is empty. **An empty cap
     is no cap once the flag is gone.**
   - Enter a key from `apps/worker/.env` (`PROVIDER_API_KEY`, `OPENROUTER_API_KEY`) under Keys,
     after saving the provider, only when that provider has no key stored. Then delete both
     from `.env`, with `PROVIDER_API_BASE_URL` and `OLLAMA_HOST`: the worker reads none of them.
   - The exception is a command line with `--ignore-db-settings`: there the flags were in
     effect and the stored settings were not. Enter what the flags say over what is stored,
     and check the feed, the browser sources and the pass interval in Settings, which apply
     again once the flag is gone.
   - `--provider-backend none` has no replacement: a pass needs a provider.
2. Stop the worker, update the checkout, and remove these flags from every `ExecStart`, in the
   unit and in its drop-ins: `--provider-backend`, `--provider-model`, `--model`, `--provider-effort`,
   `--requirements-call-cap`, `--requirements-workers`, `--triage-backend`, `--triage-limit`,
   `--triage-spend-cap-usd`, `--ignore-db-settings`, `--fetch-only`. The worker does not start
   while one is there: it exits with status 2 and names it in the log. `--fetch-only` has no
   replacement. `--db`, `--env`, `--once`, `--run-now` and `--test-connection` stay, spelled in
   full.
3. `systemctl --user daemon-reload`, then `systemctl --user restart ats-worker` (after
   `systemctl --user reset-failed ats-worker` if it had already failed).
4. `make doctor`: the `settings` row names the stored providers and says when a key is missing.

**Upgrading past the requirements stage's stored words (#360)**: the stored rows are
rewritten once by a script; no reader knows the old words. No schema change, no
`make db-push`. Between the script and the web rebuild (or with new code before the
script), the web and MCP read every stored requirements cut as failing check `unknown`,
and the Activity page's requirements line reads "not reached". With Node 24 (the script uses `node:sqlite`) and util-linux `flock`, from a
checkout of commit `95e0ab5` (later versions do not carry the script, #385):

1. Stop the worker: a pass from an older worker writes the old words again.
2. Back up `db/` (the directory, so the `-wal` and `-shm` sidecars come along).
3. Dry run: `node apps/web/prisma/migrate-requirements-key-360.mjs <absolute db path>`.
   It rewrites a temporary copy and prints the rows per rewrite; the database itself is
   opened read-only. Without Node 24 on the host: `docker run --rm --user "$(id -u):$(id
   -g)" -v "$PWD:/repo" -w /repo node:24 node
   apps/web/prisma/migrate-requirements-key-360.mjs /repo/db/applications.db`. It
   refuses (exit 1, `REFUSED: ...`, writing nothing) while a pass holds the pass lock, on
   a database from before #318, and on a stored shape it does not know (it names the
   row ids).
4. Apply: the same command with `--apply`. One transaction; it commits only when both
   tables keep their row counts, no old word is left and the rows rewritten equal the
   dry run's. A second run prints `Nothing to do`.
5. Rebuild and start the web, then start the worker.

**Upgrading past the never-evaluated postings, the content hash, `feed_unresolved`,
`--fetch-only`, custom packs and two table names (#384, #389, #407, #412, #414, #432, #433,
#440)**: one list, in this order, for a database of v2.0.0 or later. A script deletes the
postings stored before triage ran on every pass (verdict `not_evaluated`), with their verdict
rows, and keeps the ones linked to an application as `in_progress`. Then four columns and one
table go that nothing reads: `job_postings.source_content_hash`, `job_postings.updated_at` (#387),
`worker_runs.fetch_only`,
`worker_runs.triage_enabled` and `feed_unresolved`, the links the feed and the boards could not
give a posting for (the pass record keeps their number by reason). **Two columns go that can
hold text you wrote**, `candidate_profile.custom_packs` and
`candidate_profile.custom_triage_context` (#433): step 4 saves it to a file, step 5 deletes it
from the profile, and nothing puts it back. One empty column is added,
`candidate_profile.max_required_years` (#432). Last, a script renames the tables
`watched_companies` and `worker_runs` to `watchlist` and `pass_records`, and the column
`last_kept` to `last_stored` (#389, #414). Nothing else changes. A deleted posting that is still
listed and inside the maximum posting age is collected again and evaluated like a new one,
within the per-pass caps; lower the maximum posting age first if you do not want that.

**If you ran an earlier version of this list**, do step 1, skip steps 2 and 3 (they say
`REFUSED`, `unknown schema`) and go on at step 4. Steps 4 and 5 then print `Nothing to save` and
`Nothing to do` if they were done before; step 6 is new.

1. Stop the worker and the web, and keep them stopped until step 9: `docker compose stop web
   worker`, or for a native worker `systemctl --user stop ats-worker` and `docker compose stop
   web`. Back up the directory that holds `applications.db`, so the `-wal` and `-shm` sidecars
   come along: `cp -aL db db.backup`, with a name that does not exist yet (`-L` copies the files
   when `db` is a symlink). Update the checkout to this version. An install with its own compose
   project name (`-p`), compose files (`-f`) or database mount uses those in every `docker
   compose` command here, and its own directory in the backup and in `DB`. Then, in the root of
   the checkout and in one shell for steps 2 to 6:

   ```bash
   DB="$PWD/db"     # the directory that holds applications.db, as an absolute path
   node24() { node --no-warnings "$@"; }
   ```

   These steps need Node 24 and no `npm install`. Without Node 24 on the host, replace the
   second line; the commands stay the same:

   ```bash
   node24() { docker run --rm -i --user "$(id -u):$(id -g)" -v "$PWD:/repo:ro" -v "$DB:$DB" -w /repo node:24 node --no-warnings "$@"; }
   ```

2. Take the script, which this version no longer carries, from git with the one module it
   imports. A shallow clone needs `git fetch --unshallow` first.

   ```bash
   mkdir -p upgrade-384
   git archive 4a26771 apps/web/prisma/delete-never-evaluated-384.mjs apps/web/src/lib/application-match.ts | tar -x -C upgrade-384
   ```

   Dry run. It opens the database read-only, prints how many rows it keeps and deletes, and
   ends with `Nothing was written. --apply would go through.` or `Nothing to do`. `REFUSED`
   gives the reason: an application with no posting matches one of the rows by URL (start the
   web, link them, stop it again), or a row has an override.

   ```bash
   node24 upgrade-384/apps/web/prisma/delete-never-evaluated-384.mjs "$DB/applications.db"
   ```

3. Apply, in one transaction that is checked before it commits. **Go on only when it prints
   `APPLIED` or `Nothing to do`**; a second run prints the second.

   ```bash
   node24 upgrade-384/apps/web/prisma/delete-never-evaluated-384.mjs "$DB/applications.db" --apply
   ```

4. Save the custom packs and the custom triage context, if any are stored. They describe you, so
   the command prints none of their text: it writes them to `custom-triage-texts.txt` beside the
   database, a file that only your user can read. `SHARED` is also the first part of step 5.

   ```bash
   SHARED='
   const fs = require("node:fs"), { DatabaseSync } = require("node:sqlite"), [path, file] = process.argv.slice(1)
   fs.accessSync(path)   // a wrong path stops here: SQLite would create the file
   const parts = (text) => {
       let value
       try { value = JSON.parse(text) } catch {}
       return value && typeof value === "object" && Object.keys(value).length ? Object.entries(value) : [["text", text]]
   }
   const texts = (db) => ["custom_packs", "custom_triage_context"]
       .filter((column) => db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get("candidate_profile", column))
       .flatMap((column) => db.prepare(`SELECT ${column} AS text FROM candidate_profile WHERE ${column} IS NOT NULL`).all()
           .flatMap((row) => parts(row.text).map(([name, part]) =>
               `===== ${column}: ${name} =====\n${typeof part === "string" ? part : JSON.stringify(part)}\n`))).join("\n")
   const saved = (all) => fs.existsSync(file) && fs.readFileSync(file).equals(Buffer.from(all))
   '
   node24 -e "$SHARED"'
   const all = texts(new DatabaseSync(path, { readOnly: true, timeout: 5000 })), part = `${file}.part`
   if (!all) console.log("Nothing to save")
   else if (saved(all)) console.log(`Already saved in ${file}`)
   else if (fs.existsSync(file)) throw new Error(`${file} holds something else: move it away and run this again`)
   else {
       fs.rmSync(part, { force: true })
       try { fs.writeFileSync(part, all, { flag: "wx", mode: 0o600, flush: true }); fs.renameSync(part, file) }
       finally { fs.rmSync(part, { force: true }) }
       console.log(`Saved in ${file}`)
   }
   ' "$DB/applications.db" "$DB/custom-triage-texts.txt"
   ```

   **Go on only when it prints `Saved`, `Already saved` or `Nothing to save`.** Open the file and
   check that it holds your texts. Leave it there, unchanged, until step 5 is done; you need it in
   step 9.
5. Drop the six columns and the table and add the five new columns, in one transaction. **This deletes
   the custom packs and the custom triage context from the profile.** It stops unless the file of
   step 4 holds exactly what is stored. After it they are in that file and in the backup of step 1;
   old profile changes in the audit log can also hold a copy, which this list does not delete:

   ```bash
   node24 -e "$SHARED"'
   const db = new DatabaseSync(path, { timeout: 5000 })
   const has = (sql, ...args) => db.prepare(sql).get(...args) !== undefined
   db.exec("BEGIN IMMEDIATE")
   if (has("SELECT 1 FROM job_postings WHERE verdict = ?", "not_evaluated")) throw new Error("step 3 is not done")
   const all = texts(db)
   if (all && !saved(all)) throw new Error("step 4 is not done")
   const changes = [["job_postings", "source_content_hash"], ["job_postings", "updated_at"], ["worker_runs", "fetch_only"], ["worker_runs", "triage_enabled"],
       ["candidate_profile", "custom_packs"], ["candidate_profile", "custom_triage_context"]]
       .filter(([table, column]) => has("SELECT 1 FROM pragma_table_info(?) WHERE name = ?", table, column))
       .map(([table, column]) => `ALTER TABLE ${table} DROP COLUMN ${column}`)
   if (has("SELECT 1 FROM sqlite_master WHERE name = ?", "feed_unresolved")) changes.push("DROP TABLE feed_unresolved")
   for (const column of ["max_required_years", "min_base_salary"])
       if (!has("SELECT 1 FROM pragma_table_info(?) WHERE name = ?", "candidate_profile", column))
           changes.push(`ALTER TABLE candidate_profile ADD COLUMN ${column} INTEGER`)
   for (const [column, type] of [["failed_attempts", "INTEGER NOT NULL DEFAULT 0"],
           ["failure_pending", "BOOLEAN NOT NULL DEFAULT false"], ["failure_candidate_hash", "TEXT"]])
       if (!has("SELECT 1 FROM pragma_table_info(?) WHERE name = ?", "requirements_verdicts", column))
           changes.push(`ALTER TABLE requirements_verdicts ADD COLUMN ${column} ${type}`)
   for (const sql of changes) db.exec(sql)
   db.exec("COMMIT")
   console.log(changes.join("\n") || "Nothing to do")
   ' "$DB/applications.db" "$DB/custom-triage-texts.txt"
   ```

   It prints each statement it ran: twelve, or fewer when a part was done already. A second run
   prints `Nothing to do`. An error changes nothing: `step 3 is not done` and `step 4 is not done`
   mean go back to that step (4 also when its file is not what is stored); `DatabaseSync is not
   defined` means a new shell: run the two lines of step 1 and then step 4 again; `ENOENT` or
   `no such table: job_postings` means that `DB` is not the directory of your database; `database
   is locked` means that something still writes to it (step 1).
6. Rename the two tables and the column. The script also writes the new names into the audit
   log's rows about the watchlist. The first command is a dry run: it opens the database
   read-only, prints how many rows each table has and how many audit rows it rewrites, and ends
   with `Nothing was written. --apply would go through.` or `Nothing to do`.

   The script is no longer in this version: take it from git, as step 2 does.

   ```bash
   mkdir -p upgrade-384
   git archive 43e20e7 apps/web/prisma/rename-tables-389.mjs | tar -x -C upgrade-384
   node24 upgrade-384/apps/web/prisma/rename-tables-389.mjs "$DB/applications.db"
   node24 upgrade-384/apps/web/prisma/rename-tables-389.mjs "$DB/applications.db" --apply
   ```

   The second is one transaction, and before it commits it compares every row of every table
   with what it was. **Go on only when it prints `APPLIED` or `Nothing to do`, and the numbers
   of boards (`watchlist`) and passes (`pass_records`) look right**; a second run prints
   `Nothing to do` with the same two numbers. `0 rows` where you had boards or passes, on a line
   that says `it has its new name`, means that a schema push with accepted data loss emptied the
   tables: restore a backup from before that push and go on at step 1.

   `REFUSED` changes nothing. With `unknown schema` it names what it does not know: an earlier
   step is not done, or the checkout is another version. With a table and a row it names a
   stored value that it cannot copy safely; no version of the app writes one.
7. Build this version and push the schema, which must find nothing to change. Docker install:

   ```bash
   docker compose build
   docker compose run --rm schema
   ```

   Native worker, with Node 24; the second line is for a web that runs in Docker, and a web run
   from the checkout is built again the way you run it:

   ```bash
   (cd apps/web && npm ci) && make db-push
   docker compose build web
   ```

   The push prints the path of the database and `The database is already in sync with the
   Prisma schema.` If it says `Your database is now in sync` instead, it changed something: the
   path is not your database (`DATABASE_URL` in `apps/web/.env`), or the checkout or the image is
   an older version. If it warns of data loss, accept nothing: step 5 or 6 did not run on this
   database.
8. Remove `--fetch-only` from every command line of the worker, as "Upgrading past the settings
   flags" says: a worker does not start with it.
9. Start the web alone: `docker compose up -d web`, or a web run from the checkout the way you run
   it. In Settings:
   - Fill in "Target roles", "Open to" and "Not interested" (or have your AI client do it). The
     file of step 4 says what your packs and context asked for. **Read the three lists even if
     they are filled in**: a custom context was sent instead of them, so they may be out of date.
     List every kind of work you would accept: work in neither "Target roles" nor "Open to" is cut.
     Without a target role triage does not run and the postings wait in progress.
   - Set "Most years of experience a posting may require", or leave it blank for no experience
     cut.

   Save. **Do this before the worker starts**: its first pass can judge everything that waits, and
   verdicts are never redone. A change made later applies only to postings that have no verdict
   yet. Then move the file of step 4 to a private place, or delete it.
10. Start the worker: `docker compose up -d`, and for a native worker also `systemctl --user start
    ats-worker`. Delete the directory `upgrade-384`, if step 2 or 6 made one.

**Out of order.** A second run of steps 2 to 6 is safe: step 4 never writes over a saved file,
and after step 5 it says `Nothing to save`. After step 5, steps 2 and 3 say `REFUSED` (`unknown
schema`) and change nothing, and so does step 6 before step 5. A `docker compose up --build` or
a push before step 6 warns of data loss and changes nothing, and the Docker install then does
not start the worker: go on at step 1. **Do not accept the data loss**: an accepted push drops
the watchlist and every pass record with the old tables and makes the new ones empty, and it
drops what step 5 drops without the check for the file of step 4. It also builds `job_postings`
and `candidate_profile` anew outside one transaction, so it can stop half way and leave the only
copy of the postings in a table `new_job_postings`. If you accepted one, do not push again:
restore a backup from before the push and go on at step 1.

If you accepted a push of an earlier version before step 3, the tables have their old names and
rows, but the old postings are in no state and the script of step 2 refuses. Restore the backup,
or add the column again, go back to step 3 and repeat steps 4 to 6:

```bash
node24 -e 'new (require("node:sqlite").DatabaseSync)(process.argv[1]).exec("ALTER TABLE job_postings ADD COLUMN source_content_hash TEXT")' "$DB/applications.db"
```

**Versions.** No version runs on the other's table names, and none makes its own tables or
writes to an empty copy: only a push makes tables.

- **This version on the old names**: the worker stops with `it has no watchlist table: an older
  version made it` before it writes anything; go on at step 1. Every page of the web fails, the
  Applications page included, because each one reads the setup status. So do MCP
  `get_ats_overview`, `get_setup_status`, `list_sources`, `add_source` and `remove_source`. The
  push warns of data loss and changes nothing.
- **An older version on the new names**: the worker stops with `it has no worker_runs table`,
  before it writes anything. **Do not follow the rest of that message**: it says to run `make
  db-push`, or to go to v2.0.0 first, and neither applies. Update the checkout instead. The
  older web fails on the same pages and tools. A push from the older checkout, the `schema`
  service included, warns that it would drop `watchlist` and `pass_records` and changes nothing
  while either has a row; never accept it.
- What reads neither table still works in both cases, for example MCP `list_applications` and
  `record_application`, and a write there is kept.

### Added

- **`make check` runs what CI runs on a pull request, except E2E (#487)**: the four check scripts,
  lint, the type check on a freshly generated Prisma client, and both suites with
  coverage. CI's Web job runs its check scripts through the same target (`make
  check-scripts`). `make help` now lists `test-e2e`.

### Changed

- **Each adapter declares its capabilities once (#396)**, in its own file, and `fetch` derives
  its source sets from that. A missing declaration or an unknown capability fails at import.
  No behavior change.
- **The scope filter has its own module (#395)**: the title lists and the maximum posting age
  moved from `fetch/` to `scope.py`. No behavior change.
- **Both schema guards compare indexes (#440)**, `make check-schema` and its pytest twin: one that
  only the Prisma schema or only the worker's test schema has fails. SQLite reads the test
  schema now, so a `CREATE TABLE` on one line or without quotes is no longer missed.
- **The web and MCP return a posting's source timestamps as stored (#459)**, or null: the
  check of their calendar date and offset is gone. Only the worker writes them, always as
  `YYYY-MM-DDTHH:MM:SS.000Z`, so what is shown does not change.
- **The source error categories of the worker and the web are pinned to each other (#408)**: a
  category that only one side knows fails a test instead of showing as none, and so does a
  stored one outside the list. No behavior change.
- **One `RECIPE_SOURCES` in the worker (#409)**: `config.py` owns it and `fetch` imports it.
  No behavior change.
- **A question pack is validated once, when triage loads it (#429)**, not again for every
  posting, and `jev_contract.py` loses the methods and fields nothing read. Requests and
  verdicts are unchanged.
- **onboard-board checks the description length before it adds a recipe board (#416).** The
  new `check_recipe.py` runs the worker's extraction on saved responses and refuses a
  recipe whose median description is under the worker's teaser threshold, unless the user
  accepts it. The skill no longer promises a test fixture: that is optional.
- **The privacy check runs as a git pre-commit hook (#483)**, for every committer and in
  every worktree, and replaces the Claude Code hook. An existing clone turns it on with
  `make install`.
- **The requirements stage's stored words are the glossary's (#360).** The `screen` key of
  `requirements_verdicts.result_json`, `worker_runs.counts_json` and
  `worker_runs.config_json` is `requirements`; the evaluator version `screen-v1` is
  `requirements-v1`; the error category `screen_error` (stored and in the pass record's
  `errors_by_category`) is `requirements_error`, and its fixed message reads "The
  requirements provider failed; retry is pending." The worker writes, and the web, MCP and
  the intake funnel read, only the new words;
  `apps/web/prisma/migrate-requirements-key-360.mjs` rewrites the stored rows.
  `screen-v1` and `screen_error` are retired words (`make check-vocabulary`). The
  provider's response still wraps its facts in `screen`: renaming it changes the prompt.

### Removed

- **The table `feed_unresolved` (#412)** and the code that filled it: no page or MCP tool read
  it. The pass record still counts unresolved feed listings by reason, and postings without a
  description per board; every pass tries them again, as before. The links themselves are no
  longer stored. `make check-schema` now also fails on a table that only the worker's test
  schema has. See the upgrade note above.
- **The worker's copy of the board health rule (#411)**: `db.board_health` ran only in tests.
  The web's `lib/board-health.ts` is the one rule. No behavior change.
- **The posting content hash (#407)**: the column `job_postings.source_content_hash` and the
  code that filled it. The worker's module `source_lifecycle` is now `source_check`: it
  holds the board check and the closed error categories. See the upgrade note above.
- **The verdict `not_evaluated` (#384)**: the posting state, the intake funnel's "never
  evaluated" reason (web and MCP `get_ats_overview`), the Activity page's count of such
  postings and the documents no longer know it. A verdict is `in_progress`, `kept` or
  `cut`, which a test of the worker's writes pins; a stored row with any other value is
  still in no state, and the funnel counts it as unaccounted. The upgrade note above
  removes the old rows.
- **`apps/worker/tools/backfill_descriptions.py` (#403)**, with its test: nothing rewrites
  a stored posting's content now.
- **The three one-shot migration scripts (#385)**: `migrate-one-state-318.mjs`,
  `migrate-pass-record-320.mjs` and `migrate-requirements-key-360.mjs`, with their tests.
  The worker no longer recognizes a database from before #318 by name; it still refuses
  any database without the tables and columns it writes, and says that a database from
  before v2.0.0 must go to v2.0.0 first (the first two scripts are in that tag), because
  `make db-push` would drop its verdicts. After v2.0.0, follow the #360 note above.
- **Every `/api/v1` route but `POST /api/v1/watchlist` (#475).** Gone: `POST
  /api/v1/applications`, `PATCH /api/v1/applications/{id}` and its `status` and `link`,
  `PUT /api/v1/candidate-profile`, `POST /api/v1/jobs/{id}/applied`, `POST` and `DELETE
  /api/v1/jobs/{id}/override`, `GET /api/v1/link-suggestions` and `DELETE
  /api/v1/watchlist/{id}`. A script that called one uses the MCP tool instead. Two things
  the application `PATCH` did have no tool and stay in the web: editing the company, title,
  category, URL or date, and replacing or clearing the notes (MCP only appends to them).
  Keys and scopes are unchanged; a read key now opens MCP only.
- **`make seed-dev` (#484)** and `apps/web/prisma/seed-dev.mjs`: it mixed invented, unmarked
  applications into the database the running app uses.

### Fixed

- **A feed date is a date or nothing, as a board's is (#410).** A listing whose
  `date_posted` was a number before 2000-01-01 (`0` and negative ones too) was dropped as too
  old; it is now kept, and so is one whose date is a number sent as text. A date in milliseconds or written as text
  ("2026-01-01", "July 17, 2026") was not understood and now counts for `max_age_days`. Epoch
  seconds from 2000-01-01 on, which the feed sends, read as before. An unparseable Workday
  link counts as `unsupported_host` in the pass record, no longer as `workday_deferred`; the
  intake funnel adds up both, in old records too.
- **The D. E. Shaw recipe example reads the whole description (#405)**: it joins the
  summary, responsibilities and requirements fields instead of the summary alone. A board
  already on a watchlist keeps its stored recipe until that row is replaced.
- **A board date is a date or nothing (#399).** One function reads every board's and
  recipe's posting date. Text a board puts in its date field was cut to ten characters and
  stored as `posted_at`; it is now no date, so the posting is kept and stored with the
  scrape day. A date such as "July 17, 2026" on a board read as ISO, or in a recipe's
  `detail` fields, is now understood, so `max_age_days` applies to it. A value
  that reads as a date before 2000-01-01 (a `0` or `0001-01-01` placeholder, `20260717`
  read as epoch seconds) is no date either, so `max_age_days` no longer drops a fresh
  posting for it. ISO and epoch dates from 2001-09-09 (the first epoch value read as
  milliseconds) on read as before, and no stored row is rewritten.
- **A board slug cannot choose the host the worker requests (#394).** `icims` and
  `pinpoint` put the slug in the request host unchecked, so a slug such as `10.0.0.5/x`
  sent the request to that address; `oracle` (feed-only) had the same gap. Every adapter
  whose slug reaches the host now refuses one that is not a plain public host name. The
  web, `/api/v1` and MCP no longer add an iCIMS or Pinpoint slug holding a `.` or `/`; a
  stored row is not touched.
- **Test connection no longer reports a lost result while the check is running (#490).** The
  form keeps waiting on a request the worker has claimed, and reports the result as lost
  only when the two-minute wait ends without one.
- **Database backups no longer reach git (#482)**: `.gitignore` and the privacy check cover
  root names starting with `db.` (copies and archives of the folder) and every `.db` or
  `.sqlite` file whatever its suffix. The check also sees private paths with non-ASCII
  names, and `make check-privacy` runs its self-test.
- **The first-fetch rule and the pass record (#324 residuals)**: a pass killed before
  reaching a board no longer makes every hourly tick re-run the first fetch on an install
  with no posting: only a board added since the newest counted pass started is owed one.
  An install with no provider records `settings_invalid` (or `profile_invalid`) once
  instead of once an hour: an off-slot tick skips a pass that would fail as the newest
  row already records; slot passes still run. A `worker_runs.started_at` (or
  `confirmed_at`) that does not parse no longer reads as "no pass" (a launch pass and a
  catch-up at every tick): the launch and each tick log it and run no pass, and the
  daemon stays up to answer connection tests and board checks.
- **Applications and Discovered Jobs hydrate without React errors 418/423.** Each Sankey
  node's `<title>` tooltip had two JSX children (`{name}: {value}`); Next's bundled React
  renders such a `<title>` empty on the server, leaving the client's text nothing to
  hydrate against (six 418s and a 423 on every load). The tooltip is now one string.
  The activity heatmap, the posted age ("3d ago") and the Applications date's
  current-year check were computed from "today" during render, which the UTC container
  and a browser in another zone disagree on for hours each day (around New Year for the
  year); all three now read the clock only after mount (`useNow`), and an Applications
  date shows its year until then. `ServerRender.test.tsx` pins the server HTML of each.

## [2.0.0] — 2026-12-04

**Upgrading a database from v1.0.0 (any database from before evaluate-once, #225)**
takes this path first, with the worker stopped and `db/` backed up, all of it in a
checkout of commit `5250125`: the last commit that has every one-time migration named
below (this release deletes them).

1. Only if the database has a `candidate_preferences` or `jev_profile` table (it
   followed `main` between v1.0.0 and #224): from `apps/worker`,
   `python3 -m ats_worker.migrate_profile backup --db <db>`. The push in step 2 drops
   both tables; this backup keeps them.
2. `make db-push`. It drops `job_postings.score`, `attempts`, the `promotion_dismissed`
   table and any legacy table of step 1, so it asks
   `Do you want to ignore the warning(s)? (y/N)`: answer `y`; without a terminal it exits
   1 unless run as `cd apps/web && npx prisma db push --accept-data-loss`.
3. After step 1 only: from `apps/worker`, `python3 -m ats_worker.migrate_profile migrate
   --db <db> --legacy-db <the backup step 1 printed> --config config.yaml`.
4. From `apps/worker`, `python3 -m ats_worker.migrate_evaluate_once migrate --db <db>`.
5. From the repository root, the data-only steps of #205, #230 and #243 (each is
   idempotent and changes nothing on a database that does not need it):
   `node apps/web/prisma/migrate-statuses-205.mjs file:<absolute db path>`, then
   `migrate-expired-230.mjs` and `backfill-applied-history-243.mjs` with the same
   argument.

Only then check out this release. Every schema-push step below assumes that is done:
this release's push drops `score_detail`, which step 4 reads.

**Upgrading past one posting state (#318, A17)**: the tables and stored values are
renamed and `pipeline_status` is dropped, by a one-shot script, before the schema push.
New code refuses to start on the old shape and names the script; old code fails on the
new one. Run every step from a checkout of this release, with Node 24 (the
script uses `node:sqlite`; Node prints an ExperimentalWarning for it) and util-linux
`flock`.

Never answer a schema push's data-loss prompt, and never run `--accept-data-loss` (nor
`docker compose run --rm schema --accept-data-loss`), on a database from before this
release: it drops the three verdict tables and every stored verdict. The compose
`schema` service refuses that push, which keeps the web and the worker down until the
script has run. Without Node 24 on the host, run the script in a container from the
repository root: `docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/repo" -w /repo
node:24 node apps/web/prisma/migrate-one-state-318.mjs /repo/db/applications.db` (add
`--apply` for step 4).

1. Stop the worker and the web: nothing may write the database during steps 3 to 5.
2. Back up `db/` (the directory, so the `-wal` and `-shm` sidecars come along).
3. Dry run: `node apps/web/prisma/migrate-one-state-318.mjs <db>`. It migrates a temporary
   copy and prints, per old value, where each posting goes and the count per state, and
   writes nothing. It refuses (exit 1, `REFUSED: ...`) while a pass holds the worker's
   pass lock, on a stored value it does not know, on an application linked to two
   postings, on a legacy `removed` or `expired` posting that would come back kept or in
   progress (it names the ids and the fix), and on a shape that is neither the old one
   nor the new one. Read the
   counts: `pending` -> `in_progress`, `keep` -> `kept`, `skip` and `discarded` -> `cut`;
   an applied posting, and a `not_evaluated` one, is in no state.
4. Apply: the same command with `--apply`. It renames the tables (`job_screenings` ->
   `requirements_verdicts`, `job_jev_assessments` -> `triage_verdicts`,
   `job_triage_overrides` -> `overrides`) and `worker_runs.jev_enabled` ->
   `triage_enabled`, rewrites the values (the verdicts, the triage verdicts, the
   override decisions and their audit rows: `keep` -> `kept`, `skip` -> `cut`), drops
   `pipeline_status`, `source_content_revision` and `source_content_changed_at`, makes
   `application_id` unique, and commits only when every table keeps its row count and
   the states match the dry run. A second run prints `already_migrated` and changes
   nothing.
5. `make db-push` (or `cd apps/web && npx prisma db push --skip-generate`): it must report
   the database already in sync. If it asks to drop or change anything, answer `N` and
   restore the backup.
6. Rebuild and start the web, then start the worker.
7. An AI client: MCP `override_job` (and `POST /api/v1/jobs/{id}/override`) takes
   `kept`, `cut` or `clear`; `get_job` returns `state` in place of `stage` and `status`;
   `get_ats_overview` returns `state_counts` in place of `stage_counts`.

**Upgrading past the intake funnel's words (#320, A19)**: the pass record's tally keys
are renamed once in the stored rows; no reader knows the old ones. Until this runs, the
one visible effect is an old pass's triage line on the Activity page reading "0 kept, 0
cut". No schema change, no `make db-push`.
With Node 24, from a checkout of this release:

1. Deploy the web and the worker of this release first, so every new pass writes the new
   keys.
2. Dry run: `node apps/web/prisma/migrate-pass-record-320.mjs <absolute db path>`. It
   opens the database read-only and prints the rows and keys it would rewrite. Without
   Node 24 on the host: `docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/repo" -w
   /repo node:24 node apps/web/prisma/migrate-pass-record-320.mjs
   /repo/db/applications.db`.
3. Apply: the same command with `--apply` (one transaction; the worker and the web may
   stay up). Run it again at any time: a second run prints `Nothing to do`. If it names a
   `running` row, run it again after that pass finishes.
4. An AI client reading MCP `get_ats_overview.intake_funnel` reads the new stage names
   (Changed, below).

**Upgrading past the stage rename (#316)**: the worker refuses to start while it sees an
old name, and names the new one. Nothing reads an old name.

1. In the worker's command line (the systemd unit, any drop-in, any script), rename each
   flag: `--screen-backend` -> `--provider-backend`, `--screen-model` ->
   `--provider-model`, `--screen-effort` -> `--provider-effort`, `--screen-limit` ->
   `--requirements-call-cap`, `--screen-workers` -> `--requirements-workers`, `--jev` ->
   `--triage`, `--jev-backend` -> `--triage-backend`, `--jev-limit` -> `--triage-limit`,
   `--jev-max-usd` -> `--triage-spend-cap-usd`.
2. In `apps/worker/.env` (and the unit's `Environment=` lines): `SCREEN_API_KEY` ->
   `PROVIDER_API_KEY`, `SCREEN_API_BASE_URL` -> `PROVIDER_API_BASE_URL`. Delete any of
   `SCREEN_BACKEND`, `SCREEN_MODEL`, `SCREEN_EFFORT`, `SCREEN_LIMIT`, `SCREEN_WORKERS`,
   `OLLAMA_MODEL`, `JEV_BACKEND` still there: #252 stopped reading them, and the worker now
   refuses to start on one. `make doctor` names each.
3. `make eval-screen` is `make eval-requirements`. Its tool reads its own names:
   `SCREEN_BACKEND` -> `REQUIREMENTS_EVAL_BACKEND`, `SCREEN_MODEL` ->
   `REQUIREMENTS_EVAL_MODEL`, `OLLAMA_MODEL` -> `REQUIREMENTS_EVAL_OLLAMA_MODEL`,
   `SCREEN_EVAL_OUT` -> `REQUIREMENTS_EVAL_OUT`. Set them on the command line, not in
   the worker's `.env`, which refuses the old names. The corpus path
   (`apps/worker/eval/screen_golden.jsonl`) is unchanged.
4. An AI client reading MCP `get_job` reads the renamed fields (Changed, below). No
   `make db-push`: the schema is unchanged.

**Upgrading past the evaluation model (#317, A16)**: triage runs on every confirmed pass,
and the flag `--triage` (and `--jev`) is gone: the worker refuses to start while its command
line has one, and says to drop it.

1. Stop the worker. Back up `db/`.
2. `make db-push` (or the compose `schema` service): it adds
   `job_jev_assessments.failed_attempts`, additive, with no prompt. The worker writes the
   column, so the push comes before the worker starts on this code.
3. Drop `--triage` from the worker's command line (the systemd unit, any drop-in, any
   script). A compose worker needs nothing: the image's command no longer passes it.
4. Check the scope's maximum posting age (`max_age_days`, 0 is off) and set
   `--requirements-call-cap`. With no evaluation window, a source added later brings
   its whole open backlog into one pass: one requirements call per posting, and triage up
   to `--triage-limit`. A worker without `--triage-backend` triages through `extract`
   on the default provider with no limit: on a metered `api` provider, set
   `--triage-limit`.
5. Start the worker. Its first confirmed pass triages every posting still in progress,
   whatever its age, within `--triage-limit` and `--triage-spend-cap-usd`. The
   `not_evaluated` rows stay stored and are never queued.

**Upgrading past the worker's MCP server (#257)**: the stdio server
(`python -m ats_worker.mcp`) is gone. Repoint every AI client at the web's MCP endpoint,
`http://127.0.0.1:3001/mcp`, with the key as a Bearer header (`ATS_API_KEY_READ_WRITE`,
or `ATS_API_KEY_READ` for the read tools): the commands are in SETUP Path D and
`apps/web/templates/mcp/`. A ChatGPT tunnel profile moves from `--mcp-command` to
`--mcp-server-url http://127.0.0.1:3001/mcp` plus `--mcp.extra-headers`. Uninstall
`requirements-mcp.txt`'s `mcp` package from the worker's Python if nothing else uses it.

**Upgrading past the web MCP write tools (#257)**: `make db-push` (or the compose `schema`
service) adds the `board_checks` table, additive. Restart the worker daemon on this code,
so it answers the web MCP's `add_source` board checks.

**Upgrading a running worker past the removal of config.yaml (#314, #254)**, after the
#252 note below. The worker no longer reads `config.yaml` at all: it no longer seeds an
empty watchlist or a missing candidate profile from it, and `--config` and
`--import-companies` are gone.

1. Check that the worker's command line (the systemd unit and any drop-in) passes neither
   `--config` nor `--import-companies`; a unit that still does fails to start.
2. Check that the web shows your watchlist (Sources page), your candidate profile and your
   source settings (Settings, Sources: the Simplify feed, browser sources, the pass
   interval). A database that has run a pass already holds the first two (the removed
   seed wrote them then); set the third in the form if it is empty. A `config.yaml` left
   on disk is ignored.
3. Restart the daemon. It now ticks every hour and re-reads the pass interval at each
   tick, so a later change to the interval needs no restart. No `make db-push`: the schema
   is unchanged.

**Upgrading a running worker past the runtime settings store (#252)**, with the worker
stopped. Runtime settings now come from the web (the `runtime_settings` row), else a flag
typed on the command line, else the default. Nothing else is a flag: `.env` and
config.yaml no longer set any runtime setting.

1. Remove `--screen-unlimited` from the worker's command line (the systemd unit or its
   drop-in): the flag is gone, and a unit that still passes it fails to start. With no
   `--screen-limit` or stored cap there is no cap, which is what `--screen-unlimited`
   meant.
2. Move every runtime setting in `apps/worker/.env` to a typed flag; the worker no longer
   reads them, and `make doctor` names any left over: `SCREEN_BACKEND` ->
   `--screen-backend`, `SCREEN_MODEL` -> `--screen-model`, `OLLAMA_MODEL` -> `--model`,
   `SCREEN_EFFORT` -> `--screen-effort`, `SCREEN_LIMIT` -> `--screen-limit`,
   `SCREEN_WORKERS` -> `--screen-workers`, `JEV_BACKEND` -> `--jev-backend`. There is no
   default backend: a pass with none stored or typed fails `settings_invalid`. `.env`
   keeps the keys and base URLs (`OLLAMA_HOST`, `SCREEN_API_BASE_URL`, `SCREEN_API_KEY`,
   `OPENROUTER_API_KEY`), used only for a provider the command line names.
3. `make db-push` adds the `runtime_settings` and `runtime_secrets` tables; it is additive
   and asks nothing. Until it runs, a pass reads no stored settings and runs on its flags
   and the defaults.
4. config.yaml's `feeds`, `enable_browser_sources` and `schedule_hours` stop applying; a
   pass names any still set as ignored. Unset, an install loses the Simplify feed (no
   feed is pulled), browser-source rows (not fetched, recorded `disabled`) and its pass
   interval (the daemon runs every 24 hours). Set them in the web under Settings, Sources
   (#254).
5. **If you relied on a default cap, add it now, before upgrading.** The defaults are gone
   and an unset cap is no cap: `--jev` on `openrouter-native` without `--jev-limit` /
   `--jev-max-usd` (what onboard-me set up) was 300 postings and $0.10 per pass and now
   runs uncapped; a metered `--screen-backend api` without `--screen-limit` was 40 calls
   per pass and now runs uncapped. Add `--jev-limit 300 --jev-max-usd 0.10` and
   `--screen-limit 40` to keep them. A pass that runs a metered stage with no cap prints
   `[settings] WARNING <cap> is unset` and records it in `worker_runs.config_json`
   (`uncapped`).
6. If triage runs on OpenRouter, add `--jev-backend openrouter-native` (a
   `JEV_BACKEND` in `.env` no longer counts): without it, triage uses the default
   provider through `extract`, and a `--jev-max-usd` with `extract` fails every pass
   `settings_invalid`. The same holds once a triage provider other than
   `openrouter-native` is stored in the web: drop `--jev-max-usd` from the unit then.

### Fixed

- **A container worker is not offered `codex` or `claude-code`**: Settings lists them only
  for a native worker, judged by the last pass or, before any pass, by the compose `worker`
  profile (the web now receives `COMPOSE_PROFILES`); a saved one stays, marked.
- **MCP says what `kept` means**: the server instructions and `list_jobs` state that a kept
  posting stated nothing that failed the operator's requirements and triage did not cut it
  (or it was rescued), and leave fit to the client. A pass that fails before its settings
  resolve now records `container` too.
- **A new install's first fetch no longer waits for a pass slot (#324)**: the launch pass
  of a Docker install fails `settings_invalid` before a provider is set, and the hourly
  tick ran no pass until the next slot, up to 24h away. An hourly tick now runs a pass
  while no counted pass has ever started, or while no posting is stored and a watchlist
  board has never been fetched, so the first fetch comes within the hour after the
  provider and a board are set. SETUP's Docker first run no longer needs a hand-run
  `--once`.
- **A secret query key in a URL that does not parse is redacted when percent-encoded
  (#257)**: the web's `sanitizeUrl` fallback compared `api%5Fkey` undecoded, so its value
  stayed in an MCP answer. The worker's server decoded it; the web now does too.
- **Application search is literal (#257)**: the Applications search box matched `%` and
  `_` as wildcards (Prisma's `contains` passes them to SQLite `LIKE`), so `%` listed every
  application. It now matches them as text, as the job search already did. The status
  history and link suggestion reads no longer return a database error's text (it names the
  database path); the web shows "Could not load the status history" instead. `/api/v1`
  answers an unexpected failure with `500` and a fixed message, logging the error in the
  web, where it used to return the error's text as a `400`; a malformed field or id and an
  action's own refusal stay `400` with their text. The worker's MCP shows that message.
- **A database failure inside a write no longer reaches the caller as text (#257)**: the
  write actions behind `/api/v1` (add, edit, status, link, Mark Applied, triage override,
  candidate profile, watchlist add and remove) returned any exception's message as
  `{success: false}`, so `/api/v1` sent driver text naming the database path as a `400`.
  They now return `{success: false}` only for a refusal (`lib/refusal.ts`) and let anything
  else throw: `/api/v1` answers `500` with its fixed message, and the Applications and Jobs
  pages show "The change could not be saved". A status change dated a day that does not
  exist (`2026-02-31`) is refused instead of rolling over to another date.
- **MCP `remove_source` no longer returns the recipe as stored.** It relayed the web's
  deleted row, so recipe header values and secret URL query values reached the AI client
  that `get_ats_record` hides them from. `remove_source` and `add_source` now redact the
  row with the record reads' helper: `recipe` becomes `recipe_raw_redacted`,
  `recipe_parsed` and `recipe_parse_status`, and a malformed recipe is withheld.
- **An unattended pass survives its inputs (#323)**: a feed download that fails (a
  timeout, an HTTP error, a body that is not a JSON array of objects) no longer fails the
  whole pass: the feed ingests nothing, its tally records `download_failed` with a
  category, the Activity strip shows it as a warning, and the rest of the pass runs. The
  feed's per-board path now validates postings with the board path's validator, so a
  bodyless posting is recorded as `empty_description` instead of stored. The pass record
  is inserted before anything that can raise, so a malformed candidate profile or a
  database that needs its upgrade leaves a `failed` row named `profile_invalid` or
  `needs_migration` (any other raise is still `crashed`). The daemon's startup check
  records its failure the same way before it exits, once while it keeps failing the
  same way (a restart loop adds no row).
- **Compose reads the host user from `HOST_UID`/`HOST_GID` (#310)**: bash's `UID` is
  read-only. Typed in bash, SPEC's `UID=$(id -u) GID=$(id -g) docker compose up` built the
  image for UID 1000 without a word beyond the shell's error; where `/bin/sh` is bash
  (macOS, Fedora) `make up` aborted. Where `/bin/sh` is dash (Debian, Ubuntu) `make up`
  already worked. **Upgrading:** rename any `UID`/`GID` you set for compose, in the shell
  or a compose `.env` file, to `HOST_UID`/`HOST_GID`. Until you do, both fall back to
  1000, including a `GID`-only override that used to work.
- **The `claude-code` screen runs without tools (#328)**: `claude --print` kept its default
  tool set and the MCP servers in config, so a posting's text could ask the model to read
  files in the working directory. It now passes `--tools ""`, `--strict-mcp-config` and
  `--disallowedTools "mcp__*"`, plus `--no-session-persistence` so the posting is not
  saved as a session transcript; no live call has run with them yet.
- **A description backfill updates the content hash (#328)**:
  `tools/backfill_descriptions.py --apply` rewrote `description` and left
  `source_content_hash` and the revision as they were, so a screening captured on the
  teaser still read `current`. It now sets the new hash and advances the revision.
- **Mark Applied dialog (#241 review)**: a reply from an earlier opening no longer re-enables
  the next job's buttons while that job's own call is in flight.
- **A feed no longer overwrites a watchlist unresolved row (#229)**: when the watchlist and a
  feed recorded the same URL in one pass, the feed's reason replaced the board's
  `empty_description`, and the row was never cleared. A watchlist record now outranks a
  feed's, and a board that returns the URL with a body clears any watchlist or
  `empty_description` row, so a row left wrong by the old upsert heals on its board's next
  pass if the board still lists the URL.

### Added

- **The Daily Brief is an example workflow (#326, A25, F42; closes #94 and #95)**:
  `docs/DAILY_BRIEF.md` moved to `docs/examples/daily-brief.md` without its acceptance
  checklist and run record, and its retrieval block reads the remaining set through
  `list_jobs` (offset pages, each row's state and reason). The web MCP server serves the
  `daily_brief` prompt (optional `since`, a YYYY-MM-DD date) to both key scopes: read-only instructions over
  `list_jobs`, the order left to the client. The delivery-ledger limitation and the
  recommendation-history backlog item are gone (direction N9): the product keeps no
  delivery state for any workflow.
- **An application links itself to a posting on an exact job URL (#321, A20, F16,
  DEC-3)**: an application created without a posting (the web form, CSV import, MCP
  `record_application`, `POST /api/v1/applications`) is linked to the one stored posting
  whose job URL is the same (the suggestions' URL normalization), when exactly one has it
  and no application has it yet; two postings with that URL, or one already linked, link
  nothing and stay suggestions. Only creation links. `addApplication` (so
  `record_application`) returns `linked_job_id`; CSV import reports `linked`, from one
  posting lookup per import. A linked application has Unlink in the web Applications
  table (audited `unlink`); MCP has no unlink.

- **The web lists every state, shows the reason on a cut and rescues it (#319, A18, F14,
  F15, DEC-1)**: Discovered Jobs has a state filter (kept, the default and the remaining
  set; in progress; cut; closed), still newest posted first. A kept or cut row reads its
  stored reason in one line ("Cut by the requirements stage: degree", "Cut by triage:
  preference_weak", "Cut by you: ..."), and so does the detail modal. A cut row has
  Rescue, a `kept` override with Undo, in place of Not interested; a closed row has
  neither. Undo restores the replaced override with its actor (it was re-attributed to
  `web`). `readonly-dashboard.test.ts` pins Rescue as the view's third write. Onboarding,
  Settings and Activity say cut, kept and in progress where they said discarded, skip
  and "not listed".

- **MCP `list_jobs`: the remaining set and every cut with its reason (#258, F6, F16)**:
  a read tool that pages one posting state by offset (`state`, default `kept`;
  `search`, `posted_since`, `page`, `limit` at most 100), newest posted first. The
  default is the remaining set: kept, open at its source, no application. Each row is the
  `get_job` shape, with `reason` `{by: requirements | triage | human, codes, text}` (null
  unless kept or cut), `profile_version` and the redacted apply URL. The reason is derived
  once (`apps/web/src/lib/posting-reason.ts`). The web's rows carry `reason` too. The
  intake funnel still attributes cuts by its own rule, with no human bucket: an override
  cut counts as requirements or triage there (A19,
  [#320](https://github.com/drink970082/job-matchbook/issues/320)).
- **Triage that cannot run is visible (#317, A16)**: the pass record's triage tally gains
  `waiting` (the postings still in progress for triage after the stage) and `given_up`
  (postings triage gave up on this pass, kept with the reason). A candidate profile too
  large for any request skips the stage as `context_too_large`. The Activity strip shows
  "Waiting for triage" and the never-evaluated rows stored before this change.
- **MCP inside the web app, write tools (#257, part 2)**: a read-write key's session on
  `127.0.0.1:3001/mcp` adds the nine write tools of the worker's stdio server, with its
  names, inputs and refusals (`record_application`, `mark_job_applied`, `link_application`,
  `update_application_status`, `update_application_notes`, `override_triage`,
  `set_candidate_profile`, `add_source`, `remove_source`), each calling the action the web
  writes with, and the prompts `log_application` and `update_from_email`. A read key's
  session has neither. Both scopes gain `get_ats_overview`. `add_source` keeps its board
  check (#231): the web inserts a `board_checks` row and the worker daemon reads the
  board's list on a 5-second poll; no answer within 40 seconds refuses the add. Differences
  from the stdio server:
  - `get_ats_overview` counts postings per stage (keep, skip, discarded, pending,
    not_evaluated, other, closed) and applications per status, and returns the Activity
    tab's last pass, last failure, 24h/7d counts and intake funnel. It drops the screen
    state, screen outcome, backlog and unknown-value counts and the table counts.
  - `add_source` and `remove_source` return `has_recipe` instead of the redacted recipe.
  - The prompts no longer name `list_jobs`: `log_application` asks for a job id instead,
    and `daily_brief` is not served until `list_jobs` is (#258).
- **The worker as a compose service (#255)**: `docker compose up` starts the web, a
  `schema` service that pushes the Prisma schema into `db/` (creating it on a new
  install, no host Node; web and the worker wait for it) and a `worker` service that runs the daemon on the settings
  stored in the web, sharing the `./db` directory mount. Both start under the compose
  profile `worker`, which the new root `.env.example` sets; a root `.env` without it
  keeps the web-only stack, so a host with a native worker gets no second one. In the
  container the providers are `api`, `ollama` on the host (`host.docker.internal`) and
  `openrouter-native`; `codex` and `claude-code` stay native. The `worker-browser` image
  target adds Playwright for browser-source boards. SETUP makes Docker the default
  install and the native worker the advanced path.
- **Source settings in the web (#254)**: Settings, Sources turns the Simplify feed on or
  off and edits its category keep-list, turns browser sources on or off (with the
  Playwright install line) and sets the pass interval (1, 2, 3, 4, 6, 8, 12 or 24 hours).
  A save is audited and applies from the next pass. The daemon now ticks every hour and
  re-reads the interval at each tick, so a change needs no restart. The pass record
  carries `playwright` while browser sources are on, and the form warns when the last
  pass ran them without Playwright installed.
- **AI provider settings in the web (#253)**: Settings, AI provider sets the default
  provider (both stages), a stage's own provider, the caps (a new install's form starts
  at 40 calls, 300 postings and $0.10; empty is no cap) and one key per provider. Keys
  are write-only (set, replace, clear; only `name` and `updated_at` are read back), every
  change is audited without a value, and changing a provider's base URL clears its key in
  the same write. The web refuses what a pass would fail on (one set of cases shared with
  the worker), plus `none`, a base URL with a query string or credentials, and two `api`
  providers at two base URLs. A combination other than the measured ones is labelled
  unvalidated; `codex` and `claude-code` read "native deploy only" when the worker runs in
  a container (the pass record now records `container`). "Test connection" asks the
  worker daemon, through a new `connection_tests` table, to make one minimal call per
  stage through the adapter a pass uses; each stage reports ok or `provider_auth`,
  `provider_unreachable`, `model_not_found`, `quota_exhausted`, `provider_error`.
  `python -m ats_worker.run --test-connection` does the same by hand. The setup checklist
  (and MCP `get_setup_status`) is not complete without a default provider. `make doctor`
  resolves the stored settings with the pass's own `settings.resolve`. **Upgrading:**
  `make db-push` adds `connection_tests` (additive, no prompt); then set the default
  provider in the web, or setup shows incomplete (passes still run on typed flags).
- **Runtime settings store (#252)**: two tables, `runtime_settings` (one row, every
  column nullable) and `runtime_secrets` (one key per provider), read by the worker at
  the start of every pass, so a change needs no restart. A stored value beats a flag, a
  flag beats the default, and the pass prints one line per flag it overrides;
  `--ignore-db-settings` runs on the flags alone. A default provider serves both stages;
  either stage may store its own. No provider anywhere, or an invalid combination, fails
  the pass `settings_invalid` before anything is fetched, and the daemon stays up. A
  stored key goes only to the base URL it was stored for, never into `os.environ`, and
  appears in no MCP read, pass record or audit row. The pass record names each setting's
  source (`db`, `flag`, `default`), and a metered stage that runs with no cap is warned
  about every pass and recorded (`uncapped`). The flag layer is the typed command line
  only. The web forms that write the tables are #253 and #254.
- **MCP inside the web app, read tools (#257, part 1)**: the web container serves MCP over
  streamable HTTP at `http://127.0.0.1:3001/mcp`, its own port, with the `/api/v1` bearer
  keys; no host Python or checkout needed. Ten read tools, each calling the action the web
  reads with: `get_job`, `get_job_description`, `list_applications`, `get_application`,
  `get_application_notes`, `list_application_history`, `suggest_application_links`,
  `list_sources`, `get_setup_status`, `get_candidate_profile`. The worker's stdio server
  is unchanged and still serves every tool. New dependencies:
  `@modelcontextprotocol/sdk`, `@hono/node-server`. Shapes follow the web, so a client
  of the stdio server sees these differences:
  - `list_applications` pages by offset (`page`, `limit`, `total`, `has_more`; no
    cursor), newest applied first (`date_applied`, then id), returns `linked_job_ids`
    instead of `linked_job_count`, keeps an empty `application_url` as `''`, has no
    `applied_from`/`applied_to`, and treats `status` or `category` `all` as no filter.
  - `list_application_history` returns every row, newest first, unpaged.
  - `get_job` returns the web's posting row (adds `stage`, `applied_match`); it has no
    raw `screening` row and of `jev` only `reasons` and `override`.
  - `get_candidate_profile` returns flat `packs` and `triage_configured` instead of
    `triage: {configured, packs, pack_questions}`.
  - `get_setup_status` returns `steps`, `complete`, `intake` (null before the first
    fetch and once confirmed) and `wouldDiscard`; no `missing`, `intake_funnel`,
    `candidate_profile` block, source count or `categories_customized`.
  - `list_sources` is ordered by name, without `unresolved_30d` or the unresolved groups.
  - Ids must be JSON numbers (`"123"` is refused).
  - `suggest_application_links` is offered to a read key too (`/api/v1` already gives it
    read scope); its suggestions carry no `source_state`.
  - The server is named `Job Matchbook` (`Job Matchbook (read-only)` for a read key),
    with shorter instructions.
- **Vocabulary check in CI (#307, A06)**: `make check-vocabulary` fails when a retired
  word of `docs/GLOSSARY.md` reappears in a tracked file, outside a pending list that
  names the issue removing each remaining use. Prose that used one was reworded.
- **Confirmation gate (#227)**: a pass runs no screen or triage call until the candidate
  profile is confirmed. After the first fetch the setup checklist shows the last 7 days'
  intake funnel and a "Confirm profile and start evaluating" button (web only); the first
  confirmed pass evaluates the pending postings still in the window. MCP
  `get_setup_status` adds the funnel, `confirmed` and `complete`. Web and MCP setup status
  share one rule, pinned by shared fixture cases. Before confirmation a pass records what the
  current requirements would discard among the postings waiting (a dry run, shown in the
  checklist and the pass record). Confirming needs a hard requirement.
  A profile the #224 migration wrote is already confirmed; any other install confirms once
  in the checklist before its next screen.
- **Unresolved listings (#232)**: MCP `list_sources` groups the listings last seen unresolved
  in 30 days by feed, reason and host with a newest example URL. A watchlist
  `empty_description` row is cleared once its board returns that URL with a description.
- **Normalized duplicate check (#244)**: "Acme Inc" / "software engineer" is a duplicate of
  "ACME" / "Software Engineer" when adding, editing or importing applications; two
  applications linked to different postings may share company and title.
- **Link applications to postings (#241)**: an unlinked application shows the postings it
  may belong to (same posting URL, same company and title, or a same-company picker) on the
  Applications page and through MCP `suggest_application_links`; one click or
  `link_application` links it. A posting that matches says "You may have applied already",
  and Mark Applied then offers linking instead of failing. Mark Applied and
  `mark_job_applied` take a date; `record_application` takes a `job_id`.
- **onboard-board's probe uses the worker's resolver and adapters (#237)**: `probe.py`
  recognizes a URL, and the links and embeds in a page, with `feed/resolve.py`
  `resolve_board` (new: board URLs as well as job URLs) instead of its own regex table,
  and verifies a board through its adapter's list check instead of hard-coded endpoints,
  so workday is now verified too. Every `board-url-cases.json` case runs through both. A
  URL that names a known platform whose board does not verify reads `platform?` with the
  reason, and a Workday host with no site asks for the site.
- **Intake funnel (#248)**: the Activity page and MCP `get_ats_overview.intake_funnel` show,
  for the latest pass and the last 7 days, what the passes listed and what each stage
  removed and why, down to the open and eligible postings. The fetch tally gains
  `already_stored` and `inactive`, and a board that fails mid-fetch no longer leaves its
  stub-gate drops in it, so a pass's listings add up.
- **Per-board fetch health (#231)**: every pass writes each watchlist board's result on
  its `watched_companies` row (`last_fetched_at`, `last_fetch_status` = `ok` or the
  closed error category, `last_fetched` (listed), `last_kept` (stored with a
  description; gate discards excluded), `last_new`, `last_bodyless`, `last_detail_failed`,
  `last_desc_median`); a failing board records its category and the pass goes on, and a
  failed record write is only logged. A browser row skipped while
  `enable_browser_sources` is off is recorded `disabled`. A stub-gate board's `fetched`
  (and its health log line) is now the stubs it listed, not the postings that came back,
  and `smartrecruiters` joins the stub gate (`drop` only, skipping off-title detail
  GETs), so its listed count and lost details are counted too (an `active: false` detail
  is not a lost one, and only a returned posting counts as seen). The Sources tab's Last
  fetch column and Health filter tell apart never fetched, fetch failed, board listed
  nothing, detail pages failing, descriptions missing, filters kept 0 and teaser
  descriptions, and a board mostly losing its details or descriptions is not shown
  healthy, replacing the 48h "Pending first fetch" guess; MCP `list_sources`
  returns the same columns and `health`. MCP `add_source` reads the board's list once
  through the worker's adapter (after a web `dry_run` of the add; no per-posting detail
  call; smartrecruiters and icims answer from one list page) and rejects a 404, an empty board
  or a fetch error with the reason; a web add stays unverified until the next
  pass. **Operator step:** `make db-push` (eight new nullable columns), then restart
  ats-web and the MCP server.
- **Browser boards warn at add time (#233)**: adding a `browser` board while the latest
  worker pass did not record browser sources on returns a
  `warning` naming `enable_browser_sources`; the board is still added. The check is in the
  shared add action; of its callers, only an `/api/v1/watchlist` add with a recipe can
  carry a `browser` board today.
- **The Activity strip reads the pass record (#249)**: it shows the latest `worker_runs`
  row (when it started, finished in how long or still running, what it ran with, one
  line per stage: fetch board failures, feeds, closures, aged out, screen errors and
  cap deferrals, triage errors, deferrals and spend) in place of "Last new posting"
  (`MAX(created_at)`). A failed pass since the last `ok` one (named by its error
  category, also while the next pass runs), a `running` row older than the pass
  interval, or no pass within the interval is shown as a problem.
  The worker records `schedule_hours` in the pass config for this.
- **`custom` recipes page from a `start` index**: `page.start` (default 0) is the first
  offset/page number sent, for a 1-indexed board. Apple's search API is 1-indexed (page 0
  and page 1 return the same rows, checked live 2026-11-23), so its recipe must be
  `{"type": "page", "body_param": "page", "start": 1}`; the stored `type: offset` sent the
  row offset as the page number and saw about 1 page in 20. **Operator step:** update
  the apple watchlist row's recipe `page` to that value.

- **Jobvite closed jobs close**: a closed or unknown job id redirects to the careers
  page with `?error=404` (checked live); `fetch_one` now raises it as a 404, so
  `run_expire` closes the row instead of recording it inconclusive.

- **Evaluate each posting once (#225)**: the screen and triage share one window
  (`posted_at`, else `created_at`, within 7 days) and run at most once per posting; each
  result records the `candidate_profile.version` it ran under. The worker writes the new
  stored verdict `job_postings.verdict` (`pending | keep | skip | discarded |
  not_evaluated`, plus `verdict_at`) when the last configured stage finishes (passing the
  requirements is `keep` without triage), and ages a pending posting that leaves the
  window to `not_evaluated`, counted in the pass record (`verdict.aged_out`), MCP
  `get_ats_overview` (`verdict_counts`) and the Activity strip. Fetch-time
  location/internship/contract discards are stored as a requirements result
  (`job_screenings`, backend `deterministic`) on a `new` posting, and the feed applies the
  same gate, so both paths store a miss identically. **Operator step:** the migration in
  the upgrade note at the top of [Unreleased] (`5250125`'s `migrate_evaluate_once`, gone
  after that commit): it backs the DB up, moves the legacy `pipeline_status='discarded'`
  rows into the new shape, backfills every verdict once from today's status rules and
  drops the `jev_current_policy_sha256` setting, in one transaction that also records
  `evaluate_once_migrated_at`; it refuses triage rows without a `candidate_profile` row
  (steps 1-3 of that note come first). A pass and the daemon refuse while a legacy discard
  or a pending posting with a finished screen discard or triage verdict remains. MCP
  `jev_filter_counts` leaves out discarded postings.
- **Pass record (#247)**: a new `worker_runs` table holds one row per worker pass:
  start/finish time, `running | ok | failed` (`abandoned` when a pass died and the next
  one found it still `running`), the fetch-only/JEV mode flags, the effective runtime
  config (no secrets) and per-stage counts for fetch, feed, expire, screen and triage.
  Screen provider failures now carry the closed categories `provider_auth`,
  `quota_exhausted` and `provider_unreachable` where the cause is known. **Operator
  step:** run `make db-push` (back up `db/` first) before starting the new worker;
  without the table the daemon refuses to start and a `--once` pass fails.

### Removed

- **The requirements and triage summaries (#319, F9)**: the posting rows' and the detail
  modal's `requirements_summary` ("Requirements stage (advisory)") and `triage_summary`
  ("Candidate, retained for fit research"), with `lib/requirements-summary.ts`,
  `lib/triage-summary.ts` and the fixture `job_triage_contract.json`. A posting reads as
  its state and reason. The row's `triage` object is now `override`; its `reasons` were
  the reason's codes. `standalone_requirements_contract.json` is
  `offset_timestamp_contract.json`, its timestamp cases only.

- **`job_postings.pipeline_status`, the content revision and the funnel stages (#318,
  A17)**: the column `pipeline_status` and its legacy values (`scored`, `notified`,
  `failed`, `removed`, `expired`, `discarded`), `source_content_revision` (on the posting
  and the three verdict tables), `source_content_changed_at`, the web's requirements
  freshness (`current`/`stale`), the stage `other`, `lib/job-stages.ts`, the filter key
  `stage` and `db.get_by_status`. The triage summary's lifecycle conflict (`needs_review`
  on an unknown or non-`new` lifecycle) went with the column.

- **The flag `--triage`, the evaluation window and the evaluate-once guard (#317, A16)**:
  triage runs on every confirmed pass; `pipeline.EVALUATION_WINDOW_DAYS`, `db.age_out`
  and the pass record's `verdict.aged_out` tally are gone, and no posting becomes
  `not_evaluated` any more. Every pass's check for a database from before evaluate-once
  (`db.needs_evaluate_once_migration`, the pass failure category `needs_migration`) is
  gone with its message; such a database takes the upgrade path at the top of this
  section.
- **The worker's MCP server (#257, part 3)**: `apps/worker/ats_worker/mcp/` (the stdio
  server, its read repository and intake funnel), its tests and `requirements-mcp.txt`.
  The web app is the only MCP server. With it went `list_jobs` (it returns in #258's
  shape), the record tools `list_ats_records`/`get_ats_record`, and the `daily_brief`
  prompt: the Daily Brief returns as an example workflow after #258 (#326, A25). The
  `/api/v1` client moved to `ats_worker/write_client.py` for onboard-board's
  `add_watched.py`. The client templates and SETUP Path D connect Claude Code, Codex,
  Claude Desktop (through `npx mcp-remote`) and ChatGPT (through the tunnel) over HTTP.
- **The `onboard-me` skill (#315)**: the web's setup checklist is the onboarding. Settings
  holds the candidate profile, the AI provider, keys, sources and categories; Sources adds
  boards; the checklist's "Set me up" prompt lets an AI client run the interview over MCP.
  `onboard-board` stays.
- **`config.yaml` (#314)**: the worker reads no config file. The watchlist and the
  candidate profile are written only by the web and MCP; an empty watchlist stays empty
  and a missing profile stops the pass at the confirmation gate. `--config`,
  `--import-companies`, `config.yaml.example`, the profile seed (`profile.seed_values`)
  and the worker's PyYAML dependency are gone; `make setup` copies only `.env`. See the
  upgrade note at the top of [Unreleased].
- **`--screen-unlimited` and every built-in default cap and backend (#252)**: an unset
  cap is no cap (the screen's 40 calls, triage's 300 postings and $0.10 are gone), and
  there is no default `ollama` backend. See the upgrade note at the top of [Unreleased].
- **Runtime settings in `.env` and config.yaml (#252)**: `SCREEN_BACKEND`,
  `SCREEN_MODEL`, `OLLAMA_MODEL`, `SCREEN_EFFORT`, `SCREEN_LIMIT`, `SCREEN_WORKERS` and
  `JEV_BACKEND` in `.env`, and config.yaml's `feeds`, `enable_browser_sources` and
  `schedule_hours`, are no longer read. See the upgrade note.
- **Finished one-time migrations and dead code** (#306). The upgrade note at the top of
  [Unreleased] runs every one of them from `5250125`.
  - Worker: `migrate_profile.py` (it read two tables no schema has), with
    `JevInputs.policy_sha`, `RULE_VERSION` and `seed_values`'s legacy `preferences` row,
    which only it used; the unused `db.LOW_CONTEXT_MAX_DESCRIPTION_LENGTH`.
  - Web: `prisma/migrate-statuses-205.mjs`, `migrate-expired-230.mjs` and
    `backfill-applied-history-243.mjs` leave the repository and the image (the image
    copies only `prisma/schema.prisma`); the job filter keys `sort` and `screenOutcome`,
    which no caller sent, now fail as unsupported filters; the unused
    `LOW_CONTEXT_MAX_DESCRIPTION_LENGTH`; the Activity text for the dropped
    `candidate_preferences` and `jev_profile` tables (an old audit row reads
    `<action> <table>`).
  - `seed-dev.mjs` reads `DEFAULT_CATEGORIES` from `lib/constants.ts` instead of its own,
    different list.
  - The worker coverage floor rises from 91 to 92 (92.13% without the MCP SDK).
- **The fit scorer's residue**. Before deploying: stop the worker and any MCP client,
  remove `--screen-only` from the worker's service file (the flag is now refused, so the
  service would not start), back up the database, take the upgrade note at the top of
  [Unreleased] if the database predates #225, then push the schema with
  `cd apps/web && npx prisma db push --accept-data-loss`. The push drops two columns, and
  without the flag it stops on the data-loss warning: `make db-push` asks `(y/N)` in a
  terminal and exits 1 without one.
  - Columns `job_postings.score_detail` and `pipeline_error`. MCP and the web inventory
    name the `job_postings` columns they read, so neither column is returned while a
    database still has it.
  - MCP: `get_job` no longer returns `score_detail`, `score_detail_parsed` or
    `score_detail_parse_status`; `list_jobs` and `get_job` drop `legacy_screen_evidence`
    and `pipeline_error`; `source_lifecycle` drops `fit_freshness` and
    `combined_screen_freshness`.
  - Web: the job modal's "Legacy screen evidence in fit record" block, its legacy
    disqualification banner, and its "Fit-pipeline screen" freshness line.
  - Worker: `--refresh-unscored` with `--refresh-source` and `--refresh-limit` (the
    SmartRecruiters source-refresh mode, the last writer of `score_detail` and the only
    path that advanced a stored posting's content revision), and the no-op
    `--screen-only`.
  - `migrate_evaluate_once.py`, which read `score_detail`. A database still in the shape
    that predates evaluate-once (#225) is refused by every pass, as before, and is
    upgraded by the note at the top of [Unreleased].
  - The triage pack question type `score`: a pack question is a `choice` or a `noul`.
  - Code with no remaining caller: `db._update`, `db.save_source_observation` and
    SmartRecruiters `fetch_one_observation` (the refresh mode's), `source_lifecycle`'s
    `has_fit_assessment` and `has_embedded_screen`, and the web's `lib/score-detail.ts`.
  - Names: `ScoreError` is `ModelResponseError`, `SCORE_C_*` are `SCREEN_C_*`, and the
    link matcher's `score` is `similarity`.
- **Offline preselection and ranking tooling**: `ats_worker/preselection/`, its tests and
  fixtures, the three `tools/preselection_*.py` entry points, and the web's assessment
  panel (`components/preselection/AssessmentPanel.tsx`, `lib/assessment-view.ts`), which no
  page mounted. Nothing on the production path imported any of it. The JEV pack and reply
  validator moves from `ranking/native.py` to `jev_contract.py`, without its journal
  wrapper, which nothing but its own tests called. With 45% of the worker's statements
  gone, coverage is 94.88% in CI (86.89% before) and 91.99% without the MCP SDK (85.35%
  before); the floor rises from 84 to 91.
- **Re-evaluation (#225)**: `--rescreen-screened`, the JEV policy hash re-queue (the
  worker no longer writes `policy_sha256` or `jev_current_policy_sha256`) and the
  source-revision re-queue. A profile edit, a JD change or a model change re-evaluates
  nothing, so MCP `get_candidate_profile` drops `reassess_on_change` and the Settings
  form no longer asks to confirm a re-assessment cost.
- **Fit-scorer columns** (#174): `job_postings.score`, `attempts`, `notify_attempts`,
  `deprioritized_at` and the `promotion_dismissed` table leave the Prisma schema, the
  worker fixture and the MCP entity list. Only the worker insert still wrote
  `attempts = 0`; MCP `get_job`/`get_ats_record` stop returning them once the deployed DB
  is pushed, and `promotion_dismissed` is no longer an MCP entity.
- **Promotion suggestions and dashboard watchlist writes (#158)**: `PromotionSuggestions`,
  `promotion-actions.ts`, the Watchlist add/remove/Re-add controls and
  `getWatchlistActivity`. Boards are added and removed through MCP.
- **The fit-scorer Discovered Jobs views (#158)**: Matched / Below bar / Discarded /
  Failed / Low-context buckets, score sort and min-score filter, the cause sub-filter,
  `VerdictShortfall`, the recommended-resume label, the modal's fit assessment, and
  discard / reopen / bulk remove / remove-all (`discardJobPosting`, `reopenJobPosting`,
  `bulkRemove`, `bulkReopen`, `removeAllInView`).
- **Pre-launch cleanup.** 35 `docs/superpowers` specs/plans/notes for shipped or
  removed work (recoverable at `7f0b297`); fit-scorer and Telegram wording across docs,
  skills, templates, the deploy unit and compose; the unused `DEFAULT_SCREEN_WORKERS`.
  `SCORING.md` is now the screen reference (1760 -> 863 lines); `REJECTED.md` and
  `ENGINEERING_CATALOGUE.md` lose their removed-code entries.
- **The unwired seniority classifier** (`seniority.py`, `prompts/seniority.txt`,
  `tools/seniority_eval.py`, `make eval-seniority`). JEV's `required_yoe_for_candidate`
  question does this job. `candidate.years_experience` is now accepted and ignored.
- **The Astra/Sol + Luna/max role split** from CLAUDE.md, AGENTS.md, DEVELOPMENT and
  session-boot; DEVELOPMENT keeps a model-neutral "Handoff and review".

### Changed

- **The release target is a clone, not a published image**: `v2.0.0` is done when a
  person with Docker, an AI client and a clone builds and runs it with
  `docker compose up --build`; no image is published. Cold start is the setup checklist
  and confirmation gate as shipped (#203 closed, option 3), and MCP does not add custom
  (recipe) boards (#239 closed). CI now runs `tsc --noEmit`, since Jest does not
  type-check.
- **README, SETUP, SECURITY and the worker README describe the product as built (#327,
  A26, F41, F43, F51, F59)**: no stage is called optional; the README leads with the
  elimination filter, and the Docker install starts from a `git clone` (there is no
  published image) and walks the setup checklist, with a hand-run first fetch because the
  launch pass on a new install fails before a provider is set. Gone: the All-jobs
  inventory, `yoe-context.txt` (the years come from the profile's experience), the
  one-shot re-run of the requirements stage, provider settings in `.env`, and bare
  `python`. The tracker-only and native paths set `DATABASE_URL` for `apps/web` and the
  worker's `DB_PATH` (nothing else did, so `make db-push` failed on a clean clone) and use a
  venv. SECURITY lists every accepted residual SPEC lists, now including the provider keys
  stored in plain text, which SPEC adds; prompt injection can skew a triage verdict too.

- **The daemon runs a pass at launch (#324, A23, F64)**: when no pass that did work
  (any but a `settings_invalid` or `profile_invalid` failure) started within the last
  pass interval, so a restart loop runs at most one such pass per interval. A due slot is
  skipped when a pass started less than min(1h, half the interval) before it, so a launch
  at 23:55 is not followed by a second pass at 00:00. Confirming the profile gets a pass
  at the next hourly tick, so a new install judges postings within an hour of confirming,
  without a second command. `--run-now` now forces the launch pass after a recent one. SETUP's
  native first command is the daemon (`python -m ats_worker.run`), not
  `--fetch-only --once`.

- **MCP and `/api/v1` contract: link suggestions name the match, not a tier (#321)**:
  `suggest_application_links` and `GET /api/v1/link-suggestions` return
  `match: "url" | "title" | "company"` (same URL; same company and title; same company,
  another title) in place of `tier: 1 | 2 | 3`; so do `applied_match` on `list_jobs` and
  `get_job` (`url` or `title`), and the `match` that `mark_job_applied` refuses with.

- **The intake funnel in the glossary's words (#320, A19, F10)**: MCP
  `get_ats_overview.intake_funnel` (and the Activity page and setup checklist) name the
  stages `dropped` (was `filters`: the scope drops), `new`, `in_progress` (was
  `evaluated`; its reason `pending` is `in_progress`), `cut` (replacing `requirements`
  and `triage`: reasons `requirements`, `triage` and `human`, counted by each cut's
  reason as MCP `list_jobs` gives it, plus `checks`, the requirements cuts' failed
  checks) and `closed`. A stage no longer carries `removed`: it takes `input - output`,
  the sum of its reasons. `open` is the kept postings those passes stored, from the one
  state derivation: the remaining set for a single pass. The pass record's tallies
  (`worker_runs.counts_json`) read `cut` and `cut_by_reason` (were `discarded`,
  `discarded_by_reason`) at fetch and per feed, and `kept` / `cut` (were `keep` /
  `skip`) for triage; `apps/web/prisma/migrate-pass-record-320.mjs` renames the stored
  ones.
- **MCP contract for AI clients (#258, F9)**: `get_job` (and `list_jobs`) drop
  `verdict`, `verdict_at`, `requirements_summary`, `triage_summary` and `triage`
  (reasons and override); read `state` and `reason` instead. The write tool
  `override_triage` is renamed `override_job`, and the route
  `POST`/`DELETE /api/v1/jobs/{id}/triage` is now `/api/v1/jobs/{id}/override`; inputs
  and answers are unchanged. The server instructions no longer call the requirements
  result advisory.
- **One posting state, derived in one place (#318, A17, DEC-1)**: a stored posting is
  `in_progress`, `kept`, `cut` or `closed`, or in no state once it has an application
  (or was never evaluated). One SQL expression (`apps/web/src/lib/posting-state.mjs`)
  derives it: an application or `not_evaluated` first, then closed at the source, then
  the override, then the verdict. The web list, its filter (`state`, replacing `stage`),
  the counts (`getStateCounts`, MCP `state_counts`), the Jobs badge, the intake funnel
  (now with overrides applied, and `applied` beside `closed`) and MCP read it. Stored
  words: verdicts `in_progress`/`kept`/`cut`, triage verdicts and override decisions
  `kept`/`cut`; tables `requirements_verdicts`, `triage_verdicts`, `overrides`;
  `worker_runs.triage_enabled`. `job_postings.application_id` is unique: an application
  links to at most one posting. Closure rechecks now cover every open posting without an
  application, whatever its old lifecycle value. The worker refuses to start, and a pass
  fails before its first write, on a database in the old shape.

- **The evaluation model (#317, A16, DEC-2)**: a posting that passed the requirements
  stage is in progress until triage judges it; passing the requirements stage is no
  longer the final `keep`, and nothing is finalized by the calendar. Triage that cannot
  run on a pass (no provider, no target role, invalid packs, a profile too large for any
  request, no key, a provider outage, the breaker, a cap, an uncountable charge) leaves
  its postings waiting and counts no attempt. Triage that gives up keeps the posting with
  the reason `triage_given_up` (`job_jev_assessments.state` `given_up`): a request over
  the size limit at once, or the third failure of the posting's own request (HTTP
  400/413/422 or an invalid reply) that a later verdict in the same pass follows
  (`failed_attempts`). Both
  stages take every pending posting, whatever its age. A default provider of `none`
  skips triage instead of failing the pass. The web's setup checklist requires triage
  (target roles), and the Jobs view no longer speaks of a 7-day window.
- **`screen` is `requirements` and `jev` is `triage` as a stage name, in code, flags,
  environment names, MCP and the documents (#316, A15).** Flags and environment names: see
  the upgrade note above. Modules: `ats_worker.screening` -> `ats_worker.requirements`,
  `screen_providers` -> `providers`, `jev` -> `triage`, `prompts/screen.txt` ->
  `prompts/requirements_stage.txt`, `tools/screen_eval.py` -> `tools/requirements_eval.py`.
  MCP `get_job`: `screen_summary` -> `requirements_summary` (its `outcome` value
  `not_screened` -> `not_run`), `jev` -> `triage` (`reasons`, `override`),
  `source_lifecycle.screen_freshness` -> `source_lifecycle.requirements_freshness`,
  `triage_summary.status` value `screen_disqualified` -> `requirements_disqualified`. The
  worker's log prefixes are `[requirements]` and `[triage]`; the pass record's stage line
  reads Requirements. A retired environment name now stops the worker (before, one of the
  #252 runtime settings was printed as ignored). Table and column names and stored values
  keep the old words until A17. `jev_contract.py` keeps its name: it is the JEV
  provider's wire contract.
- **SPEC section 9 states two invariants #311 cut**: the stub gate decides which detail
  calls a pass makes, and stores the verdicts an ungated board would only where the stub
  carries what its detail would (a recipe detail field that overwrites the title,
  location or date is judged on the list value); MCP record reads redact recipe header values
  and secret URL query values, and nothing else redacts a recipe (`remove_source` returns
  the row as stored). Nine traceability rows cite their tests.
- **`docs/STAGES.md` replaces `docs/SCORING.md` (#312, A09)**: one document holds the
  contracts of the requirements stage and the triage stage, written from the code after
  #225 (the shared window, evaluate once, the verdict each stage settles, the
  confirmation gate, the deterministic gates first, a blind response as a provider error,
  the six screen keys, `/api/generate`, both triage backends and their caps), and the
  measured constraints on LLM judges as present-tense negative results, every one of
  SCORING's kept. SPEC section 7.1's `screening/` bullet and triage contract move there;
  SPEC keeps one-line `screening/` and `jev.py` bullets and the `profile.py` and
  `usage.py` bullets. EVALUATION drops the policy-hash re-queue, the "JEV profile", the
  Daily Brief check row and `--selftest` on a fresh clone (it reads the private corpus),
  and says the screen eval passes no reasoning effort. AGENTS.md, REJECTED.md, README,
  the session-boot skill, the direction document and the vocabulary check point at
  STAGES.
- **SPEC repaired by cutting (#311, A08)**: 2,901 lines to 2,284. Section 7 states each
  module's responsibility, inputs and outputs, and the rules the code cannot show; flag
  lists, defaults, endpoints, pass-order prose, narrated history and the evaluate-once
  upgrade path are gone (the `screening/` bullet and the triage contract stay for A09).
  The direction paragraph and sections 3 and 4 follow the direction where the code
  already does; section 9 states rescue once (an override), drops the rejected buckets,
  a provider failure that keeps, "every outcome is advisory" and `expired` as terminal,
  and states the kept invariants (overrides unread by the worker, the fetch gate before
  confirmation, the scrape day for dateless postings, plain-string vocabularies). The
  traceability table holds one test per section 9 invariant, and
  `make check-traceability` (CI) fails when a named test does not exist. Comments in
  `schema.prisma`, `jev.py`, `db.py`, `config.yaml.example` and the MCP text that said
  what the code does not do are corrected, and SPEC section 11 and SECURITY.md say what
  the screen backends and MCP expose as verified.
- **Runtime-settings design (A12, #313)**: the note for #252 drops triage's `off` value (a
  posting that passed the requirements stage waits in progress until triage runs), keeps
  the requirements stage's `none` out of the web's settings (a flag value for tests and
  development), makes one provider setting serve both stages with setup incomplete
  without it, and names the maximum posting age as the one age setting, with no
  evaluation window. #252 and #253 are amended to match.
- **ARCHITECTURE and PRINCIPLES follow the direction (#309, A10)**: ARCHITECTURE's
  ownership table gives elimination to the two stages and nothing to the AI client, no
  sentence calls a stage optional, and its current-implementation lines match the code
  (`list_jobs` also hides `discarded` and closed postings by default; closure covers five
  board types by absence and four by recheck). PRINCIPLES 4 takes the direction's
  wording; principles 1, 3, 8, 11, 13 and the decision procedure drop "the alert", "every
  filter fails open", the selected screen model, iCIMS and ByteDance as deferred, the
  LinkedIn line, two containers and one `docker compose up`, and state the retry rule.
- **Status documents (A07, #308)**: `DEVELOPMENT.md` defers the read order to `AGENTS.md`,
  deletes a design note in the PR that lands its last slice (the "move its Status to
  shipped" step is gone), lets a session merge its own PR under §7 instead of "Do not
  self-merge", and puts limitations a reader must know today in PROGRESS and unselected
  work, unfixed defects included, in BACKLOG. REJECTED gains the direction's rejected
  alternatives (an optional stage, the evaluation window, calendar finalization, the
  feed's sponsorship label, read-time applied matching, the brief as a feature, a
  surface-only vocabulary, the offline tooling, a mass-apply tool, a broad-market
  aggregator, identity-changing retries) and the candidate-profile note's; its ranking
  entry is no longer reopenable. BACKLOG's three fixed entries shrink to their
  residuals, and JobSpy and import-by-URL leave it. The candidate-profile design note is deleted (epic #223 is merged), and
  the MCP read-path note's inventory lists today's 13 read and 10 write-key tools against
  their web counterparts.
- **The feed prefilter no longer drops on the feed's sponsorship label (#322)**: a listing
  the feed labels "Does Not Offer Sponsorship" or "U.S. Citizenship is Required" is
  resolved and stored like any other, and the requirements stage judges sponsorship from
  the posting's text, with a stored reason. The feed gate keeps `active` and `category`
  only, so a pass stores and screens more feed postings; its `prefilter_dropped` count and
  the funnel's feed gate fall by the same number.
- **A long `Retry-After` stops the board's pagination for the pass (A24, #325)**: phenom
  clamped a `Retry-After` to 30s and retried sooner than the server asked. A value above
  30s now stops the board's pagination for this pass with `http_429` (or `http_403`) in
  its board health; the postings from the pages already walked are kept (on the first
  page nothing is), and the next board still runs. Phenom and the Workday pacer both read
  `Retry-After` as delta-seconds or an HTTP-date, and a value that cannot be read counts
  as over the cap, where before both fell back to the 2s/4s/8s backoff.
  Within the cap nothing changes. PRINCIPLES' smell now names unbounded, early or
  identity-changing retries instead of any retry against a 403/429.
- **Agent guidance leads to the direction**: `AGENTS.md` is the single source and
  `CLAUDE.md` imports it (`@AGENTS.md`) and adds three Claude-Code-only rules, instead of
  two files kept in step by hand. The read order opens with the direction's "Not doing"
  list and a new `docs/GLOSSARY.md`: one word per concept, the retired words, and the code
  words not yet renamed. "What this is" says the product owns elimination and the AI
  client analyzes the remaining set; `session-boot` follows.
- **onboard-board adds go through `/api/v1` (#235)**: `add_watched.py` calls
  `POST /api/v1/watchlist` with the MCP write key (`ATS_API_KEY`, else
  `~/.config/ats-mcp/api-key`) instead of inserting into `watched_companies`, so a skill
  add gets the web's validation and an `audit_log` row (`actor='mcp'`). A platform board
  is verified from its list first, as in `add_source`; no key or no reachable web app
  fails with the reason. `--db` is gone.
- **One effective status, read from the stored verdict (#226)**: web and MCP read a
  posting's status as the operator override decision if one exists, else
  `job_postings.verdict`, one `CASE` on each side pinned by the shared
  `effective-status-cases.json`. The ported triage/JEV status SQL, the `stale` status and
  the legacy discard branches are gone, and the triage summary reads only
  `job_screenings`. An override is no longer bound to the content revision, and `keep`
  rescues a requirements discard into "Postings for you" and the MCP default view. Web
  funnel stages are `keep | skip | discarded | pending | not_evaluated | other |
  closed`; "for you" is the `keep` stage. MCP `list_jobs` replaces `jev` and
  `triage_status` with `status` (`shown` default hides `new` skips and discards;
  `status_filter.hidden_count`), rows carry `status`, `verdict`, `profile_version` and
  `jev {reasons, override}` (no `model_status`, no `applies`), and `get_ats_overview`
  replaces `jev_filter_counts`/`job_triage_counts` with `status_counts`. Each row shows
  the profile version its verdict was judged under. `job_jev_assessments.policy_sha256`
  is dropped. **Operator step:** after the new web, worker and MCP are running (they no
  longer read the column; the old ones do), back up `db/`, then `cd apps/web && npx
  prisma db push --accept-data-loss` (`make db-push` refuses: legacy rows still hold
  values in the dropped column).
- **Workday pacing (#273)**: Workday requests are spaced per tenant host (0.5s) and a
  429 is retried after `Retry-After`, else 2s/4s/8s backoff; a host still throttled after
  that answers 429 locally for 120s, and a `Retry-After` above 30s cools it at once for that
  long (at most 900s). Expire re-checks used to
  record nearly every Workday row `http_429` because fetch had spent the rate budget.
- **One candidate profile** (#224, epic #223): a single `candidate_profile` row (search
  scope, hard requirements, background, preferences, triage packs) replaces
  `candidate_preferences`, `jev_profile`, config `title_filter` / `title_exclude` /
  `max_age_days` and `jev_dir`; fetch, the screen and triage all read it. Highest degree
  and total years are derived from the education and experience rows. The question packs
  are committed defaults (`ats_worker/triage_packs/`, formerly `jev.example/`), with
  optional custom packs. One Settings form, one MCP pair (`get_candidate_profile` /
  `set_candidate_profile`, replacing `get/set_preferences` and `get/set_jev_profile`) and
  one `PUT /api/v1/candidate-profile` (replacing `/preferences` and `/jev-profile`). The
  config keys only seed the row once and are then ignored (logged). The keep/skip stage is
  named **triage** in the UI and MCP; JEV is its provider. An existing install with the
  legacy tables migrates once with `5250125`'s `migrate_profile`: steps 1-3 of the upgrade
  note at the top of [Unreleased]. The migration refuses unless the screen and the triage
  inputs are unchanged. Triage mode for "postings for you" now requires triage to be
  configured (a target role or a custom context), not just a past assessment.
- **Closed postings leave every Discovered Jobs stage** (#265): `source_state='closed'`
  files a posting under a new `closed` funnel stage, ahead of every other stage, so a
  closed `keep` no longer sits in `keep`. MCP `list_jobs` takes `closed`
  (`exclude` default, `only`, `all`) and the overview's `jev_filter_counts` leave closed
  rows out; both sides are pinned by `worker/tests/fixtures/closed-stage-cases.json`.

- **Application status is the latest history row** (#243): `applications.status` is the
  status of the latest `status_history` row by timestamp (ties by id) on every write, so a
  backdated status change no longer becomes current because it was written last. Creating
  an application (add, Mark Applied, CSV import) writes its initial `Applied` row dated
  `date_applied`; `getStatusFlow` reads the chain from history alone. Existing
  applications get the row, and their status recomputed, from `5250125`'s
  `prisma/backfill-applied-history-243.mjs` (step 5 of the upgrade note at the top of
  [Unreleased]). A status change dated today is stamped now, not noon, and no change is
  stamped later than now. `updateApplicationStatus`, `/api/v1` and MCP
  `update_application_status` return the current status and the recorded one, and the UI
  says when a backdated change did not become current.

- **`run_expire` writes `source_state='closed'`** (#230) on a 404/410 instead of
  `pipeline_status='expired'`; lifecycle and `updated_at` stay untouched. `expired` is a
  legacy status nothing writes; `5250125`'s `prisma/migrate-expired-230.mjs` (step 5 of
  the upgrade note at the top of [Unreleased]) turns stored `expired` rows into `new` +
  `closed`.

- **Product direction**: Job Matchbook is an elimination filter, not a recommender, for
  new graduates and international students
  ([spec](docs/superpowers/specs/2026-11-20-elimination-filter-positioning.md)). It
  replaces the ChatGPT-first pivot spec; JEV ranking (#135) is closed; PRINCIPLES 4 is
  reworded; the pick order puts source truth (#229) first.

- **Activity is a status page plus one timeline (#210)**: a system status strip (last new
  posting, amber after a day; new postings 24h / 7d; JEV assessed, spend and failures;
  the `QuotaBar`) over a single newest-first timeline with one plain-English line per
  application, status change and audited change, "via MCP" on MCP writes only, and Load
  more. `getRecentActivity` is replaced by `getActivityStatus` and `getActivityTimeline`.
- **Sources is writable (#208)**: add a board by pasting its careers or job URL (resolved
  by `lib/board-url.ts`, which MCP `add_source(url=...)` now shares through
  `/api/v1/watchlist`; one fixture runs in both suites), remove with a confirm, search,
  Source filter, sortable columns, 25 per page, and "Pending first fetch" / "No postings
  in 30 days" flags. The Unresolved feed listings card, `UnresolvedFeedsTable` and
  `getUnresolvedFeeds` are removed; `feed_unresolved` stays readable through MCP.
- **Discovered Jobs is a job board (#207)**: one "postings for you" list - JEV keep, or
  hard-requirement passes when no JEV is configured, never applied, closed or
  not-interested postings - with title, company, location, posted age and Apply / Mark
  applied / Not interested / View JD. The stage tabs and counts, screen-outcome filter,
  "Newest fetched" sort and per-row screen/source/JEV cells are gone; filters are search,
  Search in JD and posted within 24h / 7d / 30d. Not interested is a new web write (a
  triage `skip` override with Undo). The Jobs badge uses the same predicate; `QuotaBar`
  moved to Activity.
- **No country is assumed in the location screen** (#206): the worker no longer keeps
  every US posting regardless of `locations`; only the places listed count. A config of
  only `remote` (the old example) now skips on-site US postings — list every country or
  state you will work in. Settings says so, and so does the onboard-me skill.
- **Settings: hard-requirement controls, employment type, JEV profile form** (#206):
  degree and clearance are selects with `(do not screen)`; blank locations read "open
  to anywhere" and remote is a checkbox. New `exclude_contract` (candidate_preferences
  column; web, `/api/v1/preferences`, MCP `set_preferences`) skips contract / part-time /
  temporary titles, deterministically like internships. The JEV profile is a form
  (target roles, open to, not interested, education, experience) that renders the
  profile text; MCP `set_jev_profile` takes the same fields, and the raw text stays
  under Advanced. Run `make db-push` for the new column.

- **Applications: 7 statuses** (#205): `Applied / Screening / Interviewing / Offer /
  Accepted / Rejected / Withdrew` replace the 14. Online Assessment and Phone Screen
  become Screening, the interview rounds and Final Round become Interviewing, Ghosted
  becomes Rejected — in `5250125`'s `prisma/migrate-statuses-205.mjs` (step 5 of the
  upgrade note at the top of [Unreleased]) and on CSV import of an older export. MCP
  `update_application_status` accepts only the new names. KPIs read Total / Active /
  Screening / ...; Active now excludes applications with no status change or application
  date in 60 days. The Status Funnel is gone (the Sankey shows the same flow); the
  timeline fits a year without scrolling; the table links job titles to their URL, renames
  History to Details, shows the year on older dates and sorts by Company / Date / Status.

- **Web shell: one route per tab** (#211): `/applications` (`/` redirects there), `/jobs`,
  `/sources`, `/activity` and `/settings` replace the single-page tab state, so refresh,
  Back and links work and each page loads only its own data. KPIs and CSV import/export
  move onto Applications; Settings becomes a page (no longer a dialog) with the category
  editor as a section (it no longer auto-opens on first run). The header reads "Job
  Matchbook"; the Jobs badge counts keep postings fetched in the last 24h instead of the
  inventory total. A setup checklist shows until hard requirements, a board and a first
  posting exist, with copy-paste MCP client configs and starter prompts from
  `apps/web/templates/mcp/`.

- **Docs split by audience (#176).** SETUP Path D is the one MCP connection guide
  (Claude Code, Codex, ChatGPT tunnel); the Daily Brief template moves to
  `docs/DAILY_BRIEF.md`; README groups its docs into Using / Contributing / Project
  internals. `ENGINEERING_CATALOGUE.md` is triaged into BACKLOG, REJECTED and EVALUATION
  and deleted; the finished preselection plans and the 2026-10-22 baseline report are
  deleted; offline preselection detail moves from SPEC to the module README. Docs no
  longer call the MCP read-only or say the screen discards postings. The universal
  onboarding spec is deleted; its open discussion is #203.
- **Discovered Jobs is the JEV funnel (#158)**: stage tabs Keep (default) / Unassessed /
  JEV skip / Screen rejected / Rule rejected / Applied-closed / All with counts, a JEV
  column (verdict, reasons, override) and newest-first order. Read-only except Mark
  Applied.
- **Screen backends are one registry, with a generic OpenAI-compatible `api` backend**
  (#177). `ats_worker/screen_providers.py` lists `ollama` (default, free), `codex`,
  `claude-code`, `api` and `none`; `run.py` and `doctor` read it instead of if-chains.
  `api` reaches OpenAI, OpenRouter, Gemini, LM Studio, vLLM and the like via
  `SCREEN_API_BASE_URL` / `SCREEN_API_KEY` / `SCREEN_MODEL` (required), sends strict
  `json_schema` and, on a 400, retries once without it (non-strict sticks only if that
  retry succeeds, with a log line). `claude-code` passes now record quota too. The
  codex default model is `gpt-5.6-luna` everywhere (it already was for real passes);
  `ollama` provenance now records the `--model` it actually called, not `SCREEN_MODEL`.
  **Breaking:** `SCREEN_BACKEND=openai-api` / `claude-api` fail startup (use `api`;
  Claude via OpenRouter), `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` are no longer read, and
  the `anthropic` dependency is gone. The quota bar is renamed with its file:
  `QuotaBar`, `/api/quota`, `quota.json`, `QUOTA_FILE` (deploy worker and web together;
  the old `scorer_usage.json` can be deleted). The login notice shows the worker's
  `login_command` for any backend.
- **`run_expire` rechecks `new` postings too** (#174). Nothing writes `scored`/`notified`
  any more, so new detail-source postings were never checked for closure.
- **Fit-scorer residue out of the worker and MCP reads** (#174): `list_jobs` rows drop
  `score`, `attempts`, `notify_attempts` and `deprioritized_at`; the screen queue no
  longer sorts on `deprioritized_at`. **Breaking:** the retired `--score-*`,
  `--batch-size`, `--no-notify`, `--rescreen-discarded` and `--resume-dir` flags, a
  top-level `fit_profile` block and `candidate.years_experience` now fail startup
  instead of being ignored.
- **Web Server Actions split by domain** (#173). `lib/actions.ts` is now
  `application-`, `analytics-`, `csv-`, `watchlist-`, `job-`, `preference-` (hard
  requirements, JEV profile, Settings read) and `category-actions.ts`, with shared sync
  helpers in the non-`'use server'` `action-helpers.ts`. Function bodies are unchanged;
  no behavior change.
- **Offline preselection tooling moved into `ats_worker/preselection/`** (#172).
  `review_batch`, `preselection_view` and `preselection_rehearsal` (plus their CLIs)
  are now `preselection.{review_batch,view,rehearsal}`; run them with
  `python -m ats_worker.preselection.{review_batch_cli,view_cli,rehearsal_cli}`.
  `model_errors.py` is now `screening/errors.py`. No behavior change.
- **JEV assesses only the last 7 days of postings** (`posted_at`, else `created_at`),
  instead of draining the ~5,900 older screened postings; those stay `unassessed`.
- **Node 20 (EOL) -> Node 24 LTS** in CI and the web image (`node:24-alpine`, pinned).

### Fixed

- **A pass that raises is recorded at once.** `run_once` marks its `worker_runs` row
  `failed` / `crashed` with `finished_at` (rolling back the failing stage's uncommitted
  writes) instead of leaving it `running` until the next pass marked it `abandoned`;
  `abandoned` now means a killed pass.
- **Concurrent web integration runs no longer collide.** The integration DB URL went
  through one fixed `/tmp/ats-integration-db.json`, so two checkouts running
  `test:integration` at once pointed at each other's DB. globalSetup now hands the URL
  to the workers through `process.env`.

- **Workday postings never closed, and the dead-link sweep was stuck** (#266).
  `run_expire` handed workday's `fetch_one` the stored GUID, which built
  `.../cxs/<tenant>/<site><guid>`: an HTML career page with a 200, never a 404. Those
  checks raised, and a raising check stamped nothing, so the same 50 workday rows held
  the head of the recheck queue on every pass and no detail source was ever rechecked.
  Now `fetch.recheck_id` gives each row the key its `fetch_one` takes (workday: the
  `/job/...` path from the stored `job_url`; a `.`/`..` segment gives no key), workday's
  `fetch_one` refuses a non-path id, and every check records its outcome and rotates the
  row: a served posting is `found` (clearing an earlier error category); any
  non-404/410 error, a row with no key (`no_recheck_key`) or an adapter `None`
  (`incomplete_content`) is `inconclusive`. `no_recheck_key` is in both the worker and
  web error-category allow-lists, and a test keeps the two lists in sync.
- **Web polish**: dark-mode `<select>` lists are readable (`color-scheme: dark` + themed
  `<option>`); Applications puts Export/Import on the KPI row; Settings sections are
  separated by rules; the raw JEV profile under Advanced starts collapsed and indented
  (an unedited save is still no change).
- **A seeded JEV profile showed an empty form.** A profile the form did not write (the
  `jev_dir` seed) is now edited field by field as its own JSON instead of opening only
  as raw text.

- **`config.yaml.bak-*` was untracked and unignored.** `.gitignore` and
  `make check-privacy` now cover every `config.yaml*` except the `.example`.
- `make doctor` reports `OPENROUTER_API_KEY` (needed by `--jev`); `.env.example`
  documents it. CI runs with a read-only token and cancels superseded PR runs.

### Added

- **Recipe JSON Schema, validated at every entry point** (#238).
  `apps/web/src/lib/recipe.schema.json` declares every key the `custom` and `browser`
  executors read, with one example per mode, and rejects any other key. Web add and
  `POST /api/v1/watchlist` validate with zod's `fromJSONSchema` (MCP `add_source` carries
  no recipe until #239); the
  config seed, `add_watched.py` and `fetch_company` validate with `jsonschema` (new worker
  dependency). An invalid stored recipe skips only its board, logged with the offending
  key. All 15 recipe rows on the operator's watchlist validated when this shipped.

- **Closure detection from board lists** (#230): `run_fetch` stamps
  `source_last_seen_at` for every id a successful board list carried, before any
  filter, including stubs the `keep` gate dropped. A stored posting absent from 3
  consecutive successful, non-empty lists of its board becomes `source_state='closed'`
  (new `job_postings.source_absent_count`); a failed or empty fetch never counts and a
  relisting reopens it. Only `fetch.ABSENCE_CLOSURE_SOURCES` (greenhouse, lever, ashby,
  pinpoint, workable) count absence: workday (stubs carry `jobReqId`, not the stored
  GUID), smartrecruiters, phenom, browser, icims and custom can return a short list
  without raising and are excluded. Closed postings leave the
  screen, JEV and recheck queues. Deploy: back up `db/`, `make db-push` (additive
  column), then `node apps/web/prisma/migrate-expired-230.mjs <DATABASE_URL>`.

- **Application deletes free the posting; application writes are audited** (#242).
  Deleting an application sets each linked `applied` posting back to `new` in the same
  transaction, so it can be marked applied again. Create (including CSV import), detail edit,
  status change, history-item delete and delete each write one `audit_log` row with the
  actor and the row before/after; `PATCH /api/v1/applications/{id}` now stamps
  `actor='mcp'`. The Activity tab lists edits and deletes.
- **Example JEV packs and a per-stage provider guide** (#179). `apps/worker/jev.example/`
  holds a synthetic `jev_dir` (profile, both packs, experience context) a fresh checkout
  can run `--jev` against; SPEC documents the pack format; SETUP Path C2 adds a
  what-works-with-what-you-have matrix; onboard-me asks for the keep/skip backend
  separately from the screen. A new YOE skip criterion `above_candidate` compares the
  posting with the candidate's stated years (the example pack uses it); `three_plus`
  keeps the measured fixed 3-year floor, so existing verdicts and hashes do not move.
  A pack without its skip criterion is refused at load.
- **Sources and Activity tabs (#158)**: Sources replaces Watchlist and Unresolved,
  read-only, with each board's postings in the last 30 days; Activity lists recent
  applications, status changes and audited changes by actor (web or MCP).
- **JEV keep/skip on any screen provider** (#178). `--jev-backend extract` (or
  `JEV_BACKEND=extract`) sends the same question packs through the screen backend's
  `extract` seam, one call per pack; the backend joins the policy hash, and
  `--jev-limit` (default 40 there) is its only cap; `--jev-max-usd` is refused.
  `openrouter-native` stays the default and unchanged. Unvalidated: no measurement has
  been run on the extract path.
- **Web Settings dialog**: the header Settings button edits the hard requirements and the
  JEV profile through the same actions as MCP, confirming the re-assessment cost first.
- **JEV profile in the DB (#157)**: a `jev_profile` row, seeded once from `jev_dir` with
  the texts as read (same policy hash), then authoritative. MCP `get_jev_profile`
  (includes how many postings a change re-assesses) and `set_jev_profile` (profile text
  and experience context; packs stay seed-only) via `PUT /api/v1/jev-profile`.
- **Hard requirements in the DB (#157)**: a `candidate_preferences` row (one, versioned)
  replaces `config.yaml` `candidate:` as what the screen reads; the block seeds it once
  and is then ignored (logged). MCP `get_preferences`, `set_preferences` (via `PUT
  /api/v1/preferences`, validated and audited) and `get_setup_status` (what a fresh
  install still needs; `new` postings screened before the last change). The JEV profile
  stays file-based.
- **Triage override through MCP (#155)**: `override_triage(job_id, keep|skip|clear)`
  via `/api/v1/jobs/{id}/triage`, stored in a new `job_triage_overrides` table and
  audited in `audit_log`. `list_jobs`/`get_job` report the effective JEV status, the
  model's and the override; an override lapses when the posting's content changes.
- **MCP source tools (#156)**: `list_sources` (watchlist + 30-day posting counts),
  `add_source` and `remove_source` through `/api/v1/watchlist`. Watchlist adds and
  removes from web or MCP land in a new `audit_log` table with the full row; the
  Watchlist tab shows them with "via MCP" and a Re-add button.
- **Web shows MCP writes**: the application history dialog marks an MCP-created
  application and MCP status changes (`actor='mcp'`).

- **MCP workflow text** (#159): server instructions name the apply/status-update
  sequences, and MCP prompts `daily_brief`, `log_application`, `update_from_email`
  (the last two only when writes are enabled).

- **MCP application write tools** (#154): `record_application`, `mark_job_applied`,
  `update_application_status`, `update_application_notes` (append-only), present only
  when `ATS_API_KEY` is set and calling web's `/api/v1`; MCP still opens SQLite
  read-only. Application and history reads now include `actor`.

- **Key-scoped loopback write API** (`/api/v1/*`, #153). Thin route handlers over the
  existing `lib/actions.ts` application and watchlist actions, for the MCP server.
  Bearer key from `ATS_API_KEY_READ_WRITE` / `ATS_API_KEY_READ`; no key = `503`. New
  additive column `actor` (`web`/`mcp`, default `web`) on `applications` and
  `status_history`. `updateApplicationDetails` now leaves an omitted field unchanged
  (the UI sends every field, so its behavior is the same).

- **JEV keep/skip filter** (`--jev`). After the screen, two OpenRouter JEV questions
  per screened posting mark it `skip` on a weak preference or a 3+ year mandatory
  experience floor; the MCP `list_jobs` default now hides those and reports how many
  it hid (`jev='skip'`/`'all'` read them). New additive table `job_jev_assessments`.
  Ranking within the kept set was measured and dropped: it tied publication-time order.

- Show a Codex re-login command in the usage bar when worker credentials are missing or
  rejected (HTTP 401), refreshing usage at the end of each `codex` screen pass. The
  command is plain `codex login --device-auth`, prefixed with the worker's `CODEX_HOME`
  only when that is non-default.

- **A real import dialog, so the CSV contract is visible before the file is picked.**
  Import CSV opened a bare OS file chooser: the required columns, the date format and the
  exact `status` vocabulary lived only in `actions.ts`, so the first sign of a wrong header
  was a rejected import. `ImportCSVDialog` is a drop zone (drag-and-drop or click to
  browse) with that contract stated inline and an expandable sample row, and it keeps
  itself open on failure with the file still loaded, so fixing a header is one re-try
  rather than a re-pick. It guards on the `.csv` extension rather than the MIME type,
  because Excel on Windows reports a CSV as `application/vnd.ms-excel` and a type check
  would reject real exports.
### Removed

- **The old fit scorer and Telegram notify.** A worker pass is now fetch -> feed ->
  expire -> hard-requirements screen; `--screen-only` is an accepted no-op alias. Gone:
  `score/` (codex/claude/claude-api fit backends, batching, fit prompts, extraction),
  `fit_profile.py`, the top-level `prompts.py`, `notify.py`, `prompts/score.txt` and
  `extract.txt`, `pipeline.run_score`/`run_notify`/`run_retry` with the free-gate sweep and
  seniority pre-ordering glue, the fit/notify DB writers, `run.load_resumes`, the flags
  `--score-*`, `--batch-size`, `--no-notify`, `--rescreen-discarded`, `--resume-dir`, the
  fit eval tools (`score_eval`, `extract_shadow`, `pick_frame`, `label_*`,
  `expand_golden`, `build_review_sheet`) and `make eval-score`, and the doctor's Telegram
  row. Kept: the `score`/`score_detail` columns and the web/MCP views that read their
  history, the web quota bar (`ats_worker/usage.py`), and the seniority classifier as
  unwired `ats_worker/seniority.py`. A `fit_profile` block in `config.yaml` is accepted and
  ignored, and the retired fit flags (`--score-limit`, `--no-notify`, ...) are accepted
  and ignored with a warning, so an old service file still starts. Worker coverage gate
  85 -> 84: the deleted code was near-fully covered.

### Changed

- Screen callers import `ats_worker.screening` directly; the `score/` screen, location and
  screen-backend re-export shims are deleted, and the package facade exports fit names
  only. Quota telemetry moves from `score/usage.py` to the neutral `ats_worker/usage.py`,
  so a screen-only pass can record usage without importing the legacy fit package. First
  step of retiring the old fit scorer (JEV replaces it); no behavior change.
### Fixed

- CI: adding the `e2e` label to a PR now runs the gated E2E job. `pull_request` only
  fired on opened/synchronize/reopened, so a label added after the last push never took
  effect until another push.

### Removed

- Drop three finished one-off tools nothing calls: `tools/sponsor_diff.py` (its
  `_quote_in` import no longer resolves), `apps/worker/tools/find_clearance_candidates.py`
  (hardcoded an operator DB path), and `apps/worker/tools/screen_import_resource_demo.py`
  (the fresh-process import-boundary tests guard the same invariant). Delete four stale
  PROGRESS branch claims: `feat/fit-extraction-shadow` (#80) and
  `feat/fetch-detail-hydration` (#82) are merged, `docs/quota-levers-plan` (#61) is
  merged with its negative cache result in SCORING.md, and the other three refs no longer
  exist.
  Drop the #131/#132/#112 bullets too: those issues are closed as superseded by the JEV
  epic #135.

### Changed

- Separate offline preselection completion (#130 and revised #110/#111/#116) from
  real cohort/labels (#131), authorized provider/token/cost pilot (#132), and final
  comparative decision (#112). Select offline acceptance and landing first; preserve
  remaining evidence and live-authorization gates with explicit ownership.

### Added

- Revalidate report inputs against their retained canonical manifest and calculate from
  validated/copy snapshots; reject changed labels, baselines, outcomes and provenance
  instead of emitting metrics under stale frozen identities.

- Recompute frozen cohort/run hashes before bound execution and enforce declared
  assessor/extractor models and limits/retry identity before transport, persistence or
  cached reuse, including standalone extraction and resumed journals.

- Require the validated frozen cohort for bound shadow assessments before transport,
  persistence or cache reuse, including standalone bound extraction; reject outside jobs and undeclared variants/draws on fresh
  and resumed runs. Add an instruction-injection contract fixture.

- Add isolated preselection shadow extraction, typed assessment questions, bounded
  injected-provider execution and aggregate-only offline evaluation. Resume binds run,
  profile, questions, pool and split inputs through immutable `RunBinding` in journal
  schema 4. Reports fingerprint split seeds and return bounded errors for oversized or
  deeply nested JSON and UTC timestamp overflow. Checked-in fixtures and reports are
  synthetic; no live/external provider call, production wiring or acceptance GO is included.

- Add a reproducible before/after report for screen runtime imports and prompt reads.
  Fresh-process guards for the provider-free review-batch and rehearsal entrypoints
  reject legacy fit/profile imports and private résumé/profile or fit-prompt reads.

- Add offline candidate-profile validation/rendering and frozen daily-pool replay.
  Replay recomputes supplied-input hashes and manifest membership, keeps complete days
  and duplicate groups together, applies K per day, and emits aggregate-only reports.
  Empty required source text is rejected. Unicode line/paragraph separators, deeply
  nested JSON, oversized integer tokens and timestamps outside the UTC representable range
  fail with bounded input errors. Daily role-coverage ordering preserves deterministic
  greedy tie rules while reusing each day's ordering across budgets. Reports emit a
  domain-separated SHA-256 seed fingerprint rather than the raw seed, and the profile CLI
  refuses to overwrite its input through a same path, symlink, or hard link. Large connected
  day/group inputs avoid recursion-depth failures; one-component pools return a bounded
  validation error. With no independent source roster, each replay remains inconclusive;
  no provider or runtime selection path is added.

- Add an offline synthetic assessment-view contract: an explicit fixture CLI projects
  identity freshness, bounded typed scores, safe model/version labels and validated JD
  evidence into a Python/TypeScript React read panel. Private context, digests, raw
  responses and free-form explanations stay withheld. The panel is not wired to the
  production inventory or runtime.

- Add an offline synthetic review-batch engine and explicit local replay CLI. Require
  caller-supplied policy, UTC window, seed and work caps; freeze deterministic paging,
  audit sampling, revalidation and bounded replacements without database/runtime wiring.
  The named policy recipe is synthetic and does not set production selection defaults.

- Add a fixture-only preselection rehearsal CLI that composes the assessment projection
  and review-batch modules, records bounded read/monitoring evidence, simulates fault and
  fallback cases, and leaves provider, Scheduled, read/delivery and production gates
  explicitly unexercised.
- Record the operator-selected pre-ranking need and a Luna/max execution plan for
  independent #113 assessment-view, #114 batch-replay and #115 synthetic-rehearsal
  preparation (#117–#119). Preserve live evaluation, schema, integration and activation
  gates.
- Ignore local `job_search_profile_*_with_evidence/` source archives and extend the
  privacy gate's path checks and self-test to cover candidate-profile source evidence.

- Add derived Web/MCP job-triage summaries, filters and partition counts for supported
  deterministic rejections, standalone screening rejections, retained candidates and
  unresolved evidence. Preserve raw standalone outcomes, legacy fit buckets and stored
  lifecycle state; share a synthetic Web/Python contract fixture. Reject duplicate JSON
  members as ambiguous and align legacy revision checks to positive JS-safe integral
  numeric values, including decimal/exponent forms such as 3.0 and 3e0.

- Add a one-shot, source-only refresh for up to 25 eligible unscored SmartRecruiters
  postings. Record source availability/check outcomes separately from pipeline and
  application state; version company/title/location/JD content and capture the version
  used by fit and standalone-screen assessments. Exact-ID `active: false` confirms
  closure, while timeouts, HTTP 404/410 and partial/mismatched responses stay
  inconclusive. Show source state and independent fit/screen freshness in the tracker
  and read-only MCP. Content changes do not rerun models or delete evidence.

### Changed

- Consolidate the accepted offline preparation and its execution contract, remove
  completed preparation claims from the active queue, and define a provider-free
  #111/#112 repair handoff with explicit unmerged-stack and live-acceptance boundaries.

- Harden synthetic preselection rehearsal output: reject unknown monitoring fields and
  report only allowlisted limits; expose per-selected-job-description completeness and
  error evidence; validate batch rows before associated identity lookups; scope
  requisition evidence to source identity; and build fallback from current revalidated
  candidates, preserving stale/unknown state and exclusion evidence while suppressing
  recommendations when revalidation is incomplete.

- Correct synthetic review-batch replay so application/manual exclusions survive exact
  and corroborated deduplication, source closure conflicts stay unresolved, requisition
  matches are source-scoped, and duplicate posting occurrences cannot enter an audit
  sample twice. Unchanged closed/open conflicts remain active unresolved candidates
  during replay. Bind the injected clock and frozen order to snapshot/cursor identity;
  preserve cumulative replacement/invalidation history, meter candidate/evidence scans
  and replacement search against the persisted work cap, and check accumulated injected
  per-pass elapsed duration before each pass. Incomplete revalidation exposes no current
  candidates and leaves affected slots visibly unverified.

- Extract active hard-requirement screening into the provider-neutral `ats_worker/screening/`
  package and keep legacy `score.*` exports lazy. Exception and screen compatibility
  imports no longer load legacy fit prompts or fit backends; public legacy submodule
  attributes, including `score.usage`, resolve on demand. Accessing a fit factory still
  resolves the existing legacy path. Screen-only mode skips only legacy `fit_profile`
  validation, while operational checks and explicit legacy validation remain.

- Deploy the research/inventory and source-lifecycle changes through #105 to production
  on 2026-10-26 UTC. Back up SQLite and verify all preexisting table values after the
  Prisma schema upgrade. Exercise all ten local/remote read-only MCP tools, advanced
  queries and production inventory/detail panels. Preserve the worker scheduling mode;
  record the preexisting React hydration warnings and leave Scheduled acceptance open.

- Filter SmartRecruiters detail responses with explicit `active: false` out of normal
  feed and watchlist ingestion without changing the canonical posting shape or recording
  closure. Keep missing `active` compatible. Validate Web source timestamps with the
  shared strict calendar/offset parser and treat invalid MCP screening revisions as
  unknown, matching Web.

- Add public instructions, interactive preflight evidence, and an unattended acceptance
  checklist for the scheduled Daily Brief. They distinguish interactive access from an
  actual run, use current ChatGPT Scheduled guidance for uploaded files and connected
  tools, and document that the connected ATS tunnel still lacks a screen-update window
  and source-lifecycle summary after the repository implementation merged. The checklist
  covers full-JD evidence, visible failures, cutoffs, exclusion of confirmed prior
  applications, and review labels for probable duplicates.

- Add an All jobs inventory view as the Discovered Jobs default, with a direct non-removed
  list/count query, stable discovery-recency order, literal metadata/all-text filters,
  shared advisory screen summaries and separate legacy screen evidence. Keep the existing
  fit buckets and their default score ordering; scope per-row lifecycle/application actions
  server-side and expose no bulk action in All jobs. Lift inventory filters into Dashboard
  state, hide previous rows during pending/error loads, and ignore stale responses. Add
  shared-fixture parity, >1k-row parameter-bound, action-scope and synthetic Playwright
  coverage. Guard inherited-property lifecycle names and validate calendar dates before
  displaying assessment times, with shared Python/web timestamp regression fixtures.

- Define issue-based delivery for the ChatGPT-first pivot and link seven bounded
  deliverables. Add first-batch MCP research and second-batch inventory UI plans;
  establish Astra/Sol orchestration/acceptance and Luna/max implementation ownership.
  Move workflow validation earlier and make fit pre-ranking the final conditional option
  if scheduled ChatGPT cannot handle the useful inventory. No runtime behavior changes.

- Record the ChatGPT-first pivot: ATS supplies job sources, evidence, tracking and
  collaboration tools; ChatGPT owns primary personal judgment and recommendation
  delivery. Keep screen and fit scoring as optional low-cost assistance, including
  the operator's subscription-backed Luna/medium screening preference; fit defaults,
  runtime services and data are unchanged.
- Add architecture, feature-readiness/roadmap and evaluation guides. Replace the
  quota-first product queue with source quality, retrieval/UI and Daily Brief acceptance;
  retain unmerged branch boundaries, private-corpus limitations, useful eval tools/tests
  and negative results. Move detailed deferred investigations out of the boot path and
  withdraw old research plans as automatic execution instructions. Clarify eval cost
  in make help; no live model run is part of this documentation cleanup.

- Add explicit `--screen-unlimited` for standalone screening and select it in the
  operator deployment. It removes the per-pass provider-call count cap while retaining
  successful-result caching, circuit breaking and screen-only isolation. Numeric limits
  remain positive with a default of 40; the new flag requires `--screen-only` and cannot
  be combined with an explicit `--screen-limit`.

- Deploy the standalone Codex Luna/medium screen worker with a 40-call cap and one
  worker, plus a separate healthy/ready ATS MCP tunnel. A controlled production smoke
  completes five provider calls with no fit/notify/quota calls; local MCP reads cover
  all models and full multi-chunk text. ChatGPT overview and connected-plugin remote
  reads through all ten tools verify end-to-end access.

- **The docs state current state only; completion history moves to git.** `PROGRESS.md`
  and `BACKLOG.md` had accumulated ~1,000 lines of finished work marked done rather than
  removed — a queue whose own header said every item was `DONE`, a closed defect kept with
  70 lines of investigation log, resolved backlog entries, and paragraphs narrating the
  documents' own edit history ("an earlier draft said…"). All of it is recoverable from
  `git log`; none of it was current state. `CLAUDE.md`/`AGENTS.md` now carry the rule that
  produced the drift, including its one exception — a **negative result** (what was tried
  and failed) and anything whose only record is a **gitignored** artifact are not in git,
  so they stay, written as present-tense constraints in `SCORING.md`/`REJECTED.md` rather
  than dated log entries.

### Fixed

- Keep a valid synthetic assessment visible when latest-attempt state is malformed;
  align Python timestamp digits with TypeScript, trim boundary whitespace from shortened
  values, and show an accessible shortening label for each shortened panel value.

- Standalone screen preserves the existing deprioritized job order under its call cap.
  Conflicting direct worker modes and invalid screen caps fail before database access.
  MCP URL redaction uses the same secret-key policy for valid and malformed URLs,
  including `key`, `sig`, `jwt`, and percent-encoded query keys.

- **The date defaults were UTC, so after ~19:00 US Eastern the app offered TOMORROW.**
  `lib/utils.ts todayISO` — the "date applied" pre-fill on the add form and on the status
  history modal, and the exported CSV's filename stamp — built its day from
  `toISOString()`. West of UTC that is the next day for the last few hours of every
  evening, which is exactly when someone records the application they just sent. It is
  now built from the LOCAL getters, so it agrees with `TimelineHeatmap`, which already
  computed a local reference of its own; the two rules were divergent by accident, not by
  design. Built from `getFullYear`/`getMonth`/`getDate` with zero-padding rather than
  `toLocaleDateString('en-CA')` — the locale route is shorter but degrades to `M/D/YYYY`
  on a small-ICU runtime, and a wrong FORMAT is worse than the wrong day it replaces.
  **One call site is server-side and does NOT follow the viewer** — `markJobApplied`
  stamps `date_applied` from the container clock, which is UTC unless told otherwise. The
  web service now passes `TZ: ${TZ:-UTC}`, so setting `TZ` in the gitignored root `.env`
  makes the two agree; unset, the server keeps its previous behavior. (Web tier only, no
  schema change; `docs/BACKLOG.md`'s deep-clean register entry closes.)
  **Jest now pins `TZ=America/New_York` for every test worker** (`jest.config.ts`, set at
  config module scope because workers inherit env at fork time and ICU caches the zone
  before `setupFilesAfterEach` runs). Several things under test are local-time by design,
  so an unpinned TZ meant the dev host (EDT) and CI (UTC) exercised different branches —
  a local-vs-UTC bug passed on one and failed on the other. A negative-offset zone is the
  deliberate choice: it is where "UTC has already rolled over" bites. Verified by
  reverting the fix under a forced `TZ=UTC` parent and confirming the new assertion goes
  red.

- **A bulk "Remove all in view" on the Low-context bucket would have swept the MATCHED
  rows.** `getJobPostings` peeled that bucket off before building its `where`;
  `removeAllInView` did not, so `buildJobWhere` fell through to its `matched` default and
  the two callers disagreed on exactly one bucket. Unreachable today — the button renders
  only when `bucket === 'discarded'` (`DiscoveredJobsTable.tsx`) — but one prop away from
  destroying the bucket the operator actually acts on. Both callers now go through a
  shared `jobWhereForBucket`, which handles every bucket including `lowcontext`, so "the
  sweep matches the view" holds by construction rather than by that button never moving.
  `job-query-shape.test.ts` flips from pinning the asymmetry to pinning its absence.

### Added

- Extend the read-only MCP for research without fit scoring: `list_jobs` can filter
  advisory standalone screen outcomes and assessment update windows, opt into literal
  full-text JD search, and returns bounded standalone summaries with legacy fit evidence
  kept separate. Overview counts now report disjoint standalone outcomes, the actual
  fresh/retry-eligible screening backlog and unknown assessment times. Persisted screen
  timestamps are sampled after each provider result on the DB thread. The ten tools,
  read-only database boundary, metadata search default, description chunking and schema
  remain unchanged; retrieval is live current state, not a snapshot or event log.

- **A standalone `--screen-only` worker pass with durable hard-requirement results.**
  The pass keeps the existing fetch/expiry rules, screens eligible `new` postings and
  exits before legacy fit retry, fit scoring, quota refresh or notification. Successful
  screens live in a new Prisma-owned `job_screenings` table and remain cached until an
  explicit one-shot re-screen; provider errors retain only a safe category and retry
  under the positive per-pass call cap and existing circuit breaker. The pass never
  changes posting lifecycle or fit state. Codex can pin reasoning effort; screen-only
  Codex defaults to Luna at medium, while the repo-wide Ollama and legacy model defaults
  remain unchanged.

- **An optional, allowlisted read-only ATS MCP server.** Its v2 stdio tools query all
  eight Prisma models through SQLite `mode=ro` and `query_only`, with bounded
  filter-scoped pagination and chunked job descriptions/application notes. Unknown
  states and malformed legacy JSON retain their reported status; malformed recipes are
  withheld when they cannot be safely redacted. Recipe header values and conventional
  secret URL query values are redacted. CI installs the exact optional SDK pin and runs
  in-memory plus stdio protocol tests.

- **`tools/backfill_descriptions.py`, because `upsert_postings` never updates.** Every change
  above helps only postings fetched *after* it — `ON CONFLICT DO NOTHING` means the 1,615 rows
  already holding a teaser keep it forever. The tool re-runs the now-capable fetch for a board
  and `UPDATE`s `description` where the fresh body is materially longer (`--min-gain`, default
  1.2x, which also stops a board transiently serving a *shorter* body from overwriting a good
  one). Dry-run by default; `--all` picks every board whose stored rows read as teasers, and
  `--ids` targets specific rows.
  **`--ids` exists for the eval corpora.** The golden sets are label-only and key on
  `job_postings.id`, carrying no description snapshot, so an eval reads whatever the row holds
  *now* — a corpus row on a teaser board was being labelled against 250-850 characters. It also
  keeps labelling stable, since rows nobody is grading are left untouched. The wanted ids become
  a `keep` verdict, so the board's detail calls collapse to just them (31 requests rather than
  Google's 817).
  **It never re-scores and never touches `score`, `score_detail` or `pipeline_status`** — 665
  of these rows hold a paid verdict computed from a teaser, and re-scoring them is a quota
  decision, so the tool reports and stops. Postings that have left the board are left alone.

- **A per-board health line from `run_fetch`, so a teaser board stops being invisible.** One
  line per board per pass: `fetched / kept / new / bodyless / desc_median`, plus a `TEASER?`
  marker under 1,500 median chars. `_valid_posting` already catches an EMPTY description — how
  a moved selector announces itself — but a board serving 250-character summaries reads as a
  perfectly healthy fetch, which is why finding this class took a manual query over stored rows
  instead of a log line. Healthy boards measure 1,900-2,200 median chars and the affected ones
  measured 250-850, so the threshold sits in an empty gap. Nothing is dropped on it; it is a
  signal, not a gate. Source-agnostic, so the `pipeline.py` architecture guard stays green.

- **One `util.BROWSER_UA` instead of four hand-copied User-Agent strings.** It lived in
  `browser.py` plus three recipe `headers` blocks — three chances to drift. `custom` now
  defaults the header (a recipe that sets its own still wins), so the three recipes drop
  theirs. The version is deliberately **not** bumped to match the local Chromium: the string
  reads stale next to a Chrome 151 binary, but it is part of the configuration measured to
  clear Citadel's wall, and dropping the override leaks `HeadlessChrome`. Changing it is its
  own experiment.

- **Detail hydration now runs behind the stub gate, and the detail transport can differ from
  the list transport.** `custom` and `browser` join `STUB_GATE_SOURCES`, so a detail call is
  spent only on postings that survive the free title/exclude/age gates. `browser.fetch`
  previously hydrated **every** parsed posting before any gate ran; `run_fetch`'s existing
  `_keep` closure supplies the verdict, so nothing changed in `pipeline.py`.
  A `detail:` block may also declare `mode: http-html` / `http-json` on a `browser` recipe —
  for the many boards that need Chromium only to **enumerate** (the listing is a JS app) but
  serve each job page server-rendered. Google is the case in point: 817 rows now hydrate over
  plain `requests` (`.aG5W3`, 452 -> 1,821 median chars, 10/10 on live postings) instead of
  paying a ~15s Chromium render each. The 4-in-12 miss rate on *stored* URLs is expired
  postings, not a selector fault, and the breaker resets on every gain.

- **A stealth browser transport, which recovers the Cloudflare-walled boards.** `browser.py`
  wraps its playwright context in `playwright-stealth` (`Stealth().use_sync(sync_playwright())`),
  a new line in the already-optional `requirements-browser.txt`. Citadel goes from a
  "Just a moment" interstitial on **every** detail navigation to **10/10 full JDs** — median
  3,432 chars on `citadelsecurities.com` and 2,878 on `citadel.com`, both previously 0.
  **Placement is the whole fix.** The per-page `Stealth().apply_stealth_sync(page)` form silently
  under-patches and does not work: six arms failed on it, with and without the SSRF route guard,
  with and without a UA override, with crawl4ai's full launch-flag set, and with a 14s fixed
  dwell. This is also the entirety of what crawl4ai's `enable_stealth=True` does
  (`enable_stealth=False` -> 3/3 interstitial), so it buys nothing a 208 KB dependency does not.
  Stealth is a property of the transport, not of a board — no per-row flag — and the extra stays
  optional: absent it, the un-patched context is used and the core install, CI and the no-network
  test gate stay Chromium-free.
  `browser` also drops its inline detail loop for the shared stage, so its per-posting
  `empties >= 3` counter becomes the board-level breaker that `BACKLOG.md` names as the
  precondition for any detail retry. `browser.apply_detail` is deleted; the fixtures that pinned
  it now pin `_detail.apply_detail` against the same saved pages.

- **A detail step for iCIMS, making it the third stub-gated adapter.** Its search card's
  `div.description` is a teaser, and on some tenants absent entirely — MSCI lists 92 live
  postings with **no description at all**, which is why `BACKLOG.md` had it queued for deletion
  as an "empty-JD board". It was never that; it was a board with no detail step. The JD is on the
  job's own page (`{job_url}?in_iframe=1` -> `div.iCIMS_JobContent`), reached through the shared
  stage. Measured median description chars: **SIG 561 -> 3,835, GTS 537 -> 3,987, MSCI 0 ->
  7,032**.
  This is a PLATFORM capability, not three board fixes: it lives in the adapter exactly as
  `position_details` lives in phenom's, and serves every current and future iCIMS tenant.
  `icims` joins `STUB_GATE_SOURCES`, so the detail GET is only spent on postings that survive
  the free gates — on MSCI that skipped 64 of 92 calls in one pass. Both `drop` and `discard`
  are honoured: the card carries id, title and location, so the verdict is decidable from the
  stub and costs no dedup key (unlike workday's GUID-less stub, which honours `drop` only).

- **A shared detail-hydration stage (`fetch/_detail.py`), and a `detail:` block for `custom`
  recipes.** The fit scorer's whole job is reading a job description; on 1,615 of 11,675 stored
  postings (14%) it was reading a 250-850 character teaser, and 665 of those had already bought a
  paid fit call on one. The cause was not nine bad boards — detail hydration existed only inside
  the two-step platform adapters and the `browser` executor, so a board whose list call returned a
  summary had nowhere to go.
  `_detail.hydrate` is the skeleton (sibling of `_paged.py`) with `fetch_doc`, `detail_url` and
  the `keep` stub gate injected. **The detail transport is independent of the list transport** —
  a board can list as JSON and hydrate from HTML — and **the circuit breaker is per board, not per
  posting**, since a bot wall fails identically for every row. The health signal is "did this call
  earn more description?", not the HTTP status: a Cloudflare interstitial is a 200 with a
  parseable body.
  Measured through `fetch_company` against the live boards, median description chars:
  **IBM 253 -> 3,718** (no `detail` block at all — its full `body` was already in the list
  response and only wanted mapping), **Apple 843 -> 2,488**, **Oracle 330 -> 7,909**. Oracle's
  section list and order match `fetch/oracle.py:_SECTIONS`, deliberately excluding
  `CorporateDescriptionStr` — identical boilerplate on every requisition that every paid fit call
  would otherwise carry. A detail `url` template interpolates against the **raw** item, not the
  canonical posting: Apple's detail API keys on `positionId` while `external_id` is `id`, and
  re-pointing `external_id` would re-key all 360 stored rows.
  Already-stored rows are unchanged — `upsert_postings` is `ON CONFLICT DO NOTHING`, so a backfill
  is owed separately.
- **Bounded fit extraction, in shadow: a concept vocabulary, four provenance hashes, a
  schema that emits no numbers, and a stratified frame.** Steps 0-2 of
  [`docs/superpowers/plans/2026-08-03-fit-scoring-rebuild.md`](https://github.com/drink970082/job-matchbook/blob/7f0b297558/docs/superpowers/plans/2026-08-03-fit-scoring-rebuild.md).
  Today's fit call asks a model to read the operator's preference document and return a
  three-way `domain` judgment plus a calibrated 0-100 number. Both halves are measured
  problems: the number has a **13-point median cross-model difference** (p90 33, max 53)
  over 287 double-labelled rows, and `domain=adjacent` routes nothing — 0 notifications
  from 89 rows — while 42 of 43 `match` rows parse as the operator's priority 1-3 and 83
  of 84 `adjacent` rows as priority 4-5, i.e. the enum is a tier list wearing a costume.
  The replacement shows the model a closed list of concept **descriptions** and asks only
  which ones each duty is about; `kind`, `priority` and every bonus stay in code and never
  go on the wire. `SCORING §9.1` is why: the model emits categories, code emits every
  number.
  **What landed.** `config.yaml`'s optional `fit_profile` block (concepts + declared
  priority tiers, validated at startup by `score/fit_profile.py` — unique ids, an
  `anti_target` may not carry a priority, bounded descriptions, a concept-count ceiling
  that warns then fails); `score/extract.py` (per-run opaque concept refs, the
  structured-output schema, closed-vocabulary validation, and verbatim-quote verification
  of every item's evidence); `prompts/extract.txt`; `tools/extract_shadow.py`; and
  `tools/pick_frame.py`, which picks the 250-row stratified frame the rebuilt corpus will
  be labelled from.
  **Four hashes rather than one, and that is the design.** `concept_vocab_hash` covers
  exactly what the model sees (ids + descriptions), `preference_policy_hash` the half it
  never sees (kind, priority, bonuses), `profile_hash` the document a human grades
  relevance against, `resume_hash` the résumé texts. One hash over everything would mean a
  bonus tweak expires the expensive human-labelled extraction layer; splitting them is
  what makes a config-driven rubric affordable. `rubric_hash` is deliberately absent until
  the arithmetic it would cover exists.
  **Evidence fails asymmetrically, because the two sides mean different things.** A
  job-side quote that is not in the posting means the model may have invented the
  requirement, so the item is **dropped** and never costs the candidate anything; a
  résumé-side quote that is not in the résumé means the requirement is real and the claim
  is not, so the item is **kept**, marked unverified, and stays in the denominator. An
  earlier single rule let a hallucinated JD requirement lower a candidate's score.
  **Relations are per-résumé, so cross-résumé mixing is structurally impossible** rather
  than merely detectable — with one relation field a model can cite résumé A on one duty
  and B on the next and produce a composite fit no single résumé earns. There is no
  `recommended_resume`: code scores each version and takes the argmax.
  **Shadow is a correctness requirement, not caution.** The live fit response carries the
  secondary `screen` block `merge_fallback_screen` uses to refill a degree/clearance check
  `demote_for_confirmation` deliberately removed; swapping in an extraction record would
  leave that refill with nothing to read — `SCORING §9.3`'s "materializing a pass verdict
  from a blind check". Nothing in this change is imported by `pipeline.py` or `run.py`
  (asserted by a test), writes a status, or touches `score_detail`. SPEC §7 (`config.py`)
  and §13.
  **The frame is picked, not re-labelled, and the composition is the reason.**
  `golden.jsonl` is 15 keep / 54 near / 2 skip after its dead rows — a gate whose job is
  to stop false keeps holding almost no false-keep evidence, which no amount of
  re-labelling fixes. The new frame allocates **balanced, not proportional**, across the
  six live `domain x seniority` cells (proportional would spend the human budget on the
  42% `mismatch/too_junior` majority), spreads across companies and JD lengths, stores
  inline posting text so it cannot rot the way 22 rows of `golden.jsonl` did, stamps the
  four hashes on every row, and carries a deliberate 10-row thin-JD cell so
  `insufficient_context` is a field that *can* fail.
  **A quote must be at least three words**, stated in the prompt and enforced in code.
  Requiring only that it be *found* is not a check: `"a"` is in every posting and every
  résumé, and the prompt tells the model an unmatched quote is discarded — which is a
  direct incentive to emit the shortest string that survives. A too-short quote is
  recorded distinctly from a missing one, because gaming the floor and inventing a
  requirement are different failures and only one is about honesty. Verification also
  reads the title and company, not just the description: `_job_block` shows the model all
  three, so searching less would record a faithful quote of a title-stated duty as an
  invention.
  **Not verified, and named rather than glossed:** there is no accuracy gate for this
  schema. `tools/score_eval.py`'s PASS is defined over `seniority`/`domain` agreement and
  flip-rate, and this design deletes both, so the harness rewrite belongs to the cutover
  step. What is measured is two live probes on `codex`/`gpt-5.6-sol` — one by id, one
  through the frame file — 4 postings, all schema-valid, **69 of 69 job-side quotes
  verified**, 44-67s per posting.
  **Two open decisions are recorded at the top of the plan rather than settled here.**
  The frame cannot resolve the tier boundary at any budget (the whole DB holds 2
  priority-1 and 6 priority-2 rows, and the frame already takes every `match/*` row that
  exists), and the profile's résumé-side CAVEATS have no home now that the extractor
  deliberately never reads the profile — a quote check catches invention, not over-claim.

- **A `prefilter` disqualification cause in the Discarded bucket, so the swept rows can be
  bulk-removed.** `run_score`'s free phase-0 sweep re-applies the operator's own
  `title_filter`/`title_exclude` to already-queued rows, and it is the bulk producer of
  discards — 1,504 rows carry that reason as of 2026-07-31, against a bucket the operator
  reviews by hand. They were already *visible* (the bucket filter keys on `disqualified`,
  not on cause) but not *selectable*, so there was no way to clear them. Adds the value to
  `DisqualifyCause`, one `%prefilter:%` pattern, and one entry in the UI's `CAUSES`;
  `disqualifyCauseIds` is reused unchanged (SPEC §7.3).
  **It is deliberately not a hard-constraint cause.** Every other cause names a
  requirement the *candidate* fails; this one names the operator's own config refusing the
  posting, which is why the label reads "Pre-filter (title/age)" rather than naming a
  requirement.
  **The worker writes two `prefilter:` spellings and only one of them ever reaches this
  filter** — measured 2026-07-31: `"prefilter: title refused by the current filters"` is
  1,504 rows, all `discarded`; `"prefilter: refused by the current title/age filters"` is
  56 rows, all still `new`. `disqualifyCauseIds` scopes to `discarded`, so the second
  contributes nothing today; the pattern is left as a wildcard so it does once those rows
  discard.

- **A free seniority pre-ordering decides which rows deserve the paid fit call.** 96% of
  paid calls came back a "no" and 54% of those were `seniority=too_junior` — the budget
  was being spent proving that jobs that were never viable are not viable. That half is
  reachable for free: SCORING §4.2 measures seniority only against a bar the JD states
  explicitly, which is the closed-vocabulary bounded extraction §9.1 calls
  weak-model-capable. Same shape as the degree fix — the local model reports
  `stated_min_years` / `stated_rank` as literally stated, **code** compares them against
  the new `candidate.years_experience`, and the model never decides.
  **It re-orders and never filters.** A demoted row is stamped `deprioritized_at`, keeps
  `pipeline_status='new'` and its place among its peers, and sorts behind every undemoted
  row; `UPDATE job_postings SET deprioritized_at=NULL` reverses it row for row. That is
  not caution for its own sake: the layer was measured against the strong scorer's own
  verdicts rather than human labels, so it may decide which row gets the next paid call
  and may not delete a posting (SCORING §9.3).
  **Measured over 446 rows on `qwen3.5:4b` with zero quota** (`make eval-seniority`,
  new): precision **0.964**, recall 0.757, 44% demoted, 0 provider errors — and the
  number that actually decides it, **0 false demotions on rows the strong scorer called
  `domain=match` and 0 on rows that were notified**. The whole notify payoff set survives
  undemoted, so a false demotion costs a delay on a row the notify gate would have
  dropped anyway. A keep-direction veto clamps the model's number down to the smallest
  years-figure the JD literally states, which cut false demotions 20 -> 7 by catching the
  degree-conditional ladders the model mis-reads.
  Free only where it is local: wired on the `ollama` screen backend and nowhere else, and
  off entirely when no candidate is configured. Its prompt is its own file with its own
  eval gate, so the screen's degree/authorization/clearance extractions do not end up
  behind it. (SPEC §7.1/§9, SCORING §5.7, design record in
  `docs/superpowers/specs/2026-07-31-seniority-preordering-design.md`.)

### Changed

- **BREAKING (config): `SCORE_BACKEND=claude` is retired, split into `claude-code` and
  `claude-api`.** The old value meant the metered Anthropic SDK — while `score.usage`
  read the **Claude Code subscription** for that same backend name, so the quota bar
  described a budget nothing spent (the mismatch was documented in `usage.py`'s own
  docstring and never fixed). The names now mirror `SCREEN_BACKEND`'s existing
  `claude-code`/`claude-api` pair, and the metered path is the one that says "api" —
  visible at the config line, since it is the only backend that costs money per call.
  **`claude` is rejected rather than aliased**: silently mapping it to either value
  would run a different backend than a pre-2026-08-02 `.env` intended. `run.main`'s
  existing env-value check names both replacements in the error; two tests pin that it
  fails loudly and that `_scorer_meta` refuses to stamp provenance for it.
- **`title_exclude` now matches WHOLE WORDS, not substrings — and the asymmetry against
  `title_filter` is the point.** Measured over the 11,675 titles in the live DB: the
  positive keep-list *needs* substring matching as a stemmer (`quant` catches 436 titles
  where `\bquant\b` catches 40 — the 396 "Quantitative …" rows are the product; `research`
  → "Researcher" is 265 more, `engineer` → "Engineering" 747), so it is unchanged. The
  exclude list needs the opposite. 13 of the 15 keys shipped before this matched
  identically either way; `intern` was the exception and it was silently eating
  `Software Developer - Internal Compute Frameworks (Python)` — a tier-2 target — along
  with "International Sector Analyst". An over-reaching exclude is invisible by
  construction, because the posting it wrongly dropped never surfaces anywhere to be
  noticed. New `fetch.exclude_matcher` compiles the list once, with lookarounds rather
  than `\b` so a key ending in punctuation (`co-op`, `ai/ml`) still matches.
  **The cost is that keys no longer stem**, so `intern` and `internship` are both
  required, and `robot` no longer reaches "robotics". `config.yaml.example` gains
  `internship` and documents the rule (SPEC §7.2).
  **What it unlocks is the real payoff:** short tokens a substring rule could not safely
  carry. `sr` hit SRAM and SRE, `ios` hit BIOS / Biosciences / Portfolios, `ii` hit
  anything. Those are the highest-volume seniority leaks in the corpus — 428 `Sr` titles,
  452 `II`, 498 `manager` and 205 `lead` were all reaching the paid scorer, and the
  operator's `config.yaml` (private) now excludes them: 8,851 kept titles → 6,099, a 31%
  intake cut, verified by driving `prefilter_postings` over the live DB rather than
  reimplementing its rule.
- **PRINCIPLE 4 REWRITTEN: the compute tier is a backend choice, not a hardware
  assumption.** It read "Local for frequency, a hosted model for judgment... run on the
  host GPU", which quietly made a GPU a prerequisite for a tool other people are meant to
  run. It now reads "cheap tier for frequency, judgment tier for judgment", with *local*
  as one instance of the cheap tier rather than its definition. `PRINCIPLES.md` requires
  the operator's sign-off to overturn a principle and an edit in the same change
  (decision procedure item 6); this is that edit — operator's call, 2026-08-01.
  Docs only, no behavior change: the code already shipped five screen backends.
- **SPEC §3 and §4 follow, and §4 gains a clause the code does not yet satisfy.** §3 no
  longer says "local-first compute"; §4's cloud-dependency non-goal now names the whole
  provider set, and a new goal states that no provider and no hardware is required.
  That clause is **satisfied for the screen stage (five backends) and NOT for fit scoring
  (two)** — stated as a contract so the gap is visible rather than implied, with the
  remaining work and its honest cost in PROGRESS.
- **README no longer implies a GPU.** "No GPU required" is stated outright, and the
  not-containerized note no longer says the worker "needs host-side Ollama".
- **PROGRESS records the goal reframe and why quota is a PRODUCT constraint.** The
  operator's own plan is the generous end — a flat-rate weekly window of ~2000 messages —
  and the backlog still does not fit inside it, so anyone on a tighter or metered plan is
  worse off by definition. The levers already underway (fewer paid calls, fewer tokens)
  therefore generalize across all four backends and need no replanning.

### Added

- **A blind two-backend labeling pass over the reachable golden corpus, and the two
  tools that produce it.** `tools/label_run.py` scores a corpus once per row on one
  backend (K=1, resumable, blind — it reads `id` and nothing else, so no prior label can
  leak into the prompt); `tools/build_review_sheet.py` diffs two label files into
  `eval/golden_review.html` for the existing `review_server.py`, which nothing could
  regenerate before. Deliberately separate from `score_eval.py`: that is a *gate* (K=3,
  PASS/FAIL against reference labels), these are *labelers*, and conflating the two is
  how the corpora rotted the first time.
  **Run 2026-08-02 over 287 rows on both backends, 574 calls, 0 errors:** the backends
  agree on **228/287 (79%)** — 241/287 on domain, 273/287 on seniority — leaving 59
  disagreements as the review queue plus a seeded 25-row audit sample of the consensus,
  because two backends can be wrong the same way.
  **Both backends independently agree with the operator's 37 earlier answers on exactly
  24/37**, which is why those answers are fed back through blind and shown only as
  context: they were written while the profile and title filters were mid-edit, and two
  of them already contradict rules set later the same day.
  Claude-code is the more conservative of the two (215 `mismatch` vs codex's 184; it
  would notify on 19 rows against codex's 27).
  **Measured quota, not projected:** claude-code costs 0.29pp of the 5-hour session
  window per call and ~0.02pp of the weekly — so the *session* window is the binding
  constraint, not the weekly one. Codex costs 0.053%/call. The full run took the
  session window 10 -> 74% and codex 17 -> 31%.
- **A Claude Code CLI fit backend (`SCORE_BACKEND=claude-code`) — the subscription twin
  of the codex scorer, and the second arm of a backend A/B that no longer costs money.**
  `score/backends_claude_cli.py` shells out to `claude -p` the way `backends_codex.py`
  shells out to `codex exec`, sharing the prompt sections and the
  `{"results":[{"job_ref":...}]}` schema envelope (both now call the new `score/_batch.py`,
  which also holds the job_ref realignment guard that was duplicated).
  **`--json-schema` is what makes it tractable** — Claude Code enforces structured output
  the way `codex exec --output-schema` does, so there is no prompt-and-parse path and no
  partial-JSON failure mode; the validated object arrives pre-parsed on the terminal
  result event's `structured_output`. Note the CLI returns an **array** of session events,
  not a bare object.
  **The tool-stripping flag is `--tools ""`, and this was measured rather than assumed.**
  With `--allowedTools ""` the session still came up holding Bash, Read, Write, WebFetch
  and two MCP servers in `permissionMode: "auto"` — it is a permission allowlist over a
  tool set that is still loaded. That is a security boundary, not a tuning knob: a JD is
  untrusted scraped text and a scoring agent holding Bash could be asked to read
  `~/.claude/.credentials.json` and echo it into `summary`, which is persisted and pushed
  to Telegram. Same reasoning as codex's `--disable shell_tool`; only the flag differs.
  **Isolation is also the cost lever:** `--strict-mcp-config`, `--setting-sources ""`,
  `--disable-slash-commands` and a tmpdir cwd took harness overhead from **38,643 to
  9,193** cached input tokens per call on an identical prompt (the CLI's own cost
  estimate, $0.233 → $0.057). **`--bare` is deliberately never passed** — it forces
  `ANTHROPIC_API_KEY` auth and would silently move the backend onto metered billing, the
  same shape as the `CODEX_API_KEY` trap already documented in `make_codex_scorer`.
- **Amazon is fetched US-only, cutting 768 rows per pass with zero coverage loss.** The
  `custom/amazon` recipe URL gains `normalized_country_code[]=USA`, a board-side facet, so
  the non-US rows are never fetched, parsed or stored. A/B'd through the production
  `fetch_company` and the real gates: **unfiltered 2,035 fetched → 640 past title/age →
  411 past the free gate; filtered 1,267 → 411 → 411.** Identical survivor set, and 0 of
  the 768 removed rows would have survived — the filter removes exactly what the location
  gate was already discarding for free, just earlier. Every row on that board carries a
  country code (0 nulls), so this is a clean partition rather than a heuristic, and there
  is no unjudgeable bucket to drop silently.
  **The live change is a `watched_companies` row, not a file in this repo** (the watchlist
  is DB-owned), so it does not appear in the diff; `config.yaml.example` documents the
  filtered URL (its whole watchlist block is commented out, so it is a reference for a
  fresh install rather than something that ships), and the pre-change DB copy is at
  `db/applications.db.backup-20260801-1318-pre-amazon-country-filter`.
  **It does not generalise, and the negatives cost more to establish than the win.** TikTok
  and ByteDance accept city codes only (`CN_6` and `ST_*` both return 0); Workday silently
  *ignores* an unrecognised `locationCountry` facet (Micron 2,725 → 2,725, Cisco
  1,018 → 1,018, BlackRock 257 → 257, Japan and London rows intact); greenhouse ignores
  `?location`/`?country`/`?offices` alike. Amazon worked because `amazon.jobs` is a faceted
  *search* API; ATS board embeds serve the whole board by design. Full table in
  `BACKLOG.md`'s intake-cut entry.
  Pinned by `test_a_recipe_urls_own_query_string_survives_pagination`: pagination goes in
  `params` and is never spliced into the recipe URL, so a recipe carrying its own filter
  keeps it on every page.

### Fixed

- **`make eval-score` shrank instead of failing when the corpus rotted, so it ran 71 of
  93 rows and still reported PASS.** A golden row whose posting is neither in the DB nor
  carried inline was dropped with one stderr line and the gate then judged whatever
  survived — `gate rows: 71` reads exactly like a healthy 71-row gate. Same
  green-gate-that-cannot-fail shape as the clearance tautology in `eval-screen`, and the
  same consequence: the rows that vanish are whichever ones the DB happened to lose, so
  the surviving sample is not the gate anyone approved.
  Reachability is now measured **once, up front**, before any quota is spent: `main()`
  resolves every corpus row through the existing `_cols_for` helper, prints the
  unreachable ids to stderr, names the count in the report header, and forces FAIL. Done
  there rather than in the scoring loops because `--batched` and `--drift-probe` share
  the same hole and would each have needed their own tally.
  **The FAIL reaches the EXIT CODE, which is the only part `make` can see.** `render()`
  now returns `(doc, passed)` and `main()` ends in `return 0 if passed else 1`; it used
  to compute the verdict inside the report string and then `return 0` unconditionally, so
  the default path — the one `make eval-score` runs — printed FAIL and exited green.
  `--batched` already propagated, which is what made the asymmetry visible. Verified by
  running the gate against a one-row corpus naming a posting that does not exist: report
  FAIL, exit 1, zero paid calls.
  **An unreachable MARKED row is reported but does NOT gate.** Marked rows are watch-list
  rows the accuracy gate excludes by policy ("they cannot decide PASS"), and both of the
  corpus's two — 132 and 184 — are among the orphans; failing on them would have meant
  `make eval-score` could never go green no matter how many gate rows were relabelled. So
  the 22 unreachable rows are **20 gating + 2 reported-only** (measured 2026-08-03).
  **The exemption is bounded by a gate floor**, or it would be the hole it closes: PASS
  now also requires that at least `GATE_MIN_FRACTION` (0.5) of the corpus reached the
  gate. `marked: true` is a one-word edit per line, so marking the 20 orphans would
  otherwise turn the gate green without relabelling anything; and `verdicts_match({}, {})`
  is True, so a corpus whose only unreachable rows were marked made `--batched` report
  "0/0 agree → PASS" over zero rows. The empty gate used to fail only by the accident of
  `apct = 0.0`, never by rule. Verified: 1 gate row against a 51-row corpus reports
  `GATE TOO THIN` and exits 1.
  `--selftest` drives `run_batched` end-to-end with stubbed draw helpers — hermetic, no
  model call, no quota — rather than asserting on a rendered string, because the flip
  lives where `ok` becomes the exit code and a renderer assertion cannot see it (SPEC §12).
  **`--drift-probe` now refuses to run when a probe id is unreachable OR absent from the
  corpus.** All four `PROBE_IDS` are unreachable today, and an unreachable probe row
  renders as `ALL DRAWS FAILED` — maximal instability, the opposite of its meaning —
  after ~50 minutes of quota. The refusal lives in `run_drift_probe`, against the
  postings it actually built: keying it off `main()`'s unreachable lists saw only rows
  the corpus still names, so a `GOLDEN_SET` substitute or the documented "labelled or
  **dropped**" repair path silently re-armed the burn.
  **It does not repair the corpus.** 22 of the 93 rows are still unreachable — the
  hand-written labels cannot be re-derived and remapping by title was tried and rejected
  — so the authoritative gate is now RED rather than falsely green. **The inline `posting`
  payload rescues none of them:** all 70 rows carrying one are also live in the DB, so it
  is forward protection for rows labelled from 2026-08-02 on, not mitigation for these.
  `GOLDEN_SET` still points a run at a substitute corpus meanwhile.

- **`requirements.txt` certified an `anthropic` install that cannot run.** The floor was
  `>=0.40`, while `score/backends_claude.py:47/49` and `score/backends_screen.py:62` pass
  `thinking={"type": "adaptive"}` and `output_config={"format": ...}` — kwargs an 0.40
  client rejects with `TypeError`, so `--score-backend claude` would have died on its
  first call rather than on anything about the backend. Floored at **0.107.1**, the
  version in `apps/worker/.venv`, checked directly for both kwargs in `Messages.create`'s
  signature. The true minimum is probably lower; a verified floor beats a guessed one.
  Related: BACKLOG's "the claude scoring backend has never run in this deployment" already
  said to check the SDK floor before the first live run — this is that check.

- **Three code comments and seven doc lines asserted the codex quota is MESSAGE-bound. It
  is per-TOKEN credits, and the wrong claim was load-bearing.** `run.py:69`,
  `pipeline.py:811`, `backends_codex.py:49`, `SCORING.md` §4.5/§5.6/§8.5 and `SPEC.md`
  §7.1/§10 all justified the batching machinery as "the actual quota win" on the strength
  of it. Measured 2026-07-31 over 158 production calls from the codex rollout files'
  per-call token counts (the instrument `SCORING.md` §4.5 said did not exist): billing has
  been per-token since April 2026, so a batch saves the repeated ~5.5k-token
  rubric+profile+résumé prefix, not N-1 messages. Comments and docs only — no behavior
  changes, and batching stays parked at 1 on the correctness grounds that always held it
  there (cross-JD domain bleed), which never depended on the quota model.
  Two figures kept alongside the correction because they bound future arithmetic: our
  prompt is **~39%** of what a call bills (6,512 of 16,775 tok; the rest is codex CLI
  harness overhead), and `cached_input_tokens` reads **0** on codex-cli 0.146.0, so prefix
  caching is not a lever available today. `SCORING.md` §5.6's "concurrency is
  quota-neutral" survives the correction — each call bills its own tokens either way — and
  now names caching as the one mechanism that would break it.

- **The `capture_usage` failure has a NAME — HTTP 403 — and is now retried. What
  produces the 403 is still open.** #60's cause-naming earned its keep immediately: the
  first failing pass after it shipped (12:00 on 2026-07-31, 26 rows fit-scored) printed
  `returned HTTP 403 (Forbidden)`, ending a week of a bare `False`.
  **The interpretation is NOT established, and an earlier draft of this entry overclaimed
  it.** Hand-calling the endpoint afterwards gave 403 / 200 / 403 within forty seconds,
  which was read as "a blip, not a rate limit" — but Cloudflare rate-limiting rules
  commonly answer **403** rather than 429, and a limiter near its threshold produces
  exactly that alternation. The hand calls also came from a different client than the
  in-pass failure, so they may not sample the same phenomenon at all. Both hypotheses
  remain live.
  So the retry is deliberately agnostic rather than tuned to one of them: 4 attempts on a
  growing schedule (2s, 8s, 20s) that reaches past the only interval at which the endpoint
  was ever *observed* to change state. `_get_json` splits into a retrying wrapper and
  `_get_json_once` returning `(data, retryable)`; 401 and 404 are verdicts, not blips, and
  are not retried, so "not logged in" still answers immediately.
  **What this does not do is end the staleness.** At the roughly 2-in-3 per-call failure
  rate observed, four attempts still leave ~20% of passes without a snapshot, and "three
  hand calls in a row succeeded" cannot distinguish a 70% success rate from a 100% one.
  The measurement to take is the WARNING rate across passes, over days, not more hand
  calls. The remedy that would sidestep the question entirely — capturing usage at pass
  START, before the account is hot — is recorded in `docs/BACKLOG.md`.
- **The free seniority pre-ordering was throwing away evidence the model got right —
  70% of its misses were code's fault, not the 4B's.** Classifying the 61 misses by cause
  instead of counting them found three defects, all in `score/seniority.py`, and fixing
  them moved **every** gate axis at once: precision 0.964 -> **0.975**, recall 0.757 ->
  **0.793**, demote share 0.442 -> **0.457**, still **0** false demotions on a
  `domain=match` or notified row (`make eval-seniority`, 446 rows, zero quota).
  (1) *A cap is not a floor.* `stated_years` collected any number before a years token, so
  *"Less than 2 years Technical engineering experience"* read as a 2-year **minimum** and
  demoted a T-Mobile `Assoc Engineer` posting written for exactly this candidate — the
  rubric had said in prose since §4.2 that a cap is entry-level and NOT a bar. The same JD
  contributed *"At least 18 years of age"* as eighteen years of experience — which on its
  own changed nothing, since `clamp_years` minimises and `min(2, 18) = 2`; the age rule
  only becomes load-bearing once the cap rule removes the 2.
  **Two traps in this one, both handled:** a *negated* cap phrase is a minimum — "no less
  than 5 years" contains the word "less" and keeps its figure — and the rule is **not**
  purely keep-direction. `clamp_years` minimises over the stated set, so removing a low
  capped figure RAISES the clamped bar: *"internships up to 1 year considered ... 5 years
  required"* now clamps to 5 rather than 1 and demotes where it did not. That is the right
  reading of the JD and it is still a demotion the rule created, so it carries §9.3's
  demote-direction bar.
  (2) *An unevidenced years bar is dropped.* `clamp_years` passed the model's number
  through untouched when the JD stated no figure at all, so an invented bar survived —
  while the rank path had refused exactly that since the vetoes landed. This is the years
  path's missing half of `rank_stated_in`.
  (3) *The rank-cancelling veto now compares magnitude, not existence.* `clamp_years`
  returns `None` **iff** its input is `None`, so testing `years is not None` after the
  clamp was the same as testing before it: a clamped-down bar silently cancelled a rank
  the JD does state. A Microsoft *"Senior Fabric Design Verification Engineer"* stating
  5+ years was clamped to 1 by a stray *"1 year of experience with ..."* in the preferred
  qualifications and kept as if open to a new grad. **34 of the 61 misses share this
  mechanism; the shipped fix recovers the 9 of them where the model also reported a rank
  the JD states** — for the other 25 the model returned no rank, so the rank branch has
  nothing to fire on and the row is still kept.
  Behavior is SPEC §7.1, the contract and the full measurement SCORING §5.7. A 32-row
  held-out slice (every row scored since the golden corpus was frozen) behaves identically
  to the old code — 0 false demotions either way — which is a false-demotion check, not a
  confirmation of the recall gain: it carries only 3 positives.
  **A fourth candidate, a title-token rank floor, is measured and deliberately NOT
  shipped.** It is the largest in-sample win available (recall -> 0.900) and it owns the
  only held-out false demotion any candidate produced; SCORING §5.7 carries both numbers
  and the decision is the operator's. A fifth, widening `rank_stated_in`'s vocabulary, is
  rejected outright as provably redundant *and* a re-opening of the false-discard
  direction §9.3 warns about.

- **`capture_usage` failures now name their cause, and the "never broken" verdict is
  withdrawn.** The 2026-07-31 root cause — the passes had stopped fit-scoring, so the
  guarded call correctly never ran — was true of that window and not the whole story: the
  08:00 pass on 07-31 fit-scored **34** rows and still wrote no snapshot. The WARNING
  shipped 8h40m earlier (#53, 00:10 EDT the same day) is what caught it, the first time
  this failure has announced itself instead of being found by an `ls -la` days later.
  Called by hand 20 seconds later the same fetch returned 200 (35% stale on disk against
  37% live), and `~/.codex/auth.json` has not been rewritten since 07-26, so the
  concurrent-`codex exec` theory is dead a second time.
  It stayed undiagnosed because **every** route to a `False` return was a bare `None` or
  `False`, making a 403, an expired token, a DNS blip and a malformed body
  indistinguishable. All of them now say what happened: a non-200 with status and reason,
  an `HTTPError` (which `urlopen` **raises** rather than returns, so the status check
  never saw a 4xx at all), a connection or truncated-body failure with its exception
  type, "not logged in" with the resolved `CODEX_HOME`, a 200 whose body is not an
  object, a 200 with no `rate_limit`, a 200 whose window carries a null `used_percent`,
  an unknown backend, and the blanket catch that also covers the file write. That last
  one is what lets the fetch keep a NARROW catch: an unanticipated failure surfaces in
  the log rather than as silence. `http.client.HTTPException` is named in that tuple
  because `IncompleteRead` and `BadStatusLine` subclass neither `OSError` nor
  `ValueError` — a truncated body behind a CDN is textbook intermittent and previously
  escaped the fetch to die silently.
  **Three untested candidates**, in the order worth checking: a 429/403 right after a
  burst of paid calls (note the endpoint is called ONCE per pass, so the evidence is
  **n=1 against n=1** — one usage call failed after 34 fit calls where one succeeded
  after 7); a 200 with a null `used_percent` under the same load, which has no status
  code to show for it; or a truncated body. (SPEC §7.1/§9.)
- **Rows the operator's own TITLE filters would refuse were still buying paid fit
  calls.** `prefilter_postings` runs at INGEST only, and `screen_posting` re-checks
  location and intern but never title or age — so a row that entered before its filter
  existed kept its place and reached the paid scorer. `run_score`'s phase-0 sweep now
  re-applies the title filters (free, deterministic, outside `--score-limit`), merging a
  `prefilter: title refused` verdict into the gate's screen dict so the passing evidence
  a row already earned survives, and only after the location/intern gates so a row they
  killed keeps its own reason. **206 of the 5,941 rows** that survive the gates,
  measured 2026-07-31.
  **`max_age_days` is deliberately NOT re-applied, and the pre-merge review is why.** A
  title refusal is recoverable — widen the filter, `--rescreen-discarded`, the row comes
  back — while an age refusal is not, because the row only gets older. 474 of the 587
  age-refusals were *inside* the window when they were ingested; they aged out waiting in
  the queue, so discarding them is a queue-TTL policy that would terminally delete ~5,300
  rows over 30 days. That is an operator decision to take deliberately with a revert
  artifact, not something a pass does six times a day. Recorded in `docs/BACKLOG.md`
  along with a variant that WOULD be recoverable — judging age against the row's own
  `created_at` rather than `now` — queued there rather than declined; not shipped.
  Driven against a copy of the live DB: **`3646 free-gate discarded (unbudgeted)`**,
  where the same copy swept 3,440 before this change — the 3,440 deterministic kills
  plus the 206 title refusals.
  **The first measurement of this was wrong in a way worth recording:** it reported "438
  refused, only 3 on age". `_too_old` parses `now` and returns False on a ValueError
  ("unparseable -> keep"), so calling `prefilter_postings` without an explicit `now` —
  its own default — silently disables the age rule. Err-toward-keep is right in
  production and quietly wrong in a measurement. (SPEC §7.1/§9.)


- **`careers.qualcomm.com` is no longer lost on every pass.** It failed all six daily
  passes with `403 Client Error: Forbidden` deep in pagination, and the bounded-retry
  path only knew about 429 — so the search raised, the page loop unwound, and the
  salvage that exists for exactly this never ran. Probed cold on 2026-07-31, the failing
  offsets (`start=990`/`1060`/`1220`, which vary pass to pass) all return **200** from a
  fresh session, so it is not the offset and not a missing page: it is a WAF tripping on
  the pass's cumulative request volume — a throttle wearing a different status code. 403
  now takes the throttle path (bounded retry, then salvage the pages already walked). A
  403 on the FIRST page still raises: nothing to salvage, and a board that refuses from
  the start is a block, not a throttle. **The salvage now says so out loud** — it was
  silent, so a truncated board (990 of the 1,896 positions qualcomm reports) was
  indistinguishable from a complete one in the logs, which would have turned a loud
  failure every pass into a quiet one. (SPEC §7.1/§9.)
- **The scoring pass had stalled: free work was spending the paid budget.** The
  2026-07-30 recovery requeued 4,644 hydrated discards, `requeue_discarded` stamps
  `updated_at`, and the `new` queue orders on `COALESCE(updated_at,'') DESC` — so those
  rows sort ahead of fresh intake, whose `updated_at` is NULL. `--score-limit` bounded
  rows *touched*, not quota *spent*, so the daemon burned all 40 slots per pass
  re-killing location discards for free: **4 rows fit-scored at 16:00 EDT on 07-30, then
  0, then 0**, with ~16 days of that to go before it would have reached a posting
  discovered that day. Two changes, the first load-bearing: `run_score` opens with a
  **phase-0 sweep** (`_sweep_free_gates`) running `deterministic_screen` over the whole
  queue **outside `--score-limit`** — 0.26 ms/row to scan, ~0.5 ms/row including the
  committed write (~4.5s for 3,480 discards over 9,390 live rows), no model, no quota —
  and applies the budget only to what survives; and `screen_posting` runs the
  code-side gates **before** the model call, returning on a disqualification, so a doomed
  row no longer buys a ~1.5s GPU round trip (**37% of the live `new` queue dies on those
  gates**). Verdicts are unchanged — those gates were already terminal whatever the model
  said. What is given up is model detail on a row being discarded anyway, plus two
  consequences named in SPEC §7.1: a deterministically-killed row no longer carries
  `provider_error`, and a reason string no longer joins a model reason to a deterministic
  one. Driven end to end on a copy of the live DB: `3480 free-gate discarded
  (unbudgeted), then 2 row(s): ... 2 fit-scored`. `make eval-screen` reproduces its
  documented RED baseline exactly (ids 67/68/672/738, recall 31/37, 0 flips).
  `--score-limit` is **not** thereby a pure quota budget: an LLM screen-discard and a
  thin-JD row still consume a slot while spending nothing (~18% of screened rows over
  the 2026-07-29 live passes; 8.2% over the rows in DB history that would enter the
  screen phase — different denominators, both stated in SPEC §7.1).
  Closing that would make the per-pass model work unbounded, so it stands — on the live
  data the difference is ~1.3 days of catch-up rather than ~16. (SPEC §7.1/§9.)
- **`capture_usage` was never broken.** The 2026-07-30 defect — the quota snapshot
  silently not being written — root-caused on 07-31 to the documented `if _scorer_cell:`
  guard: the passes after 12:41 fit-scored nothing, so no scorer was built and the call
  correctly never ran. The fetch returns `True` from both an interactive shell and a
  replica of the daemon's environment, and `~/.codex/auth.json` has not been rewritten
  since 07-26, so the concurrent-`codex exec` suspicion is dead. No code change; the
  entry is closed in `docs/PROGRESS.md`.

### Added

- **The Telegram alert carries the fit summary.** The routing turns on the verdicts, so
  the scorecard's one-line `assessment.summary` is the part of the card with decision
  value — it now rides the message as a `Fit:` line, above the URL so Telegram still
  previews the link. It reads the **already-persisted, already-sanitised** summary out of
  `score_detail`; `notify.py` calls no model and gains no dependency. Whitespace is
  collapsed so a multi-line summary stays one line, and the text is truncated at 300
  chars: model prose is the one field in that message with no length contract, and
  `sendMessage` raises past 4096 — which would burn a notify retry on a real match.
  Absent, malformed or empty `score_detail` omits the line, same as the `Resume:` line
  it sits next to. (SPEC §7.1/§9.)

### Changed

- **`docs/PROGRESS.md` split into three files.** It had grown to ~28k tokens and every
  session reloads it, while most of it was reference material rather than state. What
  stays is the live delta a session needs now — in flight, the pick order, the quota gap,
  open defects. The catalogue moved to **`docs/BACKLOG.md`** (unverified/deferred +
  enhancements) and the evaluated-and-rejected records to **`docs/REJECTED.md`**, both
  loaded on demand. Text is moved verbatim; the conventions (block tag, effort, severity
  ordering) are unchanged and still stated once, in PROGRESS. `CLAUDE.md`, `AGENTS.md`,
  `README.md` and the `session-boot` skill point at the new files, and PROGRESS's "How to
  update" now routes a new gap: defects stay, everything else goes to BACKLOG.
- **Both eval harnesses now resolve their model the way production does.**
  `tools/score_eval.py` pinned `MODEL` to `run.DEFAULT_CODEX_SCORE_MODEL` and ignored
  `CODEX_SCORE_MODEL` / `ANTHROPIC_SCORE_MODEL` — the vars `run.py` itself reads — so a
  model A/B silently re-measured the production model under the challenger's name; it
  reads them now. `tools/screen_eval.py` ignored `OLLAMA_NUM_CTX`, which `run.main`
  threads into **both** the screener and `screen_posting` (whose JD truncation cap is
  `num_ctx*2`), so with that var set the eval ran a different context window than
  production; it now passes the same value to both. Latent, not active — the var is
  commented out in `apps/worker/.env`, so both sides ran 8192. Its report header also
  printed `"{backend} default"` instead of the model actually used, which is precisely
  what a reader diffs across A/B runs; it now names the real `DEFAULT_*_SCREEN_MODEL`.
  (SPEC §12.)
- **`docs/SCORING.md` records the `notified` status.** §2.4 listed `new` | `scored` |
  `discarded` | `failed`, omitting the status a *delivered* alert leaves behind — so a
  rebuild from that spec would write consumer queries that silently lose every row the
  system already alerted on. §6 now also states why the notify gate reads
  `pipeline_status = 'scored'` and not `IN ('scored','notified')`: that clause is the only
  thing that stops the gate re-alerting every match on every pass.

### Fixed

- **A failed quota capture said nothing, and the quota is the binding constraint.**
  `capture_usage` is best-effort by contract and swallows every exception, `run_once`
  ignored its return value, and the snapshot carried no timestamp — so a pass that failed
  to refresh `db/scorer_usage.json` was indistinguishable from one that refreshed it,
  short of checking the file's mtime. That is how a `--score-limit` decision came out ~17
  points optimistic against an 8-hour-stale reading. `run_once` now prints `[quota]
  WARNING: no <backend> usage snapshot written` on a `False` return, and the write stamps
  an offset-aware `as_of` into the snapshot itself, so a stale reading is legible to
  anything that opens the file. The web route keeps deriving `as_of` from the mtime (same
  instant, and pre-stamp snapshots must still render). **The root cause is still open** —
  the fetch fails inside a pass but succeeds standalone against the same path — but it now
  announces itself instead of waiting to be noticed. (SPEC §7.1/§9.)

- **The pass lock was keyed on the temp dir, so a daemon and a hand run could both score
  the same rows and pay twice.** `run.pass_lock` resolved `tempfile.gettempdir()`, which
  two processes on one host do not agree on: a systemd unit with `PrivateTmp=yes`, a cron
  job with a sanitized env, and an interactive shell that exports `TMPDIR` each get a
  different file, so each acquires its own lock and the paid fit scorer is charged twice
  for one set of postings — the exact failure the lock exists to prevent. It is now keyed
  on the `resolve()`d `--db` (`<db>.pass.lock`, beside the DB), which is the resource
  being protected: that database plus the one scorer account. `resolve()` is
  load-bearing — `apps/web/prisma/applications.db` is a symlink to `db/applications.db`,
  and a relative `--db`, an absolute one and the symlink must not be three locks. This
  also drops the false serialization in the other direction: two checkouts pointed at two
  DBs no longer block each other. `deploy/ats-worker.service.example` loses its
  `Environment=TMPDIR=/tmp` pin and its "do not set `PrivateTmp=yes`" warning, both of
  which only existed to work around the old keying. Found in passing and fixed with it:
  tests reaching `main()` without a `--db` resolved the operator's real database and left
  a lock file in the live `db/` directory, so the autouse fixture now redirects `DB_PATH`
  as well as the no-db fallback path.
- **The blind-response check from #44 discarded a good verdict, and broke
  `make eval-screen`.** The local qwen3.5:4b drops the `screen` wrapper on roughly **1 call
  in 100** and returns the requirement keys at the top level — a complete, correct verdict
  in a flat shape. `#44` read "no `screen` object" as no answer, so that response became a
  `provider_error`: in production the row was deferred a pass, and in the eval it aborted
  the whole run on the first occurrence (the gate stops on a provider error by design,
  since a run against a dead backend proves nothing). Caught by re-running the gate, which
  is the only thing that could have caught it — no unit test knew the shape existed.
  `verdict_block` now accepts both shapes and supplies **both** the blind check and
  `_screen_verdict`'s reader, so the two cannot drift apart about what "usable" means. A
  response is blind only when it is not a dict, or carries neither a `screen` object nor any
  requirement key; `{"nonsense": 1}`, `{"screen": "pass"}` and `{"screen": null}` all still
  are. The flat and nested shapes are pinned byte-identical.
- **`/api/health` reported healthy against a database SQLite had silently re-created
  empty.** PR #47 changed the probe from `SELECT 1` to a `sqlite_master` read on the
  reasoning that a constant expression is answered without a page read. **A drill measured
  that reasoning to be wrong** (2026-07-29, throwaway copy, four failure modes x three
  candidate probes — matrix in SPEC §6):

  | failure mode | `SELECT 1` | `sqlite_master` | `job_postings` |
  |---|---|---|---|
  | rename dir AFTER connect | 200 | 200 | 200 |
  | delete file AFTER connect | 200 | 200 | 200 |
  | rename dir BEFORE connect | 503 | 503 | 503 |
  | **delete file BEFORE connect** | **200** | **200** | **503** |

  `SELECT 1` and `sqlite_master` are behaviorally **identical** in every mode, so #47 was
  inert. The mode that discriminates is the last one: with the file absent SQLite silently
  **creates an empty database**, so both weaker probes report healthy forever against a
  tracker holding no data — precisely the silent failure the route exists to prevent.
  Naming a real application table yields `no such table: job_postings` → 503 → `autoheal`
  restarts the container. The probe is now `SELECT 1 FROM job_postings LIMIT 1`.
  **The AFTER-connect column is not fixable by a probe and is accepted:** once the
  connection is open, reads go through the existing fd, so nothing on the filesystem can
  invalidate them (the same reason the earlier `chmod 000` drill left the live probe at 200
  for five minutes). A restart re-opens.

- **A live screen backend that answered BLINDLY looked healthy and quietly discarded real
  jobs.** A backend returning valid JSON with no usable verdict — a non-dict, or a dict
  with no `screen` object — was not flagged `provider_error`. Degree and clearance both
  suppress themselves on absent data, so `NO_SPONSOR_PHRASES` became the **only** surviving
  check: a blunt substring scan of the whole description, disqualifying on a JD the model
  never condemned. Worse, `run_score` recorded a circuit-breaker **success** for each one,
  so the degraded mode could never trip the breaker and would walk the entire backlog.
  Realistic trigger is a wrong `--model` tag or a non-instruct model — `_post` only checks
  that a dict came back, and none of the hosted backends validate shape either.
  `screen_posting` now raises into the path that already handles a dead provider
  correctly, so the fix needed **no new policy and costs no quota**: the floor is already
  suppressed on `provider_error`, `run_score` already leaves such a row `new` instead of
  fit-scoring it, and the breaker already aborts the phase after 5 with zero successes.
  **Scoped narrowly on purpose.** `sponsorship_labels: null`, `[]`, a missing key and an
  empty `screen` dict are *answers* and still reach the floor, so a JD that says *"we do
  not sponsor work visas"* is still caught with no model data — the deliberate residual.
  All four tests pinning the floor hand back a well-formed `screen` dict, so a broader
  check would have contradicted them. SPEC §7.1 + §9 traceability.
- **`screen_eval --selftest` now catches a corpus row whose excerpt cannot support its own
  label.** The existing invariants checked that a label is *assertable*, never that the
  text handed to the model could support it. Four IMC rows (456/529/534/538) were golden
  `refuses` with excerpts cut at the 1600-char cap **before** the refusal sentence, so they
  carried no sponsorship vocabulary at all — guaranteed misses independent of any model or
  prompt, which means every recall figure `make eval-screen` printed was computed partly
  over rows whose stated premise was false. `unsupportable_bars` asserts that a row labeled
  as a **bar** carries that requirement's vocabulary in its excerpt+title; it found exactly
  those four and nothing else across the other 79 rows. Only the bar direction is asserted —
  for clearance and sponsorship, absence of the vocabulary *is* the evidence of no bar.
  The sponsorship set is deliberately wider than the production retrieval vocabulary
  (`sponsor` alone), because a bar phrased without that word is a pinned, accepted recall
  loss rather than a corpus defect. Clearance reuses `screen.CLEARANCE_TOKENS`, the regex
  that decides whether the production check may fire at all.

  The four excerpts were rebuilt locally around the refusal sentence, so the labels are now
  supportable. That repair is **data, not a commit** — `apps/worker/eval/` is gitignored.
  **The re-run confirms it paid off:** 3 of the 4 (456/534/538) now come back as hits on all
  3 draws, where before no model or prompt could reach them; 529 still misses. Recall
  **31/37 (84%)** against a comparable pre-repair 28/37 (76%). The false-disqualification
  gate was unaffected, as predicted — golden `refuses` rows are excluded from `false_disq`
  by construction.
- **The feed's detail-fetch failure reason now names WHICH failure it was.**
  `_detail_fetch` filed a raise/`None` and a posting that came back but failed
  `_valid_posting` under the same `detail_fetch_failed` string, so neither the
  `feed_unresolved` row nor the `[feed] <source>: detail-fetch collapse — 0/N resolved
  (scraper may be broken)` warning could say which had happened. The two diagnoses are
  opposite: a raise or `None` is usually a **dead req** (the feed surfaces an
  `externalPath` the board no longer serves — normal and harmless), while a body that came
  back and does not parse is a **broken scraper**. That matters because the warning is not
  incidental — workday's `existing_external_ids` prune never matches (the feed carries
  `externalPath`, the DB stores the GUID), so those ids are re-fetched and the line
  re-printed every pass, six times a day, which is exactly the signal that gets tuned out.
  `_detail_fetch` now returns `(external_id, reason)` pairs; an invalid posting is filed as
  `empty_description`, the **same** string the watchlist path already uses for the same
  condition, so one query over `feed_unresolved` covers both paths. The collapse warning
  names the split. Rows recorded before this carry the old conflated string.
- **`/api/health` could report 200 with the database file gone.** The probe ran
  `SELECT 1`, a constant expression SQLite answers from the query planner without touching
  a page — so it proved the Prisma client existed, not that the DB was reachable, which is
  the entire point of the route. It now reads `SELECT name FROM sqlite_master LIMIT 1`, forcing
  a real page read and, under WAL, the `-wal`/`-shm` sidecars. A row rather than a count
  because the SQLite connector returns counts as `BigInt`, which throws on
  `JSON.stringify` — nothing serializes this result today, and this way nothing can start
  to. Verified through Prisma against a throwaway copy of the live DB, not only against
  the mock. That is the failure the
  `autoheal` sidecar exists to repair: the recovery leg is proven (drill, 2026-07-22), and
  detection was the unproven half. The regression is invisible to the two existing tests,
  which mock `$queryRaw` and never inspect the SQL, so a third test pins that the probe
  reads a table rather than a constant. Detection against a real stale mount is still
  unobserved — the drill that would prove it (rename the directory holding a throwaway DB
  copy, so a fresh `open()` fails while the existing fd survives) is recorded in PROGRESS.

### Changed

- **The shipped `--score-limit` is `40`, down from `60`, because the weekly scorer quota
  cannot pay for `60`.** Measured over the window's first 7 live passes: **23% by 04:50 on
  2026-07-30** (~3.3%/pass), so `60` projected to **~138%/week** and the quota would have
  died around day 6 of 7. `40` projects to ~92% — under budget, but the remaining ~8% is
  about one hand run, not comfortable headroom. Intake over the same
  period was ~205 rows/pass (median ~85), so the cap binds and every pass saturates it:
  `40` parks ~20 more rows/pass than `60` did, and the backlog grows either way. The
  choice is *keeping up* with fresh intake rather than *catching up* on the backlog; the
  budget funds only one. Cadence is not a lever: fewer passes each ingest proportionally
  more, so paid calls per week do not move. **Quote `db/scorer_usage.json` only with its
  mtime** — it carries no `as_of` field, and a stale reading of it produced a first round
  of this arithmetic that was ~17 points optimistic.
- **A degree/clearance-only screen fail is now confirmed by the strong model instead of
  deleting the posting.** The selection rule is **measured false-disqualification rate**,
  not "a model produced the verdict" — `authorization` is also a 4B labelling retrieved
  prose. Degree measured **24%** (9 of 38 live discards) and clearance **83%** (20 of 24);
  authorization measured **0** false disqualifications on the gate and already carries the
  precision machinery the other two lack (retrieve-then-classify, the offers/preference
  vetoes, quote verification), so it is left alone — a second look is the wrong trade on
  the one check where a false positive is worst. Both rates are **pre-fix**: they are why
  the routing was decided, not a claim about what the shipped code does now. The clearance
  evidence floor (#24) already catches all 20 for free and the `degree_levels`/`min(rank)`
  rewrite cut degree's residual to 2-3 rows per eval run — a 4B ceiling four prompt
  attempts failed to close, which is what the routing insures against. Volume makes it
  cheap: degree/clearance-**only** discards were 30 of 3,262, so each buys one paid call.

  `score.demote_for_confirmation` **clears** the failing verdicts rather than flipping
  them to pass. That is what makes this a re-check and not an override:
  `merge_fallback_screen` fills only the checks the screen left absent, so clearing them
  is exactly how the fit scorer's own Stage 4 extraction gets to answer, with the same
  CODE applying the candidate's constraint. Flipping to `pass` would have materialized a
  verdict nothing produced — the 2026-07-23 blind-check-as-pass defect in a new place. The
  disqualification reason a confirmed bar lands with is therefore the strong model's, not
  the 4B string it replaced.

  Scoped deliberately narrow. A row failing **any** other check — `authorization`, the
  location gazetteer, the intern/co-op title regex — stays terminal and free. A
  disqualification carrying **no per-check entries**, or an entry that is not a
  well-formed verdict, is likewise not routed: an unreadable shape is not evidence the
  verdict is wrong, and routing it would mean paying for every discard whose shape cannot
  be classified.

  **This also fixed a latent defect in `merge_fallback_screen` that the routing newly
  exposed.** That function only runs when the screen left a GAP, and until now nothing
  ever cleared one — so nobody had noticed that `_screen_verdict` re-rules every check the
  *candidate* configured, not just the gap keys. With no entry and no snippets,
  `authorization` falls through to the blunt `NO_SPONSOR_PHRASES` substring floor — the
  exact path that produced both long-standing IMC false positives — and the resulting
  `disqualified`/reason were merged unfiltered. A demoted row could therefore be discarded
  on `authorization` while its own `score_detail` recorded `authorization: {"pass": true}`,
  throwing away the paid call that had just kept it. The verdict is now rebuilt from the
  filled gap checks only.

  Built as an **in-pass routing decision plus a `needs_confirmation` marker in
  `score_detail`**, not a new `pipeline_status`. PROGRESS proposed a state; screen and fit
  run in the same pass, so no row would ever be stored in it, and a real status would mean
  new `constants.ts` values and UI buckets for something never observed. The marker
  survives whichever way the confirmation goes, so the routed population stays selectable.
  The pass summary reports `… sent for confirmation`, which **overlaps** the other counts
  rather than adding to them (a demoted row lands in `fit-scored`, or in `failed`/
  `unreached` when the fit phase errors or breaks) and is excluded from the `done`
  arithmetic for that reason.

  Known residual: a degree/clearance-only fail on a JD below the low-context threshold is
  kept **without** confirmation, since the thin-JD path spends no fit call. That row is
  deliberately not counted as sent for confirmation, though it keeps the marker — which
  names a confirmation it still needs. A thin JD cannot support a degree-bar reading
  either way, and those rows are held back from notify and shown for human review.
  (SPEC §7.1, §9.)

### Added

- **`--score-max-id N` — the selector the discard recovery needed.** `--score-limit`
  bounds the *spend*; it cannot bound the *selection*. Since PR #29 the `new` queue is
  read `COALESCE(updated_at,'') DESC, id DESC`, so a cap can only ever name rows from the
  newest end — and a `--rescreen-discarded` recovery target sits at the oldest.
  `requeue_discarded` stamps one `updated_at` across all 3,232 discards at once, so they
  tie and break by `id DESC` while the ~46 wrongly-discarded rows are among the *lowest*
  ids in that tied set: `--score-limit 736` would have scored the 736 newest requeued
  discards and reached **zero** targets, and reaching the oldest needed the whole 3,232 —
  the cost the bound existed to avoid. `--score-max-id 1417` names them directly (the
  degree/clearance/authorization discards occupy ids 7-1417; the pre-existing paid backlog
  starts at 1419, so the bound structurally cannot reach it).

  Applied **before** `--score-limit`, so the two compose as "these rows, and at most this
  many of them"; the reverse order would hand the cap to the newest rows and then filter
  every one of them away. Like `--rescreen-discarded`, it **requires `--once`**: `once()`
  closes over the parsed args, so a bound left on the daemon would hold for every future
  firing — the first pass drains what is under it and every pass after screens nothing
  while higher-id intake piles up behind the bound, a daemon that logs healthy passes and
  scores nothing. A **negative** value is a parser error rather than "no bound": `run_score`
  tests `max_id > 0`, so a sign typo would otherwise clear the guard and then silently
  disable the filter on a pass that had just requeued 3,232 rows. Rejected alternative:
  inverting the queue for this one operator flag, which adds a second ordering to reason
  about for the same result. (SPEC §7.1, §9.)

### Fixed

- **Both privacy guards matched `.env` exactly, so every `.env.<suffix>` variant was
  unguarded.** `.gitignore` carried a literal `.env` and `tools/check_privacy.mjs` a
  `/(^|\/)\.env(\.local)?$/` rule, so a file like `.env.bak`, `.env.old` or
  `.env.production` was **both unignored and invisible to `make check-privacy`** — it
  showed as `??` in `git status` and one `git add -A` would have committed it to a public
  repo. Found via a real `.env.bak-tsserve` in the repo root (a pre-Tailscale-serve backup
  holding only `WEB_BIND`, so nothing leaked; the pattern was the defect, not that file).
  `.gitignore` now matches `.env*` with a `!.env.example` re-include — no leading slash,
  so it covers the root compose env and `apps/worker/.env` alike — and the RULES entry
  reads `/(^|\/)\.env($|\.)/`, which is "`.env` followed by end-or-a-dot" and so still
  passes `.environment`-style names and `setEnv.ts`. `--self-test` pins both directions
  (`.env.bak-tsserve` and `apps/worker/.env.production` denied,
  `apps/web/src/environment.ts` and `apps/worker/.env.example` allowed), so the boundary
  cannot silently widen back. (SPEC §11.)

- **The location gate leaked foreign on-site roles nine different ways; it is now
  evidence-tiered and gated in CI.** A survey of every distinct `location` string in the
  live DB (9,633 rows / 1,611 strings) found **317 rows kept that were clearly non-US** —
  3.3% of rows, 5.5% of everything the gate kept — against a **clean discard side (0 false
  discards)**. The failure was entirely one-directional over-keeping, in nine classes:
  informal country names pycountry cannot resolve (`UK`, `England`, `Scotland`, `LDN`,
  `UAE` — 116 rows; the alias table existed but was consulted only for the *allowed* list,
  never for a token, which also meant `locations: ["UK","USA"]` silently discarded every UK
  role); the remote hint firing **before** any country resolved, so `Remote - India` kept
  (85 rows); `Ontario` resolving to Ontario, **California**, which rescued
  `Toronto, Ontario, CAN` despite two of three tokens saying Canada (53 rows); vague region
  tokens (82 rows); nothing resolving at all (62 rows); ASCII-vs-diacritic city misses —
  the gazetteer stores `Montréal`/`São Paulo`/`Zürich` while boards write ASCII, and 6,449
  of its 30,699 city keys carry non-ASCII (32 rows); unknown foreign subdivisions
  (`Haryana`, `Telangana`, `NSW` — 25 rows); multi-country strings (13 rows); and strings
  with no separator at all (`Remote Canada`, `India-Pune`), which never tokenized.
  Plus a wrong-*reason* bug: `APAC` is a town in Uganda, so `APAC - India - Pune` discarded
  as "on-site in **Uganda**" — right verdict, wrong country in the audit trail.

  The gate now classifies every token into an evidence tier and reads the verdict off the
  strongest evidence present (SPEC §7.1). Three orderings are load-bearing: the remote hint
  runs **after** a named country decides; the literal `remote` allow-entry is excluded from
  the direct allowed-list match (it is a work arrangement, not a place — the other half of
  that bug); and **any** allowed evidence keeps, never `all`, which is what preserves the
  zero-false-discard invariant for `New York City, London, Singapore`. Region acronyms are
  a stoplist rather than a population floor, because none exists: `Apac` UG is 67,700
  against `Zug` CH at 30,542. Regions that *contain* the US (`Americas`, `AMER`) count as
  weak US evidence rather than noise.

  Three further passes run before a token is given up on, added once measurement showed
  that **197 of the 296 unresolved rows were gazetteer gaps rather than judgement** — a
  model tier would have been paying per posting for a lookup table. geonamescache's
  `alternatenames` (141k keys the primary index discarded) resolve `NYC`, `Bangalore`,
  `Gurgaon`, `Frankfurt`, with a million-person floor on 3-4 character aliases so facility
  codes don't collide (`MOD` had made an Indian row read as US-eligible). A token that
  resolved to nothing is retried split on `- . /`, catching the site-code formats
  (`FR-Paris`, `PL-Warsaw-Lixa C`); splitting on those up front would shred
  `Winston-Salem`, so it only runs on a failure, and a 2-letter prefix that is both a US
  state code and a country code reads as the country only when another part corroborates
  it (`DE-Germany` discards; `USA.VA.Reston` stays Virginia). Trailing facility nouns are
  stripped last (`San Francisco HQ`).

  **Measured, not asserted:** 416 rows moved keep -> discard, **0 moved the other way, and
  0 US-eligible strings were discarded.** The residual leak is pinned at 6 strings / 14
  rows rather than driven to zero — every one is a foreign country named alongside an
  ambiguous token that also reads as a US city, and tightening that is exactly what would
  start deleting real jobs. Unresolved rows are down to **1.0%**. Exempting *unambiguous*
  city names from the corroboration rule was measured (+26 rows) and **rejected**: it
  discarded a US university building as Tanzania (via "Coast") and an Israeli site as
  Italy.

  The invariant is gated **in CI** by `tests/fixtures/location_corpus.jsonl` — committed,
  unlike the two `eval/` golden sets, because a board location string is a place name
  rather than JD text, and because a gate only the operator can run is not a gate. Its
  labels come from an **independent oracle** (a deliberately dumb substring scan sharing no
  code with the resolver), since a corpus labeled by the code under test only proves the
  code agrees with itself. `pycountry` and `geonamescache` are pinned to `==` in the same
  commit: the corpus asserts exact counts, so the gazetteer data is part of the contract.

### Changed

- **Quota telemetry is a provider endpoint now, not a scraped session rollout — and the
  bar follows `SCORE_BACKEND`.** The codex figures used to live only in the session
  rollout (`codex exec --json` never carries `rate_limits`), so capturing them forced
  `--ephemeral` off on every scoring call, left the full résumé+profile+JD prompt on
  disk until a guarded reap, and identified "our" rollout by mtime.
  `GET https://chatgpt.com/backend-api/codex/usage` returns the same accounting
  directly, so scoring calls are unconditionally `--ephemeral` again and write nothing.
  Claude Code has an equivalent — `GET https://api.anthropic.com/api/oauth/usage` with
  `anthropic-beta: oauth-2025-04-20` — so `run_once` makes one free GET per pass against
  whichever backend actually scored, and the snapshot records which one. The bar
  (`CodexUsageBar` -> `ScorerUsageBar`, `/api/codex-usage` -> `/api/scorer-usage`,
  `codex_usage.json` -> `scorer_usage.json`, `CODEX_USAGE_FILE` -> `SCORER_USAGE_FILE`)
  relabels itself from that field instead of reading "No codex usage recorded yet"
  forever on `SCORE_BACKEND=claude`. This closes the "codex usage bar is backend-locked"
  gap. Two things worth knowing: chatgpt.com is behind Cloudflare, which 403s urllib's
  default `Python-urllib/3.x` (an honest client `User-Agent` is sent — a browser-looking
  one is also refused); and `/api/oauth/usage` reports the Claude Code **subscription**
  budget, which is NOT what `make_claude_scorer` bills (`ANTHROPIC_API_KEY`, metered, no
  percent-of-quota endpoint) — the bar states that outright rather than implying one
  number covers both.
- **The Discovered-Jobs keep half now requires `seniority=match`, and Below bar means
  near miss.** Below bar was the catch-all — every live row outside `matchedIds()`, so a
  `too_junior` posting the scorer had already judged unwinnable sat in the same tab as a
  genuine near miss (`prompts/score.txt` treats seniority as *disqualifying, not
  partial*, so those rows were never actionable). The split is now: `seniority=match AND
  domain=match` → **Matched**, `seniority=match AND domain=adjacent` → **Below bar**
  (`belowBarIds()`, the same raw-query shape as `matchedIds()`), and **everything else
  scored** → **Discarded**, which now holds two populations — hard-constraint screen
  failures *and* fit-verdict rejects. Only the first carries a keyed
  `disqualification_reason`, so the discarded why-cell falls back to the shared
  `VerdictShortfall` line (the pills Below bar already used) instead of printing the
  literal "disqualified" for a row that was never disqualified. The notify gate is
  untouched — it was already `match/match`.
  **Live-DB consequence, recorded here because it is not reproducible from the code:**
  the 509 `scored`/`notified` rows scored before 2026-07-29 were deleted when this
  landed — the scoring prompt had since been tuned, so those verdicts were not
  comparable to current output, and under the new rules most would have re-bucketed
  anyway. Backup at `db/applications.db.backup-20260729-pre-scorereset`. The 148 rows
  from that day's live passes were kept; the 3,857 `discarded` rows were not touched
  (screen output, not fit output). Rows still live on their boards re-enter as `new`.

### Fixed

- **`max_age_days` now also judges the date a feed row actually stores.** `run_feed`
  gated on Simplify's `date_posted` before the resolve and never re-checked the
  `posted_at` the board itself returned, so an evergreen requisition the feed re-lists as
  fresh was ingested and stored with its true first-published date — a `greenhouse` row
  dated 2025-06-16 landed on 2026-07-29 under `max_age_days: 30`, and 127 of that pass's
  2,568 rows were older than the window, all of them feed-path. `run_feed` re-runs
  `prefilter_postings` over the fetched postings before the upsert, which is what
  `run_fetch` has always done with its stub gate. Age only on the second pass: the title
  filters already passed on the feed's title, and the detail-fetch-collapse warning must
  keep reading the unfiltered result (an all-stale board is not a broken scraper). The
  pre-resolve gate is unchanged — it is where the fetch cost is saved. Closes half of the
  "feed's age gate judges a PROXY date" item in `PROGRESS.md`; the `date_updated` half
  stays open.
- **The location gate leaked foreign on-site roles whose city the gazetteer misses.**
  `resolve_location`'s corroboration rule (added so `London, ON` wouldn't be discarded as
  United Kingdom on its city token alone) demanded two agreeing tokens before any
  discard. But geonamescache indexes *Bengaluru*, not Bangalore, and carries no Penang at
  all — so `Bangalore, India` and `Penang, Malaysia - Grande` resolved on their **country**
  token alone, failed corroboration, and were kept as US-eligible. Eight such rows reached
  the live queue on 2026-07-29 (Cisco Bangalore, Micron Penang, Intel India/Malaysia,
  Target Bangalore), each costing a paid fit call for a job in a country the candidate
  cannot work in. A token that *names* a country is now self-corroborating; the city-only
  case is unchanged, so `London, ON` still keeps and `Hyderabad, TS` still costs one
  wasted fit call rather than a lost live match.

- **The Low-context why-cell reported a 4,560-char JD as "Thin JD".** The bucket has two
  entry rules (`lowContextIds`) — a body under `LOW_CONTEXT_MAX_DESCRIPTION_LENGTH`, or
  the fit scorer's own `insufficient_context` flag on a full-length but boilerplate JD —
  and the cell hardcoded the first. It now names which rule caught the row.

- **The Fit-assessment verdict rows didn't line up.** `JobDetailModal` laid Seniority and
  Domain out as independent flex rows, so a wide pill (`too_junior`) pushed its note out
  of line with the row below. A 3-column grid sizes the label and pill columns to the
  widest cell instead.

- **An unwritable pass lock wedged the daemon silently.** `pass_lock` opened the file
  `O_RDWR`, so one accidental `sudo python -m ats_worker.run` left a root-owned lock —
  never unlinked, by design — and every later pass got `EACCES`. That used to kill the
  daemon loudly at startup via the eager first pass; once that pass was dropped for
  wall-clock scheduling, the `RuntimeError` moved *inside* the APScheduler job, where the
  executor catches and logs it. The unit stayed `active (running)`, reported a healthy
  schedule, and never completed a pass — the worse failure, not the better one. It now
  falls back to `O_RDONLY`, since `flock` needs no write access: the guard stays
  exclusive and only the pid record is lost, which the holding pass says out loud rather
  than degrading quietly. A lock that cannot be opened in *either* mode — a 0600 file
  owned by someone else — still fails loud; so do the non-permission failures (missing
  TMPDIR, a symlink refused by `O_NOFOLLOW`, a read-only filesystem).
  **The pid a contender reports is now liveness-checked.** Since the file is never
  unlinked its pid outlives the process that wrote it, and a read-only holder cannot
  overwrite it at all — so the naive read named a *corpse* as the running pass and sent
  the operator hunting a process that does not exist. That is the same "is this recorded
  pid the same process" guessing game the flock exists to avoid. `_recorded_holder`
  reports the pid only when a process by that number is alive, and "unknown" otherwise.
- **`--score-limit` scored the oldest rows, so on a schedule it would never reach a job
  discovered today.** Every `new` row has `score` NULL — nothing has scored it yet, that
  being the point — so `get_by_status`'s `ORDER BY score DESC, id ASC` degenerated to
  plain oldest-id-first for that queue. A bounded pass therefore always worked the back
  of the backlog: against the 3,959 rows pending when the 4-hour cadence went in, a
  posting found today sat behind roughly two weeks of older ones, which defeats running
  on a schedule at all. `run_score` now reads the queue `newest_first=True` (the only
  caller that does; the `scored`/`discarded` queues keep the score-first ordering the UI
  and the operator expect). A backlog now drains from its tail only when a pass has
  headroom under the cap, which keeps clearing it an explicit operator action instead of
  something the schedule does silently and expensively. Two existing tests carried an
  implicit oldest-first assumption and now seed or select in the order they meant.
  (SPEC §7.1 scoring.)
  **It is `updated_at DESC, id DESC`, not plain `id DESC`, and the difference is a
  retry that would otherwise never run.** `run_retry` requeues a `failed` row to `new`
  keeping its ORIGINAL id, and both SPEC §7.1/§9 and its own contract promise the row is
  rescored *that same pass*; under newest-id-first an old failed row sorts behind the
  entire backlog and a capped pass never reaches it, so the retry budget would burn down
  without a single retry being attempted. Ordering by recency-of-touch satisfies both:
  `upsert_postings` leaves `updated_at` NULL, so fresh intake ties with the backlog and
  the id tiebreak orders it, while a requeued row carries a timestamp and sorts ahead.
  Caught by the §7 pre-merge review, not by the suite — the plain-`id DESC` version was
  fully green.
  **`--rescreen-discarded` does not compose with `--score-limit`**, which the flag's own
  comment previously claimed it did. Requeued discards do sort to the front, but
  `requeue_discarded` is unfiltered, so the cap lands on an arbitrary prefix of every
  requeued row and cannot be aimed at the ones a given rescreen was for. Documented in
  SPEC §9; PROGRESS queue item 2 carries the concrete case.
- **A capped scoring pass reported `0 left 'new'` while thousands of rows waited.** The
  count was `len(rows) - done` over the `--score-limit` *slice*, so it could only ever
  describe the slice. Harmless when every pass was uncapped and hand-run; on a daemon
  shipping `--score-limit` by default it prints six times a day, and a queue that is not
  draining is precisely what that line must not hide. The summary now separates
  `N unreached` (rows in this pass's slice a breaker or abort did not reach — the old
  meaning) from `N left 'new'` (the whole queue, counted from the DB).
- **The discovery feed ignored every one of the operator's coarse filters.** `run_fetch`
  has always applied `title_filter`, `title_exclude` and `max_age_days` via
  `fetch.prefilter_postings`; `run_feed` never called it, so none of the three touched a
  feed-discovered posting. Dormant while the feed was off, live the moment Simplify was
  enabled. Measured against the real feed the day before the fix: 17,659 listings ->
  2,013 past the feed's own `active`/category/sponsorship gate -> **1,193 of those (59%)
  refused by at least one operator filter** (1,049 stale, 302 title), leaving 820. Each
  refused listing was buying a URL resolve, a board detail fetch and a screen call.
  **Be exact about the recurrence:** for a listing that ingests those are *one-time*
  costs — `existing_external_ids` prunes it on the next pass and `run_score` only reads
  `new` — so the ~1,193-listing saving is large but paid once, and what recurs every
  pass is the resolve for whatever never lands.
  **The stale half is the surprise** — the feed marks listings `active: true`
  for months (sampled one posted 2025-12-01), so `max_age_days` does more work here than
  the title rules do. Anyone re-deriving these counts should re-measure: they are one
  snapshot of a feed that changes daily. The feed now runs the **same** `prefilter_postings` call, before the
  resolve — the only point that saves all three — as one shared ingest rule so the two
  paths cannot drift apart again. A listing the config refuses is dropped, not recorded
  in `feed_unresolved`: nothing about it is unresolved.
  **Two silent failure modes in the translation, which is why it is pinned by tests.**
  The feed publishes `title` where the filter reads `job_title`, and `date_posted` as a
  **Unix epoch int** (`1764549850`) where `_too_old` parses an ISO date. Wiring the raw
  listing straight through fails quietly in *both* directions and in opposite ways: an
  unmapped title matches no keep-list, so the feed would ingest **zero** rows; an
  unmapped epoch raises inside `date.fromisoformat` and falls through to
  "unparseable -> keep", so `max_age_days` would never fire — and stale listings are
  1,049 of the 1,193, the larger half of the win. `_feed_posting_view` does the mapping;
  an absent or unreadable date still keeps the listing, matching the board path.
  (SPEC §7.1 feed ingestion.)
- **`ats-autoheal`'s healthcheck could not fail, so it reported healthy unconditionally.**
  The image's check is `pgrep -f autoheal`, and `Cmd=["autoheal"]` puts that string in the
  process's own argv — the check matches itself, and therefore carries **zero** signal
  about whether the sidecar can do its job. It is now a socket **ping**
  (`curl -fsS --max-time 5 --unix-socket /var/run/docker.sock http://localhost/_ping`),
  which asks whether the Docker API is still reachable. Measured in a socket-less container
  held up artificially, with a faster interval than shipped: socket-ping reached
  `unhealthy` while `pgrep` reported healthy throughout. At the shipped 30s interval a real
  socket-less sidecar usually exits before three probes can fail, so `make health` sees
  `starting` — which it also fails on. The ping makes the signal real; it is not what makes
  the timing work.
  All four timing fields are set because Docker merges healthcheck fields **individually**
  with the image's — omitting `interval` would silently inherit this image's 5s. The
  socket path is hardcoded rather than `$$DOCKER_SOCK` so the check and the volume cannot
  disagree. Known false negative: `/_ping` is answered by dockerd's HTTP router before any
  containerd work, so a daemon wedged on container operations still pings OK.

- **`make health`** — a new target, invoked by `up`, polling both containers for `healthy`
  and treating a missing healthcheck as failure, waiting out web's 40s `start_period` and
  dumping `docker logs --tail 20` when it gives up. A fixed short sleep reads `starting`
  and calls it success — the same defect PR #19 shipped as `status=running` at t=0.
  It also compares a RestartCount delta, because a crash-looping container reads `healthy`
  with `.State.Status` == `running` for most of each cycle and health alone passes it.
  Residual, stated rather than papered over: that catches a container flapping before it
  first reads healthy, not one that comes up healthy and crash-loops afterwards.

- **An entrypoint watchdog was built for this and then REMOVED before merging**, because
  two measurements killed it. It would have exited when the Docker socket went away, so
  `restart: unless-stopped` could restart the sidecar. (1) That state does not occur: the
  image's `/docker-entrypoint` runs under `set -e -o pipefail`, so a failed API call exits
  the script — with a socket killed under a live **stock** sidecar it went `Exited (7)`
  and restarted itself 8 times unaided. (2) The wrapper introduced a worse failure than it
  removed: as PID 1 it survives its child, so killing the autoheal loop left the container
  `Up (healthy)` with `RestartCount 0` and no autoheal running, indefinitely — the exact
  deception this change exists to remove. It also swallowed SIGTERM. Its own drill passed;
  the drill was too narrow, because it only ever asked what happens when the *socket*
  dies. Reasoning in PROGRESS.

- **SPEC §6 documented a cure that does nothing, and a mechanism that does not hold on
  this platform.** It said "the cure is to recreate the container" without noting that
  `make up` will **not** recreate a running container whose config hash is unchanged — so
  the documented cure was a no-op. It also implied a restart re-resolves the bind mount;
  measured on Docker Desktop/WSL2, it does **not**: the source is pinned through a
  create-time hashed path, so swapping the host directory and restarting still shows the
  old contents while a freshly created container shows the new. `docker compose up -d
  --force-recreate web` is the cure that works in both cases. SPEC now separates a stale
  *view* of the same inode (plausibly cured by a restart, still unproven) from a
  *replaced* inode (measurably not).

### Added

- **The worker can be supervised — `deploy/ats-worker.service.example`, a systemd user
  unit.** The web stack has had `restart: unless-stopped` plus the autoheal sidecar since
  the beginning; the worker, being native (SPEC §6), had nothing, so a crash or an OOM
  kill just ended the job feed until a human noticed. `Restart=always` with `RestartSec=30s`
  and a `StartLimitBurst` that parks a genuine crash-loop in `failed` — visible to
  `systemctl --user status`, where an endlessly restarting unit is not.
  **Journald supplies retention and rotation, so no log-file code and no rotation code
  ships** — that is the entire reason for this shape rather than a log file the worker
  manages itself. `journalctl --user -u ats-worker -f` follows it, and the daemon's
  `basicConfig` is what makes the worker's own records timestamped beside APScheduler's.
  `PYTHONUNBUFFERED=1` is load-bearing rather than tidy: the pipeline's `print()` calls
  pass no `flush=`, and Python block-buffers stdout when it is not a tty, so under
  journald's pipe a hung pass and a quiet pass would look the same.
  Two traps are called out in the file because both fail silently: `StartLimitIntervalSec`
  belongs in `[Unit]` and is *ignored* in `[Service]` (`systemd-analyze verify` catches
  it), and `PrivateTmp=yes` must not be set, because `pass_lock` keys on
  `tempfile.gettempdir()` and a private `/tmp` would let the daemon and a hand run both
  acquire and both spend paid quota.
  `sudo loginctl enable-linger $USER` is documented as the one operator step: `Linger=no`
  is the default and tears the user manager down at logout.

- **`make doctor` reports whether the worker daemon is active** (`systemctl --user
  is-active ats-worker`). Informational like the other provider rows — hand-run `--once`
  is a supported workflow — but a stopped daemon and one merely waiting for its next
  wall-clock slot are otherwise indistinguishable, since both print nothing. A host with
  no systemd reports the row soft rather than crashing the preflight.

### Changed

- **The daemon fires on wall-clock slots, and no longer runs a pass at launch.**
  `run.main` did `add_job(once, "interval", hours=cfg.schedule_hours)` and called
  `once()` before `start()`, so passes landed at *launch time + N*: start the worker at
  09:47 and they ran at 09:47/13:47/17:47, never on the hour, and every restart re-phased
  the whole day *and* cost an immediate full pass — at 6 passes/day a daemon bounced
  three times ran nine. Slots are now absolute (`CronTrigger(hour=cron_hours(h),
  minute=0)`, where `cron_hours(4)` is `"0,4,8,12,16,20"`), so restarts cannot move them.
  **`--run-now` restores the eager pass on demand**; it is rejected alongside `--once`
  (two different programs) and does *not* unlock `--rescreen-discarded`, because `once()`
  closes over that flag and it would then fire on every later scheduled pass too.

  **No new config key** — the slots are derived from the existing `schedule_hours`, which
  keeps `_reject_unknown_keys` (it reads `dataclasses.fields(Config)`) untouched. What is
  new is a **bound**: `schedule_hours` must divide 24. A non-divisor leaves a `24 % h` gap
  across midnight that is always *tighter* than the configured cadence, and anything above
  24 collapses to a single `hour=0` — so `schedule_hours: 48` ("every other day", legal
  before this) would have silently become **daily**, a 2x change in paid fit-scorer spend
  from a file nobody edited. `config.py` rejects both at load, keeping a separate message
  for `0`/negative.

  **One scheduler setting is a non-default; the other two are restated defaults.**
  `misfire_grace_time=min(3600, schedule_hours*1800)` replaces APScheduler's default of
  **one second**, which silently drops any slot the host was busy through — the deleted
  eager `once()` had been masking that, since a restarted daemon always ran promptly
  whether or not it had missed anything. `max_instances=1` and `coalesce=True` are
  *already* the defaults (`BaseScheduler._configure`); they are written out because each
  would be expensive if it silently changed, not because they change anything here.
  **What the grace window does NOT buy, since it is easy to read the opposite:**
  coalescing keeps only the LAST missed run time, and the executor drops even that one if
  it is older than the window. A host resuming more than an hour past a slot therefore
  runs **zero** catch-up passes and simply waits for the next slot — a real behavior
  change from the old eager pass, which always ran on restart.

  **The daemon now installs a logging handler** (`basicConfig`, INFO, timestamped) — in
  the daemon branch only, so importing the module still configures nothing. Without it
  APScheduler's misfire warnings, max-instances skips and job tracebacks fell to
  `logging.lastResort`: message and level only, no timestamp and no logger name. This is
  the handler the pass-skip warning added with the lockfile was waiting for. It does
  **not** unify the streams — `lastResort` and a default `basicConfig` are both
  StreamHandlers on stderr, and the pipeline still `print()`s to stdout; what it buys is
  the timestamp and provenance journald needs to interleave them. Startup also prints the resolved slots and timezone, because with no eager pass a
  fresh daemon is otherwise indistinguishable from a hung one for up to `schedule_hours`:
  `[schedule] passes at 0,4,8,12,16,20:00 America/New_York (every 4h, wall-clock)`. The
  timezone comes from `tzlocal`, so a UTC host would defeat the whole change; `TZ=` is the
  no-code override.

  **One consequence, accepted rather than fixed:** wall-clock slots systematically
  synchronize an operator's habits with the daemon's. A routine 08:00 hand run now kills
  the 08:00 scheduled pass every day, because `pass_lock` skips rather than queues. Jitter
  would reintroduce the drift the change exists to remove, so the mitigation is visibility
  (the skip logs at `WARNING`) and SPEC §9 states the collision out loud.

- **Sponsorship screening inverted: CODE retrieves, the MODEL classifies, CODE decides.**
  The two halves were on the wrong sides. The model did RETRIEVAL — read 16K chars, find
  the sentence, copy it verbatim — and code did CLASSIFICATION, three regex vetoes
  deciding whether that sentence was a refusal. Retrieval on a keyword is trivially
  deterministic and regexes are bad at stance, which is what three rounds of
  whack-a-mole, PR #22's five false positives, and the screen eval's 8-of-16 recall (on
  rows whose refusal sentence was *inside the text handed to the model*) were all
  measuring.

  Now `sponsorship_snippets` pulls every sentence naming `sponsor` plus one neighbour
  each side, the prompt numbers them, the model returns one label per snippet
  (`refuses` / `offers` / `neither`), and code decides: any `offers` keeps, else any
  `refuses` discards, else keep. **Hallucination became structurally impossible rather
  than checked for** — the model labels text the code handed it and never supplies text
  — which retires `_quote_in` instead of strengthening it, and `_OFF_TOPIC_QUOTE` with
  it: an EEO line is simply `neither` to a classifier, so no pattern has to anticipate
  every innocent sentence in English.

  **Result on `make eval-screen`: sponsorship false disqualifications 2 → 0 across all
  21 corpus rows**, including the two IMC residuals (465/490) that had been open since
  2026-07-25. Whole-corpus false disqualifications are **11 → 2-3** counting the degree
  fix above; the stable pair is one JD shape (ids 67/68) and a third soft-degree-bar row
  joins it in some runs. The count is not reproducible run-to-run even at
  `temperature: 0, seed: 0` — two back-to-back runs gave 3 then 2 on identical code — so
  the number to hold this stack to is the part that *is* stable: **clearance 0 and
  sponsorship 0**, with every remaining failure inside the documented 4B degree ceiling
  (SPEC §7.1).

  **Two ways the floor was reached that should not have been — found by the pre-merge
  review and fixed before merge.** Not an exhaustive list: a live-but-BLIND backend still
  reaches it, which is an open fork recorded in PROGRESS rather than a defect, because
  four tests pin the floor as an independent deterministic signal on purpose. Both of
  these discarded a real job, the direction this design exists to close.
  (1) On a SCREEN **provider error** the "authorization always records a verdict"
  block ran the closed-list floor over the whole description, so an Ollama outage
  terminally discarded exactly the *"eligible to work without sponsorship, we encourage
  you to apply"* shape — a regression against `main`, which kept it. The block is now
  skipped on `provider_error`, leaving the key absent; `run_score` leaves such a row
  `new`, so no second model vote can occur and the next pass screens it properly.
  (2) `sponsorship_labels: []` is schema-legal (`["array", "null"]`) and a plausible 4B
  answer, but `[]` is falsy, so a **bad count expressed as an empty array** was read as
  silence and fell to the floor. "The model answered" is now `bool(labels) or
  isinstance(raw, list)`, with the floor still reached when nothing was retrieved.

  **Also fixed here:** `CLEARANCE_TOKENS` gained the `\b` in `\bts[.\s/-]?sci`. With the
  separator optional the pattern matched across a word gap — *"supports scientific"*,
  *"its scientific"*, *"products scientists"* all grounded a clearance claim, the exact
  `sci` trap the token list's own comment says it avoids. Narrowing only ever turns a
  discard into a keep. And `tools/screen_eval.py` now passes the resolved model to
  `make_screener` instead of only printing it: the model is a keyword argument there, not
  an `env` key, so every run used the built-in default while the report header claimed
  whatever `OLLAMA_MODEL`/`SCREEN_MODEL` said — which voids the tool's premise that
  eval-model equals production-model.

  **Three things the measurement corrected about the design as recorded.** (1) Adjacent
  snippets must NOT be merged — an early version merged them, and one IMC paragraph that
  refuses sponsorship for three named nationalities *and* offers it to Ukrainian
  applicants could then only come back `refuses`. One snippet per `sponsor` sentence,
  overlapping windows allowed to repeat a neighbour. (2) `_PREFERENCE_ONLY` had to be
  **restored** as a keep-direction veto: the design expected a classifier to make all
  three regex vetoes unnecessary, and the 4B labelled *"prioritizing applicants who …
  do not require sponsorship of a visa"* as `refuses` on 3 live TikTok rows, all three
  draws. (3) A **miscounted** answer must not fall through to the `NO_SPONSOR_PHRASES`
  floor — that path is exactly where both IMC false positives came from, the 4B returning
  one label for three snippets and the closed list then matching `without sponsorship`
  inside *"or are eligible to work without sponsorship, we encourage you to apply"*.
  Silence still reaches the floor; a bad count does not.

  The floor survives only for silence (`SCREEN_BACKEND=none`, provider error, the fit
  scorer's Stage 4 shape), and `authorization` still records a verdict even when nothing
  was retrieved and no clause was asked — `merge_fallback_screen` fills only absent keys,
  and a second model vote on a disqualification is what SPEC §7.1 forbids.

  **The retrieval vocabulary narrowed to `sponsor` alone**, and the cost is stated rather
  than hidden: 7 of the 13 corpus must-flag sentences (citizenship and work-authorization
  bars that never say "sponsor") are no longer retrieved and become misses — one paid fit
  call each, reaching the human. A test pins that count in both directions so the trade
  cannot drift silently. Every false positive ever recorded on this path came from a word
  that is *not* "sponsor".

### Added

- **`make eval-screen` — the accuracy gate `screen.txt` never had.** `score.txt` cannot
  change without two consecutive `tools/score_eval.py` PASS; the screen's degree,
  clearance and sponsorship clauses shipped on inspection alone, and on 2026-07-27 that
  cost four days of a clearance check running 83% wrong with nothing to surface it (no row
  is marked `failed`, so no failure ratio moves). `tools/screen_eval.py` reuses the
  production wiring (`run.make_screener` -> `score.screen_posting`), draws each corpus row
  K=3x on the free local Ollama backend, and judges the requirement that row was drawn for
  against a hand-labeled JD **fact** — "does this JD require a clearance?", never "is this
  posting disqualified?", because a verdict-labeled set rots the moment `config.yaml`
  changes and a fact-labeled one does not.

  **The gate is one-directional: zero false disqualification, judged on ANY of the three
  draws rather than the majority** — a check that discards a good posting one time in
  three is not a passing check. Recall and flip-rate are reported and never gated: a miss
  costs one paid fit call and reaches the human, while a false discard is reviewed by
  nobody. Rows whose label is genuinely ambiguous carry `gate: false` and are reported
  only — a gate is worthless if it can be argued with. `--selftest` is a free hermetic
  check of the gate logic *and* of the corpus's own invariants; it runs no model.

  The corpus (`apps/worker/eval/screen_golden.jsonl`, 83 rows) is built from **live fires
  rather than synthesized JDs** — the 24 clearance discards, the 38 degree discards, and
  the 21 operator-signed rows of the 2026-07-25 sponsorship worksheet — and stores
  excerpts, which is also the input shape the sponsorship rewrite will feed the model. It
  lives under the already-gitignored, privacy-guarded `apps/worker/eval/`, so like
  `eval/golden.jsonl` the gate is reproducible only with the operator's local files.

  **Its first run FAILED, 11 false disqualifications out of 81 gate-eligible rows** —
  clearance 0 (the evidence floor above, verified against live data), sponsorship 2 (the
  known `NO_SPONSOR_PHRASES` residual), **degree 9 — a previously unknown defect**: the 4B
  reads *"PhD, or Master's degree in…"*, *"PhD (or exceptional MSc)"* and *"PhD … strongly
  preferred"* as a hard PhD bar. All three draws agreed on all 9, so it is a stable
  misreading rather than noise. Microsoft's laddered *"Doctorate … OR Master's … OR
  Bachelor's"* form is read correctly 5 for 5, which places the fix in the prompt clause
  and not in code. Sponsorship recall is the other finding: **8 of 16 bars missed on rows
  whose refusal sentence is inside the excerpt the model was handed** — model-side
  retrieval failing at exactly the job the queued retrieve-then-classify rewrite takes
  away from it.

- **One pipeline pass at a time per host.** APScheduler's `max_instances=1` already stops
  the scheduler overlapping itself, but nothing stopped a hand-run pass landing inside a
  scheduled one — a race that gets likelier at the chosen cadence of 4 passes/day, and one
  whose costs are asymmetric: a duplicated notify is one extra Telegram message, a
  duplicated **score spends real paid quota**. Every pass now runs inside `run.pass_lock`,
  a non-blocking exclusive `fcntl.flock` on `$TMPDIR/ats-worker-pass.lock`. It is an
  `flock` rather than a PID file because that makes staleness self-solving — the kernel
  drops the lock when the holder dies, so a host killed mid-pass leaves a file the next
  pass takes immediately, with no operator deleting anything and no guessing whether a
  recorded pid was reused. The lock is held per *pass*, not for the process lifetime, so
  a running daemon does not lock the operator out of a hand run between firings; the file
  is never unlinked (unlinking races a waiter onto an inode no longer at that path). A
  refused pass is total and non-destructive — it neither queues nor partially runs:
  `--once` exits non-zero naming the holder's pid before any fetch or scorer call, while a
  scheduled firing logs one `logging.WARNING`, skips that slot and stays scheduled, so a daemon
  restarted during a hand run does not die on its eager startup pass. Drives of all three
  paths (clean pass, refusal, SIGKILLed holder) were run through the real CLI.
  The scheduled skip goes to `logging.WARNING` rather than `print`, because APScheduler
  emits its own misfire and max-instances warnings there and they are the same signal —
  "a pass did not run" — so one handler can carry both. The daemon installs that
  handler (see the wall-clock entry above); a bare import still installs none, and the
  `[pass] holding ...` line remains a `print` on stdout.

### Fixed

- **The degree check read "PhD **or** Master's" as a hard PhD bar: 9 of 38 live discards
  were wrong.** `screen.txt` asked the 4B for `required_degree`, "the MINIMUM degree the
  role requires" — a *judgment*, and the one thing this repo's design says not to ask a
  small local model for. It returned the highest level it saw. Found 2026-07-28 by the new
  `make eval-screen` gate on its first run, all three draws agreeing on all 9, so a stable
  misreading rather than noise: *"PhD, or Master's degree in Computer Science"*, *"Ms or
  PhD"*, *"PhD (or exceptional MSc)"*, *"advanced degree, preferably a Ph.D."*, *"PhD or
  equivalent industry experience"*, *"PhD or Master's … strongly preferred"*, *"DESIRABLE
  CANDIDATES: Ph.D. candidates"*.

  **The shape changed, not just the wording.** The model now returns `degree_levels` —
  every level the posting names as acceptable — plus `degree_required`, a bool separating
  a hard condition from a preference; CODE takes `min(rank)`. Listing what a posting says
  is extraction; picking the smallest number out of the list is arithmetic. **9 false
  disqualifications → 3, with recall 27/37 → 28/37** — the expensive direction improved
  without buying it from the cheap one. Two rounds of pure prompt rewording first reached
  4 and then 5 and stopped converging, which is what said the wording was not the problem.

  **Residual: 3 rows, and it is a 4B ceiling rather than a wording gap.** *"DESIRABLE
  CANDIDATES: Ph.D. candidates"* (ids 67/68 — one JD shape, twice) and *"PhD or equivalent
  industry experience"* (id 738) still come back `degree_required: true`. Probing the raw
  output showed the same model *inventing* a `master's` level on genuine sole-PhD roles, so
  it is unreliable in both directions and a fifth prompt rewrite is not the fix; routing a
  degree fail to the strong model is (tracked in PROGRESS).

  The fit scorer's Stage 4 block deliberately still emits the old single `required_degree`
  and `_check_degree` reads both shapes — that block runs on a strong model where the
  minimum is a judgment it can make, and editing `score.txt` would trigger its own gate of
  two quota-spending `score_eval` runs for no measured benefit.

- **The clearance check fired on the word "security": 20 of 24 live discards were
  wrong.** `_check_clearance` acted on a bare `requires_clearance: true` boolean from a
  4B model with no evidence floor at all — the failure class D1 exists to kill, closed
  for `authorization` by quote grounding and left standing here. Measured 2026-07-27
  against `db/applications.db`: of 24 clearance discards, **20 contained "security" (the
  engineering domain — "Senior Security Researcher", "Azure security") and not one
  clearance token**; the 4 true positives were all Microsoft `CTJ - Poly` roles carrying
  an explicit *"Other Requirements: Security Clearance Requirements:"* block. Every one
  of the 24 post-dates 2026-07-23, so this was live damage, not stale — the most recent
  pass was 3 for 3 wrong. CODE now requires a `CLEARANCE_TOKENS` match (`clearance` ·
  `top secret` · `secret` · `ts/sci` · `polygraph`) in the JD **description or the job
  title** before honouring the flag. On that data the two populations separate perfectly.
  The token list stays the measured one — bare `sci` (matches "science"/"scientist") and
  bare `poly` are deliberately absent, since on a disqualification path a collision costs
  a real job. The guard is **keep-direction only** (it can only turn a discard into a
  keep), so it needed no eval to ship, and `merge_fallback_screen`'s Stage 4 extraction
  obeys it too rather than becoming a back door. `degree` is left unguarded on purpose:
  38 of 38 live degree discards are grounded (36 in the description, 2 in the title), so
  the symmetric guard would close a hole with no observed instance.

  **Why it went unnoticed for four days:** clearance is 0.7% of discards, so it read as
  the least consequential check in the block; nothing marks such a row `failed`; and
  `screen.txt` has no eval gate. Volume ranked it last, error rate ranks it first — the
  gate is the next queue item.

- **A successful scoring pass printed nothing, so it was indistinguishable from a
  no-op.** `run_score` only ever spoke up on trouble — a fetch drop, a tripped breaker —
  so a pass that screened, scored and persisted rows exited silently with status 0. On
  2026-07-26 that cost real debugging time: a working `--score-only --score-limit 10`
  run against a 3,965-row backlog looked like a failure, and the DB row counts were the
  only way to tell it had worked. It now always ends with one line:
  `[score] 20 row(s): 12 screen-discarded, 0 thin-JD (no fit call), 8 fit-scored,
  0 failed, 0 left 'new'`. **`fit-scored` is the number that spent quota**, and
  **`left 'new'`** is what a tripped breaker or a `KeyboardInterrupt` never reached — so
  a partial pass reads as partial rather than as a smaller pass that went fine, which is
  the same silence the breakers themselves were added to end. Counters are a plain dict
  incremented at each terminal outcome; two tests cover the counts and the
  breaker-remainder arithmetic, both mutation-checked.

- **Every codex fit call was returning HTTP 400: the scoring backend was dead, not
  degraded.** OpenAI structured output requires every object to list every key of
  `properties` in `required`; the `screen` block added to `_score_schema` by `66dfb65`
  and the whole of `SCREEN_SCHEMA` had `properties` and no `required`, so the API
  rejected the request before the model ran (`invalid_json_schema ... Missing
  'required_degree'`). `score_eval` — the gate blocking a merge — could not execute a
  single row. Only ollama was unaffected, because `format="json"` constrains output to
  *some* object rather than to a schema, which is why nothing caught it. Both schemas are
  now strict-valid, with "omitted" spelled as an explicit null (`screen` is
  object-or-null, every leaf nullable) so a scorer with nothing to say still cannot fail
  the card.

  **The quieter half:** fixing the schema alone would have silently retired the Stage 4
  fallback. `_screen_verdict` gated the degree and clearance checks on the model
  returning a non-empty entry *dict*, and under a strict schema the model must emit every
  key — so a blind check arrives as `{"required_degree": null}`, a non-empty dict saying
  nothing, and would have been recorded as a genuine pass with `merge_fallback_screen`
  never seeing the gap. Both gates now test the **value** via `_said_something`, which
  mirrors the emptiness rule each checker already applies: `null`, `""` and the
  `"unknown"` family are all "no data", because `screen.txt` instructs the model to
  answer `"unknown"` for an unstated fact and `_degree_rank` already maps it to rank 0.
  A `False` boolean is a fact, not a gap.

  `test_schema_is_strict_mode_valid` walks `_batch_schema` (the payload codex actually
  receives — `_batch_schema` was hoisted to module level so the guard can reach it),
  `_score_schema` and `SCREEN_SCHEMA`, failing on any object whose properties are not all
  required.

- **`--rescreen-discarded` could destroy the rows it exists to rescue.** Stub-gate
  discards are stored deliberately un-hydrated (`description=''`) because they never
  reach the scorer — `run_fetch` exempts them from the bodyless drop for exactly that
  reason. `requeue_discarded` was unfiltered, so it flipped them to `new`; the thin-JD
  gate then parked them `scored` at score 0, and because `upsert_postings` is
  `ON CONFLICT DO NOTHING` no later pass could ever back-fill the JD. The row ended up
  neither scored nor recoverable, on a high-volume source (phenom). It now requeues only
  rows with a non-empty description; an un-hydrated stub stays `discarded`, where the
  stub gate can still revisit it.

- **The screen circuit breaker aborted silently and ignored raised failures.** Two gaps
  in the breaker shipped 2026-07-24. It printed nothing on trip, unlike its fit-phase
  twin — and since aborted rows keep `attempts=0` and never reach the Failed tab, a
  misconfigured provider produced a pass that did nothing and said nothing, the same
  silence the breaker was built to end. It also called `record_failure()` only on the
  `provider_error` verdict, not on the `except` path, so a screen failure that *raises*
  was invisible to the breaker while still marking rows `failed`. Scope that honestly:
  `screen_posting` wraps the backend call in its own `except`, so today's wiring cannot
  propagate a provider raise — this half is defensive symmetry with the fit phase (which
  pairs `record_failure()` with every `mark_failed`), not a live outage path. Both fixed,
  and both now covered by tests that fail when the breaker is stubbed
  out — the two pre-existing tests do not, since a `provider_error` row is skipped with or
  without a breaker.

- **`_scorer_meta` stamped the Anthropic model onto any unrecognized backend.**
  `make_scorer` raises on an unknown backend; its provenance twin fell through to
  `anthropic_score_model`, so a stray `SCORE_BACKEND=openai` in a `.env` (argparse does
  not validate an env-supplied `default` against `choices`) wrote a stamp naming a model
  that never ran. A silently wrong provenance field is worse than none. It now raises.

- **A real-but-irrelevant quote can no longer disqualify a posting for sponsorship.**
  `_check_authorization` verified that the model's `no_sponsorship_quote` actually
  appears in the JD, which makes hallucination unable to disqualify anything — but
  presence proves a sentence is *real*, not that it is *about* sponsorship. The
  2026-07-25 labeled-set run (3,553 already-scored rows, 21 disagreements hand-labeled)
  measured that residual: **8 of 28 fires were wrong**, and wrong in the expensive
  direction — a false positive here silently discards a good posting, the error "err
  toward keep" exists to prevent. Five of the eight were a single Optiver boilerplate
  line, *"We do not require any assistance from third-parties including agencies in the
  recruitment of this role"* — about recruiters, not visas.

  A verified quote must now also pass `_quote_on_topic`: three vetoes, then a vocabulary,
  every one resolving toward keeping the posting. The vetoes are an **off-topic** sentence
  that merely carries an authorization word — the recorded D1 pair, *"company-sponsored
  sports teams"* and *"we do not discriminate on citizenship"*, the latter sitting in
  essentially every US posting; the wrong **polarity**, since quote grounding fixes
  invented *text* but not inverted *meaning* and *"Visa sponsorship is available for this
  position."* is the most valuable line in a JD for a candidate who needs it; and a soft
  **preference** (*"prioritizing applicants who…"*), which is not a bar because the
  candidate can still apply.

  **The vocabulary stayed the measured one.** A round of speculative additions for misses
  nobody had observed — `opt `, `cpt `, `e-3`, `us person` — was reverted after review:
  each collided with text that appears in a large share of postings (*"We offer generous
  personal time off"*, *"we adopt a test-driven approach"*, *"you can opt out of on-call"*,
  *"CPT and ICD-10 coding"*), and on a disqualification path a collision costs a real job
  rather than an API call. Both directions are now pinned by a corpus,
  `tests/fixtures/sponsorship_quotes.json` — 32 must-keep and 13 must-flag sentences,
  every one from a real posting, a labeled row, or a review counter-example, none invented
  to fit the implementation. A new term needs a must-flag sentence that requires it and
  must-keep still passing.

  Measured on the labeled set, **for the whole function rather than one branch of it** —
  `_check_authorization` is `(grounded AND on topic) OR NO_SPONSOR_PHRASES`, and the
  ungated floor adds fires that a quote-branch-only number silently omits:
  the retired phrase gate alone was 81.8% precision / 45.0% recall; the shipped function
  is **90.9% / 100%**. The gate removes 8 false positives and **zero** true positives.
  The 2 residual false positives come from the floor, not the gate (IMC, where
  `without sponsorship` appears inside an *invitation* to people who don't need it) and
  are recorded as **open**. `tools/sponsor_diff.py` applies the same gate and now also
  writes a `-suppressed.json` of rows the gate rejected — without it the tool counts a
  suppressed row as agreement and goes blind to the one failure the gate introduces.

- **A dead screen provider no longer hands the whole backlog to the paid scorer.**
  `screen_posting` catches any provider exception and errs toward KEEP — correct for one
  flaky call, wrong for an outage. When Ollama was simply down (a WSL2 suspend does it)
  nothing raised and nothing was marked `failed`, so no failure count moved: every
  remaining row silently skipped screening and was fit-scored **blind on the paid
  backend**, turning the ~18% normally discarded for free into paid calls and switching
  the hard-requirement gate off entirely. This was the **fifth** instance of the policy
  error PRINCIPLES' four-way table names — a systemic condition handled as a per-item
  verdict — and the one pipeline block the 2026-07-23/24 sweep never reached. The verdict
  now carries `provider_error`, and `run_score` (a) leaves such a row **`new`** — no
  paid call, no `attempts` spent, screened properly next pass — unless a *deterministic*
  gate (location/intern, which cost nothing and ran fine) disqualified it, in which case
  that verdict stands; and (b) runs a second `_BackendBreaker` over the screen phase with
  the same signature as the fit one, aborting it and cancelling the queued remainder. One
  success disarms it, so a flaky-but-alive provider never trips. `SCREEN_BACKEND=none` is
  **not** a provider error — no provider, deterministic gates alone, scored as documented.
  Found while auditing the unattended long-run runbook, which had no signal that would
  have caught it.

- **`schedule_hours: 0` (or negative) is now a startup error instead of a hot loop.**
  `config.py` coerced `schedule_hours` with no lower bound and `run.main` fed it
  straight to APScheduler's `interval` trigger, whose `IntervalTrigger` falls back to a
  **1-second** period when every component is zero — so a `0`/negative typo silently
  meant a daemon hammering the whole watchlist once a second. `load_config` now raises
  `ConfigError` for anything `< 1`. (Config validation — fail loud.)
- **A wrong Telegram token no longer permanently destroys every matched posting.**
  `run_notify` treated a send failure as a per-posting fault, so a bad-token `401`
  drove all five matched rows to `attempts+1` each pass and parked them `failed` on
  the third — gone from both the alert channel and the web Matched tab, unrecoverable
  short of hand-editing the DB. A **systemic** send fault is now classified
  (`_systemic_send_error`: `401`/`403` or an invalid-token body) and **circuit-breaks
  the pass**: every matched row is left `scored`, **zero** notify budget spent, one
  operator line printed. A `_BackendBreaker` (5 consecutive failures, zero deliveries)
  backstops the unclassified-systemic case (e.g. the host unreachable). Only a
  genuinely per-posting fault still spends the retry budget. (PRINCIPLES "the four
  kinds of uncertainty" — circuit break.)
- **A dead fit backend no longer fails the entire score queue.** `run_score` isolated
  a bad *posting* but had no notion of a bad *backend*: one outage (e.g. `codex exec`
  not logged in) marked the whole `new` backlog `failed` at `attempts+1`, three passes
  from a terminally-dead queue. The same `_BackendBreaker` aborts scoring after 5
  failures with zero successes, leaving the untouched remainder `new` (recoverable),
  with one operator line; one success disarms it. The `batch_size==1` singles fallback
  is now guarded (`len(chunk) > 1`) so it no longer re-issues the byte-identical call
  that just failed, doubling the cost of every failure.
- **A score run is now interruptible and keeps finished work when killed.** The fit
  phase drained its whole queue on `ThreadPoolExecutor` exit (`shutdown(wait=True)`),
  so Ctrl-C waited out ~thousands of uninterruptible paid `codex exec` calls, and
  results finished-but-unwritten behind a straggler were discarded on abort. It now
  consumes via `as_completed` and persists each result on the calling thread as it
  completes (row-associated by a `future → chunk` map), and on `KeyboardInterrupt`
  tears the pool down with `cancel_futures=True` — queued calls are cancelled, not
  drained.
- **Score hiccups no longer silently eat the notify retry budget.** `attempts` was one
  counter shared across both stages, so a row that burned 2 transient score failures
  (already recovered) got only 1 of its 3 notify tries before parking `failed`. Notify
  failures now land on a separate `notify_attempts` column; `run_retry` guards both
  budgets (`attempts < 3 AND notify_attempts < 3`), keeping a notify-exhausted row
  terminal while giving delivery its own full budget. Additive schema column
  (`schema.prisma` + fixture); existing rows backfill to 0.

- **`resolve_location` no longer false-discards a city/region pair whose region
  abbreviation doesn't resolve.** With `locations: ["Canada", "USA", "remote"]`,
  `'London, ON'` returned `(False, 'on-site in United Kingdom')`: `_token_country`
  resolves each token independently, `'ON'` resolves to nothing (only **US**
  subdivisions are in the gazetteer — no other country's are), and `'London'` alone
  decided the country as GB by highest-population namesake. A genuinely Canadian
  posting was dropped *and* the recorded reason named the wrong country, so it could
  not even be spotted in the Discarded bucket. Discard now requires a **corroborated**
  foreign reading — every token resolved, or at least two did; a lone resolved token
  beside an unresolved one keeps. `'Tokyo, Japan'` and `'London, England, United
  Kingdom'` still discard. The cost is misses only (`'Hyderabad, TS'` now keeps = one
  wasted fit call), which is the trade SPEC already makes explicit for `run_expire`.
  Note the fix originally recorded for this defect — "require **all** tokens to
  resolve" — was implemented, measured, and **rejected**: it broke four shipped
  assertions, because `England`, `North Holland` and `Montréal` (accented in the
  gazetteer) don't resolve either, so it disabled the gate for `City, Region, Country`,
  the most common foreign board format.

- **A throttled board is no longer lost whole — bounded 429 retry in the phenom
  paginator.** The 2026-07-22 full pass lost exactly one board this way:
  `phenom/careers.qualcomm.com` rate-limited at deep pagination (`start=930`), and the
  exception unwound the page loop, discarding every posting already collected. A 429 on
  the search GET now retries the same offset up to 3 times (2s -> 4s -> 8s, honoring a
  delta-seconds `Retry-After` clamped to 30s). Still throttled at `start > 0` returns an
  empty page, which the paginator reads as the end of the board — **the pages already
  walked are kept**, no change to `_paged.py`. At `start == 0` it still raises, because
  a silent `[]` would report a throttled board as an empty one. A non-429 status never
  spends the retry budget. Detail calls are untouched (already isolated per posting).
  Deliberately not built: a per-source rate-limit policy across all 13 sources — 12 of
  them have never rate-limited.

- **An off-vocabulary `work_authorization` no longer silently disables the whole
  authorization screen check.** `_needs_sponsorship` substring-matches `"sponsor"` and
  reads its absence as "does not need sponsorship" — so `F-1 OPT`, `STEM OPT` and
  `H-1B`, the most natural things a user writes, each turned the check off with no
  error and no warning. `config.py` now validates the value against the four documented
  values (`citizen` | `permanent resident` | `authorized-no-sponsorship` | `needs visa
  sponsorship`, case-insensitive) and raises `ConfigError` otherwise, matching the
  module's existing fail-loud-at-startup contract (`VALID_SOURCES`, `VALID_FEEDS`).
  Blank stays legal — it means "don't screen on this". The guided `onboard-me` path was
  already safe; this covers hand-edited `config.yaml`, which is a documented path.
  Deliberately not built: the 6-field structured `authorization:` block proposed
  alongside it — the only distinction that changes an outcome is one boolean.

- **A screen check the model returned no data for is no longer recorded as a pass.**
  `_screen_verdict`'s `gate()` wrote `screen[key]` whenever the candidate had
  *configured* a check, and each `_check_*` errs toward pass on absent data — so a
  `degree`/`clearance` check that ran but got nothing back was byte-identical to one
  the model genuinely cleared. `degree` and `clearance` now materialize their key only
  when the extraction actually carried an entry; `authorization` still writes its key
  unconditionally, because `NO_SPONSOR_PHRASES` over the JD gives it a real verdict
  with no model data at all. Two effects: the persisted `screen` block (and the web
  detail modal's chips) stops claiming verdicts nothing produced, and the fit scorer's
  fallback extraction can now see a per-check gap instead of only a whole-backend
  absence. No schema change; sparse `screen` dicts were already the shape for
  unconfigured checks.

- **Telegram is now optional — a bot token is no longer required to run the worker.**
  `run_once` read `env["TELEGRAM_BOT_TOKEN"]` / `env["TELEGRAM_CHAT_ID"]` as bare dict
  access, so a user without a bot hit a hard `KeyError` at the notify stage after a full
  fetch/score — locking out anyone happy to review matches in the web **Discovered Jobs**
  tab (whose Matched bucket already surfaces `scored` rows, not just `notified`). When
  either credential is absent the worker now skips `run_notify` with a one-line notice and
  leaves matched rows `scored`; supply both to re-enable push alerts. (SETUP.md,
  SPEC §7.)
- **`make eval-score` could not run at all.** It was the one worker target that reached
  into `apps/worker/.venv/bin/python` instead of the host `$(PY)` every other worker
  target uses (`test-worker`, `test-integration`, `doctor`). That venv lacks `bs4`, so
  `score_eval.py`'s `from ats_worker import run` pulled in the fetch chain and died on
  `ModuleNotFoundError: No module named 'bs4'` before the eval began — meaning the
  documented command for the repo's only scorer-prompt gate, the gate currently blocking
  a merge, failed on the operator's own machine. Now `cd $(WORKER) && $(PY)
  tools/score_eval.py`, consistent with every sibling target; the script already inserts
  `apps/worker` on `sys.path` itself, so nothing else was needed. Verified with the free
  hermetic `--selftest`.

- **Bodyless postings no longer reach the paid fit scorer — or the DB.** `_valid_posting`
  (non-empty id + title + description) ran on the feed's detail path only; the watchlist
  board path upserted whatever an adapter returned, and `run_score` never checked the
  description. Because `upsert_postings` is `ON CONFLICT DO NOTHING`, a title-only row
  was **permanent**: a later cycle that *could* read the JD would not back-fill it, and
  the row was fit-scored blind on the paid backend meanwhile. `run_fetch` now applies the
  same guard, logging `dropped N posting(s) with no description` per board, so a board
  whose list endpoint carries no JD yields nothing that cycle instead of poisoning the
  DB. Stub-gated `discarded` rows are exempt — they are deliberately un-hydrated and
  never reach the scorer. This is the mechanism behind the two Citadel `browser` rows
  (0/10 descriptions) and behind the nine boards held off the watchlist for empty JDs;
  both are now non-destructive by construction. Each dropped row is recorded in
  `feed_unresolved` (`feed="watchlist"`, `reason="empty_description"`) so a
  silently-broken scraper surfaces on the Unresolved board instead of only in a log
  line — the same visibility the feed path already gives detail-fetch failures.

- **Thin JDs (< 200 chars) no longer spend a paid fit-score call.** The low-context
  hold-back (`LENGTH(TRIM(description)) < LOW_CONTEXT_MAX_DESCRIPTION_LENGTH`) was applied
  only at *display/notify* time, so a short JD was still fit-scored on the paid Codex
  backend and *then* filtered into the Low-context bucket where its verdict is distrusted
  — paying to score something already pre-judged unscoreable. `run_score` now applies the
  threshold **before** the fit call: a screen survivor under the length bar is persisted
  `scored` + `insufficient_context` directly (score 0, screen verdicts kept), skipping the
  scorer. It lands in the same Low-context bucket a human can eyeball, minus the wasted
  message. The `200` threshold is now a single worker constant
  (`db.LOW_CONTEXT_MAX_DESCRIPTION_LENGTH`, still hand-synced with web `constants.ts`)
  shared by the pre-fit gate and `get_notifiable`.

### Added

- **A root `AGENTS.md` — the convention agents other than Claude Code look for.** The
  repo had none, so every non-Claude agent arrived with no project instructions at all.
  It is a **real file**, not a symlink to `CLAUDE.md`: git stores a symlink as a blob
  containing the target path, so `raw.githubusercontent.com/.../AGENTS.md` would serve
  nine bytes reading `CLAUDE.md` to any agent fetching it over HTTP, and a Windows
  checkout without `core.symlinks=true` materializes it as a plain text file with the
  same nine bytes — an agent finds a file, reads it, and stops looking, which is worse
  than finding nothing. It carries the same guidance as `CLAUDE.md` minus the
  Claude-Code-specific conduct (effort levels, subagent policy) that would mislead a
  different agent. The two are hand-synced; there is little in either to drift.
  `.agents/skills` is a symlink to `.claude/skills` so agents that look there find the
  `SKILL.md` files — **but whether any of them follow a symlinked directory is untested**,
  and most directory walkers do not by default, so that half is recorded as unverified
  rather than shipped.

- **Two of SPEC's source-coverage matrix columns are now tested, not hand-kept.**
  `test_spec_matrix_matches_adapters` parses the matrix out of `SPEC.md` and asserts the
  **Platform** column's source names against `fetch.ADAPTERS` and the **Watchlist**
  column against `config.VALID_SOURCES`, so adding a 14th adapter — or promoting a
  feed-only source to the watchlist — reds the suite until the doc says so. Adapter,
  Host(s) and Feed router are deliberately **not** guarded and SPEC now says so:
  `resolve_url` is a URL-pattern parser rather than a registry (the same reason the
  `AdapterSpec` proposal was rejected), and the adapter cell's prose has nothing to
  compare against. The source name is the Platform column's first word
  (`Oracle Cloud HCM` -> `oracle`); a row whose Adapter cell begins `via ` is skipped as
  routed through another module. Cell text is normalized for `code`, **bold** and
  `[label](url)` first, and rows are split on unescaped pipes only — a guard that reds CI
  because someone bolded a word is worse than no guard, and a naive split would have read
  the Watchlist value out of the Feed router column, silently wrong rather than loud.
  Alongside it, `test_watchlist_sources_can_list` asserts every `VALID_SOURCES` member's
  adapter actually exposes `fetch` — the existing guard only checked the name was in
  `ADAPTERS`, which a feed-only `fetch_one`-only module would have passed.

- **`--no-notify`: score without alerting.** A bulk or unattended pass scores hundreds
  of rows and, until now, fired a Telegram alert per match — a burst nobody is there to
  read. The flag skips the notify stage and says so; nothing is consumed, because matched
  rows stay `scored` and a later pass without the flag alerts them normally (and they are
  in the web Discovered tab the whole time).

- **Every fit-scored row now records which scorer produced it.** `score_detail`
  persisted the verdict but nothing about its author, so a row scored on
  `codex`/`gpt-5.6-sol` was indistinguishable from one scored on
  `claude`/`claude-sonnet-5`, or from one scored before a `score.txt` edit — a
  `--score-backend` A/B could not be read back off the data, and any rubric change made
  re-scoring all-or-nothing over the whole table. `run.py` (the only layer that knows
  the scorer's identity) now hands `run_score` a three-field `scorer_meta` —
  `backend`, `model`, `scorer_version` — which `_score_detail` merges into the existing
  JSON, so **no schema migration**. Stamped only where a fit call actually ran (both
  `_persist_scored` outcomes, including the fallback-disqualified `discarded` that
  already paid for its call), never on a screen-discarded or low-context row that would
  otherwise claim a backend it never reached. `model` branches on `backend` beside
  `make_scorer` so the stamp can't name a model the scorer wasn't built with, and
  `scorer_version` is a hand-bumped date string in `prompts.py`. The eight-field hash
  provenance with automatic re-score triggering stays rejected — a cache-invalidation
  system for inputs that change a handful of times a year.

- **`--rescreen-discarded`: the one way back from a terminal discard.** `run_retry`
  requeues only `failed`, so `discarded` was permanent — editing a candidate hard
  requirement (`locations`, `highest_degree`, `work_authorization`,
  `exclude_internships`), or fixing the screen itself, left every prior discard frozen
  under the old rule and made a **false** discard unrecoverable. The flag runs one bulk
  `db.requeue_discarded` UPDATE immediately before `run_retry`, returning every discard
  to `new` so the same pass re-screens it. Unbudgeted and unfiltered by design (a
  discard spends no `attempts`, so there is no counter to guard). It is **one-shot** —
  `main` rejects it without `--once`, because on the interval schedule it would
  resurrect the same discards every pass and re-charge the paid fit scorer for each
  survivor indefinitely. Screening is free on the default ollama backend; pair with
  `--score-limit` to bound the fit calls that follow.

- **`browser` recipes can build `job_url` from a `{field}` template.** `custom` recipes
  already interpolate `{dotted.field}` into their `url`; `browser` recipes could not, so
  a board whose cards carry no `href` — the id sits in a `data-*` attribute and routing
  is JS-side — could only produce a broken or empty `job_url`. A `url` spec containing
  `{` is now interpolated over the recipe's *own* other `fields`, reusing the existing
  `interpolate`/`_PLACEHOLDER` machinery rather than a second interpolator. Detection
  matches the `custom` path's rule, and CSS selectors never contain braces, so no
  shipped recipe changes meaning. Fields the canonical posting dict ignores are
  extracted too, so a recipe can carry a url-only helper field — e.g.
  `external_id: {attr: "data-id"}` + `url: "/s/details?jobReq={external_id}"`, resolved
  against the listing `base_url`. The interpolated URL
  enters the pipeline at the same point as a scraped `href` and passes the same
  `is_safe_public_url` guard in `browser.fetch` — no new fetch path (regression-tested
  with a template resolving to a link-local address). Unblocks the Balyasny / Jacobs
  Levy-shape boards that were blocked on this primitive alone; no adapter changed.

- **`test_no_source_specific_logic` — an architecture guard welding the fetch layer's
  main invariant in place.** Which adapter runs is decided by data (the watchlist row's
  `source`, looked up in `fetch.ADAPTERS`), never by the orchestration layer naming a
  board — so `pipeline.py` and `db.py` carry no board names, and adding a 12th adapter
  must not require editing either. The test derives its source list from `ADAPTERS`
  itself (so a new adapter is covered with no edit here), strips comments and docstrings
  before scanning (prose naming a board while explaining why the generic path exists is
  not coupling), and fails on any board name appearing in executable code. `db.py` is
  entirely clean; `pipeline.py`'s one occurrence — `"embedded_greenhouse"`, a
  `classify_reason` fail-bucket label, not adapter dispatch — is an explicit allowlist
  entry with its reasoning inline, plus a note to rename rather than allowlist a second
  one. A stale-allowlist assertion keeps the exceptions honest.

- **`SCREEN_BACKEND` — five more ways to run the hard-requirements screen, so a user
  with no local GPU (or no Ollama at all) can still run the pipeline.** The screen was
  hard-wired to one Ollama HTTP call; it is now injected as a single seam,
  `extract(prompt, schema) -> dict`, and `run.make_screener(backend, ...)` builds that
  callable from `SCREEN_BACKEND`/`--screen-backend` across **six** values in **three**
  adapter shapes: HTTP + JSON schema (`ollama` — **default**, free, local; `claude-api`
  — metered, Anthropic SDK structured outputs, default `claude-haiku-4-5`; `openai-api`
  — metered, plain `requests` against `chat/completions`, default `gpt-5.6-luna`), CLI
  subprocess + schema (`codex` — the operator's ChatGPT-subscription CLI, default
  `gpt-5.6-sol`, runs tool-less as a security boundary, passes the schema as a **file**
  via `--output-schema`; `claude-code` — the operator's Claude Code CLI subscription,
  passes the schema **inline** via `--json-schema <json>`, **not** a file path despite
  the flag name — verified behaviorally against the CLI, so the two subprocess backends
  are **not** symmetric), and deterministic-only (`none` — no LLM call at all, runs only
  the location + intern gates, and is **low recall on sponsorship**: the
  work-authorization check falls back to the closed ~2/11-recall `NO_SPONSOR_PHRASES`
  list). **Auto-detection never selects a paid backend** — the default stays `ollama`
  and `make_screener` never guesses from what's installed; spending money is explicit
  opt-in via `SCREEN_BACKEND`. New `--screen-model`/`SCREEN_MODEL` overrides whichever
  backend's default model. `ANTHROPIC_API_KEY`/`OPENAI_API_KEY` are read from the
  in-process `env` dict only — never promoted to an argparse default, never leaked to a
  subprocess's inherited environment — the same secret-scoping discipline the fit
  scorer already follows. Screen batching is **not** part of this change; concurrent
  execution shipped separately later in this branch (see Changed, below).
  (SPEC §7.1.)

- **`onboard-me` skill gained a Step 0 and stopped carrying its own prereq prose.** The
  skill began at "write the profile", assuming a checkout that already worked, and
  hand-asserted prerequisites that had since gone stale (Telegram "required for the
  pipeline"; the screen running on a "host GPU … no cloud fallback"; ad-hoc `curl` /
  `codex doctor` probes). It now opens with **Step 0 — `make setup` then `make doctor`**,
  and reads doctor's status lines to pick the user's provider path instead of describing
  prerequisites from memory, with a row-by-row table of what a `[no]` means for each
  check. Step 7 shrank to just the values only a user can supply. Because doctor's
  provider rows are informational, the skill is explicitly told they are "a status line,
  not a verdict" — Telegram absent is a fine outcome, and a remote `OLLAMA_HOST` replaces
  the local-GPU requirement. Also makes the skill agent-agnostic: it reads a command's
  output rather than embedding harness-specific prereq prose. New eval scenario
  (`fresh-checkout-no-telegram-remote-ollama`) covers the behavior.

- **`make setup` and `make doctor` — one-command bootstrap and a preflight.** A fresh
  checkout had no path to a runnable worker: nothing installed deps, created the DB, or
  reported what was missing. `make setup` now installs web + worker deps, runs `db-push`,
  and copies the two **config** templates (`config.yaml`, `.env`) to their targets **only
  when the target is absent** (never clobbering a filled-in file). It deliberately does
  *not* create `resume.txt`/`personal_profile.txt`: every `resume/*.txt` is loaded as a
  résumé version, so a forgotten placeholder would silently be scored as the user's real
  résumé, whereas an absent file fails loudly and points at `resume/README.md`.
  `make doctor`
  (`python -m ats_worker.doctor`) prints one ASCII status line per prerequisite
  (worker deps · database · ollama · codex · claude · anthropic key · node · docker ·
  telegram) and exits non-zero **only** when a *universal* prerequisite is missing
  (worker deps + a set-up DB); provider rows report `ok`/`no` but never fail the exit
  code, since which provider is required depends on the path the user picks — the data
  `onboard-me` Step 0 will read to pick it. Doctor imports only the standard library, so
  it runs even on a checkout whose deps are missing — the state it exists to diagnose.

- **`--fetch-only`, `--score-only`, and `--score-limit` operator flags
  (`ats_worker.run`).** `--fetch-only` runs fetch/feed/expire/retry then stops before any
  screen or scorer call — a quota-free board refresh (and a real log). `--score-only` is
  the inverse: it skips the network ingest and scores the existing `new` backlog without
  a full re-fetch. `--score-limit N` caps how many `new` rows `run_score` touches in one
  pass (0 = no cap), bounding the paid fit scorer over a large fresh intake; the
  remainder stays `new` for the next pass.

### Changed

- **`run_score` now screens and fit-scores concurrently, instead of one posting at a
  time.** Both loops were serial; they now use the same read-serial /
  network-parallel / write-serial shape `run_feed` already proved (§7.1): every
  `db.*` call stays on the calling thread (SQLite connections aren't safe across
  threads), only the screen (`screen_fn`) and fit (`fit_fn`) I/O calls run in a
  `ThreadPoolExecutor`, and futures are consumed in **submission order** so writes
  stay deterministic and correctly row-associated. A failing screen or fit call
  still fails only its own row — the singles-fallback in the fit loop is unchanged.
  New `--screen-workers`/`--score-workers` (`SCREEN_WORKERS`/`SCORE_WORKERS`) knobs
  bound each pool; screen defaults to a **per-backend** value
  (`DEFAULT_SCREEN_WORKERS`) — **1** for `ollama`/`none` (a single GPU serializes
  the compute, so parallel requests interleave rather than speed up), **4** for the
  subprocess/hosted backends. Fit concurrency is **quota-neutral**: N parallel
  `codex exec` calls spend exactly the same number of messages as N serial ones —
  only wall-clock changes (§11).

- **The sponsorship screen is now a quote-grounded LLM check, not a closed phrase
  list.** The prior gate (`NO_SPONSOR_PHRASES`, a 12-phrase substring list) missed
  ~9 of 11 realistic no-sponsorship phrasings because it only matched wording
  literally on the list. `_check_authorization` (`score/screen.py`) now asks the
  model for `no_sponsorship_quote` — the exact JD sentence it claims states
  sponsorship is unavailable — and CODE (`_quote_in`) verifies that sentence is
  actually present in the description (whitespace-collapsed, case-insensitive)
  before disqualifying: a hallucinated quote fails verification and the posting is
  *kept*, so hallucination cannot disqualify anything by construction. This holds
  on the free `qwen3.5:4b` default too. `NO_SPONSOR_PHRASES` is demoted to a floor
  underneath the quote check: it still runs and can only *add* a disqualification,
  never veto a model pass, so `SCREEN_BACKEND=none` (no LLM at all) still gets the
  closed-list's blunt catch. New `tools/sponsor_diff.py` diffs the quote-grounded
  screen against the old phrase list over already-scored rows, so only the
  disagreements need hand-labeling. **Precision/recall on the new check is pending
  measurement against a hand-labeled set — not yet run** (PROGRESS.md, SPEC §7.1).

- **`workday` boards are now stub-gated (drop-only), cutting detail calls 55%.**
  `workday` shares `phenom`'s N+1 shape — a cheap paged list, then one detail GET per
  posting for the description — but was deliberately left ungated by the 2026-07-21
  stub-gate design, whose §Scope reasoned that its three boards held five postings
  total and so the id-reconciliation work wasn't worth it. A profile-driven watchlist
  expansion invalidated that premise: 28 workday boards, 14,902 postings, every one
  paying a detail GET *before* `title_filter` ever ran.

  The exclusion's underlying risk is narrower than the exclusion was. A workday list
  stub carries no GUID (`parse_job` reads `external_id` from the **detail** payload),
  so a *stored* stub keys on `jobReqId` and a later hydration inserts a second row
  under the GUID. That risk belongs entirely to the `discard` verdict, which stores an
  un-hydrated row. `drop` stores nothing at all, so it has no id to reconcile. The
  gate therefore honours **only** `drop`; `discard` and every unrecognised verdict
  fall through and hydrate exactly as before (also the fail-open path — a broken
  predicate can cost requests, never postings).

  New `workday.parse_stub` builds the title/location shape the gate reads and
  deliberately omits `external_id`, so it is unstorable by construction. Measured
  across the live 28-board watchlist: **14,902 → 6,703 detail calls per run (-55%)**
  from `title_filter`/`title_exclude` alone.

- **`workday` age-gating: the stub's relative prose date now feeds `max_age_days`.**
  A workday list stub's only date is prose (`"Posted 30+ Days Ago"`), so the gate
  above could not drop by age. `parse_stub` now dates that prose against the injected
  `now` — `posted_at = now - age` — so a stale stub is dropped before its detail GET
  too. Only the confident English `"N[+] Days Ago"` form is parsed, and the number is
  treated as a **lower bound** on age (`"30+"` → at least 30); `"Today"`/`"Yesterday"`
  and any other locale or wording leave `posted_at` None, which the age filter keeps —
  so a mis-parse can never silently drop a good posting. `now` reaches the adapter
  through the same `keep`-gate call path (`run_fetch` → `fetch` → `parse_stub`); which
  sources take it is declared by the fetch layer (`STUB_GATE_NOW_SOURCES`), so the
  orchestration layer selects by membership rather than naming a board. The reduction
  beyond the -55% is unmeasured and depends on `max_age_days` config (PROGRESS).

### Documentation

- **The `.agents/skills` symlink is verified, and it turns out to be load-bearing.** It
  shipped 2026-07-25 marked unverified, with the recorded guess that Codex would *not*
  follow a symlinked skills directory — most directory walkers don't (Rust
  `walkdir`/`ignore`, Python `glob('**')`, Node `readdir({recursive:true})`). Three
  `git archive HEAD` checkouts, `codex exec --sandbox read-only` in each, differing only
  in which directory exists: with the symlink all three repo skills load (resolved to
  their real `.claude/skills/...` paths); with `.agents/` removed and `.claude/skills/`
  intact **none** load; with neither, none. So Codex follows the link *and* never reads
  `.claude/skills` on its own — deleting the link silently costs a Codex session every
  repo skill. `codex-cli 0.144.5`; other agents remain untested and `AGENTS.md` says so.
  **Asking the agent is not the test:** Codex gave three inconsistent answers across
  runs and, in the checkout with no skills at all, confidently named all three — it was
  reciting `AGENTS.md`'s own "Current skills:" line out of its context. The evidence is
  the session rollout's skills-registry block under `~/.codex/sessions/`. Closes track 4
  of provider-choice-and-onboarding, the last of its five.

- **Agent context slimmed, and the self-merge review contradiction resolved.** An audit
  against Anthropic's 2026-07-24 context-engineering guidance found `CLAUDE.md` paying
  for content a session can derive itself and, worse, carrying a rule that contradicted
  the one `c641849` had just added. `CLAUDE.md` §Agent conduct said subagents were
  "never to verify or re-read your own work" and that the verify gate takes "no
  self-review pass on top", while §Sessions and `DEVELOPMENT.md` §7 required a **fresh
  subagent review** before a session may merge its own PR; `DEVELOPMENT.md` §5 carried
  the same contradiction against §7 *within one file*. Both now scope the older rule
  rather than drop it: the §7 pre-merge review is a gate on **merging**, explicitly not
  a second verification of the change, and a skill invoking another skill is not
  delegation (which is what had forbidden `onboard-me` from handing each company to
  `onboard-board`). Cut alongside it: the repo map and `make` target list (derivable
  from `ls` and `make help`), indent rules (`.editorconfig` owns them), commit and
  branch conventions (`CONTRIBUTING.md` and branch protection own them), the git
  identity (`git config` owns it), a scope rule duplicating the harness system prompt,
  and an unpaired code fence that had been in the file since it was written.
  `CLAUDE.md` drops from 7,064 to 4,587 chars.

- **Doc reading is now progressive instead of mandatory.** `CLAUDE.md` opened by
  requiring every session to read `SPEC.md`, `PROGRESS.md`, `PRINCIPLES.md`, and
  `DEVELOPMENT.md` "before any substantive work" — about 57k tokens, charged equally to
  a typo fix and a scorer rewrite, while the same file elsewhere warned that those docs
  are "already large and every session reloads them". The only genuinely unconditional
  read is `PROGRESS.md`'s **"In flight"** section (~2.4k tokens), because skipping it is
  how two sessions collide on one branch; that stays a hard rule in `CLAUDE.md`. The
  rest became a `session-boot` skill holding the read order — claim, classify, then only
  the `SPEC` sections the change touches, `PRINCIPLES` on a fork, §5/§6 at the end.
  `onboard-me`'s SKILL.md split the same way: the profile-authoring rules, the
  `candidate:` field reference, and the résumé fallbacks moved to `references/`, leaving
  the structural contract (the six profile section headers, the `<w:t>` extraction rule)
  in the body where the evals depend on it.

- **Unattended long-run day captured as a committed runbook.** The next operational
  step — one unattended day that clears both of PR #7's merge blockers and puts a
  bounded, provenance-stamped slice of the ~3,985 unscored postings through the
  pipeline — lived only in a conversation, which is exactly the decision shape the
  cross-session handoff rule exists to prevent. Now
  `docs/superpowers/plans/2026-07-24-long-run-day-runbook.md`, with the five phases and
  their concrete commands, the message-bound quota math (including the ~150-message
  reserve that keeps a good scoring run from eating the gate budget), the branch it
  must run from (`feat/score-provenance-and-rescreen` — score anywhere else and ~1,500
  rows persist unstamped, permanently), the monitoring cadence, and an explicit
  **authority boundary** splitting what an agent may decide alone from what waits for
  the operator (the Stage 4 revert, any merge, editing the golden set, any code
  change). PROGRESS's "Do next" now points at it as the queue head, and its phase
  checkboxes are the run's live state for a session that picks it up mid-flight.

- **The strong-model-overturn decision resolved by measurement, not design.** That
  entry had said one free read-only query would unblock it; the query ran 2026-07-24.
  Of 3,262 discarded rows, `location` accounts for 94.0% and degree/clearance-*only*
  discards for 30 rows (0.9%) — under the entry's own "a couple of percent → just route
  them" threshold, so it drops from `M` (build a screen eval first) to `S` (route ~30
  rows to the paid scorer). The same number deflates the `screen.txt` eval-gate entry,
  whose clauses turn out to decide ~1.2% of discards. PROGRESS records both, plus the
  caveat that most of those 3,262 are fetch-time location kills, so degree/clearance is
  a larger share of *screen-stage* discards than 0.9%.

- **PROGRESS "In flight" reconciled with what actually merged.** PRs #4 and #5 are on
  `main` (#5 needed a CHANGELOG conflict resolution — `main`'s squash of #4 diverged
  from #5's copy of those commits). **PR #6 was based on `feat/workday-stub-gate`, not
  `main`**, so merging it landed there; that branch now sits 8 commits ahead of `main`
  with no PR of its own, and one PR closes the gap. The new
  `feat/score-provenance-and-rescreen` branch is recorded as queuing behind #7.

- **A branch/PR/merge protocol for sessions working as a team.** Sessions are the
  workers on this repo and share no memory — only the repo — but nothing wrote down how
  they should hand work between each other, and 2026-07-24 spent four merges paying for
  that. `DEVELOPMENT.md` gained **§7**: work is *claimed* by its `PROGRESS.md` In-flight
  entry rather than by the branch existing; each branch rule cites the incident that
  bought it (a PR that silently targeted another feature branch instead of `main`; a
  merge onto a local branch that was stale because `git fetch` updates remote-tracking
  refs, not local ones; the squash-divergence conflict every stacked PR hit, whose
  mechanical resolution would have re-opened an item that same branch shipped); and an
  **authority table** splits what a session decides alone (branch, commit, push, open a
  PR, record a defect) from what needs the operator (**merging to `main`**, force-pushes,
  releases, reverting another session's work, anything spending money or quota) — with
  the note that "just merge" authorizes *that* merge, not a standing one. A session may
  merge **its own** green PR, but only behind a **fresh-subagent review**: an author
  cannot review its own diff (it re-reads its intent and checks the code against the
  plan, rather than checking the plan), so the reviewer gets the diff and the spec and
  explicitly *not* the working session's reasoning, and any finding that survives
  verification blocks the merge. CI green is not a review. `CLAUDE.md`
  carries the short form. **Deliberately rejected: GitHub issues as the queue** —
  `PROGRESS.md` already is one, in-repo and greppable, and a second list would drift.

- **Agent protocol retuned for Claude Opus 5, now the repo's dev model.** The rail was
  written against older models and carried two assumptions that no longer hold. First,
  DEVELOPMENT.md's closing hint routed design work to "the strongest model available"
  and maintenance to "smaller ones" — on Opus 5 the dial is **effort**, not model size
  (`xhigh` for design and multi-file work, `low`/`medium` for maintenance, docs, and
  review). Second, nothing capped the behaviors this model does on its own: it
  self-verifies, delegates, and writes long. So §5 now states that the evidence table
  *is* the verification step (no self-review pass, no subagent to double-check own
  work), §6 and a new `CLAUDE.md` "Agent conduct" block calibrate doc length against
  the three files every session reloads, and the same block caps delegation and pins
  scope to the ask. The kickoff template gained the matching scope line.

- **PRINCIPLES gained "the four kinds of uncertainty" — "err toward keep" is one row,
  not the whole rule.** The bias was stated everywhere as a single rule, but the code
  deliberately does not apply it uniformly: `_normalize_score` raises on a missing score
  (buried as 0 it would silently drop the posting out of notification),
  `_normalize_assessment` raises on an out-of-enum verdict (they drive the seniority
  floor and the ranking), and the codex fit backend raises the **whole batch** on a
  missing, duplicate or unknown `job_ref`. Each carried a local comment; nothing stated
  the general rule behind them, so an agent reading only "err toward keep" had a live
  licence to soften them into defaults. Now a table — candidate opportunity **KEEP** ·
  data integrity **FAIL LOUD** · systemic configuration **CIRCUIT BREAK** · delivery
  **RETRY** — with principle 3 itself scoped to opportunity uncertainty, and a pointer
  from `CLAUDE.md`. It earns its place because **every one of the seven defects found
  probing this pipeline on 2026-07-23 is one cell treated as another.**

- **README reordered for a first-time reader instead of a reviewer.** The landing
  page led with the tech stack and a 14-line bullet that carried the entire pipeline,
  Codex-vs-Claude billing, Telegram, and the no-auto-apply promise in one breath, then
  pointed at the authoritative spec above the fold. It now opens with the five-step
  flow, states who it's for and what it deliberately doesn't do (no auto-apply, no
  employer-side ATS, no login/CAPTCHA circumvention), splits Features into
  Discover/Screen/Score/Track, and offers the tracker-only and full-pipeline paths
  separately with their prerequisites named — deferring to `SETUP.md` rather than
  dropping the reader into SPEC §12. Adapter counts are now an explicit source list
  instead of "and 6 more", so the 11/13/watchlist-capable split reads without
  arithmetic. No behavior change.

- **Docs audit — drift corrected and duplication collapsed.** Fixed every claim that
  had fallen out of step with the code: the adapter count (11 platform adapters +
  custom/browser recipe executors, of which 11 are watchlist-capable — the old "9 / 11
  total" silently dropped the feed-only oracle/jobvite), `SECURITY.md`'s supported
  branch (`main`, not the deleted `master`/`dev`) and spec pointer (§6/§11, not §3/§4),
  `CONTRIBUTING.md`'s CI trigger (PRs + pushes to `main` + nightly — *not* every push)
  and the tracked-resume-template list, `CLAUDE.md`'s repo map (`feed/`,
  `check_privacy.mjs`, `SETUP.md` is no longer a stub) and command list (adds
  `test-integration` / `check-privacy`; `make up` is the web stack, not the worker),
  and the `docker compose up` goal in SPEC §4, which claimed a one-command stack the
  native worker never belonged to. Renamed the leftover "ATS" titles in SPEC, PROGRESS,
  and the Makefile to Job Matchbook. `PRINCIPLES.md` #4 now names the hosted scorer
  generically (Codex is the default, not Claude) and #7 records Playwright as shipped
  rather than planned.
- **One home per fact.** `SECURITY.md`'s accepted-risk list and `README.md`'s 25-row
  feature-status table were second copies of `SPEC.md` §11 and §9; both now point at
  the spec, and the `next@14` advisory writeup moved into §11 so nothing was lost.
  Deleted `docs/pipeline-design.md` (a pointer stub — the original is in git history)
  and trimmed `docs/SETUP.md`'s Path B, which restated SPEC §12's numbered steps.
- **`apps/worker/quant_job_boards.txt` untracked.** The file's own legend defines
  `[x]` as "added to `apps/worker/config.yaml` AND verified live", and 43 lines carry
  it — so the tracked copy disclosed which companies the operator is personally
  tracking (65 of the 73 names/slugs in the gitignored `config.yaml`). Now gitignored,
  with a matching deny rule + self-test case in `tools/check_privacy.mjs` so it cannot
  return via `git add -f`. Also deleted `docs/images/status-funnel.png`, orphaned when
  `charts-row.png` replaced it. A credential sweep (Telegram/Anthropic/OpenAI/GitHub/AWS
  /private-key patterns) and an 8-word-shingle comparison of the real résumé and
  `personal_profile.txt` against every tracked file both came back clean.
- **Project-level Claude Code config.** `.claude/settings.json` (read-only permission
  allowlist) plus `.claude/hooks/guard-privacy.mjs`, a `PreToolUse` hook that blocks
  `git commit` whenever `tools/check_privacy.mjs` reports a tracked private file —
  CI only catches such a leak after it is already pushed.
- **Design-spec statuses are current again.** Twelve specs under
  `docs/superpowers/specs/` still read "ready to implement" / "not yet built" for work
  that shipped; each now carries its ship date. `DEVELOPMENT.md` §6 adds closing the
  spec to the same-commit doc rule, since §2 treats that header as the license to build.

## [1.0.0] — 2026-07-22

*Milestone:* on **2026-07-13** the full `fetch → screen → score → notify` pipeline ran
against live services for the first time — one cold pass over 39 boards → **1169**
postings fetched, **~45%** screened out (internship/location/visa), **642** fit-scored
with zero failures, matches delivered to Telegram.

### Repository

- **Renamed to Job Matchbook (`job-matchbook`) and published.** The repo went public
  under a product name instead of `personal-ats`, with the About description and topics
  filled in. *match* = the worker (screen + fit score), *book* = the tracker (the kept
  record). Code identifiers (`ats_worker`, `ats-web`, `apps/`) are deliberately unchanged.
- **`dev` + `master` collapsed into a single `main`.** `master` was a strict ancestor of
  `dev`, so the 274-commit lag closed as a fast-forward with no merge commit and no
  history rewritten. `main` is now the only long-lived branch: substantive work lands as
  a squash-merged PR with CI green, small doc fixes go direct, and the branch is
  protected (required `Web` + `Worker` checks, linear history, no force-push or
  deletion). `CONTRIBUTING.md` and `DEVELOPMENT.md` §6 document the flow; design and
  rationale in `docs/superpowers/specs/2026-07-21-repo-workflow-design.md`.

### Security

- **Watchlist slug host-safety check (closes a SPEC §11 residual).** `phenom` and
  `workday` pack a hostname into the slug, and the slug charset check
  (`[A-Za-z0-9._/-]`) can't distinguish a careers hostname from an internal IP
  literal — so `phenom` slugs like `127.0.0.1/x` or `169.254.169.254/x` reached the
  fetch. Both adapters now run the built host through `util.is_safe_public_url` in
  `_parts` and raise `ValueError` instead. `workday`'s check is belt-and-braces (its
  `.myworkdayjobs.com` suffix is hardcoded today) and guards the built URL so it
  holds if the slug charset ever loosens.
- **`npm audit fix` (no `--force`) clears the `defu`/`effect` Prisma-toolchain
  advisories.** `defu` <=6.1.4 (prototype pollution via `__proto__` in a defaults
  argument) and `effect` <3.20.0 (`AsyncLocalStorage` context loss/contamination
  under concurrent RPC load — pulled in transitively via `@prisma/config` →
  `prisma`) both had non-breaking fixes: defu 6.1.4→6.1.7, effect 3.18.4→3.21.0,
  and `prisma`/`@prisma/config` took a same-major patch bump (6.19.2→6.19.3) to
  pick up the new `effect`. `package.json` is unchanged; only the lockfile moved.
  `npm audit --omit=dev` went from 6 advisories (1 moderate, 5 high) to 2 (1
  moderate, 1 high). The remaining two — `next@14.2.35`'s high advisories and
  the `postcss` moderate bundled with it — require the `next@16` major and are
  an accepted risk for this release (kept off `--force`; documented in the
  shipped `SECURITY.md`'s accepted-risk list — see "Community health files"
  below).
- **`add_watched.py` (onboard-board) now validates the slug charset before writing the
  watchlist.** The script derives slugs from scraped, untrusted careers pages and wrote
  `args.slug` straight to `db.import_watchlist` with no check — a third watchlist write
  boundary the earlier slug guard missed (the web `actions.ts` and worker `config.py`
  boundaries both validate). Now calls `config._valid_slug` right after the source check,
  before the recipe load / DB-exists check / DB write, closing the host-injection SSRF gap
  at all three boundaries.
- **Redirect-following SSRF closed on the feed/custom paths; browser path's data-return
  harm closed, one residual GET remains.** `requests` (default `allow_redirects=True`)
  and Playwright's `page.goto` both follow 30x redirects, so a public URL that passed
  `is_safe_public_url`'s initial check could still 302 into an internal target (e.g.
  `169.254.169.254`, `localhost:11434`) — the first-hop-only guard missed it. A new
  `util.get_redirect_safe` follows redirects manually, re-validating **every hop** with
  `is_safe_public_url` before it is requested (so an internal host is never contacted),
  and is now used by `feed/embedded_gh.resolve_embedded` (attacker-controllable:
  Simplify feed data) and `fetch/custom._request` (operator-authored recipe URLs) — for
  these two paths the internal host is never contacted, full stop. `fetch/browser.py`
  adds a Playwright route interceptor (`_block_unsafe_navigation`, registered via
  `page.route("**/*", ...)` right after page creation) that blocks internal
  *subresources* (img/css/xhr) the rendered page issues, plus a post-`page.goto`
  check in `render()` on the *landed* `page.url` that discards the response when it's
  non-public. That combination closes the *data-return* harm (an internal target's
  body never reaches a posting's description) but **not** the request itself: per
  Playwright's docs the route handler fires only for a navigation's initial URL, so a
  3xx redirect is followed by Chromium without re-invoking the interceptor — a single
  read-only GET to the internal target still fires before `render()` discards the
  response. Browser sources are gated off the default cycle, which bounds this residual.

- **Validate watchlist slug structure at the web + config write boundaries.** Both
  `addWatchedCompany` (web) and `_parse_companies` (worker `config.py`) now reject a
  `slug` outside `[A-Za-z0-9._/-]` or containing `..`/leading-trailing-doubled `/` — the
  slug is interpolated straight into a fetch URL host/path by the board adapters, so this
  blocks host-injection metacharacters (`@ : ? # % \` and whitespace) while still allowing
  legitimate multi-part slugs (workday `tenant/dc/site`, phenom `host/domain`).
- **CSV export prefixes formula-lead cells (= + - @) with `'` to block spreadsheet formula injection.** Cells whose first character is a character a spreadsheet may treat as a formula lead are now prefixed with a single quote before quote-wrapping, so Excel and Sheets render them as literal text instead of executing formulas.
- **Web UI is published on loopback only (`127.0.0.1:3000`).** The Compose port bind
  was `0.0.0.0:3000`, exposing the unauthenticated server actions to any LAN peer;
  it now binds `127.0.0.1` (single-user localhost, no-auth is a non-goal). (SPEC §6/§11.)
- **Removed real résumé + `config.yaml` from git history.** `apps/worker/resume/resume.txt`
  and the real `config.yaml` (committed 2026-06-05, untracked 2026-06-08) were purged from
  all history with `git filter-repo` and force-pushed; the repo was also made private as
  immediate containment. (SPEC §3/§11, Privacy-first.)
- **Telegram bot token is scrubbed from recorded/printed notify errors.** A `requests`
  failure embeds the full Telegram URL (with the token) in its exception text; `run_notify`
  now redacts the token to `***` before writing `job_postings.pipeline_error` (shown in the
  web Failed bucket) or printing it.
- **Bump Next.js 14.2.0 → 14.2.35 (CVE-2024-56332 server-actions DoS).**
- **Health probe 503 returns a generic message; error detail logged server-side only.**
  The `/api/health` endpoint was leaking the raw error message (e.g. `SQLITE_CANTOPEN`) in
  the 503 response body; this could reveal internal paths and driver strings to clients.
  The response now returns a generic `{ status: 'error', error: 'database unreachable' }`,
  while the full error is logged server-side only via `console.error()`. The autoheal
  sidecar keys on the status code, not the body, so the change is transparent to monitoring.
- **Job-posting links pass through safeHref (http/https only) to block javascript:/data: URLs in scraped job_url.**
  Untrusted scraper output (job_url) is rendered in `<a href>` tags; malicious javascript: and
  data: schemes execute on click. The new `safeHref` utility allows only http(s) schemes, blocking
  XSS via scraped URLs. Applied to `DiscoveredJobsTable` and `JobDetailModal` link hrefs.
- **`db._update` validates SET columns against an allowlist.** Defense-in-depth: the worker's
  shared `_update` helper builds its SQL `SET` clause from dict keys; a new `_UPDATABLE_COLUMNS`
  frozenset (`score`, `score_detail`, `pipeline_status`, `pipeline_error`, `updated_at` — the exact
  union of what `save_score`/`mark_notified` pass today) now rejects any other key with an explicit
  `ValueError` before it can reach the SQL string, guarding against a future caller passing an
  attacker-influenced key.
- **promotion-suggestions query binds source list as params instead of string interpolation.**
  `promotion-actions.ts`'s `SUGGESTIONS_SQL` interpolated `VALID_SOURCES` directly into the
  `IN (...)` clause (safe only while the list stays a compile-time constant); it now binds a
  `?` placeholder per source and passes `VALID_SOURCES` as positional `$queryRawUnsafe` args,
  removing the interpolation seam entirely.
- Add X-Frame-Options/X-Content-Type-Options/Referrer-Policy/CSP response headers.
- Server actions gate status/category to the constants sets and clamp page/size.
- **Embedded-greenhouse resolver refuses non-public/non-http(s) fetch targets.** New
  `util.is_safe_public_url` (pure, no DNS) rejects `localhost` and private/loopback/
  link-local/reserved IP literals (incl. the `169.254.169.254` metadata endpoint) and
  non-http(s) schemes; `feed/embedded_gh.py`'s `resolve_embedded` checks it before any
  HTTP GET, so a malicious Simplify-feed listing can no longer make the worker fetch an
  internal target.
- **`custom` and `browser` recipe executors validate `recipe.url` against the SSRF guard before fetching.** Both `fetch()` functions now call `is_safe_public_url()` as their first statement (before the lazy Playwright import in `browser`), blocking non-http(s) schemes and private/loopback/link-local/reserved IP literals including legacy IPv4 notations.
- **`browser` executor also guards the per-posting detail URL and the pagination URL, not just `recipe.url`.** The detail href (`p.get(url_field)`) is scraped from third-party board listing HTML, not operator-authored — a malicious/compromised board could otherwise embed an internal target (e.g. the cloud metadata IP) as a job's href and have headless Chromium fetch it, scraping the response into `description` (a data-return SSRF). `fetch()` now runs `is_safe_public_url()` on that URL before rendering and skips it (posting kept, description-less) when unsafe; the operator-authored pagination URL (`page.template.format(n=n)`) gets the same check and **raises** on an unsafe value (symmetric with `recipe.url` — the board is logged + skipped, not silently truncated to page 1). This blocks the internal-IP-*literal* payload; bare internal hostnames (`metadata.google.internal`) and redirect-to-internal remain the documented accepted-residual of the pure, no-DNS guard (PROGRESS). Both guard paths are now exercised by a fake `sync_playwright` (no Chromium, runs in CI).
- **Codex usage capture only deletes an unambiguous rollout and cleans up on failure.**
  `_capture_usage` now gathers every session rollout newer than the pre-call mtime mark
  and deletes the newest one only when it's the *sole* newer rollout — zero or several
  means a concurrent codex session shares the window, so deletion is skipped and nothing
  is removed, closing the risk of nuking another session's history. `make_codex_scorer`'s
  `fit()` also moves the capture call into a `finally` around the `codex exec` subprocess
  call + exit-code check + result read, so the résumé-bearing rollout (written because
  capturing drops `--ephemeral`) is reaped even when the exec fails, instead of leaking
  the full résumé+profile+JD prompt onto disk.
- **Pin CI actions and the web Docker base image by SHA digest.** All 10 `uses:` steps
  in `.github/workflows/ci.yml` (`checkout`, `setup-node`, `setup-python`, `cache`,
  `upload-artifact`) and `apps/web/Dockerfile`'s `FROM node:20-alpine` now resolve to an
  immutable commit/image digest (with a `# vN` / image-tag comment so renovate/dependabot
  can still bump them), closing the floating-tag supply-chain gap tracked in PROGRESS.
- **Worker `main()` only merges the six argparse-read config keys from `.env` into
  `os.environ`, no longer every key.** The previous unconditional merge promoted secrets
  (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `ANTHROPIC_API_KEY`) into `os.environ`, which
  are then inherited by any subprocess spawned without an explicit `env=` — the default
  codex fit-score backend's `subprocess.run` call (`score/backends_codex.py`), handing the
  Telegram bot token and Anthropic API key to the third-party `codex` CLI (and anything
  reading `/proc/<pid>/environ`). Every secret consumer already reads the in-process `env`
  dict (`run_once(..., env=env)` / `make_scorer`), never `os.environ`, so the secrets remain
  fully plumbed without being promoted.


### Added

- **Dead-link sweep (`pipeline.run_expire`).** Each pass re-fetches up to 50 live
  (`scored`/`notified`) postings from **detail sources** — the ones with a real per-job
  endpoint — least-recently-updated first, and marks the ones the board answers 404/410
  for as `pipeline_status='expired'` (new terminal status; drops out of the live
  Discovered buckets like `removed`). Every other outcome — timeout, 403 bot wall, 5xx,
  a `None` from the adapter — leaves the row live, because wrongly expiring a match costs
  a job while a missed dead link costs one stale row. A successful check rewrites
  `updated_at`, which is the entire queue-rotation mechanism (no new column). Runs after
  fetch/feed, before retry.
- **Privacy guard (`tools/check_privacy.mjs`, `make check-privacy`, CI).** Fails if git
  *tracks* any private file — `.env`, `config.yaml`, `db/` or any `*.db`,
  `apps/worker/resume/` (bar `README.md` / `*.example`), `apps/worker/eval/`, `resumes/`.
  `.gitignore` only guards the default path; this catches `git add -f`, a loosened ignore
  rule, or a file committed before its rule existed. Path deny-list, no content scan;
  `--self-test` pins the allow/deny regexes and CI runs it alongside the schema-drift guard.

- **User-configurable job categories (general-purpose pivot).** The application-category
  vocabulary is no longer a fixed quant/SWE enum — it's chosen per user and stored in a new
  `app_settings` table (key `categories`, JSON value). A first-run modal prompts new users to
  pick their own categories; a header **Categories** button edits them anytime; the Add form,
  Mark-Applied dialog, table filter, and donut all read the chosen list. `getCategories` /
  `setCategories` server actions back it. Categories are now **free-form labels** (the dropdown
  supplies the vocabulary), so the old "coerce an unknown category to Others" behavior is gone —
  only a blank value falls back to `Others`.
- **`personal_profile.txt.example` + docs.** A persona-neutral profile template, plus
  documentation in `apps/worker/resume/README.md` of the TARGET / ANTI-TARGET / STAGE structure
  the scorer's domain verdict reads (previously only in `SPEC.md`).
- **`onboard-me` skill — full guided setup.** A conversational, adaptive first-time
  onboarding: one interview (step-by-step for a bare "onboard me", or straight to writing when
  the user front-loads details) that builds `personal_profile.txt` (STAGE / TARGET tiers /
  ANTI-TARGETS / POSITIONING / INTERESTS / CAVEATS, with explicit rules keeping it
  résumé-backed — interests never inflate a top target, anti-targets scoped so they don't sink
  wanted roles), ingests the résumé into `resume/resume.txt` (`.txt`/PDF/`.docx`, no new
  dependency), sets the DB categories (bundled `set_categories.py`), fills the `config.yaml`
  `candidate` block, seeds a starter watchlist (delegated to the `onboard-board` skill), guides
  `.env`/prereqs (verify, never fabricate secrets), and ends on `python -m ats_worker.run
  --once`. Steps are ordered-but-independent — a narrow ask ("just set my categories") does one
  step and stops. `score.txt` is never touched — generality lives in the profile. Validated with
  a skill-creator eval suite (`.claude/skills/onboard-me/evals/`).
- **Fetch-time filtering (watchlist path).** Two global `config.yaml` knobs cut
  local-LLM volume before any model runs: `max_age_days` drops postings whose
  `posted_at` is older than N days (dateless boards kept; `0` = off), and
  `title_exclude` drops titles containing any listed keyword (the negative
  complement of `title_filter`). The deterministic intern/location screen gates now
  also run **at fetch** (`deterministic_screen`), so a location/intern miss is
  recorded `discarded` — visible in the Discovered "Discarded" bucket with its reason —
  **without** an Ollama call, instead of after it. No schema change. (Phase 1 of
  `docs/superpowers/specs/2026-07-20-fetch-time-filtering-design.md`; per-board rules
  remain future work in PROGRESS.)

- Index on `status_history.application_id`.
- Schema-drift guard now also checks column nullability (pytest guard).
- **Cross-service drift guard for board-source allowlists + low-context threshold.**
- **`browser` recipe executor (headless Chromium, isolated + opt-in).** The universal
  last-resort fetcher (`fetch/browser.py`) for boards plain HTTP can't reach — a Playwright
  Chromium renders the page and CSS selectors extract from the rendered DOM: `item` + `fields`
  (selector or `{selector, attr, extract}`), `url`-template pagination, and an optional per-role
  `detail` enrich. Same recipe idea as `custom`, so a board stays a data row. **Cloudflare
  handling:** a realistic UA + viewport + `--disable-blink-features=AutomationControlled` and
  *waiting for the `item` selector* (not a fixed sleep) lets the "Just a moment" JS interstitial
  auto-clear for the listing — the default headless-shell fingerprint otherwise gets stuck (0
  cards). Cloudflare still re-challenges rapid deep-link navigations, so per-role `detail` pages on
  a walled board come back description-less; a **circuit-breaker bails detail enrichment after 3
  straight empties** (postings still ship with title/location/url; self-heals if the wall relaxes).
  **Kept off the pure-`requests` core**: Playwright is lazy-imported inside `fetch()` and lives in a
  new `requirements-browser.txt` (the repo has no pyproject extras); a missing extra raises a clear
  install hint; and `browser` rows are gated off the default cycle by `enable_browser_sources`
  (default off, filtered with a log in `run_once`) — a normal run never imports Chromium. First
  members: Citadel Securities + Citadel (Cloudflare) and Renaissance (Struts, JS-rendered). Pure
  `parse_jobs`/`apply_detail` fixture-tested against live-captured Citadel/Renaissance HTML; the
  browser-driving `fetch` is `# pragma: no cover` glue. (Board-scraper expansion, phase 4.)
- **`custom` recipe executor (declarative, plain-HTTP fetch).** A generic executor
  (`fetch/custom.py` + shared `fetch/_recipe.py`) driven by a JSON **recipe** stored on the
  watchlist row — no per-site code, so adding a board stays a data row. Modes: `json` (GET/POST)
  and `next-data` (extract the `__NEXT_DATA__` blob, then treat as JSON); pagination
  `offset`/`page`/`none`; an optional `item_path` (omit for a bare root-level JSON array, e.g. Jane
  Street); a `fields` map with dotted paths (list-indexing, e.g. `office.0.name`),
  `url` templates, list-concat descriptions, and a tolerant date normalizer (ISO / "Month D,
  YYYY" / epoch s|ms). Schema: a nullable `recipe` column on `watched_companies` (Prisma-owned,
  mirrored in the drift fixture); `config` requires a recipe for `RECIPE_SOURCES` (`custom`,
  `browser`); the dispatcher routes `recipe` only to those executors; the web add-company form
  gains a recipe JSON field (parsed + required for recipe sources). Verified against live-captured
  Amazon / TikTok / DE&nbsp;Shaw fixtures. (Board-scraper expansion, phase 2.)
- **iCIMS + Phenom board adapters (plain HTTP, watchlist-capable).** Two new per-board
  sources, no browser. **iCIMS** (`slug` = careers subdomain, e.g. `careers-sig`) GETs
  `{slug}.icims.com/jobs/search?in_iframe=1&pr={n}` and parses the server-rendered job cards
  with BeautifulSoup, paginating `pr` until a page yields no new ids. **Phenom** (`slug` packs
  `{host}/{domain}`, e.g. `apply.careers.microsoft.com/microsoft.com`) pages
  `/api/pcsx/search` by `start` against `data.count`, then hydrates each posting's description
  via one `/api/pcsx/position_details?…&position_id={id}` call (a failed detail keeps the
  posting, description-less). Both emit the canonical 8-field posting dict, registered in
  `fetch.ADAPTERS` + `config.VALID_SOURCES` (and web `constants.ts`); fixtures captured live.
  Adds `beautifulsoup4` to the worker deps. (Board-scraper expansion, phase 1.)
- **Codex quota usage bar (web + worker).** The `codex` fit-score backend now captures
  its own quota usage off each scoring call: it reads codex's `/status` accounting
  (`used_percent`, `resets_at`, `window_minutes`, `plan_type`) from the **session rollout**
  the scoring call writes — for **free** (rides the scoring message, no probe; best-effort,
  never breaks a score) — and writes a latest-wins `codex_usage.json` snapshot in the
  shared db dir. (`codex exec --json` stdout carries only thread/turn/item events, **not**
  `rate_limits` — verified on 0.144.5 — and `--ephemeral` suppresses the rollout, so when
  capturing the scorer drops `--ephemeral`, reads the rollout it just wrote, then deletes
  it; assumes sequential scoring.) A new `app/api/codex-usage/route.ts` serves it (adds
  `as_of` from the file mtime; empty state, not an error, before the first pass) and a
  `CodexUsageBar` renders one bar per limit — `used_percent`, "resets in Nd Hh", "as of" —
  on the Discovered Jobs view. It reflects the **last scoring call**, not a live reading:
  a fresh "now" reading would cost a quota message, the exact resource being tracked.
  Capture runs only on the production `run_once` path (a `usage_path` is set), so the
  eval/test path keeps its byte-identical `--ephemeral` gated call. Replaces the parked
  "message-quota usage tracker" plan: the
  observed binding limit is **weekly** (`window_minutes=10080`), not the assumed rolling
  5-hour window, and codex reports usage itself (via `rate_limits`; the bar also renders a
  `secondary` limit if one appears), so no homegrown call-counter or exit-1 stderr
  fingerprinting is needed. Storage is a single shared-mount file (no Prisma schema
  change). (SPEC §7.1, §7.2; design `docs/superpowers/specs/2026-07-17-codex-quota-bar-design.md`.)

- **Drift probe (`tools/score_eval.py --drift-probe`) — answers whether the batched
  verdict drift is context bleed or draw noise. It's bleed, and it scales with batch
  size.** The `--batched` guard draws each row once per pass, so it structurally cannot
  tell "batch-mates corrupted this verdict" from "this JD is a coin-flip on any re-draw"
  — every drift row was `adjacent`-domain borderline, consistent with either. The probe
  re-draws the 4 drift rows **K=3×** at one batch size per run (`CODEX_BATCH_SIZE`; `1` =
  single/probe-rows-only, `>1` = batched over the **whole** golden set so probe rows keep
  their real batch-mates — scoring the 4 alone would replace the very context under test).
  **Run 2026-07-17 (`gpt-5.6-sol`, b=1/5/10, 36 calls, one window):** rows holding one
  verdict went **3/4 → 2/4 → 1/4**. **`batch_size=5` is not a safe middle ground** — it
  turns id 111 from stably *correct* (`match/adjacent` ×3 single) into stably **wrong**
  (`match/match` ×3), crossing the notify predicate; a confident wrong answer is worse
  than a flip. id 184 is stable in *both* modes at *different* values (noise can't do
  that), and id 132's **seniority** bleeds at b≥5 — so the corruption is **not** confined
  to `domain`. Batching stays parked at `batch_size=1` for good; the quota win is off the
  table via batching (SPEC §11, §13).

- **Low-context tab in Discovered Jobs.** Postings whose JD is too thin to screen/score
  with confidence now get their own bucket instead of being silently scored alongside
  confidently-parsed rows. Detection is *derived at query time* — no schema change, no
  worker change: a single raw `LENGTH(TRIM(description)) < LOW_CONTEXT_MAX_DESCRIPTION_LENGTH`
  query (new constant, default 200) yields the low-context id set, layered as `id IN` on
  the new `lowcontext` bucket and `id NOT IN` on Matched/Discarded/Failed so the buckets
  stay **mutually exclusive**. Scope is the scored/notified rows that actually received a
  fit score; disqualified/failed/applied/removed rows keep their own buckets. New tab in
  `DiscoveredJobsTable`, `JobBucket` gains `'lowcontext'`; tune via the one constant in
  `lib/constants.ts`. Covered by unit (`actions.test.ts`), integration
  (`actions.int.test.ts`, mutual-exclusivity assertion) and component
  (`DiscoveredJobsTable.test.tsx`) tests.
- **Tests for two untested CI blind spots.** (1) The chart-data aggregations
  `getStatusFlow` / `getTimelineData` / `getCategoryData` (`lib/actions.ts`, feeding the
  Sankey / heatmap / donut) now have integration coverage against the throwaway SQLite
  (`charts.int.test.ts`) — status-chain dedup + collapse, per-day `T`-split counts,
  `null`→`Others` bucketing. (2) The `/api/health` liveness probe now has a unit test
  (`health.test.ts`, `@jest-environment node`) asserting 200 on a reachable DB and 503
  when Prisma throws. `jest.setup.ts` is guarded (`typeof window !== 'undefined'`) so the
  shared jsdom setup is a no-op under node-env files.
- **Fit-score band-regression eval harness** (`apps/worker/tools/score_eval.py` +
  `make eval-score`). Read-only (opens the shared DB `mode=ro`, never writes DDL/DML),
  reuses the exact production scorer wiring (`load_resumes` →
  `make_claude_scorer("claude-sonnet-5")` → `score_fit` → `_normalize_score`), scores
  each row of a frozen hand-labeled golden set K=3× and judges the **majority
  keep/near/skip band** — not the noisy exact score — against the label in code. PASS =
  0 hard-invariant violations + ≥85% band agreement + <20% flip-rate over the gate rows;
  `marked` rows route to a flagged watch list, excluded from the gate. Uses `max_tokens=8192` +
  a per-draw retry so a truncated response (adaptive thinking overruns the prod 4096 cap
  and is *not* an SDK-retried transient) can't abort a paid run. Replaces the retired
  ad-hoc "edit prompt → paid re-score → eyeball 20 rows" loop; the golden labels
  (`apps/worker/eval/`) stay gitignored (real postings). Design:
  `docs/superpowers/specs/2026-07-15-fit-score-eval-harness-design.md`.

- **Multi-resume fit scoring.** The worker loads every `resume/*.txt` as a labeled
  resume version (plus optional `personal_profile.txt` context); one Claude call
  scores the best-fitting version and names it (`recommended_resume`, enum-constrained),
  surfaced in the Telegram alert and the job detail modal. Single-resume setups are
  unchanged. (`--resume` → `--resume-dir`.) **Validated live 2026-07-13:** first
  full production pass — two resume versions (`swe`, `quant_dev`) over a 642-posting
  cold run, zero scorer failures; `recommended_resume` confirmed in `score_detail`
  and the Telegram `Resume:` line. (Closes the last "unexercised live" gap in
  `docs/PROGRESS.md`.)
- **Development mechanism for AI sessions: `docs/PRINCIPLES.md` + `docs/DEVELOPMENT.md`.**
  PRINCIPLES captures the project's fourteen design principles (each with rationale,
  repo exemplar, and violation smell) plus the decision procedure (forks go to the
  user; rejected alternatives get recorded). DEVELOPMENT pins the six-step session
  rail — boot, task classification, design gate, implement, evidence-based verify
  gate, same-commit docs — with a session-kickoff prompt template. `CLAUDE.md` and
  SPEC §14 now point at both. Design spec:
  `docs/superpowers/specs/2026-07-09-dev-mechanism-design.md`.

- **Discovered Jobs: sort by Best match or Newest posted (new `posted_at`, captured
  from greenhouse/lever/ashby/workday); bulk Remove (terminal, hidden + worker-inert)
  on Matched & Discarded, bulk Reopen + "Remove all in view" on Discarded; Discarded
  reframed as a near-miss audit view (default 60–74); job titles link to the posting.**
- **Embedded-greenhouse feed resolution.** Companies that host greenhouse jobs on their
  own domain with `?gh_jid=` apply URLs now resolve: a new *enriching resolver*
  (`feed/embedded_gh.py`) fetches the company page, scrapes the greenhouse board token
  (`…/embed/job_board?for=<token>`), and yields `("greenhouse", token, gh_jid)` so the
  existing greenhouse adapter ingests it (dedups with direct greenhouse). It stays out
  of the pure `resolve_url`; `run_feed` calls it as an injected I/O fallback (wired only
  in `run.py`). Recovers the server-side-embed subset; JS-injected embeds return None and
  stay recorded on the unresolved board. Recon deferred the other two Tier-2 sources:
  iCIMS is bot-walled ("Human Verification") and ByteDance/TikTok exposes no clean API
  (JD only in fragile Next.js flight data) — both need a headless browser, so they're
  left recorded, not built.
- **Detail-fetch robustness (prep for Tier-2 scrapers).** Silently-broken scrapers are
  now made visible: a fetched detail posting is validated (non-empty
  `external_id`/`job_title`/`description`) before it counts, and any failed surfaced id
  (a raise, a `None`, or an invalid posting) is recorded in `feed_unresolved` as
  `detail_fetch_failed` — appearing on the existing unresolved board, grouped by host —
  instead of vanishing into `run_feed`'s swallowed per-listing exception. A detail source
  that resolves ids but keeps none also prints a one-line collapse warning. Source-agnostic
  (lives in `pipeline.run_feed`/`_detail_fetch`); no adapter changes, no schema change.
  Canary self-tests and proactive Telegram/banner alerting are deferred.
- **Feed coverage Tier 1 — Oracle / Workable / Jobvite + Greenhouse-EU host.** Lifts feed
  resolution from ~⅔ to ~78% of the filtered-active feed (measured against the live
  `listings.json`: 460 → ~300 unresolved). New: a **per-listing detail-fetch path** in
  `run_feed` (a source exposes `fetch_one` and is listed in `fetch.DETAIL_SOURCES`) for
  boards with no public list endpoint, alongside the existing per-board list adapters.
  Adapters: **Oracle Cloud HCM** (`recruitingCEJobRequisitionDetails`, +116, feed-only),
  **Jobvite** (schema.org JSON-LD, +14, feed-only), and **Workable** (widget list API,
  +7, watchlist-capable → added to `VALID_SOURCES`). One-line **Greenhouse EU host**
  (`job-boards.eu.greenhouse.io`) fix (+23). Feed-only sources can't be enumerated as a
  watchlist company, so they stay out of `VALID_SOURCES` and are excluded from promotion
  suggestions. Deferred (fragile scraping): iCIMS, embedded greenhouse, ByteDance/TikTok.
  Added a source coverage matrix to SPEC §7.1.
- **Feed coverage expansion + promotion suggestions + unresolved viewer.** Building on
  the discovery feed: (1) **Workday** feed resolution (the feed exposes the per-tenant
  `jobReqId`, matched as a substring of the board's `externalUrl` since the adapter keys
  on the GUID) and a new **SmartRecruiters** board adapter (two-step list+detail), lifting
  feed coverage from ~⅓ to ~⅔ of the filtered-active feed; (2) **promotion suggestions** —
  non-watchlisted companies whose feed-discovered postings repeatedly pass threshold
  (`tailored`/`notified`/`applied`) or get applied to are surfaced in the Watchlist tab
  with **Approve** (→ add to watchlist) / **Dismiss** (→ `promotion_dismissed`); (3) a
  read-only **Unresolved** tab grouping the `feed_unresolved` backlog by host + reason.
  Postings now carry a `company_slug` (set at ingest) so promotion grouping needs no URL
  re-parsing. Sources supported: six (added `smartrecruiters`).
- **Discovery feed (SimplifyJobs) + DB-backed watchlist.** A new opt-in feed path
  ingests the SimplifyJobs `New-Grad-Positions/listings.json` (a public GitHub data
  file, *not* a scraped board): it pre-filters cheaply on the feed's own metadata
  (`active`, `category` keep-list, explicit-no-`sponsorship`), resolves each apply
  URL back to its board `(source, slug, external_id)`, and **reuses the existing
  board adapters** to fetch the JD — keeping only the feed-surfaced postings so the
  score/tailor/notify pipeline runs unchanged. v1 resolves
  `lever`/`ashby`/`greenhouse`-direct (~⅓ of the filtered-active feed); the rest
  (Workday, SmartRecruiters, embedded-greenhouse, other ATSes) is recorded in a new
  `feed_unresolved` table as a prioritised backlog, never silently dropped. New
  worker package `ats_worker/feed/` (`simplify`/`prefilter`/`resolve`), pipeline
  stage `run_feed`, and an optional `feeds:` config block. (SPEC §5–§9.)
- **Watchlist moved into the database** (`watched_companies`) and is now managed in
  a new **Watchlist** tab in the web app (list / add / remove). The worker reads its
  watchlist from the DB and **auto-seeds it once** from `config.yaml`'s `companies:`
  when the table is empty (`--import-companies` forces a re-seed); `companies:` is
  now a one-time seed rather than the live source.
- Two more board adapters — **Workday** (CXS list + per-job detail; the `slug`
  packs `tenant/datacenter/site`) and **Pinpoint** — bringing supported sources
  to five.
- **Hard-constraint candidate screening**: an optional `candidate` block in
  `config.yaml` (years of experience, degree, work authorization, security
  clearance, locations, plus freeform dealbreakers). The local scorer screens each
  posting *semantically* and auto-discards conflicting roles, keeping the reason and
  per-requirement verdicts for the UI; a **Reopen** action reverses a discard.
- Integration test tiers (worker `run_once` over a temp SQLite; web Server Actions
  over a real throwaway Prisma DB) and a **Playwright** end-to-end suite.
- **Container self-healing for the WSL2 stale-bind-mount failure.** A new `GET
  /api/health` route opens the DB (`SELECT 1`) behind a Docker `healthcheck`, and an
  **`autoheal`** sidecar restarts `ats-web` whenever Docker marks it unhealthy —
  recovering from the `SQLITE_CANTOPEN` (Error code 14) a stale bind mount causes
  after the WSL2 VM suspends/resumes. (SPEC §6.)
- **`make seed-dev`** (`apps/web/prisma/seed-dev.mjs`) — appends a realistic spread
  of sample applications (varied statuses, categories, dates, and `status_history`
  trails) to the local DB for populating the dashboard. Unlike the e2e fixture it
  **never clears** existing rows, so it is safe to run against a DB holding real
  worker `job_postings`.
- **Auto-retry of `failed` postings, attempts-capped.** A new pipeline stage
  `run_retry` (`ats_worker/pipeline.py`, run before `run_score`) requeues every
  `failed` row back to `new` while its cumulative `attempts` — a single counter
  shared across score **and** notify failures — stays under `RETRY_MAX_ATTEMPTS`
  (3, mirroring `NOTIFY_MAX_ATTEMPTS`): one bulk `db.requeue_failed` UPDATE, no
  per-item loop needed. A requeued row re-runs the full screen+fit this same pass;
  a row already parked by `run_notify`'s exhausted retries reads `attempts >= 3`
  and never requeues, so `failed` stays terminal for that path. Persistent
  failures requeue-fail-repark each pass until the 3rd cumulative failure parks
  the row for good — a hard ceiling of 3 total failures per row. `db.save_score`
  now also clears `pipeline_error` on a successful (re-)score, so a recovering
  row doesn't carry a stale error string (mirrors `mark_notified`'s existing
  clear on the notify side).
- **Community health files.** `CODE_OF_CONDUCT.md` (Contributor Covenant v2.1,
  reports via this repo's issue tracker — no personal contact info), `SECURITY.md`
  (single-user/loopback threat model, GitHub Security Advisories reporting flow,
  and the accepted-risk list: `next`/bundled `postcss` advisories pending the
  `next@16` major, plus pointers to the `autoheal` Docker-socket and SSRF-guard
  items already tracked in `PROGRESS.md`), and `.github/ISSUE_TEMPLATE/`
  (`bug_report.md`, `feature_request.md`).


### Changed

- **Worker config rejects unknown keys instead of silently ignoring them.**
  `load_config` now fails loud on any unrecognised top-level or `candidate` key
  (allowed keys are derived from the dataclass fields, so the guard can't drift from
  the schema). Previously a stale or mistyped field — notably the retired `threshold`
  and the never-read `candidate.years_experience` — was accepted and quietly did
  nothing, so tuning it changed no behaviour. The shipped `config.yaml` dropped both
  dead keys. Mirrors the existing `filters` migration guard.
- **Phenom boards skip the detail fetch for postings the deterministic gates already
  reject.** `phenom` is a two-step adapter — a paged search, then ONE detail GET per
  position for the description — and every filter used to run *after* the whole board
  was hydrated. The search stub already carries the title and location, which is
  everything `title_filter` / `title_exclude` / `max_age_days` and the intern/location
  gates read, so `run_fetch` now hands `phenom.fetch` a `keep` predicate that decides
  from the stub: a title/age miss is dropped, an intern/location miss is recorded
  un-hydrated, and only survivors cost a detail GET. Measured on the live Microsoft
  board (1,580 postings): **1,580 → ~458 detail GETs, −71%**. Statuses and
  `score_detail` are unchanged; a stub-gated discard simply has an empty
  `description` (and `ON CONFLICT DO NOTHING` means it is never back-filled). The
  predicate fails open — any unrecognised verdict hydrates. Other adapters are
  untouched; `workday` is deliberately not gated (its list stub carries no GUID).

  **Decided against, in the same pass** (recorded here so neither is re-proposed;
  full numbers and rejected alternatives in
  `docs/superpowers/specs/2026-07-21-stub-gate-design.md`):
  - **Per-board fetch settings.** Phase 2 was originally specced as per-board
    keep-rules — a `filters` JSON column on `watched_companies` plus a Watchlist
    editor. Measurement killed it: the only board large enough to matter is
    Microsoft/`phenom` (1,580 postings), its cost is the per-position detail GET,
    and stub-gating cuts that to ~458 using the *existing* global filters. The
    source-side params the column would have carried reach only 369 — for a schema
    column, a UI editor and `onboard-board` capture. Reopen only if a board appears
    that stub-gating can't tame.
  - **`max_age_days` stays `0`.** 13 of the 39 postings ever notified are >365 days
    old, including the four highest scorers (93 @ 416d, 91 @ 448d, 85 @ 545d, 85 @
    400d): these boards run evergreen requisitions and `posted_at` is
    first-published, not freshness. `max_age_days: 30` would have kept 7 of 39
    matches. Genuinely dead postings are a liveness problem, not an age one — see
    the Dead-link sweep item in [`docs/PROGRESS.md`](./docs/PROGRESS.md). (The one
    true zombie found, an Ansatz row dated 2016-05-25 that still scored 80, is a
    `lever` posting — a board source, precisely the case `run_expire` does not yet
    cover.)

- **`Dashboard.tsx`'s refresh after a mutation now has two tiers instead of one.**
  `refreshData()` fired 5 server actions on every mutation — `getApplications` +
  `getKPIs` + `getStatusFlow` + `getTimelineData` + `getCategoryData` (4 of them
  full-table `findMany` + in-JS aggregation) — even for a plain status change, which
  can't move `date_applied` or `category` and so can't affect the timeline/category
  charts. A new light tier, `refreshStatusData()` (apps + KPIs + status flow), is
  composed as the shared core; `refreshData()` is now that core plus the
  timeline/category fetch. `handleStatusChange`/`handleAddStatus`/`handleDeleteHistory`
  (status/history-only mutations) call the light tier; `handleAddApplication`/
  `handleDeleteApplication`/`handleEditApplication`/`handleImportCSV`/
  `handleConfirmApply` (which can change dates/categories/row count) keep the full tier.
- Worker pure modules no longer bind real network callables as defaults (wired only in run.py).
- **Domain verdict redesigned from "background" to "target-fit" (`prompts/score.txt`).**
  The old one-line domain prompt ("is their background in this role's domain?") had no
  criteria for `adjacent`, so the verdict was a vibe that drifted (a coin-flip on the
  golden set's borderline rows and the dimension that bled under batching). It is now a
  deterministic collapse of **three checks** recorded in the note — (1) ANTI-TARGETS,
  (2) which TARGET priority (from the role's day-to-day work, not its title), (3) whether
  the RÉSUMÉ evidences the field — against the operator's `personal_profile.txt`. This
  keeps the single `domain` enum (no schema change) but makes the match/adjacent line —
  which the notify predicate turns on — a checkable rule instead of a judgment call.
  **The fit-score verdict-accuracy gate (`make eval-score`, K=3 × 21 rows) PASSES at
  100% agreement / hard 10/10 / 5% flip** under the redesigned rubric (2026-07-17,
  `gpt-5.6-sol`). Flip-rate collapsed from 24–38% (pre-redesign) to 5%. The golden set
  and profile that validate it are operator-local (gitignored), so the committed artifact
  is the rubric; the eval's validity is tied to the local profile + golden labels.
  - **The "analyst penalty" was a profile tension, not a rubric bug.** Build-heavy
    "Analyst"/"Researcher" seats (e.g. a prop-desk Trading Analyst) scored `adjacent`
    because the model applied the profile's POSITIONING ("mostly engineering fits, mostly
    research doesn't") and read them as analysis-central — demoting them below the
    engineering-facing-analyst tier. The fix was in the **profile** (loosen the tier-3
    analyst qualifier to include seats with substantial tooling/pipeline building even if
    analysis-central), not the prompt: a prompt tweak that tried to force it (deliverable-
    based check) backfired — it destabilized an ambiguous row into a false-notify and
    over-corrected another. Same defect, opposite outcomes: fixing the profile *stabilized*
    the ambiguous row (100% agreement), fixing the rubric destabilized it.
- **Docs corrected for the native worker** (OLLAMA_HOST default → localhost:11434; dropped
  stale host.docker.internal/extra_hosts notes; refreshed CI requirements-dev comment).
  The worker is native (not containerized), so all references to `host.docker.internal`
  have been updated to `localhost:11434` in `.env.example`, `CLAUDE.md` (Gotchas),
  `docs/SPEC.md` (§6 + setup steps), and the CI comment now accurately lists the actual
  requirements-dev dependencies (beautifulsoup4, pycountry, pytest, pytest-cov, requests, PyYAML).
- Misc low-arch cleanups: align web Dockerfile UID/GID to the compose default, point add_watched
  DEFAULT_DB at db/applications.db, scope the CI cron, align removeAllInView's where with the
  visible bucket.
- **Worker `ats_worker/score.py` (1089 ln god-module) split into an `ats_worker/score/` package**
  — behavior-preserving, no signature changes. Concerns separated into `usage.py` (codex quota
  telemetry), `location.py` (deterministic location gazetteer/gate), `errors.py` (`ScoreError`),
  `prompts.py` (prompt + schema assembly), `backends_claude.py` / `backends_codex.py` (the two
  fit-scoring backends), and `screen.py` (screen rules, normalization, and the `screen_posting`
  composition). `score/__init__.py` is now a ~40-line pure re-export shim (plus `import subprocess`,
  kept as the tests' monkeypatch lifeline) so every existing `score.<name>` caller (tests,
  `pipeline.py`, `run.py`, `tools/score_eval.py`) is unaffected.
- **`Dashboard.tsx` (720-line god client component) split into per-tab components** —
  behavior-preserving, render tree unchanged. The four tab bodies now live in
  `ApplicationsTab.tsx`, `DiscoveredJobsTab.tsx`, `WatchlistTab.tsx`, and
  `UnresolvedTab.tsx`, each taking the tab's slice of state as props; `Dashboard.tsx`
  is now a thin shell holding the header/KPI grid, the tab-toggle bar, all state +
  handlers, and the `StatusHistoryModal`/`JobDetailModal`/`ApplyCategoryDialog` that
  span tabs.
- **`verdictClass` / `verdictLabel` / score_detail JSON parsing shared via
  `lib/score-detail.ts`** — behavior-preserving. `JobDetailModal.tsx` and
  `DiscoveredJobsTable.tsx` each hand-duplicated the verdict-chip color helper (and the
  table also had `verdictLabel`) plus an inline `try/JSON.parse/catch` guard; both now
  import the shared helpers and route their own `parseScoreDetail`/`parseDetail`
  view-model shaping through `safeParseDetail`. The two components' distinct view-models
  are unchanged — only the genuinely-duplicated leaf helpers moved.
- **Three near-identical list→detail adapter loops (`workday`, `smartrecruiters`,
  `phenom`) now share `fetch/_paged.paged_details`** — behavior-preserving. The
  shared helper owns `http = session or requests`, the page loop, the len-based
  offset advance, and termination on an empty page or a reached honest total; each
  adapter supplies only its list-page call (+ total key — `total` / `totalFound` /
  `count`) and its per-row detail-fetch + failure policy via `fetch_page`/`build_row`.
  `workday` and `smartrecruiters` still skip a posting outright on a failed detail
  call; `phenom` still uniquely **keeps** it with an empty description (its `_row`
  catches the detail-fetch exception and falls through to `parse_position(...)`
  rather than returning `None`) — the adapters' distinct failure policies are
  unchanged, only the duplicated loop scaffolding moved. **`smartrecruiters`' page-offset
  advance changed from a fixed page-stride (`offset += PAGE`) to rows-returned
  (`+= len(items)`)**, matching `workday` and `phenom` (which already advanced by
  rows-returned before this refactor) — so a short non-final SmartRecruiters page no
  longer silently skips postings. This is the one real behavior delta in the migration
  set: a latent correctness gain, and behavior-identical on all current fixtures (no
  fixture exercises a short non-final page).

- **Notify and the web matched/belowbar buckets now route on the fit verdicts, not
  the score.** The `>=75` notify threshold sat exactly on the rubric's band-edge
  quantization point — score flip-rate 29–38% across two codex configs (see
  `PROGRESS.md`) — while the `seniority`/`domain` enum verdicts held 100% stable
  across every re-draw. Both sides now gate on one predicate: `seniority.verdict ==
  "match" AND domain.verdict == "match" AND NOT insufficient_context`. **Worker:**
  `db.get_notifiable(conn)` selects `pipeline_status='scored'` rows matching the
  predicate via `json_extract`; `run_notify` drops its `threshold` parameter and no
  longer calls `db.get_by_status(..., min_score=)` for gating. **Web:** a new
  `matchedIds()` raw-query helper (mirrors `lowContextIds()`) returns the matching
  ids; `matched` = active (`scored`|`notified`) ∩ `matchedIds()`, `belowbar` = active
  ∖ `matchedIds()` — the same predicate the worker uses, so the UI and the Telegram
  alert can never disagree. `MATCH_SCORE_THRESHOLD` is **removed** from
  `apps/web/src/lib/constants.ts` (zero remaining references). The fit **score is now
  display/ranking only** — it gates nothing. `config.yaml`'s `threshold:` key and the
  worker's `cfg.threshold` are now **inert** (parsed but unread; left in place for a
  later cleanup). Design:
  `docs/superpowers/specs/2026-07-16-enum-routing-and-batched-scoring-design.md`
  (Part A; the eval-harness verdict-accuracy reframe is Part C, below — Part B
  batched fit scoring shipped separately, see below).
- **`make eval-score` gates on verdict accuracy, not score-band regression.** Follows
  the routing cutover above: since notify/matched no longer read the score, the harness
  stops judging whether the score reproduces a keep/near/skip band and instead judges
  the thing routing now depends on — the per-dimension `seniority`/`domain` verdicts.
  The golden set (`apps/worker/eval/golden.jsonl`, gitignored) is relabeled with
  ground-truth `seniority` (match/too_junior/too_senior) and `domain`
  (match/adjacent/mismatch) verdicts on every row. `tools/score_eval.py` scores each row
  K=3×, takes the majority verdict per dimension, and PASSes iff: 0 hard-invariant
  violations (a `hard`+`skip` golden row must never come back `seniority==match AND
  domain==match`) **AND** ≥85% per-dimension verdict agreement **AND** <20% verdict
  flip-rate across the K draws — all over the gate-eligible (non-`marked`) rows. The
  derived `match`/`match` notify decision is still reported per row for visibility but
  is **not** the gate, so the accepted recall loss (adjacent-domain keeps) can't fail
  it. Design: `docs/superpowers/specs/2026-07-16-enum-routing-and-batched-scoring-design.md`
  (Part C), superseding the score→band design in
  `docs/superpowers/specs/2026-07-15-fit-score-eval-harness-design.md`.
- **Discovered-Jobs bucket taxonomy split + table redesign.** The old `discarded`
  bucket conflated two very different things — hard disqualifications *and*
  below-threshold scored rows — behind a `discardType` (nearmiss/disqualified/all)
  sub-filter. Split into clean, mutually-exclusive buckets: `JobBucket` is now
  **matched · belowbar · discarded · failed · lowcontext**. **belowbar** = live
  (`scored`|`notified`) rows with `score < MATCH_SCORE_THRESHOLD` — *all* of them,
  including deep misses far below the bar, so nothing scored is orphaned;
  **discarded** = disqualified **only** (`pipeline_status='discarded'` with the screen's
  `disqualified:true`) — a below-bar scored row no longer lands here. The old
  `DiscardType` sub-filter is replaced by a disqualification-**cause** filter
  (`DisqualifyCause` ∈ authorization/location/degree/clearance/internship), implemented —
  like `lowContextIds` — as a raw-query id set matching the worker's keyed
  `disqualification_reason` via `json_extract(...) LIKE` the cause pattern, layered as
  `id IN` on the discarded query (and `removeAllInView`). `getJobPostings` /
  `removeAllInView` take `cause?` instead of `discardType?`, and `getJobPostings` now
  returns each row's `created_at` + `posted_at`. `NEAR_MISS_FLOOR` is kept only as a
  documented score-band marker (no longer a query boundary). **Table redesign**
  (`DiscoveredJobsTable`): the bucket tabs (Matched · Below bar · Discarded · Failed ·
  Low-context) moved to their **own row** above the filters; columns folded to Company
  (name + location + source chip) · Role (title + a bucket-aware "why" subline — below-bar
  seniority/domain **verdict pills** (too_junior / adjacent / mismatch, color-coded) + the
  top missing must-have, falling back to the legacy one-line `reasoning` for pre-S2.1 rows;
  the disqualification reason; thin-JD char count; or the pipeline error) · Score (with the
  `recommended_resume` label — SWE / Quant Dev — beneath it) · Dates (Posted / Fetched) ·
  Actions; the cause dropdown replaces the discard-type Select. The per-row dismiss now
  writes `removed` (hidden, like bulk Remove) instead of `discarded`, so the
  disqualified-only Discarded bucket can't be polluted by a hand-dismissed row. Reuses
  existing shadcn/ui tokens and the modal's verdict-pill palette (no new colors).
  Covered by updated unit (`actions.test.ts`), integration (`actions.int.test.ts` —
  belowbar bucket, discarded = disqualified-only, cause filter, created_at/posted_at) and
  component (`DiscoveredJobsTable.test.tsx` — Below-bar tab, cause dropdown, why-cell,
  dates) tests.
- **Round-2 fit-score prompt** (`score.txt`, `0de0068`). Four refinements to how the score
  is reasoned: crisp / de-duplicated `missing` must-haves; `seniority` keyed to an *explicit
  stated level* only (a range starting at 0–1 or a cap is not a bar); credit a capability the
  résumé demonstrates under a different name; never list a requirement structurally impossible
  for the role's own target candidate. Shipped on judgment — the band-regression harness read a
  24% flip-rate that analysis traced to score *noise* (all majority keep/near/skip bands were
  correct), not a prompt fault; the harness stays as the standing regression gate for future
  prompt edits.

- **Fit score reasoning redesigned into a structured `assessment` scorecard (S2.1;
  closes D3 + D4).** The Claude fit call now emits an `assessment` object — enum-
  constrained `seniority`/`domain` verdicts + notes, split `must_haves` {met, missing} /
  `nice_to_haves` {missing}, and a one-line `summary` — replacing the flat
  `matched_keywords`/`missing_keywords` lists and the prose `reasoning` blob in
  `score_detail`. The prompt scores from those verdicts: a material seniority gap floors
  the score at 0–30 (**D3** — a new grad no longer earns a mid score on a 3+-year role,
  e.g. id=904/177), and missing `nice_to_haves` barely move it (**D4** — a missing "plus"
  like C++ no longer tanks a strong core fit, e.g. id=427). `JobDetailModal` renders the
  scorecard (verdict chips, must/nice-have chips, summary) with the legacy
  matched/missing/reasoning path kept as a fallback for old rows; discarded rows carry no
  assessment. No DB migration (old rows keep their shape). Design:
  `docs/superpowers/specs/2026-07-13-screen-score-quality-fixes-design.md` §S2.1.

- **Location screen is now a deterministic code gate off the board field, not the 4B
  model.** The screen asked qwen3.5:4b to extract `{city,region,country}` from the JD
  and matched that; the 4B intermittently missed obvious foreign locations (a live run
  kept an on-site `Shanghai, China` role) and err-toward-keep leaked them to the paid
  Claude score. Location now resolves in code (`resolve_location`, `pycountry`) against
  `posting["location"]`: foreign roles that carry a country token are discarded before
  scoring; US-state-only and remote strings keep; ambiguous/missing keeps. Location left
  the LLM screen entirely (a `locations`-only candidate makes no Ollama call), and the
  scoring prompt split into `prompts/score.txt` + `prompts/screen.txt`. New dep:
  `pycountry`. (SPEC §5, §7.)
- **Scoring: the hard-requirements SCREEN now runs first and gates the Claude fit
  score.** `score_posting` previously called Claude on every posting and only *then*
  ran the local screen, so a posting bound for `discarded` (foreign on-site role,
  internship, missing-clearance, …) still paid for a Sonnet fit call. The order is now
  screen → gate → score: a disqualified posting records `score` 0 and **skips the paid
  Claude call entirely**; only postings that pass the screen are fit-scored. No change
  to screen logic or the score for surviving postings; disqualified rows still carry
  the per-requirement screen verdict + reason. Worker suite green (315). (SPEC §5, §7.)
- **Scoring: fit assessed by Claude Sonnet 5 (reason-first) instead of the local
  4B model; removed the fragile local years/seniority screen gate.** The
  hard-requirements screen (degree, work authorization, clearance, locations,
  dealbreakers, internships) stays on local Ollama, with code applying the
  candidate's configured constraints; only the fit SCORE moved to Claude, via a
  cached résumé+rubric system prefix, adaptive thinking, and schema-constrained
  JSON output (`reasoning` before `score`). New `ANTHROPIC_SCORE_MODEL` /
  `--anthropic-score-model` (default `claude-sonnet-5` — structured outputs
  require it; `claude-sonnet-4-6` doesn't support `output_config.format`),
  reusing `ANTHROPIC_API_KEY`. The now-inert `candidate.years_experience` config
  field was dropped (nothing screens on it anymore). (SPEC §3, §7.1, §10.)
- **Repo-wide over-engineering cleanup (behavior-preserving).** Removed dead code
  (worker `db.discard`/`db.mark_applied` + their tests, the `_row_to_dict` helper —
  `dict(row)` covers it, an unreachable `load_config` bytes branch, and the never-read
  `run_score`/`run_tailor` params) and unused web exports (`TERMINAL_STATUSES`, the
  `Status`/`Category`/`Source` type aliases). Dropped four web dependencies:
  `date-fns` + `date-fns-tz` (zero imports) and the redundant *direct* declarations of
  `playwright` + `@testing-library/dom` (kept transitively via `@playwright/test` and
  `@testing-library/react`). Deduped three duplicated types (components now `import type`
  them from their server-action modules), shared one `StageRow` renderer across
  `StatusFunnel`'s two groups, reused `<Pagination>` in `ApplicationTable`, and tidied a
  few test helpers. No capability change; worker + web suites and the coverage gate stay
  green. (Several audit findings were deliberately *not* applied — see commit history.)
- **Discovered Jobs UX: full pagination, debug filters, per-row reason, apply-time
  category.** (1) A proper paginator (first/last, numbered pages with ellipsis,
  go-to-page) replaces the bare Prev/Next (`components/Pagination.tsx`, reused by the
  Discovered table). (2) New filters for review/debug: a **Min score** input (all
  buckets) and, in the Discarded bucket, a **type** filter (All / Disqualified /
  Low score) — `getJobPostings` gains `minScore` + `discardType`. (3) Each discarded
  row shows its reason inline (red `✕ <disqualification reason>`, amber `low score`,
  or `discarded manually`) so you don't open each one. (4) **Mark Applied** now opens
  a category picker (`ApplyCategoryDialog`); `markJobApplied(id, category)` records the
  chosen category instead of always `Others`. (SPEC §7.2, §9.)
- **Discovered Jobs collapsed to three score-aware buckets + pagination.** While
  scoring is the focus, the per-status (`queue/all/scored/tailored/…`) and min-score
  dropdowns were too granular. The table now has three buckets: **Matched** (live +
  score ≥ `MATCH_SCORE_THRESHOLD`, default 75 — mirrors the worker's tailoring
  threshold), **Discarded** (explicitly discarded *or* live-but-below-threshold), and
  **Failed** (pipeline failures, for monitoring). `getJobPostings` now takes a
  `bucket` instead of `status`/`minScore` and is **paginated** (`page`/`size`, default
  25) — previously it loaded every row into one page, which could exhaust browser
  memory. (SPEC §7.2, §9.)
- **Experience screen is now strict — but only on a *hard-required* minimum.** A role
  whose hard-required minimum exceeds the candidate's years is screened out (was: only
  when ≥4 years beyond). With 1 YoE, "2-3"/"2-5 years" *required* roles (lower-bound 2)
  are now disqualified; "0-2"/"1-3" still pass. To avoid false-discards on early-career
  roles, the extraction prompt now reports `null` when the years are merely *preferred*
  / "a plus" / "or equivalent", or are a **cap** ("no more than 3 years", early-career)
  rather than a floor; and a deterministic keep-guard never discards on years when the
  JD welcomes early-career candidates (new grads / entry-level / "graduates will be
  considered"). The senior-title check is not relaxed by the guard.
  (`score._check_experience` + `_EARLY_CAREER_HINTS`, `prompts/score.txt`; SPEC §7.1.)
- **Feed performance: a full pass dropped from ~tens of minutes to ~1 minute.** Profiling
  showed the feed was network-bound and dominated by N+1 boards. Two fixes: (1) the feed
  now fetches **SmartRecruiters and Workday per surfaced job** (their new `fetch_one`)
  instead of listing the whole board — a 1500-posting SmartRecruiters board cost ~11 min
  of per-job detail calls just to keep the 1–2 jobs the feed wanted. Workday's per-job id
  is the job's `externalPath` (the CXS per-job endpoint), which also resolves Workday URLs
  the old `jobReqId`-suffix parsing rejected (a small coverage gain; the watchlist still
  lists the whole board). (2) `run_feed` now fetches **concurrently** — a `ThreadPoolExecutor`
  fans out the embedded-greenhouse I/O resolves and the per-group fetches, with all SQLite
  reads/writes kept on the main thread; `run.py` gives each worker thread its own
  `requests.Session` (keep-alive) and a shorter timeout. Measured: a fresh full feed pass
  went from ~47 min to ~47 s.

- Default scoring model is now **`qwen3.5:4b`** (local Ollama) and default
  resume-tailoring model is **Claude `claude-sonnet-4-6`** — both overridable via
  CLI flag or env var.
- The repo ships only `*.example` templates; the real resume, `config.yaml`, and
  secrets stay gitignored.
- CI now gates coverage on both suites, runs a schema-drift guard (worker SQL
  fixture vs. `prisma/schema.prisma`), and runs a gated Playwright e2e job.


### Removed

- **Mobile/responsive layout — the tracker UI is now desktop-only.** Collapsed the
  `sm:`/`lg:`/`md:` breakpoint pairs to their desktop value across the app
  (`ApplicationsTab`'s form/table + charts grids, the `ApplicationTable` /
  `DiscoveredJobsTable` / `Pagination` / `WatchlistTable` toolbars, and the vendored
  `ui/` dialog/input/textarea primitives), so nothing stacks or reflows below
  ~640/1024px anymore. This is a self-hosted, single-operator tool; the mobile layout
  wasn't earning its upkeep. Also drops the README feature-status row, the SPEC §11
  "Responsive UI" bullet, and the orphaned `docs/images/mobile.png`.

- **`tools/seed_db.mjs` deleted (superseded by `prisma/seed-dev.mjs` + `e2e/helpers/seed.mjs`).**
  Never invoked; both seeders satisfy all paths (Make, e2e, CI).
- **`SankeyChart.getNodeColumn` unused `allNodes` param dropped.** The parameter was passed
  at the call site but never read in the function body.
- Debris swept: unused `simplify.SOURCE`, dead `"remote"` token in `_flag`, orphaned
  `test:all` npm script, and 4 stale `.gitignore` entries.

- **`threshold` config key removed.** Parsed, validated, and documented in `config.py` + `config.yaml.example`, but never read in production — the notify predicate gates on verdict fields instead. Removed from the Config dataclass, YAML loader, and all tests.
- **`db.get_by_status` `min_score`/`limit` kwargs removed.** Test-only; sole prod caller passes neither.

- **`dealbreakers` from the candidate screen config.** It was the *only* screen
  requirement the local 4B model actually **adjudicated** (a free-text `{pass, note}`
  judgment); every other screen gate — degree, work authorization, clearance, location,
  internships — is decided by **deterministic code**, with the model only *extracting* a
  JOB fact for degree/clearance. Dropping it makes every screen *decision* deterministic.
  Removed the `Candidate.dealbreakers` field + parsing, the `_candidate_block` clause, the
  `_screen_verdict` gate + `_passed` helper, the `SCORE_C_DEALBREAKERS` prompt fragment,
  `screen.txt`'s `c_dealbreakers` section, and the `config.yaml` key. The misleading
  `Candidate` docstring (which claimed the model gives each field a pass/fail verdict) is
  corrected to match the code: `config.Candidate` serves the **screen only** — the Claude
  fit score reads the résumé + profile, never the config.
- **Worker `Dockerfile` + `.dockerignore` deleted.** De-containerized 2026-07-16;
  nothing built them.

- **Résumé tailoring removed — the pipeline now ends at score → notify.** Dropped the
  Claude+tectonic per-posting tailoring stage entirely: the state machine collapses
  `new → scored → tailored → notified` to `new → scored → notified`, and the score
  threshold (75) that used to gate tailoring now gates the Telegram alert. Telegram
  sends a message-only alert (company / role / score / link); the user applies by hand.
  - **Worker:** deleted `tailor.py` + `prompts/tailor.txt`; removed `run_tailor`,
    `db.save_resume`, the tailor wiring/flags (`--anthropic-model`, `--master-tex`,
    `--resume-dir`) and `max_single_page_rounds`. `run_notify` now processes
    `scored ≥ threshold` and `notify_posting` is a single atomic `sendMessage`. Dropped
    the `pypdf` dependency and the `tectonic` install (+ bundle prewarm) from the worker
    image. Fit-score `matched_keywords`/`missing_keywords` are **kept** — they still feed
    the Discovered-Jobs match analysis.
  - **Web + shared schema:** dropped `resume_tex`/`resume_path`/`resume_pages` and the
    `tailored` pipeline status from `schema.prisma` (apply with `make db-push` —
    destructive, back up `db/applications.db` first); deleted the `/api/resume/[id]` PDF
    route and the "Download Resume" UI in `DiscoveredJobsTable` / `JobDetailModal`;
    retargeted `ACTIVE_PIPELINE_STATUSES` → `{scored, notified}` and the
    promotion-traction SQL → `{notified, applied}`.
  - Worker (314) + web (137) + Playwright (4/4) suites and the coverage / schema-drift
    gates stay green. Design spec:
    `docs/superpowers/specs/2026-07-06-tailoring-removal-design.md`. (SPEC §1, §5–§13.)

- **Status-change notes field (was silently dropped).** The Update-Status form collected
  `notes` and threaded them through `updateApplicationStatus(id,status,date,notes)`, but the
  action never persisted them and `status_history` has no notes column, so users' notes
  vanished. Removed the textarea, the dead `notes` param, the history-row render branch, the
  `notes?` history type field, and the `Dashboard` call-site arg. (Application-level notes,
  edited via `updateApplicationDetails`, are unaffected.)
- **Worker `score_posting()` removed** (production-dead composer; screen/normalize unit
  assertions migrated to direct tests, coverage floor held).


### Fixed

- **Playwright e2e was red on every spec (CI-only, since the categories feature).**
  The e2e seed never wrote an `app_settings` row, so the dashboard read the throwaway
  DB as a **first run** and auto-opened the category picker; its overlay swallowed the
  first `Discovered Jobs` tab click and all 4 specs timed out (`element was detached
  from the DOM, retrying`). `e2e/helpers/seed.mjs` now seeds a stored `categories`
  row in `clear()`, so both `seed()` and `seedEmpty()` produce an already-configured
  install — which is what every spec is actually exercising.
- **Phenom `job_url` is now absolute.** `parse_position` absolutizes a relative
  `positionUrl` against the board's host (`urljoin`, a no-op on an already-absolute
  `publicUrl`) instead of storing it bare. The real captured board never sends
  `publicUrl` — every position carries only a relative `positionUrl` — so a
  stub-gated `"discard"` row (empty `description`, per the fetch-time filtering
  above) was landing with a link neither the web UI (`safeHref`'s bare `new
  URL(url)` throws on a relative path and falls back to `'#'`) nor the Telegram
  alert (`notify.py` interpolates `job_url` bare) could open — defeating the
  stub-gate's compensating control that a discarded row still has a clickable
  link. `upsert_postings`'s `ON CONFLICT DO NOTHING` meant it would never be
  back-filled either.

- **Filter-change callbacks are memoized at the source instead of frozen on the child.**
  `Dashboard.tsx`'s `handleFilterChange`/`handleJobFilterChange` got a new identity every
  render; `ApplicationTable`/`DiscoveredJobsTable` worked around it with
  `useCallback(onFilterChange, [])`, a stale-closure hack that froze the render-0 prop and
  was the repo's only 2 lint warnings (`react-hooks/exhaustive-deps`). Both Dashboard
  handlers are now `useCallback`-wrapped with honest (empty) dep arrays — they only call
  stable setters and a server action with explicit args — and the tables' debounce effects
  depend on `onFilterChange` directly. Lint is clean (0 warnings).
- **Playwright e2e harness now boots: the schema push moved into the `webServer`
  command, ahead of the server, instead of `globalSetup`.** `make test-e2e` failed
  locally before any test ran (180s webServer timeout), and CI's `e2e` job failed the
  same way (webServer spamming `PrismaClientKnownRequestError`). Root cause: Playwright
  starts `webServer` — a plugin "setup" task — *before* `globalSetup` runs, so the
  `next start` server was booting against the throwaway SQLite before
  `e2e/global-setup.ts`'s `prisma db push` ever ran; every request 500'd with
  `P2021: table does not exist` and the url-poll never saw success. The prior diagnosis
  (`docs/PROGRESS.md`) blamed an unmigrated DB and a `next start`/`output: standalone`
  incompatibility — the DB-not-migrated part was right for the wrong reason (ordering,
  not a missing call), and `next start` in fact serves fine on standalone builds
  (prints a compatibility warning, live-tested 200 on `/api/health`) so the server was
  left as-is. `playwright.config.ts`'s `webServer.command` now chains
  `npm run build && npx prisma db push --skip-generate --accept-data-loss && npm run
  start -- -p 3100`, and the now-redundant `e2e/global-setup.ts` is deleted (per-spec
  seeding via `e2e/helpers/seed.mjs` was already independent of it). Fixing the boot
  order surfaced a second, independently pre-existing defect: `e2e/helpers/seed.mjs`'s
  `POSTINGS` fixtures predated the 2026-07-16 verdict-routing change
  (`matchedIds()`/`get_notifiable` now key the Matched bucket and notify gate on
  `score_detail.assessment.{seniority,domain}.verdict === 'match'`, not score) and the
  2026-07-14 S2.1 assessment scorecard, so Acme/Globex never landed in Matched (empty
  bucket) regardless of the harness fix, and their JD-modal descriptions were under the
  200-char low-context floor. Seeded a real `assessment` scorecard shape (mirroring the
  worker's `_score_detail`/`_assessment`) with match/match verdicts and >=200-char
  descriptions for Acme/Globex, moved Initech to `pipeline_status: 'discarded'` with a
  `disqualified` reason so it lands in the literal Discarded bucket (a below-bar scored
  row lands in Below bar instead), and updated `discovered.spec.ts`'s JD-modal toggle
  assertion ("Match details" → "Fit assessment", the scorecard-era label) and
  `discard.spec.ts`'s stale `getByTitle('Discard')` (the row action is titled "Remove").
- **CI's worker job was red on a missing `geonamescache`, hidden by a local-green/CI-red
  asymmetry.** `requirements.txt` pinned `geonamescache>=3.0.1` for the location gate
  (`score/location.py`'s lazy city→country index), but `requirements-dev.txt` — the only
  file CI's worker job installs — was never updated to match, so
  `test_foreign_location_disqualifies_from_board_string` and friends failed with
  `ModuleNotFoundError` on every push for a week (2026-07-13..19). Local runs stayed green
  throughout because the host python had the full `requirements.txt` installed, masking the
  gap. `requirements-dev.txt` now mirrors the `geonamescache` pin.
- **The nightly CI cron now runs the web (Jest) and worker (pytest) unit suites again, not
  just e2e** — restoring early warning on the worker's unpinned dev-dependency drift. Both
  jobs' `if: github.event_name != 'schedule'` guard is removed from `ci.yml`.
- **`feed_unresolved` rows are now cleared when the posting they reference is
  successfully (re-)ingested**, so a transient board failure no longer leaves
  permanent stale entries in the Unresolved backlog. (New `db.delete_unresolved`,
  called from `run_feed`'s write loop.)
- **`.env` now feeds the argparse defaults.** `SCORE_BACKEND` / `OLLAMA_MODEL` / `DB_PATH`
  / `CODEX_*` set in `.env` were silently ignored — `load_env()` ran after `parse_args`
  and its dict was never merged into `os.environ`. `main()` now loads `.env` and
  `setdefault`-merges it before the parser is built, so a real env var still wins and an
  explicit CLI flag still overrides.
- **`run_fetch` now logs a skipped company.** A failing board was swallowed by a bare
  `except: continue` despite the "logged-and-skipped" docstring; it now prints
  `[fetch] <source>/<slug>: skipped after error: <exc>`, matching `run_notify`.
- **Toasts now follow the system theme.** `<Toaster>` was hardcoded `theme="dark"` while
  `ThemeProvider` is `enableSystem`; it is now `theme="system"`, so toasts track
  `prefers-color-scheme` like the rest of the UI. (No manual theme toggle exists.)
- **CI now runs on `dev` pushes, not just `master`.** All development lands on the
  long-lived `dev` branch (master stays far behind by design), so routine commits were
  getting zero CI and the gated e2e job never fired. `ci.yml` push trigger is now
  `[master, dev]`.
- **`run_score` batch persist no longer trusts `len(cards) == len(chunk)`.** A fit
  backend returning fewer/more cards than postings without raising would have
  zip-misaligned in `pipeline.run_score` and silently orphaned the tail rows (stuck
  `new`, re-scored every pass). A `len(cards) != len(postings)` check now routes the
  chunk into the existing singles fallback, so every posting is scored 1:1. Latent
  today (codex raises on a missing `job_ref`; claude loops one-per-posting), hardened
  from the 2026-07-17 scoring-system audit.
- **Notify gate now mirrors the web "Matched" tab on thin JDs.** `db.get_notifiable`
  gained `AND LENGTH(TRIM(description)) >= 200`, so a short (<200-char) `match/match` JD the
  model did not flag `insufficient_context` no longer fires a Telegram alert while the web
  hides it under Low-context — the two now agree. Surfaced by the 2026-07-17 scoring-system
  audit (SPEC §9 corrected). The `200` is hand-synced with the web
  `LOW_CONTEXT_MAX_DESCRIPTION_LENGTH` (a cross-service constant, flagged in both).
- **A malformed `recipe` in one watchlist row no longer aborts the whole pass.**
  `db.get_watchlist` decoded every row's `recipe` JSON in a comprehension before any
  per-company isolation, so one corrupt row raised through the entire read (fetching
  nothing). It now guards each row, skipping + logging the bad one (SPEC §9 invariant).
- **Feed board-source fetch failures are recorded (`feed_unresolved`) instead of silently
  dropping surfaced ids.**
- **Web Prisma client's SQLite `busy_timeout` verified already sufficient — no code
  change needed.** Suspected the web client (plain `new PrismaClient()`, no explicit
  pragma) could throw `SQLITE_BUSY` on a colliding worker write-lock, unlike the
  worker's explicit `busy_timeout=5000` (`db.py:26`). A new integration test
  (`db-pragma.int.test.ts`) measured the real default and found Prisma 6's SQLite
  connector already sets `busy_timeout=5000` ms with zero configuration — the planned
  `connection_limit=1` + explicit `PRAGMA` fix was de-scoped (Ponytail) since the
  behavior it would have added already exists; the test stays as a regression lock.
- **`deleteHistoryItem` and CSV import run in transactions.**
- **`addApplication` runs in a transaction (closes create-dedupe TOCTOU).**
- **CSV import now strips the formula-injection guard apostrophe that export adds, so an
  export→import round-trip no longer corrupts fields or creates duplicates.** `csvEscape`
  prefixes a `'` to any cell whose first char is a formula lead (`= + - @`, tab, CR) so
  spreadsheets render it as text; the import's field reader never reversed that, so
  re-importing an export (the supported restore flow) stored the guard apostrophe verbatim
  and the `(company_name, job_title)` dedupe no longer matched the original row, producing a
  duplicate. `get()` now strips a single leading `'` only when followed by a formula-lead
  char OR another `'` — the exact inverse of `csvEscape`, which now also guards a cell whose
  first char is already `'` (not just the formula-lead set). Without that, a raw value like
  `"+1 Talent"` and a raw value like `"'+1 Talent"` both escaped to the same `"'+1 Talent"`,
  so the strip couldn't tell them apart and silently dropped a real leading apostrophe on
  import; the pair is now a proper bijection, so the round-trip is lossless for every value,
  including ones that already start with an apostrophe.
- **CSV import runs in 100-row transaction batches instead of one 60s transaction, so a
  large import no longer holds SQLite's write lock long enough to make a concurrent worker
  pass fail with "database is locked".** The whole import previously ran as a single
  `prisma.$transaction` with a 60s timeout, holding SQLite's WAL write lock for up to that
  long; the worker connects with a 5s `busy_timeout`, so a large import mid-pass could abort
  a scoring pass. Import is idempotent per-row (dedupe), so a chunked, interrupted import
  still leaves a consistent prefix that a re-import completes.
- **The edit-form category is now a dropdown constrained to `CATEGORIES`.** It was a
  free-text `<Input>` whose out-of-set values were silently coerced to `'Others'` by the
  server on save, losing the typed category. `StatusHistoryModal`'s edit form now uses a
  `<select>` over `CATEGORIES` (mirroring `AddApplicationForm`), so application edits no
  longer silently drop a category.
- **`run_fetch` now raises immediately when no `fetch_fn` is injected**, instead of
  swallowing the resulting `TypeError` per company and silently fetching nothing.
- **`get_watchlist` no longer drops a platform-source watchlist row (greenhouse/workday/…)
  when its `recipe` column is malformed JSON** — only recipe sources (`custom`/`browser`)
  are skipped; a platform row is kept with `recipe=None` (it fetches without one).

- **`--batched` guard counted `marked` rows, holding them to a stricter standard than
  the gate they're excluded from.** Two of its four "drift rows" (132, 184) are
  watch-list rows the K=3 accuracy gate deliberately drops — 132's own golden note reads
  *"model splits 50/50 (34 vs 70, a full band)"* — so its headline `19/23` blamed
  batching for known label noise. `marked` rows now still ride in their real batches
  (their bleed can corrupt a gate-eligible batch-mate, so removing them would weaken the
  test) but no longer decide PASS; they're reported under a separate watch-list heading.
  Gate-eligible drift is **19/21**. The guard's verdict (batching does not ship) is
  unchanged and now better-founded. Also corrected in the docs: **id 125 was never a
  batching victim** — it reads `match/match` on 3/3 *single* draws, so unbatched scoring
  notifies it too; it's a stable calibration disagreement with its `adjacent` label, not
  a batching regression.
- **Codex fit-score backend — the ChatGPT-subscription twin (`make_codex_scorer`),
  now the default.** Fit scoring moves off metered Claude onto the Codex CLI running
  on the operator's ChatGPT subscription: a full ~640-row re-score becomes a
  flat-rate pass instead of a paid one, which is what the cost of re-scoring the
  queue actually turns on. `run.make_scorer` picks the backend
  (`--score-backend`/`SCORE_BACKEND`, `codex` default | `claude`); both twins expose
  the same `score_fit(posting, resumes) -> dict` contract, send the same prompt
  sections (`_scorer_system_sections`, extracted so a prompt edit lands on both) and
  the same JSON schema (`_score_schema` → codex's `--output-schema`), so scores stay
  comparable and the band-regression harness can judge one against the other.
  Each call is one ephemeral, read-only, repo-less `codex exec` turn (`--ephemeral`
  so a 640-row pass leaves no session files; `-C <tmpdir>` + `--skip-git-repo-check`
  so the JD is the only input), with the JSON read back from `--output-last-message`.
  Auth is the operator's `codex login` state, not an env key — `ANTHROPIC_API_KEY` is
  needed only for `--score-backend claude`. A non-zero exit **always** raises
  `ScoreError` and never yields a `0`: codex purges `~/.codex/auth.json` after
  repeated auth failures, so a logged-out cron must fail loudly rather than silently
  score the whole queue 0. `make eval-score` follows the production backend
  (`SCORE_BACKEND=claude` A/Bs the old path), keeping the gate's
  `eval-model == production-model` rule true.
  Runs **tool-less** — `--disable shell_tool` + `web_search="disabled"` — a security
  boundary rather than a tuning choice: a JD is untrusted scraped text and `codex exec`
  is natively an agent whose shell `--sandbox read-only` still lets read *any* file, so
  a posting could otherwise ask it to read `~/.codex/auth.json`/`.env` and echo a secret
  into `summary` (which we persist and push to Telegram). Verified behaviorally with a
  canary JD; also worth **~3.1 k fewer input tokens/call** (12,755 → 9,659). The official
  docs claim exec can't be disabled — wrong as of 0.144.4. Model `gpt-5.6-sol` (the CLI
  default) with `model_reasoning_effort=low`/`model_verbosity=low`. A synthetic probe
  favored `gpt-5.6-terra` (tighter spread, half the credits), but on the golden set terra
  scored **worse** (gate 76%/38% flip vs sol's 86%/29%), so sol stands; `luna` was rejected
  (~3x looser) despite the docs recommending it for classification. Effort buys nothing on
  this task shape but is pinned anyway because the default is server-controlled and was seen
  flipping `low`→`medium`→`low` mid-session; verbosity is a no-op under `--output-schema`.
  **Revises the 2026-07-15 direction on two points, from evidence:** (1) it uses the
  **subscription CLI, not the OpenAI API** — the API was chosen for `seed` +
  `temperature=0`, but `codex exec` exposes neither, so the score noise is **not** fixed
  and the harness, not a seed, is what says whether it moves a band; (2) the "fragile at
  strict JSON" objection is **withdrawn** — `--output-schema` enforces the nested,
  enum-constrained production schema exactly as Claude's structured outputs do (verified
  end-to-end). The "heavy" objection stands, and the real bound turned out to be **quota,
  not latency**: Plus meters a rolling 5-hour message window (~20–110 on terra), so a
  ~640-row re-score spans several windows and parallelism can't help. Each call also pays
  a fixed ~9.7 k input tokens of Codex scaffolding for ~80 tokens of JSON with **zero**
  prompt-cache credit — the opposite of Claude's cached prefix.
- **Fit scorer `insufficient_context` signal (case #2).** The Claude fit scorer now
  returns a top-level `insufficient_context` boolean (schema-required, normalized to
  `False` when absent, persisted in `score_detail`): true when the JD is too thin,
  boilerplate, or truncated to assess with confidence. It routes the posting to the
  **Low-context** bucket independently of the 0–100 score, so a full-length-but-empty JD
  the LLM couldn't judge gets human review rather than a trusted number — complementing
  case #1 (a short JD body). `lowContextIds` unions the two signals
  (`LENGTH(TRIM(description)) < N OR json_extract(score_detail,'$.insufficient_context') = 1`).
- **Batched codex fit scoring — the fit call is now list-in/list-out, and `run_score`
  batches the survivors instead of scoring one posting per call.** `fit(postings,
  resumes) -> list[dict]` (both backends) now takes a **list** of postings and returns
  one scorecard per input, in the same order; a single score is
  `fit([posting], resumes)[0]` — `score_posting`'s own call site, unchanged from the
  caller's perspective. `run_score` (`pipeline.py`) is restructured into three phases:
  (1) SCREEN every `new` posting (Ollama, per-item, unchanged) and persist a
  disqualified one `discarded` immediately — it never reaches the fit call; (2) chunk
  the survivors into batches of `batch_size` (default 10) and make **one** `fit_fn`
  call per chunk — on `codex` this is one `codex exec` scoring up to 10 JDs at once,
  each tagged `=== JOB job_ref=<posting id> ===`, with the schema wrapping results as
  `{"results":[{job_ref,...}]}`; results are realigned to the input postings **by
  `job_ref`, not list position** (an LLM isn't guaranteed to preserve order across N
  items), and a missing/duplicate/unknown `job_ref` raises `ScoreError` for the
  **whole batch**; (3) **safety net** — a batch call that raises `ScoreError` *or any
  other exception* (e.g. a transient `claude`-backend API error surfacing through the
  same call site) falls back to scoring that batch's postings **singly**, so one
  malformed batch costs latency, not correctness, and a single that still fails marks
  only that one row `failed`. `batch_size` is configurable via
  `--batch-size`/`CODEX_BATCH_SIZE` (shipped default was 10, since parked to 1 — see
  below); `batch_size=1` degrades to exactly the pre-batching one-call-per-posting
  path (no special-casing). Batching is **codex-only** — the intended quota win,
  since the ChatGPT-subscription cap is message-bound, not token-bound, and at
  `batch_size=10` a ~640-row re-score would drop from 640 messages to ~64 (10/batch),
  cutting total input tokens ~6× (the fixed scaffolding prefix amortizing over 10 JDs
  per call instead of 1) — **see the outcome below: this win is not realized at the
  parked default.** The `claude` backend still loops one
  call per posting regardless of `batch_size`: its cached system prefix already makes
  the marginal posting cheap, so batching would only save request count, which
  doesn't matter on metered billing. `tools/score_eval.py` gains a `--batched` mode —
  a separate, **live**, quota-spending guard, never run from CI/selftest — that scores
  the golden set once single and once batched and asserts the per-row `(seniority,
  domain)` verdicts are identical (PASS = 0 drift), which is what proves a batch's
  JDs don't corrupt each other's score via context bleed from their batch-mates.
  **This guard ran live 2026-07-16** (gpt-5.6-sol, `batch_size=10`, 23 golden rows)
  **and FAILED — 19/23 agree.** All 4 drift rows are on the **domain** verdict —
  concatenating JDs into one codex call bleeds domain judgment across batch-mates: id
  111 and 125 `match/adjacent`→`match/match`, id 132
  `too_junior/adjacent`→`too_junior/match`, id 184 `match/match`→`match/adjacent`.
  111/125 are gate-eligible and their `adjacent→match` drift crosses the notify
  predicate — batching would have **wrongly notified** them (132 stays not-notified,
  floored by `too_junior`; 184 is a `marked` row). Per the design's rollout rule,
  **batching does not ship by default**: `run.py`'s `DEFAULT_BATCH_SIZE` is **1** (was
  10) — default-off, degrading to the pre-batching one-call-per-posting path — with
  the batching machinery and this guard left in place for a future fix (smaller
  `batch_size` / stronger per-JD prompt isolation). Opt back in via
  `--batch-size`/`CODEX_BATCH_SIZE` once the domain-verdict drift is resolved. Unit-
  tested: `job_ref` alignment, the fallback path, `batch_size=1` equivalence. Design:
  `docs/superpowers/specs/2026-07-16-enum-routing-and-batched-scoring-design.md`
  (Part B; the batched==single validation is part of Part C).

- **Fit-scale calibration validated — no change needed (D6).** Re-scoring a 20-row sample
  (flagged rows + a stratified sample) with the post-D3/D4/D5 prompt showed the score
  scale de-compressed on its own: the 60–74 near-miss pile-up collapsed (9→1 in the
  sample) and genuine good-fits reached ≥75 (0→6), while weak/too-junior roles sank. The
  deferred fork (loosen rubric vs lower the notify threshold) resolves to neither — the
  threshold stays **75**. Spot-checks confirmed D3 (id=904 62→25, id=177 63→28, id=322
  72→25, all `too_junior`) and D4 (id=427 66→81, C++/UNIX demoted to nice-to-haves).
- **Location no longer leaks into the fit score (D5).** The JOB section sent to the
  Claude fit call omits the `Location:` line (`_job_block(..., include_location=False)`),
  and the prompt tells the model to ignore geography. The same role posted per city now
  scores identically — geography is the screen gate's job, not the fit number's (it had
  ranked Cumberland London above Chicago, id=324 vs 323). The SCREEN call still receives
  location. Design: `…/2026-07-13-screen-score-quality-fixes-design.md` §D5.
- **Location gate resolves every token via geonamescache (D2).** `resolve_location` no
  longer inspects only the last token through `pycountry` (countries only) — it resolves
  **every** token to a country (US state / country name via pycountry, else a city via
  **geonamescache**, highest-population match), keeps if any is US or an allowed country,
  and discards only when ≥1 token resolves and none are allowed. Fixes both directions of
  the audit: a multi-city US role is kept (Tudor "NYC, London, Singapore", id=1009, was
  discarded) and a bare foreign city is dropped (DRW "London", id=324; WorldQuant "Hanoi
  OR Ho Chi Minh City", id=1071 — the ` OR ` split is now case-insensitive). Adds
  `geonamescache>=3.0.1`; supersedes the last-token/pycountry approach in
  `docs/superpowers/specs/2026-07-07-location-gate-design.md`. Design: `…/2026-07-13-screen-score-quality-fixes-design.md` §D2.
- **Authorization screen no longer disqualifies on boilerplate (D1).**
  `_check_authorization` replaced its loose `_SPONSOR_HINTS` substring guard — which
  fired on "company-sponsored sports teams" (Tower, id=986) and an EEO "citizenship"
  line (WorldQuant, id=1071), killing reachable US roles — with an explicit
  no-sponsorship **phrase** gate (`NO_SPONSOR_PHRASES`) over the JD text. The 4B model's
  invented `offers_sponsorship: "no"` is no longer consulted; a role is disqualified only
  when the candidate needs sponsorship *and* the description literally states no
  sponsorship. Design:
  `docs/superpowers/specs/2026-07-13-screen-score-quality-fixes-design.md` §D1.

- **A transient Telegram send error no longer buries a high-scoring match.** A notify
  failure used to park the row in terminal `failed` — gone from the default
  Discovered-Jobs view, never re-notified. `run_notify` now treats a send error as
  transient: the row stays `scored` (`attempts+1`, `pipeline_error` recorded) and the
  next scheduled pass retries the send; the 3rd cumulative failure parks it `failed`
  (the Failed tab), so a persistently-broken channel (revoked token, wrong chat id)
  still surfaces instead of retrying silently forever. A successful send clears
  `pipeline_error`; delivery is at-least-once (a duplicate ping beats a lost match).
  Design spec: `docs/superpowers/specs/2026-07-09-notify-retry-design.md`.
- **`apply-loop` e2e now confirms the Mark-Applied dialog.** The spec clicked the
  row's Mark-Applied icon but never confirmed the `ApplyCategoryDialog` the
  discovered-jobs overhaul (`d4b46ea`) added, so it timed out with the dialog open. It
  now clicks the dialog's confirm button; the Playwright suite is back to **4/4**.

- **Internship/co-op roles now reliably screened out, via an explicit config flag.**
  The "no internships/co-op" case was a free-text LLM dealbreaker the 4B model often
  missed, leaking internships into the queue. It is now a first-class structured
  constraint — `candidate.exclude_internships: true` — decided deterministically from
  the job title (whole-word `intern`/`internship`/`co-op`, so "internal"/
  "international" don't match), independent of the LLM and of free-text dealbreakers.
  Same philosophy as the other hard-constraint gates (the 4B model is unreliable, so
  decide in code). (`score._is_internship`, `config.Candidate.exclude_internships`;
  SPEC §7.1.)

- Workday pagination and adapter robustness; hardened hard-constraint screening;
  HTML-to-text now collapses non-breaking spaces; config errors surface clearly.


### Documentation

- **SPEC audit — synced with code and deduplicated.** A five-way code audit surfaced
  stale claims, now fixed: the workday feed path is per-job `fetch_one`, not a
  board-list keep-filter substring (§9); `discardJobPosting` → `removed` in the
  traceability table; bulk Remove is offered in every bucket; the §6 stack table and
  §12 `DB_PATH` still described the removed worker container; `score.py` is now the
  `score/` package; the iCIMS feed-backlog note predated the shipped list adapter;
  §7.1's notify-gate summary was missing the thin-JD hold-back; §4/§10 now name the
  iCIMS-HTML + custom/browser recipe surface instead of "official APIs only". The
  traceability table gains the ~20 test files it omitted (recipe executors, SSRF
  guard, sync guard, web routes/components) and its component-test paths. The
  batching/retry/quota stories are deduplicated — one authoritative telling each
  (§13 / §9 / §11), pointers elsewhere. Code side: refreshed stale `schema.prisma`
  source/score/posted_at comments, `run.py`'s docker-era `DB_PATH` comments, and
  documented the optional env overrides in `.env.example`.

- **`PROGRESS.md` slimmed back to a pure live delta.** Shipped-work narratives it had
  accumulated (the remediated-defect recaps, the onboard-board / headless-browser
  "SHIPPED" write-ups, the batching post-mortem, resolved-item strikethroughs, the
  external-reference mining notes' historical validation) moved out: capabilities and
  accepted limitations now live in `SPEC.md` (new §11 "Accepted security residuals"
  block; §7.1 score-stability escape hatch), history stays here. PROGRESS retains only
  genuinely open items — pending publish steps, unverified properties, deferred
  decisions, and unbuilt enhancements.

- Added an authoritative system spec ([`docs/SPEC.md`](./docs/SPEC.md)), a progress
  tracker ([`docs/PROGRESS.md`](./docs/PROGRESS.md)), and an auto-loaded `CLAUDE.md`;
  slimmed the README and reduced `docs/SETUP.md` / `docs/pipeline-design.md` to
  pointers.
- Separated the three docs by role: **SPEC** = the current capability map ·
  **PROGRESS** = live delta only (in-flight + open work, graded by severity) ·
  **CHANGELOG** = chronological history. PROGRESS dropped its completed-feature
  tables (the capability inventory now lives solely in SPEC), recalibrated its
  summary (no "feature-complete and stable"), and surfaces the shipped notify
  data-loss defect as a graded defect rather than one bullet among nice-to-haves.
- Added a user-facing **Feature status** matrix to the README with an honest
  *Tested* axis (yes / partial / —) that distinguishes shipped from verified — fixing the
  old all-`yes` over-claim. Building it surfaced an untested gap: the chart-data
  actions (`getStatusFlow`/`getTimelineData`/`getCategoryData`) have no test
  coverage (now tracked in SPEC §9 and PROGRESS).
- **README/CLAUDE.md/SPEC.md realigned with the shipped adapter set and
  codex-default scorer.** The front-door docs still described a 5-board-API worker
  scoring exclusively with Claude; the worker has shipped 13 adapters (11
  watchlist-capable + 2 feed-resolution-only) and switched its default fit-score
  backend to the Codex CLI (Claude demoted to a metered alternate,
  `SCORE_BACKEND=claude`) since. Fixed the service description, pipeline line,
  Stack line, and Feature-status table in README; the worker one-liner and default-
  models gotcha in CLAUDE.md; and stale product-context mentions in SPEC.md §1/§3/
  §4/§7. Also corrected two stale README notes (Dashboards' "no test" claim —
  `charts.int.test.ts` covers it; Notify's transient-failure warning — a send
  error auto-retries for up to 3 attempts and parks `failed` for a manual
  reopen, never silently buried) and the Notify row's
  superseded "score ≥ threshold" gate (replaced by the seniority/domain verdict
  gate); added missing rows for the Watchlist tab, Unresolved-feeds tab +
  promotion suggestions, and the Codex usage bar. SPEC §12's "Full pipeline" setup
  steps and README's Quick Start still described `docker compose up` starting the
  worker — stale since the worker was decontainerized 2026-07-16 (SPEC §6); both
  now show the native `python -m ats_worker.run` invocation. Also closed two
  SPEC §11 "Open defect (PROGRESS)" callouts (git-history purge, Telegram-token
  scrub) that CHANGELOG already shows shipped. The same two staleness patterns
  (Claude-only scorer claims, 5-board mentions) were also present in
  `apps/worker/README.md` and `CONTRIBUTING.md` — fixed there too: the worker
  README's service description, ASCII pipeline diagram, board table, `.env`
  setup step, and test-suite note; CONTRIBUTING's prerequisites and
  dependency-injection note. Missed by that pass: the worker README's own **Run**
  section still led with "Docker (recommended)" and `docker compose up` — also
  stale since the 2026-07-16 decontainerization. Rewritten so the native
  `python -m ats_worker.run` path (host-Ollama prerequisite folded in) is the
  only run path, with a short note that `docker compose up` starts the web
  stack alone and a pointer to SPEC §6.
- **The 6 README/`docs/images/*.png` screenshots now come from seeded sample
  data, not the operator's real job search.** Regenerated all of them
  (`kpi-and-table`, `charts-row`, `status-funnel`, `sankey`, `dashboard`,
  `mobile`) against a throwaway DB seeded via `apps/web/prisma/seed-dev.mjs`
  (400 rows of fictional companies — Hooli, Stark Industries, Wayne
  Enterprises, etc.) — closing a privacy blocker for going public. Image
  paths and filenames are unchanged.

## [0.2.0] — 2026-06-08

### Added
- **Semi-automated job-hunt pipeline** (`apps/worker/`): a Python worker that
  scans Greenhouse / Lever / Ashby boards, scores each posting against your
  resume with a local Ollama model, auto-tailors a one-page resume for high
  scorers (Claude + `tectonic`), and notifies you on Telegram.
- **Discovered Jobs** tab in the web app: a scored, filterable queue with a
  job-description + match-analysis dialog, per-job tailored-resume download
  (`GET /api/resume/[id]`), and one-click "Mark Applied" that promotes a posting
  into a tracked application.
- `job_postings` model in the Prisma schema (deduped on `(source, external_id)`,
  advancing through a `pipeline_status` state machine).
- Repository scaffolding: MIT `LICENSE`, `CONTRIBUTING.md`, this changelog,
  `.editorconfig`, a root `Makefile`, GitHub Actions CI, and a PR template.

### Changed
- Promoted `docker-compose.yml` to the repository root; it now orchestrates both
  the web app and the worker from one place (`docker compose up` from root).
- Moved `SETUP.md` and the pipeline design doc under `docs/`.
- Prisma datasource is now driven by `DATABASE_URL` so the same schema serves
  local dev and the directory-mounted Docker volume shared with the worker.

### Fixed
- Web `lint` step (and therefore CI) failed before running: the flat
  `eslint.config.mjs` used Next 15 / ESLint 9 imports (`eslint/config`,
  `eslint-config-next/typescript`) incompatible with the pinned Next 14 /
  ESLint 8 toolchain. Replaced with a standard `.eslintrc.json`
  (`next/core-web-vitals`) run via `next lint`.

## [0.1.0] — initial tracker

### Added
- Next.js + Prisma + SQLite application tracker: status KPIs, searchable and
  paginated table with inline status editing and history, CSV import/export,
  and dashboards (activity heatmap, category donut, status funnel, Sankey).
- Dockerized web app with a bind-mounted database.
