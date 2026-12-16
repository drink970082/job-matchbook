'use client'

import { createContext, useCallback, useContext, useState } from 'react'

// What the profile form and the checklist's Confirm button share (#469). They are siblings
// under AppShell and read the profile separately, so without this the button could confirm a
// version the form does not show.
export interface ShownForm {
    version: number | null       // the stored version the form shows; null = it shows none
    dirty: boolean               // it holds edits that are not saved
    reload: () => Promise<void>  // replace its fields with what is stored now; call inside `run`
}

// How long a server action may take before its caller gives up on it.
export const ANSWER_MS = 10_000

// A server action's result, or an error after ANSWER_MS. Next runs a page's actions one at a
// time, and a navigation drops the queued ones: their promises never settle, so the lock
// below would never open. A late result is ignored: nothing reads `call` after the race.
export function answer<T>(call: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout>
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('no answer from the server')), ANSWER_MS)
    })
    return Promise.race([call, timeout]).finally(() => clearTimeout(timer))
}

interface Shared {
    form: ShownForm | null       // null on a page without the form
    setForm: (f: ShownForm | null) => void
    busy: boolean                // a load, a save or a confirmation runs: form and button are locked
    run: (work: () => Promise<void>) => Promise<void>  // runs `work` under that lock; wrap its server actions in `answer`
    refusal: string | null       // why the last confirmation did not happen
    setRefusal: (message: string | null) => void
}

const Context = createContext<Shared | null>(null)

export function useShownProfile() {
    const shared = useContext(Context)
    if (!shared) throw new Error('useShownProfile needs a ShownProfileProvider (AppShell)')
    return shared
}

export function ShownProfileProvider({ children }: { children: React.ReactNode }) {
    const [form, setForm] = useState<ShownForm | null>(null)
    const [running, setRunning] = useState(0)
    const [refusal, setRefusal] = useState<string | null>(null)
    const run = useCallback(async (work: () => Promise<void>) => {
        setRunning((n) => n + 1)
        setRefusal(null)
        try { await work() } finally { setRunning((n) => n - 1) }
    }, [])
    return <Context.Provider value={{ form, setForm, busy: running > 0, run, refusal, setRefusal }}>{children}</Context.Provider>
}
