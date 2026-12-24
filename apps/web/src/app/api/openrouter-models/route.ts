import { readOpenRouterModels } from '@/lib/openrouter-models'

export const dynamic = 'force-dynamic'

// The models OpenRouter lists now; null when it cannot be read. A route and not a server action: the
// browser runs actions one at a time, so a slow answer here would hold up every save on the page.
export async function GET() {
    return Response.json({ models: await readOpenRouterModels() })
}
