import type { Prisma } from '@prisma/client'

// Whether an AI provider is stored: the setup checklist's provider step, and what the
// confirmation of the profile needs (#552).
export async function hasProvider(db: Pick<Prisma.TransactionClient, 'runtime_settings'>): Promise<boolean> {
    return !!await db.runtime_settings.findFirst({ where: { id: 1, provider_backend: { not: null } }, select: { id: true } })
}
