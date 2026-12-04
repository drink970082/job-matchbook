// The intake funnel (#248): where every listing a pass saw went. The figures before a
// posting is stored come from the pass record (`worker_runs.counts_json`); the rest are
// the states (lib/posting-state.mjs) of the postings that pass inserted (`created_at` =
// the pass's `started_at`), each cut counted under its reason's `by`
// (lib/posting-reason.ts), and `open` is the kept ones. Pinned by
// worker/tests/fixtures/intake-funnel-cases.json. Pure: activity-actions reads the rows.

import { failedChecks, postingReason, type ReasonEvidence } from '@/lib/posting-reason'

export const FUNNEL_WINDOW_MS = 7 * 86_400_000

export interface FunnelRun { started_at: string; status: string; counts: Record<string, any> }
// `state` null: in no state (`applied`: an application; else never evaluated).
export type FunnelPosting = Pick<ReasonEvidence, 'state' | 'requirements_result_json' | 'override_decision'>
    & { created_at: string; applied: boolean }
// A stage takes `input - output` listings or postings, split by `reasons`; the `cut`
// stage adds `checks`, its requirements cuts by failed check (one posting can fail several).
export interface FunnelStage {
    stage: string; input: number; reasons: Record<string, number>; output: number; checks?: Record<string, number>
}
export interface FunnelWindow {
    passes: number
    passes_without_intake: number
    since: string | null
    stages: FunnelStage[]
    open: number
}
export interface IntakeFunnel { latest_pass: FunnelWindow | null; last_7_days: FunnelWindow }

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)

const n = (tally: unknown, ...keys: string[]) => isObject(tally)
    ? keys.reduce((sum, k) => sum + (Number.isInteger(tally[k]) ? tally[k] : 0), 0) : 0

// A pass counts once it recorded both fetch and feed: before that its postings have no
// complete listing figures to reconcile with.
const hasIntake = (c: Record<string, any>) => isObject(c.fetch) && isObject(c.feed)

// The latest pass with intake figures, and the ones inside the window. `runs` is in
// `started_at` order.
function windows(runs: FunnelRun[], since: string) {
    const done = runs.filter((r) => hasIntake(r.counts))
    return {
        latest: done.slice(-1),
        recent: done.filter((r) => r.started_at >= since),
        missed: runs.filter((r) => r.started_at >= since && r.status !== 'running' && !hasIntake(r.counts)).length,
    }
}

// The `started_at` values whose postings `intakeFunnel` needs.
export function funnelStarts(runs: FunnelRun[], now: number): string[] {
    const { latest, recent } = windows(runs, new Date(now - FUNNEL_WINDOW_MS).toISOString())
    return Array.from(new Set([...latest, ...recent].map((r) => r.started_at)))
}

export function intakeFunnel(runs: FunnelRun[], postings: FunnelPosting[], now: number): IntakeFunnel {
    const { latest, recent, missed } = windows(runs, new Date(now - FUNNEL_WINDOW_MS).toISOString())
    return {
        latest_pass: latest.length ? funnelWindow(latest, postings, 0) : null,
        last_7_days: funnelWindow(recent, postings, missed),
    }
}

function funnelWindow(passes: FunnelRun[], all: FunnelPosting[], missed: number): FunnelWindow {
    let listed = 0
    const filters = { title: 0, age: 0, feed_gate: 0 }
    const notNew = { already_stored: 0, duplicate: 0, unreadable: 0, closed: 0, unaccounted: 0 }
    for (const { counts: { fetch, feed: feeds } } of passes) {
        listed += n(fetch, 'listed')
        filters.title += n(fetch, 'dropped_title')
        filters.age += n(fetch, 'dropped_age')
        notNew.already_stored += n(fetch, 'already_stored')
        notNew.unreadable += n(fetch, 'bodyless', 'detail_failed')
        notNew.closed += n(fetch, 'inactive')
        for (const feed of Object.values<any>(feeds)) {
            listed += n(feed, 'listings')
            filters.title += n(feed, 'dropped_title')
            filters.age += n(feed, 'dropped_age', 'dropped_age_board')
            filters.feed_gate += n(feed, 'prefilter_dropped')
            // A resolved posting that was neither too old nor inserted was stored already.
            notNew.already_stored += n(feed, 'already_stored', 'resolved') - n(feed, 'dropped_age_board', 'inserted')
            notNew.duplicate += n(feed, 'duplicate')
            const unresolved = feed?.unresolved_by_reason
            notNew.unreadable += n(feed, 'no_url', 'not_on_board')
                + (isObject(unresolved) ? n(unresolved, ...Object.keys(unresolved)) : 0)
        }
    }

    const starts = passes.map((p) => p.started_at).sort()
    const postings = all.filter((p) => starts.includes(p.created_at))
    const inState = (v: string) => postings.filter((p) => p.state === v)
    const cut = { requirements: 0, triage: 0, human: 0 }
    const checks: Record<string, number> = {}
    for (const p of inState('cut')) {
        const { by } = postingReason({ ...p, triage_state: null, triage_reasons_json: null, override_reason: null })!
        cut[by] += 1
        if (by === 'requirements') {
            for (const check of failedChecks(p.requirements_result_json)) checks[check] = (checks[check] ?? 0) + 1
        }
    }
    // `new` is the postings themselves, so a record that claims more or fewer inserts
    // than the store holds shows here too.
    notNew.unaccounted = listed - total(filters) - total(notNew) - postings.length

    const stages: FunnelStage[] = []
    let left = listed
    const stage = (name: string, reasons: Record<string, number>, extra: Partial<FunnelStage> = {}) => {
        stages.push({ stage: name, input: left, reasons, output: left - total(reasons), ...extra })
        left -= total(reasons)
    }
    stage('dropped', filters)
    stage('new', notNew)
    const none = postings.filter((p) => p.state === null)
    stage('in_progress', { in_progress: inState('in_progress').length, not_evaluated: none.filter((p) => !p.applied).length })
    stage('cut', cut, { checks })
    stage('closed', { closed: inState('closed').length, applied: none.filter((p) => p.applied).length })
    // What is left is the kept postings: the remaining set of these passes.
    return { passes: passes.length, passes_without_intake: missed, since: starts[0] ?? null, stages,
        open: inState('kept').length }
}

function total(reasons: Record<string, number>): number {
    return Object.values(reasons).reduce((a, b) => a + b, 0)
}

// How the Activity page names the stages and reasons; a reason not named here (a
// requirement check) is shown as recorded.
export const STAGE_LABEL: Record<string, string> = {
    dropped: 'Dropped by title, age or the feed gate',
    new: 'Not a new posting',
    in_progress: 'In progress or never evaluated',
    cut: 'Cut',
    closed: 'Closed or applied since',
}
const REASON_LABEL: Record<string, string> = {
    feed_gate: 'feed gate (inactive, category)', already_stored: 'already stored', duplicate: 'listed twice in the feed', unreadable: 'could not be read',
    closed: 'closed', applied: 'applied', unaccounted: 'unaccounted', in_progress: 'in progress', not_evaluated: 'never evaluated',
    requirements: 'by a requirement', triage: 'by triage', human: 'by you',
}

const listText = (counts: Record<string, number>, checks?: Record<string, number>): string =>
    Object.entries(counts).filter(([, count]) => count !== 0)
        .map(([reason, count]) => `${REASON_LABEL[reason] ?? reason} ${count.toLocaleString('en-US')}`
            // A requirements cut's failed checks follow it in parentheses.
            + (reason === 'requirements' && checks ? ` (${listText(checks)})` : ''))
        .join(', ')

export function reasonText(stage: FunnelStage): string {
    return listText(stage.reasons, stage.checks)
}
