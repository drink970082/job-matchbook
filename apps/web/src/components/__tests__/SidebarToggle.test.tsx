import { fireEvent, render, screen } from '@testing-library/react'
import { SidebarToggle } from '@/components/SidebarToggle'

afterEach(() => {
    delete document.documentElement.dataset.sidebar
    localStorage.clear()
    jest.restoreAllMocks()
})

test('the button flips the width shown now and stores the choice', () => {
    render(<SidebarToggle />)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    expect(document.documentElement.dataset.sidebar).toBe('collapsed')
    expect(localStorage.getItem('sidebar')).toBe('collapsed')
    fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }))
    expect(document.documentElement.dataset.sidebar).toBe('expanded')
    expect(localStorage.getItem('sidebar')).toBe('expanded')
})

test('a sidebar shown as a rail offers to expand it', () => {
    // jsdom lays nothing out: the sidebar is 0 px wide, so it reads as the rail.
    render(<aside data-shell-side><SidebarToggle /></aside>)
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument()
})

test('with storage refused the choice still applies to the page', () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    render(<SidebarToggle />)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    expect(document.documentElement.dataset.sidebar).toBe('collapsed')
})

test('the label follows the width once the sidebar stops animating', () => {
    const { container } = render(<div><aside data-shell-side><SidebarToggle /></aside></div>)
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument()
    const aside = container.querySelector('aside') as HTMLElement
    Object.defineProperty(aside, 'offsetWidth', { configurable: true, value: 216 })
    fireEvent.transitionEnd(aside.parentElement as HTMLElement)
    expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeInTheDocument()
})
