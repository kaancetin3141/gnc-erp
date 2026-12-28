import { NextRequest } from 'next/server'
import { getSession, requireAuth, ok, err } from '@/lib/api-utils'
import { createStaleCustomerTasks } from '@/lib/automation'

// POST /api/automation/stale-customer-tasks?days=30
// İletişimsiz müşteriler için otomatik görev oluşturur (elle tetikleme)
export async function POST(req: NextRequest) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr

  // Sadece admin veya manager çalıştırabilir
  if (user!.role !== 'admin' && user!.role !== 'manager' && user!.role !== 'superadmin') {
    return err('Bu işlem için yetkiniz yok', 403)
  }

  const thresholdDays = parseInt(new URL(req.url).searchParams.get('days') || '30', 10) || 30
  return ok(await createStaleCustomerTasks({ tenantId: user!.tenantId, thresholdDays, actorId: user!.id }))
}
