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
    }

    it('keeps the confirmed source state separate from a failed recent attempt', () => {
        expect(sourceLifecycleSummary(posting)).toEqual({
            state: 'available',
            last_seen_at: '2026-10-22T10:00:00Z',
            last_check_attempted_at: '2026-10-23T10:00:00Z',
            last_checked_at: '2026-10-22T09:00:00Z',
            last_check_outcome: 'inconclusive',
            last_check_error_category: 'timeout',
        })
    })

    it('reads a state nothing writes as unknown', () => {
        expect(sourceLifecycleSummary({ ...posting, source_state: 'gone' }).state).toBe('unknown')
    })

    it('keeps the expiry sweep no_recheck_key category', () => {
        expect(sourceLifecycleSummary({
            ...posting, source_last_check_error_category: 'no_recheck_key',
        }).last_check_error_category).toBe('no_recheck_key')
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
})
