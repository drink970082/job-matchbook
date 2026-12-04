import { sourceLifecycleSummary } from '../source-lifecycle'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const timestampContract: {
    assessment_time_cases: Array<{
        name: string
        stored_updated_at: string
        expected_summary_time: string | null
    }>
} = JSON.parse(readFileSync(
    resolve(__dirname, '../../../../worker/tests/fixtures/standalone_requirements_contract.json'),
    'utf8',
))

describe('source lifecycle summary', () => {
    const posting = {
        source_state: 'available',
        source_last_seen_at: '2026-10-22T10:00:00Z',
        source_last_check_attempted_at: '2026-10-23T10:00:00Z',
        source_last_checked_at: '2026-10-22T09:00:00Z',
        source_last_check_outcome: 'inconclusive',
        source_last_check_error_category: 'timeout',
        source_content_revision: 2,
    }

    it('keeps the confirmed source state separate from a failed recent attempt', () => {
        expect(sourceLifecycleSummary(posting, {
            state: 'complete', source_content_revision: 2,
        })).toEqual({
            state: 'available',
            last_seen_at: '2026-10-22T10:00:00Z',
            last_check_attempted_at: '2026-10-23T10:00:00Z',
            last_checked_at: '2026-10-22T09:00:00Z',
            last_check_outcome: 'inconclusive',
            last_check_error_category: 'timeout',
            content_revision: 2,
            requirements_freshness: 'current',
        })
    })

    it('reads a requirements result captured at an older content revision as stale', () => {
        expect(sourceLifecycleSummary(posting, {
            state: 'complete', source_content_revision: 1,
        }).requirements_freshness).toBe('stale')
    })

    it('keeps the expiry sweep no_recheck_key category', () => {
        expect(sourceLifecycleSummary({
            ...posting, source_last_check_error_category: 'no_recheck_key',
        }).last_check_error_category).toBe('no_recheck_key')
    })

    it('keeps provider errors distinct', () => {
        expect(sourceLifecycleSummary({
            ...posting,
            source_content_revision: null,
        }, { state: 'provider_error', source_content_revision: null })).toMatchObject({
            requirements_freshness: 'provider_error',
        })
    })

    it.each(timestampContract.assessment_time_cases)(
        'validates source timestamp with the shared calendar/offset contract: $name',
        (timeCase) => {
            expect(sourceLifecycleSummary({
                ...posting,
                source_last_seen_at: timeCase.stored_updated_at,
                source_last_check_attempted_at: timeCase.stored_updated_at,
                source_last_checked_at: timeCase.stored_updated_at,
            })).toMatchObject({
                last_seen_at: timeCase.expected_summary_time,
                last_check_attempted_at: timeCase.expected_summary_time,
                last_checked_at: timeCase.expected_summary_time,
            })
        },
    )

    it.each([0, -1, true, Number.MAX_SAFE_INTEGER + 1])(
        'treats invalid standalone requirements stage revision %p as unknown',
        (requirementsRevision) => {
            expect(sourceLifecycleSummary(posting, {
                state: 'complete', source_content_revision: requirementsRevision,
            }).requirements_freshness).toBe('unknown')
        },
    )

    it('treats an unsafe current posting revision as unknown', () => {
        expect(sourceLifecycleSummary({
            ...posting,
            source_content_revision: Number.MAX_SAFE_INTEGER + 1,
        }, { state: 'complete', source_content_revision: 1 })).toMatchObject({
            content_revision: null,
            requirements_freshness: 'unknown',
        })
    })
})
