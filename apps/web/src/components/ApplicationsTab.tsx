'use client'

import { AddApplicationForm } from './AddApplicationForm'
import { ApplicationTable } from './ApplicationTable'
import { TimelineHeatmap } from './TimelineHeatmap'
import { SankeyChart } from './SankeyChart'
import type { NewApplication } from './AddApplicationForm'
import type { ApplicationFilters } from './ApplicationTable'
import type { ApplicationRow } from '@/lib/application-actions'
import type { StatusFlow, TimelineData } from '@/lib/analytics-actions'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

interface ApplicationsTabProps {
    apps: ApplicationRow[]
    appsFailed: boolean
    categoryOptions: string[]
    categoriesInUse: string[]
    total: number
    page: number
    targetPage: number
    // Null: the chart could not be read, which is not the same as no data.
    timeline: TimelineData | null
    statusFlow: StatusFlow | null
    onAddApplication: (data: NewApplication) => Promise<boolean>
    onPageChange: (page: number) => void
    onFilterChange: (filters: ApplicationFilters) => void
    onStatusChange: (id: number, newStatus: string) => void
    onDelete: (id: number) => void
    onHistory: (id: number) => void
    onLink: (id: number) => void
    onUnlink: (id: number) => void
}

const ChartFailed = () => (
    <p className="flex h-[240px] items-center justify-center text-sm text-muted-foreground">This chart could not be loaded.</p>
)

export function ApplicationsTab({
    apps,
    appsFailed,
    categoryOptions,
    categoriesInUse,
    total,
    page,
    targetPage,
    timeline,
    statusFlow,
    onAddApplication,
    onPageChange,
    onFilterChange,
    onStatusChange,
    onDelete,
    onHistory,
    onLink,
    onUnlink,
}: ApplicationsTabProps) {
    return (
        <>
            {/* Form (4) + Table (8) side by side once the content is wide enough; else the form on top */}
            <div className="grid gap-6 @5xl:grid-cols-12">
                {/* Add Application Form */}
                <div className="min-w-0 @5xl:col-span-4">
                    <Card>
                        <CardHeader className="pb-3">
                            <CardTitle className="text-lg">Add Application</CardTitle>
                        </CardHeader>
                        <CardContent>
                            <AddApplicationForm categories={categoryOptions} onSubmit={onAddApplication} />
                        </CardContent>
                    </Card>
                </div>

                {/* Table */}
                <div className="min-w-0 @5xl:col-span-8">
                    <ApplicationTable
                        data={apps}
                        failed={appsFailed}
                        categories={categoryOptions}
                        categoriesInUse={categoriesInUse}
                        total={total}
                        page={page}
                        targetPage={targetPage}
                        size={10}
                        onPageChange={onPageChange}
                        onFilterChange={onFilterChange}
                        onStatusChange={onStatusChange}
                        onDelete={onDelete}
                        onHistory={onHistory}
                        onLink={onLink}
                        onUnlink={onUnlink}
                    />
                </div>
            </div>

            {/* Charts */}
            <Card>
                <CardHeader className="pb-3">
                    <CardTitle className="text-lg">Application Timeline</CardTitle>
                </CardHeader>
                <CardContent>
                    {timeline ? <TimelineHeatmap data={timeline} /> : <ChartFailed />}
                </CardContent>
            </Card>

            <Card>
                <CardHeader className="pb-3">
                    <CardTitle className="text-lg">Status Flow</CardTitle>
                </CardHeader>
                <CardContent>
                    {statusFlow ? <SankeyChart data={statusFlow} /> : <ChartFailed />}
                </CardContent>
            </Card>
        </>
    )
}
