'use client'

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Pagination } from './Pagination'
import { safeHref } from '@/lib/utils'
import { useNow } from '@/lib/use-now'
import type { InventoryPosting, JobPostingsFilter, PostingState } from '@/lib/job-actions'
import type { PostingReason } from '@/lib/posting-reason'
import { ExternalLink, FileText, CheckCircle2, EyeOff, LifeBuoy } from 'lucide-react'

export type JobTableFilters = Omit<JobPostingsFilter, 'page' | 'size'>

interface DiscoveredJobsTableProps {
    data: InventoryPosting[]
    total: number
    page: number
    size: number
    filters: JobTableFilters
    loading: boolean
    loadError: boolean
    onPageChange: (page: number) => void
    onFilterChange: (filters: JobTableFilters) => void
    onMarkApplied: (id: number) => void
    onViewJD: (id: number) => void
    onNotInterested: (id: number) => void
    onRescue: (id: number) => void
}

// The four states, the remaining set (kept) first and the default (GLOSSARY "State").
export const STATE_OPTIONS: { value: PostingState; label: string }[] = [
    { value: 'kept', label: 'Kept' }, { value: 'in_progress', label: 'In progress' },
    { value: 'cut', label: 'Cut' }, { value: 'closed', label: 'Closed' },
]

const BY: Record<PostingReason['by'], string> = { requirements: 'your requirements', triage: 'triage', human: 'you' }

// A kept or cut posting's stored reason in one line: who decided, and on what. A kept
// posting nothing cut has none to show.
export function reasonLine(state: PostingState | null, reason: PostingReason | null): string | null {
    if (!reason || (state !== 'cut' && state !== 'kept')) return null
    const detail = [...reason.codes, reason.text].filter(Boolean).join(', ')
    if (state === 'kept' && reason.by === 'triage' && !detail) return null
    return `${state === 'cut' ? 'Cut' : 'Kept'} by ${BY[reason.by]}${detail ? `: ${detail}` : ''}`
}

// The one override a posting's state offers, in the row and in the detail dialog: a cut can
// be rescued, anything open can be cut, and nothing moves a closed posting.
export function offeredDecision(state: PostingState | null): 'rescue' | 'cut' | null {
    return state === 'cut' ? 'rescue' : state === 'closed' ? null : 'cut'
}

const WITHIN: { value: string; label: string }[] = [
    { value: '', label: 'Any time' }, { value: '1', label: 'Posted today or yesterday' },
    { value: '7', label: 'Past 7 days' }, { value: '30', label: 'Past 30 days' },
]

// Calendar days from a YYYY-MM-DD date to the viewer's local today (null if unparseable).
function daysAgo(date: string | null | undefined, now: number): number | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date ?? '')
    if (!m) return null
    const today = new Date(now)
    return Math.round((Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
        - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 86_400_000)
}

// "3d ago" from a YYYY-MM-DD posted date, counted in the viewer's calendar days.
export function postedAgo(posted: string | null | undefined, now = Date.now()): string {
    const days = daysAgo(posted, now)
    return days == null ? '' : days <= 0 ? 'today' : `${days}d ago`
}

// How old a posting is, and since what: its posted date, or, when the source gives none, the
// day it was first seen (#472). That is the day the list is ordered and filtered on.
export function ageLine(job: Pick<InventoryPosting, 'posted_at' | 'created_at'>, now = Date.now()): string {
    return job.posted_at ? postedAgo(job.posted_at, now) : `first seen ${postedAgo(job.created_at, now)}`
}

const DAY_MS = 86_400_000
const UNSEEN_DAYS = 7

// How many days ago a kept posting was last seen, when it was neither seen at its source nor
// conclusively checked in the last 7: it may be closed. Null when there is nothing to say. A
// conclusive check of a posting that is not closed found it, so the later of the two counts; with
// no sighting recorded, the last one known is when it was stored.
export function unseenDays(job: InventoryPosting, now: number): number | null {
    if (job.state !== 'kept') return null
    const { last_seen_at, last_checked_at } = job.source_lifecycle
    const times = [last_seen_at ?? job.created_at, last_checked_at].map((at) => Date.parse(at ?? '')).filter((t) => !Number.isNaN(t))
    const days = (now - Math.max(...times)) / DAY_MS
    return times.length && days > UNSEEN_DAYS ? Math.floor(days) : null
}

// The viewer's local date N days ago: the same days postedAgo counts, so the filter
// and the row age agree.
export function localDateDaysAgo(n: number, now = Date.now()): string {
    const d = new Date(now)
    d.setDate(d.getDate() - n)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// The Jobs list as a job board (#207): title, company, location, posted age, actions.
export function DiscoveredJobsTable({
    data, total, page, size, filters, loading, loadError,
    onPageChange, onFilterChange, onMarkApplied, onViewJD, onNotInterested, onRescue,
}: DiscoveredJobsTableProps) {
    const updateFilters = (patch: Partial<JobTableFilters>) => onFilterChange({ ...filters, ...patch })
    const filtered = Boolean(filters.search || filters.postedSince)
    const now = useNow()
    const within = filters.postedSince && now != null ? String(daysAgo(filters.postedSince, now)) : ''

    return (
        <div className="space-y-4">
            <div className="flex flex-row flex-wrap gap-3 items-center">
                <Segmented label="State" options={STATE_OPTIONS} value={filters.state ?? 'kept'}
                    onChange={(state) => updateFilters({ state })} />
                <div className="flex-1 min-w-[16rem]">
                    <Input placeholder="Search companies, roles, or locations..." maxLength={200}
                        value={filters.search ?? ''} onChange={(e) => updateFilters({ search: e.target.value })} />
                </div>
                <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={filters.searchScope === 'all_text'}
                        onChange={(e) => updateFilters({ searchScope: e.target.checked ? 'all_text' : 'metadata' })} />
                    Search in JD
                </label>
                <select aria-label="Posted within" value={within}
                    onChange={(e) => updateFilters({ postedSince: e.target.value ? localDateDaysAgo(Number(e.target.value)) : undefined })}
                    className="h-9 rounded-md border bg-transparent px-3 text-sm">
                    {WITHIN.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
                </select>
            </div>

            <div className="rounded-md border overflow-hidden">
                <Table className="table-fixed w-full">
                    <TableHeader>
                        <TableRow>
                            <TableHead className="w-[38%]">Role</TableHead>
                            <TableHead className="w-[20%]">Company</TableHead>
                            <TableHead className="w-[18%]">Location</TableHead>
                            <TableHead className="w-[9%]">Posted</TableHead>
                            <TableHead className="w-[15%] text-right">Actions</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {loading ? (
                            <TableRow><TableCell colSpan={5} className="h-24 text-center text-muted-foreground">Loading jobs...</TableCell></TableRow>
                        ) : loadError ? (
                            <TableRow><TableCell colSpan={5} className="h-24 text-center text-muted-foreground">Could not load jobs.</TableCell></TableRow>
                        ) : data.length === 0 ? (
                            <TableRow><TableCell colSpan={5} className="h-24 text-center text-muted-foreground">
                                {filtered ? 'No postings match these filters.'
                                    : (filters.state ?? 'kept') === 'kept' ? 'No postings for you yet.'
                                    : `No ${STATE_OPTIONS.find((s) => s.value === filters.state)?.label.toLowerCase()} postings.`}
                            </TableCell></TableRow>
                        ) : data.map((job) => (
                            <TableRow key={job.id}>
                                <TableCell className="whitespace-normal break-words">
                                    {safeHref(job.job_url) === '#' ? <span className="font-medium">{job.job_title}</span> : (
                                        <a href={job.job_url} target="_blank" rel="noopener noreferrer" className="font-medium hover:underline">
                                            {job.job_title}
                                        </a>
                                    )}
                                    {job.applied_match && (
                                        <div className="text-xs text-amber-700">You may have applied already (application #{job.applied_match.id})</div>
                                    )}
                                    {reasonLine(job.state, job.reason) && (
                                        <div className="flex items-start gap-1.5 text-xs text-muted-foreground">
                                            {/* Red is the cut: a short mark, the reason stays grey. */}
                                            {job.state === 'cut' && <span aria-hidden="true" className="mt-[0.55em] h-0.5 w-2.5 shrink-0 bg-destructive" />}
                                            {reasonLine(job.state, job.reason)}
                                        </div>
                                    )}
                                    {now != null && unseenDays(job, now) != null && (
                                        <div className="text-xs text-muted-foreground"
                                            title="Neither seen at its source nor confirmed by a check in the last 7 days. It may be closed: open the posting to find out.">
                                            Last seen {unseenDays(job, now)}d ago
                                        </div>
                                    )}
                                    {job.source_lifecycle.added_by_client_at && (
                                        <div className="text-xs text-muted-foreground">Added by an AI client</div>
                                    )}
                                    {job.profile_version != null && (
                                        <div className="text-xs text-muted-foreground">Judged under profile v{job.profile_version}</div>
                                    )}
                                </TableCell>
                                <TableCell className="whitespace-normal break-words">{job.company_name}</TableCell>
                                <TableCell className="whitespace-normal break-words text-muted-foreground">{job.location}</TableCell>
                                <TableCell className="whitespace-normal text-muted-foreground"
                                    title={job.posted_at ?? `No posted date; first seen ${job.created_at.slice(0, 10)}`}>{now != null && ageLine(job, now)}</TableCell>
                                <TableCell className="text-right">
                                    <div className="flex justify-end gap-0.5">
                                        {safeHref(job.job_url) !== '#' && (
                                            <Button asChild variant="ghost" size="icon" className="h-7 w-7" title="Apply">
                                                <a href={job.job_url} target="_blank" rel="noopener noreferrer" aria-label={`Apply: ${job.job_title}`}>
                                                    <ExternalLink className="h-3.5 w-3.5" />
                                                </a>
                                            </Button>
                                        )}
                                        <Button variant="ghost" size="icon" className="h-7 w-7"
                                            title="Mark applied" aria-label={`Mark applied: ${job.job_title}`} onClick={() => onMarkApplied(job.id)}>
                                            <CheckCircle2 className="h-3.5 w-3.5" />
                                        </Button>
                                        {offeredDecision(job.state) === 'rescue' ? (
                                            <Button variant="ghost" size="icon" className="h-7 w-7" title="Rescue"
                                                aria-label={`Rescue: ${job.job_title}`} onClick={() => onRescue(job.id)}>
                                                <LifeBuoy className="h-3.5 w-3.5" />
                                            </Button>
                                        ) : offeredDecision(job.state) === 'cut' && (
                                            <Button variant="ghost" size="icon" className="h-7 w-7" title="Not interested"
                                                aria-label={`Not interested: ${job.job_title}`} onClick={() => onNotInterested(job.id)}>
                                                <EyeOff className="h-3.5 w-3.5" />
                                            </Button>
                                        )}
                                        <Button variant="ghost" size="icon" className="h-7 w-7" title="View JD"
                                            aria-label={`View JD: ${job.job_title}`} onClick={() => onViewJD(job.id)}>
                                            <FileText className="h-3.5 w-3.5" />
                                        </Button>
                                    </div>
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </div>

            <Pagination page={page} size={size} total={total} onPageChange={onPageChange} />
        </div>
    )
}
