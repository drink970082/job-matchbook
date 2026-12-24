import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
    choiceOf, INITIAL_CAPS, JEV_MODEL, openRouterRow, PROVIDER_BACKENDS, providerKey, secretName, standing, validateProviderRow,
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

test('the form offers every provider the worker runs, and no none', () => {
    expect([...PROVIDER_BACKENDS].sort()).toEqual(['api', 'claude-code', 'codex', 'ollama', 'openrouter-native'])
})

test('the initial caps are form values: 300 postings, $0.10', () => {
    expect(INITIAL_CAPS).toEqual({ triage_limit: 300, triage_spend_cap_usd: 0.1 })
})

test('a validated row is normalized: blank text is null, a base URL loses its trailing slash, no key column', () => {
    const row = validateProviderRow({
        provider_backend: 'api', provider_model: ' m-1 ', provider_base_url: 'https://llm.example/v1/', provider_effort: '',
    })
    expect(row).toEqual({ provider_backend: 'api', provider_model: 'm-1', provider_base_url: 'https://llm.example/v1',
        provider_effort: null, triage_limit: null, triage_spend_cap_usd: null })
    expect(Object.keys(row).some((k) => /secret|key|value/.test(k))).toBe(false)
})

test('a provider stores none of the fields it does not read', () => {
    expect(validateProviderRow({ provider_backend: 'openrouter-native', provider_model: 'x', provider_base_url: 'https://y', provider_effort: 'low' }))
        .toMatchObject({ provider_model: null, provider_base_url: null, provider_effort: null })
})

test('the key a provider sends and the URL it is bound to', () => {
    const key = (provider_backend: string, provider_base_url: string | null = null) => providerKey({ provider_backend, provider_base_url })
    expect(key('api')).toEqual({ name: 'api', url: 'https://api.openai.com/v1' })
    expect(key('api', 'https://openrouter.ai/api/v1/')).toEqual({ name: 'openrouter', url: 'https://openrouter.ai/api/v1' })
    expect(key('openrouter-native')).toEqual({ name: 'openrouter', url: 'https://openrouter.ai/api/v1' })
    expect([key('codex'), key('ollama'), key('')]).toEqual([null, null, null])
})

test('what the evaluation says of a provider and model', () => {
    expect(standing('openrouter-native', null)).toBe('measured')
    expect([standing('codex', ''), standing('codex', 'gpt-6-luna'), standing('api', 'openai/gpt-5.6-luna')]).toEqual(Array(3).fill('measured'))
    expect(standing('ollama', '')).toBe('not recommended')
    expect([standing('codex', 'gpt-5'), standing('ollama', 'other:7b'), standing('api', ''), standing('claude-code', '')])
        .toEqual(Array(4).fill('unvalidated'))
})

test('OpenRouter is one choice, and its model says which backend asks it', () => {
    expect(openRouterRow(JEV_MODEL).provider_backend).toBe('openrouter-native')
    expect(() => validateProviderRow(openRouterRow('luna'))).toThrow('provider.model: a model at OpenRouter is named vendor/model')
    const other = validateProviderRow(openRouterRow('openai/gpt-6-luna'))
    expect(other).toMatchObject({ provider_backend: 'api', provider_model: 'openai/gpt-6-luna', provider_base_url: 'https://openrouter.ai/api/v1' })
    expect([choiceOf(openRouterRow(JEV_MODEL)), choiceOf(other)]).toEqual(['openrouter', 'openrouter'])
    expect([choiceOf({ provider_backend: 'api', provider_base_url: null }), choiceOf({ provider_backend: 'codex', provider_base_url: null }),
        choiceOf({ provider_backend: '', provider_base_url: '' })]).toEqual(['api', 'codex', ''])
})
