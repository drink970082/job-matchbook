'use client'

import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ConnectionTemplates } from './ConnectionTemplates'
import { CopyBlock } from './CopyBlock'
import { tellWriteFailed } from '@/lib/answer'
import { createClientKey, getConnectedClients, revokeClientKey, revokeGrant, type ConnectedClient } from '@/lib/client-key-actions'
import { getPublicUrl } from '@/lib/public-url-actions'
import { PublicUrlSettings } from './PublicUrlSettings'
import type { McpTemplates } from '@/lib/mcp/templates'
import { toast } from 'sonner'

const time = (at: string | null) => (at ? new Date(at).toLocaleString() : '')

// Settings, "Connect an AI client": make a key, see it once inside each client's text, the list of
// what can connect (keys and OAuth grants), and the public URL. The key lives in this component's
// state alone: leaving the page loses it.
export function ConnectedClients({ templates }: { templates: McpTemplates }) {
    const [clients, setClients] = useState<ConnectedClient[] | null>(null)
    const [name, setName] = useState('')
    const [scope, setScope] = useState<ConnectedClient['scope']>('read_write')
    const [created, setCreated] = useState<{ name: string; key: string } | null>(null)
    const [busy, setBusy] = useState(false)
    const [publicUrl, setPublicUrl] = useState<string | null>(null)

    const load = () => getConnectedClients().then(setClients)
        .catch(() => toast.error('Could not load the connected clients'))
    useEffect(() => {
        load()
        getPublicUrl().then(setPublicUrl).catch(() => toast.error('Could not load the public URL'))
        // The browser's Back can restore a page it kept in memory, state included: the key leaves the
        // DOM before the page is frozen, not at React's next scheduled render.
        const forget = () => flushSync(() => setCreated(null))
        window.addEventListener('pagehide', forget)
        return () => window.removeEventListener('pagehide', forget)
    }, [])

    const act = async (write: () => Promise<void>) => {
        setBusy(true)
        try {
            await write()
        } catch (e) {
            tellWriteFailed(e)
        }
        await load() // after a lost answer too: the list says what was stored
        setBusy(false)
    }
    const create = () => act(async () => {
        const r = await createClientKey(name, scope)
        if (!r.success) { toast.error(r.error); return }
        setCreated({ name: name.trim(), key: r.key })
        setName('')
    })
    const revoke = (c: ConnectedClient) => window.confirm(c.kind === 'grant'
        ? `Revoke the grant of "${c.name}" (${c.redirect_host ?? 'unknown host'})? The client stops working at once.`
        : `Revoke the key "${c.name}"? The client that uses it stops working at once.`)
        && act(async () => {
            const r = await (c.kind === 'grant' ? revokeGrant(c.id!) : revokeClientKey(c.id!))
            if (!r.success) toast.error(r.error ?? 'Failed')
        })

    return (
        <div className="space-y-4">
            <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); create() }}>
                <div className="space-y-1">
                    <Label htmlFor="client-key-name">Name of the new key</Label>
                    <Input id="client-key-name" value={name} maxLength={80} placeholder="Claude on my laptop" className="w-64"
                        autoComplete="off" onChange={(e) => setName(e.target.value)} />
                </div>
                <div className="space-y-1">
                    <Label htmlFor="client-key-scope">It may</Label>
                    <select id="client-key-scope" value={scope} onChange={(e) => setScope(e.target.value as ConnectedClient['scope'])}
                        className="flex h-9 rounded-md border bg-transparent px-3 text-sm">
                        <option value="read_write">Read and write</option>
                        <option value="read">Read only</option>
                    </select>
                </div>
                <Button type="submit" disabled={busy || !name.trim()}>Create key</Button>
            </form>
            {created && (
                <section aria-label="New key" className="space-y-3 rounded-md border border-amber-500/40 p-3 text-sm">
                    <p>
                        This is the only time the key for {created.name} is shown. Copy the text of your client now: leaving
                        this page loses the key, and the way back is a new one.
                    </p>
                    <CopyBlock label="Key" text={created.key} />
                    <ConnectionTemplates templates={templates} clientKey={created.key} publicUrl={publicUrl} />
                    <Button type="button" variant="outline" size="sm" onClick={() => setCreated(null)}>Done, hide the key</Button>
                </section>
            )}
            <div className="space-y-2">
                <h3 className="text-sm font-medium">Connected clients</h3>
                {clients && clients.length === 0 && <p className="text-sm text-muted-foreground">No key or grant yet, so no client can connect.</p>}
                {clients && clients.length > 0 && (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                            <thead className="text-xs text-muted-foreground">
                                <tr>{['Name', 'Kind', 'It may', 'Created', 'Last used', ''].map((h) => <th key={h} className="py-1 pr-4 font-medium">{h}</th>)}</tr>
                            </thead>
                            <tbody>
                                {clients.map((c) => (
                                    <tr key={`${c.kind}-${c.id ?? c.name}`} className={`border-t ${c.revoked_at ? 'text-muted-foreground' : ''}`}>
                                        <td className="break-words py-1.5 pr-4">{c.name}{c.kind === 'grant' && <> via {c.redirect_host ?? 'unknown host'}</>}</td>
                                        <td className="py-1.5 pr-4">{c.kind === 'env' ? <>Key from <code>.env</code></>
                                            : c.kind === 'grant' ? <>Sign-in{!c.revoked_at && c.inactive === 'other_url' ? ', inactive while the public URL differs'
                                                : !c.revoked_at && c.inactive === 'no_url' ? ', inactive: the public URL is not set' : ''}</> : 'Key'}</td>
                                        <td className="py-1.5 pr-4">{c.scope === 'read_write' ? 'Read and write' : 'Read only'}</td>
                                        <td className="py-1.5 pr-4">{time(c.created_at)}</td>
                                        <td className="py-1.5 pr-4">{c.kind === 'env' ? 'not recorded' : time(c.last_used_at) || 'never'}</td>
                                        <td className="py-1.5 text-right">
                                            {c.kind === 'env' ? <span className="text-xs text-muted-foreground">Remove it in <code>.env</code></span>
                                                : c.revoked_at ? <span className="text-xs">Revoked {time(c.revoked_at)}</span>
                                                    : <Button type="button" variant="outline" size="sm" className="h-6 px-2 text-xs" disabled={busy}
                                                        aria-label={`Revoke ${c.name}`} onClick={() => revoke(c)}>Revoke</Button>}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
            <PublicUrlSettings url={publicUrl} onSaved={setPublicUrl} />
        </div>
    )
}
