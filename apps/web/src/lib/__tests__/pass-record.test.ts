import { readFileSync } from 'node:fs'
import path from 'node:path'
import { intakeFunnel } from '@/lib/intake-funnel'
import { describePass, needsAction, parseObject, type PassHealth, type PassRecord } from '@/lib/pass-record'

const HOUR = 3_600_000
const START = '2026-11-22T00:00:00.000Z'
const at = (hours: number) => Date.parse(START) + hours * HOUR

// The counts_json shape the worker writes (a real pass, trimmed).
const COUNTS = {
    fetch: { boards_attempted: 168, boards_failed: 31, inserted: 12 },
    feed: { simplify: { listings: 900, resolved: 40, inserted: 5 } },
    closures: { checked: 50, closed: 2, inconclusive: 47 },
    requirements: { attempted: 69, passed: 40, cut: 30, unknown: 5, errors: 2, uncalled: 4, stopped: 'limit', errors_by_category: { provider_auth: 2 } },
    triage: { attempted: 262, kept: 100, cut: 160, given_up: 1, deferred: 0, errors: 2, spent_usd: '0.067', stopped: null,
        errors_by_category: { provider_unreachable: 2 }, waiting: 2 },
}

const pass = (over: Partial<PassRecord> = {}): PassRecord => ({
    startedAt: START, finishedAt: '2026-11-22T00:04:12.000Z', status: 'ok', errorCategory: null,
    counts: COUNTS,
    config: { schedule_hours: 6, requirements: { backend: 'codex', model: 'gpt-5.6-luna', effort: 'low' },
        triage: { backend: 'openrouter-native', limit: 300, max_usd: '0.25' } },
    ...over,
})

test('a finished pass: when, how long, what it ran with, one line per stage', () => {
    const d = describePass(pass(), at(1))
    expect(d.problem).toBeNull()
    expect(d.state).toBe('finished in 4m 12s')
    expect(d.ranWith).toBe('requirements codex gpt-5.6-luna (low); triage openrouter-native, USD 0.25 cap; every 6h')
    expect(d.lines.map((l) => l.text)).toEqual([
        'Fetch: 168 boards, 31 failed; 12 new postings',
        'Feed simplify: 900 listings, 40 resolved; 5 new postings',
        'Closures: 2 closed of 50 re-checked, 47 inconclusive (a closed posting may still be shown as open)',
        'Requirements: 75 checked (30 cut), 69 provider calls, 2 errors (provider_auth 2), 4 deferred, stopped: call cap',
        'Triage: 262 attempted (100 kept, 160 cut), 2 errors (provider_unreachable 2), 1 given up (kept), '
            + '0 deferred, USD 0.067; 2 waiting',
    ])
    expect(d.lines.filter((l) => l.warn).map((l) => l.stage)).toEqual(['fetch', 'closures', 'requirements', 'triage'])
})

test('a failed pass is a problem that names its error category', () => {
    const d = describePass(pass({ status: 'failed', errorCategory: 'abandoned', finishedAt: null,
        counts: { fetch: COUNTS.fetch } }), at(1))
    expect(d.problem).toMatch(/^Last pass failed: abandoned/)
    expect(d.state).toBe('failed: abandoned')
    expect(d.lines.map((l) => l.text)).toEqual(['Fetch: 168 boards, 31 failed; 12 new postings',
        'Requirements: not reached', 'Triage: not reached'])
})

test('a pass that failed before its first stage names why, and a failed feed download is a warning', () => {
    const early = describePass(pass({ status: 'failed', errorCategory: 'profile_invalid', counts: {},
        config: { schedule_hours: 6, requirements: null, triage: null } }), at(1))
    expect(early.problem).toBe('Last pass failed: profile_invalid (the stored candidate profile could not be '
        + 'read; the worker log names the field).')
    expect(early.lines.map((l) => l.text)).toEqual(['Requirements: not reached', 'Triage: not reached'])
    const unset = describePass(pass({ status: 'failed', errorCategory: 'settings_invalid', counts: {},
        config: { schedule_hours: 6, requirements: null, triage: null } }), at(1))
    expect(unset.problem).toBe('Last pass failed: settings_invalid (no provider is set, or a runtime setting '
        + 'is invalid; the worker log names the setting).')
    const dead = describePass(pass({ counts: { ...COUNTS, feed: { simplify: { download_failed: 'timeout' } } } }), at(1))
    expect(dead.lines.find((l) => l.stage === 'feed')).toEqual(
        { stage: 'feed', warn: true, text: 'Feed simplify: download failed (timeout)' })
})

test('a pass that keeps dying shows as a problem even while the next one runs', () => {
    // Every time: the dead pass is marked abandoned as the next one starts running.
    const running = pass({ status: 'running', finishedAt: null, counts: {} })
    const failure = { startedAt: '2026-11-21T18:00:00.000Z', errorCategory: 'abandoned', since: 3 }
    const d = describePass(running, at(0.5), failure)
    expect(d.state).toBe('running for 30m 0s')
    expect(d.problem).toBe('3 passes failed since the last finished one, the latest 6h 30m ago: abandoned '
        + '(it died before finishing and the next pass marked it).')
    expect(describePass(running, at(0.5), { ...failure, since: 1 }).problem).toMatch(/^A pass failed since the last finished one, 6h 30m ago: abandoned/)
    // A hung current pass is the more urgent notice.
    expect(describePass(running, at(7), failure).problem).toMatch(/running for 7h 0m/)
})

test('a running pass is fine within the pass interval and a problem past it', () => {
    const running = pass({ status: 'running', finishedAt: null, counts: {} })
    expect(describePass(running, at(1))).toMatchObject({ problem: null, state: 'running for 1h 0m' })
    expect(describePass(running, at(7)).problem).toMatch(/running for 7h 0m, longer than the 6h pass interval/)
})

test('no pass within the interval means the worker may be stopped; none at all says so', () => {
    expect(describePass(pass(), at(6.5), null, 6).problem).toBeNull()
    expect(describePass(pass(), at(8), null, 6).problem).toMatch(/No pass started in 8h 0m .*6h.*worker may be stopped/)
    // A record without schedule_hours falls back to the 24h default.
    expect(describePass(pass({ config: {} }), at(8)).problem).toBeNull()
    expect(describePass(null, at(0)).problem).toMatch(/No pass recorded yet/)
})

test('overdue follows the interval stored in Settings once it is the longer one', () => {
    // 6h to 24h: the worker waits for 24h now, so no alarm at 8h.
    expect(describePass(pass(), at(8), null, 24).problem).toBeNull()
    expect(describePass(pass(), at(25)).problem).toBeNull()      // the day the clock goes back
    expect(describePass(pass(), at(26), null, 24).problem).toMatch(/No pass started in 26h 0m .*24h/)
    // 24h to 1h: the pass comes at the next hourly check; no alarm before it.
    expect(describePass(pass({ config: { schedule_hours: 24 } }), at(8), null, 1).problem).toBeNull()
})

test('a last pass recorded in the future is a problem: the worker runs none until then', () => {
    expect(describePass(pass(), at(-0.5), null, 6).problem).toBeNull()      // a browser clock a little behind
    expect(describePass(pass(), at(-5), null, 6).problem).toMatch(/recorded in the future \(2026-11-22T00:00:00.000Z\)/)
    const failed = (errorCategory: string) => describePass(pass({ status: 'failed', errorCategory }), at(-5), null, 6).problem
    expect(failed('crashed')).toMatch(/recorded in the future/)
    // The worker does not count these two, so it carries on.
    expect(failed('settings_invalid')).toMatch(/^Last pass failed: settings_invalid/)
    expect(failed('profile_invalid')).toMatch(/^Last pass failed: profile_invalid/)
})

test('postings passed over behind a bot wall are named beside the re-checked ones', () => {
    const line = (walled: number, checked = 0) => describePass(pass({ counts: { closures: { checked, closed: 0, inconclusive: checked, walled } } }), at(1)).lines[0]
    expect(line(312)).toEqual({ stage: 'closures', warn: false,
        text: 'Closures: 0 closed of 0 re-checked, 0 inconclusive; 312 not re-checked, their site is behind a bot wall' })
    expect(line(0, 4).text).toBe('Closures: 0 closed of 4 re-checked, 4 inconclusive (a closed posting may still be shown as open)')
    expect(line(312, 4)).toEqual({ stage: 'closures', warn: true, text: 'Closures: 0 closed of 4 re-checked, 4 inconclusive '
        + '(a closed posting may still be shown as open); 312 not re-checked, their site is behind a bot wall' })
})

test('the closures line warns once more than half of the checks were inconclusive', () => {
    const line = (closures: object) => describePass(pass({ counts: { closures } }), at(1)).lines[0]
    expect(line({ checked: 50, closed: 1, inconclusive: 25, walled: 0 })).toEqual(
        { stage: 'closures', warn: false, text: 'Closures: 1 closed of 50 re-checked, 25 inconclusive' })
    expect(line({ checked: 50, closed: 1, inconclusive: 26, walled: 0 }).warn).toBe(true)
    // Nothing was due for a check, or everything due is behind a bot wall: no check failed.
    expect(line({ checked: 0, closed: 0, inconclusive: 0, walled: 0 }).warn).toBe(false)
})

test('a pass before the profile is confirmed names what it would run with and why both stages were skipped', () => {
    const d = describePass(pass({ counts: { fetch: COUNTS.fetch, feed: {}, closures: COUNTS.closures,
        requirements: { skipped: 'profile not confirmed', checked: 9, would_cut: 4, would_cut_by_reason: { location: 4 } },
        triage: { skipped: 'profile not confirmed' } } }), at(1))
    expect(d).toEqual({ problem: null, cause: null, state: 'finished in 4m 12s',
        ranWith: 'requirements codex gpt-5.6-luna (low); triage openrouter-native, USD 0.25 cap; every 6h',
        lines: [
            { stage: 'fetch', warn: true, text: 'Fetch: 168 boards, 31 failed; 12 new postings' },
            { stage: 'closures', warn: true,
                text: 'Closures: 2 closed of 50 re-checked, 47 inconclusive (a closed posting may still be shown as open)' },
            { stage: 'requirements', warn: true,
                text: 'Requirements: skipped (profile not confirmed); the current profile would cut 4 waiting posting(s)' },
            { stage: 'triage', warn: true, text: 'Triage: skipped (profile not confirmed)' },
        ] })
})

test('a requirements stage the breaker stopped says so; a pass from before it was recorded names no cause', () => {
    const line = (requirements: object) => describePass(pass({ counts: { requirements } }), at(1)).lines
        .find((l) => l.stage === 'requirements')
    const dead = { attempted: 6, passed: 0, cut: 9, unknown: 1, errors: 5, uncalled: 40, errors_by_category: { provider_error: 4, requirements_error: 1 } }
    expect(line({ ...dead, stopped: 'breaker' })).toEqual({ stage: 'requirements', warn: true,
        text: 'Requirements: 10 checked (9 cut), 6 provider calls, 5 errors (provider_error 4, requirements_error 1), '
            + '40 deferred, stopped: breaker' })
    expect(line(dead)?.text).toMatch(/40 deferred$/)
})

test('a skipped triage and what waits, a triage stopped early', () => {
    // Triage that cannot run leaves its postings in progress (#317): the line counts them.
    const skipped = describePass(pass({ counts: { triage: { skipped: 'no_api_key', waiting: 14 } } }), at(1))
    expect(skipped.lines.at(-1)).toEqual({ stage: 'triage', text: 'Triage: skipped (no_api_key: no OpenRouter key was stored; add one in Settings); 14 waiting', warn: true })
    // Nothing to judge against waits for the user, so the line says what to set.
    const noRole = describePass(pass({ counts: { triage: { skipped: 'no_profile', waiting: 14 } } }), at(1))
    expect(noRole.lines.at(-1)).toEqual({ stage: 'triage', warn: true,
        text: 'Triage: skipped (no_profile: the profile had no target role to judge against; add one in Settings); 14 waiting' })
    // A reason only an earlier version recorded (#433) still reads.
    const packs = describePass(pass({ counts: { triage: { skipped: 'invalid_packs', waiting: 14 } } }), at(1))
    expect(packs.lines.at(-1)).toEqual({ stage: 'triage', text: 'Triage: skipped (invalid_packs); 14 waiting', warn: true })
    // The confirmation gate (#227) records the requirements stage as skipped, not as zero checked.
    const gated = describePass(pass({ counts: { requirements: { skipped: 'profile not confirmed' } } }), at(1))
    expect(gated.lines.find((l) => l.stage === 'requirements')).toEqual(
        { stage: 'requirements', text: 'Requirements: skipped (profile not confirmed)', warn: true })
    const previewed = describePass(pass({ counts: { requirements: { skipped: 'profile not confirmed', checked: 9, would_cut: 4 } } }), at(1))
    expect(previewed.lines.find((l) => l.stage === 'requirements')?.text).toBe(
        'Requirements: skipped (profile not confirmed); the current profile would cut 4 waiting posting(s)')
    const stopped = describePass(pass({ counts: { triage: { ...COUNTS.triage, errors: 0, errors_by_category: {}, given_up: 0,
        deferred: 40, stopped: 'max_usd', waiting: 40 } } }), at(1))
    expect(stopped.lines.at(-1)).toEqual({ stage: 'triage', warn: true,
        text: 'Triage: 262 attempted (100 kept, 160 cut), 0 errors, 0 given up (kept), 40 deferred, USD 0.067, '
            + 'stopped: max_usd; 40 waiting' })
})

// The records a real pass writes (apps/worker/tests/test_pass_record_cases.py asserts each one).
type Case = Pick<PassRecord, 'status' | 'config' | 'counts'>
const CASES: Record<string, Case> = JSON.parse(readFileSync(
    path.join(__dirname, '../../../../worker/tests/fixtures/pass-record-cases.json'), 'utf8')).cases
// No posting is given, so the funnel shows those the pass stored as unaccounted.
const funnel = ({ status, counts }: Case) => intakeFunnel({ started_at: START, status, counts }, [], []).latest_pass!

test('the stage lines of the records a real pass writes (#449)', () => {
    const shown = Object.fromEntries(Object.entries(CASES).map(([name, record]) => {
        const d = describePass(pass(record), at(1))
        // The gate's skip is the checklist's to say, so only the missing key is a problem (#448).
        expect(d.problem).toBe(name === 'triage_skipped'
            ? 'Triage was skipped in the last pass (no_api_key: no OpenRouter key was stored; add one in Settings).' : null)
        expect(d.ranWith).toBe('requirements ollama m; triage openrouter-native, USD 0.25 cap; every 24h')
        return [name, d.lines.map((l) => [l.stage, l.warn, l.text])]
    }))
    const fetched = ['fetch', true, 'Fetch: 4 boards, 2 failed; 9 new postings; 2 closed (1 no longer listed, 1 inactive)']
    const feed = ['feed', false, 'Feed simplify: 11 listings, 3 resolved; 1 new postings']
    const closures = (listed: number) => ['closures', true, 'Closures: 1 closed of 7 re-checked, 4 inconclusive (a closed posting may still be shown as '
        + 'open); 1 not re-checked, their site is behind a bot wall; 1 not re-checked, a board of their company was not read; '
        + `${listed} boards off the watchlist listed, 1 failed, 1 closed as no longer listed`]
    const requirements = 'Requirements: 8 checked (2 cut), 8 provider calls, '
    expect(shown).toEqual({
        normal: [fetched, feed, closures(2), ['requirements', true, requirements + '2 errors (provider_error 1, '
            + 'provider_unreachable 1), 1 given up (no model check), 2 deferred, stopped: call cap'],
            ['triage', true, 'Triage: 4 attempted (2 kept, 1 cut), 1 errors (request_too_large 1), 1 given up (kept), '
                + '2 deferred, USD 0.0063, stopped: limit; 2 waiting']],
        unconfirmed: [fetched, feed, closures(2),
            ['requirements', true, 'Requirements: skipped (profile not confirmed); the current profile would cut 2 waiting posting(s)'],
            ['triage', true, 'Triage: skipped (profile not confirmed)']],
        triage_skipped: [fetched, ['feed', true, 'Feed simplify: download failed (timeout)'], closures(1),
            ['requirements', true, requirements + '1 errors (provider_unreachable 1), 0 given up (no model check), 0 deferred'], ['triage', true, 'Triage: skipped (no_api_key: no OpenRouter key was stored; add one in Settings); 6 waiting']],
    })
})

test('the intake funnel of a record a real pass writes (#449)', () => {
    expect(funnel(CASES.normal).stages.slice(0, 2)).toEqual([
        { stage: 'dropped', input: 26, reasons: { title: 2, age: 3, feed_gate: 1 }, output: 20 },
        { stage: 'new', input: 20, reasons: { already_stored: 3, duplicate: 1, unreadable: 5, closed: 1, unaccounted: 10 }, output: 0 },
    ])
})

test('a tally key renamed in the worker changes what the web shows, except the keys it does not read (#449)', () => {
    const shown = (record: Case) => JSON.stringify([describePass(pass(record), at(1)), funnel(record)])
    const tallies = (record: Case) => Object.entries<Record<string, unknown>>({ ...record.counts, feed: record.counts.feed!.simplify })
    const all = new Set<string>()
    const read = new Set<string>()
    for (const record of Object.values(CASES)) {
        for (const [stage, tally] of tallies(record)) {
            for (const key of Object.keys(tally)) {
                all.add(`${stage}.${key}`)
                const renamed: Case = JSON.parse(JSON.stringify(record))
                const t = new Map(tallies(renamed)).get(stage)!
                t.renamed_key = t[key]
                delete t[key]
                if (shown(renamed) !== shown(record)) read.add(`${stage}.${key}`)
            }
        }
    }
    expect([...all].filter((key) => !read.has(key)).sort()).toEqual(['feed.cut', 'fetch.cut',
        'fetch.cut_by_reason', 'requirements.checked', 'requirements.cut_by_reason', 'requirements.would_cut_by_reason', 'triage.model'])
})

test('a record of before #449 says nothing of what it has under another name', () => {
    const old = (counts: object) => describePass(pass({ counts: parseObject(JSON.stringify(counts)) }), at(1)).lines.map((l) => l.text)
    const expire = { checked: 50, closed: 2, inconclusive: 47, walled: 0 }
    expect(old({ fetch: COUNTS.fetch, feed: {}, expire, requirements: { attempted: 69, passed: 40, disqualified: 30, unknown: 5,
        errors: 0, saved: 75, changed: 0, uncalled: 4, stopped: 'limit', disqualified_by_reason: { location: 30 }, errors_by_category: {} } }))
        .toEqual(['Fetch: 168 boards, 31 failed; 12 new postings', 'Requirements: 69 provider calls, 0 errors, 4 deferred, '
            + 'stopped: call cap', 'Triage: not reached'])
    expect(old({ expire, requirements: { skipped: 'profile not confirmed', checked: 9, would_discard: 4, would_discard_by_reason: { location: 4 } } }))
        .toEqual(['Requirements: skipped (profile not confirmed)', 'Triage: not reached'])
})

// The line above every page (#448).
const DONE = { complete: true, steps: { provider: true, triage: true, confirmed: true } }
const health = (lastPass: PassRecord | null, over: Partial<PassHealth> = {}): PassHealth => ({ lastPass, lastFailure: null,
    lastOk: null, passIntervalHours: 6, settingsSavedAt: null, profileSavedAt: null, ...over })
const failed = (errorCategory: string) => health(pass({ status: 'failed', errorCategory, counts: {} }),
    { lastFailure: { startedAt: START, errorCategory, since: 1 } })
const NO_KEY = { ...COUNTS, triage: { skipped: 'no_api_key', waiting: 14 } }

test('the user has to act on a failed pass, a stopped or hung worker, a skipped stage and a logout', () => {
    expect(needsAction(failed('crashed'), [], DONE, at(1))).toBe('Last pass failed: crashed.')
    expect(needsAction(health(pass()), [], DONE, at(8))).toMatch(/the worker may be stopped\.$/)
    const running = pass({ status: 'running', finishedAt: null, counts: {} })
    expect(needsAction(health(running), [], DONE, at(7))).toMatch(/it may be hung\.$/)
    const skipped = 'Triage was skipped in the last pass (no_api_key: no OpenRouter key was stored; add one in Settings).'
    expect(needsAction(health(pass({ counts: NO_KEY })), [], DONE, at(1))).toBe(skipped)
    expect(needsAction(health(pass({ counts: { requirements: { skipped: 'x' } } })), [], DONE, at(1)))
        .toBe('The requirements stage was skipped in the last pass (x).')
    expect(needsAction(health(pass()), ['codex'], DONE, at(1))).toBe('Codex needs a new login.')
    expect(needsAction(health(pass({ counts: NO_KEY })), ['codex', 'claude-code'], DONE, at(1)))
        .toBe(`${skipped} Codex and Claude Code need a new login.`)
})

test('a skipped stage stays the problem while the next pass has not reached it', () => {
    const running = (counts: object) => health(pass({ status: 'running', finishedAt: null, counts }), { lastOk: { startedAt: new Date(at(-6)).toISOString(), counts: NO_KEY } })
    expect(needsAction(running({ fetch: COUNTS.fetch }), [], DONE, at(1))).toMatch(/^Triage was skipped/)
    expect(needsAction(running({ triage: COUNTS.triage }), [], DONE, at(1))).toBeNull()
})

test('a healthy pass with failing boards, a dead feed and stage errors asks nothing of the user', () => {
    expect(needsAction(health(pass({ counts: { ...COUNTS, feed: { simplify: { download_failed: 'timeout' } } } })), [], DONE, at(1))).toBeNull()
})

test('what the setup checklist already says is not repeated, the rest is', () => {
    const open = (provider: boolean, triage = true) => ({ complete: false, steps: { provider, triage, confirmed: true } })
    const gated = { requirements: { skipped: 'profile not confirmed' }, triage: { skipped: 'profile not confirmed' } }
    expect(needsAction(health(null), [], open(true), at(0))).toBeNull()
    expect(needsAction(health(null), [], DONE, at(0))).toMatch(/^No pass recorded yet/)
    // Also just after the confirmation, when the next pass will evaluate.
    for (const setup of [open(true), DONE]) expect(needsAction(health(pass({ counts: gated })), [], setup, at(1))).toBeNull()
    const noRole = health(pass({ counts: { triage: { skipped: 'no_profile', waiting: 1 } } }))
    expect(needsAction(noRole, [], open(true, false), at(1))).toBeNull()
    expect(needsAction(noRole, [], DONE, at(1))).toMatch(/no_profile/)
    // An overdue pass is named whatever it skipped.
    expect(needsAction(noRole, [], open(true, false), at(8))).toMatch(/the worker may be stopped/)
    expect(needsAction(failed('crashed'), [], open(false), at(1))).toBe('Last pass failed: crashed.')
})

const saved = (hours: number) => new Date(at(hours)).toISOString()

test('a target role saved after the pass that skipped triage for want of one answers it', () => {
    const counts = { triage: { skipped: 'no_profile', waiting: 1 } }
    const line = (lastPass: PassRecord, over: Partial<PassHealth>) => needsAction(health(lastPass, over), [], DONE, at(1))
    expect(line(pass({ counts }), { profileSavedAt: saved(0.5) })).toBeNull()
    expect(line(pass({ counts }), { profileSavedAt: saved(-1) })).toMatch(/no_profile/)
    // While the next pass runs, the save is after the pass that skipped, not after the running one.
    const running = pass({ status: 'running', finishedAt: null, counts: {} })
    const lastOk = { startedAt: saved(-6), counts }
    expect(line(running, { lastOk, profileSavedAt: saved(-1) })).toBeNull()
    expect(line(running, { lastOk, profileSavedAt: saved(-7) })).toMatch(/no_profile/)
    // It answers no other skip.
    expect(line(pass({ counts: NO_KEY }), { profileSavedAt: saved(0.5) })).toMatch(/no_api_key/)
})

// The worker starts no pass while the settings are invalid (schedule.py pass_due), so that record
// grows old beside a healthy worker.
test('invalid settings during setup: the checklist says it, and the worker is not called stopped for waiting', () => {
    const setup = (provider: boolean, confirmed = true) => ({ complete: false, steps: { provider, triage: true, confirmed } })
    const unset = failed('settings_invalid')
    const line = (over: Partial<PassHealth>, hours: number, provider = true) => needsAction({ ...unset, ...over }, [], setup(provider), at(hours))
    for (const hours of [1, 26, 72]) expect(line({}, hours, false)).toBeNull()
    // Before the confirmation a missing provider fails no pass (#552): it was another setting.
    expect(needsAction(unset, [], setup(false, false), at(1))).toMatch(/settings_invalid/)
    // Saved since: the next hourly check runs a pass, so only a longer silence says stopped.
    const settingsSavedAt = saved(72)
    expect(line({ settingsSavedAt }, 72.1)).toBeNull()
    expect(line({ settingsSavedAt }, 73.5)).toBeNull()
    expect(line({ settingsSavedAt }, 75)).toBe('No pass has started since the settings were saved 3h 0m ago: the worker may be stopped.')
    // An earlier pass that counts can make the worker wait for the interval (6h).
    const lastOk = { startedAt: saved(-1), counts: COUNTS }
    expect(line({ settingsSavedAt, lastOk }, 75)).toBeNull()
    expect(line({ settingsSavedAt, lastOk }, 81)).toMatch(/the worker may be stopped/)
    // The pass that answers it is running.
    const running = pass({ status: 'running', startedAt: saved(72.5), finishedAt: null, counts: {} })
    expect(line({ settingsSavedAt, lastPass: running }, 75)).toBeNull()
    expect(line({ settingsSavedAt, lastPass: running }, 80)).toMatch(/it may be hung/)
    // Not answered: saved before that pass, or setup is complete.
    expect(line({ settingsSavedAt: saved(-1) }, 1)).toMatch(/settings_invalid/)
    expect(needsAction(unset, [], DONE, at(1))).toMatch(/settings_invalid/)
    // Recorded in the future, it holds no pass back.
    for (const provider of [true, false]) expect(line({}, -5, provider) ?? '').not.toMatch(/runs no pass until then/)
})
