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
    expect(await bad({ custom_packs: null })).toEqual([false, 'Unknown profile field(s): custom_packs'])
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
        `VALUES (1, 'needs visa sponsorship', '["remote","Åland Islands"]', 1, '[{"degree":"master''s","field":""}]', ` +
        `'[{"title":"SWE","company":"A","years":2}]', 1, 'config', '2026-11-18T00:00:00Z')`)
    const { data } = await put({ work_authorization: 'Needs Visa Sponsorship', locations: ['remote', 'Åland Islands'],
        exclude_internships: true, education: [{ degree: "master's", field: '' }],
        experience: [{ title: 'SWE', company: 'A', years: 2 }] })
    expect([data.unchanged, data.version, data.changed_at]).toEqual([true, 1, null])
    expect(await prisma.audit_log.count()).toBe(0)
})

test('an unknown key inside an education or experience entry is refused', async () => {
    expect((await put({ education: [{ degree: 'phd', school: 'X' }] })).error).toContain('takes only degree, field')
    expect((await put({ experience: [{ title: 'SWE', level: 'senior' }] })).error).toContain('takes only title, company, years')
})

describe('a save with the values it was edited from (the form, #436)', () => {
    const save = async (patch: Record<string, unknown>, base: Record<string, unknown>) =>
        (await setCandidateProfile(patch, 'web', base as any)) as any
    const row = () => prisma.candidate_profile.findUniqueOrThrow({ where: { id: 1 } })

    test('is refused whole when a sent field has another value now, and answers with the stored profile', async () => {
        await put({ open_to: ['Data'], max_required_years: 6 })
        await put({ open_to: ['Data', 'Infra'] })
        const before = await row()
        const res = await save({ open_to: ['Data', 'ML'], max_required_years: 4 }, { open_to: ['Data'], max_required_years: 6 })
        expect(res).toMatchObject({ success: false, changed: ['open_to'], profile: { version: 2, open_to: ['Data', 'Infra'] } })
        expect(await row()).toEqual(before)
        expect(await prisma.audit_log.count()).toBe(2)
    })

    test('leaves the other fields as they are, whoever wrote them since', async () => {
        await put({ locations: ['Canada'], max_required_years: 6 })
        await put({ max_required_years: 2 })
        expect(await save({ locations: ['Mexico'] }, { locations: ['Canada'] }))
            .toMatchObject({ success: true, data: { version: 3, locations: ['Mexico'], max_required_years: 2 } })
    })

    test('is stored when the field already has the new value, and tells unset from 0', async () => {
        await put({ locations: ['USA'], max_required_years: 0 })
        expect(await save({ locations: ['USA'] }, { locations: ['Canada'] })).toMatchObject({ success: true, data: { unchanged: true } })
        expect(await save({ max_required_years: 3 }, { max_required_years: null })).toMatchObject({ success: false, changed: ['max_required_years'] })
    })

    test('compares values, not the stored bytes, and a profile nobody set reads as blank', async () => {
        expect(await save({ education: [{ degree: 'phd', field: '' }] }, { education: [] })).toMatchObject({ success: true, data: { version: 1 } })
        await prisma.candidate_profile.update({ where: { id: 1 }, data: { locations: '[ "USA", "Canada" ]' } })
        expect(await save({ locations: ['USA'] }, { locations: ['USA', 'Canada'] })).toMatchObject({ success: true, data: { locations: ['USA'] } })
    })
})
