'use client'

import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { confirmCandidateProfile } from '@/lib/profile-actions'
import { answer, failedOnServer } from '@/lib/answer'
import { useShownProfile } from './ShownProfile'

// The confirmation gate (#227): the one click that lets the worker spend on model stages.
// On a page with the profile form it confirms the version that form shows, and only while the
// form holds no unsaved edit (#469); elsewhere the `version` the page was last rendered with.
// A refusal stays on screen while the form and the checklist re-read.
export function ConfirmProfileButton({ version }: { version: number }) {
    const router = useRouter()
    const { form, busy, run, refusal, setRefusal } = useShownProfile()
    const shown = form ? form.version : version
    const confirm = () => run(async () => {
        if (shown === null) return
        try {
            const res = await answer(confirmCandidateProfile(shown))
            if (!res.success) {
                setRefusal(res.error ?? 'Could not confirm')
                await form?.reload()
            }
            router.refresh()
        } catch (e: any) {
            if (failedOnServer(e)) return setRefusal('Could not confirm')
            // It may be stored a moment later; confirming twice is harmless.
            setRefusal('The confirmation got no answer and may not have happened. If this button is still here, confirm again.')
            router.refresh()
        }
    })
    return (
        // One row: the note appears when a form field loses focus, and a new line would move
        // the form's Save button from under the click that took the focus.
        <div className="flex items-center gap-3">
            {/* Not the second half of a double click: a refusal between the two would have put
                another version on the page, which nobody has read yet. */}
            <Button size="sm" onClick={(e) => { if (e.detail < 2) confirm() }}
                disabled={busy || shown === null || !!form?.dirty}>Confirm profile and start evaluating</Button>
            {refusal && <span role="alert" className="text-sm text-red-600">{refusal}</span>}
            {form?.news && <span>{form.news}</span>}
            {form?.dirty && <span>Your profile in Settings has unsaved changes: save or discard them first.</span>}
            {form && shown === null && !form.dirty && !busy && (
                <>
                    <span>The profile in Settings does not show what is stored yet.</span>
                    <Button size="sm" variant="outline" onClick={() => run(form.reload)}>Show it</Button>
                </>
            )}
        </div>
    )
}
