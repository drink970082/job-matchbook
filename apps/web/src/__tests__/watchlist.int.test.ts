/**
 * Integration tests: watchlist server actions against a REAL throwaway SQLite.
 * Covers what the mocked unit tests can't — the (source, slug) unique constraint
 * and round-tripping list/add/remove through Prisma.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { addToWatchlist, getBoardChecks, getWatchlist, removeFromWatchlist } from '@/lib/watchlist-actions'
import { CHECKING_MS } from '@/lib/board-check'
import { prisma, resetDb } from '@/test-utils/db'
import { makeJobPosting, makeWatchlistRow } from '@/test-utils/factories'

beforeEach(resetDb)
afterAll(() => prisma.$disconnect())


test('add then list round-trips, ordered by name', async () => {
    await addToWatchlist({ source: 'lever', slug: 'globex', name: 'Globex' })
    await addToWatchlist({ source: 'greenhouse', slug: 'acme', name: 'Acme' })

    const { data, total } = await getWatchlist()
    expect(total).toBe(2)
    expect(data.map((c) => c.name)).toEqual(['Acme', 'Globex']) // name asc
})


test('rejects a duplicate (source, slug)', async () => {
    const first = await addToWatchlist({ source: 'ashby', slug: 'acme', name: 'Acme' })
    expect(first.success).toBe(true)

    const second = await addToWatchlist({ source: 'ashby', slug: 'acme', name: 'Acme Again' })
    expect(second.success).toBe(false)

    expect((await getWatchlist()).total).toBe(1)
})


test('the same slug on a different source is allowed', async () => {
    await addToWatchlist({ source: 'greenhouse', slug: 'acme', name: 'Acme GH' })
    const other = await addToWatchlist({ source: 'lever', slug: 'acme', name: 'Acme Lever' })
    expect(other.success).toBe(true)
    expect((await getWatchlist()).total).toBe(2)
})


// #413: the URL rule judges what is pasted, never what is stored.
test('a board stored under an older URL rule is still listed and can be removed', async () => {
    const { id } = await prisma.watchlist.create({ data: makeWatchlistRow({ source: 'smartrecruiters', slug: 'oneclick-ui' }) })
    expect(await addToWatchlist({ url: 'https://careers.smartrecruiters.com/oneclick-ui', name: 'X' })).toMatchObject({ success: false })
    expect((await getWatchlist()).data).toMatchObject([{ id, source: 'smartrecruiters', slug: 'oneclick-ui' }])
    expect((await removeFromWatchlist(id)).success).toBe(true)
})


test('remove deletes the row', async () => {
    const created = await prisma.watchlist.create({ data: makeWatchlistRow() })
    const res = await removeFromWatchlist(created.id)
    expect(res.success).toBe(true)
    expect((await getWatchlist()).total).toBe(0)
})


test('unknown source is rejected and nothing is written', async () => {
    const res = await addToWatchlist({ source: 'indeed', slug: 'x', name: 'X' })
    expect(res.success).toBe(false)
    expect((await getWatchlist()).total).toBe(0)
})

test('getWatchlist counts each board\'s postings fetched in the last 30 days', async () => {
    await prisma.watchlist.create({ data: { source: 'greenhouse', slug: 'acme', name: 'Acme', created_at: 'x' } })
    await prisma.watchlist.create({ data: { source: 'lever', slug: 'quiet', name: 'Quiet', created_at: 'x' } })
    const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString()
    for (const [i, slug, src, at] of [[1, 'acme', 'greenhouse', ago(1)], [2, 'acme', 'greenhouse', ago(29)],
        [3, 'acme', 'greenhouse', ago(31)], [4, 'acme', 'lever', ago(1)]] as const) {
        await prisma.job_postings.create({ data: makeJobPosting({ external_id: `w${i}`, source: src, company_slug: slug, created_at: at }) })
    }
    const { data } = await getWatchlist()
    expect(data.map((c) => [c.slug, c.postings_30d])).toEqual([['acme', 2], ['quiet', 0]])
})

// #231: each board's last-pass record, case by case from the fixture MCP list_sources
// reads too (apps/worker/tests/fixtures/board-health-cases.json).
type HealthCase = { name: string; health: string; source?: string; has_postings?: boolean; row: Record<string, string | number | null> }
const HEALTH_CASES: HealthCase[] = JSON.parse(readFileSync(
    path.join(__dirname, '../../../worker/tests/fixtures/board-health-cases.json'), 'utf8')).cases

test('getWatchlist returns the last-pass health of each board, as MCP does', async () => {
    for (const [i, c] of HEALTH_CASES.entries()) {
        await prisma.watchlist.create({ data: makeWatchlistRow({ slug: `b${i}`, name: `${String(i).padStart(2, "0")} ${c.name}`,
            ...(c.source && { source: c.source }), ...c.row }) })
        // Older than the 30 days postings_30d counts: any stored posting of the board will do.
        if (c.has_postings) await prisma.job_postings.create({ data: makeJobPosting({
            external_id: `h${i}`, source: c.source, company_slug: `b${i}`, created_at: '2026-01-01T00:00:00.000Z' }) })
    }
    const cols = Object.keys(HEALTH_CASES[0].row)
    const { data } = await getWatchlist()
    expect(data.map((r: any) => ({ ...Object.fromEntries(cols.map((k) => [k, r[k]])), health: r.health })))
        .toEqual(HEALTH_CASES.map((c) => ({ ...c.row, health: c.health })))
})

test('a board just added is never fetched until a worker pass records it', async () => {
    await addToWatchlist({ source: 'greenhouse', slug: 'new', name: 'New' })
    const { data } = await getWatchlist()
    expect([data[0].health, data[0].last_fetched_at]).toEqual(['never_fetched', null])
})

test('a dry run validates and resolves without adding', async () => {
    const res = await addToWatchlist({ url: 'https://jobs.lever.co/acme', name: 'Acme', dryRun: true })
    expect(res).toEqual({ success: true, data: { source: 'lever', slug: 'acme', name: 'Acme', recipe: null } })
    expect(await prisma.watchlist.count()).toBe(0)
    expect(await prisma.audit_log.count()).toBe(0)
    await addToWatchlist({ source: 'lever', slug: 'acme', name: 'Acme' })
    const dup = await addToWatchlist({ source: 'lever', slug: 'acme', name: 'Acme', dryRun: true })
    expect(dup).toEqual({ success: false, error: 'lever/acme is already on the watchlist' })
})

describe('the board check of a web add (#415)', () => {
    const add = async (slug = 'acme') => (await addToWatchlist({ url: `https://jobs.lever.co/${slug}`, name: slug, check: true }) as any).data.id as number
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
    // Move an add and its check into the past.
    const age = async (id: number, ms: number) => {
        const { created_at } = await prisma.watchlist.findUniqueOrThrow({ where: { id } })
        await prisma.watchlist.update({ where: { id }, data: { created_at: ago(ms) } })
        await prisma.board_checks.updateMany({ where: { requested_at: created_at }, data: { requested_at: ago(ms) } })
    }
    beforeEach(() => jest.useFakeTimers({ now: new Date('2026-06-01T00:00:00.000Z'), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'performance'] }))
    afterEach(() => jest.useRealTimers())

    test('reads checking, then what the worker answered, until a pass fetched the board', async () => {
        const id = await add()
        expect(await getBoardChecks()).toEqual({ [id]: { state: 'checking' } })
        const at = new Date().toISOString()
        await prisma.board_checks.updateMany({ data: { claimed_at: at, finished_at: at } })
        expect(await getBoardChecks()).toEqual({ [id]: { state: 'lists_postings' } })
        await prisma.board_checks.updateMany({ data: { reason: 'board lists no postings' } })
        expect(await getBoardChecks()).toEqual({ [id]: { state: 'refused', reason: 'board lists no postings' } })
        expect((await getWatchlist()).total).toBe(1)
        await prisma.watchlist.update({ where: { id }, data: { last_fetch_status: 'ok' } })
        expect(await getBoardChecks()).toEqual({})
    })

    test('no answer reads as not checked, and a check the worker took gets the time again', async () => {
        const id = await add()
        await age(id, CHECKING_MS - 1000)
        expect(await getBoardChecks()).toEqual({ [id]: { state: 'checking' } })
        await age(id, CHECKING_MS + 1000)
        expect(await getBoardChecks()).toEqual({ [id]: { state: 'not_checked' } })
        await prisma.board_checks.updateMany({ data: { claimed_at: ago(1000) } })
        expect(await getBoardChecks()).toEqual({ [id]: { state: 'checking' } })
        await prisma.board_checks.updateMany({ data: { claimed_at: ago(CHECKING_MS + 1000) } })
        expect(await getBoardChecks()).toEqual({ [id]: { state: 'not_checked' } })
    })

    test('a board removed and added again does not show the older answer', async () => {
        const first = await add()
        await prisma.board_checks.updateMany({ data: { finished_at: ago(0), reason: 'old' } })
        await removeFromWatchlist(first)
        expect(await getBoardChecks()).toEqual({})
        jest.advanceTimersByTime(1)
        const second = await add()
        expect(await getBoardChecks()).toEqual({ [second]: { state: 'checking' } })
    })

    test('only a web add of a board the worker can check asks for one', async () => {
        const recipe = JSON.stringify({ url: 'https://boards.example.com/api/jobs', item_path: 'jobs', fields: { title: 'title', external_id: 'id' } })
        expect((await addToWatchlist({ source: 'custom', slug: 'acme', name: 'Acme', recipe, check: true })).success).toBe(true)
        await addToWatchlist({ source: 'lever', slug: 'beta', name: 'Beta' }, 'mcp')
        expect(await prisma.board_checks.count()).toBe(0)
        expect(await getBoardChecks()).toEqual({})
    })

    test('the add stands when the check cannot be asked for', async () => {
        const log = jest.spyOn(console, 'error').mockImplementation(() => {})
        await prisma.$executeRawUnsafe('CREATE TRIGGER no_checks BEFORE INSERT ON board_checks BEGIN SELECT RAISE(ABORT, \'no\'); END')
        try {
            await add()
            expect(log).toHaveBeenCalledWith('board check not requested:', expect.anything())
        } finally {
            await prisma.$executeRawUnsafe('DROP TRIGGER no_checks')
            log.mockRestore()
        }
        expect((await getWatchlist()).data).toMatchObject([{ slug: 'acme', health: 'never_fetched' }])
    })
})
