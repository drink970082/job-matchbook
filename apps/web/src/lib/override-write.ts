// The override write and the state read after it, shared by the web's override actions
// (job-actions.ts) and MCP add_posting (mcp/add-posting.ts). Not a 'use server' module: a browser
// cannot call these with an actor of its choosing.

import { Prisma } from '@prisma/client'
import { type Actor } from '@/lib/constants'
import { STATE_SQL } from '@/lib/posting-state.mjs'
import type { PostingState } from '@/lib/job-actions'

export const MAX_OVERRIDE_REASON = 500

export async function postingState(tx: Prisma.TransactionClient, jobId: number): Promise<PostingState | null> {
    const [row] = await tx.$queryRaw<Array<{ state: PostingState | null }>>(Prisma.sql`
        SELECT (${Prisma.raw(STATE_SQL)}) AS state FROM job_postings p LEFT JOIN overrides o ON o.job_posting_id=p.id WHERE p.id = ${jobId}
    `)
    return row?.state ?? null
}

export type OverrideRow = Prisma.overridesGetPayload<{}>
export type OverrideValue = Pick<OverrideRow, 'decision' | 'reason' | 'actor'> & { created_at?: string }

// Put `next` (null: no override) in the place of `before`, audited as written by `actor`.
export async function writeOverride(tx: Prisma.TransactionClient, jobId: number, before: OverrideRow | null,
    next: OverrideValue | null, actor: Actor) {
    const at = new Date().toISOString()
    const where = { job_posting_id: jobId }
    const fields = next && { decision: next.decision, reason: next.reason ?? null, actor: next.actor, created_at: next.created_at ?? at }
    const row = fields
        ? await tx.overrides.upsert({ where, create: { ...where, ...fields }, update: fields })
        : await tx.overrides.delete({ where })
    const { id: change } = await tx.audit_log.create({ data: {
        at, actor, action: !fields ? 'remove' : before ? 'update' : 'add',
        entity: 'overrides', entity_id: jobId,
        payload: JSON.stringify(fields && before ? { before, after: row } : row),
    } })
    return { success: true as const, data: row, state: await postingState(tx, jobId), change }
}
