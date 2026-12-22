'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { answer, tellWriteFailed } from '@/lib/answer'
import { getRunState, requestPass, type RunState } from '@/lib/pass-request-actions'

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
        return <>The last pass started {minutes} minute{minutes === 1 ? '' : 's'} ago. Try again at {clock(Date.parse(lastStarted) + REPEAT_WAIT_MS)}</>
    }
    if (request === 'no_answer') {
        return (
            <>The worker did not answer. Start it with{' '}
                {container ? <code>docker compose up -d worker</code>
                    : <><code>systemctl --user start ats-worker</code>, or <code>python3 -m ats_worker.run</code> in <code>apps/worker</code></>}
            </>
        )
    }
    if (request === 'started') return <>The worker started the pass</>
    if (request === 'already_running') return <>A pass is already running</>
    if (request === 'not_started') return <>The worker started no pass: its log says why</>
    return null
}

// "Run a pass now" (#551): on Activity, and in the setup checklist. The worker decides: it runs
// one pass at a time, and none within 15 minutes of the last start unless one is due anyway.
export function RunPassButton() {
    const router = useRouter()
    const [state, setState] = useState<RunState | null>(null)
    const [busy, setBusy] = useState(false)
    const gone = useRef(false)

    const read = (id?: number) => answer(getRunState(id)).then((s) => { if (!gone.current) setState(s); return s })
    useEffect(() => {
        gone.current = false
        read().catch(() => {})
        return () => { gone.current = true }
    }, [])
    // While a pass runs, ask now and then whether it is over.
    useEffect(() => {
        if (!state?.running) return
        const timer = setInterval(() => read().then((s) => { if (!s.running) router.refresh() }).catch(() => {}), RUNNING_POLL_MS)
        return () => clearInterval(timer)
    }, [state?.running, router])

    const run = async () => {
        setBusy(true)
        try {
            const { id } = await answer(requestPass())
            setState((s) => s && { ...s, request: 'asked' })
            const until = Date.now() + GIVE_UP_MS
            while (!gone.current && Date.now() < until) {
                await new Promise((r) => setTimeout(r, ASK_POLL_MS))
                const s = await read(id).catch(() => null)
                if (s && s.request !== 'asked') break
            }
            router.refresh()
        } catch (e) {
            tellWriteFailed(e)
        } finally {
            if (!gone.current) setBusy(false)
        }
    }

    const running = !!state?.running
    return (
        <div className="space-y-1 text-sm">
            <div className="flex flex-wrap items-center gap-3">
                <Button type="button" size="sm" variant="outline" onClick={run} disabled={!state || busy || running}>Run a pass now</Button>
                <span className="text-muted-foreground">
                    Uses the caps in Settings.{state?.spentUsd ? ` The last pass spent USD ${state.spentUsd}.` : ''}
                </span>
            </div>
            {state && (running || state.request) && (
                <p role="status" suppressHydrationWarning>
                    {running && state.lastStarted ? `Running since ${clock(state.lastStarted)}` : <Said state={state} />}
                </p>
            )}
        </div>
    )
}
