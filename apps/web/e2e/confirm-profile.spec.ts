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

test('the form is read-only while a save runs, and its text from before the save is an edit after it', async ({ page }) => {
    await editProfile({ custom_triage_context: JSON.stringify({ profile_text: '{"goal":"backend"}', yoe_context: 'MS.' }), version: 2 })
    await page.reload()
    const goal = page.getByLabel('goal')
    const confirm = page.getByRole('button', { name: 'Confirm profile and start evaluating' })
    await expect(goal).toHaveValue('backend')
    await goal.fill('sales')
    await page.route('**/settings', async (route) => { // a slow server action
        if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 400))
        await route.continue()
    })
    await page.getByRole('button', { name: 'Save profile' }).click()
    await expect(goal).toBeDisabled()
    await expect(page.getByLabel('Locations (one per line)')).toBeDisabled()
    await expect(confirm).toBeDisabled()
    await expect(page.getByText(/Version 3, last set by web/)).toBeVisible()
    await expect(confirm).toBeEnabled()
    await goal.fill('backend')
    await expect(confirm).toBeDisabled()
})

test('a click on Confirm that turns typed list text into an edit confirms nothing', async ({ page }) => {
    await page.locator('#j-open').pressSequentially('Data')
    const box = (await page.getByRole('button', { name: 'Confirm profile and start evaluating' }).boundingBox())!
    await page.mouse.click(box.x + 10, box.y + 10) // the text box loses focus and adds its text
    await expect(page.getByText(/unsaved changes: save or discard them first/)).toBeVisible()
    await page.waitForTimeout(300)
    expect((await readProfile()).confirmed_at).toBeNull()
})
