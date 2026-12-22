import { readFileSync } from 'node:fs'
import path from 'node:path'
import { MAX_FEED_CATEGORIES, MAX_FEED_CATEGORY_CHARS, PASS_INTERVALS, validateSourcesRow } from '@/lib/source-settings'

// Shared with the worker (tests/test_settings.py): the writer refuses what the reader would.
const CASES = JSON.parse(readFileSync(
    path.join(__dirname, '../../../../worker/tests/fixtures/runtime-settings-cases.json'), 'utf8'))

test.each<[string, any]>(CASES.sources_valid.map((c: any) => [c.name, c]))('saved as the worker resolves it: %s', (_n, c: any) => {
    const row = validateSourcesRow(c.row)
    const categories = row.feed_categories === null ? null : JSON.parse(row.feed_categories)
    if (c.feeds === null) expect(row.feeds_enabled).toBe(false)
    else expect({ enabled: row.feeds_enabled, categories }).toEqual(c.feeds)
    expect(row.pass_interval_hours ?? 24).toBe(c.interval)
})

test.each<[string, any]>([...CASES.sources_invalid, ...CASES.sources_web_invalid].map((c: any) => [c.name, c]))(
    'refused, naming the setting: %s', (_n, c: any) => {
        expect(() => validateSourcesRow(c.row)).toThrow(new RegExp(`^${c.setting}:`))
    })

test('the intervals offered are the divisors of 24', () => {
    expect([...PASS_INTERVALS]).toEqual([1, 2, 3, 4, 6, 8, 12, 24].filter((h) => 24 % h === 0))
})

test('a saved row is normalized: categories trimmed and deduplicated, the feed on with none stored gets the defaults', () => {
    expect(validateSourcesRow({ feeds_enabled: true, feed_categories: [' Software', 'Software', ''], pass_interval_hours: 6 }))
        .toEqual({ feeds_enabled: true, feed_categories: '["Software"]', browser_sources: false, pass_interval_hours: 6 })
    // Only a number is an interval: the text '6' or true (Number(true) === 1) is refused.
    expect(() => validateSourcesRow({ pass_interval_hours: '6' })).toThrow(/^pass_interval_hours:/)
    expect(() => validateSourcesRow({ pass_interval_hours: true })).toThrow(/^pass_interval_hours:/)
    expect(validateSourcesRow({ feeds_enabled: true }).feed_categories).toBe('["Software","AI/ML/Data","Quant"]')
})

test('one cap on the feed categories for both writers: their number and the length of a name (#554)', () => {
    const many = Array.from({ length: MAX_FEED_CATEGORIES }, (_, i) => `c${i}`)
    expect(JSON.parse(validateSourcesRow({ feed_categories: many }).feed_categories!)).toHaveLength(MAX_FEED_CATEGORIES)
    expect(() => validateSourcesRow({ feed_categories: [...many, 'one more'] })).toThrow(/^feed_categories: at most 50/)
    expect(() => validateSourcesRow({ feed_categories: ['x'.repeat(MAX_FEED_CATEGORY_CHARS + 1)] })).toThrow(/^feed_categories: a category name/)
    expect(validateSourcesRow({ feed_categories: ['x'.repeat(MAX_FEED_CATEGORY_CHARS)] }).feed_categories).toContain('x')
})
