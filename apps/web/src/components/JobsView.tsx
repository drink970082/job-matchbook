'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { getJobPostings, markJobApplied, rescueJob, setOverride, undoOverride } from '@/lib/job-actions'
import type { InventoryPosting, PostingState } from '@/lib/job-actions'
import { linkApplication } from '@/lib/link-actions'
import { answer, tellWriteFailed } from '@/lib/answer'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { DiscoveredJobsTable, type JobTableFilters } from './DiscoveredJobsTable'
import { JobDetailModal } from './JobDetailModal'
import { ApplyCategoryDialog } from './ApplyCategoryDialog'
import { toast } from 'sonner'

// Page size for the Jobs table (must match the /jobs page's initial load,
// which calls getJobPostings with the action's default size).
const JOB_PAGE_SIZE = 25
// A search is sent this long after its last keystroke; every other filter at once.
const SEARCH_WAIT_MS = 300
const DEFAULT_JOB_FILTERS: JobTableFilters = { search: '', searchScope: 'metadata' }
// A write action throws only when it fails unexpectedly (a refusal is {success:false}).
const writeFailed = () => ({ success: false as const, error: 'The change could not be saved' })

// Where a posting is after an override write, from the state the write answered with.
const WHERE: Record<PostingState, string> = {
    kept: 'it is in the kept list', in_progress: 'it is in progress, not judged yet',
    cut: 'it is cut', closed: 'it is closed at its source',
}
type Decided = Awaited<ReturnType<typeof setOverride | typeof rescueJob>>
const where = (state: PostingState | null) => (state ? WHERE[state] : 'it is under Applications')

interface JobsViewProps {
    initialJobPostings: InventoryPosting[]
    totalJobPostings: number
    categoryOptions: string[]
}

// The /jobs page: the postings table over one state at a time, JD modal and the
// Mark-applied flow.
export function JobsView({ initialJobPostings, totalJobPostings, categoryOptions }: JobsViewProps) {
    const [jobPostings, setJobPostings] = useState(initialJobPostings)
    const [totalJobs, setTotalJobs] = useState(totalJobPostings)
    const [jobsLoading, setJobsLoading] = useState(false)
    const [jobsError, setJobsError] = useState(false)
    const [jobFilters, setJobFilters] = useState<JobTableFilters>(DEFAULT_JOB_FILTERS)
    const [jobPage, setJobPage] = useState(0)
    const [selectedJob, setSelectedJob] = useState<InventoryPosting | null>(null)
    const [applyJob, setApplyJob] = useState<InventoryPosting | null>(null)
    const jobRequestVersion = useRef(0)
    const jobViewRef = useRef({ filters: DEFAULT_JOB_FILTERS, page: 0 })

    // The newest call wins: it clears the rows at once, also while it waits for the typing to
    // end, and an older call neither sends its request nor shows its answer.
    const requestJobPostings = useCallback(async (filters: JobTableFilters, page: number, waitMs = 0) => {
        const version = ++jobRequestVersion.current
        setJobsLoading(true)
        setJobsError(false)
        setJobPostings([])
        setTotalJobs(0)
        if (waitMs) {
            await new Promise((resolve) => { setTimeout(resolve, waitMs) })
            if (version !== jobRequestVersion.current) return
        }
        try {
            const { data, total } = await getJobPostings({ ...filters, page, size: JOB_PAGE_SIZE })
            if (version !== jobRequestVersion.current) return
            // The last row of a later page was hidden or applied: step back to the new last page.
            const last = Math.max(0, Math.ceil(total / JOB_PAGE_SIZE) - 1)
            if (data.length === 0 && page > last) {
                jobViewRef.current = { filters, page: last }
                setJobPage(last)
                return requestJobPostings(filters, last)
            }
            setJobPostings(data)
            setTotalJobs(total)
            setJobsLoading(false)
        } catch {
            if (version === jobRequestVersion.current) {
                setJobPostings([])
                setTotalJobs(0)
                setJobsError(true)
                setJobsLoading(false)
                toast.error('Could not load jobs')
            }
        }
    }, [])

    useEffect(() => () => { jobRequestVersion.current++ }, []) // leaving the page drops a waiting search

    const refreshJobPostings = async (filters?: JobTableFilters, page?: number) => {
        const current = jobViewRef.current
        await requestJobPostings(filters ?? current.filters, page ?? current.page)
    }

    const handleJobFilterChange = useCallback((newFilters: JobTableFilters) => {
        const typed = newFilters.search !== jobViewRef.current.filters.search
        jobViewRef.current = { filters: newFilters, page: 0 }
        setJobFilters(newFilters)
        setJobPage(0)
        void requestJobPostings(newFilters, 0, typed ? SEARCH_WAIT_MS : 0)
    }, [requestJobPostings])

    const handleJobPageChange = (newPage: number) => {
        jobViewRef.current = { filters: jobViewRef.current.filters, page: newPage }
        setJobPage(newPage)
        void requestJobPostings(jobViewRef.current.filters, newPage)
    }

    // Where the keyboard goes when a dialog closes: back to the button that opened it, or to
    // the list when that row is gone. The list reloads after every decision, so after one it
    // is always the list, never the top of the page.
    const listRef = useRef<HTMLDivElement>(null)
    const opener = useRef<Element | null>(null)
    const rememberOpener = () => { opener.current = document.activeElement }
    const focusList = () => listRef.current?.focus({ preventScroll: true })
    const focusAfterDialog = (event: Event) => {
        event.preventDefault()
        // Safari does not focus a clicked button, so the opener can be the page itself.
        const from = opener.current
        if (from instanceof HTMLElement && from !== document.body && from.isConnected) from.focus()
        else focusList()
    }

    const handleViewJD = (id: number) => {
        const job = jobPostings.find((j) => j.id === id)
        if (job) {
            rememberOpener()
            setSelectedJob(job)
        }
    }

    // Mark Applied now opens a dialog to pick the application category (instead of
    // always defaulting to 'Others'). The actual apply happens on confirm.
    const handleMarkApplied = (id: number) => {
        const job = selectedJob?.id === id ? selectedJob : jobPostings.find((j) => j.id === id)
        if (!job) return
        // From the detail dialog the opener stays the row's button: the dialog is gone on return.
        if (!selectedJob) rememberOpener()
        setApplyJob(job)
        setSelectedJob(null)
    }

    // A reply that lands after the dialog was cancelled or moved to another job leaves it alone.
    const settleApply = (jobId: number, next: (cur: InventoryPosting) => InventoryPosting | null) =>
        setApplyJob((cur) => (cur?.id === jobId ? next(cur) : cur))

    const finishApply = async (jobId: number, result: { success: boolean; error?: string }, done: string) => {
        if (result.success) {
            toast.success(done)
            setSelectedJob((cur) => (cur?.id === jobId ? null : cur))
        } else {
            // E.g. an AI client recorded the application since this loaded.
            toast.error(result.error)
        }
        settleApply(jobId, () => null)
        await refreshJobPostings()
    }

    const handleConfirmApply = async (category: string, date: string, createNew: boolean) => {
        if (!applyJob) return
        const result = await markJobApplied(applyJob.id, category, 'web', { date, createNew }).catch(writeFailed)
        // An application was recorded since this list loaded: offer linking it (#241).
        const match = 'match' in result ? result.match : undefined
        if (match) return settleApply(applyJob.id, (cur) => ({ ...cur, applied_match: match }))
        await finishApply(applyJob.id, result, 'Marked as applied')
    }

    const handleLinkApplied = async (applicationId: number) => {
        if (!applyJob) return
        await finishApply(applyJob.id, await linkApplication(applicationId, applyJob.id).catch(writeFailed), `Linked to application #${applicationId}`)
    }

    // Not interested (#207) is a cut override; Rescue is rescueJob's choice. Each message
    // names the state the posting is in afterwards, which a close, an application or another
    // tab can make a different one than the button promised.
    const overriding = useRef(new Set<number>())
    const decide = async (id: number, write: () => Promise<Decided>,
        message: (state: PostingState | null, changed: boolean) => string) => {
        if (overriding.current.has(id)) return
        overriding.current.add(id)
        try {
            const result = await answer(write())
            if (result.success) {
                const { state, change } = result
                // Decided from the detail dialog: close it, unless it shows another posting by now.
                setSelectedJob((cur) => (cur?.id === id ? null : cur))
                toast.success(message(state, change != null),
                    change == null ? undefined : { action: { label: 'Undo', onClick: () => handleUndo(id, change) } })
            } else {
                toast.error(result.error)
            }
        } catch (error) {
            tellWriteFailed(error)
        } finally {
            overriding.current.delete(id)
        }
        await refreshAfterDecision()
    }
    // The button that was pressed goes with its row or its toast: the list takes the focus then.
    const refreshAfterDecision = async () => {
        await refreshJobPostings()
        if (document.activeElement === document.body) focusList()
    }
    const handleUndo = async (id: number, change: number) => {
        try {
            const undone = await answer(undoOverride(id, change))
            if (undone.success) toast.success(`Undone: ${where(undone.state)}`)
            else toast.error(`Not undone, ${undone.error}: ${where(undone.state)}`)
        } catch (error) {
            tellWriteFailed(error)
        }
        await refreshAfterDecision()
    }
    const handleNotInterested = (id: number) => decide(id, () => setOverride(id, 'cut', 'Not interested'),
        (state) => (state === 'cut' ? 'Cut: not interested' : `Not interested: ${where(state)}`))
    const handleRescue = (id: number) => decide(id, () => rescueJob(id),
        (state, changed) => `${changed ? 'Rescued' : 'Nothing to rescue'}: ${where(state)}`)

    return (
        <Card>
            <CardHeader className="pb-3">
                <CardTitle className="text-lg">Jobs</CardTitle>
                <p className="text-sm text-muted-foreground">
                    Kept lists the postings nothing cut. A posting still waiting for triage is in progress.
                </p>
            </CardHeader>
            <CardContent>
            <div ref={listRef} role="region" aria-label="Jobs list" tabIndex={-1} className="outline-none">
            <DiscoveredJobsTable
                data={jobPostings}
                total={totalJobs}
                page={jobPage}
                size={JOB_PAGE_SIZE}
                filters={jobFilters}
                loading={jobsLoading}
                loadError={jobsError}
                onPageChange={handleJobPageChange}
                onFilterChange={handleJobFilterChange}
                onMarkApplied={handleMarkApplied}
                onViewJD={handleViewJD}
                onNotInterested={handleNotInterested}
                onRescue={handleRescue}
            />
            </div>

            {selectedJob && (
                <JobDetailModal
                    onClose={() => setSelectedJob(null)}
                    job={selectedJob}
                    onMarkApplied={handleMarkApplied}
                    onNotInterested={handleNotInterested}
                    onRescue={handleRescue}
                    onCloseAutoFocus={focusAfterDialog}
                />
            )}

            <ApplyCategoryDialog
                open={!!applyJob}
                categories={categoryOptions}
                companyName={applyJob?.company_name}
                jobTitle={applyJob?.job_title}
                match={applyJob?.applied_match}
                onConfirm={handleConfirmApply}
                onLink={handleLinkApplied}
                onClose={() => setApplyJob(null)}
                onCloseAutoFocus={focusAfterDialog}
            />
            </CardContent>
        </Card>
    )
}
