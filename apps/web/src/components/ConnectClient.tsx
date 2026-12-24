'use client'

import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { tellWriteFailed } from '@/lib/answer'
import { createClientKey, type ConnectedClient } from '@/lib/client-key-actions'
import { createConnectCode, getPublicUrl } from '@/lib/public-url-actions'
import type { McpTemplates } from '@/lib/mcp/templates'
import { CopyBlock } from './CopyBlock'
import { PublicUrlSettings } from './PublicUrlSettings'
import type { Clients } from './ConnectedClients'
import { toast } from 'sonner'

// On this computer: a key inside one text. `run` says what to do with it, `check` how to see it worked.
const LOCAL = {
    'claude-code': { name: 'Claude Code', file: 'claude-code.txt', run: 'Run this once in a terminal.', check: 'Start claude and type /mcp.' },
    codex: { name: 'Codex', file: 'codex.txt', run: 'Run both lines in a terminal. Put the first in your shell profile too: codex reads the key there each time.', check: 'Start codex and type /mcp.' },
    antigravity: { name: 'Antigravity CLI', file: 'antigravity.txt', run: 'Run this once in a terminal.', check: 'Start agy and type /mcp.' },
    'claude-desktop': { name: 'Claude Desktop', file: 'claude-desktop.json', run: 'In Claude Desktop: Settings, Developer, Edit Config. Add this, then restart it. It needs Node.js.', check: 'Open the tools menu of a chat: ats is listed.' },
    other: { name: 'Another client', file: null, run: 'Add an MCP server (streamable HTTP) with this address and header.', check: 'Ask it to call get_setup_status.' },
} as const
// On the web: it calls from its vendor's servers, and signs in with a connect code.
const HOSTED = {
    'claude-ai': { name: 'claude.ai', open: 'In claude.ai, open Customize, Connectors, Add, "Add custom connector".' },
    chatgpt: { name: 'ChatGPT', open: 'In ChatGPT, add a custom app or connector.' },
    gemini: { name: 'Gemini app', open: 'In the Gemini app, add a custom app.' },
} as const
type LocalId = keyof typeof LOCAL
type HostedId = keyof typeof HOSTED

const POLL_MS = 2000
const command = (text: string) => text.split('\n').filter((l) => !l.startsWith('#')).join('\n').trim()

// Connect an AI client: choose it, then see the steps of that one alone. In Settings and in Setup.
export function ConnectClient({ templates, url, clients }: { templates: McpTemplates; url: string; clients: Clients }) {
    const [picked, setPicked] = useState<LocalId | HostedId | null>(null)
    const group = (label: string, options: Record<string, { name: string }>) => (
        <fieldset>
            <legend className="pb-2 text-sm text-muted-foreground">{label}</legend>
            <div className="flex flex-wrap gap-2">
                {Object.entries(options).map(([id, { name }]) => (
                    <Button key={id} type="button" variant={picked === id ? 'default' : 'outline'} aria-pressed={picked === id}
                        onClick={() => setPicked(id as LocalId | HostedId)}>{name}</Button>
                ))}
            </div>
        </fieldset>
    )
    return (
        <div className="space-y-5">
            {group('On this computer', LOCAL)}
            {group('On the web or your phone', HOSTED)}
            {picked && (picked in LOCAL ? <Local key={picked} id={picked as LocalId} templates={templates} url={url} clients={clients} />
                : <Hosted key={picked} id={picked as HostedId} url={url} clients={clients} />)}
        </div>
    )
}

function Steps({ label, children }: { label: string; children: React.ReactNode }) {
    return <ol aria-label={label} className="list-decimal space-y-4 pl-5 text-sm marker:font-medium">{children}</ol>
}

function Outcome({ name, connected }: { name: string; connected: boolean }) {
    return (
        <p role="status" className="flex items-center gap-2 text-sm font-medium">
            {connected ? <><Check className="size-4" aria-hidden="true" />{name} is connected.</> : <span className="font-normal text-muted-foreground">Waiting for {name} to connect.</span>}
        </p>
    )
}

// Whether a client that was not there before has connected: asked for while `waiting`.
function useArrival(clients: Clients, waiting: boolean, arrived: (list: ConnectedClient[]) => boolean) {
    const [connected, setConnected] = useState(false)
    const { load } = clients
    const test = useRef(arrived)
    test.current = arrived
    useEffect(() => {
        if (!waiting) { setConnected(false); return }
        let over = false
        const poll = async () => {
            while (!over) {
                await new Promise((r) => setTimeout(r, POLL_MS))
                if (over || document.hidden) continue
                const list = await load(true)
                if (!over && list && test.current(list)) { setConnected(true); return }
            }
        }
        poll()
        return () => { over = true }
    }, [waiting, load])
    return connected
}

// The key lives in this component's state alone: choosing another client or leaving the page loses it.
function Local({ id, templates, url, clients }: { id: LocalId; templates: McpTemplates; url: string; clients: Clients }) {
    const { name, file, run, check } = LOCAL[id]
    const [readOnly, setReadOnly] = useState(false)
    const [key, setKey] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    useEffect(() => {
        // The browser's Back can restore a page it kept in memory, state included: the key leaves the
        // DOM before the page is frozen, not at React's next scheduled render.
        const forget = () => flushSync(() => setKey(null))
        window.addEventListener('pagehide', forget)
        return () => window.removeEventListener('pagehide', forget)
    }, [])
    // Newest first: the first live key of this name is the one made here.
    const connected = useArrival(clients, key !== null, (list) => !!list.find((c) => c.kind === 'key' && c.name === name && !c.revoked_at)?.last_used_at)

    const create = async () => {
        setBusy(true)
        try {
            const r = await createClientKey(name, readOnly ? 'read' : 'read_write')
            if (r.success) setKey(r.key)
            else toast.error(r.error)
        } catch (e) {
            tellWriteFailed(e)
        }
        await clients.load()
        setBusy(false)
    }
    if (key === null) {
        return (
            <div className="space-y-3 border-t pt-5">
                <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
                    Read only: it can change nothing here
                </label>
                <Button type="button" disabled={busy} onClick={create}>{file === null ? 'Create a key' : file.endsWith('.json') ? `Create the config for ${name}` : `Create the command for ${name}`}</Button>
            </div>
        )
    }
    return (
        <div className="space-y-4 border-t pt-5">
            <Steps label={`Connect ${name}`}>
                <li className="space-y-2">
                    <p>{run}</p>
                    {file === null ? <><CopyBlock label="Address" text={url} /><CopyBlock label="Header" text={`Authorization: Bearer ${key}`} /></>
                        : <CopyBlock label={name} text={command(templates[file]).replaceAll('<key>', key)} />}
                    <p className="text-muted-foreground">It holds a key that is shown only now. If you lose it, make a new one.</p>
                </li>
                <li>{check}</li>
            </Steps>
            <Outcome name={name} connected={connected} />
        </div>
    )
}

function Hosted({ id, url, clients }: { id: HostedId; url: string; clients: Clients }) {
    const { name, open } = HOSTED[id]
    // undefined: not read yet.
    const [publicUrl, setPublicUrl] = useState<string | null | undefined>(undefined)
    const [silent, setSilent] = useState<string | null>(null) // saved, but its check failed
    const [made, setMade] = useState<{ code: string; expires_at: string; known: number[] } | null>(null)
    const [busy, setBusy] = useState(false)
    useEffect(() => { getPublicUrl().then(setPublicUrl).catch(() => toast.error('Could not load the public address')) }, [])
    const connected = useArrival(clients, made !== null, (list) => list.some((c) => c.kind === 'grant' && !c.revoked_at && !made?.known.includes(c.id!)))
    const make = async () => {
        setBusy(true)
        try {
            const known = ((await clients.load()) ?? clients.list ?? []).filter((c) => c.kind === 'grant').map((c) => c.id!)
            const r = await createConnectCode()
            if (r.success) setMade({ ...r, known })
            else toast.error(r.error)
        } catch (e) {
            tellWriteFailed(e)
        }
        setBusy(false)
    }
    if (publicUrl === undefined) return null
    if (publicUrl === null) {
        return (
            <div className="space-y-4 border-t pt-5">
                <p className="text-sm">
                    {name} runs on its vendor&apos;s servers, so it cannot reach this computer yet. Give this computer a public address first, once for all of them.
                </p>
                <Steps label="Get a public address">
                    <li>Install <a className="underline" href="https://tailscale.com/download" target="_blank" rel="noreferrer">Tailscale</a> on this computer and sign in. It is free.</li>
                    <li className="space-y-2">
                        <p>Run this. It opens only the port AI clients use, never these pages.</p>
                        <CopyBlock label="Terminal" text={`tailscale funnel --bg ${new URL(url).origin}`} />
                    </li>
                    <li className="space-y-2">
                        <p>Paste the https address it prints.</p>
                        <PublicUrlSettings url={null} onSaved={(saved, answers) => (answers ? setPublicUrl(saved) : setSilent(saved))} />
                        {silent && <Button type="button" variant="outline" onClick={() => setPublicUrl(silent)}>Use it anyway</Button>}
                    </li>
                </Steps>
                <OtherWays />
            </div>
        )
    }
    return (
        <div className="space-y-4 border-t pt-5">
            <Steps label={`Connect ${name}`}>
                <li>{open}</li>
                <li className="space-y-2">
                    <p>Paste this address. Leave client ID and secret empty.</p>
                    <CopyBlock label="Address" text={`${publicUrl}/mcp`} />
                </li>
                <li className="space-y-2">
                    <p>A Job Matchbook sign-in page opens. Make a code here and type it there.</p>
                    <Button type="button" variant={made ? 'outline' : 'default'} disabled={busy} onClick={make}>{made ? 'Make a new code' : 'Make a connect code'}</Button>
                    {made && (
                        <p>
                            <code className="text-lg font-semibold tracking-widest">{made.code}</code>
                            <span className="ml-3 text-muted-foreground">Works once, until {new Date(made.expires_at).toLocaleTimeString()}.</span>
                        </p>
                    )}
                    <p className="text-muted-foreground">Enter a code only for a connection you started yourself.</p>
                </li>
            </Steps>
            {made && <Outcome name={name} connected={connected} />}
            <details className="text-sm">
                <summary className="cursor-pointer font-medium">Public address</summary>
                <div className="mt-3 space-y-3">
                    <p className="text-muted-foreground">A change breaks every connection made with the old address.</p>
                    <PublicUrlSettings url={publicUrl} onSaved={(saved) => setPublicUrl(saved)} />
                    <OtherWays />
                </div>
            </details>
        </div>
    )
}

function OtherWays() {
    return (
        <p className="text-sm text-muted-foreground">
            Another tunnel, your own domain or a path on one: see{' '}
            <a className="underline" href="https://github.com/drink970082/job-matchbook/blob/main/docs/SETUP.md#path-d--ai-assistant-access-mcp" target="_blank" rel="noreferrer">the setup guide</a>.
        </p>
    )
}
