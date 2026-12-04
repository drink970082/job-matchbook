import { PrismaClient } from '@prisma/client'

const globalForPrisma = globalThis as unknown as {
    prisma: PrismaClient | undefined
}

// One client per process, in production too: the MCP listener (src/instrumentation.ts) is a
// separate bundle from the app routes and shares this client instead of opening a second pool.
export const prisma = globalForPrisma.prisma ?? new PrismaClient()

globalForPrisma.prisma = prisma
