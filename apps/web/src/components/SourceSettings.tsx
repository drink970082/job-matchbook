'use client'

import { useEffect, useState } from 'react'
import { Github } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, Help, ListEditor, SectionHead } from './ProfileEditors'
import { getSourceSettings, saveSourceSettings } from '@/lib/source-settings-actions'
import {
    DEFAULT_FEED_CATEGORIES, DEFAULT_PASS_INTERVAL, PASS_INTERVALS, SOURCE_COLUMNS, sourceFields, type SourceFields, type SourceRow,
    validateSourcesRow,
} from '@/lib/source-settings'
import { tellWriteFailed } from '@/lib/answer'
import { sameValue } from '@/lib/candidate-profile'
import { toast } from 'sonner'

type Loaded = Awaited<ReturnType<typeof getSourceSettings>>
type Draft = SourceFields & { feed_categories: string[] }

function draftFrom(row: SourceRow | null): Draft {
    const fields = sourceFields(row)
    return { ...fields, feed_categories: fields.feed_categories ?? [...DEFAULT_FEED_CATEGORIES] }
}

// Settings, sources (#254): the Simplify feed, browser sources and the pass interval. The
// watchlist boards themselves are on the Companies page.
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
        // Only what the user changed, so a save on an old page does not undo what an AI client set.
        const shown = draftFrom(loaded.settings)
        const edits = Object.fromEntries(SOURCE_COLUMNS.filter((c) => !sameValue(d[c], shown[c])).map((c) => [c, d[c]]))
        setSaving(true)
        try {
            const r = await saveSourceSettings(edits)
            if (!r.success) return toast.error(r.error)
            toast.success(r.data?.unchanged ? 'Fetching: nothing changed' : 'Fetching saved; it applies from the next run')
            await load()
        } catch (error) {
            tellWriteFailed(error)
        } finally {
            setSaving(false)
        }
    }

    return (
        <section className="space-y-6">
            <SectionHead id="s-fetching" title="Fetching">How often a run starts, and what it reads beyond your companies.</SectionHead>
            <Field id="s-interval" label="Run interval"
                more="Counted from the hour the last run started in: after a run at 14:20, the next one at every 6 hours is at 20:00. The worker checks
                    every hour on the hour, so a change applies at its next check.">
                <select id="s-interval" value={d.pass_interval_hours ?? DEFAULT_PASS_INTERVAL}
                    onChange={(e) => setD({ ...d, pass_interval_hours: Number(e.target.value) })}
                    className="flex h-9 w-full max-w-xs rounded-md border bg-transparent px-3 text-sm">
                    {PASS_INTERVALS.map((h) => <option key={h} value={h}>{h === 1 ? 'every hour' : `every ${h} hours`}</option>)}
                </select>
            </Field>
            <div className="space-y-2">
                <div className="flex items-center gap-1">
                    <label className="flex items-center gap-2 text-sm font-medium">
                        <input type="checkbox" checked={d.feeds_enabled}
                            onChange={(e) => setD({ ...d, feeds_enabled: e.target.checked })} />
                        Simplify feed
                    </label>
                    <a href="https://github.com/SimplifyJobs/New-Grad-Positions" target="_blank" rel="noreferrer"
                        aria-label="See the list on GitHub" title="See the list on GitHub"
                        className="rounded p-1.5 text-muted-foreground hover:text-foreground"><Github className="size-4" /></a>
                </div>
                <Help>A public list of openings; each one is fetched from its company&apos;s own board.</Help>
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
                <Help>Reads sites that only work in a browser. The worker needs Playwright for it.</Help>
                <details className="text-sm text-muted-foreground">
                    <summary className="cursor-pointer">How to install it</summary>
                    For Playwright, {loaded.container
                        ? <>set <code>WORKER_TARGET=worker-browser</code> in <code>.env</code> beside <code>docker-compose.yml</code>, then
                            run <code>docker compose up -d --build worker</code> there.</>
                        : <><code>pip install -r requirements-browser.txt &amp;&amp; playwright install chromium</code> in <code>apps/worker</code>.</>}{' '}
                    Off, the boards whose source is <code>browser</code> are skipped and shown as disabled. On, a Workday board that
                    answers the worker with a bot wall is also read through its own career page in Chromium.
                </details>
                {noPlaywright && <p className="text-sm text-destructive">
                    The last run had browser sources on, but the worker has no Playwright: any browser-source board fails until it is installed.
                </p>}
            </div>
            <Button type="button" onClick={save} disabled={saving}>{saving ? 'Saving...' : 'Save fetching'}</Button>
        </section>
    )
}
