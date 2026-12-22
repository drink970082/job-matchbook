import { readFileSync } from 'node:fs'
import path from 'node:path'
import { postingKey } from '@/lib/posting-url'

// Shared with the worker (tests/test_posting_url_cases.py): the feed derives the same key.
const CASES: [string, [string, string, string] | null][] = JSON.parse(readFileSync(
    path.join(__dirname, '../../../../worker/tests/fixtures/posting-url-cases.json'), 'utf8')).cases

test.each(CASES)('%s', (url, key) => {
    expect(postingKey(url)).toEqual(key && { source: key[0], slug: key[1], external_id: key[2] })
})
