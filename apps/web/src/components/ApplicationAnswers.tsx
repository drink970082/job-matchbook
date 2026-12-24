'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { answer, tellWriteFailed } from '@/lib/answer'
import { getApplicationAnswers, saveApplicationAnswers } from '@/lib/answer-actions'
import {
    answerKey, answerTitle, HANDLINGS, isExpired, MAX_ANSWER_CHARS, MAX_NAME_CHARS, TOPIC_IDS, topicOf,
    type AnswerInput, type Handling, type StoredAnswer, type TopicId,
} from '@/lib/application-answers'
import { todayISO } from '@/lib/utils'
import { Field, Help, SectionHead } from './ProfileEditors'

const GROUPS: [Handling, string][] = [
    ['use', 'The same in every form'], ['company', 'By company'], ['confirm', 'You confirm each time'], ['adapt', 'For essay questions'],
]

type Shown = Pick<AnswerInput, 'answer' | 'valid_until'> | null
const shownOf = (r?: StoredAnswer): Shown => (r ? { answer: r.answer, valid_until: r.valid_until } : null)

// Saves one answer and reports it. True: it is stored.
async function store(row: AnswerInput, was: Shown): Promise<boolean> {
    const result = await answer(saveApplicationAnswers([row], 'web', [was])).catch(tellWriteFailed)
    if (typeof result === 'boolean') return false
    if (!result.success) toast.error(result.error)
    else toast.success(row.answer ? 'Answer saved' : 'Answer removed')
    return result.success
}

// "Application answers" in Settings: each answer is saved by itself.
export function ApplicationAnswers() {
    const [rows, setRows] = useState<StoredAnswer[] | null>(null)
    const [failed, setFailed] = useState(false)
    const load = useCallback(async () => {
        try {
            setRows(await answer(getApplicationAnswers()))
            setFailed(false)
        } catch { setFailed(true) }
    }, [])
    useEffect(() => {
        load()
        // An AI client may have saved some while the user was away. What is being edited stays.
        const back = () => { if (!document.hidden) load() }
        document.addEventListener('visibilitychange', back)
        return () => document.removeEventListener('visibilitychange', back)
    }, [load])
    return (
        <section className="space-y-8">
            <SectionHead id="answers-head" title="Application answers" more={
                <>
                    Job Matchbook fills in no form itself. An AI client connected with read and write access reads these; one that only reads cannot.
                    They are not used to judge postings and not sent to the AI provider. They are stored in plain text in the database file,
                    so leave out passwords, your Social Security number and your birth date.
                </>
            }>
                What application forms keep asking. Your AI client looks it up here instead of asking you. Leave out what you like.
            </SectionHead>
            {failed && <p role="alert" className="text-sm text-destructive">
                The answers could not be loaded. <button type="button" className="underline" onClick={load}>Try again</button>
            </p>}
            {rows && GROUPS.map(([handling, title]) => (
                <section key={handling} className="space-y-5 border-t pt-6">
                    <div className="space-y-1">
                        <h3 className="text-base font-semibold">{title}</h3>
                        <Help>{HANDLINGS[handling]}</Help>
                    </div>
                    {TOPIC_IDS.filter((t) => topicOf(t).handling === handling).map((topic) => {
                        const stored = rows.filter((r) => r.topic === topic)
                        return topicOf(topic).many ? <ManyAnswers key={topic} topic={topic} stored={stored} reload={load} />
                            : <OneAnswer key={topic} topic={topic} name="" stored={stored[0]} reload={load} />
                    })}
                </section>
            ))}
        </section>
    )
}

// One answer: what is stored, until it is edited. `was` is what was stored when the edit began.
// `onEdit` says whether one is open, so that the list keeps its row when the answer is removed elsewhere.
function OneAnswer({ topic, name, stored, reload, onEdit }: {
    topic: TopicId; name: string; stored?: StoredAnswer; reload: () => Promise<void>; onEdit?: (open: boolean) => void
}) {
    const { label, hint, many, dated } = topicOf(topic)
    const [edit, setEdit] = useState<{ text: string; until: string; was: Shown } | null>(null)
    const [saving, setSaving] = useState(false)
    const shown = edit ?? { text: stored?.answer ?? '', until: stored?.valid_until ?? '', was: shownOf(stored) }
    const change = (to: Partial<typeof shown>) => { setEdit({ ...shown, ...to }); onEdit?.(true) }
    const end = () => { setEdit(null); onEdit?.(false) }
    const save = async (text: string) => {
        setSaving(true)
        const done = await store({ topic, name, answer: text, valid_until: text && shown.until ? shown.until : null }, shown.was)
        await reload()
        // Refused: the text stays, and what is stored now is shown below it.
        if (done) end()
        setSaving(false)
    }
    const id = `answer-${topic}${name && `-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}`
    const title = many ? name || 'Every other company' : label
    const expired = stored && isExpired(stored, todayISO())
    const changedSince = edit && JSON.stringify(shownOf(stored)) !== JSON.stringify(edit.was)
    return (
        <fieldset disabled={saving} className="min-w-0 space-y-2">
            <Field id={id} label={title} note={many ? undefined : hint}>
                <Textarea id={id} rows={topic === 'story' ? 4 : 2} maxLength={MAX_ANSWER_CHARS} value={shown.text} onChange={(e) => change({ text: e.target.value })} />
            </Field>
            {(dated || stored?.valid_until || shown.until) && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Label htmlFor={`${id}-until`}>Valid until</Label>
                    <Input id={`${id}-until`} type="date" className="w-40" value={shown.until} onChange={(e) => change({ until: e.target.value })} />
                    <span className={expired ? 'text-destructive' : 'text-muted-foreground'}>
                        {expired ? 'This day has passed: your AI client asks you again.' : 'After this day your AI client asks you again.'}
                    </span>
                </div>
            )}
            {changedSince && (
                <p role="status" className="text-sm text-destructive">
                    Changed since you began: {stored ? <>it is now &quot;{stored.answer}&quot;{stored.valid_until && `, valid until ${stored.valid_until}`}</> : 'it was removed'}.{' '}
                    <button type="button" className="underline" onClick={() => setEdit({ ...edit, was: shownOf(stored) })}>Save mine over it</button>
                </p>
            )}
            {(edit || many && stored) && (
                <div className="flex gap-2">
                    {edit && <Button size="sm" onClick={() => save(edit.text.trim())} disabled={!!changedSince || !edit.text.trim() && !stored} aria-label={`Save ${title}`}>{saving ? 'Saving...' : 'Save'}</Button>}
                    {edit && <Button size="sm" variant="outline" onClick={end}>Discard</Button>}
                    {many && stored && !edit && <Button size="sm" variant="outline" onClick={() => save('')} aria-label={`Remove ${title}`}>Remove</Button>}
                </div>
            )}
        </fieldset>
    )
}

// A topic with one answer per company or question: the stored ones, then a button that opens the next.
function ManyAnswers({ topic, stored, reload }: { topic: TopicId; stored: StoredAnswer[]; reload: () => Promise<void> }) {
    const { label, hint, many } = topicOf(topic)
    const [open, setOpen] = useState(false)
    const [name, setName] = useState('')
    const [text, setText] = useState('')
    const [saving, setSaving] = useState(false)
    const [edited, setEdited] = useState<string[]>([])
    const names = [...stored.map((r) => r.name), ...edited.filter((e) => !stored.some((r) => answerKey(r) === answerKey({ topic, name: e })))]
    const byCompany = many === 'company'
    const taken = stored.some((r) => answerKey(r) === answerKey({ topic, name }))
    const close = () => { setOpen(false); setName(''); setText('') }
    const add = async () => {
        setSaving(true)
        const done = await store({ topic, name, answer: text.trim(), valid_until: null }, null)
        await reload()
        if (done) close()
        setSaving(false)
    }
    return (
        <div role="group" aria-label={label} className="space-y-3">
            <div className="space-y-1"><h4 className="text-sm font-medium">{label}</h4><Help>{hint}</Help></div>
            {names.length > 0 && <div className="space-y-4 border-l-2 pl-4">
                {names.map((n) => {
                    const key = answerKey({ topic, name: n })
                    return <OneAnswer key={key} topic={topic} name={n} stored={stored.find((r) => answerKey(r) === key)} reload={reload}
                        onEdit={(on) => setEdited((e) => [...e.filter((x) => answerKey({ topic, name: x }) !== key), ...(on ? [n] : [])])} />
                })}
            </div>}
            {!open ? <Button size="sm" variant="outline" onClick={() => setOpen(true)} aria-label={`Add to ${label}`}>Add</Button> : <fieldset disabled={saving} className="min-w-0 space-y-2">
                <Input autoFocus value={name} maxLength={MAX_NAME_CHARS} onChange={(e) => setName(e.target.value)} aria-label={`${label}: ${many}`}
                    placeholder={byCompany ? 'Company, or empty for every other company' : topic === 'story' ? 'What it is about' : 'Question'} />
                <Textarea rows={topic === 'story' ? 4 : 2} value={text} maxLength={MAX_ANSWER_CHARS} onChange={(e) => setText(e.target.value)}
                    aria-label={`${label}: answer`} placeholder="Answer" />
                {taken && (name || text) && <p role="status" className="text-sm text-muted-foreground">{answerTitle({ topic, name: name.trim() })} is already above: change it there.</p>}
                <div className="flex gap-2">
                    <Button size="sm" onClick={add} disabled={taken || !text.trim() || !byCompany && !name.trim()} aria-label={`Save to ${label}`}>{saving ? 'Saving...' : 'Save'}</Button>
                    <Button size="sm" variant="outline" onClick={close}>Cancel</Button>
                </div>
            </fieldset>}
        </div>
    )
}
