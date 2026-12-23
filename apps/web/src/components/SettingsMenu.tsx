'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { SETTINGS_SECTIONS } from '@/lib/settings-sections'
import { SectionLink, useSettingsSection } from '@/lib/use-settings-section'
import { useShownProfile } from './ShownProfile'

const KEY = 'page-before-settings'

// On every page but Settings: where its Back leads.
export function RememberPage() {
    useEffect(() => {
        try { sessionStorage.setItem(KEY, window.location.pathname + window.location.search) } catch { /* no storage: Back leads to Jobs */ }
    }, [])
    return null
}

// The sidebar inside Settings: back to the page before, then one line per section. A switch does
// not ask the server again, so edits not saved stay; their section is marked.
export function SettingsMenu() {
    const active = useSettingsSection()
    const edited = useShownProfile().form?.edited.split(',') ?? []
    const [back, setBack] = useState('/jobs')
    useEffect(() => {
        try {
            const stored = sessionStorage.getItem(KEY)
            if (stored && /^\/(?!\/)/.test(stored)) setBack(stored)
        } catch { /* no storage */ }
    }, [])
    const line = 'flex h-9 shrink-0 items-center gap-2 rounded-md px-2.5 text-sm whitespace-nowrap transition-colors'
    return (
        <>
            <Link href={back} className={`${line} text-muted-foreground hover:text-sidebar-foreground`}>
                <ArrowLeft className="size-4 shrink-0" aria-hidden="true" />Back
            </Link>
            <nav aria-label="Settings" className="flex shrink-0 gap-0.5 md:flex-col">
                {SETTINGS_SECTIONS.map(({ id, label, fields }) => (
                    <SectionLink key={id} section={id} aria-current={active === id ? 'page' : undefined}
                        className={`${line} ${active === id ? 'bg-sidebar-accent text-sidebar-accent-foreground shadow-[0_0_0_1px_var(--sidebar-border)]'
                            : 'text-muted-foreground hover:text-sidebar-foreground'}`}>
                        {label}
                        {fields.some((f) => edited.includes(f)) && <span className="ml-auto pl-2 text-muted-foreground">edited</span>}
                    </SectionLink>
                ))}
            </nav>
        </>
    )
}
