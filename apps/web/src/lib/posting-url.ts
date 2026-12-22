// A job URL -> the (source, slug, external_id) its board's adapter stores, for a posting an AI
// client adds (add_posting, #570), so a later collection of that board, or the feed, meets the same
// row. Pure. The board is read as the Sources form reads it (resolveBoardUrl); the job id comes
// from the URL, only on the boards whose job URL carries the id their adapter stores, written in
// the adapter's case. worker/tests/fixtures/posting-url-cases.json runs in both suites: the feed's
// resolve_url derives the same key from each form it reads, and the same board from the rest.
//
// Not derived: Workday (the adapter stores a GUID the URL lacks), the boards whose job URL shape
// is not read here (pinpoint, icims, phenom, recipe boards) and jobvite.

import { TRACKING } from '@/lib/application-match'
import { resolveBoardUrl } from '@/lib/board-url'
import { sanitizeUrl } from '@/lib/sanitize-url'

export interface PostingKey { source: string; slug: string; external_id: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const DIGITS = /^\d+$/

// The id in the URL, in the case the adapter stores it, or undefined.
const JOB_ID: Record<string, (parts: string[], query: URLSearchParams) => string | undefined> = {
    // {slug}/jobs/{id}; a board page with ?gh_jid={id} (the id embedded_gh.py stores);
    // embed/job_app?for={slug}&token={id}. The adapter stores the numeric job id.
    greenhouse: (parts, q) => (parts[1] === 'jobs' ? parts[2]
        : parts[0] === 'embed' ? (parts[1] === 'job_app' ? q.get('token') ?? undefined : undefined)
            : parts.length === 1 ? q.get('gh_jid') ?? undefined : undefined),
    lever: (parts) => parts[1]?.toLowerCase(),                  // {slug}/{uuid}[/apply]; the API's lower case
    ashby: (parts) => parts[1]?.toLowerCase(),                  // {slug}/{uuid}[/application]
    smartrecruiters: (parts) => parts[1],                       // jobs.smartrecruiters.com/{slug}/{id}
    workable: (parts) => (parts[1] === 'j' ? parts[2]?.toUpperCase() : undefined), // {slug}/j/{shortcode}; stored upper case
    // .../sites/{site}/job/{id}: the segment after the last `job` (as resolve.py); the list's Id.
    oracle: (parts) => (parts.lastIndexOf('job') > parts.indexOf('sites') ? parts[parts.lastIndexOf('job') + 1] : undefined),
}
const SHAPE: Record<string, RegExp> = {
    greenhouse: DIGITS, lever: UUID, ashby: UUID, smartrecruiters: DIGITS, workable: /^[A-Z0-9]+$/, oracle: DIGITS,
}

export function postingKey(raw: string | null | undefined): PostingKey | null {
    const board = resolveBoardUrl(raw)
    const read = board && JOB_ID[board.source]
    if (!board || !read) return null
    const u = new URL(String(raw).trim())
    if (u.hostname.toLowerCase() === 'careers.smartrecruiters.com') return null // a careers page, not a job's
    const id = read(u.pathname.split('/').filter(Boolean), u.searchParams)
    return id && SHAPE[board.source].test(id) ? { ...board, external_id: id } : null
}

// The page a URL names, for a posting on no board we read: host, path without a trailing
// slash, every query pair but the tracking ones (sorted), and the fragment when there is one.
// Stricter than application-match's urlIdentity, which keeps only values with a digit: two
// postings at `?job=engineer` and `?job=designer` are two pages. A secret query value is read
// redacted (sanitizeUrl), so no key stores one. Null: not an http(s) URL.
export function postingUrlKey(raw: string | null | undefined): string | null {
    let u: URL
    try {
        u = new URL(String(raw ?? '').trim())
    } catch {
        return null
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    u = new URL(sanitizeUrl(u.toString()))
    const query = [...u.searchParams].filter(([k]) => !TRACKING.test(k)).map(([k, v]) => `${k}=${v}`).sort()
    return `${u.host}${u.pathname.replace(/\/+$/, '')}?${query.join('&')}${u.hash.length > 1 ? u.hash : ''}`
}
