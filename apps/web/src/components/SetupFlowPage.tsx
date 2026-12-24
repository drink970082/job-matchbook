'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { answer, tellWriteFailed } from '@/lib/answer'
import { settingsHref } from '@/lib/settings-sections'
import { getSetupFlow, startJudging, type SetupFlow } from '@/lib/setup-actions'
import type { McpTemplates } from '@/lib/mcp/templates'
import { setupHref, type SetupStep } from '@/lib/setup-steps'
import { ConnectClient } from './ConnectClient'
import { hasConnected, useClients } from './ConnectedClients'
import { CopyBlock } from './CopyBlock'
import { PageHeader } from './PageHeader'
import { ProviderSettings } from './ProviderSettings'
import { RunPassButton, useRun } from './RunPassButton'
import { AddBoard, AddBoards } from './SourcesTab'

const POLL_MS = 1500
const n = (v: number) => v.toLocaleString('en-US')
const count = (v: number, one: string) => `${n(v)} ${one}${v === 1 ? '' : 's'}`

interface StepProps { flow: SetupFlow; go: (step: SetupStep) => void }

// The setup page (#603): one step at a time, each with one main button, up to the first postings.
// It asks the server what changed, so a profile an AI client saves, or a run, moves it on.
export function SetupFlowPage({ step, initial, templates, url }: { step: SetupStep; initial: SetupFlow; templates: McpTemplates; url: string }) {
    const router = useRouter()
    const [flow, setFlow] = useState(initial)
    useEffect(() => setFlow(initial), [initial])
    const go = useCallback((to: SetupStep) => { router.push(setupHref(to)) }, [router])
    useEffect(() => {
        let over = false
        const poll = async () => {
            while (!over) {
                await new Promise((r) => setTimeout(r, POLL_MS))
                if (over) return
                if (document.hidden) continue
                const now = await answer(getSetupFlow()).catch(() => null)
                if (now && !over) setFlow(now)
            }
        }
        poll()
        return () => { over = true }
    }, [])
    // The sidebar and the line above the page come with the page: read them again when a run starts or ends.
    const running = useRef(initial.running)
    useEffect(() => {
        if (running.current !== flow.running) { running.current = flow.running; router.refresh() }
    }, [flow.running, router])
    // A profile that is saved while the user waits on its step opens the next one.
    const waited = useRef(initial.next === 'profile')
    useEffect(() => {
        if (step === 'profile' && waited.current && flow.next !== 'profile') { waited.current = false; go('companies') }
    }, [step, flow.next, go])

    return (
        <div className="max-w-2xl space-y-6">
            {step === 'profile' ? <Profile done={flow.next !== 'profile'} templates={templates} url={url} go={go} />
                : step === 'companies' ? <Companies flow={flow} go={go} />
                    : step === 'provider' ? <Provider flow={flow} go={go} />
                        : step === 'fetch' && flow.next !== 'postings' ? <FirstFetch flow={flow} go={go} /> : <Postings flow={flow} />}
            {step === 'postings' && <BeforeYouApply />}
        </div>
    )
}

// The last step of setup has nothing to do while the run judges: what application forms ask can be
// answered meanwhile. It is optional, so no step waits for it.
function BeforeYouApply() {
    return (
        <section className="space-y-3 border-t pt-6">
            <h3 className="text-base font-semibold">Before you apply</h3>
            <p className="text-sm text-muted-foreground">
                Application forms keep asking the same things. Answer them once, and your AI client can look them up instead of asking you. Optional.
            </p>
            <Button asChild variant="outline"><Link href={settingsHref('answers')}>Save your answers</Link></Button>
        </section>
    )
}

function Profile({ done, templates, url, go }: { done: boolean; templates: McpTemplates; url: string; go: StepProps['go'] }) {
    const clients = useClients()
    const connected = clients.list?.filter(hasConnected) ?? []
    return (
        <>
            <PageHeader title="Say what you are looking for" />
            <section className="space-y-3">
                <h3 className="text-base font-semibold">With your AI client</h3>
                <p className="text-sm text-muted-foreground">It reads your resume, asks what is missing and saves the profile. First, which one do you use?</p>
                {connected.length > 0 && <p className="text-sm">Connected: {[...new Set(connected.map((c) => c.name))].join(', ')}.</p>}
                <ConnectClient templates={templates} url={url} clients={clients} />
                {/* Given to a client that is not connected, the text does nothing: it comes forward once one is. */}
                {connected.length > 0 ? <div className="pt-3"><CopyBlock wrap label="Now tell it this" text={templates['prompt-set-me-up.txt']} /></div>
                    : (
                        <details className="pt-3">
                            <summary className="cursor-pointer text-sm font-medium">What to tell it, once it is connected</summary>
                            <div className="mt-3"><CopyBlock wrap label="Set me up" text={templates['prompt-set-me-up.txt']} /></div>
                        </details>
                    )}
            </section>
            <section className="space-y-3 border-t pt-6">
                <h3 className="text-base font-semibold">By hand</h3>
                <p className="text-sm text-muted-foreground">
                    Give at least one requirement in What you need, and one role in Work you want.
                </p>
                <div className="flex flex-wrap gap-2">
                    <Button asChild variant="outline"><Link href={settingsHref('requirements')}>What you need</Link></Button>
                    <Button asChild variant="outline"><Link href={settingsHref('work')}>Work you want</Link></Button>
                </div>
            </section>
            {done ? <Button onClick={() => go('companies')}>Continue</Button>
                : <p role="status" className="text-sm text-muted-foreground">This page moves on when the profile is saved.</p>}
        </>
    )
}

function Companies({ flow, go }: StepProps) {
    const router = useRouter()
    const { companies } = flow
    return (
        <>
            <PageHeader title="Which companies should it watch?">Paste the address of a careers page. Five to ten are a good start.</PageHeader>
            <AddBoard onAdded={() => router.refresh()} />
            <AddBoards watched={new Set()} onAdded={() => router.refresh()} />
            {companies.length > 0 && (
                <>
                    <ul aria-label="Watched companies" className="divide-y border-y text-sm">
                        {companies.map((name, i) => <li key={i} className="py-2">{name}</li>)}
                    </ul>
                    <Button onClick={() => go('provider')}>Continue with {companies.length === 1 ? '1 company' : `${n(companies.length)} companies`}</Button>
                </>
            )}
        </>
    )
}

function Provider({ flow, go }: StepProps) {
    const { busy, run } = useRun()
    const confirmed = flow.next === 'postings'
    const owed = !confirmed && (!flow.fetched || flow.fetched.stale)
    const start = () => {
        if (owed && !flow.running && !busy) run()
        go(confirmed ? 'postings' : 'fetch')
    }
    return (
        <>
            <ProviderSettings />
            {flow.provider && (
                <div className="border-t pt-6">
                    <Button onClick={start}>{owed ? 'Continue and fetch the postings' : 'Continue'}</Button>
                </div>
            )}
        </>
    )
}

function Progress({ title, done, of, children }: { title: string; done: number; of: number; children?: React.ReactNode }) {
    return (
        <>
            <PageHeader title={title} />
            <div role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={of} aria-valuenow={done} className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-foreground transition-[width] duration-500" style={{ width: `${of ? Math.max(3, done / of * 100) : 3}%` }} />
            </div>
            <p role="status" className="text-sm text-muted-foreground">{children}</p>
        </>
    )
}

// Nothing runs and nothing came of it yet: the run is asked for here.
function StartRun({ title, failed }: { title: string; failed: boolean }) {
    return (
        <>
            <PageHeader title={title}>
                {failed ? <>The last run failed. <Link className="underline" href="/runs">Runs</Link> says why.</> : 'The worker starts it when you press Run now.'}
            </PageHeader>
            <RunPassButton />
        </>
    )
}

function FirstFetch({ flow, go }: StepProps) {
    const { run } = useRun()
    const [days, setDays] = useState(flow.maxAgeDays)
    const [starting, setStarting] = useState(false)
    // The version the user had in view: another one, saved since, is refused once and then shown.
    const [version, setVersion] = useState(flow.version)
    const [refusal, setRefusal] = useState<string | null>(null)
    const { fetched } = flow
    if (flow.running) {
        const { boards, of } = flow.progress
        return <Progress title="Fetching" done={boards} of={of}>{of ? `${n(boards)} of ${count(of, 'board')} read.` : 'Starting.'} You can leave this page.</Progress>
    }
    if (!fetched) return <StartRun title="Fetch the postings" failed={flow.failed} />

    if (fetched.stale) {
        return (
            <>
                <PageHeader title="Fetch again">Your title words or your companies changed since the last fetch.</PageHeader>
                <RunPassButton />
            </>
        )
    }

    const { ages } = fetched
    const most = Math.max(1, ...ages.map((a) => a.fits ?? 0))
    const chosen = ages.find((a) => a.days === days)?.fits ?? null
    const start = async () => {
        if (version === null) return
        setStarting(true)
        setRefusal(null)
        try {
            const res = await answer(startJudging(version, days))
            if (!res.success) {
                setVersion(flow.version)
                setDays(flow.maxAgeDays)
                return setRefusal(res.error ?? 'Could not start')
            }
            run() // also while the answer about the first run is awaited: that run judged nothing
            go('postings')
        } catch (e) {
            tellWriteFailed(e)
        } finally {
            setStarting(false)
        }
    }
    return (
        <>
            <PageHeader title={`${count(fetched.listed, 'posting')} found${chosen === null ? '' : `, ${n(chosen)} fit your titles and dates`}`}>
                {fetched.failed > 0 && <>{count(fetched.failed, 'board')} could not be read: see <Link className="underline" href="/companies">Companies</Link>.</>}
            </PageHeader>
            <fieldset className="space-y-1">
                <legend className="pb-2 text-sm font-medium">How old may a posting be?</legend>
                {ages.map(({ days: age, fits }) => (
                    <label key={age} className="grid grid-cols-[auto_5rem_minmax(0,1fr)_7rem] items-center gap-3 py-1.5 text-sm">
                        <input type="radio" name="age" checked={days === age} onChange={() => setDays(age)} />
                        {age ? `${age} days` : 'Any age'}
                        <span aria-hidden="true" className="h-2 rounded-full bg-muted"><span className={`block h-2 rounded-full ${days === age ? 'bg-foreground' : 'bg-muted-foreground/40'}`}
                            style={{ width: `${(fits ?? 0) / most * 100}%` }} /></span>
                        <span className="text-right text-muted-foreground">{fits === null ? '' : count(fits, 'posting')}</span>
                    </label>
                ))}
            </fieldset>
            {fetched.droppedTitle > 0 && (
                <p className="text-sm text-muted-foreground">
                    Your title words left out {n(fetched.droppedTitle)}
                    {fetched.examples.length > 0 && <>, such as {fetched.examples.slice(0, 3).map((t) => `"${t}"`).join(', ')}</>}.{' '}
                    <Link className="underline" href={settingsHref('work')}>Change the words</Link>
                </p>
            )}
            <div className="space-y-2">
                {chosen === 0 ? (
                    <div className="flex flex-wrap gap-2">
                        <Button asChild><Link href="/companies">{fetched.failed > 0 ? 'Check the companies' : 'Add companies'}</Link></Button>
                        <Button variant="outline" onClick={start} disabled={starting}>Finish, and judge what later runs find</Button>
                    </div>
                ) : (
                    <Button onClick={start} disabled={starting}>
                        Start judging{chosen !== null && ` ${count(chosen, 'posting')}`}{chosen !== null && flow.jev && `, about $${Math.max(0.01, chosen * JEV_USD).toFixed(2)}`}
                    </Button>
                )}
                {refusal && <p role="alert" className="text-sm text-destructive">{refusal}</p>}
                <p className="text-sm text-muted-foreground">
                    A posting is judged once: later changes to your profile apply to new postings.
                    {chosen !== null && (flow.limit !== null && chosen > flow.limit
                        ? ` A run judges at most ${n(flow.limit)}; the rest wait for the next.`
                        : flow.jev && flow.capUsd !== null && chosen * JEV_USD > flow.capUsd && ` A run stops at $${flow.capUsd.toFixed(2)}; the rest wait for the next.`)}
                </p>
            </div>
        </>
    )
}

// What JEV costs per posting, as measured (docs/SETUP.md).
const JEV_USD = 0.00012

const ROW_MS = 220
const STAY_MS = 1400

// The decided postings, one after another: a cut one is struck in red, then shrinks and fades into
// the count, so many cuts do not pile up.
function Decided({ flow, onShown }: { flow: SetupFlow; onShown: (all: boolean) => void }) {
    const [shown, setShown] = useState(0)
    const [gone, setGone] = useState(0)
    const { decided } = flow
    useEffect(() => {
        if (shown >= decided.length) return
        const t = setTimeout(() => setShown((v) => v + 1), ROW_MS)
        return () => clearTimeout(t)
    }, [shown, decided.length])
    useEffect(() => {
        if (gone >= shown) return
        const t = setTimeout(() => setGone((v) => v + 1), gone ? ROW_MS : STAY_MS)
        return () => clearTimeout(t)
    }, [gone, shown])
    const all = gone >= decided.length
    useEffect(() => onShown(all), [all, onShown])
    return (
        <ul aria-label="Judged postings" className="text-sm">
            {decided.slice(0, shown).map((p, i) => (
                <li key={p.id} data-cut={p.cut || undefined} data-gone={(p.cut && i < gone) || undefined} className="judged-row">
                    <span className="judged-line">{p.title}, {p.company}</span>
                    {p.why && <span className="ml-2 text-muted-foreground">{p.why}</span>}
                </li>
            ))}
        </ul>
    )
}

const CHECKS: Record<string, [text: string, section: 'requirements' | 'work' | 'background', change: string]> = {
    location: ['where they are', 'requirements', 'Change your places'],
    years: ['the years they ask for', 'requirements', 'Allow more years'],
    degree: ['the degree they ask for', 'background', 'Check your degree'],
    clearance: ['the clearance they ask for', 'requirements', 'Check your clearance'],
    authorization: ['work authorization', 'requirements', 'Check your work authorization'],
    internships: ['being internships', 'requirements', 'Change what you need'],
    employment_type: ['being contract or part-time work', 'requirements', 'Change what you need'],
    salary: ['their pay', 'requirements', 'Change your lowest pay'],
}

function Postings({ flow }: { flow: SetupFlow }) {
    const { state, busy } = useRun()
    const watched = useRef(!flow.judged)       // the run was seen going: its postings are shown one by one
    const [played, setPlayed] = useState(false)
    const onShown = useCallback((all: boolean) => setPlayed(all), [])
    const { progress, kept, cut, waiting } = flow
    // A run that failed is over, whatever the worker answered when it was asked for.
    if (!flow.judged && !flow.running && !busy && (flow.failed || state?.request !== 'started' && state?.request !== 'already_running')) {
        return <StartRun title="Judge the postings" failed={flow.failed} />
    }
    if (!flow.judged && progress.queued === null) {
        return <Progress title="Looking for the newest postings" done={progress.boards} of={progress.of}>
            {progress.of ? `${n(progress.boards)} of ${count(progress.of, 'board')} read.` : 'Starting.'} Judging comes next.
        </Progress>
    }
    if (!flow.judged || watched.current && !played) {
        return (
            <>
                <Progress title="Cutting what does not fit" done={progress.judged} of={progress.queued ?? 0}>
                    {n(progress.judged)} of {count(progress.queued ?? 0, 'posting')} judged, {n(cut)} cut.
                </Progress>
                <Decided flow={flow} onShown={onShown} />
            </>
        )
    }
    const seeCuts = <Button asChild variant="outline"><Link href="/jobs?state=cut">See why the others were cut</Link></Button>
    if (kept > 0) {
        return (
            <>
                <PageHeader title={`${count(kept, 'posting')} ${kept === 1 ? 'is' : 'are'} left for you`}>
                    {n(cut)} cut{waiting > 0 && `, ${n(waiting)} still waiting${flow.stopped === 'provider' ? ': the AI provider did not answer as it should' : ' for a later run'}`}. New postings are looked for on every run.
                </PageHeader>
                <div className="flex flex-wrap gap-2">
                    <Button asChild><Link href="/jobs">See {kept === 1 ? 'the posting' : `the ${n(kept)} postings`}</Link></Button>
                    {cut > 0 && seeCuts}
                </div>
            </>
        )
    }
    const top = Object.entries(flow.why).filter(([check, times]) => check in CHECKS && times > 0).sort((a, b) => b[1] - a[1])[0]
    const [why, section, change] = top ? CHECKS[top[0]] : [null, 'work' as const, 'Change the work you want']
    // Nothing kept while some wait is no result yet: say what they wait for.
    if (waiting > 0) {
        return (
            <>
                <PageHeader title={waiting === 1 ? '1 posting still waits' : `${n(waiting)} postings still wait`}>
                    {flow.stopped === 'provider' ? <>The AI provider did not answer as it should. <Link className="underline" href="/runs">Runs</Link> says why.</>
                        : flow.stopped === 'profile' ? 'Your profile is too long for the AI provider. Shorten its texts and lists.'
                            : flow.stopped === 'limit' ? 'The run reached its limit. The next run goes on.' : 'The next run judges them.'}
                    {cut > 0 && ` ${n(cut)} cut so far.`}
                </PageHeader>
                <div className="flex flex-wrap gap-2">
                    {flow.stopped && <Button asChild><Link href={settingsHref(flow.stopped === 'profile' ? 'work' : 'provider')}>
                        {{ provider: 'Check the AI provider', limit: 'Change the limit', profile: 'Shorten your profile' }[flow.stopped]}</Link></Button>}
                    <Button asChild variant="outline"><Link href="/runs">Open Runs</Link></Button>
                    {cut > 0 && seeCuts}
                </div>
            </>
        )
    }
    return (
        <>
            <PageHeader title="Nothing was left this time">
                {cut > 0 ? <>{n(cut)} cut{why && `, most often for ${why}`}. A change applies to new postings.</>
                    : flow.boardsFailed > 0 ? <>{count(flow.boardsFailed, 'board')} could not be read.</> : 'No posting fit your titles and dates.'}
            </PageHeader>
            <div className="flex flex-wrap gap-2">
                {cut === 0 && flow.boardsFailed > 0 ? <Button asChild><Link href="/companies">Check the companies</Link></Button>
                    : <>
                        <Button asChild><Link href={settingsHref(section)}>{change}</Link></Button>
                        <Button asChild variant="outline"><Link href="/companies">Add companies</Link></Button>
                    </>}
                {cut > 0 && seeCuts}
            </div>
        </>
    )
}
