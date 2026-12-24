'use client'

import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { FIXED_MODELS, type ListedModel, priceLine, readingCost } from '@/lib/openrouter-models'
import { JEV_MODEL, standing } from '@/lib/provider-settings'
import { Field } from './ProfileEditors'

const tag = (id: string) => (id === JEV_MODEL ? 'recommended' : standing('api', id) === 'measured' ? 'measured' : '')

const isName = (v: string) => /^[^\s/]+\/\S+$/.test(v)

// A model at OpenRouter: search its own list, or type any name. What is typed is a search until a model
// is chosen or a whole vendor/model name is left in the field; anything else puts the model back.
export function OpenRouterModel({ value, onChange }: { value: string; onChange: (v: string) => void }) {
    const [models, setModels] = useState<ListedModel[] | null | undefined>(undefined) // undefined: being read; null: could not be
    const [open, setOpen] = useState(false)
    const [query, setQuery] = useState<string | null>(null) // null: nothing typed, everything is listed
    const [at, setAt] = useState(-1)
    const list = useRef<HTMLUListElement>(null)
    useEffect(() => {
        const done = (m: ListedModel[] | null) => { setModels(m); setAt(-1) } // the highlight is a place in the list
        fetch('/api/openrouter-models').then((r) => r.json()).then((r) => done(r.models ?? null)).catch(() => done(null))
    }, [])
    useEffect(() => { list.current?.children[at]?.scrollIntoView?.({ block: 'nearest' }) }, [at])

    const all = models ?? FIXED_MODELS
    const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const shown = all.filter((m) => words.every((w) => `${m.id} ${m.name} ${tag(m.id)}`.toLowerCase().includes(w)))
    const chosen = all.find((m) => m.id === value.trim())
    const show = () => { setOpen(true); setAt(-1) }
    const close = () => { setQuery(null); setOpen(false); setAt(-1) }
    const choose = (id: string) => { onChange(id); close() }
    // A whole name, not the start of listed ones ("openai/gpt").
    const typed = query?.trim() ?? ''
    const whole = isName(typed) && (all.some((m) => m.id === typed) || !all.some((m) => m.id.startsWith(typed)))
    const leave = () => (whole ? choose(typed) : close())
    const cost = chosen && readingCost(chosen)
    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            if (!open) return show()
            setAt((i) => Math.max(0, Math.min(shown.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))))
        } else if (e.key === 'Enter' && open) {
            e.preventDefault()
            if (shown[at]) choose(shown[at].id)
            else if (whole) choose(typed)
            else if (typed && shown.length === 1) choose(shown[0].id)
            else if (!typed) close() // several match: the list stays open
        } else if (e.key === 'Escape' && open) close()
    }
    const note = models === undefined ? 'Reading the list from OpenRouter...'
        : models === null ? 'OpenRouter\'s list could not be read: these are a few known ones. Any name there can be typed.'
            : !chosen ? value.trim() ? 'Not in this list, so it may not answer in the form needed. Check the name, then test the connection.' : 'Search by name, or type one.'
                : cost ? `Roughly ${cost} to read 100 postings${chosen.output ? '. What it writes is extra, and more than that for a model that reasons at length' : ''}.` : ''
    return (
        <Field id="p-model" label="Model" note={<span id="p-model-note">{note}</span>}>
            <div className="relative">
                <Input id="p-model" role="combobox" aria-expanded={open} aria-controls="p-model-list" aria-autocomplete="list"
                    aria-activedescendant={open && shown[at] ? `p-model-${at}` : undefined} autoComplete="off" spellCheck={false}
                    className="pr-9" value={query ?? value} placeholder="vendor/model" onFocus={(e) => { show(); e.target.select() }} onClick={() => { if (!open) show() }}
                    onBlur={leave} aria-describedby="p-model-note" onKeyDown={onKeyDown}
                    onChange={(e) => { setQuery(e.target.value); setOpen(true); setAt(-1) }} />
                <ChevronDown className="pointer-events-none absolute right-3 top-2.5 size-4 text-muted-foreground" aria-hidden="true" />
                {open && (
                    <div onMouseDown={(e) => e.preventDefault()} className="absolute z-20 mt-1 w-full rounded-md border bg-popover text-popover-foreground shadow-md">
                        <ul id="p-model-list" ref={list} role="listbox" tabIndex={-1} aria-label="Models" className="max-h-72 overflow-y-auto p-1">
                            {shown.map((m, i) => (
                                <li key={m.id} id={`p-model-${i}`} role="option" aria-selected={m.id === value}
                                    className={`cursor-pointer rounded px-2 py-1.5 text-sm ${i === at ? 'bg-accent' : 'hover:bg-accent'}`}
                                    onClick={() => choose(m.id)}>
                                    <span className="flex justify-between gap-3">
                                        <span className={`min-w-0 break-words ${m.id === value ? 'font-medium' : ''}`}>{m.id}</span>
                                        {tag(m.id) && <span className="shrink-0 text-muted-foreground">{tag(m.id)}</span>}
                                    </span>
                                    <span className="block text-muted-foreground">{priceLine(m)}</span>
                                </li>
                            ))}
                        </ul>
                        <p role="status" className="border-t px-3 py-2 text-sm text-muted-foreground">
                            {shown.length === 0 ? 'No model matches.' : models ? 'Price per 1M tokens. Newest first after the measured ones.' : 'A few known models.'}
                        </p>
                    </div>
                )}
            </div>
        </Field>
    )
}
