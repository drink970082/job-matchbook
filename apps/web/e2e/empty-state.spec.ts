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
    await expect(page.getByRole('heading', { name: 'What you need' })).toBeVisible()
    const menu = page.getByRole('navigation', { name: 'Settings' })
    // One section at a time; an edit not saved stays across a switch, and its section is marked.
    await page.getByLabel('Most years of experience a posting may require', { exact: true }).fill('4')
    await menu.getByRole('link', { name: 'AI provider' }).click()
    await expect(page.getByRole('heading', { name: 'AI provider' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'What you need' })).toBeHidden()
    await menu.getByRole('link', { name: /What you need\s*edited/ }).click()
    await expect(page.getByLabel('Most years of experience a posting may require', { exact: true })).toHaveValue('4')
    await menu.getByRole('link', { name: 'Fetching' }).click()
    await expect(page.getByLabel('Run interval', { exact: true })).toHaveValue('24')
    await page.reload()
    await expect(menu.getByRole('link', { name: 'Fetching' })).toHaveAttribute('aria-current', 'page')
    await page.getByRole('link', { name: 'Back', exact: true }).click()
    await expect(page).toHaveURL(/\/applications$/)
})

test('a fresh install sets its one AI provider once', async ({ page }) => {
    await page.goto('/settings?section=provider')
    const provider = page.getByLabel('Provider', { exact: true })
    await expect(provider).toHaveCount(1)
    await expect(provider).toHaveValue('')
    await provider.selectOption('openrouter')
    await expect(page.getByLabel('Model')).toHaveValue('typesafe/jev-1.13')
    await expect(page.getByLabel('Spend cap (USD per run)')).toBeHidden() // under Advanced, already filled in
    await page.getByText('Advanced', { exact: true }).click()
    await expect(page.getByLabel('Spend cap (USD per run)')).toHaveValue('0.1')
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
    await expect(page).toHaveURL(/\/settings\?section=ai-client$/)
    const section = page.getByRole('main')
    await expect(section.getByRole('heading', { name: 'AI client' })).toBeInViewport()
    await expect(section.getByText('Set me up in Job Matchbook.')).toBeVisible()
    await section.getByText('Connection templates').click()
    await expect(section.getByText('gemini mcp add --scope user')).toBeVisible()
    await section.getByText('More texts to give your client').click()
    await expect(section.getByText('Help me fill in my Job Matchbook candidate profile.')).toBeVisible()
})

test('on a phone the menu shows every page and Run now, none over another', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/jobs')
    const items = [...await page.getByRole('navigation', { name: 'Pages' }).getByRole('link').all(), page.getByRole('button', { name: /Run now/ }).first()]
    expect(items).toHaveLength(6)
    let end = 0
    for (const item of items) {
        const box = (await item.boundingBox())!
        expect(box.x).toBeGreaterThanOrEqual(end)
        end = box.x + box.width
    }
    expect(end).toBeLessThanOrEqual(390)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('under the setup checklist, an opened section comes into view', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 700 })
    await page.goto('/settings')
    await expect(page.getByText('Get set up')).toBeVisible()
    const menu = page.getByRole('navigation', { name: 'Settings' })
    for (const name of ['Categories', 'Work you want']) { // from a short one to a long one
        await menu.getByRole('link', { name }).click()
        await expect(page.getByRole('heading', { name, exact: true })).toBeInViewport()
    }
})
