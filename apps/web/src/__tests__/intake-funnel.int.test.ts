/**
 * The web's intake funnel (lib/intake-funnel.ts), the one implementation of the rule,
 * against the case in fixtures/intake-funnel-cases.json, and its `kept`
 * and cut reasons against the remaining set and the cuts the web list and MCP read.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { getActivityStatus } from '@/lib/activity-actions'
import { getJobPostings } from '@/lib/job-actions'
import type { IntakeFunnel, PassFunnel, WindowFunnel } from '@/lib/intake-funnel'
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
    path.join(__dirname, 'fixtures/intake-funnel-cases.json'), 'utf8'))

beforeEach(resetDb)
afterEach(() => jest.restoreAllMocks())
afterAll(() => prisma.$disconnect())

function expectReconciled(w: PassFunnel | WindowFunnel) {
    let left = w.stages[0].input
    for (const s of w.stages) {
        expect([s.stage, s.input, s.output]).toEqual([s.stage, left, left - Object.values(s.reasons).reduce((a, b) => a + b, 0)])
        left = s.output
    }
    expect(left).toBe(w.kept)
    expect(w.stages.flatMap((s) => Object.values(s.reasons)).every((v) => v >= 0)).toBe(true)
}

test("the funnel matches its case and every stage takes the previous stage's output", async () => {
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
    expect(funnel.last_7_days.stored).toBe(funnel.last_7_days.stages[0].input)
})

test("the funnel's kept is the kept postings its passes stored, and its cuts are counted by the reason MCP gives", async () => {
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
    expect([funnel.latest_pass!.kept, funnel.last_7_days.kept, overview.data.intake_funnel.latest_pass.kept]).toEqual([2, 2, 2])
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
    expect([funnel.last_7_days.passes, funnel.last_7_days.stored, funnel.last_7_days.kept]).toEqual([0, 0, 0])
})

const pass = (started_at: string, counts: unknown, status = 'ok') => prisma.pass_records.create({ data: {
    started_at, status, config_json: '{}', counts_json: typeof counts === 'string' ? counts : JSON.stringify(counts) } })

test('a listing that several passes list counts once in the 7 days, as the posting one of them stored', async () => {
    const [first, second] = [2, 1].map((days) => new Date(Date.now() - days * 86_400_000).toISOString())
    await pass(first, { fetch: { listed: 10, dropped_title: 7, inserted: 3, already_stored: 0 }, feed: {} })
    await pass(second, { fetch: { listed: 10, dropped_title: 7, inserted: 0, already_stored: 3 }, feed: {} })
    for (const id of ['a', 'b', 'c']) await prisma.job_postings.create({ data: makeJobPosting({ external_id: id, created_at: first }) })
    const { funnel } = await getActivityStatus()
    expect(funnel.last_7_days).toMatchObject({ passes: 2, stored: 3, kept: 0 })
    expect(funnel.last_7_days.stages.map((s) => s.stage)).toEqual(['in_progress', 'cut', 'closed'])
    expect(funnel.latest_pass!.stages.map((s) => [s.stage, s.input])).toEqual(
        [['dropped', 10], ['new', 3], ['in_progress', 0], ['cut', 0], ['closed', 0]])
})

test('postings of a board that failed after storing them count as listed, so nothing is negative', async () => {
    const started = new Date(Date.now() - 3_600_000).toISOString()
    // The worker took the failed board's listings out of the record; its two postings stay stored.
    await pass(started, { fetch: { boards_failed: 1, listed: 5, dropped_title: 4, inserted: 1, already_stored: 0 }, feed: {} })
    for (const id of ['a', 'b', 'c']) await prisma.job_postings.create({ data: makeJobPosting({ external_id: id, created_at: started }) })
    const { funnel } = await getActivityStatus()
    expect(funnel.latest_pass!.stages.slice(0, 2)).toEqual([
        { stage: 'dropped', input: 7, reasons: { title: 4, age: 0, feed_gate: 0 }, output: 3 },
        { stage: 'new', input: 3, reasons: { already_stored: 0, duplicate: 0, unreadable: 0, closed: 0, unaccounted: 0 }, output: 3 }])
    expectReconciled(funnel.latest_pass!)
    expectReconciled(funnel.last_7_days)
})

test('the latest pass is the newest one with intake figures, also when it is older than 7 days', async () => {
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
    await pass(ago(30), { fetch: { listed: 1 }, feed: {} })
    await pass(ago(20), { fetch: { listed: 2 }, feed: {} })
    // None of these has them: killed before the feed, unreadable, of another shape.
    await pass(ago(19), { fetch: { listed: 3 } }, 'failed')
    for (const counts of ['not json', '', '[]', '5', { fetch: 1, feed: {} }, { fetch: {}, feed: [] }]) await pass(ago(18), counts)
    await pass(ago(2), {}, 'failed')
    await pass(ago(0), {}, 'running')
    const { funnel } = await getActivityStatus()
    expect([funnel.latest_pass!.stages[0].input, funnel.last_7_days.passes, funnel.last_7_days.passes_without_intake]).toEqual([2, 0, 1])
    await pass(ago(1), { fetch: { listed: 4 }, feed: {} })
    expect((await getActivityStatus()).funnel.latest_pass!.stages[0].input).toBe(4)
})
