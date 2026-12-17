# Evaluation policy

Evaluation protects the capability being changed; it is not a requirement to assess the
whole database. The model-backed stages are the requirements stage and the
triage stage. [STAGES](STAGES.md) holds their contracts and the measured constraints
on LLM judges. [DEVELOPMENT](DEVELOPMENT.md#5-verify-gate--evidence-not-assertion) owns
verification for code changes.

## Which checks apply

| Change | Required evidence |
|---|---|
| Documentation only | Relative links, accurate current/target distinctions and privacy/diff checks; no model run |
| Fetch/MCP/UI/write API with unchanged judgment | Applicable hermetic worker/web/integration tests and runtime behavior; no model run |
| Requirements stage: model, effort, prompt or verdict policy | Representative requirements facts, repeated draws, false-disqualification and recall report, explicit backend/model/effort/version |
| Triage stage: question packs, the triage context rendering, model or verdict rule | Hermetic `tests/test_triage.py` plus a fresh proxy measurement on real candidates: cut rate, real applications cut (must stay 0), required-experience agreement against a blind review, observed cost. Nothing re-queues: the change applies only to postings evaluated afterwards, and stored verdicts stay under the old rule |

Unit/integration tests, parser/identity checks, isolation, privacy, circuit breaking and
schema checks remain required where applicable. A model evaluation is not a substitute.
No eval run is implied by this policy: obtain the operator's workload/budget authorization
before spending subscription allowance or money. Hermetic checks need no provider or key.

## The triage stage's evidence

The native triage backend rests on a model-proxy measurement, not human truth. The figures in
[STAGES](STAGES.md) section 5.6 are for an earlier text, another context and other questions
asked beside it; both questions as they are asked now were checked on a private sample before
release, on the native backend. There is no committed corpus and no `make` target for either.
The `extract` backend is unmeasured. A change to a question's text, to the rendered fields or to
the number of questions owes the measurement in the table above. A re-measurement includes
postings with a floor per degree ("BS + 5 years or MS + 3 years"), read for a bachelor's and for a master's: hermetic tests check only
that the request carries the degree and the rule, not which route the model picks.
Ordering the kept postings is not a product goal.

## Tools and their scope

| Tool / target | Use | Status |
|---|---|---|
| `make eval-requirements` / `tools/requirements_eval.py` | Requirements fact/verdict accuracy; zero false disqualification in any draw, recall reported | Manual, provider-using; needs the private `apps/worker/eval/` corpus and `REQUIREMENTS_EVAL_BACKEND` in the environment (no default) |
| `--selftest` on that tool | Gate/parser/rule checks without model calls | Does not certify model quality; reads the same private corpus |

Tool paths are relative to `apps/worker/tools`. The eval corpora are gitignored, so a
fresh clone can run neither `eval-requirements` nor `--selftest`, and CI runs neither. The tool
builds the requirements stage with the production `make_extractor` and `evaluate_requirements`, but passes no
reasoning effort: a `codex` run uses the CLI's default effort, not the deployed `medium`. It takes its
provider from its own environment, never from the stored settings:
`REQUIREMENTS_EVAL_OLLAMA_MODEL` / `REQUIREMENTS_EVAL_MODEL` (unset is the backend's default, as
in a pass), `PROVIDER_API_BASE_URL` / `PROVIDER_API_KEY` for `api`, and `OLLAMA_HOST`. The report header
names the model actually used.

`REQUIREMENTS_EVAL_MIN_SALARY` sets the candidate's minimum salary. A change of the salary
clause or check owes a run with it and one without, K=3 calls per corpus row each. Without it
the prompt is the one a profile with no minimum gets, and rows drawn for `salary` are skipped.
With it every row is asked about pay. The number is not in the prompt, so any minimum measures
the same extraction: pick one that some labelled ranges reach and some do not. A salary cut on a
row with no `salary_top` label fails the run and is listed for a person to read and label.

## Corpus inventory and interpretation

Private corpora are gitignored and host-local. Counts describe the recorded artifacts,
not a freshly audited copy on every host; read and validate the actual file before
proposing or spending on a run. Never repair ID-only labels by fuzzy title remapping.

- **Requirements facts:** 103 real-JD excerpts with fixed candidate facts. A K=3 comparison
  has local qwen3.5:4b at 7 false disqualifications (recall 31/37) and Codex
  gpt-5.6-luna at 0 (recall 30/37, flip 3); its effort is unrecorded ([STAGES](STAGES.md)
  section 5.5). One passing run is insufficient; use repeated draws.
  Its conventions are load-bearing for every row added:
  - The clearance half can fail only because 14 golden-`false` rows carry a clearance
    token in a non-security sense (customs/import clearance, permits, trading
    pre-clearance, background checks, a defense JD saying "Minimum Clearance Required to
    Start: None", a "Trade Clearance & Settlement" title). The data holds no genuinely
    optional security clearance.
  - "Must be able to obtain and maintain a TS/SCI clearance" is labelled
    `requires_clearance: true` (a hard bar for a candidate with no clearance who needs
    sponsorship). The ~38 such rows measure recall and cannot fix the tautology, since
    only golden-`false` rows produce a false disqualification.
  - The sponsorship half rests on 11 gate-eligible rows of 21: a non-`refuses` row that
    retrieves no snippet cannot be moved by the classifier.
  - Rows are picked by hand and read in full; a regex sweep for offer language was wrong
    on two whole companies. Repeated identical JD shapes are excluded.
  - A row labelled as a bar must carry that requirement's vocabulary in its own
    excerpt+title (`--selftest`'s `unsupportable_bars`); rebuild a truncated excerpt from
    a +/-780-character window on the match, not from `sponsorship_snippets`.
  - The salary label is `salary_top` in `facts`, on a row drawn for any requirement: the top of
    the annual base pay range in USD the excerpt states, or null when it states none that may
    cut. No row has one yet. 15 rows name pay (six a range per year, six one figure, two hourly,
    one weekly), and no range has a top below 100,000. Zero false cuts with a minimum cannot rest on
    that alone: it needs rows with total compensation, another currency, and several ranges.
- **Machine-labelled frames and seniority sets:** corpora of the retired fit scorer;
  no tool reads them.

## Negative results about measuring

The negative results about the stages themselves (batching, small-model limits, model
selection) are [STAGES](STAGES.md) section 5. These are about measuring:

- A model-labelled comparison favors the labelling model; self-disagreement needs its own
  report.
- A JD-shape rate measured on the oldest rows (`ORDER BY id LIMIT n`) or on corpus
  excerpts misleads: the bullet-list sentence-window defect read 27%/14% that way and
  13%/5% on a random 3,000 live descriptions. Randomize over the id range and name the
  sample with the figure.

Detailed evidence stays in [STAGES](STAGES.md) and [REJECTED](REJECTED.md).
