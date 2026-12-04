import { sanitizeUrl } from '@/lib/sanitize-url'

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
