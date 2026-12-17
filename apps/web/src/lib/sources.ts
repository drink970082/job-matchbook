// Watchlist-capable board sources — must match the worker's config.VALID_SOURCES
// (the per-board, enumerable subset of fetch.ADAPTERS). Feed-only per-listing
// sources (oracle, jobvite) are intentionally absent: they can't be watch-listed.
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
  'custom',
  'browser',
] as const

// Sources whose fetch is driven by a declarative JSON `recipe` (not a slug alone).
// A watchlist row for one of these MUST carry a recipe. Mirrors the worker's
// config.RECIPE_SOURCES.
export const RECIPE_SOURCES = ['custom', 'browser'] as const
