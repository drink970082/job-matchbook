'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { X, Plus } from 'lucide-react'

// Editors the candidate profile form (CandidateProfileForm) is built from.

export function Help({ children }: { children: React.ReactNode }) {
    return <p className="text-sm text-muted-foreground">{children}</p>
}

// The "?" of a field or a section, and the text it shows. The text stays in the page while hidden,
// so aria-describedby can name it.
function useMore(about: string, id: string, more: React.ReactNode) {
    const [open, setOpen] = useState(false)
    if (!more) return { button: null, text: null }
    return {
        button: (
            <button type="button" aria-label={`Explain: ${about}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
                className="inline-flex size-5 shrink-0 items-center justify-center rounded border text-xs text-muted-foreground hover:text-foreground aria-expanded:bg-foreground aria-expanded:text-background">?</button>
        ),
        text: <div id={id} hidden={!open} className="border-l-2 pl-3 text-sm text-muted-foreground">{more}</div>,
    }
}

// One field: its name, the control, at most one short note, and the rest behind "?".
export function Field({ id, label, note, more, children }: {
    id: string; label: string; note?: React.ReactNode; more?: React.ReactNode; children: React.ReactNode
}) {
    const { button, text } = useMore(label, `${id}-help`, more)
    return (
        <div className="min-w-0 space-y-1.5">
            <div className="flex min-h-5 items-center gap-2"><Label htmlFor={id}>{label}</Label>{button}</div>
            {children}
            {note && <Help>{note}</Help>}
            {text}
        </div>
    )
}

// The top of a section of Settings: its name, one line, and the rest behind "?".
export function SectionHead({ id, title, more, children }: {
    id: string; title: string; more?: React.ReactNode; children?: React.ReactNode
}) {
    const { button, text } = useMore(title, `${id}-about`, more)
    return (
        <header className="space-y-1.5">
            <div className="flex items-center gap-2.5"><h2 className="text-2xl font-semibold tracking-tight">{title}</h2>{button}</div>
            {children && <Help>{children}</Help>}
            {text}
        </header>
    )
}

// A bullet or a number a list copied from a chat starts its lines with.
const MARKER = /^(?:[-*\u2022]|\d+\.)\s+/

export function ListEditor({ id, label, help, more, placeholder, items, onChange, max }: {
    id: string; label: string; help?: string; more?: React.ReactNode; placeholder: string; items: string[]; onChange: (v: string[]) => void
    max?: number // the most entries a paste fills the list to
}) {
    const [draft, setDraft] = useState('')
    const [leftOut, setLeftOut] = useState(0)
    const add = () => {
        const v = draft.trim()
        setDraft('')
        if (v && !items.includes(v)) onChange([...items, v])
    }
    // A one-line box joins pasted lines into one entry, so a block of lines is added here: one
    // entry per line, commas and all, with what the box already held around the cursor.
    const paste = (e: React.ClipboardEvent<HTMLInputElement>) => {
        const { value, selectionStart, selectionEnd } = e.currentTarget
        const text = value.slice(0, selectionStart ?? value.length) + e.clipboardData.getData('text')
            + value.slice(selectionEnd ?? value.length)
        const entries = text.split(/\r\n|\r|\n/).map((l) => l.trim().replace(MARKER, '').trim()).filter(Boolean)
        if (entries.length < 2) return
        e.preventDefault()
        setDraft('')
        const all = Array.from(new Set([...items, ...entries]))
        const kept = max === undefined ? all : all.slice(0, Math.max(max, items.length))
        setLeftOut(all.length - kept.length)
        onChange(kept)
    }
    return (
        <Field id={id} label={label} note={help} more={more}>
            {items.length > 0 && <div className="flex flex-wrap gap-1.5">
                {items.map((x) => (
                    <span key={x} className="inline-flex items-center gap-1 rounded-full border bg-muted/50 px-2.5 py-0.5 text-sm">
                        {x}
                        <button type="button" aria-label={`Remove ${x}`} onClick={() => onChange(items.filter((i) => i !== x))}
                            className="text-muted-foreground hover:text-foreground"><X className="h-3 w-3" /></button>
                    </span>
                ))}
            </div>}
            <div className="flex gap-2">
                <Input id={id} value={draft} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)} onPaste={paste}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }}
                    onBlur={add} /* typed but not added: leaving the box (e.g. for Save) adds it */ />
                <Button type="button" variant="outline" onClick={add} aria-label={`Add to ${label}`}><Plus className="h-4 w-4" /></Button>
            </div>
            {leftOut > 0 && <p role="status" className="text-sm text-red-600">
                {leftOut} pasted {leftOut === 1 ? 'entry was' : 'entries were'} left out: this list takes at most {max}.
            </p>}
        </Field>
    )
}
