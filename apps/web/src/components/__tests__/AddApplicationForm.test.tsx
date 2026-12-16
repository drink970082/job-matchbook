import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { AddApplicationForm } from '@/components/AddApplicationForm'
import userEvent from '@testing-library/user-event'

describe('AddApplicationForm', () => {
  it('should submit valid data and reset the form afterward', async () => {
    const onSubmit = jest.fn().mockResolvedValue(true)
    render(<AddApplicationForm categories={['SWE', 'Others']} onSubmit={onSubmit} />)

    const companyInput = screen.getByPlaceholderText(/company name/i)
    const jobInput = screen.getByPlaceholderText(/job title/i)

    await act(async () => {
      fireEvent.change(companyInput, { target: { value: 'Amazon' } })
      fireEvent.change(jobInput, { target: { value: 'SDE' } })
    })

    await act(async () => {
      fireEvent.submit(screen.getByRole('button', { name: /add/i }))
    })

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          company_name: 'Amazon',
          job_title: 'SDE',
        }),
      )
    })

    // The write was made, so the text inputs return to empty.
    await waitFor(() => {
      expect(screen.getByPlaceholderText(/company name/i)).toHaveValue('')
      expect(screen.getByPlaceholderText(/job title/i)).toHaveValue('')
    })
  })

  it('should show validation error for missing fields', async () => {
    const onSubmit = jest.fn()
    render(<AddApplicationForm categories={['SWE', 'Others']} onSubmit={onSubmit} />)

    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText(/company name/i), { target: { value: '' } })
      fireEvent.change(screen.getByPlaceholderText(/job title/i), { target: { value: '' } })
    })

    await act(async () => {
      fireEvent.submit(screen.getByRole('button', { name: /add/i }))
    })

    expect(onSubmit).not.toHaveBeenCalled()

    // The zod resolver surfaces the messages through <FormMessage />.
    await waitFor(() => {
      expect(screen.getByText(/company name is required/i)).toBeInTheDocument()
    })
    expect(screen.getByText(/job title is required/i)).toBeInTheDocument()
  })

  const fill = (company: string) => act(async () => {
    fireEvent.change(screen.getByPlaceholderText(/company name/i), { target: { value: company } })
    fireEvent.change(screen.getByPlaceholderText(/job title/i), { target: { value: 'SDE' } })
    fireEvent.change(screen.getByPlaceholderText(/notes/i), { target: { value: 'typed' } })
  })
  const submit = () => act(async () => { fireEvent.submit(screen.getByRole('button', { name: /add/i })) })
  const expectKept = () => {
    expect(screen.getByPlaceholderText(/company name/i)).toHaveValue('Amazon')
    expect(screen.getByPlaceholderText(/job title/i)).toHaveValue('SDE')
    expect(screen.getByPlaceholderText(/notes/i)).toHaveValue('typed')
    expect(screen.getByRole('button', { name: /add/i })).toBeEnabled()
  }

  it('keeps what was typed when the add was refused, and submits it again', async () => {
    const onSubmit = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    render(<AddApplicationForm categories={['SWE', 'Others']} onSubmit={onSubmit} />)
    await fill('Amazon')
    await submit()
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expectKept()
    await submit()
    expect(onSubmit.mock.calls[1]).toEqual(onSubmit.mock.calls[0])
    expect(screen.getByPlaceholderText(/company name/i)).toHaveValue('')
  })

  it('is locked while the add is in flight, so one submit adds once and no typing is wiped', async () => {
    let done!: (added: boolean) => void
    const onSubmit = jest.fn(() => new Promise<boolean>((resolve) => { done = resolve }))
    render(<AddApplicationForm categories={['SWE', 'Others']} onSubmit={onSubmit} />)
    await fill('Amazon')
    await submit()
    expect(screen.getByRole('button', { name: /add/i })).toBeDisabled()
    expect(screen.getByPlaceholderText(/company name/i)).toBeDisabled()
    expect(screen.getByPlaceholderText(/company name/i)).toHaveValue('Amazon')
    await act(async () => { done(false) })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expectKept()
  })

  it('refuses a company or title of spaces before it submits', async () => {
    const onSubmit = jest.fn()
    render(<AddApplicationForm categories={['SWE', 'Others']} onSubmit={onSubmit} />)
    await fill('   ')
    await submit()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText(/company name is required/i)).toBeInTheDocument()
  })
})
