import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { parseObject, type PassHealth, type PassRecord } from '@/lib/pass-record'
import { DEFAULT_PASS_INTERVAL } from '@/lib/source-settings'

// The order that puts the newest pass first.
export const NEWEST_FIRST: Prisma.pass_recordsOrderByWithRelationInput[] = [{ started_at: 'desc' }, { id: 'desc' }]

// The newest pass record, its two JSON columns parsed; null before the first pass. Every read
// of "what did the last pass do, or run with" is this one.
export async function latestPass(): Promise<PassRecord | null> {
    const pass = await prisma.pass_records.findFirst({ orderBy: NEWEST_FIRST })
    return pass ? {
        startedAt: pass.started_at, finishedAt: pass.finished_at, status: pass.status, errorCategory: pass.error_category,
        config: parseObject(pass.config_json), counts: parseObject(pass.counts_json),
    } : null
}

// The newest pass with what decides whether it is a problem (lib/pass-record.ts). After an `ok`
// pass nothing older counts, so the two reads of the older ones are not made.
export async function passHealth(): Promise<PassHealth> {
    const [lastPass, settings] = await Promise.all([
        latestPass(),
        prisma.runtime_settings.findUnique({ where: { id: 1 }, select: { pass_interval_hours: true, updated_at: true } }),
    ])
    const health = { lastPass, lastFailure: null, lastOkCounts: null,
        passIntervalHours: settings?.pass_interval_hours ?? DEFAULT_PASS_INTERVAL, settingsSavedAt: settings?.updated_at ?? null }
    if (!lastPass || lastPass.status === 'ok') return health
    // A dead pass is marked failed only as the next one starts running, so the latest
    // row hides it: read the failures since the last ok pass separately.
    const lastOk = await prisma.pass_records.findFirst({ where: { status: 'ok' }, orderBy: NEWEST_FIRST,
        select: { started_at: true, counts_json: true } })
    const failedSince = { status: 'failed', ...(lastOk ? { started_at: { gt: lastOk.started_at } } : {}) }
    const [failed, since] = await Promise.all([
        prisma.pass_records.findFirst({ where: failedSince, orderBy: NEWEST_FIRST }),
        prisma.pass_records.count({ where: failedSince }),
    ])
    return { ...health, lastOkCounts: lastOk && parseObject(lastOk.counts_json),
        lastFailure: failed && { startedAt: failed.started_at, errorCategory: failed.error_category, since } }
}
