import { sanitizeUrl, standaloneRequirementsSummary } from '@/lib/requirements-summary'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const contract: {
    assessment_time_cases: Array<{
        name: string
        stored_updated_at: string
        expected_known: boolean
        expected_summary_time: string | null
    }>
} = JSON.parse(readFileSync(
    resolve(__dirname, '../../../../worker/tests/fixtures/standalone_requirements_contract.json'),
    'utf8',
))

test('provider error summary does not imply that a retry is scheduled', () => {
    const summary = standaloneRequirementsSummary({
        id: 1,
        state: 'provider_error',
        result_json: null,
        error_message: null,
        backend: 'synthetic',
        model: null,
        effort: null,
        evaluator_version: 'fixture-v1',
        updated_at: null,
    })

    expect(summary.outcome).toBe('provider_error')
    expect(summary.reason).toBe('Requirements provider failed.')
    expect(summary.reason).not.toMatch(/retry/i)
})

test.each(contract.assessment_time_cases)(
    'assessment time contract case $name',
    (timeCase) => {
        const summary = standaloneRequirementsSummary({
            id: 1,
            state: 'provider_error',
            result_json: null,
            error_message: null,
            backend: 'synthetic',
            model: null,
            effort: null,
            evaluator_version: 'fixture-v1',
            updated_at: timeCase.stored_updated_at,
        })

        expect(summary.assessment_time).toBe(timeCase.expected_summary_time)
    },
)

test('a stored reason is bounded to 300 characters and its URL secrets are redacted', () => {
    const summary = standaloneRequirementsSummary({
        id: 1,
        state: 'complete',
        result_json: JSON.stringify({
            screen: { degree: { pass: false } },
            disqualified: true,
            disqualification_reason: `https://example.test/role?token=synthetic-secret ${'x'.repeat(500)}`,
        }),
        error_message: null,
        backend: 'codex',
        model: 'synthetic-model',
        effort: 'medium',
        evaluator_version: 'screen-v1',
        updated_at: '2026-10-22T10:20:30Z',
    })
    expect(summary.outcome).toBe('disqualified')
    expect(summary.reason!.length).toBeLessThanOrEqual(300)
    expect(summary.reason).not.toContain('synthetic-secret')
    expect([summary.backend, summary.model, summary.effort]).toEqual(['codex', 'synthetic-model', 'medium'])
})

test('sanitizeUrl redacts secret query values in a URL that parses and in one that does not, percent-encoded keys included', () => {
    for (const key of ['key', 'sig', 'jwt', 'access_token', 'api%5Fkey', 'api%5Fkey%']) {
        for (const raw of [`https://jobs.test/apply?${key}=synthetic-secret&page=2`,
            `https://[bad?${key}=synthetic-secret&page=2`]) {
            const clean = sanitizeUrl(raw)
            expect([raw, clean]).toEqual([raw, expect.not.stringContaining('synthetic-secret')])
            expect(clean).toContain('page=2')
        }
    }
})
