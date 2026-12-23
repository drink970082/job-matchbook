'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { tellWriteFailed } from '@/lib/answer'
import { checkPublicUrl, createConnectCode, setPublicUrl } from '@/lib/public-url-actions'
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
            <p className="text-sm text-muted-foreground">Only for claude.ai, ChatGPT or the Gemini app: they call from the internet.</p>
            <details className="text-sm text-muted-foreground">
                <summary className="cursor-pointer">What it needs</summary>
                A public https address on port 443 that leads to the MCP port, which a tunnel you run provides (docs/SETUP.md, Path D).
                Give its own hostname, or a path such as <code>/ats</code> on a hostname whose root another app owns. While it is set, a
                hosted client signs in at this address with OAuth: you approve it with a connect code from here, and it appears under
                Connected clients.
            </details>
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
            {url && <ConnectCode />}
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

// "Connect a hosted AI client" (#421): one connect code at a time, shown here once. The operator adds
// the server URL in the AI client, on any device, and types the code on the sign-in page it opens.
function ConnectCode() {
    const [made, setMade] = useState<{ code: string; expires_at: string; server_url: string } | null>(null)
    const [busy, setBusy] = useState(false)
    const make = async () => {
        setBusy(true)
        try {
            const r = await createConnectCode()
            if (!r.success) toast.error(r.error)
            else setMade(r)
        } catch (e) {
            tellWriteFailed(e)
        }
        setBusy(false)
    }
    return (
        <section aria-label="Connect a hosted AI client" className="space-y-2">
            <h4 className="text-sm font-medium">Connect a hosted AI client</h4>
            <p className="text-sm text-muted-foreground">
                In claude.ai, ChatGPT or the Gemini app, add a custom connector with the server URL above. Its sign-in page asks
                for a connect code: make one here when you are about to approve, and enter a code only for a connection you
                started yourself. A code works once, for 10 minutes; a new one replaces it.
            </p>
            <Button type="button" variant="outline" disabled={busy} onClick={make}>Make a connect code</Button>
            {made && (
                <p className="text-sm">
                    Connect code: <code className="text-base font-semibold tracking-widest">{made.code}</code>, valid until{' '}
                    {new Date(made.expires_at).toLocaleTimeString()}, for <code>{made.server_url}</code>
                </p>
            )}
        </section>
    )
}
