/**
 * setCandidateProfile, the one write the Settings form and MCP set_candidate_profile share,
 * against the throwaway integration DB: versioning, the no-op, the refusals and the audit.
 */
import { setCandidateProfile } from '@/lib/profile-actions'
import { prisma, resetDb } from '@/test-utils/db'

beforeEach(() => resetDb())
afterAll(() => prisma.$disconnect())

const put = async (body: Record<string, unknown>) => (await setCandidateProfile(body, 'mcp')) as any

test('candidate profile: first set creates v1, a change bumps the version, a no-op writes nothing', async () => {
    const first = await put({ work_authorization: 'Needs Visa Sponsorship', locations: [' remote ', ''], title_include: ['engineer'] })
    expect(first.success).toBe(true)
    const v1 = first.data
    expect([v1.version, v1.work_authorization, v1.locations, v1.title_include, v1.actor, v1.unchanged])
        .toEqual([1, 'needs visa sponsorship', ['remote'], ['engineer'], 'mcp', false])
    expect(v1.changed_at).toBeTruthy()

    const same = (await put({ locations: ['remote'] })).data
    expect([same.version, same.unchanged]).toEqual([1, true])

    const v2 = (await put({
        education: [{ degree: "Master's", field: 'CS' }, { degree: "bachelor's", field: 'Math' }, { degree: '', field: '' }],
        experience: [{ title: 'SWE', company: 'Acme', years: 1.1 }, { title: 'TA', company: 'U', years: 2.2 }],
        exclude_internships: true, max_age_days: 30,
    })).data
    expect([v2.version, v2.highest_degree, v2.max_required_years, v2.education.length, v2.max_age_days, v2.locations])
        .toEqual([2, "master's", null, 2, 30, ['remote']])

    const log = await prisma.audit_log.findMany({ orderBy: { id: 'asc' } })
    expect(log.map((l) => [l.actor, l.action, l.entity, l.entity_id])).toEqual([
        ['mcp', 'add', 'candidate_profile', 1],
        ['mcp', 'update', 'candidate_profile', 1],
    ])
    expect(JSON.parse(log[1].payload).before.version).toBe(1)
})

test('candidate profile rejects off-vocabulary, wrong types, unknown fields and an empty body', async () => {
    const bad = async (body: Record<string, unknown>) => {
        const res = await put(body)
        return [res.success, res.error]
    }
    expect(await bad({ work_authorization: 'F-1 OPT' })).toEqual([false, expect.stringContaining('work_authorization must be blank or one of')])
    expect(await bad({ locations: 'remote' })).toEqual([false, 'locations must be a list'])
    expect(await bad({ exclude_internships: 'yes' })).toEqual([false, 'exclude_internships must be true or false'])
    expect(await bad({ education: [{ degree: 'BS' }] })).toEqual([false, expect.stringContaining('degree must be one of')])
    expect(await bad({ experience: [{ years: '2' }] })).toEqual([false, 'years must be a number from 0 to 60'])
    expect(await bad({ max_age_days: 1.5 })).toEqual([false, expect.stringContaining('max_age_days')])
    expect(await bad({ custom_packs: '{}' })).toEqual([false, expect.stringContaining('custom_packs can only be cleared')])
    expect(await bad({ custom_triage_context: { profile_text: '[1]', yoe_context: 'x' } })).toEqual([false, 'profile_text must be a JSON object'])
    expect(await bad({ custom_triage_context: { profile_text: '{}', yoe_context: '  ' } })).toEqual([false, 'yoe_context must not be empty'])
    expect(await bad({ highest_degree: 'PhD' })).toEqual([false, 'Unknown profile field(s): highest_degree'])
    expect(await bad({})).toEqual([false, 'No profile fields given'])
    expect(await prisma.candidate_profile.count()).toBe(0)
    expect(await prisma.audit_log.count()).toBe(0)
})

test('the maximum required years is set, kept by other edits, 0 and unset apart, and cleared with null', async () => {
    const stored = async () => (await prisma.candidate_profile.findUniqueOrThrow({ where: { id: 1 } })).max_required_years
    expect((await put({ locations: ['USA'] })).data.max_required_years).toBeNull()
    expect((await put({ max_required_years: 0 })).data).toMatchObject({ max_required_years: 0, version: 2, unchanged: false })
    expect((await put({ max_required_years: 0 })).data).toMatchObject({ version: 2, unchanged: true })
    expect((await put({ locations: ['Canada'] })).data).toMatchObject({ max_required_years: 0, version: 3 })
    expect(await stored()).toBe(0)
    expect((await put({ max_required_years: null })).data).toMatchObject({ max_required_years: null, version: 4, unchanged: false })
    expect(await stored()).toBeNull()
    for (const value of [-1, 61, 1.5, '2', true]) {
        expect((await put({ max_required_years: value })).error).toContain('max_required_years must be empty or a whole number')
    }
    const log = await prisma.audit_log.findMany({ orderBy: { id: 'desc' }, take: 1 })
    expect(JSON.parse(log[0].payload)).toMatchObject({ before: { max_required_years: 0 }, after: { max_required_years: null } })
})

test('restating the stored values is a no-op (the same compact JSON bytes)', async () => {
    await prisma.$executeRawUnsafe(
        "INSERT INTO candidate_profile (id, work_authorization, locations, exclude_internships, education, experience, version, actor, updated_at) " +
        `VALUES (1, 'needs visa sponsorship', '["remote","Zürich"]', 1, '[{"degree":"master''s","field":""}]', ` +
        `'[{"title":"SWE","company":"A","years":2}]', 1, 'config', '2026-11-18T00:00:00Z')`)
    const { data } = await put({ work_authorization: 'Needs Visa Sponsorship', locations: ['remote', 'Zürich'],
        exclude_internships: true, education: [{ degree: "master's", field: '' }],
        experience: [{ title: 'SWE', company: 'A', years: 2 }] })
    expect([data.unchanged, data.version, data.changed_at]).toEqual([true, 1, null])
    expect(await prisma.audit_log.count()).toBe(0)
})

const MIGRATED = { id: 1, custom_triage_context: JSON.stringify({ profile_text: '{"profile": {"a": 1}}', yoe_context: 'MS.' }),
    custom_packs: JSON.stringify({ preference_pack: '{"questions":[]}', yoe_pack: '{"questions":[]}' }),
    actor: 'migration', updated_at: '2026-11-19T00:00:00Z' }

test('a custom triage context is kept verbatim, restated as a no-op, and can be cleared with the packs', async () => {
    await prisma.candidate_profile.create({ data: MIGRATED })
    const text = '{\n  "profile": {"b": 2}  }\n'
    const v2 = (await put({ custom_triage_context: { profile_text: text, yoe_context: '  MS, 1 year.  ' } })).data
    expect([v2.version, v2.unchanged, v2.packs, v2.triage_configured]).toEqual([2, false, 'custom', true])
    const row = await prisma.candidate_profile.findUniqueOrThrow({ where: { id: 1 } })
    expect(JSON.parse(row.custom_triage_context!)).toEqual({ profile_text: text, yoe_context: 'MS, 1 year.' })
    expect((await put({ custom_triage_context: { profile_text: text, yoe_context: 'MS, 1 year.' } })).data.unchanged).toBe(true)
    const v3 = (await put({ custom_triage_context: null, custom_packs: null })).data
    expect([v3.version, v3.custom_triage_context, v3.packs, v3.triage_configured]).toEqual([3, null, 'default', false])
    const log = await prisma.audit_log.findMany({ orderBy: { id: 'asc' } })
    expect(log.map((l) => [l.actor, l.action, l.entity])).toEqual([['mcp', 'update', 'candidate_profile'], ['mcp', 'update', 'candidate_profile']])
    // The private pack texts never reach the audit payload.
    expect(log[1].payload).not.toContain('questions')
})

test('a non-JSON stored profile text can be restated with a new yoe_context, not replaced by other non-JSON', async () => {
    await prisma.candidate_profile.create({ data: { ...MIGRATED,
        custom_triage_context: JSON.stringify({ profile_text: 'free text', yoe_context: 'MS.' }) } })
    const ok = await put({ custom_triage_context: { profile_text: 'free text', yoe_context: 'MS, 2 years.' } })
    expect([ok.data.version, ok.data.custom_triage_context]).toEqual([2, { profile_text: 'free text', yoe_context: 'MS, 2 years.' }])
    expect((await put({ custom_triage_context: { profile_text: 'other text', yoe_context: 'x' } })).error).toBe('profile_text must be a JSON object')
})

test('an unknown key inside an education or experience entry is refused', async () => {
    expect((await put({ education: [{ degree: 'phd', school: 'X' }] })).error).toContain('takes only degree, field')
    expect((await put({ experience: [{ title: 'SWE', level: 'senior' }] })).error).toContain('takes only title, company, years')
})
