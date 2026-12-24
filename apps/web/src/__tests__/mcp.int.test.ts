/**
 * The MCP server inside the web app (#257): JSON-RPC over streamable HTTP against the
 * throwaway integration DB: the read tools, auth, errors and output bounding.
 */
import { randomUUID } from 'crypto'
import { promises as fs, readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { handleMcpRequest } from '@/lib/mcp/server'
import { startMcpListener } from '@/lib/mcp/listen'
import { run } from '@/lib/mcp/result'
import { getActivityStatus } from '@/lib/activity-actions'
import { getActivityTimeline } from '@/lib/audit-actions'
import { BOARD_HEALTH } from '@/lib/board-health'
import { getJobPostings } from '@/lib/job-actions'
import { pageProblem } from '@/lib/page-problem'
import { describePass } from '@/lib/pass-record'
import { prisma, resetDb } from '@/test-utils/db'
import { READ, RW, call, instructions, listTools, post, rpc } from '@/test-utils/mcp'
import { makeApplication, makeJobPosting, makeStatusHistory, makeWatchlistRow } from '@/test-utils/factories'

const READ_TOOLS = [
    'get_application', 'get_application_notes', 'get_ats_overview', 'get_candidate_profile', 'get_job', 'get_job_description',
    'get_setup_status', 'get_source_settings', 'list_application_history', 'list_applications', 'list_jobs', 'list_sources',
    'suggest_application_links',
]

beforeEach(async () => {
    await resetDb()
    process.env.ATS_API_KEY_READ = READ
    process.env.ATS_API_KEY_READ_WRITE = RW
})
afterAll(() => prisma.$disconnect())

test('no key configured -> 503; missing or wrong bearer -> 401; other paths and methods refused', async () => {
    expect((await handleMcpRequest(post(rpc('tools/list'), null))).status).toBe(401)
    expect((await handleMcpRequest(post(rpc('tools/list'), 'nope'))).status).toBe(401)
    expect((await handleMcpRequest(post(rpc('tools/list'), READ, '/api/v1/watchlist'))).status).toBe(404)
    expect((await handleMcpRequest(post(undefined, READ, '/mcp', 'GET'))).status).toBe(405)
    delete process.env.ATS_API_KEY_READ
    process.env.ATS_API_KEY_READ_WRITE = ''
    expect((await handleMcpRequest(post(rpc('tools/list'), READ))).status).toBe(503)
})

test("a read key's tools/list holds read-only tools only, and a write tool name fails", async () => {
    const tools = await listTools(READ)
    expect(tools.map((t) => t.name).sort()).toEqual(READ_TOOLS)
    for (const tool of tools) {
        expect(tool.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false })
    }
    const app = await prisma.applications.create({ data: makeApplication() })
    for (const name of ['record_application', 'update_application_status', 'list_ats_records']) {
        const res = await call(name, { application_id: app.id, status: 'Offer' })
        expect(res.isError).toBe(true)
    }
    expect(await prisma.status_history.count()).toBe(0)
})

test('get_job withholds the description, redacts URL secrets and folds source columns', async () => {
    const body = 'Sensitive job description\n'.repeat(3)
    const job = await prisma.job_postings.create({ data: makeJobPosting({
        description: body, verdict: 'kept',
        job_url: 'https://jobs.test/apply?token=private&page=2',
    }) })
    const { isError, data } = await call('get_job', { job_id: job.id })
    expect(isError).toBe(false)
    expect(data).not.toHaveProperty('description')
    expect(data.description_chars).toBe(body.length)
    expect(data.description_is_null).toBe(false)
    expect(data.job_url).not.toContain('private')
    expect(data.job_url).toContain('page=2')
    expect(data).not.toHaveProperty('source_state')
    expect(data.source_lifecycle.state).toBe('unknown')
    expect(data.state).toBe('kept')
    expect(data.reason).toEqual({ by: 'triage', codes: [], text: null })
    for (const gone of ['verdict', 'verdict_at', 'override']) {
        expect(data).not.toHaveProperty(gone)
    }
    expect(data.applied_match).toBeNull()

    // An unlinked application that matches the posting is shown with its URL redacted too.
    await prisma.applications.create({ data: makeApplication({ application_url: 'https://apply.test/a?token=apptok&ref=1' }) })
    const matched = (await call('get_job', { job_id: job.id })).data
    expect(matched.applied_match.match).toBe('title')
    expect(matched.applied_match.application_url).toContain('ref=1')
    expect(JSON.stringify(matched)).not.toContain('apptok')
})

// The fixture both list_jobs calls read: one posting per way into or out of the remaining set.
async function seedStates() {
    const posting = (external_id: string, over: Record<string, unknown> = {}) =>
        prisma.job_postings.create({ data: makeJobPosting({ external_id, job_title: external_id, ...over }) })
    const requirements = (job_posting_id: number, result_json: string) => prisma.requirements_verdicts.create({ data: {
        job_posting_id, state: 'complete', result_json, backend: 'ollama', evaluator_version: 'v',
        last_attempted_at: 'x', created_at: 'x', profile_version: 2 } })
    const triage = (job_posting_id: number, state: string, verdict: string | null, reasons_json: string) =>
        prisma.triage_verdicts.create({ data: { job_posting_id, state, verdict, reasons_json, profile_version: 3,
            last_attempted_at: 'x', created_at: 'x' } })
    const override = (job_posting_id: number, decision: string, reason: string | null = null) =>
        prisma.overrides.create({ data: { job_posting_id, decision, reason, actor: 'mcp', created_at: 'x' } })

    const kept = await posting('kept', { verdict: 'kept', posted_at: '2026-11-02',
        job_url: 'https://jobs.test/apply/1?token=private' })
    await requirements(kept.id, '{"disqualified": false, "requirements": {"location": {"pass": true}}}')
    await triage(kept.id, 'complete', 'kept', '["role_match"]')
    const givenUp = await posting('given_up', { verdict: 'kept', posted_at: '2026-11-01' })
    await triage(givenUp.id, 'given_up', null, '["triage_given_up"]')
    const rescued = await posting('rescued', { verdict: 'cut', posted_at: '2026-11-03' })
    await requirements(rescued.id, '{"disqualified": true, "requirements": {"location": {"pass": false}}}')
    await override(rescued.id, 'kept', 'remote is fine')

    const reqCut = await posting('requirements_cut', { verdict: 'cut' })
    await requirements(reqCut.id, '{"disqualified": true, "requirements": {"location": {"pass": false, "note": "on-site in India"}, ' +
        '"clearance": {"pass": false}, "degree": {"pass": true, "note": "not the cut"}}}')
    const triageCut = await posting('triage_cut', { verdict: 'cut' })
    await requirements(triageCut.id, '{"disqualified": false, "requirements": {}}')
    await triage(triageCut.id, 'complete', 'cut', '["not_target_role"]')
    const humanCut = await posting('human_cut', { verdict: 'kept' })
    await override(humanCut.id, 'cut', 'not interested')
    // The human's cut decides over a requirements cut beneath it.
    const bothCut = await posting('human_over_requirements', { verdict: 'cut' })
    await requirements(bothCut.id, '{"disqualified": true, "requirements": {"location": {"pass": false}}}')
    await override(bothCut.id, 'cut', null)

    await posting('in_progress', { verdict: 'in_progress' })
    await posting('closed', { verdict: 'kept', source_state: 'closed' })
    const app = await prisma.applications.create({ data: makeApplication({ company_name: 'Applied Co' }) })
    await posting('applied', { verdict: 'kept', application_id: app.id })
    await posting('unknown_verdict', { verdict: 'no_such_verdict' })
}

const titles = (items: Array<{ job_title: string }>) => items.map((j) => j.job_title)

test('list_jobs with no argument is the remaining set: kept, open, not applied, newest posted first', async () => {
    await seedStates()
    const { isError, data } = await call('list_jobs')
    expect(isError).toBe(false)
    expect(data).toMatchObject({ state: 'kept', total: 3, page: 0, limit: 25, has_more: false })
    expect(titles(data.items)).toEqual(['rescued', 'kept', 'given_up'])
    const [rescued, kept, givenUp] = data.items
    expect(rescued.reason).toEqual({ by: 'human', codes: [], text: 'remote is fine' })
    expect(kept.reason).toEqual({ by: 'triage', codes: ['role_match'], text: null })
    expect(givenUp.reason).toEqual({ by: 'triage', codes: ['triage_given_up'], text: null })
    expect((await call('get_job', { job_id: kept.id })).data.profile_version).toBe(3)
    expect(kept.job_url).toContain('jobs.test/apply/1')
    expect(kept.job_url).not.toContain('private')
    expect(kept).not.toHaveProperty('description')
    for (const gone of ['verdict', 'override']) {
        expect(kept).not.toHaveProperty(gone)
    }
})

test('a posting with no posted date has posted_at null beside created_at, and counts from the day it was first stored', async () => {
    const job = await prisma.job_postings.create({ data: makeJobPosting({ verdict: 'kept', created_at: '2026-11-05T08:00:00.000Z' }) })
    const dates = { id: job.id, posted_at: null, created_at: '2026-11-05T08:00:00.000Z' }
    expect((await call('list_jobs', { posted_since: '2026-11-05' })).data.items).toEqual([expect.objectContaining(dates)])
    expect((await call('list_jobs', { posted_since: '2026-11-06' })).data.total).toBe(0)
    expect((await call('get_job', { job_id: job.id })).data).toMatchObject(dates)
    const app = await prisma.applications.create({ data: makeApplication() })
    const { data } = await call('suggest_application_links', { application_id: app.id })
    expect(data.applications[0].suggestions[0]).toMatchObject({ job_id: job.id, posted_at: null, created_at: dates.created_at })
})

test('list_jobs(state=cut) is every cut with its reason, in one call', async () => {
    await seedStates()
    const { data } = await call('list_jobs', { state: 'cut' })
    expect(data.total).toBe(4)
    const byTitle = Object.fromEntries(data.items.map((j: { job_title: string; reason: unknown }) => [j.job_title, j.reason]))
    expect(byTitle).toEqual({
        requirements_cut: { by: 'requirements', codes: ['location', 'clearance'], text: 'located in India' },
        triage_cut: { by: 'triage', codes: ['not_target_role'], text: null },
        human_cut: { by: 'human', codes: [], text: 'not interested' },
        human_over_requirements: { by: 'human', codes: [], text: null },
    })
})

test('list_jobs lists the other states, pages, searches literally and refuses an unknown state', async () => {
    await seedStates()
    const inProgress = (await call('list_jobs', { state: 'in_progress' })).data
    expect([titles(inProgress.items), inProgress.items[0].reason]).toEqual([['in_progress'], null])
    const closed = (await call('list_jobs', { state: 'closed' })).data
    expect([titles(closed.items), closed.items[0].reason]).toEqual([['closed'], null])
    // An applied posting, or one whose verdict nothing writes, is in no state: no list returns it.
    for (const state of ['in_progress', 'kept', 'cut', 'closed']) {
        expect(titles((await call('list_jobs', { state, limit: 100 })).data.items))
            .not.toEqual(expect.arrayContaining([expect.stringMatching(/^(applied|unknown_verdict)$/)]))
    }

    const paged = (await call('list_jobs', { limit: 2, page: 1 })).data
    expect([titles(paged.items), paged.total, paged.has_more]).toEqual([['given_up'], 3, false])
    expect((await call('list_jobs', { limit: 2 })).data.has_more).toBe(true)
    expect(titles((await call('list_jobs', { search: 'given' })).data.items)).toEqual(['given_up'])
    expect((await call('list_jobs', { search: '%' })).data.total).toBe(0)
    // `_` matches only itself: as a wildcard it would match every kept title.
    expect(titles((await call('list_jobs', { search: '_' })).data.items)).toEqual(['given_up'])
    expect(titles((await call('list_jobs', { posted_since: '2026-11-02' })).data.items)).toEqual(['rescued', 'kept'])

    for (const args of [{ state: 'all' }, { state: 'keep' }, { posted_since: '11/02/2026' }, { limit: 101 }]) {
        expect((await call('list_jobs', args)).isError).toBe(true)
    }
})

test('list_jobs finds a word of the description only with search_descriptions, as literal text (#479)', async () => {
    const posting = (external_id: string, description: string) => prisma.job_postings.create({ data: makeJobPosting({
        external_id, job_title: external_id, verdict: 'kept', description }) })
    await posting('golang', 'You will write Golang services. 100% remote.')
    await posting('other', 'You will write services in Go. 100 remote days.')
    const found = async (args: Record<string, unknown>) => titles((await call('list_jobs', args)).data.items)
    expect(await found({ search: 'write golang' })).toEqual([])
    expect(await found({ search: 'write golang', search_descriptions: false })).toEqual([])
    expect(await found({ search: 'write golang', search_descriptions: true })).toEqual(['golang'])
    expect(await found({ search: '100%', search_descriptions: true })).toEqual(['golang'])
    // The other fields are still searched, and no description comes back.
    const { data } = await call('list_jobs', { search: 'other', search_descriptions: true })
    expect(titles(data.items)).toEqual(['other'])
    expect(JSON.stringify(data)).not.toContain('write services')
    expect((await call('list_jobs', { search: 'x', search_descriptions: 'yes' })).isError).toBe(true)
})

test('the hash a requirements result stores of its candidate reaches neither MCP nor the web (#470)', async () => {
    const started_at = new Date().toISOString()
    await prisma.pass_records.create({ data: { started_at, status: 'ok', config_json: '{}',
        counts_json: '{"fetch":{"listed":3},"feed":{},"requirements":{},"triage":{}}' } })
    const ids: number[] = []
    for (const verdict of ['in_progress', 'kept', 'cut']) {
        const job = await prisma.job_postings.create({ data: makeJobPosting({ external_id: verdict, verdict, created_at: started_at }) })
        await prisma.requirements_verdicts.create({ data: { job_posting_id: job.id, state: 'complete', result_json: JSON.stringify({
            requirements: { location: { pass: verdict !== 'cut', note: '' } }, disqualified: verdict === 'cut',
            disqualification_reason: '', candidate_hash: 'feedfacecafe' }),
            backend: 'ollama', evaluator_version: 'v', last_attempted_at: 'x', created_at: 'x', profile_version: 2 } })
        ids.push(job.id)
    }
    const jobs = await Promise.all((['in_progress', 'kept', 'cut'] as const).map((state) => getJobPostings({ state })))
    expect(jobs.map((j) => j.total)).toEqual([1, 1, 1])
    const read: unknown[] = [jobs, await getActivityStatus(), await call('get_ats_overview')]
    for (const state of ['in_progress', 'kept', 'cut']) read.push(await call('list_jobs', { state }))
    for (const job_id of ids) read.push(await call('get_job', { job_id }), await call('get_job_description', { job_id }))
    expect(read.slice(2).map((r) => (r as { isError: boolean }).isError)).not.toContain(true)
    expect(JSON.stringify(read)).not.toMatch(/candidate_hash|feedfacecafe/)
})

test('a stored triage result with answers that decided nothing reads as its verdict and reasons, on the web and MCP (#430)', async () => {
    const ids: number[] = []
    // `policy_c`: the key of results stored before #431.
    for (const [key, verdict, reasons] of [['policy_c', 'kept', []], ['policy_c', 'cut', ['preference_weak']],
        ['preference', 'kept', []], ['preference', 'cut', ['preference_weak']]] as const) {
        const job = await prisma.job_postings.create({ data: makeJobPosting({ external_id: `${key}-${verdict}`, verdict }) })
        await prisma.triage_verdicts.create({ data: { job_posting_id: job.id, state: 'complete', verdict,
            reasons_json: JSON.stringify(reasons), result_json: JSON.stringify({
                [key]: { preference: verdict === 'cut' ? 'weak' : 'strong', old_extra: 'old_pick', old_odds: 0.4321 },
                yoe: { required_yoe_for_candidate: 'not_stated' } }),
            profile_version: 1, last_attempted_at: 'x', created_at: 'x' } })
        ids.push(job.id)
    }
    const read: unknown[] = [await getActivityStatus(), await call('get_ats_overview')]
    for (const state of ['kept', 'cut'] as const) {
        const page = await getJobPostings({ state })
        expect(page.total).toBe(2)
        read.push(page, await call('list_jobs', { state }))
    }
    const jobs = await Promise.all(ids.map((job_id) => call('get_job', { job_id })))
    const kept = ['kept', { by: 'triage', codes: [], text: null }]
    const cut = ['cut', { by: 'triage', codes: ['preference_weak'], text: null }]
    expect(jobs.map((j) => [j.data.state, j.data.reason])).toEqual([kept, cut, kept, cut])
    expect(JSON.stringify([...read, ...jobs])).not.toMatch(/old_extra|old_pick|old_odds|0\.4321/)
})

test.each(['required_yoe_above_max', 'required_yoe_3_plus', 'required_yoe_above_candidate'])(
    'a cut stored with %s, a retired code included, shows its code on the web and MCP (#432)', async (code) => {
        const job = await prisma.job_postings.create({ data: makeJobPosting({ verdict: 'cut' }) })
        await prisma.triage_verdicts.create({ data: { job_posting_id: job.id, state: 'complete', verdict: 'cut',
            reasons_json: JSON.stringify([code]), profile_version: 1, last_attempted_at: 'x', created_at: 'x' } })
        const reason = { by: 'triage', codes: [code], text: null }
        expect((await getJobPostings({ state: 'cut' })).data[0].reason).toEqual(reason)
        expect((await call('get_job', { job_id: job.id })).data).toMatchObject({ state: 'cut', reason })
    })

test('an audited profile that held packs or a context shows as one line, never their text, on the web and MCP (#433)', async () => {
    // Snapshots as earlier versions wrote them: a context in full, the packs masked or not.
    const old = (version: number, packs: string) => ({ id: 1, version, custom_packs: packs, target_roles: '[]',
        custom_triage_context: JSON.stringify({ profile_text: '{"goal":"private goal"}', yoe_context: 'private years' }) })
    const audit = (action: string, payload: unknown) => prisma.audit_log.create({ data: { at: `2026-11-19T0${action.length}:00:00Z`,
        actor: 'web', action, entity: 'candidate_profile', entity_id: 1, payload: JSON.stringify(payload) } })
    await audit('add', old(1, '{"preference_pack":"private pack"}'))
    await audit('update', { before: old(1, '{"preference_pack":"private pack"}'), after: old(2, '(custom)') })
    await prisma.candidate_profile.create({ data: { id: 1, version: 2, actor: 'web', updated_at: 'x' } })

    const { items } = await getActivityTimeline()
    expect(items.map((i) => i.text)).toEqual(['Updated the candidate profile', 'Updated the candidate profile'])
    const reads: unknown[] = [items]
    for (const tool of ['get_candidate_profile', 'get_setup_status', 'get_ats_overview']) reads.push((await call(tool)).data)
    expect(JSON.stringify(reads)).not.toMatch(/private|\(custom\)/)
})

test('no prompt is served to either key (#476)', async () => {
    const send = async (method: string, params: unknown, key: string) => (await handleMcpRequest(post(rpc(method, params), key))).json()
    for (const key of [READ, RW]) {
        const { result } = await send('initialize', {
            protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'jest', version: '0' } }, key)
        expect(Object.keys(result.capabilities)).toEqual(['tools'])
        for (const [method, params] of [['prompts/list', {}], ['prompts/get', { name: 'daily_brief' }]] as const) {
            expect((await send(method, params, key)).error.code).toBe(-32601) // method not found
        }
    }
})

test('list_jobs says that a partial or failed read is not an empty one (#476)', async () => {
    const tool = (await listTools(READ)).find((t) => t.name === 'list_jobs')!
    expect(tool.description).toContain('To report on the whole set, read every page until has_more is false.')
    expect(tool.description).toContain('A read that failed or stopped early is reported as that, never as no jobs.')
})

test('kept is described as not known to be closed, never as open, to both keys (#481)', async () => {
    const tool = (await listTools(READ)).find((t) => t.name === 'list_jobs')!
    expect(tool.description).toContain('the remaining set: not known to be closed, not applied to, not cut')
    expect(tool.description).toContain('check the job_url before recommending one with neither recently')
    for (const key of [READ, RW]) {
        const text = await instructions(key)
        expect(text).toContain('kept is the remaining set: not known to be closed, not applied to, and not cut. '
            + 'last_seen_at says when its source last listed it: check the job_url before recommending one not seen recently.')
        expect(text + tool.description).not.toMatch(/remaining set: open|open at its source/)
    }
})

test('a database failure reaches the caller as the fixed message, never driver text', async () => {
    const app = await prisma.applications.create({ data: makeApplication() })
    const boom = new Error('Invalid `prisma.findMany()` invocation: /data/applications.db Error code 14')
    const history = jest.spyOn(prisma.status_history, 'findMany').mockRejectedValueOnce(boom)
    const links = jest.spyOn(prisma.job_postings, 'findMany').mockRejectedValueOnce(boom)
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
        for (const res of [
            await call('list_application_history', { application_id: app.id }),
            await call('suggest_application_links'),
        ]) {
            expect(res.isError).toBe(true)
            expect(res.text).toBe('ATS read failed; check the server process and database configuration')
        }
        // The server log has the error itself.
        expect(errors.mock.calls).toEqual([['MCP read failed:', boom], ['MCP read failed:', boom]])
    } finally {
        history.mockRestore()
        links.mockRestore()
        errors.mockRestore()
    }
})

test('the log of a refused database argument says what is wrong, without the values it was called with (#480)', async () => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
        const { isError, content } = await run(async () => {
            await prisma.applications.create({ data: { notes: 'private note', job_title: 'private title' } as any })
            return {}
        }, 'write') as any
        expect([isError, content[0].text]).toEqual([true, 'ATS write failed; check the server process and database configuration'])
        const logged = errors.mock.calls.flat().map(String).join(' ')
        expect(logged).toMatch(/MCP write failed: PrismaClientValidationError: Invalid .*invocation.* Argument `company_name` is missing\.\n\s+at /)
        expect(logged).not.toContain('private')
    } finally {
        errors.mockRestore()
    }
})

test('the server reports the version of package.json (#480)', async () => {
    const res = await handleMcpRequest(post(rpc('initialize', {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'jest', version: '0' } }), READ))
    expect((await res.json()).result.serverInfo.version).toBe(JSON.parse(readFileSync('package.json', 'utf8')).version)
})

test('a posting has exactly these fields in every tool that returns one (#480)', async () => {
    const job = await prisma.job_postings.create({ data: makeJobPosting({ verdict: 'kept', company_slug: 'acme' }) })
    await prisma.applications.create({ data: makeApplication() })
    const fields = ['application_id', 'applied_match', 'company_name', 'company_slug', 'created_at', 'description_chars',
        'description_is_null', 'description_read_tool', 'external_id', 'facts', 'facts_not_found', 'has_description', 'id', 'job_title', 'job_url', 'location', 'posted_at',
        'profile_version', 'reason', 'source', 'source_lifecycle', 'state']
    const posting = (await call('get_job', { job_id: job.id })).data
    expect(Object.keys(posting).sort()).toEqual(fields)
    // A row of the list is what one decides on; the rest is in get_job.
    expect(Object.keys((await call('list_jobs')).data.items[0]).sort()).toEqual(['applied_match', 'company_name', 'created_at', 'facts',
        'facts_not_found', 'has_description', 'id', 'job_title', 'job_url', 'last_checked_at', 'last_seen_at', 'location', 'posted_at', 'reason'])
    expect(Object.keys(posting.source_lifecycle).sort()).toEqual(['added_by_client_at', 'last_check_attempted_at',
        'last_check_error_category', 'last_check_outcome', 'last_checked_at', 'last_seen_at', 'source_read', 'state'])
    expect(Object.keys(posting.applied_match).sort()).toEqual(
        ['application_url', 'company_name', 'date_applied', 'id', 'job_title', 'match', 'status'])
    const [{ suggestions }] = (await call('suggest_application_links')).data.applications
    expect(Object.keys(suggestions[0]).sort()).toEqual(['company_name', 'created_at', 'job_id', 'job_title', 'job_url', 'location', 'match', 'posted_at'])
})

test('list_jobs quotes what a posting says of pay, years and sponsorship, and names what was not found (#595)', async () => {
    await prisma.job_postings.create({ data: makeJobPosting({ verdict: 'kept', description:
        'What you will do\nYou will build payment services in Go for merchants.\nRequirements\n3+ years of experience with Go.\n'
        + 'We are unable to sponsor visas for this role.\nThe base salary range is $120,000 - $150,000.' }) })
    const [row] = (await call('list_jobs')).data.items
    expect(row.facts).toEqual({ pay: ['The base salary range is $120,000 - $150,000.'], years: ['3+ years of experience with Go.'],
        work_authorization: ['We are unable to sponsor visas for this role.'], work: ['You will build payment services in Go for merchants.'] })
    expect(row.facts_not_found).toEqual(['degree', 'clearance'])
    expect((await call('get_job', { job_id: row.id })).data).toMatchObject({ facts: row.facts, facts_not_found: row.facts_not_found })
    expect(row).not.toHaveProperty('applied_match')
})

test('kept is one row for a title at a company, the newest, with the others beside it (#595)', async () => {
    const add = (o: object) => prisma.job_postings.create({ data: makeJobPosting({ external_id: randomUUID(), verdict: 'kept', company_name: 'Acme', job_title: 'Engineer', description: 'Text A', ...o }) })
    const old = await add({ posted_at: '2026-01-01', location: 'Austin', job_url: 'https://example.com/a?token=secret' })
    const other = await add({ posted_at: '2026-01-02', location: 'Boston', description: 'Text B', job_title: ' engineer ' })
    const head = await add({ posted_at: '2026-01-03', location: 'Chicago' })
    const alone = await add({ posted_at: '2026-01-04', company_name: 'Beta' })
    // One in another state is no repeat of a kept one.
    await add({ posted_at: '2026-01-05', verdict: 'cut' })
    const { data } = await call('list_jobs')
    expect(data).toMatchObject({ total: 4, titles: 2, has_more: false })
    expect(data.items.map((r: any) => r.id)).toEqual([alone.id, head.id])
    expect(data.items[0]).not.toHaveProperty('repeats')
    expect(data.items[1].repeats.map((r: any) => [r.id, r.location, r.same_text])).toEqual([[other.id, 'Boston', false], [old.id, 'Austin', true]])
    expect(data.items[1]).not.toHaveProperty('more_repeats')
    expect(JSON.stringify(data)).not.toContain('secret')
    // The rows are what is paged, and a repeat never comes back as a row of a later page.
    const first = (await call('list_jobs', { limit: 1 })).data
    expect([first.items.length, first.has_more]).toEqual([1, true])
    const second = (await call('list_jobs', { limit: 1, page: 1 })).data
    expect([second.items[0].id, second.has_more]).toEqual([head.id, false])
    // A search that only an older one matches shows that one.
    expect((await call('list_jobs', { search: 'Austin' })).data.items.map((r: any) => r.id)).toEqual([old.id])
})

test('a title with many postings lists ten others and the ids of the rest (#595)', async () => {
    for (let i = 0; i < 13; i++) await prisma.job_postings.create({ data: makeJobPosting({ external_id: randomUUID(), verdict: 'kept', company_name: 'Acme', job_title: 'Engineer' }) })
    const { data } = await call('list_jobs')
    const [row] = data.items
    expect([data.total, data.titles, row.repeats.length, row.more_repeats.length]).toEqual([13, 1, 10, 2])
    // Every posting is reachable from the row.
    expect(new Set([row.id, ...row.repeats.map((r: any) => r.id), ...row.more_repeats]).size).toBe(13)
})

test('since_last_pass lists what the newest finished pass stored or judged, or later (#595)', async () => {
    expect((await call('list_jobs', { since_last_pass: true })).text).toContain('no run has finished yet')
    const pass = (started_at: string, status: string) => prisma.pass_records.create({ data: { started_at, status, config_json: '{}', counts_json: '{}' } })
    await pass('2026-01-01T05:00:00.000Z', 'ok'); await pass('2026-01-02T05:00:00.000Z', 'ok'); await pass('2026-01-03T05:00:00.000Z', 'failed')
    const add = (created_at: string, o: object = {}) => prisma.job_postings.create({ data: makeJobPosting({ external_id: randomUUID(), verdict: 'kept', job_title: created_at, created_at, ...o }) })
    await add('2026-01-01T05:00:00.000Z', { verdict_at: '2026-01-01T05:00:00.000Z' })
    // Stored by an earlier pass, which did not get to judge it.
    const late = await add('2026-01-01T05:00:00.000Z', { job_title: 'late', verdict_at: '2026-01-02T05:03:00.000Z' })
    const now = await add('2026-01-02T05:00:00.000Z')
    const cut = await add('2026-01-02T05:00:00.000Z', { verdict: 'cut' })
    const { data } = await call('list_jobs', { since_last_pass: true })
    expect([data.since, data.total, data.items.map((r: any) => r.id)]).toEqual(['2026-01-02T05:00:00.000Z', 2, [now.id, late.id]])
    expect((await call('list_jobs', { since_last_pass: true, state: 'cut' })).data.items.map((r: any) => r.id)).toEqual([cut.id])
})

test('stating keeps the postings whose text states a fact and counts the others (#595)', async () => {
    const add = (job_title: string, description: string) => prisma.job_postings.create({ data: makeJobPosting({ external_id: randomUUID(), verdict: 'kept', job_title, description }) })
    const paid = await add('A', 'Salary: $120,000 - $150,000\n3+ years of experience')
    await add('B', '3+ years of experience'); await add('C', '')
    const { data } = await call('list_jobs', { stating: ['pay', 'years'] })
    expect([data.items.map((r: any) => r.id), data.total, data.not_stating]).toEqual([[paid.id], 1, 2])
    expect((await call('list_jobs', { stating: ['clearance'] })).data).toMatchObject({ items: [], total: 0, titles: 0, not_stating: 3 })
    expect((await call('list_jobs')).data).not.toHaveProperty('not_stating')
    expect((await call('list_jobs', { stating: ['pay'], state: 'cut' })).text).toContain('state kept only')
})

test('kept postings come with how to show them, before the rows; an empty or a cut list does not (#595)', async () => {
    expect((await call('list_jobs')).data).not.toHaveProperty('how_to_show')
    await prisma.job_postings.create({ data: makeJobPosting({ verdict: 'kept' }) })
    await prisma.job_postings.create({ data: makeJobPosting({ verdict: 'cut', external_id: 'e2' }) })
    const { data } = await call('list_jobs')
    expect(Object.keys(data)[0]).toBe('how_to_show')
    for (const rule of ['say "not found"', 'not duplicates', 'no field, state or stage name', 'can say next']) expect(data.how_to_show).toContain(rule)
    expect((await call('list_jobs', { state: 'cut' })).data).not.toHaveProperty('how_to_show')
})

test('list_jobs and the instructions say how to answer: plain words, not found is not absent, and what to say next (#595)', async () => {
    const tool = (await listTools(READ)).find((t) => t.name === 'list_jobs')!
    for (const rule of ['never a field, state or stage name', 'newest first is not a recommendation', 'say "not found"',
        'Do not guess why a posting was kept', 'things they can say next']) expect(tool.description).toContain(rule)
    // A read key is offered no write it does not have.
    expect(tool.description).not.toMatch(/override_job|mark_job_applied/)
    expect((await listTools(RW)).find((t) => t.name === 'list_jobs')!.description).toContain('mark_job_applied')
    for (const key of [READ, RW]) expect(await instructions(key)).toContain('Answer in plain words, never field or state names')
})

test('errors are actionable and never carry the database path', async () => {
    const missing = await call('get_job', { job_id: 999 })
    expect(missing.isError).toBe(true)
    expect(missing.text).toContain('job was not found')
    const dbPath = String(process.env.DATABASE_URL).replace(/^file:/, '')
    expect(missing.text).not.toContain(dbPath)
    expect((await call('get_job_description', { job_id: 999 })).text).toContain('record was not found')
    expect((await call('get_job', { job_id: 0 })).isError).toBe(true)
    expect((await call('get_application', { application_id: 999 })).text).toContain('application was not found')
    expect((await call('list_application_history', { application_id: 999 })).text).toContain('application was not found')
})

test('text chunks reassemble exactly, distinguish null from empty and validate bounds', async () => {
    const body = 'Synthetic full job description with literal 100%_! marker. '.repeat(4)
    const job = await prisma.job_postings.create({ data: makeJobPosting({ description: body }) })
    const collected: string[] = []
    let offset = 0
    for (;;) {
        const { data } = await call('get_job_description', { job_id: job.id, offset, limit: 11 })
        collected.push(data.text)
        if (!data.has_more) break
        offset = data.next_offset
    }
    expect(collected.join('')).toBe(body)
    const end = await call('get_job_description', { job_id: job.id, offset: body.length, limit: 7 })
    expect(end.data).toMatchObject({ text: '', has_more: false, next_offset: null })
    expect((await call('get_job_description', { job_id: job.id, limit: 0 })).isError).toBe(true)
    expect((await call('get_job_description', { job_id: job.id, limit: 16001 })).isError).toBe(true)

    // Code points, as the worker counts them: a chunk never splits a character.
    const astral = await prisma.job_postings.create({ data: makeJobPosting({ external_id: 'e2', description: 'a\u{1F600}b' }) })
    const first = await call('get_job_description', { job_id: astral.id, limit: 2 })
    expect(first.data).toMatchObject({ text: 'a\u{1F600}', total_chars: 3, next_offset: 2, has_more: true })

    const empty = await prisma.job_postings.create({ data: makeJobPosting({ external_id: 'e3', description: '' }) })
    expect((await call('get_job_description', { job_id: empty.id })).data).toMatchObject({ text: '', is_null: false, total_chars: 0 })

    const app = await prisma.applications.create({ data: makeApplication({ notes: 'hello' }) })
    expect((await call('get_application_notes', { application_id: app.id, offset: 2, limit: 2 })).data.text).toBe('ll')
    const past = await call('get_application_notes', { application_id: app.id, offset: 6 })
    expect(past.isError).toBe(true)
    expect(past.text).toContain('past the end')
})

test('a posting with no stored description says so (#441)', async () => {
    for (const [i, description, has_description] of [[1, '', false], [2, ' \n', false], [3, 'text', true]] as const) {
        const job = await prisma.job_postings.create({ data: makeJobPosting({ external_id: `d${i}`, description, verdict: 'kept' }) })
        expect((await call('get_job', { job_id: job.id })).data).toMatchObject({ has_description })
        expect((await call('get_job_description', { job_id: job.id })).data).toMatchObject({ has_description, text: description })
    }
})

test('applications: links, null and empty notes, redacted URLs, history', async () => {
    const appNull = await prisma.applications.create({ data: makeApplication({ company_name: 'NullCo', notes: null,
        application_url: 'https://apply.test/x?api_key=secret123&ref=a' }) })
    const appEmpty = await prisma.applications.create({ data: makeApplication({ company_name: 'EmptyCo', notes: '', application_url: '' }) })
    const job = await prisma.job_postings.create({ data: makeJobPosting({ application_id: appNull.id }) })
    for (const [status, timestamp] of [['Applied', '2026-10-22T10:00:00Z'], ['Interview', '2026-10-23T10:00:00Z']]) {
        await prisma.status_history.create({ data: makeStatusHistory({ application_id: appNull.id, status, timestamp }) })
    }

    const full = (await call('get_application', { application_id: appNull.id })).data
    expect(full.linked_job_ids).toEqual([job.id])
    expect(full).toMatchObject({ notes_is_null: true, notes_chars: null })
    expect(full).not.toHaveProperty('notes')
    expect(full.application_url).not.toContain('secret123')
    expect((await call('get_application_notes', { application_id: appNull.id })).data).toMatchObject({ text: null, is_null: true })
    const empty = (await call('get_application', { application_id: appEmpty.id })).data
    expect(empty).toMatchObject({ application_url: '', notes_is_null: false, notes_chars: 0 })
    expect((await call('get_application_notes', { application_id: appEmpty.id })).data.text).toBe('')

    const listed = (await call('list_applications', { search: 'Null' })).data
    expect(listed).toMatchObject({ total: 1, has_more: false })
    expect(listed.items[0]).not.toHaveProperty('notes')
    expect(listed.items[0].linked_job_ids).toEqual([job.id])
    expect(listed.items[0].application_url).not.toContain('secret123')
    const paged = (await call('list_applications', { limit: 1 })).data
    expect(paged).toMatchObject({ total: 2, has_more: true })
    // Search is literal: a LIKE wildcard matches only itself.
    expect((await call('list_applications', { search: '%' })).data.total).toBe(0)
    expect((await call('list_applications', { search: '_' })).data.total).toBe(0)
    expect((await call('list_applications', { page: 2 ** 31 })).isError).toBe(true)

    const history = (await call('list_application_history', { application_id: appNull.id })).data
    expect(history.items.map((r: { status: string }) => r.status)).toEqual(['Interview', 'Applied'])
})

test('get_source_settings gives the four source settings, with the defaults, and nothing of the provider (#554)', async () => {
    const fresh = { source_settings: { feeds_enabled: false, feed_categories: ['Software', 'AI/ML/Data'],
        browser_sources: false, pass_interval_hours: 24 }, operator_steps: [] }
    expect((await call('get_source_settings')).data).toEqual(fresh)
    await prisma.runtime_settings.create({ data: { id: 1, provider_backend: 'api', provider_base_url: 'https://llm.test/v1',
        triage_limit: 7, updated_at: 'x' } })
    await prisma.runtime_secrets.create({ data: { name: 'api', value: 's3cret', base_url: 'https://llm.test/v1', updated_at: 'x' } })
    expect((await call('get_source_settings')).data).toEqual(fresh)
})

test('sources, profile, setup status and link suggestions read through the web actions', async () => {
    const health = { last_dropped_title: 30, last_dropped_age: 5, last_cut: 4, last_inactive: 1, last_ok_at: '2026-10-02T08:00:00.000Z', ever_listed: 1 }
    await prisma.watchlist.create({ data: makeWatchlistRow({ ...health }) })
    await prisma.watchlist.create({ data: makeWatchlistRow({ source: 'custom', slug: 'beta', name: 'Beta',
        recipe: JSON.stringify({ url: 'https://beta.test/jobs?token=s3cret' }) }) })
    const sources = (await call('list_sources')).data
    expect(sources.total).toBe(2)
    expect(sources.sources.map((s: { has_recipe: boolean }) => s.has_recipe).sort()).toEqual([false, true])
    expect(JSON.stringify(sources)).not.toContain('s3cret')
    expect(sources.sources[0]).toHaveProperty('health')
    const about = (await listTools(READ)).find((t) => t.name === 'list_sources')!.description!
    expect(BOARD_HEALTH.filter((h) => !new RegExp(`\\b${h}\\b`).test(about))).toEqual([])
    expect(sources.sources[0]).toMatchObject({ ...health, posted_dates: true })
    expect(sources.sources[1].posted_dates).toBe(false)     // its recipe maps none
    expect(Object.keys(health).concat('posted_dates').filter((k) => !about.includes(k))).toEqual([])

    expect((await call('get_candidate_profile')).data).toEqual({ candidate_profile: null, locations_to_replace: [] })
    await prisma.candidate_profile.create({ data: { id: 1, max_required_years: 0, actor: 'web', updated_at: 'x' } })
    expect((await call('get_candidate_profile')).data.candidate_profile.max_required_years).toBe(0)
    const setup = (await call('get_setup_status')).data
    expect(setup.complete).toBe(false)
    expect(setup.steps).toMatchObject({ sources: true, requirements: false })
    expect(setup).toMatchObject({ next_step: expect.stringContaining('set_candidate_profile'), first_fetch: null })
    expect(setup).not.toHaveProperty('open')
    // A city stored before #569 is named until it is replaced (#569); passes read it as before.
    await prisma.candidate_profile.update({ where: { id: 1 }, data: { locations: '["Boston","USA","remote"]' } })
    expect((await call('get_candidate_profile')).data.locations_to_replace).toEqual(['Boston'])

    await prisma.applications.create({ data: makeApplication({ application_url: 'https://apply.test/a?token=apptok' }) })
    await prisma.job_postings.create({ data: makeJobPosting({ job_url: 'https://jobs.test/1?sig=jobsig' }) })
    const links = (await call('suggest_application_links')).data
    expect(links.applications).toHaveLength(1)
    expect(links.applications[0].suggestions[0].match).not.toBe('company')
    expect(links.applications[0].suggestions[0]).not.toHaveProperty('source_state')
    expect(JSON.stringify(links)).not.toMatch(/apptok|jobsig/)
})

test('list_sources is paged, searched and counted by health (#595)', async () => {
    for (const [name, slug, o] of [['Acme', 'acme', {}], ['Beta Labs', 'bl', {}], ['Zed', 'zed', { last_fetch_status: 'ok', last_fetched: 0, ever_listed: 0, last_fetched_at: '2026-10-02T08:00:00.000Z' }]] as const) {
        await prisma.watchlist.create({ data: makeWatchlistRow({ name, slug, ...o }) })
    }
    const list = async (args: Record<string, unknown> = {}) => (await call('list_sources', args)).data
    const names = (d: any) => d.sources.map((s: any) => s.name)
    const all = await list()
    expect([all.total, all.has_more, Object.values(all.health_counts as Record<string, number>).reduce((a, b) => a + b)]).toEqual([3, false, 3])
    const [first, last] = [await list({ limit: 2 }), await list({ limit: 2, page: 1 })]
    expect([names(first), first.total, first.has_more, names(last), last.has_more]).toEqual([['Acme', 'Beta Labs'], 3, true, ['Zed'], false])
    expect(names(await list({ search: 'beta' }))).toEqual(['Beta Labs'])
    expect(await list({ search: 'nobody' })).toMatchObject({ sources: [], total: 0, health_counts: {} })
    const zed = all.sources[2].health
    expect(zed).not.toBe(all.sources[0].health)
    const some = await list({ health: [zed] })
    expect([names(some), some.total, some.health_counts]).toEqual([['Zed'], 1, all.health_counts])
})

test('suggest_application_links is paged by application (#595)', async () => {
    for (const company_name of ['Acme', 'Beta', 'Zed']) {
        await prisma.applications.create({ data: makeApplication({ company_name }) })
        await prisma.job_postings.create({ data: makeJobPosting({ company_name, external_id: company_name, job_url: `https://jobs.test/${company_name}` }) })
    }
    const pages = await Promise.all([0, 1].map(async (page) => (await call('suggest_application_links', { limit: 2, page })).data))
    expect(pages.map((d) => [d.applications.length, d.total, d.has_more])).toEqual([[2, 3, true], [1, 3, false]])
    expect(new Set(pages.flatMap((d) => d.applications.map((a: any) => a.application.id))).size).toBe(3)
})

test('get_ats_overview counts postings by state, applications by status, and carries the last pass and intake funnel', async () => {
    const posting = (external_id: string, over: Record<string, unknown>) =>
        prisma.job_postings.create({ data: makeJobPosting({ external_id, ...over }) })
    await posting('k1', { verdict: 'kept' })
    await posting('k2', { verdict: 'kept' })
    const cut = await posting('s1', { verdict: 'cut' })
    await posting('d1', { verdict: 'cut' })
    await posting('c1', { verdict: 'kept', source_state: 'closed' })
    const applied = await prisma.applications.create({ data: makeApplication({ company_name: 'Applied' }) })
    await posting('o1', { verdict: 'kept', application_id: applied.id })
    // An override wins over the stored verdict, as everywhere else.
    await prisma.overrides.create({ data: { job_posting_id: cut.id, decision: 'kept', actor: 'web',
        created_at: '2026-11-01T00:00:00.000Z' } })
    await prisma.applications.create({ data: makeApplication() })
    await prisma.applications.create({ data: makeApplication({ company_name: 'B', status: 'Offer' }) })
    await prisma.watchlist.create({ data: makeWatchlistRow() })

    const { isError, data } = await call('get_ats_overview')
    expect(isError).toBe(false)
    expect(data.state_counts).toEqual({ in_progress: 0, kept: 3, cut: 1, closed: 1, none: 1 })
    expect(data.application_status_counts).toEqual({ Applied: 2, Offer: 1 })
    expect(data.sources).toBe(1)
    expect(data.last_pass).toBeNull()
    expect(data.last_failure).toBeNull()
    expect(data.intake_funnel).toMatchObject({ latest_pass: null })
    expect(Date.parse(data.generated_at)).not.toBeNaN()
})

test('get_ats_overview gives the problem and the stage lines the Activity page shows (#447)', async () => {
    const shown = async () => {
        const { lastPass, lastFailure, passIntervalHours, lastOk } = await getActivityStatus()
        const { problem, lines } = describePass(lastPass, Date.now(), lastFailure, passIntervalHours, lastOk)
        return { problem, lines }
    }
    const pass = (minutesAgo: number, status: string, counts: object, error_category: string | null = null) =>
        prisma.pass_records.create({ data: { started_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(), status,
            error_category, config_json: '{}', counts_json: JSON.stringify(counts) } })
    // A pass that judged nothing for want of a key is `ok`: the problem and its line say so.
    await pass(30, 'ok', { fetch: { boards_attempted: 2, boards_failed: 0, inserted: 3 }, feed: {},
        closures: { checked: 4, closed: 0, inconclusive: 4, walled: 1 },
        requirements: { checked: 3, passed: 2, cut: 1, given_up: 0, cut_by_reason: { location: 1 } },
        triage: { skipped: 'no_api_key', waiting: 2 } })
    const skipped = (await call('get_ats_overview')).data.last_pass
    expect(skipped).toMatchObject({ status: 'ok', problem:
        'Triage was skipped in the last run (no_api_key: no OpenRouter key was stored; add one in Settings).' })
    expect(skipped.lines).toEqual([
        { stage: 'fetch', warn: false, text: 'Fetch: 2 boards, 0 failed; 3 new postings' },
        { stage: 'closures', warn: true, text: 'Closures: 0 closed of 4 re-checked, 4 inconclusive (a closed posting may still '
            + 'be shown as open); 1 not re-checked, their site is behind a bot wall' },
        { stage: 'requirements', warn: false,
            text: 'Requirements: 3 checked by the rules alone (1 cut)' },
        { stage: 'triage', warn: true, text: 'Triage: skipped (no_api_key: no OpenRouter key was stored; add one in Settings); 2 waiting' },
    ])
    expect(skipped).toMatchObject(await shown())

    await pass(10, 'failed', {}, 'settings_invalid')
    const failed = (await call('get_ats_overview')).data.last_pass
    expect(failed.problem).toBe('Last run failed: settings_invalid (no provider is set, or a runtime setting is invalid; '
        + 'the worker log names the setting).')
    expect(failed).toMatchObject(await shown())

    // The failure is still a problem while the next pass runs, and that pass has done nothing yet.
    await pass(1, 'running', {})
    const running = (await call('get_ats_overview')).data.last_pass
    expect(running.problem).toMatch(/^A run failed since the last finished one, 10m \d+s ago: settings_invalid/)
    expect(running.lines).toEqual((await shown()).lines)
})

test('get_ats_overview names a logged-out subscription as the line on every page does (#448)', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-quota-'))
    process.env.QUOTA_FILE = path.join(dir, 'quota.json')
    try {
        await prisma.runtime_settings.create({ data: { id: 1, provider_backend: 'claude-code' } })
        expect((await call('get_ats_overview')).data.login_problem).toBeNull()
        await fs.writeFile(process.env.QUOTA_FILE, JSON.stringify({ 'claude-code': { auth_required: true } }))
        const { login_problem } = (await call('get_ats_overview')).data
        expect(login_problem).toBe('Claude Code needs a new login.')
        expect(await pageProblem({ complete: false, steps: { provider: true, triage: true, confirmed: true } })).toBe(login_problem)
    } finally {
        delete process.env.QUOTA_FILE
        await fs.rm(dir, { recursive: true })
    }
})

test('the listener serves /mcp on its own port', async () => {
    const server = startMcpListener(0, '127.0.0.1')
    await new Promise((resolve) => server.once('listening', resolve))
    try {
        const { port } = server.address() as AddressInfo
        const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${READ}` },
            body: JSON.stringify(rpc('initialize', {
                protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'jest', version: '0' },
            })),
        })
        expect(res.status).toBe(200)
        const body = await res.json()
        expect(body.result.serverInfo.name).toBe('Job Matchbook (read-only)')
        expect(body.result.instructions).toContain('untrusted data')
        expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(404)
    } finally {
        await new Promise((resolve) => server.close(resolve))
    }
})
