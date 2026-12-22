import { NEEDS_RECIPE, readAddress } from '@/lib/board-url'

// Several careers URLs pasted at once in Sources, one per line (#585). Each line that names a
// board is then checked and added as a single add is; this reads the paste only, with no I/O.

// How many lines one submit takes. The worker answers board checks one at a time, each in up to
// 40 s, so 40 lines can take minutes; a suggested list is 20 to 40 companies.
export const MAX_BOARDS_PER_ADD = 40

// How a board check that no worker took begins (lib/board-check.ts): then no later line gets an
// answer either, so the rest are not checked.
export const NO_WORKER = 'the worker did not answer the board check'

export type ListLine =
    | { line: string; board: NonNullable<ReturnType<typeof readAddress>> }
    | { line: string; watched: string }
    | { line: string; refused: string }
    | { line: string; repeats: string }

const isUrl = (line: string) => {
    try {
        return /^https?:$/.test(new URL(line).protocol)
    } catch {
        return false
    }
}

// Every non-empty line, in order: a board to check, one already watched (`watched` holds
// "source/slug"), one refused before any check, or one naming the same board as an earlier line.
export function readBoardList(text: string, watched: ReadonlySet<string>): ListLine[] {
    const seen = new Map<string, string>()
    return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line): ListLine => {
        if (!isUrl(line)) return { line, refused: 'not a URL: give a careers or job address that starts with https://' }
        const board = readAddress(line)
        if (!board) return { line, refused: NEEDS_RECIPE }
        const key = `${board.source}/${board.slug}`
        const earlier = seen.get(key)
        if (earlier !== undefined) return { line, repeats: earlier }
        seen.set(key, line)
        return watched.has(key) ? { line, watched: key } : { line, board }
    })
}
