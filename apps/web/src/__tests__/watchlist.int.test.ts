/**
 * Integration tests: watchlist server actions against a REAL throwaway SQLite.
 * Covers what the mocked unit tests can't — the (source, slug) unique constraint
 * and round-tripping list/add/remove through Prisma.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { addToWatchlist, getWatchlist, removeFromWatchlist } from '@/lib/watchlist-actions'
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
type HealthCase = { name: string; health: string; row: Record<string, string | number | null> }
const HEALTH_CASES: HealthCase[] = JSON.parse(readFileSync(
    path.join(__dirname, '../../../worker/tests/fixtures/board-health-cases.json'), 'utf8')).cases

test('getWatchlist returns the last-pass health of each board, as MCP does', async () => {
    for (const [i, c] of HEALTH_CASES.entries()) {
        await prisma.watchlist.create({ data: makeWatchlistRow({ slug: `b${i}`, name: `${String(i).padStart(2, "0")} ${c.name}`, ...c.row }) })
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
