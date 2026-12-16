import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { ImportCSVDialog } from '@/components/ImportCSVDialog'
import { toast } from 'sonner'

jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))

// jsdom ships Blob without .text() (every target browser has it) — back it with the
// FileReader jsdom does implement, so the test asserts on real file content.
if (!Blob.prototype.text) {
    Blob.prototype.text = function () {
        return new Promise((resolve) => {
            const r = new FileReader()
            r.onload = () => resolve(String(r.result))
            r.readAsText(this)
        })
    }
}

const drop = (file: File) => {
    const zone = screen.getByText(/Drop a CSV here/i).parentElement as HTMLElement
    fireEvent.drop(zone, { dataTransfer: { files: [file] } })
}

describe('ImportCSVDialog', () => {
    it('hands the dropped CSV text to onImport and closes on success', async () => {
        const onImport = jest.fn().mockResolvedValue({ errors: [], warnings: [] })
        const onOpenChange = jest.fn()
        render(<ImportCSVDialog open onOpenChange={onOpenChange} onImport={onImport} />)

        drop(new File(['company_name,job_title\n'], 'apps.csv', { type: 'text/csv' }))
        await screen.findByText('apps.csv')

        fireEvent.click(screen.getByRole('button', { name: 'Import' }))
        await waitFor(() => expect(onImport).toHaveBeenCalledWith('company_name,job_title\n'))
        expect(onOpenChange).toHaveBeenCalledWith(false)
    })

    // The guard is on the extension, not the MIME type — Excel on Windows reports a
    // .csv as application/vnd.ms-excel, so a type check would reject real CSVs.
    it('rejects a non-CSV file', () => {
        const onImport = jest.fn()
        render(<ImportCSVDialog open onOpenChange={jest.fn()} onImport={onImport} />)

        drop(new File(['x'], 'apps.xlsx', { type: 'text/csv' }))

        expect(screen.queryByText('apps.xlsx')).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled()
        expect(onImport).not.toHaveBeenCalled()
    })

    const pick = async () => {
        drop(new File(['x'], 'apps.csv'))
        await screen.findByText('apps.csv')
        fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    }

    it('stays open and lists every error and warning; the next file clears the list', async () => {
        const onImport = jest.fn().mockResolvedValue({ errors: ['Row 2: bad date', 'Row 3: no title'], warnings: ['Row 4: odd status'] })
        const onOpenChange = jest.fn()
        render(<ImportCSVDialog open onOpenChange={onOpenChange} onImport={onImport} />)
        await pick()

        expect(await screen.findByText('Row 2: bad date')).toBeInTheDocument()
        expect(screen.getByRole('status')).toHaveTextContent('Not imported (2)')
        expect(screen.getByText('Row 3: no title')).toBeInTheDocument()
        expect(screen.getByRole('status')).toHaveTextContent('Imported with a change (1)')
        expect(screen.getByText('Row 4: odd status')).toBeInTheDocument()
        expect(onOpenChange).not.toHaveBeenCalled()

        drop(new File(['y'], 'fixed.csv'))
        await screen.findByText('fixed.csv')
        expect(screen.queryByText('Row 2: bad date')).not.toBeInTheDocument()
    })

    it('a warning alone keeps it open; Close forgets the list', async () => {
        const onOpenChange = jest.fn()
        const onImport = jest.fn().mockResolvedValue({ errors: [], warnings: ['Row 4: odd status'] })
        render(<ImportCSVDialog open onOpenChange={onOpenChange} onImport={onImport} />)
        await pick()
        expect(await screen.findByText('Row 4: odd status')).toBeInTheDocument()
        expect(screen.queryByText(/Not imported/)).not.toBeInTheDocument()
        expect(onOpenChange).not.toHaveBeenCalled()

        fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0])
        expect(onOpenChange).toHaveBeenCalledWith(false)
        expect(screen.queryByText('Row 4: odd status')).not.toBeInTheDocument()
    })

    it('a refused import keeps the dialog open with the file loaded', async () => {
        const onOpenChange = jest.fn()
        render(<ImportCSVDialog open onOpenChange={onOpenChange} onImport={jest.fn().mockResolvedValue(null)} />)
        await pick()
        await waitFor(() => expect(screen.getByRole('button', { name: 'Import' })).toBeEnabled())
        expect(screen.getByText('apps.csv')).toBeInTheDocument()
        expect(onOpenChange).not.toHaveBeenCalled()
    })

    it('keeps the warnings of an import that stopped through the next try, and until it is closed', async () => {
        const onImport = jest.fn()
            .mockResolvedValueOnce({ stopped: 'Stopped. Added: 100.', errors: ['Row 9: bad date'], warnings: ['Row 7: odd status'] })
            .mockResolvedValueOnce({ stopped: 'Stopped. Added: 5.', errors: ['Row 9: bad date'], warnings: ['Row 103: odd status'] })
            .mockResolvedValue({ errors: ['Row 9: bad date'], warnings: [] })
        const onOpenChange = jest.fn()
        render(<ImportCSVDialog open onOpenChange={onOpenChange} onImport={onImport} />)
        await pick()
        expect(await screen.findByText('Stopped. Added: 100.')).toBeInTheDocument()
        expect(screen.getByText('apps.csv')).toBeInTheDocument()
        for (const line of ['Stopped. Added: 5.', null]) {
            fireEvent.click(screen.getByRole('button', { name: 'Import' }))
            if (line) expect(await screen.findByText(line)).toBeInTheDocument()
            else await waitFor(() => expect(screen.queryByText(/Stopped/)).toBeNull())
            expect(screen.getByText('Row 7: odd status')).toBeInTheDocument()
            expect(screen.getByText('Row 103: odd status')).toBeInTheDocument()
            expect(screen.getAllByText('Row 9: bad date')).toHaveLength(1)
        }
        expect(onOpenChange).not.toHaveBeenCalled()
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0])
        expect(screen.queryByText('Row 7: odd status')).toBeNull()
    })

    it("keeps an earlier file's warnings under its name, and drops its errors", async () => {
        const onImport = jest.fn().mockResolvedValueOnce({ stopped: 'Stopped.', errors: ['Row 2: bad date'], warnings: ['Row 4: odd status'] })
            .mockResolvedValueOnce({ errors: [], warnings: [] })
        const onOpenChange = jest.fn()
        render(<ImportCSVDialog open onOpenChange={onOpenChange} onImport={onImport} />)
        await pick()
        await screen.findByText('Stopped.')
        fireEvent.drop(screen.getByText('apps.csv').parentElement!, { dataTransfer: { files: [new File(['y'], 'fixed.csv')] } })
        expect(await screen.findByText('fixed.csv')).toBeInTheDocument()
        expect(screen.getByText('apps.csv, Row 4: odd status')).toBeInTheDocument()
        expect(screen.queryByText(/Row 2: bad date|Stopped/)).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Import' }))
        await waitFor(() => expect(screen.queryByText('fixed.csv')).toBeNull())
        expect(screen.getByText('apps.csv, Row 4: odd status')).toBeInTheDocument()
        expect(onOpenChange).not.toHaveBeenCalled()
    })

    it('a clean second try after a stop with nothing to list closes it', async () => {
        const onImport = jest.fn().mockResolvedValueOnce({ stopped: 'Stopped.', errors: [], warnings: [] })
            .mockResolvedValueOnce({ errors: [], warnings: [] })
        const onOpenChange = jest.fn()
        render(<ImportCSVDialog open onOpenChange={onOpenChange} onImport={onImport} />)
        await pick()
        await screen.findByText('Stopped.')
        fireEvent.click(screen.getByRole('button', { name: 'Import' }))
        await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    })

    it('a file over the 1 MB an action takes is refused by its size, and is not sent', async () => {
        const onImport = jest.fn().mockResolvedValue({ errors: [], warnings: [] })
        const run = async (text: string) => {
            const { unmount } = render(<ImportCSVDialog open onOpenChange={jest.fn()} onImport={onImport} />)
            drop(new File([text], 'apps.csv'))
            fireEvent.click(await screen.findByRole('button', { name: 'Import' }))
            await waitFor(() => expect(screen.getByRole('button', { name: 'Import' })).toBeInTheDocument())
            return unmount
        }
        const most = 1024 * 1024 - 4    // the JSON around one string argument is 4 characters
        for (const text of ['x'.repeat(most + 1), '"'.repeat(most / 2 + 1), 'x'.repeat(3 * 1024 * 1024 + 1)]) {
            const unmount = await run(text)
            expect(await screen.findByText(/The file is too large: one import takes up to 1 MB\. Nothing of it was imported\./)).toBeInTheDocument()
            expect(screen.getByText('apps.csv')).toBeInTheDocument()
            unmount()
        }
        expect(onImport).not.toHaveBeenCalled()
        await run('x'.repeat(most))
        await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1))
    })

    it('a file that cannot be read any more says so and sends nothing', async () => {
        const onImport = jest.fn()
        render(<ImportCSVDialog open onOpenChange={jest.fn()} onImport={onImport} />)
        const file = new File(['x'], 'apps.csv')
        file.text = () => Promise.reject(new DOMException('changed', 'NotReadableError'))
        drop(file)
        fireEvent.click(await screen.findByRole('button', { name: 'Import' }))
        await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('The file could not be read. Pick it again.'))
        expect(onImport).not.toHaveBeenCalled()
    })

    it('no file is taken or cleared while an import runs', async () => {
        let finish!: (r: { stopped: string; errors: string[]; warnings: string[] }) => void
        const onImport = jest.fn().mockReturnValue(new Promise((resolve) => { finish = resolve }))
        render(<ImportCSVDialog open onOpenChange={jest.fn()} onImport={onImport} />)
        await pick()
        await waitFor(() => expect(onImport).toHaveBeenCalled())
        const zone = screen.getByText('apps.csv').parentElement!
        fireEvent.drop(zone, { dataTransfer: { files: [new File(['y'], 'other.csv')] } })
        fireEvent.click(screen.getByRole('button', { name: 'Clear file' }))
        await act(async () => { finish({ stopped: 'Stopped.', errors: [], warnings: [] }) })
        expect(screen.getByText('apps.csv')).toBeInTheDocument()
        expect(screen.queryByText('other.csv')).toBeNull()
    })

    it('an import that stopped with nothing to list still stays open', async () => {
        const onOpenChange = jest.fn()
        render(<ImportCSVDialog open onOpenChange={onOpenChange}
            onImport={jest.fn().mockResolvedValue({ stopped: 'Stopped. Added: 0.', errors: [], warnings: [] })} />)
        await pick()
        expect(await screen.findByText('Stopped. Added: 0.')).toBeInTheDocument()
        expect(onOpenChange).not.toHaveBeenCalled()
    })

    it('does not close while an import runs, so its errors are not lost', async () => {
        let finish!: (r: { errors: string[]; warnings: string[] }) => void
        const onImport = jest.fn().mockReturnValue(new Promise((resolve) => { finish = resolve }))
        const onOpenChange = jest.fn()
        render(<ImportCSVDialog open onOpenChange={onOpenChange} onImport={onImport} />)
        await pick()
        await waitFor(() => expect(onImport).toHaveBeenCalled())
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
        expect(onOpenChange).not.toHaveBeenCalled()
        await act(async () => { finish({ errors: ['Row 2: bad date'], warnings: [] }) })
        expect(screen.getByText('Row 2: bad date')).toBeInTheDocument()
    })

    it('says an import carries no status history and no posting link', () => {
        render(<ImportCSVDialog open onOpenChange={jest.fn()} onImport={jest.fn()} />)
        expect(screen.getByText(/no status history and no posting link/)).toBeInTheDocument()
    })
})
