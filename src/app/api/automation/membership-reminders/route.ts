import { NextRequest } from 'next/server'
import { getSession, requireAuth, ok } from '@/lib/api-utils'
import { remindMemberships } from '@/lib/automation'

// POST — bitmek üzere olan üyelikleri hatırlat.
// Body: { days?: number (varsayılan 3), subscriptionId?: string ("Hatırlat" düğmesi) }
export async function POST(req: NextRequest) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr

  const body = await req.json().catch(() => ({}))
  const days = Math.min(Math.max(parseInt(String(body?.days ?? '3'), 10) || 3, 1), 30)
  const result = await remindMemberships({
    tenantId: user!.tenantId,
    days,
    subscriptionId: body?.subscriptionId ? String(body.subscriptionId) : undefined,
  })
  return ok({ ...result, days, ...(result.scanned === 0 ? { message: 'Hatırlatılacak üyelik yok' } : {}) })
}
