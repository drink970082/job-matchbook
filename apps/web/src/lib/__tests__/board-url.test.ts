import { readFileSync } from 'node:fs'
import path from 'node:path'
import { guessRefused, maybePhenom, nameFromSlug, resolveBoardUrl } from '@/lib/board-url'

// Shared with the worker (tests/test_board_url_cases.py), so the resolvers cannot drift.
const CASES: { url: string; source: string | null; slug: string | null }[] = JSON.parse(readFileSync(
    path.join(__dirname, '../../../../worker/tests/fixtures/board-url-cases.json'), 'utf8')).cases

test.each(CASES.map((c) => [c.url, c] as const))('%s', (_url, c) => {
    expect(resolveBoardUrl(c.url)).toEqual(c.source ? { source: c.source, slug: c.slug } : null)
})

test.each(['https://acme.wd%35.myworkdayjobs.com/Ext?x=acme.wd5.myworkdayjobs.com', 'https:/jobs.lever.co/acme',
    'https:\\\\jobs.lever.co\\acme'])('%s: the host is judged as written, not the rest of the URL', (url) => {
    expect(resolveBoardUrl(url)).toBeNull()
})

test.each(['https://me@jobs.lever.co/acme', 'HTTPS://Jobs.Lever.co:443/acme'])('%s still names its board', (url) => {
    expect(resolveBoardUrl(url)).toEqual({ source: 'lever', slug: 'acme' })
})

test('nameFromSlug', () => {
    expect(nameFromSlug('acme-robotics')).toBe('Acme Robotics')
    expect(nameFromSlug('nvidia/wd5/site')).toBe('Nvidia')
    expect(nameFromSlug('apply.careers.acme.com/acme.com', 'phenom')).toBe('Acme')
    expect(nameFromSlug('acme.fa.em3.oraclecloud.com/CX_1', 'oracle')).toBe('Acme')
})

// #581: an Oracle address that is no career site is refused, and not guessed to be a Phenom board.
test.each(['https://acme.fa.oraclecloud.com/careers', 'https://acme.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX%2C1'])(
    '%s', (url) => {
        expect(resolveBoardUrl(url)).toBeNull()
        expect(maybePhenom(url)).toBeNull()
    })

// #558: Phenom runs on the company's own host. Only its own list request with a domain in it says
// so; anything else is a guess for the check to settle.
test.each([
    ['https://apply.careers.acme.com/api/pcsx/search?domain=Acme.com&start=0', 'apply.careers.acme.com/acme.com', false],
    ['https://jobs.acme.com/api/pcsx/search?domain=acme.co.uk', 'jobs.acme.com/acme.co.uk', false],
    // A `domain` on another page can be anything: a department, a tracking word.
    ['https://apply.careers.acme.com/careers?domain=acme.org', 'apply.careers.acme.com/acme.org', true],
    ['https://careers.acme.com/jobs?domain=engineering', 'careers.acme.com/acme.com', true],
    ['https://careers.acme.com/?domain=a/b', 'careers.acme.com/acme.com', true],
    ['https://careers.acme.com/api/pcsx/search?domain=engineering', 'careers.acme.com/acme.com', true],
    ['https://careers.acme.com/api/pcsx/search?domain=co.uk', 'careers.acme.com/acme.com', true],
    ['https://careers.acme.com/api/pcsx/search', 'careers.acme.com/acme.com', true],
    ['https://apply.careers.acme.com/careers/job/12', 'apply.careers.acme.com/acme.com', true],
    ['https://www.acme.com/en/careers', 'www.acme.com/acme.com', true],
    ['https://acme.com/careers', 'acme.com/acme.com', true],
    ['https://jobs.eu.acme.com/careers', 'jobs.eu.acme.com/acme.com', true],
    // Country suffixes of two parts.
    ['https://careers.acme.co.uk/', 'careers.acme.co.uk/acme.co.uk', true],
    ['https://www.acme.com.au/careers', 'www.acme.com.au/acme.com.au', true],
    ['https://acme.co.jp/careers', 'acme.co.jp/acme.co.jp', true],
    ['https://careers.acme.de/', 'careers.acme.de/acme.de', true],
])('%s may be a Phenom board', (url, slug, guessed) => {
    expect(resolveBoardUrl(url)).toBeNull()
    expect(maybePhenom(url)).toEqual({ source: 'phenom', slug, guessed })
})

test.each(['', 'nonsense', 'https://www.acme.com/about', 'https://10.0.0.5/careers', 'https://localhost/careers', 'https://acme.com:8443/careers',
    'ftp://acme.com/careers', 'https://jobs.lever.co/careers', 'https://careers.smartrecruiters.com/oneclick-ui', 'https://www.icims.com/careers',
    // The last two labels may be a suffix that many companies share: no guess.
    'https://co.uk/careers', 'https://acme.school.nz/careers', 'https://acme.uk.com/careers', 'https://acme.github.io/careers',
])('%s is not taken for a Phenom board', (url) => {
    expect(maybePhenom(url)).toBeNull()
})

test('a guessed board of a two-part country suffix is named after the company', () => {
    expect(nameFromSlug(maybePhenom('https://careers.acme.co.uk/')!.slug, 'phenom')).toBe('Acme')
})

test.each([
    ['board not found (HTTP 404): check the slug, or the company moved ATS', true],
    ['could not verify the board (malformed_response); try again later', true],
    ['board lists no postings: check the slug, or the company moved ATS', true],
    ['the worker did not answer the board check within 40 seconds: its daemon may not be running', false],
    ['the worker did not finish the board check within 40 seconds; try again later', false],
    ['could not verify the board: its site blocks the worker with a bot wall (a Cloudflare challenge). That is not a wrong slug', false],
    ['could not verify the board (http_5xx); try again later', false],
    ['no answer from the server', false],
])('a guess refused with "%s" is said to be tried only when the site answered', (reason, tried) => {
    const text = guessRefused(reason)
    expect(/tried/.test(text)).toBe(tried)
    expect(text).not.toMatch(/check the slug|moved ATS/)
    expect(text).toContain('api/pcsx/search?domain=')
})
