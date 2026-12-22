// Watchlist-capable board sources — must match the worker's config.VALID_SOURCES
// (the per-board, enumerable subset of fetch.ADAPTERS). The feed-only per-listing
// source (jobvite) is intentionally absent: it can't be watch-listed.
// addToWatchlist validates against it.
export const VALID_SOURCES = [
  'greenhouse',
  'lever',
  'ashby',
  'workday',
  'pinpoint',
  'smartrecruiters',
  'workable',
  'icims',
  'phenom',
  'oracle',
  'custom',
  'browser',
] as const

// Sources whose fetch is driven by a declarative JSON `recipe` (not a slug alone).
// A watchlist row for one of these MUST carry a recipe. Mirrors the worker's
// config.RECIPE_SOURCES.
export const RECIPE_SOURCES = ['custom', 'browser'] as const

// Sources whose postings never carry a posted date (#557). Mirrors the worker's fetch.UNDATED_SOURCES.
export const UNDATED_SOURCES = ['pinpoint', 'icims'] as const

// Whether a board's postings can carry a posted date, without which the maximum posting age does
// not apply to them. A recipe says so by mapping `posted_at`, for the list or for its detail call.
export function givesPostedDates(source: string, recipe: string | null): boolean {
  if (!(RECIPE_SOURCES as readonly string[]).includes(source)) return !(UNDATED_SOURCES as readonly string[]).includes(source)
  try {
    const r = JSON.parse(recipe ?? '')
    return !!(r?.fields?.posted_at || r?.detail?.fields?.posted_at)
  } catch {
    return false
  }
}

// The source of a posting an AI client added (add_posting) from a URL on no board we read: no
// source lists or checks it, so nothing closes it. Its external_id is the URL's identity.
export const CLIENT_SOURCE = 'client'
