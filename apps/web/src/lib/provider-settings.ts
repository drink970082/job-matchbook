// The provider half of the runtime settings (#253): the rules the web, as the writer,
// shares with the worker's settings.py (the reader). One stored row (`runtime_settings`):
// a default provider that serves both stages, an optional provider per stage, and the
// caps. The shared cases are apps/worker/tests/fixtures/runtime-settings-cases.json.

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'
export const DEFAULT_BASE_URL: Record<string, string> = { api: 'https://api.openai.com/v1', ollama: 'http://localhost:11434' }
export const DEFAULT_MODEL: Record<string, string> = { ollama: 'qwen3.5:4b', codex: 'gpt-5.6-luna' }
export const EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const

// What the form offers: the default provider and the requirements stage's take
// PROVIDER_BACKENDS. `none` (no model call) is for the worker's tests: never offered, and
// refused in a stored row by both sides; triage has no `off`; `openrouter-native` is the
// triage stage's own provider only (the worker refuses it in any other slot).
export const PROVIDER_BACKENDS = ['ollama', 'codex', 'claude-code', 'api'] as const
export const TRIAGE_BACKENDS = [...PROVIDER_BACKENDS, 'openrouter-native'] as const
// The subscription CLIs: they need the CLI and its login on the worker's host.
export const SUBSCRIPTION_BACKENDS = ['codex', 'claude-code']
const BACKEND_LABELS: Record<string, string> = { codex: 'Codex', 'claude-code': 'Claude Code' }
export const backendLabel = (backend: string) => BACKEND_LABELS[backend] ?? 'Subscription'
const URL_BACKENDS = ['api', 'ollama']

// The subscriptions the stored row runs the stages on: a stage without its own provider uses
// the default one.
type StageBackends = { provider_backend: string | null; requirements_backend: string | null; triage_backend: string | null }
export function subscriptionBackends(row: StageBackends | null): string[] {
    const used = [row?.requirements_backend ?? row?.provider_backend, row?.triage_backend ?? row?.provider_backend]
    return SUBSCRIPTION_BACKENDS.filter((b) => used.includes(b))
}
const KNOWN = new Set<string>([...TRIAGE_BACKENDS, 'none'])

// The form's initial caps for a new install, not worker defaults: a cleared field stores
// NULL, which is no cap (design note, Decided 12).
export const INITIAL_CAPS = { requirements_call_cap: 40, triage_limit: 300, triage_spend_cap_usd: 0.1 }

export const SLOTS = [['provider', 'provider'], ['requirements_provider', 'requirements'], ['triage_provider', 'triage']] as const
const SLOT_FIELDS = ['backend', 'base_url', 'model', 'effort'] as const
const CAPS = ['requirements_call_cap', 'requirements_workers', 'triage_limit'] as const
export const PROVIDER_COLUMNS = [
    ...SLOTS.flatMap(([, prefix]) => SLOT_FIELDS.map((f) => `${prefix}_${f}`)), ...CAPS, 'triage_spend_cap_usd',
] as const
export type ProviderRow = Record<(typeof PROVIDER_COLUMNS)[number], string | number | null>

const norm = (url: string) => url.replace(/\/+$/, '')
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const blank = (v: unknown) => v === null || v === undefined || v === ''

// The stored key row a provider's key lives in (settings.secret_name): a provider is
// its key row, so openrouter-native and an `api` provider at OpenRouter share one key.
export function secretName(backend: string, baseUrl: string | null): 'api' | 'openrouter' | null {
    if (backend === 'openrouter-native') return 'openrouter'
    if (backend === 'api') return norm(baseUrl ?? '') === OPENROUTER_BASE_URL ? 'openrouter' : 'api'
    return null
}

function baseUrl(setting: string, value: unknown): string | null {
    const raw = text(value)
    if (raw === null) return null
    let url: URL
    try { url = new URL(raw) } catch { throw new Error(`${setting}: not a URL`) }
    // A key is sent to this URL: no query string or credentials, which could hold a secret.
    if (!['http:', 'https:'].includes(url.protocol) || url.search || url.hash || url.username || url.password) {
        throw new Error(`${setting}: must be an http(s) URL with no query string or credentials`)
    }
    return norm(raw)
}

// The row a save stores, or an Error whose message starts with the setting it names (the
// worker's SettingsInvalid.setting). It refuses everything the worker would fail a pass
// on, plus what only a writer can refuse: a URL that could carry a secret, two
// `api` providers at two base URLs (they share one key, bound to one URL), a fractional cap.
export function validateProviderRow(input: Record<string, unknown>): ProviderRow {
    const row = Object.fromEntries(PROVIDER_COLUMNS.map((c) => [c, null])) as ProviderRow
    let apiUrl: string | null = null
    for (const [slot, prefix] of SLOTS) {
        const backend = text(input[`${prefix}_backend`])
        if (backend === null) {
            if (slot === 'provider') throw new Error('provider: no default provider is set')
            continue
        }
        if (!KNOWN.has(backend) || (backend === 'openrouter-native' && slot !== 'triage_provider')) {
            throw new Error(`${slot}.backend: unknown backend ${JSON.stringify(backend)}`)
        }
        if (backend === 'none') {
            if (slot === 'triage_provider') throw new Error('triage_provider: the triage stage needs a provider other than none')
            throw new Error(`${slot}.backend: none is not offered (it runs the deterministic gates only)`)
        }
        const native = backend === 'openrouter-native'
        const model = native ? null : text(input[`${prefix}_model`])
        if (backend === 'api' && !model) throw new Error(`${slot}.model: backend api needs a model`)
        const effort = text(input[`${prefix}_effort`])
        if (effort !== null && !(EFFORTS as readonly string[]).includes(effort)) {
            throw new Error(`${slot}.effort: must be one of ${EFFORTS.join(', ')}`)
        }
        const url = URL_BACKENDS.includes(backend) ? baseUrl(`${slot}.base_url`, input[`${prefix}_base_url`]) : null
        if (backend === 'api') {
            const effective = url ?? DEFAULT_BASE_URL.api
            if (secretName('api', effective) === 'api') {
                if (apiUrl !== null && apiUrl !== effective) {
                    throw new Error(`${slot}.base_url: every api provider not at OpenRouter shares the api key, so it needs one base URL`)
                }
                apiUrl = effective
            }
        }
        Object.assign(row, { [`${prefix}_backend`]: backend, [`${prefix}_model`]: model,
            [`${prefix}_effort`]: backend === 'codex' ? effort : null, [`${prefix}_base_url`]: url })
    }
    for (const cap of CAPS) {
        const v = input[cap]
        if (blank(v)) continue
        const n = Number(v)
        if (!Number.isInteger(n) || n < 1) throw new Error(`${cap}: must be a whole number of at least 1; leave it empty for no cap`)
        row[cap] = n
    }
    const spend = input.triage_spend_cap_usd
    if (!blank(spend)) {
        if ((row.triage_backend ?? row.provider_backend) !== 'openrouter-native') {
            throw new Error('triage_spend_cap_usd: applies only to openrouter-native (extract reports no cost); cap it with the triage limit')
        }
        const n = Number(spend)
        if (!Number.isFinite(n) || n <= 0) throw new Error('triage_spend_cap_usd: must be a positive number; leave it empty for no cap')
        row.triage_spend_cap_usd = n
    }
    return row
}

// The base URL each stored key is bound to under `row`: the worker sends a key only to
// the URL it was stored with, so a save deletes a key whose URL no longer matches.
export function keyBaseUrls(row: ProviderRow): Partial<Record<'api' | 'openrouter', string>> {
    const out: Partial<Record<'api' | 'openrouter', string>> = {}
    for (const [, prefix] of SLOTS) {
        const backend = row[`${prefix}_backend` as keyof ProviderRow] as string | null
        if (!backend) continue
        const url = backend === 'openrouter-native' ? OPENROUTER_BASE_URL
            : ((row[`${prefix}_base_url` as keyof ProviderRow] as string | null) ?? DEFAULT_BASE_URL[backend] ?? null)
        const name = secretName(backend, url)
        if (name && url) out[name] = norm(url)
    }
    return out
}

// The measured combinations (EVALUATION): the requirements stage on codex gpt-5.6-luna,
// the triage stage on openrouter-native. Any other is the user's choice, labelled.
export function unvalidated(stage: 'requirements' | 'triage', p: { backend: string; model: string | null }): boolean {
    if (stage === 'triage') return p.backend !== 'openrouter-native'
    return !(p.backend === 'codex' && (p.model ?? DEFAULT_MODEL.codex) === DEFAULT_MODEL.codex)
}
