'use client'

import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { useEffect, useState } from 'react'

// Collapses the sidebar to a rail of icons, or widens it back. The choice is stored in
// localStorage and set on <html data-sidebar> (read before paint by layout.tsx). Before a choice
// is made the width follows the screen, so the button flips whatever is shown now.
export function SidebarToggle() {
    const [rail, setRail] = useState(false)
    useEffect(() => {
        const aside = document.querySelector('[data-shell-side]')
        const read = () => setRail(aside instanceof HTMLElement && aside.offsetWidth < 100)
        // The grid animates its width, so a read on resize can land mid-way: read again when it settles.
        const shell = aside?.parentElement
        read()
        window.addEventListener('resize', read)
        shell?.addEventListener('transitionend', read)
        return () => {
            window.removeEventListener('resize', read)
            shell?.removeEventListener('transitionend', read)
        }
    }, [])
    const flip = () => {
        const next = rail ? 'expanded' : 'collapsed'
        document.documentElement.dataset.sidebar = next
        try { localStorage.setItem('sidebar', next) } catch { /* private mode: the choice lasts this page */ }
        setRail(!rail)
    }
    const Icon = rail ? PanelLeftOpen : PanelLeftClose
    return (
        <button type="button" onClick={flip} title={rail ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'}
            className="hidden h-8 w-full items-center gap-2.5 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:text-sidebar-foreground md:flex">
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            <span className="shell-label">Collapse</span>
        </button>
    )
}
