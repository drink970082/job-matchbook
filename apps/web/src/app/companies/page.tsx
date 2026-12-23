import { getWatchlist } from '@/lib/watchlist-actions'
import { AppShell } from '@/components/AppShell'
import { SourcesTab } from '@/components/SourcesTab'

export const dynamic = 'force-dynamic'

export default async function SourcesPage() {
    const { data: sources } = await getWatchlist()
    return (
        <AppShell active="/companies">
            <SourcesTab sources={sources} />
        </AppShell>
    )
}
