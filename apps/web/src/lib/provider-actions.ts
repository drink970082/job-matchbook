'use server'

import { prisma } from '@/lib/db'
import { parseObject } from '@/lib/pass-record'
import {
    keyBaseUrls, OPENROUTER_BASE_URL, PROVIDER_COLUMNS, type ProviderRow, validateProviderRow,
} from '@/lib/provider-settings'

// --- AI provider settings (#253): the web is the only writer ---------------------------
// The worker reads the row at the start of every pass (no restart). Keys are write-only:
// this file is the only web code that touches runtime_secrets, and it never reads a
// value back (set, replace, clear; the status read selects name and updated_at). Every
// write is audited with no key in the payload.

const KEY_NAMES = ['api', 'openrouter'] as const
type KeyName = (typeof KEY_NAMES)[number]
const SELECT = Object.fromEntries(PROVIDER_COLUMNS.map((c) => [c, true])) as Record<(typeof PROVIDER_COLUMNS)[number], true>

const now = () => new Date().toISOString()
const keyAudit = (at: string, action: string, payload: object) =>
    ({ at, actor: 'web', action, entity: 'runtime_secrets', entity_id: 0, payload: JSON.stringify(payload) })

// The form's read: the stored provider row, which keys are set (and when), and what the
// last pass recorded it ran on.
export async function getProviderSettings() {
    const [row, keys, pass] = await Promise.all([
        prisma.runtime_settings.findUnique({ where: { id: 1 }, select: SELECT }),
        prisma.runtime_secrets.findMany({ select: { name: true, updated_at: true } }),
        prisma.worker_runs.findFirst({ orderBy: [{ started_at: 'desc' }, { id: 'desc' }],
            select: { started_at: true, config_json: true } }),
    ])
    const config = pass ? parseObject(pass.config_json) : null
    return {
        settings: row as ProviderRow | null,
        keys: keys.map(({ name, updated_at }) => ({ name, updated_at })),
        lastPass: pass && config ? {
            started_at: pass.started_at,
            requirements: config.requirements ?? null, triage: config.triage ?? null,
            sources: config.sources ?? null,
            // null when the row predates the key: unknown, so the compose profile decides.
            container: typeof config.container === 'boolean' ? config.container : null,
        } : null,
        // Before the first pass: `COMPOSE_PROFILES` (passed through by compose) names the
        // `worker` profile when the worker runs in its container.
        composeWorker: (process.env.COMPOSE_PROFILES ?? '').split(',').includes('worker'),
    }
}

// One save of the whole provider form. A key is bound to the base URL it was stored for,
// so a save that moves a provider's URL deletes its key in the same transaction.
export async function saveProviderSettings(input: Record<string, unknown>) {
    try {
        const row = validateProviderRow(input)
        const bound = keyBaseUrls(row)
        const data = await prisma.$transaction(async (tx) => {
            const before = await tx.runtime_settings.findUnique({ where: { id: 1 }, select: SELECT })
            const keysCleared: string[] = []
            if (before && PROVIDER_COLUMNS.every((c) => (before as Record<string, unknown>)[c] === row[c])) {
                return { unchanged: true, keysCleared }
            }
            const at = now()
            await tx.runtime_settings.upsert({ where: { id: 1 }, create: { id: 1, ...row, updated_at: at } as any,
                update: { ...row, updated_at: at } as any })
            await tx.audit_log.create({ data: { at, actor: 'web', action: before ? 'update' : 'add',
                entity: 'runtime_settings', entity_id: 1, payload: JSON.stringify(before ? { before, after: row } : row) } })
            for (const [name, url] of Object.entries(bound)) {
                const { count } = await tx.runtime_secrets.deleteMany({ where: { name, NOT: { base_url: url } } })
                if (count) {
                    keysCleared.push(name)
                    await tx.audit_log.create({ data: keyAudit(at, 'remove', { name, reason: 'base_url_changed' }) })
                }
            }
            return { unchanged: false, keysCleared }
        })
        return { success: true, data }
    } catch (error: any) {
        return { success: false, error: error.message as string }
    }
}

// Set or replace a key. It is bound to its provider's current base URL: OpenRouter's for
// `openrouter`, the stored `api` provider's for `api`.
export async function setProviderKey(name: KeyName, value: string) {
    if (!(KEY_NAMES as readonly string[]).includes(name)) return { success: false, error: 'Unknown key' }
    const key = typeof value === 'string' ? value.trim() : ''
    if (!key || /\s/.test(key) || key.length > 4096) return { success: false, error: 'A key is one line with no spaces' }
    const row = await prisma.runtime_settings.findUnique({ where: { id: 1 }, select: SELECT })
    const url = name === 'openrouter' ? OPENROUTER_BASE_URL : (row ? keyBaseUrls(row as ProviderRow).api : undefined)
    if (!url) return { success: false, error: 'Save an api provider (not at OpenRouter) first: its key is bound to its base URL' }
    const at = now()
    await prisma.$transaction(async (tx) => {
        const existed = await tx.runtime_secrets.count({ where: { name } })
        await tx.runtime_secrets.upsert({ where: { name }, select: { name: true },
            create: { name, value: key, base_url: url, updated_at: at }, update: { value: key, base_url: url, updated_at: at } })
        await tx.audit_log.create({ data: keyAudit(at, existed ? 'update' : 'add', { name }) })
    })
    return { success: true }
}

export async function clearProviderKey(name: KeyName) {
    if (!(KEY_NAMES as readonly string[]).includes(name)) return { success: false, error: 'Unknown key' }
    await prisma.$transaction(async (tx) => {
        const { count } = await tx.runtime_secrets.deleteMany({ where: { name } })
        if (count) await tx.audit_log.create({ data: keyAudit(now(), 'remove', { name }) })
    })
    return { success: true }
}

// "Test connection": the web never holds a key, so the worker makes the calls. A request
// is one row; the worker daemon answers it within seconds (run.answer_connection_tests).
export async function requestConnectionTest() {
    const { id } = await prisma.connection_tests.create({ data: { requested_at: now() }, select: { id: true } })
    return { id }
}

export type CheckResult = { stage: string; backend: string | null; model: string | null; ok: boolean; category: string | null; setting: string | null }

export async function getConnectionTest(id: number) {
    const row = Number.isInteger(id) ? await prisma.connection_tests.findUnique({ where: { id },
        select: { requested_at: true, finished_at: true, result_json: true } }) : null
    // The worker sets finished_at when it claims the row, before its provider calls: only a
    // result finishes the test. The caller decides when a claimed row has waited too long.
    if (typeof row?.result_json !== 'string') return { finished: false, claimed: !!row?.finished_at, results: null }
    let parsed: unknown
    try { parsed = JSON.parse(row.result_json) } catch { parsed = [] }
    const str = (v: unknown) => (typeof v === 'string' ? v : null)
    const results: CheckResult[] = (Array.isArray(parsed) ? parsed : []).map((r: any) => ({
        stage: String(r?.stage ?? ''), backend: str(r?.backend), model: str(r?.model), ok: r?.ok === true,
        category: str(r?.category), setting: str(r?.setting),
    }))
    return { finished: true, claimed: true, results }
}
