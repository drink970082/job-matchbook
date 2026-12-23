import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DEGREES, SECURITY_CLEARANCES, highestDegree, locationsToReplace, profileView, requirementsConfigured, setupSteps, toColumn, validateProfilePatch } from '@/lib/candidate-profile'

// Shared with the worker (tests/test_profile.py): the derived degree and what both refuse.
const CASES = JSON.parse(readFileSync(
    path.join(__dirname, '../../../../worker/tests/fixtures/candidate-profile-cases.json'), 'utf8'))

test('the degree vocabulary is the worker one', () => {
    expect([...DEGREES]).toEqual(CASES.degrees)
})

test('the clearance vocabulary is the worker one', () => {
    expect([...SECURITY_CLEARANCES]).toEqual(CASES.security_clearances)
})

test.each<[string, any]>(CASES.clearance.map((c: any) => [c.given, c]))('clearance %j is saved as the word the worker reads', (given, c: any) => {
    expect(validateProfilePatch({ security_clearance: given })).toEqual({ security_clearance: c.read })
})

test.each<[string, any]>(CASES.derived.map((c: any) => [c.name, c]))('derived fields: %s', (_name, c: any) => {
    expect(highestDegree(c.education)).toBe(c.highest_degree)
})

test.each<[string, any]>(CASES.setup.map((c: any) => [c.name, c]))('setup steps: %s', (_name, c: any) => {
    expect(setupSteps(c.row, { sources: c.sources, hasPosting: c.has_posting, provider: c.provider })).toEqual(c.steps)
})

test.each<[string, any]>(CASES.invalid.map((c: any) => [c.name, c]))('refused like the worker: %s', (_name, c: any) => {
    expect(() => validateProfilePatch({ [c.field]: c.value })).toThrow(c.error)
})

test.each<[string, any]>(CASES.locations.map((c: any) => [c.given, c]))('location entry %j is taken like the worker reads it', (given, c: any) => {
    if (c.accepted) expect(validateProfilePatch({ locations: [given] })).toEqual({ locations: [given.trim()] })
    else expect(() => validateProfilePatch({ locations: [given] })).toThrow(`locations: "${given.trim()}" is neither a country nor a US state`)
    expect(locationsToReplace([given])).toEqual(c.accepted ? [] : [given])
})

test('every entry that is no country or US state is named, and nothing else (#569)', () => {
    expect(() => validateProfilePatch({ locations: ['Boston', 'USA', 'Bay Area', 'remote'] }))
        .toThrow('locations: "Boston", "Bay Area" are neither countries nor US states. Enter each place as a country')
    expect(locationsToReplace(['Zürich', 'Ma', 'Côte d\u2019Ivoire', 'C\u00f4te d\'Ivoire'])).toEqual(['Zürich', 'Côte d\u2019Ivoire'])
})

test('a location already stored passes as it is; only a new one must be a country or a US state (#569)', () => {
    expect(validateProfilePatch({ locations: ['Boston', 'MA'] }, [' Boston ', 'USA'])).toEqual({ locations: ['Boston', 'MA'] })
    expect(() => validateProfilePatch({ locations: ['Boston', 'Cambridge'] }, ['Boston']))
        .toThrow('locations: "Cambridge" is neither a country nor a US state')
})

test('a patch is normalized: trimmed, blank entries dropped, degree case folded', () => {
    expect(validateProfilePatch({
        title_include: [' eng ', ''], education: [{ degree: "Master's", field: ' CS ' }, { degree: '', field: '' }],
        experience: [{ title: '', company: '', years: 0 }, { title: 'SWE', years: 1 }],
        work_authorization: 'Citizen',
    })).toEqual({
        title_include: ['eng'], education: [{ degree: "master's", field: 'CS' }],
        experience: [{ title: 'SWE', company: '', years: 1 }], work_authorization: 'citizen',
    })
})

test('the maximum required years: unset and 0 are two values', () => {
    for (const n of [null, 0, 2, 60]) {
        expect(validateProfilePatch({ max_required_years: n })).toEqual({ max_required_years: n })
        expect(toColumn('max_required_years', n)).toBe(n)
    }
    expect(validateProfilePatch({ locations: [] })).not.toHaveProperty('max_required_years')
    for (const n of [NaN, '', '0', false]) {
        expect(() => validateProfilePatch({ max_required_years: n })).toThrow('max_required_years must be empty or a whole number from 0 to 60')
    }
})

test.each<[number | null]>(CASES.min_base_salary.map((n: any) => [n]))('a minimum salary of %j is taken like the worker takes it', (n) => {
    expect(validateProfilePatch({ min_base_salary: n })).toEqual({ min_base_salary: n })
    expect(profileView({ min_base_salary: n }).min_base_salary).toBe(n)
    expect(requirementsConfigured(profileView({ min_base_salary: n }))).toBe(n !== null)
})

test('limits and types', () => {
    expect(() => validateProfilePatch({ locations: Array(51).fill('x') })).toThrow('over 50 entries')
    expect(() => validateProfilePatch({ target_roles: ['x'.repeat(201)] })).toThrow('over 200 characters')
    expect(() => validateProfilePatch({ education: Array(31).fill({ degree: 'phd' }) })).toThrow('over 30 entries')
    expect(() => validateProfilePatch({ education: ['phd'] })).toThrow('education entry must be an object')
    expect(() => validateProfilePatch({ max_age_days: 3651 })).toThrow('max_age_days')
    expect(() => validateProfilePatch({ security_clearance: 1 })).toThrow('security_clearance must be a string')
    expect(() => validateProfilePatch([])).toThrow('profile must be an object')
})

test('columns hold the bytes the worker seed writes, and read back as the view', () => {
    expect(toColumn('locations', ['remote', 'Zürich'])).toBe('["remote","Zürich"]')
    expect(toColumn('max_age_days', 3)).toBe(3)
    const view = profileView({ title_include: '[]', title_exclude: '[]', locations: '[]', education: '[{"degree":"phd","field":""}]',
        experience: '[{"title":"a","company":"b","years":1.5}]', target_roles: '[]', open_to: '[]', not_interested: '[]',
        max_age_days: 0, work_authorization: '', security_clearance: '', exclude_internships: false, exclude_contract: false, max_required_years: 0,
        version: 1, actor: 'web',
        changed_at: null, confirmed_at: null })
    expect([view.highest_degree, view.max_required_years, view.triage_configured]).toEqual(['phd', 0, false])
    expect(requirementsConfigured(view)).toBe(true)
    expect(requirementsConfigured({ ...view, education: [] })).toBe(false)
})
