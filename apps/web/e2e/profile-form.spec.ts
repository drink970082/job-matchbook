import { expect, test } from '@playwright/test'
import { editProfile, readProfile, seed } from './helpers/seed.mjs'

// The profile form against other writers, in a real build (#436, #469).
test.beforeEach(async ({ page }) => {
    await seed()
    await editProfile({ locations: '["Canada"]' })
    await page.goto('/settings')
    await expect(page.getByLabel('Locations (one per line)', { exact: true })).toHaveValue('Canada')
})

test('the form is read-only while a save runs, and its text from before the save is an edit after it', async ({ page }) => {
    const years = page.getByLabel('Most years of experience a posting may require', { exact: true })
    await expect(years).toHaveValue('')
    await years.fill('3')
    await page.route('**/settings*', async (route) => { // a slow server action
        if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 400))
        await route.continue()
    })
    await page.getByRole('button', { name: 'Save profile' }).click()
    await expect(years).toBeDisabled()
    await expect(page.getByLabel('Locations (one per line)', { exact: true })).toBeDisabled()
    await expect(page.getByText(/Version 2, last set by web/)).toBeVisible()
    await years.fill('')
    await expect(page.getByRole('button', { name: 'Discard changes' })).toBeVisible()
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
