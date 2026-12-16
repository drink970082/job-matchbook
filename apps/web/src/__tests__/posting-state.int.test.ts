/**
 * A stored posting's state, derived in one place (lib/posting-state.mjs): every case below
 * reads the same through one posting (`getJobPosting`, what MCP get_job reads), the list's
 * state filter (`getJobPostings`), the counts (`getStateCounts`, MCP get_ats_overview) and the badge.
 */
import { getJobPosting, getJobPostings, getJobsMode, getNewJobsCount, getStateCounts, markJobApplied, setOverride } from '@/lib/job-actions'
import { POSTING_STATES } from '@/lib/posting-state.mjs'
import { prisma, resetDb } from '@/test-utils/db'
import { makeJobPosting } from '@/test-utils/factories'

type Case = { name: string; verdict: string; source_state: string; override: string | null; applied?: boolean; state: string | null }
// First match: an application -> no state; closed; the override; the verdict, where a value no
// code writes -> no state.
const CASES: Case[] = [
    { name: 'in progress', verdict: 'in_progress', source_state: 'available', override: null, state: 'in_progress' },
    { name: 'kept, source state unknown', verdict: 'kept', source_state: 'unknown', override: null, state: 'kept' },
    { name: 'cut', verdict: 'cut', source_state: 'available', override: null, state: 'cut' },
    { name: 'cut rescued', verdict: 'cut', source_state: 'available', override: 'kept', state: 'kept' },
    { name: 'kept cut by the human', verdict: 'kept', source_state: 'available', override: 'cut', state: 'cut' },
    { name: 'in progress cut by the human', verdict: 'in_progress', source_state: 'available', override: 'cut', state: 'cut' },
    { name: 'kept then closed', verdict: 'kept', source_state: 'closed', override: null, state: 'closed' },
    { name: 'rescued then closed', verdict: 'cut', source_state: 'closed', override: 'kept', state: 'closed' },
    { name: 'unknown verdict', verdict: 'no_such_verdict', source_state: 'available', override: null, state: null },
    { name: 'unknown verdict, closed', verdict: 'no_such_verdict', source_state: 'closed', override: null, state: 'closed' },
    { name: 'kept and applied', verdict: 'kept', source_state: 'available', override: null, applied: true, state: null },
    { name: 'cut, rescued and applied', verdict: 'cut', source_state: 'closed', override: 'kept', applied: true, state: null },
]

beforeEach(resetDb)
afterAll(() => prisma.$disconnect())

async function posting(over: Record<string, unknown>) {
    return prisma.job_postings.create({ data: makeJobPosting({ source_state: 'available', ...over }) })
}

async function seedCases() {
    for (const c of CASES) {
        const app = c.applied ? await prisma.applications.create({ data: { company_name: c.name, job_title: 'Engineer',
            date_applied: '2026-01-01', status: 'Applied' } }) : null
        const p = await posting({ external_id: c.name, source_state: c.source_state, verdict: c.verdict, application_id: app?.id ?? null })
        if (c.override) {
            await prisma.overrides.create({ data: { job_posting_id: p.id, decision: c.override, actor: 'mcp', created_at: 'x' } })
        }
    }
}

const names = (cases: Case[]) => cases.map((c) => c.name).sort()
// Every stored posting, in a state or none, as getJobPosting reads it, by external id.
async function readAll() {
    const stored = await prisma.job_postings.findMany({ select: { id: true } })
    const rows = await Promise.all(stored.map(({ id }) => getJobPosting(id)))
    return Object.fromEntries(rows.map((j) => [j!.external_id, j!]))
}
const ids = (rows: any[]) => rows.map((j) => j.external_id).sort()

test('every row reports its state', async () => {
    await seedCases()
    const byName = await readAll()
    expect(Object.keys(byName)).toHaveLength(CASES.length)
    for (const c of CASES) expect([c.name, byName[c.name].state, byName[c.name].verdict]).toEqual([c.name, c.state, c.verdict])
})

test('each state lists exactly its cases, the counts agree, and kept is the default', async () => {
    await seedCases()
    const counts = await getStateCounts()
    for (const state of POSTING_STATES) {
        const { data, total } = await getJobPostings({ state, size: 100 })
        const expected = names(CASES.filter((c) => c.state === state))
        expect([state, ids(data)]).toEqual([state, expected])
        expect([state, total, counts[state]]).toEqual([state, expected.length, expected.length])
    }
    expect(counts.none).toBe(CASES.filter((c) => c.state === null).length)
    expect(ids((await getJobPostings({ size: 100 })).data)).toEqual(names(CASES.filter((c) => c.state === 'kept')))
})

test('a requirements cut rescued by kept enters the kept list and the badge', async () => {
    const today = new Date().toISOString()
    const p = await posting({ external_id: 'gone', verdict: 'cut', created_at: today })
    expect((await getJobPostings({})).data).toEqual([])
    expect(await getNewJobsCount()).toBe(0)
    expect((await setOverride(p.id, 'kept', 'wrong cut')).success).toBe(true)
    // A content change after the override does not void it.
    await prisma.job_postings.update({ where: { id: p.id }, data: { description: 'changed' } })
    const { data } = await getJobPostings({})
    expect(ids(data)).toEqual(['gone'])
    expect(data[0].override).toMatchObject({ decision: 'kept', reason: 'wrong cut', actor: 'web' })
    expect(await getNewJobsCount()).toBe(1)
    // Not interested cuts it again.
    await setOverride(p.id, 'cut', 'Not interested (web)')
    expect((await getJobPostings({})).data).toEqual([])
    expect(await setOverride(p.id, 'keep', undefined)).toEqual({ success: false, error: 'decision must be kept or cut' })
})

test('each row shows the profile version its verdict was judged under', async () => {
    const triaged = await posting({ external_id: 'triaged', verdict: 'kept' })
    const cut = await posting({ external_id: 'cut', verdict: 'cut' })
    await posting({ external_id: 'waiting' })
    for (const id of [triaged.id, cut.id]) {
        await prisma.requirements_verdicts.create({ data: { job_posting_id: id, state: 'complete', result_json: '{}',
            backend: 'ollama', evaluator_version: 'v', last_attempted_at: 'x', created_at: 'x', profile_version: 2 } })
    }
    await prisma.triage_verdicts.create({ data: { job_posting_id: triaged.id, state: 'complete', verdict: 'kept',
        reasons_json: '["role_match"]', profile_version: 3, last_attempted_at: 'x', created_at: 'x' } })
    const byName = await readAll()
    expect([byName.triaged.profile_version, byName.cut.profile_version, byName.waiting.profile_version])
        .toEqual([3, 2, null])
    expect(byName.triaged.reason).toEqual({ by: 'triage', codes: ['role_match'], text: null })
})

test('a posting that closed, was cut or got its verdict after the list loaded can be marked applied, and leaves every state', async () => {
    const changes = [
        { listed: 'kept', since: { source_state: 'closed' } },
        { listed: 'kept', since: { verdict: 'cut' } },
        { listed: 'in_progress', since: { verdict: 'kept' } },
    ] as const
    for (const [i, { listed, since }] of changes.entries()) {
        const p = await posting({ external_id: `p${i}`, job_title: `Role ${i}`, verdict: listed })
        expect((await getJobPostings({ state: listed })).data.map((r) => r.id)).toEqual([p.id])
        await prisma.job_postings.update({ where: { id: p.id }, data: since })
        const marked: any = await markJobApplied(p.id, 'SWE')
        expect(marked).toMatchObject({ success: true, data: { status: 'Applied', category: 'SWE' } })
        expect((await prisma.job_postings.findUniqueOrThrow({ where: { id: p.id } })).application_id).toBe(marked.data.id)
        expect(await getStateCounts()).toEqual({ in_progress: 0, kept: 0, cut: 0, closed: 0, none: i + 1 })
        expect(await markJobApplied(p.id, 'SWE')).toEqual({ success: false, error: 'Job is not eligible to mark applied' })
    }
    expect(await prisma.applications.count()).toBe(changes.length)
})

test('two Mark Applied calls at once record one application', async () => {
    const p = await posting({ verdict: 'kept' })
    const answers = await Promise.all([markJobApplied(p.id, 'SWE'), markJobApplied(p.id, 'SWE', 'mcp', { createNew: true })])
    expect(answers.filter((a) => a.success)).toHaveLength(1)
    expect(answers.find((a) => !a.success)).toEqual({ success: false, error: 'Job is not eligible to mark applied' })
    expect([await prisma.applications.count(), await prisma.status_history.count(), await prisma.audit_log.count()]).toEqual([1, 1, 1])
})

test('the filter rejects retired stages and keys', async () => {
    await expect(getJobPostings({ bucket: 'matched' } as any)).rejects.toThrow('Unsupported job filter: bucket')
    await expect(getJobPostings({ sort: 'score' } as any)).rejects.toThrow('Unsupported job filter: sort')
    await expect(getJobPostings({ stage: 'keep' } as any)).rejects.toThrow('Unsupported job filter: stage')
    for (const state of ['all', 'for_you', 'keep', 'skip', 'discarded', 'pending', 'other', 'removed']) {
        await expect(getJobPostings({ state } as any)).rejects.toThrow('Unsupported posting state')
    }
})

test('the mode line follows whether triage is configured in the profile', async () => {
    expect(await getJobsMode()).toBe('requirements')
    await prisma.candidate_profile.create({ data: { id: 1, actor: 'config', updated_at: 'x' } })
    expect(await getJobsMode()).toBe('requirements')
    await prisma.candidate_profile.update({ where: { id: 1 }, data: { custom_triage_context: '{"profile_text":"{}","yoe_context":""}' } })
    expect(await getJobsMode()).toBe('triage')
    await prisma.candidate_profile.update({ where: { id: 1 }, data: { custom_triage_context: null, target_roles: '["Engineer"]' } })
    expect(await getJobsMode()).toBe('triage')
})
