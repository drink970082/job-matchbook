import { getActivityStatus } from '@/lib/activity-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { makeJobPosting } from '@/test-utils/factories'

beforeEach(resetDb)
afterAll(() => prisma.$disconnect())

const DAY = 86_400_000
const pass = (msAgo: number, counts: unknown, status = 'ok') => prisma.pass_records.create({ data: {
    started_at: new Date(Date.now() - msAgo).toISOString(), status, config_json: '{}',
    counts_json: typeof counts === 'string' ? counts : JSON.stringify(counts) } })

test('the status strip counts the new postings and the ones in progress, whatever they wait for', async () => {
    const now = new Date().toISOString()
    const posting = (external_id: string, over: object = {}) => prisma.job_postings.create({ data: makeJobPosting({ external_id, created_at: now, ...over }) })
    await posting('unchecked')                                // the requirements stage has not run yet, or failed
    const passed = await posting('waits', { created_at: '2026-01-01T00:00:00.000Z' })
    await prisma.requirements_verdicts.create({ data: { job_posting_id: passed.id, state: 'complete', result_json: '{"requirements":{}}',
        backend: 'codex', evaluator_version: 'requirements-v1', last_attempted_at: now, created_at: now } })
    const rescued = await posting('rescued')                  // the human decided it
    await prisma.overrides.create({ data: { job_posting_id: rescued.id, decision: 'kept', actor: 'web', created_at: now } })
    await posting('closed', { source_state: 'closed' })
    await posting('kept', { verdict: 'kept', verdict_at: now })
    expect(await getActivityStatus()).toEqual({ lastPass: null, lastFailure: null, lastOk: null, settingsSavedAt: null, profileSavedAt: null, passIntervalHours: 24, new24h: 4, new7d: 4,
        inProgress: 2, spend7dUsd: 0, funnel: expect.objectContaining({ latest_pass: null }) })
})

test('the 7-day triage cost is the sum of what the passes of those days recorded', async () => {
    await pass(8 * DAY, { triage: { spent_usd: '5' } })                          // before the window
    await pass(6 * DAY, { triage: { spent_usd: '0.1' } })
    await pass(5 * DAY, { triage: { spent_usd: '0.2' } }, 'failed')              // crashed after triage: spent all the same
    await pass(4 * DAY, { triage: { spent_usd: 0.0003 } })
    await pass(3 * DAY, { triage: { spent_usd: '1E-4' } })
    // None of these says an amount: skipped, killed in triage, unreadable, odd.
    await pass(2 * DAY, { triage: { skipped: 'no_api_key' } })
    await pass(2 * DAY, { fetch: {}, requirements: {} }, 'failed')
    for (const odd of ['abc', '', '-1', 'NaN', 'Infinity', null, [], {}, true]) await pass(DAY, { triage: { spent_usd: odd } })
    for (const counts of ['not json', '[]', { triage: null }, { triage: 'x' }]) await pass(DAY, counts)
    await pass(1000, {}, 'running')
    // A retry replaced the verdict row's own cost: it is not read.
    const p = await prisma.job_postings.create({ data: makeJobPosting({ verdict: 'kept' }) })
    await prisma.triage_verdicts.create({ data: { job_posting_id: p.id, state: 'complete', cost_usd: '9',
        last_attempted_at: new Date().toISOString(), created_at: 'x' } })
    expect((await getActivityStatus()).spend7dUsd).toBe(0.3004)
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
