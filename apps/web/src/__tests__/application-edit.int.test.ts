/**
 * What adding and editing an application refuses (#462). Against the throwaway
 * integration DB; a refusal must leave the row, its history and the audit log as they were.
 */
import { addApplication, updateApplicationDetails } from '@/lib/application-actions'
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
