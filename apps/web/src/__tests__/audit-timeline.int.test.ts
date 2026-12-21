/** The Activity timeline (lib/audit-actions.ts): the audit log alone, newest first, a line for every kind of row. */
import { getActivityTimeline } from '@/lib/audit-actions'
import { cutJob, rescueJob, undoOverride } from '@/lib/job-actions'
import { historyDay } from '@/lib/utils'
import { prisma, resetDb } from '@/test-utils/db'
import { makeApplication, makeJobPosting, makeStatusHistory } from '@/test-utils/factories'

beforeEach(resetDb)
afterAll(() => prisma.$disconnect())

const AT = '2026-12-01T10:00:00.000Z'
const write = (entity: string, action: string, payload: unknown, entity_id = 7, at = AT) => prisma.audit_log.create({ data: {
    at, actor: 'web', action, entity, entity_id, payload: typeof payload === 'string' ? payload : JSON.stringify(payload) } })
const APP = { id: 7, company_name: 'Acme', job_title: 'Engineer', date_applied: '2026-11-30' }
const changed = (after: object) => ({ before: { ...after }, after })

const KINDS: [entity: string, action: string, payload: unknown, text: string, day?: string][] = [
    ['applications', 'add', APP, 'Applied to Acme - Engineer', '2026-11-30'],
    ['applications', 'status', { ...changed(APP), history: { status: 'Offer', timestamp: '2026-11-20T12:00:00.000Z' } }, 'Acme - Engineer -> Offer', '2026-11-20T12:00:00.000Z'],
    // The day the change was recorded for (#478) wins over the stamp.
    ['applications', 'status', { ...changed(APP), history: { status: 'Offer', timestamp: AT }, day: '2026-12-02' }, 'Acme - Engineer -> Offer', '2026-12-02'],
    // With no date asked for, the day is the server's, which the reader's zone may not share: the instant stands.
    ['applications', 'status', { ...changed(APP), history: { status: 'Offer', timestamp: AT }, day: historyDay(AT) }, 'Acme - Engineer -> Offer', AT],
    // A chosen day stays, also when it is the day of the write here.
    ['applications', 'status', { ...changed(APP), history: { status: 'Offer', timestamp: '2026-12-01T12:00:00.000Z' }, day: '2026-12-01' }, 'Acme - Engineer -> Offer', '2026-12-01'],
    ['applications', 'update', changed(APP), 'Edited Acme - Engineer'],
    ['applications', 'remove', { ...APP, status_history: [] }, 'Deleted the application Acme - Engineer'],
    ['applications', 'link', { ...APP, job_posting: { id: 1 } }, 'Linked Acme - Engineer to its posting'],
    ['applications', 'unlink', { ...APP, job_posting: { id: 1 } }, 'Unlinked Acme - Engineer from its posting'],
    ['applications', 'remove_history', { ...changed(APP), removed: { status: 'Offer' } }, 'Removed Offer from the history of Acme - Engineer'],
    ['watchlist', 'add', { name: 'Stripe', source: 'greenhouse', slug: 'stripe' }, 'Added board Stripe'],
    ['watchlist', 'update', { before: { name: 'Acme', source: 'lever', slug: 'a' }, after: { name: 'Acme', source: 'ashby', slug: 'b' } }, 'Changed board Acme: lever/a -> ashby/b'],
    ['watchlist', 'update', { before: { name: 'Acme', source: 'lever', slug: 'a' }, after: { name: 'Acme Labs', source: 'lever', slug: 'a' } }, 'Renamed board Acme to Acme Labs'],
    ['overrides', 'add', { decision: 'cut' }, 'Cut posting 7 (no longer stored)'],
    ['overrides', 'update', { before: { decision: 'cut' }, after: { decision: 'kept' } }, 'Kept posting 7 (no longer stored)'],
    ['overrides', 'remove', { decision: 'kept' }, 'Took back the decision to keep posting 7 (no longer stored)'],
    ['candidate_profile', 'add', { version: 1 }, 'Updated the candidate profile'],
    ['candidate_profile', 'update', changed({ version: 3 }), 'Updated the candidate profile'],
    ['candidate_profile', 'confirm', { confirmed_at: AT }, 'Confirmed the candidate profile'],
    ['runtime_settings', 'add', { provider_backend: 'codex' }, 'Updated the AI provider settings'],
    ['runtime_settings', 'update', changed({ pass_interval_hours: 12 }), 'Updated the source settings'],
    ['runtime_secrets', 'add', { name: 'api' }, 'Set the api key'],
    ['runtime_secrets', 'update', { name: 'openrouter' }, 'Replaced the openrouter key'],
    ['runtime_secrets', 'remove', { name: 'api', reason: 'base_url_changed' }, 'Cleared the api key (its base URL changed)'],
    // As earlier versions wrote them: the retired profile tables, and a table's old name.
    ['candidate_preferences', 'update', changed({ version: 2 }), 'Updated the candidate profile'],
    ['jev_profile', 'update', changed({ version: 2 }), 'Updated the candidate profile'],
    ['watched_companies', 'add', '{"id": 7, "name": "Old", "last_kept": null}', 'Added board Old'],
    ['job_triage_overrides', 'add', { decision: 'skip' }, 'Cut posting 7 (no longer stored)'],
    ['odd', 'add', 'not json', 'Other change: add odd'],
]

test('every kind of audit row reads as one line, the ones earlier versions wrote too', async () => {
    for (const [entity, action, payload] of KINDS) await write(entity, action, payload)
    const { items } = await getActivityTimeline()
    expect(items.reverse()).toEqual(KINDS.map(([, , , text, day]) =>
        ({ id: expect.any(Number), at: AT, actor: 'web', text, ...(day && { day }) })))
})

test('a row whose payload cannot be read or names nothing still reads as a line, with its id', async () => {
    const kinds = [['applications', 'add'], ['applications', 'status'], ['applications', 'update'], ['applications', 'remove'],
        ['applications', 'link'], ['applications', 'unlink'], ['applications', 'remove_history'], ['watchlist', 'add'], ['watchlist', 'remove'],
        ['overrides', 'add'], ['overrides', 'update'], ['overrides', 'remove'], ['candidate_profile', 'update'],
        ['runtime_settings', 'update'], ['runtime_secrets', 'update']]
    for (const payload of ['not json', '', 'null', '5', '"text"', '[]', '{}', '{"after":null}', '{"after":5}',
        '{"company_name":null,"job_title":3,"name":{},"source":"lever","decision":"odd","history":null,"removed":7,"date_applied":1}']) {
        await resetDb()
        for (const [entity, action] of kinds) await write(entity, action, payload)
        const { items } = await getActivityTimeline()
        expect([payload, ...items.map((i) => i.text).reverse()]).toEqual([payload,
            'Added application 7', 'Changed the status of application 7', 'Edited application 7', 'Deleted application 7',
            'Linked application 7 to its posting', 'Unlinked application 7 from its posting', 'Removed a status from the history of application 7',
            'Added board 7', 'Removed board 7', 'Decided on posting 7 (no longer stored)', 'Decided on posting 7 (no longer stored)',
            'Took back the decision on posting 7 (no longer stored)', 'Updated the candidate profile', 'Updated the settings', 'Replaced a provider key'])
        expect(items.every((i) => i.day === undefined)).toBe(true)
    }
})

test('a removed board with no name reads by its address', async () => {
    await write('watchlist', 'remove', { source: 'greenhouse', slug: 'stripe' })
    expect((await getActivityTimeline()).items).toMatchObject([{ text: 'Removed board greenhouse/stripe' }])
})

test('a removed board can be put back while it is off the watchlist (#558)', async () => {
    await write('watchlist', 'remove', { name: 'Gone', source: 'lever', slug: 'gone' })
    await write('watchlist', 'remove', { name: 'Back', source: 'lever', slug: 'back' })
    await write('watched_companies', 'remove', { name: 'Old', source: 'lever', slug: 'old' })
    await write('watchlist', 'add', { name: 'Gone', source: 'lever', slug: 'gone' })
    await prisma.watchlist.create({ data: { source: 'lever', slug: 'back', name: 'Back', created_at: AT } })
    expect((await getActivityTimeline()).items.map((i) => [i.text, i.putBack])).toEqual([['Added board Gone', undefined],
        ['Removed board Old', true], ['Removed board Back', undefined], ['Removed board Gone', true]])
})

test('of two removals of one board only the newest offers to put it back, on whatever page it is (#558)', async () => {
    await write('watchlist', 'remove', { name: 'Old name', source: 'lever', slug: 'acme' }, 7, '2026-12-01T00:00:00.000Z')
    await write('watchlist', 'remove', { name: 'Same slug', source: 'ashby', slug: 'acme' }, 7, '2026-12-01T01:00:00.000Z')
    await write('watchlist', 'remove', { name: 'New name', source: 'lever', slug: 'acme' }, 8, '2026-12-02T00:00:00.000Z')
    await write('watchlist', 'remove', 'not json', 9, '2026-12-03T00:00:00.000Z')
    const first = await getActivityTimeline(undefined, 2)
    const second = await getActivityTimeline(first.items[1].id, 2)
    expect([...first.items, ...second.items].map((i) => [i.text, i.putBack])).toEqual([['Removed board 9', undefined], ['Removed board New name', true],
        ['Removed board Same slug', true], ['Removed board Old name', undefined]])
})

test('a cut, its rescue and an undo in the web each read as what was done to the posting', async () => {
    const { id } = await prisma.job_postings.create({ data: makeJobPosting({ company_name: 'Acme', job_title: 'Engineer' }) })
    await cutJob(id)
    const rescue = await rescueJob(id) as { change: number }       // the human's own cut: cleared
    await undoOverride(id, rescue.change)                          // the cut is back
    expect((await getActivityTimeline()).items.map((i) => i.text)).toEqual(
        ['Cut Acme - Engineer', 'Took back the decision to cut Acme - Engineer', 'Cut Acme - Engineer'])
})

test('only the audit log is read: an application or a status with no audit row has no line', async () => {
    const app = await prisma.applications.create({ data: makeApplication() })
    await prisma.status_history.create({ data: makeStatusHistory({ application_id: app.id, status: 'Offer' }) })
    expect(await getActivityTimeline()).toEqual({ items: [], hasMore: false })
})

test('pages neither skip nor repeat a row when many share one time and new ones are written between them', async () => {
    // 12 rows of one time, one later and one earlier, so the order is by time and then by id.
    await write('watchlist', 'add', { name: 'latest' }, 1, '2026-12-02T00:00:00.000Z')
    for (let i = 1; i <= 12; i++) await write('watchlist', 'add', { name: `b${i}` })
    await write('watchlist', 'add', { name: 'earliest' }, 1, '2026-11-01T00:00:00.000Z')
    const seen: string[] = []
    let after: number | undefined
    for (;;) {
        const page = await getActivityTimeline(after, 5)
        seen.push(...page.items.map((i) => i.text.replace('Added board ', '')))
        after = page.items[page.items.length - 1].id
        if (!page.hasMore) break
        await write('watchlist', 'add', { name: 'new' }, 1, '2026-12-03T00:00:00.000Z')
    }
    expect(seen).toEqual(['latest', ...Array.from({ length: 12 }, (_, i) => `b${12 - i}`), 'earliest'])
})
