// Global request limits on the authorization server's endpoints (#421, design sections 5.5 and 6).
// Global, not per IP: behind a tunnel every caller arrives from loopback, so a per-IP limit would let
// one attacker lock the vendors out and stop nothing. A fixed one-minute window per endpoint, in this
// process's memory; a restart clears it.

const WINDOW_MS = 60_000

// Per minute. register and POST authorize are the design's numbers; the others are this code's,
// set well above what one person connecting a few clients sends.
export const LIMITS = {
    register: 10,
    authorize_post: 20,
    authorize_get: 60,
    token: 60,
    revoke: 60,
} as const

export type Limited = keyof typeof LIMITS

const windows = new Map<Limited, { start: number; count: number }>()

// Counts one request; false once the endpoint's limit for this minute is spent.
export function allow(endpoint: Limited, now = Date.now()): boolean {
    const w = windows.get(endpoint)
    if (!w || now - w.start >= WINDOW_MS) {
        windows.set(endpoint, { start: now, count: 1 })
        return true
    }
    w.count += 1
    return w.count <= LIMITS[endpoint]
}

// Seconds until the current window ends, for Retry-After.
export function retryAfter(endpoint: Limited, now = Date.now()): string {
    const w = windows.get(endpoint)
    return String(w ? Math.max(1, Math.ceil((w.start + WINDOW_MS - now) / 1000)) : 1)
}

// Tests only: every window starts over.
export function resetLimits(): void {
    windows.clear()
}
