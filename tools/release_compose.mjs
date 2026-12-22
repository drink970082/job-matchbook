#!/usr/bin/env node
// Write the docker-compose.yml a release attaches: the repo's file with every `build:` dropped
// and each local image (`ats-*:local`) replaced by the published one at the release's version.
// That file pulls and builds nothing. The release workflow runs this; so does CI's Install job,
// which starts the stack from its output.
// Run: node tools/release_compose.mjs <version> [owner] > docker-compose.yml
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [version, owner = 'drink970082'] = process.argv.slice(2)
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version ?? '')) {
    console.error('usage: node tools/release_compose.mjs <version, e.g. 2.1.0> [owner]')
    process.exit(2)
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const lines = readFileSync(join(root, 'docker-compose.yml'), 'utf8').split('\n')
const pin = `\${ATS_VERSION:-${version}}`
const IMAGES = {
    'ats-web:local': `ghcr.io/${owner}/job-matchbook-web:${pin}`,
    // WORKER_TARGET picks the package: job-matchbook-worker or job-matchbook-worker-browser.
    'ats-worker:local': `ghcr.io/${owner}/job-matchbook-\${WORKER_TARGET:-worker}:${pin}`,
}

// The repository's note on building from a checkout means nothing to a release's user: it
// starts at this line and runs to the next blank line.
const CHECKOUT_NOTE = '# In a checkout this file builds the images'
const noteAt = lines.findIndex((l) => l.startsWith(CHECKOUT_NOTE))
if (noteAt < 0) {
    console.error(`release_compose: docker-compose.yml has no line starting "${CHECKOUT_NOTE}"`)
    process.exit(1)
}
const noteEnd = lines.findIndex((l, i) => i > noteAt && l.trim() === '')
lines.splice(noteAt, noteEnd - noteAt + 1)

const out = []
let skipDeeperThan = -1
for (const line of lines) {
    const indent = line.length - line.trimStart().length
    if (skipDeeperThan >= 0) {
        if (line.trim() === '' || indent > skipDeeperThan) continue
        skipDeeperThan = -1
    }
    const build = line.match(/^(\s*)build:/)
    if (build) {
        skipDeeperThan = build[1].length
        continue
    }
    const image = line.match(/^(\s*)image: (\S+)$/)
    if (image && IMAGES[image[2]]) {
        out.push(`${image[1]}image: ${IMAGES[image[2]]}`)
        continue
    }
    out.push(line)
}

const text = [
    `# Job Matchbook v${version}: the install file of this release. It pulls the images published`,
    '# on GHCR at that version and builds nothing; put it beside a `.env` made from env.example.',
    `# Setup and upgrades: https://github.com/${owner}/job-matchbook/blob/v${version}/docs/SETUP.md`,
    '# ATS_VERSION in .env picks another release; read its upgrade notes first.',
    '#',
    ...out,
].join('\n')

const problems = []
if (/^\s*build:/m.test(text)) problems.push('a `build:` is left')
if (/:local\b/.test(text)) problems.push('a local image is left')
for (const image of Object.values(IMAGES)) {
    if (!text.includes(`image: ${image}`)) problems.push(`no service runs ${image}`)
}
if (problems.length) {
    console.error(`release_compose: ${problems.join('; ')}`)
    process.exit(1)
}
process.stdout.write(text)
