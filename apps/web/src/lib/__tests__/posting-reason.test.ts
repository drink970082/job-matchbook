import { postingReason, type ReasonEvidence } from '@/lib/posting-reason'

// How a stored requirements result reads as a cut's reason. A result that does not say
// `disqualified: true` is not the requirements stage's cut; one that does, but names no
// failing check it can read, is that stage's cut with the code `unknown`.
const cut = (requirements_result_json: string | null, over: Partial<ReasonEvidence> = {}): ReasonEvidence => ({
    state: 'cut', requirements_result_json, triage_state: null, triage_reasons_json: null,
    override_decision: null, override_reason: null, ...over,
})
const requirements = (codes: string[], text: string | null = null) => ({ by: 'requirements', codes, text })
const triage = (codes: string[]) => ({ by: 'triage', codes, text: null })

test.each([
    ['explicit disqualification', '{"requirements":{"degree":{"pass":false,"note":"n"}},"disqualified":true}', requirements(['degree'], 'n')],
    ['a rule and a passing check', '{"requirements":{"location":{"pass":false},"degree":{"pass":true}},"disqualified":true}', requirements(['location'])],
    ['several failing checks', '{"requirements":{"location":{"pass":false},"degree":{"pass":false}},"disqualified":true}', requirements(['location', 'degree'])],
    ['disqualification without checks', '{"disqualified":true}', requirements(['unknown'])],
    ['unsubstantiated disqualification', '{"requirements":{"degree":{"pass":true}},"disqualified":true}', requirements(['unknown'])],
    ['checks as an array', '{"requirements":[{"pass":false}],"disqualified":true}', requirements(['unknown'])],
    ['pass as the string "false"', '{"requirements":{"degree":{"pass":"false"}},"disqualified":true}', requirements(['unknown'])],
    ['duplicate root member, the last one wins', '{"requirements":{"degree":{"pass":true}},"disqualified":false,"disqualified":true}', requirements(['unknown'])],
    ['duplicate check key, the last one wins', '{"requirements":{"degree":{"pass":false},"degree":{"pass":true}},"disqualified":true}', requirements(['unknown'])],
    ['malformed JSON', '{malformed', triage([])],
    ['a failing check under disqualified false', '{"requirements":{"degree":{"pass":false}},"disqualified":false}', triage([])],
    ['disqualified as the string "true"', '{"requirements":{"degree":{"pass":false}},"disqualified":"true"}', triage([])],
    ['no requirements result', null, triage([])],
])('a cut with %s', (_name, raw, expected) => {
    expect(postingReason(cut(raw))).toEqual(expected)
})

// What the failed checks found (#455). Not a passing check's note, which says nothing of the cut.
const noted = (...checks: Array<[string, unknown, boolean?]>) => JSON.stringify({ disqualified: true,
    requirements: Object.fromEntries(checks.map(([check, note, pass = false]) => [check, { pass, note }])) })
const notes: Array<[string, string, ReturnType<typeof requirements>]> = [
    ['one', noted(['location', 'on-site in India']), requirements(['location'], 'located in India')],
    ['the new location wording, and the old one where it is not the start or not the location', noted(['location', 'located in India'],
        ['clearance', 'work on-site in India'], ['degree', 'on-site in India']), requirements(['location', 'clearance', 'degree'],
        'located in India; work on-site in India; on-site in India')],
    ['several, in the order of the codes', noted(['location', 'on-site in India'], ['degree', 'requires a PhD'], ['clearance', 'not this', true]),
        requirements(['location', 'degree'], 'located in India; requires a PhD')],
    ['none on one of several', noted(['location', ''], ['degree', 'requires a PhD']), requirements(['location', 'degree'], 'requires a PhD')],
    ['a blank one', noted(['location', ' \n ']), requirements(['location'])],
    ['ones that are no text', noted(['location', null], ['degree', 7], ['clearance', { a: 1 }], ['authorization', ['x']]),
        requirements(['location', 'degree', 'clearance', 'authorization'])],
    ['a null check beside a failed one', '{"requirements":{"location":null,"degree":{"pass":false,"note":"n"}},"disqualified":true}', requirements(['degree'], 'n')],
    ['line breaks, control and direction characters', noted(['authorization', 'a\r\n\tb\u0000c \u202Etxt\u2028d']), requirements(['authorization'], 'a b c txt d')],
    ['invisible characters inside a word', noted(['authorization', 'sp\u00ADon\u200Bs\u2060or\uFE0F \u{E0041}visa\u3164']), requirements(['authorization'], 'sponsor visa')],
    ['joiners, which some scripts and emoji need', noted(['authorization', '\u0645\u06CC\u200C\u062E \u{1F469}\u200D\u{1F4BB}']),
        requirements(['authorization'], '\u0645\u06CC\u200C\u062E \u{1F469}\u200D\u{1F4BB}')],
    ['a run of joiners, as one', noted(['authorization', `a${'\u200D'.repeat(50)}\u200B\u200Cb`]), requirements(['authorization'], 'a\u200Db')],
    ['nothing visible', noted(['authorization', '\u200D\u200B \u200C']), requirements(['authorization'])],
    ['markup, kept as the text it is', noted(['authorization', '<b>**x**</b>']), requirements(['authorization'], '<b>**x**</b>')],
    ['a long one', noted(['authorization', '\u{1F600}'.repeat(301)], ['degree', 'x'.repeat(300)]),
        requirements(['authorization', 'degree'], `${'\u{1F600}'.repeat(300)}...; ${'x'.repeat(300)}`)],
]
test('the notes of a requirements cut are its text, each a bounded line; its codes stay', () => {
    for (const [name, raw, expected] of notes) expect([name, postingReason(cut(raw))]).toEqual([name, expected])
})

test('triage codes count only once triage settled, and a malformed list reads as none', () => {
    const triaged = (triage_state: string, triage_reasons_json: string) => postingReason(cut(null, { triage_state, triage_reasons_json }))
    expect(triaged('complete', '["preference_weak"]')).toEqual(triage(['preference_weak']))
    expect(triaged('given_up', '["triage_given_up"]')).toEqual(triage(['triage_given_up']))
    expect(triaged('provider_error', '["preference_weak"]')).toEqual(triage([]))
    expect(triaged('complete', '{malformed')).toEqual(triage([]))
    expect(triaged('complete', '"preference_weak"')).toEqual(triage([]))
})

test('a posting no model checked the requirements of says so before the triage codes (#471)', () => {
    const givenUp = '{"requirements":{"location":{"pass":true,"note":""}},"disqualified":false,"given_up":true}'
    const reason = (state: string, triage_state: string, triage_reasons_json: string) =>
        postingReason(cut(givenUp, { state, triage_state, triage_reasons_json }))
    expect(reason('kept', 'complete', '[]')).toEqual(triage(['requirements_given_up']))
    expect(reason('kept', 'given_up', '["triage_given_up"]')).toEqual(triage(['requirements_given_up', 'triage_given_up']))
    expect(reason('cut', 'complete', '["preference_weak"]')).toEqual(triage(['requirements_given_up', 'preference_weak']))
    expect(reason('kept', 'complete', '[]')).not.toEqual(postingReason(cut(givenUp.replace('true}', '"true"}'), {
        state: 'kept', triage_state: 'complete', triage_reasons_json: '[]' })))
    expect(postingReason(cut(givenUp, { state: 'kept', override_decision: 'kept', override_reason: 'mine' })))
        .toEqual({ by: 'human', codes: [], text: 'mine' })
})

test("the human's override decides when it matches the state, whatever the stored result", () => {
    const disqualifying = '{"requirements":{"degree":{"pass":false}},"disqualified":true}'
    expect(postingReason(cut(disqualifying, { override_decision: 'cut', override_reason: 'Not interested' })))
        .toEqual({ by: 'human', codes: [], text: 'Not interested' })
    expect(postingReason(cut(disqualifying, { state: 'kept', override_decision: 'kept', override_reason: null })))
        .toEqual({ by: 'human', codes: [], text: null })
    // A kept posting with a disqualifying result and no override is triage's keep.
    expect(postingReason(cut(disqualifying, { state: 'kept' }))).toEqual(triage([]))
})

test('in progress, closed and no state have no reason', () => {
    for (const state of ['in_progress', 'closed', null]) expect(postingReason(cut('{"disqualified":true}', { state }))).toBeNull()
})
