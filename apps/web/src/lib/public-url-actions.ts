'use server'

import { headers } from 'next/headers'
import { prisma } from '@/lib/db'
import { mayCreateKeyAt } from '@/lib/client-keys'
import { checkPublicUrlAt, type CheckResult } from '@/lib/mcp/oauth/check'
import { parsePublicUrl, PUBLIC_URL_KEY, readPublicUrl } from '@/lib/mcp/oauth/public-url'

// Settings, "Public URL" (#421): the web only; MCP has no tool for it. Setting it turns the OAuth
// documents on, so like a client key it is saved only from a page opened at loopback or a WEB_HOSTS
// name: a page that rebinds its own DNS name to the web would otherwise point hosted clients elsewhere.

export async function getPublicUrl(): Promise<string | null> {
    return (await readPublicUrl())?.url ?? null
}

// An empty value clears it, and OAuth is off again.
export async function setPublicUrl(input: string): Promise<{ success: true; url: string | null } | { success: false; error: string }> {
    const h = headers()
    if (![h.get('host'), ...(h.get('x-forwarded-host')?.split(',') ?? [])].every((v) => mayCreateKeyAt(v && v.trim()))) {
        return { success: false, error: 'The public URL is set only from a page opened at localhost or 127.0.0.1, or at a name in the WEB_HOSTS line of .env' }
    }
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

// The check of the stored public URL; null when none is set.
export async function checkPublicUrl(): Promise<CheckResult | null> {
    const pub = await readPublicUrl()
    return pub ? checkPublicUrlAt(pub) : null
}
