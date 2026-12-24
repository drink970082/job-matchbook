import { prisma } from '@/lib/db'
import type { KeyScope } from '@/lib/client-keys'
import type { PublicUrl } from '@/lib/mcp/oauth/public-url'
import { count, LIMITS, retryAfter, spent } from '@/lib/mcp/oauth/limits'
import { methodNotAllowed, readForm } from '@/lib/mcp/oauth/http'
import { findClient, isLoopback, redirectMatches, type Client } from '@/lib/mcp/oauth/register'
import { spendConnectCode } from '@/lib/mcp/oauth/connect-codes'
import { cimdClient, isCimdId, realCimdDeps, type CimdDeps } from '@/lib/mcp/oauth/cimd'
import { CODE_TTL_MS, hashToken, newToken } from '@/lib/mcp/oauth/tokens'

// The authorization endpoint and its consent page (#421, design sections 5.2, 5.5 and 6). There is no
// login: the operator proves control of this install with a connect code from Settings. GET validates
// the request and keeps it in memory under a random id; the page posts back only that id, the code,
// the scope and the decision, so nothing shown can be swapped before approval. A bad client_id or
// redirect_uri is an error page, never a redirect. After both are valid, an error of a vendor client
// goes to its redirect URI with `state` and `iss` (RFC 9207); one of a loopback client is an error page
// too, since its URI may be any port and path on the user's machine (RFC 9700 section 4.11.2). The
// operator's decision always goes back to the redirect URI.

const PENDING_TTL_MS = 10 * 60_000
// The pending requests a full minute of the limit opens, kept 10 minutes: the store never fills.
const MAX_PENDING = LIMITS.authorize_get * 10
// Google's state runs past 1000 characters; 8 KB stays inside Node's 16 KB request-head limit.
const MAX_STATE = 8192
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/ // base64url of a SHA-256, unpadded
const ALLOWED_SCOPES = new Set(['read', 'read_write', 'offline_access'])

interface Pending {
    client: Client
    redirect_uri: string
    code_challenge: string
    state: string | null
    scope: KeyScope // what the client asked for, preselected
    issuer: string
    resource: string
    expires: number
}

const pending = new Map<string, Pending>()

function livePending(now: number): number {
    for (const [id, p] of pending) if (p.expires <= now) pending.delete(id)
    return pending.size
}

// Tests only.
export function resetPending(): void {
    pending.clear()
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function page(status: number, title: string, body: string, form = false, head = ''): Response {
    // The consent form posts to itself only. The way back to the client is a page of its own (continueTo),
    // not a redirect of the POST: browsers apply form-action to every hop of that redirect, and a vendor
    // callback that redirects on (the Gemini app's does) would be blocked without a word.
    const formAction = form ? `'self'` : `'none'`
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${head}`
        + `<meta name="robots" content="noindex"><title>${esc(title)}</title><style>`
        + 'body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:2rem auto;padding:0 1rem;color:#1a1a1a}'
        + 'h1{font-size:1.3rem}.host{font-size:1.15rem;font-weight:600}.warn{background:#fff4e5;border:1px solid #f0b46c;padding:.6rem .8rem;border-radius:6px}'
        + '.err{color:#b00020;font-weight:600}label{display:block;margin:.3rem 0}input[type=text]{font:1.2rem monospace;letter-spacing:.1em;padding:.3rem;width:11rem}'
        + 'button{font-size:1rem;padding:.4rem 1rem;margin:.8rem .6rem 0 0}fieldset{border:1px solid #ccc;border-radius:6px;margin:1rem 0}'
        + `</style></head><body><h1>${esc(title)}</h1>${body}</body></html>`
    return new Response(html, { status, headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`,
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
    } })
}

const errorPage = (status: number, text: string) => page(status, 'Job Matchbook cannot connect this client', `<p>${esc(text)}</p>`
    + '<p>Nothing was approved. Start again from your AI client.</p>')

// An answer to the client at its redirect URI (RFC 6749 section 4.1.2, RFC 9207).
function backTo(uri: string, params: Record<string, string | null>, issuer: string): URL {
    const u = new URL(uri)
    for (const [k, v] of Object.entries(params)) if (v !== null) u.searchParams.set(k, v)
    u.searchParams.set('iss', issuer)
    return u
}

function redirectTo(uri: string, params: Record<string, string | null>, issuer: string): Response {
    return new Response(null, { status: 302, headers: { Location: backTo(uri, params, issuer).href, 'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer' } })
}

// The answer to the consent POST: a page that moves on by itself (meta refresh, which no CSP directive
// governs) and a link, so the browser leaves by a navigation of its own, not a redirect of the form.
function continueTo(uri: string, params: Record<string, string | null>, issuer: string, title: string): Response {
    const href = esc(backTo(uri, params, issuer).href)
    return page(200, title, `<p>Going back to ${esc(hostOf(uri))}. If nothing happens, <a href="${href}">continue</a>.</p>`,
        false, `<meta http-equiv="refresh" content="0;url=${href}">`)
}

const hostOf = (uri: string) => new URL(uri).host

function consentPage(id: string, p: Pending, problem: string | null, status = 200): Response {
    const host = hostOf(p.redirect_uri)
    const name = p.client.client_name || 'An unnamed client'
    const local = p.client.redirect_uris.every(isLoopback)
    const checked = (s: KeyScope) => (p.scope === s ? ' checked' : '')
    const body = `<p class="host">Sign-in goes back to: ${esc(host)}</p>`
        + `<p>The full address: <code>${esc(p.redirect_uri)}</code></p>`
        + `<p>The client calls itself <q>${esc(name)}</q>. That name is its own claim; the address above is where the approval goes.</p>`
        + (local ? '<p class="warn">This client runs on a computer, not at an AI vendor. Approve it only if it runs on yours.</p>' : '')
        + '<p class="warn">Enter a code only for a connection you started yourself in the last few minutes. If someone sent you this '
        + 'page, deny it: whoever started it gets access to your Job Matchbook.</p>'
        + (problem ? `<p class="err" role="alert">${esc(problem)}</p>` : '')
        + `<form method="post" action="${esc(`${p.issuer}/authorize`)}">`
        + `<input type="hidden" name="request" value="${esc(id)}">`
        + '<fieldset><legend>It may</legend>'
        + `<label><input type="radio" name="scope" value="read_write"${checked('read_write')}> Read and write: also record applications, change the profile and sources, and read and save your application answers</label>`
        + `<label><input type="radio" name="scope" value="read"${checked('read')}> Read only</label></fieldset>`
        + '<label for="code">Connect code, from Job Matchbook on your computer: Settings, AI client, choose claude.ai, ChatGPT or Gemini app, Make a connect code</label>'
        + '<input type="text" id="code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12" placeholder="XXXX-XXXX">'
        + '<div><button type="submit" name="decision" value="approve">Approve</button>'
        + '<button type="submit" name="decision" value="deny">Deny</button></div></form>'
    return page(status, `Connect ${name} to Job Matchbook?`, body, true)
}

// The scope a request asks for: read_write unless it asks for read alone; null for an unknown scope.
function requestedScope(raw: string | null): KeyScope | null {
    const parts = (raw ?? '').split(' ').filter(Boolean)
    if (!parts.every((s) => ALLOWED_SCOPES.has(s))) return null
    return parts.includes('read') && !parts.includes('read_write') ? 'read' : 'read_write'
}

export async function handleAuthorize(req: Request, pub: PublicUrl, cimd: CimdDeps = realCimdDeps): Promise<Response> {
    if (req.method === 'GET') return authorizeGet(req, pub, cimd)
    if (req.method === 'POST') return authorizePost(req, pub)
    return methodNotAllowed('GET, POST')
}

async function authorizeGet(req: Request, pub: PublicUrl, cimd: CimdDeps): Promise<Response> {
    const q = new URL(req.url).searchParams
    const names = [...q.keys()]
    if (new Set(names).size !== names.length) return errorPage(400, 'The request repeats a parameter.')
    // A URL client_id is a CIMD client: its document is read (or the stored one used) before anything else.
    const clientId = q.get('client_id')
    let client: Client | null
    if (isCimdId(clientId)) {
        const found = await cimdClient(clientId, cimd)
        if ('text' in found) return errorPage(found.status, found.text)
        client = found.client
    } else {
        client = await findClient(clientId)
    }
    if (!client) return errorPage(400, 'This client is not registered here.')
    const requested = q.get('redirect_uri')
    const redirect = requested && client.redirect_uris.some((r) => redirectMatches(requested, r)) ? requested : null
    if (!redirect) return errorPage(400, 'The redirect address is not one this client registered.')
    const state = q.get('state')
    // An error sent back without the client's state is one the client cannot match, so it shows its own
    // error and hides this one: a state over the cap gets the error page.
    if (state !== null && state.length > MAX_STATE) return errorPage(400, `The client's request is not valid: state is over ${MAX_STATE} characters.`)
    const fail = (error: string, description: string) => (isLoopback(redirect)
        ? errorPage(400, `The client's request is not valid: ${description}.`)
        : redirectTo(redirect, { error, error_description: description, state }, pub.url))
    if (q.get('response_type') !== 'code') return fail('unsupported_response_type', 'response_type is code')
    const challenge = q.get('code_challenge')
    if (q.get('code_challenge_method') !== 'S256' || !challenge || !CHALLENGE.test(challenge)) {
        return fail('invalid_request', 'PKCE with code_challenge_method S256 is required')
    }
    const resource = q.get('resource')
    if (resource !== null && resource !== pub.resource) return fail('invalid_target', 'resource is not this server')
    const scope = requestedScope(q.get('scope'))
    if (!scope) return fail('invalid_scope', 'scope is read or read_write')
    const now = Date.now()
    // Only a request that will wait for consent counts: it holds memory for 10 minutes.
    if (spent('authorize_get', now) || livePending(now) >= MAX_PENDING) {
        return fail('temporarily_unavailable', `Too many sign-ins are waiting; try again in ${retryAfter('authorize_get', now)} s`)
    }
    count('authorize_get', now)
    const id = newToken()
    const p: Pending = { client, redirect_uri: redirect, code_challenge: challenge, state, scope, issuer: pub.url, resource: pub.resource,
        expires: now + PENDING_TTL_MS }
    pending.set(id, p)
    return consentPage(id, p, null)
}

async function authorizePost(req: Request, pub: PublicUrl): Promise<Response> {
    const form = await readForm(req)
    if (!form) return errorPage(400, 'The form did not arrive as sent.')
    const id = form.get('request') ?? ''
    const p = pending.get(id)
    const now = Date.now()
    // A request validated for another public URL is stale too: the issuer it would name is not this one.
    if (!p || p.expires <= now || p.issuer !== pub.url || p.resource !== pub.resource) {
        pending.delete(id)
        return errorPage(400, 'This sign-in request has expired or was already answered.')
    }
    const decision = form.get('decision')
    if (decision === 'deny') {
        pending.delete(id)
        return continueTo(p.redirect_uri, { error: 'access_denied', error_description: 'The operator denied the request', state: p.state }, pub.url, 'Denied')
    }
    const scope = form.get('scope')
    if (decision !== 'approve' || (scope !== 'read' && scope !== 'read_write')) {
        return consentPage(id, p, 'Choose what it may do, then Approve or Deny.', 400)
    }
    // A global budget of wrong codes bounds guessing; while it is spent no code is checked.
    if (spent('wrong_code', now)) {
        return consentPage(id, { ...p, scope }, `Too many wrong connect codes reached this server in the last minute. Try again in ${
            retryAfter('wrong_code', now)} s; your code still works until it expires.`, 429)
    }
    if (!(await spendConnectCode(form.get('code'), now))) {
        count('wrong_code', now)
        // One answer whether no code is live or this one is wrong: a guess learns nothing.
        return consentPage(id, { ...p, scope }, 'This is not a live connect code. In Job Matchbook on your computer, open Settings, '
            + 'AI client, choose claude.ai, ChatGPT or Gemini app, make a connect code, and enter it here within 10 minutes.', 400)
    }
    pending.delete(id)
    // The client may have been dropped since the page was shown; then there is nothing to approve.
    if (!(await findClient(p.client.client_id))) return errorPage(400, 'This client is no longer registered here.')
    const code = newToken()
    const at = new Date(now).toISOString()
    await prisma.$transaction(async (tx) => {
        const grant = await tx.oauth_grants.create({ data: { client_id: p.client.client_id, redirect_uri: p.redirect_uri, scope,
            resource: p.resource, created_at: at } })
        await tx.oauth_tokens.create({ data: { token_hash: hashToken(code), grant_id: grant.id, kind: 'code',
            expires_at: new Date(now + CODE_TTL_MS).toISOString(), code_challenge: p.code_challenge } })
        // The operator approved, with a code from the web: a change of theirs, and it shows in Runs.
        await tx.audit_log.create({ data: { at, actor: 'web', action: 'add', entity: 'oauth_grants', entity_id: grant.id,
            payload: JSON.stringify({ client_name: p.client.client_name || p.client.client_id, redirect_host: hostOf(p.redirect_uri), scope }) } })
    })
    return continueTo(p.redirect_uri, { code, state: p.state }, pub.url, 'Approved')
}
