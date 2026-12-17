
'use client'

import { useState } from 'react'
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { historyDay, todayISO } from '@/lib/utils'
import { STATUSES } from '@/lib/constants'
import { getStatusColor } from '@/lib/application-status'
import { Trash2 } from 'lucide-react'

const EDITABLE = ['company_name', 'job_title', 'category', 'application_url', 'date_applied', 'notes'] as const
type EditForm = Record<(typeof EDITABLE)[number], string>
// What an edit sends: the fields the user changed, and with the notes the text they started from
// (or the texts that may be stored, after a save whose answer was lost).
export type ApplicationEdit = Partial<EditForm> & { notes_from?: string | string[] }
export type EditResult = 'saved' | 'not saved' | 'unknown'    // unknown: the answer was lost

interface StatusHistoryModalProps {
    isOpen: boolean
    onClose: () => void
    categories: string[]
    application: {
        id: number
        company_name: string
        job_title: string
        category: string | null
        application_url?: string | null
        date_applied?: string
        notes?: string | null
        actor?: string
    }
    history: Array<{
        id: number
        status: string
        timestamp: string
        actor?: string
    }>
    onAddStatus: (data: { status: string; date: string }) => void
    onDeleteHistory: (id: number) => void
    // The form stays open with what was typed unless it was saved.
    onEditApplication: (
        id: number,
        data: ApplicationEdit
    ) => Promise<EditResult>
}

export function StatusHistoryModal({
    isOpen,
    onClose,
    categories,
    application,
    history,
    onAddStatus,
    onDeleteHistory,
    onEditApplication,
}: StatusHistoryModalProps) {
    const [isEditing, setIsEditing] = useState(false)
    const [isSaving, setIsSaving] = useState(false)
    const stored = (): EditForm => ({
        company_name: application.company_name,
        job_title: application.job_title,
        category: application.category || '',
        application_url: application.application_url || '',
        date_applied: application.date_applied || '',
        notes: application.notes || '',
    })
    const [editForm, setEditForm] = useState(stored)
    // The values this edit started from. Not `application`: it is reloaded after a refusal.
    const [startForm, setStartForm] = useState(editForm)
    // What the saves with a lost answer sent: the server holds either that or the values from
    // before. `application` is the one shown then: another one was read since, and is the truth.
    const [unknown, setUnknown] = useState<{ application: object; fields: string[]; notes: string[] } | null>(null)
    const [newStatus, setNewStatus] = useState<string>(STATUSES[0])
    const [newDate, setNewDate] = useState(todayISO())

    // The configured categories, then the application's own and the chosen one when they are not
    // among them (the list can change under an open form): a select whose value is not an option
    // shows its first one. An old row can have none.
    const categoryOptions = [...new Set([...categories, startForm.category, editForm.category])]

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault()
        onAddStatus({
            status: newStatus,
            date: newDate,
        })
    }

    const handleStartEdit = () => {
        setStartForm(stored())
        setEditForm(stored())
        if (unknown?.application !== application) setUnknown(null)
        setIsEditing(true)
    }

    const handleSaveEdit = async () => {
        const changes: ApplicationEdit = {}
        // A field whose change may be stored is sent also when it was put back.
        for (const field of EDITABLE) {
            if (editForm[field] !== startForm[field] || unknown?.fields.includes(field)) changes[field] = editForm[field]
        }
        if (changes.notes !== undefined) changes.notes_from = unknown?.notes.length ? [startForm.notes, ...unknown.notes] : startForm.notes
        if (Object.keys(changes).length === 0) return setIsEditing(false)
        setIsSaving(true)
        try {
            const result = await onEditApplication(application.id, changes)
            if (result === 'saved') {
                setUnknown(null)
                setIsEditing(false)
            } else if (result === 'unknown') {
                setUnknown({
                    application,
                    fields: EDITABLE.filter((field) => changes[field] !== undefined),    // those of an earlier one are among them
                    notes: changes.notes === undefined ? [] : [...(unknown?.notes ?? []), changes.notes],
                })
            }
        } finally {
            setIsSaving(false)
        }
    }

    const titleContent = isEditing ? (
        <fieldset disabled={isSaving} className="flex min-w-0 flex-col gap-2 mt-2 font-normal">
            <Input
                value={editForm.company_name}
                onChange={(e) => setEditForm(prev => ({ ...prev, company_name: e.target.value }))}
                placeholder="Company Name"
                className="h-8"
            />
            <Input
                value={editForm.job_title}
                onChange={(e) => setEditForm(prev => ({ ...prev, job_title: e.target.value }))}
                placeholder="Job Title"
                className="h-8"
            />
            <div className="grid grid-cols-2 gap-2">
                <select
                    aria-label="Category"
                    value={editForm.category}
                    onChange={(e) => setEditForm(prev => ({ ...prev, category: e.target.value }))}
                    className="flex h-8 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                    {categoryOptions.map((c) => (
                        <option key={c} value={c}>{c.trim() ? c : 'No category'}</option>
                    ))}
                </select>
                <Input
                    type="date"
                    aria-label="Date applied"
                    value={editForm.date_applied}
                    onChange={(e) => setEditForm(prev => ({ ...prev, date_applied: e.target.value }))}
                    className="h-8"
                />
            </div>
            <Input
                value={editForm.application_url}
                onChange={(e) => setEditForm(prev => ({ ...prev, application_url: e.target.value }))}
                placeholder="https://..."
                className="h-8"
            />
            <Textarea
                value={editForm.notes}
                onChange={(e) => setEditForm(prev => ({ ...prev, notes: e.target.value }))}
                placeholder="Notes..."
                className="text-sm"
                rows={2}
            />
            <div className="flex gap-2">
                <Button size="sm" onClick={handleSaveEdit}>Save</Button>
                <Button size="sm" variant="ghost" onClick={() => setIsEditing(false)}>Cancel</Button>
            </div>
        </fieldset>
    ) : (
        <div className="flex justify-between items-start pr-6">
            <div>
                History for {application.company_name} — {application.job_title}
                {application.category && <span className="ml-2 px-1.5 py-0.5 rounded text-xs bg-secondary text-secondary-foreground">{application.category}</span>}
                {application.actor === 'mcp' && <span className="ml-2 text-xs font-normal text-muted-foreground">logged via MCP</span>}
            </div>
            <Button size="sm" variant="outline" onClick={handleStartEdit}>Edit</Button>
        </div>
    )

    return (
        // Not while a save runs: refused, it needs the form to come back to.
        <Dialog open={isOpen} onOpenChange={() => { if (!isSaving) onClose() }}>
            <DialogContent className="max-w-[600px]">
                <DialogHeader>
                    <DialogTitle asChild>
                        <div>{titleContent}</div>
                    </DialogTitle>
                </DialogHeader>

                <div className="space-y-6">
                    {/* History List */}
                    <div className="max-h-[300px] overflow-y-auto space-y-2 border rounded-md p-4">
                        {history.length === 0 ? (
                            <p className="text-muted-foreground text-sm text-center py-4">No history recorded.</p>
                        ) : (
                            history.map((item) => {
                                const color = getStatusColor(item.status)
                                return (
                                    <div key={item.id} className="flex justify-between items-center border-b last:border-0 pb-2 last:pb-0">
                                        <div className="flex items-center gap-3">
                                            <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${color.dot}`} />
                                            <div>
                                                <div className="font-semibold text-sm">{item.status}</div>
                                                <div className="text-xs text-muted-foreground">
                                                    {new Date(`${historyDay(item.timestamp)}T00:00:00`).toLocaleDateString()}
                                                    {item.actor === 'mcp' && ' · via MCP'}
                                                </div>
                                            </div>
                                        </div>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            onClick={() => onDeleteHistory(item.id)}
                                            className="text-destructive hover:text-destructive h-8 w-8"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </Button>
                                    </div>
                                )
                            })
                        )}
                    </div>

                    {/* Add Status Form */}
                    <form onSubmit={handleSubmit} className="space-y-4 border-t pt-4">
                        <h4 className="font-medium">Update Status</h4>
                        <div className="grid grid-cols-2 gap-4">
                            <div className="space-y-2">
                                <Label htmlFor="status">Status</Label>
                                <select
                                    id="status"
                                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                                    value={newStatus}
                                    onChange={(e) => setNewStatus(e.target.value)}
                                >
                                    {STATUSES.map(s => (
                                        <option key={s} value={s}>{s}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="space-y-2">
                                <Label htmlFor="date">Date</Label>
                                <Input
                                    id="date"
                                    type="date"
                                    value={newDate}
                                    max={todayISO()}
                                    onChange={(e) => setNewDate(e.target.value)}
                                    required
                                />
                            </div>
                        </div>
                        <div className="flex justify-end">
                            <Button type="submit">Update Status</Button>
                        </div>
                    </form>
                </div>
            </DialogContent>
        </Dialog>
    )
}
