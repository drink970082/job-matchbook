'use client'

import { createContext, useCallback, useContext, useState } from 'react'

// What the profile form shows, for the Settings menu beside it: the sections with edits not saved.
export interface ShownForm {
    version: number | null       // the stored version the form shows; null = it shows none
    dirty: boolean               // it holds edits that are not saved
    edited: string               // the edited fields, joined by commas (Settings marks their sections)
    news: string | null          // what changed in the profile since the form last showed it
    reload: () => Promise<void>  // replace its fields with what is stored now; call inside `run`
}

interface Shared {
    form: ShownForm | null       // null on a page without the form
    setForm: (f: ShownForm | null) => void
    busy: boolean                // a load or a save runs: the form is locked
    run: (work: () => Promise<void>) => Promise<void>  // runs `work` under that lock; wrap its server actions in `answer`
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
    const run = useCallback(async (work: () => Promise<void>) => {
        setRunning((n) => n + 1)
        try { await work() } finally { setRunning((n) => n - 1) }
    }, [])
    return <Context.Provider value={{ form, setForm, busy: running > 0, run }}>{children}</Context.Provider>
}
