'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { getApplication, getApplications, addApplication, updateApplicationStatus, deleteApplication, getApplicationHistory, deleteHistoryItem, updateApplicationDetails, type ApplicationRow, type HistoryRow } from '@/lib/application-actions'
import { getLinkSuggestions, unlinkApplication } from '@/lib/link-actions'
import { getKPIs, getStatusFlow, getTimelineData, type KPIs, type StatusFlow, type TimelineData } from '@/lib/analytics-actions'
import { getCategoriesInUse } from '@/lib/category-actions'
import { exportApplicationsCSV, importApplicationsCSV } from '@/lib/csv-actions'
import { applicationWrite, followApplicationWrites } from '@/lib/application-writes'
import { answer, tellWriteFailed } from '@/lib/answer'
import { todayISO } from '@/lib/utils'
import type { NewApplication } from './AddApplicationForm'
import type { ApplicationFilters } from './ApplicationTable'
import { ApplicationsTab } from './ApplicationsTab'
import { KPIGrid } from './KPIGrid'
import { StatusHistoryModal, type ApplicationEdit, type EditResult } from './StatusHistoryModal'
import { ImportCSVDialog } from './ImportCSVDialog'
import { LinkPostingsDialog } from './LinkPostingsDialog'
import { Button } from '@/components/ui/button'
import { Download, Link2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { PageHeader } from './PageHeader'

interface ApplicationsViewProps {
    initialApps: ApplicationRow[]
    initialKpis: KPIs
    totalApps: number
    // Null: the page could not read that chart.
    initialStatusFlow: StatusFlow | null
    initialTimeline: TimelineData | null
    categoryOptions: string[]
    initialCategoriesInUse: string[]
}

const PAGE_SIZE = 10

// The renderings of this page shown so far, by their rows. Back and Forward bring one back as it
// was rendered, without what was written since.
const shownBefore = new WeakSet<ApplicationRow[]>()

// Importing the largest file the server takes (1 MB, 20,000 short rows) runs for 40 seconds.
const IMPORT_ANSWER_MS = 180_000

// The /applications page: KPIs, CSV import/export, the table, form and charts.
export function ApplicationsView({
    initialApps,
    initialKpis,
    totalApps,
    initialStatusFlow,
    initialTimeline,
    categoryOptions,
    initialCategoriesInUse,
}: ApplicationsViewProps) {
    const [apps, setApps] = useState(initialApps)
    const [kpis, setKpis] = useState(initialKpis)
    const [total, setTotal] = useState(totalApps)
    // The page of the rows shown, and the one asked for: that moves at the click, so that the
    // next click goes on from it.
    const [page, setPage] = useState(0)
    const [targetPage, setTargetPage] = useState(0)
    const [statusFlow, setStatusFlow] = useState(initialStatusFlow)
    const [timeline, setTimeline] = useState(initialTimeline)
    const [categoriesInUse, setCategoriesInUse] = useState(initialCategoriesInUse)
    const [selectedApp, setSelectedApp] = useState<ApplicationRow | null>(null)
    const [historyData, setHistoryData] = useState<HistoryRow[]>([])
    const openId = useRef<number | null>(null)
    openId.current = selectedApp?.id ?? null
    const [isHistoryOpen, setIsHistoryOpen] = useState(false)
    const [importDialogOpen, setImportDialogOpen] = useState(false)
    // Link to postings (#241): one application, or 'all' unlinked ones.
    const [linking, setLinking] = useState<number | 'all' | null>(null)

    // What the last load of the table, or of the figures, the charts and the category filter's
    // list, could not read. The page
    // then keeps what it had and says so: old rows are not passed off as the answer.
    const [failed, setFailed] = useState({ list: false, charts: false })
    const loads = useRef({ list: 0, charts: 0 })
    // What the table asked for last, and what the rows shown were read with.
    const query = useRef<{ page: number; filters: ApplicationFilters }>({ page: 0, filters: {} })
    const shown = useRef(query.current)

    // One load of one part of the page. The last one started decides what is shown.
    const load = useCallback(async (part: 'list' | 'charts', read: () => Promise<() => void>, undo?: () => void) => {
        const mine = ++loads.current[part]
        const show = await read().catch(() => null)
        if (mine !== loads.current[part]) return
        if (show) show()
        else undo?.()
        setFailed((f) => ({ ...f, [part]: !show }))
    }, [])

    const loadList = useCallback(() => {
        const asked = query.current
        return load('list', async () => {
            for (let page = asked.page; ;) {
                const { data, total } = await answer(getApplications({ page, size: PAGE_SIZE, ...asked.filters }))
                const last = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1)
                // A page past the end, as after its only row was deleted: the last page instead.
                if (page > last && query.current === asked) { page = last; continue }
                return () => {
                    query.current = shown.current = { ...asked, page }
                    setApps(data)
                    setTotal(total)
                    setPage(page)
                    setTargetPage(page)
                }
            }
        }, () => {
            // The paging goes back to the rows shown. Not under another filter, whose pages
            // they are not: "Load again" then asks for the new filter's.
            if (shown.current.filters !== asked.filters) return
            query.current = shown.current
            setTargetPage(shown.current.page)
        })
    }, [load])

    // After every write, also one whose answer was lost: the server runs a page's actions in
    // order, so this shows what the write stored.
    const refreshData = useCallback(() => Promise.all([loadList(), load('charts', async () => {
        const [newKpis, flow, time, inUse] = await Promise.all([
            answer(getKPIs()), answer(getStatusFlow()), answer(getTimelineData()), answer(getCategoriesInUse())])
        return () => { setKpis(newKpis); setStatusFlow(flow); setTimeline(time); setCategoriesInUse(inUse) }
    })]), [load, loadList])

    // A page just rendered is not read again, unless the browser's history brought it back or a
    // write made elsewhere ended meanwhile. One that ends later is read when it does.
    useEffect(() => {
        const { missed, stop } = followApplicationWrites(refreshData)
        if (missed || shownBefore.has(initialApps)) refreshData()
        shownBefore.add(initialApps)
        return stop
    }, [initialApps, refreshData])

    const handleFilterChange = useCallback(async (filters: ApplicationFilters) => {
        query.current = { page: 0, filters }
        setTargetPage(0)
        await loadList()
    }, [loadList])

    const handlePageChange = async (newPage: number) => {
        query.current = { ...query.current, page: newPage }
        setTargetPage(newPage)
        await loadList()
    }

    // A write's result, or null after saying why it was not made. When its answer was lost it
    // may have been made, so the page is read again.
    const write = async <T extends { success: boolean; error?: string }>(call: Promise<T>, onLost?: () => void) => {
        try {
            const result = await answer(applicationWrite(call))
            if (result.success) return result as T & { success: true }
            toast.error(result.error)
        } catch (error) {
            if (tellWriteFailed(error)) {
                refreshData()
                onLost?.()
            }
        }
        return null
    }

    // The status history of the open application. A failed load keeps the rows shown.
    const reloadHistory = async (id: number) => {
        const history = await answer(getApplicationHistory(id)).catch(() => null)
        if (openId.current !== id) return false
        if (history) setHistoryData(history.data)
        else toast.error('Could not load the status history')
        return !!history
    }

    // Answers whether it was added, so the form is cleared only then.
    const handleAddApplication = async (data: NewApplication) => {
        const result = await write(addApplication(data))
        if (!result) return false
        const linkedTo = result.data!.linked_job_id
        toast.success(`Added ${data.company_name} — ${data.job_title}${linkedTo == null ? '' : `, linked to posting ${linkedTo} (same URL)`}`)
        refreshData()
        if (linkedTo == null) offerLinks(result.data!.id)
        return true
    }

    // A failed lookup is not a failed add: the row keeps its Link button.
    const offerLinks = async (id: number) => {
        const found = await getLinkSuggestions({ applicationId: id }).catch(() => null)
        if (found?.success && found.data.some((s) => s.suggestions.length > 0)) setLinking(id)
    }

    const handleUnlink = async (id: number) => {
        const result = await write(unlinkApplication(id))
        if (!result) return
        toast.success(`Unlinked from posting ${result.data!.job_id}`)
        refreshData()
    }

    // A backdated change is recorded but stays behind a later history row (#243).
    const statusToast = (data?: { status: string; recorded: string }) => {
        if (data && data.status !== data.recorded) {
            toast.info(`Recorded ${data.recorded}; status stays ${data.status} (a later change is newer)`)
        } else {
            toast.success('Status updated')
        }
    }

    // The day of a status stamped now is the one this page shows, in its own time zone.
    const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

    const handleStatusChange = async (id: number, newStatus: string) => {
        const result = await write(updateApplicationStatus(id, newStatus, undefined, 'web', timeZone()))
        if (!result) return
        statusToast(result.data)
        refreshData()
    }

    const handleDeleteApplication = async (id: number) => {
        if (!confirm('Are you sure you want to delete this application?')) return
        if (!(await write(deleteApplication(id)))) return
        toast.success('Application deleted')
        refreshData()
    }

    const handleViewHistory = async (id: number) => {
        const app = apps.find((a) => a.id === id)
        if (app) {
            setSelectedApp(app)
            openId.current = id
            if (await reloadHistory(id)) setIsHistoryOpen(true)
        }
    }

    const handleAddStatus = async (data: { status: string; date: string }) => {
        if (!selectedApp) return
        const { id } = selectedApp
        // Today's date (the modal default) is sent as no date, so it is stamped now and
        // orders against other same-day changes; the server's "today" may be another zone's.
        const date = data.date === todayISO() ? undefined : data.date
        const result = await write(updateApplicationStatus(id, data.status, date, 'web', timeZone()), () => reloadHistory(id))
        if (!result) return
        statusToast(result.data)
        reloadHistory(id)
        refreshData()
    }

    const handleDeleteHistory = async (historyId: number) => {
        if (!selectedApp) return
        const { id } = selectedApp
        if (!(await write(deleteHistoryItem(historyId), () => reloadHistory(id)))) return
        toast.success('History entry deleted')
        reloadHistory(id)
        refreshData()
    }

    // Answers what is known, so the dialog leaves edit mode only when it was saved.
    const handleEditApplication = async (id: number, data: ApplicationEdit): Promise<EditResult> => {
        const edit = data.date_applied === undefined ? data : { ...data, time_zone: timeZone() }
        let lost = false
        const result = await write(updateApplicationDetails(id, edit), () => { lost = true })
        // The dialog may show another application by the time this answers.
        const show = (row: Partial<ApplicationRow>) => setSelectedApp((app) => (app?.id === id ? { ...app, ...row } : app))
        if (result) {
            toast.success('Application updated')
            const { notes_from: _, ...changes } = data
            show(changes)
            refreshData()
            // A new date applied moves the first history row.
            if (changes.date_applied !== undefined) reloadHistory(id)
            return 'saved'
        }
        // What is stored may be newer than this page: the next edit starts from it.
        const reload = answer(getApplication(id)).then((row) => { if (row) show(row) }).catch(() => {})
        if (lost) {
            reloadHistory(id)    // and the form opens now: it was locked long enough
        } else {
            await reload
            refreshData()
        }
        return lost ? 'unknown' : 'not saved'
    }

    const handleExportCSV = async () => {
        const result = await answer(exportApplicationsCSV()).catch(() => null)
        if (!result) return toast.error('The applications could not be exported')
        const blob = new Blob([result.csv], { type: 'text/csv;charset=utf-8;' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `applications-${todayISO()}.csv`
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        URL.revokeObjectURL(url)
        toast.success(`Exported ${result.count} application${result.count === 1 ? '' : 's'}`)
    }

    // Null when nothing was imported (a refused file); else what ImportCSVDialog lists.
    const handleImportCSV = async (text: string) => {
        const result = await answer(applicationWrite(importApplicationsCSV(text)), IMPORT_ANSWER_MS).catch(() => null)
        if (!result) {
            refreshData()
            return { errors: [], warnings: [], stopped: 'No answer from the server: some rows, or all of them, may have been stored. ' +
                'Import the same file again to add the rest. Rows stored already are skipped, and a warning about one of them is not repeated.' }
        }
        if (result.added === undefined) {
            toast.error(result.error || 'Import failed')
            return null
        }

        const added = result.added
        const skipped = result.skipped ?? 0
        const errors = result.errors ?? []
        const warnings = result.warnings ?? []
        const parts = [`${added} added`]
        if (result.linked) parts.push(`${result.linked} linked to a posting by URL`)
        if (skipped > 0) parts.push(`${skipped} skipped`)
        if (errors.length > 0) parts.push(`${errors.length} error${errors.length === 1 ? '' : 's'}`)
        if (warnings.length > 0) parts.push(`${warnings.length} warning${warnings.length === 1 ? '' : 's'}`)
        // Stopped by a database error: earlier rows are stored, so report and refresh as well.
        if (result.success) toast.success(`Import complete: ${parts.join(', ')}`)
        else toast.error(`Import stopped: ${parts.join(', ')}`)
        refreshData()
        return { errors, warnings, stopped: result.success ? undefined : result.error }
    }

    return (
        <div className="space-y-6">
            <PageHeader title="Applications" actions={<>
                <Button variant="outline" size="sm" title="Link applications to postings" onClick={() => setLinking('all')}>
                    <Link2 className="mr-1.5 h-4 w-4" /> Link postings
                </Button>
                <Button variant="outline" size="sm" title="Export CSV" aria-label="Export CSV" onClick={handleExportCSV}>
                    <Download className="mr-1.5 h-4 w-4" /> Export
                </Button>
                <Button variant="outline" size="sm" title="Import CSV" aria-label="Import CSV" onClick={() => setImportDialogOpen(true)}>
                    <Upload className="mr-1.5 h-4 w-4" /> Import
                </Button>
            </>}>
                Every application you sent, whether you or your AI recorded it.
            </PageHeader>
            <KPIGrid stats={kpis} />
            {(failed.list || failed.charts) && (
                <div role="alert" className="flex items-center justify-between gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
                    <p>
                        {failed.list && 'The applications could not be loaded: the table may be out of date, or not match its filters. '}
                        {failed.charts && 'The figures, charts and category filter could not be loaded: they may be out of date.'}
                    </p>
                    <Button variant="outline" size="sm" onClick={refreshData}>Load again</Button>
                </div>
            )}
            <ApplicationsTab
                apps={apps}
                appsFailed={failed.list}
                categoryOptions={categoryOptions}
                categoriesInUse={categoriesInUse}
                total={total}
                page={page}
                targetPage={targetPage}
                timeline={timeline}
                statusFlow={statusFlow}
                onAddApplication={handleAddApplication}
                onPageChange={handlePageChange}
                onFilterChange={handleFilterChange}
                onStatusChange={handleStatusChange}
                onDelete={handleDeleteApplication}
                onHistory={handleViewHistory}
                onLink={setLinking}
                onUnlink={handleUnlink}
            />

            {selectedApp && (
                <StatusHistoryModal
                    isOpen={isHistoryOpen}
                    onClose={() => {
                        setIsHistoryOpen(false)
                        setSelectedApp(null)
                    }}
                    categories={categoryOptions}
                    application={selectedApp}
                    history={historyData}
                    onAddStatus={handleAddStatus}
                    onDeleteHistory={handleDeleteHistory}
                    onEditApplication={handleEditApplication}
                />
            )}

            <LinkPostingsDialog
                open={linking !== null}
                applicationId={typeof linking === 'number' ? linking : null}
                onClose={() => setLinking(null)}
                onLinked={refreshData}
            />

            <ImportCSVDialog
                open={importDialogOpen}
                onOpenChange={setImportDialogOpen}
                onImport={handleImportCSV}
            />
        </div>
    )
}
