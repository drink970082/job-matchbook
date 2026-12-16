import { expect, test } from '@playwright/test'
import { editProfile, readProfile, seed } from './helpers/seed.mjs'

// #469 in a real build: router.refresh() re-reads the checklist but keeps the profile
// form's state, so only the form may say which version Confirm confirms.
test.beforeEach(async ({ page }) => {
    await seed()
    await editProfile({ locations: '["Canada"]' })
    await page.goto('/settings')
    await expect(page.getByLabel('Locations (one per line)')).toHaveValue('Canada')
})

test('Confirm confirms only the profile version the form on the page shows', async ({ page }) => {
    const locations = page.getByLabel('Locations (one per line)')
    const confirm = page.getByRole('button', { name: 'Confirm profile and start evaluating' })
    // Another client edits the profile; saving the AI provider refreshes the checklist only.
    await editProfile({ locations: '["USA"]', version: 2 })
    await page.getByLabel('Default provider').selectOption('ollama')
    await page.getByRole('button', { name: 'Save AI provider' }).click()
    await expect(page.getByText(/AI provider saved/)).toBeVisible()
    await expect(page.getByText(/Until it is set, a pass/)).toBeHidden() // the checklist was re-read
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
