'use server'

import { prisma } from '@/lib/db'
import { Prisma } from '@prisma/client'
import { hasIntake, intakeFunnel, type FunnelPosting, type IntakeFunnel } from '@/lib/intake-funnel'
import { STATE_SQL } from '@/lib/posting-state.mjs'
import { getStateCounts } from '@/lib/job-actions'
import { latestPass, NEWEST_FIRST } from '@/lib/latest-pass'
import { parseObject, type PassFailure } from '@/lib/pass-record'
import { DEFAULT_PASS_INTERVAL } from '@/lib/source-settings'

// The Activity page's status strip (#210): what the worker's passes did. What the user and the
// AI client changed is audit-actions.ts.

const DAY = 86_400_000
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString()

// What a pass spent on triage, as its record says it. None without a triage tally (the pass
// was skipped, is running, or was killed in or before the stage) or with a value that is no amount.
function spentUsd(counts: Record<string, any>): Prisma.Decimal {
    const spent = String(counts.triage?.spent_usd ?? 0)
    return new Prisma.Decimal(/^\d+(\.\d+)?(e[+-]?\d+)?$/i.test(spent) ? spent : 0)
}

// "Is it running, what did it cost": the latest pass record (`pass_records`, #249), what the
// passes of the last 7 days spent, and posting counts. `lib/pass-record.ts` turns the pass
// into the strip's lines.
export async function getActivityStatus() {
    const [lastPass, settings, new24h, new7d, states, week] = await Promise.all([
        latestPass(),
        prisma.runtime_settings.findUnique({ where: { id: 1 }, select: { pass_interval_hours: true } }),
        prisma.job_postings.count({ where: { created_at: { gte: iso(DAY) } } }),
        prisma.job_postings.count({ where: { created_at: { gte: iso(7 * DAY) } } }),
        getStateCounts(),
        weekPasses(),
    ])
    const spend7d = week.reduce((sum, r) => sum.plus(spentUsd(r.counts)), new Prisma.Decimal(0))
    // A dead pass is marked failed only as the next one starts running, so the latest
    // row hides it: read the failures since the last ok pass separately.
    const lastOk = await prisma.pass_records.findFirst({ where: { status: 'ok' }, orderBy: NEWEST_FIRST, select: { started_at: true } })
    const failedSince = { status: 'failed', ...(lastOk ? { started_at: { gt: lastOk.started_at } } : {}) }
    const [failed, failedCount] = await Promise.all([
        prisma.pass_records.findFirst({ where: failedSince, orderBy: NEWEST_FIRST }),
        prisma.pass_records.count({ where: failedSince }),
    ])
    const funnel = await readIntakeFunnel(week)
    const lastFailure: PassFailure | null = failed
        && { startedAt: failed.started_at, errorCategory: failed.error_category, since: failedCount }
    return {
        lastPass, lastFailure, passIntervalHours: settings?.pass_interval_hours ?? DEFAULT_PASS_INTERVAL, new24h, new7d,
        inProgress: states.in_progress, spend7dUsd: spend7d.toDecimalPlaces(4).toNumber(), funnel,
    }
}

type WeekPass = { started_at: string; status: string; counts: Record<string, any> }

// The passes started in the last 7 days, oldest first: the window of the cost and the funnel.
async function weekPasses(): Promise<WeekPass[]> {
    const rows = await prisma.pass_records.findMany({ where: { started_at: { gte: iso(7 * DAY) } },
        orderBy: [{ started_at: 'asc' }, { id: 'asc' }], select: { started_at: true, status: true, counts_json: true } })
    return rows.map(({ counts_json, ...r }) => ({ ...r, counts: parseObject(counts_json) }))
}

// The newest pass with intake figures: mostly in the window, else the last one before it. The
// SQL is `hasIntake` (lib/intake-funnel.ts).
async function latestIntake(week: WeekPass[]): Promise<WeekPass | null> {
    const recent = week.findLast((r) => hasIntake(r.counts))
    if (recent) return recent
    const [older] = await prisma.$queryRaw<{ started_at: string; status: string; counts_json: string }[]>`
        SELECT started_at, status, counts_json FROM pass_records
        WHERE CASE WHEN json_valid(counts_json) THEN json_type(counts_json, '$.fetch') = 'object'
            AND json_type(counts_json, '$.feed') = 'object' END
        ORDER BY started_at DESC, id DESC LIMIT 1`
    return older ? { started_at: older.started_at, status: older.status, counts: parseObject(older.counts_json) } : null
}

// The intake funnel (#248) of the latest pass and the last 7 days: lib/intake-funnel.ts.
export async function getIntakeFunnel(): Promise<IntakeFunnel> {
    return readIntakeFunnel(await weekPasses())
}

async function readIntakeFunnel(week: WeekPass[]): Promise<IntakeFunnel> {
    const latest = await latestIntake(week)
    const starts = [...new Set([latest, ...week].flatMap((r) => (r && hasIntake(r.counts) ? [r.started_at] : [])))]
    // Each posting's state from the one derivation (lib/posting-state.mjs), and the
    // evidence its reason is read from (lib/posting-reason.ts), as MCP reads them.
    const rows = starts.length ? await prisma.$queryRaw<FunnelPosting[]>(Prisma.sql`
        SELECT p.created_at, (${Prisma.raw(STATE_SQL)}) AS state, p.application_id IS NOT NULL AS applied,
            s.result_json AS requirements_result_json, o.decision AS override_decision
        FROM job_postings p LEFT JOIN overrides o ON o.job_posting_id = p.id
            LEFT JOIN requirements_verdicts s ON s.job_posting_id = p.id
        WHERE p.created_at IN (${Prisma.join(starts)})`) : []
    return intakeFunnel(latest, week, rows.map((r) => ({ ...r, applied: Boolean(r.applied) })))
}
