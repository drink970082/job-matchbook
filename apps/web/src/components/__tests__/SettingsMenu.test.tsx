import { act, fireEvent, render, screen } from '@testing-library/react'
import { RememberPage, SettingsMenu } from '@/components/SettingsMenu'
import { SettingsSections } from '@/components/SettingsSections'
import { ShownProfileProvider, useShownProfile } from '@/components/ShownProfile'

// Next's own params: a switch inside Settings does not change them.
let mockParams = ''
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mockParams) }))
jest.mock('@/components/CandidateProfileForm', () => ({ CandidateProfileForm: ({ section }: { section: string }) => <p>profile {section}</p> }))
jest.mock('@/components/ProviderSettings', () => ({ ProviderSettings: () => <input aria-label="Model" /> }))
jest.mock('@/components/AiClientSettings', () => ({ AiClientSettings: () => null }))
jest.mock('@/components/SourceSettings', () => ({ SourceSettings: () => null }))
jest.mock('@/components/CategoriesEditor', () => ({ CategoriesEditor: () => null }))

function Page({ edited = '' }: { edited?: string }) {
    return <ShownProfileProvider><Form edited={edited} /><SettingsMenu /><SettingsSections templates={{} as any} url="" categories={[]} /></ShownProfileProvider>
}
function Form({ edited }: { edited: string }) {
    const { form, setForm } = useShownProfile()
    if (edited && form?.edited !== edited) setTimeout(() => act(() => setForm({ version: 1, dirty: true, edited, news: null, reload: async () => {} })))
    return null
}
const go = (name: string) => { fireEvent.click(screen.getByRole('link', { name })) }

beforeEach(() => { sessionStorage.clear(); window.history.replaceState(null, '', '/settings'); mockParams = ''; Element.prototype.scrollIntoView = jest.fn(); window.scrollTo = jest.fn() })

test('one section at a time, and what was typed in another is still there on the way back', () => {
    render(<Page />)
    expect(screen.getByText('profile requirements')).toBeVisible()
    expect(screen.getByLabelText('Model')).not.toBeVisible()
    go('AI provider')
    expect(window.location.search).toBe('?section=provider')
    expect(screen.getByRole('link', { name: 'AI provider' })).toHaveAttribute('aria-current', 'page')
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'typed' } })
    go('Background')
    expect(screen.getByText('profile background')).toBeVisible()
    go('AI provider')
    expect(screen.getByLabelText('Model')).toHaveValue('typed')
})

test('a section the address does not know is the first one', () => {
    mockParams = 'section=nope'
    render(<Page />)
    expect(screen.getByText('profile requirements')).toBeVisible()
})

test('only the sections that hold unsaved profile edits are marked', async () => {
    render(<Page edited="open_to,education" />)
    expect(await screen.findByRole('link', { name: /Work you want\s*edited/ })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Background\s*edited/ })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'What you need' })).toBeInTheDocument()
})

test('Back leads to the page before Settings, else to Jobs, and never off this site', () => {
    const back = () => screen.getByRole('link', { name: 'Back' })
    const first = render(<Page />)
    expect(back()).toHaveAttribute('href', '/jobs')
    first.unmount()
    window.history.replaceState(null, '', '/companies?x=1')
    render(<RememberPage />).unmount()
    const second = render(<Page />)
    expect(back()).toHaveAttribute('href', '/companies?x=1')
    second.unmount()
    sessionStorage.setItem('page-before-settings', '//evil.example')
    render(<Page />)
    expect(back()).toHaveAttribute('href', '/jobs')
})
