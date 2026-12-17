import { getBoardChecks, getWatchlist } from '@/lib/watchlist-actions'
import { AppShell } from '@/components/AppShell'
import { SourcesTab } from '@/components/SourcesTab'

export const dynamic = 'force-dynamic'

export default async function SourcesPage() {
    const [{ data: sources }, checks] = await Promise.all([getWatchlist(), getBoardChecks()])
    return (
        <AppShell active="/sources">
            <SourcesTab sources={sources} checks={checks} />
        </AppShell>
    )
}
