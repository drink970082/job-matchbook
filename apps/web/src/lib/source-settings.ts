// The source half of the runtime settings (#254): the Simplify feed, browser sources and
// the pass interval, in the same `runtime_settings` row as the provider (provider-settings.ts).
// The Settings form and MCP set_source_settings write it; the worker's settings.py reads it at the start of every pass, and the
// daemon re-reads the interval every hour. Shared cases: the `sources_*` keys of
// apps/worker/tests/fixtures/runtime-settings-cases.json.

import { Refusal } from '@/lib/refusal'

export const SOURCE_COLUMNS = ['feeds_enabled', 'feed_categories', 'browser_sources', 'pass_interval_hours'] as const
export type SourceRow = {
    feeds_enabled: boolean
    feed_categories: string | null // JSON string array
    browser_sources: boolean
    pass_interval_hours: number | null
}

// The settings as a save takes them: the categories as a list, null when none is stored (or
// what is stored cannot be read).
export type SourceFields = Omit<SourceRow, 'feed_categories'> & { feed_categories: string[] | null }

export function sourceFields(row: SourceRow | null): SourceFields {
    let categories: unknown = null
    try { categories = row?.feed_categories ? JSON.parse(row.feed_categories) : null } catch { categories = null }
    return {
        feeds_enabled: !!row?.feeds_enabled,
        feed_categories: Array.isArray(categories) ? categories.map(String) : null,
        browser_sources: !!row?.browser_sources,
        pass_interval_hours: row?.pass_interval_hours ?? null,
    }
}

// A divisor of 24 keeps the passes at the same hours every day.
export const PASS_INTERVALS = [1, 2, 3, 4, 6, 8, 12, 24] as const
export const DEFAULT_PASS_INTERVAL = 24
// The feed's keep-list when none is stored (config.DEFAULT_FEED_CATEGORIES).
export const DEFAULT_FEED_CATEGORIES = ['Software', 'AI/ML/Data', 'Quant']
// The most feed categories, and the longest name, either writer stores.
export const MAX_FEED_CATEGORIES = 50
export const MAX_FEED_CATEGORY_CHARS = 100

// The row a save stores, or a Refusal whose message starts with the setting it names (the
// worker's SettingsInvalid.setting). `feed_categories` is a list of names.
export function validateSourcesRow(input: Record<string, unknown>): SourceRow {
    const feeds = input.feeds_enabled === true
    let categories: string | null = null
    if (input.feed_categories !== undefined && input.feed_categories !== null) {
        const raw = input.feed_categories
        if (!Array.isArray(raw) || !raw.every((c) => typeof c === 'string')) {
            throw new Refusal('feed_categories: must be a list of category names')
        }
        const names = Array.from(new Set(raw.map((c) => c.trim()).filter(Boolean)))
        if (names.length > MAX_FEED_CATEGORIES) throw new Refusal(`feed_categories: at most ${MAX_FEED_CATEGORIES} categories`)
        if (names.some((c) => c.length > MAX_FEED_CATEGORY_CHARS)) {
            throw new Refusal(`feed_categories: a category name is at most ${MAX_FEED_CATEGORY_CHARS} characters`)
        }
        if (feeds && names.length === 0) throw new Refusal('feed_categories: the Simplify feed needs at least one category')
        categories = JSON.stringify(names)
    } else if (feeds) {
        categories = JSON.stringify(DEFAULT_FEED_CATEGORIES)
    }
    const interval = input.pass_interval_hours
    let hours: number | null = null
    if (interval !== undefined && interval !== null && interval !== '') {
        const n = interval as number
        if (typeof interval !== 'number' || !(PASS_INTERVALS as readonly number[]).includes(n)) {
            throw new Refusal(`pass_interval_hours: must divide 24 (one of ${PASS_INTERVALS.join(', ')})`)
        }
        hours = n
    }
    return { feeds_enabled: feeds, feed_categories: categories, browser_sources: input.browser_sources === true, pass_interval_hours: hours }
}
