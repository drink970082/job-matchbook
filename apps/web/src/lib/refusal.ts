// A write's expected refusal (not found, a duplicate, a malformed field): its text is the
// answer, returned as {success:false, error}, which the UI shows, /api/v1 sends as a 400 and
// MCP as a tool error. Anything else a write throws is unexpected (a database failure) and
// propagates: its driver text can name the database path, so it must never become an
// answer. Not 'use server', and free of Prisma, so the client-side profile validation
// (candidate-profile.ts) can throw it too.
export class Refusal extends Error {}

// A write action's catch: a Refusal is the answer, anything else is rethrown.
export function refused(error: unknown): { success: false; error: string } {
    if (error instanceof Refusal) return { success: false, error: error.message }
    throw error
}
