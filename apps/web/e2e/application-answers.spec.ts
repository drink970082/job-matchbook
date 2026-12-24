import { expect, test } from '@playwright/test'
import { seed } from './helpers/seed.mjs'

test('an answer to application forms is saved in Settings, and is there after a reload', async ({ page }) => {
    await seed()
    await page.goto('/settings')
    await page.getByRole('link', { name: 'Application answers' }).click()
    await page.getByLabel('Expected pay', { exact: true }).fill('USD 100k or more')
    await page.getByRole('button', { name: 'Save Expected pay' }).click()
    await expect(page.getByText('Answer saved')).toBeVisible()
    await page.getByRole('button', { name: 'Add to Worked there before' }).click()
    await page.getByLabel('Worked there before: company').fill('Acme')
    await page.getByLabel('Worked there before: answer').fill('Intern, 2024')
    await page.getByRole('button', { name: 'Save to Worked there before' }).click()
    await expect(page.getByLabel('Acme', { exact: true })).toHaveValue('Intern, 2024')
    await page.reload()
    await expect(page.getByLabel('Expected pay', { exact: true })).toHaveValue('USD 100k or more')
    await page.getByRole('button', { name: 'Remove Acme' }).click()
    await expect(page.getByLabel('Acme', { exact: true })).toHaveCount(0)
})
