import { expect, test } from '@playwright/test'
import { answerBoardCheck, seed } from './helpers/seed.mjs'

test.beforeEach(async () => {
    await seed()
})

test('Sources adds a board from a careers URL and removes one after a confirm', async ({ page }) => {
    await page.goto('/sources')
    await expect(page.locator('tr', { hasText: 'Acme Robotics' })).toBeVisible()
    await expect(page.getByText('Unresolved feed listings')).toHaveCount(0)

    await page.getByLabel('Careers or job URL').fill('https://www.acme.com/careers')
    await expect(page.getByText(/needs a custom recipe/)).toBeVisible()
    await page.getByLabel('Careers or job URL').fill('https://jobs.lever.co/hooli-labs')
    await expect(page.getByLabel('Company name')).toHaveValue('Hooli Labs')
    await page.getByRole('button', { name: 'Add board' }).click()
    await expect(page.locator('tr', { hasText: 'Hooli Labs' })).toContainText('Checking the board...')

    page.once('dialog', (d) => d.accept())
    await page.getByRole('button', { name: 'Remove Hooli Labs' }).click()
    await expect(page.locator('tr', { hasText: 'Hooli Labs' })).toHaveCount(0)

    // Not a tab (#448): Settings links to it.
    const tabs = page.getByRole('navigation')
    await expect(tabs.getByRole('link', { name: 'Activity' })).toHaveCount(0)
    await tabs.getByRole('link', { name: 'Settings' }).click()
    await page.getByRole('link', { name: 'Activity', exact: true }).click()
    await expect(page).toHaveURL(/\/activity$/)
    await expect(page.getByText('Added board Hooli Labs')).toBeVisible()
    await expect(page.getByText('Removed board Hooli Labs')).toBeVisible()
    // Seeded with no audit row: on the Applications page only.
    await expect(page.getByText(/Wayne Enterprises/)).toHaveCount(0)
    await expect(page.getByText('Last pass', { exact: true })).toBeVisible()
    await expect(page.getByText('In progress', { exact: true })).toBeVisible()
    await expect(page.getByText('Intake funnel')).toBeVisible()
})

// #415: the add is immediate; the worker's answer comes to the row by itself, in every tab.
test('a board added in Sources shows what the worker found, and a refused one offers its removal', async ({ page, context }) => {
    await page.goto('/sources')
    const row = (p: typeof page, name: string) => p.locator('tr', { hasText: name })
    for (const name of ['Hooli Labs', 'Pied Piper']) {
        await page.getByLabel('Careers or job URL').fill(`https://jobs.lever.co/${name.toLowerCase().replace(' ', '-')}`)
        await page.getByRole('button', { name: 'Add board' }).click()
        await expect(row(page, name)).toContainText('Checking the board...')
    }
    const other = await context.newPage()
    await other.goto('/sources')
    await expect(row(other, 'Pied Piper')).toContainText('Checking the board...')

    await answerBoardCheck('hooli-labs', null)
    await expect(row(page, 'Hooli Labs')).toContainText('Lists postings')
    await expect(row(page, 'Pied Piper')).toContainText('Checking the board...')
    await answerBoardCheck('pied-piper', 'board not found (HTTP 404): check the slug, or the company moved ATS')
    for (const p of [page, other]) {
        await expect(row(p, 'Pied Piper')).toContainText('Board check: board not found (HTTP 404)')
    }

    page.once('dialog', (d) => d.accept())
    await row(page, 'Pied Piper').getByRole('button', { name: 'Remove board' }).click()
    await expect(row(page, 'Pied Piper')).toHaveCount(0)
    await page.getByLabel('Careers or job URL').fill('https://jobs.lever.co/pied-piper')
    await page.getByRole('button', { name: 'Add board' }).click()
    await expect(row(page, 'Pied Piper')).toContainText('Checking the board...') // not the older answer
})
