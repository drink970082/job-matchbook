import { errorCategoryLabel, sourceLifecycleSummary } from '../source-lifecycle'

describe('source lifecycle summary', () => {
    const posting = {
        source_state: 'available',
        source_last_seen_at: '2026-10-22T10:00:00Z',
        source_last_check_attempted_at: '2026-10-23T10:00:00Z',
        source_last_checked_at: '2026-10-22T09:00:00Z',
        source_last_check_outcome: 'inconclusive',
        source_last_check_error_category: 'timeout',
    }

    it('keeps the confirmed source state separate from a failed recent attempt', () => {
        expect(sourceLifecycleSummary(posting)).toEqual({
            state: 'available',
            last_seen_at: '2026-10-22T10:00:00Z',
            last_check_attempted_at: '2026-10-23T10:00:00Z',
            last_checked_at: '2026-10-22T09:00:00Z',
            last_check_outcome: 'inconclusive',
            last_check_error_category: 'timeout',
            added_by_client_at: null,
            source_read: true,
        })
    })

    it('says when an AI client added a posting, and that no source reads one on no board we read (#570)', () => {
        const added = { source: 'greenhouse', added_by: 'mcp', created_at: '2026-12-22T10:00:00.000Z' }
        expect(sourceLifecycleSummary(added)).toMatchObject({ added_by_client_at: '2026-12-22T10:00:00.000Z', source_read: true })
        expect(sourceLifecycleSummary({ ...added, source: 'client' })).toMatchObject({ source_read: false })
        expect(sourceLifecycleSummary({ ...added, added_by: null }).added_by_client_at).toBeNull()
    })

    it('reads a state nothing writes as unknown', () => {
        expect(sourceLifecycleSummary({ ...posting, source_state: 'gone' }).state).toBe('unknown')
    })

    it('keeps the bot_wall category, and labels the categories whose word does not say it', () => {
        expect(sourceLifecycleSummary({ ...posting, source_last_check_error_category: 'bot_wall' }).last_check_error_category).toBe('bot_wall')
        expect(['bot_wall', 'detail_breaker', 'http_429', null].map(errorCategoryLabel))
            .toEqual(['blocked by a bot wall', 'detail pages failing, stopped early', 'http_429', null])
    })

    it('keeps the expiry sweep no_recheck_key category', () => {
        expect(sourceLifecycleSummary({
            ...posting, source_last_check_error_category: 'no_recheck_key',
        }).last_check_error_category).toBe('no_recheck_key')
    })

    // The worker writes the first format; a row from elsewhere may hold another.
    it('returns a stored timestamp as it is, or null when none is stored', () => {
        const times = (stored: string | null | undefined) => {
            const { last_seen_at, last_check_attempted_at, last_checked_at } = sourceLifecycleSummary({
                ...posting, source_last_seen_at: stored, source_last_check_attempted_at: stored, source_last_checked_at: stored,
            })
            return [last_seen_at, last_check_attempted_at, last_checked_at]
        }
        for (const stored of ['2026-06-03T09:00:00.000Z', '2026-06-03T09:00:00.123456+00:00', '2026-06-03 09:00:00', '2026-06-03']) {
            expect(times(stored)).toEqual([stored, stored, stored])
        }
        for (const none of [null, undefined, '']) expect(times(none)).toEqual([null, null, null])
    })
})
