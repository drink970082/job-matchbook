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
    DEFAULT_BASE_URL, DEFAULT_MODEL, EFFORTS, INITIAL_CAPS, keyBaseUrls, PROVIDER_BACKENDS, PROVIDER_COLUMNS,
    type ProviderRow, SUBSCRIPTION_BACKENDS, TRIAGE_BACKENDS, unvalidated, validateProviderRow,
} from '@/lib/provider-settings'
import { toast } from 'sonner'

type Loaded = Awaited<ReturnType<typeof getProviderSettings>>
type Draft = Record<(typeof PROVIDER_COLUMNS)[number], string>
const EVALUATION = 'https://github.com/drink970082/job-matchbook/blob/main/docs/EVALUATION.md'
const POLL_MS = 2000
// The worker answers a request for two minutes (polls.CHECK_WINDOW_S).
const POLL_TRIES = 60

// The stored row as form text. A new install (no default provider saved yet) starts from
// the initial caps; a stored NULL cap stays empty, which is no cap.
function draftFrom(row: ProviderRow | null): Draft {
    const fresh = !row?.provider_backend
    return Object.fromEntries(PROVIDER_COLUMNS.map((c) => {
        const v = fresh && c in INITIAL_CAPS ? INITIAL_CAPS[c as keyof typeof INITIAL_CAPS] : row?.[c]
        return [c, v === null || v === undefined ? '' : String(v)]
    })) as Draft
}

function Unvalidated({ on }: { on: boolean }) {
    return on ? <> (<a className="underline" href={EVALUATION} target="_blank" rel="noreferrer">unvalidated</a>)</> : null
}

// One provider slot: backend, then the fields that backend reads.
function Slot({ prefix, label, d, set, backends, inherit, container }: {
    prefix: 'provider' | 'requirements' | 'triage'; label: string; d: Draft; set: (k: keyof Draft, v: string) => void
    backends: readonly string[]; inherit: boolean; container: boolean
}) {
    const f = (field: string) => `${prefix}_${field}` as keyof Draft
    const backend = d[f('backend')]
    return (
        <div className="grid grid-cols-4 gap-3">
            <div className="space-y-1">
                <Label htmlFor={`p-${prefix}`}>{label}</Label>
                <select id={`p-${prefix}`} value={backend} onChange={(e) => set(f('backend'), e.target.value)}
                    className="flex h-9 w-full rounded-md border bg-transparent px-3 text-sm">
                    <option value="">{inherit ? '(the default provider)' : '(choose one)'}</option>
                    {/* A container worker cannot run a subscription CLI: offered only when already saved. */}
                    {backends.filter((b) => !container || !SUBSCRIPTION_BACKENDS.includes(b) || b === backend).map((b) => <option key={b} value={b}>
                        {container && SUBSCRIPTION_BACKENDS.includes(b) ? `${b} (native deploy only)` : b}</option>)}
                </select>
            </div>
            {backend && backend !== 'openrouter-native' && <div className="space-y-1">
                <Label htmlFor={`p-${prefix}-model`}>Model</Label>
                <Input id={`p-${prefix}-model`} value={d[f('model')]} placeholder={DEFAULT_MODEL[backend] ?? (backend === 'api' ? 'required' : 'the CLI default')}
                    onChange={(e) => set(f('model'), e.target.value)} />
            </div>}
            {['api', 'ollama'].includes(backend) && <div className="space-y-1">
                <Label htmlFor={`p-${prefix}-url`}>Base URL</Label>
                <Input id={`p-${prefix}-url`} value={d[f('base_url')]} placeholder={DEFAULT_BASE_URL[backend]}
                    onChange={(e) => set(f('base_url'), e.target.value)} />
            </div>}
            {backend === 'codex' && <div className="space-y-1">
                <Label htmlFor={`p-${prefix}-effort`}>Effort</Label>
                <select id={`p-${prefix}-effort`} value={d[f('effort')]} onChange={(e) => set(f('effort'), e.target.value)}
                    className="flex h-9 w-full rounded-md border bg-transparent px-3 text-sm">
                    <option value="">medium (default)</option>
                    {EFFORTS.map((e) => <option key={e} value={e}>{e}</option>)}
                </select>
            </div>}
        </div>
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
            <Help>{bound ? `Sent only to ${bound}.` : 'Bound to the base URL of the api provider, once one is saved.'}</Help>
        </fieldset>
    )
}

const checkLine = (r: CheckResult) =>
    `${r.stage}: ${r.setting ?? `${r.backend}${r.model ? ` ${r.model}` : ''}`}: ${r.ok ? 'ok' : r.category}`

// Settings, AI provider (#253): the default provider for both stages, a stage's own
// provider, the caps, the keys and "Test connection". Applies from the next worker pass.
export function ProviderSettings() {
    const router = useRouter()
    const [loaded, setLoaded] = useState<Loaded | null>(null)
    const [d, setD] = useState<Draft>(draftFrom(null))
    const [saving, setSaving] = useState(false)
    const [check, setCheck] = useState<{ running: boolean; results: CheckResult[] | null; timedOut: boolean; lost?: boolean } | null>(null)
    const set = (k: keyof Draft, v: string) => setD((x) => {
        const next = { ...x, [k]: v }
        // Switching triage onto openrouter-native starts from the initial spend cap.
        if (k === 'triage_backend' && v === 'openrouter-native' && !x.triage_spend_cap_usd) {
            next.triage_spend_cap_usd = String(INITIAL_CAPS.triage_spend_cap_usd)
        }
        return next
    })
    const load = () => getProviderSettings().then((s) => { setLoaded(s); setD(draftFrom(s.settings)) })
        .catch((e) => toast.error(`Could not load the AI provider: ${e.message}`))
    useEffect(() => { load() }, [])

    if (!loaded) return <p className="text-sm text-muted-foreground">Loading...</p>
    const { container } = loaded
    const native = (d.triage_backend || d.provider_backend) === 'openrouter-native'
    const input = () => ({ ...d, triage_spend_cap_usd: native ? d.triage_spend_cap_usd : '' })
    const effective = (stage: 'requirements' | 'triage') => {
        const own = !!d[`${stage}_backend`]
        const backend = own ? d[`${stage}_backend`] : d.provider_backend
        const model = (own ? d[`${stage}_model`] : d.provider_model) || DEFAULT_MODEL[backend] || null
        return { backend, model, own }
    }
    const saved = loaded.settings
    const bound = saved?.provider_backend ? keyBaseUrls(saved) : {}
    const keyStatus = (name: string) => loaded.keys.find((k) => k.name === name)?.updated_at ?? null

    const save = async () => {
        try { validateProviderRow(input()) } catch (e: any) { return toast.error(e.message) }
        setSaving(true)
        try {
            const r = await saveProviderSettings(input())
            if (!r.success) return toast.error(r.error)
            toast.success(r.data?.unchanged ? 'AI provider: nothing changed' : 'AI provider saved; it applies from the next pass')
            if (r.data?.keysCleared.length) toast.success(`The base URL changed, so the ${r.data.keysCleared.join(' and ')} key was cleared`)
            await load()
            router.refresh() // the setup checklist re-reads the provider step
        } finally {
            setSaving(false)
        }
    }

    const testConnection = async () => {
        setCheck({ running: true, results: null, timedOut: false })
        try {
            const { id } = await requestConnectionTest()
            let claimed = false
            for (let i = 0; i < POLL_TRIES; i++) {
                await new Promise((r) => setTimeout(r, POLL_MS))
                const r = await getConnectionTest(id)
                if (r.finished) return setCheck({ running: false, results: r.results, timedOut: false })
                claimed = r.claimed
            }
            setCheck({ running: false, results: null, timedOut: !claimed, lost: claimed })
        } catch (e: any) {
            setCheck(null)
            toast.error(e.message)
        }
    }

    const stageLine = (stage: 'requirements' | 'triage', label: string) => {
        const e = effective(stage)
        if (!e.backend) return null
        return <p className="text-sm">{label}: {e.backend}{e.model ? ` ${e.model}` : ''}{e.own ? '' : ' (the default provider)'}
            <Unvalidated on={unvalidated(stage, e)} /></p>
    }

    return (
        <section className="space-y-4">
            <div className="space-y-1">
                <h2 className="text-xl font-semibold">AI provider</h2>
                <p className="text-sm text-muted-foreground">
                    The default provider serves both the requirements stage and triage; either stage may use its own instead.
                    A change applies from the next worker pass. Any provider and model may be chosen; one that is not the
                    measured default is labelled unvalidated.
                </p>
                {loaded.lastPass?.requirements && <Help>
                    The last pass ran the requirements stage on {loaded.lastPass.requirements.backend} {loaded.lastPass.requirements.model ?? ''}
                    {loaded.lastPass.triage ? ` and triage on ${loaded.lastPass.triage.provider ?? loaded.lastPass.triage.backend}` : ''}.
                </Help>}
                {container && <Help>The worker runs in a container: codex and claude-code need the CLI on the host and work on a native deploy only. For Ollama on the host, set the base URL to http://host.docker.internal:11434.</Help>}
            </div>
            <Slot prefix="provider" label="Default provider" d={d} set={set} backends={PROVIDER_BACKENDS} inherit={false} container={container} />
            <Slot prefix="requirements" label="Requirements stage provider" d={d} set={set} backends={PROVIDER_BACKENDS} inherit container={container} />
            <Slot prefix="triage" label="Triage stage provider" d={d} set={set} backends={TRIAGE_BACKENDS} inherit container={container} />
            <div className="space-y-1">
                {stageLine('requirements', 'Requirements stage')}
                {stageLine('triage', 'Triage stage')}
            </div>
            <div className="grid grid-cols-4 gap-3">
                <div className="space-y-1">
                    <Label htmlFor="p-call-cap">Requirements stage call cap</Label>
                    <Input id="p-call-cap" type="number" min={1} value={d.requirements_call_cap} onChange={(e) => set('requirements_call_cap', e.target.value)} />
                    <Help>Provider calls per pass. Empty is no cap.</Help>
                </div>
                <div className="space-y-1">
                    <Label htmlFor="p-workers">Concurrent calls</Label>
                    <Input id="p-workers" type="number" min={1} value={d.requirements_workers} placeholder="1" onChange={(e) => set('requirements_workers', e.target.value)} />
                </div>
                <div className="space-y-1">
                    <Label htmlFor="p-triage-limit">Triage limit (postings per pass)</Label>
                    <Input id="p-triage-limit" type="number" min={1} value={d.triage_limit} onChange={(e) => set('triage_limit', e.target.value)} />
                    <Help>Empty is no cap.</Help>
                </div>
                {native && <div className="space-y-1">
                    <Label htmlFor="p-spend">Triage spend cap (USD per pass)</Label>
                    <Input id="p-spend" type="number" min={0} step="0.01" value={d.triage_spend_cap_usd} onChange={(e) => set('triage_spend_cap_usd', e.target.value)} />
                    <Help>openrouter-native only. Empty is no cap.</Help>
                </div>}
            </div>
            <Button type="button" onClick={save} disabled={saving}>{saving ? 'Saving...' : 'Save AI provider'}</Button>

            <div className="space-y-3 border-t pt-4">
                <h3 className="text-lg font-semibold">Keys</h3>
                <p className="text-sm text-muted-foreground">
                    One key per provider, shared by both stages. A key is never shown again once saved, and changing a
                    provider&apos;s base URL clears its key. Keys are stored in plain text in the database file: anyone
                    who can read <code>db/</code>, or any copy or backup of it, can read them.
                </p>
                <KeyField name="api" status={keyStatus('api')} bound={bound.api ?? null} reload={load} />
                <KeyField name="openrouter" status={keyStatus('openrouter')} bound="https://openrouter.ai/api/v1" reload={load} />
            </div>

            <div className="space-y-2 border-t pt-4">
                <Button type="button" variant="outline" onClick={testConnection} disabled={check?.running}>
                    {check?.running ? 'Testing...' : 'Test connection'}</Button>
                <Help>One minimal call per stage, made by the worker under the saved settings: a metered provider charges for it, and codex or claude-code spends one subscription message.</Help>
                {check?.results && <ul className="text-sm">
                    {check.results.map((r) => <li key={r.stage} className={r.ok ? 'text-emerald-600' : 'text-destructive'}>{checkLine(r)}</li>)}
                </ul>}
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
