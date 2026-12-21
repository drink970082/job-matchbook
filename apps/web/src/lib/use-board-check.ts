import { useEffect, useRef, useState } from 'react'
import { answer } from '@/lib/answer'
import { getBoardCheck, requestBoardCheck } from '@/lib/watchlist-actions'

const POLL_MS = 1000
// The server answers within its own wait (boardCheckTiming, 40 s); this ends the loop when it does not.
const GIVE_UP_MS = 60_000

// `passed`: the board lists a posting. `refused`: it did not pass, and the user may take it
// anyway. `error`: the board can never be added (a duplicate, a malformed slug).
export type Checked = { passed: true } | { refused: string } | { error: string }

// The board check a form runs before it stores an address (#558). Resolves to null when the form
// is gone: then nothing is stored.
export function useBoardCheck() {
    const [checking, setChecking] = useState(false)
    const gone = useRef(false)
    useEffect(() => {
        gone.current = false
        return () => { gone.current = true }
    }, [])

    const ask = async (board: { source: string; slug: string; name: string }): Promise<Checked> => {
        const asked = await answer(requestBoardCheck(board))
        if (!asked.success) return { error: asked.error }
        const until = Date.now() + GIVE_UP_MS
        while (!gone.current && Date.now() < until) {
            await new Promise((r) => setTimeout(r, POLL_MS))
            const got = await answer(getBoardCheck(asked.data.check)).catch(() => null)  // asked again at the next turn
            if (got) return got.reason === null ? { passed: true } : { refused: got.reason }
        }
        return { refused: 'no answer from the server' }
    }
    const check = async (board: { source: string; slug: string; name: string }): Promise<Checked | null> => {
        setChecking(true)
        try {
            const result = await ask(board).catch(() => ({ refused: 'no answer from the server' }))
            return gone.current ? null : result
        } finally {
            if (!gone.current) setChecking(false)
        }
    }
    return { checking, check }
}
