/**
 * A stored posting's state, derived in one place (lib/posting-state.mjs): every case below
 * reads the same through one posting (`getJobPosting`, what MCP get_job reads), the list's
 * state filter (`getJobPostings`), the counts (`getStateCounts`, MCP get_ats_overview) and the badge.
 */
import { clearOverride, cutJob, getJobPosting, getJobPostings, getNewJobsCount, getStateCounts, markJobApplied, rescueJob, setOverride, undoOverride } from '@/lib/job-actions'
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
    await setOverride(p.id, 'cut', 'Not interested')
    expect((await getJobPostings({})).data).toEqual([])
    expect(await setOverride(p.id, 'keep', undefined)).toEqual({ success: false, error: 'decision must be kept or cut' })
})

// Rescue decides on the stored verdict: a human cut over anything but a cut verdict is
// cleared, so an unjudged posting is never kept by accident; a cut verdict gets `kept`.
test('rescue of a human cut answers the stored verdict, or kept over a cut one; Undo restores the cut with its actor', async () => {
    for (const { verdict, rescued, override } of [
        { verdict: 'in_progress', rescued: 'in_progress', override: null },
        { verdict: 'kept', rescued: 'kept', override: null },
        { verdict: 'cut', rescued: 'kept', override: { decision: 'kept', reason: 'Rescued', actor: 'web' } },
    ]) {
        const p = await posting({ external_id: verdict, verdict })
        expect(await setOverride(p.id, 'cut', 'not for me', 'mcp')).toMatchObject({ success: true, state: 'cut' })
        const before = await prisma.overrides.findUniqueOrThrow({ where: { job_posting_id: p.id } })
        const rescue: any = await rescueJob(p.id)
        expect([verdict, rescue.success, rescue.state]).toEqual([verdict, true, rescued])
        expect(await getJobPosting(p.id)).toMatchObject({ state: rescued, override })
        expect(await undoOverride(p.id, rescue.change)).toMatchObject({ success: true, state: 'cut' })
        expect(await prisma.overrides.findUniqueOrThrow({ where: { job_posting_id: p.id } }))
            .toEqual({ ...before, id: expect.any(Number) })
        // Who clicked Undo is in the audit log, whoever made the override it restored.
        expect((await prisma.audit_log.findFirstOrThrow({ orderBy: { id: 'desc' } })).actor).toBe('web')
    }
})

test('rescue of a posting that is not cut any more writes nothing', async () => {
    for (const [verdict, decision] of [['in_progress', null], ['kept', null], ['cut', 'kept']] as const) {
        const p = await posting({ external_id: verdict, verdict })
        if (decision) await setOverride(p.id, decision, 'from the client', 'mcp')
        const audits = await prisma.audit_log.count()
        expect(await rescueJob(p.id)).toEqual({ success: true, state: decision ?? verdict, change: null })
        expect((await getJobPosting(p.id))?.override ?? null).toEqual(decision
            ? expect.objectContaining({ decision, reason: 'from the client', actor: 'mcp' }) : null)
        expect(await prisma.audit_log.count()).toBe(audits)
    }
    expect(await rescueJob(999)).toEqual({ success: false, error: 'Job 999 not found' })
})

test('Not interested over a stored cut writes nothing; that cut, whoever made it, is still rescued', async () => {
    const audits = () => prisma.audit_log.count({ where: { entity: 'overrides' } })
    for (const [verdict, rescued] of [['in_progress', 'in_progress'], ['kept', 'kept'], ['cut', 'kept']] as const) {
        for (const by of ['web', 'mcp'] as const) {
            const p = await posting({ external_id: `${verdict}-${by}`, verdict })
            // The first cut: its answer lost, another tab's, or the AI client's.
            if (by === 'web') await cutJob(p.id)
            else await setOverride(p.id, 'cut', 'too far', 'mcp')
            const [before, count] = [await prisma.overrides.findUniqueOrThrow({ where: { job_posting_id: p.id } }), await audits()]
            expect(await cutJob(p.id)).toEqual({ success: true, state: 'cut', change: null })
            expect(await prisma.overrides.findUniqueOrThrow({ where: { job_posting_id: p.id } })).toEqual(before)
            expect(await audits()).toBe(count)
            expect(await rescueJob(p.id)).toMatchObject({ success: true, state: rescued })
        }
    }
    const closed = await posting({ external_id: 'closed', verdict: 'kept', source_state: 'closed' })
    await cutJob(closed.id)
    expect(await cutJob(closed.id)).toEqual({ success: true, state: 'closed', change: null })
    expect(await cutJob(999)).toEqual({ success: false, error: 'Job 999 not found' })
})

test('two cuts at once, as from two tabs, store one, and its Undo returns the posting to its verdict', async () => {
    const p = await posting({ verdict: 'kept' })
    const answers: any[] = await Promise.all([cutJob(p.id), cutJob(p.id)])
    expect(answers.map((a) => [a.success, a.state])).toEqual([[true, 'cut'], [true, 'cut']])
    const changes = answers.map((a) => a.change).filter((c) => c != null)
    expect(changes).toHaveLength(1)
    expect(await undoOverride(p.id, changes[0])).toMatchObject({ success: true, state: 'kept' })
})

test('Not interested over a rescue replaces it, and Undo brings the rescue back', async () => {
    const p = await posting({ verdict: 'cut' })
    await setOverride(p.id, 'kept', 'operator wants it', 'mcp')
    const cut: any = await cutJob(p.id)
    expect(cut).toMatchObject({ state: 'cut', data: { decision: 'cut', reason: 'Not interested', actor: 'web' } })
    expect(await undoOverride(p.id, cut.change)).toMatchObject({ success: true, state: 'kept', data: { reason: 'operator wants it', actor: 'mcp' } })
})

test('Undo is refused when the audit row does not say what the write replaced', async () => {
    const p = await posting({ verdict: 'kept' })
    await cutJob(p.id)
    for (const [action, payload] of [['update', '{}'], ['update', '{"before":null,"after":{}}'], ['update', '{"before":{"decision":"maybe","actor":"web"}}'],
        ['remove', 'null'], ['remove', 'not json'], ['rename', '{}']]) {
        const { id } = await prisma.audit_log.create({ data: { at: 'x', actor: 'web', action, entity: 'overrides', entity_id: p.id, payload } })
        expect([action, payload, await undoOverride(p.id, id)])
            .toEqual([action, payload, { success: false, error: 'what it replaced is not recorded', state: 'cut' }])
        expect((await getJobPosting(p.id))?.override).toMatchObject({ decision: 'cut' })
    }
})

test('cut, Undo and clear answer with the state over each stored verdict', async () => {
    for (const verdict of ['in_progress', 'kept', 'cut']) {
        const p = await posting({ external_id: verdict, verdict })
        const cut: any = await setOverride(p.id, 'cut', undefined)
        expect(cut.state).toBe('cut')
        expect(await undoOverride(p.id, cut.change)).toMatchObject({ success: true, state: verdict })
        expect(await prisma.overrides.count()).toBe(0)
        expect((await setOverride(p.id, 'kept', undefined) as any).state).toBe('kept')
        expect((await clearOverride(p.id) as any).state).toBe(verdict)
    }
})

test('an override on a closed posting answers closed, and on an applied one no state', async () => {
    const app = await prisma.applications.create({ data: { company_name: 'A', job_title: 'E', date_applied: '2026-01-01', status: 'Applied' } })
    for (const [over, state] of [[{ source_state: 'closed' }, 'closed'], [{ application_id: app.id }, null]] as const) {
        for (const verdict of ['in_progress', 'kept', 'cut']) {
            if ('application_id' in over) await prisma.job_postings.updateMany({ data: { application_id: null } })
            const p = await posting({ external_id: `${state}-${verdict}`, verdict, ...over })
            const answers: any[] = [await setOverride(p.id, 'kept', undefined), await setOverride(p.id, 'cut', undefined)]
            answers.push(await rescueJob(p.id))
            answers.push(await undoOverride(p.id, answers[2].change))
            answers.push(await clearOverride(p.id))
            expect(answers.map((a) => [a.success, a.state])).toEqual(Array(5).fill([true, state]))
        }
    }
})

test('Undo takes back only the last decision: a newer one, from another tab or MCP, stays', async () => {
    const p = await posting({ verdict: 'kept' })
    const cut: any = await setOverride(p.id, 'cut', 'Not interested')
    await setOverride(p.id, 'kept', 'operator wants it', 'mcp')
    expect(await undoOverride(p.id, cut.change)).toEqual({ success: false, error: 'the decision has changed since', state: 'kept' })
    expect((await getJobPosting(p.id))?.override).toMatchObject({ decision: 'kept', reason: 'operator wants it', actor: 'mcp' })
    // A second click on one Undo, and another posting's write, undo nothing either.
    const again: any = await setOverride(p.id, 'cut', undefined)
    expect(await undoOverride(p.id, again.change)).toMatchObject({ success: true, state: 'kept' })
    expect(await undoOverride(p.id, again.change)).toMatchObject({ success: false, state: 'kept' })
    const other = await posting({ external_id: 'other', verdict: 'kept' })
    expect(await undoOverride(other.id, again.change)).toMatchObject({ success: false, state: 'kept' })
})

test('two rescues at once, as from two tabs, rescue once', async () => {
    const p = await posting({ verdict: 'in_progress' })
    await setOverride(p.id, 'cut', undefined)
    const answers = await Promise.all([rescueJob(p.id), rescueJob(p.id)])
    expect(answers.map((a) => [a.success, (a as any).state])).toEqual([[true, 'in_progress'], [true, 'in_progress']])
    expect(answers.filter((a) => (a as any).change == null)).toHaveLength(1)
    expect(await prisma.overrides.count()).toBe(0)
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
    expect([await prisma.applications.count(), await prisma.status_history.count(), await prisma.audit_log.count()]).toEqual([1, 1, 2]) // its add and its link
})

test('the filter rejects retired stages and keys', async () => {
    await expect(getJobPostings({ bucket: 'matched' } as any)).rejects.toThrow('Unsupported job filter: bucket')
    await expect(getJobPostings({ sort: 'score' } as any)).rejects.toThrow('Unsupported job filter: sort')
    await expect(getJobPostings({ stage: 'keep' } as any)).rejects.toThrow('Unsupported job filter: stage')
    for (const state of ['all', 'for_you', 'keep', 'skip', 'discarded', 'pending', 'other', 'removed']) {
        await expect(getJobPostings({ state } as any)).rejects.toThrow('Unsupported posting state')
    }
})
