import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { parseObject, type PassRecord } from '@/lib/pass-record'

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
