/** The application answers: the action Settings and MCP write with, and the two MCP tools. */
import { getApplicationAnswers, saveApplicationAnswers } from '@/lib/answer-actions'
import { getActivityTimeline } from '@/lib/audit-actions'
import { MAX_ANSWERS } from '@/lib/application-answers'
import { setCandidateProfile } from '@/lib/profile-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { READ, RW, call, instructions, listTools } from '@/test-utils/mcp'

beforeEach(async () => {
    await resetDb()
    process.env.ATS_API_KEY_READ = READ
    process.env.ATS_API_KEY_READ_WRITE = RW
})
afterAll(() => prisma.$disconnect())

const TOOLS = ['get_application_answers', 'save_application_answers']
const mcp = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await call(name, args, RW)
    if (res.isError) throw new Error(res.text)
    return res.data
}
const stored = async () => (await getApplicationAnswers()).map(({ topic, name, answer, valid_until }) => [topic, name, answer, valid_until])

test('a read key neither sees the tools nor gets an answer', async () => {
    await saveApplicationAnswers([{ topic: 'pay', answer: 'secret figure' }])
    const read = (await listTools(READ)).map((t) => t.name)
    for (const name of TOOLS) {
        expect(read).not.toContain(name)
        const res = await call(name, {}, READ)
        expect(res.isError).toBe(true)
        expect(JSON.stringify(res)).not.toContain('secret figure')
    }
    expect(await instructions(READ)).not.toContain('get_application_answers')
    expect(await instructions(RW)).toContain('get_application_answers')
    const tools = Object.fromEntries((await listTools(RW)).map((t) => [t.name, t.annotations]))
    expect(tools.get_application_answers.readOnlyHint).toBe(true)
    expect(tools.save_application_answers.readOnlyHint).toBe(false)
})

test('MCP reads each answer with what may be done with it, what is not stored, and the facts of the profile', async () => {
    await setCandidateProfile({ work_authorization: 'needs visa sponsorship', education: [{ degree: "master's", field: 'CS' }], target_roles: ['Backend'] })
    await saveApplicationAnswers([
        { topic: 'story', name: 'Hard bug', answer: 'I found it.' },
        { topic: 'worked_at', name: '', answer: 'No' },
        { topic: 'work_status', answer: 'F-1 OPT', valid_until: '2020-06-30' },
        { topic: 'restrictions', answer: 'None', valid_until: '2999-01-01' },
    ])
    const got = await mcp('get_application_answers')
    expect(got.answers.map((a: any) => [a.topic, a.name, a.answer, a.handling, a.expired])).toEqual([
        ['work_status', '', 'F-1 OPT', 'use', true], ['worked_at', '', 'No', 'company', false],
        ['restrictions', '', 'None', 'confirm', false], ['story', 'Hard bug', 'I found it.', 'adapt', false],
    ])
    const missing = got.not_stored.map((t: any) => t.topic)
    expect(missing).toContain('pay')
    expect(missing).not.toContain('worked_at')
    expect(got.from_profile).toEqual({ work_authorization: 'needs visa sponsorship', security_clearance: '',
        education: [{ degree: "master's", field: 'CS' }], experience: [] })
})

test('with no profile there is none to read from', async () => {
    expect(await mcp('get_application_answers')).toMatchObject({ answers: [], from_profile: null })
})

test('MCP saves, replaces and removes; `previous` undoes it', async () => {
    const first = await mcp('save_application_answers', { answers: [{ topic: 'pay', answer: '100k' }, { topic: 'worked_at', name: 'Acme', answer: 'Intern, 2024' }] })
    expect(first.summary).toBe('Saved "Expected pay", "Worked there before: Acme".')
    const second = await mcp('save_application_answers', { answers: [
        { topic: 'pay', answer: '120k', valid_until: '2027-12-31' }, { topic: 'worked_at', name: 'ACME', answer: '' }, { topic: 'heard_about', answer: 'Website' }] })
    expect(second.summary).toMatch(/^Saved "Expected pay" \(valid until 2027-12-31\), "How you heard about the job"\. Removed "Worked there before: ACME"\.$/)
    expect(await stored()).toEqual([['pay', '', '120k', '2027-12-31'], ['heard_about', '', 'Website', null]])
    await mcp('save_application_answers', { answers: second.previous })
    expect(await stored()).toEqual([['pay', '', '100k', null], ['worked_at', 'Acme', 'Intern, 2024', null]])
    expect(await mcp('save_application_answers', { answers: [{ topic: 'pay', answer: '100k' }] })).toMatchObject({ undo: null, previous: [] })
    expect((await prisma.application_answers.findFirstOrThrow({ where: { topic: 'pay' } })).actor).toBe('mcp')
})

test('an answer saved without a last day keeps the stored one, and says so; null ends it', async () => {
    await saveApplicationAnswers([{ topic: 'work_status', answer: 'F-1 OPT', valid_until: '2027-06-30' }])
    const kept = await mcp('save_application_answers', { answers: [{ topic: 'work_status', answer: 'F-1 STEM OPT' }] })
    expect(kept.summary).toBe('Saved "Visa and work authorization" (valid until 2027-06-30).')
    expect(await stored()).toEqual([['work_status', '', 'F-1 STEM OPT', '2027-06-30']])
    await mcp('save_application_answers', { answers: [{ topic: 'work_status', answer: 'Citizen', valid_until: null }] })
    expect(await stored()).toEqual([['work_status', '', 'Citizen', null]])
})

test('the tools say what is used without asking, and that filling in is not sending', async () => {
    const tools = Object.fromEntries((await listTools(RW)).map((t) => [t.name, t.description]))
    expect(tools.get_application_answers).toContain('send it only after their yes to that form')
    for (const s of ['other (use: ', 'government (confirm: ', 'other is used without asking']) expect(tools.save_application_answers).toContain(s)
})

test('all answers are saved or none', async () => {
    const bad = await saveApplicationAnswers([{ topic: 'pay', answer: '100k' }, { topic: 'other', name: '', answer: 'x' }])
    expect(bad).toMatchObject({ success: false })
    expect(await saveApplicationAnswers([{ topic: 'worked_at', name: 'Acme', answer: 'a' }, { topic: 'worked_at', name: 'ACME', answer: 'b' }]))
        .toEqual({ success: false, error: 'Two of these answers are for the same question' })
    expect(await saveApplicationAnswers([])).toMatchObject({ success: false })
    await saveApplicationAnswers(Array.from({ length: MAX_ANSWERS }, (_, i) => ({ topic: 'other', name: `q${i}`, answer: 'x' })))
    expect(await saveApplicationAnswers([{ topic: 'pay', answer: '100k' }])).toEqual({ success: false, error: `At most ${MAX_ANSWERS} answers are stored` })
    expect(await prisma.application_answers.count()).toBe(MAX_ANSWERS)
    expect(await prisma.audit_log.count()).toBe(MAX_ANSWERS)
})

test('Settings does not write over an answer changed since it was shown', async () => {
    await saveApplicationAnswers([{ topic: 'pay', answer: '100k' }], 'mcp')
    const was100 = { answer: '100k', valid_until: null }
    for (const was of [null, { answer: '90k', valid_until: null }, { answer: '100k', valid_until: '2027-06-30' }]) {
        expect(await saveApplicationAnswers([{ topic: 'pay', answer: '80k' }], 'web', [was])).toMatchObject({ success: false, error: expect.stringContaining('was changed since') })
    }
    expect(await stored()).toEqual([['pay', '', '100k', null]])
    expect(await saveApplicationAnswers([{ topic: 'pay', answer: '80k' }], 'web', [was100])).toMatchObject({ success: true })
    // One taken away meanwhile is a change too.
    await saveApplicationAnswers([{ topic: 'pay', answer: '' }], 'mcp')
    expect(await saveApplicationAnswers([{ topic: 'pay', answer: '70k' }], 'web', [{ answer: '80k', valid_until: null }])).toMatchObject({ success: false })
})

test('Runs names what changed; the audit log never holds an answer', async () => {
    await saveApplicationAnswers([{ topic: 'demographics', answer: 'PRIVATE-1' }])
    await saveApplicationAnswers([{ topic: 'demographics', answer: 'PRIVATE-2' }], 'mcp')
    await saveApplicationAnswers([{ topic: 'demographics', answer: '' }])
    const label = 'the application answer "Gender, race, veteran and disability questions"'
    expect((await getActivityTimeline()).items.map((i) => i.text)).toEqual([`Removed ${label}`, `Changed ${label}`, `Saved ${label}`])
    expect(JSON.stringify(await prisma.audit_log.findMany())).not.toContain('PRIVATE')
})
