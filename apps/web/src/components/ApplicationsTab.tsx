'use client'

import { AddApplicationForm } from './AddApplicationForm'
import { ApplicationTable } from './ApplicationTable'
import { TimelineHeatmap } from './TimelineHeatmap'
import { CategoryDonut } from './CategoryDonut'
import { SankeyChart } from './SankeyChart'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

interface ApplicationsTabProps {
    apps: any[]
    appsFailed: boolean
    categoryOptions: string[]
    total: number
    page: number
    // Null: the chart could not be read, which is not the same as no data.
    timeline: any[] | null
    categories: any[] | null
    statusFlow: any[] | null
    onAddApplication: (data: any) => Promise<boolean>
    onPageChange: (page: number) => void
    onFilterChange: (filters: any) => void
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
    total,
    page,
    timeline,
    categories,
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
            {/* Form (4) + Table (8) side by side */}
            <div className="grid grid-cols-12 gap-6">
                {/* Add Application Form */}
                <div className="col-span-4">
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
                <div className="col-span-8">
                    <ApplicationTable
                        data={apps}
                        failed={appsFailed}
                        categories={categoryOptions}
                        total={total}
                        page={page}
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
            <div className="grid gap-6 grid-cols-2">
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
                        <CardTitle className="text-lg">Categories</CardTitle>
                    </CardHeader>
                    <CardContent>
                        {categories ? <CategoryDonut data={categories} /> : <ChartFailed />}
                    </CardContent>
                </Card>
            </div>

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
