/**
 * The web's intake funnel (lib/intake-funnel.ts), the one implementation of the rule,
 * against the case in apps/worker/tests/fixtures/intake-funnel-cases.json, and its `open`
 * and cut reasons against the remaining set and the cuts the web list and MCP read.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { getActivityStatus } from '@/lib/activity-actions'
import { getJobPostings } from '@/lib/job-actions'
import type { FunnelWindow, IntakeFunnel } from '@/lib/intake-funnel'
import { prisma, resetDb } from '@/test-utils/db'
import { makeApplication, makeJobPosting } from '@/test-utils/factories'
import { READ, RW, call } from '@/test-utils/mcp'

interface Case {
    now: string
    runs: { started_at: string; status: string; counts: unknown }[]
    postings: { created_at: string; verdict: string; source_state: string; applied?: boolean
        override: string | null; requirements_result: string | null }[]
    expected: IntakeFunnel
}
const CASE: Case = JSON.parse(readFileSync(
    path.join(__dirname, '../../../worker/tests/fixtures/intake-funnel-cases.json'), 'utf8'))

beforeEach(resetDb)
afterEach(() => jest.restoreAllMocks())
afterAll(() => prisma.$disconnect())

function expectReconciled(w: FunnelWindow) {
    let left = w.stages[0].input
    for (const s of w.stages) {
        expect([s.stage, s.input, s.output]).toEqual([s.stage, left, left - Object.values(s.reasons).reduce((a, b) => a + b, 0)])
        left = s.output
    }
    expect(left).toBe(w.open)
}

test("the funnel matches the shared case and every stage takes the previous stage's output", async () => {
    for (const r of CASE.runs) {
        await prisma.pass_records.create({ data: { started_at: r.started_at, status: r.status, config_json: '{}',
            counts_json: typeof r.counts === 'string' ? r.counts : JSON.stringify(r.counts) } })
    }
    for (const [i, p] of Array.from(CASE.postings.entries())) {
        const app = p.applied ? await prisma.applications.create({ data: makeApplication({ company_name: `f${i}` }) }) : null
        const row = await prisma.job_postings.create({ data: makeJobPosting({ external_id: `f${i}`, created_at: p.created_at,
            verdict: p.verdict, source_state: p.source_state, application_id: app?.id ?? null }) })
        if (p.requirements_result !== null) {
            await prisma.requirements_verdicts.create({ data: { job_posting_id: row.id, state: 'complete', result_json: p.requirements_result,
                backend: 'ollama', evaluator_version: 'v', last_attempted_at: 'x', created_at: 'x' } })
        }
        if (p.override) {
            await prisma.overrides.create({ data: { job_posting_id: row.id, decision: p.override,
                actor: 'mcp', created_at: 'x' } })
        }
    }
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse(CASE.now))
    const { funnel } = await getActivityStatus()
    expect(funnel).toEqual(CASE.expected)
    expectReconciled(funnel.latest_pass!)
    expectReconciled(funnel.last_7_days)
})

test("the funnel's open is the kept postings its passes stored, and its cuts are counted by the reason MCP gives", async () => {
    process.env.ATS_API_KEY_READ = READ
    process.env.ATS_API_KEY_READ_WRITE = RW
    const started = new Date(Date.now() - 3_600_000).toISOString()
    await prisma.pass_records.create({ data: { started_at: started, status: 'ok', config_json: '{}',
        counts_json: JSON.stringify({ fetch: { listed: 8, inserted: 8, already_stored: 0 }, feed: {} }) } })
    const disqualified = '{"requirements": {"location": {"pass": false, "note": ""}}, "disqualified": true}'
    const add = async (id: string, verdict: string, extra: { override?: string; result?: string; applied?: boolean;
        closed?: boolean } = {}) => {
        const app = extra.applied ? await prisma.applications.create({ data: makeApplication({ company_name: id }) }) : null
        const row = await prisma.job_postings.create({ data: makeJobPosting({ external_id: id, job_url: `https://x/${id}`,
            created_at: started, verdict, source_state: extra.closed ? 'closed' : 'available', application_id: app?.id ?? null }) })
        if (extra.result) {
            await prisma.requirements_verdicts.create({ data: { job_posting_id: row.id, state: 'complete', result_json: extra.result,
                backend: 'ollama', evaluator_version: 'v', last_attempted_at: 'x', created_at: 'x' } })
        }
        if (extra.override) {
            await prisma.overrides.create({ data: { job_posting_id: row.id, decision: extra.override, actor: 'web', created_at: 'x' } })
        }
    }
    await add('kept', 'kept')
    await add('rescued', 'cut', { override: 'kept', result: disqualified })
    await add('cut-by-human', 'kept', { override: 'cut' })
    await add('cut-by-requirements', 'cut', { result: disqualified })
    await add('cut-by-triage', 'cut')
    await add('applied', 'kept', { applied: true })
    await add('closed', 'kept', { closed: true })
    await add('in-progress', 'in_progress')
    // Kept, but stored by an earlier pass: in the remaining set, not in this pass's funnel.
    await prisma.job_postings.create({ data: makeJobPosting({ external_id: 'earlier', job_url: 'https://x/earlier',
        created_at: new Date(Date.now() - 7_200_000).toISOString(), verdict: 'kept' }) })

    const { funnel } = await getActivityStatus()
    const { total } = await getJobPostings({ state: 'kept' })
    const overview = await call('get_ats_overview')
    const listed = await call('list_jobs', {})
    expect([funnel.latest_pass!.open, funnel.last_7_days.open, overview.data.intake_funnel.latest_pass.open]).toEqual([2, 2, 2])
    // The remaining set holds those two and the earlier pass's one.
    expect([listed.data.total, total]).toEqual([3, 3])
    const cuts = (await call('list_jobs', { state: 'cut' })).data.items as { reason: { by: string } }[]
    const byReason = { requirements: 0, triage: 0, human: 0 } as Record<string, number>
    for (const c of cuts) byReason[c.reason.by] += 1
    expect(funnel.latest_pass!.stages.find((s) => s.stage === 'cut')!.reasons).toEqual(byReason)
    expect(byReason).toEqual({ requirements: 1, triage: 1, human: 1 })
    expectReconciled(funnel.latest_pass!)
})

test('no pass recorded: no latest pass, an empty window', async () => {
    const { funnel } = await getActivityStatus()
    expect(funnel.latest_pass).toBeNull()
    expect([funnel.last_7_days.passes, funnel.last_7_days.open]).toEqual([0, 0])
})
