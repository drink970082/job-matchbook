'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Help } from './ProfileEditors'
import {
    type CheckResult, clearProviderKey, getConnectionTest, getProviderSettings, requestConnectionTest,
    saveProviderSettings, setProviderKey,
} from '@/lib/provider-actions'
import {
    DEFAULT_BASE_URL, DEFAULT_MODEL, EFFORTS, INITIAL_CAPS, OPENROUTER_BASE_URL, PROVIDER_BACKENDS, PROVIDER_COLUMNS,
    providerKey, type ProviderRow, standing, SUBSCRIPTION_BACKENDS, validateProviderRow,
} from '@/lib/provider-settings'
import { toast } from 'sonner'

type Loaded = Awaited<ReturnType<typeof getProviderSettings>>
type Draft = Record<(typeof PROVIDER_COLUMNS)[number], string>
const EVALUATION = 'https://github.com/drink970082/job-matchbook/blob/main/docs/EVALUATION.md'
const SELECT = 'flex h-9 w-full rounded-md border bg-transparent px-3 text-sm'
// What each choice is, in the list.
const CHOICES: Record<string, string> = {
    'openrouter-native': 'openrouter-native (JEV, the cheapest measured)', api: 'api (any OpenAI-compatible endpoint)',
    codex: 'codex (ChatGPT subscription)', 'claude-code': 'claude-code (Claude subscription)', ollama: 'ollama (local, free)',
}
const POLL_MS = 2000
// The worker answers a request for two minutes (polls.CHECK_WINDOW_S).
const POLL_TRIES = 60

// The stored row as form text. A new install (no provider saved yet) starts from
// the initial caps; a stored NULL cap stays empty, which is no cap.
function draftFrom(row: ProviderRow | null): Draft {
    const fresh = !row?.provider_backend
    return Object.fromEntries(PROVIDER_COLUMNS.map((c) => {
        const v = fresh && c in INITIAL_CAPS ? INITIAL_CAPS[c as keyof typeof INITIAL_CAPS] : row?.[c]
        return [c, v === null || v === undefined ? '' : String(v)]
    })) as Draft
}

// What the evaluation says of the chosen provider and model.
function Standing({ backend, model }: { backend: string; model: string }) {
    const says = standing(backend, model)
    return says === 'measured' ? null : (
        <p className={`text-sm ${says === 'not recommended' ? 'text-destructive' : 'text-muted-foreground'}`}>
            {backend} {model || DEFAULT_MODEL[backend]}: <a className="underline" href={EVALUATION} target="_blank" rel="noreferrer">{says}</a>
            {says === 'not recommended' ? '. It was measured cutting postings it should keep.' : ''}
        </p>
    )
}

// One provider key: write-only. The stored value is never sent to the browser; the field
// starts empty and empties again after a set.
function KeyField({ name, status, bound, reload }: { name: 'api' | 'openrouter'; status: string | null; bound: string | null; reload: () => void }) {
    const [value, setValue] = useState('')
    const act = async (fn: () => Promise<{ success: boolean; error?: string }>, done: string) => {
        const r = await fn()
        if (!r.success) return toast.error(r.error ?? 'Failed')
        setValue('')
        toast.success(done)
        reload()
    }
    return (
        <fieldset aria-label={`${name} key`} className="space-y-1">
            <Label htmlFor={`k-${name}`}>New {name} key</Label>
            <div className="flex items-center gap-2">
                <Input id={`k-${name}`} type="password" autoComplete="off" value={value} className="max-w-sm"
                    onChange={(e) => setValue(e.target.value)} />
                <Button type="button" variant="outline" disabled={!value.trim()}
                    onClick={() => act(() => setProviderKey(name, value), `${name} key saved`)}>{status ? 'Replace' : 'Set'}</Button>
                <Button type="button" variant="outline" disabled={!status}
                    onClick={() => window.confirm(`Clear the ${name} key?`) && act(() => clearProviderKey(name), `${name} key cleared`)}>Clear</Button>
                <span className="text-sm text-muted-foreground">{status ? `set ${status.slice(0, 16).replace('T', ' ')}` : 'not set'}</span>
            </div>
            <Help>{bound ? `Sent only to ${bound}.` : 'Save the api provider first: its key is bound to its base URL.'}</Help>
        </fieldset>
    )
}

const checkLine = (r: CheckResult) =>
    `${r.setting ?? `${r.backend}${r.model ? ` ${r.model}` : ''}`}: ${r.ok ? 'ok' : r.category}`

// Settings, AI provider (#253): the one provider, its key, the limits under "Advanced" and "Test
// connection". Applies from the next worker pass.
export function ProviderSettings() {
    const router = useRouter()
    const [loaded, setLoaded] = useState<Loaded | null>(null)
    const [d, setD] = useState<Draft>(draftFrom(null))
    const [saving, setSaving] = useState(false)
    const [check, setCheck] = useState<{ running: boolean; result: CheckResult | null; timedOut: boolean; lost?: boolean } | null>(null)
    const set = (k: keyof Draft, v: string) => setD((x) => {
        const next = { ...x, [k]: v }
        // Switching to openrouter-native starts from the initial spend cap.
        if (k === 'provider_backend' && v === 'openrouter-native' && !x.triage_spend_cap_usd) {
            next.triage_spend_cap_usd = String(INITIAL_CAPS.triage_spend_cap_usd)
        }
        return next
    })
    const load = () => getProviderSettings().then((s) => { setLoaded(s); setD(draftFrom(s.settings)) })
        .catch((e) => toast.error(`Could not load the AI provider: ${e.message}`))
    useEffect(() => { load() }, [])

    if (!loaded) return <p className="text-sm text-muted-foreground">Loading...</p>
    const { container } = loaded
    const backend = d.provider_backend
    const native = backend === 'openrouter-native'
    const input = () => ({ ...d, triage_spend_cap_usd: native ? d.triage_spend_cap_usd : '' })
    // The key the chosen provider sends, and any other stored one, so that it can be cleared.
    const wanted = providerKey(d)
    const saved = loaded.settings && providerKey(loaded.settings)
    const keys = (['api', 'openrouter'] as const).filter((k) => k === wanted?.name || loaded.keys.some((x) => x.name === k))
    const keyStatus = (name: string) => loaded.keys.find((k) => k.name === name)?.updated_at ?? null

    const save = async () => {
        try { validateProviderRow(input()) } catch (e: any) { return toast.error(e.message) }
        setSaving(true)
        try {
            const r = await saveProviderSettings(input())
            if (!r.success) return toast.error(r.error)
            toast.success(r.data?.unchanged ? 'AI provider: nothing changed' : 'AI provider saved; it applies from the next pass')
            if (r.data?.keyCleared) toast.success('The base URL changed, so its key was cleared')
            await load()
            router.refresh() // the setup checklist re-reads the provider step
        } finally {
            setSaving(false)
        }
    }

    const testConnection = async () => {
        setCheck({ running: true, result: null, timedOut: false })
        try {
            const { id } = await requestConnectionTest()
            let claimed = false
            for (let i = 0; i < POLL_TRIES; i++) {
                await new Promise((r) => setTimeout(r, POLL_MS))
                const r = await getConnectionTest(id)
                if (r.finished) return setCheck({ running: false, result: r.result, timedOut: false })
                claimed = r.claimed
            }
            setCheck({ running: false, result: null, timedOut: !claimed, lost: claimed })
        } catch (e: any) {
            setCheck(null)
            toast.error(e.message)
        }
    }

    return (
        <section className="space-y-4">
            <div className="space-y-1">
                <h2 className="text-xl font-semibold">AI provider</h2>
                <p className="text-sm text-muted-foreground">
                    Choose one. It reads each new posting once and answers both what your requirements ask and how the
                    work fits your preferences. A change applies from the next worker pass.
                </p>
                {loaded.lastPass?.triage && <Help>
                    The last pass ran on {loaded.lastPass.triage.backend} {loaded.lastPass.triage.model ?? ''}.
                </Help>}
                {container && <Help>The worker runs in a container: codex and claude-code need the CLI on the host and work on a native deploy only. For Ollama on the host, set the base URL to http://host.docker.internal:11434.</Help>}
            </div>
            <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1">
                    <Label htmlFor="p-provider">Provider</Label>
                    <select id="p-provider" value={backend} onChange={(e) => set('provider_backend', e.target.value)} className={SELECT}>
                        <option value="">(choose one)</option>
                        {/* A container worker cannot run a subscription CLI: offered only when already saved. */}
                        {PROVIDER_BACKENDS.filter((b) => !container || !SUBSCRIPTION_BACKENDS.includes(b) || b === backend).map((b) => <option key={b} value={b}>
                            {container && SUBSCRIPTION_BACKENDS.includes(b) ? `${b} (native deploy only)` : CHOICES[b]}</option>)}
                    </select>
                </div>
                {backend && !native && <div className="space-y-1">
                    <Label htmlFor="p-model">Model</Label>
                    <Input id="p-model" value={d.provider_model} placeholder={DEFAULT_MODEL[backend] ?? (backend === 'api' ? 'required' : 'the CLI default')}
                        onChange={(e) => set('provider_model', e.target.value)} />
                </div>}
                {['api', 'ollama'].includes(backend) && <div className="space-y-1">
                    <Label htmlFor="p-url">Base URL</Label>
                    <Input id="p-url" value={d.provider_base_url} placeholder={DEFAULT_BASE_URL[backend]}
                        onChange={(e) => set('provider_base_url', e.target.value)} />
                </div>}
            </div>
            {backend && <Standing backend={backend} model={d.provider_model} />}
            <details className="space-y-3">
                <summary className="cursor-pointer text-sm font-medium">Advanced</summary>
                <div className="grid grid-cols-3 gap-3">
                    <div className="space-y-1">
                        <Label htmlFor="p-triage-limit">Postings read per pass</Label>
                        <Input id="p-triage-limit" type="number" min={1} value={d.triage_limit} onChange={(e) => set('triage_limit', e.target.value)} />
                        <Help>The rest wait for the next pass. Empty is no limit.</Help>
                    </div>
                    {native && <div className="space-y-1">
                        <Label htmlFor="p-spend">Spend cap (USD per pass)</Label>
                        <Input id="p-spend" type="number" min={0} step="0.01" value={d.triage_spend_cap_usd} onChange={(e) => set('triage_spend_cap_usd', e.target.value)} />
                        <Help>Empty is no cap.</Help>
                    </div>}
                    {backend === 'codex' && <div className="space-y-1">
                        <Label htmlFor="p-effort">Effort</Label>
                        <select id="p-effort" value={d.provider_effort} onChange={(e) => set('provider_effort', e.target.value)} className={SELECT}>
                            <option value="">medium (default)</option>
                            {EFFORTS.map((e) => <option key={e} value={e}>{e}</option>)}
                        </select>
                    </div>}
                </div>
            </details>
            <Button type="button" onClick={save} disabled={saving}>{saving ? 'Saving...' : 'Save AI provider'}</Button>

            {keys.length > 0 && <div className="space-y-3 border-t pt-4">
                <h3 className="text-lg font-semibold">Key</h3>
                <p className="text-sm text-muted-foreground">
                    A key is never shown again once saved, and changing the provider&apos;s base URL clears its key.
                    Keys are stored in plain text in the database file: anyone who can read <code>db/</code>, or any
                    copy or backup of it, can read them.
                </p>
                {keys.map((k) => <KeyField key={k} name={k} status={keyStatus(k)} reload={load}
                    bound={k === 'openrouter' ? OPENROUTER_BASE_URL : saved?.name === 'api' ? saved.url : null} />)}
            </div>}

            <div className="space-y-2 border-t pt-4">
                <Button type="button" variant="outline" onClick={testConnection} disabled={check?.running}>
                    {check?.running ? 'Testing...' : 'Test connection'}</Button>
                <Help>One minimal call, made by the worker under the saved settings: a metered provider charges for it, and codex or claude-code spends one subscription message.</Help>
                {check?.result && <p className={`text-sm ${check.result.ok ? 'text-emerald-600' : 'text-destructive'}`}>{checkLine(check.result)}</p>}
                {check?.timedOut && <p className="text-sm text-destructive">
                    No answer from the worker within two minutes: its daemon may not be running, or the check is
                    still slow. Without a daemon, run {container
                        ? <><code>docker compose run --rm worker --test-connection</code> in the folder of <code>docker-compose.yml</code></>
                        : <><code>python3 -m ats_worker.run --test-connection</code> in <code>apps/worker</code></>}.
                </p>}
                {check?.lost && <p className="text-sm text-destructive">
                    The worker took the request but recorded no result within two minutes; its log names any error.
                </p>}
            </div>
        </section>
    )
}
