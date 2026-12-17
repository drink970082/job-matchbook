// Applications are also written from the Jobs page, and a write goes on when its page is left:
// Next opens the next page at once, rendered before the write was stored. So every browser call
// that writes an application goes through `applicationWrite`, and the Applications page reads
// again when one ends that it did not start itself.

let shown: (() => void) | null = null    // the mounted Applications page's read
let missed = false    // a write ended while none was mounted

// The call itself, whatever its result: after a lost answer the write may be stored too. A write
// queued behind another call when the page is left is never sent by Next, and never ends.
export function applicationWrite<T>(call: Promise<T>): Promise<T> {
    const startedOn = shown
    const ended = () => {
        if (!shown) missed = true
        else if (shown !== startedOn) shown()
    }
    call.then(ended, ended)
    return call
}

// Whether a write ended since an Applications page was last mounted (the one opening now may
// have been rendered before it), and the way to stop following.
export function followApplicationWrites(read: () => void) {
    const before = missed
    missed = false
    shown = read
    return { missed: before, stop: () => { if (shown === read) shown = null } }
}
