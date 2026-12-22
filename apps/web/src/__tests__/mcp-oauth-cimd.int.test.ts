/**
 * Client ID metadata documents on the MCP listener (#421 stage 3), with no network: the resolver and
 * the fetch are injected. The public-address guard against every notation and range an SSRF uses, the
 * fetch's limits, the document's rules, the cache, the fetch limit, and the MCP SDK's own OAuth client
 * signing in by CIMD end to end in both URL forms.
 */
import { createServer, type Socket } from 'node:net'
import { createHash } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { handleMcpRequest } from '@/lib/mcp/server'
import { PUBLIC_URL_KEY } from '@/lib/mcp/oauth/public-url'
import { isPublicAddress } from '@/lib/mcp/oauth/public-address'
import { allowedCimdUrl, CACHE_MS, cimdClient, fetchDocument, lifetimeOf, MAX_BYTES, MAX_REFUSED, MIN_CACHE_MS, pinnedLookup, realCimdDeps,
    REFUSED_MS, resetCimd, TIMEOUT_MS, USER_AGENT, validateDocument, type CimdDeps, type Fetched } from '@/lib/mcp/oauth/cimd'
import { LIMITS, resetLimits } from '@/lib/mcp/oauth/limits'
import { resetPending } from '@/lib/mcp/oauth/authorize'
import { createConnectCode } from '@/lib/public-url-actions'
import { getConnectedClients } from '@/lib/client-key-actions'
import { prisma, resetDb } from '@/test-utils/db'

let sent: Record<string, string>
jest.mock('next/headers', () => ({ headers: () => new Headers(sent) }))

const OWN = 'https://box.example.ts.net'
const PREFIXED = 'https://box.example.ts.net/ats'
const CLAUDE_ID = 'https://claude.ai/oauth/mcp-oauth-client-metadata'
const CODE_ID = 'https://claude.ai/oauth/claude-code-client-metadata'
const CHATGPT_ID = 'https://chatgpt.com/oauth/client.json'
const CLAUDE_CB = 'https://claude.ai/api/mcp/auth_callback'
const CHATGPT_CB = 'https://chatgpt.com/connector_platform_oauth_redirect'
const PUBLIC_IP = '160.79.104.10'

// The documents as their vendors serve them (checked 2026-12-22), less fields no rule reads.
const DOCS: Record<string, Record<string, unknown>> = {
    [CLAUDE_ID]: { client_id: CLAUDE_ID, client_name: 'Claude', client_uri: 'https://claude.ai', redirect_uris: [CLAUDE_CB],
        grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'], response_types: ['code'],
        token_endpoint_auth_method: 'none' },
    [CODE_ID]: { client_id: CODE_ID, client_name: 'Claude Code', redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
        grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], application_type: 'native', token_endpoint_auth_method: 'none' },
    [CHATGPT_ID]: { client_id: CHATGPT_ID, client_name: 'ChatGPT', redirect_uris: [CHATGPT_CB], token_endpoint_auth_method: 'private_key_jwt',
        token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], grant_types: ['authorization_code', 'refresh_token',
            'urn:ietf:params:oauth:grant-type:jwt-bearer'], response_types: ['code'], jwks_uri: 'https://chatgpt.com/oauth/jwks.json' },
}

const bytes = (s: string) => new TextEncoder().encode(s)
async function* once(text: string) { yield bytes(text) }
const never = <T>() => new Promise<T>(() => {})

interface Serve { status?: number; body?: unknown; cacheControl?: string | null; contentLength?: string | null; chunks?: AsyncIterable<Uint8Array> }

// An injected resolver and fetch, recording each call; `serve` answers by URL, `addresses` by call.
function fake(serve: (url: string, address: string) => Serve | Promise<Serve> = (u) => ({ body: DOCS[u] }), addresses: (n: number) => string[] = () => [PUBLIC_IP]) {
    const calls = { resolve: [] as string[], get: [] as string[], signals: [] as AbortSignal[] }
    const deps: CimdDeps = {
        resolve: async (host) => {
            calls.resolve.push(host)
            return addresses(calls.resolve.length)
        },
        get: async (url, address, signal): Promise<Fetched> => {
            calls.get.push(`${url.href} @ ${address}`)
            calls.signals.push(signal)
            const s = await serve(url.href, address)
            const text = typeof s.body === 'string' ? s.body : JSON.stringify(s.body ?? null)
            return { status: s.status ?? 200, contentLength: s.contentLength ?? null, cacheControl: s.cacheControl ?? null, body: s.chunks ?? once(text) }
        },
    }
    return { deps, calls }
}

let cimd = fake()
let warned: string[] = []

beforeEach(async () => {
    warned = []
    jest.spyOn(console, 'warn').mockImplementation((m) => { warned.push(String(m)) })
    await resetDb()
    resetLimits()
    resetPending()
    resetCimd()
    cimd = fake()
    sent = { host: '127.0.0.1:3000' }
})
afterEach(() => jest.restoreAllMocks())
afterAll(() => prisma.$disconnect())

const store = (url: string) => prisma.app_settings.create({ data: { key: PUBLIC_URL_KEY, value: url, updated_at: null } })
const asked: string[] = []
const fetchFn = async (u: string | URL, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${new URL(String(u)).pathname}`)
    return handleMcpRequest(new Request(u, init), cimd.deps)
}
const form = (fields: Record<string, string>) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString() })
const VERIFIER = 'v'.repeat(43)
const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

class Provider implements OAuthClientProvider {
    info?: OAuthClientInformationMixed
    saved?: OAuthTokens
    verifier = ''
    authUrl?: URL
    constructor(readonly redirect: string, readonly clientMetadataUrl: string) {}
    get redirectUrl() { return this.redirect }
    get clientMetadata(): OAuthClientMetadata {
        return { redirect_uris: [this.redirect], client_name: 'Claude', token_endpoint_auth_method: 'none',
            grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }
    }
    state() { return 'state-123' }
    clientInformation() { return this.info }
    saveClientInformation(i: OAuthClientInformationMixed) { this.info = i }
    tokens() { return this.saved }
    saveTokens(t: OAuthTokens) { this.saved = t }
    redirectToAuthorization(u: URL) { this.authUrl = u }
    saveCodeVerifier(v: string) { this.verifier = v }
    codeVerifier() { return this.verifier }
}

async function makeCode(): Promise<string> {
    const prior = sent
    sent = { host: 'localhost:3000' }
    try {
        const r = await createConnectCode()
        if (!r.success) throw new Error(r.error)
        return r.code
    } finally {
        sent = prior
    }
}

// GET /authorize for a client_id and redirect: the answer, its HTML and the pending-request id.
async function authorize(issuer: string, clientId: string, redirect = CLAUDE_CB) {
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challengeOf(VERIFIER),
        code_challenge_method: 'S256', state: 's1', scope: 'read_write' })
    const res = await fetchFn(`${issuer}/authorize?${q}`)
    const html = await res.text()
    return { res, html, id: /name="request" value="([^"]+)"/.exec(html)?.[1] ?? null }
}

async function approve(issuer: string, id: string) {
    const res = await fetchFn(`${issuer}/authorize`, form({ request: id, code: await makeCode(), scope: 'read_write', decision: 'approve' }))
    const href = /<meta http-equiv="refresh" content="0;url=([^"]*)">/.exec(await res.text())![1]
    return new URL(href.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))).searchParams
}

const tokenRequest = (issuer: string, fields: Record<string, string>) => fetchFn(`${issuer}/token`, form(fields))

describe('the public-address guard', () => {
    test('refuses every address that is not globally reachable, in any notation', () => {
        const refused = [
        // private, loopback, link-local (cloud metadata), CGNAT and Tailscale, unspecified, broadcast, multicast, reserved
        '127.0.0.1', '127.255.255.254', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1',
        '100.100.100.100', '100.127.255.255', '0.0.0.0', '0.1.2.3', '255.255.255.255', '224.0.0.1', '239.255.255.250', '240.0.0.1',
        '198.18.0.1', '198.19.255.255', '192.0.0.8', '192.0.2.1', '198.51.100.1', '203.0.113.1', '192.88.99.1',
        // numeric notations of 127.0.0.1 and other non-canonical text: never an address here
        '2130706433', '0x7f000001', '017700000001', '0177.0.0.1', '0x7f.0.0.1', '0x7F.0x00.0x00.0x01', '127.1', '127.0.1', '127.000.000.001',
        '08.8.8.8', '1.2.3.256', '8.8.8.8.', ' 8.8.8.8', '8.8.8.8 ', '8.8.8', '8.8.8.8/32', '',
        // IPv6: unspecified, loopback, IPv4-mapped, IPv4-compatible, IPv4-translated, NAT64, discard, unique-local (Tailscale's
        // included), link-local, zone ids, site-local, multicast, Teredo, documentation, 6to4, brackets, malformed
        '::', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::FFFF:127.0.0.1', '::ffff:8.8.8.8', '0:0:0:0:0:ffff:a00:1',
        '::127.0.0.1', '::7f00:1', '::ffff:0:127.0.0.1', '64:ff9b::7f00:1', '64:ff9b::8.8.8.8', '64:ff9b:1::1', '100::1', 'fc00::1',
        'fd7a:115c:a1e0::1', 'fe80::1', 'fe80::1%eth0', 'fe80::1%25eth0', '2606:4700::1%eth0', 'fec0::1', 'ff02::1', 'ff0e::1',
        '2001::1', '2001:0:4136:e378::1', '2001:db8::1', '2002:7f00:1::1', '3fff::1', '[::1]', '[2606:4700::1]', ':::1', '1::2::3',
        '2606:4700:0:0:0:0:0:0:1', '2606:4700::6810::1', '12345::1', 'g::1', '2606:4700::1.2.3', '::1.2.3.4.5', '2001:4860:8.8.8.8::1',
        '1.2.3.4::', '8.8.8.8\n', '\n8.8.8.8', '2606:4700::1\n', '８.８.８.８',
        ]
        expect(refused.filter((a) => isPublicAddress(a))).toEqual([])
        expect(refused).toHaveLength(85)
    })

    test.each(['8.8.8.8', '1.1.1.1', '160.79.104.10', '100.63.255.255', '100.128.0.0', '172.15.255.255', '172.32.0.0', '192.167.255.255',
        '223.255.255.255', '2606:4700::6810:84e5', '2a00:1450:4001:80b::200e', '2001:4860:4860::8888', '2600:1f18::1', '2606:4700:0:0:0:0:0:1'])(
        'accepts the public %j', (address) => {
            expect(isPublicAddress(address)).toBe(true)
        })

    test('a value that is not a string is refused', () => {
        expect([isPublicAddress(undefined), isPublicAddress(2130706433), isPublicAddress(null)]).toEqual([false, false, false])
    })
})

describe('the URL allowlist', () => {
    test('the vendors published document URLs are accepted, ChatGPT per connection included', () => {
        for (const u of [CLAUDE_ID, CODE_ID, CHATGPT_ID, 'https://chatgpt.com/oauth/codex/client.json',
            'https://antigravity.google/oauth/client-metadata.json', 'https://chatgpt.com/oauth/conn_ABC-12/client.json']) expect([u, allowedCimdUrl(u)]).toEqual([u, true])
    })

    test('any other URL client_id is the error page and is never fetched', async () => {
        await store(OWN)
        for (const url of ['https://evil.example/client.json', 'https://claude.ai/oauth/other', `${CLAUDE_ID}/`, `${CLAUDE_ID}?x=1`, `${CLAUDE_ID}#x`,
        'https://CLAUDE.ai/oauth/mcp-oauth-client-metadata', 'https://claude.ai:443/oauth/mcp-oauth-client-metadata',
        'https://u@claude.ai/oauth/mcp-oauth-client-metadata', 'https://claude.ai.evil.example/oauth/mcp-oauth-client-metadata',
        'https://chatgpt.com/oauth/a/b/client.json', 'https://chatgpt.com/oauth/../oauth/client.json', 'https://chatgpt.com/oauth/%2e%2e/client.json',
        'https://2130706433/client.json', 'https://0x7f.1/client.json', 'https://127.0.0.1/client.json', 'https://[::1]/client.json',
            'https://box.example.ts.net/oauth/client.json']) {
            const page = await authorize(OWN, url)
            expect([url, page.res.status, page.res.headers.get('location'), page.id]).toEqual([url, 400, null, null])
            expect(page.html).toContain('names a metadata address that Job Matchbook does not accept')
        }
        expect([cimd.calls.resolve, cimd.calls.get]).toEqual([[], []])
    })

    test('an http client_id is no CIMD client and is never fetched', async () => {
        await store(OWN)
        const page = await authorize(OWN, 'http://claude.ai/oauth/mcp-oauth-client-metadata')
        expect([page.res.status, page.html.includes('not registered here'), cimd.calls.get]).toEqual([400, true, []])
    })
})

describe('the fetch', () => {
    const fetched = (serve: Serve, addresses: string[] = [PUBLIC_IP], timeout?: number) => {
        const f = fake(() => serve, () => addresses)
        return { f, result: fetchDocument(CLAUDE_ID, f.deps, timeout) }
    }

    test('connects to the checked address, gets the document, aborts the connection after it', async () => {
        const { f, result } = fetched({ body: DOCS[CLAUDE_ID] })
        expect(await result).toEqual({ client_name: 'Claude', redirect_uris: [CLAUDE_CB], lifetimeMs: CACHE_MS })
        expect([f.calls.resolve, f.calls.get]).toEqual([['claude.ai'], [`${CLAUDE_ID} @ ${PUBLIC_IP}`]])
        expect(f.calls.signals[0].aborted).toBe(true)
    })

    test.each([['loopback', ['127.0.0.1']], ['CGNAT (Tailscale)', ['100.101.102.103']], ['link-local metadata', ['169.254.169.254']],
        ['IPv4-mapped', ['::ffff:127.0.0.1']], ['NAT64', ['64:ff9b::a9fe:a9fe']], ['unique-local', ['fd7a:115c:a1e0::1']], ['a zone id', ['fe80::1%eth0']],
        ['a decimal address', ['2130706433']], ['a public then a private address', [PUBLIC_IP, '10.0.0.1']],
        ['a private then a public address', ['192.168.0.1', PUBLIC_IP]], ['no address', []]])('refuses a host resolving to %s without connecting', async (_, addresses) => {
        const { f, result } = fetched({ body: DOCS[CLAUDE_ID] }, addresses)
        expect(await result).toEqual({ error: 'unreadable', reason: 'its host resolves to an address that is not public' })
        expect(f.calls.get).toEqual([])
    })

    test('rebinding: the name is resolved once, and the connection goes to the address checked, not a later answer', async () => {
        const f = fake(undefined, (n) => (n === 1 ? [PUBLIC_IP] : ['127.0.0.1']))
        expect(await fetchDocument(CLAUDE_ID, f.deps)).toMatchObject({ client_name: 'Claude' })
        expect([f.calls.resolve.length, f.calls.get]).toEqual([1, [`${CLAUDE_ID} @ ${PUBLIC_IP}`]])
        // The next fetch resolves again; now private, it never connects.
        expect(await fetchDocument(CLAUDE_ID, f.deps)).toMatchObject({ error: 'unreadable' })
        expect(f.calls.get).toHaveLength(1)
    })

    test('the checked addresses are tried in order: an IPv6 address that cannot connect falls through to the next, within one deadline', async () => {
        const V6 = '2606:4700::6810:84e5'
        const f = fake((u, address) => {
            if (address === V6) throw new Error('ENETUNREACH')
            return { body: DOCS[u] }
        }, () => [V6, PUBLIC_IP])
        expect(await fetchDocument(CLAUDE_ID, f.deps)).toMatchObject({ client_name: 'Claude' })
        expect(f.calls.get).toEqual([`${CLAUDE_ID} @ ${V6}`, `${CLAUDE_ID} @ ${PUBLIC_IP}`])
        const none = fake(() => { throw new Error('ECONNREFUSED') }, () => [V6, PUBLIC_IP])
        expect(await fetchDocument(CLAUDE_ID, none.deps)).toEqual({ error: 'unreadable', reason: 'the request failed' })
        expect(none.calls.get).toHaveLength(2)
        // A first address that hangs spends the one deadline; nothing is tried after it.
        const hang = fake((_u, address) => (address === V6 ? never<Serve>() : { body: DOCS[CLAUDE_ID] }), () => [V6, PUBLIC_IP])
        expect(await fetchDocument(CLAUDE_ID, hang.deps, 30)).toMatchObject({ reason: 'it did not arrive within 5 s' })
        // Every address is checked before any is tried.
        const mixed = fake(undefined, () => [V6, '10.0.0.1'])
        expect(await fetchDocument(CLAUDE_ID, mixed.deps)).toMatchObject({ reason: 'its host resolves to an address that is not public' })
        expect(mixed.calls.get).toEqual([])
    })

    test('a resolver failure, a failed request and a status other than 200 are refusals; a redirect is never followed', async () => {
        const down: CimdDeps = { resolve: async () => { throw new Error('ENOTFOUND') }, get: async () => never() }
        expect(await fetchDocument(CLAUDE_ID, down)).toEqual({ error: 'unreadable', reason: 'its host name did not resolve' })
        const refused = fake(async () => { throw new Error('ECONNREFUSED') })
        expect(await fetchDocument(CLAUDE_ID, refused.deps)).toEqual({ error: 'unreadable', reason: 'the request failed' })
        for (const status of [301, 302, 303, 307, 308]) {
            const f = fake(() => ({ status, body: DOCS[CLAUDE_ID] }))
            expect(await fetchDocument(CLAUDE_ID, f.deps)).toEqual({ error: 'unreadable', reason: 'it answered with a redirect' })
            expect(f.calls.get).toHaveLength(1)
        }
        for (const status of [201, 204, 404, 500]) {
            expect(await fetchDocument(CLAUDE_ID, fake(() => ({ status, body: DOCS[CLAUDE_ID] })).deps)).toEqual({ error: 'unreadable', reason: 'it did not answer 200' })
        }
    })

    test('a body over 5 KB is refused: by its Content-Length unread, or as it streams in', async () => {
        const unread = async function* () { throw new Error('read') }
        expect(await fetched({ contentLength: String(MAX_BYTES + 1), chunks: unread() }).result).toEqual({ error: 'unreadable', reason: 'it is larger than 5 KB' })
        let pulled = 0
        const endless = async function* () { for (;;) { pulled += 1; yield new Uint8Array(1024) } }
        const { f, result } = fetched({ chunks: endless() })
        expect(await result).toEqual({ error: 'unreadable', reason: 'it is larger than 5 KB' })
        expect([pulled, f.calls.signals[0].aborted]).toEqual([6, true])
        // Exactly 5 KB is read.
        const doc = JSON.stringify(DOCS[CLAUDE_ID])
        expect(await fetched({ body: doc + ' '.repeat(MAX_BYTES - doc.length) }).result).toMatchObject({ client_name: 'Claude' })
        expect(await fetched({ chunks: (async function* () { yield new Uint8Array([0xff, 0xfe]) })() }).result).toEqual({ error: 'unreadable', reason: 'its body could not be read' })
    })

    test('a slow answer or a slow body is cut at the timeout and its connection aborted', async () => {
        expect(TIMEOUT_MS).toBe(5000)
        const slow = fake(() => never<Serve>())
        expect(await fetchDocument(CLAUDE_ID, slow.deps, 30)).toEqual({ error: 'unreadable', reason: 'it did not arrive within 5 s' })
        expect(slow.calls.signals[0].aborted).toBe(true)
        const trickle = async function* () { yield bytes('{"client_id":'); await never() }
        const { f, result } = fetched({ chunks: trickle() }, [PUBLIC_IP], 30)
        expect(await result).toEqual({ error: 'unreadable', reason: 'it did not arrive within 5 s' })
        expect(f.calls.signals[0].aborted).toBe(true)
        const hung: CimdDeps = { resolve: () => never(), get: () => never() }
        expect(await fetchDocument(CLAUDE_ID, hung, 30)).toMatchObject({ reason: 'it did not arrive within 5 s' })
    })

    test('the real fetch connects to the pinned address, over TLS, naming the host, with no DNS lookup of its own', async () => {
        let first: Buffer | null = null
        const sockets: Socket[] = []
        const server = createServer((s) => {
            sockets.push(s)
            s.once('data', (d) => {
                first = d
                s.destroy()
            })
        })
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
        const port = (server.address() as { port: number }).port
        try {
            // box.example.ts.net does not resolve; the pinned lookup sends the connection to 127.0.0.1.
            const url = new URL(`https://box.example.ts.net:${port}/client.json`)
            await expect(realCimdDeps.get(url, '127.0.0.1', new AbortController().signal)).rejects.toThrow()
            expect(first![0]).toBe(0x16) // a TLS handshake record: https only
            expect(first!.includes(Buffer.from('box.example.ts.net'))).toBe(true) // SNI names the host, for the certificate check
            expect(first!.includes(Buffer.from(USER_AGENT))).toBe(false) // nothing in clear text
        } finally {
            sockets.forEach((s) => s.destroy())
            await new Promise((r) => server.close(r))
        }
    })

    test('the pinned lookup answers the checked address whatever host it is asked, in both callback forms', () => {
        const got: unknown[] = []
        const lookup = pinnedLookup('2606:4700::1') as unknown as (h: string, o: object, cb: (...a: unknown[]) => void) => void
        lookup('evil.example', {}, (...a) => got.push(a))
        lookup('evil.example', { all: true }, (...a) => got.push(a))
        expect(got).toEqual([[null, '2606:4700::1', 6], [null, [{ address: '2606:4700::1', family: 6 }]]])
        const v4: unknown[] = []
        ;(pinnedLookup(PUBLIC_IP) as unknown as (h: string, o: object, cb: (...a: unknown[]) => void) => void)('x', {}, (...a) => v4.push(a))
        expect(v4).toEqual([[null, PUBLIC_IP, 4]])
    })
})

describe('the document', () => {
    const doc = (over: Record<string, unknown>) => JSON.stringify({ ...DOCS[CLAUDE_ID], ...over })
    const reason = (text: string, url = CLAUDE_ID) => {
        const r = validateDocument(url, text)
        return 'error' in r ? r.reason : 'valid'
    }

    test('each vendor document as served is valid; ChatGPT lists none beside its private_key_jwt preference', () => {
        for (const id of [CLAUDE_ID, CODE_ID, CHATGPT_ID]) expect([id, reason(JSON.stringify(DOCS[id]), id)]).toEqual([id, 'valid'])
    })

    test('client_id must be the URL exactly', () => {
        for (const id of [`${CLAUDE_ID}/`, 'https://claude.ai/oauth/claude-code-client-metadata', CLAUDE_ID.toUpperCase(), undefined, null, [CLAUDE_ID]]) {
            expect(reason(doc({ client_id: id }))).toBe('its client_id is not its own address')
        }
    })

    test('a public client only, with no secret', () => {
        expect(reason(doc({ token_endpoint_auth_method: 'private_key_jwt' }))).toBe('it is not a public client (token_endpoint_auth_method none)')
        expect(reason(doc({ token_endpoint_auth_method: undefined }))).toBe('it is not a public client (token_endpoint_auth_method none)')
        expect(reason(doc({ token_endpoint_auth_method: 'client_secret_basic', token_endpoint_auth_methods_supported: 'none' }))).toContain('not a public client')
        expect(reason(doc({ client_secret: 'x' }))).toBe('it holds a client secret')
        expect(reason(doc({ client_secret_expires_at: 0 }))).toBe('it holds a client secret')
    })

    test('redirect URIs: present, at most 10, each on the DCR allowlist', () => {
        const bad = 'a redirect URI is missing or is not one of a supported AI client'
        for (const uris of [undefined, [], CLAUDE_CB, [CLAUDE_CB, 'https://evil.example/cb'], ['https://claude.ai/api/mcp/other'], [`${CLAUDE_CB}#x`],
            [`${CLAUDE_CB}?x=1`], ['javascript:alert(1)'], [1], Array(11).fill(CLAUDE_CB)]) expect(reason(doc({ redirect_uris: uris }))).toBe(bad)
        expect(reason(doc({ redirect_uris: [CLAUDE_CB, 'http://127.0.0.1/callback'] }))).toBe('valid')
    })

    test('grant and response types, the name, and the shape', () => {
        expect(reason(doc({ grant_types: ['refresh_token'] }))).toBe('its grant_types do not hold authorization_code')
        expect(reason(doc({ grant_types: 'authorization_code' }))).toBe('its grant_types do not hold authorization_code')
        expect(reason(doc({ response_types: ['token'] }))).toBe('its response_types do not hold code')
        expect(reason(doc({ grant_types: undefined, response_types: undefined }))).toBe('valid')
        for (const name of ['Claude\u202e', 'Job Matchbook', 'jobmatchbook helper', 'a\nb', 5]) {
            expect(reason(doc({ client_name: name }))).toBe('its client_name is not one line of plain text, or names this app')
        }
        expect(validateDocument(CLAUDE_ID, doc({ client_name: `  ${'x'.repeat(80)} ` }))).toMatchObject({ client_name: 'x'.repeat(60) })
        expect(validateDocument(CLAUDE_ID, doc({ client_name: undefined }))).toMatchObject({ client_name: '' })
        for (const text of ['not json', '[]', 'null', '"x"']) expect(reason(text)).toMatch(/^it is not (JSON|a JSON object)$/)
    })

    test('the cache lifetime: 24 hours, a shorter max-age, never under a minute, a minute for no-store or no-cache', () => {
        expect(MIN_CACHE_MS).toBe(60_000)
        expect([null, '', 'public', 'max-age=172800', 'max-age=abc', 'max-age=-1'].map(lifetimeOf)).toEqual(Array(6).fill(CACHE_MS))
        expect(['max-age=300', 'public, Max-Age=120', 'max-age="30"', 'max-age=0', 'max-age=600, max-age=60'].map(lifetimeOf))
            .toEqual([300_000, 120_000, 60_000, 60_000, 60_000])
        expect(['no-store', 'max-age=600, no-store', 'No-Cache'].map(lifetimeOf)).toEqual([60_000, 60_000, 60_000])
    })
})

describe.each([['an own origin', OWN, ''], ['a path prefix', PREFIXED, '/ats']])('the SDK client by CIMD, with %s', (_, url, prefix) => {
    beforeEach(() => store(url))

    test('signs in end to end with no registration, and Connected clients shows it', async () => {
        asked.length = 0
        const provider = new Provider(CLAUDE_CB, CLAUDE_ID)
        expect(await auth(provider, { serverUrl: `${url}/mcp`, fetchFn })).toBe('REDIRECT')
        expect(asked).toEqual([`GET /.well-known/oauth-protected-resource${prefix}/mcp`, `GET /.well-known/oauth-authorization-server${prefix}`])
        const authUrl = provider.authUrl!
        expect(authUrl.searchParams.get('client_id')).toBe(CLAUDE_ID)
        const page = await fetchFn(String(authUrl))
        const html = await page.text()
        expect([page.status, html.includes('Sign-in goes back to: claude.ai'), html.includes('calls itself <q>Claude</q>')]).toEqual([200, true, true])
        // The document's name is labelled as the client's own claim, as for DCR.
        expect(html).toContain('That name is its own claim; the address above is where the approval goes.')
        expect(cimd.calls.get).toEqual([`${CLAUDE_ID} @ ${PUBLIC_IP}`])
        const params = await approve(url, /name="request" value="([^"]+)"/.exec(html)![1])
        expect([params.get('state'), params.get('iss')]).toEqual(['state-123', url])
        expect(await auth(provider, { serverUrl: `${url}/mcp`, fetchFn, authorizationCode: params.get('code')! })).toBe('AUTHORIZED')
        const connected = new Client({ name: 'jest', version: '0' })
        await connected.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { authProvider: provider, fetch: fetchFn }))
        expect((await connected.listTools()).tools.map((t) => t.name)).toContain('add_source')
        await connected.close()
        const first = provider.saved!.refresh_token
        expect(await auth(provider, { serverUrl: `${url}/mcp`, fetchFn })).toBe('AUTHORIZED')
        expect(provider.saved!.refresh_token).not.toBe(first)
        const grants = (await getConnectedClients()).filter((c) => c.kind === 'grant')
        expect(grants.map((c) => [c.name, c.redirect_host, c.scope, c.inactive])).toEqual([['Claude', 'claude.ai', 'read_write', null]])
        expect(await prisma.oauth_grants.findMany({ select: { client_id: true } })).toEqual([{ client_id: CLAUDE_ID }])
        const row = await prisma.oauth_clients.findUniqueOrThrow({ where: { client_id: CLAUDE_ID } })
        expect([row.registration, row.secret_hash, JSON.parse(row.redirect_uris)]).toEqual(['cimd', null, [CLAUDE_CB]])
        expect(Date.parse(row.expires_at!) - Date.parse(row.fetched_at!)).toBe(CACHE_MS)
        expect(await prisma.oauth_clients.count()).toBe(1) // no DCR row
        // A second connection within the day reads the stored document.
        const again = new Provider(CLAUDE_CB, CLAUDE_ID)
        expect(await auth(again, { serverUrl: `${url}/mcp`, fetchFn })).toBe('REDIRECT')
        expect((await fetchFn(String(again.authUrl))).status).toBe(200)
        expect(cimd.calls.get).toHaveLength(1)
    })

    test('Claude Code by its document: loopback on any port', async () => {
        const provider = new Provider('http://127.0.0.1:43123/callback', CODE_ID)
        expect(await auth(provider, { serverUrl: `${url}/mcp`, fetchFn })).toBe('REDIRECT')
        const page = await fetchFn(String(provider.authUrl))
        const html = await page.text()
        expect([page.status, html.includes('This client runs on a computer')]).toEqual([200, true])
        const params = await approve(url, /name="request" value="([^"]+)"/.exec(html)![1])
        expect(await auth(provider, { serverUrl: `${url}/mcp`, fetchFn, authorizationCode: params.get('code')! })).toBe('AUTHORIZED')
        expect(provider.saved?.scope).toBe('read_write')
    })
})

describe('authorize with a CIMD client', () => {
    beforeEach(() => store(OWN))

    test('ChatGPT, whose document prefers private_key_jwt, signs in as a public client', async () => {
        const page = await authorize(OWN, CHATGPT_ID, CHATGPT_CB)
        expect(page.res.status).toBe(200)
        const params = await approve(OWN, page.id!)
        const res = await tokenRequest(OWN, { grant_type: 'authorization_code', client_id: CHATGPT_ID, code: params.get('code')!,
            redirect_uri: CHATGPT_CB, code_verifier: VERIFIER })
        expect(res.status).toBe(200)
    })

    test('a bad document is an error page, never a redirect, and stores nothing', async () => {
        const cases: [Record<string, unknown> | string, string][] = [
            [{ ...DOCS[CLAUDE_ID], client_id: CODE_ID }, 'its client_id is not its own address'],
            [{ ...DOCS[CLAUDE_ID], redirect_uris: [CLAUDE_CB, 'https://evil.example/cb'] }, 'a redirect URI is missing'],
            [{ ...DOCS[CLAUDE_ID], token_endpoint_auth_method: 'private_key_jwt' }, 'it is not a public client'],
            ['<html>', 'it is not JSON'],
        ]
        for (const [body, text] of cases) {
            cimd = fake(() => ({ body }))
            const page = await authorize(OWN, CLAUDE_ID)
            expect([page.res.status, page.res.headers.get('location'), page.html.includes(text)]).toEqual([400, null, true])
        }
        expect(await prisma.oauth_clients.count()).toBe(0)
    })

    test('a redirect URI not in the document is the error page; one in it but off the allowlist refuses the whole document', async () => {
        const page = await authorize(OWN, CLAUDE_ID, CHATGPT_CB)
        expect([page.res.status, page.res.headers.get('location'), page.html.includes('not one this client registered')]).toEqual([400, null, true])
        cimd = fake(() => ({ body: { ...DOCS[CLAUDE_ID], redirect_uris: [CLAUDE_CB, 'https://evil.example/cb'] } }))
        await prisma.oauth_clients.deleteMany()
        const evil = await authorize(OWN, CLAUDE_ID, 'https://evil.example/cb')
        expect([evil.res.status, evil.res.headers.get('location'), evil.html.includes('not valid here')]).toEqual([400, null, true])
    })

    test('an unreadable document is a 502 page; a private address is never connected to', async () => {
        cimd = fake(undefined, () => ['100.64.0.7'])
        const page = await authorize(OWN, CLAUDE_ID)
        expect([page.res.status, page.html.includes('could not be read'), cimd.calls.get]).toEqual([502, true, []])
        // The log names the URL and the reason, nothing from the response.
        expect(warned).toEqual([`MCP: the client metadata document ${CLAUDE_ID} was refused: its host resolves to an address that is not public`])
        cimd = fake(() => ({ status: 302 }))
        expect((await authorize(OWN, CLAUDE_ID)).res.status).toBe(502)
    })

    test('the cache: kept until it expires, then fetched again; max-age shortens it; no-store keeps it a minute', async () => {
        expect((await authorize(OWN, CLAUDE_ID)).res.status).toBe(200)
        expect((await authorize(OWN, CLAUDE_ID)).res.status).toBe(200)
        expect(cimd.calls.get).toHaveLength(1)
        await prisma.oauth_clients.update({ where: { client_id: CLAUDE_ID }, data: { expires_at: new Date(Date.now() - 1).toISOString() } })
        cimd = fake(() => ({ body: { ...DOCS[CLAUDE_ID], client_name: 'Claude 2' }, cacheControl: 'public, max-age=60' }))
        const page = await authorize(OWN, CLAUDE_ID)
        expect([page.res.status, page.html.includes('<q>Claude 2</q>'), cimd.calls.get.length]).toEqual([200, true, 1])
        const row = await prisma.oauth_clients.findUniqueOrThrow({ where: { client_id: CLAUDE_ID } })
        expect([row.client_name, Date.parse(row.expires_at!) - Date.parse(row.fetched_at!)]).toEqual(['Claude 2', 60_000])
        cimd = fake(() => ({ body: DOCS[CLAUDE_ID], cacheControl: 'no-store' }))
        for (let i = 0; i < 2; i++) {
            await prisma.oauth_clients.update({ where: { client_id: CLAUDE_ID }, data: { expires_at: new Date(Date.now() - 1).toISOString() } })
            for (let j = 0; j < 3; j++) expect((await authorize(OWN, CLAUDE_ID)).res.status).toBe(200)
        }
        expect(cimd.calls.get).toHaveLength(2) // once a minute at most, however many sign-ins
        const kept = await prisma.oauth_clients.findUniqueOrThrow({ where: { client_id: CLAUDE_ID } })
        expect(Date.parse(kept.expires_at!) - Date.parse(kept.fetched_at!)).toBe(MIN_CACHE_MS)
        // The row stays, as the client of the pending sign-ins.
        const pending = await authorize(OWN, CLAUDE_ID)
        expect((await approve(OWN, pending.id!)).get('code')).toBeTruthy()
    })

    test('a failed fetch leaves a stored document as it was; one read within a day stands in for an unreadable one; grants keep working', async () => {
        const page = await authorize(OWN, CLAUDE_ID)
        const params = await approve(OWN, page.id!)
        const tokens = await (await tokenRequest(OWN, { grant_type: 'authorization_code', client_id: CLAUDE_ID, code: params.get('code')!,
            redirect_uri: CLAUDE_CB, code_verifier: VERIFIER })).json()
        const before = await prisma.oauth_clients.findUniqueOrThrow({ where: { client_id: CLAUDE_ID } })
        cimd = fake(() => ({ status: 500 }))
        expect((await authorize(OWN, CLAUDE_ID)).res.status).toBe(200) // fresh: no fetch at all
        expect(cimd.calls.get).toEqual([])
        await prisma.oauth_clients.update({ where: { client_id: CLAUDE_ID }, data: { expires_at: new Date(Date.now() - 1).toISOString() } })
        // stale-if-error: unreadable now, read within the day, so the stored document is used.
        const stale = await authorize(OWN, CLAUDE_ID)
        expect([stale.res.status, stale.html.includes('<q>Claude</q>'), cimd.calls.get.length]).toEqual([200, true, 1])
        // A document the vendor serves that fails a rule is not overridden by the older one.
        cimd = fake(() => ({ body: { ...DOCS[CLAUDE_ID], client_id: 'https://evil.example/x' } }))
        expect((await authorize(OWN, CLAUDE_ID)).res.status).toBe(400)
        const after = await prisma.oauth_clients.findUniqueOrThrow({ where: { client_id: CLAUDE_ID } })
        expect({ ...after, expires_at: before.expires_at }).toEqual(before)
        // /token never fetches: the stored client stands for its grant, fresh or not.
        const res = await tokenRequest(OWN, { grant_type: 'refresh_token', client_id: CLAUDE_ID, refresh_token: tokens.refresh_token })
        expect([res.status, cimd.calls.get.length]).toEqual([200, 1])
        // Read over a day ago: no stand-in.
        await prisma.oauth_clients.update({ where: { client_id: CLAUDE_ID }, data: { fetched_at: new Date(Date.now() - CACHE_MS - 1).toISOString() } })
        cimd = fake(() => ({ status: 500 }))
        expect((await authorize(OWN, CLAUDE_ID)).res.status).toBe(502)
    })

    test('the review repro: 30 made-up ChatGPT connection ids do not shut out claude.ai', async () => {
        cimd = fake(() => ({ status: 404 }))
        for (let i = 0; i < LIMITS.cimd_fetch_connection; i++) {
            expect((await authorize(OWN, `https://chatgpt.com/oauth/junk${i}/client.json`, 'https://chatgpt.com/connector/oauth/junk')).res.status).toBe(502)
        }
        const over = await authorize(OWN, 'https://chatgpt.com/oauth/junk-over/client.json', 'https://chatgpt.com/connector/oauth/junk')
        expect([over.res.status, over.html.includes('Too many client metadata documents')]).toEqual([429, true])
        cimd = fake()
        const claude = await authorize(OWN, CLAUDE_ID)
        expect([claude.res.status, cimd.calls.get]).toEqual([200, [`${CLAUDE_ID} @ ${PUBLIC_IP}`]])
    })

    test('the review repro: a document with max-age=0 is fetched once a minute, and a spent budget falls back on a stored document', async () => {
        const ANTIGRAVITY = 'https://antigravity.google/oauth/client-metadata.json'
        const doc = { client_id: ANTIGRAVITY, client_name: 'Google Antigravity', redirect_uris: ['https://antigravity.google/oauth-callback'],
            grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }
        cimd = fake(() => ({ body: doc, cacheControl: 'max-age=0' }))
        for (let i = 0; i < 40; i++) expect((await authorize(OWN, ANTIGRAVITY, 'https://antigravity.google/oauth-callback')).res.status).toBe(200)
        expect(cimd.calls.get).toHaveLength(1)
        // claude.ai's document, as served live with max-age=300, gone stale while the fixed budget is spent.
        cimd = fake((u) => ({ body: DOCS[u], cacheControl: 'max-age=300' }))
        expect((await authorize(OWN, CLAUDE_ID)).res.status).toBe(200)
        await prisma.oauth_clients.updateMany({ data: { expires_at: new Date(Date.now() - 1).toISOString() } })
        cimd = fake(() => ({ status: 500 }))
        await prisma.oauth_clients.delete({ where: { client_id: ANTIGRAVITY } })
        resetLimits() // a new minute: the two fetches above spent part of the last one
        for (let i = 0; i < LIMITS.cimd_fetch; i++) expect((await authorize(OWN, ANTIGRAVITY, 'https://antigravity.google/oauth-callback')).res.status).toBe(502)
        expect(cimd.calls.get).toHaveLength(LIMITS.cimd_fetch)
        const claude = await authorize(OWN, CLAUDE_ID)
        expect([claude.res.status, cimd.calls.get.length]).toEqual([200, LIMITS.cimd_fetch])
        // With nothing stored, a spent budget is still a 429.
        expect((await authorize(OWN, ANTIGRAVITY, 'https://antigravity.google/oauth-callback')).res.status).toBe(429)
    })

    test('a refused per-connection URL is not fetched again for 5 minutes; at most 1000 are remembered', async () => {
        const junk = (i: number) => `https://chatgpt.com/oauth/junk${i}/client.json`
        cimd = fake(() => ({ status: 404 }))
        const now = Date.now()
        expect(await cimdClient(junk(0), cimd.deps, now)).toMatchObject({ status: 502 })
        const again = await cimdClient(junk(0), cimd.deps, now + REFUSED_MS - 1)
        expect([again, cimd.calls.get.length]).toEqual([{ status: 502, text: expect.stringContaining('a few minutes ago') }, 1])
        await cimdClient(junk(0), cimd.deps, now + REFUSED_MS)
        expect(cimd.calls.get).toHaveLength(2)
        // A fixed URL is never remembered: stale-if-error and its own budget cover it.
        cimd = fake(() => ({ status: 404 }))
        await cimdClient(CLAUDE_ID, cimd.deps, now)
        await cimdClient(CLAUDE_ID, cimd.deps, now)
        expect(cimd.calls.get).toHaveLength(2)
        // The bound: past 1000, the oldest is forgotten.
        resetCimd()
        cimd = fake(() => ({ status: 404 }))
        for (let i = 0; i <= MAX_REFUSED; i++) {
            if (i % 30 === 0) resetLimits()
            await cimdClient(junk(i), cimd.deps, now)
        }
        resetLimits()
        await cimdClient(junk(MAX_REFUSED), cimd.deps, now)
        expect(cimd.calls.get).toHaveLength(MAX_REFUSED + 1)
        await cimdClient(junk(0), cimd.deps, now)
        expect(cimd.calls.get).toHaveLength(MAX_REFUSED + 2)
    })

    test('fetches are limited: 30 a minute, failed or not; a stored document needs none; one fetch per URL at a time', async () => {
        cimd = fake(() => ({ status: 404 }))
        for (let i = 0; i < LIMITS.cimd_fetch; i++) expect((await authorize(OWN, CLAUDE_ID)).res.status).toBe(502)
        const held = await authorize(OWN, CLAUDE_ID)
        expect([held.res.status, held.html.includes('Too many client metadata documents'), cimd.calls.get.length]).toEqual([429, true, LIMITS.cimd_fetch])
        expect(LIMITS.cimd_fetch).toBe(30)
        resetLimits()
        let release: () => void = () => {}
        const gate = new Promise<void>((r) => { release = r })
        cimd = fake(async (u) => { await gate; return { body: DOCS[u] } })
        const both = Promise.all([authorize(OWN, CLAUDE_ID), authorize(OWN, CLAUDE_ID)])
        await new Promise((r) => setTimeout(r, 20))
        release()
        expect((await both).map((p) => p.res.status)).toEqual([200, 200])
        expect(cimd.calls.get).toHaveLength(1)
    })

    test('a CIMD client is pruned a day after its last read when it has no grant, never when it has one', async () => {
        const day = 24 * 3600_000
        const old = new Date(Date.now() - 2 * day).toISOString()
        const now = new Date().toISOString()
        const row = (client_id: string, created_at: string, fetched_at: string) => prisma.oauth_clients.create({ data: { client_id, registration: 'cimd',
            client_name: 'x', redirect_uris: JSON.stringify([CLAUDE_CB]), created_at, fetched_at, expires_at: fetched_at } })
        await row(CLAUDE_ID, old, old)
        await row(CODE_ID, old, now)
        await row(CHATGPT_ID, old, old)
        await prisma.oauth_grants.create({ data: { client_id: CHATGPT_ID, redirect_uri: CHATGPT_CB, scope: 'read', resource: `${OWN}/mcp`, created_at: old } })
        const reg = await fetchFn(`${OWN}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [CLAUDE_CB] }) })
        expect(reg.status).toBe(201)
        expect((await prisma.oauth_clients.findMany({ where: { registration: 'cimd' }, orderBy: { client_id: 'asc' } })).map((c) => c.client_id))
            .toEqual([CHATGPT_ID, CODE_ID].sort())
    })

    test('a fetch prunes like a registration: a day-old grantless client goes, and at most 5000 rows stay', async () => {
        const old = new Date(Date.now() - 2 * 24 * 3600_000).toISOString()
        const recent = new Date().toISOString()
        const dcr = (client_id: string, created_at: string) => ({ client_id, registration: 'dcr', client_name: 'x', redirect_uris: JSON.stringify([CLAUDE_CB]), created_at })
        await prisma.oauth_clients.createMany({ data: [dcr('stale', old), ...Array.from({ length: 5000 }, (_, i) => dcr(`c${i}`, recent))] })
        expect((await authorize(OWN, CLAUDE_ID)).res.status).toBe(200)
        expect(await prisma.oauth_clients.count()).toBe(5000)
        expect(await prisma.oauth_clients.findUnique({ where: { client_id: 'stale' } })).toBeNull()
        expect(await prisma.oauth_clients.findUnique({ where: { client_id: CLAUDE_ID } })).not.toBeNull()
    })

    test('with no public URL, a CIMD client_id is the old 404 and nothing is fetched', async () => {
        await prisma.app_settings.deleteMany()
        const res = await fetchFn(`http://127.0.0.1:3001/authorize?client_id=${encodeURIComponent(CLAUDE_ID)}`)
        expect([res.status, cimd.calls.resolve, cimd.calls.get]).toEqual([404, [], []])
    })
})
