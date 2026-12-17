export const STATUSES = [
  'Applied',
  'Screening',
  'Interviewing',
  'Offer',
  'Accepted',
  'Rejected',
  'Withdrew',
] as const

// Who made a write: the web UI ('web'), or an MCP tool or /api/v1/watchlist ('mcp'). Stamped on
// applications (creation) and status_history (each change); schema default is 'web'.
export const ACTORS = ['web', 'mcp'] as const
export type Actor = (typeof ACTORS)[number]
