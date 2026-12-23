import { getCategories } from '@/lib/category-actions'
import { getMcpTemplates, mcpUrl } from '@/lib/mcp/templates'
import { AppShell } from '@/components/AppShell'
import { SettingsSections } from '@/components/SettingsSections'

export const dynamic = 'force-dynamic'

export default async function SettingsPage() {
    const { categories } = await getCategories()
    return (
        <AppShell active="/settings">
            <SettingsSections templates={getMcpTemplates()} url={mcpUrl()} categories={categories} />
        </AppShell>
    )
}
