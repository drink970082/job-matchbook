#!/usr/bin/env node
// Fail if a built image holds a private file: an environment file, a resume, a config
// file, or a SQLite database (or a sidecar or copy of one). The images are published on
// GHCR, so a file the build context let through is public. check_privacy.mjs guards git;
// this guards what the .dockerignore files let into an image. CI plants each kind of file
// in the build contexts before it builds, then runs this on every image.
// Run: node tools/check_image_privacy.mjs [--self-test] <image>...
import { execFileSync } from 'node:child_process'

// Matched against each path of the image's filesystem (no leading slash).
const RULES = [
    // `.env` followed by end-or-a-dot (.env.local, .env.bak), not `.environment`.
    [/(^|\/)\.env($|\.)/, 'an environment file'],
    [/(^|\/)resume(\/|$)/i, 'a resume folder'],
    [/(^|\/)config\.ya?ml$/, 'a config file'],
    // A database and its sidecars. Not `*.sqlite.js`: Prisma's engine modules.
    [/\.(db|sqlite3?)(-(wal|shm|journal))?$/i, 'a SQLite database'],
    // The ./db folder of a checkout copied into the app (not a library's `db` package).
    [/^(app|app\/worker|app\/web)\/db(\/|$)/, 'a database folder'],
]
const ALLOW = /\.example$/
// The operating system's own files that the rules above match, each by its full path: the
// worker-browser image's Debian packages ship avahi's service-type table (a gdbm file).
const SYSTEM_FILES = new Set([
    'usr/lib/x86_64-linux-gnu/avahi/service-types.db',
    'usr/lib/aarch64-linux-gnu/avahi/service-types.db',
])

const offenders = (paths) => paths.flatMap((p) => {
    const hit = RULES.find(([re]) => re.test(p))
    return hit && !ALLOW.test(p) && !SYSTEM_FILES.has(p) ? [[p, hit[1]]] : []
})

if (process.argv.includes('--self-test')) {
    const bad = [
        'app/.env', 'app/worker/.env.local', 'app/worker/resume/cv.pdf', 'app/resume',
        'app/config.yaml', 'app/worker/config.yml', 'app/db/applications.db',
        'data/applications.db-wal', 'app/applications.db', 'app/web/db/',
        'app/prisma/dev.sqlite', 'data/applications.db-shm', 'opt/x/applications.db',
        // Under usr/ only the named system files pass.
        'usr/local/applications.db', 'usr/lib/x86_64-linux-gnu/avahi/applications.db',
        'usr/src/app/.env', 'usr/app/db/applications.db-wal',
    ]
    const good = [
        'app/server.js', 'app/.environment.js', 'usr/local/lib/python3.11/site-packages/x/db/__init__.py',
        'app/src/lib/db.js', 'app/worker/ats_worker/db.py', 'app/.env.example', 'app/dbx/a',
        'opt/prisma-cli/node_modules/prisma/build/index.js',
        'opt/prisma-cli/node_modules/prisma/build/query_engine_bg.sqlite.wasm',
        'usr/lib/x86_64-linux-gnu/avahi/service-types.db',
        'usr/lib/aarch64-linux-gnu/avahi/service-types.db',
    ]
    const missed = bad.filter((p) => offenders([p]).length === 0)
    const wrong = good.filter((p) => offenders([p]).length > 0)
    if (missed.length || wrong.length) {
        console.error('check_image_privacy self-test FAILED')
        for (const p of missed) console.error(`  not caught: ${p}`)
        for (const p of wrong) console.error(`  wrongly caught: ${p}`)
        process.exit(1)
    }
    console.log(`check_image_privacy self-test passed (${bad.length} caught, ${good.length} passed)`)
}

const images = process.argv.slice(2).filter((a) => !a.startsWith('--'))
let failed = false
for (const image of images) {
    const id = execFileSync('docker', ['create', image], { encoding: 'utf8' }).trim()
    let listing
    try {
        // `docker export` streams the container's whole filesystem as a tar; tar -t lists it.
        listing = execFileSync('sh', ['-c', `docker export "${id}" | tar -t`], {
            encoding: 'utf8', maxBuffer: 1 << 30,
        })
    } finally {
        execFileSync('docker', ['rm', id], { stdio: 'ignore' })
    }
    const paths = listing.split('\n').filter(Boolean).map((p) => p.replace(/^\.?\//, ''))
    const found = offenders(paths)
    if (found.length) {
        failed = true
        console.error(`${image}: ${found.length} private file(s):`)
        for (const [p, why] of found) console.error(`  /${p}: ${why}`)
    } else {
        console.log(`${image}: no private file in ${paths.length} paths`)
    }
}
process.exit(failed ? 1 : 0)
