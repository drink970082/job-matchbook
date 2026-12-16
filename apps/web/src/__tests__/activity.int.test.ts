import { getActivityStatus, getActivityTimeline } from '@/lib/activity-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { makeApplication, makeJobPosting } from '@/test-utils/factories'

beforeEach(resetDb)
afterAll(() => prisma.$disconnect())

test('one timeline: applications, status changes and audited changes, newest first, in plain English', async () => {
    const a1 = await prisma.applications.create({ data: makeApplication({ company_name: 'Old', job_title: 'Eng', date_applied: '2026-11-01', actor: 'web' }) })
    await prisma.applications.create({ data: makeApplication({ company_name: 'New', job_title: 'Eng', date_applied: '2026-11-15', actor: 'mcp' }) })
    await prisma.status_history.create({ data: { application_id: a1.id, status: 'Applied', timestamp: '2026-11-01', actor: 'web' } })
    await prisma.status_history.create({ data: { application_id: a1.id, status: 'Interviewing', timestamp: '2026-11-10T12:00:00.000Z', actor: 'mcp' } })
    const job = await prisma.job_postings.create({ data: makeJobPosting({ company_name: 'Acme', job_title: 'Data Engineer' }) })
    const audit = (at: string, entity: string, action: string, entity_id: number, payload: unknown) => prisma.audit_log.create({ data: {
        at, actor: 'web', action, entity, entity_id, payload: typeof payload === 'string' ? payload : JSON.stringify(payload) } })
    await audit('2026-11-19T01:00:00Z', 'watched_companies', 'add', 1, { name: 'Stripe', source: 'greenhouse', slug: 'stripe' })
    await audit('2026-11-19T02:00:00Z', 'overrides', 'add', job.id, { job_posting_id: job.id, decision: 'cut' })
    await audit('2026-11-19T03:00:00Z', 'candidate_profile', 'update', 1, { before: {}, after: { version: 3 } })
    await audit('2026-11-19T04:00:00Z', 'odd', 'add', 1, 'not json')

    const { items, hasMore } = await getActivityTimeline()
    expect(items.map((i) => i.text)).toEqual([
        'add odd', 'Updated the candidate profile', 'Cut Acme - Data Engineer', 'Added board Stripe',
        'Applied to New - Eng', 'Old - Eng -> Interviewing', 'Applied to Old - Eng',
    ])
    expect(hasMore).toBe(false)
    const page = await getActivityTimeline(2, 3)
    expect([page.items.map((i) => i.text), page.hasMore, page.nextOffset]).toEqual([['Cut Acme - Data Engineer', 'Added board Stripe', 'Applied to New - Eng'], true, 5])
})

test('same-day applications page without repeats or gaps (ids of different digit counts)', async () => {
    for (let i = 1; i <= 12; i++) await prisma.applications.create({ data: makeApplication({ company_name: `C${i}`, date_applied: '2026-11-01' }) })
    const seen: string[] = []
    let offset = 0
    for (;;) {
        const p = await getActivityTimeline(offset, 5)
        seen.push(...p.items.map((i) => i.key))
        offset = p.nextOffset
        if (!p.hasMore) break
    }
    expect(seen).toHaveLength(12)
    expect(new Set(seen).size).toBe(12)
})

test('the status strip counts postings, triage work, failures and spend', async () => {
    const now = new Date().toISOString()
    const p1 = await prisma.job_postings.create({ data: makeJobPosting({ external_id: 'a', created_at: now }) })
    const p2 = await prisma.job_postings.create({ data: makeJobPosting({ external_id: 'b', created_at: '2026-01-01T00:00:00.000Z' }) })
    const triageRow = (id: number, state: string, cost: string | null) => prisma.triage_verdicts.create({ data: {
        job_posting_id: id, state, cost_usd: cost, last_attempted_at: now, created_at: now } })
    await triageRow(p1.id, 'complete', '0.0003')
    await triageRow(p2.id, 'provider_error', '0.0001')
    expect(await getActivityStatus()).toEqual({ lastPass: null, lastFailure: null, passIntervalHours: 24, new24h: 1, new7d: 1, assessed24h: 1, failures24h: 1,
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
    const run = (started_at: string, status: string, extra: object = {}) => prisma.worker_runs.create({ data: {
        started_at, status, config_json: '{"schedule_hours":6}', counts_json: '{"fetch":{"boards_failed":3}}', ...extra } })
    await run('2026-11-21T00:00:00.000Z', 'ok', { finished_at: '2026-11-21T00:05:00.000Z' })
    await run('2026-11-22T00:00:00.000Z', 'failed', { error_category: 'abandoned', fetch_only: true, counts_json: 'not json' })
    expect((await getActivityStatus()).lastPass).toEqual({
        startedAt: '2026-11-22T00:00:00.000Z', finishedAt: null, status: 'failed', errorCategory: 'abandoned',
        fetchOnly: true, triageEnabled: false, config: { schedule_hours: 6 }, counts: {} })
    // The overdue rule's interval is the stored one, which the worker schedules on.
    await prisma.runtime_settings.create({ data: { id: 1, pass_interval_hours: 12 } })
    expect((await getActivityStatus()).passIntervalHours).toBe(12)
})

// start_pass marks the dead row abandoned and inserts the new running row in one
// transaction, so a failure is never the newest row while the next pass runs.
test('a failed pass newer than the last ok pass is reported while a newer pass runs', async () => {
    const run = (started_at: string, status: string, error_category: string | null = null) => prisma.worker_runs.create({ data: {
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
    await prisma.worker_runs.updateMany({ where: { status: 'running' }, data: { status: 'ok' } })
    expect((await getActivityStatus()).lastFailure).toBeNull()
})
