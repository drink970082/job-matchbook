// A job URL -> the (source, slug, external_id) its board's adapter stores, for a posting an AI
// client adds (add_posting, #570), so a later collection of that board, or the feed, meets the same
// row. Pure. The board is read as the Sources form reads it (resolveBoardUrl); the job id comes
// from the path, only on the boards whose job URL carries the id their adapter stores. The
// worker's feed resolver (feed/resolve.py resolve_url) derives the same key from each case of
// worker/tests/fixtures/posting-url-cases.json, which runs in both suites.
//
// Not derived: Workday (the adapter stores a GUID the URL lacks), the boards whose job URL
// shape is not read here (pinpoint, icims, phenom, recipe boards) and the feed-only ones.

import { resolveBoardUrl } from '@/lib/board-url'

export interface PostingKey { source: string; slug: string; external_id: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// The job id's place after the slug, and the shape of the id the adapter stores.
const JOB_ID: Record<string, { marker: string | null; shape: RegExp }> = {
    greenhouse: { marker: 'jobs', shape: /^\d+$/ },             // {slug}/jobs/{id}
    lever: { marker: null, shape: UUID },                       // {slug}/{uuid}[/apply]
    ashby: { marker: null, shape: UUID },                       // {slug}/{uuid}[/application]
    smartrecruiters: { marker: null, shape: /^\d+$/ },          // jobs.smartrecruiters.com/{slug}/{id}
    workable: { marker: 'j', shape: /^[A-Z0-9]+$/ },            // {slug}/j/{shortcode}
}

export function postingKey(raw: string | null | undefined): PostingKey | null {
    const board = resolveBoardUrl(raw)
    const at = board && JOB_ID[board.source]
    if (!board || !at) return null
    const u = new URL(String(raw).trim())
    if (u.hostname.toLowerCase() === 'careers.smartrecruiters.com') return null // a careers page, not a job's
    const parts = u.pathname.split('/').filter(Boolean)
    const id = at.marker === null ? parts[1] : parts[1] === at.marker ? parts[2] : undefined
    return id && at.shape.test(id) ? { ...board, external_id: id } : null
}
