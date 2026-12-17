import { expect, test } from '@playwright/test'
import { addOverride, seed, setDescription } from './helpers/seed.mjs'

test.beforeEach(async () => {
    await seed()
})

test('the Jobs page lists the remaining set by default, as job-board rows', async ({ page }) => {
    await page.goto('/jobs')
    await expect(page.getByText(/A posting still waiting for triage is in progress/)).toBeVisible()
    await expect(page.getByLabel('State')).toHaveValue('kept')
    const acme = page.locator('tr', { hasText: 'Acme Robotics' })
    await expect(acme).toBeVisible()
    await expect(acme.getByTitle('2025-12-30')).toHaveText(/^\d+d ago$/)
    await expect(acme.getByRole('link', { name: 'Apply: Backend Engineer' })).toHaveAttribute('href', 'https://acme.example/jobs/1')
    // Stored long ago and not seen since: the row says so (#481).
    await expect(acme).toContainText(/Last seen \d+d ago/)
    for (const hidden of ['Globex Analytics', 'Recent Synthetic Systems', 'Initech Cloud', 'Umbrella Labs', 'Older Synthetic Company 01']) {
        await expect(page.getByText(hidden)).toHaveCount(0)
    }
    await expect(page.getByRole('tab')).toHaveCount(0)

    // View JD opens the full description; Escape gives the focus back to its button.
    await acme.getByTitle('View JD').click()
    await expect(page.getByRole('dialog')).toContainText('Backend Engineer')
    await page.keyboard.press('Escape')
    await expect(acme.getByTitle('View JD')).toBeFocused()

    // Not interested hides the row; Undo brings it back.
    await acme.getByRole('button', { name: /^Not interested/ }).click()
    await expect(page.locator('tr', { hasText: 'Acme Robotics' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(page.locator('tr', { hasText: 'Acme Robotics' })).toBeVisible()

    // Search in JD reaches description text.
    const search = page.getByPlaceholder(/search companies, roles, or locations/i)
    await search.fill('platform team')
    await expect(page.getByText('No postings match these filters.')).toBeVisible()
    await page.getByLabel('Search in JD').check()
    await expect(page.locator('tr', { hasText: 'Acme Robotics' })).toBeVisible()
})

test('Undo restores an earlier override instead of deleting it', async ({ page }) => {
    await addOverride('Globex Analytics', 'kept')   // an MCP rescue of Globex from its triage cut

    await page.goto('/jobs')
    const row = page.locator('tr', { hasText: 'Globex Analytics' })
    await row.getByRole('button', { name: /^Not interested/ }).click()
    await expect(row).toHaveCount(0)
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(page.locator('tr', { hasText: 'Globex Analytics' })).toBeVisible()
})

test('a kept override rescues a requirements cut into the kept list', async ({ page }) => {
    await addOverride('Initech Cloud', 'kept')   // an MCP rescue of a posting the requirements stage cut

    await page.goto('/jobs')
    await expect(page.locator('tr', { hasText: 'Initech Cloud' })).toBeVisible()
})

test('the state filter lists every state; a cut shows its reason; Rescue and Undo', async ({ page }) => {
    await page.goto('/jobs')
    const state = page.getByLabel('State')

    // In progress: the 31 postings triage has not judged, the 30 older rows among them.
    await state.selectOption('in_progress')
    await expect(page.locator('tr', { hasText: 'Older Synthetic Company 01' })).toBeVisible()
    await expect(page.locator('tr', { hasText: 'Acme Robotics' })).toHaveCount(0)
    await expect(page.getByText(/of 31/)).toBeVisible()
    // None has a posted date: the age says first seen, and the order is by that day, not by id.
    await expect(page.locator('tbody tr').first()).toContainText(/Recent Synthetic Systems.*first seen \d+d ago/)

    await state.selectOption('closed')
    const umbrella = page.locator('tr', { hasText: 'Umbrella Labs' })
    await expect(umbrella).toBeVisible()
    await expect(umbrella.getByRole('button', { name: /^(Rescue|Not interested)/ })).toHaveCount(0)

    await state.selectOption('cut')
    const initech = page.locator('tr', { hasText: 'Initech Cloud' })
    await expect(initech).toContainText('Cut by the requirements stage: degree, requires a PhD')
    await expect(page.locator('tr', { hasText: 'Globex Analytics' })).toContainText('Cut by triage: preference_weak')

    // Rescue takes it out of the cuts; Undo puts it back.
    await initech.getByRole('button', { name: 'Rescue: Platform Engineer' }).click()
    await expect(initech).toHaveCount(0)
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(initech).toContainText('Cut by the requirements stage: degree')

    // Rescued, it is in the remaining set, the human's reason on it.
    await initech.getByRole('button', { name: 'Rescue: Platform Engineer' }).click()
    await expect(initech).toHaveCount(0)
    await state.selectOption('kept')
    await expect(page.locator('tr', { hasText: 'Initech Cloud' })).toContainText('Kept by you: Rescued')
})

test('rescuing your own cut of an unjudged posting puts it back in progress', async ({ page }) => {
    await page.goto('/jobs')
    const state = page.getByLabel('State')
    const row = page.locator('tr', { hasText: 'Recent Synthetic Systems' })
    await state.selectOption('in_progress')
    await page.getByPlaceholder(/search companies, roles, or locations/i).fill('Recent')
    await row.getByRole('button', { name: /^Not interested/ }).click()
    await expect(row).toHaveCount(0)
    await state.selectOption('cut')
    await row.getByRole('button', { name: /^Rescue/ }).click()
    await expect(page.getByText('Rescued: it is in progress, not judged yet')).toBeVisible()
    await expect(row).toHaveCount(0)
    await state.selectOption('in_progress')
    await expect(row).toBeVisible()
    await expect(row).not.toContainText('by you')
})

test('a description can be read and decided on by keyboard in the dialog, in a small window too', async ({ page }) => {
    await setDescription('Acme Robotics', `${'A long paragraph about the work. '.repeat(400)}THE END.`)
    await page.setViewportSize({ width: 390, height: 600 })
    await page.goto('/jobs')
    const row = page.locator('tr', { hasText: 'Acme Robotics' })
    await row.getByTitle('View JD').focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: /Acme Robotics . Backend Engineer/ })

    // It opens on the text, which the keyboard scrolls to its end; the actions stay in view.
    await expect(dialog.getByRole('region', { name: 'Posting details' })).toBeFocused()
    await page.keyboard.press('End')
    await expect.poll(() => dialog.getByRole('region').evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2)
    for (const name of ['Not interested', 'Mark Applied']) await expect(dialog.getByRole('button', { name })).toBeInViewport({ ratio: 1 })
    await expect(dialog.getByRole('button', { name: 'Rescue' })).toHaveCount(0)

    await dialog.getByRole('button', { name: 'Not interested' }).focus()
    await page.keyboard.press('Enter')
    await expect(dialog).toHaveCount(0)
    await expect(row).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Jobs list' })).toBeFocused()

    // The same dialog rescues it from the cuts.
    await page.getByLabel('State').selectOption('cut')
    await row.getByTitle('View JD').click()
    await dialog.getByRole('button', { name: 'Rescue' }).click()
    await expect(page.getByText('Rescued: it is in the kept list')).toBeVisible()
    await expect(row).toHaveCount(0)

    await page.getByLabel('State').selectOption('closed')
    await page.locator('tr', { hasText: 'Umbrella Labs' }).getByTitle('View JD').click()
    await expect(page.getByRole('dialog').getByRole('button', { name: /Rescue|Not interested/ })).toHaveCount(0)
})

test('a second cut from a stale tab keeps the first, and Rescue takes it back', async ({ page, context }) => {
    const stale = await context.newPage()
    for (const tab of [page, stale]) await tab.goto('/jobs')
    const acme = (tab: typeof page) => tab.locator('tr', { hasText: 'Acme Robotics' })
    await expect(acme(stale)).toBeVisible()
    await acme(page).getByRole('button', { name: /^Not interested/ }).click()
    await expect(page.getByText('Cut: not interested')).toBeVisible()
    await acme(stale).getByRole('button', { name: /^Not interested/ }).click()
    await expect(stale.getByText('Already cut')).toBeVisible()
    await expect(stale.getByRole('button', { name: 'Undo' })).toHaveCount(0)
    await stale.getByRole('button', { name: 'Rescue', exact: true }).click()
    await expect(stale.getByText('Rescued: it is in the kept list')).toBeVisible()
    await expect(acme(stale)).toBeVisible()
})

test('the dialog of a rescued posting with no stored description says so (#441)', async ({ page }) => {
    await setDescription('Initech Cloud', '')
    await addOverride('Initech Cloud', 'kept')
    await page.goto('/jobs')
    await page.locator('tr', { hasText: 'Initech Cloud' }).getByTitle('View JD').click()
    await expect(page.getByRole('dialog')).toContainText(
        'No description is stored for this posting. A later pass can ask for the text, if a board on your watchlist still lists the posting and has a page for it.')
})

test('a toast is clickable over an open dialog, which closes only when its own posting moved', async ({ page }) => {
    await page.goto('/jobs')
    await page.locator('tr', { hasText: 'Acme Robotics' }).getByRole('button', { name: /^Not interested/ }).click()
    await page.getByLabel('State').selectOption('cut')
    await page.locator('tr', { hasText: 'Globex Analytics' }).getByTitle('View JD').click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('Globex Analytics')
    await page.locator('[data-sonner-toast] [data-button]').click()
    await expect(page.getByText('Undone: it is in the kept list')).toBeVisible()
    await expect(dialog).toContainText('Globex Analytics')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('region', { name: 'Jobs list' })).toBeFocused()

    // The same, over the dialog of the posting the Undo moves.
    await page.getByLabel('State').selectOption('kept')
    await page.locator('tr', { hasText: 'Acme Robotics' }).getByRole('button', { name: /^Not interested/ }).click()
    await page.getByLabel('State').selectOption('cut')
    await page.locator('tr', { hasText: 'Acme Robotics' }).getByTitle('View JD').click()
    await page.locator('[data-sonner-toast] [data-button]').click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('tr', { hasText: 'Acme Robotics' })).toHaveCount(0)

    // A click beside the dialog still closes it.
    await page.locator('tr', { hasText: 'Globex Analytics' }).getByTitle('View JD').click()
    await page.mouse.click(5, 300)
    await expect(dialog).toHaveCount(0)
})

test('an Undo pressed after leaving Jobs and coming back reads the list again', async ({ page }) => {
    await page.goto('/jobs')
    const row = page.locator('tr', { hasText: 'Acme Robotics' })
    await row.getByRole('button', { name: /^Not interested/ }).click()
    await expect(row).toHaveCount(0)
    await page.getByRole('navigation').getByRole('link', { name: 'Sources' }).click()
    await expect(page).toHaveURL(/\/sources$/)
    await page.getByRole('link', { name: 'Jobs' }).click()
    await expect(page.getByLabel('State')).toBeVisible()
    await page.getByLabel('State').selectOption('cut')
    await expect(row).toBeVisible()
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(page.getByText('Undone: it is in the kept list')).toBeVisible()
    await expect(row).toHaveCount(0)
})
