import { NextResponse } from 'next/server'
import { quotaSnapshots } from '@/lib/quota'

// The quota snapshots (lib/quota.ts) for the bar on the Activity page
// (components/QuotaBar.tsx).
export const dynamic = 'force-dynamic' // never cache; read the file every request

export async function GET() {
    return NextResponse.json({ snapshots: await quotaSnapshots() })
}
