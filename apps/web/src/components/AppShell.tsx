import Link from 'next/link'
import { Briefcase, Building2, List, Settings } from 'lucide-react'
import { getSetupStatus } from '@/lib/setup-actions'
import { getNewJobsCount } from '@/lib/job-actions'
import { pageProblem } from '@/lib/page-problem'
import { Logo } from './Logo'
import { Onboarding } from './Onboarding'
import { ShownProfileProvider } from './ShownProfile'
import { SidebarToggle } from './SidebarToggle'

export const TABS = [
    ['/applications', 'Applications', Briefcase],
    ['/jobs', 'Jobs', List],
    ['/sources', 'Sources', Building2],
    ['/settings', 'Settings', Settings],
] as const

export type TabPath = (typeof TABS)[number][0]

// The sidebar (a bar across the top on a narrow screen; a rail of icons when collapsed, see
// .shell in globals.css), the line that says what the user has to act on (#448) and the setup
// checklist around every page. Rendered by each page (not the root layout) so a navigation
// re-reads them. `active` is absent on a page with no tab (Activity).
export async function AppShell({ active, children }: { active?: TabPath; children: React.ReactNode }) {
    const [setup, newJobs] = await Promise.all([getSetupStatus(), getNewJobsCount()])
    const problem = await pageProblem(setup)
    return (
        <div className="shell min-h-screen">
            <aside data-shell-side className="overflow-hidden border-b border-sidebar-border bg-sidebar text-sidebar-foreground md:sticky md:top-0 md:h-screen md:border-b-0 md:border-r">
                <div className="flex items-center gap-4 overflow-x-auto px-3 py-2 md:h-full md:flex-col md:items-stretch md:gap-4 md:overflow-x-visible md:px-2.5 md:py-4">
                    <h1 className="flex h-7 shrink-0 items-center gap-2.5 px-1.5 text-[15px] font-semibold tracking-tight font-wide">
                        <Logo className="size-5 shrink-0" />
                        <span className="shell-label whitespace-nowrap">Job Matchbook</span>
                    </h1>
                    <nav className="flex gap-0.5 md:flex-col">
                        {TABS.map(([href, label, Icon]) => (
                            <Link key={href} href={href} title={label} aria-current={active === href ? 'page' : undefined}
                                className={`flex h-8 shrink-0 items-center gap-2.5 rounded-md px-2 text-sm whitespace-nowrap transition-colors ${
                                    active === href
                                        ? 'bg-sidebar-accent text-sidebar-accent-foreground shadow-[0_0_0_1px_var(--sidebar-border)]'
                                        : 'text-muted-foreground hover:text-sidebar-foreground'}`}>
                                <Icon className="size-4 shrink-0" aria-hidden="true" />
                                <span className="shell-label">{label}</span>
                                {href === '/jobs' && newJobs > 0 && (
                                    <span title="New postings for you in the last 24 hours"
                                        className="shell-label ml-auto pl-2 text-xs text-muted-foreground">
                                        {newJobs}
                                    </span>
                                )}
                            </Link>
                        ))}
                    </nav>
                    <div className="mt-auto hidden md:block"><SidebarToggle /></div>
                </div>
            </aside>
            <main className="@container min-w-0 space-y-6 px-4 py-6 md:px-8 md:py-8">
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
            </main>
        </div>
    )
}
