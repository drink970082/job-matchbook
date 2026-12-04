// The source half of the runtime settings (#254): the Simplify feed, browser sources and
// the pass interval, in the same `runtime_settings` row as the provider (provider-settings.ts).
// The web writes it; the worker's settings.py reads it at the start of every pass, and the
// daemon re-reads the interval every hour. Shared cases: the `sources_*` keys of
// apps/worker/tests/fixtures/runtime-settings-cases.json.

export const SOURCE_COLUMNS = ['feeds_enabled', 'feed_categories', 'browser_sources', 'pass_interval_hours'] as const
export type SourceRow = {
    feeds_enabled: boolean
    feed_categories: string | null // JSON string array
    browser_sources: boolean
    pass_interval_hours: number | null
}

// Passes run on wall-clock slots, so only a divisor of 24 tiles the day.
export const PASS_INTERVALS = [1, 2, 3, 4, 6, 8, 12, 24] as const
export const DEFAULT_PASS_INTERVAL = 24
// The feed's keep-list when none is stored (config.DEFAULT_FEED_CATEGORIES).
export const DEFAULT_FEED_CATEGORIES = ['Software', 'AI/ML/Data', 'Quant']

// The row a save stores, or an Error whose message starts with the setting it names (the
// worker's SettingsInvalid.setting). `feed_categories` is a list of names.
export function validateSourcesRow(input: Record<string, unknown>): SourceRow {
    const feeds = input.feeds_enabled === true
    let categories: string | null = null
    if (input.feed_categories !== undefined && input.feed_categories !== null) {
        const raw = input.feed_categories
        if (!Array.isArray(raw) || !raw.every((c) => typeof c === 'string')) {
            throw new Error('feed_categories: must be a list of category names')
        }
        const names = Array.from(new Set(raw.map((c) => c.trim()).filter(Boolean)))
        if (feeds && names.length === 0) throw new Error('feed_categories: the Simplify feed needs at least one category')
        categories = JSON.stringify(names)
    } else if (feeds) {
        categories = JSON.stringify(DEFAULT_FEED_CATEGORIES)
    }
    const interval = input.pass_interval_hours
    let hours: number | null = null
    if (interval !== undefined && interval !== null && interval !== '') {
        const n = interval as number
        if (typeof interval !== 'number' || !(PASS_INTERVALS as readonly number[]).includes(n)) {
            throw new Error(`pass_interval_hours: must divide 24 (one of ${PASS_INTERVALS.join(', ')})`)
        }
        hours = n
    }
    return { feeds_enabled: feeds, feed_categories: categories, browser_sources: input.browser_sources === true, pass_interval_hours: hours }
}
