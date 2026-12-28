import { NextRequest } from 'next/server'
import { getSession, requireAuth, ok, err } from '@/lib/api-utils'
import { expireAppointments } from '@/lib/automation'

// POST — elle tetikleme (yalnız Program Admini; tüm şirketleri kapsar).
// Otomatik çalışma /api/cron/reminders içindedir.
export async function POST(req: NextRequest) {
  const user = await getSession(req)
  const authErr = requireAuth(user)
  if (authErr) return authErr
  if (user!.role !== 'superadmin') return err('Bu işlem için yetkiniz yok', 403)

  const ids = await expireAppointments(user!.id)
  return ok({ expiredCount: ids.length, ids })
}
