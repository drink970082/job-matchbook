import Link from 'next/link'
import { getSetupStatus } from '@/lib/setup-actions'
import { getNewJobsCount } from '@/lib/job-actions'
import { pageProblem } from '@/lib/page-problem'
import { Onboarding } from './Onboarding'
import { ShownProfileProvider } from './ShownProfile'

export const TABS = [
    ['/applications', 'Applications'],
    ['/jobs', 'Jobs'],
    ['/sources', 'Sources'],
    ['/settings', 'Settings'],
] as const

export type TabPath = (typeof TABS)[number][0]

// Header, tab nav, the line that says what the user has to act on (#448) and the setup
// checklist around every page. Rendered by each page (not the root layout) so a navigation
// re-reads them. `active` is absent on a page with no tab (Activity).
export async function AppShell({ active, children }: { active?: TabPath; children: React.ReactNode }) {
    const [setup, newJobs] = await Promise.all([getSetupStatus(), getNewJobsCount()])
    const problem = await pageProblem(setup)
    return (
        <div className="container mx-auto space-y-6 px-4 py-10">
            <h1 className="text-2xl font-bold tracking-tight">Job Matchbook</h1>
            <nav className="inline-flex items-center gap-1 rounded-lg border bg-muted/40 p-1">
                {TABS.map(([href, label]) => (
                    <Link key={href} href={href} aria-current={active === href ? 'page' : undefined}
                        className={`rounded-md px-2 py-1.5 text-sm font-medium transition-colors sm:px-4 ${
                            active === href ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
                        {label}
                        {href === '/jobs' && newJobs > 0 && (
                            <span title="New postings for you in the last 24 hours"
                                className="ml-2 rounded-full bg-primary px-1.5 py-0.5 text-[10px] text-primary-foreground">
                                {newJobs}
                            </span>
                        )}
                    </Link>
                ))}
            </nav>
            {problem && (
                <p className="break-words rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
                    {problem} <Link href="/activity" className="whitespace-nowrap underline">See Activity</Link>
                </p>
            )}
            <ShownProfileProvider>
                {!setup.complete && <Onboarding steps={setup.steps} intake={setup.intake} wouldCut={setup.wouldCut}
                    profileVersion={setup.profileVersion} />}
                {children}
            </ShownProfileProvider>
        </div>
    )
}
