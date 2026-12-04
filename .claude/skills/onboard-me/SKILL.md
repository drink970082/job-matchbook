---
name: onboard-me
description: >-
  Use when someone wants this job-search tool (ATS / tracker / worker / pipeline)
  set up, configured, or personalized for THEIR own hunt — so it screens real
  postings against their hard requirements and holds the profile and résumé their AI
  client judges fit from. Trigger on "set me up", "get me
  started", "onboard me", or "walk me through setup" — and, just as important,
  whenever they simply describe themselves (target roles, level, a career switch, a
  résumé file or path) or their must-haves (remote-only, no relocation, visa
  sponsorship, a degree, clearance) and want the tool tuned to match jobs for them.
  Covers the full fresh-checkout walkthrough AND configuring any single input on its
  own: about-me profile, résumé ingestion, tracking categories, or hard requirements. Do
  NOT trigger for operating an already-set-up tool: adding one company (that's
  onboard-board), rewording a loaded résumé, scheduling runs, or explaining screen
  verdicts.
---

# Onboard a new user

The engine is **persona-agnostic** — it fits *any* field. Everything that makes a
run personal lives in **data the user provides**, never in a prompt. Your
job is to hold one friendly interview and turn the answers into that data, so a
first-time checkout becomes a pipeline tuned to *this* person's search.

This is the conversational counterpart to `docs/SETUP.md` Path B: same inputs, but
you interview instead of handing them a checklist. On success the payoff is a first
pipeline pass that surfaces real matches — so drive toward that, don't just create
files.

**Never touch `apps/worker/ats_worker/prompts/screen.txt`.** Generality is supposed to live
in the user's data (hard requirements, profile, résumé), not the prompt. The running
pipeline only *screens* postings against hard requirements; it does not score fit.
**The worker never reads the profile or résumé files.** They are private inputs for
the AI client (ChatGPT / Claude / Codex) that reviews jobs over MCP — the user attaches
them to that client's project or task. What the worker reads is the **candidate profile**
in the DB (title filters, hard requirements, education and experience, target roles):
`config.yaml` seeds it once, and after that it is edited in the web Settings page or
through MCP `set_candidate_profile`. The optional triage (keep/skip) stage reads the
profile's background and target roles (Step 7).

## What you'll produce (all gitignored personal data)

| Step | Artifact | How |
|------|----------|-----|
| 0 | a runnable checkout (deps, DB, template copies) | `make setup` + `make doctor` |
| 2 | `apps/worker/resume/personal_profile.txt` | you write it from the interview |
| 3 | categories (a DB `app_settings` row) | bundled `set_categories.py` |
| 4 | `apps/worker/config.yaml` `candidate:` block (seeds the DB once) | you edit the file; after the first pass, Settings or MCP `set_candidate_profile` |
| 5 | `apps/worker/resume/resume.txt` | you read their résumé → clean text |
| 6 | watchlist rows (DB) | **delegate to the `onboard-board` skill** |
| 7 | `apps/worker/.env` | you fill values the user gives (prereqs came from Step 0) |
| 7 | optional triage: education, experience, target roles in the candidate profile | Settings or MCP `set_candidate_profile` |
| 8 | first pass | `python -m ats_worker.run --once` |
| 9 | confirm the profile | the user reviews the intake summary in the web's setup checklist and clicks Confirm; until then no pass runs a screen or triage call |

Steps are **ordered but independent.** A brand-new user wants the whole run; someone
who says "just fix my profile" or "set up my categories" wants one step — do that
one and stop. Ask which they need if it's unclear.

## Step 0 — make the checkout runnable (before you interview)

Do this first on a fresh checkout, and **read the output** — it decides what you can
honestly promise in later steps. Skip it only when they asked for one specific step on
a checkout that already works.

```bash
make setup     # web + worker deps, DB, and the config templates (never clobbers)
make doctor    # one status line per prerequisite
```

`make setup` copies the two **config** templates that Steps 4 and 7 would otherwise
`cp` (`config.yaml`, `.env`) — non-clobbering, so it never overwrites a file they
already filled in. If it ran, skip those copy commands. It deliberately does **not**
create `resume.txt` or `personal_profile.txt`: those are authored content (Steps 2 and
5), and a leftover placeholder would be silently loaded as the user's real résumé.

`make doctor` exits non-zero **only** when a *universal* prerequisite is missing.
Everything else is an `[ok]`/`[no]` **status line, not a verdict** — read the rows to
pick this user's path; never demand all of them go green.

| doctor row | If `[no]` |
|---|---|
| worker python deps · database | **Blocking** — re-run `make setup`; nothing runs without these |
| screen backend | Lists every backend choice (`api` is marked metered). `[no]` = `.env` still sets a runtime setting (`SCREEN_BACKEND`, `SCREEN_MODEL`, ...) the worker no longer reads; delete it and use the flag |
| ollama | The screen has no backend. Start Ollama, **or** point `OLLAMA_HOST` at a remote/cloud instance — a local GPU is *not* required |
| codex CLI | Only needed for `--screen-backend codex` (ChatGPT subscription, `codex login`) |
| claude CLI | Only needed for `--screen-backend claude-code` (subscription, no key) |
| screen api | Only needed for `--screen-backend api` (metered for hosted vendors; `--screen-model` is required) |
| openrouter api key | Only needed for the optional `--jev` filter on the `openrouter-native` backend (`--jev-backend openrouter-native`) |
| node · docker | Only for the web app, not the pipeline |

Report what's actually missing *for the path they want*, in a line. Never fabricate a
key or token to turn a row green.

## Step 1 — gather the facts (adapt to how much they gave)

The later steps all draw on the same handful of facts. How you collect them depends
on what the user already handed you — two rules govern it: **read what they've
already said first**, and **never make them repeat themselves.**

- **They already laid it out** (a detailed ask, or a full dump) → don't interrogate
  them. Reflect back what you understood, ask only about the genuine gaps, and move
  on to writing artifacts.
- **They just said "onboard me"** with little else → **walk them through it
  conversationally** — a few related questions at a time, in plain language. This is
  often a first-time, possibly non-technical user; a warm step-by-step beats dropping
  a wall of form fields on them.

Either way you're converging on **one** artifact-ready set of answers — gather it
once, reuse it across steps 2–6. What you need to end up with:

- **Target roles** — what work do they actually want, described by the *day-to-day*,
  not just a title? Get a rough priority order (their #1 vs. would-also-take).
- **Career stage** — years / level, and where they're heading (sets "right
  seniority").
- **Dealbreakers** — the things that should *discard* a posting outright: work
  authorization / sponsorship, where they can legally work (locations / remote),
  minimum degree, security clearance, interns-only-or-not. These are HARD filters —
  distinct from "nice to have."
- **Anti-targets** — roles they'd pass the résumé screen for but don't want.
- **Genuine interests** — the one honest lever that legitimately *raises* fit
  (fintech, dev tools, climate…).
- **Résumé** — where's the file? (path to a PDF / .txt / .docx.)
- **Target companies** — any boards/companies they already want watched.

You don't need every field before you start — gather more as a step needs it. A
blank section beats a made-up one.

## Step 2 — write `personal_profile.txt` (the high-value piece)

This is the biggest lever for the AI client's review. `personal_profile.txt` is short
about-you context it judges each posting against: does this role *suit* this person,
by the TARGET / ANTI-TARGET tiers you write here?

Write `apps/worker/resume/personal_profile.txt` with these six section headers:
**STAGE**, **TARGET** (priority order),
**ANTI-TARGETS**, **POSITIONING**, **INTERESTS**, **CAVEATS**. Structure matches
`apps/worker/resume/personal_profile.txt.example`.

**Read [`references/profile.md`](references/profile.md) before you write it.** Each
section carries a scoping rule that decides whether the verdict comes out right, and
the two that bite most — TARGET must be résumé-backed, ANTI-TARGETS must be scoped to
the disliked day-to-day — are not guessable. The tiers must be résumé-backed, so read
their résumé first if you haven't; you ingest it properly in Step 5, but you need its
content now to place the targets honestly.

Show the user the draft and adjust — this file is worth a second pass.

## Step 3 — set their categories

Categories are the vocabulary the tracker files applications under (the Add /
Mark-Applied dropdowns and the donut chart). Turn their targets into 3–8 short
labels **in their words**, keeping an `Others` catch-all, and persist with the
bundled script (writes the shared SQLite via the worker DB layer; the web UI
reflects it immediately):

```bash
python .claude/skills/onboard-me/scripts/set_categories.py "Cat A,Cat B,Others"
```

Confirm the `set N categories: …` line. Tell them it now drives the Add-application
form, the Mark-Applied dialog, the table filter, and the category donut — editable
anytime from the web app's **Categories** button. (Needs the DB to exist — a "DB not
found" error means Step 0's `make setup` hasn't run; run it first.)

## Step 4 — candidate hard-constraints (`config.yaml`)

Hard constraints are the ONLY things that **discard** a posting; a missing *skill*
is not one (fit is the AI client's judgment — skills live in the résumé). Copy the
template if `config.yaml` doesn't exist yet, then edit the `candidate:` block from
the dealbreakers you gathered:

```bash
cp apps/worker/config.yaml.example apps/worker/config.yaml   # only if Step 0 didn't
```

**Read [`references/config.md`](references/config.md) for the field list and the two
failure modes** — the allowed values per field, plus the key-placement and typo rules
that make the worker fail loud at startup. Edit the file by hand, not with a script:
a YAML writer strips the template's comments.

## Step 5 — ingest their résumé

The AI client judges fit on résumé *content*, not formatting, so all it needs is clean
readable UTF-8 text at `apps/worker/resume/resume.txt`.

- **`.txt`** — copy it in.
- **PDF** — read it directly (your Read tool renders PDFs), then write the text out.
- **`.docx`** — unzip and read `word/document.xml`, **extracting the visible text (the
  `<w:t>` runs), not the raw markup**. Don't add a parsing dependency for this.

[`references/resume.md`](references/resume.md) has the fallbacks for a file that won't
render and the multi-version naming convention — read it if the résumé isn't a clean single
`.txt`/PDF, or if they want role-targeted versions. That file is gitignored personal
data; never commit it.

## Step 6 — starter watchlist (delegate to `onboard-board`)

For each company they named, hand off to the **`onboard-board` skill** — it walks the
platform → plain-HTTP → browser cascade, validates, and adds the row to the DB
watchlist through the web's write API (`add_watched.py`), which needs the web app running
and its write key: set both up first (docs/SETUP.md "enable writes", then `make up`; with
`make dev`, which does not read the root `.env`, export `ATS_API_KEY_READ_WRITE` in that
shell first), or it fails with the reason and adds nothing. Don't reimplement that here; invoke it per company. If
they named none, that's fine — they can add boards anytime in the web **Watchlist**
tab or by asking to "add <company>" later.

## Step 7 — secrets (`.env`) and the optional keep/skip filter

Step 0's `make doctor` already told you which of these are missing — don't re-probe
with `curl` or `codex doctor`; re-run `make doctor` if you need a fresh read. All that
is left is filling in values **only the user can give you**. Fill them into
`apps/worker/.env` (Step 0 copied it from the template):

- `OLLAMA_HOST` — `http://localhost:11434` locally, or the URL of a remote/cloud
  Ollama. Set it whenever the `ollama` row was `[no]` but they have one elsewhere.
- **Screen backend** — there is no default and it is not set in `.env`: pick one now
  and type it on the run command in Step 8 (`--screen-backend ollama`, free and local),
  or the pass fails `settings_invalid`. No GPU? `--screen-backend codex` (ChatGPT
  subscription, `codex login`) or `claude-code` (Claude subscription) need no key.
  `--screen-backend api` reaches any OpenAI-compatible endpoint (OpenAI, OpenRouter,
  Gemini, LM Studio, ...): it needs `--screen-model`, and in `.env` usually
  `SCREEN_API_BASE_URL` and `SCREEN_API_KEY`; hosted vendors bill per call.
- **Triage (keep/skip)** — ask separately from the screen; off is a fine answer. If
  they want it: fill the candidate profile's education rows, experience rows (title,
  company, years) and target roles / open to / not interested from what they told you,
  in the web Settings page or with MCP `set_candidate_profile`. The experience rows
  **must give their real full-time years** — the experience question skips postings
  that require more than the total, so a missing or wrong number hides real matches.
  Then `--jev-backend openrouter-native` (metered; needs `OPENROUTER_API_KEY` in `.env`)
  or `--jev-backend extract` (reuses the screen backend, no extra key; this is also what
  runs when it is left out). There are no default caps: unset means uncapped. **Tell them plainly:
  either backend sends their background and preferences with every posting to that
  provider (OpenRouter, or their screen provider).** Both are unmeasured with the
  default packs. The stage runs only with `--jev` (Step 8). Never set
  `OPENROUTER_API_KEY` for any other purpose. Leave the question packs as shipped.

**Verify, don't fabricate.** Never invent a token or key. If a prereq is genuinely
missing, say so plainly and point at `docs/SETUP.md` — a clear "you still need X" is
the useful answer.

## Step 8 — first run (the payoff)

End on the activation event — one pass, so they see it work:

```bash
cd apps/worker && python -m ats_worker.run --once --screen-backend ollama
```

(with the backend they picked in Step 7).

If they turned on keep/skip in Step 7, add `--jev` with caps (and keep them on the
daemon command); without the flag the stage never runs. Nothing caps it by default:
on `openrouter-native` add `--jev-limit 300 --jev-max-usd 0.10`; on `extract` add
`--jev-limit 40` (a spend cap with `extract` fails the pass). A metered
`--screen-backend api` also needs `--screen-limit 40`.

Screened postings land in the web app's **Discovered Jobs** tab. Once they're
happy, dropping `--once` runs it on the schedule (every 24h unless the pass interval
is stored in the web).
That's the finish line — a personalized pipeline surfacing real roles.

## Guardrails

- **Personalization is data, never the prompt.** Never edit
  `ats_worker/prompts/screen.txt`. Wrong screen verdict → fix the hard requirements.
- **DB writes go through the bundled scripts; files you edit directly.** Categories write
  SQLite (script) and the watchlist goes through the web's API (`onboard-board`); the profile, `config.yaml`, and
  résumé are files you write.
- **Don't fabricate secrets or prereqs.** Verify what exists, name what's missing.
- **`make doctor` reports; it doesn't gate.** Only its core rows (worker deps,
  database) block a run. Ollama/codex/claude/node/docker are provider rows — use them
  to pick this user's path, never as a checklist they must complete.
- **One board add ≠ onboarding.** If all they want is a single company on the
  watchlist, that's `onboard-board`, not this.
