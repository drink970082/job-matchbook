'use client'

import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Play } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { answer, tellWriteFailed } from '@/lib/answer'
import { getRunState, requestPass, type RunState } from '@/lib/pass-request-actions'
import { useNow } from '@/lib/use-now'
import { ago } from '@/lib/utils'

const ASK_POLL_MS = 1000
const RUNNING_POLL_MS = 10_000
// The worker answers within 40 s (polls.PASS_REQUEST_WINDOW_S); the server says so after it.
const GIVE_UP_MS = 50_000
const REPEAT_WAIT_MS = 15 * 60_000

const clock = (at: string | number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function Said({ state }: { state: RunState }) {
    const { request, lastStarted, container } = state
    if (request === 'asked') return <>Asked the worker to start</>
    if (request === 'too_soon' && lastStarted) {
        const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(lastStarted)) / 60_000))
        return <>The last run started {minutes} minute{minutes === 1 ? '' : 's'} ago. Try again at {clock(Date.parse(lastStarted) + REPEAT_WAIT_MS)}</>
    }
    if (request === 'no_answer') {
        return (
            <>The worker did not answer. Start it with{' '}
                {container ? <code>docker compose up -d worker</code>
                    : <><code>systemctl --user start ats-worker</code>, or <code>python3 -m ats_worker.run</code> in <code>apps/worker</code></>}
            </>
        )
    }
    if (request === 'started') return <>The worker started the run</>
    if (request === 'already_running') return <>A run is already going</>
    if (request === 'not_started') return <>The worker started no run: its log says why</>
    return null
}

interface Run { state: RunState | null; busy: boolean; run: () => Promise<void> }
const Context = createContext<Run | null>(null)
export const useRun = () => {
    const shared = useContext(Context)
    if (!shared) throw new Error('useRun needs a RunProvider (AppShell)')
    return shared
}

// "Run now" (#551), shared by the sidebar, Runs and Setup. The worker decides: it runs
// one at a time, and none within 15 minutes of the last start unless one is due anyway.
// The request still waiting for its answer. Each page has its own provider, so it is kept here: the
// next page takes the wait over.
let waiting: { id: number; until: number } | null = null

// `initial` comes with the page, so opening one asks the server nothing.
export function RunProvider({ initial, children }: { initial: RunState | null; children: React.ReactNode }) {
    const router = useRouter()
    const [state, setState] = useState(initial)
    const [busy, setBusy] = useState(false)
    const gone = useRef(false)

    const read = (id?: number) => answer(getRunState(id)).then((s) => { if (!gone.current) setState(s); return s })
    const follow = async (over: () => boolean) => {
        const asked = waiting
        if (!asked) return
        // A newer request (Start judging, while the first run's answer is awaited) takes the wait over.
        const left = () => over() || waiting !== asked
        setBusy(true)
        setState((s) => s && { ...s, request: 'asked' })
        let last: RunState | null = null
        while (!left() && Date.now() < asked.until) {
            await new Promise((r) => setTimeout(r, ASK_POLL_MS))
            if (left()) return
            last = await read(asked.id).catch(() => null)
            if (last && last.request !== 'asked') break
        }
        if (left()) return
        waiting = null
        setBusy(false)
        if (last?.request && last.request !== 'asked') toast(<span><Said state={last} /></span>)
        router.refresh()
    }
    useEffect(() => {
        gone.current = false
        let left = false
        follow(() => left)
        return () => { left = true; gone.current = true }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- on mount only: a wait the page before left
    }, [])
    // A page read again brings a newer state; what the worker answered here stays.
    useEffect(() => { if (initial) setState((s) => ({ ...initial, request: s?.request ?? null })) }, [initial])
    // While it runs, ask now and then whether it is over.
    useEffect(() => {
        if (!state?.running) return
        const timer = setInterval(() => read().then((s) => { if (!s.running) router.refresh() }).catch(() => {}), RUNNING_POLL_MS)
        return () => clearInterval(timer)
    }, [state?.running, router])

    const run = async () => {
        setBusy(true)
        try {
            const { id } = await answer(requestPass())
            waiting = { id, until: Date.now() + GIVE_UP_MS }
        } catch (e) {
            tellWriteFailed(e)
            if (!gone.current) setBusy(false)
            return
        }
        if (!gone.current) await follow(() => gone.current)
    }
    return <Context.Provider value={{ state, busy, run }}>{children}</Context.Provider>
}

// In the sidebar of every page. What the worker answered comes as a message.
export function RunNow() {
    const { state, busy, run } = useRun()
    const running = !!state?.running
    return (
        <button type="button" onClick={run} disabled={!state || busy || running} className="rail-item disabled:cursor-default">
            <Play className={`size-5 ${running || busy ? 'motion-safe:animate-pulse' : ''}`} aria-hidden="true" />
            {running ? 'Running' : busy ? 'Asking' : 'Run now'}
            {state?.lastStarted && !running && !busy && <span className="hidden md:block" suppressHydrationWarning>Last {ago(state.lastStarted)}</span>}
        </button>
    )
}

// On Runs and in Setup: the same button with what it spends and what it answered.
export function RunPassButton() {
    const { state, busy, run } = useRun()
    const mounted = useNow() !== null // a clock time is the browser's zone, never the server's
    const running = !!state?.running
    return (
        <div className="space-y-1 text-sm">
            <div className="flex flex-wrap items-center gap-3">
                <Button type="button" size="sm" variant="outline" onClick={run} disabled={!state || busy || running}>Run now</Button>
                <span className="text-muted-foreground">
                    Uses the caps in Settings.{state?.spentUsd ? ` The last run spent USD ${Number(Number(state.spentUsd).toFixed(4))}.` : ''}
                </span>
            </div>
            {mounted && state && (running || state.request) && (
                <p role="status">
                    {running && state.lastStarted ? `Running since ${clock(state.lastStarted)}` : <Said state={state} />}
                </p>
            )}
        </div>
    )
}
