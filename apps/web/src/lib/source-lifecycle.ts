import { validOffsetTimestamp } from './requirements-summary'

export type SourceFreshness = 'not_assessed' | 'current' | 'stale' | 'unknown' | 'provider_error'

export interface SourceLifecycleSummary {
    state: 'unknown' | 'available' | 'closed'
    last_seen_at: string | null
    last_check_attempted_at: string | null
    last_checked_at: string | null
    last_check_outcome: 'not_checked' | 'found' | 'confirmed_closed' | 'inconclusive'
    last_check_error_category: string | null
    content_revision: number | null
    requirements_freshness: SourceFreshness
}

type PostingEvidence = {
    source_state?: unknown
    source_last_seen_at?: unknown
    source_last_check_attempted_at?: unknown
    source_last_checked_at?: unknown
    source_last_check_outcome?: unknown
    source_last_check_error_category?: unknown
    source_content_revision?: unknown
}

type RequirementsEvidence = {
    state?: unknown
    source_content_revision?: unknown
} | null | undefined

function revision(value: unknown): number | null {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

function assessFreshness(assessed: boolean, captured: unknown, current: number | null): SourceFreshness {
    if (!assessed) return 'not_assessed'
    const sourceRevision = revision(captured)
    if (sourceRevision == null || current == null) return 'unknown'
    return sourceRevision === current ? 'current' : 'stale'
}

const ERROR_CATEGORIES = new Set([
    'invalid_request', 'malformed_response', 'identity_mismatch', 'company_mismatch',
    'invalid_active', 'incomplete_content', 'timeout', 'connection_error', 'http_403',
    'http_404', 'http_410', 'http_429', 'http_5xx', 'http_error', 'refresh_error',
    'no_recheck_key',
])

export function sourceLifecycleSummary(
    posting: PostingEvidence,
    requirements?: RequirementsEvidence,
): SourceLifecycleSummary {
    const state = posting.source_state
    const outcome = posting.source_last_check_outcome
    const current = revision(posting.source_content_revision)
    const requirementsState = requirements?.state
    const requirementsFreshness: SourceFreshness = requirementsState === 'provider_error'
        ? 'provider_error'
        : requirementsState === 'complete'
            ? assessFreshness(true, requirements?.source_content_revision, current)
            : requirements == null ? 'not_assessed' : 'unknown'
    const errorCategory = posting.source_last_check_error_category

    return {
        state: state === 'available' || state === 'closed' ? state : 'unknown',
        last_seen_at: validOffsetTimestamp(posting.source_last_seen_at),
        last_check_attempted_at: validOffsetTimestamp(posting.source_last_check_attempted_at),
        last_checked_at: validOffsetTimestamp(posting.source_last_checked_at),
        last_check_outcome: outcome === 'found' || outcome === 'confirmed_closed' || outcome === 'inconclusive'
            ? outcome : 'not_checked',
        last_check_error_category: typeof errorCategory === 'string' && ERROR_CATEGORIES.has(errorCategory)
            ? errorCategory : null,
        content_revision: current,
        requirements_freshness: requirementsFreshness,
    }
}
