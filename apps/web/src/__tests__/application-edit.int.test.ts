/**
 * What adding and editing an application refuses (#462), and two writers of one
 * application keeping each other's notes (#473), and what moving date_applied does to the history
 * (#474). Against the throwaway
 * integration DB; a refusal must leave the row, its history and the audit log as they were.
 */
import {
    addApplication, appendApplicationNotes, deleteHistoryItem, updateApplicationDetails, updateApplicationStatus,
} from '@/lib/application-actions'
import { importApplicationsCSV } from '@/lib/csv-actions'
import { markJobApplied } from '@/lib/job-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { makeApplication, makeJobPosting, makeStatusHistory } from '@/test-utils/factories'
import { RW, call } from '@/test-utils/mcp'

beforeEach(async () => {
    await resetDb()
    process.env.ATS_API_KEY_READ_WRITE = RW
})
afterAll(() => prisma.$disconnect())

const snapshot = async () => JSON.stringify([await prisma.applications.findMany(), await prisma.status_history.findMany(), await prisma.audit_log.findMany()])
const DATE_ERROR = 'date must be a YYYY-MM-DD date'
const BAD_DAYS = ['', ' ', '1/5/2026', 'Jan 5 2026', '2026-02-30', '2026-01-05T00:00:00Z', ' 2026-01-05']

// --- #462: what an add and an edit refuse -------------------------------------------------

test('addApplication refuses a blank company or title, a bad date and an unknown status, and writes nothing', async () => {
    const good = { company_name: 'Acme', job_title: 'Engineer', date_applied: '2026-01-05' }
    for (const blank of ['', ' ', '\t\n', undefined as any, null as any, 7 as any]) {
        expect(await addApplication({ ...good, company_name: blank })).toEqual({ success: false, error: 'Missing required fields' })
        expect(await addApplication({ ...good, job_title: blank })).toEqual({ success: false, error: 'Missing required fields' })
    }
    for (const day of BAD_DAYS) expect((await addApplication({ ...good, date_applied: day })).success).toBe(false)
    expect(await addApplication({ ...good, date_applied: '2026-02-30' })).toEqual({ success: false, error: DATE_ERROR })
    for (const status of ['Hacked', '', 'applied']) {
        expect(await addApplication({ ...good, status })).toEqual({ success: false, error: 'Invalid status' })
    }
    expect(await snapshot()).toBe('[[],[],[]]')
    expect((await addApplication(good)).data).toMatchObject({ ...good, status: 'Applied' }) // no status: Applied
})

test('record_application refuses what addApplication does', async () => {
    const good = { company_name: 'Acme', job_title: 'Engineer' }
    expect((await call('record_application', { ...good, company_name: '  ' }, RW)).text).toBe('Missing required fields')
    expect((await call('record_application', { ...good, date_applied: '2026-02-30' }, RW)).text).toBe(DATE_ERROR)
    expect(await snapshot()).toBe('[[],[],[]]')
})

test('updateApplicationDetails refuses a blank company or title and a bad date, with nothing of the same save stored', async () => {
    const { id } = await prisma.applications.create({ data: makeApplication() })
    const before = await snapshot()
    for (const blank of ['', ' ', '\t\n', null as any]) {
        expect(await updateApplicationDetails(id, { company_name: blank, category: 'MLE' })).toEqual({ success: false, error: 'Company name is required' })
        expect(await updateApplicationDetails(id, { job_title: blank, category: 'MLE' })).toEqual({ success: false, error: 'Job title is required' })
    }
    for (const date_applied of BAD_DAYS) {
        expect(await updateApplicationDetails(id, { date_applied, category: 'MLE' })).toEqual({ success: false, error: DATE_ERROR })
    }
    expect(await snapshot()).toBe(before)
})

test('a blank category put back after a save with a lost answer is stored blank, not as Others', async () => {
    const { id } = await prisma.applications.create({ data: makeApplication({ category: null }) })
    expect(await updateApplicationDetails(id, { category: 'SWE' })).toEqual({ success: true })
    expect(await updateApplicationDetails(id, { category: '' })).toEqual({ success: true })
    expect((await appOf(id)).category).toBe('')
})

test('a row stored before these rules can have another field edited, sent alone or with the bad values unchanged', async () => {
    const bad = { company_name: ' ', job_title: '', date_applied: '1/5/2026' }
    const { id } = await prisma.applications.create({ data: makeApplication(bad) })
    expect(await updateApplicationDetails(id, { category: 'MLE' })).toEqual({ success: true })
    expect(await updateApplicationDetails(id, { ...bad, application_url: 'https://x.test/1' })).toEqual({ success: true })
    expect(await prisma.applications.findUniqueOrThrow({ where: { id } }))
        .toMatchObject({ ...bad, category: 'MLE', application_url: 'https://x.test/1' })
    // Changing a bad value to another bad one is still refused; to a good one is not.
    expect((await updateApplicationDetails(id, { date_applied: '1/6/2026' })).success).toBe(false)
    expect((await updateApplicationDetails(id, { company_name: '' })).success).toBe(false)
    expect((await updateApplicationDetails(id, { company_name: 'Acme', job_title: 'Dev', date_applied: '2026-01-05' })).success).toBe(true)
})

// --- #473: two writers of one application ---------------------------------------------------

const STALE = /^The notes changed/
const notesOf = async (id: number) => (await prisma.applications.findUniqueOrThrow({ where: { id } })).notes
const create = async (notes: string | null) => (await prisma.applications.create({ data: makeApplication({ notes }) })).id
const append = (application_id: number, text: string) => call('update_application_notes', { application_id, text }, RW)

test('a title edit leaves a newer note intact', async () => {
    const id = await create('old')
    await append(id, 'from the client')
    expect(await updateApplicationDetails(id, { job_title: 'Engineer II' })).toEqual({ success: true })
    expect(await prisma.applications.findUniqueOrThrow({ where: { id } }))
        .toMatchObject({ job_title: 'Engineer II', notes: 'old\n\nfrom the client' })
})

test('a stale notes edit is refused, with nothing of the same save stored', async () => {
    const id = await create('old')
    await append(id, 'from the client')                                                           // MCP, then web
    const before = await snapshot()
    const res = await updateApplicationDetails(id, { job_title: 'Engineer II', notes: 'mine', notes_from: 'old' })
    expect(res).toEqual({ success: false, error: expect.stringMatching(STALE) })
    expect(await snapshot()).toBe(before)
    // From the text stored now, the same edit is made.
    expect((await updateApplicationDetails(id, { notes: 'mine', notes_from: 'old\n\nfrom the client' })).success).toBe(true)
    expect((await updateApplicationDetails(id, { notes: 'other tab', notes_from: 'old' })).error).toMatch(STALE) // web, then web
    expect(await notesOf(id)).toBe('mine')
})

test('an append after a web edit keeps both, and so do two appends', async () => {
    const id = await create('old')
    expect((await updateApplicationDetails(id, { notes: 'edited', notes_from: 'old' })).success).toBe(true)
    await append(id, 'one')
    await append(id, 'two')
    expect(await notesOf(id)).toBe('edited\n\none\n\ntwo')
})

// Two at a time: Prisma's SQLite engine stalls when more transactions wait than the machine
// has cores, and fails them after 5 s.
test('two writers at the same moment: no text is lost, and of two notes edits one is refused', async () => {
    const id = await create(null)
    expect((await Promise.all(['a', 'b'].map((t) => appendApplicationNotes(id, t, 'mcp')))).every((r) => r.success)).toBe(true)
    expect((await notesOf(id))!.split('\n\n').sort()).toEqual(['a', 'b'])

    let from = (await notesOf(id))!
    const [title, added] = await Promise.all([updateApplicationDetails(id, { job_title: 'Engineer II' }), appendApplicationNotes(id, 'c', 'mcp')])
    expect([title.success, added.success]).toEqual([true, true])
    expect(await prisma.applications.findUniqueOrThrow({ where: { id } })).toMatchObject({ job_title: 'Engineer II', notes: `${from}\n\nc` })

    from = (await notesOf(id))!
    const [edit] = await Promise.all([updateApplicationDetails(id, { notes: 'edited', notes_from: from }), appendApplicationNotes(id, 'd', 'mcp')])
    expect(await notesOf(id)).toBe(`${edit.success ? 'edited' : from}\n\nd`)

    from = (await notesOf(id))!
    const edits = await Promise.all(['x', 'y'].map((notes) => updateApplicationDetails(id, { notes, notes_from: from })))
    expect(edits.map((r) => r.success).sort()).toEqual([false, true])
    expect(await notesOf(id)).toBe(edits[0].success ? 'x' : 'y')
})

test('no notes and empty notes are the same start; whitespace is not', async () => {
    for (const stored of [null, '']) {
        const id = await create(stored)
        expect((await updateApplicationDetails(id, { notes: 'x', notes_from: ' ' })).error).toMatch(STALE)
        expect((await updateApplicationDetails(id, { notes: 'x', notes_from: '' })).success).toBe(true)
        expect((await updateApplicationDetails(id, { notes: '', notes_from: 'x' })).success).toBe(true)   // cleared on purpose
        expect(await notesOf(id)).toBe('')
    }
    const id = await create('  ')
    expect((await updateApplicationDetails(id, { notes: 'x', notes_from: '' })).error).toMatch(STALE)
    expect((await updateApplicationDetails(id, { notes: 'x', notes_from: '  ' })).success).toBe(true)
})

test('a notes edit that does not say what it started from is refused; unchanged notes are no edit', async () => {
    // A page opened before this rule sends every field and no start.
    for (const stored of [null, 'old']) {
        const id = await create(stored)
        expect((await updateApplicationDetails(id, { notes: 'mine' })).error).toMatch(STALE)
        expect((await updateApplicationDetails(id, { job_title: `T${id}`, notes: stored ?? '' })).success).toBe(true)
        expect(await notesOf(id)).toBe(stored)
    }
})

// --- #474: date_applied moves the Applied row written at creation ----------------------------

const add = async (date_applied: string, status?: string) =>
    (await addApplication({ company_name: 'Acme', job_title: 'Engineer', date_applied, status })).data!.id
const historyOf = async (application_id: number) => (await prisma.status_history.findMany({ where: { application_id },
    orderBy: [{ timestamp: 'asc' }, { id: 'asc' }] })).map((h) => [h.status, h.timestamp])
const appOf = (id: number) => prisma.applications.findUniqueOrThrow({ where: { id } })
const move = (id: number, date_applied: string) => updateApplicationDetails(id, { date_applied })
const lastAudit = async () => JSON.parse((await prisma.audit_log.findFirstOrThrow({ orderBy: { id: 'desc' } })).payload)
const addHistory = (application_id: number, status: string, timestamp: string) =>
    prisma.status_history.create({ data: makeStatusHistory({ application_id, status, timestamp }) })
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)

test('correcting the date applied moves the first history row, and the status follows', async () => {
    const id = await add('2026-12-10')
    await updateApplicationStatus(id, 'Rejected', '2026-11-20')
    expect((await appOf(id)).status).toBe('Applied')                    // recorded behind the wrong date
    expect(await move(id, '2026-11-01')).toEqual({ success: true })
    expect(await appOf(id)).toMatchObject({ date_applied: '2026-11-01', status: 'Rejected' })
    expect(await historyOf(id)).toEqual([['Applied', '2026-11-01T00:00:00.000Z'], ['Rejected', '2026-11-20T12:00:00.000Z']])
    const audit = await lastAudit()
    expect([audit.before.status, audit.after.status, audit.after.date_applied]).toEqual(['Applied', 'Rejected', '2026-11-01'])
    expect(audit.moved).toMatchObject({ before: { status: 'Applied', timestamp: '2026-12-10T00:00:00.000Z' },
        after: { status: 'Applied', timestamp: '2026-11-01T00:00:00.000Z' } })
    expect(audit.moved.after.id).toBe(audit.moved.before.id)
})

test('a date applied later than another status is refused, with nothing of the same save stored', async () => {
    const id = await add('2026-11-01')
    await updateApplicationStatus(id, 'Rejected', '2026-11-20')
    await updateApplicationStatus(id, 'Offer', '2026-11-25')
    const before = await snapshot()
    for (const day of ['2026-11-21', '2026-12-01', ahead(30)]) {
        expect(await updateApplicationDetails(id, { date_applied: day, job_title: 'Engineer II' })).toEqual({ success: false,
            error: 'The date applied cannot be later than the next status: Rejected on 2026-11-20. ' +
                'If that status has the wrong day, delete it, save this date, then add it again.' })
    }
    expect(await snapshot()).toBe(before)
    for (const day of ['2026-11-10', '2026-11-20', '2026-11-02']) {     // later, the day of the next row, earlier
        expect(await move(id, day)).toEqual({ success: true })
        expect((await historyOf(id)).map(([s]) => s)).toEqual(['Applied', 'Rejected', 'Offer'])
        expect((await historyOf(id))[0][1]).toBe(`${day}T00:00:00.000Z`)
        expect((await appOf(id)).status).toBe('Offer')
    }
})

test('a status already recorded before the wrong date still bounds the new one', async () => {
    const id = await add('2026-12-10')
    await updateApplicationStatus(id, 'Rejected', '2026-11-20')
    expect((await move(id, '2026-12-05')).error).toContain('Rejected on 2026-11-20')
    expect((await move(id, '2026-11-20')).success).toBe(true)
    expect((await appOf(id)).status).toBe('Rejected')
})

test('a date moved together with other fields is one save and one audit row', async () => {
    const id = await add('2026-12-10')
    expect(await updateApplicationDetails(id, { date_applied: '2026-11-01', job_title: 'Dev', notes: 'n', notes_from: '' })).toEqual({ success: true })
    expect(await appOf(id)).toMatchObject({ date_applied: '2026-11-01', job_title: 'Dev', notes: 'n' })
    expect(await prisma.audit_log.count()).toBe(2)
    expect(await lastAudit()).toMatchObject({ after: { job_title: 'Dev', notes: 'n' }, moved: { after: { timestamp: '2026-11-01T00:00:00.000Z' } } })
})

test('when the first history row was deleted, only the column changes', async () => {
    const id = await add('2026-11-10')
    await updateApplicationStatus(id, 'Rejected', '2026-11-20')
    await updateApplicationStatus(id, 'Applied', '2026-11-25')          // the user's own Applied row
    await updateApplicationStatus(id, 'Screening', '2026-11-28')
    const first = await prisma.status_history.findFirstOrThrow({ orderBy: { id: 'asc' } })
    await deleteHistoryItem(first.id)
    const history = await historyOf(id)
    for (const day of ['2026-11-01', '2026-11-25', '2026-12-01']) {
        expect(await move(id, day)).toEqual({ success: true })
        expect(await historyOf(id)).toEqual(history)
        expect(await appOf(id)).toMatchObject({ date_applied: day, status: 'Screening' })
        expect(await lastAudit()).not.toHaveProperty('moved')
    }
})

test('another Applied row, on the same day or an earlier one, is never the one moved', async () => {
    const id = await add('2026-11-10')
    await updateApplicationStatus(id, 'Rejected', '2026-11-20')
    await addHistory(id, 'Applied', '2026-11-10T12:00:00.000Z')         // noon of the same day, as recorded before #478
    await addHistory(id, 'Applied', '2026-11-05T00:00:00.000Z')         // a day that was never the date applied
    expect((await move(id, '2026-11-04')).success).toBe(true)
    expect(await historyOf(id)).toEqual([['Applied', '2026-11-04T00:00:00.000Z'], ['Applied', '2026-11-05T00:00:00.000Z'],
        ['Applied', '2026-11-10T12:00:00.000Z'], ['Rejected', '2026-11-20T12:00:00.000Z']])
    const { moved } = await lastAudit()
    // Deleted after it moved: the others still are not it.
    await deleteHistoryItem(moved.after.id)
    const history = await historyOf(id)
    expect((await move(id, '2026-11-05')).success).toBe(true)
    expect((await move(id, '2026-11-01')).success).toBe(true)
    expect(await historyOf(id)).toEqual(history)
})

test('two rows that could both be the first: neither moves', async () => {
    const id = await add('2026-11-10')
    await addHistory(id, 'Applied', '2026-11-10T00:00:00.000Z')
    const history = await historyOf(id)
    expect((await move(id, '2026-11-01')).success).toBe(true)
    expect(await historyOf(id)).toEqual(history)
    expect((await appOf(id)).date_applied).toBe('2026-11-01')
})

test('the first row is found after a column-only edit made before it moved with the date', async () => {
    const id = await add('2026-12-10')
    const before = await appOf(id)
    const after = await prisma.applications.update({ where: { id }, data: { date_applied: '2026-11-01' } })
    await prisma.audit_log.create({ data: { at: new Date().toISOString(), actor: 'web', action: 'update', entity: 'applications',
        entity_id: id, payload: JSON.stringify({ before, after }) } })
    await updateApplicationStatus(id, 'Rejected', '2026-11-20')
    expect((await move(id, '2026-11-02')).success).toBe(true)
    expect(await historyOf(id)).toEqual([['Applied', '2026-11-02T00:00:00.000Z'], ['Rejected', '2026-11-20T12:00:00.000Z']])
    expect((await appOf(id)).status).toBe('Rejected')
})

test('a first row stamped now (a date ahead of UTC) is found, moved, and found again', async () => {
    const id = await add(ahead(1))
    await updateApplicationStatus(id, 'Rejected', '2026-11-20')
    expect((await move(id, '2026-11-01')).success).toBe(true)
    expect(await historyOf(id)).toEqual([['Applied', '2026-11-01T00:00:00.000Z'], ['Rejected', '2026-11-20T12:00:00.000Z']])

    const { id: other } = (await addApplication({ company_name: 'Beta', job_title: 'Dev', date_applied: '2026-11-01' })).data!
    expect((await move(other, ahead(1))).success).toBe(true)            // never stamped later than now
    expect((await historyOf(other))[0][1] <= new Date().toISOString()).toBe(true)
    expect((await move(other, '2026-11-03')).success).toBe(true)
    expect(await historyOf(other)).toEqual([['Applied', '2026-11-03T00:00:00.000Z']])
})

test('an application created with another status keeps that row in place', async () => {
    const id = await add('2026-11-10', 'Rejected')                      // two rows on one timestamp
    expect((await move(id, '2026-11-12')).error).toContain('Rejected on 2026-11-10')
    expect((await move(id, '2026-11-01')).success).toBe(true)
    expect((await move(id, '2026-11-10')).success).toBe(true)           // back onto the same timestamp
    expect(await historyOf(id)).toEqual([['Applied', '2026-11-10T00:00:00.000Z'], ['Rejected', '2026-11-10T00:00:00.000Z']])
    expect((await appOf(id)).status).toBe('Rejected')
})

test('an imported status is deleted and added again, as the refusal says, to give the application a later date', async () => {
    await importApplicationsCSV('company_name,job_title,date_applied,status\nBeta,DS,2026-11-10,Rejected\n')
    const { id } = await prisma.applications.findFirstOrThrow()
    expect((await move(id, '2026-11-12')).error).toMatch(/Rejected on 2026-11-10\. .*delete it, save this date, then add it again/)
    const rejected = await prisma.status_history.findFirstOrThrow({ where: { status: 'Rejected' } })
    await deleteHistoryItem(rejected.id)
    expect((await move(id, '2026-11-12')).success).toBe(true)
    expect((await updateApplicationStatus(id, 'Rejected', '2026-11-15')).success).toBe(true)
    expect(await historyOf(id)).toEqual([['Applied', '2026-11-12T00:00:00.000Z'], ['Rejected', '2026-11-15T12:00:00.000Z']])
})

// A status stamped now is an instant: its day depends on the reader's time zone.
const EARLY = '2026-11-19T23:00:00.000Z'                                // Nov 20, 07:00 in Taipei
const moveIn = (id: number, date_applied: string, time_zone?: string) => updateApplicationDetails(id, { date_applied, time_zone })

test('east of UTC in the morning, the day of a status stamped now is a correct date applied', async () => {
    const id = await add('2026-11-10')
    await addHistory(id, 'Screening', EARLY)
    expect(await moveIn(id, '2026-11-20', 'Asia/Taipei')).toEqual({ success: true })
    expect(await historyOf(id)).toEqual([['Applied', EARLY], ['Screening', EARLY]])     // never after the status
    expect(await appOf(id)).toMatchObject({ date_applied: '2026-11-20', status: 'Screening' })
    expect((await moveIn(id, '2026-11-18', 'Asia/Taipei')).success).toBe(true)          // and still the first row
    expect(await historyOf(id)).toEqual([['Applied', '2026-11-18T00:00:00.000Z'], ['Screening', EARLY]])
})

test("the refusal names the day the reader's dialog shows", async () => {
    const id = await add('2026-11-10')
    await addHistory(id, 'Screening', EARLY)
    expect((await moveIn(id, '2026-11-21', 'Asia/Taipei')).error).toContain('Screening on 2026-11-20')
    expect((await moveIn(id, '2026-11-20', 'America/New_York')).error).toContain('Screening on 2026-11-19')
    expect((await moveIn(id, '2026-11-20', 'UTC')).error).toContain('Screening on 2026-11-19')
    expect((await moveIn(id, '2026-11-30', 'No/Such_Zone')).error).toMatch(/Screening on 2026-11-(19|20)/)  // the server's own
    // A day the user chose is that day in every zone.
    await updateApplicationStatus(id, 'Rejected', '2026-11-15')
    for (const zone of ['Pacific/Kiritimati', 'UTC', 'Pacific/Pago_Pago']) {
        expect((await moveIn(id, '2026-11-16', zone)).error).toContain('Rejected on 2026-11-15')
    }
})

const recorded = async (id: number, status: string, day: string) => {
    const row = await prisma.status_history.findFirstOrThrow({ where: { application_id: id, status }, orderBy: { id: 'asc' } })
    const current = (await appOf(id)).status
    return { success: false, error: `${status} on ${day} is already recorded (history row ${row.id}), so nothing was added. `
        + `The current status is ${current}. If that is not right, correct the history on the Applications page: `
        + 'delete a status that is wrong, or delete this one and add it again to put it last on its day.' }
}

test('a status is recorded once per day: the same change sent again writes nothing, another day does (#478)', async () => {
    const id = await add('2026-11-01')
    await updateApplicationStatus(id, 'Screening', '2026-11-10')
    await updateApplicationStatus(id, 'Interviewing', '2026-11-10')
    await updateApplicationStatus(id, 'Rejected', '2026-11-20')
    const before = await snapshot()
    // Also behind another status of its day, and the Applied row written at creation.
    for (const [status, day] of [['Screening', '2026-11-10'], ['Interviewing', '2026-11-10'], ['Applied', '2026-11-01']]) {
        expect(await updateApplicationStatus(id, status, day)).toEqual(await recorded(id, status, day))
    }
    const { isError, text } = await call('update_application_status', { application_id: id, status: 'Screening', date: '2026-11-10' }, RW)
    expect([isError, text]).toEqual([true, (await recorded(id, 'Screening', '2026-11-10')).error])
    expect(await snapshot()).toBe(before)
    expect((await updateApplicationStatus(id, 'Screening', '2026-11-15')).success).toBe(true)
    expect((await historyOf(id)).filter(([status]) => status === 'Screening').map(([, at]) => at))
        .toEqual(['2026-11-10T12:00:00.000Z', '2026-11-15T12:00:00.000Z'])
})

test("the day of a status stamped when it was made is the asker's (#478)", async () => {
    const id = await add('2026-11-10')
    await addHistory(id, 'Screening', EARLY)
    await addHistory(id, 'Rejected', '2026-11-25T12:00:00.000Z')
    await prisma.applications.update({ where: { id }, data: { status: 'Rejected' } })
    const again = (day: string, zone: string) => updateApplicationStatus(id, 'Screening', day, 'web', zone)
    expect(await again('2026-11-20', 'Asia/Taipei')).toEqual(await recorded(id, 'Screening', '2026-11-20'))
    expect(await again('2026-11-19', 'America/New_York')).toEqual(await recorded(id, 'Screening', '2026-11-19'))
    expect((await again('2026-11-19', 'Asia/Taipei')).success).toBe(true)
})

// The server's clock and nothing else: Prisma's engine needs its timers.
const at = (now: string) => jest.useFakeTimers({ now: new Date(now), doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask',
    'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })

test('a date that had not begun on the server is that date when it is sent again (#478)', async () => {
    const send = (id: number, status: string, date: string) => call('update_application_status', { application_id: id, status, date }, RW)
    try {
        at(EARLY)                                                       // Nov 20 in Taipei, Nov 19 on the server
        const { data } = await addApplication({ company_name: 'Acme', job_title: 'Engineer', date_applied: '2026-11-20' })
        const id = data!.id
        expect((await send(id, 'Screening', '2026-11-20')).data).toMatchObject({ status: 'Screening' })
        at('2026-11-19T23:30:00.000Z')
        expect((await send(id, 'Rejected', '2026-11-20')).data).toMatchObject({ status: 'Rejected' })
        const before = await snapshot()
        // Read again the same evening, and two days later.
        for (const now of ['2026-11-19T23:45:00.000Z', '2026-11-22T15:00:00.000Z']) {
            at(now)
            for (const status of ['Applied', 'Screening']) {
                expect([now, (await send(id, status, '2026-11-20')).text]).toEqual([now, (await recorded(id, status, '2026-11-20')).error])
            }
        }
        expect(await snapshot()).toBe(before)
        expect((await appOf(id)).status).toBe('Rejected')
        expect((await send(id, 'Screening', '2026-11-21')).isError).toBe(false)
    } finally {
        jest.useRealTimers()
    }
})

test('an evening click is the day it was made for, and leaves the next day free (#478)', async () => {
    const send = (id: number, status: string, date: string) => call('update_application_status', { application_id: id, status, date }, RW)
    const id = await add('2026-12-01')
    try {
        at('2026-12-11T01:00:00.000Z')                                  // 20:00 on Dec 10 in New York
        expect((await updateApplicationStatus(id, 'Screening', undefined, 'web', 'America/New_York')).success).toBe(true)
        at('2026-12-12T15:00:00.000Z')
        expect((await updateApplicationStatus(id, 'Interviewing', '2026-12-12')).success).toBe(true)
        // The mail of that same day is the same change; one dated the next day is another.
        expect((await send(id, 'Screening', '2026-12-10')).text).toContain('Screening on 2026-12-10 is already recorded')
        expect((await send(id, 'Screening', '2026-12-11')).isError).toBe(false)
        expect((await send(id, 'Screening', '2026-12-11')).text).toContain('Screening on 2026-12-11 is already recorded')
    } finally {
        jest.useRealTimers()
    }
})

test('an audit row that is not valid JSON does not stop a status change (#478)', async () => {
    const id = await add('2026-11-01')
    await updateApplicationStatus(id, 'Screening', '2026-11-10')
    await updateApplicationStatus(id, 'Interviewing', '2026-11-12')
    for (const action of ['add', 'status']) {
        for (const payload of ['{"day":', 'null']) {
            await prisma.audit_log.create({ data: { entity: 'applications', entity_id: id, action, payload, actor: 'web', at: new Date().toISOString() } })
        }
    }
    expect(await updateApplicationStatus(id, 'Screening', '2026-11-10')).toEqual(await recorded(id, 'Screening', '2026-11-10'))
    expect((await updateApplicationStatus(id, 'Applied', '2026-11-01')).success).toBe(false)
    expect((await updateApplicationStatus(id, 'Screening', '2026-11-13')).success).toBe(true)
})

test('the refusal names the current status when it is not the one sent, and how to correct it works (#478)', async () => {
    const id = await add('2026-11-01')
    await updateApplicationStatus(id, 'Rejected', '2026-11-10')
    await updateApplicationStatus(id, 'Interviewing', '2026-11-10')
    const { error } = await updateApplicationStatus(id, 'Rejected', '2026-11-10')
    expect(error).toContain('The current status is Interviewing.')
    await deleteHistoryItem((await prisma.status_history.findFirstOrThrow({ where: { status: 'Rejected' } })).id)
    expect((await updateApplicationStatus(id, 'Rejected', '2026-11-10')).data).toEqual({ status: 'Rejected', recorded: 'Rejected' })
})

test('without a date, today is the day compared, in the zone of whoever asks (#478)', async () => {
    const zones = ['Pacific/Kiritimati', 'Pacific/Pago_Pago']                                 // 25 hours apart: never one day
    for (const zone of zones) {
        const id = await add('2026-11-01')
        await updateApplicationStatus(id, 'Screening', undefined, 'web', zone)
        await updateApplicationStatus(id, 'Interviewing', undefined, 'web', zone)
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date())
        expect(await updateApplicationStatus(id, 'Screening', undefined, 'web', zone)).toEqual(await recorded(id, 'Screening', today))
        expect(await updateApplicationStatus(id, 'Screening', today, 'web', zone)).toEqual(await recorded(id, 'Screening', today))
        await prisma.applications.deleteMany()
    }
})

test('CSV import writes its rows as before, the status on the date applied included (#478)', async () => {
    const csv = 'company_name,job_title,date_applied,status\nBeta,DS,2026-11-10,Rejected\nGamma,DS,2026-11-10,Applied\n'
    expect(await importApplicationsCSV(csv)).toMatchObject({ success: true, added: 2, errors: [] })
    expect(await importApplicationsCSV(csv)).toMatchObject({ success: true, added: 0, skipped: 2 })
    const beta = await prisma.applications.findFirstOrThrow({ where: { company_name: 'Beta' } })
    expect(await historyOf(beta.id)).toEqual([['Applied', '2026-11-10T00:00:00.000Z'], ['Rejected', '2026-11-10T00:00:00.000Z']])
    expect((await updateApplicationStatus(beta.id, 'Applied', '2026-11-10')).error).toContain('Applied on 2026-11-10 is already recorded')
})

test('a retry of an add or an edit that was stored adds nothing and loses nothing', async () => {
    const job = await prisma.job_postings.create({ data: makeJobPosting({ company_name: 'Acme', job_url: 'https://x.test/1' }) })
    const app = { company_name: 'Acme', job_title: 'Engineer', date_applied: '2026-11-10', application_url: 'https://x.test/1' }
    expect((await addApplication(app)).data).toMatchObject({ linked_job_id: job.id })
    expect((await addApplication(app)).error).toMatch(/already exists/)      // also when the first was linked by its URL
    const { id } = await prisma.applications.findFirstOrThrow()
    const edit = { company_name: 'Acme Labs', date_applied: '2026-11-02', notes: 'mine', notes_from: '' }
    expect([await updateApplicationDetails(id, edit), await updateApplicationDetails(id, edit)]).toEqual([{ success: true }, { success: true }])
    expect(await appOf(id)).toMatchObject({ company_name: 'Acme Labs', date_applied: '2026-11-02', notes: 'mine' })
    expect(await historyOf(id)).toEqual([['Applied', '2026-11-02T00:00:00.000Z']])
})

test('notes typed on after a save whose answer was lost: saved over that save, refused over anybody else', async () => {
    const id = await create('old')
    const retry = { notes: 'mine, and more', notes_from: ['old', 'mine'] }
    expect((await updateApplicationDetails(id, { notes: 'mine', notes_from: 'old' })).success).toBe(true)
    expect(await updateApplicationDetails(id, retry)).toEqual({ success: true })
    expect(await notesOf(id)).toBe('mine, and more')
    const other = (await prisma.applications.create({ data: makeApplication({ company_name: 'Beta', notes: 'old' }) })).id
    expect((await updateApplicationDetails(other, retry)).success).toBe(true)       // the first save was never made
    await append(id, 'from the client')
    expect((await updateApplicationDetails(id, retry)).error).toMatch(STALE)
    expect((await updateApplicationDetails(id, { notes: 'x', notes_from: [] })).error).toMatch(STALE)
})

test('every creator: Mark Applied, CSV import and MCP write a first row that an edit can move', async () => {
    const job = await prisma.job_postings.create({ data: makeJobPosting({ company_name: 'Gamma' }) })
    await markJobApplied(job.id, undefined, 'web', { date: '2026-12-10' })
    await importApplicationsCSV('company_name,job_title,date_applied\nBeta,DS,2026-12-10\n')
    await call('record_application', { company_name: 'Delta', job_title: 'Dev', date_applied: '2026-12-10' }, RW)
    const apps = await prisma.applications.findMany()
    expect(apps).toHaveLength(3)
    for (const { id } of apps) {
        expect((await move(id, '2026-11-01')).success).toBe(true)
        expect(await historyOf(id)).toEqual([['Applied', '2026-11-01T00:00:00.000Z']])
    }
})

test('rows the product did not create that way are left alone: no history, no audit, another stamp', async () => {
    const none = await prisma.applications.create({ data: makeApplication({ status: 'Screening', date_applied: '2026-11-10' }) })
    expect((await move(none.id, '2026-11-01')).success).toBe(true)
    expect(await appOf(none.id)).toMatchObject({ date_applied: '2026-11-01', status: 'Screening' }) // not derived from nothing

    const noon = await prisma.applications.create({ data: makeApplication({ company_name: 'Beta', date_applied: '2026-11-10' }) })
    await addHistory(noon.id, 'Applied', '2026-11-10T12:00:00.000Z')
    expect((await move(noon.id, '2026-11-01')).success).toBe(true)
    expect(await historyOf(noon.id)).toEqual([['Applied', '2026-11-10T12:00:00.000Z']])

    // Written before the audit log: the stamp at the start of the date applied is enough.
    const old = await prisma.applications.create({ data: makeApplication({ company_name: 'Gamma', date_applied: '2026-11-10' }) })
    await addHistory(old.id, 'Applied', '2026-11-10T00:00:00.000Z')
    expect((await move(old.id, '2026-11-01')).success).toBe(true)
    expect(await historyOf(old.id)).toEqual([['Applied', '2026-11-01T00:00:00.000Z']])
})

test('an edit that leaves the date alone moves nothing', async () => {
    const id = await add('2026-11-10')
    const history = await historyOf(id)
    expect((await updateApplicationDetails(id, { date_applied: '2026-11-10', category: 'MLE' })).success).toBe(true)
    expect(await historyOf(id)).toEqual(history)
    expect(await lastAudit()).not.toHaveProperty('moved')
})

test('a row stored with a date that is not a day: another field edits, and a corrected date moves its first row', async () => {
    const stored = async (company_name: string, audited: boolean) => {
        const at = '2026-12-01T09:30:00.000Z'                           // stamped when it was written
        const app = await prisma.applications.create({ data: makeApplication({ company_name, date_applied: '1/5/2026', last_updated: at }) })
        await addHistory(app.id, 'Applied', at)
        if (audited) await prisma.audit_log.create({ data: { at, actor: 'web', action: 'add', entity: 'applications', entity_id: app.id, payload: JSON.stringify(app) } })
        await updateApplicationStatus(app.id, 'Rejected', '2026-02-01')
        return app.id
    }
    const [audited, bare] = [await stored('Acme', true), await stored('Beta', false)]
    for (const id of [audited, bare]) {
        const history = await historyOf(id)
        expect(await updateApplicationDetails(id, { category: 'MLE', notes: 'n', notes_from: '' })).toEqual({ success: true })
        expect(await appOf(id)).toMatchObject({ date_applied: '1/5/2026', category: 'MLE', notes: 'n' })
        expect(await historyOf(id)).toEqual(history)
        expect((await move(id, '1/6/2026')).error).toBe(DATE_ERROR)
        expect(await move(id, '2026-01-05')).toEqual({ success: true })
    }
    expect(await historyOf(audited)).toEqual([['Applied', '2026-01-05T00:00:00.000Z'], ['Rejected', '2026-02-01T12:00:00.000Z']])
    expect((await appOf(audited)).status).toBe('Rejected')
    // No audit row says that its first row is the creation's: only the column changes.
    expect(await historyOf(bare)).toEqual([['Rejected', '2026-02-01T12:00:00.000Z'], ['Applied', '2026-12-01T09:30:00.000Z']])
    expect(await appOf(bare)).toMatchObject({ date_applied: '2026-01-05', status: 'Applied' })
})
