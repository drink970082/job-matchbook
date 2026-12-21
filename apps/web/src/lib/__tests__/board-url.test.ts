import { readFileSync } from 'node:fs'
import path from 'node:path'
import { maybePhenom, nameFromSlug, resolveBoardUrl } from '@/lib/board-url'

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
})

// #558: Phenom runs on the company's own host, so an address is only a guess for the check to settle.
test.each([
    ['https://apply.careers.acme.com/api/pcsx/search?domain=acme.com&start=0', 'apply.careers.acme.com/acme.com', false],
    ['https://apply.careers.acme.com/careers?domain=Acme.com', 'apply.careers.acme.com/acme.com', false],
    ['https://apply.careers.acme.com/careers/job/12', 'apply.careers.acme.com/acme.com', true],
    ['https://www.acme.com/en/careers', 'www.acme.com/acme.com', true],
    ['https://careers.acme.com/', 'careers.acme.com/acme.com', true],
])('%s may be a Phenom board', (url, slug, guessed) => {
    expect(resolveBoardUrl(url)).toBeNull()
    expect(maybePhenom(url)).toEqual({ source: 'phenom', slug, guessed })
})

test.each(['', 'nonsense', 'https://www.acme.com/about', 'https://10.0.0.5/careers', 'https://localhost/careers', 'https://acme.com:8443/careers',
    'ftp://acme.com/careers', 'https://jobs.lever.co/careers', 'https://careers.smartrecruiters.com/oneclick-ui', 'https://www.icims.com/careers',
    'https://careers.acme.com/?domain=a/b', 'https://careers.acme.com/?domain=a@b.com'])('%s is not taken for a Phenom board', (url) => {
    expect(maybePhenom(url)).toBeNull()
})
