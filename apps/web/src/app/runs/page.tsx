import { getActivityStatus } from '@/lib/activity-actions'
import { getActivityTimeline } from '@/lib/audit-actions'
import { putBackBoard } from '@/lib/watchlist-actions'
import { AppShell } from '@/components/AppShell'
import { ActivityTab } from '@/components/ActivityTab'

export const dynamic = 'force-dynamic'

export default async function ActivityPage() {
    const [status, initial] = await Promise.all([getActivityStatus(), getActivityTimeline()])
    return (
        <AppShell active="/runs">
            <ActivityTab status={status} initial={initial} loadMore={getActivityTimeline} putBack={putBackBoard} />
        </AppShell>
    )
}
