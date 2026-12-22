// Global request limits on the authorization server (#421, design sections 5.5 and 6). Global, not
// per IP: behind a tunnel every caller arrives from loopback. A global limit is shared with the
// operator, so each one counts only what an attacker gains from, set high enough that holding it
// spent takes a sustained flood, and never what a working client sends:
// - register: registrations that wrote a row (a refused one writes nothing);
// - authorize_get: requests that opened a pending request (the memory they hold is capped at this
//   rate times their 10 minutes, so the store never fills);
// - wrong_code: wrong connect codes, the one guess at a short secret. It bounds guessing at 60 a
//   minute, 600 over a code's 10 minutes, against 2^40 codes;
// - token_failed, revoke_failed: failed requests only. A token, code or secret is 256 bits, so a
//   success needs no throttle, and a flood of junk never delays a valid refresh;
// - cimd_fetch: fetches of a client metadata document, failed or not: what a flood of sign-ins can
//   make this server cost a vendor. A fresh stored document is no fetch.
// A fixed one-minute window per counter, in this process's memory; a restart clears it.

const WINDOW_MS = 60_000

export const LIMITS = {
    register: 60,
    authorize_get: 600,
    wrong_code: 60,
    token_failed: 600,
    revoke_failed: 600,
    cimd_fetch: 30,
} as const

export type Limited = keyof typeof LIMITS

const windows = new Map<Limited, { start: number; count: number }>()

function current(counter: Limited, now: number) {
    let w = windows.get(counter)
    if (!w || now - w.start >= WINDOW_MS) {
        w = { start: now, count: 0 }
        windows.set(counter, w)
    }
    return w
}

// Whether this minute's budget is spent; counts nothing.
export function spent(counter: Limited, now = Date.now()): boolean {
    return current(counter, now).count >= LIMITS[counter]
}

// Counts one.
export function count(counter: Limited, now = Date.now()): void {
    current(counter, now).count += 1
}

// Seconds until the current window ends, for Retry-After.
export function retryAfter(counter: Limited, now = Date.now()): string {
    const w = windows.get(counter)
    return String(w ? Math.max(1, Math.ceil((w.start + WINDOW_MS - now) / 1000)) : 1)
}

// Tests only: every window starts over.
export function resetLimits(): void {
    windows.clear()
}
