'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { tellWriteFailed } from '@/lib/answer'
import { checkPublicUrl, setPublicUrl } from '@/lib/public-url-actions'
import type { CheckResult } from '@/lib/mcp/oauth/check'
import { toast } from 'sonner'

// The public address (#421): where a tunnel exposes the MCP port for clients that call from their
// vendor's cloud. Saving it checks it at once; the check can be run again.
export function PublicUrlSettings({ url, onSaved }: { url: string | null; onSaved: (url: string | null, answers: boolean) => void }) {
    const [typed, setTyped] = useState(url ?? '')
    const [busy, setBusy] = useState(false)
    const [check, setCheck] = useState<CheckResult | null>(null)
    useEffect(() => setTyped(url ?? ''), [url])

    const runCheck = async (): Promise<boolean> => {
        let ok = false
        setBusy(true)
        try {
            const r = await checkPublicUrl()
            if (!r.success) toast.error(r.error)
            else { setCheck(r.result); ok = !!r.result?.ok }
        } catch (e) {
            tellWriteFailed(e)
        }
        setBusy(false)
        return ok
    }
    const save = async (value: string) => {
        setBusy(true)
        setCheck(null)
        let saved: string | null | undefined
        try {
            const r = await setPublicUrl(value)
            if (!r.success) toast.error(r.error)
            else saved = r.url
        } catch (e) {
            tellWriteFailed(e)
        }
        setBusy(false)
        if (saved === undefined) return
        onSaved(saved, saved ? await runCheck() : false)
    }

    return (
        <div className="space-y-2">
            <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); save(typed) }}>
                <div className="space-y-1">
                    <Label htmlFor="public-url">Public address</Label>
                    <Input id="public-url" value={typed} maxLength={200} placeholder="https://box.example.ts.net" className="w-80"
                        autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
                </div>
                <Button type="submit" disabled={busy || !typed.trim() || typed.trim() === url}>Save</Button>
                {url && <Button type="button" variant="outline" disabled={busy} onClick={runCheck}>Check</Button>}
                {url && <Button type="button" variant="outline" disabled={busy} onClick={() => save('')}>Clear</Button>}
            </form>
            {check && (
                <>
                    <ul aria-label="Check of the public address" className="space-y-1 text-sm">
                        {check.lines.map((l) => (
                            <li key={l.what} className={l.ok ? '' : 'text-destructive'}>{l.ok ? 'ok' : 'failed'}: {l.what}, {l.detail}</li>
                        ))}
                    </ul>
                    <p className="text-xs text-muted-foreground">{check.note}</p>
                </>
            )}
        </div>
    )
}
