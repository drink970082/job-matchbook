'use server'

import { prisma } from '@/lib/db'
import { parseObject } from '@/lib/pass-record'
import { SOURCE_COLUMNS, type SourceRow, validateSourcesRow } from '@/lib/source-settings'

// --- Settings, sources (#254): the web is the only writer -----------------------------
// The feed, browser sources and the pass interval. The worker reads them at the start of
// every pass and the daemon re-reads the interval every hour, so no restart is needed.

const SELECT = Object.fromEntries(SOURCE_COLUMNS.map((c) => [c, true])) as Record<(typeof SOURCE_COLUMNS)[number], true>

// The form's read: the stored columns, and what the last pass recorded about browser
// sources (whether the worker has Playwright).
export async function getSourceSettings() {
    const [row, pass] = await Promise.all([
        prisma.runtime_settings.findUnique({ where: { id: 1 }, select: SELECT }),
        prisma.pass_records.findFirst({ orderBy: [{ started_at: 'desc' }, { id: 'desc' }],
            select: { started_at: true, config_json: true } }),
    ])
    const config = pass ? parseObject(pass.config_json) : null
    return {
        settings: row as SourceRow | null,
        lastPass: pass && config ? {
            started_at: pass.started_at,
            browser_sources: config.browser_sources === true,
            // null: the pass did not check (browser sources were off, or a pass from before #254)
            playwright: typeof config.playwright === 'boolean' ? config.playwright : null,
        } : null,
    }
}

export async function saveSourceSettings(input: Record<string, unknown>) {
    try {
        const row = validateSourcesRow(input)
        const data = await prisma.$transaction(async (tx) => {
            const before = await tx.runtime_settings.findUnique({ where: { id: 1 }, select: SELECT })
            if (before && SOURCE_COLUMNS.every((c) => (before as Record<string, unknown>)[c] === row[c])) {
                return { unchanged: true }
            }
            const at = new Date().toISOString()
            await tx.runtime_settings.upsert({ where: { id: 1 }, create: { id: 1, ...row, updated_at: at },
                update: { ...row, updated_at: at } })
            await tx.audit_log.create({ data: { at, actor: 'web', action: before ? 'update' : 'add',
                entity: 'runtime_settings', entity_id: 1, payload: JSON.stringify(before ? { before, after: row } : row) } })
            return { unchanged: false }
        })
        return { success: true, data }
    } catch (error: any) {
        return { success: false, error: error.message as string }
    }
}
