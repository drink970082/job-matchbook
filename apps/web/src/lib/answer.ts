import { toast } from 'sonner'

// How long a server action may take before its caller gives up on it.
export const ANSWER_MS = 10_000

// A server action's result, or an error after `ms`. Next runs a page's actions one at a time,
// and a navigation drops the queued ones: their promises never settle, so a form locked while
// its call runs would never open again. A late result is ignored: nothing reads `call` after
// the race. An answer that is not an action's result (a proxy's error page) resolves the call
// with undefined, which no action returns.
export function answer<T>(call: Promise<T>, ms = ANSWER_MS): Promise<T> {
    let timer: ReturnType<typeof setTimeout>
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('no answer from the server')), ms)
    })
    return Promise.race([call, timeout]).then((result) => {
        if (result === undefined) throw new Error('no answer from the server')
        return result
    }).finally(() => clearTimeout(timer))
}

// A write that threw on the server was rolled back, and Next marks its error with a digest. Any
// other error (the time limit above, a lost connection) says nothing about what the server did.
export const failedOnServer = (error: unknown) => error instanceof Error && 'digest' in error

// Say why a write that threw was not made, and return whether it may have been. The message
// for a write that may be stored stays until it is closed, because it can come long after the click.
export function tellWriteFailed(error: unknown): boolean {
    if (failedOnServer(error)) {
        toast.error('The change could not be saved')
        return false
    }
    toast.error('No answer from the server, so the change may not have been saved. Check the page, then try again.',
        { duration: Infinity, closeButton: true })
    return true
}
