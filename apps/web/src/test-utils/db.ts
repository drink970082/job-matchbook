/**
 * Integration-test DB helpers. Imports the SAME `prisma` singleton the server
 * actions use (already pointed at the throwaway DB via setEnv.ts), so assertions
 * read exactly what the actions wrote. Call resetDb() in beforeEach for isolation.
 */
import { prisma } from '@/lib/db'

export { prisma }

export async function resetDb() {
    // Children first (status_history -> applications; job_postings -> applications).
    await prisma.$executeRawUnsafe('DELETE FROM status_history')
    await prisma.$executeRawUnsafe('DELETE FROM overrides')
    await prisma.$executeRawUnsafe('DELETE FROM job_postings')
    await prisma.$executeRawUnsafe('DELETE FROM applications')
    await prisma.$executeRawUnsafe('DELETE FROM watchlist')
    await prisma.$executeRawUnsafe('DELETE FROM app_settings')
    await prisma.$executeRawUnsafe('DELETE FROM audit_log')
    await prisma.$executeRawUnsafe('DELETE FROM candidate_profile')
    await prisma.$executeRawUnsafe('DELETE FROM application_answers')
    await prisma.$executeRawUnsafe('DELETE FROM pass_records')
    await prisma.$executeRawUnsafe('DELETE FROM runtime_settings')
    await prisma.$executeRawUnsafe('DELETE FROM runtime_secrets')
    await prisma.$executeRawUnsafe('DELETE FROM connection_tests')
    await prisma.$executeRawUnsafe('DELETE FROM board_checks')
    await prisma.$executeRawUnsafe('DELETE FROM api_keys')
    await prisma.$executeRawUnsafe('DELETE FROM pass_requests')
    await prisma.$executeRawUnsafe('DELETE FROM oauth_tokens')
    await prisma.$executeRawUnsafe('DELETE FROM oauth_grants')
    await prisma.$executeRawUnsafe('DELETE FROM oauth_clients')
    await prisma.$executeRawUnsafe('DELETE FROM connect_codes')
    // Reset AUTOINCREMENT counters so ids are deterministic per test.
    await prisma.$executeRawUnsafe(
        "DELETE FROM sqlite_sequence WHERE name IN " +
        "('applications','job_postings','status_history','watchlist','audit_log','overrides','candidate_profile','pass_records','connection_tests','board_checks','api_keys','pass_requests','oauth_grants','application_answers')"
    )
}
