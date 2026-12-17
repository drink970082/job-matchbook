/**
 * #242: deleting an application resets its postings to `new`, and every application
 * write (create, edit, status change, history-item delete, delete) leaves one audit_log
 * row with the actor and the row before/after - from the UI action and from MCP.
 */
import {
    addApplication, deleteApplication, deleteHistoryItem, updateApplicationDetails, updateApplicationStatus,
} from '@/lib/application-actions'
import { markJobApplied } from '@/lib/job-actions'
import { importApplicationsCSV } from '@/lib/csv-actions'
import { getActivityTimeline } from '@/lib/audit-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { makeApplication, makeJobPosting, makeStatusHistory } from '@/test-utils/factories'
import { RW, call } from '@/test-utils/mcp'

const audits = () => prisma.audit_log.findMany({ orderBy: { id: 'asc' } })
const payload = (row: { payload: string }) => JSON.parse(row.payload)

beforeEach(async () => {
    await resetDb()
    process.env.ATS_API_KEY_READ_WRITE = RW
})
afterAll(() => prisma.$disconnect())

test('deleting an application unlinks its posting, so markJobApplied succeeds again', async () => {
    const jp = await prisma.job_postings.create({ data: makeJobPosting() })
    const marked = await markJobApplied(jp.id, 'SWE')
    expect(marked.success).toBe(true)
    const appId = (marked as any).data.id

    const res = await deleteApplication(appId)
    expect(res.success).toBe(true)
    const after = await prisma.job_postings.findUniqueOrThrow({ where: { id: jp.id } })
    expect(after.application_id).toBeNull()

    expect((await markJobApplied(jp.id, 'SWE')).success).toBe(true)
})

test('a delete that fails leaves the posting linked', async () => {
    const app = await prisma.applications.create({ data: makeApplication() })
    const jp = await prisma.job_postings.create({ data: makeJobPosting({ application_id: app.id }) })
    expect((await deleteApplication(999)).success).toBe(false)
    expect((await prisma.job_postings.findUniqueOrThrow({ where: { id: jp.id } })).application_id).toBe(app.id)
    expect(await prisma.audit_log.count()).toBe(0)
})

test('UI writes: each of the five leaves one audit row, actor=web, with before/after', async () => {
    const created = await addApplication({ company_name: 'Acme', job_title: 'Engineer', date_applied: '2026-11-17' })
    const id = (created as any).data.id
    await updateApplicationDetails(id, { notes: 'recruiter called', notes_from: '' })
    await updateApplicationStatus(id, 'Screening', '2026-11-18')
    const hist = await prisma.status_history.findFirstOrThrow({ where: { application_id: id, status: 'Screening' } })
    await deleteHistoryItem(hist.id)
    const jp = await prisma.job_postings.create({ data: makeJobPosting({ application_id: id }) })
    await deleteApplication(id)

    const log = await audits()
    expect(log.map((r) => [r.entity, r.action, r.entity_id, r.actor])).toEqual([
        ['applications', 'add', id, 'web'],
        ['applications', 'update', id, 'web'],
        ['applications', 'status', id, 'web'],
        ['applications', 'remove_history', id, 'web'],
        ['applications', 'remove', id, 'web'],
    ])
    const [add, edit, status, unhist, remove] = log.map(payload)
    expect(add.company_name).toBe('Acme')
    expect([edit.before.notes, edit.after.notes]).toEqual(['', 'recruiter called'])
    expect([status.before.status, status.after.status, status.history.status]).toEqual(['Applied', 'Screening', 'Screening'])
    expect([unhist.before.status, unhist.after.status, unhist.removed.id]).toEqual(['Screening', 'Applied', hist.id])
    expect(remove.company_name).toBe('Acme')
    expect(remove.job_posting_ids).toEqual([jp.id])
})

test('MCP writes are audited with actor=mcp', async () => {
    const write = async (name: string, args: Record<string, unknown>) => expect((await call(name, args, RW)).isError).toBe(false)
    await write('record_application', { company_name: 'Acme', job_title: 'Engineer', date_applied: '2026-11-17' })
    const app = await prisma.applications.findFirstOrThrow()
    await write('update_application_notes', { application_id: app.id, text: 'n' })
    await write('update_application_status', { application_id: app.id, status: 'Offer' })
    const jp = await prisma.job_postings.create({ data: makeJobPosting({ company_name: 'Beta' }) })
    await write('mark_job_applied', { job_id: jp.id, category: 'SWE' })

    const log = await audits()
    expect(log.map((r) => [r.action, r.actor])).toEqual([['add', 'mcp'], ['update', 'mcp'], ['status', 'mcp'], ['add', 'mcp'], ['link', 'mcp']])
    expect(payload(log[3]).company_name).toBe('Beta')
})

test('every way to create an application for a posting leaves the same two audit rows, and the link names the posting (#463)', async () => {
    const url = (n: number) => `https://example.com/jobs/${n}`
    const jobs: Record<string, number> = {}
    for (const [i, name] of ['Marked', 'Added', 'Imported'].entries()) {
        jobs[name] = (await prisma.job_postings.create({ data: makeJobPosting({ company_name: name, external_id: name, job_url: url(i + 1), verdict: 'cut' }) })).id
    }
    expect((await markJobApplied(jobs.Marked, 'SWE')).success).toBe(true)
    expect((await addApplication({ company_name: 'Added', job_title: 'Dev', date_applied: '2026-11-17', job_id: jobs.Added })).success).toBe(true)
    expect(await importApplicationsCSV(`company_name,job_title,date_applied,application_url\nImported,Dev,2026-11-17,${url(3)}`))
        .toMatchObject({ success: true, added: 1, linked: 1 })

    const log = await audits()
    for (const [name, jobId] of Object.entries(jobs)) {
        const app = await prisma.applications.findFirstOrThrow({ where: { company_name: name }, include: { job_posting: true } })
        const { job_posting, ...row } = app
        expect(job_posting!.id).toBe(jobId)
        const own = log.filter((r) => r.entity_id === app.id)
        expect(own.map((r) => [r.entity, r.action, r.actor])).toEqual([['applications', 'add', 'web'], ['applications', 'link', 'web']])
        expect(payload(own[0])).toEqual(row)
        expect(payload(own[1])).toEqual({ ...row, job_posting: {
            id: jobId, company_name: name, job_title: job_posting!.job_title, verdict: 'cut', application_id: null } })
    }
    expect(log).toHaveLength(6)
})

test('a row written from the web is stamped actor=web: the application, its history and a status change', async () => {
    expect((await prisma.applications.create({ data: makeApplication() })).actor).toBe('web') // the schema default
    const created: any = await addApplication({ company_name: 'Beta', job_title: 'Dev', date_applied: '2026-11-17' })
    await updateApplicationStatus(created.data.id, 'Offer')
    expect(created.data.actor).toBe('web')
    expect((await prisma.status_history.findMany()).map((h) => [h.status, h.actor])).toEqual([['Applied', 'web'], ['Offer', 'web']])
})

test('a rejected write is not audited', async () => {
    const app = await prisma.applications.create({ data: makeApplication() })
    await addApplication({ company_name: 'Acme', job_title: 'Engineer', date_applied: '2026-11-17' }) // duplicate
    await updateApplicationStatus(app.id, 'Applied')                                                   // no-op
    await updateApplicationDetails(999, { notes: 'x', notes_from: '' })                                // missing
    await deleteHistoryItem(999)
    expect(await prisma.audit_log.count()).toBe(0)
})

test('the activity timeline shows each application write once, newest first', async () => {
    const created = await addApplication({ company_name: 'Acme', job_title: 'Engineer', date_applied: '2026-11-17' })
    const id = (created as any).data.id
    await updateApplicationStatus(id, 'Screening', '2026-11-18')
    await updateApplicationDetails(id, { notes: 'n', notes_from: '' })
    const h = await prisma.status_history.create({ data: makeStatusHistory({ application_id: id, status: 'Rejected', timestamp: '2026-11-19T12:00:00.000Z' }) })
    await deleteHistoryItem(h.id)
    const kept = await addApplication({ company_name: 'Beta', job_title: 'Analyst', date_applied: '2026-11-16' })
    await deleteApplication(id)

    const texts = (await getActivityTimeline()).items.map((i) => i.text)
    expect(texts).toEqual([
        'Deleted the application Acme - Engineer',
        'Applied to Beta - Analyst',
        'Removed Rejected from the history of Acme - Engineer',
        'Edited Acme - Engineer',
        'Acme - Engineer -> Screening',
        'Applied to Acme - Engineer',
    ])
    expect((kept as any).success).toBe(true)
})

test('CSV import audits one add per imported application (actor=web), none for a skipped duplicate', async () => {
    await prisma.applications.create({ data: makeApplication() })
    const csv = 'company_name,job_title,date_applied\nAcme,Engineer,2026-11-01\nBeta,Analyst,2026-11-02\nGamma,Dev,2026-11-03\n'
    const res: any = await importApplicationsCSV(csv)
    expect(res.success).toBe(true)
    const log = await audits()
    expect(log.map((r) => [r.entity, r.action, r.actor, payload(r).company_name])).toEqual([
        ['applications', 'add', 'web', 'Beta'], ['applications', 'add', 'web', 'Gamma'],
    ])
})
