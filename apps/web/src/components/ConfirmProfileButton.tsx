'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { confirmCandidateProfile } from '@/lib/profile-actions'
import { useShownProfile } from './ShownProfile'

// The confirmation gate (#227): the one click that lets the worker spend on model stages.
// It confirms the version the user can see (#469): the profile form's where the page has
// one, and then only while the form holds no unsaved edit; else the `version` the page was
// rendered with. A refusal stays on screen while the form and the checklist re-read.
export function ConfirmProfileButton({ version }: { version: number }) {
    const router = useRouter()
    const { form } = useShownProfile()
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const shown = form ? form.version : version
    const confirm = async () => {
        if (shown === null) return
        setBusy(true)
        try {
            const res = await confirmCandidateProfile(shown)
            setError(res.success ? null : res.error ?? 'Could not confirm')
            if (!res.success) await form?.reload()
            router.refresh()
        } catch (e: any) {
            setError(`Could not confirm: ${e.message}`)
        } finally {
            setBusy(false)
        }
    }
    return (
        // One row: the note appears when a form field loses focus, and a new line would move
        // the form's Save button from under the click that took the focus.
        <div className="flex items-center gap-3">
            <Button size="sm" onClick={confirm} disabled={busy || shown === null || !!form?.dirty}>Confirm profile and start evaluating</Button>
            {error && <span role="alert" className="text-sm text-red-600">{error}</span>}
            {form?.dirty && <span>The form below has unsaved changes: save or discard them first.</span>}
        </div>
    )
}
