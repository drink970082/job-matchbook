import { getActivityStatus } from '@/lib/activity-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { makeJobPosting } from '@/test-utils/factories'

beforeEach(resetDb)
afterAll(() => prisma.$disconnect())

test('the status strip counts postings, triage work, failures and spend', async () => {
    const now = new Date().toISOString()
    const p1 = await prisma.job_postings.create({ data: makeJobPosting({ external_id: 'a', created_at: now }) })
    const p2 = await prisma.job_postings.create({ data: makeJobPosting({ external_id: 'b', created_at: '2026-01-01T00:00:00.000Z' }) })
    const triageRow = (id: number, state: string, cost: string | null) => prisma.triage_verdicts.create({ data: {
        job_posting_id: id, state, cost_usd: cost, last_attempted_at: now, created_at: now } })
    await triageRow(p1.id, 'complete', '0.0003')
    await triageRow(p2.id, 'provider_error', '0.0001')
    expect(await getActivityStatus()).toEqual({ lastPass: null, lastFailure: null, passIntervalHours: 24, new24h: 1, new7d: 1, judged24h: 1, failures24h: 1,
        spend7dUsd: 0.0004, waitingForTriage: 0, funnel: expect.objectContaining({ latest_pass: null }) })
})

test('the status strip counts the postings waiting for triage (#317)', async () => {
    const now = new Date().toISOString()
    const posting = (external_id: string, over: object = {}) => prisma.job_postings.create({ data: makeJobPosting({
        external_id, created_at: now, ...over }) })
    const passed = async (external_id: string, over: object = {}) => {
        const p = await posting(external_id, over)
        await prisma.requirements_verdicts.create({ data: { job_posting_id: p.id, state: 'complete', result_json: '{"requirements":{}}',
            backend: 'codex', evaluator_version: 'requirements-v1', last_attempted_at: now, created_at: now } })
        return p
    }
    const rescued = await passed('rescued')                   // the human decided it: not waiting
    await prisma.overrides.create({ data: { job_posting_id: rescued.id, decision: 'kept', actor: 'web', created_at: now } })
    await passed('waits')                                     // passed, triage has not judged it
    await passed('closed', { source_state: 'closed' })       // closed at the source: not waiting
    await passed('kept', { verdict: 'kept', verdict_at: now })
    await posting('unchecked')                                // the requirements stage has not run yet
    expect(await getActivityStatus()).toMatchObject({ waitingForTriage: 1 })
})

test('the status strip reads the latest pass record, not the newest posting', async () => {
    await prisma.job_postings.create({ data: makeJobPosting({ external_id: 'a', created_at: new Date().toISOString() }) })
    const run = (started_at: string, status: string, extra: object = {}) => prisma.pass_records.create({ data: {
        started_at, status, config_json: '{"schedule_hours":6}', counts_json: '{"fetch":{"boards_failed":3}}', ...extra } })
    await run('2026-11-21T00:00:00.000Z', 'ok', { finished_at: '2026-11-21T00:05:00.000Z' })
    await run('2026-11-22T00:00:00.000Z', 'failed', { error_category: 'abandoned', counts_json: 'not json' })
    expect((await getActivityStatus()).lastPass).toEqual({
        startedAt: '2026-11-22T00:00:00.000Z', finishedAt: null, status: 'failed', errorCategory: 'abandoned',
        config: { schedule_hours: 6 }, counts: {} })
    // The overdue rule's interval is the stored one, which the worker schedules on.
    await prisma.runtime_settings.create({ data: { id: 1, pass_interval_hours: 12 } })
    expect((await getActivityStatus()).passIntervalHours).toBe(12)
})

// start_pass marks the dead row abandoned and inserts the new running row in one
// transaction, so a failure is never the newest row while the next pass runs.
test('a failed pass newer than the last ok pass is reported while a newer pass runs', async () => {
    const run = (started_at: string, status: string, error_category: string | null = null) => prisma.pass_records.create({ data: {
        started_at, status, error_category, config_json: '{}', counts_json: '{}' } })
    await run('2026-11-20T00:00:00.000Z', 'ok')
    expect((await getActivityStatus()).lastFailure).toBeNull()
    await run('2026-11-21T00:00:00.000Z', 'failed', 'abandoned')
    await run('2026-11-21T06:00:00.000Z', 'failed', 'abandoned')
    await run('2026-11-21T12:00:00.000Z', 'running')
    const status = await getActivityStatus()
    expect(status.lastPass?.status).toBe('running')
    expect(status.lastFailure).toEqual({ startedAt: '2026-11-21T06:00:00.000Z', errorCategory: 'abandoned', since: 2 })
    // A later ok pass clears it.
    await prisma.pass_records.updateMany({ where: { status: 'running' }, data: { status: 'ok' } })
    expect((await getActivityStatus()).lastFailure).toBeNull()
})
