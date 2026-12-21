/**
 * The key-scoped loopback write API: POST /api/v1/watchlist, its one route. The handler is
 * called directly against the throwaway integration DB; it wraps addToWatchlist, so these
 * tests pin the auth contract and that the API and the UI share one validation path.
 */
import { POST as addWatch } from '@/app/api/v1/watchlist/route'
import { addToWatchlist, removeFromWatchlist } from '@/lib/watchlist-actions'
import { getActivityTimeline } from '@/lib/audit-actions'
import { prisma, resetDb } from '@/test-utils/db'

const READ = 'read-key-0123456789'
const RW = 'rw-key-0123456789'

function req(body: unknown, key?: string) {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (key) headers.authorization = `Bearer ${key}`
    return new Request('http://127.0.0.1:3000/api/v1/watchlist', { method: 'POST', headers, body: JSON.stringify(body) })
}

beforeEach(async () => {
    await resetDb()
    process.env.ATS_API_KEY_READ = READ
    process.env.ATS_API_KEY_READ_WRITE = RW
})
afterAll(() => prisma.$disconnect())

const BOARD = { source: 'greenhouse', slug: 'acme', name: 'Acme' }

test('no key configured -> 503, the API is disabled rather than open', async () => {
    delete process.env.ATS_API_KEY_READ
    process.env.ATS_API_KEY_READ_WRITE = ''
    const res = await addWatch(req(BOARD, RW))
    expect(res.status).toBe(503)
    expect(await prisma.watchlist.count()).toBe(0)
})

test('missing or wrong bearer -> 401', async () => {
    expect((await addWatch(req(BOARD))).status).toBe(401)
    expect((await addWatch(req(BOARD, 'nope'))).status).toBe(401)
    expect(await prisma.watchlist.count()).toBe(0)
})

test('read key on a write -> 403', async () => {
    expect((await addWatch(req(BOARD, READ))).status).toBe(403)
    expect(await prisma.watchlist.count()).toBe(0)
})

test('a body that is not a JSON object -> 400', async () => {
    for (const body of ['{not json', '[]', 'null']) {
        const res = await addWatch(new Request('http://127.0.0.1:3000/api/v1/watchlist', {
            method: 'POST', headers: { authorization: `Bearer ${RW}` }, body,
        }))
        expect([res.status, (await res.json()).error]).toEqual([400, 'Body must be a JSON object'])
    }
})

test('watchlist add and remove are audited with the full row and actor=mcp', async () => {
    const res = await addWatch(req(BOARD, RW))
    expect(res.status).toBe(200)
    const row = await prisma.watchlist.findFirstOrThrow()
    expect(await removeFromWatchlist(row.id, 'mcp')).toEqual({ success: true, data: row, change: expect.any(Number) })
    expect(await prisma.watchlist.count()).toBe(0)
    const log = await prisma.audit_log.findMany({ orderBy: { id: 'asc' } })
    expect(log.map((l) => [l.actor, l.action, l.entity, l.entity_id])).toEqual([
        ['mcp', 'add', 'watchlist', row.id],
        ['mcp', 'remove', 'watchlist', row.id],
    ])
    expect(JSON.parse(log[1].payload)).toEqual(row)
})

test('an invalid slug is rejected with the UI message and nothing is audited', async () => {
    const res = await addWatch(req({ source: 'greenhouse', slug: 'evil.com/@x', name: 'X' }, RW))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('slug contains invalid characters')
    expect(await prisma.audit_log.count()).toBe(0)
})

test('a watchlist dry run returns the resolved board and adds nothing (#231)', async () => {
    const res = await addWatch(req({ url: 'https://boards.greenhouse.io/acme', name: 'Acme', dry_run: true }, RW))
    expect(res.status).toBe(200)
    expect((await res.json()).data).toEqual({ source: 'greenhouse', slug: 'acme', name: 'Acme', recipe: null })
    expect(await prisma.watchlist.count()).toBe(0)
    const bad = await addWatch(req({ source: 'greenhouse', slug: 'acme', name: 'Acme', dry_run: 'yes' }, RW))
    expect(bad.status).toBe(400)
    expect(await prisma.watchlist.count()).toBe(0)
})

test('removing a missing watchlist row is refused and nothing is audited', async () => {
    expect(await removeFromWatchlist(99, 'mcp')).toEqual({ success: false, error: 'Watchlist entry 99 not found' })
    expect(await prisma.audit_log.count()).toBe(0)
})

test('UI watchlist writes are audited as web, newest first in the activity list', async () => {
    const added = await addToWatchlist({ source: 'lever', slug: 'beta', name: 'Beta' })
    expect(added.success).toBe(true)
    await removeFromWatchlist((added as { data: { id: number } }).data.id)
    const { items } = await getActivityTimeline()
    expect(items.map((a) => [a.actor, a.text])).toEqual([
        ['web', 'Removed board Beta'],
        ['web', 'Added board Beta'],
    ])
    expect(await addToWatchlist({ source: 'lever', slug: 'x', name: 'X' }, 'root' as any))
        .toEqual({ success: false, error: 'Invalid actor' })
})

test('watchlist add by careers URL resolves through the shared resolver (#208)', async () => {
    const res = await addWatch(req({ url: 'https://relx.wd3.myworkdayjobs.com/en-US/relx/job/X_R1', name: 'RELX' }, RW))
    expect(res.status).toBe(200)
    expect(await prisma.watchlist.findFirstOrThrow()).toMatchObject({ source: 'workday', slug: 'relx/wd3/relx', name: 'RELX' })
    const custom = await addWatch(req({ url: 'https://www.acme.com/careers', name: 'Acme' }, RW))
    expect(custom.status).toBe(400)
    expect((await custom.json()).error).toMatch(/custom recipe.*onboard-board skill/)
    const both = await addWatch(req({ url: 'https://jobs.lever.co/x', source: 'lever', slug: 'x', name: 'X' }, RW))
    expect(both.status).toBe(400)
})

test('adding a browser board warns unless the latest pass recorded browser sources on (#233)', async () => {
    const recipe = JSON.stringify({ url: 'https://careers.example.com', item: 'li',
        fields: { title: 'a', external_id: 'a@href' } })
    const add = async (slug: string, extra: object = {}) =>
        (await (await addWatch(req({ source: 'browser', slug, name: 'Acme', recipe, ...extra }, RW))).json()).data
    const pass = (started_at: string, config_json: string) =>
        prisma.pass_records.create({ data: { started_at, status: 'ok', config_json, counts_json: '{}' } })

    expect((await add('none')).warning).toMatch(/or none has run: the worker skips this board unless browser sources are on/)
    await pass('2026-11-02T00:00:00.000Z', '{"browser_sources":true}')
    await pass('2026-11-01T00:00:00.000Z', '{"browser_sources":false}')  // an older pass, higher id
    expect(await add('on')).not.toHaveProperty('warning')
    await pass('2026-11-03T00:00:00.000Z', 'not json')
    expect((await add('unknown')).warning).toMatch(/latest worker pass did not record/)
    await pass('2026-11-04T00:00:00.000Z', '{"browser_sources":false}')
    expect((await add('off', { dry_run: true })).warning).toMatch(/were off in the latest worker pass/)
    expect((await add('off')).warning).toMatch(/were off in the latest worker pass/)
    expect(await prisma.watchlist.count()).toBe(4)            // warned, never refused
    // Every other source is fetched whatever the flag says; the audit row holds the row alone.
    const known = (await (await addWatch(req({ source: 'lever', slug: 'acme', name: 'Acme' }, RW))).json()).data
    expect(known).not.toHaveProperty('warning')
    for (const a of await prisma.audit_log.findMany()) expect(a.payload).not.toContain('warning')
})

test('watchlist add validates a recipe against the recipe schema (#238)', async () => {
    const recipe = { url: 'https://boards.example.com/api/jobs', item_path: 'jobs', fields: { title: 'title', external_id: 'id' } }
    const add = (r: object) => addWatch(req({ source: 'custom', slug: 'acme', name: 'Acme', recipe: JSON.stringify(r) }, RW))
    const typo = await add({ ...recipe, item_path: undefined, item_pth: 'jobs' })
    expect(typo.status).toBe(400)
    expect((await typo.json()).error).toMatch(/invalid custom recipe: .*item_pth/)
    expect(await prisma.watchlist.count()).toBe(0)
    expect((await add(recipe)).status).toBe(200)
})

test('an unexpected failure is a 500 with a fixed message; the driver text stays in the server log', async () => {
    const boom = new Error('Invalid `prisma.findFirst()` invocation: /data/applications.db Error code 14')
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
        for (const fail of [
            () => jest.spyOn(prisma.watchlist, 'findFirst').mockRejectedValueOnce(boom),
            () => jest.spyOn(prisma, '$transaction').mockRejectedValueOnce(boom),
        ]) {
            const spy = fail()
            const res = await addWatch(req(BOARD, RW))
            expect(spy).toHaveBeenCalled()
            spy.mockRestore()
            expect([res.status, await res.json()]).toEqual([500, { error: 'ATS web failed; see the web server log' }])
        }
        expect(errors.mock.calls.flat().join(' ')).toContain('/data/applications.db')
    } finally {
        errors.mockRestore()
    }
    // A refusal the route makes on purpose keeps its 400 and its text.
    const bad = await addWatch(req({ ...BOARD, slug: 1 }, RW))
    expect([bad.status, (await bad.json()).error]).toEqual([400, 'slug must be a string'])
    expect(await prisma.watchlist.count()).toBe(0)
})

test('a guessed Phenom address is not added without a passing board check (#558)', async () => {
    const res = await addWatch(req({ url: 'https://careers.acme.com/jobs?domain=acme.com', name: 'Acme' }, RW))
    expect([res.status, (await res.json()).error]).toEqual([400, expect.stringContaining('has not passed a board check')])
    expect(await prisma.watchlist.count()).toBe(0)
})
