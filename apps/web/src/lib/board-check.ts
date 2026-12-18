import { prisma } from '@/lib/db'

// The board check (#231): the web cannot fetch a board (the adapters are the worker's), so it
// asks the worker daemon, as "Test connection" does. One `board_checks` row; the daemon's poll
// reads the board's list once (polls.answer_board_checks, source_check.verify_board) and writes
// `reason`, NULL when the board lists a posting. MCP add_source waits for the answer before it
// adds (`checkBoard`); the Sources tab adds first and shows the answer on the row
// (`checkState`, #415). Not 'use server': the client imports only the type.

// How long a board added in the Sources tab reads "checking", from the request and again from
// the moment the worker takes it. A later answer shows when the page is loaded again.
export const CHECKING_MS = 120_000

export type BoardCheck =
    | { state: 'checking' | 'lists_postings' | 'not_checked' }
    | { state: 'refused'; reason: string }

export function checkState(check: { requested_at: string; claimed_at: string | null; finished_at: string | null; reason: string | null },
    now = Date.now()): BoardCheck {
    if (check.finished_at) return check.reason === null ? { state: 'lists_postings' } : { state: 'refused', reason: check.reason }
    const age = now - Date.parse(check.claimed_at ?? check.requested_at)
    return { state: age < CHECKING_MS ? 'checking' : 'not_checked' }
}

// add_source's wait. The worker polls every 5 s and answers its requests up to 40 s old
// (polls.BOARD_CHECK_WINDOW_S).
// 40 s, not a minute: the whole tool call (dry run, wait, add) must answer inside the 60 s
// request timeout MCP clients commonly default to, so the refusal reaches the caller.
export const boardCheckTiming = { waitMs: 40_000, pollMs: 500 }

// Why the board must not be added, or null when it lists a posting. No answer in time (no
// worker daemon running, or a board that hangs) is a reason too: an unverified board is
// never added.
export async function checkBoard(board: { source: string; slug: string; name: string }): Promise<string | null> {
    const { waitMs, pollMs } = boardCheckTiming
    const { id } = await prisma.board_checks.create({
        data: { ...board, requested_at: new Date().toISOString() }, select: { id: true },
    })
    const deadline = Date.now() + waitMs
    for (;;) {
        const row = await prisma.board_checks.findUnique({ where: { id }, select: { claimed_at: true, finished_at: true, reason: true } })
        if (row?.finished_at) return row.reason
        if (Date.now() >= deadline) {
            return row?.claimed_at
                ? `the worker did not finish the board check within ${waitMs / 1000} seconds; try again later`
                : `the worker did not answer the board check within ${waitMs / 1000} seconds: is the worker daemon running?`
        }
        await new Promise((resolve) => setTimeout(resolve, pollMs))
    }
}
