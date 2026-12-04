/**
 * The MCP server inside the web app (#257): JSON-RPC over streamable HTTP against the
 * throwaway integration DB. Ports the read cases of the worker's test_mcp_protocol.py and
 * test_mcp_repository.py for the tools this server has.
 */
import type { AddressInfo } from 'node:net'
import { handleMcpRequest } from '@/lib/mcp/server'
import { startMcpListener } from '@/lib/mcp/listen'
import { prisma, resetDb } from '@/test-utils/db'
import { READ, RW, call, listTools, post, rpc } from '@/test-utils/mcp'
import { makeApplication, makeJobPosting, makeStatusHistory, makeWatchedCompany } from '@/test-utils/factories'

const READ_TOOLS = [
    'get_application', 'get_application_notes', 'get_ats_overview', 'get_candidate_profile', 'get_job', 'get_job_description',
    'get_setup_status', 'list_application_history', 'list_applications', 'list_sources', 'suggest_application_links',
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
        description: body, pipeline_status: 'new', verdict: 'keep',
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
    expect(data.status).toBe('keep')
    expect(data.screen_summary.outcome).toBe('not_screened')
    expect(data.screen_summary.is_advisory).toBe(true)
    expect(data.applied_match).toBeNull()

    // An unlinked application that matches the posting is shown with its URL redacted too.
    await prisma.applications.create({ data: makeApplication({ application_url: 'https://apply.test/a?token=apptok&ref=1' }) })
    const matched = (await call('get_job', { job_id: job.id })).data
    expect(matched.applied_match.tier).toBe(2)
    expect(matched.applied_match.application_url).toContain('ref=1')
    expect(JSON.stringify(matched)).not.toContain('apptok')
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
        expect(errors.mock.calls.flat().join(' ')).not.toContain('/data')
    } finally {
        history.mockRestore()
        links.mockRestore()
        errors.mockRestore()
    }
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

test('applications: links, null and empty notes, redacted URLs, history', async () => {
    const appNull = await prisma.applications.create({ data: makeApplication({ company_name: 'NullCo', notes: null,
        application_url: 'https://apply.test/x?api_key=secret123&ref=a' }) })
    const appEmpty = await prisma.applications.create({ data: makeApplication({ company_name: 'EmptyCo', notes: '', application_url: '' }) })
    const job = await prisma.job_postings.create({ data: makeJobPosting({ application_id: appNull.id, pipeline_status: 'applied' }) })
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

test('sources, profile, setup status and link suggestions read through the web actions', async () => {
    await prisma.watched_companies.create({ data: makeWatchedCompany() })
    await prisma.watched_companies.create({ data: makeWatchedCompany({ source: 'custom', slug: 'beta', name: 'Beta',
        recipe: JSON.stringify({ url: 'https://beta.test/jobs?token=s3cret' }) }) })
    const sources = (await call('list_sources')).data
    expect(sources.total).toBe(2)
    expect(sources.sources.map((s: { has_recipe: boolean }) => s.has_recipe).sort()).toEqual([false, true])
    expect(JSON.stringify(sources)).not.toContain('s3cret')
    expect(sources.sources[0]).toHaveProperty('health')

    expect((await call('get_candidate_profile')).data).toEqual({ candidate_profile: null })
    const setup = (await call('get_setup_status')).data
    expect(setup.complete).toBe(false)
    expect(setup.steps).toMatchObject({ sources: true, requirements: false })

    await prisma.applications.create({ data: makeApplication({ application_url: 'https://apply.test/a?token=apptok' }) })
    await prisma.job_postings.create({ data: makeJobPosting({ job_url: 'https://jobs.test/1?sig=jobsig' }) })
    const links = (await call('suggest_application_links')).data
    expect(links.applications).toHaveLength(1)
    expect(links.applications[0].suggestions[0].tier).toBeLessThan(3)
    expect(links.applications[0].suggestions[0]).not.toHaveProperty('source_state')
    expect(JSON.stringify(links)).not.toMatch(/apptok|jobsig/)
})

test('get_ats_overview counts postings by state, applications by status, and carries the last pass and intake funnel', async () => {
    const posting = (external_id: string, over: Record<string, unknown>) =>
        prisma.job_postings.create({ data: makeJobPosting({ external_id, pipeline_status: 'new', ...over }) })
    await posting('k1', { verdict: 'keep' })
    await posting('k2', { verdict: 'keep' })
    const skipped = await posting('s1', { verdict: 'skip' })
    await posting('d1', { verdict: 'discarded' })
    await posting('c1', { verdict: 'keep', source_state: 'closed' })
    await posting('o1', { verdict: 'keep', pipeline_status: 'applied' })
    await posting('r1', { verdict: 'keep', pipeline_status: 'removed' })
    // An override wins over the stored verdict, as everywhere else.
    await prisma.job_triage_overrides.create({ data: { job_posting_id: skipped.id, decision: 'keep', actor: 'web',
        created_at: '2026-11-01T00:00:00.000Z' } })
    await prisma.applications.create({ data: makeApplication() })
    await prisma.applications.create({ data: makeApplication({ company_name: 'B', status: 'Offer' }) })
    await prisma.watched_companies.create({ data: makeWatchedCompany() })

    const { isError, data } = await call('get_ats_overview')
    expect(isError).toBe(false)
    expect(data.stage_counts).toEqual({ keep: 3, skip: 0, discarded: 1, pending: 0, not_evaluated: 0, other: 1, closed: 1 })
    expect(data.application_status_counts).toEqual({ Applied: 1, Offer: 1 })
    expect(data.sources).toBe(1)
    expect(data.last_pass).toBeNull()
    expect(data.last_failure).toBeNull()
    expect(data.intake_funnel).toMatchObject({ latest_pass: null })
    expect(Date.parse(data.generated_at)).not.toBeNaN()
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
