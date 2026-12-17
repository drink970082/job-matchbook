'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Pagination } from './Pagination'
import { addToWatchlist, getBoardChecks, removeFromWatchlist } from '@/lib/watchlist-actions'
import { answer } from '@/lib/answer'
import type { BoardCheck } from '@/lib/board-check'
import { nameFromSlug, resolveBoardUrl } from '@/lib/board-url'
import { toast } from 'sonner'
import { Trash2 } from 'lucide-react'
import { errorCategoryLabel } from '@/lib/source-lifecycle'
import { RECIPE_SOURCES } from '@/lib/sources'
import { BOARD_HEALTH, type BoardHealth, reachedHydration } from '@/lib/board-health'

export interface WatchlistRow {
    id: number
    source: string
    slug: string
    name: string
    created_at?: string
    postings_30d: number
    health: BoardHealth
    last_fetched_at: string | null
    last_fetch_status: string | null
    last_fetched: number | null
    last_stored: number | null
    last_new: number | null
    last_bodyless: number | null
    last_detail_failed: number | null
    last_desc_median: number | null
}

const PAGE_SIZE = 25
type Sort = { key: 'name' | 'postings_30d'; dir: 'asc' | 'desc' }

// The last worker pass per board (#231): what it says, and whether it needs a look.
const HEALTH_LABEL: Record<BoardHealth, string> = {
    never_fetched: 'Never fetched', disabled: 'Browser sources off', fetch_failed: 'Fetch failed',
    stopped_listing: 'Stopped listing postings', empty: 'Board listed nothing', details_failed: 'Detail pages failing', bodyless: 'Descriptions missing',
    stored_zero: 'Stored 0', teaser: 'Teaser descriptions', ok: 'Healthy',
}
const ATTENTION: readonly BoardHealth[] = ['fetch_failed', 'stopped_listing', 'empty', 'details_failed', 'bodyless', 'stored_zero', 'teaser']

const FAILED_HINT: Record<string, string> = {
    bot_wall: 'The site answers the worker with a Cloudflare challenge page: not a rate limit and not a wrong slug. ' +
        'The worker does not try to get around it, and asks once more on each pass',
    http_429: 'The site limits how often the worker may ask: not a wrong slug. A later pass asks again',
    detail_breaker: 'Its detail requests kept failing, further down the list too, so the worker stopped reading this board for the pass. ' +
        'What it read before is stored; a later pass reads the rest. Throttled or down, not a wrong slug',
}

function LastFetch({ s }: { s: WatchlistRow }) {
    const at = s.last_fetched_at ? `Last pass ${s.last_fetched_at}`
        : `Fetched on the next worker pass${s.source === 'browser' ? ' if browser sources are on' : ''}`
    const reached = reachedHydration(s)
    const lost = [s.last_detail_failed ? `${s.last_detail_failed} detail failed` : '',
        s.last_bodyless ? `${s.last_bodyless} without a description` : ''].filter(Boolean).join(', ')
    const [text, tone, hint] = {
        never_fetched: ['Never fetched', 'text-muted-foreground', at],
        disabled: ['Not fetched: browser sources are off', 'text-muted-foreground',
            'The worker skips browser-recipe boards unless browser sources are on (Settings, Sources)'],
        fetch_failed: [`Fetch failed: ${errorCategoryLabel(s.last_fetch_status)}`, 'text-red-600',
            `${at}. ${FAILED_HINT[s.last_fetch_status ?? ''] ?? 'A 404 is usually a wrong slug, or the company moved platforms'}`],
        stopped_listing: ['Listed nothing, and has stored postings', 'text-red-600',
            `${at}. Postings of a board with the same slug are stored, so it listed some before. The site may have changed so that the recipe matches nothing, the page may not have loaded, ` +
            'or no job is open now. If its careers page shows jobs, remove the board and set it up again with the same slug from your AI client, with the onboard-board skill'],
        empty: ['Board listed nothing', 'text-amber-600', `${at}. ${(RECIPE_SOURCES as readonly string[]).includes(s.source)
            ? 'No posting of this board is stored either: its recipe may match nothing, or no job is open now'
            : 'Usually a wrong slug, or the company moved platforms'}`],
        details_failed: [`Detail pages failing: ${s.last_detail_failed} of ${reached}`, 'text-red-600',
            `${at}. The board listed ${s.last_fetched}, but their detail requests returned nothing: throttled or down, not a wrong slug`],
        bodyless: [`Descriptions missing: ${s.last_bodyless} of ${reached}`, 'text-amber-600',
            `${at}. Postings came back with no description: a detail page failing or a moved description selector, not your filters`],
        stored_zero: [`${s.last_fetched} listed, 0 stored`, 'text-muted-foreground',
            `${at}. Each posting was dropped by your title or age filters, cut by a requirement as it was fetched (those are stored, but not counted here), or already closed`],
        teaser: [`Teaser descriptions (median ${s.last_desc_median} chars)`, 'text-amber-600',
            `${at}. The board serves summaries, not full descriptions; it may need a detail step`],
        ok: [`${s.last_fetched} listed, ${s.last_stored} stored, ${s.last_new} new`, 'text-muted-foreground', at],
    }[s.health]
    return <span className={tone} title={hint}>{text}{(s.health === 'ok' || s.health === 'teaser') && lost ? ` (${lost})` : ''}</span>
}

// The worker's answer about a board added here that no pass has fetched yet (#415). It never
// takes the board off the list: that is the user's, with Remove.
function CheckResult({ check, onRemove }: { check: BoardCheck; onRemove: () => void }) {
    if (check.state === 'refused') return (
        <div className="space-y-1 whitespace-normal break-words">
            <p className="text-amber-600">Board check: {check.reason}.</p>
            <p className="text-xs text-muted-foreground">It stays on the list, and the next pass tries it.</p>
            <Button variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={onRemove}>Remove board</Button>
        </div>
    )
    const [text, hint] = {
        checking: ['Checking the board...', 'The worker reads the list of postings once'],
        lists_postings: ['Lists postings', 'The worker read the board. It is fetched on the next worker pass'],
        not_checked: ['Not checked: no answer from the worker yet',
            'Its daemon may not be running, or is busy. Reload the page to see a later answer. The board is fetched on the next worker pass'],
    }[check.state]
    return <span className="whitespace-normal text-muted-foreground" title={hint}>{text}</span>
}

const POLL_MS = 2000
// Longer than the server calls any check open (CHECKING_MS, twice).
const POLL_FOR_MS = 300_000

// While a shown check is open, ask for its answer and re-read the page when there is one.
// Returns the checks to show: one the server stopped answering about reads as not checked.
function useBoardChecks(checks: Record<number, BoardCheck>): Record<number, BoardCheck> {
    const router = useRouter()
    const open = Object.keys(checks).filter((id) => checks[+id].state === 'checking').join()
    const [gaveUp, setGaveUp] = useState('')
    useEffect(() => {
        if (!open || gaveUp === open) return
        let left = false
        const poll = async () => {
            const until = Date.now() + POLL_FOR_MS
            while (Date.now() < until) {
                await new Promise((r) => setTimeout(r, POLL_MS))
                if (left) return
                const now = await answer(getBoardChecks()).catch(() => null)  // asked again at the next turn
                if (left) return
                if (now && open.split(',').some((id) => now[+id]?.state !== 'checking')) router.refresh()
            }
            setGaveUp(open)
        }
        poll()
        return () => { left = true }
    }, [open, gaveUp, router])
    if (!open || gaveUp !== open) return checks
    return { ...checks, ...Object.fromEntries(open.split(',').map((id) => [id, { state: 'not_checked' as const }])) }
}

// Add a board by pasting its careers or job URL (#208). Resolution is pure (lib/board-url.ts,
// the same resolver addToWatchlist runs), so it updates as the user types.
function AddBoard({ onAdded }: { onAdded: () => void }) {
    const [url, setUrl] = useState('')
    const [name, setName] = useState('')
    const [nameEdited, setNameEdited] = useState(false)
    const [saving, setSaving] = useState(false)
    const resolved = url.trim() ? resolveBoardUrl(url) : null

    const change = (v: string) => {
        setUrl(v)
        const r = resolveBoardUrl(v)
        // A different board (or none) discards the name typed for the previous one.
        const changed = `${r?.source}/${r?.slug}` !== `${resolved?.source}/${resolved?.slug}`
        if (!nameEdited || changed) {
            setName(r ? nameFromSlug(r.slug) : '')
            setNameEdited(false)
        }
    }
    const add = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!resolved || !name.trim() || saving) return
        setSaving(true)
        try {
            const result = await addToWatchlist({ url, name, check: true })
            if (!result.success) return toast.error(result.error)
            if (result.data?.warning) toast.warning(`Added ${name}. ${result.data.warning}`)
            else toast.success(`Added ${name}: fetched on the next worker pass`)
            setUrl('')
            setName('')
            setNameEdited(false)
            onAdded()
        } catch (err: any) {
            toast.error(err?.message ?? 'Could not add the board')
        } finally {
            setSaving(false)
        }
    }

    return (
        <form className="space-y-2" onSubmit={add}>
            <div className="flex flex-wrap gap-2">
                <Input aria-label="Careers or job URL" placeholder="Paste a careers or job URL, e.g. https://boards.greenhouse.io/acme"
                    value={url} onChange={(e) => change(e.target.value)} className="flex-[2] min-w-[18rem]" />
                <Input aria-label="Company name" placeholder="Company name" value={name}
                    onChange={(e) => { setName(e.target.value); setNameEdited(true) }} disabled={!resolved} className="flex-1 min-w-[10rem]" />
                <Button type="submit" disabled={!resolved || !name.trim() || saving}>Add board</Button>
            </div>
            {url.trim() && (
                <p className="text-xs text-muted-foreground">
                    {resolved
                        ? `${resolved.source} board "${resolved.slug}"`
                        : 'This site needs a custom recipe - set it up from your AI client with the onboard-board skill.'}
                </p>
            )}
        </form>
    )
}

// What the worker fetches (#208): search, source and last-fetch health filters, sortable
// Company and Postings (30d), 25 per page, add by URL, remove with a confirm.
export function SourcesTab({ sources, checks: read = {} }: { sources: WatchlistRow[]; checks?: Record<number, BoardCheck> }) {
    const router = useRouter()
    const checks = useBoardChecks(read)
    const [search, setSearch] = useState('')
    const [source, setSource] = useState('')
    const [health, setHealth] = useState('')
    const [sort, setSort] = useState<Sort>({ key: 'name', dir: 'asc' })
    const [page, setPage] = useState(0)

    const sourceOptions = useMemo(() => [...new Set(sources.map((s) => s.source))].sort(), [sources])
    const rows = useMemo(() => {
        const q = search.trim().toLowerCase()
        const out = sources.filter((s) => (!q || s.name.toLowerCase().includes(q))
            && (!source || s.source === source)
            && (!health || (health === 'attention' ? ATTENTION.includes(s.health) || checks[s.id]?.state === 'refused' : s.health === health)))
        const sign = sort.dir === 'asc' ? 1 : -1
        return out.sort((a, b) => sign * (sort.key === 'name'
            ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
            : a.postings_30d - b.postings_30d) || a.id - b.id)
    }, [sources, checks, search, source, health, sort])
    const last = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1)
    const shown = rows.slice(Math.min(page, last) * PAGE_SIZE, (Math.min(page, last) + 1) * PAGE_SIZE)
    const filter = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(0) }

    const remove = async (s: WatchlistRow) => {
        if (!window.confirm(`Stop fetching ${s.name} (${s.source})? Postings already fetched stay.`)) return
        let result: Awaited<ReturnType<typeof removeFromWatchlist>>
        try { result = await removeFromWatchlist(s.id) } catch (err: any) { return toast.error(err?.message ?? 'Could not remove the board') }
        if (!result.success) return toast.error(result.error)
        toast.success(`Removed ${s.name}`)
        router.refresh()
    }

    const head = (key: Sort['key'], label: string, className: string) => (
        <TableHead className={className} aria-sort={sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
            <button type="button" className="font-medium hover:underline"
                onClick={() => setSort({ key, dir: sort.key === key && sort.dir === 'asc' ? 'desc' : 'asc' })}>
                {label}{sort.key === key ? (sort.dir === 'asc' ? ' (asc)' : ' (desc)') : ''}
            </button>
        </TableHead>
    )

    return (
        <Card>
            <CardHeader className="pb-3">
                <CardTitle className="text-lg">Watched boards</CardTitle>
                <p className="text-sm text-muted-foreground">
                    Company boards the worker fetches each pass, with postings fetched in the last 30 days.
                </p>
            </CardHeader>
            <CardContent className="space-y-4">
                <AddBoard onAdded={() => router.refresh()} />
                <div className="flex flex-wrap items-center gap-3">
                    <Input aria-label="Search boards" placeholder="Search companies..." value={search}
                        onChange={(e) => filter(setSearch)(e.target.value)} className="flex-1 min-w-[14rem]" />
                    <select aria-label="Source" value={source} onChange={(e) => filter(setSource)(e.target.value)}
                        className="h-9 rounded-md border bg-transparent px-3 text-sm">
                        <option value="">All sources</option>
                        {sourceOptions.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                    <select aria-label="Health" value={health} onChange={(e) => filter(setHealth)(e.target.value)}
                        className="h-9 rounded-md border bg-transparent px-3 text-sm">
                        <option value="">Any last fetch</option>
                        <option value="attention">Needs attention</option>
                        {BOARD_HEALTH.map((h) => <option key={h} value={h}>{HEALTH_LABEL[h]}</option>)}
                    </select>
                </div>
                <div className="rounded-md border overflow-hidden">
                    <Table className="table-fixed w-full">
                        <TableHeader>
                            <TableRow>
                                {head('name', 'Company', 'w-[30%]')}
                                <TableHead className="w-[13%]">Source</TableHead>
                                <TableHead className="w-[37%]">Last fetch</TableHead>
                                {head('postings_30d', 'Postings (30d)', 'w-[14%] text-right')}
                                <TableHead className="w-[6%]"><span className="sr-only">Remove</span></TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {shown.length === 0 ? (
                                <TableRow>
                                    <TableCell colSpan={5} className="h-24 text-center text-muted-foreground">
                                        {sources.length === 0 ? 'No boards watched yet.' : 'No boards match these filters.'}
                                    </TableCell>
                                </TableRow>
                            ) : shown.map((s) => (
                                <TableRow key={s.id}>
                                    <TableCell className="truncate text-sm font-medium" title={`${s.source}/${s.slug}`}>{s.name}</TableCell>
                                    <TableCell>
                                        <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] font-medium text-secondary-foreground">{s.source}</span>
                                    </TableCell>
                                    <TableCell className="truncate text-sm">
                                        {checks[s.id] ? <CheckResult check={checks[s.id]} onRemove={() => remove(s)} /> : <LastFetch s={s} />}
                                    </TableCell>
                                    <TableCell className="text-right text-sm">{s.postings_30d}</TableCell>
                                    <TableCell className="text-right">
                                        <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Remove ${s.name}`}
                                            title="Remove" onClick={() => remove(s)}>
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </Button>
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </div>
                <Pagination page={Math.min(page, last)} size={PAGE_SIZE} total={rows.length} onPageChange={setPage} />
            </CardContent>
        </Card>
    )
}
