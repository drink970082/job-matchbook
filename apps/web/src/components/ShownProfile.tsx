'use client'

import { createContext, useContext, useState } from 'react'

// What the profile form on this page shows, for the checklist's Confirm button (#469).
// They are siblings under AppShell and read the profile separately, so without this the
// button could confirm a version the form does not show. `form` is null on a page without one.
export interface ShownForm {
    version: number | null  // the stored version the form was filled from; null = none, or still loading
    dirty: boolean          // it holds edits that are not saved
    reload: () => Promise<void>  // show what is stored now, unless that would drop an edit
}

const Context = createContext<{ form: ShownForm | null; setForm: (f: ShownForm | null) => void }>(
    { form: null, setForm: () => {} })

export const useShownProfile = () => useContext(Context)

export function ShownProfileProvider({ children }: { children: React.ReactNode }) {
    const [form, setForm] = useState<ShownForm | null>(null)
    return <Context.Provider value={{ form, setForm }}>{children}</Context.Provider>
}
