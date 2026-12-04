'use client'

import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { ExternalLink, CheckCircle2 } from 'lucide-react'
import { safeHref } from '@/lib/utils'
import type { JobPosting } from './DiscoveredJobsTable'
import type { RequirementsOutcome } from '@/lib/requirements-summary'
import { TRIAGE_STATUS_LABELS } from '@/lib/triage-summary'

interface JobDetailModalProps {
    isOpen: boolean
    onClose: () => void
    job: JobPosting
    onMarkApplied: (id: number) => void
}

function standaloneOutcomeLabel(outcome?: RequirementsOutcome): string {
    switch (outcome) {
        case 'not_run': return 'No standalone record'
        case 'provider_error': return 'Provider error'
        case 'disqualified': return 'Disqualified'
        case 'no_disqualifier_found': return 'No disqualifier found'
        default: return 'Unknown'
    }
}

function sourceFreshnessLabel(value?: string): string {
    if (value === 'current') return 'Current'
    if (value === 'stale') return 'Stale: assessment uses older source content'
    if (value === 'unknown') return 'Unknown: source revision was not recorded'
    if (value === 'provider_error') return 'Provider error'
    return 'Not assessed'
}

function sourceDate(value?: string | null): string | null {
    return value ? value.slice(0, 10) : null
}

export function JobDetailModal({ isOpen, onClose, job, onMarkApplied }: JobDetailModalProps) {
    return (
        <Dialog open={isOpen} onOpenChange={onClose}>
            <DialogContent className="max-w-[640px]">
                <DialogHeader>
                    <DialogTitle asChild>
                        <div className="flex justify-between items-start pr-6">
                            <div>
                                {job.company_name} — {job.job_title}
                                {job.location && (
                                    <span className="ml-2 px-1.5 py-0.5 rounded text-xs bg-secondary text-secondary-foreground">
                                        {job.location}
                                    </span>
                                )}
                            </div>
                        </div>
                    </DialogTitle>
                </DialogHeader>

                <div className="space-y-4 max-h-[70vh] overflow-y-auto">
                    {job.triage && job.status && (
                        <div className="rounded-md border p-3 space-y-1.5">
                            <div className="text-xs font-semibold text-muted-foreground">Status</div>
                            <div className="flex flex-wrap items-center gap-2">
                                <Badge variant={job.status === 'keep' ? 'default' : job.status === 'skip' || job.status === 'discarded' ? 'destructive' : 'outline'}>
                                    {job.status}
                                </Badge>
                                {job.profile_version != null && (
                                    <span className="text-xs text-muted-foreground">judged under profile v{job.profile_version}</span>
                                )}
                                {job.triage.reasons.length > 0 && (
                                    <span className="text-sm text-muted-foreground">{job.triage.reasons.join(', ')}</span>
                                )}
                            </div>
                            {job.triage.override && (
                                <p className="text-xs text-muted-foreground">
                                    Override {job.triage.override.decision}
                                    {` (stored verdict: ${job.verdict})`}
                                    {job.triage.override.reason ? ` - ${job.triage.override.reason}` : ''}
                                </p>
                            )}
                        </div>
                    )}

                    {job.source_lifecycle && (
                        <div className="rounded-md border p-3 space-y-1.5">
                            <div className="text-xs font-semibold text-muted-foreground">Source evidence</div>
                            <div className="flex flex-wrap items-center gap-2 text-sm">
                                <Badge variant="outline">{job.source_lifecycle.state === 'available'
                                    ? 'Available at source'
                                    : job.source_lifecycle.state === 'closed' ? 'Confirmed closed' : 'Source state unknown'}</Badge>
                                {job.source_lifecycle.content_revision != null && (
                                    <span className="text-xs text-muted-foreground">
                                        Content revision {job.source_lifecycle.content_revision}
                                    </span>
                                )}
                            </div>
                            <p className="text-xs text-muted-foreground">
                                {job.source_lifecycle.last_check_outcome === 'inconclusive'
                                    ? `Latest detail attempt inconclusive${job.source_lifecycle.last_check_error_category
                                        ? ` (${job.source_lifecycle.last_check_error_category})` : ''}` +
                                        (job.source_lifecycle.last_check_attempted_at
                                            ? ` · Attempted ${sourceDate(job.source_lifecycle.last_check_attempted_at)}` : '') +
                                        (job.source_lifecycle.last_checked_at
                                            ? ` · Last conclusive detail check ${sourceDate(job.source_lifecycle.last_checked_at)}`
                                            : ' · no prior conclusive detail check')
                                    : job.source_lifecycle.last_checked_at
                                        ? `Last conclusive detail check ${sourceDate(job.source_lifecycle.last_checked_at)}`
                                        : 'No conclusive detail check'}
                                {job.source_lifecycle.last_seen_at &&
                                    ` · Last seen ${sourceDate(job.source_lifecycle.last_seen_at)}`}
                            </p>
                            <p className="text-xs text-muted-foreground">
                                Requirements result: {sourceFreshnessLabel(job.source_lifecycle.requirements_freshness)}
                            </p>
                        </div>
                    )}

                    {job.triage_summary && (
                        <div className="rounded-md border p-3 space-y-1.5">
                            <div className="text-xs font-semibold text-muted-foreground">Job triage</div>
                            <div className="flex flex-wrap items-center gap-2">
                                <Badge variant="secondary">
                                    {TRIAGE_STATUS_LABELS[job.triage_summary.status]}
                                </Badge>
                                <span className="text-sm text-muted-foreground">{job.triage_summary.reason}</span>
                            </div>
                            <p className="text-xs text-muted-foreground">
                                Evidence: {job.triage_summary.provenance}. Candidate status means retained for fit research, not qualified.
                            </p>
                        </div>
                    )}

                    <div className="rounded-md border p-3 space-y-1.5">
                        <div className="text-xs font-semibold text-muted-foreground">Requirements stage (advisory)</div>
                        <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="outline">Advisory · {standaloneOutcomeLabel(job.requirements_summary?.outcome)}</Badge>
                            {job.requirements_summary?.reason && (
                                <span className="text-sm text-muted-foreground">{job.requirements_summary.reason}</span>
                            )}
                        </div>
                        {job.requirements_summary?.origin === 'none' && (
                            <p className="text-xs text-muted-foreground">No standalone record.</p>
                        )}
                        {(job.requirements_summary?.backend || job.requirements_summary?.model || job.requirements_summary?.effort || job.requirements_summary?.assessment_time) && (
                            <p className="text-xs text-muted-foreground">
                                {[job.requirements_summary.backend, job.requirements_summary.model, job.requirements_summary.effort,
                                    job.requirements_summary.assessment_time && `assessed ${job.requirements_summary.assessment_time}`]
                                    .filter(Boolean).join(' · ')}
                            </p>
                        )}
                    </div>

                    {/* Job description */}
                    <div className="space-y-2">
                        <h4 className="font-medium text-sm">Job Description</h4>
                        <div className="border rounded-md p-4 max-h-[260px] overflow-y-auto">
                            <p className="text-sm text-muted-foreground whitespace-pre-wrap">
                                {job.description == null
                                    ? 'Description unavailable.'
                                    : job.description.length === 0
                                        ? 'Description is empty.'
                                        : job.description}
                            </p>
                        </div>
                    </div>

                    {/* Links + actions */}
                    <div className="flex flex-wrap gap-2 border-t pt-4">
                        <Button variant="outline" size="sm" asChild>
                            <a href={safeHref(job.job_url)} target="_blank" rel="noopener noreferrer">
                                <ExternalLink className="mr-2 h-4 w-4" /> Open Posting
                            </a>
                        </Button>
                        <div className="flex-1" />
                        {job.pipeline_status !== 'applied' && job.pipeline_status !== 'removed' && (
                            <Button size="sm" onClick={() => onMarkApplied(job.id)}>
                                <CheckCircle2 className="mr-2 h-4 w-4" /> Mark Applied
                            </Button>
                        )}
                        {job.pipeline_status === 'applied' && <Badge variant="secondary">Applied</Badge>}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    )
}
