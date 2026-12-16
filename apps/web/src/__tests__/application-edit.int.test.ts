/**
 * What adding and editing an application refuses (#462), and two writers of one
 * application keeping each other's notes (#473). Against the throwaway
 * integration DB; a refusal must leave the row, its history and the audit log as they were.
 */
import { addApplication, appendApplicationNotes, updateApplicationDetails } from '@/lib/application-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { makeApplication } from '@/test-utils/factories'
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

test('writers at the same moment: every append is kept, and of two notes edits one is refused', async () => {
    const id = await create(null)
    const texts = Array.from({ length: 8 }, (_, i) => `note ${i}`)
    const results = await Promise.all([
        ...texts.map((t) => appendApplicationNotes(id, t, 'mcp')),
        updateApplicationDetails(id, { job_title: 'Engineer II' }),
        updateApplicationDetails(id, { category: 'MLE' }),
    ])
    expect(results.every((r) => r.success)).toBe(true)
    expect((await notesOf(id))!.split('\n\n').sort()).toEqual(texts)
    expect(await prisma.applications.findUniqueOrThrow({ where: { id } })).toMatchObject({ job_title: 'Engineer II', category: 'MLE' })

    const from = (await notesOf(id))!
    const edits = await Promise.all(['a', 'b'].map((notes) => updateApplicationDetails(id, { notes, notes_from: from })))
    expect(edits.map((r) => r.success).sort()).toEqual([false, true])
    expect(await notesOf(id)).toBe(edits[0].success ? 'a' : 'b')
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
