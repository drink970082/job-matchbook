import { expect, test } from '@playwright/test'
import { seedEmpty } from './helpers/seed.mjs'

// Re-seeds an EMPTY DB in its own beforeEach, so it's order-independent from the
// other specs (which each seed the standard fixtures in their beforeEach).
test.beforeEach(async () => {
    await seedEmpty()
})

test('the Jobs page shows an empty state when there are no postings', async ({ page }) => {
    await page.goto('/jobs')
    await expect(page.getByText('No postings for you yet.')).toBeVisible()
    // That triage is not set up is the setup checklist's to say.
    await expect(page.getByText('Say what you need and what you want in Settings')).toBeVisible()
})

test('/ lands on Applications, each tab is its own route, and a fresh install shows the setup checklist', async ({ page }) => {
    await page.goto('/')
    await expect(page).toHaveURL(/\/applications$/)
    await expect(page.getByText('Get set up')).toBeVisible()
    await page.getByRole('link', { name: 'Settings', exact: true }).first().click()
    await expect(page).toHaveURL(/\/settings$/)
    await expect(page.getByText('Application categories')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'AI provider' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Sources' })).toBeVisible()
    await expect(page.getByLabel('Pass interval')).toHaveValue('24')
    await page.reload()
    await expect(page.getByRole('link', { name: 'Settings', exact: true }).first()).toHaveAttribute('aria-current', 'page')
})

test('a fresh install sets its one AI provider once', async ({ page }) => {
    await page.goto('/settings')
    const provider = page.getByLabel('Provider', { exact: true })
    await expect(provider).toHaveCount(1)
    await expect(provider).toHaveValue('')
    await provider.selectOption('openrouter')
    await expect(page.getByLabel('Model')).toHaveValue('typesafe/jev-1.13')
    await expect(page.getByLabel('Spend cap (USD per pass)')).toBeHidden() // under Advanced, already filled in
    await page.getByText('Advanced', { exact: true }).click()
    await expect(page.getByLabel('Spend cap (USD per pass)')).toHaveValue('0.1')
    await page.getByRole('button', { name: 'Save AI provider' }).click()
    await expect(page.getByText(/AI provider saved/)).toBeVisible()
    await expect(page.getByRole('group', { name: 'openrouter key' })).toHaveCount(1)
    await page.reload()
    await expect(provider).toHaveValue('openrouter')
    await expect(page.getByRole('listitem').filter({ hasText: 'Choose one AI provider' }).getByLabel('done')).toBeVisible()
})

test('the checklist step opens "Connect an AI client" in Settings, which holds the commands and the texts', async ({ page }) => {
    await page.goto('/jobs')
    await page.getByText('Connect an AI client in').getByRole('link').click()
    await expect(page).toHaveURL(/\/settings#ai-client$/)
    const section = page.locator('#ai-client')
    await expect(section.getByRole('heading', { name: 'Connect an AI client' })).toBeInViewport()
    await section.getByText('Connection templates').click()
    await expect(section.getByText('gemini mcp add --scope user')).toBeVisible()
    await section.getByText('Texts to give your client').click()
    await expect(section.getByText('Set me up in Job Matchbook.')).toBeVisible()
    await expect(section.getByText('Help me fill in my Job Matchbook candidate profile.')).toBeVisible()
})
