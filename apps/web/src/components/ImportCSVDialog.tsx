'use client'

import { useRef, useState } from 'react'
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { STATUSES } from '@/lib/constants'
import { Upload, FileText, X } from 'lucide-react'
import { toast } from 'sonner'

// The rows to tell the user about, one line each: not imported, and imported with a change.
interface ImportReport {
    errors: string[]
    warnings: string[]
    stopped?: string    // why the import ended part-way, and what was stored
}

// Next refuses a server action whose arguments are over 1 MB, counted in characters of their
// JSON: each line end and each quotation mark of the file counts twice.
const MAX_CHARS = 1024 * 1024
const TOO_LARGE = 'The file is too large: one import takes up to 1 MB. Nothing of it was imported. ' +
    'Split it into smaller files, each with the header row.'

const union = (a: string[], b: string[]) => [...new Set([...a, ...b])]

interface ImportCSVDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    // Receives the file's text; the caller owns the server action, the result toast
    // and the refresh. Null: the file was refused, and stays loaded. A report with any
    // line keeps the dialog open to list it; an empty one closes it. A stopped import
    // keeps its file loaded too, to import the rest.
    onImport: (text: string) => Promise<ImportReport | null>
}

// The import file picker: drag-and-drop or click-to-browse, plus the column contract
// spelled out inline. The contract mirrors importApplicationsCSV in lib/csv-actions.ts —
// keep the two in sync. Native drag events only; no drop-zone dependency.
export function ImportCSVDialog({ open, onOpenChange, onImport }: ImportCSVDialogProps) {
    const [file, setFile] = useState<File | null>(null)
    const [dragging, setDragging] = useState(false)
    const [busy, setBusy] = useState(false)
    const [report, setReport] = useState<ImportReport | null>(null)
    // The warnings of files imported before this one, by file name. Their rows are stored, so
    // another import skips them and cannot say it again: they stay until the dialog closes.
    const [earlier, setEarlier] = useState<string[]>([])
    const imported = useRef('')    // the name of the file `report` is about
    const inputRef = useRef<HTMLInputElement>(null)

    // Not while an import runs: its report would land beside another file's name.
    const accept = (f: File | undefined) => {
        if (!f || busy) return
        // Windows/Excel often reports a .csv as application/vnd.ms-excel, so trust the
        // extension over the MIME type.
        if (!f.name.toLowerCase().endsWith('.csv')) {
            toast.error('Pick a .csv file (Excel: Save As -> CSV UTF-8)')
            return
        }
        setFile(f)
        if (report) setEarlier(union(earlier, report.warnings.map((w) => `${imported.current}, ${w}`)))
        setReport(null)
    }

    // Not while an import runs: its report would have nowhere to show.
    const close = () => {
        if (busy) return
        setFile(null)
        setReport(null)
        setEarlier([])
        onOpenChange(false)
    }

    const run = async () => {
        if (!file) return
        setBusy(true)
        try {
            // A character takes at most 3 bytes: past that the file need not be read.
            const text = file.size > 3 * MAX_CHARS ? null : await file.text().catch(() => undefined)
            if (text === undefined) return toast.error('The file could not be read. Pick it again.')
            const refused = { errors: [], warnings: [], stopped: TOO_LARGE }
            const result = text === null || JSON.stringify([text]).length > MAX_CHARS ? refused : await onImport(text)
            if (!result) return
            if (!result.stopped) setFile(null)
            // A second try skips the rows the first one stored, and their warnings with them.
            const all = { ...result, errors: union(report?.errors ?? [], result.errors), warnings: union(report?.warnings ?? [], result.warnings) }
            imported.current = file.name
            const tell = !!all.stopped || all.errors.length + all.warnings.length + earlier.length > 0
            setReport(tell ? all : null)
            if (!tell) onOpenChange(false)
        } finally {
            setBusy(false)
        }
    }

    return (
        <Dialog
            open={open}
            onOpenChange={(o) => (o ? onOpenChange(o) : close())}
        >
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>Import applications</DialogTitle>
                    <DialogDescription>
                        Adds new rows only — an application whose company and job title already
                        exist is skipped, never overwritten. A CSV carries no status history and no
                        posting link: each added row starts a new history, and is linked only to the
                        one stored posting with the same URL.
                    </DialogDescription>
                </DialogHeader>

                <div
                    onDragOver={(e) => {
                        e.preventDefault()
                        setDragging(true)
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={(e) => {
                        e.preventDefault()
                        setDragging(false)
                        accept(e.dataTransfer.files?.[0])
                    }}
                    onClick={() => { if (!busy) inputRef.current?.click() }}
                    // min-w-0: DialogContent is a grid, whose children default to
                    // min-width:auto and would otherwise be sized by their content.
                    aria-disabled={busy}
                    className={`flex min-w-0 ${busy ? 'opacity-50' : 'cursor-pointer'} flex-col items-center gap-2 rounded-lg border-2 border-dashed p-6 text-center transition-colors ${
                        dragging ? 'border-primary bg-primary/5' : 'border-muted-foreground/50 hover:bg-muted/40'
                    }`}
                >
                    {file ? (
                        <>
                            <FileText className="h-6 w-6 text-muted-foreground" />
                            <div className="flex items-center gap-2 text-sm font-medium">
                                {file.name}
                                <button
                                    type="button"
                                    aria-label="Clear file"
                                    disabled={busy}
                                    onClick={(e) => {
                                        e.stopPropagation()
                                        setFile(null)
                                    }}
                                    className="text-muted-foreground hover:text-foreground"
                                >
                                    <X className="h-4 w-4" />
                                </button>
                            </div>
                            <p className="text-xs text-muted-foreground">Click to pick a different file</p>
                        </>
                    ) : (
                        <>
                            <Upload className="h-6 w-6 text-muted-foreground" />
                            <p className="text-sm font-medium">Drop a CSV here, or click to browse</p>
                            <p className="text-xs text-muted-foreground">
                                Excel: Save As -&gt; CSV UTF-8 (Comma delimited)
                            </p>
                        </>
                    )}
                    <input
                        ref={inputRef}
                        type="file"
                        accept=".csv,text/csv"
                        className="hidden"
                        onChange={(e) => {
                            accept(e.target.files?.[0])
                            e.target.value = ''
                        }}
                    />
                </div>

                {(report || earlier.length > 0) && (
                    <div
                        role="status"
                        className="max-h-48 min-w-0 space-y-2 overflow-y-auto break-words rounded-md border px-3 py-2 text-xs"
                    >
                        {report?.stopped && <p className="font-medium text-destructive">{report.stopped}</p>}
                        {[
                            { title: 'Not imported', rows: report?.errors ?? [] },
                            { title: 'Imported with a change', rows: report?.warnings ?? [] },
                            { title: 'From an earlier file, imported with a change', rows: earlier },
                        ].map(({ title, rows }) => rows.length > 0 && (
                            <div key={title}>
                                <p className="font-medium">{title} ({rows.length})</p>
                                <ul className="list-disc pl-4 text-muted-foreground">
                                    {rows.map((row) => <li key={row}>{row}</li>)}
                                </ul>
                            </div>
                        ))}
                    </div>
                )}

                <details className="min-w-0 rounded-md border bg-muted/30 px-3 py-2 text-xs">
                    <summary className="cursor-pointer font-medium">Expected format</summary>
                    <div className="mt-2 space-y-2 text-muted-foreground">
                        <p>First row must be this header (extra columns are ignored):</p>
                        {/* Template literal, not JSX text: JSX collapses a newline between
                            text children into a space, which would merge the two rows. */}
                        <pre className="whitespace-pre-wrap break-all rounded bg-background p-2 text-[11px] leading-relaxed">
                            {`company_name,job_title,application_url,date_applied,category,status,notes,last_updated
Acme,Backend Engineer,https://acme.com/jobs/1,2026-08-01,Software Engineering,Applied,,`}
                        </pre>
                        <ul className="list-disc space-y-1 pl-4">
                            <li>
                                Required: <code>company_name</code>, <code>job_title</code>,{' '}
                                <code>date_applied</code>. Other columns may be left out entirely.
                            </li>
                            <li>
                                <code>date_applied</code> is <code>YYYY-MM-DD</code>; a row with any other
                                date is not imported.
                            </li>
                            <li>
                                <code>status</code> is one of {STATUSES.join(', ')}; blank
                                or anything else imports as Applied, the latter with a warning.
                            </li>
                            <li>
                                <code>category</code> is free-form (your own labels); blank becomes
                                Others.
                            </li>
                            <li>
                                <code>last_updated</code> is ignored — it is stamped at import time.
                            </li>
                        </ul>
                        <p>Export CSV gives you a file in exactly this shape to edit and re-import.</p>
                    </div>
                </details>

                <DialogFooter>
                    <Button variant="outline" onClick={close} disabled={busy}>
                        {report || earlier.length ? 'Close' : 'Cancel'}
                    </Button>
                    <Button onClick={run} disabled={!file || busy}>
                        {busy ? 'Importing...' : 'Import'}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
