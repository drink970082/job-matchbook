'use server'

import { prisma } from '@/lib/db'
import { Prisma } from '@prisma/client'
import { funnelStarts, intakeFunnel, type FunnelPosting, type IntakeFunnel } from '@/lib/intake-funnel'
import { STATE_SQL } from '@/lib/posting-state.mjs'
import { parseObject, type PassFailure, type PassRecord } from '@/lib/pass-record'
import { DEFAULT_PASS_INTERVAL } from '@/lib/source-settings'

// The Activity page's status strip (#210): what the worker's passes did. What the user and the
// AI client changed is audit-actions.ts.

const DAY = 86_400_000
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString()

// "Is it running, what did it cost": the latest pass record (`pass_records`, #249) plus
// posting and triage counts from their own columns. `lib/pass-record.ts` turns the pass
// into the strip's lines.
export async function getActivityStatus() {
    const [run, settings, new24h, new7d, judged24h, failures24h, spend, waitingForTriage] = await Promise.all([
        prisma.pass_records.findFirst({ orderBy: [{ started_at: 'desc' }, { id: 'desc' }] }),
        prisma.runtime_settings.findUnique({ where: { id: 1 }, select: { pass_interval_hours: true } }),
        prisma.job_postings.count({ where: { created_at: { gte: iso(DAY) } } }),
        prisma.job_postings.count({ where: { created_at: { gte: iso(7 * DAY) } } }),
        prisma.triage_verdicts.count({ where: { state: 'complete', last_attempted_at: { gte: iso(DAY) } } }),
        prisma.triage_verdicts.count({ where: { state: 'provider_error', last_attempted_at: { gte: iso(DAY) } } }),
        prisma.triage_verdicts.findMany({ where: { last_attempted_at: { gte: iso(7 * DAY) }, cost_usd: { not: null } },
            select: { cost_usd: true } }),
        // Passed the requirements stage, still in progress: triage has not judged them yet
        // (#317). The pass record's triage line says why. One the human overrode is kept or
        // cut, not waiting. The worker's db.count_waiting also requires the result to be readable
        // JSON that is not disqualified; the worker stores no other complete result in progress.
        prisma.job_postings.count({ where: { application_id: null, verdict: 'in_progress', source_state: { not: 'closed' },
            requirements_verdict: { is: { state: 'complete' } }, override: { is: null } } }),
    ])
    const spend7d = spend.reduce((n, r) => n + (Number(r.cost_usd) || 0), 0)
    // A dead pass is marked failed only as the next one starts running, so the latest
    // row hides it: read the failures since the last ok pass separately.
    const lastOk = await prisma.pass_records.findFirst({ where: { status: 'ok' }, orderBy: [{ started_at: 'desc' }, { id: 'desc' }],
        select: { started_at: true } })
    const failedSince = { status: 'failed', ...(lastOk ? { started_at: { gt: lastOk.started_at } } : {}) }
    const [failed, failedCount] = await Promise.all([
        prisma.pass_records.findFirst({ where: failedSince, orderBy: [{ started_at: 'desc' }, { id: 'desc' }] }),
        prisma.pass_records.count({ where: failedSince }),
    ])
    const funnel = await readIntakeFunnel()
    const lastFailure: PassFailure | null = failed
        && { startedAt: failed.started_at, errorCategory: failed.error_category, since: failedCount }
    const lastPass: PassRecord | null = run && {
        startedAt: run.started_at, finishedAt: run.finished_at, status: run.status, errorCategory: run.error_category,
        config: parseObject(run.config_json),
        counts: parseObject(run.counts_json),
    }
    return {
        lastPass, lastFailure, passIntervalHours: settings?.pass_interval_hours ?? DEFAULT_PASS_INTERVAL, new24h, new7d, judged24h, failures24h,
        spend7dUsd: Math.round(spend7d * 10_000) / 10_000, waitingForTriage, funnel,
    }
}

// The intake funnel (#248) of the latest pass and the last 7 days: lib/intake-funnel.ts.
export async function readIntakeFunnel(): Promise<IntakeFunnel> {
    const now = Date.now()
    const runs = (await prisma.pass_records.findMany({ orderBy: [{ started_at: 'asc' }, { id: 'asc' }],
        select: { started_at: true, status: true, counts_json: true } }))
        .map((r) => ({ started_at: r.started_at, status: r.status, counts: parseObject(r.counts_json) }))
    const starts = funnelStarts(runs, now)
    // Each posting's state from the one derivation (lib/posting-state.mjs), and the
    // evidence its reason is read from (lib/posting-reason.ts), as MCP reads them.
    const rows = starts.length ? await prisma.$queryRaw<FunnelPosting[]>(Prisma.sql`
        SELECT p.created_at, (${Prisma.raw(STATE_SQL)}) AS state, p.application_id IS NOT NULL AS applied,
            s.result_json AS requirements_result_json, o.decision AS override_decision
        FROM job_postings p LEFT JOIN overrides o ON o.job_posting_id = p.id
            LEFT JOIN requirements_verdicts s ON s.job_posting_id = p.id
        WHERE p.created_at IN (${Prisma.join(starts)})`) : []
    return intakeFunnel(runs, rows.map((r) => ({ ...r, applied: Boolean(r.applied) })), now)
}
