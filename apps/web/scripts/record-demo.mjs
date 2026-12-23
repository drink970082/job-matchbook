// Takes the README's screenshots and records its demo video (about 60 seconds, captions in the
// picture) from a fresh `make demo`. The MCP reply shown is a real one, asked for while recording.
// The recording rescues a posting, so start from a new demo: `make demo-down`, then `make demo`.
// Run from apps/web: node scripts/record-demo.mjs ../../docs/images   (Playwright's Chromium needed)
import { mkdtempSync, copyFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { chooseState } from '../e2e/helpers/state.mjs'

const out = path.resolve(process.argv[2] ?? '.')
const WEB = process.env.DEMO_WEB_URL ?? 'http://127.0.0.1:3200'
const MCP = process.env.DEMO_MCP_URL ?? 'http://127.0.0.1:3201/mcp'
const size = { width: 1280, height: 720 }
const CUT = 'Software Engineer, Security'      // no visa sponsorship offered
const RESCUED = 'Principal Software Engineer' // cut by triage: asks for more years than the profile allows

async function mcp(name, args) {
    const res = await fetch(MCP, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
        headers: { authorization: 'Bearer matchbook-demo', 'content-type': 'application/json', accept: 'application/json, text/event-stream' } })
    if (!res.ok) throw new Error(`MCP answered ${res.status}`)
    return (await res.json()).result.structuredContent
}

const browser = await chromium.launch()

// Screenshots first: the recording changes the data. Each in the light and the dark theme; the
// landing page (site/) shows the one that matches the reader's.
const listed = async (page, state) => {
    await page.goto(`${WEB}/jobs`)
    await chooseState(page, state)
    await page.getByText(/Showing 1/).waitFor()
    await page.waitForTimeout(600)
}
for (const colorScheme of ['light', 'dark']) {
    const shots = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme })
    const name = (base) => path.join(out, colorScheme === 'dark' ? `${base}-dark.png` : `${base}.png`)
    await listed(shots, 'cut')
    await shots.screenshot({ path: name('jobs-cut') })
    await listed(shots, 'kept')
    await shots.screenshot({ path: name('jobs-kept') })
    await shots.goto(`${WEB}/activity`)
    await shots.waitForTimeout(600)
    await shots.screenshot({ path: name('activity'), fullPage: true })
    await shots.close()
}

const context = await browser.newContext({ viewport: size, recordVideo: { dir: mkdtempSync(path.join(os.tmpdir(), 'demo-video-')), size } })
const page = await context.newPage()
let shown = ''
const caption = async (text) => {
    shown = text
    await page.evaluate((t) => {
        let el = document.getElementById('demo-caption')
        if (!el) {
            el = document.createElement('div')
            el.id = 'demo-caption'
            el.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;padding:20px 32px;background:#0b0b0b;border-top:2px solid #f5f5f5;'
                + 'color:#fff;font:600 27px/1.35 system-ui,sans-serif;text-align:center;pointer-events:none'
            document.documentElement.append(el)
        }
        el.textContent = t
    }, text)
}
const go = async (url) => { await page.goto(url); await caption(shown) }
const hold = (seconds) => page.waitForTimeout(seconds * 1000)
const card = (body) => page.setContent(`<body style="margin:0;height:100vh;background:#0b0b0b;color:#eee;font:19px/1.5 ui-monospace,monospace">${body}</body>`)
const escape = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))

const started = Date.now()
shown = 'Most of these jobs were never open to you.'
await go(`${WEB}/jobs`)
await chooseState(page, 'cut')
await hold(5)

await caption('Every cut says why.')
await page.getByRole('button', { name: `View JD: ${CUT}` }).click()
await hold(7.5)
await page.keyboard.press('Escape')

await caption('Wrong cut? Take it back.')
await hold(1)
const rescue = page.getByRole('button', { name: `Rescue: ${RESCUED}` })
await rescue.scrollIntoViewIfNeeded()
await rescue.evaluate((el) => { el.style.outline = '3px solid #facc15'; el.style.borderRadius = '6px' })
await hold(2.5)
await rescue.click()
await hold(5)

shown = 'Listed, dropped, cut, kept: every number adds up.'
await go(`${WEB}/activity`)
await page.getByText('Intake funnel').evaluate((el) => window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 40 }))
await hold(9.5)

shown = 'What is left, newest first. The choice is yours.'
await go(`${WEB}/jobs`)
await hold(9.5)

const reply = await mcp('list_jobs', { state: 'cut', limit: 6 })
const rows = reply.items.map((j) => `${escape(j.job_title)} - ${escape(j.company_name)}\n    <span style="color:#facc15">${escape(j.reason.by)}: ${escape(j.reason.text || j.reason.codes.join(', '))}</span>`)
await card(`<pre style="margin:0;padding:36px 48px;font:inherit;white-space:pre-wrap"><span style="color:#9ca3af">MCP call from the demo install (reply shortened to title, company, reason)</span>

&gt; list_jobs {"state": "cut", "limit": 6}

${rows.join('\n')}

<span style="color:#9ca3af">${reply.total} cut in total</span></pre>`)
await caption('Your own AI client reads the same list over MCP.')
await hold(13)

await card(`<div style="height:85vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:22px">
<div style="font:700 46px system-ui">Job Matchbook</div><div>github.com/drink970082/job-matchbook</div>
<div style="background:#222;padding:10px 22px;border-radius:8px">make demo</div></div>`)
await caption('Self-hosted, open source. Everything shown is invented demo data.')
await hold(6.5)
console.log(`recorded ${((Date.now() - started) / 1000).toFixed(0)} s`)

const video = page.video()
await context.close()
copyFileSync(await video.path(), path.join(out, 'demo.webm'))
await browser.close()
