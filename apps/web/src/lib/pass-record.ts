// The latest worker pass (`pass_records`, #249) as the Activity strip and MCP
// `get_ats_overview` show it: when it ran, whether it finished, what it ran with, and one line
// per stage; and `needsAction`, the line above every page when the user has to act (#448).
// Pure, so the strip can judge "running too long" against the browser's clock. The config
// shape is the worker's (run.py `_pass_config`; docs/SPEC.md §9 "Pass record").
import { backendLabel } from '@/lib/provider-settings'

// What the worker writes into `counts_json` (run.py `record`, the stage tallies of pipeline.py). A
// stage the pass has not reached is absent, a skipped one has `skipped`, and a record of an earlier
// version lacks the keys named since. apps/worker/tests/fixtures/pass-record-cases.json holds whole
// records: the worker's test writes them, the web's renders them.
type Count = Record<string, number>
export interface PassCounts {
    fetch?: {
        boards_attempted?: number; boards_failed?: number; listed?: number; inserted?: number; already_stored?: number
        dropped_title?: number; dropped_age?: number; cut?: number; cut_by_reason?: Count; bodyless?: number
        detail_failed?: number; inactive?: number; closed_by_absence?: number; closed_inactive?: number
    }
    feed?: Record<string, {
        download_failed?: string; listings?: number; prefilter_dropped?: number; dropped_title?: number; dropped_age?: number
        no_url?: number; unresolved_by_reason?: Count; duplicate?: number; already_stored?: number; not_on_board?: number
        resolved?: number; dropped_age_board?: number; cut?: number; inserted?: number
    }>
    closures?: {
        checked?: number; closed?: number; inconclusive?: number; walled?: number; company_unread?: number
        // The boards off the watchlist, listed for closure only.
        boards_listed?: number; boards_failed?: number; closed_by_absence?: number
    }
    requirements?: {
        // Before the profile is confirmed: `skipped` and a dry run.
        skipped?: string; checked?: number; would_cut?: number; would_cut_by_reason?: Count
        attempted?: number; passed?: number; cut?: number; unknown?: number; cut_by_reason?: Count
        errors?: number; errors_by_category?: Count; given_up?: number; uncalled?: number; stopped?: string | null
    }
    triage?: {
        skipped?: string; waiting?: number; model?: string
        attempted?: number; kept?: number; cut?: number; given_up?: number; deferred?: number; stopped?: string | null
        errors?: number; errors_by_category?: Count; spent_usd?: string
    }
}

export interface PassRecord {
    startedAt: string
    finishedAt: string | null
    status: string // running | ok | failed
    errorCategory: string | null
    config: Record<string, any>
    counts: PassCounts
}

// The newest `failed` row newer than the newest `ok` row, and how many failed rows
// that run holds. The worker marks a dead pass `failed` only as the next one starts, so
// a failure is never the latest row while that next pass runs.
export interface PassFailure { startedAt: string; errorCategory: string | null; since: number }

export type OkPass = Pick<PassRecord, 'startedAt' | 'counts'>

// What `describePass` and `needsAction` are told (lib/latest-pass.ts reads it).
export interface PassHealth {
    lastPass: PassRecord | null
    lastFailure: PassFailure | null
    // The newest `ok` pass, read only while a newer one runs or has failed.
    lastOk: OkPass | null
    passIntervalHours: number
    settingsSavedAt: string | null
    profileSavedAt: string | null
}

export interface StageLine { stage: string; text: string; warn: boolean }

export interface PassView {
    // What the user has to act on. A failed board or a stage's errors are warnings on their line.
    problem: string | null
    // The pass a failure or a skip is from, and its code: the failure's category or the skip's reason.
    cause: { code: string; startedAt: string } | null
    state: string
    ranWith: string
    lines: StageLine[]
}

const HOUR = 3_600_000
// The worker's default `schedule_hours`, for a record that does not carry its own.
const DEFAULT_INTERVAL_HOURS = 24
// How far past the interval a working worker can start the next pass: it ticks hourly, and
// the day a clock goes back has 25 hours (the worker's schedule.py `pass_due`).
const SLACK_MS = HOUR

const FAILURE_HINT: Record<string, string> = {
    abandoned: 'it died before finishing and the next pass marked it',
    profile_invalid: 'the stored candidate profile could not be read; the worker log names the field',
    settings_invalid: 'no provider is set, or a runtime setting is invalid; the worker log names the setting',
}

// What to do about a triage skip whose code alone does not say it.
const TRIAGE_SKIP_HINT: Record<string, string> = {
    no_api_key: 'no OpenRouter key was stored; add one in Settings',
    context_too_large: 'the candidate profile alone was too long for a request; shorten it in Settings',
    no_profile: 'the profile had no target role to judge against; add one in Settings',
}

// The skip of both stages before the profile is confirmed (the worker's GATE_SKIPPED). It is no
// problem: the setup checklist asks for the confirmation, and the next pass after it evaluates.
const GATE_SKIPPED = 'profile not confirmed'

// What held back the calls of the requirements stage, as the worker's `stopped` names it.
const REQUIREMENTS_STOP: Record<string, string> = { limit: 'call cap' }

// The worker writes both JSON columns (`config_json`, `counts_json`); a value it could not have written reads as empty.
export function parseObject(raw: string): Record<string, any> {
    try {
        const v = JSON.parse(raw)
        return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
    } catch {
        return {}
    }
}

export function duration(ms: number): string {
    const s = Math.max(0, Math.floor(ms / 1000))
    return s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

const n = (v: unknown) => (typeof v === 'number' ? v : 0)

function errors(t: { errors?: number; errors_by_category?: Count }): string {
    const by = Object.entries(t.errors_by_category ?? {}).map(([k, v]) => `${k} ${v}`).join(', ')
    return `${n(t.errors)} errors${by ? ` (${by})` : ''}`
}

const skipText = (reason: string) => `${reason}${TRIAGE_SKIP_HINT[reason] ? `: ${TRIAGE_SKIP_HINT[reason]}` : ''}`
const failureText = (cat: string) => `${cat}${FAILURE_HINT[cat] ? ` (${FAILURE_HINT[cat]})` : ''}`

// `intervalHours` is the pass interval stored in Settings, which the worker schedules on.
export function describePass(pass: PassRecord | null, now: number, failure: PassFailure | null = null,
    intervalHours = DEFAULT_INTERVAL_HOURS, lastOk: OkPass | null = null): PassView {
    if (!pass) {
        return { problem: 'No pass recorded yet: the worker has not run against this database.', cause: null, state: 'never',
            ranWith: '', lines: [] }
    }
    const { config: cfg, counts: c } = pass
    const hours = typeof cfg.schedule_hours === 'number' ? cfg.schedule_hours : DEFAULT_INTERVAL_HOURS
    const age = now - Date.parse(pass.startedAt)

    let state: string
    let problem: string | null = null
    let cause: PassView['cause'] = null
    if (pass.status === 'failed') {
        const cat = pass.errorCategory ?? 'unknown'
        state = `failed: ${cat}`
        cause = { code: cat, startedAt: pass.startedAt }
        problem = `Last pass failed: ${failureText(cat)}.`
    } else if (pass.status === 'running') {
        state = `running for ${duration(age)}`
        if (age > hours * HOUR) problem = `The last pass has been running for ${duration(age)}, longer than the ${hours}h pass interval: it may be hung.`
    } else {
        state = pass.finishedAt ? `finished in ${duration(Date.parse(pass.finishedAt) - Date.parse(pass.startedAt))}` : pass.status
    }
    // The longer of the two intervals: after a change in Settings the last pass ran on the
    // old one, and a shorter one applies from the worker's next hourly check.
    const due = Math.max(hours, intervalHours)
    if (!problem && pass.status !== 'running' && age > due * HOUR + SLACK_MS) {
        problem = `No pass started in ${duration(age)} (the pass interval is ${due}h): the worker may be stopped.`
    }
    // The worker runs no pass while the newest one starts after its clock. A pass that failed
    // before any work does not count there (schedule.py NO_WORK_FAILURES).
    const counted = !(pass.status === 'failed' && ['settings_invalid', 'profile_invalid'].includes(pass.errorCategory ?? ''))
    if (counted && age < -SLACK_MS) {
        problem = `The last pass is recorded in the future (${pass.startedAt}): the clock was wrong when it ran or is wrong now, `
            + 'and the worker runs no pass until then. The worker log names the row.'
        cause = null
    }
    if (!problem && failure && pass.status !== 'failed') {
        const when = `${duration(now - Date.parse(failure.startedAt))} ago`
        const lead = failure.since > 1
            ? `${failure.since} passes failed since the last finished one, the latest ${when}`
            : `A pass failed since the last finished one, ${when}`
        cause = { code: failure.errorCategory ?? 'unknown', startedAt: failure.startedAt }
        problem = `${lead}: ${failureText(cause.code)}.`
    }
    // A running pass has not reached its stages yet: the last `ok` one still says what was skipped.
    for (const stage of ['requirements', 'triage'] as const) {
        const from = pass.status === 'running' && !c[stage] ? lastOk : pass
        const skipped = from?.counts[stage]?.skipped
        if (problem || !from || !skipped || skipped === GATE_SKIPPED) continue
        cause = { code: skipped, startedAt: from.startedAt }
        problem = `${stage === 'triage' ? 'Triage' : 'The requirements stage'} was skipped in the last pass (${skipText(skipped)}).`
    }

    const ran: string[] = []
    if (cfg.requirements) ran.push(`requirements ${cfg.requirements.backend} ${cfg.requirements.model}${cfg.requirements.effort ? ` (${cfg.requirements.effort})` : ''}`)
    if (cfg.triage) ran.push(`triage ${cfg.triage.backend}${cfg.triage.max_usd ? `, USD ${cfg.triage.max_usd} cap` : ''}`)
    ran.push(`every ${hours}h`)

    // A stage with no tally: the pass has not reached it, or stopped first.
    const absent = pass.status === 'running' ? 'not yet' : 'not reached'
    const lines: StageLine[] = []
    if (c.fetch) {
        const closed = n(c.fetch.closed_by_absence) + n(c.fetch.closed_inactive)
        lines.push({ stage: 'fetch', warn: n(c.fetch.boards_failed) > 0,
            text: `Fetch: ${n(c.fetch.boards_attempted)} boards, ${n(c.fetch.boards_failed)} failed; ${n(c.fetch.inserted)} new postings` +
                (closed > 0 ? `; ${closed} closed (${n(c.fetch.closed_by_absence)} no longer listed, `
                    + `${n(c.fetch.closed_inactive)} inactive)` : '') })
    }
    for (const [name, f] of Object.entries(c.feed ?? {})) {
        // A failed download ingests nothing and the pass goes on (the worker's run_feed).
        lines.push(f.download_failed
            ? { stage: 'feed', warn: true, text: `Feed ${name}: download failed (${f.download_failed})` }
            : { stage: 'feed', warn: false,
                text: `Feed ${name}: ${n(f.listings)} listings, ${n(f.resolved)} resolved; ${n(f.inserted)} new postings` })
    }
    if (c.closures) {
        // A posting passed over behind a bot wall (`walled`) was not checked, so it is named and
        // is no part of "most".
        const warn = n(c.closures.inconclusive) * 2 > n(c.closures.checked)
        lines.push({ stage: 'closures', warn,
            text: `Closures: ${n(c.closures.closed)} closed of ${n(c.closures.checked)} re-checked, ${n(c.closures.inconclusive)} inconclusive` +
                (warn ? ' (a closed posting may still be shown as open)' : '') +
                (n(c.closures.walled) > 0 ? `; ${n(c.closures.walled)} not re-checked, their site is behind a bot wall` : '') +
                (n(c.closures.company_unread) > 0 ? `; ${n(c.closures.company_unread)} not re-checked, a board of their company was not read` : '') +
                (n(c.closures.boards_listed) + n(c.closures.boards_failed) > 0
                    ? `; ${n(c.closures.boards_listed)} boards off the watchlist listed, ${n(c.closures.boards_failed)} failed, ` +
                        `${n(c.closures.closed_by_absence)} closed as no longer listed` : '') })
    }

    const s = c.requirements
    lines.push(s?.skipped
        // The confirmation gate (#227): nothing is spent until the profile is confirmed.
        ? { stage: 'requirements', warn: true, text: `Requirements: skipped (${s.skipped})`
            + (s.would_cut ? `; the current profile would cut ${n(s.would_cut)} waiting posting(s)` : '') }
        : s ? { stage: 'requirements', warn: n(s.errors) > 0,
            // A check by the rules alone makes no call, so a pass can cut more than it called for. A
            // record of before #449 has no `cut`: saying none was cut would be false.
            text: 'Requirements: '
                + (typeof s.cut === 'number' ? `${n(s.passed) + n(s.unknown) + n(s.given_up) + s.cut} checked (${s.cut} cut), ` : '')
                + `${n(s.attempted)} provider calls, ${errors(s)}, `
                // A record of before #471 has no `given_up`.
                + (typeof s.given_up === 'number' ? `${s.given_up} given up (no model check), ` : '')
                + `${n(s.uncalled)} deferred`
                + (s.stopped ? `, stopped: ${REQUIREMENTS_STOP[s.stopped] ?? s.stopped}` : '') }
        : { stage: 'requirements', warn: false, text: `Requirements: ${absent}` })

    // Triage runs on every confirmed pass; a posting it could not judge waits in progress,
    // so the line names how many wait and why.
    const t = c.triage
    const waiting = typeof t?.waiting === 'number' ? `; ${t.waiting} waiting` : ''
    if (t?.skipped) {
        lines.push({ stage: 'triage', warn: true, text: `Triage: skipped (${skipText(t.skipped)})${waiting}` })
    } else if (t) {
        lines.push({ stage: 'triage', warn: n(t.errors) > 0 || !!t.stopped,
            text: `Triage: ${n(t.attempted)} attempted (${n(t.kept)} kept, ${n(t.cut)} cut), ${errors(t)}, `
                + `${n(t.given_up)} given up (kept), ${n(t.deferred)} deferred, USD ${t.spent_usd ?? 0}`
                + `${t.stopped ? `, stopped: ${t.stopped}` : ''}${waiting}` })
    } else {
        lines.push({ stage: 'triage', warn: false, text: `Triage: ${absent}` })
    }
    return { problem, cause, state, ranWith: ran.join('; '), lines }
}

// The subscriptions that need a new login, as the page line and MCP say it.
export const loginProblem = (loggedOut: string[]): string | null => loggedOut.length
    ? `${loggedOut.map(backendLabel).join(' and ')} ${loggedOut.length > 1 ? 'need' : 'needs'} a new login.`
    : null

// The setup checklist's answer, as far as the rule below needs it (lib/setup-actions.ts).
export interface SetupState { complete: boolean; steps: { provider: boolean; triage: boolean; confirmed: boolean } }

// Whether the user has to act, in one line for the top of every page; null is nothing to do. It
// is `describePass`'s problem, less what the setup checklist on the same page already says or
// the user has answered since, and a subscription's logout.
export function needsAction(health: PassHealth, loggedOut: string[], setup: SetupState, now: number): string | null {
    const { problem, cause } = describePass(health.lastPass, now, health.lastFailure, health.passIntervalHours, health.lastOk)
    const answeredAt = (savedAt: string | null) => !!cause && !!savedAt && Date.parse(cause.startedAt) < Date.parse(savedAt)
    let line = problem
    if (!health.lastPass && !setup.complete) line = null
    // Without a target role the checklist asks for one; with one saved since, the next pass judges.
    if (cause?.code === 'no_profile' && (!setup.steps.triage || answeredAt(health.profileSavedAt))) line = null
    // The worker starts no pass while its settings are invalid, so the age of that record says
    // nothing about the worker until they are saved.
    if (cause?.code === 'settings_invalid' && !setup.complete) {
        // Before the confirmation a missing provider fails no pass, so another setting did.
        if (!setup.steps.provider && setup.steps.confirmed) line = null
        else if (answeredAt(health.settingsSavedAt)) line = notStartedSince(health, now)
    }
    return [line, loginProblem(loggedOut)].filter(Boolean).join(' ') || null
}

// The settings are saved and no pass has started since. The worker looks every hour; when a pass
// before the failure counts for the interval, it can also wait that long.
function notStartedSince({ lastPass, lastFailure, lastOk, passIntervalHours, settingsSavedAt }: PassHealth, now: number): string | null {
    if (lastPass?.status !== 'failed') return null
    const since = now - Date.parse(settingsSavedAt!)
    const wait = lastOk || (lastFailure?.since ?? 0) > 1 ? passIntervalHours * HOUR : 0
    return since > wait + 2 * HOUR
        ? `No pass has started since the settings were saved ${duration(since)} ago: the worker may be stopped.` : null
}
