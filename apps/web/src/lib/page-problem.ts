import { passHealth } from '@/lib/latest-pass'
import { needsAction, type SetupState } from '@/lib/pass-record'
import { loggedOutBackends } from '@/lib/quota'

// The line above every page (components/AppShell.tsx), or null. A failed read is logged and shows
// no line: it must not take the page with it.
export async function pageProblem(setup: SetupState): Promise<string | null> {
    try {
        const [health, loggedOut] = await Promise.all([passHealth(), loggedOutBackends()])
        return needsAction(health, loggedOut, setup, Date.now())
    } catch (e) {
        console.error('the pass problem line could not be read', e)
        return null
    }
}
