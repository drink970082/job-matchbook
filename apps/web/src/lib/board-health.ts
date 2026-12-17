import { RECIPE_SOURCES } from '@/lib/sources'

// A watchlist board's last-pass record (#231), written by the worker's run_fetch on
// its row, and whether the board has stored postings, read as one state for the Sources
// tab and MCP list_sources. Pinned by apps/worker/tests/fixtures/board-health-cases.json.
//
// `stored` is postings stored with a description (gate discards and bodyless excluded);
// `detail_failed` is stubs that passed the gate and came back as nothing. First match:
// never_fetched; disabled (a browser row skipped while browser sources are off);
// fetch_failed; stopped_listing (a recipe board with stored postings listed 0: its recipe
// may match nothing any more, #402); empty (any other board that listed 0); with nothing
// stored, details_failed / bodyless / stored_zero; details_failed or bodyless when that
// cause is over half of what reached hydration; teaser (a measured median under 1500
// chars); ok.
export const BOARD_HEALTH = ['never_fetched', 'disabled', 'fetch_failed', 'stopped_listing', 'empty', 'details_failed',
    'bodyless', 'stored_zero', 'teaser', 'ok'] as const
export type BoardHealth = (typeof BOARD_HEALTH)[number]

// The worker's db.TEASER_MEDIAN_CHARS, pinned by its tests/test_source_enums_sync.py.
export const TEASER_MEDIAN_CHARS = 1500

export type BoardHealthRecord = {
    last_fetch_status: string | null
    last_fetched: number | null
    last_stored: number | null
    last_bodyless: number | null
    last_detail_failed: number | null
    last_desc_median: number | null
}

export function boardHealth(r: BoardHealthRecord & { source: string }, hasPostings: boolean): BoardHealth {
    if (!r.last_fetch_status) return 'never_fetched'
    if (r.last_fetch_status === 'disabled') return 'disabled'
    if (r.last_fetch_status !== 'ok') return 'fetch_failed'
    if (!r.last_fetched) {
        return hasPostings && (RECIPE_SOURCES as readonly string[]).includes(r.source) ? 'stopped_listing' : 'empty'
    }
    const stored = r.last_stored ?? 0
    const bodyless = r.last_bodyless ?? 0
    const failed = r.last_detail_failed ?? 0
    if (!stored) return failed ? 'details_failed' : bodyless ? 'bodyless' : 'stored_zero'
    const reached = stored + bodyless + failed
    if (failed * 2 > reached) return 'details_failed'
    if (bodyless * 2 > reached) return 'bodyless'
    const median = r.last_desc_median
    if (median !== null && median !== undefined && median < TEASER_MEDIAN_CHARS) return 'teaser'
    return 'ok'
}

// Postings that reached hydration: the denominator the partial states are judged on.
export const reachedHydration = (r: BoardHealthRecord) =>
    (r.last_stored ?? 0) + (r.last_bodyless ?? 0) + (r.last_detail_failed ?? 0)
