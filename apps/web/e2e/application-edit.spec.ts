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
