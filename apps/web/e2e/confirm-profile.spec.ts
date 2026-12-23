import { expect, test } from '@playwright/test'
import { editProfile, readProfile, seed, setProvider } from './helpers/seed.mjs'

// #469 in a real build: router.refresh() re-reads the checklist but keeps the profile
// form's state, so only the form may say which version Confirm confirms.
test.beforeEach(async ({ page }) => {
    await seed()
    await editProfile({ locations: '["Canada"]' })
    await setProvider('codex')
    await page.goto('/settings')
    await expect(page.getByLabel('Locations (one per line)', { exact: true })).toHaveValue('Canada')
})

test('Confirm confirms only the profile version the form on the page shows', async ({ page }) => {
    const locations = page.getByLabel('Locations (one per line)', { exact: true })
    const confirm = page.getByRole('button', { name: 'Confirm profile and start evaluating' })
    await setProvider(null)
    await page.reload()
    await expect(locations).toHaveValue('Canada')
    // No provider, no confirmation (#552).
    await expect(page.getByText('Choose the AI provider before you confirm.')).toBeVisible()
    await expect(confirm).toBeHidden()
    // Another client edits the profile; saving the AI provider refreshes the checklist only.
    await editProfile({ locations: '["USA"]', version: 2 })
    await page.getByRole('link', { name: 'AI provider', exact: true }).click()
    await page.getByLabel('Provider', { exact: true }).selectOption('ollama')
    await page.getByRole('button', { name: 'Save AI provider' }).click()
    await expect(page.getByText(/AI provider saved/)).toBeVisible()
    await page.getByRole('link', { name: 'What you need' }).click()
    await expect(confirm).toBeVisible() // the checklist was re-read
    await expect(locations).toHaveValue('Canada')

    await confirm.click()
    await expect(page.getByText(/The profile changed since this page loaded/)).toBeVisible()
    await expect(locations).toHaveValue('USA')
    await expect(page.getByText(/Version 2, last set by/)).toBeVisible()
    expect((await readProfile()).confirmed_at).toBeNull()

    await locations.fill('Mexico')
    await expect(confirm).toBeDisabled()
    await page.getByRole('button', { name: 'Discard changes' }).click()
    await expect(locations).toHaveValue('USA')
    await confirm.click()
    await expect(confirm).toBeHidden()
    const row = await readProfile()
    expect(row.version).toBe(2)
    expect(row.confirmed_at).toBeTruthy()
})

test('the form is read-only while a save runs, and its text from before the save is an edit after it', async ({ page }) => {
    const years = page.getByLabel('Most years of experience a posting may require', { exact: true })
    const confirm = page.getByRole('button', { name: 'Confirm profile and start evaluating' })
    await expect(years).toHaveValue('')
    await years.fill('3')
    await page.route('**/settings*', async (route) => { // a slow server action
        if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 400))
        await route.continue()
    })
    await page.getByRole('button', { name: 'Save profile' }).click()
    await expect(years).toBeDisabled()
    await expect(page.getByLabel('Locations (one per line)', { exact: true })).toBeDisabled()
    await expect(confirm).toBeDisabled()
    await expect(page.getByText(/Version 2, last set by web/)).toBeVisible()
    await expect(confirm).toBeEnabled()
    await years.fill('')
    await expect(confirm).toBeDisabled()
})

test('a click on Confirm that turns typed list text into an edit confirms nothing', async ({ page }) => {
    await page.getByRole('link', { name: 'Work you want' }).click()
    await page.locator('#j-open').pressSequentially('Data')
    // Scrolled to first, then checked: typing had scrolled the page, and a click at a stale
    // position lands on nothing and proves nothing.
    const confirm = page.getByRole('button', { name: 'Confirm profile and start evaluating' })
    await confirm.scrollIntoViewIfNeeded()
    const box = (await confirm.boundingBox())!
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    expect(await confirm.evaluate((el, p) => el.contains(document.elementFromPoint(p[0], p[1])), [x, y])).toBe(true)
    await expect(page.locator('#j-open')).toBeFocused()
    await page.mouse.click(x, y) // the text box loses focus and adds its text
    await expect(page.getByText(/unsaved changes: save or discard them first/)).toBeVisible()
    await page.waitForTimeout(300)
    expect((await readProfile()).confirmed_at).toBeNull()
})

test('a save that a navigation drops gives the form back with its edits', async ({ page }) => {
    const locations = page.getByLabel('Locations (one per line)', { exact: true })
    const confirm = page.getByRole('button', { name: 'Confirm profile and start evaluating' })
    await page.route('**/settings*', async (route) => { // slow server actions
        if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 300))
        await route.continue()
    })
    await locations.fill('Mexico')
    await page.getByRole('link', { name: 'AI provider', exact: true }).click()
    await page.getByLabel('Provider', { exact: true }).selectOption('ollama')
    // Next queues the second action behind the first, and the checklist's link here drops it.
    await page.getByRole('button', { name: 'Save AI provider' }).click()
    await page.getByRole('link', { name: 'What you need' }).click()
    await page.getByRole('button', { name: 'Save profile' }).click()
    await page.getByRole('listitem').filter({ hasText: 'Say what you need' }).getByRole('link').first().click()
    await expect(locations).toBeDisabled()
    await expect(page.getByText(/may not have happened/)).toBeVisible({ timeout: 15_000 })
    await expect(locations).toBeEnabled()
    await expect(locations).toHaveValue('Mexico')
    await expect(confirm).toBeDisabled()
    expect((await readProfile()).version).toBe(1)
    await page.getByRole('button', { name: 'Save profile' }).click()
    await expect(page.getByText(/Version 2, last set by web/)).toBeVisible()
    await expect(confirm).toBeEnabled()
})

test('a tab opened earlier keeps what others saved since, and asks before it replaces the same field', async ({ page, context }) => {
    const years = 'Most years of experience a posting may require'
    const other = await context.newPage()
    await other.goto('/settings')
    await other.getByLabel(years, { exact: true }).fill('2')
    await other.getByRole('button', { name: 'Save profile' }).click()
    await expect(other.getByText(/Version 2, last set by web/)).toBeVisible()
    await editProfile({ open_to: '["Infra"]', version: 3, actor: 'mcp' }) // an AI client's edit

    const locations = page.getByLabel('Locations (one per line)', { exact: true })
    await expect(page.getByLabel(years, { exact: true })).toHaveValue('')
    await locations.fill('Mexico')
    await page.getByRole('button', { name: 'Save profile' }).click()
    await expect(page.getByText(/Version 4, last set by web/)).toBeVisible()
    await expect(page.getByLabel(years, { exact: true })).toHaveValue('2')
    await page.getByRole('link', { name: 'Work you want' }).click()
    await expect(page.getByRole('button', { name: 'Remove Infra' })).toBeVisible()
    await page.getByRole('link', { name: 'What you need' }).click()
    await expect(page.getByText(new RegExp(`Changed since the form last showed the profile: "${years}", "Open to"`)).first()).toBeVisible()
    expect(await readProfile()).toMatchObject({ locations: '["Mexico"]', max_required_years: 2, open_to: '["Infra"]', version: 4 })

    await editProfile({ locations: '["USA"]', version: 5, actor: 'mcp' })
    await locations.fill('Mexico\nPeru')
    await page.getByRole('button', { name: 'Save profile' }).click()
    await expect(page.getByText(/Not saved: the stored profile changed.*"Locations" is now: USA\./)).toBeVisible()
    expect((await readProfile()).locations).toBe('["USA"]')
    await expect(locations).toHaveValue('Mexico\nPeru')
    await page.getByRole('button', { name: 'Save profile' }).click()
    await expect(page.getByText(/Version 6, last set by web/)).toBeVisible()
    expect((await readProfile()).locations).toBe('["Mexico","Peru"]')
})
