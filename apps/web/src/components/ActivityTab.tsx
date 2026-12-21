'use client'

import { useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Funnel, latestPassTitle } from './IntakeFunnel'
import { QuotaBar } from './QuotaBar'
import { toast } from 'sonner'
import { tellWriteFailed } from '@/lib/answer'
import type { getActivityStatus } from '@/lib/activity-actions'
import type { AuditItem, AuditPage } from '@/lib/audit-actions'
import { describePass } from '@/lib/pass-record'
import { useNow } from '@/lib/use-now'
import { historyDay } from '@/lib/utils'

export type ActivityStatus = Awaited<ReturnType<typeof getActivityStatus>>

// "3h ago" for an ISO time or a YYYY-MM-DD date.
export function ago(at: string | null, now = Date.now()): string {
    const t = at ? Date.parse(at) : NaN
    if (Number.isNaN(t)) return at ?? ''
    const m = Math.max(0, Math.floor((now - t) / 60_000))
    return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`
}

function Stat({ label, value }: { label: string; value: string }) {
    return (
        <div className="rounded-md border px-3 py-2">
            <div className="text-xs text-muted-foreground">{label}</div>
            <div className="text-sm font-medium">{value}</div>
        </div>
    )
}

// When the change was stored, in the viewer's zone as the quota bar's "as of" shows it, and the
// day it is for when that is another one. Before mount the zone is unknown: the UTC day stands in.
function AuditLine({ item, mounted, onPutBack }: { item: AuditItem; mounted: boolean; onPutBack: (item: AuditItem) => Promise<void> }) {
    const [busy, setBusy] = useState(false)
    const at = new Date(item.at)
    const day = mounted && item.day && historyDay(item.day)
    return (
        <li className="flex flex-wrap items-baseline gap-x-2">
            <span className="w-44 shrink-0 text-muted-foreground" title={item.at}>
                {mounted && !Number.isNaN(at.getTime()) ? at.toLocaleString() : item.at.slice(0, 10)}
            </span>
            <span className="min-w-0 break-words">{item.text}{day && day !== historyDay(item.at) ? ` (on ${day})` : ''}</span>
            {item.actor === 'mcp' && <span className="text-xs font-medium">via MCP</span>}
            {item.putBack && (
                <Button variant="outline" size="sm" className="h-6 px-2 text-xs" disabled={busy} aria-label={`Put back: ${item.text}`}
                    onClick={async () => { setBusy(true); await onPutBack(item); setBusy(false) }}>Put back</Button>
            )}
        </li>
    )
}

interface Props {
    status: ActivityStatus
    initial: AuditPage
    loadMore: (after?: number) => Promise<AuditPage>
    putBack: (change: number) => Promise<{ success: boolean; error?: string }>
}

// Activity (#210): is the system running, what did it cost, and what changed.
export function ActivityTab({ status, initial, loadMore, putBack }: Props) {
    const [items, setItems] = useState(initial.items)
    const [hasMore, setHasMore] = useState(initial.hasMore)
    const [loading, setLoading] = useState(false)
    const mounted = useNow() !== null
    const pass = describePass(status.lastPass, Date.now(), status.lastFailure, status.passIntervalHours, status.lastOk)

    const more = async () => {
        setLoading(true)
        try {
            const next = await loadMore(items[items.length - 1].id)
            setItems([...items, ...next.items])
            setHasMore(next.hasMore)
        } finally {
            setLoading(false)
        }
    }

    // A removed board goes back on the watchlist (#558); the timeline is read again from its top.
    const onPutBack = async (item: AuditItem) => {
        try {
            const result = await putBack(item.id)
            if (result.success) toast.success('The board is on the watchlist again: fetched on the next worker pass')
            else toast.error(result.error ?? 'Could not put the board back')
            const first = await loadMore()
            setItems(first.items)
            setHasMore(first.hasMore)
        } catch (err) {
            tellWriteFailed(err)
        }
    }

    return (
        <div className="space-y-6">
            <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">System status</CardTitle></CardHeader>
                <CardContent className="space-y-4">
                    {/* The latest pass record (#249): what it did and what it ran with. Settings shows the configured values. */}
                    <div className="space-y-1 text-sm">
                        <div className="flex flex-wrap items-baseline gap-2">
                            <span className="font-medium">Last pass</span>
                            {status.lastPass && (
                                <span className="text-muted-foreground" title={status.lastPass.startedAt} suppressHydrationWarning>
                                    {ago(status.lastPass.startedAt)}
                                </span>
                            )}
                            <span className={pass.problem ? 'text-amber-600' : ''} suppressHydrationWarning>{pass.state}</span>
                        </div>
                        {pass.problem && <p className="text-xs text-amber-600" suppressHydrationWarning>{pass.problem}</p>}
                        {pass.ranWith && <p className="text-xs text-muted-foreground">Ran with: {pass.ranWith}</p>}
                        {pass.lines.length > 0 && (
                            <ul className="space-y-0.5 text-xs">
                                {pass.lines.map((l) => (
                                    <li key={l.text} className={l.warn ? 'text-amber-600' : ''}>{l.text}</li>
                                ))}
                            </ul>
                        )}
                    </div>
                    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                        <Stat label="New postings, 24h" value={String(status.new24h)} />
                        <Stat label="New postings, 7d" value={String(status.new7d)} />
                        <Stat label="In progress" value={String(status.inProgress)} />
                        <Stat label="Triage cost, 7d" value={`USD ${status.spend7dUsd.toFixed(status.spend7dUsd < 0.01 ? 4 : 2)}`} />
                    </div>
                    <QuotaBar />
                </CardContent>
            </Card>
            <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">Intake funnel</CardTitle></CardHeader>
                <CardContent className="space-y-3">
                    {!status.funnel.latest_pass ? <p className="text-sm text-muted-foreground">No pass has recorded its intake yet.</p> : (
                        <div className="grid items-start gap-6 md:grid-cols-2">
                            <Funnel title={latestPassTitle(status.funnel.latest_pass)} funnel={status.funnel.latest_pass} />
                            <Funnel title={`Last 7 days, passes: ${status.funnel.last_7_days.passes}`} funnel={status.funnel.last_7_days} />
                        </div>
                    )}
                    {status.funnel.last_7_days.passes_without_intake > 0 && (
                        <p className="text-xs text-amber-600">
                            Passes not counted, stopped before recording their intake: {status.funnel.last_7_days.passes_without_intake}
                        </p>
                    )}
                    <p className="text-xs text-muted-foreground">
                        From In progress on, the figures say where those postings are now, your own decisions (Not
                        interested, Rescue) included. A posting can fail several requirements.
                    </p>
                </CardContent>
            </Card>
            <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">Timeline</CardTitle></CardHeader>
                <CardContent>
                    {items.length === 0 ? <p className="text-sm text-muted-foreground">Nothing yet.</p> : (
                        <ul className="space-y-1.5 text-sm">
                            {items.map((i) => <AuditLine key={i.id} item={i} mounted={mounted} onPutBack={onPutBack} />)}
                        </ul>
                    )}
                    {hasMore && (
                        <Button variant="outline" size="sm" className="mt-4" onClick={more} disabled={loading}>Load more</Button>
                    )}
                </CardContent>
            </Card>
        </div>
    )
}
