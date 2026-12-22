// The candidate profile (#224): one row (candidate_profile, id=1) every worker stage
// reads. This module is the web side's one validation and derivation, shared by the
// Settings form (client) and setCandidateProfile (server, which MCP calls too).
// The worker's counterpart is apps/worker/ats_worker/profile.py; both run
// worker/tests/fixtures/candidate-profile-cases.json.

import { Refusal } from '@/lib/refusal'
import LOCATION_ENTRIES from './location-entries.json'

// candidate.work_authorization's closed vocabulary; must match the worker's
// profile_vocabulary.VALID_WORK_AUTHORIZATION (the requirements stage compares the exact value).
export const WORK_AUTHORIZATIONS = ['citizen', 'permanent resident', 'authorized-no-sponsorship', 'needs visa sponsorship'] as const

// candidate_profile.security_clearance's closed vocabulary; must match the worker's
// profile_vocabulary.VALID_SECURITY_CLEARANCE. Only 'none' cuts (postings that require a
// clearance); every other value counts as holding enough. Blank is "do not check".
export const SECURITY_CLEARANCES = ['none', 'confidential', 'secret', 'top secret', 'ts/sci'] as const

// candidate_profile education degrees, ranked lowest first; must match the worker's
// profile.DEGREES (profile_vocabulary.DEGREE_RANK), which compares the highest one by rank.
// Pinned on both sides by worker/tests/fixtures/candidate-profile-cases.json.
export const DEGREES = ['none', 'high school', 'associate', "bachelor's", "master's", 'phd'] as const

export type Degree = (typeof DEGREES)[number]
export interface Education { degree: Degree; field: string }
export interface Experience { title: string; company: string; years: number }

// The editable fields, as setCandidateProfile takes them and getCandidateProfile returns them.
export interface ProfileFields {
    title_include: string[]
    title_exclude: string[]
    max_age_days: number
    locations: string[]
    work_authorization: string
    security_clearance: string
    exclude_internships: boolean
    exclude_contract: boolean
    min_base_salary: number | null // the lowest annual base salary to accept, USD; null = no salary check
    education: Education[]
    experience: Experience[]
    max_required_years: number | null // the most a posting may require; null = no experience cut, 0 is a real value
    target_roles: string[]
    open_to: string[]
    not_interested: string[]
}
export type ProfileField = keyof ProfileFields

// The most entries each preference list takes.
export const MAX_PREFERENCES = 30
const LISTS = { title_include: [100, 100], title_exclude: [100, 100], locations: [50, 100],
    target_roles: [MAX_PREFERENCES, 200], open_to: [MAX_PREFERENCES, 200], not_interested: [MAX_PREFERENCES, 200] } as const
const MAX_ROWS = 30
const MAX_TEXT = 200
const MAX_AGE_DAYS = 3650
const MAX_YEARS = 60
// The worker's profile_vocabulary.LOWEST_ANNUAL_SALARY and profile.MAX_BASE_SALARY.
export const MIN_SALARY = 15_000
export const MAX_SALARY = 10_000_000
export const PROFILE_FIELDS: readonly ProfileField[] = ['title_include', 'title_exclude', 'max_age_days', 'locations',
    'work_authorization', 'security_clearance', 'exclude_internships', 'exclude_contract', 'min_base_salary',
    'education', 'experience', 'max_required_years', 'target_roles', 'open_to', 'not_interested']

// The name of each field in the form, its messages and the text that asks an AI client to fill
// the profile in (templates/mcp/prompt-fill-in-profile.txt).
export const FIELD_LABELS: Record<ProfileField, string> = {
    title_include: 'Title must contain one of', title_exclude: 'Title must not contain',
    max_age_days: 'Drop postings older than (days)', locations: 'Locations',
    work_authorization: 'Work authorization', security_clearance: 'Security clearance',
    exclude_internships: 'Exclude internships and co-ops', exclude_contract: 'Exclude contract / part-time / temporary',
    min_base_salary: 'Minimum annual base salary (USD)', education: 'Education', experience: 'Experience',
    max_required_years: 'Most years of experience a posting may require',
    target_roles: 'Target roles', open_to: 'Open to', not_interested: 'Not interested',
}

// A location entry is a country (name, ISO code or alias), a region of countries, a US state
// (name or two-letter code) or remote (#569). location-entries.json holds them folded as the
// worker's location._fold folds; the worker generates it from location.location_entries().
const PLACES = new Set(LOCATION_ENTRIES.entries)
export const foldPlace = (s: string) => s.normalize('NFKD').replace(/\p{Mn}/gu, '').replace(/\./g, '')
    .toLowerCase().split(/\s+/).filter(Boolean).join(' ')
// The entries that are none of those (a city, an area). A new one is refused on save; one
// stored before #569 is read by the worker as before, may stay while other fields are saved,
// and Settings and MCP name it until it is replaced.
export const locationsToReplace = (locations: readonly string[]) =>
    locations.filter((l) => l.trim() && foldPlace(l) !== 'remote' && !PLACES.has(foldPlace(l)))
export const refusedLocations = (places: readonly string[]) =>
    `${places.map((l) => `"${l}"`).join(', ')} ${places.length > 1 ? 'are neither countries nor US states' : 'is neither a country nor a US state'}`

const text = (v: unknown, what: string, max: number) => {
    if (typeof v !== 'string') throw new Refusal(`${what} must be a string`)
    const t = v.trim()
    if (t.length > max) throw new Refusal(`${what} is over ${max} characters`)
    return t
}
// One of a closed vocabulary, or blank; trimmed and case-folded.
const word = (v: unknown, what: string, words: readonly string[]) => {
    const w = text(v, what, MAX_TEXT).toLowerCase()
    if (w && !words.includes(w)) throw new Refusal(`${what} must be blank or one of: ${words.join(', ')}`)
    return w
}
const list = (v: unknown, what: string, maxItems: number) => {
    if (!Array.isArray(v)) throw new Refusal(`${what} must be a list`)
    if (v.length > maxItems) throw new Refusal(`${what} has over ${maxItems} entries`)
    return v
}
const obj = (v: unknown, what: string) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Refusal(`${what} must be an object`)
    return v as Record<string, unknown>
}

const onlyKeys = (e: Record<string, unknown>, what: string, keys: readonly string[]) => {
    const extra = Object.keys(e).filter((k) => !keys.includes(k))
    if (extra.length) throw new Refusal(`${what} takes only ${keys.join(', ')} (got ${extra.join(', ')})`)
    return e
}

function education(v: unknown): Education[] {
    return list(v, 'education', MAX_ROWS).map((r) => {
        const e = onlyKeys(obj(r, 'education entry'), 'an education entry', ['degree', 'field'])
        const degree = text(e.degree ?? '', 'degree', MAX_TEXT).toLowerCase()
        const field = text(e.field ?? '', 'field', MAX_TEXT)
        return { degree, field }
    }).filter((e) => e.degree || e.field).map((e) => {
        if (!(DEGREES as readonly string[]).includes(e.degree)) throw new Refusal(`degree must be one of: ${DEGREES.join(', ')}`)
        return e as Education
    })
}

function experience(v: unknown): Experience[] {
    return list(v, 'experience', MAX_ROWS).map((r) => {
        const e = onlyKeys(obj(r, 'experience entry'), 'an experience entry', ['title', 'company', 'years'])
        const years = e.years ?? 0
        if (typeof years !== 'number' || !Number.isFinite(years) || years < 0 || years > MAX_YEARS) {
            throw new Refusal(`years must be a number from 0 to ${MAX_YEARS}`)
        }
        return { title: text(e.title ?? '', 'title', MAX_TEXT), company: text(e.company ?? '', 'company', MAX_TEXT), years }
    }).filter((e) => e.title || e.company || e.years)
}

// Throws on a malformed patch; returns only the given fields, normalized (trimmed,
// blank entries dropped). The same rules the worker applies to the stored row. A location in
// `storedLocations` passes as it is: only a new one must be a country or a US state.
export function validateProfilePatch(input: unknown, storedLocations: readonly string[] = []): Partial<ProfileFields> {
    const o = obj(input, 'profile')
    const unknown = Object.keys(o).filter((k) => !(PROFILE_FIELDS as readonly string[]).includes(k))
    if (unknown.length) throw new Refusal(`Unknown profile field(s): ${unknown.join(', ')}`)
    if (!Object.keys(o).length) throw new Refusal('No profile fields given')
    const out: Partial<ProfileFields> = {}
    for (const [key, [maxItems, maxText]] of Object.entries(LISTS) as [keyof typeof LISTS, readonly [number, number]][]) {
        if (o[key] === undefined) continue
        const clean = list(o[key], key, maxItems).map((x) => text(x, `an entry of ${key}`, maxText)).filter(Boolean)
        out[key] = clean
    }
    const kept = new Set(storedLocations.map((l) => l.trim()))
    const places = locationsToReplace(out.locations ?? []).filter((l) => !kept.has(l))
    if (places.length) {
        throw new Refusal(`locations: ${refusedLocations(places)}. Enter each place as a country (for example ` +
            '"United States") or a US state (for example "Massachusetts" or "MA"); a city or an area is not matched.')
    }
    if (o.max_age_days !== undefined) {
        const n = o.max_age_days
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_AGE_DAYS) {
            throw new Refusal(`max_age_days must be a whole number from 0 to ${MAX_AGE_DAYS}`)
        }
        out.max_age_days = n
    }
    if (o.work_authorization !== undefined) out.work_authorization = word(o.work_authorization, 'work_authorization', WORK_AUTHORIZATIONS)
    if (o.security_clearance !== undefined) out.security_clearance = word(o.security_clearance, 'security_clearance', SECURITY_CLEARANCES)
    for (const key of ['exclude_internships', 'exclude_contract'] as const) {
        if (o[key] === undefined) continue
        if (typeof o[key] !== 'boolean') throw new Refusal(`${key} must be true or false`)
        out[key] = o[key] as boolean
    }
    if (o.min_base_salary !== undefined) {
        const n = o.min_base_salary
        if (n !== null && (typeof n !== 'number' || !Number.isInteger(n) || n < MIN_SALARY || n > MAX_SALARY)) {
            throw new Refusal(`min_base_salary must be empty or a whole number from ${MIN_SALARY} to ${MAX_SALARY}`)
        }
        out.min_base_salary = n
    }
    if (o.education !== undefined) out.education = education(o.education)
    if (o.experience !== undefined) out.experience = experience(o.experience)
    if (o.max_required_years !== undefined) {
        const n = o.max_required_years
        if (n !== null && (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_YEARS)) {
            throw new Refusal(`max_required_years must be empty or a whole number from 0 to ${MAX_YEARS}`)
        }
        out.max_required_years = n
    }
    return out
}

// --- derived field (worker: profile.highest_degree) --------------------------------

export function highestDegree(rows: { degree: string }[]): string {
    const ranks = rows.map((e) => (DEGREES as readonly string[]).indexOf(e.degree)).filter((i) => i >= 0)
    return ranks.length ? DEGREES[Math.max(...ranks)] : ''
}

// --- stored row <-> fields -------------------------------------------------------

const JSON_COLUMNS = ['title_include', 'title_exclude', 'locations', 'education', 'experience',
    'target_roles', 'open_to', 'not_interested'] as const

// A field as its column value: lists and rows as compact JSON (one byte form, so
// restating a stored value is a no-op).
export function toColumn(key: ProfileField, value: unknown): unknown {
    if ((JSON_COLUMNS as readonly string[]).includes(key)) return JSON.stringify(value)
    return value
}

type Row = Record<string, unknown>

// The stored row as the form and MCP read it: parsed fields and derived values.
export function profileView(row: Row) {
    const fields = Object.fromEntries(JSON_COLUMNS.map((k) => [k, JSON.parse(String(row[k] ?? '[]'))])) as
        Pick<ProfileFields, (typeof JSON_COLUMNS)[number]>
    return {
        ...fields,
        max_age_days: Number(row.max_age_days ?? 0),
        work_authorization: String(row.work_authorization ?? ''),
        security_clearance: String(row.security_clearance ?? ''),
        exclude_internships: Boolean(row.exclude_internships),
        exclude_contract: Boolean(row.exclude_contract),
        min_base_salary: (row.min_base_salary as number | null | undefined) ?? null,
        max_required_years: (row.max_required_years as number | null | undefined) ?? null,
        highest_degree: highestDegree(fields.education),
        triage_configured: fields.target_roles.length > 0,
        version: Number(row.version),
        actor: String(row.actor),
        changed_at: (row.changed_at as string | null) ?? null,
        confirmed_at: (row.confirmed_at as string | null) ?? null,
    }
}
export type ProfileView = ReturnType<typeof profileView>

// The fields while nobody has set a profile.
export const BLANK_PROFILE: ProfileFields = profileView({})

// Whether two values of one field, as profileView returns them, are the same.
export const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// The requirements stage has something to check: same rule as the worker's
// CandidateProfile.requirements_candidate().
export const requirementsConfigured = (p: Pick<ProfileView, 'education' | 'work_authorization' |
    'security_clearance' | 'locations' | 'exclude_internships' | 'exclude_contract' | 'min_base_salary'>) =>
    p.education.length > 0 || !!p.work_authorization.trim() || !!p.security_clearance.trim()
    || p.locations.length > 0 || p.exclude_internships || p.exclude_contract || p.min_base_salary !== null

// The one setup rule (#227) over the stored row (or null), pinned by the `setup` cases of
// worker/tests/fixtures/candidate-profile-cases.json. `confirmed` gates every model stage.
export function setupSteps(row: Row | null, { sources, hasPosting, provider }: { sources: number; hasPosting: boolean; provider: boolean }) {
    const p = row ? profileView(row) : null
    const steps = {
        provider,
        requirements: !!p && requirementsConfigured(p),
        triage: !!p?.triage_configured,
        sources: sources > 0,
        first_fetch: hasPosting,
        confirmed: !!p?.confirmed_at,
    }
    return { ...steps, complete: steps.provider && steps.requirements && steps.triage && steps.sources && steps.first_fetch && steps.confirmed }
}
