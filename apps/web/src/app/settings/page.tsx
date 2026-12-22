import Link from 'next/link'
import { getCategories } from '@/lib/category-actions'
import { getMcpTemplates, mcpUrl } from '@/lib/mcp/templates'
import { AppShell } from '@/components/AppShell'
import { AiClientSettings } from '@/components/AiClientSettings'
import { CandidateProfileForm } from '@/components/CandidateProfileForm'
import { ProviderSettings } from '@/components/ProviderSettings'
import { SourceSettings } from '@/components/SourceSettings'
import { CategoriesEditor } from '@/components/CategoriesEditor'
import { Card, CardContent } from '@/components/ui/card'

export const dynamic = 'force-dynamic'

export default async function SettingsPage() {
    const { categories } = await getCategories()
    return (
        <AppShell active="/settings">
            <Card>
                <CardContent className="space-y-8 pt-6">
                    <p className="text-sm text-muted-foreground">
                        What the last pass did, the intake funnel and the timeline of changes are on the{' '}
                        <Link className="underline" href="/activity">Activity</Link> page.
                    </p>
                    <AiClientSettings templates={getMcpTemplates()} url={mcpUrl()} />
                    <div className="border-t pt-8"><ProviderSettings /></div>
                    <div className="border-t pt-8"><SourceSettings /></div>
                    <div className="border-t pt-8"><CandidateProfileForm /></div>
                    <div className="border-t pt-8"><CategoriesEditor initial={categories} /></div>
                </CardContent>
            </Card>
        </AppShell>
    )
}
