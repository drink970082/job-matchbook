import type { getJobPosting } from '@/lib/job-actions'
import { factsView } from '@/lib/posting-facts'
import { sanitizeUrl } from '@/lib/sanitize-url'

export const hasText = (value: string | null) => Boolean(value?.trim())
export const chars = (value: string | null) => (value === null ? null : Array.from(value).length)
export const url = (value: string | null) => (value ? sanitizeUrl(value) : value)

// What a client reads of a posting. Each field is named, so a column added to the table stays
// out until it is added here. The description is only counted, the URL's secret query values are
// redacted, the source_* columns and added_by read as source_lifecycle, and the stored verdict and the
// override as `state` and `reason`.
export function postingView(p: NonNullable<Awaited<ReturnType<typeof getJobPosting>>>) {
    return {
        id: p.id,
        source: p.source,
        external_id: p.external_id,
        company_slug: p.company_slug,
        company_name: p.company_name,
        job_title: p.job_title,
        location: p.location,
        job_url: url(p.job_url),
        posted_at: p.posted_at,
        created_at: p.created_at,
        state: p.state,
        reason: p.reason,
        profile_version: p.profile_version,
        source_lifecycle: p.source_lifecycle,
        application_id: p.application_id,
        applied_match: p.applied_match && { ...p.applied_match, application_url: url(p.applied_match.application_url) },
        ...factsView(p.description),
        has_description: hasText(p.description),
        description_is_null: p.description === null,
        description_chars: chars(p.description),
        description_read_tool: 'get_job_description',
    }
}

// A row of list_jobs: what a person or an agent decides on, and nothing they do not. The rest is
// in get_job.
export function postingRow(p: Parameters<typeof postingView>[0]) {
    const { id, company_name, job_title, location, job_url, posted_at, created_at, reason, facts, facts_not_found,
        has_description, source_lifecycle, applied_match } = postingView(p)
    return {
        id, company_name, job_title, location, job_url, posted_at, created_at, reason, facts, facts_not_found, has_description,
        last_seen_at: source_lifecycle.last_seen_at, last_checked_at: source_lifecycle.last_checked_at,
        ...(applied_match ? { applied_match } : {}),
    }
}
