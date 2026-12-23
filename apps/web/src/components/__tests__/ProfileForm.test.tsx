import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ShownProfileProvider, useShownProfile } from '@/components/ShownProfile'
import { ProviderSettings } from '@/components/ProviderSettings'
import { CandidateProfileForm } from '@/components/CandidateProfileForm'
import { answer, ANSWER_MS } from '@/lib/answer'
import { toast } from 'sonner'
import { getCandidateProfile, setCandidateProfile } from '@/lib/profile-actions'
import { getProviderSettings, saveProviderSettings } from '@/lib/provider-actions'

// What the profile form keeps, saves and says (#436, #469), beside another form of Settings.
const refresh = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh }), useSearchParams: () => new URLSearchParams(window.location.search) }))
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))
jest.mock('@/lib/profile-actions')
jest.mock('@/lib/provider-actions')

interface Stored { version: number; locations: string[]; openTo: string[]; years: number | null }
let stored: Stored
const edit = (locations: string[]) => { stored = { ...stored, version: stored.version + 1, locations } }
const read = () => ({ profile: stored.version === 0 ? null : {
    title_include: [], title_exclude: [], max_age_days: 0, locations: stored.locations, work_authorization: '',
    security_clearance: '', exclude_internships: false, exclude_contract: false, min_base_salary: null, education: [], experience: [],
    target_roles: ['Backend'], open_to: stored.openTo, not_interested: [], max_required_years: stored.years,
    version: stored.version, actor: 'mcp', confirmed_at: null } }) as any

// setCandidateProfile's rules, on these three fields: the given fields replace, unless one was
// changed since its `base`.
const store = (patch: Record<string, any>, base: Record<string, any> = {}) => {
    const now = read().profile ?? { locations: [], open_to: [], max_required_years: null }
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
    const changed = Object.keys(patch).filter((k) => !same(now[k], base[k]) && !same(now[k], patch[k]))
    if (changed.length) return { success: false, error: 'changed', changed, profile: read().profile } as any
    const unchanged = Object.keys(patch).every((k) => same(now[k], patch[k]))
    if (!unchanged) stored = { ...stored, version: stored.version + 1, locations: patch.locations ?? stored.locations,
        openTo: patch.open_to ?? stored.openTo, years: 'max_required_years' in patch ? patch.max_required_years : stored.years }
    return { success: true, data: { ...read().profile, unchanged } } as any
}

// On when the form holds nothing unsaved or unknown, and no load or save runs.
function Settled() {
    const { form, busy } = useShownProfile()
    return <button disabled={busy || !form || form.dirty || form.version === null}>settled</button>
}
const page = async () => <ShownProfileProvider><Settled /><ProviderSettings /><CandidateProfileForm /></ShownProfileProvider>
async function open() {
    render(await page())
    await screen.findByLabelText('Locations (one per line)')
}
// Hold an action open until release(): what a slow server looks like.
function hold(action: unknown) {
    const real = (action as jest.Mock).getMockImplementation()!
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    ;(action as jest.Mock).mockImplementationOnce(async (...args: unknown[]) => { await gate; return real(...args) })
    return () => act(async () => { release() })
}
// Every field, list, checkbox and button of the form.
const controls = () => Array.from(screen.getByRole('button', { name: 'Save profile' }).closest('fieldset')!
    .querySelectorAll('input, textarea, select, button'))
const settled = () => screen.getByRole('button', { name: 'settled' })
const locations = () => screen.getByLabelText('Locations (one per line)')
// As a browser does: a field inside a disabled fieldset takes no typing.
const fill = (field: HTMLElement, value: string) => {
    if (!field.closest('fieldset:disabled, fieldset[disabled]')) fireEvent.change(field, { target: { value } })
}
const type = (value: string) => fill(locations(), value)
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))

beforeEach(() => {
    jest.resetAllMocks()
    stored = { version: 1, locations: ['Canada'], openTo: [], years: null }
    jest.mocked(getCandidateProfile).mockImplementation(async () => read())
    jest.mocked(setCandidateProfile).mockImplementation(async (patch, _actor, base) => store(patch, base))
    jest.mocked(getProviderSettings).mockResolvedValue({ settings: null, keys: [], lastPass: null } as any)
    jest.mocked(saveProviderSettings).mockResolvedValue({ success: true, data: { unchanged: false, keyCleared: false } } as any)
})

it('unsaved edits stay unsettled until they are saved or discarded', async () => {
    await open()
    type('Mexico')
    expect(settled()).toBeDisabled()
    edit(['USA'])
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    await waitFor(() => expect(locations()).toHaveValue('USA'))  // what is stored now
    expect(settled()).toBeEnabled()
    type('Mexico')
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))
    await waitFor(() => expect(settled()).toBeEnabled())
    expect(stored).toMatchObject({ version: 3, locations: ['Mexico'] })
})

describe('while a save runs', () => {
    it.each(['saved', 'refused', 'thrown'])('the form is read-only and the button off until the save is %s', async (how) => {
        stored.openTo = ['Data']
        await open()
        await waitFor(() => expect(settled()).toBeEnabled())
        type('Mexico')
        if (how === 'refused') jest.mocked(setCandidateProfile).mockImplementation(async () => ({ success: false, error: 'no' }) as any)
        if (how === 'thrown') jest.mocked(setCandidateProfile).mockImplementation(async () => { throw new Error('offline') })
        const release = hold(setCandidateProfile)
        fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))
        expect(controls().length).toBeGreaterThan(20)
        controls().forEach((c) => expect(c).toBeDisabled())
        expect(settled()).toBeDisabled()
        await release()
        await waitFor(() => controls().forEach((c) => expect(c).toBeEnabled()))
        expect(locations()).toHaveValue('Mexico')  // saved, or kept as the unsaved edit it is
        if (how === 'saved') expect(settled()).toBeEnabled()
        else expect(settled()).toBeDisabled()
    })

    it('after a save, going back to the text from before it is an edit', async () => {
        await open()
        type('Mexico')
        const release = hold(setCandidateProfile)
        save()
        type('Peru')
        expect(locations()).toHaveValue('Mexico')
        await release()
        await screen.findByText(/Version 2/)
        type('Canada')
        expect(settled()).toBeDisabled()
        save()
        await waitFor(() => expect(stored.locations).toEqual(['Canada']))
    })

    it('the preference lists take no typing during a save, so none is lost after it', async () => {
        await open()
        const box = screen.getByLabelText('Open to')
        fill(box, 'Data')
        fireEvent.click(screen.getByRole('button', { name: 'Add to Open to' }))
        const release = hold(setCandidateProfile)
        save()
        fill(box, 'Infra')
        expect(box).toHaveValue('')
        await release()
        expect(await screen.findByRole('button', { name: 'Remove Data' })).toBeEnabled()
        expect(stored.openTo).toEqual(['Data'])
        expect(settled()).toBeEnabled()
    })
})

it('a save the server failed is known not to be stored: the edits stay, and nothing is in doubt', async () => {
    jest.mocked(setCandidateProfile).mockRejectedValueOnce(Object.assign(new Error('An error occurred'), { digest: '1' }))
    await open()
    type('Mexico')
    save()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The profile could not be saved'))
    expect(screen.queryByText(/may not have happened/)).toBeNull()
    expect(locations()).toHaveValue('Mexico')
    type('Canada')
    expect(settled()).toBeEnabled()
})

it('a form that could not load says so, and loads on a retry', async () => {
    jest.mocked(getCandidateProfile).mockRejectedValueOnce(new Error('offline'))
    render(await page())
    expect(await screen.findByText('The candidate profile could not be loaded.')).toBeInTheDocument()
    expect(settled()).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(locations()).toHaveValue('Canada'))
    expect(settled()).toBeEnabled()
})

it('the form is not settled until it has loaded', async () => {
    let answer!: (v: any) => void
    jest.mocked(getCandidateProfile).mockReturnValue(new Promise((r) => { answer = r }))
    render(await page())
    expect(settled()).toBeDisabled()
    await act(async () => answer(read()))
    expect(settled()).toBeEnabled()
})

describe('a call that never answers (Next drops queued actions on a navigation)', () => {
    const never = () => new Promise<never>(() => {})
    const giveUp = () => act(async () => { await jest.advanceTimersByTimeAsync(ANSWER_MS) })
    beforeEach(() => { jest.useFakeTimers() })
    afterEach(() => { jest.useRealTimers() })

    it('a save opens the form again with the edits, and says so, until a re-read', async () => {
        await open()
        type('Mexico')
        // It did reach the server, and answers long after the form gave up on it.
        let late!: () => void
        jest.mocked(setCandidateProfile).mockImplementationOnce((p, _actor, base) => new Promise((resolve) => {
            late = () => resolve(store(p, base))
        }))
        save()
        controls().forEach((c) => expect(c).toBeDisabled())
        await giveUp()
        controls().forEach((c) => expect(c).toBeEnabled())
        expect(locations()).toHaveValue('Mexico')
        expect(screen.getByText(/may not have happened/)).toBeInTheDocument()
        expect(settled()).toBeDisabled()
        // Nor when the fields match the last version read: the save may have replaced it.
        type('Canada')
        expect(settled()).toBeDisabled()
        type('Peru')
        await act(async () => late())
        expect(locations()).toHaveValue('Peru')
        expect(settled()).toBeDisabled()
        expect(getCandidateProfile).toHaveBeenCalledTimes(1)

        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Discard changes' })) })
        expect(locations()).toHaveValue('Mexico')
        expect(screen.queryByText(/may not have happened/)).toBeNull()
    })

    it('after an unanswered save that did happen, going back to the old list is saved', async () => {
        stored.openTo = ['Data']
        await open()
        fireEvent.click(screen.getByRole('button', { name: 'Remove Data' }))
        jest.mocked(setCandidateProfile).mockImplementationOnce((p, _actor, base) => { store(p, base); return never() })
        save()
        await giveUp()
        expect(stored.openTo).toEqual([])
        fill(screen.getByLabelText('Open to'), 'Data')
        fireEvent.click(screen.getByRole('button', { name: 'Add to Open to' }))
        await act(async () => save())
        expect(stored.openTo).toEqual(['Data'])
        expect(settled()).toBeEnabled()
    })

    it('a first load reaches Try again, and its late answer changes nothing', async () => {
        let late!: (v: any) => void
        jest.mocked(getCandidateProfile).mockReturnValueOnce(new Promise((resolve) => { late = resolve }))
        render(await page())
        await giveUp()
        expect(screen.getByText('The candidate profile could not be loaded.')).toBeInTheDocument()
        await act(async () => late(read()))
        expect(settled()).toBeDisabled()
        edit(['USA'])
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
        expect(locations()).toHaveValue('USA')
        expect(settled()).toBeEnabled()
    })

    // Lose the answer of a save that reaches the server only when the returned function runs.
    const loseSave = async () => {
        let arrive!: () => void
        jest.mocked(setCandidateProfile).mockImplementationOnce((p, _actor, base) => { arrive = () => { store(p, base) }; return never() })
        save()
        await giveUp()
        return () => arrive()
    }
    const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

    it('Discard before an unanswered save is stored says it can still arrive', async () => {
        await open()
        type('Mexico')
        const arrive = await loseSave()
        await click('Discard changes')
        expect(locations()).toHaveValue('Canada')
        expect(screen.queryByText(/may not have happened/)).toBeNull()
        expect(screen.getByText(/not stored so far. It can still arrive/)).toBeInTheDocument()
        arrive()
        expect(stored.locations).toEqual(['Mexico'])
    })

    it('a save that did arrive, and was changed again since, is not said to be still on its way', async () => {
        await open()
        type('Mexico')
        const arrive = await loseSave()
        arrive()
        edit(['Canada'])
        await click('Discard changes')
        expect(locations()).toHaveValue('Canada')
        expect(screen.queryByText(/can still arrive/)).toBeNull()
    })

    const years = () => screen.getByLabelText('Most years of experience a posting may require')
    it.each(['a Discard', 'a save of the old value'])(
        'after %s, the value a lost save sent is a change like any other: kept, and named', async (how) => {
        stored.years = 5
        await open()
        fill(years(), '3')
        const arrive = await loseSave()
        if (how === 'a Discard') await click('Discard changes')
        else { arrive(); fill(years(), '5'); await act(async () => save()) }
        expect(stored.years).toBe(5)
        stored = { ...stored, version: stored.version + 1, years: 3 }  // another client
        type('Mexico')
        await act(async () => save())
        expect(stored).toMatchObject({ years: 3, locations: ['Mexico'] })
        expect(years()).toHaveValue('3')
        expect(screen.getAllByText(/Changed since .*"Most years of experience a posting may require"/)).toHaveLength(1)
    })

    it('an unanswered save that arrives after a newer save changes nothing', async () => {
        await open()
        type('Mexico')
        const arrive = await loseSave()
        type('Peru')
        await act(async () => save())
        expect(stored.locations).toEqual(['Peru'])
        expect(screen.queryByText(/can still arrive/)).toBeNull()
        arrive()
        expect(stored.locations).toEqual(['Peru'])
    })

    it.each([[true, ['Canada'], 3], [false, ['Canada'], 1]])(
        'a field put back after an unanswered save (stored: %s) ends as the form shows it', async (arrives, want, version) => {
        await open()
        type('Mexico')
        const arrive = await loseSave()
        if (arrives) arrive()
        type('Canada')
        await act(async () => save())
        expect(stored).toMatchObject({ locations: want, version })
        expect(locations()).toHaveValue('Canada')
    })

    it('a retry keeps what another client wrote after the unanswered save', async () => {
        await open()
        type('Mexico')
        await loseSave()
        edit(['USA'])
        stored.openTo = ['Infra']
        await act(async () => save())
        expect(stored).toMatchObject({ locations: ['USA'], openTo: ['Infra'] })
        expect(screen.getByRole('alert')).toHaveTextContent('"Locations" is now: USA.')
        expect(locations()).toHaveValue('Mexico')
    })

    it('a load that fails after the user left Settings says nothing on the next page', async () => {
        jest.mocked(getCandidateProfile).mockReturnValue(never())
        const { unmount } = render(await page())
        unmount()
        await giveUp()
        expect(toast.error).not.toHaveBeenCalled()
        render(await page())
        await giveUp()
        expect(toast.error).toHaveBeenCalledWith('Could not load the profile: no answer from the server')
    })

    it('an answer, or an error, clears the time limit', async () => {
        await expect(answer(Promise.resolve(1))).resolves.toBe(1)
        await expect(answer(Promise.reject(new Error('no')))).rejects.toThrow('no')
        expect(jest.getTimerCount()).toBe(0)
    })
})

// #436: a save from a form that was opened before someone else wrote the profile.
describe('a form older than the stored profile', () => {
    it('a save keeps the fields it did not edit, shows them, and names them', async () => {
        stored.years = 6
        await open()
        stored = { ...stored, version: 2, years: 2 }
        type('Mexico')
        save()
        await waitFor(() => expect(stored).toMatchObject({ version: 3, locations: ['Mexico'], years: 2 }))
        expect(await screen.findByDisplayValue('2')).toHaveAttribute('id', 'j-max-years')
        const changed = 'Changed since the form last showed the profile: "Most years of experience a posting may require".'
        expect(screen.getAllByText((text) => text.startsWith(changed))).toHaveLength(1)
        await waitFor(() => expect(settled()).toBeEnabled())
    })

    it('a field set by someone else does not go back to blank', async () => {
        await open()
        stored = { ...stored, version: 2, years: 0 }
        type('Mexico')
        save()
        await waitFor(() => expect(stored).toMatchObject({ locations: ['Mexico'], years: 0 }))
    })

    it('a list edited in both places is not saved until the user has seen the other list', async () => {
        await open()
        stored = { ...stored, version: 2, openTo: ['Infra'], years: 4 }
        fill(screen.getByLabelText('Open to'), 'Data')
        fireEvent.click(screen.getByRole('button', { name: 'Add to Open to' }))
        type('Mexico')
        save()
        expect(await screen.findByRole('alert')).toHaveTextContent('Not saved: the stored profile changed since this form showed it. "Open to" is now: Infra.')
        expect(stored).toMatchObject({ version: 2, locations: ['Canada'], openTo: ['Infra'] })
        // The other message names only the fields that show the stored value.
        for (const news of screen.getAllByText(/Changed since/)) expect(news.textContent).toMatch(/profile: "Most years[^"]*"\./)
        expect(screen.getByRole('button', { name: 'Remove Data' })).toBeInTheDocument()
        expect(locations()).toHaveValue('Mexico')
        expect(settled()).toBeDisabled()
        save()
        await waitFor(() => expect(stored).toMatchObject({ version: 3, locations: ['Mexico'], openTo: ['Data'] }))
        await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    })

    it('after a refused save Discard shows the stored profile', async () => {
        await open()
        edit(['USA'])
        type('Mexico')
        save()
        await screen.findByText(/"Locations" is now: USA/)
        expect(screen.queryByText(/Changed since/)).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
        await waitFor(() => expect(locations()).toHaveValue('USA'))
        expect(screen.queryByRole('alert')).toBeNull()
        expect(settled()).toBeEnabled()
    })

    it('the same edit made in both places is saved without a question', async () => {
        await open()
        edit(['USA'])
        type('USA')
        save()
        expect(await screen.findByText(/Version 2/)).toBeInTheDocument()
        expect(stored.version).toBe(2)
        expect(screen.queryByRole('alert')).toBeNull()
    })
})
