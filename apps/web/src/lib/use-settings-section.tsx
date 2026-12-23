'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { settingsHref, type SettingsSection, settingsSection } from './settings-sections'

const OPENED = 'settings-section'
const openSection = (id: SettingsSection) => window.dispatchEvent(new CustomEvent(OPENED, { detail: id }))
const plain = (e: React.MouseEvent) => !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)

// The section Settings shows. A switch is this page's own state and never a navigation: Next drops
// the server actions still running when it navigates, and those load and save the sections.
export function useSettingsSection(): SettingsSection {
    const asked = settingsSection(useSearchParams().get('section'))
    const [section, setSection] = useState(asked)
    useEffect(() => setSection(asked), [asked])
    useEffect(() => {
        const old = window.location.hash.slice(1) // an old link: /settings#ai-client
        if (old && settingsSection(old) === old) setSection(old)
        const opened = (e: Event) => setSection((e as CustomEvent<SettingsSection>).detail)
        window.addEventListener(OPENED, opened)
        return () => window.removeEventListener(OPENED, opened)
    }, [])
    return section
}

// Keeps the address on the shown section, for a reload. It runs on each render, since a refresh
// writes Next's own address back; the prototype's method is the one Next has not wrapped.
export function useSectionInAddress(section: SettingsSection) {
    useEffect(() => {
        if (window.location.pathname !== '/settings' || settingsSection(new URLSearchParams(window.location.search).get('section')) === section) return
        History.prototype.replaceState.call(window.history, window.history.state, '', settingsHref(section))
    })
}

// Brings the top of the section into view when one is opened: after it is on the page, whose height
// limits the scroll. With nothing above the section that is the top of the page, menu included; with the setup
// checklist above, the section itself.
export function useSectionInView(top: React.RefObject<HTMLElement | null>) {
    const [opened, setOpened] = useState(0)
    useEffect(() => {
        if (window.location.search || window.location.hash) setOpened(1) // a link to a section, from another page
        const open = () => setOpened((n) => n + 1)
        window.addEventListener(OPENED, open)
        return () => window.removeEventListener(OPENED, open)
    }, [])
    useEffect(() => {
        const at = top.current?.getBoundingClientRect().top
        if (!opened || at === undefined) return
        if (at + window.scrollY < 200) window.scrollTo(0, 0)
        else if (at < 0 || at > window.innerHeight / 3) top.current?.scrollIntoView()
    }, [opened, top])
}

// One line of the Settings menu: switches in place.
export function SectionLink({ section, ...rest }: { section: SettingsSection } & Omit<React.ComponentProps<typeof Link>, 'href'>) {
    return <Link {...rest} href={settingsHref(section)} onClick={(e) => {
        if (!plain(e)) return
        e.preventDefault()
        openSection(section)
    }} />
}

// A link to a section from any page, Settings itself included.
export function SettingsLink({ section, children }: { section: SettingsSection; children: React.ReactNode }) {
    return <Link className="underline" href={settingsHref(section)} onClick={(e) => { if (plain(e)) openSection(section) }}>{children}</Link>
}
