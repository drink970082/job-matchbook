import { postingReason, type ReasonEvidence } from '@/lib/posting-reason'

// How a stored requirements result reads as a cut's reason. A result that does not say
// `disqualified: true` is not the requirements stage's cut; one that does, but names no
// failing check it can read, is that stage's cut with the code `unknown`.
const cut = (requirements_result_json: string | null, over: Partial<ReasonEvidence> = {}): ReasonEvidence => ({
    state: 'cut', requirements_result_json, triage_state: null, triage_reasons_json: null,
    override_decision: null, override_reason: null, ...over,
})
const requirements = (codes: string[]) => ({ by: 'requirements', codes, text: null })
const triage = (codes: string[]) => ({ by: 'triage', codes, text: null })

test.each([
    ['explicit disqualification', '{"requirements":{"degree":{"pass":false,"note":"n"}},"disqualified":true}', requirements(['degree'])],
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

test('triage codes count only once triage settled, and a malformed list reads as none', () => {
    const triaged = (triage_state: string, triage_reasons_json: string) => postingReason(cut(null, { triage_state, triage_reasons_json }))
    expect(triaged('complete', '["preference_weak"]')).toEqual(triage(['preference_weak']))
    expect(triaged('given_up', '["triage_given_up"]')).toEqual(triage(['triage_given_up']))
    expect(triaged('provider_error', '["preference_weak"]')).toEqual(triage([]))
    expect(triaged('complete', '{malformed')).toEqual(triage([]))
    expect(triaged('complete', '"preference_weak"')).toEqual(triage([]))
})

test("the human's override decides when it matches the state, whatever the stored result", () => {
    const disqualifying = '{"requirements":{"degree":{"pass":false}},"disqualified":true}'
    expect(postingReason(cut(disqualifying, { override_decision: 'cut', override_reason: 'Not interested (web)' })))
        .toEqual({ by: 'human', codes: [], text: 'Not interested (web)' })
    expect(postingReason(cut(disqualifying, { state: 'kept', override_decision: 'kept', override_reason: null })))
        .toEqual({ by: 'human', codes: [], text: null })
    // A kept posting with a disqualifying result and no override is triage's keep.
    expect(postingReason(cut(disqualifying, { state: 'kept' }))).toEqual(triage([]))
})

test('in progress, closed and no state have no reason', () => {
    for (const state of ['in_progress', 'closed', null]) expect(postingReason(cut('{"disqualified":true}', { state }))).toBeNull()
})
