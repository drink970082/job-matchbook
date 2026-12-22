import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import type { LookupFunction } from 'node:net'
import { prisma } from '@/lib/db'
import { count, retryAfter, spent } from '@/lib/mcp/oauth/limits'
import { isPublicAddress } from '@/lib/mcp/oauth/public-address'
import { allowedRedirect, clientName, findClient, MAX_URIS, prune, type Client } from '@/lib/mcp/oauth/register'

// Client ID metadata documents (CIMD; #421, design sections 5.5, 5.6 and 6). A client whose client_id
// is an https URL is a CIMD client: the URL names a JSON document the vendor publishes, and the document
// is the registration. Only the vendors' published document URLs are fetched; any other URL is refused
// and never fetched. The fetch is https only, never follows a redirect, reads at most 5 KB within 5 s,
// sends no credential or cookie, and connects only to an address that is globally reachable: the name
// is resolved here, every address checked, and the connection pinned to the checked address, so a
// second resolution (DNS rebinding) never happens. A document is valid when its client_id is its URL,
// it is a public client, and every redirect URI passes the DCR allowlist (register.ts). It is kept in
// oauth_clients for 24 hours, or less when Cache-Control says so but never under a minute; a failed
// fetch changes no row. When a refetch cannot happen or fails, a document read within the last day is
// used (stale-if-error), so a flood of sign-ins never shuts out a vendor's client.

// The document URLs of the clients in the design's matrix (section 3), each as its vendor publishes it.
const CIMD_URLS = new Set([
    'https://claude.ai/oauth/mcp-oauth-client-metadata', // claude.ai web, Desktop and mobile
    'https://claude.ai/oauth/claude-code-client-metadata', // Claude Code
    'https://chatgpt.com/oauth/client.json', // ChatGPT, against a server that sends iss (RFC 9207)
    'https://chatgpt.com/oauth/codex/client.json', // Codex
    'https://antigravity.google/oauth/client-metadata.json', // Antigravity App, CLI and IDE
])
// ChatGPT's per-connection form, for a server without iss; one segment, as its redirect (register.ts).
const CHATGPT_PER_CONNECTION = /^https:\/\/chatgpt\.com\/oauth\/[A-Za-z0-9_-]{1,100}\/client\.json$/

export const MAX_BYTES = 5 * 1024
export const TIMEOUT_MS = 5000
export const CACHE_MS = 24 * 3600_000
// The shortest a document is kept, whatever Cache-Control says: max-age=0 or no-store cannot make
// every sign-in a fetch.
export const MIN_CACHE_MS = 60_000
// How long a refused per-connection URL is answered from memory, and how many are remembered.
export const REFUSED_MS = 5 * 60_000
export const MAX_REFUSED = 1000
// Generic on purpose: it names neither this install nor its operator.
export const USER_AGENT = 'oauth-client-metadata-fetch/1'

// Whether a client_id is a URL, so a CIMD client: what the allowlist decides on. A DCR client_id is
// random base64url and never holds a colon.
export const isCimdId = (raw: unknown): raw is string => typeof raw === 'string' && /^https:/i.test(raw)

export const allowedCimdUrl = (raw: string) => CIMD_URLS.has(raw) || CHATGPT_PER_CONNECTION.test(raw)

// One response, its body unread.
export interface Fetched {
    status: number
    contentLength: string | null
    cacheControl: string | null
    body: AsyncIterable<Uint8Array>
}

// What the fetch needs from outside, injected so tests make no network call.
export interface CimdDeps {
    // Every address of a host name.
    resolve(host: string): Promise<string[]>
    // A GET of `url` that connects to `address` and nowhere else; aborted with `signal`.
    get(url: URL, address: string, signal: AbortSignal): Promise<Fetched>
}

// A lookup that answers `address` whatever it is asked: the connection goes where the guard looked.
export function pinnedLookup(address: string): LookupFunction {
    const family = address.includes(':') ? 6 : 4
    return ((_host: string, options: { all?: boolean }, cb: (...a: unknown[]) => void) => {
        if (options?.all) cb(null, [{ address, family }])
        else cb(null, address, family)
    }) as unknown as LookupFunction
}

export const realCimdDeps: CimdDeps = {
    resolve: async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address),
    // A fresh socket (no agent, so no pooled connection to another address), the name kept for SNI and
    // the certificate check, and two headers only: nothing that carries a credential or a cookie.
    get: (url, address, signal) => new Promise((resolve, reject) => {
        const req = request({ protocol: 'https:', hostname: url.hostname, port: url.port || 443, path: url.pathname + url.search,
            method: 'GET', agent: false, lookup: pinnedLookup(address), signal,
            headers: { Accept: 'application/json', 'User-Agent': USER_AGENT } }, (res) => {
            const header = (name: string) => {
                const v = res.headers[name]
                return typeof v === 'string' ? v : null
            }
            resolve({ status: res.statusCode ?? 0, contentLength: header('content-length'), cacheControl: header('cache-control'), body: res })
        })
        req.on('error', reject)
        req.end()
    }),
}

// Why a document was not taken. `unreadable`: nothing usable came back; `invalid`: a document came back
// and fails a rule. The text is fixed and names no value from the response.
export type Refusal = { error: 'unreadable' | 'invalid'; reason: string }
export interface Document { client_name: string; redirect_uris: string[]; lifetimeMs: number }

const unreadable = (reason: string): Refusal => ({ error: 'unreadable', reason })
const invalid = (reason: string): Refusal => ({ error: 'invalid', reason })

async function readBody(body: AsyncIterable<Uint8Array>): Promise<string | null> {
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of body) {
        size += chunk.byteLength
        if (size > MAX_BYTES) return null
        chunks.push(chunk)
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
}

// How long a document is used without a new fetch: 24 hours, or a shorter max-age, but at least a
// minute. no-store and no-cache get that minute: a sign-in after it fetches again.
export function lifetimeOf(cacheControl: string | null): number {
    let ms = CACHE_MS
    for (const part of (cacheControl ?? '').toLowerCase().split(',')) {
        const d = part.trim()
        if (d === 'no-store' || d === 'no-cache') return MIN_CACHE_MS
        const m = /^max-age\s*=\s*"?(\d{1,10})"?$/.exec(d)
        if (m) ms = Math.min(ms, Number(m[1]) * 1000)
    }
    return Math.max(ms, MIN_CACHE_MS)
}

// The document's rules (draft-ietf-oauth-client-id-metadata-document, MCP 2025-11-25): its client_id is
// its URL exactly, it holds no secret, it can be a public client (ChatGPT's states private_key_jwt as
// its preference and lists none beside it; this server offers none), it asks for the code grant, and
// every redirect URI is one DCR would take. Extra grant types are ignored (claude.ai lists jwt-bearer):
// only the code grant and refresh are ever issued.
export function validateDocument(url: string, raw: string): Omit<Document, 'lifetimeMs'> | Refusal {
    let doc: unknown
    try {
        doc = JSON.parse(raw)
    } catch {
        return invalid('it is not JSON')
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return invalid('it is not a JSON object')
    const d = doc as Record<string, unknown>
    if (d.client_id !== url) return invalid('its client_id is not its own address')
    if ('client_secret' in d || 'client_secret_expires_at' in d) return invalid('it holds a client secret')
    const methods = d.token_endpoint_auth_methods_supported
    if (d.token_endpoint_auth_method !== 'none' && !(Array.isArray(methods) && methods.includes('none'))) {
        return invalid('it is not a public client (token_endpoint_auth_method none)')
    }
    if (d.grant_types !== undefined && !(Array.isArray(d.grant_types) && d.grant_types.includes('authorization_code'))) {
        return invalid('its grant_types do not hold authorization_code')
    }
    if (d.response_types !== undefined && !(Array.isArray(d.response_types) && d.response_types.includes('code'))) {
        return invalid('its response_types do not hold code')
    }
    const uris = d.redirect_uris
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_URIS || !uris.every(allowedRedirect)) {
        return invalid('a redirect URI is missing or is not one of a supported AI client')
    }
    const name = clientName(d.client_name)
    if (name === null) return invalid('its client_name is not one line of plain text, or names this app')
    return { client_name: name, redirect_uris: uris }
}

// Resolves, checks the addresses, fetches from the checked ones in order (the first that connects;
// an IPv6 address first on an IPv4-only host fails and the next is tried) and validates, all within
// `timeoutMs`.
export async function fetchDocument(url: string, deps: CimdDeps, timeoutMs = TIMEOUT_MS): Promise<Document | Refusal> {
    const u = new URL(url)
    if (u.protocol !== 'https:' || u.href !== url) return unreadable('its address is not a canonical https URL')
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<Refusal>((resolve) => {
        timer = setTimeout(() => resolve(unreadable('it did not arrive within 5 s')), timeoutMs)
    })
    const work = async (): Promise<Document | Refusal> => {
        let addresses: string[]
        try {
            addresses = await deps.resolve(u.hostname)
        } catch {
            return unreadable('its host name did not resolve')
        }
        // Every address must be public, not only the one used: an answer that mixes in a private one is
        // a rebinding attempt or a misconfiguration, and either way not a vendor's.
        if (addresses.length === 0 || !addresses.every(isPublicAddress)) return unreadable('its host resolves to an address that is not public')
        let res: Fetched | null = null
        for (const address of addresses) {
            try {
                res = await deps.get(u, address, abort.signal)
                break
            } catch {
                if (abort.signal.aborted) break
            }
        }
        if (!res) return unreadable('the request failed')
        if (res.status !== 200) return unreadable(res.status >= 300 && res.status < 400 ? 'it answered with a redirect' : 'it did not answer 200')
        if (Number(res.contentLength) > MAX_BYTES) return unreadable('it is larger than 5 KB')
        let text: string | null
        try {
            text = await readBody(res.body)
        } catch {
            return unreadable('its body could not be read')
        }
        if (text === null) return unreadable('it is larger than 5 KB')
        const doc = validateDocument(url, text)
        return 'error' in doc ? doc : { ...doc, lifetimeMs: lifetimeOf(res.cacheControl) }
    }
    try {
        return await Promise.race([work(), timeout])
    } finally {
        clearTimeout(timer)
        abort.abort() // closes the connection: after the answer, a refusal or the timeout
    }
}

export type Resolved = { client: Client } | { status: number; text: string }

// One fetch per URL at a time: a second sign-in that arrives mid-fetch waits for the same answer.
const inFlight = new Map<string, Promise<Document | Refusal>>()
// Per-connection URLs whose fetch was refused, until when: anyone can name a new one, so a refused one
// is not fetched again for 5 minutes. At most 1000, the oldest forgotten first.
const refused = new Map<string, number>()

// Tests only.
export function resetCimd(): void {
    refused.clear()
}

function remember(url: string, now: number): void {
    refused.delete(url)
    refused.set(url, now + REFUSED_MS)
    for (const [k, until] of refused) {
        if (refused.size <= MAX_REFUSED && until > now) break
        refused.delete(k)
    }
}

const refusal = (doc: Refusal): Resolved => (doc.error === 'invalid'
    ? { status: 400, text: `This client's metadata document is not valid here: ${doc.reason}.` }
    : { status: 502, text: `This client's metadata document could not be read (${doc.reason}). Try again in a minute.` })

// The client of a CIMD client_id for /authorize: the stored document while it is fresh, else a new
// fetch. A refused fetch leaves the stored row as it was: its grants keep working, and the next
// sign-in tries again. When no fetch may run (the minute's budget is spent) or the fetch cannot read
// the document, a stored one read within the last day is used (stale-if-error); a document the vendor
// now serves and that fails a rule is not overridden by an older one. The five fixed URLs and the
// per-connection form have budgets of their own, so a flood of made-up connection ids leaves the
// fixed clients alone.
export async function cimdClient(url: string, deps: CimdDeps, now = Date.now()): Promise<Resolved> {
    const fixed = CIMD_URLS.has(url)
    if (!fixed && !CHATGPT_PER_CONNECTION.test(url)) {
        return { status: 400, text: 'This client names a metadata address that Job Matchbook does not accept.' }
    }
    const row = await prisma.oauth_clients.findUnique({ where: { client_id: url }, select: { registration: true, expires_at: true, fetched_at: true } })
    const stored = row?.registration === 'cimd'
    if (stored && Date.parse(row.expires_at ?? '') > now) {
        const client = await findClient(url)
        if (client) return { client }
    }
    // stale-if-error: a document read within the last day.
    const stale = async (): Promise<Client | null> => (stored && now - Date.parse(row.fetched_at ?? '') < CACHE_MS ? findClient(url) : null)
    if (!fixed && (refused.get(url) ?? 0) > now) {
        return { status: 502, text: "This client's metadata document could not be read a few minutes ago. Try again later." }
    }
    let pending = inFlight.get(url)
    if (!pending) {
        // Every fetch counts, failed or not: the limit is what this server may cost a vendor.
        const counter = fixed ? 'cimd_fetch' : 'cimd_fetch_connection'
        if (spent(counter, now)) {
            const client = await stale()
            if (client) return { client }
            return { status: 429, text: `Too many client metadata documents were fetched in the last minute. Try again in ${retryAfter(counter, now)} s.` }
        }
        count(counter, now)
        pending = fetchDocument(url, deps).finally(() => inFlight.delete(url))
        inFlight.set(url, pending)
    }
    const doc = await pending
    if ('error' in doc) {
        console.warn(`MCP: the client metadata document ${url} was refused: ${doc.reason}`)
        if (doc.error === 'unreadable') {
            const client = await stale()
            if (client) return { client }
        }
        if (!fixed) remember(url, now)
        return refusal(doc)
    }
    const at = new Date(now).toISOString()
    const data = { registration: 'cimd', client_name: doc.client_name, redirect_uris: JSON.stringify(doc.redirect_uris), secret_hash: null,
        fetched_at: at, expires_at: new Date(now + doc.lifetimeMs).toISOString() }
    // The same pruning and 5000-row cap as a registration.
    await prune(now)
    await prisma.oauth_clients.upsert({ where: { client_id: url }, create: { client_id: url, created_at: at, ...data }, update: data })
    return { client: { client_id: url, client_name: doc.client_name, redirect_uris: doc.redirect_uris, secret_hash: null } }
}
