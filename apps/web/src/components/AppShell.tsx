import Link from 'next/link'
import { Briefcase, Building2, History, List, Settings } from 'lucide-react'
import { getSetupStatus } from '@/lib/setup-actions'
import { getNewJobsCount } from '@/lib/job-actions'
import { pageProblem } from '@/lib/page-problem'
import { getRunState } from '@/lib/pass-request-actions'
import { Logo } from './Logo'
import { Onboarding } from './Onboarding'
import { RunNow, RunProvider } from './RunPassButton'
import { RememberPage, SettingsMenu } from './SettingsMenu'
import { ShownProfileProvider } from './ShownProfile'

export const TABS = [
    ['/jobs', 'Jobs', List],
    ['/applications', 'Applications', Briefcase],
    ['/companies', 'Companies', Building2],
    ['/runs', 'Runs', History],
    ['/settings', 'Settings', Settings],
] as const

export type TabPath = (typeof TABS)[number][0]

// The sidebar (a bar across the top on a narrow screen, see .shell in globals.css): the pages, each
// an icon over its name, or inside Settings its sections (SettingsMenu); at its end, Run now. Then
// the line that says what the user has to act on (#448) and the setup checklist, above every page.
// Rendered by each page (not the root layout) so a navigation re-reads them.
export async function AppShell({ active, children }: { active: TabPath; children: React.ReactNode }) {
    // A failed read of the last run must not take the page with it: Run now is off then.
    const [setup, newJobs, run] = await Promise.all([getSetupStatus(), getNewJobsCount(), getRunState().catch(() => null)])
    const problem = await pageProblem(setup)
    const inSettings = active === '/settings'
    return (
        <ShownProfileProvider>
            <RunProvider initial={run}>
                <div className="shell min-h-screen" data-menu={inSettings ? 'sections' : 'pages'}>
                    <aside className="border-b border-sidebar-border bg-sidebar text-sidebar-foreground md:sticky md:top-0 md:h-screen md:border-b-0 md:border-r">
                        <div className="flex items-center gap-0.5 overflow-x-auto px-2 py-2 md:h-full md:flex-col md:items-stretch md:gap-3 md:overflow-x-visible md:overflow-y-auto md:px-2 md:py-4">
                            <h1 className={`flex shrink-0 items-center px-1 md:px-1.5 md:pb-1 ${inSettings ? '' : 'md:justify-center'}`} title="Job Matchbook">
                                <Logo className="size-6 shrink-0 md:size-7" /><span className="sr-only">Job Matchbook</span>
                            </h1>
                            {inSettings ? <SettingsMenu /> : (
                                <nav aria-label="Pages" className="flex shrink-0 gap-0.5 md:gap-1 md:flex-col">
                                    <RememberPage />
                                    {TABS.map(([href, label, Icon]) => (
                                        <Link key={href} href={href} aria-current={active === href ? 'page' : undefined} className="rail-item">
                                            <span className="relative">
                                                <Icon className="size-5" aria-hidden="true" />
                                                {href === '/jobs' && newJobs > 0 && (
                                                    <span title="New postings for you in the last 24 hours"
                                                        className="absolute -top-1.5 left-3.5 rounded-full bg-foreground px-1 text-[10px] leading-4 text-background">
                                                        {newJobs}
                                                    </span>
                                                )}
                                            </span>
                                            {label}
                                        </Link>
                                    ))}
                                </nav>
                            )}
                            <div className="ml-auto shrink-0 md:ml-0 md:mt-auto"><RunNow /></div>
                        </div>
                    </aside>
                    <main className="@container min-w-0 space-y-6 px-4 py-6 md:px-8 md:py-8">
                        {problem && (
                            <p className="break-words rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
                                {problem} <Link href="/runs" className="whitespace-nowrap underline">See Runs</Link>
                            </p>
                        )}
                        {!setup.complete && <Onboarding steps={setup.steps} intake={setup.intake} wouldCut={setup.wouldCut}
                            profileVersion={setup.profileVersion} />}
                        {children}
                    </main>
                </div>
            </RunProvider>
        </ShownProfileProvider>
    )
}
