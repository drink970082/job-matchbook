import { CLIENT_SOURCE } from '@/lib/sources'

// `unknown` is the column default: read as not closed, never shown as a state. A posting an AI
// client added keeps it until a source lists it.
export interface SourceLifecycleSummary {
    state: 'unknown' | 'available' | 'closed'
    last_seen_at: string | null
    last_check_attempted_at: string | null
    last_checked_at: string | null
    last_check_outcome: 'not_checked' | 'found' | 'confirmed_closed' | 'inconclusive'
    last_check_error_category: string | null
    // When an AI client added it (add_posting); null: a source collected it.
    added_by_client_at: string | null
    // False: it is on no source the worker reads (an AI client added it from a URL on no
    // board we read), so nothing closes it.
    source_read: boolean
}

type PostingEvidence = {
    source?: string
    added_by?: string | null
    created_at?: string
    source_state?: unknown
    source_last_seen_at?: string | null
    source_last_check_attempted_at?: string | null
    source_last_checked_at?: string | null
    source_last_check_outcome?: unknown
    source_last_check_error_category?: unknown
}

const ERROR_CATEGORIES = new Set([
    'invalid_request', 'malformed_response', 'identity_mismatch', 'company_mismatch',
    'invalid_active', 'incomplete_content', 'timeout', 'connection_error', 'http_403',
    'http_404', 'http_410', 'http_429', 'http_5xx', 'http_error', 'bot_wall',
    'detail_breaker', 'refresh_error', 'no_recheck_key',
])

// The categories whose stored word does not say it; any other shows as stored.
const ERROR_LABEL: Record<string, string> = {
    bot_wall: 'blocked by a bot wall',
    detail_breaker: 'detail pages failing, stopped early',
}

export const errorCategoryLabel = (category: string | null) => ERROR_LABEL[category ?? ''] ?? category

export function sourceLifecycleSummary(posting: PostingEvidence): SourceLifecycleSummary {
    const state = posting.source_state
    const outcome = posting.source_last_check_outcome
    const errorCategory = posting.source_last_check_error_category

    return {
        state: state === 'available' || state === 'closed' ? state : 'unknown',
        last_seen_at: posting.source_last_seen_at || null,
        last_check_attempted_at: posting.source_last_check_attempted_at || null,
        last_checked_at: posting.source_last_checked_at || null,
        last_check_outcome: outcome === 'found' || outcome === 'confirmed_closed' || outcome === 'inconclusive'
            ? outcome : 'not_checked',
        last_check_error_category: typeof errorCategory === 'string' && ERROR_CATEGORIES.has(errorCategory)
            ? errorCategory : null,
        added_by_client_at: posting.added_by === 'mcp' ? posting.created_at ?? null : null,
        source_read: posting.source !== CLIENT_SOURCE,
    }
}
