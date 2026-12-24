import { expect, test } from '@playwright/test'
import { editProfile, seed, seedEmpty, setProvider, writeRun } from './helpers/seed.mjs'

// Re-seeds an EMPTY DB in its own beforeEach, so it's order-independent from the
// other specs (which each seed the standard fixtures in their beforeEach).
test.beforeEach(async () => {
    await seedEmpty()
})

test('the Jobs page shows an empty state when there are no postings', async ({ page }) => {
    await page.goto('/jobs')
    await expect(page.getByText('No postings for you yet.')).toBeVisible()
    // What is missing is Setup's to say, and it is in the menu.
    await expect(page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Setup' })).toHaveAttribute('href', '/setup')
})

test('/ lands on Setup on a fresh install, and Settings goes back to the page before', async ({ page }) => {
    await page.goto('/')
    await expect(page).toHaveURL(/\/setup\?step=profile$/)
    await page.getByRole('link', { name: 'What you need' }).click()
    await expect(page).toHaveURL(/\/settings\?section=requirements$/)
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
    await expect(page).toHaveURL(/\/setup\?step=profile$/)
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
})

test('the first step of Setup connects a client: choose it, and copy one command with its key', async ({ page }) => {
    await page.goto('/setup')
    await page.getByRole('button', { name: 'Antigravity CLI' }).click()
    await page.getByRole('button', { name: 'Create the command for Antigravity CLI' }).click()
    await expect(page.getByRole('list', { name: 'Connect Antigravity CLI' })).toContainText(/agy mcp add --type http -H "Authorization: Bearer ats_[\w-]+"/)
    await expect(page.getByText('Set me up in Job Matchbook.')).toBeHidden() // no client has connected yet
    // The same in Settings, with every text to give a client, and the key made here in the list.
    await page.goto('/settings?section=ai-client')
    const section = page.getByRole('main')
    await expect(section.getByRole('list', { name: 'Connected clients' })).toContainText(/Antigravity CLIadded 0m ago, not used yet/)
    await section.getByRole('button', { name: 'claude.ai' }).click()
    await expect(section.getByRole('list', { name: 'Get a public URL' })).toBeVisible()
    await section.getByText('More texts to give your client').click()
    await expect(section.getByText('Help me fill in my Job Matchbook candidate profile.')).toBeVisible()
})

test('on a phone the menu shows every page and Run now, none over another', async ({ page }) => {
    await seed()
    await setProvider('codex')
    await editProfile({ locations: '["Canada"]', confirmed_at: '2026-01-05T00:00:00.000Z' })
    await writeRun('2026-01-05T00:01:00.000Z', 'ok', {})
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
