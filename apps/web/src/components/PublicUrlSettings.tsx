'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { tellWriteFailed } from '@/lib/answer'
import { checkPublicUrl, setPublicUrl } from '@/lib/public-url-actions'
import type { CheckResult } from '@/lib/mcp/oauth/check'
import { toast } from 'sonner'

// Settings, "Public URL" (#421): where a tunnel exposes the MCP port for clients that call from their
// vendor's cloud. Saving it checks it at once; the check can be run again.
export function PublicUrlSettings({ url, onSaved }: { url: string | null; onSaved: (url: string | null) => void }) {
    const [typed, setTyped] = useState(url ?? '')
    const [busy, setBusy] = useState(false)
    const [check, setCheck] = useState<CheckResult | null>(null)
    useEffect(() => setTyped(url ?? ''), [url])

    const runCheck = async () => {
        setBusy(true)
        try {
            const r = await checkPublicUrl()
            if (!r.success) toast.error(r.error)
            else setCheck(r.result)
        } catch (e) {
            tellWriteFailed(e)
        }
        setBusy(false)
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
        onSaved(saved)
        if (saved) await runCheck()
    }

    return (
        <div className="space-y-2">
            <h3 className="text-sm font-medium">Public URL, for hosted clients</h3>
            <p className="text-sm text-muted-foreground">
                claude.ai calls from its vendor&apos;s cloud, so it needs the MCP port at a public https address on port 443,
                which a tunnel you run provides (docs/SETUP.md, Path D). Give its own hostname, or a path such as{' '}
                <code>/ats</code> on a hostname whose root another app owns. While it is set, this address serves the documents
                with which a client finds where to sign in; sign-in itself is not built yet, so connect with a key as a request
                header.
            </p>
            <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); save(typed) }}>
                <div className="space-y-1">
                    <Label htmlFor="public-url">Public URL</Label>
                    <Input id="public-url" value={typed} maxLength={200} placeholder="https://box.example.ts.net" className="w-80"
                        autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
                </div>
                <Button type="submit" disabled={busy || !typed.trim() || typed.trim() === url}>Save</Button>
                {url && <Button type="button" variant="outline" disabled={busy} onClick={runCheck}>Check</Button>}
                {url && <Button type="button" variant="outline" disabled={busy} onClick={() => save('')}>Clear</Button>}
            </form>
            {url && <p className="text-sm">Server URL for a client: <code>{url}/mcp</code></p>}
            {check && (
                <>
                    <ul aria-label="Check of the public URL" className="space-y-1 text-sm">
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
