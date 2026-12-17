import { getApplications } from '@/lib/application-actions'
import { getKPIs, getStatusFlow, getTimelineData } from '@/lib/analytics-actions'
import { getCategories, getCategoriesInUse } from '@/lib/category-actions'
import { AppShell } from '@/components/AppShell'
import { ApplicationsView } from '@/components/ApplicationsView'

export const dynamic = 'force-dynamic'

// A chart that cannot be read is null: the page says so and shows the rest. A failed read of
// anything else fails the page.
const chart = <T,>(read: Promise<T>) => read.catch((error): null => {
    console.error('Chart read failed:', error)
    return null
})

export default async function ApplicationsPage() {
    const [{ data: apps, total }, kpis, statusFlow, timeline, { categories }, categoriesInUse] = await Promise.all([
        getApplications({ page: 0, size: 10 }),
        getKPIs(),
        chart(getStatusFlow()),
        chart(getTimelineData()),
        getCategories(),
        getCategoriesInUse(),
    ])
    return (
        <AppShell active="/applications">
            <ApplicationsView
                initialApps={apps}
                initialKpis={kpis}
                totalApps={total}
                initialStatusFlow={statusFlow}
                initialTimeline={timeline}
                categoryOptions={categories}
                initialCategoriesInUse={categoriesInUse}
            />
        </AppShell>
    )
}
