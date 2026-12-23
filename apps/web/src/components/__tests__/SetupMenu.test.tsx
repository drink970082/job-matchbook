import { render, screen, within } from '@testing-library/react'
import { SetupMenu } from '@/components/SetupMenu'

test('the setup menu links the steps up to the next one, marks the done ones, and leads back (#603)', () => {
    render(<SetupMenu shown="companies" next="provider" />)
    const menu = screen.getByRole('navigation', { name: 'Setup' })
    expect(within(menu).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(
        ['/setup?step=profile', '/setup?step=companies', '/setup?step=provider'])
    expect(within(menu).getAllByRole('img', { name: 'done' })).toHaveLength(2)
    expect(within(menu).getByRole('link', { name: /Companies/ })).toHaveAttribute('aria-current', 'step')
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/jobs')
})
