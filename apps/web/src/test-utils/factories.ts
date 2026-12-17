import type { InventoryPosting } from '@/lib/job-actions'
import { sourceLifecycleSummary } from '@/lib/source-lifecycle'

/**
 * Test-data builders shaped to the Prisma models. Used as create() inputs in the
 * integration suite and as mock return values in unit tests. Override any field.
 */
export function makeApplication(over: Record<string, unknown> = {}) {
    return {
        company_name: 'Acme',
        job_title: 'Engineer',
        application_url: null,
        date_applied: '2026-01-01',
        category: 'SWE',
        status: 'Applied',
        notes: null,
        last_updated: '2026-01-01T00:00:00.000Z',
        ...over,
    }
}

export function makeJobPosting(over: Record<string, unknown> = {}) {
    return {
        source: 'greenhouse',
        external_id: 'e1',
        company_name: 'Acme',
        job_title: 'Engineer',
        location: 'Remote',
        job_url: 'https://example.com/jobs/1',
        // A realistic-length JD. Override with a short string to build a thin posting.
        description:
            'We are hiring a software engineer to design, build, and operate backend ' +
            'services. You will own features end to end, collaborate across teams, write ' +
            'tests, review code, and help scale our platform. Requirements: strong ' +
            'programming fundamentals and experience shipping production systems.',
        application_id: null,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: null,
        ...over,
    }
}

export function makeStatusHistory(over: Record<string, unknown> = {}) {
    return {
        application_id: 1,
        status: 'Applied',
        timestamp: '2026-01-01T00:00:00.000Z',
        ...over,
    }
}

export function makeWatchlistRow(over: Record<string, unknown> = {}) {
    return {
        source: 'greenhouse',
        slug: 'acme',
        name: 'Acme',
        created_at: '2026-01-01T00:00:00.000Z',
        ...over,
    }
}

// A Jobs row as getJobPostings returns it.
export function makeInventoryPosting(over: Partial<InventoryPosting> = {}): InventoryPosting {
    return {
        id: 1,
        source: 'greenhouse',
        external_id: 'e1',
        company_slug: null,
        company_name: 'Acme',
        job_title: 'Engineer',
        location: 'Remote',
        job_url: 'https://example.com/jobs/1',
        description: 'Build scalable services.',
        verdict: 'kept',
        verdict_at: null,
        application_id: null,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: null,
        posted_at: null,
        source_state: 'unknown',
        source_last_seen_at: null,
        source_absent_count: 0,
        source_last_check_attempted_at: null,
        source_last_checked_at: null,
        source_last_check_outcome: 'not_checked',
        source_last_check_error_category: null,
        state: 'kept',
        source_lifecycle: sourceLifecycleSummary({}),
        reason: null,
        profile_version: null,
        applied_match: null,
        override: null,
        ...over,
    }
}
