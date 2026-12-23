import { render } from '@testing-library/react'
import { Logo } from '@/components/Logo'

test('the cut rows take the color that means cut, and the mark is hidden from screen readers', () => {
    const { container } = render(<Logo className="size-5" />)
    const svg = container.querySelector('svg')!
    expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(container.querySelectorAll('.stroke-destructive')).toHaveLength(2)
})
