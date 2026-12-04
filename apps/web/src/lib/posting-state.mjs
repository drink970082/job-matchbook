// A stored posting's state (docs/GLOSSARY.md "State"), derived here and nowhere else: the
// Discovered Jobs list and its counts, MCP and the intake funnel select this expression,
// and the one-shot migration (prisma/migrate-one-state-318.mjs) reports with it. Plain
// JavaScript so that script can import it without a build step.
//
// Aliases: `p` is job_postings, `o` the posting's overrides row (LEFT JOIN). First match:
//   - an application is linked, or the verdict is `not_evaluated` (stored before triage
//     ran on every pass, never evaluated): no state (NULL), in no list;
//   - closed at its source (`source_state='closed'`; `unknown` is not closed);
//   - the human's override, `kept` (a rescue, even of a requirements cut) or `cut`;
//   - the product's verdict: `in_progress`, `kept` or `cut`.

/** @type {readonly ['in_progress', 'kept', 'cut', 'closed']} */
export const POSTING_STATES = ['in_progress', 'kept', 'cut', 'closed']

export const STATE_SQL = `CASE
    WHEN p.application_id IS NOT NULL OR p.verdict = 'not_evaluated' THEN NULL
    WHEN p.source_state = 'closed' THEN 'closed'
    WHEN o.decision IN ('kept', 'cut') THEN o.decision
    WHEN p.verdict IN ('in_progress', 'kept', 'cut') THEN p.verdict
    END`
