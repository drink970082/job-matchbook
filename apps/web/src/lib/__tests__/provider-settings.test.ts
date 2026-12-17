import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
    INITIAL_CAPS, keyBaseUrls, PROVIDER_BACKENDS, REQUIREMENTS_BACKENDS, secretName, subscriptionBackends, TRIAGE_BACKENDS,
    unvalidated, validateProviderRow,
} from '@/lib/provider-settings'

// Shared with the worker (tests/test_settings.py): the writer refuses what the reader would.
const CASES = JSON.parse(readFileSync(
    path.join(__dirname, '../../../../worker/tests/fixtures/runtime-settings-cases.json'), 'utf8'))

test.each<[string, any]>(CASES.secret_name.map((c: any) => [`${c.backend}@${c.base_url}`, c]))('secret name: %s', (_n, c: any) => {
    expect(secretName(c.backend, c.base_url)).toBe(c.name)
})

test.each<[string, any]>(CASES.valid.map((c: any) => [c.name, c]))('saved like the worker resolves it: %s', (_n, c: any) => {
    expect(() => validateProviderRow(c.row)).not.toThrow()
})

test.each<[string, any]>([...CASES.invalid, ...CASES.web_invalid].map((c: any) => [c.name, c]))(
    'refused, naming the setting: %s', (_n, c: any) => {
        expect(() => validateProviderRow(c.row)).toThrow(new RegExp(`^${c.setting.replace('.', '\\.')}:`))
    })

test('the form offers no none for the requirements stage and no off for triage', () => {
    expect(PROVIDER_BACKENDS).not.toContain('none')
    expect(REQUIREMENTS_BACKENDS).not.toContain('none')
    expect(TRIAGE_BACKENDS).not.toContain('none')
    expect(TRIAGE_BACKENDS).not.toContain('off')
    expect(TRIAGE_BACKENDS).toContain('openrouter-native')
    expect(PROVIDER_BACKENDS).not.toContain('openrouter-native')
})

test('the initial caps are form values: 40 calls, 300 postings, $0.10', () => {
    expect(INITIAL_CAPS).toEqual({ requirements_call_cap: 40, triage_limit: 300, triage_spend_cap_usd: 0.1 })
})

test('a validated row is normalized: blank text is null, a base URL loses its trailing slash, no key column', () => {
    const row = validateProviderRow({
        provider_backend: 'api', provider_model: ' m-1 ', provider_base_url: 'https://llm.example/v1/', provider_effort: '',
        requirements_backend: '', triage_backend: null, requirements_call_cap: null,
    })
    expect(row).toMatchObject({ provider_backend: 'api', provider_model: 'm-1', provider_base_url: 'https://llm.example/v1',
        provider_effort: null, requirements_backend: null, triage_backend: null, requirements_call_cap: null })
    expect(Object.keys(row).some((k) => /secret|key|value/.test(k))).toBe(false)
})

test('the subscriptions the stages run on: a stage without its own provider uses the default', () => {
    const used = (provider_backend: string | null, requirements_backend: string | null = null, triage_backend: string | null = null) =>
        subscriptionBackends({ provider_backend, requirements_backend, triage_backend })
    expect(used('codex')).toEqual(['codex'])
    expect(used('claude-code', null, 'codex')).toEqual(['codex', 'claude-code'])
    expect(used('codex', 'api', 'openrouter-native')).toEqual([])
    expect(used('codex', 'ollama')).toEqual(['codex'])
    expect(used('api')).toEqual([])
    expect(subscriptionBackends(null)).toEqual([])
})

test('a slot with no backend stores none of its other fields', () => {
    const row = validateProviderRow({ provider_backend: 'codex', requirements_model: 'x', triage_base_url: 'https://y' })
    expect(row).toMatchObject({ requirements_model: null, triage_base_url: null })
})

test('the key each provider name is bound to: the api base URL, or OpenRouter', () => {
    expect(keyBaseUrls(validateProviderRow({ provider_backend: 'api', provider_model: 'm' })))
        .toEqual({ api: 'https://api.openai.com/v1' })
    expect(keyBaseUrls(validateProviderRow({ provider_backend: 'ollama', triage_backend: 'openrouter-native' })))
        .toEqual({ openrouter: 'https://openrouter.ai/api/v1' })
    expect(keyBaseUrls(validateProviderRow({ provider_backend: 'codex' }))).toEqual({})
})

test('the measured combinations are validated; any other is labelled unvalidated', () => {
    expect(unvalidated('requirements', { backend: 'codex', model: null })).toBe(false)
    expect(unvalidated('requirements', { backend: 'codex', model: 'gpt-5.6-luna' })).toBe(false)
    expect(unvalidated('requirements', { backend: 'codex', model: 'gpt-5' })).toBe(true)
    expect(unvalidated('requirements', { backend: 'ollama', model: null })).toBe(true)
    expect(unvalidated('triage', { backend: 'openrouter-native', model: null })).toBe(false)
    expect(unvalidated('triage', { backend: 'codex', model: null })).toBe(true)
})
