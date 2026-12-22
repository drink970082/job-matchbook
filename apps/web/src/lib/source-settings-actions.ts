'use server'

import { checkedActor } from '@/lib/action-helpers'
import type { Actor } from '@/lib/constants'
import { prisma } from '@/lib/db'
import { latestPass, workerInContainer } from '@/lib/latest-pass'
import { refused } from '@/lib/refusal'
import { SOURCE_COLUMNS, sourceFields, type SourceRow, validateSourcesRow } from '@/lib/source-settings'

// --- Settings, sources (#254): written by the Settings form and MCP (#554) ------------
// The feed, browser sources and the pass interval. The worker reads them at the start of
// every pass and the daemon re-reads the interval every hour, so no restart is needed.

const SELECT = Object.fromEntries(SOURCE_COLUMNS.map((c) => [c, true])) as Record<(typeof SOURCE_COLUMNS)[number], true>

// What the form and MCP read: the stored columns, and what the last pass recorded about browser
// sources (whether the worker has Playwright).
export async function getSourceSettings() {
    const [row, pass] = await Promise.all([
        prisma.runtime_settings.findUnique({ where: { id: 1 }, select: SELECT }),
        latestPass(),
    ])
    return {
        settings: row as SourceRow | null,
        lastPass: pass ? {
            started_at: pass.startedAt,
            browser_sources: pass.config.browser_sources === true,
            // null: the pass did not check (browser sources were off, or a pass from before #254)
            playwright: typeof pass.config.playwright === 'boolean' ? pass.config.playwright : null,
        } : null,
        container: workerInContainer(pass),
    }
}

// A setting left out of `input` keeps its stored value; null is a value (nothing stored).
export async function saveSourceSettings(input: Record<string, unknown>, actor: Actor = 'web') {
    try {
        checkedActor(actor)
        const given = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined))
        const data = await prisma.$transaction(async (tx) => {
            const before = await tx.runtime_settings.findUnique({ where: { id: 1 }, select: SELECT })
            const row = validateSourcesRow({ ...sourceFields(before as SourceRow | null), ...given })
            if (before && SOURCE_COLUMNS.every((c) => (before as Record<string, unknown>)[c] === row[c])) {
                return { unchanged: true }
            }
            const at = new Date().toISOString()
            await tx.runtime_settings.upsert({ where: { id: 1 }, create: { id: 1, ...row, updated_at: at },
                update: { ...row, updated_at: at } })
            await tx.audit_log.create({ data: { at, actor, action: before ? 'update' : 'add',
                entity: 'runtime_settings', entity_id: 1, payload: JSON.stringify(before ? { before, after: row } : row) } })
            return { unchanged: false }
        })
        return { success: true as const, data }
    } catch (error) {
        return refused(error)
    }
}
