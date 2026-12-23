// The provider half of the runtime settings (#253): the rules the web, as the writer,
// shares with the worker's settings.py (the reader). One stored row (`runtime_settings`):
// the one provider triage asks, and the caps. The shared cases are
// apps/worker/tests/fixtures/runtime-settings-cases.json.

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'
export const DEFAULT_BASE_URL: Record<string, string> = { api: 'https://api.openai.com/v1', ollama: 'http://localhost:11434' }
export const DEFAULT_MODEL: Record<string, string> = { ollama: 'qwen3.5:4b', codex: 'gpt-5.6-luna' }
export const EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const

// What the form offers. `openrouter-native` is JEV, a decision model that only picks answers; the
// others are language models. All answer the same questions.
export const PROVIDER_BACKENDS = ['openrouter-native', 'api', 'codex', 'claude-code', 'ollama'] as const
// The subscription CLIs: they need the CLI and its login on the worker's host.
export const SUBSCRIPTION_BACKENDS = ['codex', 'claude-code']
const BACKEND_LABELS: Record<string, string> = { codex: 'Codex', 'claude-code': 'Claude Code' }
export const backendLabel = (backend: string) => BACKEND_LABELS[backend] ?? 'Subscription'
const URL_BACKENDS = ['api', 'ollama']

// The form's initial caps for a new install, not worker defaults: a cleared field stores
// NULL, which is no cap (design note, Decided 12).
export const INITIAL_CAPS = { triage_limit: 300, triage_spend_cap_usd: 0.1 }

const CAPS = ['triage_limit', 'triage_spend_cap_usd'] as const
export const PROVIDER_COLUMNS = ['provider_backend', 'provider_base_url', 'provider_model', 'provider_effort', ...CAPS] as const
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
// on, plus what only a writer can refuse: a URL that could carry a secret, a fractional cap.
export function validateProviderRow(input: Record<string, unknown>): ProviderRow {
    const backend = text(input.provider_backend)
    if (backend === null) throw new Error('provider: no AI provider is set')
    if (!(PROVIDER_BACKENDS as readonly string[]).includes(backend)) {
        throw new Error(`provider.backend: unknown backend ${JSON.stringify(backend)}`)
    }
    const model = backend === 'openrouter-native' ? null : text(input.provider_model)
    if (backend === 'api' && !model) throw new Error('provider.model: backend api needs a model')
    const effort = text(input.provider_effort)
    if (effort !== null && !(EFFORTS as readonly string[]).includes(effort)) {
        throw new Error(`provider.effort: must be one of ${EFFORTS.join(', ')}`)
    }
    const row: ProviderRow = {
        provider_backend: backend, provider_model: model, provider_effort: backend === 'codex' ? effort : null,
        provider_base_url: URL_BACKENDS.includes(backend) ? baseUrl('provider.base_url', input.provider_base_url) : null,
        triage_limit: null, triage_spend_cap_usd: null,
    }
    if (!blank(input.triage_limit)) {
        const n = Number(input.triage_limit)
        if (!Number.isInteger(n) || n < 1) throw new Error('triage_limit: must be a whole number of at least 1; leave it empty for no cap')
        row.triage_limit = n
    }
    if (!blank(input.triage_spend_cap_usd)) {
        if (backend !== 'openrouter-native') {
            throw new Error('triage_spend_cap_usd: applies only to openrouter-native (no other provider reports its cost); cap it with the triage limit')
        }
        const n = Number(input.triage_spend_cap_usd)
        if (!Number.isFinite(n) || n <= 0) throw new Error('triage_spend_cap_usd: must be a positive number; leave it empty for no cap')
        row.triage_spend_cap_usd = n
    }
    return row
}

// The key a row's provider sends and the base URL it is bound to: the worker sends a key only to
// the URL it was stored with, so a save deletes a key whose URL no longer matches. Null: no key.
export function providerKey(row: { provider_backend: unknown; provider_base_url: unknown }): { name: 'api' | 'openrouter'; url: string } | null {
    const backend = text(row.provider_backend) ?? ''
    const url = norm(backend === 'openrouter-native' ? OPENROUTER_BASE_URL : text(row.provider_base_url) ?? DEFAULT_BASE_URL[backend] ?? '')
    const name = secretName(backend, url)
    return name && { name, url }
}

// What the evaluation says of a provider (docs/EVALUATION.md): measured, measured and cutting
// postings it should keep, or not measured.
export function standing(backend: string, model: string | null): 'measured' | 'not recommended' | 'unvalidated' {
    const m = model || DEFAULT_MODEL[backend]
    if (backend === 'openrouter-native') return 'measured'
    if (backend === 'ollama' && m === DEFAULT_MODEL.ollama) return 'not recommended'
    return m?.split('/').pop() === DEFAULT_MODEL.codex ? 'measured' : 'unvalidated'
}
