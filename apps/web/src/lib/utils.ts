import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

// Today as 'YYYY-MM-DD', in LOCAL time — the default date for a newly recorded
// application and the stamp on an exported CSV filename.
//
// It was UTC (`new Date().toISOString().split('T')[0]`, the five call sites this
// replaced), which meant that past ~19:00 US Eastern the date had already rolled over
// and a form pre-filled with TOMORROW. Local is now the one rule: TimelineHeatmap
// already built its own LOCAL reference from getFullYear/getMonth/getDate so the grid
// lines up with the user's calendar, and the two agree by construction rather than by
// coincidence.
//
// Built from the local getters rather than `toLocaleDateString('en-CA')` on purpose —
// the locale route is one line shorter but silently emits M/D/YYYY on a small-ICU
// runtime, and a wrong FORMAT is worse than the wrong day it replaces.
//
// The three browser call sites get the viewer's own today. The one SERVER call site
// (markJobApplied) gets the container's, which is UTC unless `TZ` is set — see the
// `TZ` env var on the web service in docker-compose.yml.
export function todayISO(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// The day a status_history timestamp stands for. A day the user chose is stored as its start
// or its noon (UTC) and is that day in every zone; a change stamped when it was made is an
// instant, and its day is the reader's: `timeZone`, else this machine's. The history dialog
// and the refusal of a late date applied both read it, so they name the same day.
export function historyDay(timestamp: string, timeZone?: string): string {
  const at = new Date(timestamp)
  if (/^\d{4}-\d{2}-\d{2}(T(00|12):00:00\.000Z)?$/.test(timestamp) || Number.isNaN(at.getTime())) return timestamp.slice(0, 10)
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at)
  const part = (type: string) => parts.find((p) => p.type === type)!.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

// Scraped job_url is untrusted; an <a href> with a javascript:/data: scheme executes
// on click. Allow only http(s); anything else (or a parse failure) renders as '#'.
export function safeHref(url: string | null | undefined): string {
  if (!url) return '#'
  try {
    const proto = new URL(url).protocol
    return proto === 'http:' || proto === 'https:' ? url : '#'
  } catch {
    return '#'
  }
}

// "3h ago" for an ISO time or a YYYY-MM-DD date.
export function ago(at: string | null, now = Date.now()): string {
    const t = at ? Date.parse(at) : NaN
    if (Number.isNaN(t)) return at ?? ''
    const m = Math.max(0, Math.floor((now - t) / 60_000))
    return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`
}
