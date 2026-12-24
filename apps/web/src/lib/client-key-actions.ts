'use server'

import { headers } from 'next/headers'
import { prisma } from '@/lib/db'
import { atTrustedHost, hashKey, KEY_SCOPES, newKey, type KeyScope } from '@/lib/client-keys'
import { readPublicUrl } from '@/lib/mcp/oauth/public-url'

// "Connected clients" in Settings (#550): the clients that can connect, one row each: a client key,
// or an OAuth grant (#421). The web only: MCP and /api/v1 have no way to create, list or revoke one.
export interface ConnectedClient {
    kind: 'key' | 'env' | 'grant'
    id: number | null // null: a line of `.env`, which the web cannot revoke
    name: string // a grant: the client's own name, untrusted text
    scope: KeyScope
    redirect_host: string | null // a grant: where its codes went, the client's true identity
    // A grant whose public URL is not the current one: inactive, not revoked; it works again if
    // that URL comes back. 'no_url': no public URL is set at all.
    inactive: null | 'other_url' | 'no_url'
    created_at: string | null
    last_used_at: string | null
    revoked_at: string | null
}

const MAX_NAME = 80
const ENV_KEYS = [['ATS_API_KEY_READ_WRITE', 'read_write'], ['ATS_API_KEY_READ', 'read']] as const

const hostOf = (uri: string) => {
    try {
        return new URL(uri).host || null
    } catch {
        return null
    }
}

export async function getConnectedClients(): Promise<ConnectedClient[]> {
    const rows = await prisma.api_keys.findMany({ orderBy: { id: 'desc' },
        select: { id: true, name: true, scope: true, created_at: true, last_used_at: true, revoked_at: true } })
    const keys: ConnectedClient[] = rows.map((r) => ({ ...r, kind: 'key', scope: r.scope as KeyScope, redirect_host: null, inactive: null }))
    const grants = await prisma.oauth_grants.findMany({ orderBy: { id: 'desc' } })
    const names = new Map((grants.length ? await prisma.oauth_clients.findMany({
        where: { client_id: { in: grants.map((g) => g.client_id) } }, select: { client_id: true, client_name: true } }) : [])
        .map((c) => [c.client_id, c.client_name]))
    const resource = (await readPublicUrl())?.resource
    const granted: ConnectedClient[] = grants.map((g) => ({ kind: 'grant', id: g.id, name: names.get(g.client_id) || g.client_id,
        scope: g.scope as KeyScope, redirect_host: hostOf(g.redirect_uri),
        inactive: !resource ? 'no_url' : g.resource !== resource ? 'other_url' : null,
        created_at: g.created_at, last_used_at: g.last_used_at, revoked_at: g.revoked_at }))
    const all = [...keys, ...granted]
    return [
        ...ENV_KEYS.filter(([name]) => process.env[name]).map(([name, scope]) => ({ kind: 'env' as const, id: null, name, scope,
            redirect_host: null, inactive: null, created_at: null, last_used_at: null, revoked_at: null })),
        ...all.filter((k) => !k.revoked_at),
        ...all.filter((k) => k.revoked_at),
    ]
}

// The one answer that ever holds the key: only its hash is stored, so nothing can show it again.
export async function createClientKey(name: string, scope: KeyScope): Promise<{ success: true; id: number; key: string } | { success: false; error: string }> {
    if (!atTrustedHost(headers())) {
        return { success: false, error: 'A key is created only from a page opened at localhost or 127.0.0.1, or at a name in the WEB_HOSTS line of .env' }
    }
    const label = typeof name === 'string' ? name.trim() : ''
    if (!label || label.length > MAX_NAME || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(label)) {
        return { success: false, error: `Give the key a name of one line, at most ${MAX_NAME} characters` }
    }
    if (!KEY_SCOPES.includes(scope)) return { success: false, error: 'Unknown scope' }
    const key = newKey()
    const at = new Date().toISOString()
    const id = await prisma.$transaction(async (tx) => {
        const { id } = await tx.api_keys.create({ data: { name: label, scope, key_hash: hashKey(key), created_at: at }, select: { id: true } })
        await tx.audit_log.create({ data: { at, actor: 'web', action: 'add', entity: 'api_keys', entity_id: id,
            payload: JSON.stringify({ name: label, scope }) } })
        return id
    })
    return { success: true, id, key }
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

// Revoke an OAuth grant: its tokens are deleted with it, and /mcp refuses them from the next request.
export async function revokeGrant(id: number): Promise<{ success: boolean; error?: string }> {
    if (!atTrustedHost(headers())) {
        return { success: false, error: 'A grant is revoked only from a page opened at localhost or 127.0.0.1, or at a name in the WEB_HOSTS line of .env' }
    }
    const grant = Number.isInteger(id) ? await prisma.oauth_grants.findUnique({ where: { id } }) : null
    if (!grant) return { success: false, error: 'This grant does not exist' }
    const client = await prisma.oauth_clients.findUnique({ where: { client_id: grant.client_id }, select: { client_name: true } })
    const at = new Date().toISOString()
    await prisma.$transaction(async (tx) => {
        const { count } = await tx.oauth_grants.updateMany({ where: { id, revoked_at: null }, data: { revoked_at: at } })
        await tx.oauth_tokens.deleteMany({ where: { grant_id: id } })
        if (count) {
            await tx.audit_log.create({ data: { at, actor: 'web', action: 'revoke', entity: 'oauth_grants', entity_id: id,
                payload: JSON.stringify({ client_name: client?.client_name ?? grant.client_id, redirect_host: hostOf(grant.redirect_uri), scope: grant.scope }) } })
        }
    })
    return { success: true }
}
