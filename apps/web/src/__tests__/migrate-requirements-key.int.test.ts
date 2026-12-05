/**
 * The one-shot rename of the requirements stage's stored words
 * (prisma/migrate-requirements-key-360.mjs, #360): a fixture database holding the old
 * words, rows already in the new words and a pass record that is not JSON, run through
 * the real script.
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-ignore -- @types/node 20 has no node:sqlite; the test runs on Node 24 (ponytail: drop with @types/node 22.13+)
import { DatabaseSync } from 'node:sqlite'

const SCRIPT = join(__dirname, '..', '..', 'prisma', 'migrate-requirements-key-360.mjs')
const OLD_MESSAGE = 'Screen provider failed; retry is pending.'
const NEW_MESSAGE = 'The requirements provider failed; retry is pending.'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'migrate-360-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function migrate(path: string, apply = false) {
    const out = spawnSync(process.execPath, ['--no-warnings', SCRIPT, path, '--json', ...(apply ? ['--apply'] : [])], { encoding: 'utf8' })
    return { status: out.status, result: out.status === 0 ? JSON.parse(out.stdout) : null, stderr: out.stderr }
}

type Verdict = [state: string, result: string | null, version: string, category: string | null, message: string | null]

const CHECKS = { degree: { pass: false, note: 'requires a PhD' }, location: { pass: true, note: '' } }
const oldResult = JSON.stringify({ screen: CHECKS, disqualified: true, disqualification_reason: 'degree: requires a PhD' })
const newResult = { requirements: CHECKS, disqualified: true, disqualification_reason: 'degree: requires a PhD' }
const tally = { attempted: 3, errors: 2, errors_by_category: { provider_auth: 1 } }

function fixture(verdicts: Verdict[], runs: [status: string, config: string, counts: string][]) {
    const path = join(dir, 'applications.db')
    const db = new DatabaseSync(path)
    db.exec(`CREATE TABLE requirements_verdicts (id INTEGER PRIMARY KEY AUTOINCREMENT, job_posting_id INTEGER NOT NULL,
            state TEXT NOT NULL, result_json TEXT, error_category TEXT, error_message TEXT, evaluator_version TEXT NOT NULL);
        CREATE TABLE worker_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL,
            status TEXT NOT NULL, config_json TEXT NOT NULL, counts_json TEXT NOT NULL)`)
    const v = db.prepare(`INSERT INTO requirements_verdicts (job_posting_id, state, result_json, evaluator_version,
        error_category, error_message) VALUES (?, ?, ?, ?, ?, ?)`)
    verdicts.forEach(([state, result, version, category, message], i) => v.run(i + 1, state, result, version, category, message))
    const r = db.prepare("INSERT INTO worker_runs (started_at, status, config_json, counts_json) VALUES ('t', ?, ?, ?)")
    for (const [status, config, counts] of runs) r.run(status, config, counts)
    db.close()
    return path
}

function stored(path: string) {
    const db = new DatabaseSync(path, { readOnly: true })
    const parse = (raw: string | null) => { try { return JSON.parse(raw as string) } catch { return raw } }
    const verdicts = (db.prepare(`SELECT state, result_json, evaluator_version, error_category, error_message
        FROM requirements_verdicts ORDER BY id`).all() as any[]).map((r) => ({ ...r, result_json: parse(r.result_json) }))
    const runs = (db.prepare('SELECT config_json, counts_json FROM worker_runs ORDER BY id').all() as any[])
        .map((r) => ({ config: parse(r.config_json), counts: parse(r.counts_json) }))
    db.close()
    return { verdicts, runs }
}

const OLD_VERDICTS: Verdict[] = [
    ['complete', oldResult, 'screen-v1', null, null],
    ['complete', JSON.stringify({ screen: {}, disqualified: false, disqualification_reason: '' }), 'screen-v1', null, null],
    ['provider_error', null, 'screen-v1', 'screen_error', OLD_MESSAGE],
    ['provider_error', null, 'screen-v1', 'provider_auth', OLD_MESSAGE],
    ['complete', JSON.stringify(newResult), 'requirements-v1', null, null],
]
const OLD_RUNS: [string, string, string][] = [
    ['ok', JSON.stringify({ screen: { backend: 'codex', model: 'm', effort: null }, triage: null }),
        JSON.stringify({ screen: { ...tally, errors_by_category: { screen_error: 1, provider_auth: 1 } }, triage: { kept: 1 } })],
    ['ok', JSON.stringify({ screen: null, triage: null }), JSON.stringify({ screen: { skipped: 'profile not confirmed' } })],
    ['ok', JSON.stringify({ requirements: null }), JSON.stringify({ requirements: tally })],
    ['failed', '{}', 'not json'],
    ['running', '{}', '{}'],
]

test('a dry run writes nothing; --apply renames every old word once; a second run changes nothing', () => {
    const path = fixture(OLD_VERDICTS, OLD_RUNS)
    const before = readFileSync(path)
    const dry = migrate(path)
    const rewritten = { result_json: 2, evaluator_version: 4, error_category: 1, error_message: 2,
        counts_json: 2, counts_errors_by_category: 1, config_json: 2 }
    expect(dry.result).toEqual({ status: 'dry_run',
        report: { rows: { requirements_verdicts: 5, worker_runs: 5 }, rewritten, running: 1 } })
    expect(readFileSync(path).equals(before)).toBe(true)

    expect(migrate(path, true).result).toEqual({ status: 'migrated',
        report: { rows: { requirements_verdicts: 5, worker_runs: 5 }, rewritten, running: 1 } })
    const after = stored(path)
    expect(after.verdicts).toEqual([
        { state: 'complete', result_json: newResult, evaluator_version: 'requirements-v1', error_category: null, error_message: null },
        { state: 'complete', result_json: { requirements: {}, disqualified: false, disqualification_reason: '' },
            evaluator_version: 'requirements-v1', error_category: null, error_message: null },
        { state: 'provider_error', result_json: null, evaluator_version: 'requirements-v1', error_category: 'requirements_error', error_message: NEW_MESSAGE },
        { state: 'provider_error', result_json: null, evaluator_version: 'requirements-v1', error_category: 'provider_auth', error_message: NEW_MESSAGE },
        { state: 'complete', result_json: newResult, evaluator_version: 'requirements-v1', error_category: null, error_message: null },
    ])
    expect(after.runs).toEqual([
        { config: { requirements: { backend: 'codex', model: 'm', effort: null }, triage: null },
            counts: { requirements: { ...tally, errors_by_category: { requirements_error: 1, provider_auth: 1 } }, triage: { kept: 1 } } },
        { config: { requirements: null, triage: null }, counts: { requirements: { skipped: 'profile not confirmed' } } },
        { config: { requirements: null }, counts: { requirements: tally } },
        { config: {}, counts: 'not json' },
        { config: {}, counts: {} },
    ])

    const settled = readFileSync(path)
    expect(migrate(path, true).result).toEqual({ status: 'nothing_to_do', rows: { requirements_verdicts: 5, worker_runs: 5 } })
    expect(readFileSync(path).equals(settled)).toBe(true)
})

test.each([
    ['a result that is not a JSON object', [['complete', '[1]', 'screen-v1', null, null]], [], 'result_json is not a JSON object: 1'],
    ['a result holding both keys', [['complete', '{"screen":{},"requirements":{}}', 'screen-v1', null, null]], [], 'holds both `screen` and `requirements`: 1'],
    ['a screen value that is not an object', [['complete', '{"screen":[]}', 'screen-v1', null, null]], [], 'result_json.screen is not an object: 1'],
    ['a complete verdict with neither key', [['complete', '{"disqualified":false}', 'screen-v1', null, null]], [], 'holds neither `screen` nor `requirements`: 1'],
    ['an unknown evaluator version', [['complete', oldResult, 'screen-v2', null, null]], [], 'evaluator_version is neither screen-v1 nor requirements-v1: 1'],
    ['an unknown error message', [['provider_error', null, 'screen-v1', 'timeout', 'raw provider text']], [], 'error_message is not the fixed message: 1'],
    ['a pass record holding both keys', [], [['ok', '{"screen":null,"requirements":null}', '{}']], 'worker_runs.config_json holds both `screen` and `requirements`: 2'],
    ['a tally holding both categories', [], [['ok', '{}', '{"screen":{"errors_by_category":{"screen_error":1,"requirements_error":1}}}']],
        'screen.errors_by_category holds both screen_error and requirements_error: 2'],
] as [string, Verdict[], [string, string, string][], string][])('refuses, writing nothing, on %s', (_name, verdicts, runs, message) => {
    const path = fixture(verdicts.length ? verdicts : OLD_VERDICTS.slice(0, 1), [...OLD_RUNS.slice(0, 1), ...runs])
    const before = readFileSync(path)
    const out = migrate(path, true)
    expect(out.status).toBe(1)
    expect(out.stderr).toContain('REFUSED: ')
    expect(out.stderr).toContain(message)
    expect(readFileSync(path).equals(before)).toBe(true)
})

test('refuses a database from before #318', () => {
    const path = join(dir, 'applications.db')
    const db = new DatabaseSync(path)
    db.exec('CREATE TABLE job_screenings (id INTEGER); CREATE TABLE worker_runs (id INTEGER)')
    db.close()
    const out = migrate(path, true)
    expect(out.status).toBe(1)
    expect(out.stderr).toContain('REFUSED: the database is from before #318')
})

test('refuses while a pass holds the pass lock', async () => {
    const path = fixture(OLD_VERDICTS, OLD_RUNS)
    const before = readFileSync(path)
    const holder = spawn('flock', [`${path}.pass.lock`, 'sleep', '30'], { stdio: 'ignore' })
    try {
        // Wait until the lock is held, with a dry run (it writes nothing), before --apply.
        for (let i = 0; i < 50 && !/pass lock/.test(migrate(path).stderr); i++) await new Promise((r) => setTimeout(r, 100))
        const out = migrate(path, true)
        expect(out.status).toBe(1)
        expect(out.stderr).toMatch(/REFUSED: a worker pass holds the pass lock/)
        expect(readFileSync(path).equals(before)).toBe(true)
    } finally {
        holder.kill()
    }
})
