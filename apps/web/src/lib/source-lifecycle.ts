// `unknown` is the column default nothing writes: read as not closed, never shown as a state.
export interface SourceLifecycleSummary {
    state: 'unknown' | 'available' | 'closed'
    last_seen_at: string | null
    last_check_attempted_at: string | null
    last_checked_at: string | null
    last_check_outcome: 'not_checked' | 'found' | 'confirmed_closed' | 'inconclusive'
    last_check_error_category: string | null
}

type PostingEvidence = {
    source_state?: unknown
    source_last_seen_at?: unknown
    source_last_check_attempted_at?: unknown
    source_last_checked_at?: unknown
    source_last_check_outcome?: unknown
    source_last_check_error_category?: unknown
}

const ERROR_CATEGORIES = new Set([
    'invalid_request', 'malformed_response', 'identity_mismatch', 'company_mismatch',
    'invalid_active', 'incomplete_content', 'timeout', 'connection_error', 'http_403',
    'http_404', 'http_410', 'http_429', 'http_5xx', 'http_error', 'refresh_error',
    'no_recheck_key',
])

export function sourceLifecycleSummary(posting: PostingEvidence): SourceLifecycleSummary {
    const state = posting.source_state
    const outcome = posting.source_last_check_outcome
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
    }
}

const MAX_TIMESTAMP_CHARS = 40
const DAYS_BEFORE_MONTH = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334]

// A stored timestamp with a calendar-valid date and an explicit UTC offset, or null
// (pinned by worker/tests/fixtures/offset_timestamp_contract.json).
function validOffsetTimestamp(value: unknown): string | null {
    if (typeof value !== 'string' || !value || value.length > MAX_TIMESTAMP_CHARS) return null
    const match = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?([Zz]|([+-])(\d{2}):(\d{2}))$/.exec(value)
    if (!match || match[0] !== value) return null

    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    const hour = Number(match[4])
    const minute = Number(match[5])
    const second = Number(match[6])
    if (year === 0 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null

    const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
    const daysInMonth = month === 2 ? (leapYear ? 29 : 28) :
        [4, 6, 9, 11].includes(month) ? 30 : 31
    if (day < 1 || day > daysInMonth) return null

    const offsetHours = Number(match[9] ?? 0)
    const offsetMinutes = Number(match[10] ?? 0)
    let offsetTotalMinutes = offsetHours * 60 + offsetMinutes
    // datetime.fromisoformat accepts minute fields above 59 and normalizes them, as
    // long as the resulting UTC offset is still strictly less than 24 hours.
    if (offsetTotalMinutes >= 24 * 60) return null
    if (match[8] === '-') offsetTotalMinutes *= -1

    // Python's UTC conversion rejects a timestamp whose offset would cross its
    // supported year range (0001 through 9999), even when its local fields are valid.
    const daysBeforeYear = (value: number) => {
        const prior = value - 1
        return prior * 365 + Math.floor(prior / 4) - Math.floor(prior / 100) + Math.floor(prior / 400)
    }
    const dayOfYear = DAYS_BEFORE_MONTH[month - 1] + day - 1 + (month > 2 && leapYear ? 1 : 0)
    const localDay = daysBeforeYear(year) + dayOfYear
    const utcDay = Math.floor((localDay * 24 * 60 + hour * 60 + minute - offsetTotalMinutes) / (24 * 60))
    const lastSupportedUtcDay = daysBeforeYear(10_000) - 1
    if (utcDay < 0 || utcDay > lastSupportedUtcDay) return null

    return value
}
