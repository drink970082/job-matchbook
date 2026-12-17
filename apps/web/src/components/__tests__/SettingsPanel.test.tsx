import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { SettingsPanel } from '@/components/SettingsPanel'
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
    locations: ['remote', 'Boston'], work_authorization: 'citizen', security_clearance: '',
    exclude_internships: true, exclude_contract: false,
    education: [{ degree: "master's", field: 'CS' }], experience: [{ title: 'SWE', company: 'Acme', years: 2 }],
    target_roles: ['Backend'], open_to: [], not_interested: [],
    max_required_years: 2 as number | null, highest_degree: "master's", triage_configured: true,
    version: 2, actor: 'mcp', changed_at: null, confirmed_at: null,
}
const LOADED = { profile: PROFILE }
const FIELDS = {
    title_include: ['engineer'], title_exclude: [], max_age_days: 0, locations: ['remote', 'Boston'],
    work_authorization: 'citizen', security_clearance: '', exclude_internships: true, exclude_contract: false,
    education: [{ degree: "master's", field: 'CS' }], experience: [{ title: 'SWE', company: 'Acme', years: 2 }],
    max_required_years: 2, target_roles: ['Backend'], open_to: [], not_interested: [],
}
const YEARS = 'Most years of experience a posting may require'
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))

beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(getCandidateProfile).mockResolvedValue(LOADED as any)
    jest.mocked(setCandidateProfile).mockResolvedValue({ success: true, data: { unchanged: false } } as any)
})
afterEach(() => jest.restoreAllMocks())  // the window.confirm spies

describe('SettingsPanel (the one candidate profile form)', () => {
    it('loads every section and saves them in one write, without a cost prompt', async () => {
        const confirm = jest.spyOn(window, 'confirm')
        render(<SettingsPanel />, { wrapper: ShownProfileProvider })
        expect(await screen.findByLabelText('Title must contain one of (one per line)')).toHaveValue('engineer')
        expect(screen.getByLabelText('Locations (one per line)')).toHaveValue('Boston')
        expect(screen.getByLabelText('Include remote-eligible postings')).toBeChecked()
        expect(screen.getByLabelText('Degree 1')).toHaveValue("master's")
        expect(screen.getByText(/Highest degree: Master's/)).toBeInTheDocument()
        fireEvent.change(screen.getByLabelText('Locations (one per line)'), { target: { value: 'Boston\nAustin' } })
        fireEvent.change(screen.getByLabelText('Security clearance'), { target: { value: 'none' } })
        fireEvent.change(screen.getByLabelText('Drop postings older than (days)'), { target: { value: '30' } })
        fireEvent.click(screen.getByLabelText('Exclude contract / part-time / temporary'))
        save()
        await waitFor(() => expect(setCandidateProfile).toHaveBeenCalledWith({
            ...FIELDS, locations: ['Boston', 'Austin', 'remote'], security_clearance: 'none', max_age_days: 30,
            exclude_contract: true,
        }))
        expect(confirm).not.toHaveBeenCalled()
        confirm.mockRestore()
    })

    it('a no-edit save restates the stored locations as stored (order and case)', async () => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ ...LOADED, profile: { ...PROFILE, locations: ['Remote', 'USA'] } } as any)
        render(<SettingsPanel />, { wrapper: ShownProfileProvider })
        expect(await screen.findByLabelText('Locations (one per line)')).toHaveValue('USA')
        save()
        await waitFor(() => expect(setCandidateProfile).toHaveBeenCalledWith({ ...FIELDS, locations: ['Remote', 'USA'] }))
    })

    it('text typed into a list but not added is added when the box is left for Save', async () => {
        render(<SettingsPanel />, { wrapper: ShownProfileProvider })
        const box = await screen.findByLabelText('Open to')
        fireEvent.change(box, { target: { value: 'Data' } })
        fireEvent.blur(box)
        save()
        await waitFor(() => expect(setCandidateProfile).toHaveBeenCalledWith({ ...FIELDS, open_to: ['Data'] }))
    })

    it('the form says that work left out of both lists, or one main duty in Not interested, can be cut', async () => {
        render(<SettingsPanel />, { wrapper: ShownProfileProvider })
        await screen.findByLabelText('Open to')
        expect(screen.getByText(/One main duty that is in Not interested can be enough.*in neither Target roles nor Open to, so list every kind of work you would accept/)).toBeInTheDocument()
        expect(screen.getByText('Other work you would accept. Work in neither list can be cut.')).toBeInTheDocument()
        expect(screen.getByText('One main duty in this list can be enough for a cut, even if the rest matches.')).toBeInTheDocument()
    })

    it('education and experience are labelled groups', async () => {
        render(<SettingsPanel />, { wrapper: ShownProfileProvider })
        expect(await screen.findByRole('group', { name: 'Education' })).toBeInTheDocument()
        expect(screen.getByRole('group', { name: 'Experience' })).toBeInTheDocument()
    })

    it('blank locations read as open to anywhere and the remote box is off', async () => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ ...LOADED, profile: { ...PROFILE, locations: [] } } as any)
        render(<SettingsPanel />, { wrapper: ShownProfileProvider })
        expect(await screen.findByText('Open to anywhere (no location check).')).toBeInTheDocument()
        expect(screen.getByLabelText('Include remote-eligible postings')).toBeDisabled()
    })

    it('a fresh install is configured from the empty form; background is entered once', async () => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ profile: null } as any)
        render(<SettingsPanel />, { wrapper: ShownProfileProvider })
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
        await waitFor(() => expect(setCandidateProfile).toHaveBeenCalledWith({
            title_include: [], title_exclude: [], max_age_days: 0, locations: [], work_authorization: '',
            security_clearance: '', exclude_internships: false, exclude_contract: false,
            education: [{ degree: 'phd', field: '' }], experience: [{ title: '', company: '', years: 1.5 }], max_required_years: null,
            target_roles: ['Backend'], open_to: [], not_interested: [],
        }))
    })

    it.each([['', null], ['  ', null], ['0', 0], [' 3 ', 3]])('a maximum of %j years is saved as %j', async (typed, stored) => {
        render(<SettingsPanel />, { wrapper: ShownProfileProvider })
        const box = await screen.findByLabelText(YEARS)
        expect(box).toHaveValue('2')
        fireEvent.change(box, { target: { value: typed } })
        save()
        await waitFor(() => expect(setCandidateProfile).toHaveBeenCalledWith({ ...FIELDS, max_required_years: stored }))
    })

    it.each(['-1', '61', '1.5', 'two', '1e1', '0x2'])('a maximum of %j years is refused before anything is sent', async (typed) => {
        render(<SettingsPanel />, { wrapper: ShownProfileProvider })
        fireEvent.change(await screen.findByLabelText(YEARS), { target: { value: typed } })
        save()
        expect(toast.error).toHaveBeenCalledWith(`"${YEARS}" must be empty or a whole number from 0 to 60`)
        expect(setCandidateProfile).not.toHaveBeenCalled()
        expect(screen.getByLabelText(YEARS)).toHaveValue(typed)
    })

    it('a refused maximum age is named as the form labels it', async () => {
        render(<SettingsPanel />, { wrapper: ShownProfileProvider })
        fireEvent.change(await screen.findByLabelText('Drop postings older than (days)'), { target: { value: '1.5' } })
        save()
        expect(toast.error).toHaveBeenCalledWith('"Drop postings older than (days)" must be a whole number from 0 to 3650')
    })

    it.each([['Top Secret', 'top secret', 'Top Secret'], [' None ', 'none', 'I have none (skip postings that require one)'],
        ['confidential', 'confidential', 'Confidential'], ['  ', '', '(do not check)']])(
        'a stored clearance %j shows its option and is saved as %j', async (clearance, saved, label) => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ profile: { ...PROFILE, security_clearance: clearance } } as any)
        render(<SettingsPanel />, { wrapper: ShownProfileProvider })
        expect(await screen.findByLabelText('Security clearance')).toHaveDisplayValue(label)
        expect(screen.queryByText(/not accepted/)).not.toBeInTheDocument()
        save()
        await waitFor(() => expect(setCandidateProfile).toHaveBeenCalledWith({ ...FIELDS, security_clearance: saved }))
    })

    it('a stored clearance outside the list is shown, marked, and refused by name until another is chosen', async () => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ profile: { ...PROFILE, security_clearance: 'noen' } } as any)
        render(<SettingsPanel />, { wrapper: ShownProfileProvider })
        const select = await screen.findByLabelText('Security clearance')
        expect(select).toHaveDisplayValue('noen (not accepted: choose another)')
        save()
        expect(toast.error).toHaveBeenCalledWith('"Security clearance" must be blank or one of: none, confidential, secret, top secret, ts/sci')
        expect(setCandidateProfile).not.toHaveBeenCalled()
        fireEvent.change(select, { target: { value: 'none' } })
        save()
        await waitFor(() => expect(setCandidateProfile).toHaveBeenCalledWith({ ...FIELDS, security_clearance: 'none' }))
    })

    it('a stored 0 shows as 0', async () => {
        jest.mocked(getCandidateProfile).mockResolvedValue({ profile: { ...PROFILE, max_required_years: 0 } } as any)
        render(<SettingsPanel />, { wrapper: ShownProfileProvider })
        expect(await screen.findByLabelText(YEARS)).toHaveValue('0')
    })

    it('a change to what triage reads saves without a cost prompt, and the form says what a change costs', async () => {
        const confirm = jest.spyOn(window, 'confirm')
        render(<SettingsPanel />, { wrapper: ShownProfileProvider })
        fireEvent.change(await screen.findByLabelText('Open to'), { target: { value: 'Data' } })
        fireEvent.click(screen.getByRole('button', { name: 'Add to Open to' }))
        save()
        await waitFor(() => expect(setCandidateProfile).toHaveBeenCalledWith({ ...FIELDS, open_to: ['Data'] }))
        expect(confirm).not.toHaveBeenCalled()
        expect(screen.getByText(/checks each posting still waiting for triage again: up to one model call each/)).toBeInTheDocument()
    })
})
