import { NEEDS_RECIPE } from '@/lib/board-url'
import { readBoardList } from '@/lib/board-list'

test('reads every non-empty line: a board, one watched, a refusal, or a repeat of an earlier board (#585)', () => {
    const lines = readBoardList([
        ' https://boards.greenhouse.io/acme ', '', 'Acme Corp', 'https://example.com/about',
        'https://jobs.lever.co/globex', 'https://boards.greenhouse.io/acme/jobs/123', 'https://careers.initech.com/',
        'ftp://boards.greenhouse.io/acme',
    ].join('\r\n'), new Set(['lever/globex']))
    expect(lines).toEqual([
        { line: 'https://boards.greenhouse.io/acme', board: { source: 'greenhouse', slug: 'acme', guessed: false } },
        { line: 'Acme Corp', refused: expect.stringMatching(/^not a URL/) },
        { line: 'https://example.com/about', refused: NEEDS_RECIPE },
        { line: 'https://jobs.lever.co/globex', watched: 'lever/globex' },
        { line: 'https://boards.greenhouse.io/acme/jobs/123', repeats: 'https://boards.greenhouse.io/acme' },
        { line: 'https://careers.initech.com/', board: { source: 'phenom', slug: 'careers.initech.com/initech.com', guessed: true } },
        { line: 'ftp://boards.greenhouse.io/acme', refused: expect.stringMatching(/^not a URL/) },
    ])
})

test('blank lines are no lines', () => {
    expect(readBoardList('\n \n', new Set())).toEqual([])
})
