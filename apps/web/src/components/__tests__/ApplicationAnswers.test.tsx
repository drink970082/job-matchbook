import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ApplicationAnswers } from '@/components/ApplicationAnswers'
import { getApplicationAnswers, saveApplicationAnswers } from '@/lib/answer-actions'
import type { StoredAnswer } from '@/lib/application-answers'
import { toast } from 'sonner'

jest.mock('@/lib/answer-actions')
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const row = (over: Partial<StoredAnswer>): StoredAnswer => ({ id: 1, topic: 'pay', name: '', answer: '100k', valid_until: null, actor: 'web', updated_at: '', ...over })
const load = (...rows: StoredAnswer[]) => jest.mocked(getApplicationAnswers).mockResolvedValue(rows)
const saved = () => jest.mocked(saveApplicationAnswers).mockResolvedValue({ success: true, data: { saved: [], removed: [], previous: [] } })
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

beforeEach(() => { jest.clearAllMocks(); saved() })

test('an edited answer is saved with the one it was edited from', async () => {
    load(row({}))
    render(<ApplicationAnswers />)
    expect(await screen.findByLabelText('Expected pay')).toHaveValue('100k')
    expect(screen.queryByRole('button', { name: 'Save Expected pay' })).toBeNull()
    type('Expected pay', '120k')
    load(row({ answer: '120k' }))
    press('Save Expected pay')
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Answer saved'))
    expect(saveApplicationAnswers).toHaveBeenCalledWith([{ topic: 'pay', name: '', answer: '120k', valid_until: null }], 'web', [{ answer: '100k', valid_until: null }])
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save Expected pay' })).toBeNull())
    expect(screen.getByLabelText('Expected pay')).toHaveValue('120k')
})

test('an answer an AI client changed meanwhile is shown, and replaced only on purpose', async () => {
    load(row({}))
    render(<ApplicationAnswers />)
    await screen.findByLabelText('Expected pay')
    type('Expected pay', '120k')
    load(row({ answer: '90k' }))
    fireEvent(document, new Event('visibilitychange'))
    expect(await screen.findByText(/Changed since you began/)).toHaveTextContent('it is now "90k"')
    expect(screen.getByLabelText('Expected pay')).toHaveValue('120k')
    expect(screen.getByRole('button', { name: 'Save Expected pay' })).toBeDisabled()
    press('Save mine over it')
    press('Save Expected pay')
    await waitFor(() => expect(saveApplicationAnswers).toHaveBeenCalledWith([expect.objectContaining({ answer: '120k' })], 'web', [{ answer: '90k', valid_until: null }]))
})

test('a company gets its own answer, once; it can be removed', async () => {
    load(row({ topic: 'worked_at', name: 'Acme', answer: 'Intern' }))
    render(<ApplicationAnswers />)
    const group = within(await screen.findByRole('group', { name: 'Worked there before' }))
    expect(group.getByLabelText('Acme')).toHaveValue('Intern')
    press('Add to Worked there before')
    type('Worked there before: company', 'acme')
    type('Worked there before: answer', 'No')
    expect(group.getByText(/is already above/)).toBeInTheDocument()
    expect(group.getByRole('button', { name: 'Save to Worked there before' })).toBeDisabled()
    type('Worked there before: company', '')
    fireEvent.click(group.getByRole('button', { name: 'Save to Worked there before' }))
    await waitFor(() => expect(saveApplicationAnswers).toHaveBeenCalledWith([{ topic: 'worked_at', name: '', answer: 'No', valid_until: null }], 'web', [null]))
    await waitFor(() => expect(screen.queryByLabelText('Worked there before: answer')).toBeNull())
    press('Remove Acme')
    await waitFor(() => expect(saveApplicationAnswers).toHaveBeenLastCalledWith([{ topic: 'worked_at', name: 'Acme', answer: '', valid_until: null }], 'web', [{ answer: 'Intern', valid_until: null }]))
})

test('an answer past its last day says so; a refused save keeps the text', async () => {
    load(row({ topic: 'work_status', answer: 'F-1 OPT', valid_until: '2020-06-30' }))
    render(<ApplicationAnswers />)
    expect(await screen.findByText(/This day has passed/)).toBeInTheDocument()
    jest.mocked(saveApplicationAnswers).mockResolvedValue({ success: false, error: 'No.' })
    type('Visa and work authorization', 'H-1B')
    press('Save Visa and work authorization')
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('No.'))
    await waitFor(() => expect(screen.getByLabelText('Visa and work authorization')).toBeEnabled())
    expect(screen.getByLabelText('Visa and work authorization')).toHaveValue('H-1B')
})

test('answers that cannot be loaded are said to be so, not shown as empty', async () => {
    jest.mocked(getApplicationAnswers).mockRejectedValueOnce(new Error('x'))
    render(<ApplicationAnswers />)
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded')
    expect(screen.queryByLabelText('Expected pay')).toBeNull()
    load(row({}))
    press('Try again')
    expect(await screen.findByLabelText('Expected pay')).toHaveValue('100k')
})

test('text being edited stays when its answer is removed elsewhere, and can be saved again', async () => {
    load(row({ topic: 'worked_at', name: 'Acme', answer: 'Intern' }))
    render(<ApplicationAnswers />)
    await screen.findByLabelText('Acme')
    type('Acme', 'Intern, 2024')
    load()
    fireEvent(document, new Event('visibilitychange'))
    expect(await screen.findByText(/Changed since you began/)).toHaveTextContent('it was removed')
    expect(screen.getByLabelText('Acme')).toHaveValue('Intern, 2024')
    press('Save mine over it')
    press('Save Acme')
    await waitFor(() => expect(saveApplicationAnswers).toHaveBeenCalledWith([expect.objectContaining({ name: 'Acme', answer: 'Intern, 2024' })], 'web', [null]))
})

test('a last day changed elsewhere is a change too', async () => {
    load(row({ topic: 'work_status', answer: 'F-1 OPT', valid_until: '2099-06-30' }))
    render(<ApplicationAnswers />)
    await screen.findByLabelText('Visa and work authorization')
    type('Visa and work authorization', 'F-1 STEM OPT')
    load(row({ topic: 'work_status', answer: 'F-1 OPT', valid_until: '2099-12-31' }))
    fireEvent(document, new Event('visibilitychange'))
    expect(await screen.findByText(/Changed since you began/)).toHaveTextContent('valid until 2099-12-31')
})
