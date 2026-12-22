import { prisma } from '@/lib/db'
import { NO_WORKER } from '@/lib/board-list'

// The board check (#231): the web cannot fetch a board (the adapters are the worker's), so it
// asks the worker daemon, as "Test connection" does. One `board_checks` row; the daemon's poll
// reads the board's list once (polls.answer_board_checks, source_check.verify_board) and writes
// `reason`, NULL when the board lists a posting. Both ways to add a board check it first (#558):
// MCP add_source waits here (`checkBoard`), the Sources tab asks again until there is an answer
// (`requestBoardCheck` and `getBoardCheck` in watchlist-actions.ts).

// How long an answer is waited for. The worker polls every 5 s and answers requests up to 40 s
// old (polls.BOARD_CHECK_WINDOW_S).
// 40 s, not a minute: the whole tool call (dry run, wait, add) must answer inside the 60 s
// request timeout MCP clients commonly default to, so the refusal reaches the caller.
export const boardCheckTiming = { waitMs: 40_000, pollMs: 500 }

export async function askBoardCheck(board: { source: string; slug: string; name: string }): Promise<number> {
    const { source, slug, name } = board
    const { id } = await prisma.board_checks.create({
        data: { source, slug, name, requested_at: new Date().toISOString() }, select: { id: true },
    })
    return id
}

// The check's answer: why the board did not pass, or a null `reason` when it lists a posting.
// Null while there is still time for one. No answer in time (no worker daemon running, or a
// board that hangs) is a reason too: it says nothing about the board, and nothing verified it.
export async function boardCheckAnswer(id: number): Promise<{ reason: string | null } | null> {
    const { waitMs } = boardCheckTiming
    const row = await prisma.board_checks.findUnique({ where: { id } })
    if (row?.finished_at) return { reason: row.reason }
    if (row && Date.now() - Date.parse(row.requested_at) < waitMs) return null
    return { reason: row?.claimed_at
        ? `the worker did not finish the board check within ${waitMs / 1000} seconds; try again later`
        : `${NO_WORKER} within ${waitMs / 1000} seconds: its daemon may not be running` }
}

export async function checkBoard(board: { source: string; slug: string; name: string }): Promise<string | null> {
    const id = await askBoardCheck(board)
    for (;;) {
        const answer = await boardCheckAnswer(id)
        if (answer) return answer.reason
        await new Promise((resolve) => setTimeout(resolve, boardCheckTiming.pollMs))
    }
}

// How long a check still speaks for its board: long enough for the user to read a refusal and decide.
const RECENT_MS = 3_600_000

// The answer of the board's latest check in the last hour; null when there is none, or it is still
// open. Asked by what needs one on the server: a guessed board (it must have passed) and
// add_source's `add_anyway` (it must have been refused, or unanswered).
export async function lastBoardCheck(board: { source: string; slug: string }): Promise<{ reason: string | null } | null> {
    const last = await prisma.board_checks.findFirst({ select: { id: true }, orderBy: { id: 'desc' },
        where: { source: board.source, slug: board.slug, requested_at: { gte: new Date(Date.now() - RECENT_MS).toISOString() } } })
    return last && boardCheckAnswer(last.id)
}
