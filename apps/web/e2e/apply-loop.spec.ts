import { expect, test } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { DATABASE_URL } from './helpers/db-path.mjs'
import { addOverride, closePosting, seed } from './helpers/seed.mjs'

// Recorded by hand, not linked: the same job as the seeded Acme posting (#241).
async function seedUnlinkedApplication() {
    const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } })
    await prisma.applications.create({ data: { company_name: 'ACME Robotics, Inc.', job_title: 'Backend engineer',
        date_applied: '2026-01-05', category: 'SWE', status: 'Applied', last_updated: '2026-01-05T00:00:00.000Z' } })
    await prisma.$disconnect()
}

test.beforeEach(async () => {
    await seed()
})

test('marking a posting applied removes it from the list and adds it to Applications', async ({ page }) => {
    await page.goto('/jobs')
    await page.locator('tr', { hasText: 'Acme Robotics' }).getByRole('button', { name: /^Mark applied/ }).click()
    // Confirm in the category dialog (defaults to the first category).
    await page.getByRole('dialog').getByRole('button', { name: 'Mark Applied' }).click()
    await expect(page.locator('tr', { hasText: 'Acme Robotics' })).toHaveCount(0)

    await page.getByRole('link', { name: 'Applications' }).click()
    await page.getByPlaceholder(/Search companies/i).fill('Acme Robotics')
    await expect(page.locator('tr', { hasText: 'Acme Robotics' })).toHaveCount(1)
})

test('an application still being written when Applications opens appears there without a reload', async ({ page }) => {
    // First the request is held until that page is shown, then about as long as the page takes to open.
    for (const [company, held] of [['Acme Robotics', true], ['Initech Cloud', false]] as const) {
        await page.goto('/jobs')
        if (!held) await page.getByLabel('State').selectOption('cut')
        await page.locator('tr', { hasText: company }).getByRole('button', { name: /^Mark applied/ }).click()
        let release = () => {}
        const wait = new Promise<void>((resolve) => { release = resolve })
        await page.route('**/jobs', async (route) => {
            if (route.request().method() === 'POST') await (held ? wait : new Promise((r) => setTimeout(r, 600)))
            await route.continue()
        })
        await page.getByRole('dialog').getByRole('button', { name: 'Mark Applied' }).click()
        await page.keyboard.press('Escape')    // closes the dialog; the write goes on
        await page.getByRole('link', { name: 'Applications', exact: true }).click()
        const row = page.locator('tr', { hasText: company })
        await expect(page.getByPlaceholder(/Search companies/i)).toBeVisible()
        if (held) {
            await page.waitForTimeout(700)
            await expect(row).toHaveCount(0)
            release()
        }
        await expect(row).toBeVisible()
        await expect(page.getByText('Total', { exact: true }).locator('..')).toHaveText(held ? 'Total2' : 'Total3')
        await page.unroute('**/jobs')
    }
})

test('a posting that closed after the list loaded can still be marked applied', async ({ page }) => {
    await page.goto('/jobs')
    const row = page.locator('tr', { hasText: 'Acme Robotics' })
    await expect(row).toBeVisible()
    await closePosting('Acme Robotics')
    await row.getByRole('button', { name: /^Mark applied/ }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Mark Applied' }).click()
    await expect(page.getByText('Marked as applied')).toBeVisible()
    await page.getByLabel('State').selectOption('closed')
    await expect(page.locator('tr', { hasText: 'Umbrella Labs' })).toBeVisible()
    await expect(row).toHaveCount(0)
})

test('marking the last row of the last page applied steps back to the page before it', async ({ page }) => {
    for (let i = 1; i <= 5; i++) await addOverride(`Older Synthetic Company 0${i}`, 'cut')   // 26 in progress: a page and one row
    await page.goto('/jobs')
    await page.getByLabel('State').selectOption('in_progress')
    await expect(page.getByText(/1.25 of 26/)).toBeVisible()
    await page.getByRole('button', { name: 'Page 2' }).click()
    await expect(page.locator('tbody tr')).toHaveCount(1)
    const last = page.locator('tr', { hasText: 'Older Synthetic Company 30' })

    // From the detail view, which opens the same dialog.
    await last.getByTitle('View JD').click()
    await page.getByRole('dialog').getByRole('button', { name: 'Mark Applied' }).click()
    await expect(page.getByRole('dialog')).toContainText('Older Synthetic Company 30')
    await page.getByRole('dialog').getByRole('button', { name: 'Mark Applied' }).click()

    await expect(page.getByText(/1.25 of 25/)).toBeVisible()
    await expect(page.locator('tbody tr')).toHaveCount(25)
    await expect(last).toHaveCount(0)
    await expect(page.getByLabel('State')).toHaveValue('in_progress')
})

test('a posting already applied to by hand links to that application from Mark applied', async ({ page }) => {
    await seedUnlinkedApplication()
    await page.goto('/jobs')
    const row = page.locator('tr', { hasText: 'Acme Robotics' })
    await expect(row.getByText(/You may have applied already \(application #\d+\)/)).toBeVisible()
    await row.getByRole('button', { name: /^Mark applied/ }).click()
    await page.getByRole('dialog').getByRole('button', { name: /^Link to application #/ }).click()
    await expect(row).toHaveCount(0)

    await page.getByRole('link', { name: 'Applications' }).click()
    await page.getByPlaceholder(/Search companies/i).fill('Acme Robotics')
    await expect(page.locator('tr', { hasText: 'ACME Robotics' })).toHaveCount(1)
})

test('Applications lists the postings an unlinked application may belong to; one click links', async ({ page }) => {
    await seedUnlinkedApplication()
    await page.goto('/applications')
    const row = page.locator('tr', { hasText: 'ACME Robotics' })
    await expect(row.getByRole('button', { name: /^Link to a posting/ })).toBeVisible()
    await page.getByRole('button', { name: 'Link postings' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText(/Same company and title/)).toBeVisible()
    await dialog.getByRole('button', { name: /^Link ACME Robotics, Inc/ }).click()
    await expect(dialog).toHaveCount(0)
    await expect(row.getByRole('button', { name: /^Link to a posting/ })).toHaveCount(0)
    await page.goto('/jobs')
    await expect(page.locator('tr', { hasText: 'Acme Robotics' })).toHaveCount(0)
})
