import Link from 'next/link'
import { ArrowLeft, Check } from 'lucide-react'
import { RememberPage } from './SettingsMenu'
import { SETUP_STEPS, setupHref, stepIndex, type SetupStep } from '@/lib/setup-steps'

const line = 'flex h-9 shrink-0 items-center gap-2 rounded-md px-2.5 text-sm whitespace-nowrap transition-colors'

// The sidebar during setup: Back, then the steps. A step can be opened once those before it are done.
export function SetupMenu({ shown, next }: { shown: SetupStep; next: SetupStep }) {
    const reached = stepIndex(next)
    return (
        <>
            <RememberPage />
            <Link href="/jobs" className={`${line} text-muted-foreground hover:text-sidebar-foreground`}>
                <ArrowLeft className="size-4 shrink-0" aria-hidden="true" />Back
            </Link>
            <nav aria-label="Setup" className="flex shrink-0 gap-0.5 md:flex-col">
                {SETUP_STEPS.map(({ id, label }, i) => i > reached
                    ? <span key={id} className={`${line} text-muted-foreground/60`}>{label}</span>
                    : (
                        <Link key={id} href={setupHref(id)} aria-current={shown === id ? 'step' : undefined}
                            className={`${line} ${shown === id ? 'bg-sidebar-accent text-sidebar-accent-foreground shadow-[0_0_0_1px_var(--sidebar-border)]'
                                : 'text-muted-foreground hover:text-sidebar-foreground'}`}>
                            {label}{i < reached && <Check className="ml-auto size-4" role="img" aria-label="done" />}
                        </Link>
                    ))}
            </nav>
        </>
    )
}
