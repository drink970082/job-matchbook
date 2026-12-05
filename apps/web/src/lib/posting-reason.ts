// A kept or cut posting's reason (docs/GLOSSARY.md "reason"), derived here and nowhere
// else: which stage decided, and from what it stored. The human's override decides when
// there is one (its own text); a cut with a disqualifying requirements result is the
// requirements stage's (the checks it failed); any other kept or cut posting is triage's
// (its reason codes, `triage_given_up` when it gave up). In progress, closed and no state
// have no reason. The intake funnel counts each cut under its `by`.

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

// The requirement checks a cut failed; one posting can fail several.
export function failedChecks(raw: string | null): string[] {
    let checks: unknown
    try { checks = JSON.parse(raw ?? '')?.requirements } catch { checks = null }
    const failed = isObject(checks) ? Object.keys(checks).filter((k) => (checks as any)[k]?.pass === false) : []
    return failed.length ? failed : ['unknown']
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
        return { by: 'requirements', codes: failedChecks(p.requirements_result_json), text: null }
    }
    return { by: 'triage', codes: triageReasons(p.triage_state, p.triage_reasons_json), text: null }
}
