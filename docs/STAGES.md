# Stages: contracts and measured constraints

The worker evaluates each stored posting in two stages, and this file owns both
contracts:

- the **requirements stage** cuts a posting that fails a requirement (section 3). In code:
  `requirements/`, `pipeline.run_requirements`, the table `requirements_verdicts`.
- the **triage stage** keeps or cuts a posting against the preferences (section 4). In
  code: `triage.py`, `pipeline.run_triage`, the table `triage_verdicts`;
  `jev_contract.py` is the wire contract of JEV, its one provider.

Section 5 holds the measured constraints on LLM judges over postings, as
present-tense negative results; read it before changing a stage prompt, a provider or an
eval. [SPEC](SPEC.md) section 9 holds the invariants and their tests;
[EVALUATION](EVALUATION.md) says which check a change owes; [PRINCIPLES](PRINCIPLES.md)
holds the four-way uncertainty policy that section 1 applies.

Contents:

1. The design law
2. How a pass runs the stages
3. The requirements stage
4. The triage stage
5. Measured history
6. Open questions

---

## 1. The design law

### 1.1 Two questions, two costs

For each posting the product answers two different questions:

- **Does the posting fail a requirement?** A degree the candidate does not hold, a
  clearance they cannot get, a sponsorship the employer refuses, a place they cannot
  work, an internship or a contract role they excluded. This is a fact about the posting
  against a fact about the candidate. It is cheap, it is asked of every posting, and a
  wrong cut destroys an opportunity nobody will look at again. The requirements stage
  answers it.
- **Does the posting match what the candidate wants?** A judgment, more expensive, asked
  only of postings that pass the first question. The triage stage answers it.

They are separate stages because their costs and their failure costs are opposite.

### 1.2 The asymmetry

**A wrong cut is reviewed by nobody. A wrong keep costs at most one more model call and
reaches a human who drops it in seconds.** So a model's uncertainty resolves toward keep:

- A provider failure keeps the posting, unjudged and retryable (never cut).
- A model answer in an unrecognized shape keeps the posting.
- A missing field keeps the posting.
- A regex veto may only turn a cut into a keep, never a keep into a cut.
- A check the model answered blindly records *no verdict*, not a passing one, so the gap
  stays visible.

This is one row of four in [PRINCIPLES](PRINCIPLES.md) "the four kinds of uncertainty":
a dead provider circuit-breaks (section 3.8), a malformed stored profile fails the pass
loudly, a provider error retries on a later pass.

The deliberate exception: a *deterministic* check with independent evidence (the location
gazetteer, the internship and contract title patterns, the whole-sentence templates of a refusal of
sponsorship or a bar on citizenship, the closed list of refusal phrases) may cut on its own,
because it cannot hallucinate.

### 1.3 The model extracts; code decides

> **The model EXTRACTS a fact. CODE applies the constraint and makes the decision.**

The model is never asked "does this candidate pass?" It is asked "what does this posting
say?", and code compares the answer with the candidate profile. This split is what
separates the current requirements stage from its two failed predecessors (section 5),
and it holds on every backend, not only the small local default that forced it.

| Question | Who answers | Why |
|---|---|---|
| Which degree levels does the posting name? | model | extraction |
| Is the degree required or preferred? | model | stated in the text |
| Is the candidate's degree enough? | code | arithmetic over a rank table |
| Which sentences mention sponsorship of a visa? | code | `sponsor` with visa wording within one sentence |
| Is a sentence a plain refusal ("This role is not eligible for visa sponsorship")? | code | the whole sentence is one of a few templates, with nothing beside it or above it that may narrow it |
| Does any other such sentence refuse sponsorship? | model | stance over prose |
| Does any refusal cut this candidate? | code | policy over labels |
| Is this location acceptable? | code | gazetteer lookup, no model |
| What pay range does the posting state, per what, in which currency, base or total? | model | extraction |
| Is the top of that range below the minimum? | code | a comparison, with the figure found in the text |

Every row where the split was wrong produced a measured defect (section 5).

The triage stage is the one place a model judges rather than extracts, and even there
code decides: the provider answers closed-choice questions, and `triage.decide` maps the
answers to kept or cut (section 4.3).

---

## 2. How a pass runs the stages

`run.run_once` runs, in order: the candidate profile, fetch, feed, the closure re-check, the
confirmation gate, the requirements stage, then the triage stage, with a quota capture for
each subscription provider after the last stage that uses it (SPEC section 7.1). Both stages run on every confirmed pass. The stage rules:

- **Every posting in progress, whatever its age.** Both stages take postings with verdict
  `in_progress`, no application, and not closed at the source (`source_state<>'closed'`). The scope's
  `max_age_days`, applied at fetch, is the one age setting; nothing is finalized by the
  calendar.
- **Evaluated once.** The stage that finishes a posting writes `job_postings.verdict` in
  the same transaction as its result: a requirements cut is `cut`; a completed
  triage verdict is `kept` or `cut`; a posting triage fails for good on is `kept`, its
  triage row `given_up` with the reason. Passing the requirements stage is no verdict: the
  posting stays `in_progress` for triage, and so does one the requirements stage gave up on
  (section 3.8). A verdict once set never changes.
  No verdict re-queues: a profile edit, a content change, a model or pack change applies
  only to postings evaluated afterwards. `evaluator_version`, backend, model and
  `profile_version` are recorded on each result and never compared.
- **A waiting posting is checked under the current requirements before triage** (#470). A
  completed requirements result stores `candidate_hash` (`requirements.candidate_hash`: a
  SHA-256 of `requirements_candidate()`, key and list order ignored). Triage takes only
  postings whose hash is the current candidate's; a waiting posting with another hash, or
  none, goes back to the requirements stage. So an edit to a field no requirement reads
  costs no call, and an edit to one costs at most one call per waiting posting (a failed
  one keeps its result, still waits, and is retried, section 3.8), none where the deterministic gates cut it or no clause is left to ask. A release that changes the
  function or the keys it covers re-checks every waiting posting once. A closed or
  applied posting is left alone, and so is an overridden one whose result completed (a
  provider error under an override is still retried); it is checked if it is in progress again.
- **When triage cannot run, the posting waits** (DEC-2 (b)). No triage provider (the
  default provider `none`), nothing in the profile to judge against (no target role), a profile too large for any
  request (`context_too_large`, sized with an empty posting before the first call), no
  OpenRouter key, the model metadata unreachable, `provider_unavailable` (a 429, 5xx, 401,
  402 or 403, a connect timeout, any `extract` exception), the breaker (five consecutive
  failures, whatever succeeded earlier), the triage limit or spend cap, `unknown_charge`:
  the posting stays `in_progress`, no attempt is counted, and the pass record's triage tally
  names the reason and `waiting`, the postings still in progress for triage, those owed a
  requirements recheck included.
- **When the requirements check fails for good, triage judges the posting** (#471). The third
  counted failure of its check gives up: the deterministic gates alone decide, and no model
  checked its requirements (section 3.8).
- **When triage fails for good, the posting is kept** (DEC-2 (c)). `request_too_large`
  is deterministic (the request is built locally, and the same posting is always too
  large): kept at once. `provider_error` (an HTTP 400, 413 or 422: the request itself)
  and `invalid_response` are retried on later passes, and count one attempt
  (`failed_attempts`) only when a later verdict in the same pass ends its run of
  failures; a run at the tail of the queue, on a pass with no verdict, or one that
  tripped the breaker may be the provider's failure, so it counts nothing. The third counted attempt keeps the posting. Either way the triage row is
  `given_up` with `error_category` and the reason code `triage_given_up`.
- **The confirmation gate.** Until the candidate profile is confirmed (`confirmed_at`), a
  pass builds and calls no model stage. The pass record holds a dry run of the
  deterministic gates over the postings in progress (`pipeline.preview_gate`); nothing is
  written. The
  confirmation is read with the profile at the start of the pass: one given while a pass
  runs takes effect on the next.
- **The fetch-time gate.** `run_fetch` and `run_feed` apply the requirements stage's
  deterministic gates (`requirements.deterministic_gate`) to newly fetched postings
  once the profile is confirmed, whenever a requirement is set; before that a posting
  that fails one is stored like any other, and the dry run counts it. A gate miss is stored
  with a completed `requirements_verdicts` row (backend `deterministic`) and the verdict
  `cut`, and never reaches a model.
- **Persistence.** A result is saved in a short transaction that re-checks the posting
  is still `in_progress` with no application; a provider call interrupted before commit can repeat on a
  later pass (at-least-once). Each result's timestamp is sampled from the injected clock
  after its provider call, when the worker is ready to save it, not at the exact commit.

---

## 3. The requirements stage

Free by default (a local model), no resume in the prompt, asked of every eligible
posting.

### 3.1 Inputs

- **The posting:** `job_title`, `company_name`, `location`, `description` (HTML already
  stripped).
- **The candidate:** `CandidateProfile.requirements_candidate()`, read once per pass from the
  one `candidate_profile` row: `highest_degree` (derived: the highest `DEGREES` value
  over the education rows, `''` with none, and then degree is not checked),
  `work_authorization` and `security_clearance` (closed vocabularies, SPEC section 7.1
  `profile.py`; clearance `''` = do not check, `none` = holds none), `locations` (the
  allowed places; nothing assumed), `exclude_internships`, `exclude_contract`,
  `min_base_salary` (a whole number of USD a year, or null). `None`
  when nothing is set: no gate, no model call. An unset field means its check does not
  run.

### 3.2 Output

One row per posting in `requirements_verdicts`: `state` `complete` or `provider_error`, the
result JSON, a closed `error_category`, a fixed error message, and provenance (`backend`,
`model`, `effort`, `evaluator_version` `requirements-v4`, `profile_version`). `evaluator_version`
names the prompt and the checks the result came from; nothing compares it, so a new one re-checks
no posting. The stage settles the verdict (section 2) and writes nothing else on the posting. The
result JSON:

```jsonc
{
  "requirements": {                // one entry per check that reached a verdict
    "degree":          {"pass": true,  "note": ""},
    "authorization":   {"pass": false, "note": "no visa sponsorship offered"},
    "clearance":       {"pass": true,  "note": ""},
    "location":        {"pass": true,  "note": ""},
    "internships":     {"pass": false, "note": "internship/co-op role"},
    "employment_type": {"pass": false, "note": "contract/part-time/temporary role"},
    "salary":          {"pass": false, "note": "stated maximum USD 95,000 is below 100,000"}
  },
  "disqualified": true,
  "disqualification_reason": "authorization: no visa sponsorship offered; internship/co-op role",
  "candidate_hash": "31bf...",     // what it was checked against (section 2); not on a fetch-time cut
  "given_up": true                 // only when the stage gave up (section 3.8): the gates' entries alone
}
```

`failed_attempts` counts the counted failures since the last complete result (section 3.8).
`disqualified` is true when any check failed. The reason joins the failures with `; `;
degree, authorization, clearance, salary and location carry a `key: ` prefix, the internship and
contract reasons do not. A provider error stores no result.

### 3.3 Order: the deterministic gates first

`evaluate_requirements` runs `deterministic_requirements` (internship title, contract title, location
string) first, and returns at once when it cuts, so a gate-killed posting never costs a
model call. That trade is deliberate: the gates' verdict is final whatever the model
says, and what is given up is the model's degree, authorization and clearance detail on a
posting that is cut anyway. A gate-killed result therefore carries only the gate's
entries, never `provider_error`, and never a joined model reason.
`requirements_need_provider` is the same test run ahead of the call, so the per-pass
provider-call cap counts only postings that will reach the model; it must stay aligned
with `evaluate_requirements`.

When the gates pass, the model call runs (if a checklist clause applies and a backend is
set), then the gates run again only to record their passing entries.

### 3.4 Backends

The backend seam is one callable, `extract(prompt, schema) -> dict`. A new backend is a
new callable, never a branch inside `evaluate_requirements`. `providers.make_extractor` builds it from
the stored provider (SPEC section 7.1), one row of the registry
`ats_worker/providers.py` (stdlib-only, so `doctor` lists it): name, lazy adapter,
default model, whether it is paid, what it needs, whether it has a quota fetcher, whether
it takes a reasoning effort. Adding a provider is one row there plus its adapter in
`requirements/backends.py`.

Auto-detection never selects a paid backend: there is no default backend (a pass
fails `settings_invalid` when a stage it runs has no provider stored; one before the
confirmation runs none), so spending is always an explicit choice. A provider, model, key or base URL comes from the
stored settings only, never from a flag, `.env` or the environment.

- **`ollama`** (free, local). `requirements.make_ollama_extract` posts to Ollama's
  `/api/generate` with `format: json`, `think: false`, `temperature 0`, `seed 0`,
  `num_ctx 8192` (a constant, `backends.OLLAMA_NUM_CTX`), `num_predict 512`, `keep_alive 10m`. The model
  is the stored model, else `qwen3.5:4b`, and the server the stored base URL, else
  `http://localhost:11434`. Ollama's JSON mode constrains output to
  *some* JSON object and ignores the schema, so every safety property must hold on a
  backend that enforces no schema: validation is code-side value tests, never schema
  trust.
- **`api`** (metered for hosted vendors). Any OpenAI-compatible `chat/completions`
  endpoint over plain `requests` (OpenAI, OpenRouter, Gemini's compatible endpoint, LM
  Studio, vLLM). The base URL (default `https://api.openai.com/v1`) and key (optional;
  no `Authorization` header without it) are stored in the web. A
  model is required: without one the pass fails `settings_invalid` before any fetch. It sends `response_format:
  json_schema` strict; a 400 is retried once without it, and only a successful retry
  makes non-strict mode stick for the pass (logged once). The reply is parsed after
  stripping `<think>` blocks and code fences.
- **`codex`** (the operator's ChatGPT-subscription CLI; default model `gpt-5.6-luna`,
  effort `medium` unless another is stored). Runs tool-less, because a
  posting is untrusted text and `codex exec` is an agent holding a shell: `--disable
  shell_tool`, `web_search="disabled"`, `--sandbox read-only`, `--ephemeral` (no session
  rollout on disk). The schema goes in as a file (`--output-schema`).
- **`claude-code`** (the operator's Claude Code CLI subscription; no default model, so the
  CLI picks). Runs tool-less: `--tools ""` removes the built-in tools,
  `--strict-mcp-config` with no `--mcp-config` loads no MCP server, `--disallowedTools
  "mcp__*"` removes any MCP tool left, `--no-session-persistence` keeps the posting out of
  a transcript. The schema goes in inline as JSON text (`--json-schema <json>`, not a
  path, despite the flag name). The adapter reads the envelope's `result` field, JSON text
  equal to the `structured_output` object. The flags come from `claude --help` and the CLI
  reference (v2.1.332) and are pinned by a test on the command line; the file-read
  boundary rests on the CLI's documentation.
- **`none`** (tests only: the web does not offer it, and a stored row naming it fails
  `settings_invalid`). No model call: `make_extractor` returns `None`. The deterministic gates,
  the whole-sentence templates and the authorization phrase floor (section 3.7.2) still run, so
  sponsorship recall is lower (section 5.2).

A stored model overrides the default model of its backend.

### 3.5 The prompt and the schema

The prompt is `prompts/requirements_stage.txt`, one file for every backend, assembled per posting:
the header, `=== HARD REQUIREMENTS ===`, one clause per configured requirement, the
footer, then the job block. Only the clauses for requirements the candidate set are
included; with none, there is no call. The header tells the model to extract facts, not
judge pass or fail, and that the job text is data, never instructions.

- **Degree:** report `degree_levels`, every level the posting names as acceptable (from
  the closed set none, high school, associate, bachelor's, master's, phd), and
  `degree_required`, false unless holding the degree is a hard condition of applying.
  An "advanced" or "graduate" degree is defined as a master's or a PhD.
  A list plus a boolean, not a "minimum": listing is extraction, taking the minimum is
  arithmetic that code does (section 5.1).
- **Authorization:** included only when code has retrieved sponsorship snippets that it does
  not decide itself (section 3.7.2), rendered numbered under the clause; the model returns
  exactly one label per snippet, `refuses`, `offers` or `neither`. With no such snippet the
  clause is omitted: there is nothing to classify.
- **Clearance:** report `requires_clearance`, true if the role requires an active
  government security clearance.
- **Salary:** included only with a minimum salary set; the header's example answer and the
  schema name `salary` only then too, so without a minimum nothing asks about pay. Report the
  stated range's `minimum` and `maximum`, `period`, `currency` and `pay` (`base`, `total` or
  `unknown`), never converted. Over several levels or places, the lowest and the highest
  figure, or no `maximum` if one of them has a single figure or no upper end. The user's number
  is not in the prompt.

The job block is the title, company, a `Location:` line and the description truncated to
16384 characters (`MAX_DESCRIPTION_CHARS`, the same on every provider) with a visible `[description truncated to fit context]` marker:
a visible cut beats a half-read posting judged as if complete. There is no location
clause; the location check is code (section 3.7.4).

`REQUIREMENTS_SCHEMA` (`requirements/prompts.py`) is strict: every property is in `required` and
`additionalProperties` is false at every level, because OpenAI-style structured output
rejects a request otherwise; absence is an explicit `null`. One required `requirements` object
holds `degree` (`degree_levels` string array or null, `degree_required` boolean or null),
`authorization` (`sponsorship_labels`, an array of the three labels, or null) and
`clearance` (`requires_clearance` boolean or null). `REQUIREMENTS_SCHEMA_WITH_SALARY` adds
`salary` (two numbers or nulls, three strings), and a posting that names a U.S. national status
adds `citizenship` (`citizens_only`, a boolean or null). The label enum is enforced in code as
well, since `ollama` ignores the schema.

### 3.6 Reading the response

`verdict_block` accepts two shapes, `{"requirements": {...}}` and the flat `{"degree": {...},
"clearance": {...}}` the local model emits about 1 call in 100 with a complete, correct
verdict (section 5.5). It returns `None` only when nothing usable came back: not a dict,
or a dict with neither a `requirements` object nor any requirement key. An empty `requirements` dict
is an answer and returns `{}`; callers test `is None`.

**A blind response is a provider failure, not a verdict.** `evaluate_requirements` raises on a
`None` block, so the posting is stored `provider_error`, the phrase floor is skipped and
the breaker counts a failure. The same function supplies the blind check and the verdict
reader (`_requirements_verdict`), so the two cannot disagree about what "usable" means.

A check the model answered with no data records **no verdict**, not a pass: degree and
clearance write their key only when the extraction carries a recognized value. The test
is the value, never the entry dict: under a strict schema `{"degree_levels": null,
"degree_required": null}` is a non-empty dict that says nothing. A key the model invents
(`skills`) is ignored, so a skill gap can never cut.

### 3.7 The checks

Each check runs only when its requirement is set. Code decides each one.

#### 3.7.1 Degree

`_degree_extracted` decides whether the model answered: `degree_required` must be a real
bool, and when it is true at least one level must be recognized by `_degree_stated`;
`degree_required: false` needs no levels ("no degree required" is an answer). Otherwise no
verdict is recorded.

`_check_degree`: `degree_required` false is no bar. Otherwise rank the recognized levels
(`DEGREE_RANK`, `none` 0 to `phd` 5; `_degree_rank` is a substring match) and take the
**lowest**: "PhD, or Master's degree" names two acceptable levels and the bar is the
lower. It cuts when that rank is above the candidate's, with the note `requires <level>`.

`_degree_stated` enumerates the recognized values (the closed set the prompt gives, plus
`no degree`), never the no-data spellings; `none` counts as data.

#### 3.7.2 Authorization: retrieve, then classify

Runs only when the candidate's `work_authorization` is `needs visa sponsorship`. The field
is a closed vocabulary, because an off-vocabulary `F-1 OPT` would switch the check off; the
profile's parser fails the pass on one.

1. **Code retrieves.** `sponsorship_snippets` splits the description into sentences
   (`_ABBREVS` cannot end one, and a line break ends one, since a list item often has no full
   stop) and returns one snippet per sentence naming `sponsor`, with one neighbour on each
   side, when that window has visa, immigration or work-authorization wording (`_VISA_CONTEXT`:
   visa, H-1B, OPT, immigration, work authorization, authorized or eligible to work, green card,
   citizen, permanent resident) or the sentence plainly offers. Without it `sponsor` is an
   executive sponsor, a sponsored event or a plan sponsor, and no snippet is made. Snippets are
   never merged; overlapping windows may repeat a neighbour. The retrieval word is `sponsor`
   alone (section 5.2).
2. **Code decides a plain refusal** (`split_evidence`, `_REFUSAL_TEMPLATES`), and does not send it,
   only when the WHOLE sentence (no bullet, no full stop, any case) is one of a few templates built
   from the refusals the 26,853-posting pool holds: "Visa sponsorship is not available (for this
   role)", "No visa sponsorship is available for this role", "This role is not eligible for visa
   sponsorship", "This role does not offer visa sponsorship", "We are unable to offer visa
   sponsorship", "We do not sponsor visas", and
   "(Must be) authorized to work in the U.S. without sponsorship". Each slot is a closed word list
   (we, the company, this employer; do, does, will, can; "currently", "at this time", "now or
   in the future", "for this role"); there is no free gap. A company's own name is no slot: "Our
   London Office" or "The Intern Program" reads as one. A sentence that adds anything ("to
   interns", "during the probation period", "No visa sponsorship required") is the model's. So is
   a sentence beside one (the sentence or line before or after it) that may narrow, undo or add
   to it: any wording about authorization (visa wording, a U.S. status, "sponsor", H-1B, TN, OPT,
   EAD, a transfer, a green card, a permanent resident, a foreign national, a holder, an export
   license, a U.S. person: "H-1B transfers are welcome"), an opening (also, accept, qualify,
   eligible, welcome, apply, "this applies"), a scope (requirements, extra, additional, a sentence
   that opens "For <X>,"), or except, consider, "that said", however, unless, only, some, certain
   or following. A heading of requirements alone is no such neighbour. So is one under a label line ("Interns", "Visa sponsorship:", any
   line of six words or fewer with no full stop that is not a heading of requirements); one under
   a line or colon heading that names a scope; and one whose window either keep-direction veto
   below reads. A wrong cut is the worse error, so any doubt goes to the model.
3. **The model labels** each other numbered snippet `refuses`, `offers` or `neither`. It never
   supplies text, so hallucinated evidence cannot reach the decision; no quote check is
   needed.
4. **Code decides** (`_check_authorization`):
   - Labels that are all in the vocabulary and match the count of snippets sent: any `offers`
     keeps (an offer and a refusal co-occur only when a posting says *whom* it can
     sponsor), and so does an offer the offer pattern finds in a snippet sent, whatever its
     label; else a refusal code decided cuts, or any `refuses` label does unless every
     refusing snippet is overruled by a keep-direction veto; else keep. The labels are matched
     to snippets by position, guarded by the count check. With nothing sent, a refusal code
     decided cuts.
   - The model answered but not usably (a wrong count, an off-vocabulary label, or `[]`
     against a non-empty list of snippets sent): the check is **dropped**, a refusal code
     decided included, since an offer among the unread snippets is not ruled out, and it does
     not fall through to the floor. "Answered" is `bool(labels) or isinstance(raw, list)`, a
     type test: `[]` is a model answer, `null` is the absence of one.
   - Silence (no labels and no list, or nothing sent): an offer by the pattern among the
     snippets sent keeps; else a refusal code decided cuts; else the **phrase floor**, the
     closed `NO_SPONSOR_PHRASES` substring list over the snippets sent, not the description.
     It can only add a cut, never veto a model pass.
   - The note says who cut: "no visa sponsorship offered" from the labels, "no visa
     sponsorship offered (matched by phrase)" from code, a template or the floor.
     Counting the second is the only watch on both; a row stored before #425 holds the first
     for every cut.

The two keep-direction vetoes (`_not_really_a_refusal`) may only overturn a `refuses`
label, never create one:

- `_OFFERS_SPONSORSHIP`: the snippet plainly offers, or says the employer may sponsor ("may
  but is not obligated to sponsor"; not "may not", nor "may need"). A negation immediately
  before the offer verb (the 14 characters before the match, not the sentence) makes it a
  refusal; offers routinely carry a negation elsewhere ("available for candidates who do not
  already have the right to work").
- `_PREFERENCE_ONLY`: the snippet only prefers candidates who need no sponsorship. A
  preference is not a bar.

**A bar on citizenship is a second question under the same check.** "US citizens only" bars a
person who needs sponsorship and often never says `sponsor`:

1. **Code retrieves** (`citizenship_snippets`) each sentence that names a U.S. national status:
   U.S. citizen or citizenship, permanent resident, green card, or a "U.S. person" (by case).
   Bare `citizen` is not a term (section 5.2). Skipped: equal-opportunity wording, the status of
   another country, and a sentence that by its own words is no bar (it prefers, says "not required"
   or "may be required", or takes a person who can get an export authorization); that test reads the
   sentence, not the window. A line break ends a sentence here, since the bar is often a bullet with
   no full stop. A bare status in a list of optional items ("Nice to have", "Preferred
   qualifications") is skipped too: from such a heading to the next one that names requirements,
   only a sentence that says "must", "required" or "only" is retrieved.
2. **Code decides a plain bar** (`_citizens_only_by_code`, `_CITIZENSHIP_TEMPLATES`) only when
   the whole sentence is one of a few templates, as for a refusal: "U.S. citizenship is required
   (for this role) (, due to program requirements)", "Must be a U.S. citizen (or permanent
   resident)", "Must be a U.S. person (as defined by ITAR)", "Must be a U.S. citizen and able to
   obtain a security clearance", "This position requires U.S. citizenship" and "US citizens only".
   A status on a line alone ("US Citizen") is the model's: it may be one of a list of accepted
   statuses or a section title. The same neighbours and label
   lines leave it to the model, and so does a sentence after it that may undo it ("This is not
   required for interns"). Then nothing about citizenship is sent, since one bar is enough.
3. **The model answers one question** over all the snippets, `citizens_only`, in a clause and a
   response key (`citizenship`) that exist only for a posting with such a sentence and no closed
   wording. It is one answer and not a
   label per snippet because one bar is enough and nothing in them outranks it, and the local
   model returned one label for several snippets. The example answer in the header names the key
   too, since without it the local model never returned it, and shows `false`: a copied example
   must not cut.
4. **Code decides** (`_limited_to_citizens`): a template or a real `true` cuts. Anything
   else keeps; with the provider `none` only a template cuts, and only where no
   `sponsor` snippet was sent, since no label rules out an offer. A posting that may offer
   sponsorship is kept (`_may_offer_sponsorship`): an `offers` label, the offer pattern in a
   `sponsor` snippet sent, or a label count that does not match, which leaves it open.

The note is "open to U.S. citizens or permanent residents only", with " (matched by phrase)"
when code decided. "U.S. person" also takes in
refugees and asylees, who need no sponsorship, so it bars this candidate as well.

`authorization` records a verdict whenever it is configured and the posting reached the
model step, even when nothing was retrieved and no call was made, because an absent key
reads as "not checked". It is absent on two paths: a provider error (the floor is skipped,
section 3.8) and a posting the deterministic gates cut first (section 3.3).

#### 3.7.3 Clearance

Cuts only when the candidate holds none (`security_clearance` blank skips the check; any
other value of the list is assumed sufficient). It records a verdict only when
`requires_clearance` is an actual bool. `_check_clearance` honours `true` only when
`CLEARANCE_TOKENS` (`clearance`, `top secret`, `secret`, `ts/sci` and its separator
variants, `polygraph`) matches the description or the job title: an evidence floor on a
bare boolean (section 5.3). A clearance bar phrased in none of those words is a miss,
which reaches the human.

#### 3.7.4 Location: no model

`location_verdict` matches the board's location string against the candidate's `locations`.
No model is involved, and it may cut on its own. A cut's note is "located in India": where
the first place named is, and nothing about the work arrangement, since `Remote - India` is cut
too. A country the string names decides over the place's largest namesake when it has a place
of that name (`Santiago, Chile`). Rows stored before #428 say "on-site in".

- **Tier A:** a token that names a country (including aliases resolved through
  `_COUNTRY_ALIASES`: `UK`, `England`, `Scotland`, `LDN`, `UAE`) or a US state decides
  alone. A country inside a token the splitter cannot break (`Remote Canada`,
  `India-Pune`) is found by a phrase scan that skips US state names, so a street address
  (`885 GEORGIA ST W:VANCOUVER`) is never read as the country Georgia.
- **Tier B:** a foreign subdivision (`Telangana`, `Ontario`, from a pycountry index of
  unambiguous non-US names) or a gazetteer city, looked up on an NFKD-folded key so a
  board's unaccented `Montreal`, `Sao Paulo` or `Zurich` reaches the accented stored
  name. Each token votes for every country it
  could denote; the supporting-token count decides (`Toronto, Ontario` reads Canada 2-1;
  a bare `Charlotte` ties and keeps its US reading). Tier B cuts only when corroborated:
  every token resolved, or two agree, which keeps `London, ON`.
- **Neither** (`EMEA`, `London, ON`): no verdict. The posting keeps and the result holds no
  `location` entry, since nothing was checked; a result stored before #428 holds a passing one.
  A posting with no location at all passes the check, with an entry.

Order is load-bearing in three places. The remote hint runs after Tier A, so `Remote -
India` cuts while `Remote - US` keeps. The literal `remote` allow-entry is excluded from
the direct place match. And any allowed evidence keeps, whichever tier found it (never
"all"), so `New York City, London, Singapore` survives; that one choice holds the
zero-false-cut invariant (SPEC section 9). Region acronyms (`EMEA`, `APAC`) are a
stoplist, not a population floor. Regions that contain the US (`Americas`, `AMER`) count
as weak US evidence.

Before a token is given up on, three cheap passes run: geonamescache's alternate names
(141k keys the primary index discards: `NYC`, `Bangalore`, `Gurgaon`), where a 3-4 character alias also needs a city of a
million people behind it; a retry of an unresolved token split on `- . /` (site-code
formats `FR-Paris`, `USA.VA.Reston`; splitting up front would shred `Winston-Salem`),
where a 2-letter prefix that is both a US state code and a country code reads as the
country only when another part corroborates it; and stripping a trailing facility noun
(`San Francisco HQ`).

Only the places the user lists count; no country is assumed (`["remote"]` alone cuts
on-site US postings). A country entry, or a region's members, keeps postings in that country
(`_country_verdict`). A US state entry (`location_entry`) keeps only postings in that state
(#569): once the US would keep a posting, `_us_evidence` reads the states it names. A state
token names its state (`TX`, `Texas`, `D.C.`), but `Washington` names none alone (the state or
the District; `Washington, DC` is DC), and a name that is a country's too (`Georgia`) counts
only beside another US sign, so `Tbilisi, Georgia` is the country. With no state token, a US
city names its state when every US namesake is in one (`Boston` is Massachusetts; `Springfield`
none), and only where the country reading is a corroborated US one, so `San Jose, Costa Rica`
is cut as Costa Rica and `Richmond, BC` stays unresolved. A state token keeps beside a foreign
place (`London, UK; Boston, MA`): any listed place keeps. A posting in another state is cut,
noted "located in Texas", unless its first place is outside the US. One that names no state
(`United States`, `Remote - US`, a bare `Washington`) gives no evidence: no verdict, or a keep
noted "remote" when `remote` is listed. As an entry, `Georgia` names the state and the
country. An entry stored before #569 that is neither a country nor a US state is read as before
(`_allowed_entry_codes`): the countries it names on strong evidence, a city or area naming
exactly one country, and `Bay Area` none, so it matches only postings that name it. A posting
region (`North America`) keeps when it contains a listed country. A `locations`-only candidate
makes no model call.

#### 3.7.5 Internship and contract titles: no model

- `exclude_internships`: a whole-word `intern`, `internship` or `co-op` in the title
  cuts (`_INTERN_TITLE`; "internal", "international" and "cooperation" never match).
  Recorded under `internships`.
- `exclude_contract`: contract, part-time or temporary named as the title's employment
  type (`_is_non_fulltime`): a bracket that is the qualifier (`(Contract)`,
  `(Seasonal)`), a trailing `- Contract`, `| Temporary` or `- 6 Month Contract`, a
  trailing `, Part-Time`, or a leading `Part-Time` / `Contract-to-Hire`. A trailing
  `Contractor`, `Seasonal`, `Freelance` or `, Contract` keeps (also a market or client
  group), as do qualifier words inside a role (`Smart Contract Engineer`, `(Contract
  Compliance)`) and any title saying full-time. Recorded under `employment_type`.

#### 3.7.6 Salary

Runs only when `min_base_salary` is set. `check_salary` (`requirements/salary.py`) cuts when the
top of the stated range is below the minimum; a top equal to it passes. It records a verdict
only when there is something to compare, so a kept posting with no `salary` entry was not
checked, never "pays enough". `stated_range` takes only `year`, `USD` and `base`, with two
figures, the lower one first. No salary, one figure ("from $95,000", "up to $95,000"), hourly
pay, total compensation, another currency and any `unknown` keep.

The checks below read the posting's title and description, and each can only turn a cut into a
keep. They are few and blunt on purpose:

- **Both ends are written in the text** ("95,000", "95k", "80-95K"), so a figure the model
  computed, or copied from the example, does not count (section 5.8, lever 3). The top is at
  least 15,000 (`LOWEST_ANNUAL_SALARY`, about a year at the US federal minimum wage), the lowest
  minimum the profile takes too: an hourly figure read as `year` is below it.
- **No money above the top is written anywhere** ("$0.19M" too): another level or place, a total. It need not
  reach the minimum, since "New York: from $110,000" has no upper end. Money is a figure with "$",
  "USD", a thousands separator or "k", or 5 or more bare digits within 30 characters of a word of
  pay. Figures above 1,000,000, or ten times the minimum if that is more, are funding or revenue.
  "401k" is the pension plan, never a figure.
- **The upper end is closed**: no "+", "/yr+", "or more", "and up", "or greater" or the like after the
  range, and no "from", "starting at", "at least" or "minimum" right before the figure read as its top. "$95,000 + bonus" is an addition and still cuts.
- **No other currency**: no other symbol, "CA$" or "A$", and none of seven codes (CAD, AUD, NZD,
  SGD, HKD, EUR, GBP) in the text. Unless the line of the range says USD, also no place outside the
  US in the `location` string, and no place in the text that writes its own money "$" (Canada,
  Australia, New Zealand, Singapore, Hong Kong, Taiwan, Mexico, Chile, and their best-known cities
  and provinces).
- **No wording of other pay in the sentence of the range** (60 characters each side): per hour, day,
  week, month, quarter, semester or pay period, OTE, on-target, "total compensation" and the like; nor
  "compensation" with no "base", "salary" or "wage" beside it.

What these miss, so that only the model's reading keeps it: a place abroad not in that list, named only in
the text, with a bare "$"; a total described without those words ("all in"); a bonus or stipend read as base
pay; another currency by a code not listed; and the period or the total
named in another sentence. Each but the first has a `model*` case in the fixture below. Two more have none: a higher
figure in words, and a higher bare one ("130000") far from any word of pay. What the checks cost in
recall: a posting with base pay below the minimum is kept when it also names a larger benefit
("$500,000 life insurance"), a large count ("100,000 users"), its total compensation, "compensation" alone, an office
abroad, a work schedule beside the range ("40 hours per week"), or a job ID or zip code right
before a line like "Salary: $80,000 - $95,000".

Unmeasured with a provider. The requirements corpus states no range with a top below 100,000;
`apps/worker/tests/fixtures/salary_cases.jsonl` holds synthetic postings for the main shapes, and
`tests/test_salary.py` the rest of the wordings ([EVALUATION](EVALUATION.md)).

### 3.8 Failures, caps and concurrency

- **A provider error keeps the posting unjudged.** `evaluate_requirements` catches any exception
  from the call, prints a fixed line (the exception text can echo posting text or
  credentials), and marks `provider_error` with a closed category
  (`requirements.errors.PROVIDER_ERROR_CATEGORIES`): `provider_auth` (HTTP 401/403, or a
  CLI login failure), `quota_exhausted` (HTTP 429, or a CLI usage or rate-limit
  message), `provider_unreachable` (connection refused, such as a stopped Ollama),
  `timeout`, `executable_missing`, else `provider_error` (no cause named, a blind answer
  included). `requirements_error` is the stage's own failure, never the provider's: its code
  raised, whatever the exception, or returned no object. A row stored before #442 can hold it
  for a provider failure; both are retried alike. Only exception types, status codes and the
  CLI's own error message are read, never stored. For `codex` that is the last line of its
  stderr, not counting the lines its logger adds after it (they start with a timestamp), if it
  exited by itself (a positive exit code) and the line starts with `ERROR: `; an error with a
  line break in it is not read. Everything before that line can be the prompt, which it
  repeats word for word, or the model's text: a reasoning summary has no marker line. An
  endpoint's raw JSON body, which it prints for an HTTP 400, is not read. For `claude-code`
  the status in its result envelope (`is_error`; it leaves stderr empty), or the envelope's
  text when there is no status and no output token. So neither the echoed prompt nor the
  model's text names a cause, also when it says "ERROR: Not logged in"
  (`test_echoed_text_never_names_the_cause_of_a_codex_failure`). One way is left: an error of
  the endpoint that codex prints as one plain sentence with no status is searched for phrases,
  also where it quotes the input. A status in the message decides alone, else phrases do; they
  are unverified against every CLI version, and a message that cannot be told from echoed text
  is a `provider_error`. `run_requirements` stores the row as `provider_error` and retries it
  on a later pass (Caps, below). A failed recheck keeps the complete result it rechecks and
  stores only the category: the posting still waits for triage, is counted `waiting`, and
  stays a recheck.
- **The third counted failure gives up** (#471). A failure counts one attempt
  (`failed_attempts`) only when it can be the posting's own: `provider_error` (no cause
  named), `requirements_error` (the stage's own code on this posting) or `timeout`
  (`errors.OWN_FAILURE_CATEGORIES`). `provider_auth`, `quota_exhausted`,
  `provider_unreachable` and `executable_missing` never count.
  - It waits (`failure_pending`) for the stage's next answer, in completion order, in the
    same pass or a later one, and counts then. An outage-category failure, a breaker trip, or
    the end of a pass in which a call was made and none answered voids every failure still
    waiting: they may be the provider's. This is stricter than triage, which counts a failure
    an answer ends whatever failed between. A failure waiting under other requirements is
    dropped when the next answer comes.
  - The stage's own failure on a posting that needs no call (`requirements_need_provider`
    or the check itself raising) involves no provider and counts at once.
  - Counts belong to one candidate (`failure_candidate_hash`): a failure under another
    starts the count again, and a complete result clears it.
  - At the third (`REQUIREMENTS_ATTEMPTS`) the stage stores a complete result of the
    deterministic gates alone (none, if they raise on the posting), `given_up: true`, backend
    `deterministic`, under the current candidate, and makes no further call for it in the
    pass. The phrase floor does not run: uncertainty keeps, it never cuts. The posting goes to
    triage, and its reason carries `requirements_given_up` before triage's codes.
  - The cost: a failure of the provider with no named cause (an HTTP 5xx or 529, a CLI error
    no phrase matches: all `provider_error`), or a `timeout`, counts like the posting's own
    whenever an answer to another posting follows it before an outage failure, a trip or the
    end of a pass with no answer. A provider that fails that way on and off can give up a
    posting that is not at fault, which then skips the model's checks. A `timeout` counts because a call that runs out of
    time while another answers is the posting's own length more often than an outage.
  - Five or more postings that always fail, with no new posting between them, trip the
    breaker on every pass, so none counts until new postings arrive to take turns with them.
- **The phrase floor does not run on a provider error.** It is deterministic but blunt,
  and on a dead backend nothing overrules it, so an outage would cut exactly the
  postings this design keeps. `authorization` is left absent instead.
- **The deterministic gates' cut stands** on a provider error (they ran first).
- **The circuit breaker** (`pipeline._Breaker`) is one rule for both stages: `_BREAKER_LIMIT`
  (5) consecutive failed calls stop the stage's calls for the rest of the pass, whatever
  succeeded earlier. Here every provider call that ends without a result is a failure, of any
  category, and every result is a success; a check that made no call counts as neither. With several
  workers the calls count in the order they complete; those under way when it trips finish and
  are stored, and do not reopen it. The postings not called keep what they have and their
  place in the queue, with no attempt stored; a check that needs no call still runs. The
  tally counts them as `uncalled`, and `stopped` says what first held one back: `breaker` or
  `limit` (the call cap). Failures are retried oldest attempt first, so five postings that always
  fail cost a pass five calls and take turns with the others. `extract=None` (`none`) is not a provider error.
  Which failures count as an attempt is each stage's own rule (section 2, and the give-up above).
- **Caps.** The call cap (Settings, AI provider;
  must be positive; unset = no cap) caps provider calls per pass; results that need no
  provider call do not spend it and are processed after the cap. Without a cap the
  breaker still applies. Deferred postings stay in progress for a later pass. The order is
  rechecks of waiting postings that have not failed since the edit (section 2; oldest check
  first); then the postings whose last check failed (a failed recheck or a provider error),
  oldest attempt first, in turns with the new postings, the latest stored first (by id): one
  failed, one new. The group that leads changes after every pass that made a call (`db.REQUIREMENTS_LEAD_KEY`
  in `app_settings`), a failed one first. An edit queues a fixed number of rechecks, so they
  delay new postings by a bounded number of passes. Under any cap, 1 included, new postings
  get at least every other first call, whatever the failures are. At a cap of 1 nothing can
  answer after a failure in its pass, so a posting that always fails is never given up there:
  it takes every other call.
- **Concurrency.** Read-serial, network-parallel, write-serial: every database call stays
  on the calling thread (SQLite connections are not thread-safe); only provider calls
  run in a thread pool (Concurrent calls in Settings; unset = 1). Each result is persisted
  with its own posting as its call completes.

### 3.9 The phrase floor on a reply with no labels

A live reply that carries no labels (`sponsorship_labels: null`, or the key missing) goes to
the phrase floor, which can cut, and the posting is not stored `provider_error`. The floor
is an independent deterministic signal, like the location gate: a posting that says "we
will not sponsor work visas, depending on the team" is cut with no model data. Most such
sentences code decides before any call (section 3.7.2); the floor catches a listed phrase in a
sentence code leaves open. It reads only the snippets sent, so it can match only when one was
sent and the reply carried no labels, or when the provider is `none`. Such a cut counts as a breaker
success. A reply with no `requirements` object and no requirement key is a provider error
(section 3.6), and the floor does not run on one.

---

## 4. The triage stage

`pipeline.run_triage`, on every confirmed pass. JEV is its one provider; the stored triage
provider chooses how JEV is reached: `openrouter-native`, or `extract` on any other provider
(unset = the default provider).

### 4.1 Inputs

The four inputs (`triage.INPUT_TEXTS`) come from the candidate profile's `triage_texts()`
(SPEC section 7.1 `profile.py`):

- `profile_text`: the preference context sent as the preference question's
  `candidate_context`: a JSON document of `target_roles`, `open_to`, `not_interested`,
  `education` and `experience`. The question's text may name the first three: each is sent
  when it is empty too, and `target_roles` is never empty, since triage does not run without one
  (an empty profile would otherwise put every posting outside the lists).
- `preference_pack`: the preference pack. It holds one `choice` question, `preference`, which compares
  the posting's primary duties with the three lists. Its answers are `strong` (in
  `target_roles`), `plausible` (in `open_to`, or mixed), `weak` (outside both `target_roles`
  and `open_to`, or in `not_interested`) and `unknown`. `not_interested` overrides the other
  two: one primary duty listed there can be enough for `weak`, even if the rest matches. Being
  only in `open_to` is not `weak`.
- `yoe_pack`: the required-experience pack. It holds one `choice` question,
  `required_yoe_for_candidate`, rendered with the profile's `max_required_years`: each
  `{max_years}` in `yoe-pack.json` becomes the number. It asks for the minimum years the
  posting mandatorily requires of this candidate: the route that matches the highest degree,
  the lowest one the candidate qualifies for, the lower bound of a range, and a required
  skill-specific floor counts. Caps, preferred years, experience that substitutes for a degree,
  and years guessed from the title, level or duties do not. Its answers are `above_max`
  (every route that applies requires more), `within_max`, `not_stated` and `unclear`. Without a
  maximum it is None and the question is not asked.
- `degree_text`: the highest degree, sent with the experience question. A posting often gives
  a floor per degree ("BS + 5 years or MS + 3 years"), and the route that matches decides.
  The years in the experience rows are not sent with this question.

The packs are committed (`ats_worker/triage_packs/preference-pack.json`, `yoe-pack.json`) and
the same for every install: a user changes what triage judges against through the profile's
fields, never through a question. `triage._pack` checks them each time they load and refuses
a pack without its required question and cut key, since such a pack would keep everything, and
a pack with any other question. A refused pack is a defect of the installed version, so the
pass fails (`crashed`) before any triage call instead of skipping the stage. Section 5.6 says
what was measured.

### 4.2 Pack format

A pack is `{"version": str, "questions": [question]}`, and its one question is `{"id",
"type": "choice", "instructions", "criteria"}`, with `criteria` an object of `key:
description`. `jev_contract.py` accepts no type but `choice`, so a pack cannot ask for a
number to order postings by; `triage._pack` accepts no question but the one that decides,
so no answer is stored that the verdict does not rest on. No code reads the stored
answers (`preference` and `yoe` in `result_json`). Older rows hold the first one under
`policy_c`, and rows written under packs with more questions may hold more of them.

### 4.3 The decision

`triage.decide`: `cut` when the preference answer is `weak`, or the experience answer is
`above_max`. Everything else is `kept`,
including `unknown`, `not_stated` and `unclear`, and a question that was not asked cuts
nothing. The reasons are stored (`preference_weak`, `required_yoe_above_max`). No reason
carries the number: the verdict's `profile_version` names the profile it ran under. Stored
cuts may hold two other codes, `required_yoe_3_plus` and `required_yoe_above_candidate`,
which no question writes any more; the web and MCP show a code as stored.

### 4.4 `openrouter-native`

Two native OpenRouter calls per posting to `typesafe/jev-1.13`: the preference pack with
`profile_text`, and the experience pack with `degree_text`, in separate contexts. Without a
maximum, the first one only. The
request carries the company, title, location, full description and the context.

- Before the stage, `OpenRouterClient.resolve_model` reads the model metadata; each reply
  must name that resolved model. Without a stored OpenRouter key, or with the metadata
  unreachable, the stage is skipped with a log line and a closed reason in the pass
  record; fetch and the requirements stage have already run.
- `jev_contract.validate_jev_response` checks each reply exactly: the answer ids equal
  the pack's, each answer is a `choice` inside the criteria with a probability
  distribution (numbers from 0 to 1) over the complete criteria set summing to one, and the usage
  block has only known fields. A violation is `invalid_response`.
- **Caps.** Sequential, no in-pass retries. The triage limit (Settings;
  unset = no cap) caps postings; the spend cap (Settings;
  unset = no cap) caps settled charges, partial failures included,
  checked before each posting, so a pass can exceed it by one posting's calls.
- **An unknown charge stops the pass.** A missing, negative or non-finite cost, a BYOK
  reply, or any transport failure other than a connect timeout (which proves the request
  never left) is `unknown_charge`: spend that cannot be counted must not keep spending.
- A request over 32,768 bytes is never sent: it is stored `request_too_large`, never
  retried, does not count toward the breaker, and is kept at once (section 2).
- A dead backend trips the breaker (section 3.8). Other failures are stored
  `provider_error` with a closed category (`triage.ERROR_CATEGORIES`, never provider text)
  and retried oldest-attempt-first after fresh work.

### 4.5 `extract`

Each pack becomes one prompt plus an enum JSON schema, sent through the requirements
stage's `extract` seam (`triage.judge_extract`), one call per pack, so the requirements-stage provider
receives the triage context and the highest degree. The data comes first and the
questions last (Ollama drops overflow from the front); the description is truncated to
16384 characters (`triage.MAX_DESCRIPTION_CHARS`) with the requirements stage's marker; untrusted text cannot close its data tags. Ollama
ignores the schema, so there the enum holds only through the code-side answer check. The
recorded `model` names the prompt version, provider backend, model, effort and truncation
width (provenance only). The seam reports no cost: the triage limit is the only cap
(unset = none), a spend cap fails the pass `settings_invalid`, and no OpenRouter key is
needed. A triage provider of `none` fails the pass the same way. **Unvalidated**: the measured basis (section 5.6) is
native-only, and there is no shadow mode, so every verdict it writes is final.

### 4.6 Storage

One row per posting in `triage_verdicts`: state, verdict (`kept` or `cut`), reasons, the
two answers (one when the experience question was not asked), the cost, the model and the `profile_version`. A completed verdict is the
posting's verdict; the requirements result is never touched. An override
(`overrides`, set through MCP `override_job` or the web's "Not
interested") is never written by the stage and changes none of its judgments: the stage reads it only to
leave overridden postings out of the `waiting` count, and readers show the override when one
exists, else the stored verdict.

---

## 5. Measured history

Negative results and measured constraints: what was tried, what failed and why, stated as
what holds now. Git cannot give these back, since a failed experiment leaves no commit.
Spend a redesign's budget on unanswered questions, not on re-running these.

### 5.1 Degree: a judgment, then an extraction

- **Asking the model for the minimum degree is a judgment, and the local model gets it
  wrong.** With one `required_degree` string, 9 of 38 live degree cuts were false: "PhD,
  or Master's degree" and "PhD strongly preferred" read as a hard PhD bar, all three draws
  agreeing, so it was systematic, not noise.
- **Prompt rewording does not converge on it.** Two rounds moved the false count to 4 and
  then to 7 in one record (4 and 5 in another), and stopped there.
- **A shape change does.** The list of named levels plus a required boolean, with code
  taking `min(rank)`, moved false cuts from 9 to 3 and recall from 27/37 to 28/37: the
  direction that matters improved without paying recall.
- **On the local model the residual is a model ceiling, not a wording gap.** 2-3 rows per run still fire, all
  a soft or preferred bar read as hard (`degree_required: true`): ids 67/68 ("DESIRABLE
  CANDIDATES: Ph.D. candidates", one posting shape twice) in every run, and a third that
  varies ("PhD or equivalent industry experience", id 738). Four prompt attempts on these ids are on record;
  do not spend a fifth on them. The honest fix is routing a degree failure to a stronger model.
- **One false cut was a wording gap: a level word the prompt does not define is read by its
  nearest named one.** "Advanced degree ...
  (preferably a Ph.D.)" (id 672) came back as a required PhD alone. One posting, 30 draws a model on
  `codex` at `medium`: false cuts 4 on gpt-5.6-luna, 16 on gpt-6-luna, 30 on gpt-6.1-terra. With one sentence
  that says an advanced or graduate degree is a master's or a PhD, 0 on all three. A newer model is
  not a safer one here: measure before changing the default.
- **The local model is unreliable in both directions:** on genuine sole-PhD roles it
  sometimes invents a `master's` level.
- **The residual count is not reproducible, so do not diff it.** Two back-to-back runs on
  identical code (2026-07-28) gave 3 then 2, with Ollama at `temperature 0, seed 0` and flip 0 within
  each run: the variance is in the runtime, not in sampling.
- **Degree has no evidence floor because it does not need one:** 38 of 38 live degree
  cuts were grounded (36 in the description, 2 in the title).
- **A blind check that records a pass hides the gap for good.** Enumerating the no-data
  spellings (`unknown`, `n/a`) cannot be closed: `not stated`, `unclear`, `TBD` and
  `N.A.` each counted as an answer and ranked 0, making a pass badge, byte-identical to a
  real pass, from an extraction that said nothing. Only membership in the closed
  recognized set cannot rot.

### 5.2 Sponsorship: both halves were on the wrong side

- **Model retrieval with regex classification fails.** When the model read 16K characters,
  found the sentence and copied it, and three regex vetoes decided whether it refused:
  three rounds of whack-a-mole, five false positives in one review (PR #22), and 8-of-16
  recall in the requirements eval on rows whose refusal sentence was inside the text the model
  was given. Keyword retrieval is trivially exact; regexes are bad at stance.
- **Inverting them works.** Code retrieves, the model labels: sponsorship false cuts went
  from 2 to 0 over all 21 corpus rows (`make eval-requirements`, 2026-07-28). It retired the
  quote-verification step and one of the three vetoes.
- **The vetoes did not all become unnecessary.** The off-topic veto did; the offer and
  preference vetoes were both restored after their removal measured worse. A classifier
  alone deleted two postings that offer sponsorship ("is supportive of US immigration
  sponsorship for this role"; "we do provide immigration sponsorship for this position",
  which the offer pattern missed on "do provide"), and labelled "Our Company will be
  prioritizing applicants who have a current right to work in Singapore, and do not
  require sponsorship of a visa" `refuses` on 3 live rows, all three draws.
- **A sentence-wide negation gate on the offer pattern fails** on the shape offers are
  written in; the negation must be scoped to just before the offer verb.
- **Retrieval words other than `sponsor` produce every recorded false positive on this
  path:** `citizen` (EEO boilerplate, "a good citizen in our monorepo", "senior
  citizens"), `visa` (the payment network), `authoriz` (OAuth, RBAC), `right to work`
  ("...in an environment where"). The cost of the narrowing is stated and pinned: 7 of the
  13 must-flag sentences in `tests/fixtures/sponsorship_quotes.json` are not retrieved, and
  6 of those are misses, since the citizenship question asks about one (`test_the_narrowed_vocabulary_names_exactly_which_bars_it_gives_up` pins the
  count both ways). The 72 of 156 authorization cuts with no `sponsor` token are damage
  from before the 2026-07-25 relevance gate; the genuine ones among them are foreign
  on-site roles the location check cuts independently.
- **A named national status retrieves cleanly where bare `citizen` does not** (section 3.7.2). On 54
  public postings, one draw each, 2026-12-22: `gpt-5.6-luna` cut 36 of the 41 that take only citizens,
  permanent residents or U.S. persons, and `qwen3.5:4b` cut 23. One of the five `luna` misses is
  noise: five more draws all cut it. Three offer sponsorship elsewhere in the text, which keeps by
  rule. Neither model cut any of the 7 that state no such bar or the 6 that are unclear, but those 7
  never reach the model. Harmless text that does reach it is rare and hardly measured: of 14 more
  postings drawn for naming a status without "must" or "required", one was harmless, and both models
  kept it. `qwen3.5:4b` cut the 2 of the 14 that only define "U.S. person", and `luna` kept them. The
  labels are one AI reader's.
- **A `sponsor` sentence with no visa wording near it is another sense, and the local model cut on
  some.** Of 719 distinct `sponsor` sentences in 26,853 public postings (2026-12-22), 497 have no
  visa, immigration or work-authorization wording within one sentence: executive sponsors,
  sponsored events, plan sponsors, a sponsor bank. Among them only a plain offer ("Sponsorship is
  available for this position", kept by the offer pattern), "V isa" (a broken word, matched) and an
  export license "without sponsorship" (dropped) were about a visa. "Visa" the card network still
  passes the filter when it is near `sponsor`.
- **Code decides whole sentences of a few templates; the model labels the rest** (section 3.7.2).
  On 135 public postings drawn for `sponsor` or a status word, one draw of `qwen3.5:4b`,
  2026-12-22, labels by one AI reader written before any run:

  | Profile | Refusals cut, before -> after | Wrong cuts (of 77 with no bar) |
  |---|---|---|
  | master's, needs sponsorship, no clearance | 15 -> 19 of 20 | 4 -> 0 |
  | the sponsorship field alone | 9 -> 9 of 20 | 11 -> 0 |

  On 54 more postings that name a U.S. status, the full profile: bars cut 21 -> 22 of 41, none of the
  7 with no bar nor the 6 unclear. Code alone decides 5 of the 20 refusals and 5 of the 80 bars
  over both samples, and none of their 105 other postings. Across the 26,853 postings code decides
  133 by 6 distinct refusal sentences and 18 by 12 bar sentences, and one reader found none of
  those sentences wrong. A phrase list of another open-source project cut 17 of 20 and 0 of 79 on
  the same 135.
- **A search anywhere in the sentence cuts what a needs-sponsorship profile can get.** Two rules
  that searched the sentence and excluded hedges, conditions and scopes decided more (18 then 8 of
  the 20 refusals, 45 then 34 of the 80 bars) and reached 19 of 20 with the sponsorship field
  alone, then 12. Each still cut a sentence that limits the refusal to some people or some time
  ("Interns are not eligible for visa sponsorship", "We do not sponsor visas in year one", "No
  visa sponsorship required", "Must be a U.S. citizen for the government contract team"), and
  every added exclusion left another. Two template slots cut wrongly too and are gone: a
  capitalised name as the subject ("Our London Office does not sponsor visas", "The Intern Program
  does not sponsor visas") and a status on a line alone ("US Citizen" in a list of accepted statuses,
  "U.S. Citizenship" as a section title). So did reading only a word list in the sentences beside
  it: "We do not sponsor visas. H-1B transfers are welcome." A wrong cut is the worse error, so code decides only whole
  sentences, and the recall the rules bought is the model's to win.
- **With the sponsorship field alone the local model misses plain refusals it reads with the
  full profile** (9 against 19 of 20 above, the same sentences).
- **One line, one sentence.** A list with no full stops read as one sentence let one item's "may",
  "but" or "including those sponsored by" leave a plain refusal in another to the model; 5 of the
  20 refusals were such. The local model also labelled "may but is not obligated to sponsor"
  `refuses` with the sponsorship field alone, which the offer pattern now vetoes.
- **"Does not anticipate providing sponsorship" is missed by code:** the offer pattern reads
  "providing sponsorship" as an offer, since the negation is more than 14 characters before it.
  The model is asked, and missed it in every run.
- **No other local model that fits an 8 GB card beside a desktop reads these better than
  `qwen3.5:4b`** (2026-12-22, RTX 4060 with 2.6 GB in use, the prompt frozen and the broader code
  rule above, Ollama defaults otherwise, one draw each; `qwen3.5:4b` two, with no flip):

  | Model | Refusals cut, full / sponsorship alone | Wrong cuts | Bars cut, 135 / 54 | Unclear cut | Median s per call |
  |---|---|---|---|---|---|
  | `qwen3.5:4b` | 19 / 19 of 20 | 0 | 23 of 26 / 32 of 41 | 0 of 18 | 2.3 |
  | `qwen3.5:9b` (1.2 GB of 6 on the CPU) | 19 / 18 | 1 | 20 / 34 | 1 | 4.6 |
  | `qwen3:8b` | 18 / 17 | 0 | 26 / 36 | 2 | 2.5 |
  | `gemma3:4b` | 19 / 19 | 2 | 13 / 29 | 0 | 2.8 |

  The wrong cuts are `refuses` labels on "Visa" the card network beside a sponsor bank (both), and
  on immigration casework as a duty of the job (`gemma3:4b`). `qwen3:8b` reads citizenship best, but misses more refusals and cut "US Citizen or
  equivalent work authorizations". A larger model is not a safer one here: measure before
  changing the default.
- **Speculative vocabulary collides.** A round of added terms (`opt `, `cpt `, `e-3`, `us
  person`) each matched common boilerplate and was reverted. Add a term to a retrieval,
  floor or veto list only with a must-flag sentence that needs it and must-keep still
  green.
- **The window is one sentence each side.** A bare sentence loses its antecedent
  ("Sponsorship is not among them."); a paragraph is unbounded and becomes the whole
  posting exactly where scoping would help. One neighbour each side is about 400
  characters.
- **Merging adjacent snippets deletes real postings.** The label is about the centre
  sentence. One IMC paragraph (rows 465/490) refuses sponsorship for three named
  nationalities and offers it to Ukrainian applicants; merged, it could only come back
  `refuses`.
- **A miscounted answer must not reach the phrase floor.** Both long-standing IMC false
  positives came from that path: the local model returned one label for three snippets,
  and the floor matched `without sponsorship` inside "or are eligible to work without
  sponsorship, we encourage you to apply", an invitation. `[]` against retrieved snippets
  is the same case.
- **The phrase floor alone recalls about 2 of 11 realistic phrasings,** which is why it is
  a floor, why `none` is low recall on sponsorship, and why it must never run on a
  provider error.

### 5.3 Clearance: a bare boolean needs an evidence floor

- **The local model conflates the security domain with the credential.** Of 24 live
  clearance cuts, 20 were wrong (2026-07-27): every wrong one contains "security" in the
  engineering sense ("Senior Security Researcher", "Azure security") and none contains a
  clearance token; all 4 true positives carry an explicit "Security Clearance
  Requirements:" block. The token floor separates the two populations perfectly on that
  data.
- **This ran 83% wrong for four days with nothing to surface it,** because no row was
  marked failed and no eval existed for the requirements prompt. That is why the requirements eval
  exists.
- **Narrowing the token list is safe; widening it is not.** The floor only gates whether a
  model `true` is honoured, so a token that stops matching can only turn a cut into a
  keep. Bare `sci` matches "science"; bare `poly` matches "polyglot"; `\bts` is
  load-bearing, because an unanchored `ts[.\s/-]?sci` matches across a word gap
  ("supports scientific", "products scientists").
- **The evidence is description plus title,** because two grounded degree bars in the
  corpus state their requirement in the title and nowhere else.

### 5.4 Location: evidence tiers, not first match

- **First match leaked.** A 9,633-row survey (2026-07-30) found 317 kept rows that were clearly
  non-US, against a clean cut side.
- **Tiers with corroboration fixed it:** 416 rows moved keep to cut, 0 the other way, 0
  US-eligible strings cut. The residual leak is pinned at 6 strings / 14 rows, and
  1.9% of rows get no verdict (`tests/fixtures/location_corpus.jsonl`).
- **Most unresolved strings were gazetteer gaps, not judgment:** 197 of 296. A model tier
  would have paid per posting for a lookup table.
- **Short aliases collide with facility codes** (`MOD` made an Indian row read as
  US-eligible), hence the million-person floor on 3-4 character aliases.
- **A population floor cannot separate region acronyms:** `Apac` is a Ugandan town of
  67,700 against `Zug` at 30,542, and it made `APAC - India - Pune` cut as located in
  Uganda.
- **The remote hint must run after Tier A:** before it, `Remote - India` kept (85 rows).
- **Exempting unambiguous city names from corroboration is rejected:** it gained 26 rows
  and cut a US university building as Tanzania (via "Coast") and an Israeli site as
  Italy.
- **Accents matter:** 6,449 of 30,699 city keys carry non-ASCII, hence the folded lookup.

### 5.5 Reading responses and running the stage

- **The local model drops the `requirements` wrapper about 1 call in 100,** with a complete,
  correct verdict. Reading that as silence threw the verdict away, and once a blind
  response was a provider error it aborted `make eval-requirements` on the first occurrence
  (2026-07-29). The blind check and the verdict reader must be one function.
- **A blind response treated as a shrug degrades silently:** degree and clearance
  suppress themselves on absent data, the phrase floor becomes the only live check, and
  the breaker records a success, so a degraded backend (a wrong model tag, a
  non-instruct model) walks the whole backlog.
- **The deterministic gates cut 37% of the live `new` queue** (2026-07-31), which is why
  they run before the model call.
- **A small model is unreliable at spotting an internship;** the title makes it trivial,
  so that check is a whole-word title pattern, with no model.
- **Ollama on one GPU serializes compute,** so raising the requirements stage workers there interleaves
  rather than speeds up.
- **The model choice for `codex` rests on few runs:** the 103-row requirements comparison
  that selected `gpt-5.6-luna` records no reasoning effort. At the deployed `medium` one K=3 run has
  0 false cuts ([EVALUATION](EVALUATION.md)).

### 5.6 LLM judges over postings, either stage

- **Batching bleeds verdicts and is dead at every size above 1.** Batched-equals-single
  failed 19 of 23; re-drawn K=3 at batch sizes 1/5/10, agreement fell 3/4 -> 2/4 -> 1/4,
  and at size 5 one row became stably wrong. One posting per call. (Independent
  single-item concurrency is a different thing and is fine.)
- **Synthetic probes do not predict real-posting behaviour.** A cheaper model with a
  tighter synthetic spread was worse on real postings on both gate axes (agreement 76% vs
  86%, flip rate 38% vs 29%); a third, vendor-recommended for extraction, ran about 3x
  looser. Pick no model without a full eval on real postings.
- **Never vary the rubric and the model together.** Freeze and hash the rubric, move one
  thing, and prefer flip rate over agreement as the signal.
- **Tune the candidate profile, not the prompt.** A domain flip rate of 24-38% fell to 5%
  from a profile edit; a prompt tweak aimed at the same problem destabilized the
  verdicts. A golden set is not frozen truth: labels move when the rule is made explicit.
- **Trust an explicit tag over list position** when a model returns N results for N
  inputs. The one positional match today is the authorization labels, guarded by the
  count check.
- **The triage stage's basis is a model proxy, not human truth** (2026-11, native
  backend): the preference question cuts 57-69% of checked postings per day with 0 of 7
  real applications cut; an experience question that cut at three or more required years,
  sent with the candidate's education and experience facts, agreed with a blind review on 50
  of 52; together they leave about a quarter of checked postings. Seven applications is a
  small recall sample. These figures are for an earlier text, another context (written for one
  candidate, where the questions now read the profile's fields, section 4.1) and other questions
  asked beside it, so they do not carry over. Both questions as they are asked now were checked on
  a private sample before release, on the native backend. Ordering within the kept postings was
  measured and tied publication-time order.

### 5.7 What a small model can and cannot do here

| Task | Small model | Evidence |
|---|---|---|
| List which degree levels a posting names | yes | works after the shape change |
| Decide whether a named degree is a hard bar | marginal | 2-3 false per run, 4 prompt attempts |
| Find the sentence about sponsorship | not needed | code does it exactly |
| Classify one retrieved sentence's stance | yes | with 2 keep-direction vetoes, code deciding whole sentences of a few templates, and no sentence without visa wording (section 5.2) |
| Decide whether a posting needs a clearance | no | 83% wrong without an evidence floor |

Small models are fine at bounded extraction with a closed vocabulary, and unreliable the
moment the answer needs a judgment about degree of obligation ("required" against
"preferred", "security" the domain against "security clearance" the credential).

### 5.8 The levers, and the directions that are known to fail

The levers, in order of what has worked:

1. **Change the question's shape, not its wording.** The only intervention that has ever
   converged here: a list instead of a judgment fixed degree; a label over supplied text
   instead of a search fixed sponsorship. When a prompt rewrite stalls after two
   attempts, the shape is wrong.
2. **Move the boundary between model and code.** Every check is a split of extraction and
   arbitration, and the split is adjustable.
3. **Add an evidence floor:** a model boolean honoured only when deterministic text
   evidence corroborates it. Cheap, and it moves only toward keep.
4. **Add a keep-direction veto:** a pattern that can overturn a cut and never create one.
   A wrong veto costs one kept posting; the error it prevents deletes a job.

Known to fail, beyond the negative results in sections 5.1-5.6: a second independent vote
on a check the stage already answered. It doubles the false-positive surface exactly where
a false positive deletes a job.

---

## 6. Open questions

Open: the local model's preferred-versus-
required degree errors (section 5.1); the `claude-code` flags (section 3.4); the `extract`
triage backend (section 4).
Take one up only when changing that capability; a model change needs a new
scoped question and representative evidence, not a repeat of an old passing run.
[PROGRESS](PROGRESS.md) and [EVALUATION](EVALUATION.md) govern selection and acceptance.
