'use client'

import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { FIXED_MODELS, type ListedModel, priceLine, readingCost } from '@/lib/openrouter-models'
import { getOpenRouterModels } from '@/lib/provider-actions'
import { JEV_MODEL, standing } from '@/lib/provider-settings'
import { Field } from './ProfileEditors'

const tag = (id: string) => (id === JEV_MODEL ? 'recommended' : standing('api', id) === 'measured' ? 'measured' : '')

// A model at OpenRouter: search its own list, or type any name. The field holds the model's name.
export function OpenRouterModel({ value, onChange }: { value: string; onChange: (v: string) => void }) {
    const [models, setModels] = useState<ListedModel[] | null | undefined>(undefined) // undefined: being read; null: could not be
    const [open, setOpen] = useState(false)
    const [searched, setSearched] = useState(false) // opened to look: everything is listed until something is typed
    const [at, setAt] = useState(-1)
    const list = useRef<HTMLUListElement>(null)
    useEffect(() => { getOpenRouterModels().then(setModels).catch(() => setModels(null)) }, [])
    useEffect(() => { list.current?.children[at]?.scrollIntoView?.({ block: 'nearest' }) }, [at])

    const all = models ?? FIXED_MODELS
    const words = searched ? value.toLowerCase().split(/\s+/).filter(Boolean) : []
    const shown = all.filter((m) => words.every((w) => `${m.id} ${m.name} ${tag(m.id)}`.toLowerCase().includes(w)))
    const chosen = all.find((m) => m.id === value.trim())
    const show = () => { setOpen(true); setSearched(false); setAt(-1) }
    const choose = (m: ListedModel) => { onChange(m.id); setOpen(false); setAt(-1) }
    const cost = chosen && readingCost(chosen)
    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            if (!open) return show()
            setAt((i) => Math.max(0, Math.min(shown.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))))
        } else if (e.key === 'Enter' && open && shown[at]) {
            e.preventDefault()
            choose(shown[at])
        } else if (e.key === 'Escape' && open) setOpen(false)
    }
    return (
        <Field id="p-model" label="Model" note={models === undefined ? 'Reading the list from OpenRouter...'
            : models === null ? 'OpenRouter\'s list could not be read: these are a few known ones. Any name there can be typed.'
                : !chosen ? value.trim() ? 'Not in the list of models that can answer. Check the name.' : 'Search by name, or type one.'
                    : cost ? `About ${cost} to read 100 postings${chosen.output ? '; what the model writes is extra' : ''}.` : ''}>
            <div className="relative">
                <Input id="p-model" role="combobox" aria-expanded={open} aria-controls="p-model-list" aria-autocomplete="list"
                    aria-activedescendant={open && shown[at] ? `p-model-${at}` : undefined} autoComplete="off" spellCheck={false}
                    className="pr-9" value={value} placeholder="vendor/model" onFocus={(e) => { show(); e.target.select() }} onClick={() => { if (!open) show() }}
                    onBlur={() => setOpen(false)} onKeyDown={onKeyDown}
                    onChange={(e) => { onChange(e.target.value); setOpen(true); setSearched(true); setAt(-1) }} />
                <ChevronDown className="pointer-events-none absolute right-3 top-2.5 size-4 text-muted-foreground" aria-hidden="true" />
                {open && (
                    <div className="absolute z-20 mt-1 w-full rounded-md border bg-popover text-popover-foreground shadow-md">
                        <ul id="p-model-list" ref={list} role="listbox" aria-label="Models" className="max-h-72 overflow-y-auto p-1">
                            {shown.map((m, i) => (
                                <li key={m.id} id={`p-model-${i}`} role="option" aria-selected={m.id === value}
                                    className={`cursor-pointer rounded px-2 py-1.5 text-sm ${i === at ? 'bg-accent' : 'hover:bg-accent'}`}
                                    onMouseDown={(e) => { e.preventDefault(); choose(m) }}>
                                    <span className="flex justify-between gap-3">
                                        <span className={`min-w-0 break-words ${m.id === value ? 'font-medium' : ''}`}>{m.id}</span>
                                        {tag(m.id) && <span className="shrink-0 text-muted-foreground">{tag(m.id)}</span>}
                                    </span>
                                    <span className="block text-muted-foreground">{priceLine(m)}</span>
                                </li>
                            ))}
                        </ul>
                        <p className="border-t px-3 py-2 text-sm text-muted-foreground">
                            {shown.length === 0 ? 'No model matches.' : models ? 'Price per 1M tokens. Newest first after the measured ones.' : 'A few known models.'}
                        </p>
                    </div>
                )}
            </div>
        </Field>
    )
}
