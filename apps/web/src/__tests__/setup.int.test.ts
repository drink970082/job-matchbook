import { getSetupFlow, getSetupStatus, startJudging } from '@/lib/setup-actions'
import { getNewJobsCount } from '@/lib/job-actions'
import { confirmCandidateProfile, setCandidateProfile } from '@/lib/profile-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { makeApplication, makeJobPosting, makeWatchlistRow } from '@/test-utils/factories'

beforeEach(resetDb)
afterAll(() => prisma.$disconnect())

test('setup is complete once the provider, requirements, triage, a board, a posting and the confirmation exist; the AI client is optional', async () => {
    expect(await getSetupStatus()).toEqual({ complete: false, intake: null, wouldCut: null, profileVersion: null, open: true,
        steps: { aiClient: false, provider: false, requirements: false, sources: false, triage: false, first_fetch: false, confirmed: false } })
    expect(await confirmCandidateProfile(1)).toEqual({ success: false, error: 'Fill in the candidate profile first' })

    // A profile with only scope and preferences has no requirement to check (same rule
    // as MCP get_setup_status); target roles alone configure triage.
    await prisma.candidate_profile.create({ data: { id: 1, title_include: '["eng"]', target_roles: '["Backend"]', actor: 'web', updated_at: 'x' } })
    expect((await getSetupStatus()).steps).toMatchObject({ requirements: false, triage: true })
    // Confirming without a requirement would send every title-filter survivor to triage.
    expect(await confirmCandidateProfile(1)).toEqual({ success: false, error: 'Set at least one requirement first' })
    expect((await prisma.candidate_profile.findUnique({ where: { id: 1 } }))!.confirmed_at).toBeNull()
    await prisma.candidate_profile.update({ where: { id: 1 }, data: { education: '[{"degree":"phd","field":""}]', target_roles: '[]' } })
    expect((await getSetupStatus()).steps).toMatchObject({ requirements: true, triage: false })
    await prisma.candidate_profile.update({ where: { id: 1 }, data: { education: '[]', locations: '["Canada"]' } })
    await prisma.watchlist.create({ data: makeWatchlistRow() })
    await prisma.job_postings.create({ data: makeJobPosting() })
    // Fetched but not confirmed (#227): the intake summary rides along for the review.
    const review = await getSetupStatus()
    expect(review).toMatchObject({ complete: false, steps: { first_fetch: true, confirmed: false } })
    // No pass recorded its intake; the one stored posting waits for the confirmation.
    expect(review.intake).toMatchObject({ latest_pass: null, last_7_days: { passes: 0 }, in_progress: 1 })
    expect(review.wouldCut).toBeNull() // no gated pass recorded yet
    await prisma.pass_records.create({ data: { started_at: new Date().toISOString(), status: 'ok', config_json: '{}',
        counts_json: JSON.stringify({ requirements: { skipped: 'profile not confirmed', checked: 3, would_cut: 2 } }) } })
    expect((await getSetupStatus()).wouldCut).toBe(2)
    // The latest pass of before #449 holds the figure under another name: not known, rather than 0.
    const old = await prisma.pass_records.create({ data: { started_at: new Date(Date.now() + 1000).toISOString(), status: 'ok', config_json: '{}',
        counts_json: JSON.stringify({ requirements: { skipped: 'profile not confirmed', checked: 3, would_discard: 2 } }) } })
    expect((await getSetupStatus()).wouldCut).toBeNull()
    await prisma.pass_records.delete({ where: { id: old.id } })

    // Without a provider every pass after the confirmation would fail (#552).
    expect(await confirmCandidateProfile(1)).toEqual({ success: false, error: 'Choose the AI provider in Settings first' })
    await prisma.runtime_settings.create({ data: { id: 1, feeds_enabled: true } }) // the Sources form alone sets none
    expect(await confirmCandidateProfile(1)).toEqual({ success: false, error: 'Choose the AI provider in Settings first' })
    expect((await prisma.candidate_profile.findUnique({ where: { id: 1 } }))!.confirmed_at).toBeNull()
    expect(await prisma.audit_log.count({ where: { action: 'confirm' } })).toBe(0)
    expect(await getSetupStatus()).toMatchObject({ complete: false, steps: { provider: false, confirmed: false } })
    await prisma.runtime_settings.update({ where: { id: 1 }, data: { provider_backend: 'codex' } })
    expect(await confirmCandidateProfile(1)).toEqual({ success: true })
    const confirmedAt = (await prisma.candidate_profile.findUnique({ where: { id: 1 } }))!.confirmed_at
    expect(confirmedAt).toBeTruthy()
    expect(await confirmCandidateProfile(1)).toEqual({ success: true }) // a second click changes nothing
    expect((await prisma.candidate_profile.findUnique({ where: { id: 1 } }))!.confirmed_at).toBe(confirmedAt)
    expect(await prisma.audit_log.findMany({ where: { entity: 'candidate_profile', action: 'confirm' },
        select: { actor: true } })).toEqual([{ actor: 'web' }])
    // Setup is not complete without a provider (#253), which an older install can lack.
    await prisma.runtime_settings.update({ where: { id: 1 }, data: { provider_backend: null } })
    expect(await getSetupStatus()).toMatchObject({ complete: false, steps: { provider: false, confirmed: true } })
    await prisma.runtime_settings.update({ where: { id: 1 }, data: { provider_backend: 'codex' } })
    // Nor without triage (#317): a posting it has not judged waits in progress.
    expect(await getSetupStatus()).toMatchObject({ complete: false, steps: { provider: true, triage: false } })
    await prisma.candidate_profile.update({ where: { id: 1 }, data: { target_roles: '["Backend"]' } })
    expect(await getSetupStatus()).toEqual({ complete: true, intake: null, wouldCut: null, profileVersion: 1, open: true, // no run has judged yet
        steps: { aiClient: false, provider: true, requirements: true, sources: true, triage: true, first_fetch: true, confirmed: true } })

    // An mcp application row counts as a connected client even with no audit row.
    await prisma.applications.create({ data: makeApplication({ actor: 'mcp' }) })
    expect((await getSetupStatus()).steps.aiClient).toBe(true)
})

test('the Jobs badge counts only kept postings first fetched in the last 24h (triage mode)', async () => {
    const now = Date.now()
    const keep = async (external_id: string, created_at: string) => {
        const p = await prisma.job_postings.create({ data: makeJobPosting({ external_id, created_at, verdict: 'kept' }) })
        await prisma.triage_verdicts.create({ data: { job_posting_id: p.id, state: 'complete', verdict: 'kept',
            reasons_json: '[]', last_attempted_at: 'x', created_at: 'x' } })
    }
    await prisma.candidate_profile.create({ data: { id: 1, target_roles: '["Engineer"]', actor: 'config', updated_at: 'x' } })
    await keep('fresh', new Date(now - 3_600_000).toISOString())
    await keep('old', new Date(now - 2 * 86_400_000).toISOString())
    await prisma.job_postings.create({ data: makeJobPosting({ external_id: 'not-judged', created_at: new Date(now).toISOString() }) })
    expect(await getNewJobsCount()).toBe(1)
})

test('confirming a profile version other than the stored one is refused (#469)', async () => {
    const stored = () => prisma.candidate_profile.findUnique({ where: { id: 1 } })
    await setCandidateProfile({ locations: ['Canada'] })
    const shown = (await getSetupStatus()).profileVersion!
    expect(shown).toBe(1)
    await prisma.runtime_settings.create({ data: { id: 1, provider_backend: 'codex' } })
    // An AI client edits the profile after the page was rendered.
    await setCandidateProfile({ locations: ['USA'] }, 'mcp')
    const refusal = { success: false, error: 'The profile changed since this page loaded. Review it again in Settings, then confirm' }
    expect(await confirmCandidateProfile(shown)).toEqual(refusal)
    // A server action's argument is the client's: no version is another version.
    expect(await confirmCandidateProfile(undefined as any)).toEqual(refusal)
    expect((await stored())!.confirmed_at).toBeNull()
    expect(await prisma.audit_log.count({ where: { action: 'confirm' } })).toBe(0)

    expect(await confirmCandidateProfile((await getSetupStatus()).profileVersion!)).toEqual({ success: true })
    expect((await stored())!.confirmed_at).toBeTruthy()
})

test('the confirmation is stamped once its transaction runs, not while it waits to start (#469)', async () => {
    await setCandidateProfile({ locations: ['Canada'] })
    await prisma.runtime_settings.create({ data: { id: 1, provider_backend: 'codex' } })
    const transaction = prisma.$transaction.bind(prisma)
    let started = ''
    const spy = jest.spyOn(prisma, '$transaction').mockImplementation((async (run: any) => {
        await new Promise((r) => setTimeout(r, 30))
        started = new Date().toISOString()
        return transaction(run)
    }) as any)
    try {
        expect(await confirmCandidateProfile(1)).toEqual({ success: true })
    } finally {
        spy.mockRestore()
    }
    const row = await prisma.candidate_profile.findUnique({ where: { id: 1 } })
    expect(row!.confirmed_at! >= started).toBe(true)
})

const run = (started_at: string, status: string, counts: object, config: object = {}) => prisma.pass_records.create({
    data: { started_at, status, config_json: JSON.stringify(config), counts_json: JSON.stringify(counts) } })
const ready = async () => {
    await setCandidateProfile({ locations: ['Canada'], target_roles: ['Backend'], max_age_days: 30 })
    await prisma.watchlist.create({ data: makeWatchlistRow() })
    await prisma.runtime_settings.create({ data: { id: 1, provider_backend: 'codex' } })
}

test('Setup stays open until a run that started after the confirmation has ended ok (#603)', async () => {
    await ready()
    await run('2026-01-01T00:00:00.000Z', 'ok', {})
    expect((await getSetupStatus()).open).toBe(true)
    await prisma.candidate_profile.update({ where: { id: 1 }, data: { confirmed_at: '2026-01-02T00:00:00.000Z' } })
    expect((await getSetupStatus()).open).toBe(true)
    await run('2026-01-02T00:01:00.000Z', 'failed', {})
    await run('2026-01-02T00:02:00.000Z', 'running', {})
    expect((await getSetupStatus()).open).toBe(true)
    await run('2026-01-02T00:03:00.000Z', 'ok', {})
    expect((await getSetupStatus()).open).toBe(false)
})

test('the setup page names the next step and reads the newest run that read a board (#603)', async () => {
    expect((await getSetupFlow()).next).toBe('profile')
    await setCandidateProfile({ locations: ['Canada'], target_roles: ['Backend'], max_age_days: 30 })
    expect((await getSetupFlow()).next).toBe('companies')
    await prisma.watchlist.create({ data: makeWatchlistRow() })
    expect((await getSetupFlow()).next).toBe('provider')
    await prisma.runtime_settings.create({ data: { id: 1, provider_backend: 'codex' } })
    await run('2026-01-01T00:00:00.000Z', 'ok', { fetch: { boards_attempted: 1, listed: 9, dropped_title: 4, dropped_title_examples: ['Nurse'], titled_within: { 14: 1, 30: 3, 60: 5 } } })
    await run('2026-01-01T01:00:00.000Z', 'ok', { fetch: { boards_attempted: 0 } })
    await run('2026-01-01T02:00:00.000Z', 'running', { fetch: { boards_attempted: 1, boards_total: 2 } })
    expect(await getSetupFlow()).toMatchObject({ next: 'fetch', running: true, judged: false, progress: { boards: 1, of: 2 },
        fetched: { listed: 9, droppedTitle: 4, examples: ['Nurse'] } })
})

test('the age choices count what a run would judge: stored postings up to the fetched limit, the figures of the run past it (#603)', async () => {
    await ready()
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10)
    for (const [external_id, posted_at] of [['new', day(1)], ['mid', day(20)], ['undated', null]] as const) {
        await prisma.job_postings.create({ data: makeJobPosting({ external_id, posted_at }) })
    }
    const words = { title_include: [], title_exclude: [] }
    const fetch = { boards_attempted: 1, titled_within: { 14: 1, 30: 1, 60: 7 } }
    await run('2026-01-01T00:00:00.000Z', 'ok', { fetch, feed: { simplify: { inserted: 2 } } }, { max_age_days: 30, ...words })
    const ages = async () => (await getSetupFlow()).fetched!.ages.map((a) => [a.days, a.fits])
    expect(await ages()).toEqual([[14, 2], [30, 3], [60, 9]])
    // A second fetch inserts nothing: the choice past the limit is never below what is stored.
    await run('2026-01-01T00:30:00.000Z', 'ok', { fetch: { ...fetch, titled_within: { 14: 1, 30: 1, 60: 1 } } }, { max_age_days: 30, ...words })
    expect(await ages()).toEqual([[14, 2], [30, 3], [60, 3]])
    // No limit then: everything is stored, so a narrower choice is counted from it.
    await run('2026-01-01T01:00:00.000Z', 'ok', { fetch }, { max_age_days: 0, ...words })
    await prisma.candidate_profile.update({ where: { id: 1 }, data: { max_age_days: 0 } })
    expect(await ages()).toEqual([[14, 2], [30, 3], [60, 3], [0, 3]])
})

test('figures made under other title words, or without a board added since, are stale (#603)', async () => {
    await ready()
    await prisma.watchlist.updateMany({ data: { last_fetch_status: 'ok' } })
    await run('2026-01-01T00:00:00.000Z', 'ok', { fetch: { boards_attempted: 1 } }, { max_age_days: 30, title_include: [], title_exclude: [] })
    const stale = async () => (await getSetupFlow()).fetched!.stale
    expect(await stale()).toBe(false)
    await setCandidateProfile({ title_exclude: ['senior'] })
    expect(await stale()).toBe(true)
    await setCandidateProfile({ title_exclude: [] })
    await prisma.watchlist.create({ data: makeWatchlistRow({ slug: 'added-since' }) })
    expect(await stale()).toBe(true)
})

test('a run that left postings waiting says whether the provider or a limit stopped it (#603)', async () => {
    await ready()
    await prisma.candidate_profile.update({ where: { id: 1 }, data: { confirmed_at: '2026-01-02T00:00:00.000Z' } })
    for (const [minute, triage, stopped] of [[1, { stopped: 'breaker', errors: 5 }, 'provider'], [2, { skipped: 'no_api_key' }, 'provider'],
        [3, { stopped: 'limit', errors: 1 }, 'limit'], [5, { skipped: 'context_too_large' }, 'profile'], [6, { stopped: null, errors: 0 }, null]] as const) {
        await run(`2026-01-02T00:0${minute}:00.000Z`, 'ok', { triage })
        expect((await getSetupFlow()).stopped).toBe(stopped)
    }
})

test('an install with only the feed, confirmed and judged, is not sent back to Setup (#603)', async () => {
    await setCandidateProfile({ locations: ['Canada'], target_roles: ['Backend'] })
    await prisma.runtime_settings.create({ data: { id: 1, provider_backend: 'codex', feeds_enabled: true } })
    await prisma.candidate_profile.update({ where: { id: 1 }, data: { confirmed_at: '2026-01-02T00:00:00.000Z' } })
    expect((await getSetupStatus()).open).toBe(true)
    await run('2026-01-02T00:01:00.000Z', 'ok', {})
    expect((await getSetupStatus()).open).toBe(false)
})

test('Start judging stores the age and confirms that version; another version stores and confirms nothing (#603)', async () => {
    await ready()
    const stored = () => prisma.candidate_profile.findUniqueOrThrow({ where: { id: 1 } })
    expect((await startJudging(7, 60)).success).toBe(false)
    expect(await stored()).toMatchObject({ version: 1, max_age_days: 30, confirmed_at: null })
    expect(await startJudging(1, 60)).toEqual({ success: true })
    expect(await stored()).toMatchObject({ version: 2, max_age_days: 60, confirmed_at: expect.any(String) })
    expect((await getSetupFlow()).next).toBe('postings')
})

test('the postings step gives the decided postings of the judging run, each cut with its reason (#603)', async () => {
    await ready()
    await prisma.candidate_profile.update({ where: { id: 1 }, data: { confirmed_at: '2026-01-02T00:00:00.000Z' } })
    await run('2026-01-02T00:01:00.000Z', 'ok', { requirements: { cut_by_reason: { location: 2 } }, triage: { queued: 2, attempted: 2, cut_by_reason: { location: 1 } } })
    const judge = async (external_id: string, verdict: string, reasons: string[], verdict_at = '2026-01-02T00:02:00.000Z') => {
        const p = await prisma.job_postings.create({ data: makeJobPosting({ external_id, job_title: external_id, verdict, verdict_at }) })
        await prisma.triage_verdicts.create({ data: { job_posting_id: p.id, state: 'complete', verdict, reasons_json: JSON.stringify(reasons),
            last_attempted_at: 'x', created_at: 'x' } })
    }
    await judge('before', 'kept', [], '2026-01-01T00:00:00.000Z')
    await judge('kept one', 'kept', [])
    await judge('years', 'cut', ['required_yoe_above_max'])
    await judge('unwanted', 'cut', ['preference_weak'])
    const flow = await getSetupFlow()
    expect(flow).toMatchObject({ judged: true, kept: 2, cut: 2, why: { location: 3, years: 1 } })
    expect(flow.decided.map((d) => [d.title, d.cut, d.why])).toEqual([['kept one', false, ''],
        ['years', true, 'asks for more years'], ['unwanted', true, 'work you do not want']])
})
