'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { tellWriteFailed } from '@/lib/answer'
import { setPublicUrl } from '@/lib/public-url-actions'
import type { CheckResult } from '@/lib/mcp/oauth/check'
import { toast } from 'sonner'

// The public URL (#421): where a tunnel exposes the MCP port for clients that call from their
// vendor's cloud. Its owner checks it, on save and on request, and passes the result in.
export function PublicUrlSettings({ url, check, onCheck, onSaved }: {
    url: string | null; check: CheckResult | null; onCheck: () => Promise<void>; onSaved: (url: string | null) => Promise<void> | void
}) {
    const [typed, setTyped] = useState(url ?? '')
    const [busy, setBusy] = useState(false)
    useEffect(() => setTyped(url ?? ''), [url])

    const run = async (work: () => Promise<void>) => {
        setBusy(true)
        await work()
        setBusy(false)
    }
    const save = (value: string) => run(async () => {
        try {
            const r = await setPublicUrl(value)
            if (r.success) await onSaved(r.url)
            else toast.error(r.error)
        } catch (e) {
            tellWriteFailed(e)
        }
    })

    return (
        <div className="space-y-2">
            <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); save(typed) }}>
                <div className="w-full max-w-80 space-y-1">
                    <Label htmlFor="public-url">Public URL</Label>
                    <Input id="public-url" value={typed} maxLength={200} placeholder="https://box.example.ts.net"
                        autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
                </div>
                <Button type="submit" disabled={busy || !typed.trim() || typed.trim() === url}>Save</Button>
                {url && <Button type="button" variant="outline" disabled={busy} onClick={() => run(onCheck)}>Check</Button>}
                {url && <Button type="button" variant="outline" disabled={busy} onClick={() => save('')}>Clear</Button>}
            </form>
            {check && (
                <>
                    <ul aria-label="Check of the public URL" className="space-y-1 break-words text-sm">
                        {check.lines.map((l) => (
                            <li key={l.what} className={l.ok ? '' : 'text-destructive'}>{l.ok ? 'ok' : 'failed'}: {l.what}, {l.detail}</li>
                        ))}
                    </ul>
                    <p className="text-sm text-muted-foreground">{check.note}</p>
                </>
            )}
        </div>
    )
}
