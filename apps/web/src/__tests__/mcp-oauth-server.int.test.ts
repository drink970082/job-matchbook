/**
 * OAuth's authorization server on the MCP listener (#421 stage 2), against the real schema: the MCP
 * SDK's own OAuth client driving discovery, registration, consent with a connect code, the code
 * exchange, refresh and the MCP calls end to end in both URL forms, then each attack-review row of the
 * design (section 6) as a refusal.
 */
import { createHash } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { handleMcpRequest } from '@/lib/mcp/server'
import { PUBLIC_URL_KEY } from '@/lib/mcp/oauth/public-url'
import { hashToken } from '@/lib/mcp/oauth/tokens'
import { normalizeConnectCode } from '@/lib/mcp/oauth/connect-codes'
import { allowedRedirect, redirectMatches } from '@/lib/mcp/oauth/register'
import { resetLimits } from '@/lib/mcp/oauth/limits'
import { resetPending } from '@/lib/mcp/oauth/authorize'
import { createConnectCode } from '@/lib/public-url-actions'
import { getConnectedClients, revokeGrant } from '@/lib/client-key-actions'
import { getActivityTimeline } from '@/lib/audit-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { rpc } from '@/test-utils/mcp'

let sent: Record<string, string>
jest.mock('next/headers', () => ({ headers: () => new Headers(sent) }))

const OWN = 'https://box.example.ts.net'
const PREFIXED = 'https://box.example.ts.net/ats'
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback'
const LOOPBACK = 'http://127.0.0.1/callback'

beforeEach(async () => {
    await resetDb()
    resetLimits()
    resetPending()
    delete process.env.ATS_API_KEY_READ_WRITE
    delete process.env.ATS_API_KEY_READ
    delete process.env.WEB_HOSTS
    sent = { host: '127.0.0.1:3000' }
})
afterAll(() => prisma.$disconnect())

const store = (url: string) => prisma.app_settings.create({ data: { key: PUBLIC_URL_KEY, value: url, updated_at: null } })
const asked: string[] = []
const fetchFn = async (u: string | URL, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${new URL(String(u)).pathname}`)
    return handleMcpRequest(new Request(u, init))
}
const form = (fields: Record<string, string>) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString() })
const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')
const VERIFIER = 'v'.repeat(43)

// The SDK client's side of one connection, in memory, as a hosted client keeps it.
class Provider implements OAuthClientProvider {
    info?: OAuthClientInformationMixed
    saved?: OAuthTokens
    verifier = ''
    authUrl?: URL
    constructor(readonly redirect: string, readonly meta: Partial<OAuthClientMetadata> = {}) {}
    get redirectUrl() { return this.redirect }
    get clientMetadata(): OAuthClientMetadata {
        return { redirect_uris: [this.redirect], client_name: 'Claude', token_endpoint_auth_method: 'none',
            grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], ...this.meta }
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

// The consent page of an authorize URL: its status, headers, HTML and pending-request id.
async function consent(authUrl: string | URL) {
    const res = await fetchFn(String(authUrl))
    const html = await res.text()
    return { res, html, id: /name="request" value="([^"]+)"/.exec(html)?.[1] ?? null }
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

// Submits the consent form; the answer and, for the page that goes back to the client, the address it
// goes to (its meta refresh, which must equal its link) and that address's parameters.
async function submit(issuer: string, fields: Record<string, string>) {
    const res = await fetchFn(`${issuer}/authorize`, form(fields))
    const html = await res.clone().text()
    const unesc = (v: string) => v.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    const refresh = /<meta http-equiv="refresh" content="0;url=([^"]*)">/.exec(html)?.[1]
    const link = /<a href="([^"]*)">continue<\/a>/.exec(html)?.[1]
    if (refresh !== link) throw new Error('the meta refresh and the link differ')
    const location = refresh === undefined ? null : unesc(refresh)
    expect(res.headers.get('location')).toBeNull()
    return { res, location, params: location ? new URL(location).searchParams : null }
}

// Registers a client by DCR, as the raw request.
const register = (issuer: string, body: unknown) => fetchFn(`${issuer}/register`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

// A client, a consent and a code, by raw requests: the code and the client's id.
async function codeFor(issuer: string, opts: { redirect?: string; scope?: string; consentScope?: 'read' | 'read_write'; extra?: Record<string, string> } = {}) {
    const redirect = opts.redirect ?? CLAUDE
    const reg = await (await register(issuer, { redirect_uris: [redirect], client_name: 'Claude', token_endpoint_auth_method: 'none' })).json()
    const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, code_challenge: challengeOf(VERIFIER),
        code_challenge_method: 'S256', state: 's1', scope: opts.scope ?? 'read_write', ...opts.extra })
    const { id } = await consent(`${issuer}/authorize?${q}`)
    const done = await submit(issuer, { request: id!, code: await makeCode(), scope: opts.consentScope ?? 'read_write', decision: 'approve' })
    return { client_id: reg.client_id as string, code: done.params!.get('code')!, redirect }
}

const tokenRequest = (issuer: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
    fetchFn(`${issuer}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
        body: new URLSearchParams(fields).toString() })

async function exchange(issuer: string, c: { client_id: string; code: string; redirect: string }, over: Record<string, string> = {}) {
    return tokenRequest(issuer, { grant_type: 'authorization_code', client_id: c.client_id, code: c.code, redirect_uri: c.redirect,
        code_verifier: VERIFIER, ...over })
}

const mcpCall = (url: string, token: string, body: unknown) => handleMcpRequest(new Request(`${url}/mcp`, { method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify(body) }))
const toolNames = async (url: string, token: string) => {
    const res = await mcpCall(url, token, rpc('tools/list'))
    return res.status === 200 ? (await res.json()).result.tools.map((t: { name: string }) => t.name) as string[] : res.status
}

describe.each([['an own origin', OWN, ''], ['a path prefix', PREFIXED, '/ats']])('the SDK client, with %s', (_, url, prefix) => {
    beforeEach(() => store(url))

    test('connects end to end: challenge, discovery, DCR, consent with a connect code, PKCE exchange, MCP calls, refresh', async () => {
        asked.length = 0
        const provider = new Provider(CLAUDE)
        const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { authProvider: provider, fetch: fetchFn })
        const client = new Client({ name: 'jest', version: '0' })
        await expect(client.connect(transport)).rejects.toThrow(/Unauthorized/)
        // claude.ai's observed chain on the path form: never a root document when there is a prefix.
        expect(asked).toEqual([`POST ${prefix}/mcp`, `GET /.well-known/oauth-protected-resource${prefix}/mcp`,
            `GET /.well-known/oauth-authorization-server${prefix}`, `POST ${prefix}/register`])
        const authUrl = provider.authUrl!
        expect(`${authUrl.origin}${authUrl.pathname}`).toBe(`${url}/authorize`)
        expect(authUrl.searchParams.get('resource')).toBe(`${url}/mcp`)
        expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256')

        const page = await consent(authUrl)
        expect(page.res.status).toBe(200)
        expect(page.html).toContain('Sign-in goes back to: claude.ai')
        expect(page.html).toContain('Enter a code only for a connection you started yourself')
        expect(page.html).toContain(`action="${url}/authorize"`)
        const done = await submit(url, { request: page.id!, code: (await makeCode()).toLowerCase(), scope: 'read_write', decision: 'approve' })
        expect(done.res.status).toBe(200)
        expect(done.location!.startsWith(`${CLAUDE}?`)).toBe(true)
        expect([done.params!.get('state'), done.params!.get('iss')]).toEqual(['state-123', url])

        await transport.finishAuth(done.params!.get('code')!)
        expect(provider.saved).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'read_write' })
        const connected = new Client({ name: 'jest', version: '0' })
        await connected.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { authProvider: provider, fetch: fetchFn }))
        const names = (await connected.listTools()).tools.map((t) => t.name)
        expect(names).toEqual(expect.arrayContaining(['list_jobs', 'add_source']))
        await connected.close()

        // Refresh: a new pair, the old refresh token dead, the grant used.
        const first = provider.saved!
        expect(await auth(provider, { serverUrl: `${url}/mcp`, fetchFn })).toBe('AUTHORIZED')
        expect(provider.saved!.refresh_token).not.toBe(first.refresh_token)
        expect(await toolNames(url, provider.saved!.access_token)).toContain('add_source')
        const list = (await getConnectedClients()).filter((c) => c.kind === 'grant')
        expect(list.map((c) => [c.name, c.redirect_host, c.scope, c.inactive, !!c.last_used_at])).toEqual([['Claude', 'claude.ai', 'read_write', null, true]])
        expect((await getActivityTimeline()).items.map((i) => i.text)).toContain('Approved Claude (claude.ai) to sign in, read and write')
        // Only hashes are stored.
        const rows = JSON.stringify(await prisma.oauth_tokens.findMany())
        for (const t of [first.access_token, first.refresh_token!, provider.saved!.access_token, done.params!.get('code')!]) expect(rows).not.toContain(t)
    })

    test('a loopback client (a CLI) with a secret: any port, client_secret_basic, the loopback warning', async () => {
        const provider = new Provider('http://127.0.0.1/callback', { token_endpoint_auth_method: 'client_secret_basic', client_name: 'Gemini CLI' })
        expect(await auth(provider, { serverUrl: `${url}/mcp`, fetchFn })).toBe('REDIRECT')
        expect(provider.info).toMatchObject({ client_secret: expect.any(String), token_endpoint_auth_method: 'client_secret_basic' })
        // The CLI listens on a port of its own: the same URI with a port matches.
        const authUrl = new URL(provider.authUrl!)
        authUrl.searchParams.set('redirect_uri', 'http://127.0.0.1:43123/callback')
        const page = await consent(authUrl)
        expect(page.html).toContain('This client runs on a computer, not at an AI vendor')
        expect(page.res.headers.get('content-security-policy')).toContain("form-action 'self';")
        const done = await submit(url, { request: page.id!, code: await makeCode(), scope: 'read', decision: 'approve' })
        expect(done.location!.startsWith('http://127.0.0.1:43123/callback?')).toBe(true)
        const res = await tokenRequest(url, { grant_type: 'authorization_code', code: done.params!.get('code')!, redirect_uri: 'http://127.0.0.1:43123/callback',
            code_verifier: provider.verifier }, { authorization: `Basic ${Buffer.from(`${provider.info!.client_id}:${provider.info!.client_secret}`).toString('base64')}` })
        const body = await res.json()
        expect([res.status, body.scope]).toEqual([200, 'read'])
        // The secret is stored as a hash only.
        expect(JSON.stringify(await prisma.oauth_clients.findMany())).not.toContain(provider.info!.client_secret!)
    })
})

describe('dormant with no public URL', () => {
    test('every authorization server path is the old 404, whatever is in the database', async () => {
        await store(OWN)
        const c = await codeFor(OWN)
        await prisma.app_settings.deleteMany()
        for (const path of ['/register', '/authorize', '/token', '/revoke', '/ats/register', '/ats/authorize']) {
            for (const init of [{ method: 'GET' }, form({ grant_type: 'authorization_code', code: c.code })]) {
                const res = await handleMcpRequest(new Request(`http://127.0.0.1:3001${path}`, init))
                expect([path, res.status, await res.json()]).toEqual([path, 404, { error: 'Not found: the MCP endpoint is /mcp' }])
            }
        }
        sent = { host: 'localhost' }
        expect(await createConnectCode()).toEqual({ success: false, error: expect.stringContaining('public URL') })
    })

    test('a prefixed public URL opens its own paths only, and the root ones stay 404', async () => {
        await store(PREFIXED)
        for (const path of ['/register', '/authorize', '/token', '/revoke', '/x/register']) {
            expect([path, (await fetchFn(`${OWN}${path}`, form({}))).status]).toEqual([path, 404])
        }
        expect((await register(PREFIXED, { redirect_uris: [CLAUDE] })).status).toBe(201)
    })
})

describe('connect codes', () => {
    beforeEach(() => store(OWN))

    test('are made only from loopback or a WEB_HOSTS name, shown once, stored hashed, and a new one burns the old', async () => {
        for (const h of [{ host: 'evil.example' }, { host: 'localhost', 'x-forwarded-host': 'evil.example' }, {}] as Record<string, string>[]) {
            sent = h
            expect(await createConnectCode()).toEqual({ success: false, error: expect.stringContaining('WEB_HOSTS') })
        }
        expect(await prisma.connect_codes.count()).toBe(0)
        sent = { host: 'box.lan:3000' }
        process.env.WEB_HOSTS = 'box.lan'
        const r = await createConnectCode()
        expect(r).toEqual({ success: true, code: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/), expires_at: expect.any(String),
            server_url: `${OWN}/mcp` })
        if (!r.success) return
        expect(Date.parse(r.expires_at) - Date.now()).toBeGreaterThan(9 * 60_000)
        const rows = await prisma.connect_codes.findMany()
        expect(rows.map((x) => x.code_hash)).toEqual([hashToken(r.code.replace('-', ''))])
        expect(JSON.stringify(rows)).not.toContain(r.code.replace('-', ''))
        await makeCode()
        expect(await prisma.connect_codes.count()).toBe(1)
        expect(await prisma.connect_codes.count({ where: { code_hash: hashToken(r.code.replace('-', '')) } })).toBe(0)
    })

    test('are read the Crockford way', () => {
        expect(normalizeConnectCode('abcd-efgh')).toBe('ABCDEFGH')
        expect(normalizeConnectCode(' 0o1i-L234 ')).toBe('00111234')
        for (const bad of ['ABCD-EFG', 'ABCD-EFGHJ', 'ABCD-EFGU', 'ABCD_EFGH', '', null, 12345678, 'A'.repeat(40)]) expect(normalizeConnectCode(bad)).toBeNull()
    })

    test.each([
        ['missing', async () => {}],
        ['expired', async () => { await makeCode(); await prisma.connect_codes.updateMany({ data: { expires_at: new Date(Date.now() - 1).toISOString() } }) }],
        ['used', async () => { await codeFor(OWN) }],
    ])('a consent with the code %s approves nothing and says to make one', async (_, before) => {
        await before()
        const reg = await (await register(OWN, { redirect_uris: [CLAUDE] })).json()
        const { id } = await consent(`${OWN}/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: CLAUDE,
            code_challenge: challengeOf(VERIFIER), code_challenge_method: 'S256' })}`)
        const grants = await prisma.oauth_grants.count()
        const r = await submit(OWN, { request: id!, code: 'ABCD-EFGH', scope: 'read_write', decision: 'approve' })
        expect([r.res.status, r.location]).toEqual([400, null])
        expect(await r.res.text()).toContain('This is not a live connect code')
        expect(await prisma.oauth_grants.count()).toBe(grants)
    })

    test('no code live and a wrong code are one answer; wrong codes burn nothing; past 60 a minute no code is checked', async () => {
        const reg = await (await register(OWN, { redirect_uris: [CLAUDE] })).json()
        const { id } = await consent(`${OWN}/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: CLAUDE,
            code_challenge: challengeOf(VERIFIER), code_challenge_method: 'S256' })}`)
        const answer = async (code: string) => {
            const r = await submit(OWN, { request: id!, code, scope: 'read', decision: 'approve' })
            return [r.res.status, (await r.res.text()).replace(/name="request" value="[^"]+"/, '')]
        }
        const none = await answer('0000-0000')
        const code = await makeCode()
        const wrong = await answer('0000-0000')
        expect(wrong).toEqual(none) // the oracle is gone: same status, same page
        for (let i = 0; i < 57; i++) await answer(i % 2 ? 'nonsense' : '1111-1111')
        expect(await prisma.connect_codes.count({ where: { used_at: null } })).toBe(1) // 59 wrong codes burned nothing
        const blocked = await submit(OWN, { request: id!, code: '2222-2222', scope: 'read', decision: 'approve' })
        expect(blocked.res.status).toBe(400)
        const held = await submit(OWN, { request: id!, code, scope: 'read', decision: 'approve' })
        expect([held.res.status, held.location]).toEqual([429, null]) // the 60th wrong code spent the minute: the right one is not checked
        expect(await held.res.text()).toContain('your code still works')
        resetLimits()
        const ok = await submit(OWN, { request: id!, code, scope: 'read', decision: 'approve' })
        expect([ok.res.status, ok.params?.get('iss')]).toEqual([200, OWN])
    })
})

describe('registration', () => {
    beforeEach(() => store(OWN))

    test('takes the vendors of the matrix and loopback only', async () => {
        const ok = ['https://claude.ai/api/mcp/auth_callback', 'https://chatgpt.com/connector_platform_oauth_redirect', 'https://chatgpt.com/connector/oauth/abc123',
            'https://oauth-redirect.googleusercontent.com/r/my-project', 'https://oauth-redirect-sandbox.googleusercontent.com/a/x',
            'https://oauth-redirect-test.googleusercontent.com/r/x', 'https://antigravity.google/oauth-callback', 'https://antigravity.google.com/oauth/callback',
            'http://localhost/callback', 'http://127.0.0.1:8080/callback', 'http://[::1]/oauth/callback', 'http://localhost:7777/oauth/callback']
        const bad = ['https://evil.example/cb', 'https://claude.ai.evil.example/api/mcp/auth_callback', 'https://evilclaude.ai/api/mcp/auth_callback',
            'http://claude.ai/api/mcp/auth_callback', 'https://claude.ai:8443/api/mcp/auth_callback', 'https://user@claude.ai/api/mcp/auth_callback',
            'https://claude.ai/api/mcp/auth_callback#x', 'https://claude.ai/api/mcp/auth_callback?next=https://evil.example',
            'https://oauth-redirect.googleusercontent.com/x/y', 'https://googleusercontent.com/r/x', 'https://CLAUDE.ai/api/mcp/auth_callback',
            'https://claude.ai/api/x/../mcp/auth_callback',
            // A page anyone can make on a vendor's host: only the documented callback paths pass.
            'https://chatgpt.com/aip/g-attacker/oauth/callback', 'https://claude.ai/anything', 'https://claude.ai/api/mcp/auth_callback/x',
            'https://claude.ai/api/mcp/auth_callback/', 'https://chatgpt.com/connector/oauth/a/b', 'https://chatgpt.com/connector/oauth/',
            'https://chatgpt.com/connector_platform_oauth_redirect/x', 'https://antigravity.google/other', 'https://antigravity.google.com/oauth-callback',
            'https://antigravity.google/oauth/callback', 'https://oauth-redirect.googleusercontent.com/r/', 'https://oauth-redirect.googleusercontent.com/r',
            'https://claude.ai/a\\b', 'http://localhost.evil.example/cb', 'http://127.0.0.2/cb', 'http://0x7f.1/cb', 'https://localhost/cb',
            'com.example.app:/cb', 'javascript:alert(1)', 'file:///etc/passwd', 'https://claude.ai/c b', '', 7]
        for (const u of ok) expect([u, allowedRedirect(u)]).toEqual([u, true])
        for (const u of bad) expect([u, allowedRedirect(u)]).toEqual([u, false])
        for (const u of bad.slice(0, 23)) {
            resetLimits()
            const res = await register(OWN, { redirect_uris: [u] })
            expect([u, res.status, (await res.json()).error]).toEqual([u, 400, 'invalid_redirect_uri'])
        }
        const mixed = await register(OWN, { redirect_uris: [CLAUDE, 'https://evil.example/cb'] })
        expect(mixed.status).toBe(400)
        expect(await prisma.oauth_clients.count()).toBe(0)
    })

    test('a public client by default; refuses other grants, bidi names and names posing as this app; trims a long name', async () => {
        const res = await register(OWN, { redirect_uris: [CLAUDE], client_name: 'x'.repeat(100) })
        const body = await res.json()
        expect([res.status, res.headers.get('cache-control'), body.token_endpoint_auth_method, body.client_secret, body.client_name.length])
            .toEqual([201, 'no-store', 'none', undefined, 60])
        for (const meta of [{ grant_types: ['client_credentials'] }, { grant_types: ['refresh_token'] }, { response_types: ['token'] },
            { token_endpoint_auth_method: 'private_key_jwt' }, { client_name: 'Claude\u202Eevil' }, { client_name: 'Job Matchbook' },
            { client_name: 'JOB\u00A0MATCHBOOK' }, { client_name: 'a\nb' }, { redirect_uris: [] }, { redirect_uris: Array(11).fill(CLAUDE) }]) {
            resetLimits()
            const r = await register(OWN, { redirect_uris: [CLAUDE], ...meta })
            expect([meta, r.status]).toEqual([meta, 400])
        }
        resetLimits()
        expect((await fetchFn(`${OWN}/register`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })).status).toBe(400)
        expect((await fetchFn(`${OWN}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(20_000) })).status).toBe(400)
        expect((await fetchFn(`${OWN}/register`)).status).toBe(405)
    })

    test('counts only registrations that write a row, 60 a minute, globally', async () => {
        for (let i = 0; i < 200; i++) expect((await register(OWN, { redirect_uris: ['https://evil.example/cb'] })).status).toBe(400)
        for (let i = 0; i < 60; i++) expect((await register(OWN, { redirect_uris: [CLAUDE] })).status).toBe(201)
        const res = await register(OWN, { redirect_uris: [CLAUDE] })
        expect([res.status, Number(res.headers.get('retry-after')) > 0]).toEqual([429, true])
    })

    test('drops clients with no grant after 24 hours, and keeps at most 5000, never one with a grant', async () => {
        const kept = await codeFor(OWN)
        const old = new Date(Date.now() - 25 * 3600_000).toISOString()
        await prisma.oauth_clients.updateMany({ data: { created_at: old } })
        await prisma.oauth_clients.createMany({ data: Array.from({ length: 4999 }, (_, i) => ({ client_id: `c${i}`, registration: 'dcr', client_name: '',
            redirect_uris: '[]', created_at: new Date(Date.now() - (6000 - i) * 1000).toISOString() })) })
        await prisma.oauth_clients.create({ data: { client_id: 'stale', registration: 'dcr', client_name: '', redirect_uris: '[]', created_at: old } })
        expect((await register(OWN, { redirect_uris: [CLAUDE] })).status).toBe(201)
        expect(await prisma.oauth_clients.count()).toBe(5000)
        expect(await prisma.oauth_clients.count({ where: { client_id: { in: [kept.client_id] } } })).toBe(1)
        expect(await prisma.oauth_clients.count({ where: { client_id: { in: ['stale', 'c0'] } } })).toBe(0)
    })
})

describe('authorize', () => {
    beforeEach(() => store(OWN))

    async function client(redirect = CLAUDE) {
        return (await (await register(OWN, { redirect_uris: [redirect], client_name: '<b>Claude</b>' })).json()).client_id as string
    }
    const query = (client_id: string, over: Record<string, string | null> = {}) => {
        const q: Record<string, string> = {}
        for (const [k, v] of Object.entries({ response_type: 'code', client_id, redirect_uri: CLAUDE, code_challenge: challengeOf(VERIFIER),
            code_challenge_method: 'S256', state: 'st', ...over })) if (v !== null) q[k] = v
        return `${OWN}/authorize?${new URLSearchParams(q)}`
    }

    test('a bad client_id or redirect_uri is an error page, never a redirect', async () => {
        const id = await client()
        for (const u of [query('nope'), query(id, { redirect_uri: 'https://evil.example/cb' }), query(id, { redirect_uri: null }),
            query(id, { redirect_uri: `${CLAUDE}/` }), query(id, { redirect_uri: `${CLAUDE}?x=1` }), query(id, { redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect' }),
            `${query(id)}&client_id=${id}`]) {
            const res = await fetchFn(u)
            expect([res.status, res.headers.get('location'), res.headers.get('content-type')]).toEqual([400, null, 'text/html; charset=utf-8'])
            expect(await res.text()).toContain('Nothing was approved')
        }
    })

    test('loopback matches on any port, never localhost for 127.0.0.1', async () => {
        expect(redirectMatches('http://127.0.0.1:5000/callback', LOOPBACK)).toBe(true)
        expect(redirectMatches('http://localhost:5000/callback', LOOPBACK)).toBe(false)
        expect(redirectMatches('http://127.0.0.1:5000/callback2', LOOPBACK)).toBe(false)
        expect(redirectMatches('http://127.0.0.1:5000/callback?x=1', LOOPBACK)).toBe(false)
        expect(redirectMatches('https://claude.ai:443/api/mcp/auth_callback', CLAUDE)).toBe(false)
        const id = await client(LOOPBACK)
        expect((await fetchFn(query(id, { redirect_uri: 'http://localhost:5000/callback' }))).status).toBe(400)
        expect((await fetchFn(query(id, { redirect_uri: 'http://127.0.0.1:5000/callback' }))).status).toBe(200)
    })

    test.each([
        ['no PKCE', { code_challenge: null }, 'invalid_request'],
        ['plain PKCE', { code_challenge_method: 'plain' }, 'invalid_request'],
        ['a malformed challenge', { code_challenge: 'short' }, 'invalid_request'],
        ['another response_type', { response_type: 'token' }, 'unsupported_response_type'],
        ['another resource', { resource: 'https://evil.example/mcp' }, 'invalid_target'],
        ['the origin as resource', { resource: OWN }, 'invalid_target'],
        ['an unknown scope', { scope: 'read_write admin' }, 'invalid_scope'],
    ])('once the client is known, %s goes back to it with the error, state and iss', async (_, over, error) => {
        const res = await fetchFn(query(await client(), over))
        const p = new URL(res.headers.get('location')!).searchParams
        expect([res.status, p.get('error'), p.get('iss'), p.get('state')]).toEqual([302, error, OWN, 'st'])
    })

    test("a long state (Google's) is kept; one over 8192 characters is an error page, never a redirect without it", async () => {
        const id = await client()
        const long = 'g'.repeat(8192)
        const ok = await fetchFn(query(id, { state: long }))
        expect(ok.status).toBe(200)
        const over = await fetchFn(query(id, { state: long + 'g' }))
        expect([over.status, over.headers.get('location')]).toEqual([400, null])
        expect(await over.text()).toContain('state is over 8192 characters')
        const bad = new URL((await fetchFn(query(id, { state: long, response_type: 'token' }))).headers.get('location')!).searchParams
        expect([bad.get('error'), bad.get('state')]).toEqual(['unsupported_response_type', long])
    })

    test('the answer to the consent goes back by a page of its own, never a redirect of the form', async () => {
        const id = await client()
        const page = await consent(query(id, { state: 'a&b"<c>' }))
        const done = await submit(OWN, { request: page.id!, code: await makeCode(), scope: 'read_write', decision: 'approve' })
        expect([done.res.status, done.res.headers.get('location'), done.res.headers.get('referrer-policy')]).toEqual([200, null, 'no-referrer'])
        expect(done.res.headers.get('content-security-policy')).toContain("form-action 'none'")
        expect([done.params!.get('state'), done.params!.get('iss'), done.location!.startsWith(`${CLAUDE}?`)]).toEqual(['a&b"<c>', OWN, true])
        expect(await done.res.text()).toContain('Going back to claude.ai')
    })

    test('the consent page forbids framing and scripts, escapes the client name, and preselects the asked scope', async () => {
        const id = await client()
        const page = await consent(query(id, { scope: 'read offline_access', resource: `${OWN}/mcp` }))
        expect(page.res.headers.get('content-security-policy'))
            .toBe("default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
        expect([page.res.headers.get('x-frame-options'), page.res.headers.get('referrer-policy'), page.res.headers.get('cache-control')])
            .toEqual(['DENY', 'no-referrer', 'no-store'])
        expect(page.html).toContain(`The full address: <code>${CLAUDE}</code>`)
        expect(page.html).not.toContain('<b>Claude</b>')
        expect(page.html).toContain('&#60;b&#62;Claude&#60;/b&#62;')
        expect(page.html).not.toMatch(/<script|<a /)
        expect(page.html).toContain('value="read" checked')
        expect((await consent(query(id, { scope: null }))).html).toContain('value="read_write" checked')
    })

    test('deny goes back with access_denied, state and iss; a request is answered once; an unknown or expired one is an error page', async () => {
        const id = await client()
        const page = await consent(query(id))
        const denied = await submit(OWN, { request: page.id!, decision: 'deny' })
        expect([denied.res.status, denied.params!.get('error'), denied.params!.get('state'), denied.params!.get('iss')]).toEqual([200, 'access_denied', 'st', OWN])
        const again = await submit(OWN, { request: page.id!, code: await makeCode(), scope: 'read', decision: 'approve' })
        expect([again.res.status, again.location]).toEqual([400, null])
        expect((await submit(OWN, { request: 'forged', code: await makeCode(), scope: 'read', decision: 'approve' })).res.status).toBe(400)
        const late = await consent(query(id))
        const now = Date.now()
        const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 11 * 60_000)
        try {
            expect((await submit(OWN, { request: late.id!, decision: 'deny' })).location).toBeNull()
        } finally {
            clock.mockRestore()
        }
        expect(await prisma.oauth_grants.count()).toBe(0)
    })

    test('a request validated for one public URL cannot be approved after it changes', async () => {
        const page = await consent(query(await client()))
        await prisma.app_settings.update({ where: { key: PUBLIC_URL_KEY }, data: { value: PREFIXED } })
        expect((await submit(PREFIXED, { request: page.id!, code: await makeCode(), scope: 'read', decision: 'approve' })).location).toBeNull()
    })

    test('GET counts only requests that wait for consent, 600 a minute; POST has no global limit but wrong codes', async () => {
        const id = await client()
        for (let i = 0; i < 700; i++) expect((await fetchFn(query('nope'))).status).toBe(400)
        for (let i = 0; i < 600; i++) expect((await fetchFn(query(id))).status).toBe(200)
        const full = await fetchFn(query(id))
        expect(new URL(full.headers.get('location')!).searchParams.get('error')).toBe('temporarily_unavailable')
        for (let i = 0; i < 100; i++) await submit(OWN, { request: 'x', decision: 'deny' })
        resetLimits()
        const page = await consent(query(id))
        const done = await submit(OWN, { request: page.id!, code: await makeCode(), scope: 'read', decision: 'approve' })
        expect(done.res.status).toBe(200)
    })

    test('a loopback client gets an error page, not a redirect, for an error before consent; the decision still goes back', async () => {
        // Any path on any port of the user's machine: an error redirect would be an open redirector.
        const id = await client('http://127.0.0.1/api/whatever')
        const target = 'http://127.0.0.1:3000/api/whatever'
        for (const over of [{ response_type: 'token' }, { scope: 'admin' }, { code_challenge: null }, { resource: 'https://evil.example/mcp' }] as Record<string, string | null>[]) {
            const res = await fetchFn(query(id, { redirect_uri: target, state: '<payload>', ...over }))
            expect([over, res.status, res.headers.get('location')]).toEqual([over, 400, null])
            expect(await res.text()).not.toContain('<payload>')
        }
        const page = await consent(query(id, { redirect_uri: target }))
        const denied = await submit(OWN, { request: page.id!, decision: 'deny' })
        expect(denied.location!.startsWith(`${target}?error=access_denied`)).toBe(true)
    })
})

describe('token', () => {
    beforeEach(() => store(OWN))

    test('a wrong verifier, another redirect_uri, another client or an expired code is invalid_grant, and the code is spent', async () => {
        for (const over of [{ code_verifier: 'w'.repeat(43) }, { code_verifier: 'short' }, { redirect_uri: 'https://claude.ai/other' }, { client_id: 'other' }] as Record<string, string>[]) {
            const c = await codeFor(OWN)
            if (over.client_id) {
                over.client_id = (await (await register(OWN, { redirect_uris: [CLAUDE] })).json()).client_id
            }
            const res = await exchange(OWN, c, over)
            expect([over, res.status, (await res.json()).error]).toEqual([over, 400, 'invalid_grant'])
            expect((await exchange(OWN, c)).status).toBe(400) // spent: the right request no longer works
        }
        const c = await codeFor(OWN)
        await prisma.oauth_tokens.updateMany({ where: { kind: 'code', used_at: null }, data: { expires_at: new Date(Date.now() - 1).toISOString() } })
        expect((await exchange(OWN, c)).status).toBe(400)
    })

    test('a code used twice revokes its grant and the tokens it minted', async () => {
        const c = await codeFor(OWN)
        const first = await (await exchange(OWN, c)).json()
        expect(await toolNames(OWN, first.access_token)).toContain('add_source')
        const replay = await exchange(OWN, c)
        expect([replay.status, (await replay.json()).error]).toEqual([400, 'invalid_grant'])
        expect(await toolNames(OWN, first.access_token)).toBe(401)
        expect((await tokenRequest(OWN, { grant_type: 'refresh_token', client_id: c.client_id, refresh_token: first.refresh_token })).status).toBe(400)
        expect((await getActivityTimeline()).items[0].text).toBe('Revoked the grant of Claude (claude.ai): its sign-in code was used twice')
    })

    test('a rotated refresh token used again after 30 s revokes the whole grant', async () => {
        const c = await codeFor(OWN)
        const first = await (await exchange(OWN, c)).json()
        const refresh = (t: string) => tokenRequest(OWN, { grant_type: 'refresh_token', client_id: c.client_id, refresh_token: t })
        const second = await (await refresh(first.refresh_token)).json()
        expect(second).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'read_write' })
        expect(await toolNames(OWN, second.access_token)).toContain('add_source')
        const now = Date.now()
        const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 31_000)
        let reuse: Response
        try {
            reuse = await refresh(first.refresh_token)
        } finally {
            clock.mockRestore()
        }
        expect([reuse.status, (await reuse.json()).error]).toEqual([400, 'invalid_grant'])
        expect(await toolNames(OWN, second.access_token)).toBe(401)
        expect((await refresh(second.refresh_token)).status).toBe(400)
        expect((await prisma.oauth_grants.findFirstOrThrow()).revoked_at).not.toBeNull()
        expect((await getActivityTimeline()).items[0].text).toContain('a refresh token was used twice')
    })

    test('within 30 s of its rotation, the same refresh token by the same client is rotated again: a retry or a race keeps working', async () => {
        const c = await codeFor(OWN)
        const first = await (await exchange(OWN, c)).json()
        const refresh = (t: string, client_id = c.client_id) => tokenRequest(OWN, { grant_type: 'refresh_token', client_id, refresh_token: t })
        const raced = await Promise.all([refresh(first.refresh_token), refresh(first.refresh_token)])
        expect(raced.map((r) => r.status)).toEqual([200, 200])
        const retried = await refresh(first.refresh_token) // the answer was lost: the client tries again
        expect(retried.status).toBe(200)
        const pair = await retried.json()
        expect(await toolNames(OWN, pair.access_token)).toContain('add_source')
        expect((await refresh(pair.refresh_token)).status).toBe(200)
        // Another client presenting it is refused and revokes nothing.
        const other = (await (await register(OWN, { redirect_uris: [CLAUDE] })).json()).client_id
        expect((await refresh(first.refresh_token, other)).status).toBe(400)
        expect((await prisma.oauth_grants.findFirstOrThrow()).revoked_at).toBeNull()
    })

    test('a resource other than this server is invalid_target, on the code and on refresh', async () => {
        const c = await codeFor(OWN)
        const res = await exchange(OWN, c, { resource: 'https://evil.example/mcp' })
        expect([res.status, (await res.json()).error]).toEqual([400, 'invalid_target'])
        const d = await codeFor(OWN)
        const t = await (await exchange(OWN, d, { resource: `${OWN}/mcp` })).json()
        const r = await tokenRequest(OWN, { grant_type: 'refresh_token', client_id: d.client_id, refresh_token: t.refresh_token, resource: PREFIXED })
        expect((await r.json()).error).toBe('invalid_target')
    })

    test('a read grant cannot write: no write tool listed, a write call refused, a refresh asking for more still read', async () => {
        const c = await codeFor(OWN, { consentScope: 'read' })
        const t = await (await exchange(OWN, c)).json()
        expect(t.scope).toBe('read')
        const names = await toolNames(OWN, t.access_token)
        expect(names).toContain('list_jobs')
        expect(names).not.toContain('add_source')
        const call = await (await mcpCall(OWN, t.access_token, rpc('tools/call', { name: 'add_source', arguments: { careers_url: 'https://jobs.example/x' } }))).json()
        expect(JSON.stringify(call)).toMatch(/not found|unknown/i)
        expect(await prisma.watchlist.count()).toBe(0)
        const r = await (await tokenRequest(OWN, { grant_type: 'refresh_token', client_id: c.client_id, refresh_token: t.refresh_token, scope: 'read_write' })).json()
        expect(r.scope).toBe('read')
        expect(await toolNames(OWN, r.access_token)).not.toContain('add_source')
    })

    test('a grant revoked in Settings refuses its tokens and its refresh', async () => {
        const c = await codeFor(OWN)
        const t = await (await exchange(OWN, c)).json()
        sent = { host: 'localhost' }
        await revokeGrant((await prisma.oauth_grants.findFirstOrThrow()).id)
        expect(await toolNames(OWN, t.access_token)).toBe(401)
        expect((await tokenRequest(OWN, { grant_type: 'refresh_token', client_id: c.client_id, refresh_token: t.refresh_token })).status).toBe(400)
    })

    test('an access token lasts an hour; a grant for another public URL mints nothing', async () => {
        const c = await codeFor(OWN)
        const t = await (await exchange(OWN, c)).json()
        await prisma.oauth_tokens.updateMany({ where: { kind: 'access' }, data: { expires_at: new Date(Date.now() - 1).toISOString() } })
        expect(await toolNames(OWN, t.access_token)).toBe(401)
        await prisma.app_settings.update({ where: { key: PUBLIC_URL_KEY }, data: { value: PREFIXED } })
        expect((await tokenRequest(PREFIXED, { grant_type: 'refresh_token', client_id: c.client_id, refresh_token: t.refresh_token })).status).toBe(400)
    })

    test('client authentication: a secret client must send its secret once; a public client sends none', async () => {
        const reg = await (await register(OWN, { redirect_uris: [CLAUDE], token_endpoint_auth_method: 'client_secret_post' })).json()
        const fields = { grant_type: 'refresh_token', refresh_token: 'x' }
        const basic = (id: string, secret: string) => ({ authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}` })
        for (const [f, h] of [[{ client_id: reg.client_id }, {}], [{ client_id: reg.client_id, client_secret: 'wrong' }, {}], [{}, basic(reg.client_id, 'wrong')],
            [{ client_id: 'nope' }, {}], [{}, { authorization: 'Bearer x' }]] as [Record<string, string>, Record<string, string>][]) {
            const res = await tokenRequest(OWN, { ...fields, ...f }, h)
            expect([f, res.status, (await res.json()).error]).toEqual([f, 401, 'invalid_client'])
        }
        expect((await tokenRequest(OWN, { ...fields, client_secret: reg.client_secret }, basic(reg.client_id, reg.client_secret))).status).toBe(400)
        expect((await (await tokenRequest(OWN, { ...fields, client_id: reg.client_id, client_secret: reg.client_secret })).json()).error).toBe('invalid_grant')
        expect((await (await tokenRequest(OWN, fields, basic(reg.client_id, reg.client_secret))).json()).error).toBe('invalid_grant')
        const pub = await (await register(OWN, { redirect_uris: [CLAUDE] })).json()
        expect((await tokenRequest(OWN, { ...fields, client_id: pub.client_id, client_secret: 'x' })).status).toBe(401)
    })

    test('refuses other grant types, bodies and repeated parameters; counts only failures, so junk never blocks a valid refresh', async () => {
        const pub = await (await register(OWN, { redirect_uris: [CLAUDE] })).json()
        expect((await (await tokenRequest(OWN, { grant_type: 'client_credentials', client_id: pub.client_id })).json()).error).toBe('unsupported_grant_type')
        const json = await fetchFn(`${OWN}/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
        expect((await json.json()).error).toBe('invalid_request')
        const twice = await fetchFn(`${OWN}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: `grant_type=refresh_token&client_id=${pub.client_id}&refresh_token=a&refresh_token=b` })
        expect((await twice.json()).error).toBe('invalid_request')
        resetLimits()
        const c = await codeFor(OWN)
        const t = await (await exchange(OWN, c)).json()
        for (let i = 0; i < 600; i++) await tokenRequest(OWN, { grant_type: 'refresh_token', client_id: 'nope', refresh_token: 'junk' })
        expect((await tokenRequest(OWN, { grant_type: 'x' })).status).toBe(429)
        const ok = await tokenRequest(OWN, { grant_type: 'refresh_token', client_id: c.client_id, refresh_token: t.refresh_token })
        expect(ok.status).toBe(200)
    })
})

describe('revoke', () => {
    beforeEach(() => store(OWN))

    test('the client revokes its grant by either token; another client or an unknown token changes nothing', async () => {
        const c = await codeFor(OWN)
        const t = await (await exchange(OWN, c)).json()
        const other = await (await register(OWN, { redirect_uris: [CLAUDE] })).json()
        const revoke = (client_id: string, token: string) => fetchFn(`${OWN}/revoke`, form({ client_id, token, token_type_hint: 'refresh_token' }))
        expect((await revoke(other.client_id, t.refresh_token)).status).toBe(200)
        expect((await revoke(c.client_id, 'unknown')).status).toBe(200)
        expect(await toolNames(OWN, t.access_token)).toContain('list_jobs')
        expect((await revoke(c.client_id, t.access_token)).status).toBe(200)
        expect(await toolNames(OWN, t.access_token)).toBe(401)
        expect((await tokenRequest(OWN, { grant_type: 'refresh_token', client_id: c.client_id, refresh_token: t.refresh_token })).status).toBe(400)
        expect((await getActivityTimeline()).items[0].text).toBe('Revoked the grant of Claude (claude.ai): the client disconnected')
        expect((await fetchFn(`${OWN}/revoke`, form({ client_id: c.client_id }))).status).toBe(400)
        expect((await fetchFn(`${OWN}/revoke`)).status).toBe(405)
    })
})

describe('logging', () => {
    test('no log line holds a token, code, secret or connect code; a failure is a fixed 500', async () => {
        await store(OWN)
        const logged: string[] = []
        const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
            jest.spyOn(console, m).mockImplementation((...a) => { logged.push(a.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : String(x))).join(' ')) }))
        let secrets: string[] = []
        try {
            const c = await codeFor(OWN)
            const t = await (await exchange(OWN, c)).json()
            secrets = [c.code, t.access_token, t.refresh_token, hashToken(t.refresh_token)]
            const down = jest.spyOn(prisma.oauth_tokens, 'findUnique').mockRejectedValue(new Error(`no such table, token_hash ${hashToken(t.refresh_token)}`))
            const res = await tokenRequest(OWN, { grant_type: 'refresh_token', client_id: c.client_id, refresh_token: t.refresh_token })
            expect([res.status, await res.json()]).toEqual([500, { error: 'ATS web failed; see the web server log' }])
            down.mockRestore()
        } finally {
            spies.forEach((s) => s.mockRestore())
        }
        expect(logged.join('\n')).toContain('/token failed')
        for (const s of secrets) expect(logged.join('\n')).not.toContain(s)
    })
})
