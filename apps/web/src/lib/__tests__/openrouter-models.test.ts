import { forgetModels, priceLine, readingCost, readOpenRouterModels, usableModels } from '@/lib/openrouter-models'

const model = (id: string, over: object = {}) => ({ id, name: id, created: 1, context_length: 128000, architecture: { output_modalities: ['text'] },
    supported_parameters: ['structured_outputs'], pricing: { prompt: '0.0000001', completion: '0.0000005' }, expiration_date: null, ...over })
const answer = (data: unknown, ok = true) => ({ ok, status: ok ? 200 : 503, json: async () => ({ data }) })
const JEV = { id: 'typesafe/jev-1.13', name: 'Jev', pricing: { prompt: '0.000000042', completion: '0' } }
const realFetch = global.fetch
beforeEach(forgetModels)
afterEach(() => { global.fetch = realFetch })

it('keeps only models that can answer triage, newest first', () => {
    const now = Date.parse('2026-12-24')
    expect(usableModels([model('a/old'), model('a/new', { created: 9 }), model('a/new:batch'), model('~a/latest'), model('openrouter/free'), model('a/free:free'),
        model('a/no-schema', { supported_parameters: ['response_format'] }), model('a/image', { architecture: { output_modalities: ['text', 'image'] } }),
        model('a/short', { context_length: 8000 }), model('a/router', { pricing: { prompt: '-1', completion: '-1' } }), model('a/noprice', { pricing: {} }),
        model('a/ended', { expiration_date: '2026-12-01' }), model('a/ending', { expiration_date: '2027-02-01' }), null, { id: 5 }, model('<b>/x'),
    ], now).map((m) => m.id)).toEqual(['a/new', 'a/old', 'a/free:free', 'a/ending'])
    expect(usableModels('nonsense')).toEqual([])
})

it('shows the highest price a posting can meet: by the hour yes, for long prompts no', () => {
    const [m] = usableModels([model('a/b', { pricing: { prompt: '0.000001', completion: '0.000002', overrides: [{ prompt: '0.000002' }, { min_prompt_tokens: 100000, prompt: '0.000009' }] } })])
    expect(priceLine(m)).toBe('$2.00 in, $2.00 out')
})

it('reads the list with no key, puts JEV and the measured models first, and asks once an hour', async () => {
    const asked = jest.fn(async (url: any, _init?: any) => answer(String(url).endsWith('/models') ? [model('x/newest', { created: 9 }), model('openai/gpt-6-luna')] : JEV))
    global.fetch = asked as any
    expect((await readOpenRouterModels())!.map((m) => m.id)).toEqual(['typesafe/jev-1.13', 'openai/gpt-6-luna', 'x/newest'])
    await readOpenRouterModels()
    expect(asked.mock.calls.map(([url]) => url)).toEqual(['https://openrouter.ai/api/v1/models', 'https://openrouter.ai/api/v1/model/typesafe/jev-1.13'])
    for (const [, init] of asked.mock.calls) expect(init.headers).toBeUndefined()
})

it('a list that cannot be read is null and is asked for again after a minute; JEV is offered without its price', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1_000_000)
    global.fetch = jest.fn(async () => answer(null, false)) as any
    expect(await readOpenRouterModels()).toBeNull()
    expect(await readOpenRouterModels()).toBeNull()
    expect(global.fetch).toHaveBeenCalledTimes(2)
    clock.mockReturnValue(1_061_000)
    global.fetch = jest.fn(async (url: any) => { if (String(url).endsWith('/models')) return answer([model('x/y')]); throw new Error('down') }) as any
    const models = (await readOpenRouterModels())!
    expect(models.map((m) => [m.id, priceLine(m)])).toEqual([['typesafe/jev-1.13', ''], ['x/y', '$0.10 in, $0.50 out']])
    expect([readingCost(models[0]), readingCost(models[1])]).toEqual([null, '$0.030'])
    clock.mockReturnValue(1_122_000) // a list without JEV's price is kept a minute, not an hour
    await readOpenRouterModels()
    expect(global.fetch).toHaveBeenCalledTimes(4)
    clock.mockRestore()
})
