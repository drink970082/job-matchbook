/**
 * Client keys made in Settings (#550), against the real schema: what a key grants on MCP and
 * /api/v1, its revocation, and that the key itself is in nothing but the one answer.
 */
import { handleMcpRequest } from '@/lib/mcp/server'
import { POST as addWatch } from '@/app/api/v1/watchlist/route'
import { createClientKey, getConnectedClients, revokeClientKey } from '@/lib/client-key-actions'
import { AI_CLIENT_CONNECTED, hashKey, mayCreateKeyAt } from '@/lib/client-keys'
import { getActivityTimeline } from '@/lib/audit-actions'
import { getSetupStatus } from '@/lib/setup-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { call, listTools, post, READ, rpc, RW } from '@/test-utils/mcp'

let sent: Record<string, string>
jest.mock('next/headers', () => ({ headers: () => new Headers(sent) }))

const env = (rw?: string, read?: string) => {
    if (rw) process.env.ATS_API_KEY_READ_WRITE = rw; else delete process.env.ATS_API_KEY_READ_WRITE
    if (read) process.env.ATS_API_KEY_READ = read; else delete process.env.ATS_API_KEY_READ
}
beforeEach(async () => {
    await resetDb()
    env()
    delete process.env.WEB_HOSTS
    sent = { host: '127.0.0.1:3000', 'x-forwarded-host': '127.0.0.1:3000' }
})
afterAll(() => prisma.$disconnect())

const make = async (scope: 'read' | 'read_write' = 'read_write', name = 'Claude on my laptop') => {
    const r = await createClientKey(name, scope)
    if (!r.success) throw new Error(r.error)
    return r.key
}
const mcp = async (key: string | null) => (await handleMcpRequest(post(rpc('tools/list'), key))).status
const api = async (key: string) => (await addWatch(new Request('http://127.0.0.1:3000/api/v1/watchlist', {
    method: 'POST', headers: { authorization: `Bearer ${key}` },
    body: JSON.stringify({ source: 'greenhouse', slug: 'acme', name: 'Acme', dry_run: true }) }))).status

test('a key made in the web works with no .env key; a read key lists no write tool and may not write', async () => {
    expect([await mcp('nope'), await api('nope')]).toEqual([503, 503])
    const rw = await make()
    const read = await make('read', 'Reader')
    expect(rw).toMatch(/^ats_[A-Za-z0-9_-]{43}$/)
    expect((await listTools(rw)).map((t) => t.name)).toContain('add_source')
    // No tool makes, lists or revokes a key.
    expect((await listTools(rw)).filter((t) => /key/.test(t.name))).toEqual([])
    const names = (await listTools(read)).map((t) => t.name)
    expect(names).toContain('list_jobs')
    expect(names).not.toContain('add_source')
    expect((await call('add_source', { source: 'greenhouse', slug: 'acme', name: 'Acme' }, read)).isError).toBe(true)
    expect([await api(rw), await api(read)]).toEqual([200, 403])
    // Once a key exists the API is on: a wrong, missing or stored-hash "key" is refused, not disabled.
    expect([await mcp('nope'), await mcp(null), await mcp(hashKey(rw)), await api('nope')]).toEqual([401, 401, 401, 401])
})

test('a revoked key fails its next request on MCP and /api/v1, also for a client that is connected', async () => {
    const key = await make()
    const other = await make('read', 'Other')
    await listTools(key) // connected
    const { id } = await prisma.api_keys.findFirstOrThrow({ where: { name: 'Claude on my laptop' } })
    expect(await revokeClientKey(id)).toEqual({ success: true })
    expect([await mcp(key), await api(key), await mcp(other)]).toEqual([401, 401, 200])
    // A second revocation changes nothing; the row stays and reads as revoked, last.
    const at = (await prisma.api_keys.findUniqueOrThrow({ where: { id } })).revoked_at
    expect(await revokeClientKey(id)).toEqual({ success: true })
    expect((await getConnectedClients()).map((c) => [c.name, c.revoked_at])).toEqual([['Other', null], ['Claude on my laptop', at]])
    expect(await prisma.audit_log.count({ where: { action: 'revoke' } })).toBe(1)
    expect(await revokeClientKey(99)).toEqual({ success: false, error: 'This key does not exist' })
    expect((await revokeClientKey({ gt: 0 } as any)).success).toBe(false)
    // Every stored key revoked, none in .env: refused, not disabled.
    await revokeClientKey((await prisma.api_keys.findFirstOrThrow({ where: { name: 'Other' } })).id)
    expect([await mcp(other), await mcp('nope')]).toEqual([401, 401])
})

test('both .env keys work beside stored ones, need no database, and show as from .env with no way to revoke', async () => {
    env(RW, READ)
    const key = await make('read')
    expect([await api(RW), await api(READ), await api(key), await api('nope')]).toEqual([200, 403, 403, 401])
    expect((await getConnectedClients()).map((c) => [c.kind, c.id, c.name, c.scope])).toEqual([
        ['env', null, 'ATS_API_KEY_READ_WRITE', 'read_write'], ['env', null, 'ATS_API_KEY_READ', 'read'],
        ['key', expect.any(Number), 'Claude on my laptop', 'read']])
    expect(JSON.stringify(await getConnectedClients())).not.toContain(RW)
    const down = jest.spyOn(prisma.api_keys, 'findUnique').mockRejectedValue(new Error('no such table: api_keys'))
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
        expect([await mcp(RW), await mcp(READ)]).toEqual([200, 200])
        // A key that cannot be checked is refused with a fixed text, on both doors.
        const res = await handleMcpRequest(post(rpc('tools/list'), key))
        expect([res.status, await res.json()]).toEqual([500, { error: 'ATS web failed; see the web server log' }])
        expect(await api(key)).toBe(500)
    } finally {
        down.mockRestore()
        errors.mockRestore()
    }
})

test('the key is in no log, audit row, later read or stored value; the audit names it and its scope', async () => {
    const logged: string[] = []
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
        jest.spyOn(console, m).mockImplementation((...a) => { logged.push(a.map(String).join(' ')) }))
    let key: string
    try {
        key = await make()
        await call('get_setup_status', {}, key)
        await api(key)
        // The use of the key cannot be recorded: the request goes on, and the log line names no key.
        const failing = jest.spyOn(prisma.api_keys, 'updateMany').mockRejectedValue(new Error('database is locked'))
        await prisma.$executeRawUnsafe('UPDATE api_keys SET last_used_at = NULL')
        expect(await mcp(key)).toBe(200)
        failing.mockRestore()
        await revokeClientKey(1)
        await mcp(key)
    } finally {
        spies.forEach((s) => s.mockRestore())
    }
    expect(logged.join('\n')).toContain('database is locked')
    const audit = await prisma.audit_log.findMany({ where: { entity: 'api_keys' }, orderBy: { id: 'asc' } })
    expect(audit.map((a) => [a.actor, a.action, a.payload])).toEqual([
        ['web', 'add', '{"name":"Claude on my laptop","scope":"read_write"}'],
        ['web', 'revoke', '{"name":"Claude on my laptop","scope":"read_write"}']])
    const timeline = await getActivityTimeline()
    expect(timeline.items.map((i) => i.text)).toEqual([
        'Revoked the client key Claude on my laptop', 'Created the client key Claude on my laptop (read and write)'])
    const reads = JSON.stringify([logged, timeline, await getConnectedClients(), await getSetupStatus()])
    const stored = JSON.stringify([await prisma.api_keys.findMany(), await prisma.app_settings.findMany(), audit])
    expect(reads + stored).not.toContain(key)
    expect(reads + JSON.stringify(audit)).not.toContain(hashKey(key))
    expect(stored).toContain(hashKey(key))
})

test('last used is written at most once a minute', async () => {
    const key = await make()
    const used = async () => (await prisma.api_keys.findFirstOrThrow()).last_used_at
    expect(await used()).toBeNull()
    await mcp(key)
    expect(Date.now() - Date.parse((await used())!)).toBeLessThan(10_000)
    const recent = new Date(Date.now() - 50_000).toISOString()
    await prisma.api_keys.updateMany({ data: { last_used_at: recent } })
    await mcp(key)
    expect(await used()).toBe(recent)
    await prisma.api_keys.updateMany({ data: { last_used_at: new Date(Date.now() - 61_000).toISOString() } })
    await mcp(key)
    expect((await used())! > recent).toBe(true)
})

test('a request at a foreign Host creates nothing, whatever a proxy header says', async () => {
    const refused = { success: false, error: expect.stringContaining('WEB_HOSTS') }
    for (const h of [{ host: 'evil.example:3000' }, { host: 'evil.example', 'x-forwarded-host': 'localhost' },
        { host: 'localhost', 'x-forwarded-host': 'box.example' }, { host: 'localhost', 'x-forwarded-host': 'localhost, box.example' }, {}] as Record<string, string>[]) {
        sent = h
        expect(await createClientKey('x', 'read')).toEqual(refused)
    }
    expect([await prisma.api_keys.count(), await prisma.audit_log.count()]).toEqual([0, 0])
    process.env.WEB_HOSTS = 'box.example'
    sent = { host: 'box.example:3000' }
    expect((await createClientKey('x', 'read')).success).toBe(true)
})

test('a bad name or scope creates nothing', async () => {
    for (const [name, scope] of [['', 'read'], ['  ', 'read'], ['a\nb', 'read'], ['x'.repeat(81), 'read'], [7, 'read'], ['x', 'admin'], ['x', undefined]]) {
        expect((await createClientKey(name as any, scope as any)).success).toBe(false)
    }
    expect(await prisma.api_keys.count()).toBe(0)
})

test('the first authorized MCP request ticks "Connect an AI client", with a read or .env key too', async () => {
    const ticked = async () => (await getSetupStatus()).steps.aiClient
    env(undefined, READ)
    await mcp('nope')
    expect(await ticked()).toBe(false)
    await mcp(READ)
    expect(await ticked()).toBe(true)
    const first = await prisma.app_settings.findUniqueOrThrow({ where: { key: AI_CLIENT_CONNECTED } })
    await mcp(READ)
    expect(await prisma.app_settings.findUnique({ where: { key: AI_CLIENT_CONNECTED } })).toEqual(first)
    await resetDb()
    const key = await make('read')
    await api(key) // not an AI client
    expect(await ticked()).toBe(false)
    await mcp(key)
    expect(await ticked()).toBe(true)
})

test('which Host may create a key: loopback in any spelling, and the names of WEB_HOSTS', () => {
    for (const h of ['localhost', 'localhost:3000', 'LocalHost:3000', 'localhost.:3000', '127.0.0.1', '127.0.0.1:8080', '127.1.2.3:3000',
        '[::1]', '[::1]:3000', '[0:0:0:0:0:0:0:1]:3000']) expect([h, mayCreateKeyAt(h, '')]).toEqual([h, true])
    for (const h of [null, '', 'evil.example', 'localhost.evil.example', '127.0.0.1.evil.example:3000', 'evil-localhost', '::1', '[::2]:3000',
        '0.0.0.0:3000', '10.0.0.5:3000', 'localhost:3000/x', 'evil.example#localhost', 'localhost@evil.example', 'localhost evil.example',
        'box:3000']) expect([h, mayCreateKeyAt(h, '')]).toEqual([h, false])
    const mine = 'Box.Example, 100.64.0.1:3000 [fd00::1]'
    for (const h of ['box.example:3000', 'BOX.EXAMPLE', '100.64.0.1:3000', '[FD00:0::1]:3000']) expect([h, mayCreateKeyAt(h, mine)]).toEqual([h, true])
    for (const h of ['evil.box.example', 'example', '100.64.0.2']) expect([h, mayCreateKeyAt(h, mine)]).toEqual([h, false])
    // A pattern is no name.
    for (const all of ['*', '*.example', ',', ' ']) expect(mayCreateKeyAt('evil.example', all)).toBe(false)
})
