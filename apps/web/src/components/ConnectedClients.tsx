'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { tellWriteFailed } from '@/lib/answer'
import { getConnectedClients, revokeClientKey, revokeGrant, type ConnectedClient } from '@/lib/client-key-actions'
import { ago } from '@/lib/utils'
import { toast } from 'sonner'

// `load` reads the list again and returns it; `quiet` says nothing when that fails.
export interface Clients { list: ConnectedClient[] | null; load: (quiet?: boolean) => Promise<ConnectedClient[] | null> }

export function useClients(): Clients {
    const [list, setList] = useState<ConnectedClient[] | null>(null)
    const load = useCallback((quiet = false) => getConnectedClients().then((l) => { setList(l); return l })
        .catch(() => { if (!quiet) toast.error('Could not load the connected clients'); return null }), [])
    useEffect(() => { load() }, [load])
    return { list, load }
}

// A client that has connected: its key was used, or its sign-in was completed (a grant is stored on
// approval, before the client has exchanged its code).
export const hasConnected = (c: ConnectedClient) => !c.revoked_at && !c.inactive && !!c.last_used_at

const detail = (c: ConnectedClient) => [
    c.kind === 'env' ? 'Key from .env' : c.kind === 'grant' ? `Signs in from ${c.redirect_host ?? 'an unknown host'}` : null,
    c.scope === 'read' ? 'read only' : null,
    c.created_at ? `added ${ago(c.created_at)}` : null, // tells two keys of one client apart
    c.revoked_at ? `revoked ${ago(c.revoked_at)}` : c.inactive === 'other_url' ? 'off: the public URL has changed' : c.inactive === 'no_url' ? 'off: no public URL is set'
        : c.kind === 'env' ? null : c.last_used_at ? `last used ${ago(c.last_used_at)}` : 'not used yet',
].filter(Boolean).join(', ')

// Every key and OAuth grant (#550, #421), each with Revoke; the revoked ones folded.
export function ConnectedClients({ clients }: { clients: Clients }) {
    const [busy, setBusy] = useState(false)
    const { list, load } = clients
    const revoke = async (c: ConnectedClient) => {
        if (!window.confirm(c.kind === 'grant'
            ? `Revoke the grant of "${c.name}" (${c.redirect_host ?? 'unknown host'})? The client stops working at once.`
            : `Revoke the key "${c.name}"? The client that uses it stops working at once.`)) return
        setBusy(true)
        try {
            const r = await (c.kind === 'grant' ? revokeGrant(c.id!) : revokeClientKey(c.id!))
            if (!r.success) toast.error(r.error ?? 'Failed')
        } catch (e) {
            tellWriteFailed(e)
        }
        await load() // after a lost answer too: the list says what was stored
        setBusy(false)
    }
    if (!list) return null
    const row = (c: ConnectedClient) => (
        <li key={`${c.kind}-${c.id ?? c.name}`} className="flex items-center justify-between gap-4 py-2.5">
            <div className="min-w-0">
                <p className={`break-words text-sm font-medium ${c.revoked_at ? 'text-muted-foreground' : ''}`}>{c.name}</p>
                <p className="text-sm text-muted-foreground">{detail(c)}</p>
            </div>
            {!c.revoked_at && (c.kind === 'env' ? <span className="shrink-0 text-sm text-muted-foreground">Remove it in .env</span>
                : <Button type="button" variant="outline" size="sm" className="shrink-0" disabled={busy} aria-label={`Revoke ${c.name}`} onClick={() => revoke(c)}>Revoke</Button>)}
        </li>
    )
    const live = list.filter((c) => !c.revoked_at)
    const revoked = list.filter((c) => c.revoked_at)
    return (
        <div className="space-y-3">
            {live.length ? <ul aria-label="Connected clients" className="divide-y border-y">{live.map(row)}</ul>
                : <p className="text-sm text-muted-foreground">None yet.</p>}
            {revoked.length > 0 && (
                <details>
                    <summary className="cursor-pointer text-sm text-muted-foreground">Revoked ({revoked.length})</summary>
                    <ul aria-label="Revoked clients" className="mt-2 divide-y border-y">{revoked.map(row)}</ul>
                </details>
            )}
        </div>
    )
}
