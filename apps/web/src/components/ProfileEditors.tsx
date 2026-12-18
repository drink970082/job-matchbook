'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { X, Plus } from 'lucide-react'

// Editors the candidate profile form (CandidateProfileForm) is built from.

export function Help({ children }: { children: React.ReactNode }) {
    return <p className="text-xs text-muted-foreground">{children}</p>
}

export function ListEditor({ id, label, help, placeholder, items, onChange }: {
    id: string; label: string; help: string; placeholder: string; items: string[]; onChange: (v: string[]) => void
}) {
    const [draft, setDraft] = useState('')
    const add = () => {
        const v = draft.trim()
        setDraft('')
        if (v && !items.includes(v)) onChange([...items, v])
    }
    return (
        <div className="space-y-1">
            <Label htmlFor={id}>{label}</Label>
            <div className="flex flex-wrap gap-1.5">
                {items.map((x) => (
                    <span key={x} className="inline-flex items-center gap-1 rounded-full border bg-muted/50 px-2.5 py-0.5 text-sm">
                        {x}
                        <button type="button" aria-label={`Remove ${x}`} onClick={() => onChange(items.filter((i) => i !== x))}
                            className="text-muted-foreground hover:text-foreground"><X className="h-3 w-3" /></button>
                    </span>
                ))}
            </div>
            <div className="flex gap-2">
                <Input id={id} value={draft} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }}
                    onBlur={add} /* typed but not added: leaving the box (e.g. for Save) adds it */ />
                <Button type="button" variant="outline" onClick={add} aria-label={`Add to ${label}`}><Plus className="h-4 w-4" /></Button>
            </div>
            <Help>{help}</Help>
        </div>
    )
}
