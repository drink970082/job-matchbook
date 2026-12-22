import { expect, type Page, test } from '@playwright/test'
import { answerBoardCheck, seed } from './helpers/seed.mjs'

test.beforeEach(async () => {
    await seed()
})

// The stand-in for the worker daemon: answer the open check of one board.
async function checked(page: Page, slug: string, reason: string | null) {
    await expect(page.getByRole('status')).toContainText('Checking the board')
    await answerBoardCheck(slug, reason)
}
const add = async (page: Page, slug: string) => {
    await page.getByLabel('Careers or job URL').fill(`https://jobs.lever.co/${slug}`)
    await page.getByRole('button', { name: 'Add board' }).click()
}
const row = (page: Page, name: string) => page.locator('tr', { hasText: name })
const remove = async (page: Page, name: string) => {
    page.once('dialog', (d) => d.accept())
    await page.getByRole('button', { name: `Remove ${name}` }).click()
    await expect(row(page, name)).toHaveCount(0)
}

test('Sources adds a checked board, removes it after a confirm, and Activity puts it back', async ({ page }) => {
    await page.goto('/sources')
    await expect(row(page, 'Acme Robotics')).toBeVisible()
    await expect(page.getByText('Unresolved feed listings')).toHaveCount(0)

    await page.getByLabel('Careers or job URL').fill('https://www.acme.com/about')
    await expect(page.getByText(/needs a custom recipe/)).toBeVisible()
    await page.getByLabel('Careers or job URL').fill('https://careers.acme.com/')
    await expect(page.getByText(/may be a Phenom board/)).toBeVisible()
    await add(page, 'hooli-labs')
    await expect(page.getByLabel('Company name')).toHaveValue('Hooli Labs')
    await checked(page, 'hooli-labs', null)
    await expect(row(page, 'Hooli Labs')).toContainText('Never fetched')

    await remove(page, 'Hooli Labs')
    await page.getByRole('button', { name: 'Put back' }).click()
    await expect(row(page, 'Hooli Labs')).toBeVisible()
    await remove(page, 'Hooli Labs')

    // Not a tab (#448): Settings links to it.
    const tabs = page.getByRole('navigation')
    await expect(tabs.getByRole('link', { name: 'Activity' })).toHaveCount(0)
    await tabs.getByRole('link', { name: 'Settings' }).click()
    await page.getByRole('link', { name: 'Activity', exact: true }).click()
    await expect(page).toHaveURL(/\/activity$/)
    await expect(page.getByText('Added board Hooli Labs')).toHaveCount(2)
    // Seeded with no audit row: on the Applications page only.
    await expect(page.getByText(/Wayne Enterprises/)).toHaveCount(0)
    await expect(page.getByText('Last pass', { exact: true })).toBeVisible()
    await expect(page.getByText('In progress', { exact: true })).toBeVisible()
    await expect(page.getByText('Intake funnel')).toBeVisible()

    await page.getByRole('button', { name: 'Put back: Removed board Hooli Labs' }).first().click()
    await expect(page.getByText('Added board Hooli Labs')).toHaveCount(3)
    await expect(page.getByRole('button', { name: /^Put back:/ })).toHaveCount(0)
    await page.goto('/sources')
    await expect(row(page, 'Hooli Labs')).toBeVisible()
})

// #558: checked first, as over MCP; the user can take a refused board or address anyway.
test('a refused board is added only with Add anyway, and an address change is checked too', async ({ page }) => {
    await page.goto('/sources')
    await add(page, 'pied-piper')
    await checked(page, 'pied-piper', 'board not found (HTTP 404)')
    await expect(page.getByText('Not added: board not found (HTTP 404).')).toBeVisible()
    await expect(row(page, 'Pied Piper')).toHaveCount(0)
    await page.getByRole('button', { name: 'Add anyway' }).click()
    await expect(row(page, 'Pied Piper')).toBeVisible()

    await page.getByRole('button', { name: 'Edit Pied Piper' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Name', { exact: true }).fill('Pied Piper Inc')
    await dialog.getByLabel('New address, if the company moved').fill('https://jobs.ashbyhq.com/piedpiper')
    await expect(dialog.getByText(/Postings already stored stay/)).toBeVisible()
    await dialog.getByRole('button', { name: 'Save' }).click()
    await checked(page, 'piedpiper', null)
    await expect(dialog).toHaveCount(0)
    await expect(row(page, 'Pied Piper Inc')).toContainText('ashby')

    await page.goto('/activity')
    await expect(page.getByText('Renamed board Pied Piper to Pied Piper Inc: lever/pied-piper -> ashby/piedpiper')).toBeVisible()
})

// #585: one check after another; every line gets its result.
test('Sources adds several pasted boards in turn and reports every line', async ({ page }) => {
    await page.goto('/sources')
    await page.getByText('Add several boards').click()
    await page.getByLabel('URLs to add, one per line').fill(['https://jobs.lever.co/initech', 'Initech',
        'https://jobs.lever.co/globex', 'https://jobs.lever.co/vandelay', 'https://jobs.lever.co/initech/42'].join('\n'))
    await page.getByRole('button', { name: 'Add boards' }).click()
    const results = page.getByRole('list', { name: 'Results' })
    // The stand-in worker answers each check once the page has asked for it.
    const answer = (slug: string, reason: string | null, shows: string) =>
        expect(async () => {
            await answerBoardCheck(slug, reason)
            await expect(results).toContainText(shows, { timeout: 2000 })
        }).toPass({ timeout: 20_000 })
    await answer('initech', null, 'Added: Initech: fetched on the next worker pass')
    await answer('vandelay', 'board not found (HTTP 404)', 'Not added: board not found (HTTP 404)')
    await expect(results.getByRole('listitem')).toHaveText([
        'https://jobs.lever.co/initech - Added: Initech: fetched on the next worker pass',
        'Initech - Not added: not a URL: give a careers or job address that starts with https://',
        'https://jobs.lever.co/globex - Already watched: lever/globex',
        'https://jobs.lever.co/vandelay - Not added: board not found (HTTP 404)',
        'https://jobs.lever.co/initech/42 - Same board as an earlier line: https://jobs.lever.co/initech',
    ])
    await expect(row(page, 'Initech')).toContainText('Never fetched')
    await expect(row(page, 'Vandelay')).toHaveCount(0)
})
