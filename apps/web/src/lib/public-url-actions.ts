'use server'

import { headers } from 'next/headers'
import { prisma } from '@/lib/db'
import { atTrustedHost } from '@/lib/client-keys'
import { checkPublicUrlAt, type CheckResult } from '@/lib/mcp/oauth/check'
import { parsePublicUrl, PUBLIC_URL_KEY, readPublicUrl } from '@/lib/mcp/oauth/public-url'
import { newConnectCode } from '@/lib/mcp/oauth/connect-codes'

// Settings, "Public URL" (#421): the web only; MCP has no tool for it. Setting it turns the OAuth
// documents on, so like a client key it is saved, and checked, only from a page opened at loopback or
// a WEB_HOSTS name: a page that rebinds its own DNS name to the web would otherwise point hosted
// clients elsewhere, or make this machine send requests on its behalf.
const HOSTS = 'only from a page opened at localhost or 127.0.0.1, or at a name in the WEB_HOSTS line of .env'

export async function getPublicUrl(): Promise<string | null> {
    return (await readPublicUrl())?.url ?? null
}

// An empty value clears it, and OAuth is off again.
export async function setPublicUrl(input: string): Promise<{ success: true; url: string | null } | { success: false; error: string }> {
    if (!atTrustedHost(headers())) return { success: false, error: `The public URL is set ${HOSTS}` }
    const typed = typeof input === 'string' ? input.trim() : ''
    let url: string | null = null
    if (typed) {
        const parsed = parsePublicUrl(typed)
        if ('error' in parsed) return { success: false, error: parsed.error }
        url = parsed.url.url
    }
    const at = new Date().toISOString()
    await prisma.$transaction(async (tx) => {
        const where = { key: PUBLIC_URL_KEY }
        const was = (await tx.app_settings.findUnique({ where }))?.value ?? null
        if (was === url) return
        if (url) await tx.app_settings.upsert({ where, update: { value: url, updated_at: at }, create: { ...where, value: url, updated_at: at } })
        else await tx.app_settings.deleteMany({ where })
        await tx.audit_log.create({ data: { at, actor: 'web', action: url ? 'update' : 'remove', entity: 'app_settings', entity_id: 0,
            payload: JSON.stringify({ key: PUBLIC_URL_KEY, before: was, after: url }) } })
    })
    return { success: true, url }
}

// The check of the stored public URL; result null when none is set.
export async function checkPublicUrl(): Promise<{ success: true; result: CheckResult | null } | { success: false; error: string }> {
    if (!atTrustedHost(headers())) return { success: false, error: `The public URL is checked ${HOSTS}` }
    const pub = await readPublicUrl()
    return { success: true, result: pub ? await checkPublicUrlAt(pub) : null }
}

// A connect code (#421, design section 5.5): what a consent page asks for to approve a hosted client.
// Shown once; a new one burns the last. Only from a page at loopback or a WEB_HOSTS name: typing it is
// the proof that the person approving reached this web, so a page elsewhere must not be able to make
// and read one.
export async function createConnectCode(): Promise<{ success: true; code: string; expires_at: string; server_url: string } | { success: false; error: string }> {
    if (!atTrustedHost(headers())) return { success: false, error: `A connect code is made ${HOSTS}` }
    const pub = await readPublicUrl()
    if (!pub) return { success: false, error: 'Save the public URL first: a hosted client signs in there' }
    return { success: true, ...(await newConnectCode()), server_url: pub.resource }
}
