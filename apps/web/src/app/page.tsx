import { redirect } from 'next/navigation'
import { getSetupStatus } from '@/lib/setup-actions'

export const dynamic = 'force-dynamic'

export default async function Page() {
    redirect((await getSetupStatus()).open ? '/setup' : '/applications')
}
