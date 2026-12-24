import { getJobPostings } from '@/lib/job-actions'
import { POSTING_STATES } from '@/lib/posting-state.mjs'
import { getCategories } from '@/lib/category-actions'
import { AppShell } from '@/components/AppShell'
import { JobsView } from '@/components/JobsView'

export const dynamic = 'force-dynamic'

// `?state=cut` opens another state than the kept postings (the setup page links to the cuts).
export default async function JobsPage({ searchParams }: { searchParams?: Promise<{ state?: string }> }) {
    const asked = (await searchParams)?.state
    const state = POSTING_STATES.find((s) => s === asked)
    const [{ data, total }, { categories }] = await Promise.all([getJobPostings(state ? { state } : {}), getCategories()])
    return (
        <AppShell active="/jobs">
            <JobsView key={state} initialState={state} initialJobPostings={data} totalJobPostings={total} categoryOptions={categories} />
        </AppShell>
    )
}
