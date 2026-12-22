import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { CandidateProfileForm } from '@/components/CandidateProfileForm'
import { ShownProfileProvider } from '@/components/ShownProfile'
import { getCandidateProfile, setCandidateProfile } from '@/lib/profile-actions'
import { toast } from 'sonner'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))
jest.mock('@/lib/profile-actions', () => ({
    getCandidateProfile: jest.fn(),
    setCandidateProfile: jest.fn(),
}))

const PROFILE = {
    title_include: ['engineer'], title_exclude: [], max_age_days: 0,
    locations: ['remote', 'Massachusetts'], work_authorization: 'citizen', security_clearance: '',
    exclude_internships: true, exclude_contract: false, min_base_salary: null as number | null,
    education: [{ degree: "master's", field: 'CS' }], experience: [{ title: 'SWE', company: 'Acme', years: 2 }],
    target_roles: ['Backend'], open_to: [], not_interested: [],
    max_required_years: 2 as number | null, highest_degree: "master's", triage_configured: true,
    version: 2, actor: 'mcp', changed_at: null, confirmed_at: null,
}
const LOADED = { profile: PROFILE }
// One save sent these fields, each with the stored value it was edited from, and nothing else.
const sent = (patch: Record<string, unknown>, stored: Record<string, unknown> = PROFILE) =>
    waitFor(() => expect(jest.mocked(setCandidateProfile).mock.calls).toEqual([
        [patch, 'web', Object.fromEntries(Object.keys(patch).map((k) => [k, stored[k]]))]]))
const YEARS = 'Most years of experience a posting may require'
const SALARY = 'Minimum annual base salary (USD)'
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))

beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(getCandidateProfile).mockResolvedValue(LOADED as any)
    jest.mocked(setCandidateProfile).mockImplementation(async (patch) =>
        ({ success: true, data: { ...PROFILE, ...patch, version: 3, unchanged: false } }) as any)
})
afterEach(() => jest.restoreAllMocks())  // the window.confirm spies

describe('CandidateProfileForm', () => {
    it('loads every section and saves the edited fields in one write, without a cost prompt', async () => {
        const confirm = jest.spyOn(window, 'confirm')
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        expect(await screen.findByLabelText('Title must contain one of (one per line)')).toHaveValue('engineer')
        expect(screen.getByLabelText('Locations (one per line)')).toHaveValue('Massachusetts')
        expect(screen.getByLabelText('Include remote-eligible postings')).toBeChecked()
        expect(screen.getByLabelText('Degree 1')).toHaveValue("master's")
        expect(screen.getByText(/Highest degree: Master's/)).toBeInTheDocument()
        fireEvent.change(screen.getByLabelText('Locations (one per line)'), { target: { value: 'Massachusetts\nTX' } })
        fireEvent.change(screen.getByLabelText('Security clearance'), { target: { value: 'none' } })
        fireEvent.change(screen.getByLabelText('Drop postings older than (days)'), { target: { value: '30' } })
        fireEvent.click(screen.getByLabelText('Exclude contract / part-time / temporary'))
        save()
        await sent({ max_age_days: 30, locations: ['Massachusetts', 'TX', 'remote'], security_clearance: 'none',
            exclude_contract: true })
        expect(confirm).not.toHaveBeenCalled()
        confirm.mockRestore()
    })

    it.each([
        ['no edit', () => {}],
        ['an edit put back', () => {
            for (const value of ['USA\nPeru', 'USA']) fireEvent.change(screen.getByLabelText('Locations (one per line)'), { target: { value } })
            for (const value of ['5', '2']) fireEvent.change(screen.getByLabelText(YEARS), { target: { value } })
            fireEvent.click(screen.getByLabelText('Include remote-eligible postings'))
            fireEvent.click(screen.getByLabelText('Include remote-eligible postings'))
        }],
        ['only a blank line and an empty experience row', () => {
            fireEvent.change(screen.getByLabelText('Locations (one per line)'), { target: { value: 'USA\n' } })
            fireEvent.click(screen.getByRole('button', { name: 'Add experience' }))
        }],
    ])('a save with %s writes nothing and shows what is stored now', async (_name, edit) => {
        const stored = { ...PROFILE, locations: ['Remote', 'USA'] }
        jest.mocked(getCandidateProfile).mockResolvedValue({ profile: stored } as any)
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        expect(await screen.findByLabelText('Locations (one per line)')).toHaveValue('USA')
        edit()
        jest.mocked(getCandidateProfile).mockResolvedValue({ profile: { ...stored, version: 3, open_to: ['Infra'] } } as any)
        save()
        expect(await screen.findByText(/Version 3/)).toBeInTheDocument()
        expect(screen.getByText(/Changed since the form last showed the profile: "Open to"\./)).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Remove Infra' })).toBeInTheDocument()
        expect(screen.queryByLabelText('Title 2')).toBeNull()
        expect(toast.success).toHaveBeenCalledWith('Candidate profile: nothing changed')
        expect(setCandidateProfile).not.toHaveBeenCalled()
    })

    it('a stored entry the form cannot show as typed is not an edit', async () => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ profile: { ...PROFILE, title_exclude: ['a\nb'] } } as any)
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        await screen.findByLabelText(YEARS)
        expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull()
    })

    it('text typed into a list but not added is added when the box is left for Save', async () => {
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        const box = await screen.findByLabelText('Open to')
        fireEvent.change(box, { target: { value: 'Data' } })
        fireEvent.blur(box)
        save()
        await sent({ open_to: ['Data'] })
    })

    it('a pasted block adds one entry per line to each preference list, commas and all (#555)', async () => {
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        for (const name of ['Target roles', 'Open to', 'Not interested']) {
            const box = await screen.findByLabelText(name)
            fireEvent.paste(box, { clipboardData: { getData: () => 'Data, analytics and BI\r\n\r\n  Platform \nPlatform\nBackend\n' } })
            expect(box).toHaveValue('')
        }
        save()
        await sent({ target_roles: ['Backend', 'Data, analytics and BI', 'Platform'],
            open_to: ['Data, analytics and BI', 'Platform', 'Backend'], not_interested: ['Data, analytics and BI', 'Platform', 'Backend'] })
    })

    it('a pasted line loses a leading bullet or number; a paste fills a list to 30 and says how many were left out (#555)', async () => {
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        const box = await screen.findByLabelText('Open to')
        fireEvent.paste(box, { clipboardData: { getData: () => '- Data, BI\n* Search\n\u2022 Infra\n12. Ads\n3D graphics\n-Tools' } })
        const many = Array.from({ length: 32 }, (_, i) => `Kind ${i + 1}`).join('\n')
        const roles = screen.getByLabelText('Not interested')
        fireEvent.paste(roles, { clipboardData: { getData: () => many } })
        expect(screen.getByText('2 pasted entries were left out: this list takes at most 30.')).toBeInTheDocument()
        save()
        await sent({ open_to: ['Data, BI', 'Search', 'Infra', 'Ads', '3D graphics', '-Tools'],
            not_interested: Array.from({ length: 30 }, (_, i) => `Kind ${i + 1}`) })
    })

    it('a pasted block keeps the text typed before it, and one pasted line stays in the box to edit (#555)', async () => {
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        const box = await screen.findByLabelText('Open to') as HTMLInputElement
        expect(fireEvent.paste(box, { clipboardData: { getData: () => 'Data, analytics\n' } })).toBe(true)
        expect(screen.queryByRole('button', { name: /^Remove Data/ })).toBeNull()
        fireEvent.change(box, { target: { value: 'Data ' } })
        box.setSelectionRange(5, 5)
        fireEvent.paste(box, { clipboardData: { getData: () => 'platform\nSearch' } })
        save()
        await sent({ open_to: ['Data platform', 'Search'] })
    })

    it('the form says that work left out of both lists, or one main duty in Not interested, can be cut', async () => {
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        await screen.findByLabelText('Open to')
        expect(screen.getByText(/One main duty that is in Not interested can be enough.*in neither Target roles nor Open to, so list every kind of work you would accept/)).toBeInTheDocument()
        expect(screen.getByText('Other work you would accept. Work in neither list can be cut.')).toBeInTheDocument()
        expect(screen.getByText('One main duty in this list can be enough for a cut, even if the rest matches.')).toBeInTheDocument()
    })

    it('education and experience are labelled groups', async () => {
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        expect(await screen.findByRole('group', { name: 'Education' })).toBeInTheDocument()
        expect(screen.getByRole('group', { name: 'Experience' })).toBeInTheDocument()
    })

    it('blank locations read as open to anywhere and the remote box is off', async () => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ ...LOADED, profile: { ...PROFILE, locations: [] } } as any)
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        expect(await screen.findByText('Open to anywhere (no location check).')).toBeInTheDocument()
        expect(screen.getByLabelText('Include remote-eligible postings')).toBeDisabled()
    })

    it('a fresh install is configured from the empty form; background is entered once', async () => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ profile: null } as any)
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        expect(await screen.findByText(/Nothing is set yet/)).toBeInTheDocument()
        expect(screen.getByText(/degree is not checked/)).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Add education' }))
        fireEvent.change(screen.getByLabelText('Degree 1'), { target: { value: 'phd' } })
        fireEvent.click(screen.getByRole('button', { name: 'Add experience' }))
        fireEvent.change(screen.getByLabelText('Years 1'), { target: { value: '1.5' } })
        fireEvent.change(screen.getByLabelText('Target roles'), { target: { value: 'Backend' } })
        fireEvent.click(screen.getByRole('button', { name: 'Add to Target roles' }))
        expect(screen.getByLabelText(YEARS)).toHaveValue('')   // never derived from the experience rows
        save()
        // The fields nobody filled in are not written: the row's defaults are the blanks.
        await sent({ education: [{ degree: 'phd', field: '' }], experience: [{ title: '', company: '', years: 1.5 }],
            target_roles: ['Backend'] }, { education: [], experience: [], target_roles: [] })
    })

    it.each([['', null], ['  ', null], ['0', 0], [' 3 ', 3]])('a maximum of %j years is saved as %j', async (typed, stored) => {
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        const box = await screen.findByLabelText(YEARS)
        expect(box).toHaveValue('2')
        fireEvent.change(box, { target: { value: typed } })
        save()
        await sent({ max_required_years: stored })
    })

    it.each(['-1', '61', '1.5', 'two', '1e1', '0x2'])('a maximum of %j years is refused before anything is sent', async (typed) => {
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        fireEvent.change(await screen.findByLabelText(YEARS), { target: { value: typed } })
        save()
        expect(toast.error).toHaveBeenCalledWith(`"${YEARS}" must be empty or a whole number from 0 to 60`)
        expect(setCandidateProfile).not.toHaveBeenCalled()
        expect(screen.getByLabelText(YEARS)).toHaveValue(typed)
    })

    it.each([['100000', 100000], [' 100,000 ', 100000], ['1,250,000', 1250000]])('a minimum salary of %j is saved as %j', async (typed, stored) => {
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        const box = await screen.findByLabelText(SALARY)
        expect(box).toHaveValue('')
        fireEvent.change(box, { target: { value: typed } })
        save()
        await sent({ min_base_salary: stored })
    })

    it('a blank minimum salary clears the stored one', async () => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ profile: { ...PROFILE, min_base_salary: 100000 } } as any)
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        const box = await screen.findByLabelText(SALARY)
        expect(box).toHaveValue('100000')
        fireEvent.change(box, { target: { value: '' } })
        save()
        await sent({ min_base_salary: null }, { ...PROFILE, min_base_salary: 100000 })
    })

    it.each(['100', '100k', '100,00', '99999.5', '-100000'])('a minimum salary of %j is refused before anything is sent', async (typed) => {
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        fireEvent.change(await screen.findByLabelText(SALARY), { target: { value: typed } })
        save()
        expect(toast.error).toHaveBeenCalledWith(`"${SALARY}" must be empty or a whole number from 15000 to 10000000`)
        expect(setCandidateProfile).not.toHaveBeenCalled()
    })

    it('text that is no number is refused also where no maximum is stored', async () => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ profile: { ...PROFILE, max_required_years: null } } as any)
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        fireEvent.change(await screen.findByLabelText(YEARS), { target: { value: 'two' } })
        expect(screen.getByRole('button', { name: 'Discard changes' })).toBeInTheDocument()
        save()
        expect(toast.error).toHaveBeenCalledWith(`"${YEARS}" must be empty or a whole number from 0 to 60`)
    })

    it('a refused maximum age is named as the form labels it', async () => {
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        fireEvent.change(await screen.findByLabelText('Drop postings older than (days)'), { target: { value: '1.5' } })
        save()
        expect(toast.error).toHaveBeenCalledWith('"Drop postings older than (days)" must be a whole number from 0 to 3650')
    })

    it.each([['Top Secret', 'Top Secret'], [' None ', 'I have none (skip postings that require one)'],
        ['confidential', 'Confidential'], ['  ', '(do not check)']])(
        'a stored clearance %j shows its option and is no edit', async (clearance, label) => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ profile: { ...PROFILE, security_clearance: clearance } } as any)
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        expect(await screen.findByLabelText('Security clearance')).toHaveDisplayValue(label)
        expect(screen.queryByText(/not accepted/)).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull()
    })

    it('a stored clearance outside the list is shown, marked, and refused by name until another is chosen', async () => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ profile: { ...PROFILE, security_clearance: 'noen' } } as any)
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        const select = await screen.findByLabelText('Security clearance')
        expect(select).toHaveDisplayValue('noen (not accepted: choose another)')
        fireEvent.change(screen.getByLabelText(YEARS), { target: { value: '4' } })
        save()
        expect(toast.error).toHaveBeenCalledWith('"Security clearance" must be blank or one of: none, confidential, secret, top secret, ts/sci')
        expect(setCandidateProfile).not.toHaveBeenCalled()
        fireEvent.change(select, { target: { value: 'none' } })
        save()
        await sent({ security_clearance: 'none', max_required_years: 4 }, { ...PROFILE, security_clearance: 'noen' })
    })

    it('a stored city is flagged on load and stays while other fields are saved (#569)', async () => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ profile: { ...PROFILE, locations: ['Boston', 'USA'] } } as any)
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        expect(await screen.findByRole('alert')).toHaveTextContent('"Boston" is neither a country nor a US state. Passes read it '
            + 'as before: as the country it names, or as only the postings that name it. Replace it with a country or a US state.')
        fireEvent.change(screen.getByLabelText(YEARS), { target: { value: '4' } })
        save()
        await sent({ max_required_years: 4 }, { ...PROFILE, locations: ['Boston', 'USA'] })
    })

    it('a new city is refused by name; a stored one beside it is not (#569)', async () => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ profile: { ...PROFILE, locations: ['Boston', 'USA'] } } as any)
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        const locations = await screen.findByLabelText('Locations (one per line)')
        fireEvent.change(locations, { target: { value: 'Boston\nUSA\nBay Area' } })
        expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain(
            '"Bay Area" is neither a country nor a US state: enter a country or a US state to save.')
        save()
        expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^"Locations": "Bay Area" is neither a country nor a US state\. /))
        expect(setCandidateProfile).not.toHaveBeenCalled()
        fireEvent.change(locations, { target: { value: 'USA\nMA' } })
        expect(screen.queryByRole('alert')).toBeNull()
        save()
        await sent({ locations: ['USA', 'MA'] }, { ...PROFILE, locations: ['Boston', 'USA'] })
    })

    it('a stored 0 shows as 0', async () => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ profile: { ...PROFILE, max_required_years: 0 } } as any)
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        expect(await screen.findByLabelText(YEARS)).toHaveValue('0')
    })

    it('a change to what triage reads saves without a cost prompt, and the form says what a change costs', async () => {
        const confirm = jest.spyOn(window, 'confirm')
        render(<CandidateProfileForm />, { wrapper: ShownProfileProvider })
        fireEvent.change(await screen.findByLabelText('Open to'), { target: { value: 'Data' } })
        fireEvent.click(screen.getByRole('button', { name: 'Add to Open to' }))
        save()
        await sent({ open_to: ['Data'] })
        expect(confirm).not.toHaveBeenCalled()
        expect(screen.getByText(/other than the maximum required years, the worker checks each posting still waiting for triage again: up to one model call each/)).toBeInTheDocument()
    })
})
