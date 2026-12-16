'use server'

import { prisma } from '@/lib/db'
import { STATUSES } from '@/lib/constants'
import { duplicateKey, urlIdentity } from '@/lib/application-match'
import { applicationAudit, isDay, linkPosting, postingsByUrl, writeInitialHistory, CATEGORY_FALLBACK } from '@/lib/action-helpers'
import { Refusal } from '@/lib/refusal'

const CSV_COLUMNS = [
    'company_name',
    'job_title',
    'application_url',
    'date_applied',
    'category',
    'status',
    'notes',
    'last_updated',
] as const

function csvEscape(value: string | null | undefined): string {
    if (value === null || value === undefined) return ''
    let s = String(value)
    // Formula-injection + reversibility guard: a cell whose first char is one a spreadsheet
    // may treat as a formula lead (= + - @, or a tab/CR) — OR a cell that already starts with
    // `'` — is prefixed with a single quote so Excel/Sheets render it as literal text. Guarding
    // a leading `'` too (not just formula-lead chars) makes this a proper bijection with get()'s
    // strip below: every value, including ones that start with an apostrophe, round-trips
    // losslessly through export -> import. Prefix BEFORE the quote check so a comma-bearing
    // cell still gets wrapped.
    if (/^['=+\-@\t\r]/.test(s)) s = "'" + s
    if (/[",\r\n]/.test(s)) {
        return `"${s.replace(/"/g, '""')}"`
    }
    return s
}

// Every row of the file, blank ones included, so that a row's index gives the number a
// spreadsheet shows for it.
function parseCSV(text: string): string[][] {
    const rows: string[][] = []
    let row: string[] = []
    let field = ''
    let inQuotes = false
    let i = 0
    while (i < text.length) {
        const ch = text[i]
        if (inQuotes) {
            if (ch === '"') {
                if (text[i + 1] === '"') {
                    field += '"'
                    i += 2
                    continue
                }
                inQuotes = false
                i++
                continue
            }
            field += ch
            i++
            continue
        }
        if (ch === '"') {
            inQuotes = true
            i++
            continue
        }
        if (ch === ',') {
            row.push(field)
            field = ''
            i++
            continue
        }
        if (ch === '\r') {
            i++
            continue
        }
        if (ch === '\n') {
            row.push(field)
            rows.push(row)
            row = []
            field = ''
            i++
            continue
        }
        field += ch
        i++
    }
    if (field.length > 0 || row.length > 0) {
        row.push(field)
        rows.push(row)
    }
    return rows
}

export async function exportApplicationsCSV() {
    try {
        const apps = await prisma.applications.findMany({
            orderBy: { date_applied: 'desc' },
        })

        const header = CSV_COLUMNS.join(',')
        const lines = apps.map((app) =>
            CSV_COLUMNS.map((col) => csvEscape((app as any)[col])).join(',')
        )

        const csv = [header, ...lines].join('\n') + '\n'
        return { success: true, csv, count: apps.length }
    } catch (error: any) {
        return { success: false, error: error.message }
    }
}

export async function importApplicationsCSV(csvText: string) {
    // What the finished chunks stored. A database error returns it too: on a second try
    // those rows are skipped duplicates, so their warnings could not be told again.
    let added = 0
    let skipped = 0
    let linked = 0
    const errors: string[] = []
    const warnings: string[] = []
    let chunkRow = 2    // the file's row number where the current chunk starts
    try {
        const rows = parseCSV(csvText).map((cells, i) => ({ cells, num: i + 1 }))
            .filter(({ cells }) => !(cells.length === 1 && cells[0] === ''))
        if (rows.length === 0) {
            return { success: false, error: 'CSV is empty' }
        }

        const header = rows[0].cells.map((h) => h.trim())
        const dataRows = rows.slice(1)

        const required = ['company_name', 'job_title', 'date_applied']
        for (const r of required) {
            if (!header.includes(r)) {
                return { success: false, error: `Missing required column: ${r}` }
            }
        }

        const colIndex = (name: string) => header.indexOf(name)
        const statusSet = new Set<string>(STATUSES as readonly string[])

        // Each added row whose URL is exactly one stored, unlinked posting is linked to it
        // (#321): one lookup for the whole import. A posting links once, so a second row with
        // the same URL stays unlinked.
        const urlCol = colIndex('application_url')
        const byUrl = await postingsByUrl(prisma, urlCol === -1 ? [] : dataRows.map(({ cells }) => cells[urlCol]?.trim()))

        const CHUNK = 100

        for (let start = 0; start < dataRows.length; start += CHUNK) {
            const batch = dataRows.slice(start, start + CHUNK)
            chunkRow = batch[0].num

            const r = await prisma.$transaction(async (tx) => {
                let a = 0
                let s = 0
                let l = 0
                const e: string[] = []
                const w: string[] = []
                const keys = new Set((await tx.applications.findMany({ select: { company_name: true, job_title: true } })).map(duplicateKey))

                for (const { cells: row, num: rowNum } of batch) {
                    const get = (col: string) => {
                        const idx = colIndex(col)
                        if (idx === -1) return ''
                        let v = (row[idx] ?? '').trim()
                        // Reverse csvEscape's guard: strip a single leading `'` only when the
                        // rest of the value also starts with a formula-lead char or another `'`
                        // — the exact inverse of the export-side prepend above, so a value that
                        // never went through csvEscape (e.g. "O'Brien", no guard char following
                        // the `'`) is left untouched, while a guarded value (including one whose
                        // original first char was itself `'`) round-trips exactly.
                        if (v[0] === "'" && /^['=+\-@\t\r]/.test(v.slice(1))) v = v.slice(1)
                        return v
                    }

                    const company_name = get('company_name')
                    const job_title = get('job_title')
                    const date_applied = get('date_applied')

                    if (!company_name || !job_title || !date_applied) {
                        e.push(`Row ${rowNum}: missing required field`)
                        continue
                    }
                    // Refused, not converted: 8/1/2026 does not say which number is the day.
                    if (!isDay(date_applied)) {
                        e.push(`Row ${rowNum}: date_applied "${date_applied}" is not a YYYY-MM-DD date`)
                        continue
                    }

                    const key = duplicateKey({ company_name, job_title })
                    if (keys.has(key)) {
                        s++
                        continue
                    }
                    keys.add(key)

                    const rawStatus = get('status') || 'Applied'
                    const known = statusSet.has(rawStatus)
                    if (!known) w.push(`Row ${rowNum}: status "${rawStatus}" is unknown, imported as Applied`)
                    const status = known ? rawStatus : 'Applied'
                    // Category is free-form (the user's own vocabulary) — keep whatever
                    // the CSV supplies, defaulting only when blank.
                    const category = (get('category') || '').trim() || CATEGORY_FALLBACK

                    const created = await tx.applications.create({
                        data: {
                            company_name,
                            job_title,
                            date_applied,
                            category,
                            status,
                            application_url: get('application_url') || '',
                            notes: get('notes') || '',
                            last_updated: new Date().toISOString(),
                        },
                    })
                    await writeInitialHistory(tx, created)
                    await tx.audit_log.create({ data: applicationAudit('web', 'add', created.id, created) })
                    a++
                    const url = urlIdentity(created.application_url)
                    const jobId = url === null ? undefined : byUrl.get(url)
                    if (jobId !== undefined) {
                        byUrl.delete(url!)
                        // The lookup predates this chunk: a posting linked since stays with
                        // its application and the row is added unlinked. linkPosting refuses
                        // before it writes, so the chunk goes on.
                        try {
                            await linkPosting(tx, created.id, jobId, 'web')
                            l++
                        } catch (error) {
                            if (!(error instanceof Refusal)) throw error
                        }
                    }
                }

                return { a, s, l, e, w }
            }, { timeout: 15_000 })

            added += r.a
            skipped += r.s
            linked += r.l
            errors.push(...r.e)
            warnings.push(...r.w)
        }

        return { success: true, added, linked, skipped, errors, warnings }
    } catch (error) {
        // The driver's text can name the database path: the server log only.
        console.error('CSV import stopped:', error)
        return {
            success: false, added, linked, skipped, errors, warnings,
            error: `The import stopped on a database error. Applications added before it: ${added}. ` +
                `Nothing from row ${chunkRow} on was imported; import the same file again to add the rest.`,
        }
    }
}
