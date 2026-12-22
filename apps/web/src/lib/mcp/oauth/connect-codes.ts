import { randomBytes } from 'node:crypto'
import { prisma } from '@/lib/db'
import { hashToken } from '@/lib/mcp/oauth/tokens'

// The connect code (#421, design section 5.5): the proof a consent page asks for in place of a login.
// Settings makes one, at loopback or a WEB_HOSTS name only, so typing it proves the person approving
// reached this install's web. 8 characters of Crockford base32 (40 bits), valid 10 minutes, one use,
// and the only live one: a new code burns the old. Five wrong codes burn it too. Only its SHA-256 is
// stored; the code itself is shown once, in Settings.

export const CODE_TTL_MS = 10 * 60_000
export const MAX_FAILED = 5
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

// Crockford's reading: case-insensitive, I and L are 1, O is 0, hyphens and spaces are ignored.
export function normalizeConnectCode(typed: unknown): string | null {
    if (typeof typed !== 'string' || typed.length > 32) return null
    const code = typed.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0')
    return code.length === 8 && [...code].every((c) => ALPHABET.includes(c)) ? code : null
}

// Makes the one live code, burning any other, and returns it as XXXX-XXXX.
export async function newConnectCode(now = Date.now()): Promise<{ code: string; expires_at: string }> {
    // 40 random bits, read 5 at a time: each of the 8 characters is uniform over the 32.
    const bits = [...randomBytes(5)].map((b) => b.toString(2).padStart(8, '0')).join('')
    let code = ''
    for (let i = 0; i < 40; i += 5) code += ALPHABET[parseInt(bits.slice(i, i + 5), 2)]
    const expires_at = new Date(now + CODE_TTL_MS).toISOString()
    await prisma.$transaction([
        prisma.connect_codes.deleteMany(),
        prisma.connect_codes.create({ data: { code_hash: hashToken(code), expires_at } }),
    ])
    return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expires_at }
}

// Spends a typed code: 'ok' once (the code is then used), 'wrong' for any other text while a code is
// live (a fifth wrong one burns it), 'none' when no code is live.
export async function spendConnectCode(typed: unknown, now = Date.now()): Promise<'ok' | 'wrong' | 'none'> {
    const nowIso = new Date(now).toISOString()
    const live = { used_at: null, expires_at: { gt: nowIso }, failed_attempts: { lt: MAX_FAILED } }
    const row = await prisma.connect_codes.findFirst({ where: live })
    if (!row) return 'none'
    const code = normalizeConnectCode(typed)
    // The hash is the comparison: a row is found only by the hash of the right code.
    if (code) {
        const { count } = await prisma.connect_codes.updateMany({ where: { ...live, code_hash: hashToken(code) }, data: { used_at: nowIso } })
        if (count) return 'ok'
    }
    // The row can be gone by now (a new code was made): then nothing is counted, and nothing needs to be.
    await prisma.connect_codes.updateMany({ where: { code_hash: row.code_hash }, data: { failed_attempts: { increment: 1 } } })
    await prisma.connect_codes.updateMany({ where: { code_hash: row.code_hash, used_at: null, failed_attempts: { gte: MAX_FAILED } },
        data: { used_at: nowIso } })
    return 'wrong'
}
