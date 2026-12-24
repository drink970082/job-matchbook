import { redirect } from 'next/navigation'
import { getMcpTemplates, mcpUrl } from '@/lib/mcp/templates'
import { getSetupFlow } from '@/lib/setup-actions'
import { isSetupStep, setupHref, stepIndex } from '@/lib/setup-steps'
import { AppShell } from '@/components/AppShell'
import { SetupFlowPage } from '@/components/SetupFlowPage'

export const dynamic = 'force-dynamic'

// The step is always in the address: a refresh never moves the user to another one.
export default async function SetupPage({ searchParams }: { searchParams: Promise<{ step?: string }> }) {
    const [{ step }, flow] = await Promise.all([searchParams, getSetupFlow()])
    if (!isSetupStep(step) || stepIndex(step) > stepIndex(flow.next)) redirect(setupHref(flow.next))
    if (step === 'fetch' && flow.next === 'postings') redirect(setupHref('postings'))   // confirmed: nothing to choose there
    return (
        <AppShell active="/setup" setupStep={{ shown: step, next: flow.next }}>
            <SetupFlowPage key={step} step={step} initial={flow} templates={getMcpTemplates()} url={mcpUrl()} />
        </AppShell>
    )
}
