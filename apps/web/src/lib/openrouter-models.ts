import { JEV_MODEL, MODELS, OPENROUTER_BASE_URL, standing } from '@/lib/provider-settings'

// OpenRouter's own model list, read from its public API with no key and nothing about the user, so
// that a new model can be chosen without a release (#606). JEV is in no list there: it is asked for alone.

export interface ListedModel { id: string; name: string; input: number | null; output: number | null } // USD per 1M tokens

const TIMEOUT_MS = 8000
const KEEP_MS = 3_600_000
const RETRY_MS = 60_000 // after a read that failed, whole or in part
const MIN_CONTEXT = 32_000
// What one posting's prompt takes, from JEV's measured cost (USD 0.12 per 1000 postings, docs/SETUP.md).
const TOKENS_PER_POSTING = 3000

const perMillion = (v: unknown) => {
    const n = typeof v === 'string' || typeof v === 'number' ? Number(v) * 1e6 : NaN
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 1000) / 1000 : null
}
// The highest price a posting can meet: some models cost more at some hours. A price for long prompts
// (min_prompt_tokens) starts far above a posting's length.
const price = (m: any, kind: 'prompt' | 'completion') => {
    const base = perMillion(m.pricing?.[kind])
    const others = Array.isArray(m.pricing?.overrides) ? m.pricing.overrides.filter((o: any) => !o?.min_prompt_tokens).map((o: any) => perMillion(o?.[kind]) ?? 0) : []
    return base === null ? null : Math.max(base, ...others)
}
const listed = (m: any): ListedModel => ({ id: m.id, name: typeof m.name === 'string' ? m.name : m.id, input: price(m, 'prompt'), output: price(m, 'completion') })

// The models that can answer triage: text out, an answer held to a JSON schema, room for a long
// posting, a fixed price. Left out: batch variants (they answer hours later), names that move
// between models by themselves (~...-latest, OpenRouter's own routers), and models past their end date.
export function usableModels(data: unknown, now = Date.now()): ListedModel[] {
    if (!Array.isArray(data)) return []
    return data.filter((m) => typeof m?.id === 'string' && /^[\w.-]+\/[\w.:-]+$/.test(m.id) && !m.id.endsWith(':batch') && !m.id.startsWith('openrouter/')
        && Array.isArray(m.supported_parameters) && m.supported_parameters.includes('structured_outputs')
        && String(m.architecture?.output_modalities) === 'text' && Number(m.context_length) >= MIN_CONTEXT
        && perMillion(m.pricing?.prompt) !== null && perMillion(m.pricing?.completion) !== null
        && !(m.expiration_date && Date.parse(m.expiration_date) <= now))
        .sort((a, b) => (Number(b.created) || 0) - (Number(a.created) || 0)).map(listed)
}

async function get(path: string): Promise<any> {
    const r = await fetch(`${OPENROUTER_BASE_URL}${path}`, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return (await r.json()).data
}

let kept: { until: number; models: ListedModel[] | null } | null = null
export const forgetModels = () => { kept = null }

// JEV first, then the other measured models, then the newest first. Null: the list could not be read.
export async function readOpenRouterModels(): Promise<ListedModel[] | null> {
    if (kept && Date.now() < kept.until) return kept.models
    const [all, jev] = await Promise.all([get('/models').then((d) => usableModels(d)).catch(() => []), get(`/model/${JEV_MODEL}`).catch(() => null)])
    if (!all.length) {
        kept = { until: Date.now() + RETRY_MS, models: null }
        return null
    }
    const measured = (m: ListedModel) => standing('api', m.id) === 'measured'
    const models = [jev?.id === JEV_MODEL ? listed(jev) : { id: JEV_MODEL, name: 'JEV', input: null, output: null },
        ...all.filter(measured), ...all.filter((m) => !measured(m) && m.id !== JEV_MODEL)]
    kept = { until: Date.now() + (jev?.id === JEV_MODEL ? KEEP_MS : RETRY_MS), models }
    return models
}

// For when the list cannot be read.
export const FIXED_MODELS: ListedModel[] = MODELS.openrouter.map((id) => ({ id, name: id, input: null, output: null }))

const usd = (n: number) => `$${n >= 0.1 || n === 0 ? n.toFixed(2) : n.toPrecision(2)}`
export const priceLine = (m: ListedModel) => (m.input === null || m.output === null ? ''
    : m.input === 0 && m.output === 0 ? 'free' : `${usd(m.input)} in, ${usd(m.output)} out`)
// What 100 postings cost to read; what the model writes comes on top, and only the model decides how much.
export const readingCost = (m: ListedModel) => (m.input ? usd(m.input * TOKENS_PER_POSTING * 100 / 1e6) : null)
