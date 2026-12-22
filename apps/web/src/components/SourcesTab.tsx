'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Pagination } from './Pagination'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { addToWatchlist, editBoard, putBackBoard, removeFromWatchlist } from '@/lib/watchlist-actions'
import { tellWriteFailed } from '@/lib/answer'
import { guessRefused, nameFromSlug, NEEDS_RECIPE, readAddress, RECIPE_SETUP } from '@/lib/board-url'
import { useBoardCheck } from '@/lib/use-board-check'
import { MAX_BOARDS_PER_ADD, NO_WORKER, readBoardList } from '@/lib/board-list'
import { toast } from 'sonner'
import { Pencil, Trash2 } from 'lucide-react'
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
    posted_dates: boolean
    last_fetched_at: string | null
    last_fetch_status: string | null
    last_fetched: number | null
    last_stored: number | null
    last_new: number | null
    last_bodyless: number | null
    last_detail_failed: number | null
    last_desc_median: number | null
    last_dropped_title: number | null
    last_dropped_age: number | null
    last_cut: number | null
    last_inactive: number | null
    last_ok_at: string | null
    ever_listed: number | null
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

// What became of the listed postings not counted as stored, as the pass counted them (#556). Null
// for a pass that did not record it, or that lost none this way.
function theRest(s: WatchlistRow) {
    return [s.last_dropped_title ? `${s.last_dropped_title} dropped by title` : '',
        s.last_dropped_age ? `${s.last_dropped_age} dropped by age` : '',
        s.last_cut ? `${s.last_cut} cut by a requirement` : '',
        s.last_inactive ? `${s.last_inactive} already closed` : ''].filter(Boolean).join(', ') || null
}

// The day a failing board was last fetched well. A row older than that date's column (#556) can
// fail with none stored.
function lastWell(s: WatchlistRow) {
    if (s.last_ok_at) return `last fetched well ${s.last_ok_at.slice(0, 10)}`
    return s.ever_listed === 0 ? 'never fetched well since it was added' : 'last fetched well: not known yet'
}

function LastFetch({ s }: { s: WatchlistRow }) {
    const recipe = (RECIPE_SOURCES as readonly string[]).includes(s.source)
    const why = theRest(s)
    const at = s.last_fetched_at ? `Last pass ${s.last_fetched_at}`
        : `Fetched on the next worker pass${s.source === 'browser' ? ' if browser sources are on' : ''}`
    const reached = reachedHydration(s)
    const lost = [s.last_detail_failed ? `${s.last_detail_failed} detail failed` : '',
        s.last_bodyless ? `${s.last_bodyless} without a description` : ''].filter(Boolean).join(', ')
    const [text, tone, hint] = {
        never_fetched: ['Never fetched', 'text-muted-foreground', at],
        disabled: ['Not fetched: browser sources are off', 'text-muted-foreground',
            'The worker skips browser-recipe boards unless browser sources are on (Settings, Sources)'],
        fetch_failed: [`Fetch failed: ${errorCategoryLabel(s.last_fetch_status)} (${lastWell(s)})`, 'text-red-600',
            `${at}. ${s.last_ok_at ? `Last fetched well ${s.last_ok_at}. ` : ''}${FAILED_HINT[s.last_fetch_status ?? ''] ?? (recipe
                ? 'A 404 is usually a page that moved: its address is in the recipe'
                : 'A 404 is usually a wrong slug, or the company moved platforms: Edit changes the address')}`],
        stopped_listing: ['Listed nothing, and has stored postings', 'text-red-600',
            `${at}. Postings of a board with the same slug are stored, so it listed some before. The site may have changed so that the recipe matches nothing, the page may not have loaded, ` +
            `or no job is open now. If its careers page shows jobs, remove the board and set it up again with the same slug, with ${RECIPE_SETUP}`],
        empty: [s.ever_listed === 0 ? 'Listed nothing since it was added: check its address' : 'Board listed nothing', 'text-amber-600',
            `${at}. ${recipe ? 'No posting of this board is stored either: its recipe may match nothing, or no job is open now'
                : s.ever_listed ? 'It listed postings on an earlier pass: no job may be open now, or the company moved platforms'
                    : 'Usually a wrong slug, or the company moved platforms: Edit changes the address'}`],
        details_failed: [`Detail pages failing: ${s.last_detail_failed} of ${reached}`, 'text-red-600',
            `${at}. The board listed ${s.last_fetched}, but their detail requests returned nothing: throttled or down, not a wrong slug`],
        bodyless: [`Descriptions missing: ${s.last_bodyless} of ${reached}`, 'text-amber-600',
            `${at}. Postings came back with no description: a detail page failing or a moved description selector, not your filters`],
        stored_zero: [`${s.last_fetched} listed, 0 stored${why ? `: ${why}` : ''}`, 'text-muted-foreground',
            `${at}. Each posting was dropped by your title or age filters, cut by a requirement as it was fetched (those are stored, but not counted here), or already closed. ` +
            'One stored on an earlier pass is counted here by what this pass made of it, and stays stored'],
        teaser: [`Teaser descriptions (median ${s.last_desc_median} chars)`, 'text-amber-600',
            `${at}. The board serves summaries, not full descriptions; it may need a detail step`],
        ok: [`${s.last_fetched} listed, ${s.last_stored} stored, ${s.last_new} new`, 'text-muted-foreground', why ? `${at}. The rest: ${why}` : at],
    }[s.health]
    return <span className={tone} title={hint}>{text}{(s.health === 'ok' || s.health === 'teaser') && lost ? ` (${lost})` : ''}</span>
}

const addressText = (board: ReturnType<typeof readAddress>) => (!board ? NEEDS_RECIPE
    : !board.guessed ? `${board.source} board "${board.slug}"`
        : `This may be a Phenom board (${board.slug}): it is stored only if the worker's check finds one. ` +
            `If it is on something else, it needs a custom recipe - set it up with ${RECIPE_SETUP}.`)

// Why a board was not stored, and the user's way to store it all the same; a guessed one has none (#558).
function Refused({ reason, guessed, verb, busy, onAnyway }: { reason: string; guessed: boolean; verb: string; busy: boolean; onAnyway: () => void }) {
    return (
        <div role="alert" className="space-y-1 text-sm">
            <p className="break-words text-amber-600">Not {verb === 'Add' ? 'added' : 'changed'}: {guessed ? guessRefused(reason) : `${reason}.`}</p>
            {!guessed && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onAnyway}>{verb} anyway</Button>}
        </div>
    )
}
const CHECKING = 'Checking the board: the worker reads its list once, which can take up to a minute. Leave this page and nothing is stored.'

// Add a board by pasting its careers or job URL (#208). Resolution is pure (lib/board-url.ts,
// the same resolver addToWatchlist runs), so it updates as the user types. The worker checks the
// board first; one that did not pass is added only with "Add anyway" (#558).
function AddBoard({ onAdded }: { onAdded: () => void }) {
    const [url, setUrl] = useState('')
    const [name, setName] = useState('')
    const [nameEdited, setNameEdited] = useState(false)
    const [saving, setSaving] = useState(false)
    const [refused, setRefused] = useState('')
    const { checking, check } = useBoardCheck()
    const board = url.trim() ? readAddress(url) : null
    const busy = checking || saving

    const change = (v: string) => {
        setUrl(v)
        const r = readAddress(v)
        // A different board (or none) discards the name typed for the previous one, and its refusal.
        const changed = `${r?.source}/${r?.slug}` !== `${board?.source}/${board?.slug}`
        if (changed) setRefused('')
        if (!nameEdited || changed) {
            setName(r ? nameFromSlug(r.slug, r.source) : '')
            setNameEdited(false)
        }
    }
    const store = async () => {
        setSaving(true)
        try {
            const result = await addToWatchlist({ url, name })
            if (!result.success) return toast.error(result.error)
            if (result.data?.warning) toast.warning(`Added ${name}. ${result.data.warning}`)
            else toast.success(`Added ${name}: fetched on the next worker pass`)
            setUrl('')
            setName('')
            setNameEdited(false)
            setRefused('')
            onAdded()
        } catch (err) {
            tellWriteFailed(err)
        } finally {
            setSaving(false)
        }
    }
    const add = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!board || !name.trim() || busy) return
        setRefused('')
        const result = await check({ url, name })
        if (!result) return
        if ('error' in result) toast.error(result.error)
        else if ('refused' in result) setRefused(result.refused)
        else await store()
    }

    return (
        <form className="space-y-2" onSubmit={add}>
            <div className="flex flex-wrap gap-2">
                <Input aria-label="Careers or job URL" placeholder="Paste a careers or job URL, e.g. https://boards.greenhouse.io/acme"
                    value={url} onChange={(e) => change(e.target.value)} disabled={busy} className="flex-[2] min-w-[18rem]" />
                <Input aria-label="Company name" placeholder="Company name" value={name}
                    onChange={(e) => { setName(e.target.value); setNameEdited(true) }} disabled={!board || busy} className="flex-1 min-w-[10rem]" />
                <Button type="submit" disabled={!board || !name.trim() || busy}>Add board</Button>
            </div>
            {url.trim() && <p className="text-xs text-muted-foreground">{addressText(board)}</p>}
            {checking && <p role="status" className="text-sm text-muted-foreground">{CHECKING}</p>}
            {refused && board && <Refused reason={refused} guessed={board.guessed} verb="Add" busy={busy || !name.trim()} onAnyway={store} />}
        </form>
    )
}

// What became of one pasted line; `waiting` until its turn. `warned`: added, with the warning an add can carry (#233).
type LineResult = { line: string; is: 'added' | 'warned' | 'watched' | 'refused' | 'unchecked' | 'repeated' | 'waiting' | 'checking'; text: string }
const RESULT_TONE: Record<LineResult['is'], string> = { added: 'text-green-700', warned: 'text-amber-600', watched: 'text-muted-foreground',
    refused: 'text-amber-600', unchecked: 'text-muted-foreground', repeated: 'text-muted-foreground', waiting: 'text-muted-foreground',
    checking: 'text-muted-foreground' }
const RESULT_WORD: Record<LineResult['is'], string> = { added: 'Added', warned: 'Added', watched: 'Already watched', refused: 'Not added',
    unchecked: 'Not checked', repeated: 'Same board as an earlier line', waiting: 'Waiting', checking: 'Checking' }

// Several careers URLs at once, one per line (#585): each board is checked and added as AddBoard
// does, named from its address, one line after another. The worker answers board checks one at a
// time and drops a request it has not reached within 40 s, so checks sent together would expire
// unanswered. A board that did not pass is not added here: AddBoard takes it anyway. A check no
// worker took, or Cancel, leaves the remaining lines not checked.
function AddBoards({ watched, onAdded }: { watched: ReadonlySet<string>; onAdded: () => void }) {
    const [text, setText] = useState('')
    const [results, setResults] = useState<LineResult[]>([])
    const [running, setRunning] = useState(false)
    const { check } = useBoardCheck()
    const here = useRef(false)
    const cancelled = useRef(false)
    const [cancelling, setCancelling] = useState(false)
    useEffect(() => {
        here.current = true
        return () => { here.current = false }
    }, [])
    const lines = useMemo(() => readBoardList(text, watched), [text, watched])
    const over = lines.length > MAX_BOARDS_PER_ADD

    const addOne = async (line: string, board: NonNullable<ReturnType<typeof readAddress>>): Promise<LineResult | null> => {
        const name = nameFromSlug(board.slug, board.source)
        const checked = await check({ url: line, name })
        if (!checked) return null
        if ('error' in checked) return { line, is: 'refused', text: checked.error }
        if ('refused' in checked) return { line, is: 'refused', text: board.guessed ? guessRefused(checked.refused) : checked.refused }
        try {
            const added = await addToWatchlist({ url: line, name })
            if (!added.success) return { line, is: 'refused', text: added.error }
            const warning = added.data?.warning
            return { line, is: warning ? 'warned' : 'added', text: `${name}: ${warning ?? 'fetched on the next worker pass'}` }
        } catch (err: any) {
            return { line, is: 'refused', text: err?.message ?? 'no answer from the server' }
        }
    }
    const addAll = async (e: React.FormEvent) => {
        e.preventDefault()
        if (running || over || !lines.length) return
        const out: LineResult[] = lines.map((l) => 'board' in l ? { line: l.line, is: 'waiting', text: '' }
            : 'watched' in l ? { line: l.line, is: 'watched', text: l.watched }
                : 'repeats' in l ? { line: l.line, is: 'repeated', text: l.repeats }
                    : { line: l.line, is: 'refused', text: l.refused })
        setResults([...out])
        setRunning(true)
        cancelled.current = false
        setCancelling(false)
        let added = 0
        let stop = ''
        try {
            for (const [i, l] of lines.entries()) {
                if (!('board' in l)) continue
                if (!here.current) return
                if (cancelled.current) stop = 'cancelled'
                if (stop) {
                    out[i] = { line: l.line, is: 'unchecked', text: stop }
                    continue
                }
                out[i] = { ...out[i], is: 'checking' }
                setResults([...out])
                const result = await addOne(l.line, l.board)
                if (!result) return
                out[i] = result
                if (result.is === 'added' || result.is === 'warned') added += 1
                if (result.is === 'refused' && result.text.startsWith(NO_WORKER)) stop = 'the worker is not answering'
                setResults([...out])
            }
            setResults([...out])
            // What was not checked stays, to add again.
            setText(out.filter((r) => r.is === 'unchecked').map((r) => r.line).join('\n'))
        } finally {
            if (here.current) setRunning(false)
            if (added && here.current) onAdded()
        }
    }
    const done = results.filter((r) => r.is !== 'waiting' && r.is !== 'checking').length

    return (
        <details className="text-sm">
            <summary className="cursor-pointer font-medium">Add several boards</summary>
            <form className="mt-2 space-y-2" onSubmit={addAll}>
                <p className="text-muted-foreground">
                    Up to {MAX_BOARDS_PER_ADD} careers or job URLs, one per line. Each board is checked as a single add is, one after
                    another, which can take up to 40 seconds each, and named from its address. A board that does not pass is not added
                    here: add it above to take it anyway. If the worker does not answer, the lines after are not checked. Cancel, or
                    leave this page, and the lines not reached are not added.
                </p>
                <Textarea aria-label="URLs to add, one per line" rows={6} value={text} disabled={running}
                    placeholder={'https://boards.greenhouse.io/acme\nhttps://jobs.lever.co/globex'} onChange={(e) => setText(e.target.value)} />
                <div className="flex items-center gap-3">
                    <Button type="submit" disabled={running || over || !lines.length}>Add boards</Button>
                    {running && <Button type="button" variant="outline" disabled={cancelling}
                        onClick={() => { cancelled.current = true; setCancelling(true) }}>Cancel</Button>}
                    <span className={over ? 'text-amber-600' : 'text-muted-foreground'}>
                        {over ? `${lines.length} lines: at most ${MAX_BOARDS_PER_ADD} per add` : lines.length ? `${lines.length} of ${MAX_BOARDS_PER_ADD} lines` : ''}
                    </span>
                </div>
                {running && <p role="status" className="text-muted-foreground">{done} of {results.length} lines done: the worker reads each board&apos;s list once.</p>}
                {results.length > 0 && (
                    <ul aria-label="Results" className="space-y-1">
                        {results.map((r, i) => (
                            <li key={i} className="break-words">
                                <span className="font-mono text-xs">{r.line}</span>
                                {' - '}<span className={RESULT_TONE[r.is]}>{RESULT_WORD[r.is]}{r.text ? `: ${r.text}` : ''}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </form>
        </details>
    )
}

// Change a board's name, or its address when the company moved (#558). A new address is checked
// as an add is.
function EditBoard({ board: was, onClose, onSaved }: { board: WatchlistRow; onClose: () => void; onSaved: () => void }) {
    const [name, setName] = useState(was.name)
    const [url, setUrl] = useState('')
    const [saving, setSaving] = useState(false)
    const [refused, setRefused] = useState('')
    const { checking, check } = useBoardCheck()
    const recipe = (RECIPE_SOURCES as readonly string[]).includes(was.source)
    const to = url.trim() ? readAddress(url) : null
    const moved = !!to && (to.source !== was.source || to.slug !== was.slug)
    const busy = checking || saving
    const renamed = name.trim() !== was.name
    // An address that cannot be read is not passed over in silence.
    const ready = !!name.trim() && !busy && (!url.trim() || !!to) && (moved || renamed)

    const store = async () => {
        setSaving(true)
        try {
            const result = await editBoard(was.id, { ...(renamed && { name }), ...(moved && { address: { url, from: { source: was.source, slug: was.slug } } }) })
            if (!result.success) return toast.error(result.error)
            toast.success(moved ? `Changed the address of ${name.trim()}: fetched on the next worker pass` : `Saved ${name.trim()}`)
            onSaved()
        } catch (err) {
            tellWriteFailed(err)
        } finally {
            setSaving(false)
        }
    }
    const save = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!ready) return
        setRefused('')
        if (!moved) return store()
        const result = await check({ url, name })
        if (!result) return
        if ('error' in result) toast.error(result.error)
        else if ('refused' in result) setRefused(result.refused)
        else await store()
    }

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Edit {was.name}</DialogTitle>
                    <DialogDescription>Change its name, or its address if the company moved.</DialogDescription>
                </DialogHeader>
                <form className="space-y-4" onSubmit={save}>
                    <label className="block space-y-1 text-sm">
                        <span>Name</span>
                        <Input value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
                    </label>
                    {recipe ? (
                        <p className="text-sm text-muted-foreground">
                            The address of this board is in its recipe. If the company moved, set it up again with {RECIPE_SETUP}.
                        </p>
                    ) : (
                        <div className="space-y-1 text-sm">
                            <label className="block space-y-1">
                                <span>New address, if the company moved</span>
                                <Input placeholder="Careers or job URL" value={url} disabled={busy}
                                    onChange={(e) => { setUrl(e.target.value); setRefused('') }} />
                            </label>
                            <p className="text-xs text-muted-foreground">Now: {was.source} board &quot;{was.slug}&quot;</p>
                            {url.trim() && <p className="text-xs text-muted-foreground">{addressText(to)}</p>}
                        </div>
                    )}
                    {moved && (
                        <p className="text-xs text-muted-foreground">
                            Postings already stored stay, with their state. On the same platform, one that the new address still lists stays
                            open and is not stored twice. On another platform, a job that is still open can be stored a second time.
                        </p>
                    )}
                    {checking && <p role="status" className="text-sm text-muted-foreground">{CHECKING}</p>}
                    {refused && to && <Refused reason={refused} guessed={to.guessed} verb="Change" busy={busy || !name.trim()} onAnyway={store} />}
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
                        <Button type="submit" disabled={!ready}>Save</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}

// What the worker fetches (#208): search, source and last-fetch health filters, sortable
// Company and Postings (30d), 25 per page, add by URL, edit, remove with a confirm and a way back.
export function SourcesTab({ sources }: { sources: WatchlistRow[] }) {
    const router = useRouter()
    const [search, setSearch] = useState('')
    const [source, setSource] = useState('')
    const [health, setHealth] = useState('')
    const [sort, setSort] = useState<Sort>({ key: 'name', dir: 'asc' })
    const [page, setPage] = useState(0)
    const [editing, setEditing] = useState<WatchlistRow | null>(null)

    const watched = useMemo(() => new Set(sources.map((s) => `${s.source}/${s.slug}`)), [sources])
    const sourceOptions = useMemo(() => [...new Set(sources.map((s) => s.source))].sort(), [sources])
    const rows = useMemo(() => {
        const q = search.trim().toLowerCase()
        const out = sources.filter((s) => (!q || s.name.toLowerCase().includes(q))
            && (!source || s.source === source)
            && (!health || (health === 'attention' ? ATTENTION.includes(s.health) : s.health === health)))
        const sign = sort.dir === 'asc' ? 1 : -1
        return out.sort((a, b) => sign * (sort.key === 'name'
            ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
            : a.postings_30d - b.postings_30d) || a.id - b.id)
    }, [sources, search, source, health, sort])
    const last = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1)
    const shown = rows.slice(Math.min(page, last) * PAGE_SIZE, (Math.min(page, last) + 1) * PAGE_SIZE)
    const filter = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(0) }

    const remove = async (s: WatchlistRow) => {
        if (!window.confirm(`Stop fetching ${s.name} (${s.source})? Postings already fetched stay.`)) return
        let result: Awaited<ReturnType<typeof removeFromWatchlist>>
        try { result = await removeFromWatchlist(s.id) } catch (err: any) { return toast.error(err?.message ?? 'Could not remove the board') }
        if (!result.success) return toast.error(result.error)
        const { change } = result
        toast.success(`Removed ${s.name}`, { duration: 10_000,
            ...(change !== undefined && { action: { label: 'Put back', onClick: () => putBack(change, s.name) } }) })
        router.refresh()
    }
    const putBack = async (change: number, name: string) => {
        try {
            const result = await putBackBoard(change)
            if (!result.success) return toast.error(result.error)
            if (result.data?.warning) toast.warning(`Put back ${name}. ${result.data.warning}`)
            else toast.success(`Put back ${name}`)
        } catch (err) {
            tellWriteFailed(err)
        }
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
                <AddBoards watched={watched} onAdded={() => router.refresh()} />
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
                                <TableHead className="w-[33%]">Last fetch</TableHead>
                                {head('postings_30d', 'Postings (30d)', 'w-[14%] text-right')}
                                <TableHead className="w-[10%]"><span className="sr-only">Edit or remove</span></TableHead>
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
                                        <LastFetch s={s} />
                                        {!s.posted_dates && <p className="truncate text-xs text-muted-foreground"
                                            title="The maximum posting age drops none of its postings, however old, and the list sorts them by the day each was first stored">
                                            No posted dates: the age limit does not apply</p>}
                                    </TableCell>
                                    <TableCell className="text-right text-sm">{s.postings_30d}</TableCell>
                                    <TableCell className="whitespace-nowrap text-right">
                                        <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Edit ${s.name}`}
                                            title="Edit" onClick={() => setEditing(s)}>
                                            <Pencil className="h-3.5 w-3.5" />
                                        </Button>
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
                {editing && <EditBoard key={editing.id} board={editing} onClose={() => setEditing(null)}
                    onSaved={() => { setEditing(null); router.refresh() }} />}
            </CardContent>
        </Card>
    )
}
