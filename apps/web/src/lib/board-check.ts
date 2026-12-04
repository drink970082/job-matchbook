import { prisma } from '@/lib/db'

// MCP add_source's board check (#231): the web cannot fetch a board (the adapters are the
// worker's), so it asks the worker daemon, as "Test connection" does. One `board_checks`
// row; the daemon's poll reads the board's list once (run.answer_board_checks,
// source_lifecycle.verify_board) and writes `reason`, NULL when the board lists a posting.
// Not 'use server': no UI calls it.

// The worker polls every 5 s and answers requests up to 40 s old (run.BOARD_CHECK_WINDOW_S).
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
