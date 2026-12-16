'use client'

import { useCallback, useRef, useState } from 'react'
import { getApplication, getApplications, addApplication, updateApplicationStatus, deleteApplication, getApplicationHistory, deleteHistoryItem, updateApplicationDetails } from '@/lib/application-actions'
import { getLinkSuggestions, unlinkApplication } from '@/lib/link-actions'
import { getKPIs, getStatusFlow, getTimelineData, getCategoryData } from '@/lib/analytics-actions'
import { exportApplicationsCSV, importApplicationsCSV } from '@/lib/csv-actions'
import { todayISO } from '@/lib/utils'
import { ApplicationsTab } from './ApplicationsTab'
import { KPIGrid } from './KPIGrid'
import { StatusHistoryModal, type ApplicationEdit } from './StatusHistoryModal'
import { ImportCSVDialog } from './ImportCSVDialog'
import { LinkPostingsDialog } from './LinkPostingsDialog'
import { Button } from '@/components/ui/button'
import { Download, Link2, Upload } from 'lucide-react'
import { toast } from 'sonner'

interface ApplicationsViewProps {
    initialApps: any[]
    initialKpis: any
    totalApps: number
    initialStatusFlow: any[]
    initialTimeline: any[]
    initialCategories: any[]
    categoryOptions: string[]
}

// The history read throws on a database failure (its text is not shown); say so instead.
const loadHistory = (id: number) => getApplicationHistory(id)
    .catch(() => ({ success: false as const, data: undefined, error: 'Could not load the status history' }))
// A write action throws only when it fails unexpectedly (a refusal is {success:false}).
const writeFailed = () => ({ success: false as const, data: undefined, error: 'The change could not be saved' })

// The /applications page: KPIs, CSV import/export, the table, form and charts.
export function ApplicationsView({
    initialApps,
    initialKpis,
    totalApps,
    initialStatusFlow,
    initialTimeline,
    initialCategories,
    categoryOptions,
}: ApplicationsViewProps) {
    const [apps, setApps] = useState(initialApps)
    const [kpis, setKpis] = useState(initialKpis)
    const [total, setTotal] = useState(totalApps)
    const [page, setPage] = useState(0)
    const [filters, setFilters] = useState({})
    const [statusFlow, setStatusFlow] = useState(initialStatusFlow)
    const [timeline, setTimeline] = useState(initialTimeline)
    const [categories, setCategories] = useState(initialCategories)
    const [selectedApp, setSelectedApp] = useState<any>(null)
    const [historyData, setHistoryData] = useState<any[]>([])
    const openId = useRef<number | null>(null)
    openId.current = selectedApp?.id ?? null
    const [isHistoryOpen, setIsHistoryOpen] = useState(false)
    const [importDialogOpen, setImportDialogOpen] = useState(false)
    // Link to postings (#241): one application, or 'all' unlinked ones.
    const [linking, setLinking] = useState<number | 'all' | null>(null)

    // Light refresh: apps + KPIs + status flow only. A status edit can't move
    // date_applied or category, so re-fetching the timeline/category charts on
    // a status-only mutation would be pure waste — use this from handlers that
    // only touch status/history.
    const refreshStatusData = async () => {
        const { data, total } = await getApplications({ page, size: 10, ...filters })
        setApps(data)
        setTotal(total)

        const newKpis = await getKPIs()
        setKpis(newKpis)

        const flowRes = await getStatusFlow()
        if (flowRes.data) setStatusFlow(flowRes.data)
    }

    // Full refresh: the light core plus the timeline/category charts. Use this
    // from handlers that can change date_applied, category, or row count.
    const refreshData = async () => {
        await refreshStatusData()

        const [timeRes, catRes] = await Promise.all([
            getTimelineData(),
            getCategoryData(),
        ])
        if (timeRes.data) setTimeline(timeRes.data)
        if (catRes.data) setCategories(catRes.data)
    }

    const handleFilterChange = useCallback(async (newFilters: any) => {
        setFilters(newFilters)
        setPage(0)
        const { data, total } = await getApplications({ page: 0, size: 10, ...newFilters })
        setApps(data)
        setTotal(total)
    }, [])

    const handlePageChange = async (newPage: number) => {
        setPage(newPage)
        const { data, total } = await getApplications({ page: newPage, size: 10, ...filters })
        setApps(data)
        setTotal(total)
    }

    // Answers whether it was added, so the form is cleared only then.
    const handleAddApplication = async (data: any) => {
        const result = await addApplication(data).catch(writeFailed)
        if (result.success) {
            const linkedTo = result.data!.linked_job_id
            toast.success(`Added ${data.company_name} — ${data.job_title}${linkedTo == null ? '' : `, linked to posting ${linkedTo} (same URL)`}`)
            refreshData()
            if (linkedTo == null) offerLinks(result.data!.id)
        } else {
            toast.error(result.error)
        }
        return result.success
    }

    // A failed lookup is not a failed add: the row keeps its Link button.
    const offerLinks = async (id: number) => {
        const found = await getLinkSuggestions({ applicationId: id }).catch(() => null)
        if (found?.success && found.data.some((s) => s.suggestions.length > 0)) setLinking(id)
    }

    const handleUnlink = async (id: number) => {
        const result = await unlinkApplication(id).catch(writeFailed)
        if (result.success) {
            toast.success(`Unlinked from posting ${result.data!.job_id}`)
            refreshData()
        } else {
            toast.error(result.error)
        }
    }

    // A backdated change is recorded but stays behind a later history row (#243).
    const statusToast = (data?: { status: string; recorded: string }) => {
        if (data && data.status !== data.recorded) {
            toast.info(`Recorded ${data.recorded}; status stays ${data.status} (a later change is newer)`)
        } else {
            toast.success('Status updated')
        }
    }

    const handleStatusChange = async (id: number, newStatus: string) => {
        const result = await updateApplicationStatus(id, newStatus).catch(writeFailed)
        if (result.success) {
            statusToast(result.data)
            refreshStatusData()
        } else {
            toast.error(result.error)
        }
    }

    const handleDeleteApplication = async (id: number) => {
        if (confirm('Are you sure you want to delete this application?')) {
            const result = await deleteApplication(id)
            if (result.success) {
                toast.success('Application deleted')
                refreshData()
            } else {
                toast.error(result.error)
            }
        }
    }

    const handleViewHistory = async (id: number) => {
        const app = apps.find((a: any) => a.id === id)
        if (app) {
            setSelectedApp(app)
            const result = await loadHistory(id)
            if (result.success) {
                setHistoryData(result.data ?? [])
                setIsHistoryOpen(true)
            } else {
                toast.error(result.error)
            }
        }
    }

    const handleAddStatus = async (data: { status: string; date: string }) => {
        if (selectedApp) {
            // Today's date (the modal default) is sent as no date, so it is stamped now and
            // orders against other same-day changes; the server's "today" may be another zone's.
            const date = data.date === todayISO() ? undefined : data.date
            const result = await updateApplicationStatus(selectedApp.id, data.status, date).catch(writeFailed)
            if (result.success) {
                statusToast(result.data)
                const historyResult = await loadHistory(selectedApp.id)
                if (historyResult.success) setHistoryData(historyResult.data ?? [])
                refreshStatusData()
            } else {
                toast.error(result.error)
            }
        }
    }

    const handleDeleteHistory = async (historyId: number) => {
        const result = await deleteHistoryItem(historyId)
        if (result.success) {
            toast.success('History entry deleted')
            const historyResult = await loadHistory(selectedApp.id)
            if (historyResult.success) setHistoryData(historyResult.data ?? [])
            refreshStatusData()
        } else {
            toast.error(result.error)
        }
    }

    // Answers whether it was saved, so the dialog leaves edit mode only then.
    const handleEditApplication = async (id: number, data: ApplicationEdit) => {
        const result = await updateApplicationDetails(id, data).catch(writeFailed)
        // The dialog may show another application by the time this answers.
        const show = (row: object) => setSelectedApp((app: any) => (app?.id === id ? { ...app, ...row } : app))
        if (result.success) {
            toast.success('Application updated')
            const { notes_from: _, ...changes } = data
            show(changes)
            refreshData()
            // A new date applied moves the first history row.
            if (changes.date_applied !== undefined) {
                const history = await loadHistory(id)
                if (history.success && openId.current === id) setHistoryData(history.data ?? [])
            }
        } else {
            toast.error(result.error)
            // What is stored may be newer than this page: the next edit starts from it.
            const row = await getApplication(id).catch(() => null)
            if (row) {
                show(row)
                refreshStatusData().catch(() => {})
            }
        }
        return result.success
    }

    const handleExportCSV = async () => {
        const result = await exportApplicationsCSV()
        if (!result.success || !result.csv) {
            toast.error(result.error || 'Export failed')
            return
        }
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
        const result = await importApplicationsCSV(text)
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
        refreshData().catch(() => toast.error('Could not refresh the applications'))
        return { errors, warnings, stopped: result.success ? undefined : result.error }
    }

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <KPIGrid stats={kpis} />
                <div className="ml-auto flex gap-2">
                    <Button variant="outline" size="sm" title="Link applications to postings" onClick={() => setLinking('all')}>
                        <Link2 className="mr-1.5 h-4 w-4" /> Link postings
                    </Button>
                    <Button variant="outline" size="sm" title="Export CSV" aria-label="Export CSV" onClick={handleExportCSV}>
                        <Download className="mr-1.5 h-4 w-4" /> Export
                    </Button>
                    <Button variant="outline" size="sm" title="Import CSV" aria-label="Import CSV" onClick={() => setImportDialogOpen(true)}>
                        <Upload className="mr-1.5 h-4 w-4" /> Import
                    </Button>
                </div>
            </div>
            <ApplicationsTab
                apps={apps}
                categoryOptions={categoryOptions}
                total={total}
                page={page}
                timeline={timeline}
                categories={categories}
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
                onLinked={refreshStatusData}
            />

            <ImportCSVDialog
                open={importDialogOpen}
                onOpenChange={setImportDialogOpen}
                onImport={handleImportCSV}
            />
        </div>
    )
}
