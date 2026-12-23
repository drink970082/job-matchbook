import { expect, test } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { DATABASE_URL } from './helpers/db-path.mjs'
import { seed } from './helpers/seed.mjs'

// The add and edit forms against a real database (#462, #473, #474): another writer (the AI
// client over MCP) is a direct write here.
const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } })

test.beforeEach(async () => {
    await seed()
    await prisma.applications.create({ data: { company_name: 'Umbra Labs', job_title: 'Engineer', date_applied: '2026-01-10', category: 'SWE',
        status: 'Applied', notes: 'first\r\nsecond', last_updated: '2026-01-10T00:00:00.000Z',
        status_history: { create: [{ status: 'Applied', timestamp: '2026-01-10T00:00:00.000Z' }, { status: 'Rejected', timestamp: '2026-01-05T12:00:00.000Z' }] } } })
})
test.afterAll(() => prisma.$disconnect())

const stored = () => prisma.applications.findFirstOrThrow({ where: { company_name: { startsWith: 'Umbra' } } })

test('a notes edit made over newer notes is refused and keeps the typed text; the next edit starts from them', async ({ page }) => {
    await page.goto('/applications')
    await page.locator('tr', { hasText: 'Umbra Labs' }).getByRole('button', { name: 'Details' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Edit' }).click()
    await prisma.applications.update({ where: { id: (await stored()).id }, data: { notes: 'first\r\nsecond\n\nfrom the client' } })

    await dialog.getByPlaceholder('Notes...').fill('mine')
    await dialog.getByPlaceholder('Job Title').fill('Engineer II')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText(/The notes changed since you started this edit/)).toBeVisible()
    await expect(dialog.getByPlaceholder('Notes...')).toHaveValue('mine')
    await expect(dialog.getByPlaceholder('Job Title')).toHaveValue('Engineer II')
    expect(await stored()).toMatchObject({ job_title: 'Engineer', notes: 'first\r\nsecond\n\nfrom the client' })

    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await dialog.getByRole('button', { name: 'Edit' }).click()
    await expect(dialog.getByPlaceholder('Notes...')).toHaveValue('first\nsecond\n\nfrom the client')
    await dialog.getByPlaceholder('Notes...').fill('merged')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog.getByRole('button', { name: 'Edit' })).toBeVisible()
    expect(await stored()).toMatchObject({ job_title: 'Engineer', notes: 'merged' })
})

test('an application in a category that is not configured can be filtered, and edited without losing it', async ({ page }) => {
    await prisma.applications.update({ where: { id: (await stored()).id }, data: { category: 'Private Equity' } })
    await page.goto('/applications')
    const filter = page.getByRole('combobox').filter({ hasText: /All Category|Private Equity/ }).first()
    await filter.click()
    await expect(page.getByRole('option')).toHaveText(['All Category', 'SWE', 'Quant', 'Data', 'Others', 'Private Equity'])
    await page.getByRole('option', { name: 'Private Equity' }).click()
    const row = page.locator('tr', { hasText: 'Umbra Labs' })
    await expect(page.locator('tbody tr')).toHaveCount(1)
    await row.getByRole('button', { name: 'Details' }).click()
    const dialog = page.getByRole('dialog')
    const edit = dialog.getByRole('button', { name: 'Edit' })
    const save = async () => { await dialog.getByRole('button', { name: 'Save' }).click(); await expect(edit).toBeVisible() }
    await edit.click()
    await expect(dialog.getByLabel('Category')).toHaveValue('Private Equity')
    await dialog.getByPlaceholder('Job Title').fill('Engineer II')
    await save()
    expect(await stored()).toMatchObject({ job_title: 'Engineer II', category: 'Private Equity' })

    // Its last application leaves the category: the filter still says what it filters by.
    await edit.click()
    await dialog.getByLabel('Category').selectOption('SWE')
    await save()
    await page.keyboard.press('Escape')
    await expect(page.getByText('No results.')).toBeVisible()
    await expect(filter).toHaveText('Private Equity')
    await filter.click()
    await page.getByRole('option', { name: 'All Category' }).click()
    await expect(row).toContainText('SWE')
    await filter.click()
    await expect(page.getByRole('option', { name: 'Private Equity' })).toHaveCount(0)
})

test('correcting the date applied makes the rejection after it current; a later date is refused', async ({ page }) => {
    await page.goto('/applications')
    const row = page.locator('tr', { hasText: 'Umbra Labs' })
    await row.getByRole('button', { name: 'Details' }).click()
    const dialog = page.getByRole('dialog')
    const saveDate = async (day: string) => {
        await dialog.getByLabel('Date applied').fill(day)
        await dialog.getByRole('button', { name: 'Save' }).click()
    }
    await dialog.getByRole('button', { name: 'Edit' }).click()
    await saveDate('2026-01-08')
    await expect(page.getByText('The date applied cannot be later than the next status: Rejected on 2026-01-05')).toBeVisible()
    await expect(dialog.getByLabel('Date applied')).toHaveValue('2026-01-08')
    await saveDate('2026-01-02')
    await expect(dialog.getByRole('button', { name: 'Edit' })).toBeVisible()
    expect(await stored()).toMatchObject({ date_applied: '2026-01-02', status: 'Rejected' })
    await page.keyboard.press('Escape')
    await expect(row).toContainText('Rejected')
})

test('a refused add keeps the form; the add that is made clears it', async ({ page }) => {
    await page.goto('/applications')
    const company = page.getByPlaceholder('Company Name')
    await company.fill('Umbra Labs')
    await page.getByPlaceholder('Job Title', { exact: true }).fill('engineer')
    await page.getByPlaceholder('Optional notes...').fill('typed')
    await page.getByRole('button', { name: 'Add Application' }).click()
    await expect(page.getByText(/already exists/)).toBeVisible()
    await expect(company).toHaveValue('Umbra Labs')
    await expect(page.getByPlaceholder('Optional notes...')).toHaveValue('typed')
    await company.fill('Nimbus Works')
    await page.getByRole('button', { name: 'Add Application' }).click()
    await expect(company).toHaveValue('')
    expect(await prisma.applications.findFirstOrThrow({ where: { company_name: 'Nimbus Works' } })).toMatchObject({ notes: 'typed' })
})

// --- a write that fails or is never answered (#464), against the real Next build -------------

const UNSURE = /No answer from the server, so the change may not have been saved/

test('an add that a navigation drops gives the form back with its text; the retry adds it once', async ({ page }) => {
    await page.route('**/applications', async (route) => { // slow server actions
        if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 400))
        await route.continue()
    })
    await page.goto('/applications')
    const company = page.getByPlaceholder('Company Name')
    const add = page.getByRole('button', { name: 'Add Application' })
    const fill = async (name: string) => {
        await company.fill(name)
        await page.getByPlaceholder('Job Title', { exact: true }).fill('Engineer')
        await page.getByPlaceholder('Optional notes...').fill('typed')
        await add.click()
    }
    await fill('Nimbus Works')
    await expect(company).toHaveValue('')
    await fill('Cirrus Works') // queued behind the page's reads after the first add
    await page.getByRole('link', { name: 'Applications', exact: true }).click()
    await expect(add).toBeDisabled()
    await expect(page.getByText(UNSURE)).toBeVisible({ timeout: 15_000 })
    await expect(company).toHaveValue('Cirrus Works')
    await expect(page.getByPlaceholder('Optional notes...')).toHaveValue('typed')
    await expect(add).toBeEnabled()
    await add.click()
    await expect(company).toHaveValue('')
    expect(await prisma.applications.count({ where: { company_name: 'Cirrus Works' } })).toBe(1)
})

test('an edit whose answer is lost keeps the form and can be saved again; one the server fails is not saved', async ({ page }) => {
    await page.goto('/applications')
    await page.locator('tr', { hasText: 'Umbra Labs' }).getByRole('button', { name: 'Details' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Edit' }).click()
    const notes = dialog.getByPlaceholder('Notes...')
    await notes.fill('mine')
    let lost = 0
    await page.route('**/applications', async (route) => { // the first write reaches the server; its answer does not come back
        if (route.request().method() !== 'POST' || lost++) return route.continue()
        await route.fetch()
        await route.abort()
    })
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText(UNSURE)).toBeVisible()
    await expect(notes).toHaveValue('mine')
    expect(await stored()).toMatchObject({ notes: 'mine' })
    await notes.fill('first\nsecond') // put back: still sent, because the first save may be stored, as it is
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog.getByRole('button', { name: 'Edit' })).toBeVisible()
    expect(await stored()).toMatchObject({ notes: 'first\nsecond' })

    await dialog.getByRole('button', { name: 'Edit' }).click()
    await dialog.getByPlaceholder('Job Title').fill('Engineer II')
    await prisma.$executeRawUnsafe(`CREATE TRIGGER no_update BEFORE UPDATE ON applications BEGIN SELECT RAISE(ABORT, 'raw driver text'); END`)
    try {
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(page.getByText('The change could not be saved')).toBeVisible()
        await expect(dialog.getByPlaceholder('Job Title')).toHaveValue('Engineer II')
        await expect(page.getByText(/raw driver text|\.db|Invalid .prisma/)).toHaveCount(0)
    } finally {
        await prisma.$executeRawUnsafe('DROP TRIGGER no_update')
    }
    expect(await stored()).toMatchObject({ job_title: 'Engineer', notes: 'first\nsecond' })
})

test('the largest CSV the dialog sends is one the server takes; one character more is refused by its size', async ({ page }) => {
    await page.goto('/applications')
    await page.getByRole('button', { name: 'Import CSV' }).click()
    const dialog = page.getByRole('dialog')
    const head = 'company_name,job_title,date_applied,notes\nStratus Works,Engineer,2026-01-05,'
    const csv = (chars: number) => head + 'x'.repeat(chars - JSON.stringify([head]).length)
    const run = async (text: string) => {
        await dialog.locator('input[type=file]').setInputFiles({ name: 'apps.csv', mimeType: 'text/csv', buffer: Buffer.from(text) })
        await dialog.getByRole('button', { name: 'Import' }).click()
    }
    await run(csv(1024 * 1024 + 1))
    await expect(dialog.getByText(/The file is too large: one import takes up to 1 MB/)).toBeVisible()
    await run(csv(1024 * 1024))
    await expect(dialog).toBeHidden()
    expect(await prisma.applications.count({ where: { company_name: 'Stratus Works' } })).toBe(1)
})

test('deleting the only row of the last page shows the page before it', async ({ page }) => {
    await prisma.applications.createMany({ data: Array.from({ length: 9 }, (_, i) => ({ company_name: `Fleet ${i}`, job_title: 'Engineer',
        date_applied: '2026-01-05', category: 'SWE', status: 'Applied', last_updated: '2026-01-05T00:00:00.000Z' })) })
    await page.goto('/applications')
    await page.getByRole('button', { name: 'Next page' }).click()
    await expect(page.getByText('Showing 11\u201311 of 11')).toBeVisible()
    page.on('dialog', (d) => d.accept())
    await page.locator('tr', { hasText: 'Wayne Enterprises' }).getByTitle('Delete').click()
    await expect(page.getByText('Showing 1\u201310 of 10')).toBeVisible()
    await expect(page.locator('tr', { hasText: 'Umbra Labs' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Page 1', exact: true })).toHaveAttribute('aria-current', 'page')
})

test('a page just opened reads its rows once; Back shows what was written since', async ({ page }) => {
    let calls = 0
    page.on('request', (r) => { if (r.method() === 'POST') calls++ })
    await page.goto('/applications')
    await expect(page.locator('tr', { hasText: 'Umbra Labs' })).toBeVisible()
    await page.waitForTimeout(1000) // longer than the filters' delay
    expect(calls).toBe(0)
    const total = page.getByText('Total', { exact: true }).locator('..')
    await expect(total).toHaveText('Total2')
    await page.getByPlaceholder('Company Name').fill('Nimbus Works')
    await page.getByPlaceholder('Job Title', { exact: true }).fill('Engineer')
    await page.getByRole('button', { name: 'Add Application' }).click()
    await expect(page.locator('tr', { hasText: 'Nimbus Works' })).toBeVisible()
    await page.getByRole('navigation').getByRole('link', { name: 'Companies' }).click()
    await expect(page).toHaveURL(/companies/)
    await expect(total).toHaveCount(0)
    await page.goBack()
    await expect(page.locator('tr', { hasText: 'Nimbus Works' })).toBeVisible()
    await expect(total).toHaveText('Total3')
})

test('a double click on Next goes two pages on', async ({ page }) => {
    await prisma.applications.createMany({ data: Array.from({ length: 33 }, (_, i) => ({ company_name: `Fleet ${i}`, job_title: 'Engineer',
        date_applied: '2026-01-01', category: 'SWE', status: 'Applied', last_updated: '2026-01-01T00:00:00.000Z' })) })
    await page.goto('/applications')
    await page.route('**/applications', async (route) => { // slow server actions
        if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 300))
        await route.continue()
    })
    await page.getByRole('button', { name: 'Next page' }).dblclick()
    await expect(page.getByRole('button', { name: 'Page 3', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByText('Showing 1\u201310 of 35')).toBeVisible()
    await expect(page.getByText('Showing 21\u201330 of 35')).toBeVisible()
})
