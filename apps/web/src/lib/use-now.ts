import { useEffect, useState } from 'react'

// The current time, but only after mount: null on the server and during hydration.
// The web container runs in UTC and the browser in the viewer's zone, so anything
// derived from "today" (a relative age, a calendar grid) differs between the two for
// part of every day; rendering it only on the client keeps hydration deterministic.
export function useNow(): number | null {
    const [now, setNow] = useState<number | null>(null)
    useEffect(() => setNow(Date.now()), [])
    return now
}
