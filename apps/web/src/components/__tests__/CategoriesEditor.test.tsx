import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CategoriesEditor } from '@/components/CategoriesEditor'
import { setCategories } from '@/lib/category-actions'
import { ANSWER_MS } from '@/lib/answer'
import { toast } from 'sonner'

jest.mock('@/lib/category-actions')
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const addProduct = () => {
    render(<CategoriesEditor initial={['Design']} />)
    fireEvent.change(screen.getByLabelText('New category'), { target: { value: 'Product' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add category' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save categories' }))
}

test('a save the server failed says so without its text, and keeps the list for another try', async () => {
    jest.mocked(setCategories).mockRejectedValueOnce(Object.assign(new Error('driver text'), { digest: '1' }))
        .mockResolvedValueOnce({ success: true, data: ['Design', 'Product'] })
    addProduct()
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('The change could not be saved'))
    expect(screen.getByText('Product')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save categories' }))
    await waitFor(() => expect(toast.success).toHaveBeenLastCalledWith('Categories saved'))
    expect(setCategories).toHaveBeenLastCalledWith(['Design', 'Product'])
})

test('a save that gets no answer opens the editor again with its list and says it is unsure', async () => {
    jest.useFakeTimers()
    try {
        jest.mocked(setCategories).mockReturnValueOnce(new Promise(() => {}))
        addProduct()
        expect(screen.getByLabelText('New category')).toBeDisabled()
        await act(async () => { await jest.advanceTimersByTimeAsync(ANSWER_MS) })
        expect(toast.error).toHaveBeenLastCalledWith(expect.stringContaining('may not have been saved'), { duration: Infinity, closeButton: true })
        expect(screen.getByLabelText('New category')).toBeEnabled()
        expect(screen.getByText('Product')).toBeInTheDocument()
    } finally {
        jest.useRealTimers()
    }
})
