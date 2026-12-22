/**
 * OAuth's resource side on the MCP listener (#421 stage 1), against the real schema: the public URL,
 * the paths it opens (and that nothing new answers without it), the discovery documents as the SDK's
 * own client reads them, the 401 challenge, access tokens bound to the canonical resource, grants in
 * "Connected clients", and the Settings check.
 */
import { discoverAuthorizationServerMetadata, discoverOAuthProtectedResourceMetadata } from '@modelcontextprotocol/sdk/client/auth.js'
import { OAuthMetadataSchema, OAuthProtectedResourceMetadataSchema } from '@modelcontextprotocol/sdk/shared/auth.js'
import { handleMcpRequest } from '@/lib/mcp/server'
import { parsePublicUrl, PUBLIC_URL_KEY } from '@/lib/mcp/oauth/public-url'
import { hashToken } from '@/lib/mcp/oauth/tokens'
import { checkPublicUrlAt } from '@/lib/mcp/oauth/check'
import { checkPublicUrl, getPublicUrl, setPublicUrl } from '@/lib/public-url-actions'
import { createClientKey, getConnectedClients, revokeGrant } from '@/lib/client-key-actions'
import { getActivityTimeline } from '@/lib/audit-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { post, rpc, RW } from '@/test-utils/mcp'

let sent: Record<string, string>
jest.mock('next/headers', () => ({ headers: () => new Headers(sent) }))

const OWN = 'https://box.example.ts.net'
const PREFIXED = 'https://box.example.ts.net/ats'
const TOKEN = 'tok_' + 'a'.repeat(43)
const HOUR = 3600_000

beforeEach(async () => {
    await resetDb()
    delete process.env.ATS_API_KEY_READ_WRITE
    delete process.env.ATS_API_KEY_READ
    delete process.env.WEB_HOSTS
    sent = { host: '127.0.0.1:3000' }
})
afterAll(() => prisma.$disconnect())

const store = (url: string) => prisma.app_settings.create({ data: { key: PUBLIC_URL_KEY, value: url, updated_at: null } })
const at = (path: string, init: RequestInit = {}, base = 'http://127.0.0.1:3001') => handleMcpRequest(new Request(base + path, init))
const tools = (key: string | null, path = '/mcp') => handleMcpRequest(post(rpc('tools/list'), key, path))
const iso = (ms: number) => new Date(Date.now() + ms).toISOString()

// A grant and one token of it, as consent and /token write them.
async function grant(over: { scope?: string; resource?: string; created_at?: string; last_used_at?: string | null; revoked_at?: string | null } = {},
    token: { kind?: string; expires_at?: string; used_at?: string | null; value?: string } = {}) {
    await prisma.oauth_clients.upsert({ where: { client_id: 'c1' }, update: {}, create: { client_id: 'c1', registration: 'dcr', client_name: 'Claude',
        redirect_uris: '["https://claude.ai/api/mcp/auth_callback"]', created_at: iso(0) } })
    const g = await prisma.oauth_grants.create({ data: { client_id: 'c1', redirect_uri: 'https://claude.ai/api/mcp/auth_callback', scope: 'read_write',
        resource: `${OWN}/mcp`, created_at: iso(0), ...over } })
    await prisma.oauth_tokens.create({ data: { token_hash: hashToken(token.value ?? TOKEN), grant_id: g.id, kind: token.kind ?? 'access',
        expires_at: token.expires_at ?? iso(HOUR), used_at: token.used_at ?? null } })
    return g.id
}

// Every path the OAuth surface could answer at, in both forms, and what an attacker would guess.
const PATHS = ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-protected-resource/ats/mcp', '/.well-known/oauth-protected-resource/ats',
    '/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/ats', '/.well-known/openid-configuration',
    '/ats/mcp', '/ats', '/register', '/authorize', '/token', '/revoke', '/ats/register', '/ats/authorize', '/ats/token', '/mcp/', '/', '/api/v1/watchlist']

describe('the public URL', () => {
    test('is an https origin or a path prefix on 443, kept in one canonical form', () => {
        const ok = (input: string) => {
            const r = parsePublicUrl(input)
            if ('error' in r) throw new Error(`${input}: ${r.error}`)
            return r.url
        }
        expect(ok(' HTTPS://Box.Example.TS.net/ ')).toEqual({ url: OWN, origin: OWN, prefix: '', resource: `${OWN}/mcp`, mcpPath: '/mcp',
            prmPath: '/.well-known/oauth-protected-resource/mcp', prmRootPath: '/.well-known/oauth-protected-resource',
            asmPath: '/.well-known/oauth-authorization-server', resourceMetadataUrl: `${OWN}/.well-known/oauth-protected-resource/mcp` })
        expect(ok('https://box.example.ts.net:443/ats/')).toEqual({ url: PREFIXED, origin: OWN, prefix: '/ats', resource: `${PREFIXED}/mcp`,
            mcpPath: '/ats/mcp', prmPath: '/.well-known/oauth-protected-resource/ats/mcp', prmRootPath: null,
            asmPath: '/.well-known/oauth-authorization-server/ats', resourceMetadataUrl: `${OWN}/.well-known/oauth-protected-resource/ats/mcp` })
        expect(ok('https://box.example.ts.net/a.b/c_d~e-f').prefix).toBe('/a.b/c_d~e-f')
        expect(ok('https://xn--bcher-kva.example/ats').url).toBe('https://xn--bcher-kva.example/ats')
        expect(ok('https://bücher.example').url).toBe('https://xn--bcher-kva.example')
        expect(ok('https://a-1.b2.example').url).toBe('https://a-1.b2.example')
        for (const bad of ['', '  ', 'http://box.example.ts.net', 'box.example.ts.net', 'ftp://box.example.ts.net', 'https://box.example.ts.net:8443',
            'https://box.example.ts.net:10000/ats', 'https://u:p@box.example.ts.net', 'https://u@box.example.ts.net', 'https://box.example.ts.net/?x=1',
            'https://box.example.ts.net/#x', 'https://box.example.ts.net/ats?x', 'https://box.example.ts.net/a/../b', 'https://box.example.ts.net/./a',
            'https://box.example.ts.net/%61ts', 'https://box.example.ts.net/.well-known', 'https://box.example.ts.net/.hidden', 'https://box.example.ts.net/a//b',
            'https://box.example.ts.net./', 'https://box.example.ts.net/a b', 'https://box.example.ts.net\\a', 'https://box.example.ts.net/a"b',
            'https://', `https://box.example.ts.net/${'a'.repeat(200)}`,
            // Not a DNS name: an IP literal in any notation, a single label, a bad label.
            'https://127.0.0.1', 'https://100.64.0.1/ats', 'https://0x7f.1', 'https://2130706433', 'https://017700000001', 'https://1.2.3',
            'https://[::1]', 'https://[fd00::1]/ats', 'https://localhost', 'https://box', 'https://-box.example.ts.net', 'https://box-.example.ts.net',
            'https://box_1.example.ts.net', `https://${'a'.repeat(64)}.example.ts.net`, 'https://box..example.ts.net']) {
            expect([bad, 'error' in parsePublicUrl(bad)]).toEqual([bad, true])
        }
        for (const v of [null, undefined, 7, { url: OWN }]) expect('error' in parsePublicUrl(v)).toBe(true)
    })

    test('is set and cleared only from loopback or a WEB_HOSTS name, audited, and refused when malformed', async () => {
        for (const h of [{ host: 'evil.example' }, { host: 'localhost', 'x-forwarded-host': 'evil.example' }, {}] as Record<string, string>[]) {
            sent = h
            expect(await setPublicUrl(OWN)).toEqual({ success: false, error: expect.stringContaining('WEB_HOSTS') })
        }
        sent = { host: 'localhost:3000' }
        expect(await setPublicUrl('https://box.example.ts.net:8443')).toEqual({ success: false, error: expect.stringContaining('443') })
        expect([await prisma.app_settings.count(), await prisma.audit_log.count()]).toEqual([0, 0])
        expect(await setPublicUrl('https://Box.example.ts.net/ats/')).toEqual({ success: true, url: PREFIXED })
        expect(await setPublicUrl(PREFIXED)).toEqual({ success: true, url: PREFIXED }) // unchanged: no second audit row
        expect(await getPublicUrl()).toBe(PREFIXED)
        expect(await setPublicUrl('')).toEqual({ success: true, url: null })
        expect([await getPublicUrl(), await checkPublicUrl()]).toEqual([null, { success: true, result: null }])
        expect((await getActivityTimeline()).items.map((i) => i.text)).toEqual(['Cleared the public URL', `Set the public URL to ${PREFIXED}`])
    })

    test('a stored value that does not parse, or is not canonical, is no public URL', async () => {
        for (const v of ['http://box.example.ts.net', 'https://Box.example.ts.net', `${OWN}/`, 'nonsense']) {
            await prisma.app_settings.deleteMany()
            await store(v)
            expect(await getPublicUrl()).toBeNull()
            expect((await at('/.well-known/oauth-protected-resource/mcp')).status).toBe(404)
        }
    })
})

describe('with no public URL', () => {
    test('a path no public URL could open costs no database read; on /mcp an unreadable public URL is none', async () => {
        await createClientKey('x', 'read')
        const read = jest.spyOn(prisma.app_settings, 'findUnique').mockRejectedValue(new Error('database is locked'))
        const errors = jest.spyOn(console, 'error').mockImplementation(() => {})
        try {
            for (const path of ['/favicon.ico', '/', '/registered', '/ats/tokens', '/token/', '/.well-known/security.txt', '/mcp/']) {
                const res = await at(path)
                expect([path, res.status, await res.json()]).toEqual([path, 404, { error: 'Not found: the MCP endpoint is /mcp' }])
            }
            expect(read).not.toHaveBeenCalled()
            const wrong = await tools('nope')
            expect([wrong.status, wrong.headers.get('www-authenticate')]).toEqual([401, 'Bearer'])
            await prisma.api_keys.deleteMany()
            expect((await tools('nope')).status).toBe(503)
        } finally {
            read.mockRestore()
            errors.mockRestore()
        }
    })

    test('nothing new answers: every other path is the old 404, and /mcp answers as before', async () => {
        await grant() // even a live token in the database
        for (const path of PATHS) {
            for (const method of ['GET', 'POST']) {
                const res = await at(path, { method })
                expect([path, method, res.status, await res.json(), res.headers.get('www-authenticate')])
                    .toEqual([path, method, 404, { error: 'Not found: the MCP endpoint is /mcp' }, null])
            }
        }
        // No key anywhere: disabled, not a challenge, and the token is not looked at.
        expect((await tools(TOKEN)).status).toBe(503)
        await createClientKey('x', 'read')
        const res = await tools(TOKEN)
        expect([res.status, res.headers.get('www-authenticate'), await res.json()]).toEqual([401, 'Bearer', { error: 'Invalid or missing API key' }])
    })
})

describe.each([['an own origin', OWN, ''], ['a path prefix', PREFIXED, '/ats']])('with %s', (_, url, prefix) => {
    const prm = `/.well-known/oauth-protected-resource${prefix}/mcp`
    const asm = `/.well-known/oauth-authorization-server${prefix}`
    beforeEach(() => store(url))

    test('serves the two documents at the path-inserted paths only, from the setting whatever the request says', async () => {
        const served = [prm, asm, ...(prefix ? [] : ['/.well-known/oauth-protected-resource'])]
        const endpoints = ['register', 'authorize', 'token', 'revoke'].map((e) => `${prefix}/${e}`)
        for (const path of PATHS.filter((p) => !served.includes(p) && !endpoints.includes(p) && p !== `${prefix}/mcp`)) {
            expect([path, (await at(path)).status]).toEqual([path, 404])
        }
        // A forged Host and proxy headers change nothing: the issuer is the setting.
        const forged = { headers: { host: 'evil.example', 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'http' } }
        const docs = await Promise.all(served.map(async (p) => {
            const res = await at(p, forged, 'http://evil.example')
            expect([p, res.status, res.headers.get('content-type'), res.headers.get('cache-control')]).toEqual([p, 200, 'application/json', 'no-store'])
            return res.json()
        }))
        const resource = { resource: `${url}/mcp`, authorization_servers: [url], scopes_supported: ['read', 'read_write'], bearer_methods_supported: ['header'] }
        expect(docs[0]).toEqual(resource)
        if (!prefix) expect(docs[2]).toEqual(resource)
        expect(docs[1]).toEqual({
            issuer: url, authorization_endpoint: `${url}/authorize`, token_endpoint: `${url}/token`, registration_endpoint: `${url}/register`,
            revocation_endpoint: `${url}/revoke`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
            code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
            client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true,
            scopes_supported: ['read', 'read_write', 'offline_access'] })
        expect(OAuthProtectedResourceMetadataSchema.parse(docs[0])).toEqual(docs[0])
        expect(OAuthMetadataSchema.parse(docs[1])).toMatchObject(docs[1])
        expect([(await at(prm, { method: 'POST' })).status, (await at(asm, { method: 'DELETE' })).headers.get('allow')]).toEqual([405, 'GET, HEAD'])
    })

    test('the SDK client finds both documents from the challenge, asking nothing at the root when there is a prefix', async () => {
        await createClientKey('x', 'read')
        const asked: string[] = []
        const fetchFn = async (u: string | URL, init?: RequestInit) => {
            asked.push(String(u))
            return handleMcpRequest(new Request(u, init))
        }
        const challenge = await fetchFn(`${url}/mcp`, { method: 'POST', body: '{}' })
        expect(challenge.status).toBe(401)
        const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge.headers.get('www-authenticate')!)![1]
        expect(metadataUrl).toBe(`${OWN}${prm}`)
        const found = await discoverOAuthProtectedResourceMetadata(`${url}/mcp`, { resourceMetadataUrl: metadataUrl }, fetchFn)
        expect(found.resource).toBe(`${url}/mcp`)
        const as = await discoverAuthorizationServerMetadata(found.authorization_servers![0], { fetchFn })
        expect(as?.issuer).toBe(url)
        // With no resource_metadata to follow, the client's own path-aware guess lands here too.
        expect((await discoverOAuthProtectedResourceMetadata(`${url}/mcp`, {}, fetchFn)).resource).toBe(`${url}/mcp`)
        expect(asked).toEqual([`${url}/mcp`, `${OWN}${prm}`, `${OWN}${asm}`, `${OWN}${prm}`])
    })

    test('/mcp challenges a missing or wrong credential, with no key anywhere too, and a key still works on both paths', async () => {
        const expected = `Bearer resource_metadata="${OWN}${prm}", scope="read_write"`
        for (const path of ['/mcp', `${prefix}/mcp`]) {
            const none = await tools(null, path)
            expect([none.status, none.headers.get('www-authenticate'), await none.json()]).toEqual([401, expected, { error: 'Invalid or missing key or token' }])
            const wrong = await tools('nope', path)
            expect([wrong.status, wrong.headers.get('www-authenticate')])
                .toEqual([401, `Bearer error="invalid_token", resource_metadata="${OWN}${prm}", scope="read_write"`])
        }
        process.env.ATS_API_KEY_READ_WRITE = RW
        try {
            expect([(await tools(RW)).status, (await tools(RW, `${prefix}/mcp`)).status]).toEqual([200, 200])
        } finally {
            delete process.env.ATS_API_KEY_READ_WRITE
        }
    })
})

describe('access tokens', () => {
    beforeEach(() => store(OWN))

    test('a live token of a live grant for this resource works, with its scope, when no key exists at all', async () => {
        await grant({ scope: 'read' })
        const res = await tools(TOKEN)
        expect(res.status).toBe(200)
        const names = (await res.json()).result.tools.map((t: { name: string }) => t.name)
        expect(names).toContain('list_jobs')
        expect(names).not.toContain('add_source')
        expect(Date.now() - Date.parse((await prisma.oauth_grants.findFirstOrThrow()).last_used_at!)).toBeLessThan(10_000)
    })

    test.each([
        ['expired', {}, { expires_at: iso(-1) }],
        ['a refresh token', {}, { kind: 'refresh' }],
        ['a code', {}, { kind: 'code' }],
        ['a used token', {}, { used_at: iso(-1000) }],
        ['a malformed expiry', {}, { expires_at: 'soon' }],
        ['of a revoked grant', { revoked_at: iso(-1000) }, {}],
        ['for another resource', { resource: `${PREFIXED}/mcp` }, {}],
        ['for the origin, not /mcp', { resource: OWN }, {}],
        ['of a grant unused for 90 days', { created_at: iso(-91 * 24 * HOUR), last_used_at: iso(-90 * 24 * HOUR - 1000) }, {}],
        ['of a grant never used in 90 days', { created_at: iso(-90 * 24 * HOUR - 1000) }, {}],
        ['of an unknown scope', { scope: 'admin' }, {}],
    ])('is refused when %s', async (_, g, t) => {
        await grant(g, t)
        expect((await tools(TOKEN)).status).toBe(401)
    })

    test('the Bearer scheme is read in any case, for a token and for a key (RFC 6750)', async () => {
        await grant({ scope: 'read' })
        process.env.ATS_API_KEY_READ = 'read-key-0123456789'
        try {
            for (const scheme of ['Bearer', 'bearer', 'BEARER', 'bEaReR']) {
                for (const credential of [TOKEN, 'read-key-0123456789']) {
                    const res = await handleMcpRequest(new Request('http://127.0.0.1:3001/mcp', { method: 'POST',
                        headers: { authorization: `${scheme} ${credential}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
                        body: JSON.stringify(rpc('tools/list')) }))
                    expect([scheme, credential, res.status]).toEqual([scheme, credential, 200])
                }
            }
            const basic = await handleMcpRequest(new Request('http://127.0.0.1:3001/mcp', { method: 'POST', headers: { authorization: `Basic ${TOKEN}` }, body: '{}' }))
            expect(basic.status).toBe(401)
        } finally {
            delete process.env.ATS_API_KEY_READ
        }
    })

    test('only the token itself works: not its hash, another case, or a token of the moment the public URL changes', async () => {
        await grant()
        expect([(await tools(hashToken(TOKEN))).status, (await tools(TOKEN.toUpperCase())).status, (await tools(` ${TOKEN}`)).status]).toEqual([401, 401, 401])
        expect((await tools(TOKEN)).status).toBe(200)
        await prisma.app_settings.update({ where: { key: PUBLIC_URL_KEY }, data: { value: PREFIXED } })
        expect((await tools(TOKEN)).status).toBe(401)
        await prisma.app_settings.deleteMany()
        expect((await tools(TOKEN)).status).toBe(503)
    })

    test('a token that cannot be checked is a 500 with the fixed text; no log line holds the token or its hash', async () => {
        await grant()
        const logged: string[] = []
        const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
            jest.spyOn(console, m).mockImplementation((...a) => { logged.push(a.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : String(x))).join(' ')) }))
        try {
            const down = jest.spyOn(prisma.oauth_tokens, 'findUnique').mockRejectedValue(new Error('no such table: oauth_tokens'))
            const res = await tools(TOKEN)
            expect([res.status, await res.json()]).toEqual([500, { error: 'ATS web failed; see the web server log' }])
            down.mockRestore()
            const unread = jest.spyOn(prisma.app_settings, 'findUnique').mockRejectedValue(new Error('no such table: app_settings'))
            const doc = await at('/.well-known/oauth-protected-resource/mcp')
            expect([doc.status, await doc.json()]).toEqual([500, { error: 'ATS web failed; see the web server log' }])
            unread.mockRestore()
            const locked = jest.spyOn(prisma.oauth_grants, 'updateMany').mockRejectedValue(new Error('database is locked'))
            expect((await tools(TOKEN)).status).toBe(200) // bookkeeping failed, request served
            locked.mockRestore()
            await tools('nope')
        } finally {
            spies.forEach((s) => s.mockRestore())
        }
        expect(logged.join('\n')).toContain('database is locked')
        expect(logged.join('\n')).not.toContain(TOKEN)
        expect(logged.join('\n')).not.toContain(hashToken(TOKEN))
    })
})

describe('grants in Connected clients', () => {
    test('are listed with the client name and redirect host, marked when for another public URL, and revoked with their tokens', async () => {
        await store(OWN)
        sent = { host: 'localhost' }
        await createClientKey('Laptop', 'read')
        const id = await grant()
        const other = await grant({ resource: `${PREFIXED}/mcp`, scope: 'read' }, { value: 'tok_other' })
        const list = await getConnectedClients()
        expect(list.map((c) => [c.kind, c.name, c.scope, c.redirect_host, c.inactive])).toEqual([
            ['key', 'Laptop', 'read', null, null], ['grant', 'Claude', 'read', 'claude.ai', 'other_url'], ['grant', 'Claude', 'read_write', 'claude.ai', null]])
        expect((await tools(TOKEN)).status).toBe(200)
        expect(await revokeGrant(id)).toEqual({ success: true })
        expect(await revokeGrant(id)).toEqual({ success: true }) // once audited
        expect((await tools(TOKEN)).status).toBe(401)
        expect(await prisma.oauth_tokens.count({ where: { grant_id: id } })).toBe(0)
        expect(await prisma.oauth_tokens.count({ where: { grant_id: other } })).toBe(1)
        expect((await getConnectedClients()).map((c) => [c.id, c.kind, !!c.revoked_at])).toEqual([[1, 'key', false], [other, 'grant', false], [id, 'grant', true]])
        expect(await revokeGrant(999)).toEqual({ success: false, error: 'This grant does not exist' })
        // Only from a page at loopback or a WEB_HOSTS name.
        for (const h of [{ host: 'evil.example' }, { host: 'localhost', 'x-forwarded-host': 'evil.example' }, {}] as Record<string, string>[]) {
            sent = h
            expect(await revokeGrant(other)).toEqual({ success: false, error: expect.stringContaining('WEB_HOSTS') })
        }
        sent = { host: 'localhost' }
        expect(await prisma.oauth_grants.count({ where: { revoked_at: null } })).toBe(1)
        expect((await revokeGrant({ gt: 0 } as any)).success).toBe(false)
        const audit = await prisma.audit_log.findMany({ where: { entity: 'oauth_grants' } })
        expect(audit.map((a) => [a.action, a.entity_id, JSON.parse(a.payload)])).toEqual([
            ['revoke', id, { client_name: 'Claude', redirect_host: 'claude.ai', scope: 'read_write' }]])
        expect((await getActivityTimeline()).items[0].text).toBe('Revoked the grant of Claude (claude.ai)')
        // Clearing the public URL revokes nothing: the grants read as inactive, and come back with it.
        await prisma.app_settings.deleteMany()
        expect((await getConnectedClients()).filter((c) => c.kind === 'grant').map((c) => c.inactive)).toEqual(['no_url', 'no_url'])
        await store(PREFIXED)
        expect((await getConnectedClients()).filter((c) => c.kind === 'grant').map((c) => c.inactive)).toEqual([null, 'other_url'])
        expect((await tools('tok_other')).status).toBe(200)
        const reads = JSON.stringify([await getConnectedClients(), await getActivityTimeline(), audit])
        expect(reads).not.toContain(TOKEN)
        expect(reads).not.toContain(hashToken(TOKEN))
    })
})

describe('the Settings check', () => {
    const routed = (log: RequestInit[] = []) => async (u: string, init: RequestInit) => {
        log.push(init)
        return handleMcpRequest(new Request(u, init))
    }

    test.each([[OWN], [PREFIXED]])('passes when the tunnel routes every path of %s here, following no redirect', async (url) => {
        await store(url)
        const parsed = parsePublicUrl(url)
        if ('error' in parsed) throw new Error(parsed.error)
        const log: RequestInit[] = []
        const r = await checkPublicUrlAt(parsed.url, routed(log))
        expect(r.lines.map((l) => [l.what, l.ok])).toEqual([[`Protected resource metadata (${parsed.url.resourceMetadataUrl})`, true],
            ['Authorization server metadata', true], ['MCP endpoint', true]])
        // ok from here is not proof from the internet, and it says so.
        expect(r.note).toContain('not that the internet reaches them')
        expect(r.ok).toBe(true)
        expect(log.map((i) => i.redirect)).toEqual(['manual', 'manual', 'manual'])
        expect(log.every((i) => !new Headers(i.headers).has('authorization'))).toBe(true)
    })

    test('runs only from a page at loopback or a WEB_HOSTS name', async () => {
        await store(OWN)
        for (const h of [{ host: 'evil.example' }, { host: '127.0.0.1', 'x-forwarded-host': 'evil.example' }] as Record<string, string>[]) {
            sent = h
            expect(await checkPublicUrl()).toEqual({ success: false, error: expect.stringContaining('WEB_HOSTS') })
        }
    })

    test('names what fails: another app at the root, a 404, a redirect, a non-JSON or oversized answer, no answer', async () => {
        await store(PREFIXED)
        const parsed = parsePublicUrl(PREFIXED)
        if ('error' in parsed) throw new Error(parsed.error)
        const other = async (u: string) => (u.includes('oauth-protected-resource')
            ? Response.json({ resource: `${OWN}/`, authorization_servers: [OWN] })
            : u.includes('oauth-authorization-server') ? Response.json({ issuer: OWN }) : new Response('{}', { status: 200 }))
        const r = await checkPublicUrlAt(parsed.url, other)
        expect(r.ok).toBe(false)
        expect(r.lines.map((l) => l.detail)).toEqual([
            `names "${OWN}/" as its resource, not "${PREFIXED}/mcp": another server answers this path`,
            `names "${OWN}" as its issuer, not "${PREFIXED}": another server answers this path`,
            "answered 200 without this server's sign-in challenge: the tunnel does not route /ats/mcp here"])
        const details = async (f: (u: string) => Promise<Response>) => (await checkPublicUrlAt(parsed.url, f)).lines.map((l) => l.detail)
        expect((await details(async () => new Response('', { status: 302, headers: { location: 'https://evil.example/' } })))[0])
            .toBe('answered 302, not 200: the tunnel does not route this path here')
        expect((await details(async () => new Response('<html>')))[0]).toBe('answered 200, but not with a JSON document')
        expect((await details(async () => new Response('x'.repeat(70_000))))[0]).toBe('answered 200, but not with a JSON document')
        expect(await details(async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }) })).toEqual(Array(3).fill('no answer within 5 s'))
        expect((await details(async () => { throw new TypeError('fetch failed') }))[2]).toBe('no answer: the name does not resolve, or nothing listens there')
    })
})
