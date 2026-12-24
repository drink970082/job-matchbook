'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { tellWriteFailed } from '@/lib/answer'
import { createClientKey, type ConnectedClient } from '@/lib/client-key-actions'
import { checkPublicUrl, createConnectCode, getPublicUrl } from '@/lib/public-url-actions'
import type { CheckResult } from '@/lib/mcp/oauth/check'
import type { McpTemplates } from '@/lib/mcp/templates'
import { CopyBlock } from './CopyBlock'
import { PublicUrlSettings } from './PublicUrlSettings'
import { hasConnected, type Clients } from './ConnectedClients'
import { toast } from 'sonner'

// On this computer: a key inside one text. `run` says what to do with it, `check` how to see it worked.
const LOCAL = {
    'claude-code': { name: 'Claude Code', file: 'claude-code.txt', run: 'Run this once in a terminal. If it says that ats already exists, run "claude mcp remove --scope user ats" first.', check: 'Start claude and type /mcp.' },
    codex: { name: 'Codex', file: 'codex.txt', run: 'Run both lines in a terminal. Put the first in your shell profile too: codex reads the key there each time.', check: 'Start codex and type /mcp.' },
    antigravity: { name: 'Antigravity CLI', file: 'antigravity.txt', run: 'Run this once in a terminal.', check: 'Start agy and type /mcp.' },
    'claude-desktop': { name: 'Claude Desktop', file: 'claude-desktop.json', run: 'In Claude Desktop: Settings, Developer, Edit Config. Add this, then restart it. It needs Node.js.', check: 'Open the tools menu of a chat: ats is listed.' },
    other: { name: 'Another client', file: null, run: 'Add an MCP server (streamable HTTP) with this address and header.', check: 'Ask it to call get_setup_status.' },
} as const
// On the web: it calls from its vendor's servers, and signs in with a connect code. `host`: where its
// sign-in returns to (oauth/register.ts), which tells its grant from another client's.
const HOSTED = {
    'claude-ai': { name: 'claude.ai', host: 'claude.ai', open: 'In claude.ai, open Customize, Connectors, Add, "Add custom connector".' },
    chatgpt: { name: 'ChatGPT', host: 'chatgpt.com', open: 'In ChatGPT, add a custom app or connector.' },
    gemini: { name: 'Gemini app', host: 'googleusercontent.com', open: 'In the Gemini app, add a custom app.' },
} as const
type LocalId = keyof typeof LOCAL
type HostedId = keyof typeof HOSTED

const POLL_MS = 2000
const command = (text: string) => text.split('\n').filter((l) => !l.startsWith('#')).join('\n').trim()

// Connect an AI client: choose it, then see the steps of that one alone. In Settings and in Setup.
export function ConnectClient({ templates, url, clients }: { templates: McpTemplates; url: string; clients: Clients }) {
    const [picked, setPicked] = useState<LocalId | HostedId | null>(null)
    const [busy, setBusy] = useState(false) // a key is being made: another choice now would lose it unseen
    const group = (label: string, options: Record<string, { name: string }>) => (
        <fieldset>
            <legend className="pb-2 text-sm text-muted-foreground">{label}</legend>
            <div className="flex flex-wrap gap-2">
                {Object.entries(options).map(([id, { name }]) => (
                    <Button key={id} type="button" disabled={busy} variant={picked === id ? 'default' : 'outline'} aria-pressed={picked === id}
                        onClick={() => setPicked(id as LocalId | HostedId)}>{name}</Button>
                ))}
            </div>
        </fieldset>
    )
    return (
        <div className="space-y-5">
            {group('On this computer', LOCAL)}
            {group('On the web or your phone', HOSTED)}
            {picked && (picked in LOCAL ? <Local key={picked} id={picked as LocalId} busy={busy} setBusy={setBusy} templates={templates} url={url} clients={clients} />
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

// Whether the client has connected: asked again and again while `waiting` names what was made for it
// (a key or a code), and from the start for another one.
function useArrival(clients: Clients, waiting: string | null, arrived: (list: ConnectedClient[]) => boolean) {
    const [connected, setConnected] = useState(false)
    const { load } = clients
    const test = useRef(arrived)
    test.current = arrived
    useEffect(() => {
        setConnected(false)
        if (waiting === null) return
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
function Local({ id, templates, url, clients, busy, setBusy }: { id: LocalId; busy: boolean; setBusy: (busy: boolean) => void; templates: McpTemplates; url: string; clients: Clients }) {
    const { name, file, run, check } = LOCAL[id]
    const [readOnly, setReadOnly] = useState(false)
    const [made, setMade] = useState<{ id: number; key: string } | null>(null)
    useEffect(() => {
        // The browser's Back can restore a page it kept in memory, state included: the key leaves the
        // DOM before the page is frozen, not at React's next scheduled render.
        const forget = () => flushSync(() => setMade(null))
        window.addEventListener('pagehide', forget)
        return () => window.removeEventListener('pagehide', forget)
    }, [])
    const connected = useArrival(clients, made && String(made.id), (list) => list.some((c) => c.kind === 'key' && c.id === made?.id && hasConnected(c)))

    const create = async () => {
        setBusy(true)
        try {
            const r = await createClientKey(name, readOnly ? 'read' : 'read_write')
            if (r.success) setMade({ id: r.id, key: r.key })
            else toast.error(r.error)
        } catch (e) {
            tellWriteFailed(e)
        }
        await clients.load()
        setBusy(false)
    }
    if (made === null) {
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
                    {file === null ? <><CopyBlock label="Address" text={url} /><CopyBlock label="Header" text={`Authorization: Bearer ${made.key}`} /></>
                        : <CopyBlock label={name} text={command(templates[file]).replaceAll('<key>', made.key)} />}
                    <p className="text-muted-foreground">
                        It holds a key that is shown only now. <button type="button" className="underline" onClick={() => setMade(null)}>Make a new one</button>
                    </p>
                </li>
                <li>{check}</li>
            </Steps>
            <Outcome name={name} connected={connected} />
        </div>
    )
}

function Hosted({ id, url, clients }: { id: HostedId; url: string; clients: Clients }) {
    const { name, host, open } = HOSTED[id]
    // undefined: not read yet.
    const [publicUrl, setPublicUrl] = useState<string | null | undefined>(undefined)
    const [unread, setUnread] = useState(false)
    // 'running', or 'none': the check itself could not be made.
    const [check, setCheck] = useState<CheckResult | 'running' | 'none'>('none')
    const [fails, setFails] = useState(false) // what the last finished check said: it stays while another runs
    const newest = useRef(0) // a check of a URL that has changed since answers for nothing
    const [made, setMade] = useState<{ code: string; expires_at: string; known: number[] } | null>(null)
    const [busy, setBusy] = useState(false)
    const runCheck = useCallback(async () => {
        const mine = ++newest.current
        setCheck('running')
        let result: CheckResult | null = null
        try {
            const r = await checkPublicUrl()
            if (r.success) result = r.result
            else toast.error(r.error)
        } catch {
            // said below: could not be checked
        }
        if (mine !== newest.current) return
        setCheck(result ?? 'none')
        if (result) setFails(!result.ok)
    }, [])
    // A stored one is checked each time this opens: its tunnel may be down, or never have worked.
    const read = useCallback(async () => {
        setUnread(false)
        try {
            const stored = await getPublicUrl()
            setPublicUrl(stored)
            if (stored) await runCheck()
        } catch {
            setUnread(true)
        }
    }, [runCheck])
    useEffect(() => { read() }, [read])
    const saved = async (value: string | null) => {
        newest.current++
        setCheck('none')
        setFails(false)
        setMade(null)
        setPublicUrl(value)
        if (value) await runCheck()
    }
    const connected = useArrival(clients, made && made.code, (list) => list.some((c) => c.kind === 'grant' && hasConnected(c)
        && (c.redirect_host === host || !!c.redirect_host?.endsWith(`.${host}`)) && !made?.known.includes(c.id!)))
    const make = async () => {
        setBusy(true)
        try {
            const known = ((await clients.load()) ?? clients.list ?? []).filter((c) => c.kind === 'grant').map((c) => c.id!)
            const r = await createConnectCode()
            if (r.success) setMade({ code: r.code, expires_at: r.expires_at, known })
            else toast.error(r.error)
        } catch (e) {
            tellWriteFailed(e)
        }
        setBusy(false)
    }
    if (unread) {
        return (
            <p className="border-t pt-5 text-sm">
                Could not load the public URL. <button type="button" className="underline" onClick={read}>Try again</button>
            </p>
        )
    }
    if (publicUrl === undefined) return null
    const result = typeof check === 'string' ? null : check
    const settings = <PublicUrlSettings url={publicUrl} check={result} onCheck={runCheck} onSaved={saved} />
    const funnel = <CopyBlock label="Terminal" text={`tailscale funnel --bg ${new URL(url).origin}`} />
    if (publicUrl === null) {
        return (
            <div className="space-y-4 border-t pt-5">
                <p className="text-sm">
                    {name} runs on its vendor&apos;s servers, so it cannot reach this computer yet. Give this computer a public URL first, once for all of them.
                </p>
                <Steps label="Get a public URL">
                    <li>Install <a className="underline" href="https://tailscale.com/download" target="_blank" rel="noreferrer">Tailscale</a> on this computer and sign in. It is free.</li>
                    <li className="space-y-2">
                        <p>Run this. It opens only the port AI clients use, never these pages.</p>
                        {funnel}
                        <p className="text-muted-foreground">
                            From then on every key works from the internet, one in .env too. If another app already uses Tailscale Funnel
                            here, this takes its place: see the setup guide first.
                        </p>
                    </li>
                    <li className="space-y-2">
                        <p>Paste the https address it prints.</p>
                        {settings}
                    </li>
                </Steps>
                <OtherWays />
            </div>
        )
    }
    // The command sets the root of this computer's ts.net name: wrong for a path beside another app, or another tunnel.
    const { hostname, pathname } = new URL(publicUrl)
    const byFunnel = hostname.endsWith('.ts.net') && pathname === '/'
    return (
        <div className="space-y-4 border-t pt-5">
            {fails && (
                <div role="alert" className="space-y-2 text-sm">
                    <p className="font-medium text-destructive">The public URL does not answer, so {name} cannot connect yet.</p>
                    <p>If your tunnel is not running, start it, then click Check.</p>
                    {byFunnel && funnel}
                </div>
            )}
            <p role="status" className="text-sm text-muted-foreground empty:hidden">
                {check === 'running' ? 'Checking the public URL...' : check === 'none' ? 'The public URL could not be checked.'
                    : result?.ok ? `The public URL answers from this computer. If ${name} still cannot reach it, open the address in step 2 on a phone off your network: any answer means it is reachable.` : ''}
            </p>
            {/* One place for the form whatever the check says, so that a URL being typed is not lost. */}
            <details className="text-sm" open={fails}>
                <summary className="cursor-pointer font-medium">Check or change the public URL</summary>
                <div className="mt-3 space-y-3">
                    <p className="text-muted-foreground">A change breaks every connection made with the old one.</p>
                    {settings}
                    <OtherWays />
                </div>
            </details>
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
                    <p className="text-muted-foreground">Enter a code only for a connection you started yourself. Every client that has connected is listed in Settings, under Connected.</p>
                </li>
            </Steps>
            {made && <Outcome name={name} connected={connected} />}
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
