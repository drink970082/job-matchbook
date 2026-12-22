'use server'

import { headers } from 'next/headers'
import { prisma } from '@/lib/db'
import { hashKey, KEY_SCOPES, mayCreateKeyAt, newKey, type KeyScope } from '@/lib/client-keys'

// "Connected clients" in Settings (#550): the clients that can connect, one row each. The web
// only: MCP and /api/v1 have no way to create, list or revoke a key. `kind` leaves room for the
// OAuth grants of #421.
export interface ConnectedClient {
    kind: 'key' | 'env'
    id: number | null // null: a line of `.env`, which the web cannot revoke
    name: string
    scope: KeyScope
    created_at: string | null
    last_used_at: string | null
    revoked_at: string | null
}

const MAX_NAME = 80
const ENV_KEYS = [['ATS_API_KEY_READ_WRITE', 'read_write'], ['ATS_API_KEY_READ', 'read']] as const

export async function getConnectedClients(): Promise<ConnectedClient[]> {
    const rows = await prisma.api_keys.findMany({ orderBy: { id: 'desc' },
        select: { id: true, name: true, scope: true, created_at: true, last_used_at: true, revoked_at: true } })
    const keys = rows.map((r) => ({ ...r, kind: 'key' as const, scope: r.scope as KeyScope }))
    return [
        ...ENV_KEYS.filter(([name]) => process.env[name]).map(([name, scope]) =>
            ({ kind: 'env' as const, id: null, name, scope, created_at: null, last_used_at: null, revoked_at: null })),
        ...keys.filter((k) => !k.revoked_at),
        ...keys.filter((k) => k.revoked_at),
    ]
}

// The one answer that ever holds the key: only its hash is stored, so nothing can show it again.
export async function createClientKey(name: string, scope: KeyScope): Promise<{ success: true; key: string } | { success: false; error: string }> {
    // A proxy that rewrites Host names the address the browser used in X-Forwarded-Host; without a
    // proxy Next copies Host into it.
    const h = headers()
    if (![h.get('host'), ...(h.get('x-forwarded-host')?.split(',') ?? [])].every((v) => mayCreateKeyAt(v && v.trim()))) {
        return { success: false, error: 'A key is created only from a page opened at localhost or 127.0.0.1, or at a name in the WEB_HOSTS line of .env' }
    }
    const label = typeof name === 'string' ? name.trim() : ''
    if (!label || label.length > MAX_NAME || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(label)) {
        return { success: false, error: `Give the key a name of one line, at most ${MAX_NAME} characters` }
    }
    if (!KEY_SCOPES.includes(scope)) return { success: false, error: 'Unknown scope' }
    const key = newKey()
    const at = new Date().toISOString()
    await prisma.$transaction(async (tx) => {
        const { id } = await tx.api_keys.create({ data: { name: label, scope, key_hash: hashKey(key), created_at: at }, select: { id: true } })
        await tx.audit_log.create({ data: { at, actor: 'web', action: 'add', entity: 'api_keys', entity_id: id,
            payload: JSON.stringify({ name: label, scope }) } })
    })
    return { success: true, key }
}

export async function revokeClientKey(id: number): Promise<{ success: boolean; error?: string }> {
    const row = Number.isInteger(id) ? await prisma.api_keys.findUnique({ where: { id }, select: { name: true, scope: true } }) : null
    if (!row) return { success: false, error: 'This key does not exist' }
    const at = new Date().toISOString()
    await prisma.$transaction(async (tx) => {
        // A second click finds it revoked already: one audit row, and the first time stands.
        const { count } = await tx.api_keys.updateMany({ where: { id, revoked_at: null }, data: { revoked_at: at } })
        if (count) {
            await tx.audit_log.create({ data: { at, actor: 'web', action: 'revoke', entity: 'api_keys', entity_id: id,
                payload: JSON.stringify(row) } })
        }
    })
    return { success: true }
}
