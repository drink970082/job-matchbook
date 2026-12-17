// The intake funnel (#248): where the listings and postings of a pass went. The latest pass
// starts at every listing it saw; its figures before a posting is stored come from the pass
// record (`pass_records.counts_json`). The 7-day window starts at the postings its passes
// stored, because a listing counts again in every pass that lists it. The rest are the states
// (lib/posting-state.mjs) of the postings those passes inserted (`created_at` = the pass's
// `started_at`), each cut counted under its reason's `by` (lib/posting-reason.ts). Pinned by
// src/__tests__/fixtures/intake-funnel-cases.json. Pure: activity-actions reads the rows.

import type { PassCounts } from '@/lib/pass-record'
import { failedChecks, postingReason, type ReasonEvidence } from '@/lib/posting-reason'

export interface FunnelRun { started_at: string; status: string; counts: PassCounts }
// `state` null: in no state (`applied`: an application).
export type FunnelPosting = Pick<ReasonEvidence, 'state' | 'requirements_result_json' | 'override_decision'>
    & { created_at: string; applied: boolean }
// A stage takes `input - output` listings or postings, split by `reasons`; the `cut`
// stage adds `checks`, its requirements cuts by failed check (one posting can fail several).
export interface FunnelStage {
    stage: string; input: number; reasons: Record<string, number>; output: number; checks?: Record<string, number>
}
// One pass: from its listings, stages dropped, new, in_progress, cut, closed.
export interface PassFunnel { started_at: string; stages: FunnelStage[]; kept: number }
// The passes of 7 days: from the postings they stored, stages in_progress, cut, closed.
export interface WindowFunnel {
    passes: number
    passes_without_intake: number
    since: string | null
    stored: number
    stages: FunnelStage[]
    kept: number
}
export interface IntakeFunnel { latest_pass: PassFunnel | null; last_7_days: WindowFunnel }

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)

// The sum of the named counts. The keys are the tally's own, so a misspelled one does not compile.
const n = <T extends object>(tally: T | undefined, ...keys: (keyof T)[]) => isObject(tally)
    ? keys.reduce((sum, k) => {
        const v: unknown = tally[k]
        return sum + (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : 0)
    }, 0) : 0

// A pass counts once it recorded both fetch and feed: before that its postings have no
// complete listing figures to reconcile with.
export const hasIntake = (c: PassCounts) => isObject(c.fetch) && isObject(c.feed)

// `latest` is the newest pass with intake figures; `week` every pass of the window, oldest
// first; `postings` at least the ones those passes stored.
export function intakeFunnel(latest: FunnelRun | null, week: FunnelRun[], postings: FunnelPosting[]): IntakeFunnel {
    const counted = week.filter((r) => hasIntake(r.counts))
    const stored = storedBy(counted, postings)
    return {
        latest_pass: latest && passFunnel(latest, storedBy([latest], postings)),
        last_7_days: {
            passes: counted.length,
            passes_without_intake: week.filter((r) => r.status !== 'running' && !hasIntake(r.counts)).length,
            since: counted[0]?.started_at ?? null,
            stored: stored.length,
            ...stateStages(stored),
        },
    }
}

// A posting in no state without an application holds a verdict no code writes: it is left out
// here, so the latest pass shows it as unaccounted.
function storedBy(passes: FunnelRun[], postings: FunnelPosting[]): FunnelPosting[] {
    const starts = new Set(passes.map((r) => r.started_at))
    return postings.filter((p) => starts.has(p.created_at) && (p.state !== null || p.applied))
}

function passFunnel({ started_at, counts: { fetch, feed: feeds } }: FunnelRun, postings: FunnelPosting[]): PassFunnel {
    let listed = n(fetch, 'listed')
    const dropped = { title: n(fetch, 'dropped_title'), age: n(fetch, 'dropped_age'), feed_gate: 0 }
    const notNew = { already_stored: n(fetch, 'already_stored'), duplicate: 0, unreadable: n(fetch, 'bodyless', 'detail_failed'),
        closed: n(fetch, 'inactive'), unaccounted: 0 }
    for (const feed of Object.values(feeds ?? {})) {
        listed += n(feed, 'listings')
        dropped.title += n(feed, 'dropped_title')
        dropped.age += n(feed, 'dropped_age', 'dropped_age_board')
        dropped.feed_gate += n(feed, 'prefilter_dropped')
        // A resolved posting that was neither too old nor inserted was stored already.
        notNew.already_stored += n(feed, 'already_stored')
            + Math.max(0, n(feed, 'resolved') - n(feed, 'dropped_age_board', 'inserted'))
        notNew.duplicate += n(feed, 'duplicate')
        const unresolved = feed?.unresolved_by_reason
        notNew.unreadable += n(feed, 'no_url', 'not_on_board')
            + (isObject(unresolved) ? n(unresolved, ...Object.keys(unresolved)) : 0)
    }
    // What is left after these is the postings themselves, not the inserts the record claims.
    // Listings the record cannot place are unaccounted. Postings it did not list come from a
    // board that failed after storing some, which takes the board out of the record: each was
    // listed, so the first figure counts it.
    const placed = total(dropped) + total(notNew) + postings.length
    notNew.unaccounted = Math.max(0, listed - placed)
    const first = stages(Math.max(listed, placed), [['dropped', dropped], ['new', notNew]])
    const { stages: later, kept } = stateStages(postings)
    return { started_at, stages: [...first, ...later], kept }
}

// Where the postings are now. The last output is the kept ones.
function stateStages(postings: FunnelPosting[]): { stages: FunnelStage[]; kept: number } {
    const inState = (v: string | null) => postings.filter((p) => p.state === v)
    const cut = { requirements: 0, triage: 0, human: 0 }
    const checks: Record<string, number> = {}
    for (const p of inState('cut')) {
        const { by } = postingReason({ ...p, triage_state: null, triage_reasons_json: null, override_reason: null })!
        cut[by] += 1
        if (by === 'requirements') {
            for (const check of failedChecks(p.requirements_result_json)) checks[check] = (checks[check] ?? 0) + 1
        }
    }
    return { stages: stages(postings.length, [['in_progress', { in_progress: inState('in_progress').length }], ['cut', cut, { checks }],
        ['closed', { closed: inState('closed').length, applied: inState(null).length }]]), kept: inState('kept').length }
}

// Each stage's input is the previous stage's output.
function stages(input: number, list: [stage: string, reasons: Record<string, number>, extra?: Partial<FunnelStage>][]): FunnelStage[] {
    return list.map(([stage, reasons, extra]) => {
        const output = input - total(reasons)
        const row = { stage, input, reasons, output, ...extra }
        input = output
        return row
    })
}

function total(reasons: Record<string, number>): number {
    return Object.values(reasons).reduce((a, b) => a + b, 0)
}
