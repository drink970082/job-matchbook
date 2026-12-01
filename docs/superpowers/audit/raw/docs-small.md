# Small-document inventory (stage 1)

What the documents outside SPEC.md and SCORING.md say about each concept. Statements are
claims, not verified against code here. Line numbers are from origin/main fa6db1d.

Read in full: README.md, CLAUDE.md, AGENTS.md, CONTRIBUTING.md, Makefile,
docker-compose.yml, docs/ARCHITECTURE.md, PRINCIPLES.md, PROGRESS.md, ROADMAP.md,
BACKLOG.md, REJECTED.md, DEVELOPMENT.md, EVALUATION.md, SETUP.md, DAILY_BRIEF.md,
docs/superpowers/specs/* (4 files), apps/worker/README.md,
.claude/skills/{session-boot,onboard-me}/SKILL.md, onboard-me/references/profile.md.

## 1. Who owns judgment (product vs AI client)

| Where | Statement |
|---|---|
| README.md:3 | Tagline: "Your job sources, evidence and application history -- available to your AI assistant." |
| README.md:9-12 | MCP tools let an assistant inspect jobs "for personal analysis and a Daily Job Brief"; screening and the JEV filter "are available as **optional assistance**". |
| README.md:14 | Flow line: collect evidence -> query with your AI assistant -> review and apply by hand -> track. No elimination step. |
| README.md:16 | "AI-led judgment and delivery are the product direction". |
| README.md:33 | Feature bullet "Assist optionally". |
| README.md:57 | Quick-start heading "Discovery and optional assistance". |
| ARCHITECTURE.md:1 | Title "ATS tools with AI-assistant judgment". |
| ARCHITECTURE.md:5-7 | Status paragraph already states the elimination-filter direction. |
| ARCHITECTURE.md:11 | Column header "AI assistant (ChatGPT / Daily Job Brief)". |
| ARCHITECTURE.md:15 | Elimination row: product owns screen and triage; AI column "Optional analysis and prioritization of the remaining set". |
| ARCHITECTURE.md:16 | Personal context: product "One candidate profile"; AI column "Resume and recommendation rubric". |
| ARCHITECTURE.md:17 | Delivery: AI column "Daily recommendation and notification workflow". |
| ARCHITECTURE.md:24-25 | Diagram nodes "Optional hard-requirements screen", "Optional JEV keep/skip filter". |
| ARCHITECTURE.md:29 | Diagram node "AI assistant judgment and Daily Brief". |
| ARCHITECTURE.md:32 | Diagram node "User-controlled resume and preferences" feeding the chat, not the product. |
| ARCHITECTURE.md:58-62 | "Query eligibility must not depend on a model verdict: a JEV `skip` is hidden by default, never deleted". |
| ARCHITECTURE.md:64 | "**Optional assistance.** The screen and JEV are bounded assistants, not the product's judgment." |
| ARCHITECTURE.md:72-74 | Personal context is "Durable task instructions or an accessible profile document". |
| PRINCIPLES.md:26-28 | P2: "ChatGPT may make contextual career judgments". |
| PRINCIPLES.md:48 | P4 title "Cheap optional assistance; the system eliminates, it does not recommend." |
| PRINCIPLES.md:56 | P4: "plus the optional JEV keep/skip filter". |
| PRINCIPLES.md:60-61 | P4 smell: "making every job buy a model call before it is visible". |
| PROGRESS.md:3-4 | "every open job the candidate can actually get, none they can't"; "Optional hard-requirements screening is supported". |
| PROGRESS.md:57 | "Optional model quality remains bounded by corpus provenance." |
| SETUP.md:16-17 | Prerequisite rows "Optional screening", "Optional triage (JEV keep/skip)". |
| SETUP.md:50, 63 | Headings "Path C -- optional standalone screening", "Path C2 -- optional triage". |
| SETUP.md:190 | "Downstream analysis rubric (optional)" lives in the AI client. |
| CLAUDE.md:87-88, AGENTS.md:93-94 | "A self-hosted job-source, evidence and tracking system that an AI client ... drives over MCP." |
| CLAUDE.md:93, AGENTS.md:99 | "optional `--jev` keep/skip filter". |
| CLAUDE.md:30-31, AGENTS.md:31-32 | "ownership boundaries (an AI client orchestrates over MCP; epic #152)". |
| session-boot/SKILL.md:48 | "ATS supplies job evidence/tools/tracking; the AI client owns primary judgment over MCP." |
| onboard-me/SKILL.md:6-7 | The tool "holds the profile and resume their AI client judges fit from". |
| onboard-me/SKILL.md:33 | "The running pipeline only *screens* postings against hard requirements; it does not score fit." |
| apps/worker/README.md:5-8 | Worker fetches and screens, "optionally followed by the JEV keep/skip filter". |
| positioning spec:60-62 | "The AI client does not own elimination. The requirements stage and the triage stage are the product's own judgment ... not optional add-ons." |

## 2. Stage names

| Name | Where it is the primary term |
|---|---|
| "requirements stage" / "triage stage" | positioning spec:50, 60; ROADMAP.md:36-37 |
| "hard-requirements screen", "the screen", "screening" | README.md:11, 33; ARCHITECTURE.md:15, 24; PRINCIPLES.md:56-58; SETUP.md:50-61; EVALUATION.md:4; apps/worker/README.md:5, 92 |
| "requirements" as the stage name in a table | candidate-profile-design.md:55-58, 81 |
| "JEV keep/skip filter", "the JEV filter", "JEV" | README.md:11, 34; ARCHITECTURE.md:25, 40; PRINCIPLES.md:56; EVALUATION.md:4-5, 25; PROGRESS.md:68; Makefile:25 ("the JEV directory") |
| "triage" with JEV in brackets | ARCHITECTURE.md:40; SETUP.md:17, 63; README.md:45; apps/worker/README.md:135 |
| "keep/skip", "keep/skip filter", "keep/skip stage" | SETUP.md:70, 89-91; onboard-me/SKILL.md:39, 209, 223 |
| "assessment" | ARCHITECTURE.md:43-45, 58-59 ("model assessments"); PRINCIPLES.md:58-59 ("separate assessment state"); BACKLOG.md:152 ("saved assessments"); apps/worker/README.md:142 ("assessment view" in preselection) |
| "evaluation" | candidate-profile-design.md:79 ("Evaluation lifecycle"), :84 ("Window"); EVALUATION.md as the name of model-quality measurement; PROGRESS.md:61 |

candidate-profile-design.md:30-31 is the naming decision: "The keep/skip stage is not named
after a model: user-facing it is **triage**, and JEV is one triage provider."

## 3. Posting states and thresholds

| Where | Statement |
|---|---|
| positioning spec:70-78 | Four states: in progress, kept, cut (stage is part of the reason), closed. Applied postings leave the lists. |
| positioning spec:80-81 | Remaining set = kept: source not closed, no application, effective status keep. |
| positioning spec:83-88 | Every stored posting is evaluated; one age setting; the pre-triage backlog is outside the states and not shown. |
| ROADMAP.md:38 | Today web and MCP show `keep, skip, discarded, pending, not_evaluated, other, closed`. |
| ROADMAP.md:37 | Triage "evaluates postings from the last 7 days, older stored postings are hidden as `not_evaluated`". |
| candidate-profile-design.md:84-89 | One window for both stages, default 7 days, on `posted_at` else `created_at`; outside it the verdict is final `not_evaluated`. |
| candidate-profile-design.md:99-105 | `verdict` is `pending / keep / skip / discarded / not_evaluated`; "With no triage backend configured, passing requirements yields `keep`." |
| candidate-profile-design.md:113-116 | Effective status = override decision, else `verdict`. |
| candidate-profile-design.md:95-98 | Fetch-time gate writes a requirements result and leaves `pipeline_status='new'`. |
| ARCHITECTURE.md:43-45 | Screening and JEV rows are "separate from `pipeline_status`. A `new` posting can carry a completed disqualification". |
| ARCHITECTURE.md:47-48 | "`list_jobs` hides a current JEV `skip` on a still-`new` posting by default." |
| ARCHITECTURE.md:68-70 | "the expiry recheck selects only `scored`/`notified` rows, so a stored `new` posting is not proof the requisition is still open". |
| SETUP.md:58-59 | Screening results live in `job_screenings` "without changing posting lifecycle status". |
| SETUP.md:83-84 | "MCP `list_jobs` hides a current `skip` by default." |
| PROGRESS.md:45-49 | Absence closes postings on five board types only. |
| BACKLOG.md:54-57 | "`max_age_days` governs both watchlist and feed". |
| REJECTED.md:135-139 | `pipeline_status` string literals are hand-duplicated across worker and web, unguarded by decision. |
| mcp-read-path-research.md:61 | MCP `list_jobs` filters include `pipeline_status`, `screen_state`, `triage_status`, `jev` keep/skip/all; web returns `p.*` including `score_detail`. |
| mcp-read-path-research.md:148-149 | `list_jobs` has a "five-vocabulary filter set". |

## 4. Scope drops and cuts: the words used

| Word | Where, and for what |
|---|---|
| "drop / dropped" | positioning spec:40 (scope drops, counted); candidate-profile-design.md:106 ("Title filter still drops postings before storage"), :129 ("dropped by title filter") |
| "discard / discarded" | candidate-profile-design.md:13, 95-98, 129 ("discarded by requirement"); BACKLOG.md:77-80 ("stub discards"), :131-134 ("wrong discard"); onboard-me/SKILL.md:117, 169 |
| "cut" | positioning spec throughout; ROADMAP.md:22 |
| "removal" | ARCHITECTURE.md:15 ("every removal carries its reason and can be overridden"); PRINCIPLES.md:55 ("a stated, rescuable removal") |
| "excluded during intake" | ARCHITECTURE.md:60-62 (fetch-time candidate/title filters) |
| "gates" | PROGRESS.md:43 ("candidate/title gates"); BACKLOG.md:22 ("title/location/age gates") |
| "skip" | the triage verdict, and the web "Not interested" override (ARCHITECTURE.md:53) |
| "override / rescue" | candidate-profile-design.md:119-121; BACKLOG.md:131-134 ("No web rescue for a wrong discard": web can only skip; rescuing a `discarded` posting needs MCP `override_triage`) |
| "hidden" | ARCHITECTURE.md:48, 59; SETUP.md:83; ROADMAP.md:37 |

## 5. Profile, resume, settings

| Thing called a profile | Where |
|---|---|
| `candidate_profile` DB row, the only candidate input the worker reads | candidate-profile-design.md:50-61; ARCHITECTURE.md:16; apps/worker/README.md:136-138 |
| `personal_profile.txt` under `apps/worker/resume/`, an about-me file for the AI client with STAGE/TARGET/ANTI-TARGETS/POSITIONING/INTERESTS/CAVEATS | onboard-me/SKILL.md:47, 130-148; references/profile.md:1-36; CONTRIBUTING.md:97-107; SETUP.md:189 |
| `resume.txt`, for the AI client; "The worker never reads the profile or resume files" | onboard-me/SKILL.md:34-36, 183-196 |
| "the JEV profile" as an MCP-settable thing | README.md:30; EVALUATION.md:16 |
| Legacy `candidate_preferences`, `jev_profile`, `jev_dir` packs | candidate-profile-design.md:7-9, 70-73; SETUP.md:189; mcp-read-path-research.md:72-73 (`get_jev_profile`, `get_preferences`) |
| `yoe-context.txt` | SETUP.md:86-87 |
| `preselection/` "profile" (allowlisted profile rendering) | EVALUATION.md:40; apps/worker/README.md:141-143 |
| tunnel-client `--profile ats-local` (unrelated tool profile) | SETUP.md:160-163 |
| "recommendation rubric", "downstream analysis rubric" held by the AI client | ARCHITECTURE.md:16; SETUP.md:190 |

Settings: SETUP.md:183-191 says the candidate profile and the watchlist are "Config seed,
then DB", and schedule, feeds and browser opt-in live in a private `config.yaml`.
runtime-settings-design.md:27-33 (decided, not built) makes the DB the only source, set in
the web only, with no `config.yaml` layer and no seed. runtime-settings-design.md:80-81 and
:117 keep a triage setting with value `off` and default off. onboard-me/SKILL.md:49 and
:167-181 have the user edit `config.yaml` by hand; ROADMAP.md:21 says "No file is edited".

## 6. Ranking, score, fit

| Where | Statement |
|---|---|
| positioning spec:155-162 | N1-N3. |
| REJECTED.md:20-25 | "Ranking or match scores as the product -- rejected"; reopen only with a held-out measurement beating chronological order. |
| EVALUATION.md:17 | A check row for "Offline preselection/ranking tooling". |
| EVALUATION.md:32 | "Ranking within `keep` is not a product goal." |
| EVALUATION.md:40 | `preselection_profile.py`, `preselection_replay.py`, `preselection_evaluation.py`: "Offline tooling; synthetic fixtures; no quality claim". |
| apps/worker/README.md:134-135 | "`jev.py` (triage, the keep/skip stage, via `ranking/`)". |
| apps/worker/README.md:141-143 | `preselection/`: "Nothing on the production path imports it." |
| PRINCIPLES.md:61-62 | Smells: "a ranked 'best match' list"; "treating a screen measurement as validation of a ranking model". |
| PROGRESS.md:65 | "old strong-fit token/cache measurements". |
| DAILY_BRIEF.md:60 | "Include eligible unscored postings and advisory screening outcomes". |
| DAILY_BRIEF.md:89-90 | The brief instructs the AI client to "Rank by the actual day-to-day work". |
| onboard-me/SKILL.md:28, 122, 132-134, 253; references/profile.md:15, 27 | "surfaces real matches"; interests are "the one honest lever that legitimately *raises* fit"; "inflates the verdict"; "raise fit". |

## 7. Daily Brief and delivery

| Where | Statement |
|---|---|
| positioning spec:64-66, N9 | An example downstream workflow; no worker stage, no delivery state, no product acceptance. |
| ROADMAP.md:42, 54 | "An example downstream workflow, not a feature"; re-scoped #94 sits in phase 5. |
| README.md:10-11, 39-41, 81-83, 103 | In the first paragraph; "Cross-day deduplication is best-effort until a persistent delivery ledger exists"; listed under "Using it". |
| ARCHITECTURE.md:11, 17, 29, 76-80 | In the responsibilities header, the Delivery row, the diagram and a "Delivery and durable state" boundary; "There is no persistent recommendation-delivery ledger (#95)". |
| PROGRESS.md:52-53 | Limitation: "No persistent Brief delivery ledger ... still needs workflow-level acceptance." |
| BACKLOG.md:148, 152-153 | "Recommendation history (#95) is conditional on observed repeats"; deferred "Brief delivery history". |
| EVALUATION.md:18 | A required-evidence row for the "Daily Brief workflow", including "unattended delivery verification". |
| SETUP.md:177-179 | Points at DAILY_BRIEF and the server's `daily_brief` prompt. |
| DAILY_BRIEF.md:1-168 | A ChatGPT Scheduled Task template with an "Acceptance checklist" (:121-153) and a "Run record" (:155-168); "#94 acceptance settings" (:5-6); the server's `daily_brief` prompt is "a compact version" (:33-34). |

## 8. Sources

| Where | Statement |
|---|---|
| README.md:87-89 | "11 platform adapters: Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Workable, Pinpoint, iCIMS, Phenom, Oracle and Jobvite; plus custom HTTP and browser recipes." |
| apps/worker/README.md:20-25 | "11 watchlist-capable sources": nine platforms plus `custom`/`browser`; `oracle` and `jobvite` are "feed-resolution-only". Same number, different set from README.md:87. |
| apps/worker/README.md:22-23, 27 | Recipes are "driven by a declarative recipe in `config.yaml`"; companies are "Set per company in `config.yaml`". |
| SETUP.md:187 | The watchlist is DB-owned after a config seed and managed in the web Sources tab, MCP `add_source`/`remove_source`, or the onboard-board skill. |
| README.md:31-32 | "the web shows the watchlist and activity read-only". |
| ARCHITECTURE.md:52-54; CLAUDE.md:97-98 | The web is read-only except Applications, Settings, "Not interested" and Sources add/remove. |
| PRINCIPLES.md:102-116 | P8: company-owned sources; stealth patching allowed for a passive interstitial; no CAPTCHA, login, proxies, rate-limit evasion; "LinkedIn/Indeed scraping is a section 4 non-goal". |
| BACKLOG.md:158-159 | "Unexplored sources: LinkedIn's public `jobs-guest` endpoint (ToS caveat, low volume) and JobSpy as an aggregator." |
| onboard-me/SKILL.md:206-207 | Calls the web tab "Watchlist"; SETUP.md:187 calls it "Sources". |
| positioning spec:188-189 | X4: LinkedIn exploration only, public surface, inside N6. |

## 9. Install and runtime topology

| Where | Statement |
|---|---|
| ROADMAP.md:18-24 | Next release: `docker compose up` starts everything; setup in the web; no file is edited. |
| docker-compose.yml:129-132 | "NO worker service -- the worker runs NATIVELY on the host". Services: `web`, `autoheal`. |
| Makefile:80 | `make up` starts "web + autoheal"; "the worker runs natively". |
| apps/worker/README.md:87-90 | "`docker compose up` ... only starts the **web** stack". |
| PRINCIPLES.md:162 | P13: "one `docker compose up`". |
| SETUP.md:3-4, 103 | "the MCP server is a separate host process your AI client starts"; stdio. |
| mcp-read-path-research.md:3, 162-181 | Approved: MCP moves into the web app on its own loopback port; `list_jobs` is ported once in #258's shape; record tools deferred. |
| PRINCIPLES.md:158 | P13: "no auth"; ARCHITECTURE.md:49-51 describes bearer keys on `/api/v1`. |
| docker-compose.yml:121 | Comment points at PROGRESS for the removed watchdog; the entry is in REJECTED.md:26. |

## 10. Mechanisms the documents still describe that candidate-profile-design.md deleted

candidate-profile-design.md:90-92 deletes `--rescreen-screened`, the JEV policy hash and the
source-revision re-queue.

| Where | Statement |
|---|---|
| REJECTED.md:107-109 | "a stored version/hash plus an explicit one-shot re-run (`--rescreen-screened`, JEV's `policy_sha`) covers it". |
| EVALUATION.md:16 | "A policy-hash change re-queues every verdict; budget the re-drain". |
| apps/worker/README.md:95-97 | "Successful results are cached until an explicit one-shot re-screen". |
| mcp-read-path-research.md:62, 72 | "policy hash", "`reassessOnChange` rule", `get_jev_profile`, `get_preferences`. |
| README.md:30 | MCP tools "set preferences and the JEV profile". |
| BACKLOG.md:22-23 | "before moving preferences into the DB (#157)". |
| SETUP.md:86-87 | "State your years of experience in `yoe-context.txt`". |

## 11. Legacy vocabulary from the retired fit scorer and alerts

| Where | Statement |
|---|---|
| PRINCIPLES.md:24 | P1 smell: "auto-sending anything beyond the alert". |
| PRINCIPLES.md:32 | P2: "not the 4B". |
| PRINCIPLES.md:40-41 | P3: "a spurious alert costs one click (discard/reopen exist for exactly this)". |
| PRINCIPLES.md:158-159 | P13: "no cloud beyond the three external APIs". |
| ARCHITECTURE.md:68-70 | Expiry recheck "selects only `scored`/`notified` rows". |
| CLAUDE.md:100, AGENTS.md:106 | "The old fit scorer and Telegram alerts are removed." |
| README.md:67-68 | Fetch-only "still uses ... the existing expiry/retry flow". |
| CONTRIBUTING.md:9 | "The semi-automated pipeline worker". |

## 12. The document system itself

- **Read order contradicts itself.** DEVELOPMENT.md:17-19 and its kickoff template (:234)
  say read SPEC, PROGRESS and PRINCIPLES whole "before touching anything".
  session-boot/SKILL.md:15-17 says SPEC is "too big to read whole, every session" and
  PRINCIPLES is for a fork only (:58-60). CLAUDE.md:11-14 agrees with the skill.
- **Spec lifecycle contradicts itself.** DEVELOPMENT.md:48-51: a spec "is deleted in the PR
  that lands its work". DEVELOPMENT.md:100-103: move its Status header to `shipped <date>`.
  CLAUDE.md:49-51 forbids `SHIPPED` markers. candidate-profile-design.md:3 still says
  "approved" with all four slices merged (PROGRESS.md:13-14).
- **Merge authority contradicts itself.** DEVELOPMENT.md:169 lets a session merge its own PR
  after CI and a fresh-subagent review. DEVELOPMENT.md:222: "Do not self-merge or deploy."
- **Branch naming.** DEVELOPMENT.md:127 and CONTRIBUTING.md:75 require `feat/ fix/ docs/
  chore/`; the live worktrees are named `worktree-*`.
- **CLAUDE.md and AGENTS.md** carry the same rules. AGENTS.md has a "Skills" section
  (:78-89) CLAUDE.md lacks; CLAUDE.md has "Delegate rarely" (:73-76) and the PreToolUse hook
  clause (:117) AGENTS.md lacks. Both carry the same "What this is" paragraph.
- **Truth hierarchy.** CLAUDE.md:16-17 "SPEC ... Source of truth". ROADMAP.md:10-12:
  ARCHITECTURE defines boundaries, SPEC current behavior, PROGRESS branch claims, issues
  scope and status. ROADMAP.md:3-8: the positioning spec's Not doing list is the test for
  scope. DEVELOPMENT.md:206-210: issues own open/closed status. No document ranks the
  positioning spec against SPEC or ARCHITECTURE when they disagree.
- **Sizes.** SPEC.md 2,919 lines; CHANGELOG.md 4,179; SCORING.md 864. session-boot
  estimates SPEC at about 50k tokens.
- **INTENT.md.** `docs/superpowers/audit/INTENT.md` does not exist. An untracked 16-byte
  `INTENT.md` stub sits in the main checkout root.
