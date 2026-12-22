import { createHash, randomBytes } from 'node:crypto'
import { prisma } from '@/lib/db'

// Client keys made in Settings (#550): the bearer secret an AI client sends to MCP and to
// /api/v1/watchlist. The key is 256 random bits, so its SHA-256 is enough to store. The two
// `.env` keys are checked first, in lib/api-v1.ts keyScope.

export const KEY_SCOPES = ['read', 'read_write'] as const
export type KeyScope = (typeof KEY_SCOPES)[number]

export const newKey = () => `ats_${randomBytes(32).toString('base64url')}`
export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex')

const LAST_USED_MS = 60_000

// What a sent key grants by the stored rows: its scope, null when it is none of them or revoked,
// 'none' when no key was ever made here. Read on every request, so a revocation holds from the next one.
export async function storedKeyScope(key: string): Promise<KeyScope | 'none' | null> {
    const row = key ? await prisma.api_keys.findUnique({ where: { key_hash: hashKey(key) } }) : null
    if (!row) return (await prisma.api_keys.findFirst({ select: { id: true } })) ? null : 'none'
    if (row.revoked_at !== null) return null
    const scope = KEY_SCOPES.find((s) => s === row.scope)
    if (!scope) return null
    const now = Date.now()
    if (!row.last_used_at || !(now - Date.parse(row.last_used_at) < LAST_USED_MS)) {
        await bestEffort(() => prisma.api_keys.updateMany({ where: { id: row.id }, data: { last_used_at: new Date(now).toISOString() } }))
    }
    return scope
}

// The `app_settings` key of the time of the first authorized MCP request, whichever key it sent:
// it ticks "Connect an AI client" in the setup checklist.
export const AI_CLIENT_CONNECTED = 'ai_client_connected_at'

export async function noteAiClient(): Promise<void> {
    await bestEffort(async () => {
        const where = { key: AI_CLIENT_CONNECTED }
        if (await prisma.app_settings.findUnique({ where, select: { key: true } })) return
        const at = new Date().toISOString()
        await prisma.app_settings.upsert({ where, update: {}, create: { ...where, value: at, updated_at: at } })
    })
}

// Bookkeeping beside a request that is already authorized: a failed write must not refuse it.
async function bestEffort(write: () => Promise<unknown>): Promise<void> {
    try {
        await write()
    } catch (e) {
        console.error('the use of a client key was not recorded:', e)
    }
}

// The name in a Host header, as a browser writes it: no port, lower case, an IP address in its one
// canonical form (IPv6 keeps its brackets). Null when it is not a host.
function hostName(host: string): string | null {
    if (!/^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(:\d{1,5})?$/i.test(host)) return null
    try {
        return new URL(`http://${host}`).hostname.replace(/\.$/, '') || null
    } catch {
        return null
    }
}

// Whether a request comes from a page opened at loopback or a WEB_HOSTS name: its Host and every
// X-Forwarded-Host (a proxy that rewrites Host names the browser's address there; without one Next
// copies Host into it). Guards what must not be done from a page that rebinds its own DNS name.
export function atTrustedHost(h: { get(name: string): string | null }): boolean {
    return [h.get('host'), ...(h.get('x-forwarded-host')?.split(',') ?? [])].every((v) => mayCreateKeyAt(v && v.trim()))
}

// Whether a key may be made by a page opened at this Host: loopback, or a name in WEB_HOSTS (the
// root `.env`). The web has no login, and a page elsewhere that rebinds its own DNS name to
// 127.0.0.1 is same-origin with itself, so it passes the Origin check and could read the new key.
// Only its Host gives it away.
export function mayCreateKeyAt(host: string | null, webHosts = process.env.WEB_HOSTS ?? ''): boolean {
    const name = host && hostName(host)
    if (!name) return false
    if (name === 'localhost' || name === '[::1]' || /^127(\.\d{1,3}){3}$/.test(name)) return true
    return webHosts.split(/[\s,]+/).some((h) => h !== '' && hostName(h) === name)
}
