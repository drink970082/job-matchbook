import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AppShell } from '@/components/AppShell'
import { ProviderSettings } from '@/components/ProviderSettings'
import { SettingsPanel } from '@/components/SettingsPanel'
import { ANSWER_MS } from '@/components/ShownProfile'
import { getCandidateProfile, confirmCandidateProfile, setCandidateProfile } from '@/lib/profile-actions'
import { getProviderSettings, saveProviderSettings } from '@/lib/provider-actions'
import { getMcpTemplates, getSetupStatus } from '@/lib/setup-actions'

// The checklist's Confirm button and the profile form on one page (#469): the button may
// confirm only what the form shows. The page is the real AppShell; router.refresh()
// re-renders it, as Next does, keeping the client components' state.
const refresh = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))
jest.mock('@/lib/setup-actions')
jest.mock('@/lib/job-actions', () => ({ getNewJobsCount: async () => 0 }))
jest.mock('@/lib/profile-actions')
jest.mock('@/lib/provider-actions')

const CHANGED = 'The profile changed since this page loaded.'
interface Stored { version: number; locations: string[]; confirmed: boolean; context: null | { profile_text: string; yoe_context: string } }
let stored: Stored
const edit = (locations: string[]) => { stored = { ...stored, version: stored.version + 1, locations } }
const goal = (text: string) => ({ profile_text: JSON.stringify({ goal: text }), yoe_context: 'MS.' })
const read = () => ({ profile: stored.version === 0 ? null : {
    title_include: [], title_exclude: [], max_age_days: 0, locations: stored.locations, work_authorization: '',
    security_clearance: '', exclude_internships: false, exclude_contract: false, education: [], experience: [],
    target_roles: ['Backend'], open_to: [], not_interested: [], custom_triage_context: stored.context, packs: 'default',
    version: stored.version, actor: 'mcp', confirmed_at: null } }) as any

const page = async (form: boolean) => AppShell({ active: form ? '/settings' : '/jobs',
    children: form ? <><ProviderSettings /><SettingsPanel /></> : null })
async function open(form = true) {
    const { rerender } = render(await page(form))
    refresh.mockImplementation(async () => { const next = await page(form); act(() => rerender(next)) })
    if (form) await screen.findByLabelText('Locations (one per line)')
}
// Hold an action open until release(): what a slow server looks like.
function hold(action: unknown) {
    const real = (action as jest.Mock).getMockImplementation()!
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    ;(action as jest.Mock).mockImplementationOnce(async (...args: unknown[]) => { await gate; return real(...args) })
    return () => act(async () => { release() })
}
// Every field, list, checkbox and button of the form, the JSON editors included.
const controls = () => Array.from(screen.getByRole('button', { name: 'Save profile' }).closest('fieldset')!
    .querySelectorAll('input, textarea, select, button'))
const button = () => screen.getByRole('button', { name: 'Confirm profile and start evaluating' })
const locations = () => screen.getByLabelText('Locations (one per line)')
// As a browser does: a field inside a disabled fieldset takes no typing.
const fill = (field: HTMLElement, value: string) => {
    if (!field.closest('fieldset:disabled, fieldset[disabled]')) fireEvent.change(field, { target: { value } })
}
const type = (value: string) => fill(locations(), value)
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))

beforeEach(() => {
    jest.resetAllMocks()
    stored = { version: 1, locations: ['Canada'], confirmed: false, context: null }
    jest.mocked(getMcpTemplates).mockResolvedValue({} as any)
    jest.mocked(getSetupStatus).mockImplementation(async () => ({ complete: stored.confirmed, intake: null, wouldDiscard: null,
        profileVersion: stored.version || null, steps: { aiClient: true, provider: true, requirements: stored.version > 0, sources: true,
            triage: true, first_fetch: true, confirmed: stored.confirmed } }))
    jest.mocked(getCandidateProfile).mockImplementation(async () => read())
    jest.mocked(setCandidateProfile).mockImplementation(async (p) => {
        edit(p.locations as string[])
        if (p.custom_triage_context !== undefined) stored.context = p.custom_triage_context as Stored['context']
        return { success: true, data: { unchanged: false } } as any })
    jest.mocked(confirmCandidateProfile).mockImplementation(async (version) => {
        if (version !== stored.version) return { success: false, error: CHANGED }
        stored.confirmed = true
        return { success: true }
    })
    jest.mocked(getProviderSettings).mockResolvedValue({ settings: null, keys: [], lastPass: null } as any)
    jest.mocked(saveProviderSettings).mockResolvedValue({ success: true, data: { unchanged: false, keysCleared: [] } } as any)
})

it('a refused confirmation shows the stored profile, and the next click confirms that one', async () => {
    await open()
    edit(['USA'])
    fireEvent.click(button())
    expect(await screen.findByText(CHANGED)).toBeInTheDocument()
    await waitFor(() => expect(locations()).toHaveValue('USA'))
    expect(screen.getByText(/Version 2, last set by mcp/)).toBeInTheDocument()
    expect(stored.confirmed).toBe(false)
    await waitFor(() => expect(button()).toBeEnabled())
    fireEvent.click(button())
    await waitFor(() => expect(stored.confirmed).toBe(true))
    expect(jest.mocked(confirmCandidateProfile).mock.calls).toEqual([[1], [2]])
})

it('a refresh from another form does not let the button confirm a version the profile form does not show', async () => {
    await open()
    edit(['USA'])
    fireEvent.change(await screen.findByLabelText('Default provider'), { target: { value: 'codex' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save AI provider' }))
    await waitFor(() => expect(getSetupStatus).toHaveBeenCalledTimes(2))
    expect(locations()).toHaveValue('Canada')
    fireEvent.click(button())
    expect(await screen.findByText(CHANGED)).toBeInTheDocument()
    expect(stored.confirmed).toBe(false)
    expect(confirmCandidateProfile).toHaveBeenCalledWith(1)
    await waitFor(() => expect(locations()).toHaveValue('USA'))
})

it('unsaved edits hold the confirmation back until they are saved or discarded', async () => {
    await open()
    type('Mexico')
    expect(button()).toBeDisabled()
    expect(screen.getByText(/unsaved changes: save or discard them first/)).toBeInTheDocument()
    edit(['USA'])
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    await waitFor(() => expect(locations()).toHaveValue('USA'))  // what is stored now
    expect(button()).toBeEnabled()
    type('Mexico')
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))
    await waitFor(() => expect(button()).toBeEnabled())
    fireEvent.click(button())
    await waitFor(() => expect(confirmCandidateProfile).toHaveBeenCalledWith(3))
    expect(stored).toMatchObject({ version: 3, locations: ['Mexico'], confirmed: true })
})

describe('while a save or a confirmation runs', () => {
    it.each(['saved', 'refused', 'thrown'])('the form is read-only and the button off until the save is %s', async (how) => {
        stored.context = goal('backend')
        await open()
        await waitFor(() => expect(button()).toBeEnabled())
        type('Mexico')
        if (how === 'refused') jest.mocked(setCandidateProfile).mockImplementation(async () => ({ success: false, error: 'no' }) as any)
        if (how === 'thrown') jest.mocked(setCandidateProfile).mockImplementation(async () => { throw new Error('offline') })
        const release = hold(setCandidateProfile)
        fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))
        expect(controls().length).toBeGreaterThan(20)
        controls().forEach((c) => expect(c).toBeDisabled())
        expect(button()).toBeDisabled()
        await release()
        await waitFor(() => controls().forEach((c) => expect(c).toBeEnabled()))
        expect(locations()).toHaveValue('Mexico')  // saved, or kept as the unsaved edit it is
        if (how === 'saved') expect(button()).toBeEnabled()
        else expect(button()).toBeDisabled()
    })

    it.each(['confirmed', 'refused', 'thrown'])('the form is read-only until the confirmation is %s', async (how) => {
        await open()
        if (how === 'refused') edit(['USA'])
        if (how === 'thrown') jest.mocked(confirmCandidateProfile).mockImplementation(async () => { throw new Error('offline') })
        const release = hold(confirmCandidateProfile)
        fireEvent.click(button())
        controls().forEach((c) => expect(c).toBeDisabled())
        expect(button()).toBeDisabled()
        await release()
        await waitFor(() => controls().forEach((c) => expect(c).toBeEnabled()))
        expect(locations()).toHaveValue(how === 'refused' ? 'USA' : 'Canada')
        expect(stored.confirmed).toBe(how === 'confirmed')
    })

    it('after a save, going back to the text from before it is an edit', async () => {
        stored.context = goal('backend')
        await open()
        const box = () => screen.getByLabelText('goal')
        fill(box(), 'sales')
        const release = hold(setCandidateProfile)
        save()
        type('Mexico')
        await release()
        await screen.findByText(/Version 2/)
        type('Canada')
        fill(box(), 'backend')
        expect(button()).toBeDisabled()
        save()
        await waitFor(() => expect(stored.context).toEqual(goal('backend')))
    })

    it('a first custom context takes no typing during its save, so none is lost after it', async () => {
        await open()
        const box = screen.getByLabelText('Profile (a JSON object, sent as written)')
        fill(box, '{"goal":"a"}')
        fill(screen.getByLabelText('Education and experience'), 'MS.')
        const release = hold(setCandidateProfile)
        save()
        fill(box, '{"goal":"ab"}')
        expect(box).toHaveValue('{"goal":"a"}')
        await release()
        expect(await screen.findByLabelText('goal')).toHaveValue('a')
        expect(button()).toBeEnabled()
    })
})

it('a refusal leaves the screen at the next save or discard', async () => {
    await open()
    for (const [next, click] of [['USA', 'Discard changes'], ['Peru', 'Save profile']]) {
        edit([next])
        await waitFor(() => expect(button()).toBeEnabled())
        fireEvent.click(button())
        expect(await screen.findByText(CHANGED)).toBeInTheDocument()
        await waitFor(() => expect(locations()).toHaveValue(next))
        type('Mexico')
        expect(screen.getByText(CHANGED)).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: click }))
        await waitFor(() => expect(button()).toBeEnabled())
        expect(screen.queryByText(CHANGED)).toBeNull()
    }
})

it('a profile another client sets behind an empty form can be shown, then confirmed', async () => {
    stored.version = 0
    await open()
    expect(screen.queryByRole('button', { name: /Confirm profile/ })).toBeNull()
    edit(['USA'])
    await act(async () => { await refresh() })
    expect(button()).toBeDisabled()
    expect(locations()).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: 'Show it' }))
    await waitFor(() => expect(locations()).toHaveValue('USA'))
    fireEvent.click(button())
    await waitFor(() => expect(stored.confirmed).toBe(true))
    expect(confirmCandidateProfile).toHaveBeenCalledWith(1)
})

it('a form that could not load says so, and loads on a retry', async () => {
    jest.mocked(getCandidateProfile).mockRejectedValueOnce(new Error('offline'))
    render(await page(true))
    expect(await screen.findByText('The candidate profile could not be loaded.')).toBeInTheDocument()
    expect(button()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Show it' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(locations()).toHaveValue('Canada'))
    expect(button()).toBeEnabled()
})

it('until the form has loaded there is nothing to confirm', async () => {
    let answer!: (v: any) => void
    jest.mocked(getCandidateProfile).mockReturnValue(new Promise((r) => { answer = r }))
    render(await page(true))
    expect(button()).toBeDisabled()
    await act(async () => answer(read()))
    expect(button()).toBeEnabled()
})

it('the second half of a double click confirms nothing', async () => {
    await open()
    edit(['USA'])
    fireEvent.click(button(), { detail: 1 })
    await waitFor(() => expect(locations()).toHaveValue('USA'))
    await waitFor(() => expect(button()).toBeEnabled())
    fireEvent.click(button(), { detail: 2 })
    await act(async () => {})
    expect(confirmCandidateProfile).toHaveBeenCalledTimes(1)
})

it('on a page without the form the button sends the version the page was rendered with', async () => {
    await open(false)
    edit(['USA'])
    fireEvent.click(button())
    expect(await screen.findByText(CHANGED)).toBeInTheDocument()
    await waitFor(() => expect(getSetupStatus).toHaveBeenCalledTimes(2))
    fireEvent.click(button())
    await waitFor(() => expect(stored.confirmed).toBe(true))
    expect(jest.mocked(confirmCandidateProfile).mock.calls).toEqual([[1], [2]])
})

it('a confirmation that throws says so and leaves the button usable', async () => {
    jest.mocked(confirmCandidateProfile).mockRejectedValueOnce(new Error('offline'))
    await open(false)
    fireEvent.click(button())
    expect(await screen.findByRole('alert')).toHaveTextContent('offline')
    expect(button()).toBeEnabled()
})

describe('a call that never answers (Next drops queued actions on a navigation)', () => {
    const never = () => new Promise<never>(() => {})
    const giveUp = () => act(async () => { await jest.advanceTimersByTimeAsync(ANSWER_MS) })
    beforeEach(() => { jest.useFakeTimers() })
    afterEach(() => { jest.useRealTimers() })

    it('a save opens the form again with the edits, says so, and confirms nothing until a re-read', async () => {
        await open()
        type('Mexico')
        // It did reach the server, and answers long after the form gave up on it.
        let late!: () => void
        jest.mocked(setCandidateProfile).mockImplementationOnce((p) => new Promise((resolve) => {
            late = () => { edit(p.locations as string[]); resolve({ success: true, data: { unchanged: false } } as any) }
        }))
        save()
        controls().forEach((c) => expect(c).toBeDisabled())
        await giveUp()
        controls().forEach((c) => expect(c).toBeEnabled())
        expect(locations()).toHaveValue('Mexico')
        expect(screen.getByText(/may not have happened/)).toBeInTheDocument()
        expect(button()).toBeDisabled()
        // Nor when the fields match the last version read: the save may have replaced it.
        type('Canada')
        expect(button()).toBeDisabled()
        expect(screen.getByRole('button', { name: 'Show it' })).toBeEnabled()
        type('Peru')
        await act(async () => late())
        expect(locations()).toHaveValue('Peru')
        expect(button()).toBeDisabled()
        expect(getCandidateProfile).toHaveBeenCalledTimes(1)

        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Discard changes' })) })
        expect(locations()).toHaveValue('Mexico')
        expect(screen.queryByText(/may not have happened/)).toBeNull()
        await act(async () => { fireEvent.click(button()) })
        expect(confirmCandidateProfile).toHaveBeenCalledWith(2)
    })

    it('after an unanswered save that did happen, going back to the old custom context is saved', async () => {
        stored.context = goal('backend')
        await open()
        fill(screen.getByLabelText('goal'), 'sales')
        jest.mocked(setCandidateProfile).mockImplementationOnce((p) => {
            edit(p.locations as string[])
            stored.context = p.custom_triage_context as Stored['context']
            return never()
        })
        save()
        await giveUp()
        fill(screen.getByLabelText('goal'), 'backend')
        await act(async () => save())
        expect(stored.context).toEqual(goal('backend'))
        expect(button()).toBeEnabled()
    })

    it('a first load reaches Try again, and its late answer changes nothing', async () => {
        let late!: (v: any) => void
        jest.mocked(getCandidateProfile).mockReturnValueOnce(new Promise((resolve) => { late = resolve }))
        render(await page(true))
        await giveUp()
        expect(screen.getByText('The candidate profile could not be loaded.')).toBeInTheDocument()
        await act(async () => late(read()))
        expect(button()).toBeDisabled()
        edit(['USA'])
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
        expect(locations()).toHaveValue('USA')
        expect(button()).toBeEnabled()
    })

    it('a confirmation opens the form and the button again; a late refusal changes nothing', async () => {
        await open()
        let late!: (v: any) => void
        jest.mocked(confirmCandidateProfile).mockReturnValueOnce(new Promise((resolve) => { late = resolve }))
        fireEvent.click(button())
        await giveUp()
        expect(screen.getByText(/Could not confirm: no answer/)).toBeInTheDocument()
        expect(button()).toBeEnabled()
        type('Mexico')
        await act(async () => late({ success: false, error: CHANGED }))
        expect(locations()).toHaveValue('Mexico')
        expect(screen.queryByText(CHANGED)).toBeNull()
    })
})
