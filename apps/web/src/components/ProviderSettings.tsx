'use client'

import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { OpenRouterModel } from './OpenRouterModel'
import { Field, Help, SectionHead } from './ProfileEditors'
import {
    type CheckResult, clearProviderKey, getConnectionTest, getProviderSettings, requestConnectionTest,
    saveProviderSettings, setProviderKey,
} from '@/lib/provider-actions'
import {
    choiceOf, DEFAULT_BASE_URL, DEFAULT_EFFORT, DEFAULT_MODEL, EFFORTS, INITIAL_CAPS, JEV_MODEL, MODELS, OPENROUTER_BASE_URL,
    openRouterRow, PROVIDER_COLUMNS, providerKey, type ProviderRow, standing, SUBSCRIPTION_BACKENDS, validateProviderRow,
} from '@/lib/provider-settings'
import { toast } from 'sonner'

type Loaded = Awaited<ReturnType<typeof getProviderSettings>>
type Draft = Record<(typeof PROVIDER_COLUMNS)[number], string>
const EVALUATION = 'https://github.com/drink970082/job-matchbook/blob/main/docs/EVALUATION.md'
const SELECT = 'flex h-9 w-full rounded-md border bg-transparent px-3 text-sm'
// What each choice is, in the list.
const CHOICES: Record<string, string> = {
    openrouter: 'OpenRouter (JEV or any model there)', api: 'api (any other OpenAI-compatible endpoint)',
    codex: 'codex (ChatGPT subscription)', 'claude-code': 'claude-code (Claude subscription)', ollama: 'ollama (local, free)',
}
const modelLabel = (choice: string, m: string) => (m === '' ? `${DEFAULT_MODEL[choice] ?? 'the CLI default'} (default)` : m)
const OTHER = 'other'
const POLL_MS = 2000
// The worker answers a request for two minutes (polls.CHECK_WINDOW_S).
const POLL_TRIES = 60

// JEV typed under `api` at OpenRouter's URL is the JEV choice: its own backend, which has the spend cap.
const nativeJev = (d: Draft): Draft => (choiceOf(d) === 'openrouter' && d.provider_model.trim() === JEV_MODEL
    ? { ...d, ...openRouterRow(JEV_MODEL), triage_spend_cap_usd: d.triage_spend_cap_usd || String(INITIAL_CAPS.triage_spend_cap_usd) } : d)

// The stored row as form text. A new install (no provider saved yet) starts from
// the initial caps; a stored NULL cap stays empty, which is no cap.
function draftFrom(row: ProviderRow | null): Draft {
    const fresh = !row?.provider_backend
    return nativeJev(Object.fromEntries(PROVIDER_COLUMNS.map((c) => {
        const v = fresh && c in INITIAL_CAPS ? INITIAL_CAPS[c as keyof typeof INITIAL_CAPS] : row?.[c]
        return [c, v === null || v === undefined ? '' : String(v)]
    })) as Draft)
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

// The suggested models, and a text field for any other. `api` has no list: only its user knows.
function ModelField({ choice, value, onChange }: { choice: string; value: string; onChange: (v: string) => void }) {
    const listed = MODELS[choice] ?? []
    const [typing, setTyping] = useState(false)
    const other = typing || !listed.includes(value)
    return (
        <Field id={listed.length ? 'p-model' : 'p-model-name'} label="Model">
            {listed.length > 0 && <select id="p-model" value={other ? OTHER : value} className={SELECT}
                onChange={(e) => { setTyping(e.target.value === OTHER); if (e.target.value !== OTHER) onChange(e.target.value) }}>
                {listed.map((m) => <option key={m} value={m}>{modelLabel(choice, m)}</option>)}
                <option value={OTHER}>Other...</option>
            </select>}
            {other && <Input id="p-model-name" aria-label={listed.length ? 'Model name' : undefined} value={value}
                placeholder={listed.length ? `empty: ${modelLabel(choice, '')}` : 'the model name'}
                onChange={(e) => { setTyping(true); onChange(e.target.value) }} />}
        </Field>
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
            <div className="flex flex-wrap items-center gap-2">
                <Input id={`k-${name}`} type="password" autoComplete="off" value={value} className="w-64"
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
    const latest = useRef(d)
    latest.current = d
    const [saving, setSaving] = useState(false)
    const [check, setCheck] = useState<{ running: boolean; result: CheckResult | null; timedOut: boolean; lost?: boolean } | null>(null)
    // Switching to JEV starts from the initial spend cap, unless the stored row is JEV with none.
    const update = (change: Partial<Draft>) => setD((x) => {
        const next = nativeJev({ ...x, ...change })
        const toJev = next.provider_backend === 'openrouter-native' && x.provider_backend !== 'openrouter-native'
        return toJev && !next.triage_spend_cap_usd && loaded?.settings?.provider_backend !== 'openrouter-native'
            ? { ...next, triage_spend_cap_usd: String(INITIAL_CAPS.triage_spend_cap_usd) } : next
    })
    const set = (k: keyof Draft, v: string) => update({ [k]: v })
    const setOpenRouter = (model: string) => update({ provider_effort: '', ...openRouterRow(model.trim() === JEV_MODEL ? JEV_MODEL : model) })
    // A model, base URL or effort of one provider means nothing to another.
    const choose = (v: string) => (v === 'openrouter' ? setOpenRouter(JEV_MODEL)
        : update({ provider_backend: v, provider_model: '', provider_base_url: '', provider_effort: '' }))
    const load = () => getProviderSettings().then((s) => { setLoaded(s); setD(draftFrom(s.settings)) })
        .catch((e) => toast.error(`Could not load the AI provider: ${e.message}`))
    useEffect(() => { load() }, [])

    if (!loaded) return <p className="text-sm text-muted-foreground">Loading...</p>
    const { container } = loaded
    const backend = d.provider_backend
    const native = backend === 'openrouter-native'
    const choice = choiceOf(d)
    // The key the chosen provider sends, and any other stored one, so that it can be cleared.
    const wanted = providerKey(d)
    const saved = loaded.settings && providerKey(loaded.settings)
    const keys = (['api', 'openrouter'] as const).filter((k) => k === wanted?.name || loaded.keys.some((x) => x.name === k))
    const keyStatus = (name: string) => loaded.keys.find((k) => k.name === name)?.updated_at ?? null

    const save = async () => {
        // A model name being typed is taken when its field is left, which a tap on Save may not do.
        flushSync(() => { if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur() })
        const now = latest.current
        const input = { ...now, triage_spend_cap_usd: now.provider_backend === 'openrouter-native' ? now.triage_spend_cap_usd : '' }
        try { validateProviderRow(input) } catch (e: any) { return toast.error(e.message) }
        setSaving(true)
        try {
            const r = await saveProviderSettings(input)
            if (!r.success) return toast.error(r.error)
            toast.success(r.data?.unchanged ? 'AI provider: nothing changed' : 'AI provider saved; it applies from the next run')
            if (r.data?.keyCleared) toast.success('The base URL changed, so its key was cleared')
            await load()
            router.refresh() // Setup re-reads the provider step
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
        <section className="space-y-6">
            <SectionHead id="p-about" title="AI provider" more={<>
                It answers both what your requirements ask and how the work fits your preferences. A change applies from the next run.
                {loaded.lastPass?.triage && ` The last run used ${[loaded.lastPass.triage.backend, loaded.lastPass.triage.model].filter(Boolean).join(' ')}.`}
                {container && ' The worker runs in a container: codex and claude-code need the CLI on the host and work on a native deploy only.'}
            </>}>Reads each new posting once, against your profile.</SectionHead>
            <div className="grid gap-6 @2xl:grid-cols-2">
                <Field id="p-provider" label="Provider"
                    note={container && choice === 'ollama' && 'For Ollama on the host, set the base URL to http://host.docker.internal:11434.'}>
                    <select id="p-provider" value={choice} onChange={(e) => choose(e.target.value)} className={SELECT}>
                        <option value="">(choose one)</option>
                        {/* A container worker cannot run a subscription CLI: offered only when already saved. */}
                        {Object.keys(CHOICES).filter((c) => !container || !SUBSCRIPTION_BACKENDS.includes(c) || c === choice).map((c) => <option key={c} value={c}>
                            {container && SUBSCRIPTION_BACKENDS.includes(c) ? `${c} (native deploy only)` : CHOICES[c]}</option>)}
                    </select>
                </Field>
                {choice === 'openrouter' ? <OpenRouterModel value={native ? JEV_MODEL : d.provider_model} onChange={setOpenRouter} />
                    : choice && <ModelField key={choice} choice={choice} value={d.provider_model} onChange={(m) => set('provider_model', m)} />}
                {['api', 'ollama'].includes(choice) && <Field id="p-url" label="Base URL">
                    <Input id="p-url" value={d.provider_base_url} placeholder={DEFAULT_BASE_URL[backend]}
                        onChange={(e) => set('provider_base_url', e.target.value)} />
                </Field>}
                {backend in EFFORTS && <Field id="p-effort" label="Effort">
                    <select id="p-effort" value={d.provider_effort} onChange={(e) => set('provider_effort', e.target.value)} className={SELECT}>
                        <option value="">{DEFAULT_EFFORT[backend] ?? 'the CLI default'} (default)</option>
                        {EFFORTS[backend].filter((e) => e !== DEFAULT_EFFORT[backend] || e === d.provider_effort).map((e) => <option key={e} value={e}>{e}</option>)}
                    </select>
                </Field>}
            </div>
            {backend && <Standing backend={backend} model={d.provider_model} />}
            <details className="space-y-3">
                <summary className="cursor-pointer text-sm font-medium">Advanced</summary>
                <div className="mt-3 grid gap-6 @2xl:grid-cols-2">
                    <div className="space-y-1">
                        <Label htmlFor="p-triage-limit">Postings read per run</Label>
                        <Input id="p-triage-limit" type="number" min={1} value={d.triage_limit} onChange={(e) => set('triage_limit', e.target.value)} />
                        <Help>The rest wait for the next run. Empty is no limit.</Help>
                    </div>
                    {native && <div className="space-y-1">
                        <Label htmlFor="p-spend">Spend cap (USD per run)</Label>
                        <Input id="p-spend" type="number" min={0} step="0.01" value={d.triage_spend_cap_usd} onChange={(e) => set('triage_spend_cap_usd', e.target.value)} />
                        <Help>Empty is no cap.</Help>
                    </div>}
                </div>
            </details>
            {/* Leaving the field on mouse down could move this button away from the click. */}
            <Button type="button" onMouseDown={(e) => e.preventDefault()} onClick={save} disabled={saving}>{saving ? 'Saving...' : 'Save AI provider'}</Button>

            {keys.length > 0 && <div className="space-y-3 border-t pt-6">
                <h3 className="text-base font-semibold">Key</h3>
                <p className="text-sm text-muted-foreground">
                    Stored in plain text in the database file: anyone who can read <code>db/</code> or a backup of it can read it.
                    It is not shown again, and changing the base URL clears it.
                </p>
                {keys.map((k) => <KeyField key={k} name={k} status={keyStatus(k)} reload={load}
                    bound={k === 'openrouter' ? OPENROUTER_BASE_URL : saved?.name === 'api' ? saved.url : null} />)}
            </div>}

            <div className="space-y-2 border-t pt-6">
                <Button type="button" variant="outline" onClick={testConnection} disabled={check?.running}>
                    {check?.running ? 'Testing...' : 'Test connection'}</Button>
                <Help>One small call with the saved settings. A paid provider charges for it; codex and claude-code spend one subscription message.</Help>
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
