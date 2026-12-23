import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ApplicationsView } from '@/components/ApplicationsView'
import { JobsView } from '@/components/JobsView'
import { ActivityTab } from '@/components/ActivityTab'
import { Onboarding } from '@/components/Onboarding'
import { ShownProfileProvider } from '@/components/ShownProfile'
import type { PassFunnel } from '@/lib/intake-funnel'
import * as applicationActions from '@/lib/application-actions'
import * as analyticsActions from '@/lib/analytics-actions'
import * as jobActions from '@/lib/job-actions'
import * as categoryActions from '@/lib/category-actions'
import * as csvActions from '@/lib/csv-actions'
import * as linkActions from '@/lib/link-actions'
import * as watchlistActions from '@/lib/watchlist-actions'
import * as activityActions from '@/lib/activity-actions'
import { ANSWER_MS } from '@/lib/answer'
import { applicationWrite, followApplicationWrites } from '@/lib/application-writes'
import { makeInventoryPosting } from '@/test-utils/factories'
import { toast } from 'sonner'

// Smoke tests of the per-route views (#211): each page renders its own view.
// Stub the server actions (no real Prisma) and the charts.
jest.mock('@/lib/application-actions')
jest.mock('@/lib/analytics-actions')
jest.mock('@/lib/csv-actions')
jest.mock('@/lib/watchlist-actions')
jest.mock('@/lib/job-actions')
jest.mock('@/lib/link-actions')
jest.mock('@/lib/profile-actions')
const refresh = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
jest.mock('@/lib/category-actions')
jest.mock('@/lib/activity-actions')
jest.mock('sonner', () => ({ toast: { success: jest.fn(), warning: jest.fn(), error: jest.fn() } }))
jest.mock('@/components/RunPassButton', () => ({ RunPassButton: () => <button>Run now</button> }))
jest.mock('@/components/QuotaBar', () => ({ QuotaBar: () => <div data-testid="quota" /> }))
jest.mock('@/components/SankeyChart', () => ({ SankeyChart: () => <div data-testid="sankey" /> }))
jest.mock('@/components/TimelineHeatmap', () => ({ TimelineHeatmap: () => <div data-testid="heatmap" /> }))

// The mounted tables fire a debounced fetch on mount; give those actions a real
// resolved shape so Dashboard's `await getJobPostings()`/`getApplications()`
// destructure doesn't throw an unhandled rejection after the test.
beforeEach(() => {
    followApplicationWrites(() => {}).stop()    // forget the writes of earlier tests
    ;(jobActions.getJobPostings as jest.Mock).mockResolvedValue({ data: [], total: 0 })
    ;(applicationActions.getApplications as jest.Mock).mockResolvedValue({ data: [], total: 0 })
    ;(categoryActions.getCategoriesInUse as jest.Mock).mockResolvedValue([])
    ;(watchlistActions.getWatchlist as jest.Mock).mockResolvedValue({ data: [
        { id: 1, source: 'greenhouse', slug: 'acme', name: 'Acme', postings_30d: 12 },
    ], total: 1 })
})

const appProps = {
    get initialApps() { return [] },    // its own rows for each render: the same ones are a page brought back (below)
    initialKpis: { total: 3, active: 2, screening: 0, interviewing: 1, rejected: 0, offer: 0 },
    totalApps: 0,
    initialStatusFlow: [],
    initialTimeline: [],
    categoryOptions: ['SWE', 'Others'],
    initialCategoriesInUse: [],
}
const jobProps = { initialJobPostings: [], totalJobPostings: 0, categoryOptions: ['SWE', 'Others'] }

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason?: unknown) => void
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
}

test('the Applications view shows the KPI grid and the CSV actions', () => {
    render(<ApplicationsView {...appProps} />)
    expect(screen.getByText('Total')).toBeInTheDocument() // KPI tile label
    expect(screen.getByRole('button', { name: /Export CSV/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Import CSV/i })).toBeInTheDocument()
})

test('a CSV import with row errors counts them in the toast and lists them in the open dialog', async () => {
    ;(analyticsActions.getKPIs as jest.Mock).mockResolvedValue(appProps.initialKpis)
    for (const read of [analyticsActions.getStatusFlow, analyticsActions.getTimelineData]) {
        ;(read as jest.Mock).mockResolvedValue([])
    }
    ;(csvActions.importApplicationsCSV as jest.Mock).mockResolvedValue({ success: true, added: 2, linked: 0, skipped: 0,
        errors: ['Row 3: bad date'], warnings: ['Row 4: odd status'] })
    render(<ApplicationsView {...appProps} />)
    fireEvent.click(screen.getByRole('button', { name: /Import CSV/i }))
    const file = new File(['x'], 'apps.csv')
    file.text = async () => 'x'    // jsdom has no Blob.text
    fireEvent.drop(screen.getByText(/Drop a CSV here/i).parentElement!, { dataTransfer: { files: [file] } })
    fireEvent.click(await screen.findByRole('button', { name: 'Import' }))
    expect(await screen.findByText('Row 3: bad date')).toBeInTheDocument()
    expect(screen.getByText('Row 4: odd status')).toBeInTheDocument()
    expect(toast.success).toHaveBeenCalledWith('Import complete: 2 added, 1 error, 1 warning')
})

test('a CSV import that stopped part-way shows what was stored and refreshes the table', async () => {
    ;(csvActions.importApplicationsCSV as jest.Mock).mockResolvedValue({ success: false, error: 'The import stopped.', added: 100, linked: 0, skipped: 0,
        errors: [], warnings: ['Row 7: odd status'] })
    render(<ApplicationsView {...appProps} />)
    fireEvent.click(screen.getByRole('button', { name: /Import CSV/i }))
    const file = new File(['x'], 'apps.csv')
    file.text = async () => 'x'
    fireEvent.drop(screen.getByText(/Drop a CSV here/i).parentElement!, { dataTransfer: { files: [file] } })
    const importButton = await screen.findByRole('button', { name: 'Import' })
    ;(analyticsActions.getKPIs as jest.Mock).mockClear()
    fireEvent.click(importButton)
    expect(await screen.findByText('The import stopped.')).toBeInTheDocument()
    expect(screen.getByText('Row 7: odd status')).toBeInTheDocument()
    expect(toast.error).toHaveBeenCalledWith('Import stopped: 100 added, 1 warning')
    await waitFor(() => expect(analyticsActions.getKPIs).toHaveBeenCalled())
})

test('the Jobs view is titled Jobs, says what waits, and has no stage tabs', () => {
    render(<JobsView {...jobProps} />)
    expect(screen.getByText('Jobs')).toBeInTheDocument()
    expect(screen.getByText(/A posting still waiting for triage is in progress/)).toBeInTheDocument()
    expect(screen.queryByRole('tab')).not.toBeInTheDocument()
})

test('Not interested writes a cut override and offers Undo of that write', async () => {
    const row = makeInventoryPosting({ id: 7, job_title: 'Eng', job_url: 'https://x.test/7', state: 'kept' })
    ;(jobActions.cutJob as jest.Mock).mockReset().mockResolvedValue({ success: true, state: 'cut', change: 31 })
    ;(jobActions.undoOverride as jest.Mock).mockReset().mockResolvedValue({ success: true, state: 'in_progress', change: 32 })
    render(<JobsView {...jobProps} initialJobPostings={[row]} totalJobPostings={1} />)
    fireEvent.click(screen.getByRole('button', { name: 'Not interested: Eng' }))
    fireEvent.click(screen.getByRole('button', { name: 'Not interested: Eng' }))    // double click: one write
    await waitFor(() => expect(toast.success).toHaveBeenLastCalledWith('Cut: not interested', expect.anything()))
    expect(jobActions.cutJob).toHaveBeenCalledTimes(1)
    expect(jobActions.cutJob).toHaveBeenCalledWith(7)
    await act(async () => { (toast.success as jest.Mock).mock.calls.at(-1)[1].action.onClick() })
    expect(jobActions.undoOverride).toHaveBeenCalledWith(7, 31)
    expect(toast.success).toHaveBeenLastCalledWith('Undone: it is in progress, not judged yet')
})

// Each answer of the action -> the message. `change` null: nothing was written, so no Undo.
test('the message after a decision names the state the action answered with', async () => {
    for (const [button, state, change, message] of [
        ['Rescue', 'kept', 5, 'Rescued: it is in the kept list'],
        ['Rescue', 'in_progress', 5, 'Rescued: it is in progress, not judged yet'],
        ['Rescue', 'closed', 5, 'Rescued: it is closed at its source'],
        ['Rescue', null, 5, 'Rescued: it is under Applications'],
        ['Rescue', 'in_progress', null, 'Nothing to rescue: it is in progress, not judged yet'],
        ['Not interested', 'closed', 5, 'Not interested: it is closed at its source'],
        ['Not interested', null, 5, 'Not interested: it is under Applications'],
    ] as const) {
        const row = makeInventoryPosting({ id: 7, job_title: 'Eng', job_url: 'https://x.test/7',
            state: button === 'Rescue' ? 'cut' : 'kept' })
        const action = (button === 'Rescue' ? jobActions.rescueJob : jobActions.cutJob) as jest.Mock
        action.mockReset().mockResolvedValue({ success: true, state, change })
        const { unmount } = render(<JobsView {...jobProps} initialJobPostings={[row]} totalJobPostings={1} />)
        fireEvent.click(screen.getByRole('button', { name: `${button}: Eng` }))
        await waitFor(() => expect(toast.success).toHaveBeenLastCalledWith(...(change == null ? [message] : [message, expect.anything()])))
        expect(action).toHaveBeenCalledTimes(1)
        unmount()
    }
})

test('an Undo refused because the decision changed, and a decision with no answer, say so and read the list again', async () => {
    const row = makeInventoryPosting({ id: 7, job_title: 'Eng', job_url: 'https://x.test/7', state: 'cut' })
    ;(jobActions.rescueJob as jest.Mock).mockReset().mockResolvedValue({ success: true, state: 'kept', change: 5 })
    ;(jobActions.undoOverride as jest.Mock).mockReset().mockResolvedValue({ success: false, error: 'the decision has changed since', state: 'cut' })
    ;(jobActions.getJobPostings as jest.Mock).mockClear().mockResolvedValue({ data: [row], total: 1 })
    render(<JobsView {...jobProps} initialJobPostings={[row]} totalJobPostings={1} />)
    fireEvent.click(screen.getByRole('button', { name: 'Rescue: Eng' }))
    await waitFor(() => expect(jobActions.getJobPostings).toHaveBeenCalledTimes(1))
    await act(async () => { (toast.success as jest.Mock).mock.calls.at(-1)[1].action.onClick() })
    expect(toast.error).toHaveBeenLastCalledWith('Not undone, the decision has changed since: it is cut')
    expect(jobActions.getJobPostings).toHaveBeenCalledTimes(2)
    ;(jobActions.rescueJob as jest.Mock).mockRejectedValueOnce(new Error('lost'))
    fireEvent.click(await screen.findByRole('button', { name: 'Rescue: Eng' }))
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith(expect.stringContaining('may not have been saved'), expect.anything()))
    await waitFor(() => expect(jobActions.getJobPostings).toHaveBeenCalledTimes(3))
})

test('a decision in the detail dialog is the row\'s: the dialog closes, the list takes the focus, Undo is offered', async () => {
    const row = makeInventoryPosting({ id: 7, job_title: 'Eng', job_url: 'https://x.test/7', state: 'in_progress' })
    ;(jobActions.cutJob as jest.Mock).mockReset()
        .mockResolvedValueOnce({ success: false, error: 'Job 7 not found' }).mockResolvedValueOnce({ success: true, state: 'cut', change: 4 })
    ;(jobActions.getJobPostings as jest.Mock).mockReset().mockResolvedValueOnce({ data: [row], total: 1 }).mockResolvedValue({ data: [], total: 0 })
    render(<JobsView {...jobProps} initialJobPostings={[row]} totalJobPostings={1} />)
    fireEvent.click(screen.getByRole('button', { name: 'View JD: Eng' }))
    // Refused: the dialog stays, with what was read.
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Not interested' }))
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('Job 7 not found'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await act(async () => {})
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Not interested' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(jobActions.cutJob).toHaveBeenLastCalledWith(7)
    expect(toast.success).toHaveBeenLastCalledWith('Cut: not interested', expect.objectContaining({ action: expect.anything() }))
    await waitFor(() => expect(screen.getByRole('region', { name: 'Jobs list' })).toHaveFocus())
})

test('closing the detail dialog, or Mark Applied opened from it, returns the focus to the row', async () => {
    const row = makeInventoryPosting({ id: 7, job_title: 'Eng', job_url: 'https://x.test/7', state: 'kept' })
    render(<JobsView {...jobProps} initialJobPostings={[row]} totalJobPostings={1} />)
    const view = screen.getByRole('button', { name: 'View JD: Eng' })
    view.focus()
    fireEvent.click(view)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(view).toHaveFocus())
    fireEvent.click(view)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mark Applied' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(view).toHaveFocus())
})

test('Not interested on a posting already cut offers Rescue, not an Undo that would leave it cut', async () => {
    const row = makeInventoryPosting({ id: 7, job_title: 'Eng', state: 'kept' })
    ;(jobActions.cutJob as jest.Mock).mockReset().mockResolvedValueOnce({ success: true, state: 'cut', change: null })
        .mockResolvedValueOnce({ success: true, state: 'closed', change: null })
    ;(jobActions.rescueJob as jest.Mock).mockReset().mockResolvedValue({ success: true, state: 'kept', change: 9 })
    ;(jobActions.getJobPostings as jest.Mock).mockReset().mockResolvedValue({ data: [row], total: 1 })
    render(<JobsView {...jobProps} initialJobPostings={[row]} totalJobPostings={1} />)
    fireEvent.click(screen.getByRole('button', { name: 'Not interested: Eng' }))
    await waitFor(() => expect(toast.success).toHaveBeenLastCalledWith('Already cut', { action: expect.objectContaining({ label: 'Rescue' }) }))
    await act(async () => { (toast.success as jest.Mock).mock.calls.at(-1)[1].action.onClick() })
    expect(jobActions.rescueJob).toHaveBeenCalledWith(7)
    expect(toast.success).toHaveBeenLastCalledWith('Rescued: it is in the kept list', { action: expect.objectContaining({ label: 'Undo' }) })
    fireEvent.click(await screen.findByRole('button', { name: 'Not interested: Eng' }))
    await waitFor(() => expect(toast.success).toHaveBeenLastCalledWith('Already cut: it is closed at its source'))
})

test('the dialog closes when its decision may have been stored, or was undone; a rolled-back one leaves it open', async () => {
    const row = makeInventoryPosting({ id: 7, job_title: 'Eng', state: 'cut' })
    ;(jobActions.getJobPostings as jest.Mock).mockReset().mockResolvedValue({ data: [row], total: 1 })
    ;(jobActions.rescueJob as jest.Mock).mockReset()
        .mockRejectedValueOnce(Object.assign(new Error('db'), { digest: '1' }))   // the server failed: rolled back
        .mockRejectedValueOnce(new Error('connection lost'))                      // no answer: may be stored
        .mockResolvedValueOnce({ success: true, state: 'kept', change: 5 })
    ;(jobActions.undoOverride as jest.Mock).mockReset().mockResolvedValue({ success: true, state: 'cut', change: 6 })
    render(<JobsView {...jobProps} initialJobPostings={[row]} totalJobPostings={1} />)
    const rescueInDialog = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Rescue' }))
    const view = async () => fireEvent.click(await screen.findByRole('button', { name: 'View JD: Eng' }))
    await view()
    rescueInDialog()
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('The change could not be saved'))
    await act(async () => {})
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    rescueInDialog()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(toast.error).toHaveBeenLastCalledWith(expect.stringContaining('may not have been saved'), expect.anything())
    // Undo from the toast while the dialog shows the same posting again.
    await view()
    rescueInDialog()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await view()
    await act(async () => { (toast.success as jest.Mock).mock.calls.at(-1)[1].action.onClick() })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('an Undo pressed after leaving the page and coming back reads the list now shown', async () => {
    const row = makeInventoryPosting({ id: 7, job_title: 'Eng' })
    ;(jobActions.cutJob as jest.Mock).mockReset().mockResolvedValue({ success: true, state: 'cut', change: 5 })
    ;(jobActions.undoOverride as jest.Mock).mockReset().mockResolvedValue({ success: true, state: 'kept', change: 6 })
    ;(jobActions.getJobPostings as jest.Mock).mockReset().mockResolvedValue({ data: [], total: 0 })
    const first = render(<JobsView {...jobProps} initialJobPostings={[row]} totalJobPostings={1} />)
    fireEvent.click(screen.getByRole('button', { name: 'Not interested: Eng' }))
    await waitFor(() => expect(jobActions.getJobPostings).toHaveBeenCalledTimes(1))
    first.unmount()
    const undo = (toast.success as jest.Mock).mock.calls.at(-1)[1].action.onClick
    const second = render(<JobsView {...jobProps} />)
    ;(jobActions.getJobPostings as jest.Mock).mockResolvedValue({ data: [row], total: 1 })
    await act(async () => { undo() })
    expect(await screen.findByRole('button', { name: 'Not interested: Eng' })).toBeInTheDocument()
    expect(jobActions.getJobPostings).toHaveBeenCalledTimes(2)
    // With no Jobs page on screen there is no list to read.
    second.unmount()
    await act(async () => { undo() })
    expect(jobActions.getJobPostings).toHaveBeenCalledTimes(2)
})

const MATCH = { id: 9, match: 'title' as const, company_name: 'ACME', job_title: 'eng', application_url: null,
    date_applied: '2026-11-02', status: 'Applied' }
const applyRow = makeInventoryPosting({ id: 7, job_title: 'Eng', job_url: 'https://x.test/7' })

test('a posting that matches an application says so and offers to link it', async () => {
    ;(linkActions.linkApplication as jest.Mock).mockResolvedValue({ success: true })
    render(<JobsView {...jobProps} initialJobPostings={[{ ...applyRow, applied_match: MATCH }]} totalJobPostings={1} />)
    expect(screen.getByText('You may have applied already (application #9)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Mark applied: Eng' }))
    fireEvent.click(screen.getByRole('button', { name: 'Link to application #9' }))
    await waitFor(() => expect(linkActions.linkApplication).toHaveBeenCalledWith(9, 7))
    expect(jobActions.markJobApplied).not.toHaveBeenCalled()
})

test('a match found at write time turns the dialog into the same choice; New keeps the chosen date', async () => {
    ;(jobActions.markJobApplied as jest.Mock).mockResolvedValueOnce({ success: false, error: 'x', match: MATCH }).mockResolvedValueOnce({ success: true })
    render(<JobsView {...jobProps} initialJobPostings={[applyRow]} totalJobPostings={1} />)
    fireEvent.click(screen.getByRole('button', { name: 'Mark applied: Eng' }))
    fireEvent.change(screen.getByLabelText('Date applied'), { target: { value: '2026-11-03' } })
    fireEvent.click(screen.getByRole('button', { name: 'Mark Applied' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'It is a new application' })).toBeEnabled())
    expect(screen.getByRole('alert')).toHaveTextContent('application #9')
    fireEvent.click(screen.getByRole('button', { name: 'It is a new application' }), { detail: 2 }) // a double click's second
    expect(jobActions.markJobApplied).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'It is a new application' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(jobActions.markJobApplied).toHaveBeenCalledTimes(2))
    const calls = (jobActions.markJobApplied as jest.Mock).mock.calls
    expect(calls).toEqual([
        [7, 'SWE', 'web', { date: '2026-11-03', createNew: false }], [7, 'SWE', 'web', { date: '2026-11-03', createNew: true }]])
})

test('a second click while Mark Applied is in flight writes nothing more', async () => {
    const late = deferred<any>()
    ;(jobActions.markJobApplied as jest.Mock).mockReset().mockReturnValueOnce(late.promise)
    render(<JobsView {...jobProps} initialJobPostings={[applyRow]} totalJobPostings={1} />)
    fireEvent.click(screen.getByRole('button', { name: 'Mark applied: Eng' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark Applied' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark Applied' }))
    expect(jobActions.markJobApplied).toHaveBeenCalledTimes(1)
    await act(async () => { late.resolve({ success: true }) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('a late success leaves the dialog of another job open', async () => {
    const late = deferred<any>()
    ;(jobActions.markJobApplied as jest.Mock).mockReturnValueOnce(late.promise)
    const other = { ...applyRow, id: 8, job_title: 'Ops', job_url: 'https://x.test/8' }
    render(<JobsView {...jobProps} initialJobPostings={[applyRow, other]} totalJobPostings={2} />)
    fireEvent.click(screen.getByRole('button', { name: 'Mark applied: Eng' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark Applied' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark applied: Ops' }))
    expect(screen.getByRole('button', { name: 'Mark Applied' })).toBeEnabled()
    await act(async () => { late.resolve({ success: true }) })
    expect(screen.getByRole('dialog')).toHaveTextContent('Ops')
})

test("a late reply does not re-enable another job's button while its own call is in flight", async () => {
    const late = deferred<any>()
    const own = deferred<any>()
    ;(jobActions.markJobApplied as jest.Mock).mockReset().mockReturnValueOnce(late.promise).mockReturnValueOnce(own.promise)
    const other = { ...applyRow, id: 8, job_title: 'Ops', job_url: 'https://x.test/8' }
    render(<JobsView {...jobProps} initialJobPostings={[applyRow, other]} totalJobPostings={2} />)
    fireEvent.click(screen.getByRole('button', { name: 'Mark applied: Eng' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark Applied' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark applied: Ops' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark Applied' }))
    await act(async () => { late.resolve({ success: true }) })
    expect(screen.getByRole('button', { name: 'Mark Applied' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Mark Applied' }))
    expect(jobActions.markJobApplied).toHaveBeenCalledTimes(2)
    await act(async () => { own.resolve({ success: true }) })
})

test("a late success leaves another job's detail open", async () => {
    const late = deferred<any>()
    ;(jobActions.markJobApplied as jest.Mock).mockReset().mockReturnValueOnce(late.promise)
    const other = { ...applyRow, id: 8, job_title: 'Ops', job_url: 'https://x.test/8' }
    render(<JobsView {...jobProps} initialJobPostings={[applyRow, other]} totalJobPostings={2} />)
    fireEvent.click(screen.getByRole('button', { name: 'Mark applied: Eng' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark Applied' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'View JD: Ops' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Ops')
    await act(async () => { late.resolve({ success: true }) })
    expect(screen.getByRole('dialog')).toHaveTextContent('Ops')
})

test('Link is disabled while the link call is in flight: a double click links once', async () => {
    const late = deferred<any>()
    ;(linkActions.linkApplication as jest.Mock).mockReset().mockReturnValueOnce(late.promise)
    render(<JobsView {...jobProps} initialJobPostings={[{ ...applyRow, applied_match: MATCH }]} totalJobPostings={1} />)
    fireEvent.click(screen.getByRole('button', { name: 'Mark applied: Eng' }))
    fireEvent.click(screen.getByRole('button', { name: 'Link to application #9' }))
    expect(screen.getByRole('button', { name: 'Link to application #9' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Link to application #9' }))
    expect(linkActions.linkApplication).toHaveBeenCalledTimes(1)
    await act(async () => { late.resolve({ success: true }) })
})

test('cancelling Mark Applied while it is in flight: a late match does not reopen the dialog', async () => {
    const late = deferred<any>()
    ;(jobActions.markJobApplied as jest.Mock).mockReturnValueOnce(late.promise)
    render(<JobsView {...jobProps} initialJobPostings={[applyRow]} totalJobPostings={1} />)
    fireEvent.click(screen.getByRole('button', { name: 'Mark applied: Eng' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark Applied' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await act(async () => { late.resolve({ success: false, error: 'x', match: MATCH }) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('adding an application opens its candidates when it has any, and only then', async () => {
    const add = async () => {
        fireEvent.change(screen.getByPlaceholderText('Company Name'), { target: { value: 'Acme' } })
        fireEvent.change(screen.getByPlaceholderText('Job Title'), { target: { value: 'Eng' } })
        fireEvent.click(screen.getByRole('button', { name: /Add Application/ }))
        await waitFor(() => expect(linkActions.getLinkSuggestions).toHaveBeenCalledWith({ applicationId: 5 }))
    }
    ;(analyticsActions.getKPIs as jest.Mock).mockResolvedValue(appProps.initialKpis)
    for (const read of [analyticsActions.getStatusFlow, analyticsActions.getTimelineData]) {
        ;(read as jest.Mock).mockResolvedValue([])
    }
    ;(applicationActions.addApplication as jest.Mock).mockResolvedValue({ success: true, data: { id: 5 } })
    const application = { id: 5, company_name: 'Acme', job_title: 'Eng', application_url: '', date_applied: '2026-11-02', status: 'Applied' }
    ;(linkActions.getLinkSuggestions as jest.Mock).mockResolvedValue({ success: true, data: [{ application, suggestions: [], more: 0 }] })
    const { unmount } = render(<ApplicationsView {...appProps} />)
    await add()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    unmount()

    ;(linkActions.getLinkSuggestions as jest.Mock).mockReset().mockResolvedValue({ success: true, data: [{ application, more: 0, suggestions: [
        { match: 'title', job_id: 7, company_name: 'Acme', job_title: 'Eng', job_url: 'https://x.test/7', location: null, posted_at: null, created_at: '2026-01-01T00:00:00.000Z', source_state: 'available' }] }] })
    render(<ApplicationsView {...appProps} />)
    await add()
    expect(await screen.findByRole('button', { name: /^Link Acme - Eng to Eng/ })).toBeInTheDocument()
})

test('an application linked by its URL on creation says so and looks up no candidates', async () => {
    ;(analyticsActions.getKPIs as jest.Mock).mockResolvedValue(appProps.initialKpis)
    for (const read of [analyticsActions.getStatusFlow, analyticsActions.getTimelineData]) {
        ;(read as jest.Mock).mockResolvedValue([])
    }
    ;(applicationActions.addApplication as jest.Mock).mockResolvedValue({ success: true, data: { id: 5, linked_job_id: 7 } })
    ;(linkActions.getLinkSuggestions as jest.Mock).mockReset()
    render(<ApplicationsView {...appProps} />)
    fireEvent.change(screen.getByPlaceholderText('Company Name'), { target: { value: 'Acme' } })
    fireEvent.change(screen.getByPlaceholderText('Job Title'), { target: { value: 'Eng' } })
    fireEvent.click(screen.getByRole('button', { name: /Add Application/ }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Added Acme — Eng, linked to posting 7 (same URL)'))
    expect(linkActions.getLinkSuggestions).not.toHaveBeenCalled()
})

test('overlapping inventory requests never show stale rows under newer filters', async () => {
    const first = deferred<{ data: any[]; total: number }>()
    const second = deferred<{ data: any[]; total: number }>()
    ;(jobActions.getJobPostings as jest.Mock).mockImplementation((query: any) =>
        query.search === 'A' ? first.promise : second.promise,
    )
    const initialRow = makeInventoryPosting({ company_name: 'Old', job_title: 'Old page row' })
    render(<JobsView {...jobProps} initialJobPostings={[initialRow]} totalJobPostings={1} />)
    expect(screen.getByText('Old page row')).toBeInTheDocument()

    const search = screen.getByPlaceholderText(/companies, roles, or locations/i)
    fireEvent.change(search, { target: { value: 'A' } })
    expect(screen.getByText('Loading jobs...')).toBeInTheDocument()
    expect(screen.queryByText('Old page row')).not.toBeInTheDocument()
    fireEvent.change(search, { target: { value: 'B' } })

    await act(async () => {
        first.resolve({ data: [{ ...initialRow, id: 2, company_name: 'A', job_title: 'A result' }], total: 1 })
    })
    expect(screen.getByText('Loading jobs...')).toBeInTheDocument()
    expect(screen.queryByText('A result')).not.toBeInTheDocument()

    await act(async () => {
        second.resolve({ data: [{ ...initialRow, id: 3, company_name: 'B', job_title: 'B result' }], total: 1 })
    })
    await waitFor(() => expect(screen.getByText('B result')).toBeInTheDocument())
    expect(screen.queryByText('A result')).not.toBeInTheDocument()
    expect(screen.queryByText('Old page row')).not.toBeInTheDocument()
})

describe('the Jobs search', () => {
    const asked = () => (jobActions.getJobPostings as jest.Mock).mock.calls.map(([q]) => q.search)
    const typeSearch = (value: string) => fireEvent.change(screen.getByPlaceholderText(/companies, roles, or locations/i), { target: { value } })
    const wait = (ms: number) => act(async () => { jest.advanceTimersByTime(ms) })
    const found = (job_title: string) => ({ data: [makeInventoryPosting({ job_title })], total: 1 })
    beforeEach(() => {
        jest.useFakeTimers()
        ;(jobActions.getJobPostings as jest.Mock).mockReset().mockImplementation(async (q: any) => found(`${q.search} result`))
    })
    afterEach(() => jest.useRealTimers())

    test('is sent once, 300 ms after the last keystroke; the text shows and the old rows go at once', async () => {
        const { unmount } = render(<JobsView {...jobProps} initialJobPostings={found('Old row').data} totalJobPostings={1} />)
        for (const text of ['d', 'da', 'dat']) {
            typeSearch(text)
            expect(screen.getByPlaceholderText(/companies, roles, or locations/i)).toHaveValue(text)
            expect(screen.queryByText('Old row')).not.toBeInTheDocument()
            await wait(299)
        }
        expect(asked()).toEqual([])
        await wait(1)
        expect(asked()).toEqual(['dat'])
        expect(screen.getByText('dat result')).toBeInTheDocument()
        // Leaving the page drops a search that still waits.
        typeSearch('data')
        unmount()
        await wait(1000)
        expect(asked()).toEqual(['dat'])
    })

    test('any other filter applies at once and takes the typed text with it', async () => {
        render(<JobsView {...jobProps} />)
        const changes: Array<[() => void, object]> = [
            [() => fireEvent.click(screen.getByRole('radio', { name: 'Cut' })), { state: 'cut' }],
            [() => fireEvent.change(screen.getByLabelText('Posted within'), { target: { value: '7' } }), { postedSince: expect.any(String) }],
            [() => fireEvent.click(screen.getByLabelText('Search in JD')), { searchScope: 'all_text' }],
        ]
        for (const [i, [change, filter]] of changes.entries()) {
            typeSearch(`text ${i}`)
            await wait(100)
            await act(async () => change())
            expect(jobActions.getJobPostings).toHaveBeenCalledTimes(i + 1)
            expect(jobActions.getJobPostings).toHaveBeenLastCalledWith(expect.objectContaining({ search: `text ${i}`, ...filter }))
            await wait(1000)    // the waiting search was that one: it is not sent again
            expect(jobActions.getJobPostings).toHaveBeenCalledTimes(i + 1)
        }
    })

    test('slow and out-of-order answers: no row loaded for an older search shows under a newer one', async () => {
        const answers: Record<string, ReturnType<typeof deferred<any>>> = { A: deferred(), B: deferred(), C: deferred() }
        ;(jobActions.getJobPostings as jest.Mock).mockImplementation((q: any) => answers[q.search].promise)
        render(<JobsView {...jobProps} />)
        typeSearch('A')
        await wait(300)
        typeSearch('B')
        // A answers while B still waits for the typing to end.
        await act(async () => { answers.A.resolve(found('A result')) })
        expect(screen.getByText('Loading jobs...')).toBeInTheDocument()
        await wait(300)
        typeSearch('C')
        await wait(300)
        expect(asked()).toEqual(['A', 'B', 'C'])
        // C answers before B; B's late rows change nothing.
        await act(async () => { answers.C.resolve(found('C result')) })
        expect(screen.getByText('C result')).toBeInTheDocument()
        await act(async () => { answers.B.resolve(found('B result')) })
        expect(screen.getByText('C result')).toBeInTheDocument()
        expect(screen.queryByText(/[AB] result/)).not.toBeInTheDocument()
    })

    test('a decision answered while a search waits reads the list for the typed text', async () => {
        const write = deferred<any>()
        ;(jobActions.cutJob as jest.Mock).mockReset().mockReturnValueOnce(write.promise)
        render(<JobsView {...jobProps} initialJobPostings={[makeInventoryPosting({ job_title: 'Eng' })]} totalJobPostings={1} />)
        fireEvent.click(screen.getByRole('button', { name: 'Not interested: Eng' }))
        typeSearch('new')
        await act(async () => { write.resolve({ success: true, state: 'cut', change: 1 }) })
        expect(asked()).toEqual(['new'])
        await wait(1000)
        expect(asked()).toEqual(['new'])
        expect(screen.getByText('new result')).toBeInTheDocument()
    })
})

test('the Activity view: status strip, one timeline marking only MCP, Load more', async () => {
    // The shape a dying pass leaves: it is marked abandoned as the next one starts running.
    const lastPass = { startedAt: new Date().toISOString(), finishedAt: null, status: 'running', errorCategory: null,
        config: {}, counts: { fetch: { boards_attempted: 5, boards_failed: 1, inserted: 2 } } }
    const lastFailure = { startedAt: new Date(Date.now() - 86_400_000).toISOString(), errorCategory: 'abandoned', since: 1 }
    const cut = { stage: 'cut', input: 33, reasons: { requirements: 29, triage: 0, human: 1 } as Record<string, number>,
        checks: { authorization: 29, degree: 1 }, output: 3 }
    const latest_pass = { started_at: '2026-11-24T05:00:00.000Z', kept: 3, stages: [
        { stage: 'dropped', input: 1070, reasons: { title: 1019, age: 8, feed_gate: 10 } as Record<string, number>, output: 33 }, cut] }
    const status = { lastPass, lastFailure, lastOk: null, settingsSavedAt: null, profileSavedAt: null, passIntervalHours: 24, new24h: 3, new7d: 40, inProgress: 7, spend7dUsd: 0.0042,
        funnel: { latest_pass, last_7_days: { passes: 4, passes_without_intake: 1, since: '2026-11-20T05:00:00.000Z', stored: 33, kept: 3, stages: [cut] } } }
    const initial = { items: [
        { id: 9, at: '2026-11-19T12:00:00Z', actor: 'web', text: 'Updated the candidate profile' },
        { id: 5, at: '2026-11-18T12:00:00Z', actor: 'mcp', text: 'Applied to Acme - Engineer', day: '2026-11-18' },
    ], hasMore: true }
    const loadMore = jest.fn().mockResolvedValue({ items: [{ id: 4, at: '2026-11-17T12:00:00Z', actor: 'web', text: 'Acme - Engineer -> Interviewing',
        day: '2026-11-10T12:00:00.000Z' }], hasMore: false })
    render(<ActivityTab status={status} initial={initial} loadMore={loadMore} putBack={jest.fn()} />)
    expect(screen.queryByRole('button', { name: /^Put back/ })).toBeNull()
    expect(screen.getByText('USD 0.0042')).toBeInTheDocument()
    expect(screen.getByText('In progress', { exact: true }).nextSibling).toHaveTextContent('7')
    expect(screen.getByText(/^A run failed since the last finished one, 24h 0m ago: abandoned/)).toBeInTheDocument()
    expect(screen.getByText(/^running for/)).toBeInTheDocument()
    expect(screen.getByText('Fetch: 5 boards, 1 failed; 2 new postings')).toBeInTheDocument()
    expect(screen.getByText('Requirements: not yet')).toBeInTheDocument()
    expect(screen.getByText(/every 24h/)).toBeInTheDocument()
    expect(screen.getByRole('table', { name: /^Latest run, started \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/ })).toHaveTextContent('Listings seen1,070')
    expect(screen.getByRole('table', { name: /^Latest run, started \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/ })).toHaveTextContent('Cutby a requirement 29 (authorization 29, degree 1), by you 1-30')
    expect(screen.getByRole('table', { name: 'Last 7 days, runs: 4' })).toHaveTextContent(/^Last 7 days, runs: 4New postings stored33Cut.*Kept3$/)
    expect(screen.getByText(/stopped before recording their intake: 1/)).toBeInTheDocument()
    expect(screen.getAllByText('via MCP')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    // The day a change is for is named only when it is not the day it was stored.
    expect(await screen.findByText('Acme - Engineer -> Interviewing (on 2026-11-10)')).toBeInTheDocument()
    expect(screen.getByText('Applied to Acme - Engineer')).toBeInTheDocument()
    // The time reads as the quota bar's does: the viewer's own, with the stored one as its title.
    expect(screen.getByTitle('2026-11-19T12:00:00Z')).toHaveTextContent(new Date('2026-11-19T12:00:00Z').toLocaleString())
    expect(loadMore).toHaveBeenCalledWith(5)
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
})

describe('putting a removed board back from Activity (#558)', () => {
    const status = { lastPass: null, lastFailure: null, lastOk: null, settingsSavedAt: null, profileSavedAt: null, passIntervalHours: 24, new24h: 0, new7d: 0,
        inProgress: 0, spend7dUsd: 0, funnel: { latest_pass: null, last_7_days: { passes: 0, passes_without_intake: 0, since: '', stored: 0, kept: 0, stages: [] } } }
    const line = (id: number, text: string, more = {}) => ({ id, at: '2026-12-01T12:00:00Z', actor: 'web', text, ...more })
    const removed = line(9, 'Removed board Acme', { putBack: true })
    const button = () => screen.queryByRole('button', { name: 'Put back: Removed board Acme' })

    test('keeps the pages that were loaded, adds what is new, and leaves the focus on the line', async () => {
        const loadMore = jest.fn().mockResolvedValueOnce({ items: [removed, line(8, 'Oldest')], hasMore: false })
            .mockResolvedValueOnce({ items: [line(20, 'Added board Acme'), line(10, 'Newest')], hasMore: true })
        const putBack = jest.fn().mockResolvedValue({ success: true, data: {} })
        render(<ActivityTab status={status} initial={{ items: [line(10, 'Newest')], hasMore: true }} loadMore={loadMore} putBack={putBack} />)
        fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
        expect(await screen.findByText('Oldest')).toBeInTheDocument()
        button()!.focus()
        fireEvent.click(button()!)
        fireEvent.click(button()!)
        expect(await screen.findByText('Added board Acme')).toBeInTheDocument()
        expect(putBack.mock.calls).toEqual([[9]])
        expect(screen.getAllByRole('listitem').map((l) => l.textContent)).toEqual(['Added board Acme', 'Newest', 'Removed board Acme', 'Oldest']
            .map((t) => expect.stringContaining(t)))
        expect(button()).toBeNull()
        expect(screen.getByText('Removed board Acme').closest('li')).toHaveFocus()
        expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()       // the last page stays loaded
    })

    test('a refusal keeps the button and its focus, and a browser board warns', async () => {
        const loadMore = jest.fn().mockResolvedValue({ items: [removed], hasMore: false })
        const putBack = jest.fn().mockResolvedValueOnce({ success: false, error: 'no' }).mockResolvedValueOnce({ success: true, data: { warning: 'Browser sources were off.' } })
        render(<ActivityTab status={status} initial={{ items: [removed], hasMore: false }} loadMore={loadMore} putBack={putBack} />)
        button()!.focus()
        fireEvent.click(button()!)
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('no'))
        await waitFor(() => expect(button()).not.toHaveAttribute('aria-disabled', 'true'))
        expect(button()).toHaveFocus()
        loadMore.mockResolvedValue({ items: [line(9, 'Removed board Acme')], hasMore: false })
        fireEvent.click(button()!)
        await waitFor(() => expect(button()).toBeNull())
        expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining('Browser sources were off.'))
    })
})

test('onboarding: an open step links to its page, and the profile is one step', () => {
    render(<Onboarding intake={null} profileVersion={1}
        steps={{ aiClient: false, provider: false, requirements: true, sources: false, triage: false, first_fetch: false, confirmed: false }} />)
    // The client's commands and texts are in Settings; the step links to them and holds no copy.
    expect(screen.getAllByRole('link', { name: 'Settings' })[0]).toHaveAttribute('href', '/settings?section=ai-client')
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull()
    // The profile is one step: a requirement alone leaves it open (its target role is missing).
    expect(screen.queryAllByLabelText('done')).toHaveLength(0)
    expect(screen.getByText(/at least one target role/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Companies' })).toHaveAttribute('href', '/companies')
    // No confirm button before the first fetch: there is nothing to review yet.
    expect(screen.queryByRole('button', { name: /Confirm profile/ })).toBeNull()
})

test('after the first fetch the checklist shows the intake summary and confirms the profile (#227)', async () => {
    const profileActions = jest.requireMock('@/lib/profile-actions')
    profileActions.confirmCandidateProfile.mockResolvedValueOnce({ success: false, error: 'The profile changed' })
        .mockResolvedValueOnce({ success: true })
    const latest_pass: PassFunnel = { started_at: '2026-11-24T05:00:00.000Z', kept: 1, stages: [
        { stage: 'dropped', input: 40, reasons: { title: 30 }, output: 10 },
        { stage: 'in_progress', input: 10, reasons: { in_progress: 4 }, output: 6 },
        { stage: 'cut', input: 6, reasons: { requirements: 5, triage: 0, human: 0 }, checks: { location: 5 }, output: 1 }] }
    const steps = { aiClient: true, provider: true, requirements: true, sources: true, triage: false, first_fetch: true, confirmed: false }
    // The count is of every posting in progress, not of the ones the latest pass stored.
    const intake = { latest_pass, in_progress: 1204, last_7_days: { passes: 2, passes_without_intake: 0, since: 'x', stored: 9, stages: [], kept: 0 } }
    // No requirement yet: no button, and the step says why.
    const { unmount } = render(<Onboarding intake={intake} profileVersion={3}
        steps={{ ...steps, requirements: false }} />)
    expect(screen.queryByRole('button', { name: /Confirm profile/ })).toBeNull()
    expect(screen.getByText('Set at least one requirement before you confirm.')).toBeInTheDocument()
    expect(screen.getByText(/at least one requirement, such as/)).toBeInTheDocument()
    unmount()
    // Nor without a provider (#552): fetching needs none, the confirmation does.
    const noProvider = render(<Onboarding intake={intake} profileVersion={3} steps={{ ...steps, provider: false }} />)
    expect(screen.queryByRole('button', { name: /Confirm profile/ })).toBeNull()
    expect(screen.getByText('Choose the AI provider before you confirm.')).toBeInTheDocument()
    expect(screen.getByText(/The worker fetches without one/)).toBeInTheDocument()
    noProvider.unmount()
    render(<Onboarding intake={intake} wouldCut={3} profileVersion={3} steps={steps} />,
        { wrapper: ShownProfileProvider })
    // The latest pass has the drops by the title lists; the 7 days start after them.
    expect(screen.getByRole('table', { name: /^Latest run, started \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/ })).toHaveTextContent('title 30')
    expect(screen.queryByText(/Last 7 days/)).toBeNull()
    expect(screen.getByText('by a requirement 5 (location 5)')).toBeInTheDocument()
    expect(screen.getByText(/let 1,204 posting\(s\) through so far/)).toHaveTextContent(
        'Your current requirements would cut 3 of them for free first.')
    // Before confirmation no requirement cuts, but scope drops do apply (#446).
    expect(screen.getByText(/no requirement cuts one/)).toHaveTextContent(
        'Your title filters and maximum posting age do apply: a posting outside them is dropped, not stored.')
    const button = screen.getByRole('button', { name: 'Confirm profile and start evaluating' })
    fireEvent.click(button)
    expect(await screen.findByRole('alert')).toHaveTextContent('The profile changed')
    // The click confirms the version shown; a refusal re-reads the checklist, so the next
    // click sends the version the user has now been told to review (#469).
    expect(profileActions.confirmCandidateProfile).toHaveBeenLastCalledWith(3)
    expect(refresh).toHaveBeenCalledTimes(1)
    fireEvent.click(button)
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('alert')).toBeNull()
})

// --- the Applications forms: what each keeps when its write is not made (#462) -------------

const stubAnalytics = () => {
    ;(analyticsActions.getKPIs as jest.Mock).mockResolvedValue(appProps.initialKpis)
    for (const read of [analyticsActions.getStatusFlow, analyticsActions.getTimelineData]) {
        ;(read as jest.Mock).mockResolvedValue([])
    }
}
const refusals: Array<[string, () => Promise<any>, string]> = [
    ['a refusal', () => Promise.resolve({ success: false, error: 'already exists (#3)' }), 'already exists (#3)'],
    // Next marks what the server threw with a digest.
    ['a thrown call', () => Promise.reject(Object.assign(new Error('driver text'), { digest: '1' })), 'The change could not be saved'],
]

test.each(refusals)('the add form keeps what was typed after %s, and is cleared by the add', async (_why, answer, message) => {
    stubAnalytics()
    ;(applicationActions.addApplication as jest.Mock).mockReset().mockImplementationOnce(answer).mockResolvedValue({ success: true, data: { id: 5, linked_job_id: 7 } })
    render(<ApplicationsView {...appProps} />)
    const company = screen.getByPlaceholderText('Company Name')
    fireEvent.change(company, { target: { value: 'Acme' } })
    fireEvent.change(screen.getByPlaceholderText('Job Title'), { target: { value: 'Eng' } })
    fireEvent.click(screen.getByRole('button', { name: /Add Application/ }))
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith(message))
    expect(company).toHaveValue('Acme')
    await waitFor(() => expect(screen.getByRole('button', { name: /Add Application/ })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: /Add Application/ }))
    await waitFor(() => expect(company).toHaveValue(''))
})

const openedApp = { id: 3, company_name: 'Acme', job_title: 'Eng', category: 'SWE', application_url: '', date_applied: '2026-01-05', status: 'Applied', notes: 'old',
    last_updated: null, actor: 'web', job_posting: null }
const openEdit = async () => {
    ;(applicationActions.getApplicationHistory as jest.Mock).mockResolvedValue({ success: true, data: [] })
    ;(applicationActions.getApplications as jest.Mock).mockResolvedValue({ data: [openedApp], total: 1 })
    render(<ApplicationsView {...appProps} initialApps={[openedApp]} totalApps={1} />)
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    return within(screen.getByRole('dialog'))
}

test.each(refusals)('the edit form keeps what was typed after %s', async (_why, answer, message) => {
    stubAnalytics()
    ;(applicationActions.getApplication as jest.Mock).mockReset().mockRejectedValue(new Error('down')) // the reload fails too
    ;(applicationActions.updateApplicationDetails as jest.Mock).mockReset().mockImplementationOnce(answer).mockResolvedValue({ success: true })
    const dialog = await openEdit()
    fireEvent.change(dialog.getByPlaceholderText('Job Title'), { target: { value: 'Engineer II' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith(message))
    expect(dialog.getByPlaceholderText('Job Title')).toHaveValue('Engineer II')
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled())
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    expect(await dialog.findByText(/History for Acme — Engineer II/)).toBeInTheDocument()
})

test('after a stale notes edit the form keeps the text, and Cancel then Edit shows the stored notes', async () => {
    stubAnalytics()
    ;(applicationActions.updateApplicationDetails as jest.Mock).mockReset().mockResolvedValue({ success: false, error: 'The notes changed' })
    ;(applicationActions.getApplication as jest.Mock).mockReset().mockResolvedValue({ ...openedApp, notes: 'newer' })
    const dialog = await openEdit()
    fireEvent.change(dialog.getByPlaceholderText('Notes...'), { target: { value: 'mine' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(applicationActions.getApplication).toHaveBeenCalledWith(3))
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled())
    expect(applicationActions.updateApplicationDetails).toHaveBeenCalledWith(3, { notes: 'mine', notes_from: 'old' })
    expect(toast.error).toHaveBeenLastCalledWith('The notes changed')
    expect(dialog.getByPlaceholderText('Notes...')).toHaveValue('mine')
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Edit' }))
    expect(dialog.getByPlaceholderText('Notes...')).toHaveValue('newer')
})

test('a saved date applied reloads the history it moved; another field does not', async () => {
    stubAnalytics()
    ;(applicationActions.updateApplicationDetails as jest.Mock).mockReset().mockResolvedValue({ success: true })
    const dialog = await openEdit()
    const reads = applicationActions.getApplicationHistory as jest.Mock
    reads.mockClear().mockResolvedValue({ success: true, data: [{ id: 1, status: 'Withdrew', timestamp: '2026-01-02T12:00:00.000Z' }] })
    fireEvent.change(dialog.getByPlaceholderText('Job Title'), { target: { value: 'Engineer II' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    fireEvent.click(await dialog.findByRole('button', { name: 'Edit' }))
    expect(reads).not.toHaveBeenCalled()
    fireEvent.change(dialog.getByLabelText('Date applied'), { target: { value: '2026-01-02' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    expect(await dialog.findByText('Withdrew', { selector: 'div' })).toBeInTheDocument()
    expect(applicationActions.updateApplicationDetails).toHaveBeenLastCalledWith(3, { date_applied: '2026-01-02', time_zone: 'America/New_York' })
})

// --- a lost answer, and a read that fails (#464) ------------------------------------------

const UNSURE = 'No answer from the server, so the change may not have been saved. Check the page, then try again.'
const STAYS = { duration: Infinity, closeButton: true }
const charts = () => [analyticsActions.getKPIs, analyticsActions.getStatusFlow, analyticsActions.getTimelineData] as jest.Mock[]
// Each: what a write that got no answer looks like to the page.
const losses: Array<[string, () => Promise<any>]> = [
    ['a dropped call', () => new Promise(() => {})],
    ['a lost connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a page that is not an answer', () => Promise.resolve(undefined)],
]

describe('a write whose answer is lost', () => {
    beforeEach(() => {
        jest.useFakeTimers()
        stubAnalytics()
        ;(toast.error as jest.Mock).mockClear()
        ;(toast.success as jest.Mock).mockClear()
    })
    afterEach(() => { jest.useRealTimers() })
    const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms) })

    test.each(losses)('%s: the add form opens again with what was typed, says it is unsure, and reads the page again', async (_why, lose) => {
        ;(applicationActions.addApplication as jest.Mock).mockReset().mockImplementationOnce(lose)
            .mockResolvedValue({ success: false, error: 'Application for Acme - Eng already exists (#5)' })
        render(<ApplicationsView {...appProps} />)
        const company = screen.getByPlaceholderText('Company Name')
        const button = screen.getByRole('button', { name: /Add Application/ })
        fireEvent.change(company, { target: { value: 'Acme' } })
        fireEvent.change(screen.getByPlaceholderText('Job Title'), { target: { value: 'Eng' } })
        charts().forEach((read) => read.mockClear())
        fireEvent.click(button)
        await pass(ANSWER_MS)
        expect(toast.error).toHaveBeenLastCalledWith(UNSURE, STAYS)
        expect(toast.success).not.toHaveBeenCalled()
        expect(company).toHaveValue('Acme')
        expect(button).toBeEnabled()
        charts().forEach((read) => expect(read).toHaveBeenCalledTimes(1))
        fireEvent.click(button)    // it was stored after all: the server refuses the second
        await pass(0)
        expect(toast.error).toHaveBeenLastCalledWith('Application for Acme - Eng already exists (#5)')
        expect(company).toHaveValue('Acme')
    })

    test.each(losses)('%s: the edit dialog opens again with what was typed, and its history is read again', async (_why, lose) => {
        jest.useRealTimers()
        ;(applicationActions.getApplication as jest.Mock).mockReset().mockReturnValue(new Promise(() => {}))
        ;(applicationActions.updateApplicationDetails as jest.Mock).mockReset().mockImplementationOnce(lose)
        const dialog = await openEdit()
        jest.useFakeTimers()
        ;(applicationActions.getApplicationHistory as jest.Mock).mockClear()
        fireEvent.change(dialog.getByPlaceholderText('Notes...'), { target: { value: 'typed' } })
        fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
        await pass(ANSWER_MS)
        expect(toast.error).toHaveBeenLastCalledWith(UNSURE, STAYS)
        expect(dialog.getByPlaceholderText('Notes...')).toHaveValue('typed')
        expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled()
        expect(applicationActions.getApplicationHistory).toHaveBeenCalledTimes(1)
    })

    // The first save is stored and its answer lost; `reload` is what the page then reads.
    const loseFirstSave = async (reload: () => Promise<any>) => {
        jest.useRealTimers()
        ;(applicationActions.getApplication as jest.Mock).mockReset().mockImplementation(reload)
        ;(applicationActions.updateApplicationDetails as jest.Mock).mockReset()
            .mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({ success: true })
        const dialog = await openEdit()
        const set = (field: 'date' | 'notes' | 'title', value: string) => fireEvent.change(field === 'date' ? dialog.getByLabelText('Date applied')
            : dialog.getByPlaceholderText(field === 'notes' ? 'Notes...' : 'Job Title'), { target: { value } })
        const save = () => fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
        set('date', '2026-01-02')
        set('notes', 'mine')
        save()
        await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith(UNSURE, STAYS))
        await waitFor(() => expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled())
        return { dialog, set, save }
    }
    const reloads: Array<[string, () => Promise<any>]> = [
        ['read again', () => Promise.resolve({ ...openedApp, date_applied: '2026-01-02', notes: 'mine' })],
        ['not read', () => Promise.reject(new Error('down'))],
    ]
    const lastEdit = () => (applicationActions.updateApplicationDetails as jest.Mock).mock.calls.at(-1)
    const zone = { time_zone: 'America/New_York' }

    test.each(reloads)('a save undone after its answer was lost is sent, not taken for no change (application %s)', async (_how, reload) => {
        const { dialog, set, save } = await loseFirstSave(reload)
        set('date', '2026-01-05')
        set('notes', 'old')
        save()
        expect(await dialog.findByRole('button', { name: 'Edit' })).toBeInTheDocument()
        expect(applicationActions.updateApplicationDetails).toHaveBeenCalledTimes(2)
        expect(lastEdit()).toEqual([3, { date_applied: '2026-01-05', notes: 'old', notes_from: ['old', 'mine'], ...zone }])
    })

    test('another field changed as well: the undone ones are sent with it, and a field never touched is not', async () => {
        const { dialog, set, save } = await loseFirstSave(() => Promise.resolve({ ...openedApp, category: 'Others' }))
        set('date', '2026-01-05')
        set('notes', 'mine, and more')
        set('title', 'Engineer II')
        save()
        expect(await dialog.findByRole('button', { name: 'Edit' })).toBeInTheDocument()
        expect(lastEdit()).toEqual([3, { job_title: 'Engineer II', date_applied: '2026-01-05', notes: 'mine, and more', notes_from: ['old', 'mine'], ...zone }])
    })

    test('Cancel and Edit before the application was read again: Save still sends what is unknown', async () => {
        const { dialog, save } = await loseFirstSave(reloads[1][1])
        fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
        fireEvent.click(dialog.getByRole('button', { name: 'Edit' }))
        expect(dialog.getByPlaceholderText('Notes...')).toHaveValue('old')
        save()
        expect(await dialog.findByRole('button', { name: 'Edit' })).toBeInTheDocument()
        expect(lastEdit()).toEqual([3, { date_applied: '2026-01-05', notes: 'old', notes_from: ['old', 'mine'], ...zone }])
        fireEvent.click(dialog.getByRole('button', { name: 'Edit' }))    // answered: nothing is unknown any more
        save()
        expect(applicationActions.updateApplicationDetails).toHaveBeenCalledTimes(2)
    })

    test('an import: the dialog says rows may have been stored, keeps the file, and the page is read again', async () => {
        ;(csvActions.importApplicationsCSV as jest.Mock).mockReset().mockReturnValue(new Promise(() => {}))
        render(<ApplicationsView {...appProps} />)
        fireEvent.click(screen.getByRole('button', { name: /Import CSV/i }))
        const file = new File(['x'], 'apps.csv')
        file.text = async () => 'x'
        fireEvent.drop(screen.getByText(/Drop a CSV here/i).parentElement!, { dataTransfer: { files: [file] } })
        fireEvent.click(screen.getByRole('button', { name: 'Import' }))
        await pass(60_000)    // a large file takes this long
        expect(screen.getByRole('button', { name: 'Importing...' })).toBeDisabled()
        charts().forEach((read) => read.mockClear())
        await pass(120_000)
        expect(screen.getByText(/some rows, or all of them, may have been stored/)).toBeInTheDocument()
        expect(screen.getByText('apps.csv')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Import' })).toBeEnabled()
        charts().forEach((read) => expect(read).toHaveBeenCalledTimes(1))
    })
})

test('a delete and an export the server failed say so, with no driver text', async () => {
    stubAnalytics()
    const failed = Object.assign(new Error('driver text'), { digest: '1' })
    ;(applicationActions.deleteApplication as jest.Mock).mockReset().mockRejectedValue(failed)
    ;(csvActions.exportApplicationsCSV as jest.Mock).mockReset().mockRejectedValue(failed)
    ;(applicationActions.getApplications as jest.Mock).mockResolvedValue({ data: [openedApp], total: 1 })
    const ask = jest.spyOn(window, 'confirm').mockReturnValue(true)
    render(<ApplicationsView {...appProps} initialApps={[openedApp]} totalApps={1} />)
    fireEvent.click(screen.getByTitle('Delete'))
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('The change could not be saved'))
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/i }))
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('The applications could not be exported'))
    ask.mockRestore()
})

test('a chart the page could not read says so; the others are shown', () => {
    const { unmount } = render(<ApplicationsView {...appProps} initialTimeline={null} initialStatusFlow={null} />)
    expect(screen.getAllByText('This chart could not be loaded.')).toHaveLength(2)
    expect(screen.queryByTestId('heatmap')).toBeNull()
    expect(screen.queryByTestId('sankey')).toBeNull()
    unmount()
    render(<ApplicationsView {...appProps} />)
    expect(screen.queryByText('This chart could not be loaded.')).toBeNull()
})

test('a failed load of the list is not "No results", and Load again recovers', async () => {
    stubAnalytics()
    ;(applicationActions.getApplications as jest.Mock).mockReset().mockRejectedValueOnce(new Error('down')).mockResolvedValue({ data: [openedApp], total: 1 })
    render(<ApplicationsView {...appProps} />)
    fireEvent.change(screen.getByPlaceholderText(/Search companies/), { target: { value: 'ac' } })
    expect(await screen.findByText('The applications could not be loaded.')).toBeInTheDocument()
    expect(screen.queryByText('No results.')).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent('the table may be out of date')
    ;(analyticsActions.getTimelineData as jest.Mock).mockRejectedValueOnce(new Error('down'))
    fireEvent.click(screen.getByRole('button', { name: 'Load again' }))
    expect(await screen.findByText('Acme')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The figures, charts and category filter could not be loaded'))
    expect(screen.getByRole('alert')).not.toHaveTextContent('the table')
    fireEvent.click(screen.getByRole('button', { name: 'Load again' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
})

test('a page that could not be loaded keeps its rows and its number, and an older answer never replaces a newer one', async () => {
    stubAnalytics()
    const slow = deferred<any>()
    const row = (id: number, company_name: string) => ({ ...openedApp, id, company_name })
    const reads = applicationActions.getApplications as jest.Mock
    reads.mockReset().mockResolvedValue({ data: [row(1, 'One')], total: 30 })
    render(<ApplicationsView {...appProps} initialApps={[row(1, 'One')]} totalApps={30} />)
    reads.mockRejectedValueOnce(new Error('down'))
    fireEvent.click(screen.getByRole('button', { name: 'Page 2' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('the table may be out of date')
    expect(screen.getByText('One')).toBeInTheDocument()
    expect(screen.getByText(/Showing 1.10 of 30/)).toBeInTheDocument()
    reads.mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ data: [row(3, 'Three')], total: 30 })
    fireEvent.click(screen.getByRole('button', { name: 'Page 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Page 3' }))
    expect(await screen.findByText('Three')).toBeInTheDocument()
    await act(async () => { slow.resolve({ data: [row(2, 'Two')], total: 30 }) })
    expect(screen.getByText('Three')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
})

describe('paging', () => {
    const row = (id: number) => ({ ...openedApp, id, company_name: `Company ${id}` })
    const reads = applicationActions.getApplications as jest.Mock
    const pageRead = () => reads.mock.calls.at(-1)![0].page
    const current = () => document.querySelector('[aria-current="page"]')!.textContent
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
    // Every read from here on is answered by hand, in any order.
    const open = async () => {
        stubAnalytics()
        render(<ApplicationsView {...appProps} initialApps={[row(1)]} totalApps={35} />)
        const asked: Array<ReturnType<typeof deferred<any>>> = []
        reads.mockReset().mockImplementation(() => { asked.push(deferred<any>()); return asked.at(-1)!.promise })
        const give = (i: number, id: number | null, total = 35) => act(async () => { asked[i].resolve({ data: id === null ? [] : [row(id)], total }) })
        const fail = (i: number) => act(async () => { asked[i].reject(new Error('down')) })
        return { give, fail }
    }

    test('two quick clicks on Next go two pages on; the label keeps to the rows shown until theirs arrive', async () => {
        const { give } = await open()
        click('Next page')
        click('Next page')
        expect([pageRead(), current()]).toEqual([2, '3'])
        expect(screen.getByText('Company 1')).toBeInTheDocument()
        expect(screen.getByText(/Showing 1.10 of 35/)).toBeInTheDocument()
        await give(0, 2)    // the page passed on the way is not shown
        expect(screen.queryByText('Company 2')).toBeNull()
        await give(1, 3)
        expect(screen.getByText('Company 3')).toBeInTheDocument()
        expect(screen.getByText(/Showing 21.30 of 35/)).toBeInTheDocument()
        click('Next page')
        expect([pageRead(), current()]).toEqual([3, '4'])
        expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled()    // the last page, at once
        click('Previous page')
        click('Previous page')
        expect([pageRead(), current()]).toEqual([1, '2'])
        await give(4, 2)
        expect(screen.getByText(/Showing 11.20 of 35/)).toBeInTheDocument()
    })

    test('a page that cannot be read gives the paging back to the rows shown', async () => {
        const { give, fail } = await open()
        click('Next page')
        click('Next page')
        await fail(0)
        expect(screen.queryByRole('alert')).toBeNull()    // only the last one counts
        await fail(1)
        expect(screen.getByRole('alert')).toHaveTextContent('the table may be out of date')
        expect(current()).toBe('1')
        expect(screen.getByText(/Showing 1.10 of 35/)).toBeInTheDocument()
        click('Next page')
        expect(pageRead()).toBe(1)
        await give(2, 2)
        expect(screen.getByText('Company 2')).toBeInTheDocument()
        expect(current()).toBe('2')
        expect(screen.queryByRole('alert')).toBeNull()
    })

    test('a filter change during a page read goes to the first page of the new filter; Load again asks for it', async () => {
        const { give, fail } = await open()
        click('Next page')
        fireEvent.change(screen.getByPlaceholderText(/Search companies/), { target: { value: 'co' } })
        await waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
        expect(reads).toHaveBeenLastCalledWith(expect.objectContaining({ page: 0, search: 'co' }))
        expect(current()).toBe('1')
        await give(0, 2)
        expect(screen.getByText('Company 1')).toBeInTheDocument()
        await fail(1)
        click('Load again')
        expect(reads).toHaveBeenLastCalledWith(expect.objectContaining({ page: 0, search: 'co' }))
        await give(2, 7, 12)
        expect(screen.getByText('Company 7')).toBeInTheDocument()
        expect(screen.getByText(/Showing 1.10 of 12/)).toBeInTheDocument()
    })

    test('the page after the last one, as when its only row was deleted, loads the last page', async () => {
        const { give } = await open()
        ;(applicationActions.deleteApplication as jest.Mock).mockReset().mockResolvedValue({ success: true })
        const ask = jest.spyOn(window, 'confirm').mockReturnValue(true)
        click('Last page')
        await give(0, 4, 31)
        expect(screen.getByText(/Showing 31.31 of 31/)).toBeInTheDocument()
        fireEvent.click(screen.getByTitle('Delete'))
        await waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
        await give(1, null, 30)
        expect(screen.queryByText('No results.')).toBeNull()    // not the empty page, also while the last one loads
        expect([pageRead(), reads.mock.calls.length]).toEqual([2, 3])
        await give(2, 3, 30)
        expect(screen.getByText('Company 3')).toBeInTheDocument()
        expect(screen.getByText(/Showing 21.30 of 30/)).toBeInTheDocument()
        expect(current()).toBe('3')
        click('Previous page')
        expect(pageRead()).toBe(1)
        ask.mockRestore()
    })

    test('a filter change while a page past the end is replaced wins, and the other rows are not read', async () => {
        const { give } = await open()
        click('Last page')
        fireEvent.change(screen.getByPlaceholderText(/Search companies/), { target: { value: 'co' } })
        await waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
        await give(0, null, 5)
        expect(reads).toHaveBeenCalledTimes(2)
        await give(1, null, 0)
        expect(screen.getByText('No results.')).toBeInTheDocument()
        expect(screen.queryByRole('alert')).toBeNull()
    })
})

test('a write made elsewhere is read when it ends: before the page is shown, after it, or failed; its own is read once', async () => {
    stubAnalytics()
    const reads = (applicationActions.getApplications as jest.Mock).mockReset().mockResolvedValue({ data: [openedApp], total: 1 })
    const settle = () => act(async () => {})
    const early = deferred<any>(), late = deferred<any>(), lost = deferred<any>()
    for (const { promise } of [early, late, lost]) applicationWrite(promise).catch(() => {})
    await act(async () => { early.resolve({}) })
    const { unmount } = render(<ApplicationsView {...appProps} initialApps={[openedApp]} totalApps={1} />)
    await settle()
    expect(reads).toHaveBeenCalledTimes(1)
    await act(async () => { late.resolve({}) })
    expect(reads).toHaveBeenCalledTimes(2)
    await act(async () => { lost.reject(new TypeError('Failed to fetch')) })
    expect(reads).toHaveBeenCalledTimes(3)

    ;(applicationActions.updateApplicationStatus as jest.Mock).mockResolvedValue({ success: false, error: 'no' })
    fireEvent.change(document.querySelector('td select')!, { target: { value: 'Offer' } })
    await settle()
    expect(reads).toHaveBeenCalledTimes(3)    // this page's own write: it decides what to read
    unmount()
    render(<ApplicationsView {...appProps} initialApps={[openedApp]} totalApps={1} />)
    await settle()
    expect(reads).toHaveBeenCalledTimes(3)
})

test('a page just rendered is not read again; one that Back brings back as it was is', async () => {
    stubAnalytics()
    const reads = applicationActions.getApplications as jest.Mock
    reads.mockReset().mockResolvedValue({ data: [{ ...openedApp, company_name: 'Added since' }], total: 1 })
    charts().forEach((read) => read.mockClear())
    const page = <ApplicationsView {...appProps} initialApps={[openedApp]} totalApps={1} />
    const { unmount } = render(page)
    await act(() => new Promise((r) => setTimeout(r, 400)))
    for (const read of [reads, ...charts()]) expect(read).not.toHaveBeenCalled()
    unmount()
    render(page)
    expect(await screen.findByText('Added since')).toBeInTheDocument()
    for (const read of [reads, ...charts()]) expect(read).toHaveBeenCalledTimes(1)
})

test("a history that answers late is not shown under another application", async () => {
    stubAnalytics()
    const late = deferred<any>()
    const other = { ...openedApp, id: 4, company_name: 'Beta' }
    ;(applicationActions.getApplications as jest.Mock).mockReset().mockResolvedValue({ data: [openedApp, other], total: 2 })
    ;(applicationActions.getApplicationHistory as jest.Mock).mockReset().mockReturnValueOnce(late.promise)
        .mockResolvedValue({ success: true, data: [{ id: 1, status: 'Withdrew', timestamp: '2026-01-02T12:00:00.000Z' }] })
    render(<ApplicationsView {...appProps} initialApps={[openedApp, other]} totalApps={2} />)
    const [first, second] = screen.getAllByRole('button', { name: 'Details' })
    fireEvent.click(first)
    fireEvent.click(second)
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByText(/History for Beta/)).toBeInTheDocument()
    await act(async () => { late.resolve({ success: true, data: [{ id: 2, status: 'Offer', timestamp: '2026-01-03T12:00:00.000Z' }] }) })
    expect(dialog.getByText('Withdrew', { selector: 'div' })).toBeInTheDocument()
    expect(dialog.queryByText('Offer', { selector: 'div' })).toBeNull()
})
