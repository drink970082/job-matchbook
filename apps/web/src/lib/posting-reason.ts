// A kept or cut posting's reason (docs/GLOSSARY.md "reason"), derived here and nowhere
// else: what decided, and from what was stored. The human's override decides when
// there is one (its own text); a cut with a disqualifying requirements result is by
// `requirements`, whether the rules alone or triage's answers settled it (the checks it failed,
// and their notes as text); any other kept or cut posting is triage's (its reason codes,
// `triage_given_up` when it gave up), after `requirements_given_up` when its requirements were not
// all checked (#471). In progress, closed and no state have no reason. The intake funnel counts
// each cut under its `by`.

export interface PostingReason {
    by: 'requirements' | 'triage' | 'human'
    codes: string[]
    text: string | null
}

export interface ReasonEvidence {
    state: string | null
    requirements_result_json: string | null
    triage_state: string | null
    triage_reasons_json: string | null
    override_decision: string | null
    override_reason: string | null
}

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)

export function disqualified(raw: string | null): boolean {
    try { return JSON.parse(raw ?? '')?.disqualified === true } catch { return false }
}

// The requirement checks gave up on the posting: not all of them ran.
function requirementsGivenUp(raw: string | null): boolean {
    try { return JSON.parse(raw ?? '')?.given_up === true } catch { return false }
}

// The failed checks of a stored requirements result, by check; none when it cannot be read.
function failures(raw: string | null): [check: string, result: Record<string, unknown>][] {
    let checks: unknown
    try { checks = JSON.parse(raw ?? '')?.requirements } catch { checks = null }
    return isObject(checks) ? Object.entries(checks).filter(([, result]) => result?.pass === false) : []
}

// The requirement checks a cut failed; one posting can fail several.
export function failedChecks(raw: string | null): string[] {
    const failed = failures(raw).map(([check]) => check)
    return failed.length ? failed : ['unknown']
}

const NOTE_MAX = 300

// What the failed checks found, in the order of `failedChecks`, or null when none says. A note
// can hold text a model or the posting wrote: one line of a bounded length, without control
// characters or the ones that show nothing (direction marks, zero-width spaces). The zero-width
// joiner and non-joiner stay, as Persian, Indic scripts and emoji are misspelled without them;
// a run of them is one.
function failedNotes(raw: string | null): string | null {
    const notes = failures(raw).flatMap(([check, { note }]) => {
        if (typeof note !== 'string') return []
        let text = note.replace(/(?![\u200C\u200D])[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '')
            .replace(/([\u200C\u200D])[\u200C\u200D]+/g, '$1')
            .replace(/(?:(?![\u200C\u200D])[\p{C}\s])+/gu, ' ').trim()
        // This wording is stored for remote and hybrid postings too, where it is false.
        if (check === 'location') text = text.replace(/^on-site in /, 'located in ')
        if (!/[^\u200C\u200D\s]/.test(text)) return []
        const chars = Array.from(text)
        return [chars.length > NOTE_MAX ? `${chars.slice(0, NOTE_MAX).join('').trimEnd()}...` : chars.join('')]
    })
    return notes.length ? notes.join('; ') : null
}

// Triage's stored reason codes, only once it settled (complete or given up).
export function triageReasons(state: string | null, raw: string | null): string[] {
    if (state !== 'complete' && state !== 'given_up') return []
    try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : null
        return Array.isArray(parsed) ? parsed.filter((r): r is string => typeof r === 'string').slice(0, 8) : []
    } catch {
        return []
    }
}

export function postingReason(p: ReasonEvidence): PostingReason | null {
    if (p.state !== 'kept' && p.state !== 'cut') return null
    if (p.override_decision === p.state) return { by: 'human', codes: [], text: p.override_reason }
    if (p.state === 'cut' && disqualified(p.requirements_result_json)) {
        return { by: 'requirements', codes: failedChecks(p.requirements_result_json), text: failedNotes(p.requirements_result_json) }
    }
    const unchecked = requirementsGivenUp(p.requirements_result_json) ? ['requirements_given_up'] : []
    return { by: 'triage', codes: [...unchecked, ...triageReasons(p.triage_state, p.triage_reasons_json)], text: null }
}
