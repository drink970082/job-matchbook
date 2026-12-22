'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Help, ListEditor } from './ProfileEditors'
import { getSourceSettings, saveSourceSettings } from '@/lib/source-settings-actions'
import {
    DEFAULT_FEED_CATEGORIES, DEFAULT_PASS_INTERVAL, PASS_INTERVALS, type SourceRow, validateSourcesRow,
} from '@/lib/source-settings'
import { toast } from 'sonner'

type Loaded = Awaited<ReturnType<typeof getSourceSettings>>
type Draft = { feeds_enabled: boolean; feed_categories: string[]; browser_sources: boolean; pass_interval_hours: number | null }

function draftFrom(row: SourceRow | null): Draft {
    let categories: unknown = null
    try { categories = row?.feed_categories ? JSON.parse(row.feed_categories) : null } catch { categories = null }
    return {
        feeds_enabled: !!row?.feeds_enabled,
        feed_categories: Array.isArray(categories) ? categories.map(String) : [...DEFAULT_FEED_CATEGORIES],
        browser_sources: !!row?.browser_sources,
        // A stored null stays null until the user picks an interval, so saving an untouched
        // form records no interval change it did not make.
        pass_interval_hours: row?.pass_interval_hours ?? null,
    }
}

// Settings, sources (#254): the Simplify feed, browser sources and the pass interval. The
// watchlist boards themselves are on the Sources page.
export function SourceSettings() {
    const [loaded, setLoaded] = useState<Loaded | null>(null)
    const [d, setD] = useState<Draft>(draftFrom(null))
    const [saving, setSaving] = useState(false)
    const load = () => getSourceSettings().then((s) => { setLoaded(s); setD(draftFrom(s.settings)) })
        .catch((e) => toast.error(`Could not load the source settings: ${e.message}`))
    useEffect(() => { load() }, [])

    if (!loaded) return <p className="text-sm text-muted-foreground">Loading...</p>
    const noPlaywright = loaded.lastPass?.browser_sources && loaded.lastPass.playwright === false

    const save = async () => {
        try { validateSourcesRow(d) } catch (e: any) { return toast.error(e.message) }
        setSaving(true)
        try {
            const r = await saveSourceSettings(d)
            if (!r.success) return toast.error(r.error)
            toast.success(r.data?.unchanged ? 'Sources: nothing changed' : 'Sources saved; they apply from the next pass')
            await load()
        } finally {
            setSaving(false)
        }
    }

    return (
        <section className="space-y-4">
            <div className="space-y-1">
                <h2 className="text-xl font-semibold">Sources</h2>
                <p className="text-sm text-muted-foreground">
                    Where a pass collects beyond the watchlist boards, and how often a pass runs. A change applies from the
                    next pass, with no restart.
                </p>
            </div>
            <div className="space-y-2">
                <label className="flex items-center gap-2 text-sm font-medium">
                    <input type="checkbox" checked={d.feeds_enabled}
                        onChange={(e) => setD({ ...d, feeds_enabled: e.target.checked })} />
                    Simplify feed
                </label>
                <Help>A public listing stream; each listing is resolved back to its board and fetched from there.</Help>
                {d.feeds_enabled && <ListEditor id="s-categories" label="Feed categories" placeholder="e.g. Software"
                    help="A listing is kept only in one of these Simplify categories."
                    items={d.feed_categories} onChange={(v) => setD({ ...d, feed_categories: v })} />}
            </div>
            <div className="space-y-1">
                <label className="flex items-center gap-2 text-sm font-medium">
                    <input type="checkbox" checked={d.browser_sources}
                        onChange={(e) => setD({ ...d, browser_sources: e.target.checked })} />
                    Browser sources
                </label>
                <Help>
                    Fetch the watchlist boards whose source is <code>browser</code>. They drive a headless Chromium, so the
                    worker needs Playwright: {loaded.container
                        ? <>set <code>WORKER_TARGET=worker-browser</code> in <code>.env</code> beside <code>docker-compose.yml</code>, then
                            run <code>docker compose up -d --build worker</code> there.</>
                        : <><code>pip install -r requirements-browser.txt &amp;&amp; playwright install chromium</code> in <code>apps/worker</code>.</>}{' '}
                    Off, those boards are skipped and shown as disabled. On, a Workday board that answers the worker
                    with a bot wall is also read through its own career page in Chromium.
                </Help>
                {noPlaywright && <p className="text-sm text-destructive">
                    The last pass had browser sources on, but the worker has no Playwright: any browser-source board fails until it is installed.
                </p>}
            </div>
            <div className="max-w-xs space-y-1">
                <Label htmlFor="s-interval">Pass interval</Label>
                <select id="s-interval" value={d.pass_interval_hours ?? DEFAULT_PASS_INTERVAL}
                    onChange={(e) => setD({ ...d, pass_interval_hours: Number(e.target.value) })}
                    className="flex h-9 w-full rounded-md border bg-transparent px-3 text-sm">
                    {PASS_INTERVALS.map((h) => <option key={h} value={h}>{h === 1 ? 'every hour' : `every ${h} hours`}</option>)}
                </select>
                <Help>Counted from the hour the last pass started in: after a pass at 14:20, the next one at every 6 hours is at 20:00. The worker checks every hour on the hour, so a change applies at its next check.</Help>
            </div>
            <Button type="button" onClick={save} disabled={saving}>{saving ? 'Saving...' : 'Save sources'}</Button>
        </section>
    )
}
