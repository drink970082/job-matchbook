import { randomBytes, timingSafeEqual } from 'node:crypto'
import { OAuthClientMetadataSchema } from '@modelcontextprotocol/sdk/shared/auth.js'
import { prisma } from '@/lib/db'
import { count, retryAfter, spent } from '@/lib/mcp/oauth/limits'
import { methodNotAllowed, NO_STORE, oauthError, readJson, tooMany } from '@/lib/mcp/oauth/http'
import { hashToken, newToken } from '@/lib/mcp/oauth/tokens'

// Dynamic client registration (RFC 7591; #421, design sections 5.2, 5.5 and 6). Open and
// unauthenticated, so what a client may register is narrow: redirect URIs on the vendor allowlist or
// loopback only, the code grant only, a public client unless it asks for a secret. The allowlist lives
// here and changes with a release; no setting opens it (decision 2).

// https, no port: the callback paths of the clients in the design's matrix (section 3), pinned, since
// anyone can make a page of their own elsewhere on a vendor's host (a custom GPT's action callback on
// chatgpt.com, for one). ChatGPT's per-connection form is one path segment; its documentation does
// not define the id's characters, so letters, digits, - and _ are allowed.
const VENDOR_PATHS: Record<string, RegExp> = {
    'claude.ai': /^\/api\/mcp\/auth_callback$/,
    'chatgpt.com': /^\/(connector_platform_oauth_redirect|connector\/oauth\/[A-Za-z0-9_-]{1,100})$/,
    'antigravity.google': /^\/oauth-callback$/,
    'antigravity.google.com': /^\/oauth\/callback$/,
}
// Google's redirect hosts, under /r/ or /a/ and a project of the caller's choosing (Google documents
// the paths as /r/* and /a/*): this part cannot be narrowed, so the consent page shows the whole
// redirect URI for every client.
const GOOGLE_HOSTS = ['oauth-redirect.googleusercontent.com', 'oauth-redirect-sandbox.googleusercontent.com', 'oauth-redirect-test.googleusercontent.com']
const GOOGLE_PATH = /^\/[ra]\/[^/]+/
// http, any port: a client on the user's own machine (RFC 8252).
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]']

export const MAX_URIS = 10
const MAX_URI_CHARS = 500
const MAX_NAME = 60
const AUTH_METHODS = ['none', 'client_secret_post', 'client_secret_basic'] as const
export type AuthMethod = (typeof AUTH_METHODS)[number]
const UNGRANTED_TTL_MS = 24 * 3600_000
const MAX_CLIENTS = 5000 // over an hour of registrations at the limit: a client mid-sign-in is not evicted

const parse = (raw: string) => {
    try {
        return new URL(raw)
    } catch {
        return null
    }
}

// Whether a redirect URI may be registered: in its one canonical form (what the URL parser gives back,
// so no dot segment, odd case or encoding hides another URI), with no user name, query or fragment.
export function allowedRedirect(raw: unknown): raw is string {
    if (typeof raw !== 'string' || raw.length > MAX_URI_CHARS || /[\s\\#\p{Cc}]/u.test(raw)) return false
    const u = parse(raw)
    if (!u || u.href !== raw || u.username || u.password || u.search) return false
    if (u.protocol === 'http:') return LOOPBACK.includes(u.hostname)
    if (u.protocol !== 'https:' || u.port) return false
    const pinned = Object.prototype.hasOwnProperty.call(VENDOR_PATHS, u.hostname) ? VENDOR_PATHS[u.hostname] : null
    if (pinned) return pinned.test(u.pathname)
    return GOOGLE_HOSTS.includes(u.hostname) && GOOGLE_PATH.test(u.pathname)
}

export const isLoopback = (raw: string) => {
    const u = parse(raw)
    return !!u && u.protocol === 'http:' && LOOPBACK.includes(u.hostname)
}

// Whether `requested` is the registered URI: the same string, or for loopback the same URI on any
// port (RFC 8252 section 7.3; the SDK's redirectUriMatches rule). localhost and 127.0.0.1 never match
// each other.
export function redirectMatches(requested: string, registered: string): boolean {
    if (requested === registered) return true
    if (!allowedRedirect(requested) || !isLoopback(requested) || !isLoopback(registered)) return false
    const a = new URL(requested)
    const b = new URL(registered)
    return a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search
}

// A client name is display text, never identity: one line, no bidi control, at most 60 characters,
// and not posing as this app.
export function clientName(v: unknown): string | null {
    if (v === undefined) return ''
    if (typeof v !== 'string') return null
    const name = v.normalize('NFKC').trim()
    if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) return null
    if (/job\s*matchbook/i.test(name)) return null
    return [...name].slice(0, MAX_NAME).join('')
}

// Clients with no grant 24 hours after registering, or after their metadata document was last read,
// are dropped, and at most 5000 rows stay: the oldest clients with no grant go first. A client with a
// grant is never dropped here.
export async function prune(now: number): Promise<void> {
    const granted = (await prisma.oauth_grants.findMany({ select: { client_id: true }, distinct: ['client_id'] })).map((g) => g.client_id)
    const before = new Date(now - UNGRANTED_TTL_MS).toISOString()
    await prisma.oauth_clients.deleteMany({ where: { client_id: { notIn: granted },
        OR: [{ registration: { not: 'cimd' }, created_at: { lt: before } }, { registration: 'cimd', fetched_at: { lt: before } }] } })
    const over = (await prisma.oauth_clients.count()) - (MAX_CLIENTS - 1)
    if (over > 0) {
        const oldest = await prisma.oauth_clients.findMany({ where: { client_id: { notIn: granted } }, orderBy: { created_at: 'asc' },
            take: over, select: { client_id: true } })
        await prisma.oauth_clients.deleteMany({ where: { client_id: { in: oldest.map((c) => c.client_id) } } })
    }
}

const invalid = (description: string) => oauthError(400, 'invalid_client_metadata', description)

export async function handleRegister(req: Request): Promise<Response> {
    if (req.method !== 'POST') return methodNotAllowed('POST')
    const body = await readJson(req)
    if (!body) return invalid('The body is a JSON object of client metadata, at most 16 KB')
    const meta = OAuthClientMetadataSchema.safeParse(body)
    if (!meta.success) return invalid('The client metadata does not follow RFC 7591')
    const m = meta.data
    if (m.redirect_uris.length === 0 || m.redirect_uris.length > MAX_URIS || !m.redirect_uris.every(allowedRedirect)) {
        return oauthError(400, 'invalid_redirect_uri', 'A redirect URI must be one of a supported AI client (claude.ai, ChatGPT, Gemini, '
            + 'Antigravity) or http on loopback, with no query or fragment')
    }
    const method = (m.token_endpoint_auth_method ?? 'none') as AuthMethod
    if (!AUTH_METHODS.includes(method)) return invalid('token_endpoint_auth_method is none, client_secret_post or client_secret_basic')
    const grantTypes = m.grant_types ?? ['authorization_code']
    if (!grantTypes.includes('authorization_code') || !grantTypes.every((g) => g === 'authorization_code' || g === 'refresh_token')) {
        return invalid('grant_types is authorization_code, with refresh_token or not')
    }
    const responseTypes = m.response_types ?? ['code']
    if (!responseTypes.every((r) => r === 'code')) return invalid('response_types is code')
    const name = clientName(m.client_name)
    if (name === null) return invalid('client_name is one line of plain text that does not name this app')
    // Only a registration that writes a row counts: a refused one costs a parse.
    if (spent('register')) return tooMany(retryAfter('register'))
    count('register')
    const now = Date.now()
    await prune(now)
    const client_id = randomBytes(16).toString('base64url')
    const secret = method === 'none' ? null : newToken()
    await prisma.oauth_clients.create({ data: { client_id, registration: 'dcr', client_name: name,
        redirect_uris: JSON.stringify(m.redirect_uris), secret_hash: secret && hashToken(secret), created_at: new Date(now).toISOString() } })
    return Response.json({
        client_id, client_id_issued_at: Math.floor(now / 1000),
        ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
        client_name: name || undefined, redirect_uris: m.redirect_uris, token_endpoint_auth_method: method,
        grant_types: grantTypes, response_types: ['code'],
    }, { status: 201, headers: NO_STORE })
}

export interface Client { client_id: string; client_name: string; redirect_uris: string[]; secret_hash: string | null }

export async function findClient(clientId: unknown): Promise<Client | null> {
    if (typeof clientId !== 'string' || !clientId || clientId.length > 200) return null
    const row = await prisma.oauth_clients.findUnique({ where: { client_id: clientId } })
    if (!row) return null
    let uris: unknown
    try {
        uris = JSON.parse(row.redirect_uris)
    } catch {
        return null
    }
    if (!Array.isArray(uris) || !uris.every((u) => typeof u === 'string')) return null
    return { client_id: row.client_id, client_name: row.client_name, redirect_uris: uris, secret_hash: row.secret_hash }
}

// Whether a sent secret is the client's: compared as SHA-256 hashes, in constant time.
export function secretMatches(client: Client, secret: string): boolean {
    if (!client.secret_hash) return false
    const a = Buffer.from(hashToken(secret), 'hex')
    const b = Buffer.from(client.secret_hash, 'hex')
    return a.length === b.length && timingSafeEqual(a, b)
}
