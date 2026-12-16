/**
 * #241: link applications to postings, against a real throwaway SQLite. Suggestions never
 * write; a link is one explicit call, the same from web and MCP.
 */
import { addApplication, deleteApplication, getApplications, updateApplicationDetails } from '@/lib/application-actions'
import { getActivityTimeline } from '@/lib/activity-actions'
import { getJobPostings, markJobApplied } from '@/lib/job-actions'
import { getLinkSuggestions, linkApplication, unlinkApplication } from '@/lib/link-actions'
import { importApplicationsCSV } from '@/lib/csv-actions'
import { todayISO } from '@/lib/utils'
import { prisma, resetDb } from '@/test-utils/db'
import { makeApplication, makeJobPosting } from '@/test-utils/factories'
import { READ, RW, call } from '@/test-utils/mcp'

const write = (name: string, args: Record<string, unknown>) => call(name, args, RW)

let n = 0
const job = (over: Record<string, unknown> = {}) => prisma.job_postings.create({ data: makeJobPosting({
    external_id: `e${++n}`, job_url: `https://example.com/jobs/${n}`, verdict: 'kept', ...over }) })
const application = (over: Record<string, unknown> = {}) => prisma.applications.create({ data: makeApplication(over) })
const posting = (id: number) => prisma.job_postings.findUniqueOrThrow({ where: { id } })

beforeEach(async () => {
    await resetDb()
    process.env.ATS_API_KEY_READ_WRITE = RW
    process.env.ATS_API_KEY_READ = READ
})
afterAll(() => prisma.$disconnect())

test('suggestions for one application: url, title, company, best first, writing nothing', async () => {
    const app = await application({ job_title: 'Backend Engineer', application_url: 'https://example.com/jobs/same?utm_source=1' })
    const t1 = await job({ job_title: 'Renamed', job_url: 'https://example.com/jobs/same' })
    const t2 = await job({ company_name: 'ACME, Inc.', job_title: 'backend engineer' })
    const t3 = await job({ job_title: 'Frontend Engineer' })
    await job({ company_name: 'Globex' })
    const other = await application({ company_name: 'Other' })
    await job({ job_title: 'Backend Engineer', application_id: other.id })
    const before = await prisma.job_postings.findMany()

    const res: any = await getLinkSuggestions({ applicationId: app.id })
    expect(res.data).toHaveLength(1)
    expect(res.data[0].application.id).toBe(app.id)
    expect(res.data[0].suggestions.map((s: any) => [s.job_id, s.match])).toEqual([[t1.id, 'url'], [t2.id, 'title'], [t3.id, 'company']])
    expect(await prisma.job_postings.findMany()).toEqual(before)
    expect(await prisma.audit_log.count()).toBe(0)
    // The same answer over MCP, with the read key.
    const mcp = (await call('suggest_application_links', { application_id: app.id }, READ)).data.applications
    expect(mcp.map((d: any) => [d.application.id, d.more, d.suggestions.map((s: any) => [s.job_id, s.match])]))
        .toEqual(res.data.map((d: any) => [d.application.id, d.more, d.suggestions.map((s: any) => [s.job_id, s.match])]))
})

test('the whole list: applications with a candidate only, url and title first, pickers capped', async () => {
    const settled = await application({ company_name: 'Acme', job_title: 'Engineer' })
    const picker = await application({ company_name: 'Globex', job_title: 'Analyst' }) // newer: the match, not id, orders
    for (let i = 0; i < 7; i++) await job({ company_name: 'Globex', job_title: `Role ${i}` })
    for (let i = 0; i < 7; i++) await job()               // seven same-title postings: a title match is never cut
    await application({ company_name: 'Nowhere' })
    const linked = await application({ company_name: 'Acme', job_title: 'Linked' })
    await job({ application_id: linked.id })

    const res: any = await getLinkSuggestions()
    expect(res.data.map((d: any) => [d.application.id, d.suggestions.length, d.more])).toEqual([[settled.id, 7, 0], [picker.id, 5, 2]])
    const one: any = await getLinkSuggestions({ applicationId: picker.id })
    expect([one.data[0].suggestions.length, one.data[0].more]).toEqual([7, 0])
})

test('suggestions for one posting name the applications it may be', async () => {
    const app = await application()
    await application({ company_name: 'Globex' })
    const p = await job()
    await job()
    const res: any = await getLinkSuggestions({ jobId: p.id })
    expect(res.data.map((d: any) => [d.application.id, d.suggestions.map((s: any) => s.job_id)])).toEqual([[app.id, [p.id]]])
})

test('suggestions for a bad id, a missing row or a linked one are refused', async () => {
    const suggest = (args: Record<string, unknown>) => call('suggest_application_links', args, READ)
    expect((await suggest({ application_id: 'x' })).isError).toBe(true)
    expect((await suggest({ job_id: 'x' })).isError).toBe(true)
    expect(await suggest({ application_id: 999 })).toMatchObject({ isError: true, text: 'Application not found' })
    expect(await suggest({ job_id: 999 })).toMatchObject({ isError: true, text: 'Job posting not found' })
    const app = await application()
    const p = await job({ application_id: app.id })
    expect((await suggest({ application_id: app.id })).text).toMatch(`already linked to job ${p.id}`)
    expect((await suggest({ job_id: p.id })).text).toMatch(`already linked to application ${app.id}`)
})

test('linking from web and from MCP produces the same rows but the actor', async () => {
    const rows: any[] = []
    for (const via of ['web', 'mcp'] as const) {
        const app = await application({ company_name: `Co ${via}` })
        const p = await job({ company_name: 'Posting Co' })
        if (via === 'web') expect((await linkApplication(app.id, p.id)).success).toBe(true)
        else expect((await write('link_application', { application_id: app.id, job_id: p.id })).isError).toBe(false)
        const after = await posting(p.id)
        const log = await prisma.audit_log.findFirstOrThrow({ orderBy: { id: 'desc' } })
        const payload = JSON.parse(log.payload)
        expect([after.application_id, log.entity_id, log.actor]).toEqual([app.id, app.id, via])
        rows.push({ verdict: after.verdict, touched: after.updated_at !== null,
            audit: [log.entity, log.action], before: [payload.job_posting.id === p.id, payload.job_posting.application_id],
            application: (await prisma.applications.findUniqueOrThrow({ where: { id: app.id } })).last_updated })
    }
    expect(rows[0]).toEqual(rows[1])
    expect(rows[0]).toMatchObject({ verdict: 'kept', touched: true, audit: ['applications', 'link'], before: [true, null] })
    expect((await getActivityTimeline()).items.map((i) => i.text)).toContain('Linked Co web - Engineer to its posting')
})

test('a link is refused, not re-pointed, and the same pair twice changes nothing', async () => {
    const [a, b] = [await application({ company_name: 'A' }), await application({ company_name: 'B' })]
    const [p, q] = [await job(), await job()]
    expect((await linkApplication(a.id, p.id)).success).toBe(true)
    const audits = await prisma.audit_log.count()
    expect((await linkApplication(a.id, p.id)).success).toBe(true)
    expect(await linkApplication(b.id, p.id)).toEqual({ success: false, error: `Job ${p.id} is already linked to application ${a.id}` })
    expect(await linkApplication(a.id, q.id)).toEqual({ success: false, error: `Application ${a.id} is already linked to job ${p.id}` })
    expect(await linkApplication(999, q.id)).toEqual({ success: false, error: 'Application not found' })
    expect(await linkApplication(b.id, 999)).toEqual({ success: false, error: 'Job posting not found' })
    expect((await linkApplication(b.id, q.id, 'root' as any)).success).toBe(false)
    expect((await write('link_application', { application_id: b.id })).isError).toBe(true)
    expect((await call('link_application', { application_id: b.id, job_id: q.id }, READ)).isError).toBe(true)
    expect(await prisma.audit_log.count()).toBe(audits)
    expect((await posting(q.id)).application_id).toBeNull()
    // Deleting the application frees the posting again (#242).
    await deleteApplication(a.id)
    expect((await linkApplication(b.id, p.id)).success).toBe(true)
})

test('mark applied offers the matching application instead of failing, and writes nothing', async () => {
    const app = await application({ company_name: 'ACME', job_title: 'engineer' })
    const p = await job({ company_name: 'Acme Inc', job_title: 'Engineer' })
    const res: any = await markJobApplied(p.id, 'SWE', { state: 'all' })
    expect(res).toMatchObject({ success: false, match: { id: app.id, match: 'title' } })
    expect(res.error).toContain(`application #${app.id}`)
    expect(await write('mark_job_applied', { job_id: p.id })).toMatchObject({ isError: true, text: res.error })
    expect([(await posting(p.id)).application_id, await prisma.applications.count(), await prisma.audit_log.count()]).toEqual([null, 1, 0])
    // The operator says it is another application, also when the names are equal as written.
    const same = await application({ company_name: 'Globex', job_title: 'Analyst' })
    const g = await job({ company_name: 'Globex', job_title: 'Analyst' })
    expect(((await markJobApplied(g.id, undefined, { state: 'all' })) as any).match.id).toBe(same.id)
    expect((await markJobApplied(g.id, undefined, { state: 'all' }, 'web', { createNew: true })).success).toBe(true)
    expect((await write('mark_job_applied', { job_id: p.id, create_new: true })).isError).toBe(false)
    expect((await posting(p.id)).application_id).not.toBe(app.id)
})

test('mark applied: a company match is no match, and one linked to another posting is another application', async () => {
    const other = await application({ job_title: 'Accountant' })
    const linked = await application({ job_title: 'Engineer' })
    await job({ job_title: 'Engineer', application_id: linked.id })
    const p = await job({ job_title: 'Engineer' })
    expect((await markJobApplied(p.id, undefined, { state: 'all' })).success).toBe(true)
    expect(await prisma.applications.count({ where: { job_title: 'Engineer' } })).toBe(2)
    const q = await job({ job_title: 'Analyst' })
    expect((await markJobApplied(q.id, undefined, { state: 'all' })).success).toBe(true)
    expect(other.job_title).toBe('Accountant')
})

test('mark applied takes a date, default today, and rejects one that is not a date', async () => {
    const [p, q, r] = [await job({ job_title: 'A' }), await job({ job_title: 'B' }), await job({ job_title: 'C' })]
    expect(((await markJobApplied(p.id, undefined, { state: 'all' })) as any).data.date_applied).toBe(todayISO())
    expect((await write('mark_job_applied', { job_id: q.id, date: '2026-11-02' })).isError).toBe(false)
    const app = await prisma.applications.findFirstOrThrow({ where: { job_title: 'B' }, include: { status_history: true } })
    expect([app.date_applied, app.status_history[0].timestamp]).toEqual(['2026-11-02', '2026-11-02T00:00:00.000Z'])
    for (const date of ['2026-02-30', '11/02/2026', '']) {
        expect(await markJobApplied(r.id, undefined, { state: 'all' }, 'mcp', { date })).toEqual({ success: false, error: 'date must be a YYYY-MM-DD date' })
        expect((await write('mark_job_applied', { job_id: r.id, date })).isError).toBe(true)
    }
    expect((await write('mark_job_applied', { job_id: r.id, create_new: 'yes' })).isError).toBe(true)
    expect((await posting(r.id)).application_id).toBeNull()
})

test('an application recorded with a job_id is linked in the same write, or not recorded at all', async () => {
    const p = await job()
    const body = { company_name: 'Acme', job_title: 'Engineer', date_applied: '2026-11-17', job_id: p.id }
    expect((await write('record_application', body)).isError).toBe(false)
    const app = await prisma.applications.findFirstOrThrow()
    expect(await posting(p.id)).toMatchObject({ application_id: app.id })
    expect((await prisma.audit_log.findMany({ orderBy: { id: 'asc' } })).map((a) => [a.action, a.actor])).toEqual([['add', 'mcp'], ['link', 'mcp']])
    expect((await write('record_application', { ...body, job_title: 'Other' })).text).toContain('is already linked') // posting taken
    expect((await addApplication({ ...body, job_title: 'Third', job_id: 999 })).success).toBe(false)
    expect((await write('record_application', { ...body, job_title: 'Fourth', job_id: 'x' })).isError).toBe(true)
    expect(await prisma.applications.count()).toBe(1)
})

test('a fetched posting shows the unlinked application it may be; linked ones and company matches do not', async () => {
    const app = await application()
    await application({ company_name: 'Globex', job_title: 'Accountant' })
    const p = await job()
    const company = await job({ company_name: 'Globex', job_title: 'Engineer' })
    const rows = async () => new Map((await getJobPostings({ state: 'all' })).data.map((r: any) => [r.id, r.applied_match]))
    expect((await rows()).get(p.id)).toMatchObject({ id: app.id, match: 'title', date_applied: '2026-01-01' })
    expect((await rows()).get(company.id)).toBeNull()
    expect((await getApplications({ search: 'Acme' })).data[0].job_posting).toBeNull()
    await linkApplication(app.id, p.id)
    expect((await rows()).get(p.id)).toBeNull()
    await application() // another unlinked one with the same names: a linked posting is still no match
    expect((await rows()).get(p.id)).toBeNull()
    await prisma.applications.deleteMany({ where: { job_posting: { is: null }, company_name: 'Acme' } })
    expect((await getApplications({ search: 'Acme' })).data[0].job_posting).toEqual({ id: p.id })
})

// #321: an application created with the URL of exactly one stored, unlinked posting is
// linked to it, from each entry point; nothing else ever links by itself.
const URL_A = 'https://boards.example.com/acme/jobs/41'

test('the web form links a new application to the one posting with its URL; unlink holds through an edit', async () => {
    const p = await job({ job_title: 'Renamed', job_url: URL_A })
    const res: any = await addApplication({ company_name: 'Other Name', job_title: 'Engineer', date_applied: '2026-12-01',
        application_url: `${URL_A}/?utm_source=x` })
    expect(res).toMatchObject({ success: true, data: { linked_job_id: p.id } })
    expect((await posting(p.id)).application_id).toBe(res.data.id)
    expect((await prisma.audit_log.findMany({ orderBy: { id: 'asc' } })).map((a) => [a.action, a.actor])).toEqual([['add', 'web'], ['link', 'web']])

    expect(await unlinkApplication(res.data.id)).toEqual({ success: true, data: { application_id: res.data.id, job_id: p.id } })
    expect((await posting(p.id)).application_id).toBeNull()
    expect((await updateApplicationDetails(res.data.id, { notes: 'edited', notes_from: '', application_url: URL_A })).success).toBe(true)
    expect((await posting(p.id)).application_id).toBeNull()
    expect((await getActivityTimeline()).items.map((i) => i.text)).toContain('Unlinked Other Name - Engineer from its posting')
    expect(await unlinkApplication(res.data.id)).toEqual({ success: false, error: `Application ${res.data.id} is not linked to a posting` })
    expect(await unlinkApplication(999)).toEqual({ success: false, error: 'Application not found' })
})

test('no link when two postings share the URL, when the one posting is linked, or with no URL match', async () => {
    const [p, q] = [await job({ job_url: URL_A }), await job({ source: 'feed', job_url: URL_A })]
    const two: any = await addApplication({ company_name: 'Acme', job_title: 'Two', date_applied: '2026-12-01', application_url: URL_A })
    expect(two.data.linked_job_id).toBeNull()
    expect([(await posting(p.id)).application_id, (await posting(q.id)).application_id]).toEqual([null, null])
    // Still a suggestion, both postings.
    const s: any = await getLinkSuggestions({ applicationId: two.data.id })
    expect(s.data[0].suggestions.filter((x: any) => x.match === 'url').map((x: any) => x.job_id).sort()).toEqual([p.id, q.id].sort())

    const taken = await application({ company_name: 'Acme', job_title: 'Taken' })
    const r = await job({ job_url: 'https://boards.example.com/acme/jobs/42', application_id: taken.id })
    const late: any = await addApplication({ company_name: 'Acme', job_title: 'Late', date_applied: '2026-12-01',
        application_url: 'https://boards.example.com/acme/jobs/42' })
    expect([late.success, late.data.linked_job_id, (await posting(r.id)).application_id]).toEqual([true, null, taken.id])
    const none: any = await addApplication({ company_name: 'Acme', job_title: 'None', date_applied: '2026-12-01',
        application_url: 'https://boards.example.com/acme/jobs/43' })
    expect(none.data.linked_job_id).toBeNull()
})

test('a URL-linked application is checked for duplicates as one given its job_id', async () => {
    const old = await application({ company_name: 'Acme', job_title: 'Engineer' })
    await job({ application_id: old.id })
    const p = await job({ job_url: URL_A }) // the re-posted job
    const res: any = await addApplication({ company_name: 'Acme', job_title: 'Engineer', date_applied: '2026-12-01', application_url: URL_A })
    expect([res.success, res.data?.linked_job_id]).toEqual([true, p.id])
    const plain: any = await addApplication({ company_name: 'Acme', job_title: 'Engineer', date_applied: '2026-12-01' })
    expect([plain.success, plain.error]).toEqual([false, `Application for Acme - Engineer already exists (#${old.id})`])
})

test('a CSV row whose posting was linked after the lookup is added unlinked; the import goes on', async () => {
    const other = await application({ company_name: 'Other' })
    const p = await job({ job_url: URL_A, application_id: other.id })
    // The lookup read the posting before it was linked.
    const spy = jest.spyOn(prisma.job_postings, 'findMany').mockResolvedValueOnce([{ id: p.id, job_url: URL_A, application_id: null }] as any)
    const csv = ['company_name,job_title,date_applied,application_url', `Acme,Late,2026-12-01,${URL_A}`, 'Acme,Next,2026-12-01,'].join('\n')
    const res: any = await importApplicationsCSV(csv)
    spy.mockRestore()
    expect(res).toMatchObject({ success: true, added: 2, linked: 0, errors: [] })
    expect((await posting(p.id)).application_id).toBe(other.id)
})

test('a CSV import links each row with exactly one URL match, with one posting lookup, and counts them', async () => {
    const p = await job({ job_url: URL_A })
    const [q, r] = [await job({ job_url: 'https://boards.example.com/acme/jobs/2' }), await job({ source: 'feed', job_url: 'https://boards.example.com/acme/jobs/2' })]
    const csv = ['company_name,job_title,date_applied,application_url',
        `Acme,One,2026-12-01,${URL_A}`,
        `Acme,Again,2026-12-01,${URL_A}`, // the posting is taken by the row above
        'Acme,Shared,2026-12-01,https://boards.example.com/acme/jobs/2',
        'Acme,Plain,2026-12-01,'].join('\n')
    const spy = jest.spyOn(prisma.job_postings, 'findMany')
    const res: any = await importApplicationsCSV(csv)
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
    expect(res).toMatchObject({ success: true, added: 4, linked: 1, skipped: 0, errors: [] })
    const one = await prisma.applications.findFirstOrThrow({ where: { job_title: 'One' } })
    expect((await posting(p.id)).application_id).toBe(one.id)
    expect([(await posting(q.id)).application_id, (await posting(r.id)).application_id]).toEqual([null, null])
})
