export const TRIAGE_STATUSES = [
    'rule_disqualified',
    'requirements_disqualified',
    'candidate',
    'needs_review',
] as const

export type TriageStatus = (typeof TRIAGE_STATUSES)[number]

export const TRIAGE_STATUS_LABELS: Record<TriageStatus, string> = {
    rule_disqualified: 'Rule-based rejection',
    requirements_disqualified: 'Requirements stage rejection',
    candidate: 'Candidate · retained for fit research',
    needs_review: 'Needs review',
}

export interface JobTriageSummary {
    status: TriageStatus
    reason: string
    provenance: 'job_screenings' | 'none'
}

export interface TriageRequirementsRecord {
    state: string
    result_json: string | null
}

const KNOWN_PIPELINE_STATUSES = new Set([
    'new', 'scored', 'notified', 'applied', 'discarded', 'failed', 'removed', 'expired',
])
const ACTIVE_CANDIDATE_STATUSES = new Set(['new', 'scored', 'notified'])
const SUPPORTED_REQUIREMENTS_CHECKS = new Set([
    'location', 'internships', 'employment_type', 'degree', 'authorization', 'clearance',
])
const DETERMINISTIC_REQUIREMENTS_CHECKS = new Set(['location', 'internships', 'employment_type'])
const MAX_TRIAGE_REASON_CHARS = 300

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value)
}

function hasDuplicateObjectKeys(raw: string): boolean {
    let offset = 0
    const skipWhitespace = () => {
        while (/\s/.test(raw[offset] ?? '')) offset += 1
    }
    const readString = (): string => {
        const start = offset
        offset += 1
        while (offset < raw.length) {
            const character = raw[offset]
            if (character === '\\') {
                offset += 2
                continue
            }
            offset += 1
            if (character === '"') return JSON.parse(raw.slice(start, offset)) as string
        }
        throw new Error('Invalid JSON string')
    }
    const scanValue = (): boolean => {
        skipWhitespace()
        if (raw[offset] === '{') {
            offset += 1
            skipWhitespace()
            const keys = new Set<string>()
            if (raw[offset] === '}') {
                offset += 1
                return false
            }
            while (offset < raw.length) {
                skipWhitespace()
                const key = readString()
                if (keys.has(key)) return true
                keys.add(key)
                skipWhitespace()
                offset += 1 // colon; JSON.parse has already validated the token
                if (scanValue()) return true
                skipWhitespace()
                if (raw[offset] === ',') {
                    offset += 1
                    continue
                }
                if (raw[offset] === '}') {
                    offset += 1
                    return false
                }
                throw new Error('Invalid JSON object')
            }
            throw new Error('Invalid JSON object')
        }
        if (raw[offset] === '[') {
            offset += 1
            skipWhitespace()
            if (raw[offset] === ']') {
                offset += 1
                return false
            }
            while (offset < raw.length) {
                if (scanValue()) return true
                skipWhitespace()
                if (raw[offset] === ',') {
                    offset += 1
                    continue
                }
                if (raw[offset] === ']') {
                    offset += 1
                    return false
                }
                throw new Error('Invalid JSON array')
            }
            throw new Error('Invalid JSON array')
        }
        if (raw[offset] === '"') {
            readString()
            return false
        }
        while (offset < raw.length && !/[,\]}\s]/.test(raw[offset])) offset += 1
        return false
    }

    try {
        return scanValue()
    } catch {
        // JSON.parse validated this input first; a scanner limit fails closed.
        return true
    }
}

function parseObject(raw: unknown): Record<string, unknown> | null {
    if (typeof raw !== 'string') return null
    try {
        const parsed: unknown = JSON.parse(raw)
        return isRecord(parsed) && !hasDuplicateObjectKeys(raw) ? parsed : null
    } catch {
        return null
    }
}

function hasOnlyKeys(value: Record<string, unknown>, keys: Set<string>): boolean {
    return Object.keys(value).every((key) => keys.has(key))
}

function checkShape(
    checks: unknown,
    supported: Set<string>,
): { valid: boolean; hasFailure: boolean; hasPass: boolean; failingKeys: string[] } {
    if (!isRecord(checks) || Object.keys(checks).length === 0) {
        return { valid: false, hasFailure: false, hasPass: false, failingKeys: [] }
    }
    let hasFailure = false
    let hasPass = false
    const failingKeys: string[] = []
    for (const [key, rawCheck] of Object.entries(checks)) {
        if (!supported.has(key) || !isRecord(rawCheck) || typeof rawCheck.pass !== 'boolean') {
            return { valid: false, hasFailure: false, hasPass: false, failingKeys: [] }
        }
        if (!hasOnlyKeys(rawCheck, new Set(['pass', 'note'])) ||
            ('note' in rawCheck && typeof rawCheck.note !== 'string')) {
            return { valid: false, hasFailure: false, hasPass: false, failingKeys: [] }
        }
        if (rawCheck.pass === false) {
            hasFailure = true
            failingKeys.push(key)
        } else {
            hasPass = true
        }
    }
    return { valid: true, hasFailure, hasPass, failingKeys }
}

function standaloneResult(raw: unknown): {
    status: 'rule_disqualified' | 'disqualified' | 'candidate' | 'unknown'
    failingKeys: string[]
} {
    const result = parseObject(raw)
    if (!result || !hasOnlyKeys(result, new Set(['screen', 'disqualified', 'disqualification_reason'])) ||
        typeof result.disqualified !== 'boolean' ||
        ('disqualification_reason' in result && typeof result.disqualification_reason !== 'string')) {
        return { status: 'unknown', failingKeys: [] }
    }
    const checks = checkShape(result.screen, SUPPORTED_REQUIREMENTS_CHECKS)
    if (!checks.valid) return { status: 'unknown', failingKeys: [] }
    if (result.disqualified === true && checks.hasFailure) {
        return {
            status: Object.keys(result.screen as Record<string, unknown>)
                .every((key) => DETERMINISTIC_REQUIREMENTS_CHECKS.has(key))
                ? 'rule_disqualified' : 'disqualified',
            failingKeys: checks.failingKeys,
        }
    }
    if (result.disqualified === false && checks.hasPass && !checks.hasFailure) {
        return { status: 'candidate', failingKeys: [] }
    }
    return { status: 'unknown', failingKeys: [] }
}

// A bounded summary of the requirements result (job_screenings); display only, the
// posting's status is its effective status (job-actions STATUS_SQL). Pinned by
// worker/tests/fixtures/job_triage_contract.json.
export function jobTriageSummary(
    pipelineStatus: string | null | undefined,
    requirements: TriageRequirementsRecord | null | undefined,
): JobTriageSummary {
    const provenance: JobTriageSummary['provenance'] = requirements ? 'job_screenings' : 'none'
    const summary = (status: TriageStatus, reason: string): JobTriageSummary => ({
        status,
        reason: reason.slice(0, MAX_TRIAGE_REASON_CHARS),
        provenance,
    })

    if (!pipelineStatus || !KNOWN_PIPELINE_STATUSES.has(pipelineStatus)) {
        return summary('needs_review', 'Stored lifecycle state is unrecognized.')
    }
    if (!requirements) return summary('needs_review', 'No requirements result is stored.')
    if (requirements.state !== 'complete') {
        return summary('needs_review', 'The requirements stage did not complete successfully.')
    }
    const result = standaloneResult(requirements.result_json)
    if (result.status === 'rule_disqualified') {
        return summary(
            'rule_disqualified',
            `Deterministic ${[...new Set(result.failingKeys)].sort().join(' and ')} rule rejected this posting.`,
        )
    }
    if (result.status === 'disqualified') {
        return summary('requirements_disqualified', 'The requirements stage recorded a supported failing requirement.')
    }
    if (result.status === 'candidate') {
        if (ACTIVE_CANDIDATE_STATUSES.has(pipelineStatus)) {
            return summary('candidate', 'The requirements stage found no disqualifier; retained for fit research, not qualified.')
        }
        return summary('needs_review', 'A standalone pass conflicts with the stored lifecycle state.')
    }
    return summary('needs_review', 'Stored standalone assessment is malformed, contradictory, or unsupported.')
}
