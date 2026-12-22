'use client'

import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { ExternalLink, CheckCircle2, EyeOff, LifeBuoy } from 'lucide-react'
import { safeHref } from '@/lib/utils'
import { errorCategoryLabel } from '@/lib/source-lifecycle'
import type { InventoryPosting, PostingState } from '@/lib/job-actions'
import { offeredDecision, reasonLine } from './DiscoveredJobsTable'

interface JobDetailModalProps {
    onClose: () => void
    job: InventoryPosting
    onMarkApplied: (id: number) => void
    onNotInterested: (id: number) => void
    onRescue: (id: number) => void
    onCloseAutoFocus?: (event: Event) => void
}

// The web label of each state: the stored word, in words (GLOSSARY "State").
const STATE_LABEL: Record<PostingState, string> = {
    in_progress: 'in progress', kept: 'kept', cut: 'cut', closed: 'closed',
}

function sourceDate(value: string | null): string | null {
    return value ? value.slice(0, 10) : null
}

// A posting cut from what its board's list says is stored with no description; once rescued,
// a pass that finds it listed can ask for the text (#441). Whether one will is not known here:
// the board may have left the watchlist, or its recipe may read no job page.
function noDescription(job: InventoryPosting): string {
    const none = 'No description is stored for this posting.'
    if (job.source_lifecycle.last_check_error_category === 'incomplete_content') return `${none} Its source was asked and gave none.`
    const can = 'can ask for the text, if a board on your watchlist still lists the posting and has a page for it.'
    if (job.state === 'cut') return `${none} If you rescue it, a later pass ${can}`
    return job.override?.decision === 'kept' ? `${none} A later pass ${can}` : none
}

export function JobDetailModal({ onClose, job, onMarkApplied, onNotInterested, onRescue, onCloseAutoFocus }: JobDetailModalProps) {
    const offered = offeredDecision(job.state)
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
            {/* The header and the actions keep their height; what is between them scrolls. */}
            <DialogContent className="flex max-h-[95dvh] max-w-[640px] flex-col p-4 sm:p-6" onCloseAutoFocus={onCloseAutoFocus}>
                <DialogHeader className="shrink-0 pr-6">
                    <DialogTitle className="leading-snug break-words">
                        {job.company_name} — {job.job_title}
                    </DialogTitle>
                    <DialogDescription className={job.location ? undefined : 'sr-only'}>
                        {job.location || 'No location stated'}
                    </DialogDescription>
                </DialogHeader>

                {/* The one scrolling area, and the first stop of the keyboard: the arrow keys read on. */}
                <div role="region" aria-label="Posting details" tabIndex={0}
                    className="min-h-0 flex-1 space-y-4 overflow-y-auto rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    {job.state && (
                        <div className="rounded-md border p-3 space-y-1.5">
                            <div className="text-xs font-semibold text-muted-foreground">State</div>
                            <div className="flex flex-wrap items-center gap-2">
                                <Badge variant={job.state === 'kept' ? 'default' : job.state === 'cut' ? 'destructive' : 'outline'}>
                                    {STATE_LABEL[job.state]}
                                </Badge>
                                {job.profile_version != null && (
                                    <span className="text-xs text-muted-foreground">judged under profile v{job.profile_version}</span>
                                )}
                            </div>
                            {reasonLine(job.state, job.reason) && (
                                <p className="break-words text-sm text-muted-foreground">{reasonLine(job.state, job.reason)}</p>
                            )}
                        </div>
                    )}

                    <div className="rounded-md border p-3 space-y-1.5">
                        <div className="text-xs font-semibold text-muted-foreground">Source evidence</div>
                        {job.source_lifecycle.added_by_client_at && (
                            <p className="text-sm">
                                Added by an AI client {sourceDate(job.source_lifecycle.added_by_client_at)}
                                {!job.source_lifecycle.source_read && '. No source lists it, so it is never closed: check its link.'}
                            </p>
                        )}
                        {job.source_lifecycle.state !== 'unknown' && (
                            <div className="flex flex-wrap items-center gap-2 text-sm">
                                <Badge variant="outline">{job.source_lifecycle.state === 'available'
                                    ? 'Available at source' : 'Confirmed closed'}</Badge>
                            </div>
                        )}
                        <p className="text-xs text-muted-foreground">
                            {job.source_lifecycle.last_check_outcome === 'inconclusive'
                                // Behind a bot wall the stored attempt can be an older one: most of a
                                // walled board's postings are passed over, not asked.
                                ? (job.source_lifecycle.last_check_error_category === 'bot_wall'
                                    ? 'Not re-checked: blocked by a bot wall'
                                    : `Latest detail attempt inconclusive${job.source_lifecycle.last_check_error_category
                                        ? ` (${errorCategoryLabel(job.source_lifecycle.last_check_error_category)})` : ''}` +
                                        (job.source_lifecycle.last_check_attempted_at
                                            ? ` · Attempted ${sourceDate(job.source_lifecycle.last_check_attempted_at)}` : '')) +
                                    (job.source_lifecycle.last_checked_at
                                        ? ` · Last conclusive check ${sourceDate(job.source_lifecycle.last_checked_at)}`
                                        : ' · no prior conclusive check')
                                : job.source_lifecycle.last_checked_at
                                    ? `Last conclusive check ${sourceDate(job.source_lifecycle.last_checked_at)}`
                                    : 'No conclusive check'}
                            {job.source_lifecycle.last_seen_at &&
                                ` · Last seen ${sourceDate(job.source_lifecycle.last_seen_at)}`}
                        </p>
                    </div>

                    <div className="space-y-2">
                        <h3 className="font-medium text-sm">Job Description</h3>
                        <p className="text-sm text-muted-foreground whitespace-pre-wrap break-words">
                            {job.description?.trim() ? job.description : noDescription(job)}
                        </p>
                    </div>
                </div>

                <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t pt-4">
                    {safeHref(job.job_url) !== '#' && (
                        <Button variant="outline" size="sm" className="mr-auto" asChild>
                            <a href={job.job_url} target="_blank" rel="noopener noreferrer">
                                <ExternalLink className="mr-2 h-4 w-4" /> Open Posting
                            </a>
                        </Button>
                    )}
                    {offered === 'cut' && (
                        <Button variant="outline" size="sm" onClick={() => onNotInterested(job.id)}>
                            <EyeOff className="mr-2 h-4 w-4" /> Not interested
                        </Button>
                    )}
                    {offered === 'rescue' && (
                        <Button variant="outline" size="sm" onClick={() => onRescue(job.id)}>
                            <LifeBuoy className="mr-2 h-4 w-4" /> Rescue
                        </Button>
                    )}
                    <Button size="sm" onClick={() => onMarkApplied(job.id)}>
                        <CheckCircle2 className="mr-2 h-4 w-4" /> Mark Applied
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    )
}
