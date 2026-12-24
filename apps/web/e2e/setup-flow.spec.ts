import { expect, test } from '@playwright/test'
import { answerRunRequests, editProfile, readProfile, seed, seedEmpty, seedProfile, setProvider, storePosting, writeRun } from './helpers/seed.mjs'

// #603: from the profile to the first kept postings, one step named at a time. The test is the worker.
const FETCH = { boards_total: 2, boards_attempted: 2, boards_failed: 0, listed: 249, dropped_title: 140, dropped_age: 68, inserted: 41,
    already_stored: 0, titled_within: { 14: 12, 30: 41, 60: 78 }, dropped_title_examples: ['Account Manager'] }
const FIRST = '2026-01-05T00:00:00.000Z'

const ready = async () => {
    await seedEmpty()
    await seed()
    await editProfile({ locations: '["Canada"]', max_age_days: 30 })
    await setProvider('openrouter-native')
}

test('the profile step moves on by itself once a client saved the profile', async ({ page }) => {
    await seedEmpty()
    await page.goto('/setup')
    await expect(page.getByRole('heading', { name: 'Say what you are looking for' })).toBeVisible()
    await page.getByText('What to tell it, once it is connected').click()
    await expect(page.getByText('Set me up in Job Matchbook.')).toBeVisible()
    await seed()
    await editProfile({ locations: '["Canada"]' })
    await expect(page).toHaveURL(/step=companies$/)
    await page.getByRole('button', { name: /^Continue with \d+ companies$/ }).click()
    await expect(page.getByRole('heading', { name: 'AI provider' })).toBeVisible()
})

test('fetch, choose the age, judge, and see what is left', async ({ page }) => {
    await ready()
    await page.goto('/setup?step=provider')
    await page.getByRole('button', { name: 'Continue and fetch the postings' }).click()
    await expect.poll(() => answerRunRequests()).toBe(1)
    await writeRun(FIRST, 'running', { fetch: { ...FETCH, boards_attempted: 1 } })
    await expect(page.getByText('1 of 2 boards read.')).toBeVisible()
    await writeRun(FIRST, 'ok', { fetch: FETCH })

    await expect(page.getByRole('heading', { name: /^249 postings found, \d+ fit your titles and dates$/ })).toBeVisible()
    await expect(page.getByText('"Account Manager"')).toBeVisible()
    await page.getByRole('radio', { name: /^60 days/ }).check()
    await page.getByRole('button', { name: /^Start judging 78 postings, about \$0\.01$/ }).click()
    await expect(page).toHaveURL(/step=postings$/)
    expect(await readProfile()).toMatchObject({ max_age_days: 60, version: 2, confirmed_at: expect.any(String) })
    // The run is asked for at once, not left for the next hour.
    await expect.poll(() => answerRunRequests()).toBe(1)

    const second = new Date().toISOString()
    const triage = { queued: 3, attempted: 2, kept: 1, cut: 1 }
    await writeRun(second, 'running', { fetch: FETCH, feed: {}, requirements: {}, triage })
    await storePosting('Data Pipeline Engineer', { verdict: 'kept' })
    await storePosting('Site Engineer', { verdict: 'cut', reasons: ['required_yoe_above_max'] })
    await expect(page.getByRole('heading', { name: 'Cutting what does not fit' })).toBeVisible()
    const cut = page.getByRole('listitem').filter({ hasText: 'Site Engineer' })
    await expect(cut).toContainText('asks for more years')
    await expect(cut).toHaveAttribute('data-gone', 'true')
    await expect(page.getByRole('listitem').filter({ hasText: 'Data Pipeline Engineer' })).toBeVisible()
    await writeRun(second, 'ok', { fetch: FETCH, feed: {}, requirements: {}, triage: { ...triage, queued: 2 } })

    await expect(page.getByRole('heading', { name: /^\d+ postings are left for you$/ })).toBeVisible()
    await page.getByRole('link', { name: 'See why the others were cut' }).click()
    await expect(page).toHaveURL(/\/jobs\?state=cut$/)
    await expect(page.getByText('Site Engineer')).toBeVisible()
    // Setup is over: it leaves the menu.
    await expect(page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Setup' })).toHaveCount(0)
})

test('a profile changed behind the page is refused once, and nothing is confirmed unseen', async ({ page }) => {
    await ready()
    await writeRun(FIRST, 'ok', { fetch: FETCH })
    await page.goto('/setup')
    const start = page.getByRole('button', { name: /^Start judging/ })
    await expect(start).toBeEnabled()
    await editProfile({ locations: '["USA"]', version: 2 })
    await page.waitForTimeout(2000) // the page has asked again since
    await start.click()
    await expect(page.getByText(/The profile changed since this page loaded/)).toBeVisible()
    expect((await readProfile()).confirmed_at).toBeNull()
    await start.click()
    await expect(page).toHaveURL(/step=postings$/)
})

test('with nothing left it says why and what to change', async ({ page }) => {
    await seedEmpty()
    await seedProfile()
    await writeRun('2026-01-06T00:01:00.000Z', 'ok', { fetch: FETCH, requirements: { cut_by_reason: { location: 30 } }, triage: { cut_by_reason: { degree: 2 } } })
    await storePosting('Site Engineer', { verdict: 'cut', reasons: ['preference_weak'] })
    await page.goto('/setup')
    await expect(page.getByRole('heading', { name: 'Nothing was left this time' })).toBeVisible()
    await expect(page.getByText(/1 cut, most often for where they are/)).toBeVisible()
    await expect(page.getByRole('link', { name: 'Change your places' })).toHaveAttribute('href', '/settings?section=requirements')
})
