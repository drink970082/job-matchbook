// How an application's status is shown: the charts' vocabulary and the display colors.

import { STATUSES } from '@/lib/constants'

// The vocabulary the CHARTS key on: every real status plus NO_REPLY, the pseudo-status
// getStatusFlow synthesizes for an application that never left 'Applied' (see
// analytics-actions.ts). It says only what is known: a reply may have come and not been
// recorded. It is deliberately not a real status — nothing is ever stored as it — which is
// why it is not in STATUSES (constants.ts).
//
// SankeyChart holds a hand-authored color per member. A color
// cannot be derived from a name, so the map stays written out; what this type buys
// is that it must stay COMPLETE. It `satisfies Record<ChartStatus, ...>`, so a
// status added to STATUSES fails the build until it is given a color — the
// alternative being a node that silently renders grey.
export const NO_REPLY = 'No reply recorded'
export const CHART_STATUSES = [...STATUSES, NO_REPLY] as const
export type ChartStatus = (typeof CHART_STATUSES)[number]

/** Map status to a display color class */
export function getStatusColor(status: string) {
  if (status === 'Applied') return { bg: 'bg-blue-500/15', text: 'text-blue-700', dot: 'bg-blue-500' }
  if (status === 'Screening') return { bg: 'bg-purple-500/15', text: 'text-purple-700', dot: 'bg-purple-500' }
  if (status === 'Interviewing') return { bg: 'bg-amber-500/15', text: 'text-amber-700', dot: 'bg-amber-500' }
  if (status === 'Offer') return { bg: 'bg-emerald-500/15', text: 'text-emerald-700', dot: 'bg-emerald-500' }
  if (status === 'Accepted') return { bg: 'bg-emerald-600/15', text: 'text-emerald-800', dot: 'bg-emerald-600' }
  if (status === 'Rejected') return { bg: 'bg-red-500/15', text: 'text-red-700', dot: 'bg-red-500' }
  if (status === 'Withdrew') return { bg: 'bg-slate-500/15', text: 'text-slate-700', dot: 'bg-slate-500' }
  return { bg: 'bg-gray-500/15', text: 'text-gray-700', dot: 'bg-gray-500' }
}
