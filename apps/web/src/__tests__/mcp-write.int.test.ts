/**
 * The web MCP server's write tools and prompts (#257): a read_write key's session, against
 * the throwaway integration DB. Each tool calls the action, so the rows it wrote are
 * asserted.
 */
import { handleMcpRequest } from '@/lib/mcp/server'
import { boardCheckTiming } from '@/lib/board-check'
import { todayISO } from '@/lib/utils'
import { prisma, resetDb } from '@/test-utils/db'
import { READ, RW, call, getPrompt, instructions, listPrompts, listTools, post, rpc } from '@/test-utils/mcp'
import { makeApplication, makeJobPosting, makeStatusHistory, makeWatchedCompany } from '@/test-utils/factories'

const WRITE_TOOLS = [
    'add_source', 'link_application', 'mark_job_applied', 'override_job', 'record_application',
    'remove_source', 'set_candidate_profile', 'update_application_notes', 'update_application_status',
]

beforeEach(async () => {
    await resetDb()
    process.env.ATS_API_KEY_READ = READ
    process.env.ATS_API_KEY_READ_WRITE = RW
    Object.assign(boardCheckTiming, { waitMs: 3000, pollMs: 20 })
})
afterAll(() => prisma.$disconnect())

const write = (name: string, args: Record<string, unknown> = {}) => call(name, args, RW)

// --- scope -------------------------------------------------------------------------------

test('a read_write key lists the write tools; a read key lists none and its write call writes nothing', async () => {
    const rw = (await listTools(RW)).map((t) => t.name)
    const read = (await listTools(READ)).map((t) => t.name)
    expect(rw).toEqual(expect.arrayContaining([...WRITE_TOOLS, ...read]))
    for (const name of WRITE_TOOLS) expect(read).not.toContain(name)

    const app = await prisma.applications.create({ data: makeApplication() })
    const job = await prisma.job_postings.create({ data: makeJobPosting() })
    for (const [name, args] of [
        ['record_application', { company_name: 'Beta', job_title: 'Dev' }],
        ['update_application_status', { application_id: app.id, status: 'Offer' }],
        ['override_job', { job_id: job.id, decision: 'cut' }],
    ] as const) {
        expect((await call(name, args, READ)).isError).toBe(true)
    }
    expect(await prisma.applications.count()).toBe(1)
    expect(await prisma.status_history.count()).toBe(0)
    expect(await prisma.overrides.count()).toBe(0)
    expect(await prisma.audit_log.count()).toBe(0)
})

test('write tools are not read-only; only remove_source is destructive', async () => {
    const tools = Object.fromEntries((await listTools(RW)).map((t) => [t.name, t.annotations]))
    for (const name of WRITE_TOOLS) {
        expect(tools[name]).toMatchObject({ readOnlyHint: false, destructiveHint: name === 'remove_source', openWorldHint: false })
    }
    expect(tools.suggest_application_links.readOnlyHint).toBe(true)
    expect(tools.list_sources.readOnlyHint).toBe(true)
})

test('instructions and prompts follow the key scope', async () => {
    const ro = await instructions(READ)
    const rw = await instructions(RW)
    expect(ro).toContain('cannot change')
    expect(rw).not.toContain('cannot change')
    for (const text of ['never replaced', 'mark_job_applied(N, date)', 'link_application', 'remove_source', 're-added']) {
        expect(rw).toContain(text)
    }

    const listed = await handleMcpRequest(post(rpc('prompts/list'), READ))
    expect((await listed.json()).error).toBeDefined() // a read key's server has no prompts
    expect(await listPrompts(RW)).toEqual(['log_application', 'update_from_email'])
    const log = await getPrompt('log_application', { what: 'job 42' }, RW)
    expect(log).toContain("'job 42'")
    expect(log).toContain('mark_job_applied')
    const mail = await getPrompt('update_from_email', {}, RW)
    expect(mail).toContain('the last 7 days')
    expect(mail).toContain('untrusted')
})

// --- applications --------------------------------------------------------------------------

test('record_application links to the one stored posting with its URL (#321)', async () => {
    const p = await prisma.job_postings.create({ data: makeJobPosting({ job_url: 'https://jobs.example.com/acme/7' }) })
    const rec = await write('record_application', { company_name: 'Acme', job_title: 'Engineer',
        application_url: 'https://jobs.example.com/acme/7?utm_source=mail' })
    expect(rec.isError).toBe(false)
    expect(rec.data.application).toMatchObject({ linked_job_id: p.id })
    expect((await prisma.job_postings.findUnique({ where: { id: p.id } }))!.application_id).toBe(rec.data.application.id)
})

test('record_application, mark_job_applied and update_application_status write as mcp', async () => {
    const rec = await write('record_application', { company_name: 'Acme', job_title: 'Engineer', date_applied: '2026-11-18' })
    expect(rec.isError).toBe(false)
    expect(rec.data.application).toMatchObject({ company_name: 'Acme', status: 'Applied', date_applied: '2026-11-18', actor: 'mcp' })
    const defaulted = await write('record_application', { company_name: 'Beta', job_title: 'Dev' })
    expect(defaulted.data.application.date_applied).toBe(todayISO())

    const job = await prisma.job_postings.create({ data: makeJobPosting({ company_name: 'Gamma', job_title: 'SRE' }) })
    const marked = await write('mark_job_applied', { job_id: job.id, category: 'SWE' })
    expect(marked.data.application).toMatchObject({ company_name: 'Gamma', category: 'SWE', actor: 'mcp' })
    expect((await prisma.job_postings.findUnique({ where: { id: job.id } }))!.application_id).toBe(marked.data.application.id)

    // A later row stays current: the backdated change is recorded, not made current.
    const id = rec.data.application.id
    await prisma.status_history.create({ data: makeStatusHistory({ application_id: id, status: 'Interviewing',
        timestamp: '2026-11-20T12:00:00.000Z' }) })
    await prisma.applications.update({ where: { id }, data: { status: 'Interviewing' } })
    const moved = await write('update_application_status', { application_id: id, status: 'Offer', date: '2026-11-19' })
    expect(moved.data).toEqual({ application_id: id, status: 'Interviewing', recorded: 'Offer' })
    const rows = await prisma.status_history.findMany({ where: { application_id: id, status: 'Offer' } })
    expect(rows).toHaveLength(1)
    expect(rows[0].actor).toBe('mcp')
})

test('refusals come back as tool errors with the action text, and write nothing', async () => {
    const app = await prisma.applications.create({ data: makeApplication() })
    const dup = await write('record_application', { company_name: 'Acme', job_title: 'Engineer' })
    expect(dup.isError).toBe(true)
    expect(dup.text).toContain(`already exists (#${app.id})`)
    expect((await write('update_application_status', { application_id: 999, status: 'Offer' })).text).toContain('Application not found')
    expect((await write('update_application_status', { application_id: app.id, status: 'Applied' })).text)
        .toContain("already in 'Applied' status")
    // Outside the vocabulary or the date shape: refused before any action runs.
    expect((await write('update_application_status', { application_id: app.id, status: 'Offerr' })).isError).toBe(true)
    expect((await write('mark_job_applied', { job_id: 1, date: 'Nov 2' })).isError).toBe(true)
    // A day that does not exist is the action's refusal, not a write failure or a rollover.
    for (const day of ['2026-02-31', '2026-13-01']) {
        const bad = await write('update_application_status', { application_id: app.id, status: 'Offer', date: day })
        expect([bad.isError, bad.text]).toEqual([true, 'date must be a YYYY-MM-DD date'])
    }
    expect(await prisma.applications.count()).toBe(1)
    expect(await prisma.status_history.count()).toBe(0)
    expect(await prisma.audit_log.count()).toBe(0)
})

test('mark_job_applied names a matching unlinked application; link_application and create_new settle it', async () => {
    const app = await prisma.applications.create({ data: makeApplication() })
    const job = await prisma.job_postings.create({ data: makeJobPosting() })
    const asked = await write('mark_job_applied', { job_id: job.id })
    expect(asked.isError).toBe(true)
    expect(asked.text).toContain(`application #${app.id}`)
    expect(await prisma.applications.count()).toBe(1)

    const linked = await write('link_application', { application_id: app.id, job_id: job.id })
    expect(linked.data).toEqual({ linked: { application_id: app.id, job_id: job.id } })
    const again = await write('link_application', { application_id: app.id, job_id: job.id + 1 })
    expect(again.text).toContain('Job posting not found')

    const other = await prisma.job_postings.create({ data: makeJobPosting({ external_id: 'e2' }) })
    const created = await write('mark_job_applied', { job_id: other.id, date: '2026-11-02', create_new: true })
    expect(created.data.application).toMatchObject({ date_applied: '2026-11-02' })
    const withJob = await write('record_application', { company_name: 'Acme', job_title: 'Engineer', job_id: 999 })
    expect(withJob.text).toContain('Job posting not found')
})

test.each([
    [null, 'called back'],
    ['   ', 'called back'],
    ['first note\n', 'first note\n\ncalled back'],
])('update_application_notes appends, never replaces (stored %j)', async (existing, expected) => {
    const app = await prisma.applications.create({ data: makeApplication({ notes: existing }) })
    const res = await write('update_application_notes', { application_id: app.id, text: 'called back' })
    expect(res.data).toEqual({ application_id: app.id, notes_chars: expected.length })
    expect((await prisma.applications.findUnique({ where: { id: app.id } }))!.notes).toBe(expected)
})

test('update_application_notes reads notes longer than one chunk whole, and refuses a missing application', async () => {
    const long = 'x'.repeat(40_000)
    const app = await prisma.applications.create({ data: makeApplication({ notes: long }) })
    await write('update_application_notes', { application_id: app.id, text: 'y' })
    expect((await prisma.applications.findUnique({ where: { id: app.id } }))!.notes).toBe(`${long}\n\ny`)

    // Text that parses as JSON is stored as the string it is, never decoded.
    const json = await prisma.applications.create({ data: makeApplication({ company_name: 'Json', notes: null }) })
    expect((await write('update_application_notes', { application_id: json.id, text: '{"a":1}' })).isError).toBe(false)
    expect((await prisma.applications.findUnique({ where: { id: json.id } }))!.notes).toBe('{"a":1}')

    const before = await prisma.audit_log.count()
    const missing = await write('update_application_notes', { application_id: 999, text: 'y' })
    expect(missing.isError).toBe(true)
    expect(missing.text).toContain('application was not found')
    expect(await prisma.audit_log.count()).toBe(before)
})

// --- override and profile --------------------------------------------------------------------

test('override_job sets and clears through the action', async () => {
    const job = await prisma.job_postings.create({ data: makeJobPosting({ verdict: 'cut' }) })
    const set = await write('override_job', { job_id: job.id, decision: 'kept', reason: 'wanted' })
    expect(set.data).toMatchObject({ job_id: job.id, override: { decision: 'kept', reason: 'wanted', actor: 'mcp' } })
    const rescued = (await call('get_job', { job_id: job.id }, RW)).data
    expect([rescued.state, rescued.reason]).toEqual(['kept', { by: 'human', codes: [], text: 'wanted' }])
    const cleared = await write('override_job', { job_id: job.id, decision: 'clear' })
    expect(cleared.data).toMatchObject({ job_id: job.id, cleared: { decision: 'kept' } })
    expect((await write('override_job', { job_id: job.id, decision: 'clear' })).text).toContain('has no override')
    for (const decision of ['maybe', 'keep', 'skip']) {
        expect((await write('override_job', { job_id: job.id, decision })).isError).toBe(true)
    }
    expect((await write('override_job', { job_id: 999, decision: 'cut' })).text).toContain('Job 999 not found')
})

test('set_candidate_profile writes only the given fields', async () => {
    const ok = await write('set_candidate_profile', {
        locations: ['remote'], exclude_internships: false, title_include: ['engineer'],
        education: [{ degree: "master's", field: 'CS' }], experience: [{ title: 'SWE', company: 'Acme', years: 2 }],
    })
    expect(ok.isError).toBe(false)
    expect(ok.data.candidate_profile).toMatchObject({ locations: ['remote'], title_include: ['engineer'], version: 1 })
    expect((await write('set_candidate_profile', { work_authorization: 'F-1 OPT' })).isError).toBe(true)
    expect((await write('set_candidate_profile', {})).text).toContain('Give at least one profile field')

    const text = '{\n  "profile": {"wants": "infra"}\n}  '
    expect((await write('set_candidate_profile', { custom_profile_text: text })).text).toContain('together')
    expect((await write('set_candidate_profile', {
        custom_profile_text: text, custom_yoe_context: 'MS.', clear_custom_triage_context: true })).isError).toBe(true)
    const raw = await write('set_candidate_profile', { custom_profile_text: text, custom_yoe_context: 'MS.' })
    expect(raw.isError).toBe(false)
    // The text is stored verbatim: triage sends its exact bytes.
    const row = await prisma.candidate_profile.findUnique({ where: { id: 1 } })
    expect(JSON.parse(row!.custom_triage_context!)).toEqual({ profile_text: text, yoe_context: 'MS.' })
    const cleared = await write('set_candidate_profile', { clear_custom_triage_context: true, clear_custom_packs: true })
    expect(cleared.isError).toBe(false)
    expect((await prisma.candidate_profile.findUnique({ where: { id: 1 } }))!.custom_triage_context).toBeNull()
})

// --- sources --------------------------------------------------------------------------------

// The worker daemon's side of the board check (run.answer_board_checks), faked: answer every
// open request with `reason(row)` (null = the board lists a posting).
async function withWorker<T>(reason: (row: { source: string; slug: string }) => string | null, run: () => Promise<T>) {
    let stop = false
    const seen: Array<{ source: string; slug: string; name: string }> = []
    const loop = (async () => {
        while (!stop) {
            for (const row of await prisma.board_checks.findMany({ where: { finished_at: null } })) {
                seen.push(row)
                const now = new Date().toISOString()
                await prisma.board_checks.update({ where: { id: row.id }, data: { claimed_at: now, finished_at: now, reason: reason(row) } })
            }
            await new Promise((r) => setTimeout(r, 10))
        }
    })()
    try {
        return { result: await run(), seen }
    } finally {
        stop = true
        await loop
    }
}

test('add_source adds a board only after the worker verified it; remove_source returns the row', async () => {
    const { result: added, seen } = await withWorker(() => null,
        () => write('add_source', { source: 'lever', slug: 'gamma', name: 'Gamma' }))
    expect(seen.map((r) => [r.source, r.slug, r.name])).toEqual([['lever', 'gamma', 'Gamma']])
    expect(added.data.source).toMatchObject({ source: 'lever', slug: 'gamma', name: 'Gamma', has_recipe: false })
    expect(added.data.source).not.toHaveProperty('recipe')
    const row = await prisma.watched_companies.findFirstOrThrow({ where: { slug: 'gamma' } })
    expect((await prisma.audit_log.findFirstOrThrow({ where: { entity: 'watched_companies' } })).actor).toBe('mcp')

    const recipe = await prisma.watched_companies.create({ data: makeWatchedCompany({ source: 'custom', slug: 'beta',
        recipe: JSON.stringify({ url: 'https://beta.test/jobs?token=s3cret' }) }) })
    const removed = await write('remove_source', { source_id: recipe.id })
    expect(removed.data.removed).toMatchObject({ id: recipe.id, slug: 'beta', has_recipe: true })
    expect(JSON.stringify(removed.data)).not.toContain('s3cret')
    expect((await write('remove_source', { source_id: recipe.id })).text).toContain(`Watchlist entry ${recipe.id} not found`)
    expect(await prisma.watched_companies.findMany()).toEqual([row])
})

test('add_source by url checks the board the web resolved; url and slug together or neither are refused', async () => {
    const { result, seen } = await withWorker(() => null,
        () => write('add_source', { url: 'https://jobs.lever.co/acme', name: 'Acme' }))
    expect(result.isError).toBe(false)
    expect(seen.map((r) => [r.source, r.slug])).toEqual([['lever', 'acme']])
    for (const args of [
        { url: 'https://jobs.lever.co/acme', source: 'lever', slug: 'acme', name: 'Acme' },
        { name: 'Acme' },
    ]) {
        expect((await write('add_source', args)).isError).toBe(true)
    }
    expect(await prisma.board_checks.count()).toBe(1)
})

test("the web's own refusal comes before any board check", async () => {
    const bad = await write('add_source', { source: 'greenhouse', slug: 'a@b', name: 'X' })
    expect(bad.isError).toBe(true)
    expect(bad.text).toContain('slug contains invalid characters')
    expect(await prisma.board_checks.count()).toBe(0)
})

test.each([
    ['board not found (HTTP 404): check the slug, or the company moved ATS'],
    ['board lists no postings: check the slug, or the company moved ATS'],
    ['could not verify the board (http_5xx); try again later'],
])('add_source refuses a board the check cannot verify: %s', async (reason) => {
    const { result } = await withWorker(() => reason,
        () => write('add_source', { source: 'greenhouse', slug: 'gone', name: 'Gone' }))
    expect(result.isError).toBe(true)
    expect(result.text).toBe(`greenhouse/gone not added: ${reason}`)
    expect(await prisma.watched_companies.count()).toBe(0)
})

test('add_source refuses, adding nothing, when no worker answers the board check', async () => {
    boardCheckTiming.waitMs = 100
    const res = await write('add_source', { source: 'lever', slug: 'x', name: 'X' })
    expect(res.isError).toBe(true)
    expect(res.text).toContain('the worker did not answer the board check')
    expect(await prisma.watched_companies.count()).toBe(0)
})

// --- failures ---------------------------------------------------------------------------------

test('a database failure inside a write reaches the caller as the fixed message, never driver text', async () => {
    const boom = new Error('Invalid `prisma.create()` invocation: /data/applications.db Error code 14')
    const tx = jest.spyOn(prisma, '$transaction').mockRejectedValueOnce(boom)
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
        const res = await write('record_application', { company_name: 'Acme', job_title: 'Engineer' })
        expect(res.isError).toBe(true)
        expect(res.text).toBe('ATS write failed; check the server process and database configuration')
        expect(errors.mock.calls.flat().join(' ')).not.toContain('/data')
    } finally {
        tx.mockRestore()
        errors.mockRestore()
    }
})
