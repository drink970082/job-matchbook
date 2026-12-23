/**
 * Integration tests: watchlist server actions against a REAL throwaway SQLite.
 * Covers what the mocked unit tests can't — the (source, slug) unique constraint
 * and round-tripping list/add/remove through Prisma.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { addToWatchlist, editBoard, getBoardCheck, getWatchlist, putBackBoard, removeFromWatchlist, requestBoardCheck } from '@/lib/watchlist-actions'
import { boardCheckTiming } from '@/lib/board-check'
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


test('an Oracle career site is added from its URL (#581)', async () => {
    const res = await addToWatchlist({ url: 'https://acme.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001', name: 'Acme' })
    expect(res.success).toBe(true)
    expect((await getWatchlist()).data).toMatchObject([{ source: 'oracle', slug: 'acme.fa.oraclecloud.com/CX_1001' }])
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

test('a board says whether its postings can carry a posted date, a recipe board by its recipe (#557)', async () => {
    const recipe = (fields: object, detail?: object) => JSON.stringify({ url: 'https://acme.test', fields, ...(detail && { detail: { fields: detail } }) })
    const boards = [['greenhouse', null, true], ['smartrecruiters', null, true], ['icims', null, false], ['pinpoint', null, false],
        ['custom', recipe({ posted_at: 'date' }), true], ['custom', recipe({ title: 't' }, { posted_at: 'date' }), true],
        ['browser', recipe({ title: 't' }, { description: 'd' }), false], ['custom', 'not json', false]] as const
    for (const [i, [source, r]] of boards.entries()) await prisma.watchlist.create({ data: makeWatchlistRow({ source, slug: `b${i}`, name: `b${i}`, recipe: r }) })
    expect((await getWatchlist()).data.map((b) => b.posted_dates)).toEqual(boards.map((b) => b[2]))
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

describe('the board check before a web add (#558)', () => {
    const board = { url: 'https://jobs.lever.co/acme', name: 'Acme' }

    test('asks the worker, adds nothing, and gives its answer when there is one', async () => {
        const { data } = await requestBoardCheck(board) as { data: { check: number } }
        expect(await getBoardCheck(data.check)).toBeNull()
        const at = new Date().toISOString()
        await prisma.board_checks.update({ where: { id: data.check }, data: { claimed_at: at, finished_at: at, reason: 'board lists no postings' } })
        expect(await getBoardCheck(data.check)).toEqual({ reason: 'board lists no postings' })
        await prisma.board_checks.update({ where: { id: data.check }, data: { reason: null } })
        expect(await getBoardCheck(data.check)).toEqual({ reason: null })
        expect((await getWatchlist()).total).toBe(0)
    })

    test('no answer in time is a reason, and tells a worker that took it from none', async () => {
        const { data } = await requestBoardCheck(board) as { data: { check: number } }
        const old = new Date(Date.now() - boardCheckTiming.waitMs - 1000).toISOString()
        await prisma.board_checks.update({ where: { id: data.check }, data: { requested_at: old } })
        expect((await getBoardCheck(data.check))?.reason).toContain('its daemon may not be running')
        await prisma.board_checks.update({ where: { id: data.check }, data: { claimed_at: old } })
        expect((await getBoardCheck(data.check))?.reason).toContain('did not finish')
        expect((await getBoardCheck(9999))?.reason).toContain('did not answer')
    })

    test('a board an add would refuse is not checked', async () => {
        await addToWatchlist(board)
        expect(await requestBoardCheck(board)).toEqual({ success: false, error: 'lever/acme is already on the watchlist' })
        expect((await requestBoardCheck({ ...board, url: 'https://www.acme.com/about' })).success).toBe(false)
        expect(await prisma.board_checks.count()).toBe(0)
    })
})

// A finished check of a board, as the worker leaves it.
const checked = (source: string, slug: string, reason: string | null, ago = 0) => {
    const at = new Date(Date.now() - ago).toISOString()
    return prisma.board_checks.create({ data: { source, slug, name: 'N', requested_at: at, claimed_at: at, finished_at: at, reason } })
}

describe('a guessed board needs a passing check, whoever calls the action (#558)', () => {
    const guess = { url: 'https://careers.acme.com/jobs', name: 'Acme' }
    const slug = 'careers.acme.com/acme.com'

    test('an add without one is refused: none, a refused one, one of another board, an old one, or one a refusal followed', async () => {
        const refused = async () => expect(await addToWatchlist(guess)).toEqual({ success: false, error: expect.stringContaining('has not passed a board check') })
        await refused()
        await checked('phenom', 'careers.other.com/other.com', null)
        await checked('phenom', slug, null, 2 * 3_600_000)
        await refused()
        await checked('phenom', slug, null)
        await checked('phenom', slug, 'board not found (HTTP 404)')
        await refused()
        expect((await getWatchlist()).total).toBe(0)
        await checked('phenom', slug, null)
        expect((await addToWatchlist(guess)).success).toBe(true)
        expect((await getWatchlist()).data).toMatchObject([{ source: 'phenom', slug }])
    })

    test('a changed address too', async () => {
        const { id } = await prisma.watchlist.create({ data: makeWatchlistRow({ source: 'lever', slug: 'acme', name: 'Acme' }) })
        const address = { url: guess.url, from: { source: 'lever', slug: 'acme' } }
        expect(await editBoard(id, { address })).toEqual({ success: false, error: expect.stringContaining('has not passed a board check') })
        await checked('phenom', slug, null)
        expect((await editBoard(id, { address })).success).toBe(true)
        expect((await getWatchlist()).data).toMatchObject([{ source: 'phenom', slug, name: 'Acme' }])
    })

    test('an address that names its Phenom domain is no guess', async () => {
        expect((await addToWatchlist({ url: 'https://careers.acme.com/api/pcsx/search?domain=acme.com', name: 'Acme' })).success).toBe(true)
    })
})

test('two adds of one board at once: the second reads as a duplicate, not as a failure (#558)', async () => {
    const add = () => addToWatchlist({ source: 'lever', slug: 'acme', name: 'Acme' })
    const find = jest.spyOn(prisma.watchlist, 'findFirst').mockResolvedValue(null)  // both looked before either wrote
    try {
        expect((await add()).success).toBe(true)
        expect(await add()).toEqual({ success: false, error: 'lever/acme is already on the watchlist' })
    } finally {
        find.mockRestore()
    }
    expect([(await getWatchlist()).total, await prisma.audit_log.count()]).toEqual([1, 1])
})

const RECIPE = JSON.stringify({ url: 'https://boards.example.com/api/jobs', item_path: 'jobs', fields: { title: 'title', external_id: 'id' } })

const BROWSER_RECIPE = JSON.stringify({ url: 'https://careers.example.com', item: 'li', fields: { title: 'a', external_id: 'a@href' } })

describe('putting a removed board back (#558)', () => {
    test('restores it as it was, recipe included, and audits the add', async () => {
        const added = await addToWatchlist({ source: 'custom', slug: 'acme', name: 'Acme', recipe: RECIPE }) as any
        const { change } = await removeFromWatchlist(added.data.id, 'mcp') as { change: number }
        expect((await putBackBoard(change)).success).toBe(true)
        expect(await prisma.watchlist.findMany()).toMatchObject([{ source: 'custom', slug: 'acme', name: 'Acme', recipe: RECIPE, last_fetch_status: null }])
        expect((await prisma.audit_log.findMany({ orderBy: { id: 'asc' } })).map((r) => [r.actor, r.action])).toEqual([['web', 'add'], ['mcp', 'remove'], ['web', 'add']])
        expect(await putBackBoard(change)).toEqual({ success: false, error: 'custom/acme is already on the watchlist' })
    })

    test('warns when browser sources are off, as an add does', async () => {
        const { change } = await removeFromWatchlist((await prisma.watchlist.create({ data: makeWatchlistRow({ source: 'browser', slug: 'acme',
            recipe: BROWSER_RECIPE }) })).id) as { change: number }
        expect(await putBackBoard(change)).toMatchObject({ success: true, data: { warning: expect.stringContaining('browser sources') } })
    })

    test('takes a slug that today\'s rule refuses, for it was stored before', async () => {
        const { id } = await prisma.watchlist.create({ data: makeWatchlistRow({ source: 'icims', slug: 'careers.acme', name: 'Acme' }) })
        expect((await addToWatchlist({ source: 'icims', slug: 'careers.other', name: 'X' })).success).toBe(false)
        const { change } = await removeFromWatchlist(id) as { change: number }
        expect((await putBackBoard(change)).success).toBe(true)
        expect((await getWatchlist()).data).toMatchObject([{ source: 'icims', slug: 'careers.acme' }])
    })

    test('a board put back starts with no health of before (#556)', async () => {
        const { id } = await prisma.watchlist.create({ data: makeWatchlistRow({ last_fetch_status: 'http_404', last_ok_at: 'w', last_cut: 2, ever_listed: 1 }) })
        const { change } = await removeFromWatchlist(id)
        expect((await putBackBoard(change!)).success).toBe(true)
        expect((await getWatchlist()).data).toMatchObject([{ health: 'never_fetched', last_ok_at: null, last_cut: null, ever_listed: null }])
    })

    test('takes a row an earlier version wrote, and refuses one that removed no board', async () => {
        const write = (entity: string, action: string, payload: string) => prisma.audit_log.create({ data: { at: 'x', actor: 'web', action, entity, entity_id: 1, payload } })
        const old = await write('watched_companies', 'remove', '{"source":"lever","slug":"old","name":"Old","recipe":null,"last_kept":3}')
        expect((await putBackBoard(old.id)).success).toBe(true)
        for (const row of [await write('watchlist', 'add', '{"source":"lever","slug":"x","name":"X"}'), await write('applications', 'remove', '{}'), await write('watchlist', 'remove', 'not json')]) {
            expect((await putBackBoard(row.id)).success).toBe(false)
        }
        expect((await putBackBoard(9999)).success).toBe(false)
        expect((await getWatchlist()).data.map((b) => b.slug)).toEqual(['old'])
    })
})

describe('editing a board (#558)', () => {
    const fetched = { last_fetched_at: 'x', last_fetch_status: 'http_404', last_fetched: 3, last_stored: 2, last_new: 1, last_bodyless: 0, last_detail_failed: 0, last_desc_median: 9,
        last_dropped_title: 4, last_dropped_age: 3, last_cut: 2, last_inactive: 1, last_ok_at: 'w', ever_listed: 1 }
    const to = (url: string, source: string, slug: string) => ({ url, from: { source, slug } })

    // Only the web's half: which board a stored posting belongs to afterwards is the worker's (#549).
    test('a new address keeps the row, clears its last pass, and writes to no stored posting', async () => {
        const { id } = await prisma.watchlist.create({ data: makeWatchlistRow({ source: 'greenhouse', slug: 'acme', name: 'Acme', ...fetched }) })
        const posting = await prisma.job_postings.create({ data: makeJobPosting({ source: 'greenhouse', company_slug: 'acme', company_name: 'Acme' }) })
        expect((await editBoard(id, { name: 'Acme Labs', address: to('https://jobs.lever.co/acme-labs', 'greenhouse', 'acme') })).success).toBe(true)
        expect((await getWatchlist()).data).toMatchObject([{ id, source: 'lever', slug: 'acme-labs', name: 'Acme Labs', health: 'never_fetched', postings_30d: 0,
            ...Object.fromEntries(Object.keys(fetched).map((k) => [k, null])) }])
        expect(await prisma.job_postings.findMany()).toEqual([posting])
        const audit = await prisma.audit_log.findFirstOrThrow()
        expect([audit.action, audit.entity_id]).toEqual(['update', id])
        expect(JSON.parse(audit.payload)).toMatchObject({ before: { source: 'greenhouse', slug: 'acme' }, after: { source: 'lever', slug: 'acme-labs' } })
    })

    test('a new name alone keeps the address and the last pass; no change writes nothing', async () => {
        const { id } = await prisma.watchlist.create({ data: makeWatchlistRow({ source: 'custom', slug: 'acme', name: 'Acme', recipe: RECIPE, ...fetched }) })
        await editBoard(id, { name: 'Acme' })
        await editBoard(id, {})
        expect(await prisma.audit_log.count()).toBe(0)
        expect((await editBoard(id, { name: ' Acme Labs ' })).success).toBe(true)
        expect(await prisma.watchlist.findMany()).toMatchObject([{ name: 'Acme Labs', recipe: RECIPE, ...fetched }])
        expect((await editBoard(id, { name: '  ' })).success).toBe(false)
    })

    test('a page opened before the address changed elsewhere renames the board and never takes the change back', async () => {
        const { id } = await prisma.watchlist.create({ data: makeWatchlistRow({ source: 'lever', slug: 'old', name: 'Acme' }) })
        await editBoard(id, { address: to('https://jobs.lever.co/new', 'lever', 'old') })
        expect((await editBoard(id, { name: 'Acme Labs' })).success).toBe(true)
        expect(await editBoard(id, { address: to('https://jobs.lever.co/third', 'lever', 'old') }))
            .toEqual({ success: false, error: expect.stringContaining('changed meanwhile, to lever/new') })
        expect((await getWatchlist()).data).toMatchObject([{ slug: 'new', name: 'Acme Labs' }])
    })

    test('a stored slug that today\'s rule refuses can still be renamed', async () => {
        const { id } = await prisma.watchlist.create({ data: makeWatchlistRow({ source: 'icims', slug: 'careers.acme', name: 'Acme' }) })
        expect((await editBoard(id, { name: 'Acme Labs' })).success).toBe(true)
        expect((await getWatchlist()).data).toMatchObject([{ slug: 'careers.acme', name: 'Acme Labs' }])
    })

    test('refuses an address on the list, one it cannot read, a recipe board\'s, and a board that is gone', async () => {
        const { id } = await prisma.watchlist.create({ data: makeWatchlistRow({ source: 'lever', slug: 'a' }) })
        await prisma.watchlist.create({ data: makeWatchlistRow({ source: 'lever', slug: 'b' }) })
        const custom = await prisma.watchlist.create({ data: makeWatchlistRow({ source: 'custom', slug: 'c', recipe: RECIPE }) })
        const before = await prisma.watchlist.findMany()
        for (const [row, url, source, slug, error] of [[id, 'https://jobs.lever.co/b', 'lever', 'a', 'already on the watchlist'],
            [id, 'https://www.acme.com/about', 'lever', 'a', 'custom recipe'], [custom.id, 'https://jobs.lever.co/x', 'custom', 'c', 'in the recipe'],
            [9999, 'https://jobs.lever.co/x', 'lever', 'a', 'not found']] as const) {
            expect(await editBoard(row, { address: to(url, source, slug) })).toEqual({ success: false, error: expect.stringContaining(error) })
        }
        // The other board came between the look and the write: the unique index says so.
        const race = jest.spyOn(prisma, '$transaction').mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }))
        expect(await editBoard(id, { address: to('https://jobs.lever.co/z', 'lever', 'a') })).toEqual({ success: false, error: 'lever/z is already on the watchlist' })
        race.mockRestore()
        expect(await prisma.watchlist.findMany()).toEqual(before)
        expect(await prisma.audit_log.count()).toBe(0)
    })
})
