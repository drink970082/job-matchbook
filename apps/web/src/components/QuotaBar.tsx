'use client'

import { useEffect, useState } from 'react'

// Subscription quota bar, fed by /api/quota: one block per subscription the stored settings
// use, from the snapshot the worker took at its last pass on that subscription. A budget
// indicator, not a live meter. Polls the local route while mounted (free: it reads a local
// file and never calls a provider). See docs/SPEC.md section 7.2.

export interface UsageLimit {
    key: string
    used_percent: number
    window_minutes: number | null
    resets_at: number | null // epoch seconds
}
export interface Usage {
    backend: string
    plan_type: string | null
    limits: UsageLimit[]
    as_of: string | null // ISO
    auth_required: boolean
    login_command: string | null // ready-to-paste re-login command, set with auth_required
}

const BACKEND_LABELS: Record<string, string> = { codex: 'Codex', 'claude-code': 'Claude Code' }
export function backendLabel(backend: string): string {
    return BACKEND_LABELS[backend] ?? 'Subscription'
}

// codex reports window_minutes, not a name — map the common ones to a friendly label.
// Claude can return TWO rows in the same window (`weekly_all` 72% beside a
// model-scoped `weekly_scoped (Fable)` 2%), so a bare "weekly" on both would read as a
// contradiction; the worker parks the model name in the key's parenthetical and it is
// carried through here.
export function windowLabel(l: Pick<UsageLimit, 'window_minutes' | 'key'>): string {
    const base =
        l.window_minutes === 10080 ? 'weekly'
        : l.window_minutes === 300 ? '5h'
        : l.window_minutes ? `${l.window_minutes}m`
        : 'usage'
    const scope = /\(([^)]+)\)\s*$/.exec(l.key ?? '')
    return scope ? `${base} · ${scope[1]}` : base
}

// `nowSec` is injectable so the formatting is deterministically testable.
export function formatResetsIn(resetsAt: number | null, nowSec = Date.now() / 1000): string {
    if (!resetsAt) return ''
    const secs = resetsAt - nowSec
    if (secs <= 0) return 'resetting'
    const d = Math.floor(secs / 86400)
    const h = Math.floor((secs % 86400) / 3600)
    return d > 0 ? `resets in ${d}d ${h}h` : `resets in ${h}h`
}

function Snapshot({ usage }: { usage: Usage }) {
    const who = backendLabel(usage.backend)
    if (usage.auth_required) {
        return (
            <div role="status" className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                <p>{who} login needs attention. Re-login to resume ATS evaluation:</p>
                {usage.login_command && (
                    <code className="mt-2 block overflow-x-auto text-xs">{usage.login_command}</code>
                )}
            </div>
        )
    }
    if (usage.limits.length === 0) {
        return <div className="text-xs text-muted-foreground">No {who} usage recorded yet.</div>
    }
    return (
        <div className="space-y-2">
            {usage.limits.map((l) => {
                const pct = Math.min(100, Math.max(0, l.used_percent))
                return (
                    <div key={l.key} className="space-y-1">
                        <div className="flex justify-between text-xs text-muted-foreground">
                            <span>{who}{usage.plan_type ? ` (${usage.plan_type})` : ''} · {windowLabel(l)}</span>
                            <span>{pct.toFixed(0)}%{formatResetsIn(l.resets_at) ? ` · ${formatResetsIn(l.resets_at)}` : ''}</span>
                        </div>
                        <div className="h-2 w-full rounded bg-muted overflow-hidden">
                            <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
                        </div>
                    </div>
                )
            })}
            {usage.as_of && <div className="text-[10px] text-muted-foreground">as of {new Date(usage.as_of).toLocaleString()}</div>}
        </div>
    )
}

export function QuotaBar({ pollMs = 60000 }: { pollMs?: number }) {
    const [snapshots, setSnapshots] = useState<Usage[]>([])

    useEffect(() => {
        let alive = true
        const load = () => {
            // try/catch guards a missing `fetch` (SSR / test env) — that throws
            // synchronously, before the promise chain's .catch can see it.
            try {
                fetch('/api/quota')
                    .then((r) => r.json())
                    .then((d: { snapshots: Usage[] }) => { if (alive && Array.isArray(d.snapshots)) setSnapshots(d.snapshots) })
                    .catch(() => { /* transient: keep the last-good snapshots */ })
            } catch { /* no fetch available — stay in the empty state */ }
        }
        load()
        const t = setInterval(load, pollMs)
        return () => { alive = false; clearInterval(t) }
    }, [pollMs])

    if (snapshots.length === 0) {
        return <div className="text-xs text-muted-foreground">No subscription usage recorded yet.</div>
    }
    return (
        <div className="space-y-4 mb-4">
            {snapshots.map((u) => <Snapshot key={u.backend} usage={u} />)}
        </div>
    )
}
