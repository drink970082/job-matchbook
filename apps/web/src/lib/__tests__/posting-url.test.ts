import { readFileSync } from 'node:fs'
import path from 'node:path'
import { postingKey, postingUrlKey } from '@/lib/posting-url'

// Shared with the worker (tests/test_posting_url_cases.py): the feed derives the same key.
const CASES: [string, [string, string, string] | null][] = JSON.parse(readFileSync(
    path.join(__dirname, '../../../../worker/tests/fixtures/posting-url-cases.json'), 'utf8')).cases

test.each(CASES)('%s', (url, key) => {
    expect(postingKey(url)).toEqual(key && { source: key[0], slug: key[1], external_id: key[2] })
})

// #570 review: every non-tracking query value and the fragment name the page, unlike
// urlIdentity (application matching), which keeps only values with a digit.
test('postingUrlKey keeps every query value but tracking, sorted, and a fragment', () => {
    const key = postingUrlKey
    expect(key('https://x.com/careers?job=senior-engineer')).not.toBe(key('https://x.com/careers?job=designer'))
    expect(key('https://x.com/careers/?b=2&a=1&utm_source=s')).toBe(key('http://x.com/careers?a=1&b=2'))
    expect(key('https://x.com/careers#/jobs/eng')).not.toBe(key('https://x.com/careers#/jobs/design'))
    expect(key('https://x.com/careers#')).toBe('x.com/careers?')
    expect(key('https://x.com/a?token=secret')).toBe('x.com/a?token=[REDACTED]')
    expect([key('ftp://x.com/a'), key('not a url'), key(null)]).toEqual([null, null, null])
})
